// The lock the real-Postgres test files share (tests/helpers/real-pg.ts): a lock whose holder is dead is taken over, one whose
// holder is alive is not (however old), and letting go leaves a lock that is someone else's alone. No process is started.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { takePortLock } from "./helpers/real-pg";

const DEAD_PID = 2_000_000_000;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function lockIn(pid: string | null): { root: string; dir: string } {
  const root = mkdtempSync(path.join(os.tmpdir(), "real-pg-lock-test-"));
  const dir = path.join(root, "lock");
  mkdirSync(dir);
  if (pid !== null) writeFileSync(path.join(dir, "pid"), pid);
  return { root, dir };
}

test("a lock held by a dead pid is taken over, and the pid file is now ours", async () => {
  const { root, dir } = lockIn(String(DEAD_PID));
  try {
    const release = await takePortLock(dir);
    assert.equal(readFileSync(path.join(dir, "pid"), "utf8"), String(process.pid));
    release();
    assert.ok(!existsSync(dir));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a lock held by a live pid is not taken, even when it is very old", async () => {
  const { root, dir } = lockIn(String(process.ppid));
  const old = new Date(Date.now() - 3 * 60 * 60_000);
  utimesSync(dir, old, old);
  try {
    let got = false;
    const waiting = takePortLock(dir).then((release) => { got = true; return release; });
    await sleep(1200);
    assert.equal(got, false, "still waiting");
    assert.equal(readFileSync(path.join(dir, "pid"), "utf8"), String(process.ppid), "the holder's lock is untouched");
    rmSync(dir, { recursive: true, force: true }); // the holder lets go
    (await waiting)();
    assert.equal(got, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("letting go leaves a lock that has become someone else's alone", async () => {
  const { root, dir } = lockIn(null);
  try {
    rmSync(dir, { recursive: true, force: true });
    const release = await takePortLock(dir);
    writeFileSync(path.join(dir, "pid"), String(process.ppid)); // another holder now
    release();
    assert.ok(existsSync(dir), "not removed");
    assert.equal(readFileSync(path.join(dir, "pid"), "utf8"), String(process.ppid));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
