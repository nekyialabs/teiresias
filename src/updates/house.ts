/**
 * The running house, as the update meets it: how it was started, stopping it and starting it again the way it was, and
 * asking whether it and every mind in it answer.
 *
 * How it was running is written in the instance lock by the Mind itself (install/instance.ts `how`), because only the Mind
 * knows: under a service (systemd, launchd, the Windows supervisor), in a terminal someone is at, or in the background (a script,
 * nohup, a test). The update leaves it the same way afterwards:
 *
 *   service     stopped by the same polite request `teiresias stop` makes (a clean stop, which no supervisor restarts), and started
 *               again through the service (systemctl, launchctl, the scheduled task)
 *   background  stopped the same way, started again as a background program of the new install
 *   none        not running: it is started for the check and stopped again
 *   terminal    never touched: the person who started it is at that terminal
 *
 * A clean stop is what holds the supervisor: systemd (Restart=on-failure), launchd (KeepAlive after an unsuccessful exit)
 * and the Windows supervisor (src/service/supervisor.ts) all treat exit 0 as "stopped on purpose" and leave it stopped. And the
 * updater holds the home's lock while the house is down, so a `teiresias start` from anywhere is refused.
 */
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync } from "node:fs";
import path from "node:path";

import { readMigrationFiles } from "../db/migrate";
import { MindRegistry } from "../minds/registry";
import { appliedVersions, checkMigrations } from "../install/doctor";
import { isExternal, loadHouseConfig, loginsOf, runtimeConfig, runtimeSettings, type MindLogin } from "../install/house-config";
import { clearStopRequest, liveHolder, readLock, requestStop, stopRequested, type LockInfo } from "../install/instance";
import { mindLabels, registryNames } from "../install/labels";
import type { Layout } from "../install/paths";
import { PostgresManager, type PgBundle } from "../install/postgres";
import { readState } from "../install/state";
import type { PgTarget } from "../install/target";
import { controlFileOf, pidFileOf, supervisorAlive, writeControl } from "../service/control";
import { LAUNCHD_LABEL, TASK_NAME, UNIT_NAME } from "../service/plan";
import type { Exec } from "../service/run";
import type { HouseMode, ServiceKind } from "./files";
import { scrubLine } from "./update-log";

export type Environment = Record<string, string | undefined>;

/** How this Mind was started, for the lock it takes. */
export function howIWasStarted(env: Environment, tty: boolean): "service" | "terminal" | "background" {
  // systemd sets INVOCATION_ID for every unit; launchd sets XPC_SERVICE_NAME to the job's label; our own Windows supervisor says so.
  if (env.INVOCATION_ID || env.TEIRESIAS_SUPERVISED === "1" || env.XPC_SERVICE_NAME === LAUNCHD_LABEL) return "service";
  return tty ? "terminal" : "background";
}

export type HouseNow = "none" | "service" | "background" | "terminal" | "unknown" | { busyWith: string };

/**
 * What is running in this home right now. `self` is the process asking when it is the house itself (the server answering the Update
 * page): a lock its own process holds is judged a leftover by liveHolder (a process is never "another one" to itself), and a house that
 * took itself for nothing would go and "stop a leftover Postgres" that is its own.
 */
export function houseNow(layout: Layout, self: number | null = null): { now: HouseNow; holder: LockInfo | null } {
  const mine = self !== null ? readLock(layout.lockFile) : null;
  const holder = mine && mine.pid === self ? mine : liveHolder(layout.lockFile);
  if (!holder) return { now: "none", holder: null };
  if (holder.by !== "start") return { now: { busyWith: holder.by === "update" ? "an update" : holder.by === "backup" ? "a backup" : holder.by }, holder };
  if (holder.how === "service") return { now: "service", holder };
  if (holder.how === "background") return { now: "background", holder };
  if (holder.how === "terminal") return { now: "terminal", holder };
  return { now: "unknown", holder };
}

export const modeOf = (now: HouseNow): HouseMode => (now === "service" ? "service" : now === "background" ? "background" : "none");

// ─── The service ────────────────────────────────────────────────────────────────

/** Which service the house is under, from the files the installers write. `null` when none is registered where this looks. */
export function serviceKindOf(platform: NodeJS.Platform, userHome: string, exists: (file: string) => boolean = existsSync): ServiceKind | null {
  if (platform === "win32") return "windows";
  if (platform === "darwin") return exists(path.posix.join(userHome, "Library", "LaunchAgents", `${LAUNCHD_LABEL}.plist`)) ? "macos" : null;
  if (exists(path.posix.join(userHome, ".config", "systemd", "user", UNIT_NAME))) return "linux-user";
  if (exists(`/etc/systemd/system/${UNIT_NAME}`)) return "linux-system";
  return null;
}

