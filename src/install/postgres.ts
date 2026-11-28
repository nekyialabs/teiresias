/**
 * The Postgres the Mind owns: a cluster made in the home, run on the loopback address by this process, stopped
 * when it stops.
 *
 *   init     initdb with the builtin C.UTF-8 collation (the same on every OS), scram passwords, the superuser's
 *            password in a 0600 file given to initdb by --pwfile, listening on 127.0.0.1 only, no unix socket.
 *   start    `postgres` as a child of this process, detached from the terminal (so Ctrl-C reaches the Mind, which
 *            then stops Postgres in order) with its output going to a log file, never to this process's pipes: on
 *            Windows `pg_ctl start` holds the caller's stdout open. Ready is when the superuser can log in.
 *            Its cache and index-build room are sized from the machine at each start (./pg-memory), unless the
 *            person set them in postgresql.conf or with ALTER SYSTEM.
 *   stop     `pg_ctl stop -m fast`: a clean shutdown on every OS (killing the child would not be one on Windows).
 *   reclaim  a Postgres an earlier run left behind (the Mind was killed) is stopped before a new one starts, and a
 *            postmaster.pid whose process is gone, or is some other program that was given its number, is removed.
 *            A leftover is only stopped once it has been shown to be ours (pid.ts): called postgres, and answering
 *            to our password on the port its file names.
 *
 * No password is ever on a command line or printed. The superuser's is in the pwfile and read from there.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, appendFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "pg";

import { newSecret, writePrivateFile } from "./envfile";
import { pgProgram } from "./paths";
import type { Layout } from "./paths";
import { memoryArgs } from "./pg-memory";
import { imageNameOf, judgeLeftover, parsePostmasterFile, processIsAlive, type PidProbe } from "./pid";
import { postgresFolder } from "./winpath";
import * as say from "../voice/cli";

export class PostgresError extends Error {}

/** Postgres could not listen because something else already holds the port (chosen free a moment before). */
export class PortTakenError extends PostgresError {}

/** What Postgres writes to its log when the port is taken, on each OS. */
const PORT_TAKEN = /address already in use|could not bind|only one usage of each socket address|could not create any tcp\/ip sockets/i;
export const logSaysPortTaken = (text: string): boolean => PORT_TAKEN.test(text);

/** The superuser every cluster is made with. */
export const PG_SUPERUSER = "postgres";

/** Can this login get in to the Postgres on that port. */
export async function canLogIn(target: { host: string; port: number; user: string; password: string }): Promise<boolean> {
  const client = new Client({
    host: target.host, port: target.port, user: target.user, password: target.password,
    database: "postgres", connectionTimeoutMillis: 3000, application_name: "teiresias-check",
  });
  client.on("error", () => undefined);
  try {
    await client.connect();
    return true;
  } catch {
    return false;
  } finally {
    await client.end().catch(() => undefined);
  }
}

const PROGRAMS = ["postgres", "initdb", "pg_ctl", "pg_dump", "pg_restore"] as const;

export interface PgBundle {
  binDir: string;
  /** "18.6" */
  version: string;
  major: number;
  /** The pgvector the bundle carries ("0.8.7"), or null when no vector.control is beside it. */
  pgvector: string | null;
  program(name: (typeof PROGRAMS)[number] | "psql" | "pg_isready"): string;
}

/** "postgres (PostgreSQL) 18.6" -> "18.6"; null if it is not that. */
export function parsePostgresVersion(text: string): string | null {
  return /\(PostgreSQL\)\s+(\d+(?:\.\d+)*)/.exec(text)?.[1] ?? null;
}

/** The default_version line of pgvector's vector.control. */
export function parseControlVersion(text: string): string | null {
  return /^\s*default_version\s*=\s*'([^']+)'/m.exec(text)?.[1] ?? null;
}

