/**
 * Starting the updater, and being it.
 *
 * Why the updater is a program of its own. The update swaps the program's folder for a new one. On Windows a running program
 * holds its own folder (node.exe, the files it has open): a process that runs from the install folder cannot move that folder, and
 * the house, which is stopped for the swap, would take its own updater down with it. So both front doors (the terminal and the page)
 * do the same thing: they copy the program they are running (this version's Node and cli.mjs) into the home, in
 * updates/runner-<id>/, and start that copy, hidden, with a small plan to read. The copy is not in the install folder, so nothing
 * it needs is in the way of the swap or goes with the house. It is this version's own code, the one that has been running, and not
 * the new version's, so what puts things back if the new one does not work is code that is known to.
 *
 * A house that runs under a service is a different matter on Linux and macOS and Windows alike: the service manager ends everything
 * in the service's group when the service stops, the updater with it. For a request that comes from the page (the page is served by
 * the house itself, so its updater is a child of the service) the updater is started outside the service's group: through systemd-run
 * (a transient unit of its own), launchctl submit (a job of its own) or a one-off scheduled task on Windows. If that cannot be done the
 * page says so and offers nothing; `teiresias update` in a terminal never needs it, since a terminal's children are not the service's.
 */
import { spawn } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, openSync, closeSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { processStartedAt } from "../install/instance";
import { refreshAfterUpdate } from "../install/skill";
import type { Layout } from "../install/paths";
import { realExec, taskFilePath, type Exec } from "../service/run";
import { windowsWord, xmlEscape } from "../service/plan";
import { EXIT_NOTHING_TO_RECOVER, EXIT_STOPPED_PARTWAY, Updater, type EngineConfig } from "./apply";
import { updatesDirOf, type ServiceKind } from "./files";
import { houseEnvironment } from "./house";
import { realOps, realProbe, removeWhenFree } from "./real-ops";
import { Updates, platformName, type UpdatesOptions } from "./updates";

export const PLAN_FORMAT = 1;
/** The environment names the updater is told in the plan, because a scheduled task or a transient unit cannot be handed an environment. */
export const PLAN_ENV_KEYS = ["TEIRESIAS_HOME", "TEIRESIAS_PG_BIN", "TEIRESIAS_RELEASES"] as const;

export interface RunnerPlan {
  format: typeof PLAN_FORMAT;
  kind: "update" | "recover";
  runId: string;
  from: string;
  to: string;
  layout: Layout;
  installDir: string;
  env: Record<string, string>;
  /** Which front door started it. The terminal says what happened to the skill folders itself; the page has nobody to say it to, so the updater refreshes them. */
  via?: "terminal" | "page";
  /** Tests shorten these. */
  stopMs?: number;
  startMs?: number;
  /** Windows: the one-off task this updater was started by, taken away when it ends. */
  task?: string;
}

export function newRunId(now: number = Date.now()): string {
  return `${new Date(now).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")}-${Math.random().toString(16).slice(2, 6)}`;
}

export const runnerDirOf = (home: string, runId: string): string => path.join(updatesDirOf(home), `runner-${runId}`);
export const planFileOf = (home: string, runId: string): string => path.join(updatesDirOf(home), `plan-${runId}.json`);
export const outputFileOf = (home: string, runId: string): string => path.join(updatesDirOf(home), `runner-${runId}.out`);

const stringsOf = (env: Record<string, string | undefined>): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const key of PLAN_ENV_KEYS) if (env[key]) out[key] = env[key]!;
  return out;
};

// ─── Getting outside the service's group ────────────────────────────────────────

export interface EscapeStep {
  command: string;
  args: string[];
  label: string;
}

/** The task a one-off Windows updater runs as. */
export const updateTaskName = (runId: string): string => `Teiresias update ${runId}`;

