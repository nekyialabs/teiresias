// One Mind per home (the lock and the stop request), and the small parsers around Postgres's own files.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";

import {
  AlreadyRunningError, GUARD_STALE_MS, LOCK_STALE_MS, clearStaleLock, clearStopRequest, judgeLock, liveHolder, readLock, requestStop,
  stopRequested, takeLock, type LockInfo, type LockProbe,
} from "../src/install/instance";
import { parseControlVersion, parsePostgresVersion } from "../src/install/postgres";
import { imageNameOfSync, linuxExeName, parseImageName, parsePostmasterFile, processIsAlive } from "../src/install/pid";
import { defaultSignals, onStopSignals } from "../src/install/signals";
import { parseArgs, UsageError } from "../src/cli/args";

const roots: string[] = [];
const scratch = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), "teiresias-lock-"));
  roots.push(dir);
  return dir;
};
after(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

/** A pid that is not running: one past anything this machine will have handed out recently. */
const DEAD_PID = 2 ** 22 - 3;
const nowIso = (): string => new Date().toISOString();
const lockText = (pid: number, updatedAt: string, by = "start", image: string | null = null): string =>
  JSON.stringify({ pid, startedAt: "2026-10-31T00:00:00.000Z", updatedAt, by, image });
const probeOf = (alive: boolean, image: string | null): LockProbe => ({ alive: () => alive, imageName: () => image });
const infoOf = (updatedAt: string, image: string | null = "node.exe"): LockInfo => ({ pid: 4242, startedAt: updatedAt, updatedAt, by: "start", image });

test("lock: taken, it says whose it is, and letting it go removes it", () => {
  const file = path.join(scratch(), "instance.lock");
  const held = takeLock(file, "start");
  assert.equal(readLock(file)?.pid, process.pid);
  assert.equal(readLock(file)?.by, "start");
  held.release();
  assert.equal(existsSync(file), false);
});

test("lock: taking it leaves no temporary or stale files behind", () => {
  const dir = scratch();
  const file = path.join(dir, "instance.lock");
  const held = takeLock(file, "start");
  assert.deepEqual(readdirSync(dir), ["instance.lock"]);
  held.release();
  assert.deepEqual(readdirSync(dir), []);
});

test("lock: a second taker is refused while the first is alive and fresh, and told who has it", () => {
  const file = path.join(scratch(), "instance.lock");
  // The holder is some other live process: this test's parent.
  writeFileSync(file, lockText(process.ppid, nowIso()));
  assert.equal(processIsAlive(process.ppid), true);
  assert.throws(() => takeLock(file, "doctor"), (error: unknown) => error instanceof AlreadyRunningError && error.holder.by === "start" && error.holder.pid === process.ppid);
  assert.equal(liveHolder(file)?.pid, process.ppid);
  // And the lock it refused over is still there, whole.
  assert.equal(readLock(file)?.pid, process.ppid);
});

test("lock: one left by a process that is gone is a leftover and is replaced", () => {
  const file = path.join(scratch(), "instance.lock");
  writeFileSync(file, lockText(DEAD_PID, nowIso()));
  assert.equal(liveHolder(file), null);
  const held = takeLock(file, "init");
  assert.equal(readLock(file)?.pid, process.pid);
  held.release();
});

test("lock verdicts: a dead holder is a leftover; a fresh one is live; an old one is a leftover only if its pid is now a different program, otherwise doubtful", () => {
  const now = Date.now();
  const fresh = new Date(now - 5000).toISOString();
  const old = new Date(now - LOCK_STALE_MS - 5000).toISOString();
  assert.equal(judgeLock(null, now, probeOf(true, "node.exe")), "stale");
  assert.equal(judgeLock(infoOf(fresh), now, probeOf(false, null)), "stale");
  assert.equal(judgeLock(infoOf(fresh), now, probeOf(true, "chrome.exe")), "live", "fresh is live whatever the name says");
  assert.equal(judgeLock(infoOf(old), now, probeOf(true, "chrome.exe")), "stale", "old, and the number is another program now");
  assert.equal(judgeLock(infoOf(old), now, probeOf(true, "NODE.EXE")), "doubtful", "old, same program: it may have been asleep");
  assert.equal(judgeLock(infoOf(old), now, probeOf(true, null)), "doubtful", "old, and it cannot be told what it is");
  assert.equal(judgeLock(infoOf(old, null), now, probeOf(true, "chrome.exe")), "doubtful", "no name recorded to compare");
  assert.equal(judgeLock({ ...infoOf(fresh), pid: process.pid }, now, probeOf(true, "node.exe")), "stale", "our own number is not another Mind");
});

test("lock: an old lock whose pid is another program is replaced; one that could be a Mind that slept is refused, in words that say so", () => {
  const dir = scratch();
  const file = path.join(dir, "instance.lock");
  const old = new Date(Date.now() - LOCK_STALE_MS - 5000).toISOString();
  writeFileSync(file, lockText(process.ppid, old, "start", "node.exe"));
  assert.throws(
    () => takeLock(file, "start", { probe: probeOf(true, "node.exe") }),
    (error: unknown) => error instanceof AlreadyRunningError && error.doubtful && /has not said it is still there since/.test(error.message) && /delete instance\.lock/.test(error.message),
  );
  assert.equal(readLock(file)?.pid, process.ppid, "and it was left as it was");
  assert.notEqual(liveHolder(file, Date.now(), probeOf(true, "node.exe")), null, "stop and status still see it, to ask it to stop");
  const held = takeLock(file, "start", { probe: probeOf(true, "chrome.exe") });
  assert.equal(readLock(file)?.pid, process.pid);
  held.release();
});

test("lock: a lock is read once; what is refused is what was seen, never nothing", () => {
  const file = path.join(scratch(), "instance.lock");
  writeFileSync(file, lockText(process.ppid, nowIso()));
  assert.throws(() => takeLock(file, "start"), (error: unknown) => error instanceof AlreadyRunningError && error.holder.pid === process.ppid && !error.doubtful);
});

test("lock: taking over a leftover leaves no guard behind, and a guard left by a taker that died is cleared after ten seconds", () => {
  const dir = scratch();
  const file = path.join(dir, "instance.lock");
  writeFileSync(file, lockText(DEAD_PID, nowIso()));
  const held = takeLock(file, "start");
  assert.equal(existsSync(`${file}.guard`), false);
  held.release();

  writeFileSync(file, lockText(DEAD_PID, nowIso()));
  writeFileSync(`${file}.guard`, "1\n");
  const longAgo = new Date(Date.now() - GUARD_STALE_MS - 5000);
  utimesSync(`${file}.guard`, longAgo, longAgo);
  const again = takeLock(file, "start");
  assert.equal(readLock(file)?.pid, process.pid);
  assert.equal(existsSync(`${file}.guard`), false);
  again.release();
});

test("lock: clearing a leftover removes it only if it is still a leftover when looked at again", () => {
  const dir = scratch();
  const file = path.join(dir, "instance.lock");
  writeFileSync(file, lockText(DEAD_PID, nowIso()));
  assert.equal(clearStaleLock(file), true);
  assert.equal(existsSync(file), false);
  writeFileSync(file, lockText(process.ppid, nowIso()));
  assert.equal(clearStaleLock(file), false, "a live holder's lock is not removed");
  assert.equal(readLock(file)?.pid, process.ppid);
  assert.equal(clearStaleLock(path.join(dir, "none.lock")), true);
});

test("lock: a holder that finds its lock is someone else's says so, once, and stands aside", async () => {
  const file = path.join(scratch(), "instance.lock");
  let lost = 0;
  const held = takeLock(file, "start", { refreshMs: 20, onLost: () => (lost += 1) });
  writeFileSync(file, lockText(process.ppid, nowIso()));
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(lost, 1);
  assert.equal(readLock(file)?.pid, process.ppid, "the other's lock is left alone");
  held.release();
  assert.equal(readLock(file)?.pid, process.ppid, "and letting go does not remove it");
});

test("lock: a lock file that was removed is put back by its holder if the name is free; that is not a loss", async () => {
  const file = path.join(scratch(), "instance.lock");
  let lost = 0;
  const held = takeLock(file, "start", { refreshMs: 20, onLost: () => (lost += 1) });
  rmSync(file);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(readLock(file)?.pid, process.pid);
  assert.equal(lost, 0);
  held.release();
});

test("lock: a damaged lock file is a leftover too, and letting go does not remove a lock that became someone else's", () => {
  const file = path.join(scratch(), "instance.lock");
  writeFileSync(file, "not json");
  const held = takeLock(file, "start");
  writeFileSync(file, lockText(process.ppid, nowIso()));
  held.release();
  assert.equal(existsSync(file), true, "it is not ours any more");
});

test("lock: the holder keeps it fresh, so a long job is never mistaken for a leftover", async () => {
  const file = path.join(scratch(), "instance.lock");
  const held = takeLock(file, "restore", { refreshMs: 20 });
  const first = Date.parse(readLock(file)!.updatedAt);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.ok(Date.parse(readLock(file)!.updatedAt) > first, "updatedAt moved on");
  assert.equal(readLock(file)?.pid, process.pid);
  held.release();
});

test("stop request: written, seen, cleared", () => {
  const file = path.join(scratch(), "stop.request");
  assert.equal(stopRequested(file), false);
  requestStop(file);
  assert.equal(stopRequested(file), true);
  clearStopRequest(file);
  assert.equal(stopRequested(file), false);
  clearStopRequest(file);
});

test("postmaster.pid: the pid is the first line and the port the fourth; anything else is not a pid", () => {
  assert.deepEqual(parsePostmasterFile("4242\nC:/data\n1730000000\n54400\n\n127.0.0.1\n"), { pid: 4242, port: 54400 });
  assert.deepEqual(parsePostmasterFile("4242\r\nx"), { pid: 4242, port: null });
  assert.equal(parsePostmasterFile(""), null);
  assert.equal(parsePostmasterFile("-3\n"), null);
  assert.equal(parsePostmasterFile("not a pid\n"), null);
});

test("process names: tasklist's CSV line and ps's comm column", () => {
  assert.equal(parseImageName('"postgres.exe","4242","Console","1","27,240 K"\r\n', "win32"), "postgres.exe");
  assert.equal(parseImageName("INFO: No tasks are running which match the specified criteria.\r\n", "win32"), null);
  assert.equal(parseImageName("postgres\n", "linux"), "postgres");
  assert.equal(parseImageName("/usr/lib/postgresql/18/bin/postgres\n", "darwin"), "postgres");
  assert.equal(parseImageName("", "linux"), null);
  // Node 26 names its main thread, and ps's comm column shows that, not the program's file.
  assert.equal(parseImageName("node-MainThread\n", "linux"), "node");
});

test("process names on Linux: the program's file from /proc, which a thread name or a moved folder does not change", () => {
  const link = (target: string) => (file: string) => {
    assert.equal(file, "/proc/4242/exe");
    return target;
  };
  assert.equal(linuxExeName(4242, link("/home/t/.local/lib/teiresias/runtime/node")), "node");
  assert.equal(linuxExeName(4242, link("/home/t/.local/lib/teiresias.previous-3.1.0/runtime/node")), "node");
  assert.equal(linuxExeName(4242, link("/home/t/.local/lib/teiresias.failed-3.2.0/runtime/node (deleted)")), "node");
  assert.equal(linuxExeName(4242, link("/home/t/.local/lib/teiresias/postgres/bin/postgres")), "postgres");
  assert.equal(linuxExeName(4242, () => {
    throw Object.assign(new Error("EACCES"), { code: "EACCES" });
  }), null);
});

test("process names on Linux, for real: this process is called by its file, whatever its main thread is named", { skip: process.platform !== "linux" }, () => {
  assert.equal(imageNameOfSync(process.pid), path.basename(process.execPath));
});

test("processIsAlive: this process is, a made-up pid is not", () => {
  assert.equal(processIsAlive(process.pid), true);
  assert.equal(processIsAlive(DEAD_PID), false);
});

test("versions: Postgres's own line and pgvector's control file", () => {
  assert.equal(parsePostgresVersion("postgres (PostgreSQL) 18.6\n"), "18.6");
  assert.equal(parsePostgresVersion("postgres (PostgreSQL) 17.2 (Debian 17.2-1)"), "17.2");
  assert.equal(parsePostgresVersion("something else"), null);
  assert.equal(parseControlVersion("comment = 'vector'\ndefault_version = '0.8.7'\nmodule_pathname = '$libdir/vector'\n"), "0.8.7");
  assert.equal(parseControlVersion("nothing here"), null);
});

test("signals: Ctrl-C, the console or terminal closing and a polite kill, on every OS; Windows adds Ctrl-Break", () => {
  assert.deepEqual(defaultSignals("linux"), ["SIGINT", "SIGTERM", "SIGHUP"]);
  assert.deepEqual(defaultSignals("win32"), ["SIGINT", "SIGTERM", "SIGBREAK", "SIGHUP"]);
});

test("signals: a handler hears the signal until it is taken off", () => {
  const signal = process.platform === "win32" ? "SIGBREAK" : "SIGUSR2";
  const heard: string[] = [];
  const off = onStopSignals([signal], (s) => heard.push(s));
  process.emit(signal);
  off();
  process.emit(signal);
  assert.deepEqual(heard, [signal]);
});

test("command line: a command, its argument, and options in both spellings", () => {
  const parsed = parseArgs(["restore", "C:\\backups\\one", "--force", "--home=/srv/t", "--to", "/x"]);
  assert.equal(parsed.command, "restore");
  assert.deepEqual(parsed.positional, ["C:\\backups\\one"]);
  assert.equal(parsed.flags.force, true);
  assert.equal(parsed.flags.home, "/srv/t");
  assert.equal(parsed.flags.to, "/x");
  assert.equal(parseArgs([]).command, null);
  assert.equal(parseArgs(["--help"]).flags.help, true);
  assert.equal(parseArgs(["init", "--external-postgres"]).flags.externalPostgres, true);
});

test("command line: an unknown option, a missing value and a value given to a switch are usage errors", () => {
  assert.throws(() => parseArgs(["init", "--wat"]), UsageError);
  assert.throws(() => parseArgs(["init", "--name"]), /needs a value/);
  assert.throws(() => parseArgs(["init", "--name", "--force"]), /needs a value/);
  assert.throws(() => parseArgs(["init", "--force=yes"]), UsageError);
});

test("command line: nothing secret is an option (no flag takes a password or a key)", () => {
  for (const flag of ["password", "key", "secret", "token", "pg-password"]) assert.throws(() => parseArgs(["init", `--${flag}`, "x"]), UsageError);
});

test("lock file contents are JSON with no secret in them", () => {
  const file = path.join(scratch(), "instance.lock");
  const held = takeLock(file, "start");
  const text = readFileSync(file, "utf8");
  assert.deepEqual(Object.keys(JSON.parse(text)).sort(), ["by", "image", "pid", "startedAt", "updatedAt"]);
  held.release();
});
