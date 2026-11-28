/**
 * The settings file (teiresias.env), changed from the running server and from the command line: the first-run guide gives
 * the first mind its details and saves a Cloudflare account into it, and `teiresias hosts` adds names to it. The same
 * discipline everywhere: only the lines asked for are changed, everything else (comments, order, line endings) is left
 * exactly as it is, and the file stays private (0600, written whole through a temp file and a rename). Nothing here
 * logs a value.
 *
 * A change is a read, a computation and a write, and two of them at once (the server saving a Cloudflare account while
 * `teiresias hosts add` runs, two tabs of the guide) would each write the file as they read it and one would lose the
 * other's line. So every change is made under a lock: `<file>.lock`, made with the exclusive flag (it exists, or it is
 * made, never both), held for the length of one read and one write, and taken from a process that died holding it
 * once it is old. A change that cannot get the lock in a few seconds fails, saying so, and writes nothing.
 */
import { closeSync, existsSync, openSync, readFileSync, rmSync, statSync, writeSync } from "node:fs";

import { parseEnvText, setEnvValue, writePrivateFile, type EnvEntries } from "./envfile";

/** Why a change did not happen: the file could not be read or written, or something else held it for too long. */
export class SettingsFileError extends Error {
  constructor(message: string, readonly kind: "unreadable" | "unwritable" | "locked" = "unwritable") {
    super(message);
  }
}

/** The settings in the file, or null when there is no file to read (the server was not started from an installed home). */
export function readSettings(file: string | undefined): EnvEntries | null {
  if (!file) return null;
  try {
    return parseEnvText(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

export interface LockTiming {
  /** How long to wait for the lock before giving up, in milliseconds. */
  waitMs: number;
  /** A lock older than this was left by a process that is gone. */
  staleMs: number;
}

const DEFAULT_TIMING: LockTiming = { waitMs: 8000, staleMs: 30_000 };

/** Sleep without leaving the function: the callers are synchronous (a command, a change that must be made before the answer). */
function sleepMs(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Run `work` holding the file's lock. */
export function withSettingsLock<T>(file: string, work: () => T, timing: LockTiming = DEFAULT_TIMING): T {
  const lock = `${file}.lock`;
  const until = Date.now() + timing.waitMs;
  let descriptor: number | null = null;
  for (let wait = 5; ; wait = Math.min(wait * 2, 100)) {
    try {
      descriptor = openSync(lock, "wx", 0o600);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw new SettingsFileError("the settings file cannot be locked", "unwritable");
    }
    try {
      // A lock that has not moved for a long time belongs to a process that is gone.
      if (Date.now() - statSync(lock).mtimeMs > timing.staleMs) rmSync(lock, { force: true });
    } catch {
      /* it went while we looked: try again */
    }
    if (Date.now() >= until) throw new SettingsFileError("the settings file is being changed by something else", "locked");
    sleepMs(wait);
  }
  try {
    try {
      writeSync(descriptor, `${process.pid}\n`);
    } catch {
      /* the pid is only for a person looking at it */
    }
    return work();
  } finally {
    try {
      closeSync(descriptor);
    } finally {
      rmSync(lock, { force: true });
    }
  }
}

/**
 * Change the file's text under its lock: `change` is given the text as it is now and returns the text it should be, or
 * null for no change. Throws SettingsFileError if the file cannot be read ("unreadable"), locked or written.
 */
export function updateSettings(file: string, change: (text: string) => string | null, timing?: LockTiming): void {
  // A file that is not there is unreadable, not unlockable: callers turn "unreadable" into "run init".
  if (!existsSync(file)) throw new SettingsFileError("the settings file cannot be read", "unreadable");
  withSettingsLock(
    file,
    () => {
      let text: string;
      try {
        text = readFileSync(file, "utf8");
      } catch {
        throw new SettingsFileError("the settings file cannot be read", "unreadable");
      }
      const next = change(text);
      if (next === null || next === text) return;
      try {
        writePrivateFile(file, next);
      } catch {
        throw new SettingsFileError("the settings file cannot be written", "unwritable");
      }
    },
    timing,
  );
}

/** Set (or, with null, take out) some settings. Throws SettingsFileError if the file cannot be read, locked or written. */
export function changeSettings(file: string, changes: Record<string, string | null>, timing?: LockTiming): void {
  updateSettings(
    file,
    (text) => {
      let next = text;
      for (const [key, value] of Object.entries(changes)) next = setEnvValue(next, key, value);
      return next;
    },
    timing,
  );
}