export function updateTaskXml(args: { windowsUser: string; windowsDir: string; node: string; words: string[] }): string {
  const conhost = `${args.windowsDir}\\System32\\conhost.exe`;
  const line = ["--headless", args.node, ...args.words].map(windowsWord).join(" ");
  const user = xmlEscape(args.windowsUser);
  return [
    '<?xml version="1.0" encoding="UTF-16"?>',
    '<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
    "  <RegistrationInfo>",
    "    <Description>Teiresias is being updated. This task runs once and takes itself away.</Description>",
    "  </RegistrationInfo>",
    "  <Triggers />",
    "  <Principals>",
    '    <Principal id="Author">',
    `      <UserId>${user}</UserId>`,
    "      <LogonType>InteractiveToken</LogonType>",
    "      <RunLevel>LeastPrivilege</RunLevel>",
    "    </Principal>",
    "  </Principals>",
    "  <Settings>",
    "    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>",
    "    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>",
    "    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>",
    "    <AllowHardTerminate>true</AllowHardTerminate>",
    "    <AllowStartOnDemand>true</AllowStartOnDemand>",
    "    <Enabled>true</Enabled>",
    "    <Hidden>false</Hidden>",
    "    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>",
    "    <Priority>7</Priority>",
    "  </Settings>",
    '  <Actions Context="Author">',
    "    <Exec>",
    `      <Command>${xmlEscape(conhost)}</Command>`,
    `      <Arguments>${xmlEscape(line)}</Arguments>`,
    "    </Exec>",
    "  </Actions>",
    "</Task>",
    "",
  ].join("\r\n");
}

/** How to start `node words...` outside the group of the service `kind`. */
export function escapeSteps(kind: ServiceKind, runId: string, node: string, words: string[], extra: { taskFile: string }): EscapeStep[] {
  switch (kind) {
    case "linux-user":
      return [{ label: "start the updater in a unit of its own", command: "systemd-run", args: ["--user", "--collect", "--quiet", `--unit=teiresias-update-${runId}`, node, ...words] }];
    case "linux-system":
      return [];
    case "macos":
      return [{ label: "start the updater as a job of its own", command: "launchctl", args: ["submit", "-l", `org.teiresias.update.${runId}`, "--", node, ...words] }];
    case "windows":
      return [
        { label: "register a one-off task for the updater", command: "schtasks.exe", args: ["/Create", "/TN", updateTaskName(runId), "/XML", extra.taskFile, "/F"] },
        { label: "start it", command: "schtasks.exe", args: ["/Run", "/TN", updateTaskName(runId)] },
      ];
  }
}

// ─── Starting it ────────────────────────────────────────────────────────────────

export interface LaunchOptions {
  layout: Layout;
  installDir: string;
  env: Record<string, string | undefined>;
  kind: "update" | "recover";
  runId: string;
  from: string;
  to: string;
  /** How the house runs; the page's updater is started outside a service's group. */
  from_: "terminal" | "page";
  service: ServiceKind | null;
  platform?: NodeJS.Platform;
  exec?: Exec;
  stopMs?: number;
  startMs?: number;
  /** Tests: replaces the program that is copied and run (the install's own by default). */
  program?: { node: string; cli: string };
  /** The folder of the program to copy and run, when it is not the install being updated (a recovery run from the old program's own folder). */
  programDir?: string;
}

export class LaunchError extends Error {}

/** Take away the copies earlier updates left: each is only a copy, and one still running (it is in use) is left. */
export function sweepRunners(home: string, keep: string): void {
  const dir = updatesDirOf(home);
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    if (!name.startsWith("runner-") || name === `runner-${keep}`) continue;
    try {
      rmSync(path.join(dir, name), { recursive: true, force: true });
    } catch {
      /* in use: left for the next time */
    }
  }
}

