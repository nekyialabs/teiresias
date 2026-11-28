/**
 * The files an update leaves in the home, in updates/:
 *
 *   progress.json   what the page and the terminal show while it runs: the steps, which is done, how long each took, how
 *                   it ended. Public in shape (no path, no secret): the admin route serves it as it is.
 *   journal.json    what the updater needs to put things back: the folders it moved, how the house was running, which
 *                   minds' databases it touched. Private (it has paths), never served.
 *   update.lock     who is updating now: its process number and when that process began, so a dead updater is told from
 *                   a live one by the process and not by how old the file is.
 *   hold.json       written when putting the old version back failed too: the house will not start until a person has
 *                   looked (guard.ts says what to do).
 *   <time>-<from>-to-<to>.log   the log of one update (update-log.ts).
 *
 * Every write is a whole file written beside and renamed over, so a reader never sees half of one.
 */
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import path from "node:path";

import type { Layout } from "../install/paths";

export const UPDATES_DIR = "updates";
export const PROGRESS_FILE = "progress.json";
export const JOURNAL_FILE = "journal.json";
export const LOCK_FILE = "update.lock";
export const HOLD_FILE = "hold.json";

export const updatesDirOf = (home: string): string => path.join(home, UPDATES_DIR);
export const fileIn = (home: string, name: string): string => path.join(updatesDirOf(home), name);

// ─── Writing and reading whole files ────────────────────────────────────────────

const sleepSync = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

