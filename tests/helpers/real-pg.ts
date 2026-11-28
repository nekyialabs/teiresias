// Two things every test file that runs a real Postgres shares.
//
// pgSkip(): the reason to skip (no bundle named), or false. Where TEIRESIAS_REQUIRE_PG is set (CI sets it on the
// steps that name a bundle) a missing bundle is a failure instead of a skip, so a broken download cannot turn a
// green run into one that checked nothing.
//
// takePortLock(): a lock between test files, across processes, for the files whose house chooses its Postgres port
// the way a real install does (choosePort over PG_PORTS, src/install/ports.ts). choosePort asks the OS whether a
// port is free and lets go of it again, so two files run side by side (node's test runner runs files in parallel)
// could be given the same port and one would fail with EADDRINUSE. Holding this lock for the whole file, from before
// its first init to after its last stop, means only one such file chooses and runs at a time. How a real install
// chooses ports is not changed.
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const PG_BIN = process.env.TEIRESIAS_PG_BIN;

/** The reason to skip a real-Postgres test, or false when the bundle is named. Throws where a skip is not allowed. */
export function pgSkip(): string | false {
  if (PG_BIN) return false;
  if (process.env.TEIRESIAS_REQUIRE_PG) {
    throw new Error("TEIRESIAS_REQUIRE_PG is set but TEIRESIAS_PG_BIN is not: the real-Postgres tests would be skipped, and here a skip is a failure");
  }
  return "TEIRESIAS_PG_BIN is not set";
}

const LOCK_DIR = path.join(os.tmpdir(), "teiresias-test-real-pg-ports.lock");
/** A lock folder with no readable pid is given this long to get one before it is taken for dead. */
const NO_PID_GRACE_MS = 30_000;
const GIVE_UP_AFTER_MS = 90 * 60_000;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** The pid a lock folder says holds it, or null when the file is missing or unreadable. */
function holderOf(dir: string): number | null {
  try {
    const pid = Number(readFileSync(path.join(dir, "pid"), "utf8"));
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/**
 * Whether the lock on disk belongs to nobody who is still running. A named holder that is alive keeps the lock however
 * old it is. Only a lock with no readable pid (its holder is between making the folder and writing the file, or it was
 * damaged) falls back to its age.
 */
function isStale(dir: string): boolean {
  const pid = holderOf(dir);
  if (pid !== null) return !alive(pid);
  try {
    return Date.now() - statSync(dir).mtimeMs > NO_PID_GRACE_MS;
  } catch {
    return false;
  }
}

/** Wait for the lock, take it, and return the function that lets it go (which leaves a lock that is someone else's alone). */
export async function takePortLock(dir: string = LOCK_DIR): Promise<() => void> {
  const started = Date.now();
  for (;;) {
    try {
      mkdirSync(dir);
      writeFileSync(path.join(dir, "pid"), String(process.pid));
      return () => {
        if (holderOf(dir) === process.pid) rmSync(dir, { recursive: true, force: true });
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    if (isStale(dir)) {
      // Take it away by renaming: of several waiters that judged it stale, one wins and the rest get ENOENT, so nobody
      // removes a lock another waiter has just made.
      const aside = `${dir}.stale.${process.pid}`;
      try {
        renameSync(dir, aside);
        rmSync(aside, { recursive: true, force: true });
      } catch {
        // Lost the race, or it went by itself: look again.
      }
      continue;
    }
    if (Date.now() - started > GIVE_UP_AFTER_MS) throw new Error(`waited over an hour for the real-Postgres port lock (${dir}); remove it if nothing is running`);
    await sleep(500);
  }
}