/** Copy the program and start it as the updater. Returns the process number when it was started by us (not through a service manager). */
export async function launchUpdater(o: LaunchOptions): Promise<{ pid: number | undefined; plan: RunnerPlan }> {
  const platform = o.platform ?? process.platform;
  const from = o.programDir ?? o.installDir;
  const node = o.program?.node ?? (existsSync(path.join(from, "runtime", platform === "win32" ? "node.exe" : "node")) ? path.join(from, "runtime", platform === "win32" ? "node.exe" : "node") : process.execPath);
  const cli = o.program?.cli ?? path.join(from, "dist", "cli.mjs");
  if (!existsSync(cli)) throw new LaunchError("The program's own file (dist/cli.mjs) is not where it should be, so there is nothing to start the updater from.");
  const home = o.layout.dataDir;
  const dir = runnerDirOf(home, o.runId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  sweepRunners(home, o.runId);
  const copyNode = path.join(dir, platform === "win32" ? "node.exe" : "node");
  const copyCli = path.join(dir, "cli.mjs");
  copyFileSync(node, copyNode);
  copyFileSync(cli, copyCli);
  if (platform !== "win32") chmodSync(copyNode, 0o755);
  const plan: RunnerPlan = {
    format: PLAN_FORMAT, kind: o.kind, runId: o.runId, from: o.from, to: o.to, layout: o.layout, installDir: o.installDir, env: stringsOf(o.env), via: o.from_,
    stopMs: o.stopMs, startMs: o.startMs,
  };
  const planFile = planFileOf(home, o.runId);
  const words = [copyCli, "update", "--run", planFile];
  if (o.from_ === "page" && o.service) {
    const exec = o.exec ?? realExec;
    const taskFile = taskFilePath();
    if (o.service === "windows") {
      plan.task = updateTaskName(o.runId);
      writeFileSync(planFile, `${JSON.stringify(plan)}\n`, { mode: 0o600 });
      const xml = updateTaskXml({
        windowsUser: o.env.USERDOMAIN && o.env.USERNAME ? `${o.env.USERDOMAIN}\\${o.env.USERNAME}` : (o.env.USERNAME ?? os.userInfo().username),
        windowsDir: o.env.SystemRoot || o.env.windir || "C:\\Windows",
        node: copyNode,
        words,
      });
      writeFileSync(taskFile, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(xml, "utf16le")]));
    }
    const steps = escapeSteps(o.service, o.runId, copyNode, words, { taskFile });
    if (steps.length === 0) throw new LaunchError("This house runs as a system service, which an update cannot restart without administrator rights.");
    if (o.service !== "windows") writeFileSync(planFile, `${JSON.stringify(plan)}\n`, { mode: 0o600 });
    try {
      for (const step of steps) {
        const r = await exec(step.command, step.args);
        if (r.code !== 0) throw new LaunchError(`The updater could not be started outside the service (${step.label}: ${r.out.split("\n")[0].slice(0, 160) || `exit ${r.code}`}). Run \`teiresias update\` in a terminal instead.`);
      }
    } catch (error) {
      // Not started: the one-off task that was registered (Windows), the copy of the program and the plan are taken away, so nothing is left behind.
      if (o.service === "windows") await exec("schtasks.exe", ["/Delete", "/TN", updateTaskName(o.runId), "/F"]).catch(() => undefined);
      rmSync(planFile, { force: true });
      rmSync(dir, { recursive: true, force: true });
      throw error;
    } finally {
      rmSync(taskFile, { force: true });
    }
    return { pid: undefined, plan };
  }
  writeFileSync(planFile, `${JSON.stringify(plan)}\n`, { mode: 0o600 });
  const out = openSync(outputFileOf(home, o.runId), "a", 0o600);
  try {
    const child = spawn(copyNode, words, {
      cwd: o.layout.dataDir,
      // The schema folder named in this environment is where this program is, which the update is about to move; the updater is told its own.
      env: { ...houseEnvironment(process.env), ...(o.layout.overridden ? { TEIRESIAS_HOME: o.layout.dataDir } : {}) },
      stdio: ["ignore", out, out],
      windowsHide: true,
      // Detached: the updater has to outlive whatever started it. On Windows libuv puts a child that is not detached in a job that ends with
      // its parent, so an updater started by the Update page would die with the server it is replacing, and one started by the terminal
      // with a Ctrl-C there. (It starts nothing that opens a window: everything it runs is hidden.)
      detached: true,
    });
    child.on("error", () => undefined);
    child.unref();
    return { pid: child.pid, plan };
  } finally {
    closeSync(out);
  }
}

// ─── Being it ───────────────────────────────────────────────────────────────────

export interface RunnerDeps {
  /** Tests: stands in for the keys, the network, the clock of the look. */
  updates?: Partial<UpdatesOptions>;
  /** Where the updater says why it did nothing (a refusal; nothing to recover): by default its own output file, which the command that started it reads. */
  say?: (line: string) => void;
  exec?: Exec;
  platform?: NodeJS.Platform;
  signals?: NodeJS.Signals[];
}

