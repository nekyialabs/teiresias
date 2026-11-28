/**
 * `teiresias service install | uninstall | status | restart | run` and `teiresias hosts list | add | remove`: the
 * command line's reading of the arguments around src/service (what the OS is told) and src/install/hosts.ts.
 */
import { existsSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { changeHosts, readHosts } from "../install/hosts";
import { liveHolder } from "../install/instance";
import { type Layout } from "../install/paths";
import { inspectHome } from "../install/setup";
import { controlFileOf, decideInstall, decideRestart, decideUninstall, pidFileOf, supervisorAlive, writeControl, type Situation } from "../service/control";
import { buildPlan, type PlanInputs, type ServiceMode, type ServicePlan } from "../service/plan";
import { installService, isRegisteredByFile, realExec, restartService, serviceState, taskFilePath, uninstallService, type Exec, type RunOptions } from "../service/run";
import { supervise } from "../service/supervisor";
import * as say from "../voice/cli";
import type { Flags } from "./args";

export interface ServiceContext {
  layout: Layout;
  appRoot: string | null;
  scriptPath: string;
  env: Record<string, string | undefined>;
  flags: Flags;
  io: { out(line: string): void; err(line: string): void };
  /** Replaces the real programs (systemctl, launchctl, schtasks) in tests. */
  exec?: Exec;
  platform?: NodeJS.Platform;
  /** Replaces the real user and system facts in tests. */
  facts?: Partial<Facts>;
  /** Lets a test shorten the supervisor's waits and give it its own stop. */
  superviseOptions?: Partial<Parameters<typeof supervise>[0]>;
  /** How long Windows commands wait for a live supervisor to answer, to start, and to end (a test shortens them). */
  timing?: { answerMs?: number; startMs?: number; endMs?: number };
}

export interface Facts {
  isRoot: boolean;
  userHome: string;
  uid?: number;
  userName: string;
  osRelease: string;
}

function realFacts(): Facts {
  return {
    isRoot: typeof process.getuid === "function" && process.getuid() === 0,
    userHome: os.homedir(),
    uid: typeof process.getuid === "function" ? process.getuid() : undefined,
    userName: os.userInfo().username,
    osRelease: os.release(),
  };
}

/** The Windows build number (10.0.<build>), or null. */
function windowsBuild(release: string): number | null {
  const build = /^10\.0\.(\d+)/.exec(release)?.[1];
  return build ? Number(build) : null;
}

/** The first Windows 10 build that has `conhost.exe --headless` (version 2004). */
const FIRST_HEADLESS_BUILD = 19041;

class Refusal extends Error {}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** True as soon as `condition` holds, false if it has not within `ms`. */
async function waitFor(condition: () => boolean, ms: number): Promise<boolean> {
  for (let waited = 0; waited <= ms; waited += 100) {
    if (condition()) return true;
    await sleep(100);
  }
  return condition();
}

/**
 * The home the person named, by `--home` or by TEIRESIAS_HOME (the one override, docs/install.md), resolved; undefined for the usual
 * place. A service does not see the shell's settings, so a home named either way is written into what it runs, or it would start the
 * usual home instead.
 */
export function namedHome(ctx: Pick<ServiceContext, "flags" | "env">): string | undefined {
  const named = ctx.flags.home ?? ctx.env.TEIRESIAS_HOME?.trim();
  return named ? path.resolve(named) : undefined;
}

/**
 * Linux, with no home named: the XDG folders the home and its settings were found by, when the shell set them. A systemd unit does
 * not see the shell's settings, so without these the service would look in ~/.local/share and ~/.config instead. (Only absolute
 * values count, as resolveLayout reads them.)
 */
function xdgOf(ctx: Pick<ServiceContext, "env">): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const key of ["XDG_DATA_HOME", "XDG_CONFIG_HOME"]) {
    const value = ctx.env[key]?.trim();
    if (value && path.posix.isAbsolute(value)) out.push([key, value]);
  }
  return out;
}

