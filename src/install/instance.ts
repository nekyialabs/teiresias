/**
 * One Mind per home. The running Mind (and init, backup, restore and doctor while they work on the cluster) holds
 * instance.lock in the home: a file that says whose it is, which program it is, and when its holder last said it was
 * still there.
 *
 * Taking it: the whole content is written to a temp file and linked to the lock's name, so the lock is never seen
 * half written, and two takers cannot both succeed (a link fails if the name exists). A file system that cannot link
 * (FAT, exFAT, some network shares) is refused in plain words rather than locked unsafely.
 *
 * Deciding that a lock is a leftover (judgeLock). A holder whose process is gone is a leftover. One that refreshed
 * within the last minute is live. One that is alive but has not refreshed for a minute is either a Mind that was
 * suspended (the computer slept) or a crashed one whose process number now belongs to another program; it is a
 * leftover only if the process is a different program from the one the lock recorded, and otherwise it is *doubtful*
 * and is treated as live: the newcomer is refused with words that say so, and `stop` can still ask it to stop.
 * The limit: a different program with the same file name (another `node`) that has taken a crashed Mind's process
 * number cannot be told from a suspended Mind; the message tells the person how to clear it.
 *
 * Taking over a leftover is done under a short-lived guard file (instance.lock.guard, itself a leftover after ten
 * seconds), and the lock is read again inside it, so two newcomers cannot both clear it and a lock that has just been
 * taken is never thrown away.
 *
 * A holder refreshes its lock every ten seconds. If it finds the lock is another process's (it was taken over while
 * this one was asleep, or the file was removed and then taken), it says so through `onLost` and the Mind stops
 * cleanly instead of going on serving without the lock.
 *
 * `teiresias stop` asks a running Mind to stop by writing stop.request beside the lock. A signal is no use for
 * that: on Windows stopping a process by its pid is a kill, which would leave Postgres to be cleaned up later.
 * The Mind looks for the file twice a second, deletes it to say it has heard, and then stops.
 */
import { randomBytes } from "node:crypto";
import { existsSync, linkSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

import { imageNameOfSync, processIsAlive } from "./pid";
import * as say from "../voice/cli";

export interface LockInfo {
  pid: number;
  startedAt: string;
  /** The last time the holder said it was still there. */
  updatedAt: string;
  /** What holds it: "start", "init", "backup", "restore", "doctor". */
  by: string;
  /** The program the holder is running as (its file name), to tell it from another program given its number later. */
  image: string | null;
  /** How the Mind was started: under a service, in a terminal someone is at, or in the background (by a script, nohup, a test). Absent in a lock an older version wrote. */
  how?: "service" | "terminal" | "background";
}

/** A lock not refreshed for this long is no longer taken as live on its pid's word alone. */
export const LOCK_STALE_MS = 60_000;
/** How often a holder refreshes its lock. */
export const LOCK_REFRESH_MS = 10_000;
/** A guard left by a taker that died is a leftover after this long. */
export const GUARD_STALE_MS = 10_000;

export class AlreadyRunningError extends Error {
  constructor(readonly holder: LockInfo, readonly doubtful = false) {
    super(doubtful ? say.ALREADY_RUNNING_DOUBTFUL(holder.pid, holder.by, holder.updatedAt) : say.ALREADY_RUNNING(holder.pid, holder.by));
  }
}

export class LockUnsupportedError extends Error {}

export function readLock(file: string): LockInfo | null {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<LockInfo>;
    if (Number.isInteger(parsed.pid) && typeof parsed.startedAt === "string") {
      return {
        pid: parsed.pid as number,
        startedAt: parsed.startedAt,
        updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : parsed.startedAt,
        by: typeof parsed.by === "string" ? parsed.by : "start",
        image: typeof parsed.image === "string" ? parsed.image : null,
        ...(parsed.how === "service" || parsed.how === "terminal" || parsed.how === "background" ? { how: parsed.how } : {}),
      };
    }
  } catch {
    /* absent or damaged */
  }
  return null;
}