/** `teiresias update --run <plan>`: carry out the plan. Returns the exit code (0 updated, 1 failed before anything changed, 3 put back). */
export async function runnerMain(planFile: string, deps: RunnerDeps = {}): Promise<number> {
  const plan = JSON.parse(readFileSync(planFile, "utf8")) as RunnerPlan;
  if (plan.format !== PLAN_FORMAT) throw new Error("The plan for the updater is in a format this program does not know.");
  for (const [key, value] of Object.entries(plan.env)) process.env[key] = value;
  // The updater's own copy has no schema folder beside it; the install's is where the migrations are (the backup records the newest one).
  process.env.TEIRESIAS_MIGRATIONS_DIR = path.join(plan.installDir, "migrations", "postgres");
  const platform = deps.platform ?? process.platform;
  const updates = new Updates({
    dir: plan.layout.dataDir, appRoot: plan.installDir, settingsFile: plan.layout.configFile, env: process.env, version: plan.from, ...deps.updates,
  });
  const ops = realOps({
    layout: plan.layout, installDir: plan.installDir, env: process.env, platform, updates, from: plan.from, platformName: platformName(platform),
    probe: realProbe(), exec: deps.exec, stopMs: plan.stopMs, startMs: plan.startMs,
  });
  const say = deps.say ?? ((line: string): void => void process.stderr.write(`${line}\n`));
  let asked = false;
  const onSignal = (): void => {
    asked = true;
  };
  const signals = deps.signals ?? (platform === "win32" ? (["SIGINT", "SIGTERM", "SIGBREAK", "SIGHUP"] as const) : (["SIGINT", "SIGTERM", "SIGHUP"] as const));
  for (const s of signals) process.on(s, onSignal);
  const cfg: EngineConfig = {
    runId: plan.runId, from: plan.from, to: plan.to, layout: plan.layout, installDir: plan.installDir,
    process: { pid: process.pid, startedAtMs: processStartedAt(), image: path.basename(process.execPath) },
    probe: realProbe(),
    stopAsked: () => asked,
  };
  const updater = new Updater(ops, cfg);
  try {
    const result = plan.kind === "recover" ? await updater.recover() : await updater.run();
    // An update the page started has taken: the skill folders the house recorded are brought to the new program's copy (the terminal does it
    // itself, where it can say what happened). Whatever it does is said in the output file, and cannot change how the update ended.
    if (plan.kind === "update" && plan.via === "page" && result.outcome === "updated") refreshAfterUpdate(plan.layout.dataDir, plan.installDir, (line) => say(`skill: ${line.trim()}`));
    // A refused update writes nothing to the home (not even its progress), so the command that started it is told here.
    if (result.refusals.length > 0) say(`refused: ${result.refusals.map((r) => r.text).join(" ")}`);
    return result.exit;
  } catch (error) {
    // Nothing to recover is not an update, and not a failure to put back: it has its own code, and says so.
    if (error instanceof Error && error.name === "NothingToRecover") {
      say(`nothing-to-recover: ${error.message}`);
      return EXIT_NOTHING_TO_RECOVER;
    }
    if (error instanceof Error && error.name === "UpdaterRunning") {
      say(`refused: ${error.message}`);
      return 1;
    }
    if (error instanceof Error && error.name === "CannotRecover") {
      say(`cannot-recover: ${error.message}`);
      return EXIT_STOPPED_PARTWAY;
    }
    throw error;
  } finally {
    for (const s of signals) process.off(s, onSignal);
    if (plan.task) await (deps.exec ?? realExec)("schtasks.exe", ["/Delete", "/TN", plan.task, "/F"]).catch(() => undefined);
    // This program is a copy made for the update; once it has ended its folder (and the plan it read) go.
    try {
      rmSync(planFile, { force: true });
      // (By the installed program's Node: this copy cannot remove the folder it runs from.)
      const installedNode = path.join(plan.installDir, "runtime", platform === "win32" ? "node.exe" : "node");
      if (existsSync(runnerDirOf(plan.layout.dataDir, plan.runId))) removeWhenFree(runnerDirOf(plan.layout.dataDir, plan.runId), existsSync(installedNode) ? installedNode : process.execPath);
    } catch {
      /* left for the next update's sweep */
    }
  }
}