function inputsFor(ctx: ServiceContext, action: string): PlanInputs {
  const { flags, env } = ctx;
  const platform = ctx.platform ?? process.platform;
  const facts = { ...realFacts(), ...ctx.facts };
  if (platform !== "linux" && platform !== "darwin" && platform !== "win32") throw new Refusal(say.SERVICE_NOT_ON_THIS_SYSTEM(platform));
  if (flags.user && flags.system) throw new Refusal(say.SERVICE_USER_OR_SYSTEM);
  if (flags.system && platform !== "linux") throw new Refusal(say.SERVICE_SYSTEM_IS_LINUX);
  if (!ctx.scriptPath.endsWith(".mjs")) throw new Refusal(say.SERVICE_FROM_CHECKOUT);
  const bundledNode = ctx.appRoot ? path.join(ctx.appRoot, "runtime", platform === "win32" ? "node.exe" : "node") : null;
  const nodePath = bundledNode && existsSync(bundledNode) ? bundledNode : process.execPath;

  let mode: ServiceMode = flags.system ? "system" : "user";
  const windowsUser = env.USERDOMAIN && env.USERNAME ? `${env.USERDOMAIN}\\${env.USERNAME}` : env.USERNAME;
  const input: PlanInputs = {
    platform,
    nodePath,
    cliPath: ctx.scriptPath,
    home: namedHome(ctx),
    ...(platform === "linux" && !namedHome(ctx) && xdgOf(ctx).length > 0 ? { environment: xdgOf(ctx) } : {}),
    mode,
    userHome: facts.userHome,
    uid: facts.uid,
    windowsUser,
    windowsDir: env.SystemRoot || env.windir,
  };
  if (platform === "linux" && action !== "install" && !flags.user && !flags.system) {
    // uninstall, status and restart find the one that is there: a user unit first.
    const user = buildPlan({ ...input, mode: "user" });
    if (!isRegisteredByFile(user) && isRegisteredByFile(buildPlan({ ...input, mode: "system" }))) mode = "system";
    input.mode = mode;
  }
  if (platform === "linux" && mode === "system" && action === "install") {
    const runAs = flags.runAs ?? env.SUDO_USER ?? (facts.isRoot ? undefined : facts.userName);
    if (!runAs || runAs === "root") throw new Refusal(say.SERVICE_NOT_AS_ROOT);
    input.runAs = runAs;
  }
  if (platform === "win32" && action === "install") {
    const build = windowsBuild(facts.osRelease);
    if (build !== null && build < FIRST_HEADLESS_BUILD) throw new Refusal(say.SERVICE_WINDOWS_TOO_OLD(build));
    if (!windowsUser) throw new Refusal(say.SERVICE_NO_WINDOWS_USER);
  }
  return input;
}

function runOptions(ctx: ServiceContext): RunOptions {
  return { exec: ctx.exec ?? realExec, say: (line) => ctx.io.out(line), dryRun: ctx.flags.dryRun };
}

function sudoCommand(ctx: ServiceContext, action: string): string {
  const launcher = ctx.appRoot ? path.join(ctx.appRoot, process.platform === "win32" ? "teiresias.cmd" : "teiresias") : "teiresias";
  const home = namedHome(ctx);
  return `sudo "${launcher}" service ${action} --system${home ? ` --home "${home}"` : ""}`;
}