export type LockVerdict = "live" | "doubtful" | "stale";

export interface LockProbe {
  alive(pid: number): boolean;
  /** What the process is running as (its program's file name); null if that cannot be found out. */
  imageName(pid: number): string | null;
}

const realProbe: LockProbe = { alive: processIsAlive, imageName: (pid) => imageNameOfSync(pid) };

/** What a lock is, as far as can be told: see the top of this file. `null` (absent or damaged) is a leftover. */
export function judgeLock(info: LockInfo | null, now: number = Date.now(), probe: LockProbe = realProbe): LockVerdict {
  if (!info || info.pid === process.pid) return "stale";
  if (!probe.alive(info.pid)) return "stale";
  const updated = Date.parse(info.updatedAt);
  if (Number.isFinite(updated) && now - updated <= LOCK_STALE_MS) return "live";
  const image = probe.imageName(info.pid);
  if (image !== null && info.image && image.toLowerCase() !== info.image.toLowerCase()) return "stale";
  return "doubtful";
}

/** Who holds the lock, if they are (as far as can be told) still there; null when there is no lock or it is a leftover. */
export function liveHolder(file: string, now: number = Date.now(), probe: LockProbe = realProbe): LockInfo | null {
  const info = readLock(file);
  return judgeLock(info, now, probe) === "stale" ? null : info;
}

export interface HeldLock {
  release(): void;
}

const held = new Set<HeldLock>();
let exitHooked = false;

/** Whatever a process still holds when it exits is let go, so a stop from a signal does not leave a lock behind. */
function releaseAllAtExit(): void {
  if (exitHooked) return;
  exitHooked = true;
  process.on("exit", () => {
    for (const lock of [...held]) lock.release();
  });
}

const sleepSync = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

function writeAtomic(file: string, info: LockInfo): void {
  const temp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  writeFileSync(temp, `${JSON.stringify(info)}\n`, { flag: "wx" });
  try {
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/**
 * Link a fully written temp file to the lock's name. True if the name was free. A file system that cannot make links
 * is refused: an exclusive create followed by a write would let a reader see an empty lock.
 */
function tryLink(file: string, info: LockInfo): boolean {
  const temp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  writeFileSync(temp, `${JSON.stringify(info)}\n`, { flag: "wx" });
  try {
    linkSync(temp, file);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EEXIST") return false;
    if (code === "EPERM" || code === "ENOTSUP" || code === "EOPNOTSUPP" || code === "EXDEV" || code === "ENOSYS") {
      throw new LockUnsupportedError(say.LOCK_FS_UNSUPPORTED);
    }
    throw error;
  } finally {
    rmSync(temp, { force: true });
  }
}

/** Run `work` while holding the takeover guard; false if another taker holds it and did not let go in time. */
function withGuard<T>(file: string, work: () => T): { ran: true; value: T } | { ran: false } {
  const guard = `${file}.guard`;
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      writeFileSync(guard, `${process.pid}\n`, { flag: "wx" });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      // Someone else is taking over. A guard left by one that died is a leftover after ten seconds.
      try {
        if (Date.now() - statSync(guard).mtimeMs > GUARD_STALE_MS) rmSync(guard, { force: true });
      } catch {
        /* it went away on its own */
      }
      sleepSync(50);
      continue;
    }
    try {
      return { ran: true, value: work() };
    } finally {
      rmSync(guard, { force: true });
    }
  }
  return { ran: false };
}

/**
 * Clear the lock if, and only if, it is a leftover when looked at again under the guard. True if there is no lock
 * afterwards that someone else could be relying on.
 */
export function clearStaleLock(file: string, now: number = Date.now(), probe: LockProbe = realProbe): boolean {
  if (!existsSync(file)) return true;
  const outcome = withGuard(file, () => {
    if (judgeLock(readLock(file), now, probe) !== "stale") return false;
    rmSync(file, { force: true });
    return true;
  });
  return outcome.ran ? outcome.value : false;
}