/** The command that starts the service. */
export function serviceStart(kind: ServiceKind, uid: number | undefined): { command: string; args: string[] } {
  switch (kind) {
    case "linux-user": return { command: "systemctl", args: ["--user", "start", UNIT_NAME] };
    case "linux-system": return { command: "systemctl", args: ["start", UNIT_NAME] };
    case "macos": return { command: "launchctl", args: ["kickstart", `gui/${uid ?? 501}/${LAUNCHD_LABEL}`] };
    case "windows": return { command: "schtasks.exe", args: ["/Run", "/TN", TASK_NAME] };
  }
}

// ─── Waiting ────────────────────────────────────────────────────────────────────

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function until(probe: () => boolean | Promise<boolean>, ms: number, every = 200): Promise<boolean> {
  const deadline = Date.now() + ms;
  for (;;) {
    if (await probe()) return true;
    if (Date.now() >= deadline) return false;
    await sleep(every);
  }
}

/**
 * The environment a house is started in by the updater (not through a service): this process's own, without what only the program that
 * started `this` process should hand on. The folder of the schema files names where the program that ran the command was (the old one,
 * which the update may be about to move); a house finds its own beside itself. And the marks of a service manager are the service's:
 * a house the updater starts itself is not under it, and must not say so in its lock.
 */
export function houseEnvironment(env: Environment): Environment {
  const out = { ...env };
  for (const name of ["TEIRESIAS_MIGRATIONS_DIR", "INVOCATION_ID", "TEIRESIAS_SUPERVISED", "XPC_SERVICE_NAME"]) delete out[name];
  return out;
}

export class HouseError extends Error {
  constructor(readonly code: "stop" | "start" | "health" | "busy", message: string) {
    super(message);
    this.name = "HouseError";
  }
}

export interface StopOptions {
  /** How long the house gets to stop. */
  timeoutMs: number;
  /** How long a request may sit unheard before nothing is taken to be listening. */
  hearMs?: number;
  bundle: PgBundle | null;
}

/**
 * Stop the Mind the polite way (the request file `teiresias stop` writes) and wait until it has let go of the lock, its Postgres is
 * down, and (on Windows, where a supervisor is a program running from the install folder) the supervisor has ended too.
 */
export async function stopHouse(layout: Layout, o: StopOptions): Promise<void> {
  const holder = liveHolder(layout.lockFile);
  if (holder) {
    if (holder.by !== "start") throw new HouseError("busy", `Something else is using the house (${holder.by}).`);
    requestStop(layout.stopFile);
    const hear = o.hearMs ?? 20_000;
    const started = Date.now();
    const gone = await until(() => {
      if (!liveHolder(layout.lockFile)) return true;
      if (Date.now() - started > hear && stopRequested(layout.stopFile)) throw new HouseError("stop", "The house did not hear the request to stop (nothing was listening for it).");
      return false;
    }, o.timeoutMs);
    if (!gone) {
      clearStopRequest(layout.stopFile);
      throw new HouseError("stop", `The house did not stop within ${Math.round(o.timeoutMs / 1000)} seconds.`);
    }
  }
  // Postgres goes with the Mind; a leftover (the Mind was killed) is put away, as `teiresias stop` does.
  const state = readState(layout.stateFile);
  if (state?.initialized && o.bundle && existsSync(layout.pgData) && existsSync(path.join(layout.pgData, "postmaster.pid"))) {
    const down = await until(() => !existsSync(path.join(layout.pgData, "postmaster.pid")), 15_000);
    if (!down) await new PostgresManager(layout, o.bundle).reclaim().catch(() => undefined);
  }
  if (supervisorAlive(pidFileOf(layout.dataDir))) {
    writeControl(controlFileOf(layout.dataDir), "exit");
    if (!(await until(() => !supervisorAlive(pidFileOf(layout.dataDir)), 60_000))) {
      throw new HouseError("stop", "The service's supervisor did not end, so the program's folder is still in use.");
    }
  }
}