/** Where a bundle keeps extension files: <root>/share/extension, or share/postgresql/extension. */
export function pgvectorVersionOf(binDir: string): string | null {
  const root = path.dirname(binDir);
  for (const candidate of [path.join(root, "share", "extension"), path.join(root, "share", "postgresql", "extension")]) {
    const control = path.join(candidate, "vector.control");
    if (existsSync(control)) return parseControlVersion(readFileSync(control, "utf8"));
  }
  return null;
}

/** The few things a Postgres program needs to start; not this process's whole environment, which may hold other secrets. */
export function toolEnvironment(extra: Record<string, string> = {}): Record<string, string> {
  const allowed = new Set(["path", "systemroot", "windir", "temp", "tmp", "tmpdir", "lang", "lc_all", "tz", "home", "userprofile"]);
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && allowed.has(name.toLowerCase())) out[name] = value;
  }
  return Object.assign(out, extra);
}

export interface ToolResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Run a Postgres program to the end. Output is kept (a little of it); the environment is the minimal one plus `env`. */
export function runTool(
  program: string,
  args: string[],
  options: { env?: Record<string, string>; timeoutMs?: number } = {},
): Promise<ToolResult> {
  return new Promise((resolve, reject) => {
    let child: ChildProcess;
    try {
      child = spawn(program, args, { env: toolEnvironment(options.env), stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    } catch (error) {
      reject(new PostgresError(say.PG_COULD_NOT_RUN(path.basename(program), (error as NodeJS.ErrnoException).code ?? "error")));
      return;
    }
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < 8000) stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < 8000) stderr += chunk.toString("utf8");
    });
    const timer = options.timeoutMs
      ? setTimeout(() => {
          child.kill();
          reject(new PostgresError(say.PG_TOO_SLOW(path.basename(program))));
        }, options.timeoutMs)
      : null;
    child.once("error", (error) => {
      if (timer) clearTimeout(timer);
      reject(new PostgresError(say.PG_COULD_NOT_RUN(path.basename(program), (error as NodeJS.ErrnoException).code ?? "error")));
    });
    child.once("exit", (code) => {
      if (timer) clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

/** Look at a bundle: every program is there and `postgres --version` answers. Throws a plain PostgresError if not. */
export async function openBundle(binDir: string, platform: NodeJS.Platform = process.platform): Promise<PgBundle> {
  const missing = PROGRAMS.filter((name) => !existsSync(pgProgram(binDir, name, platform)));
  if (missing.length) throw new PostgresError(say.PG_FOLDER_INCOMPLETE(binDir, missing));
  const result = await runTool(pgProgram(binDir, "postgres", platform), ["--version"], { timeoutMs: 20_000 });
  const version = parsePostgresVersion(result.stdout);
  if (result.code !== 0 || !version) throw new PostgresError(say.PG_NO_VERSION(binDir));
  return {
    binDir,
    version,
    major: Number(version.split(".")[0]),
    pgvector: pgvectorVersionOf(binDir),
    program: (name) => pgProgram(binDir, name, platform),
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** A wait that does not keep the process alive when the thing it was racing finishes first. */
const patience = (ms: number) => new Promise<"late">((resolve) => setTimeout(() => resolve("late"), ms).unref());

/** The last few lines of a log, for an error that has to say why Postgres did not start. */
function tailOf(file: string, lines = 6): string {
  try {
    return readFileSync(file, "utf8").trimEnd().split(/\r?\n/).slice(-lines).join("\n");
  } catch {
    return "";
  }
}

/** What was written to a log after it was `from` bytes long. */
function logSince(file: string, from: number): string {
  try {
    return readFileSync(file, "utf8").slice(from);
  } catch {
    return "";
  }
}

export class PostgresManager {
  private child: ChildProcess | null = null;
  private childExited: Promise<void> | null = null;
  private port: number | null = null;
  /** The data folder as Postgres's programs are told it (see winpath.ts); the real path until it has been worked out. */
  private dataArg: string | null = null;

  constructor(
    readonly layout: Layout,
    readonly bundle: PgBundle,
    private readonly probe?: PidProbe,
    /** How long a leftover that is called postgres but does not answer is given before it is refused. */
    private readonly settleSeconds = 10,
  ) {}

  /** What is asked of a leftover to tell whether it is ours: the real thing unless a test supplies one. */
  private leftoverProbe(): PidProbe {
    return this.probe ?? {
      alive: processIsAlive,
      imageName: (pid) => imageNameOf(pid),
      canLogIn: (port) => canLogIn({ host: "127.0.0.1", port, user: PG_SUPERUSER, password: this.superuserPassword() }),
    };
  }

  /** The home's Postgres folder as the programs are to be told it: the data folder and the password file in it. */
  private async programPaths(): Promise<{ data: string; pwfile: string }> {
    mkdirSync(this.layout.pgDir, { recursive: true, mode: 0o700 });
    const dir = await postgresFolder(this.layout.pgDir);
    this.dataArg = path.join(dir, path.basename(this.layout.pgData));
    return { data: this.dataArg, pwfile: path.join(dir, path.basename(this.layout.pgPasswordFile)) };
  }

  /** A cluster is already made here. */
  hasCluster(): boolean {
    return existsSync(path.join(this.layout.pgData, "PG_VERSION"));
  }

  /** The major version the cluster was made with, or null. */
  clusterMajor(): number | null {
    try {
      const major = Number(readFileSync(path.join(this.layout.pgData, "PG_VERSION"), "utf8").trim());
      return Number.isInteger(major) ? major : null;
    } catch {
      return null;
    }
  }

  superuserPassword(): string {
    return readFileSync(this.layout.pgPasswordFile, "utf8").trim();
  }

  get runningPort(): number | null {
    return this.child ? this.port : null;
  }

  /**
   * The cache and index-build room for this machine (./pg-memory), as `-c` arguments: none for a setting the
   * person has made in postgresql.conf or postgresql.auto.conf (ALTER SYSTEM). A file that cannot be read counts
   * as setting nothing.
   */
  private memorySettings(): string[] {
    const confs: string[] = [];
    for (const name of ["postgresql.conf", "postgresql.auto.conf"]) {
      try {
        confs.push(readFileSync(path.join(this.layout.pgData, name), "utf8"));
      } catch {
        /* not there, or not readable: nothing set in it */
      }
    }
    return memoryArgs(os.totalmem(), confs);
  }

  /** Make the cluster. Refuses to touch one that is there. */
  async init(): Promise<void> {
    const { layout, bundle } = this;
    if (this.hasCluster()) throw new PostgresError(say.PG_CLUSTER_EXISTS);
    if (existsSync(layout.pgData) && statSync(layout.pgData).isDirectory()) {
      // An init that died before PG_VERSION was written leaves a folder initdb would refuse; it is ours, so it goes.
      rmSync(layout.pgData, { recursive: true, force: true });
    }
    mkdirSync(layout.pgDir, { recursive: true, mode: 0o700 });
    // The password exists as a file before initdb is asked to read it, and is kept if init has to be run again.
    if (!existsSync(layout.pgPasswordFile)) writePrivateFile(layout.pgPasswordFile, `${newSecret(24)}\n`);
    const given = await this.programPaths();
    const result = await runTool(
      bundle.program("initdb"),
      [
        "-D", given.data, "-U", PG_SUPERUSER, `--pwfile=${given.pwfile}`,
        "-A", "scram-sha-256", "-E", "UTF8", "--locale=C", "--locale-provider=builtin", "--builtin-locale=C.UTF-8", "--no-instructions",
      ],
      { timeoutMs: 120_000 },
    );
    if (result.code !== 0) {
      throw new PostgresError(say.PG_INITDB_FAILED((result.stderr.trim().split(/\r?\n/).pop() ?? "").slice(0, 240)));
    }
    appendFileSync(
      path.join(layout.pgData, "postgresql.conf"),
      [
        "",
        "# Added by Teiresias: this cluster is for this machine only.",
        "listen_addresses = '127.0.0.1'",
        "unix_socket_directories = ''",
        "password_encryption = 'scram-sha-256'",
        "",
      ].join("\n"),
    );
    try {
      chmodSync(layout.pgData, 0o700);
    } catch {
      /* the OS has no modes */
    }
  }

  /**
   * A Postgres left over from an earlier run: shown to be ours, then stopped cleanly. A postmaster.pid whose process
   * is gone, or is some other program that has been given its number, is removed and nothing is stopped. One that is
   * called postgres but does not answer to our password is given a few seconds (it may be starting or shutting down)
   * and then refused, not guessed at. Returns what was done.
   */
  async reclaim(): Promise<"none" | "stale" | "stopped"> {
    const pidFile = path.join(this.layout.pgData, "postmaster.pid");
    if (!existsSync(pidFile)) return "none";
    const found = parsePostmasterFile(readFileSync(pidFile, "utf8"));
    if (!found) {
      rmSync(pidFile, { force: true });
      return "stale";
    }
    const probe = this.leftoverProbe();
    let verdict = await judgeLeftover(found, probe);
    for (let waited = 0; verdict === "unsure" && waited < this.settleSeconds; waited++) {
      await sleep(1000);
      verdict = await judgeLeftover(found, probe);
    }
    if (verdict === "stale") {
      rmSync(pidFile, { force: true });
      return "stale";
    }
    if (verdict === "unsure") throw new PostgresError(say.PG_LEFTOVER_UNSURE(found.pid));
    const stopped = await this.pgCtlStop();
    if (!stopped && probe.alive(found.pid)) throw new PostgresError(say.PG_LEFTOVER_STUCK(found.pid));
    rmSync(pidFile, { force: true });
    return "stopped";
  }

  private async pgCtlStop(): Promise<boolean> {
    const given = await this.programPaths();
    const result = await runTool(this.bundle.program("pg_ctl"), ["stop", "-D", given.data, "-m", "fast", "-w", "-t", "60"], { timeoutMs: 90_000 });
    return result.code === 0;
  }

  /** Start Postgres on `port` and wait until the superuser can log in. A port that turns out to be taken throws PortTakenError. */
  async start(port: number, timeoutMs = 90_000): Promise<void> {
    if (this.child) throw new PostgresError(say.PG_ALREADY_RUNNING_HERE);
    // A start is a new attempt: what an earlier, failed one left behind (its child exiting on its own) is not this one's.
    this.exitedOnItsOwn = false;
    const { layout, bundle } = this;
    if (!this.hasCluster()) throw new PostgresError(say.PG_NO_CLUSTER);
    const major = this.clusterMajor();
    if (major !== null && major !== bundle.major) throw new PostgresError(say.PG_MAJOR_MISMATCH(major, bundle.major));
    await this.reclaim();
    const given = await this.programPaths();

    let logFrom = 0;
    try {
      logFrom = statSync(layout.pgLog).size;
    } catch {
      /* no log yet */
    }
    const fd = openSync(layout.pgLog, "a", 0o600);
    let child: ChildProcess;
    try {
      child = spawn(bundle.program("postgres"), ["-D", given.data, "-p", String(port), ...this.memorySettings()], {
        // Off Windows: its own session, so a Ctrl-C in the terminal reaches the Mind and not Postgres. On Windows
        // "detached" would leave Postgres with no console at all, and the dozen processes it starts for itself would
        // each open a console window of their own, whatever windowsHide says. There windowsHide gives it a private,
        // hidden console, which is also why a Ctrl-C in the person's console does not reach it. The other effect of
        // not being detached on Windows: Node puts its children in a job that ends with it, so a Mind that is killed
        // outright takes its Postgres down with it (abruptly: the next start recovers it from its log, as after a
        // power cut) instead of leaving it running. Elsewhere a killed Mind leaves Postgres up, and reclaim() deals with it.
        detached: process.platform !== "win32",
        stdio: ["ignore", fd, fd],
        windowsHide: true,
        env: toolEnvironment(),
      });
    } finally {
      closeSync(fd);
    }
    this.child = child;
    this.port = port;
    let spawnError: Error | null = null;
    this.childExited = new Promise<void>((resolve) => {
      child.once("error", (error) => {
        spawnError = error;
        resolve();
      });
      child.once("exit", () => resolve());
    });
    void this.childExited.then(() => {
      if (this.child === child) this.exitedOnItsOwn = true;
    });
    try {
      await this.waitReady(port, timeoutMs, () => spawnError, logFrom);
    } catch (error) {
      await this.stop().catch(() => undefined);
      throw error;
    }
  }

  /** Set once the child has exited without being asked to; the Mind watches it. */
  exitedOnItsOwn = false;

  /** Resolves when the child exits. */
  get exited(): Promise<void> {
    return this.childExited ?? Promise.resolve();
  }

  private async waitReady(port: number, timeoutMs: number, spawnError: () => Error | null, logFrom: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    const password = this.superuserPassword();
    for (;;) {
      const failed = spawnError();
      if (failed) throw new PostgresError(say.PG_COULD_NOT_RUN("postgres", (failed as NodeJS.ErrnoException).code ?? "error"));
      if (this.exitedOnItsOwn || this.child?.exitCode != null) {
        if (logSaysPortTaken(logSince(this.layout.pgLog, logFrom))) throw new PortTakenError(say.PG_PORT_TAKEN(port));
        // Windows: Postgres will not run in a process that has administrator rights (a terminal opened "as administrator").
        if (/administrative permissions/i.test(logSince(this.layout.pgLog, logFrom))) throw new PostgresError(say.PG_NOT_AS_ADMIN);
        throw new PostgresError(say.PG_STOPPED_WHILE_STARTING(this.layout.pgLog, tailOf(this.layout.pgLog)));
      }
      const client = new Client({
        host: "127.0.0.1", port, user: PG_SUPERUSER, password, database: "postgres", connectionTimeoutMillis: 3000, application_name: "teiresias-start",
      });
      client.on("error", () => undefined);
      try {
        await client.connect();
        await client.end().catch(() => undefined);
        return;
      } catch (error) {
        await client.end().catch(() => undefined);
        const code = (error as { code?: string }).code;
        // Refused and "starting up" mean not yet. A refused password means this is not our cluster, or the pwfile was changed.
        if (code === "28P01" || code === "28000") throw new PostgresError(say.PG_PASSWORD_REFUSED);
        if (Date.now() >= deadline) {
          throw new PostgresError(say.PG_NOT_READY(Math.round(timeoutMs / 1000), this.layout.pgLog, tailOf(this.layout.pgLog)));
        }
        await sleep(250);
      }
    }
  }

  /** Stop it with a fast shutdown and wait for the process to go. Safe to call twice, or when it never started. */
  async stop(): Promise<void> {
    const child = this.child;
    if (!child) return;
    this.child = null;
    if (child.exitCode === null && child.signalCode === null) {
      await this.pgCtlStop().catch(() => false);
      const gone = await Promise.race([this.childExited, patience(15_000)]);
      if (gone === "late") {
        try {
          child.kill();
        } catch {
          /* already gone */
        }
        await Promise.race([this.childExited, patience(5000)]);
      }
    }
    this.childExited = null;
  }

  /** The same, from a place that cannot wait (a process 'exit' handler): synchronous, best effort. */
  stopNow(): void {
    if (!this.child) return;
    this.child = null;
    try {
      spawnSync(this.bundle.program("pg_ctl"), ["stop", "-D", this.dataArg ?? this.layout.pgData, "-m", "fast", "-w", "-t", "30"], {
        env: toolEnvironment(), stdio: "ignore", windowsHide: true, timeout: 40_000,
      });
    } catch {
      /* nothing more can be done */
    }
  }

  /** The superuser's connection to the cluster, for the provisioner. */
  adminConnection(port: number): { host: string; port: number; user: string; password: string } {
    return { host: "127.0.0.1", port, user: PG_SUPERUSER, password: this.superuserPassword() };
  }
}