export interface TakeLockOptions {
  /** How the Mind was started (recorded in the lock, for the update to read). */
  how?: LockInfo["how"];
  now?: () => number;
  refreshMs?: number;
  probe?: LockProbe;
  /** Called (once) if, at a refresh, the lock turns out to be another process's. The holder should stop. */
  onLost?: () => void;
}

/** Take the lock or throw AlreadyRunningError. */
export function takeLock(file: string, by: string, options: TakeLockOptions = {}): HeldLock {
  const now = options.now ?? Date.now;
  const probe = options.probe ?? realProbe;
  const stamp = (): string => new Date(now()).toISOString();
  const mine: LockInfo = { pid: process.pid, startedAt: stamp(), updatedAt: stamp(), by, image: path.basename(process.execPath), ...(options.how ? { how: options.how } : {}) };

  const acquired = (): HeldLock => {
    let lostOnce = false;
    const refresh = setInterval(() => {
      const current = readLock(file);
      if (current?.pid === process.pid) {
        try {
          writeAtomic(file, { ...mine, updatedAt: stamp() });
        } catch {
          /* a reader had it open for a moment (Windows); tried again at the next refresh */
        }
        return;
      }
      // The lock is not ours any more. If the file is simply gone and the name is free, it is put back; if another
      // process has it, this one stands aside.
      try {
        if (current === null && tryLink(file, { ...mine, updatedAt: stamp() })) return;
      } catch {
        /* fall through to saying it is lost */
      }
      clearInterval(refresh);
      if (!lostOnce) {
        lostOnce = true;
        options.onLost?.();
      }
    }, options.refreshMs ?? LOCK_REFRESH_MS);
    refresh.unref();
    const lock: HeldLock = {
      release() {
        clearInterval(refresh);
        held.delete(lock);
        // Only if it is still ours.
        if (readLock(file)?.pid === process.pid) rmSync(file, { force: true });
      },
    };
    held.add(lock);
    releaseAllAtExit();
    return lock;
  };

  for (let attempt = 0; attempt < 6; attempt++) {
    if (tryLink(file, mine)) return acquired();
    // The lock is read once, and what is said about it is said of that one reading.
    const seen = readLock(file);
    const verdict = judgeLock(seen, now(), probe);
    if (verdict !== "stale") throw new AlreadyRunningError(seen!, verdict === "doubtful");
    // A leftover: cleared under the guard, looking at it again there, and then taken.
    const outcome = withGuard(file, () => {
      const again = readLock(file);
      const second = judgeLock(again, now(), probe);
      if (second !== "stale") throw new AlreadyRunningError(again!, second === "doubtful");
      rmSync(file, { force: true });
      return tryLink(file, mine);
    });
    if (outcome.ran && outcome.value) return acquired();
  }
  throw new Error(say.LOCK_NOT_TAKEN);
}

export function requestStop(stopFile: string): void {
  writeFileSync(stopFile, `${new Date().toISOString()}\n`);
}

export const stopRequested = (stopFile: string): boolean => existsSync(stopFile);
export const clearStopRequest = (stopFile: string): void => rmSync(stopFile, { force: true });

/** When this process began, in milliseconds since 1970. */
export const processStartedAt = (): number => Date.now() - process.uptime() * 1000;

/**
 * Take away a stop request left by an earlier run, and only that: a request written after this process began (a
 * supervisor that was told to stop while this was still starting) is a stop to honour and is left for the poll to hear.
 * `slackMs` is for file systems that round times.
 */
export function clearStaleStopRequest(stopFile: string, startedAtMs: number = processStartedAt(), slackMs = 2000): void {
  try {
    if (statSync(stopFile).mtimeMs < startedAtMs - slackMs) rmSync(stopFile, { force: true });
  } catch {
    /* no file, or gone already */
  }
}