export interface StartOptions {
  mode: HouseMode;
  service: ServiceKind | null;
  /** The program to start in the background: the install's own Node and cli.mjs. */
  node: string;
  cli: string;
  env: Environment;
  exec: Exec;
  /** Where a background start writes what the Mind says. */
  outputFile: string;
  timeoutMs: number;
  uid?: number;
}

export interface Started {
  /** The program was started here (not through the service): it is this update's to stop again if the house was not running. */
  child: { pid: number | undefined } | null;
}

/** Start the house the way it was running; returns when it holds the lock and answers /health, or throws. */
export async function startHouse(layout: Layout, o: StartOptions): Promise<Started> {
  let child: Started["child"] = null;
  let exitedEarly: number | null | undefined;
  if (o.mode === "service" && o.service) {
    const step = serviceStart(o.service, o.uid);
    const result = await o.exec(step.command, step.args);
    if (result.code !== 0) throw new HouseError("start", `The service could not be started (${step.command} said: ${result.out.split("\n")[0].slice(0, 200) || `exit ${result.code}`}).`);
  } else {
    mkdirSync(path.dirname(o.outputFile), { recursive: true });
    const fd = openSync(o.outputFile, "a");
    try {
      const started = spawn(o.node, [o.cli, "start"], {
        env: { ...houseEnvironment(o.env), ...(layout.overridden ? { TEIRESIAS_HOME: layout.dataDir } : {}) },
        stdio: ["ignore", fd, fd],
        // In the home, not wherever the updater happens to be: a program's working folder cannot be removed while it runs, and the updater's own
        // folder (a copy, in the home) is to be removed once it has ended.
        cwd: layout.dataDir,
        windowsHide: true,
        // Detached on every system: on Windows libuv ends a child that is not detached when its parent ends, and this house has to go on
        // running when the updater that started it has done (see runner.ts). Everything it runs in turn is started hidden.
        detached: true,
      });
      started.on("error", () => (exitedEarly = null));
      started.once("exit", (code) => (exitedEarly = code));
      started.unref();
      child = { pid: started.pid };
    } finally {
      closeSync(fd);
    }
  }
  const up = await until(async () => {
    const holder = liveHolder(layout.lockFile);
    if (!holder || holder.by !== "start") {
      // A house started here that has ended without ever holding the lock is not coming: its own last words are the reason.
      if (exitedEarly !== undefined) throw new HouseError("start", `The house ended as it started (exit ${exitedEarly ?? "?"}): ${lastWords(o.outputFile)}`);
      return false;
    }
    return (await serverAnswers(layout)).ok;
  }, o.timeoutMs, 500);
  if (!up) throw new HouseError("start", `The house did not answer within ${Math.round(o.timeoutMs / 1000)} seconds of being started.`);
  return { child };
}

/**
 * The last line the house wrote to its output file (what it says on the way up and when it cannot), cleaned like a database error: this
 * goes into the progress file, the update log and the Update page, and a line the house wrote can quote a value a mind wrote.
 */
export function lastWords(file: string): string {
  try {
    const lines = readFileSync(file, "utf8").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    return lines.length === 0 ? "it said nothing" : scrubLine(lines[lines.length - 1]);
  } catch {
    return "it said nothing";
  }
}

/** Does the server answer on its port. */
export async function serverAnswers(layout: Layout, fetcher: typeof fetch = fetch): Promise<{ ok: boolean; port: number | null }> {
  let port: number | null = null;
  try {
    port = readState(layout.stateFile)?.serverPort ?? null;
  } catch {
    return { ok: false, port: null };
  }
  if (port === null) return { ok: false, port };
  try {
    const answer = await fetcher(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(3000) });
    return { ok: answer.status === 200, port };
  } catch {
    return { ok: false, port };
  }
}

// ─── Who is in the house ────────────────────────────────────────────────────────

export interface RosterMind {
  slug: string;
  label: string;
  source: "settings" | "registry";
  login: MindLogin;
}

/** Every mind of the house with its login, as the running house and `backup` list them. Needs Postgres's address. */
export function rosterOf(layout: Layout, target: Pick<PgTarget, "host" | "port">): RosterMind[] {
  const entries = loadHouseConfig(layout);
  const state = readState(layout.stateFile);
  if (!state) return [];
  const registry = new MindRegistry(layout.dataDir).load().minds.filter((m) => m.status !== "deleting");
  const labels = mindLabels(entries, registryNames(layout.dataDir));
  const settings = runtimeSettings({ layout, state: { ...state, pgPort: target.port }, entries, adminPassword: null, pgBinDir: null, assetsDir: null });
  const out: RosterMind[] = loginsOf(runtimeConfig(settings)).map((login) => ({
    slug: login.slug, label: labels.of(login.slug), source: "settings" as const, login: { ...login, host: target.host, port: target.port },
  }));
  for (const mind of registry) {
    out.push({
      slug: mind.slug, label: labels.of(mind.slug), source: "registry",
      login: { slug: mind.slug, host: target.host, port: target.port, database: mind.database.name, user: mind.database.role, password: mind.database.password },
    });
  }
  return out;
}