export async function serviceCommand(action: string | undefined, ctx: ServiceContext): Promise<number> {
  const { io, flags, layout } = ctx;
  if (action === undefined) {
    io.err(say.SERVICE_NEEDS_ACTION);
    return 2;
  }
  if (!["install", "uninstall", "status", "restart", "run"].includes(action)) {
    io.err(say.SERVICE_UNKNOWN_ACTION(action));
    return 2;
  }
  try {
    const input = inputsFor(ctx, action);
    const facts = { ...realFacts(), ...ctx.facts };

    if (action === "run") {
      const named = namedHome(ctx);
      const home = named ? ["--home", named] : [];
      return await supervise({
        command: input.nodePath,
        args: [input.cliPath, "start", ...home],
        // TEIRESIAS_SUPERVISED tells the Mind it runs under this supervisor, which an update reads (src/updates/house.ts).
        env: { ...ctx.env, TEIRESIAS_SUPERVISED: "1", ...(named ? { TEIRESIAS_HOME: named } : {}) },
        logFile: path.join(layout.dataDir, "service.log"),
        stopFile: layout.stopFile,
        controlFile: controlFileOf(layout.dataDir),
        pidFile: pidFileOf(layout.dataDir),
        ...ctx.superviseOptions,
      });
    }

    const plan: ServicePlan = buildPlan(input, taskFilePath());
    const options = runOptions(ctx);
    const needRoot = plan.needsRoot && !flags.dryRun && !facts.isRoot;
    if (needRoot) {
      io.err(say.SERVICE_NEEDS_ROOT(sudoCommand(ctx, action)));
      return 1;
    }

    const windows = plan.platform === "win32";
    const situation = (): Situation => ({ supervisor: supervisorAlive(pidFileOf(layout.dataDir)), running: liveHolder(layout.lockFile)?.by === "start" });
    /** Tell a live supervisor to stop Teiresias and end, and wait for it to go. */
    const endSupervisor = async (): Promise<boolean> => {
      writeControl(controlFileOf(layout.dataDir), "exit");
      return waitFor(() => !supervisorAlive(pidFileOf(layout.dataDir)), ctx.timing?.endMs ?? 120_000);
    };

    if (action === "install") {
      if (!flags.dryRun) {
        const holder = liveHolder(layout.lockFile);
        // Replacing the task under a live program changes nothing for that program, and the task would not start a second copy.
        const verdict = windows ? decideInstall(situation()) : holder?.by === "start" ? "refuse" : "plain";
        if (verdict === "refuse") {
          io.err(say.SERVICE_RUNNING_NOW(holder?.pid ?? 0));
          return 1;
        }
        if (verdict === "end the supervisor first") {
          io.out(say.SERVICE_ENDING_OLD);
          if (!(await endSupervisor())) {
            io.err(say.SERVICE_COULD_NOT_END);
            return 1;
          }
        }
        if (!(plan.mode === "system" && facts.isRoot) && inspectHome(layout) !== "initialized") {
          io.err(say.SERVICE_NEEDS_INIT);
          return 1;
        }
      }
      await installService(plan, options);
      if (!flags.dryRun) {
        io.out(say.SERVICE_INSTALLED(plan.name));
        for (const note of plan.notes) io.out(note);
        io.out(say.SERVICE_CHECK_WITH);
      }
      return 0;
    }

    if (action === "uninstall") {
      if (windows && !flags.dryRun && decideUninstall(situation()) === "end the supervisor") {
        // Removing the task does not end a supervisor that is running; left alone it would start Teiresias again.
        io.out(say.SERVICE_ENDING);
        if (!(await endSupervisor())) {
          io.err(say.SERVICE_COULD_NOT_END);
          return 1;
        }
      }
      const registered = flags.dryRun ? true : (await serviceState(plan, options.exec)).registered || isRegisteredByFile(plan);
      if (!registered) {
        io.out(say.SERVICE_NOT_INSTALLED);
        return 0;
      }
      await uninstallService(plan, options);
      if (!flags.dryRun) {
        io.out(say.SERVICE_UNINSTALLED);
        // On Linux and macOS the system has just been told to stop it; give it time to finish (it waits for the tick in flight).
        // On Windows removing the task does not stop a copy that is running, so there is nothing to wait for.
        for (let waited = 0; plan.platform !== "win32" && waited < 60_000 && liveHolder(layout.lockFile)?.by === "start"; waited += 250) await sleep(250);
        const holder = liveHolder(layout.lockFile);
        if (holder && holder.by === "start") io.out(say.SERVICE_STILL_RUNNING(holder.pid));
      }
      return 0;
    }

    if (action === "restart") {
      if (windows && !flags.dryRun) {
        // The task is set not to start a second copy of itself, so starting it does nothing while a supervisor is alive.
        // A live supervisor is told to restart Teiresias; only when there is none is the task started.
        const verdict = decideRestart(situation());
        if (verdict === "refuse") {
          io.err(say.SERVICE_RESTART_STOP_FIRST);
          return 1;
        }
        if (verdict === "ask the supervisor") {
          const file = controlFileOf(layout.dataDir);
          writeControl(file, "restart");
          if (!(await waitFor(() => !existsSync(file), ctx.timing?.answerMs ?? 15_000))) {
            rmSync(file, { force: true });
            io.err(say.SERVICE_RESTART_NO_ANSWER);
            return 1;
          }
          io.out(say.SERVICE_RESTART_TOLD);
          return 0;
        }
        await restartService(plan, options);
        if (!(await waitFor(() => supervisorAlive(pidFileOf(layout.dataDir)), ctx.timing?.startMs ?? 20_000))) {
          io.err(say.SERVICE_RESTART_NOT_STARTED);
          return 1;
        }
        io.out(say.SERVICE_RESTART_STARTED);
        return 0;
      }
      await restartService(plan, options);
      if (!flags.dryRun) io.out(say.SERVICE_RESTARTED);
      return 0;
    }

    // status
    const state = await serviceState(plan, options.exec);
    const holder = liveHolder(layout.lockFile);
    io.out(state.registered ? say.SERVICE_STATUS_INSTALLED(plan.name, plan.mode) : say.SERVICE_STATUS_NOT_INSTALLED);
    for (const line of state.detail) io.out(`  ${line}`);
    io.out(holder && holder.by === "start" ? say.SERVICE_STATUS_RUNNING(holder.pid) : say.SERVICE_STATUS_NOT_RUNNING);
    return state.registered ? 0 : 3;
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

export async function hostsCommand(action: string | undefined, names: string[], ctx: ServiceContext): Promise<number> {
  const { io, layout } = ctx;
  if (action === undefined || !["list", "add", "remove"].includes(action)) {
    io.err(action === undefined ? say.HOSTS_NEEDS_ACTION : say.HOSTS_UNKNOWN_ACTION(action));
    return 2;
  }
  if (action !== "list" && names.length === 0) {
    io.err(say.HOSTS_NEEDS_NAME(action));
    return 2;
  }
  try {
    if (action === "list") {
      const hosts = readHosts(layout);
      io.out(hosts.length === 0 ? say.HOSTS_NONE : say.HOSTS_LIST(hosts));
      return 0;
    }
    const result = changeHosts(layout, action as "add" | "remove", names);
    for (const name of result.changed) io.out(action === "add" ? say.HOSTS_ADDED(name) : say.HOSTS_REMOVED(name));
    for (const name of result.unchanged) io.out(action === "add" ? say.HOSTS_ALREADY(name) : say.HOSTS_NOT_THERE(name));
    if (result.changed.length > 0) {
      const holder = liveHolder(layout.lockFile);
      io.out(holder && holder.by === "start" ? say.HOSTS_RESTART_NEEDED : say.HOSTS_TAKES_EFFECT_AT_START);
    }
    return action === "remove" && result.changed.length === 0 ? 1 : 0;
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