/** Write `text` to `file` and make the system put it on the disk before this returns (a power cut after it cannot leave an empty file). */
function writeDurably(file: string, text: string, flag: "w" | "wx" = "w"): void {
  const fd = openSync(file, flag, 0o600);
  try {
    writeSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** The folder's own entry for a file that was just renamed into it: put on the disk where the system lets a folder be (Windows does not, and says so by throwing, which is quietly skipped). */
function syncFolder(dir: string): void {
  try {
    const fd = openSync(dir, "r");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch {
    /* a folder cannot be opened for this here: the file itself was synced */
  }
}

/**
 * Write `text` to `file` whole: to a temporary file beside it, synced to the disk, then renamed over, and the folder synced where the
 * system allows. A reader never sees half of one, and a crash or a power cut leaves the old file or the new one, never an empty one.
 * On Windows a file that something else has open (a virus scanner looking at what was just written, a reader) cannot be replaced for a
 * moment, so the rename is tried again for up to five seconds before it is given up, and then it throws: the journal, the lock and the hold
 * are never written in place, because a write in place can be torn. The progress file (which only the page and the terminal read, and a torn
 * copy of which is read as absent) may ask for the last resort of writing it where it is, `inPlaceIfHeld`.
 */
export function writeWhole(file: string, text: string, o: { inPlaceIfHeld?: boolean } = {}): void {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  writeDurably(temp, text, "wx");
  let last: unknown;
  for (let attempt = 0; attempt < 200; attempt++) {
    try {
      renameSync(temp, file);
      syncFolder(path.dirname(file));
      return;
    } catch (error) {
      last = error;
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES") break;
      sleepSync(25);
    }
  }
  if (!o.inPlaceIfHeld) {
    rmSync(temp, { force: true });
    throw last;
  }
  // The file is held by something that will not let go of it (it can be written to, if not replaced): the last resort, for a file whose torn copy
  // harms nothing, is to write it where it is.
  try {
    writeDurably(file, text);
    rmSync(temp, { force: true });
    return;
  } catch {
    rmSync(temp, { force: true });
    throw last;
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/** What a file holds: not there at all, understood as JSON, or there and not JSON (empty, cut short, garbage) or not readable. */
export type Inspected<T> = { state: "absent" } | { state: "ok"; value: T } | { state: "unreadable"; why: string };

/**
 * Read a JSON file and tell "it is not there" from "it is there and cannot be understood": the two are not the same thing, and the second
 * must never be taken for the first (an update's lock, journal or hold that is empty or torn is an update that cannot be told about, not
 * "no update"). A file that does not parse is read again a few times first, in case what was seen was a write that was just being made.
 */
function readJsonState(file: string): Inspected<unknown> {
  for (let attempt = 0; attempt < 5; attempt++) {
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { state: "absent" };
      return { state: "unreadable", why: (error as NodeJS.ErrnoException).code ?? "it could not be read" };
    }
    try {
      return { state: "ok", value: JSON.parse(text) };
    } catch {
      if (attempt < 4) sleepSync(30);
      else return { state: "unreadable", why: text.trim() === "" ? "it is empty" : "it is not in a form this program understands" };
    }
  }
  return { state: "unreadable", why: "it could not be read" };
}

function readJson(file: string): unknown {
  const r = readJsonState(file);
  return r.state === "ok" ? r.value : null;
}

function inspect<T>(file: string, shape: (raw: unknown) => T | null): Inspected<T> {
  const r = readJsonState(file);
  if (r.state !== "ok") return r;
  const value = shape(r.value);
  return value === null ? { state: "unreadable", why: "it is not in a form this program understands" } : { state: "ok", value };
}

// ─── The progress ───────────────────────────────────────────────────────────────

export type StepKind = "forward" | "back";
export type StepState = "pending" | "running" | "done" | "failed";

export interface ProgressStep {
  /** "backup", "download", "pause", "place", "database:WREN", "restart", "wake"; and for putting back "put-back", "restore", "restart-back". */
  id: string;
  kind: StepKind;
  /** What it says while it is being done, when it is done, and when it failed. */
  doing: string;
  done: string;
  failed: string;
  /** A few words under it on the page ("58 MB · both checked · before-3.2.0"). */
  detail: string | null;
  /** What the terminal prints (before the time) when it is done, and the few words in brackets after it. */
  line: string;
  short: string | null;
  state: StepState;
  /** Milliseconds it took; null until it ends. */
  ms: number | null;
}

export type Outcome = "updated" | "failed" | "put-back" | "put-back-failed";

export interface ProgressResult {
  outcome: Outcome;
  at: string;
  /** The whole run, and how long the minds were paused, in milliseconds. */
  totalMs: number;
  pausedMs: number | null;
  /** One plain sentence. */
  summary: string;
  /** What Postgres or the operating system said, as it came (cleaned of anything a mind wrote), or null. */
  error: { step: string; text: string } | null;
  /** The backup's name ("before-3.2.0"), or null if none was made. */
  backup: string | null;
  /**
   * What became of the programs kept by EARLIER updates (an update that took keeps only the one it replaced, so at most one stays): removed,
   * not yet (something that runs from it is still going, and a program of its own removes it as soon as that has ended), or not removed. Null when there was none.
   */
  oldRemoved: boolean | "later" | null;
  /** The name of the folder beside the install that keeps the program this update replaced (`<install>.previous-<version>`) until the next update, or null when none is kept. Absent in results written before programs were kept. */
  kept?: string | null;
  /** A put-back after the new version had been running: what it was given to write in those moments is not kept (the minds are as they were when the update began). */
  writesDropped: boolean;
}

export interface Progress {
  format: 1;
  runId: string;
  from: string;
  to: string;
  startedAt: string;
  /** How the house was running before: "service", "background" or "none". */
  mode: string;
  minds: string[];
  steps: ProgressStep[];
  /** What went wrong, as soon as it is known (what Postgres or the operating system said, cleaned of anything a mind wrote). */
  error: { step: string; text: string } | null;
  /** The updater said it was there at this time (it says so every few seconds). */
  heartbeatAt: string;
  result: ProgressResult | null;
}

export function readProgress(home: string): Progress | null {
  const raw = readJson(fileIn(home, PROGRESS_FILE));
  if (!isObject(raw) || raw.format !== 1 || typeof raw.runId !== "string" || !Array.isArray(raw.steps)) return null;
  return raw as unknown as Progress;
}

export function writeProgress(home: string, progress: Progress): void {
  writeWhole(fileIn(home, PROGRESS_FILE), `${JSON.stringify(progress, null, 2)}\n`, { inPlaceIfHeld: true });
}

// ─── The journal ────────────────────────────────────────────────────────────────

/** Where the swap of the program folders has got to. "moving" and "placing" are written before the rename, so a crash in it is seen. */
export type SwapState = "none" | "moving" | "install-moved" | "placing" | "placed";

export interface Journal {
  format: 1;
  runId: string;
  from: string;
  to: string;
  layout: Layout;
  installDir: string;
  previousDir: string;
  stagingDir: string;
  /** The program unpacked in the staging folder, once it is. */
  programDir: string | null;
  /** The backup folder and its name; null until it exists. It is made after the pause, so what it holds is what the minds were when nothing could write. */
  backupDir: string | null;
  backupName: string | null;
  mode: HouseMode;
  swap: SwapState;
  /** Minds whose database the update has begun to change (or may have: see apply.ts). Cleared once they have been restored. */
  dbTouched: string[];
  /**
   * A coarse place in the sequence, for the recovery to read. In order: checking, downloaded (nothing stopped yet), paused, backed-up (the
   * backup was made while paused and read back), swapped, migrated, started; then putting-back, restored (the minds' databases are back
   * from the backup: never to be restored again), finished (the update took) or ended.
   */
  phase: "checking" | "downloaded" | "paused" | "backed-up" | "swapped" | "migrated" | "started" | "putting-back" | "restored" | "finished" | "ended";
  pausedAtMs: number | null;
  startedAtMs: number;
  /** The platform's service, if the house was one. */
  service: ServiceKind | null;
  /** The env value the runner was started with, for the Postgres bundle. */
  pgBin: string | null;
  /** What the release says is new, kept so an update that was finished by a recovery can still tell each mind. */
  notes: string[];
  /** The new program's folder, put aside by a put-back (chosen and written down before the rename). */
  failedDir: string | null;
  /** The backup was made and read back (the folder named by `backupDir` is a whole backup, not the half of one). */
  backupDone: boolean;
  /** The new version was started (so it may have been given writes that a put-back does not keep). */
  newRan: boolean;
  /** Minds whose database the put-back replaced and whose old copy waits to be dropped once the old version has answered. */
  replaced: string[];
  /** Databases from an earlier try that a restore found and kept under another name (never dropped): their names, to be said. */
  keptCopies: string[];
}

export type HouseMode = "service" | "background" | "none";
export type ServiceKind = "linux-user" | "linux-system" | "macos" | "windows";

const journalShape = (raw: unknown): Journal | null => {
  if (!isObject(raw) || raw.format !== 1 || typeof raw.runId !== "string" || !isObject(raw.layout)) return null;
  const defaults: Pick<Journal, "notes" | "failedDir" | "newRan" | "replaced" | "backupDone" | "keptCopies"> = { notes: [], failedDir: null, newRan: false, replaced: [], backupDone: false, keptCopies: [] };
  return { ...defaults, ...(raw as unknown as Journal) };
};

export const inspectJournal = (home: string): Inspected<Journal> => inspect(fileIn(home, JOURNAL_FILE), journalShape);

/** The journal, or null when there is none or it cannot be understood (`inspectJournal` tells which). */
export function readJournal(home: string): Journal | null {
  const r = inspectJournal(home);
  return r.state === "ok" ? r.value : null;
}

export function writeJournal(home: string, journal: Journal): void {
  writeWhole(fileIn(home, JOURNAL_FILE), `${JSON.stringify(journal, null, 2)}\n`);
}

// ─── Who is updating ────────────────────────────────────────────────────────────

export interface UpdaterLock {
  runId: string;
  pid: number;
  /** When the updater's process began, in milliseconds since 1970 (see processStartedAt in install/instance.ts). */
  startedAtMs: number;
  /** The program the process runs as, to tell it from another program given its number later. */
  image: string | null;
  heartbeatAt: string;
  /** The house may be started now (the updater is about to start it itself, or has just done so): the guard lets a start through. */
  allowStart: boolean;
}

const lockShape = (raw: unknown): UpdaterLock | null => {
  if (!isObject(raw) || typeof raw.runId !== "string" || !Number.isInteger(raw.pid) || typeof raw.startedAtMs !== "number") return null;
  return {
    runId: raw.runId,
    pid: raw.pid as number,
    startedAtMs: raw.startedAtMs,
    image: typeof raw.image === "string" ? raw.image : null,
    heartbeatAt: typeof raw.heartbeatAt === "string" ? raw.heartbeatAt : new Date(raw.startedAtMs).toISOString(),
    allowStart: raw.allowStart === true,
  };
};

export const inspectUpdaterLock = (home: string): Inspected<UpdaterLock> => inspect(fileIn(home, LOCK_FILE), lockShape);

/** The updater's lock, or null when there is none or it cannot be understood (`inspectUpdaterLock` tells which). */
export function readUpdaterLock(home: string): UpdaterLock | null {
  const r = inspectUpdaterLock(home);
  return r.state === "ok" ? r.value : null;
}

/** Take the updater's lock: an exclusive create, which fails if the name exists, so only one taker succeeds. False when a lock is there. */
export function takeUpdaterLock(home: string, lock: UpdaterLock): boolean {
  const file = fileIn(home, LOCK_FILE);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  try {
    writeDurably(file, `${JSON.stringify(lock)}\n`, "wx");
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

const TAKEOVER_FILE = "update.lock.takeover";
/** A takeover that began this long ago and never ended was one that died. */
const TAKEOVER_STALE_MS = 60_000;

/**
 * Take over a lock whose updater has gone: the dead one is replaced by ours in one step (a rename over it), so there is never a moment
 * with no lock for a `teiresias start` to slip through. Two that try at once are told apart by a marker that only one can create; the
 * one that loses gets false. `seen` is what was judged dead: if the lock is not that any more, nothing is taken.
 */
export function takeOverUpdaterLock(home: string, lock: UpdaterLock, seen: Inspected<UpdaterLock>): boolean {
  if (seen.state === "absent") return takeUpdaterLock(home, lock);
  const marker = fileIn(home, TAKEOVER_FILE);
  for (let attempt = 0; ; attempt++) {
    try {
      writeFileSync(marker, `${Date.now()}\n`, { flag: "wx", mode: 0o600 });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      let old = false;
      try {
        old = Date.now() - statSync(marker).mtimeMs > TAKEOVER_STALE_MS;
      } catch {
        /* gone while looked at */
      }
      if (!old || attempt > 0) return false;
      rmSync(marker, { force: true });
    }
  }
  try {
    const now = inspectUpdaterLock(home);
    if (seen.state === "ok" && (now.state !== "ok" || now.value.runId !== seen.value.runId)) return false;
    if (seen.state === "unreadable" && now.state === "ok") return false;
    writeWhole(fileIn(home, LOCK_FILE), `${JSON.stringify(lock)}\n`);
    return true;
  } finally {
    rmSync(marker, { force: true });
  }
}

export function refreshUpdaterLock(home: string, patch: Partial<Pick<UpdaterLock, "allowStart" | "heartbeatAt">>, runId: string): void {
  const current = readUpdaterLock(home);
  if (!current || current.runId !== runId) return;
  writeWhole(fileIn(home, LOCK_FILE), `${JSON.stringify({ ...current, ...patch })}\n`);
}

export function releaseUpdaterLock(home: string, runId: string): void {
  const current = readUpdaterLock(home);
  if (current && current.runId === runId) rmSync(fileIn(home, LOCK_FILE), { force: true });
}

export interface ProcessProbe {
  alive(pid: number): boolean;
  /** The program a process runs as, or null if that cannot be found out. */
  image(pid: number): string | null;
  /** When the process began (ms since 1970), or null if that cannot be found out. */
  startedAt(pid: number): number | null;
}

/** How far apart two readings of one process's start may be (the clock that gave one was this process's uptime, the other the system's). */
export const START_SLACK_MS = 15_000;

/**
 * Whether the updater a lock names is still that process: it is there, it is the same program, and it began when the lock
 * says it did. A process number can be given to another program after the first has gone, so the number alone, or the age of
 * the file, is not enough. When the system cannot say when a process began, the program's name has to agree.
 */
export function updaterIsAlive(lock: UpdaterLock, probe: ProcessProbe): boolean {
  if (!probe.alive(lock.pid)) return false;
  const image = probe.image(lock.pid);
  if (image !== null && lock.image !== null && image.toLowerCase() !== lock.image.toLowerCase()) return false;
  const began = probe.startedAt(lock.pid);
  if (began !== null && Math.abs(began - lock.startedAtMs) > START_SLACK_MS) return false;
  return true;
}

// ─── Hold ───────────────────────────────────────────────────────────────────────

export interface Hold {
  at: string;
  runId: string;
  from: string;
  to: string;
  /** The backup the update made, where it is. */
  backup: string | null;
  /** What did not work, in a sentence. */
  reason: string;
}

const holdShape = (raw: unknown): Hold | null => {
  if (!isObject(raw) || typeof raw.at !== "string") return null;
  return {
    at: raw.at,
    runId: typeof raw.runId === "string" ? raw.runId : "",
    from: typeof raw.from === "string" ? raw.from : "",
    to: typeof raw.to === "string" ? raw.to : "",
    backup: typeof raw.backup === "string" ? raw.backup : null,
    reason: typeof raw.reason === "string" ? raw.reason : "",
  };
};

export const inspectHold = (home: string): Inspected<Hold> => inspect(fileIn(home, HOLD_FILE), holdShape);

/** The hold, or null when there is none or it cannot be understood (`inspectHold` tells which). */
export function readHold(home: string): Hold | null {
  const r = inspectHold(home);
  return r.state === "ok" ? r.value : null;
}

/**
 * The update's own files (the lock, the journal, the hold) that are there and cannot be understood: empty, cut short, or not what they
 * should be. Each is a fact about an update that nothing can now be told about, so none of them is ever read as "no update": a start
 * or a new update is refused until `teiresias update --recover` has looked.
 */
export function damagedFiles(home: string): string[] {
  const out: string[] = [];
  if (inspectUpdaterLock(home).state === "unreadable") out.push(LOCK_FILE);
  if (inspectJournal(home).state === "unreadable") out.push(JOURNAL_FILE);
  if (inspectHold(home).state === "unreadable") out.push(HOLD_FILE);
  return out;
}

export function writeHold(home: string, hold: Hold): void {
  writeWhole(fileIn(home, HOLD_FILE), `${JSON.stringify(hold, null, 2)}\n`);
}

export const clearHold = (home: string): void => rmSync(fileIn(home, HOLD_FILE), { force: true });

// ─── Tidy ───────────────────────────────────────────────────────────────────────

/** The names of the update logs in `home`, oldest first. */
export function logNames(home: string): string[] {
  const dir = updatesDirOf(home);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((n) => /^\d{8}T\d{6}Z-.+-to-.+\.log$/.test(n)).sort();
}