export interface HealthReport {
  ok: boolean;
  /** One plain sentence about the first thing wrong, or null. */
  problem: string | null;
  minds: Array<{ slug: string; label: string; ok: boolean; problem: string | null }>;
}

export interface HealthOptions {
  /** The migration files of the program whose health this is (the installed ones, or the new ones). */
  migrationsDir: string;
  /** Postgres's address: the cluster is up. */
  target: Pick<PgTarget, "host" | "port">;
  /** Also ask the server: it answers, and every mind is served and readable through it. */
  server: boolean;
  fetcher?: typeof fetch;
}

/**
 * Does the house answer. Every mind: it can be logged in to, and its migrations are all applied and all known (what `doctor` checks);
 * and, with a server, the server answers and serves each mind (an admin read of the mind, the same one the dashboard makes to draw it).
 */
export async function checkHealth(layout: Layout, o: HealthOptions): Promise<HealthReport> {
  const files = readMigrationFiles(o.migrationsDir);
  const roster = rosterOf(layout, o.target);
  const minds: HealthReport["minds"] = [];
  const entries = loadHouseConfig(layout);
  let serverProblem: string | null = null;
  if (o.server) {
    const answer = await serverAnswers(layout, o.fetcher);
    if (!answer.ok) serverProblem = "the server does not answer";
  }
  for (const mind of roster) {
    let problem: string | null = null;
    const applied = await appliedVersions(mind.login);
    if (applied === "no-login") problem = "it cannot be logged in to";
    else if (applied === "no-table") problem = "its database has no record of its changes";
    else {
      const check = checkMigrations(mind.label, applied, files);
      if (check.status !== "ok") problem = check.status === "fail" ? "its database has changes this version doesn't know" : "some database changes are not applied";
    }
    if (!problem && o.server && !serverProblem) {
      problem = await askServerAbout(readState(layout.stateFile)?.serverPort, entries.ADMIN_KEY, mind.slug, o.fetcher ?? fetch);
    }
    minds.push({ slug: mind.slug, label: mind.label, ok: problem === null, problem });
  }
  const bad = minds.find((m) => !m.ok);
  const problem = serverProblem ?? (bad ? `${bad.label}: ${bad.problem}` : null);
  return { ok: problem === null, problem, minds };
}

/** The server's own answer about one mind (an admin read of it, the one the dashboard makes to draw it): null when it answers as it should, else a few words. A mind that could not be asked is never one that answered. */
export async function askServerAbout(port: number | undefined, adminKey: string | undefined, slug: string, fetcher: typeof fetch): Promise<string | null> {
  // A mind that could not be asked is not a mind that answered.
  if (!port) return "there is no port to ask the server on";
  if (!adminKey) return "there is no admin key in the house's settings to ask the server with";
  try {
    const answer = await fetcher(`http://127.0.0.1:${port}/api/admin/minds/${encodeURIComponent(slug)}`, {
      headers: { Authorization: `Bearer ${adminKey}` },
      signal: AbortSignal.timeout(8000),
    });
    if (answer.status !== 200) return `the server answered ${answer.status} about it`;
    const body = (await answer.json()) as { status?: string; switchesError?: string };
    if (body.status === "unavailable") return "the server is not serving it";
    if (body.switchesError) return "the server could not read it";
    return null;
  } catch {
    return "the server did not answer about it";
  }
}

/** The addresses of a Postgres the house owns, once it is up: from the state file. */
export function pgAddress(layout: Layout, entries?: Record<string, string>): { host: string; port: number } | null {
  const e = entries ?? (existsSync(layout.configFile) ? loadHouseConfig(layout) : {});
  if (isExternal(e)) return { host: e.LOCAL_POSTGRES_HOST || "127.0.0.1", port: Number(e.LOCAL_POSTGRES_PORT || 5432) };
  const state = readState(layout.stateFile);
  return state ? { host: "127.0.0.1", port: state.pgPort } : null;
}
