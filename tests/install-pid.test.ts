// A process number is not an identity: a postmaster.pid is only acted on once the process is shown to be our Postgres.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";

import { judgeLeftover, type PidProbe } from "../src/install/pid";
import { layoutAt } from "../src/install/paths";
import { PostgresManager, logSaysPortTaken, PortTakenError, type PgBundle } from "../src/install/postgres";
import { isPortTaken, withFreePort } from "../src/install/ports";

const roots: string[] = [];
after(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

const probe = (over: Partial<{ alive: boolean; image: string | null; login: boolean }>): PidProbe => ({
  alive: () => over.alive ?? true,
  imageName: async () => (over.image === undefined ? "postgres.exe" : over.image),
  canLogIn: async () => over.login ?? true,
});

test("leftover: a process that is gone is stale", async () => {
  assert.equal(await judgeLeftover({ pid: 7, port: 54400 }, probe({ alive: false })), "stale");
});

test("leftover: a process that is some other program is stale, whether or not anything answers on the port", async () => {
  assert.equal(await judgeLeftover({ pid: 7, port: 54400 }, probe({ image: "chrome.exe", login: true })), "stale");
  assert.equal(await judgeLeftover({ pid: 7, port: 54400 }, probe({ image: "node", login: false })), "stale");
});

test("leftover: a Postgres that answers to our password on the file's port is ours (the name is checked without regard to case or .exe)", async () => {
  for (const image of ["postgres.exe", "postgres", "Postgres.EXE"]) {
    assert.equal(await judgeLeftover({ pid: 7, port: 54400 }, probe({ image, login: true })), "ours", image);
  }
});

test("leftover: called postgres but not answering is unsure, never ours: it may be starting, shutting down, or another cluster's", async () => {
  assert.equal(await judgeLeftover({ pid: 7, port: 54400 }, probe({ image: "postgres.exe", login: false })), "unsure");
  assert.equal(await judgeLeftover({ pid: 7, port: null }, probe({ image: "postgres.exe" })), "unsure");
});

test("leftover: when the name cannot be found out, only a login makes it ours", async () => {
  assert.equal(await judgeLeftover({ pid: 7, port: 54400 }, probe({ image: null, login: true })), "ours");
  assert.equal(await judgeLeftover({ pid: 7, port: 54400 }, probe({ image: null, login: false })), "unsure");
});

function managerWith(pidFileText: string, p: PidProbe) {
  const home = mkdtempSync(path.join(tmpdir(), "teiresias-pid-"));
  roots.push(home);
  const layout = layoutAt(path, home, path.join(home, "config"), true);
  mkdirSync(layout.pgData, { recursive: true });
  const file = path.join(layout.pgData, "postmaster.pid");
  writeFileSync(file, pidFileText);
  // A bundle whose programs do not exist: if reclaim tried to stop anything, it would fail loudly.
  const bundle: PgBundle = {
    binDir: home, version: "18.6", major: 18, pgvector: null, program: (name) => path.join(home, `${name}-does-not-exist`),
  };
  return { manager: new PostgresManager(layout, bundle, p, 0), file };
}

test("reclaim: a pid file whose process is some other program is removed and nothing is stopped", async () => {
  const { manager, file } = managerWith("4242\nx\n1\n54400\n", probe({ image: "explorer.exe", login: true }));
  assert.equal(await manager.reclaim(), "stale");
  assert.equal(existsSync(file), false);
});

test("reclaim: a pid file whose process is gone is removed", async () => {
  const { manager, file } = managerWith("4242\nx\n1\n54400\n", probe({ alive: false }));
  assert.equal(await manager.reclaim(), "stale");
  assert.equal(existsSync(file), false);
});

test("reclaim: a pid file that is not a pid is removed", async () => {
  const { manager, file } = managerWith("garbage", probe({}));
  assert.equal(await manager.reclaim(), "stale");
  assert.equal(existsSync(file), false);
});

test("reclaim: a postgres that does not answer is refused with a plain message, and the file is left alone", async () => {
  const { manager, file } = managerWith("4242\nx\n1\n54400\n", probe({ image: "postgres.exe", login: false }));
  await assert.rejects(manager.reclaim(), /does not answer, so Teiresias will not guess/);
  assert.equal(existsSync(file), true);
});

test("reclaim: with no pid file there is nothing to do", async () => {
  const { manager, file } = managerWith("4242\n", probe({}));
  rmSync(file);
  assert.equal(await manager.reclaim(), "none");
});

test("a port that was taken between choosing and listening is told from other failures", () => {
  assert.equal(logSaysPortTaken("LOG:  could not bind IPv4 address \"127.0.0.1\": Address already in use"), true);
  assert.equal(logSaysPortTaken("LOG:  could not bind IPv4 address \"127.0.0.1\": Only one usage of each socket address (protocol/network address/port) is normally permitted."), true);
  assert.equal(logSaysPortTaken("FATAL:  could not create any TCP/IP sockets"), true);
  assert.equal(logSaysPortTaken("FATAL:  data directory has wrong ownership"), false);
  assert.equal(isPortTaken(new PortTakenError("x")), true);
  assert.equal(isPortTaken(Object.assign(new Error("x"), { code: "EADDRINUSE" })), true);
  assert.equal(isPortTaken(new Error("x")), false);
});

test("a bind failure is retried once on another port, avoiding the first; any other failure, and a second one, are not", async () => {
  const tried: number[] = [];
  const choose = async (avoid: number[]) => (avoid.includes(9000) ? 9001 : 9000);
  const ok = await withFreePort(choose, async (port) => {
    tried.push(port);
    if (port === 9000) throw new PortTakenError("taken");
    return "listening";
  });
  assert.deepEqual(tried, [9000, 9001]);
  assert.deepEqual(ok, { port: 9001, value: "listening" });

  const twice: number[] = [];
  await assert.rejects(withFreePort(choose, async (port) => {
    twice.push(port);
    throw Object.assign(new Error("in use"), { code: "EADDRINUSE" });
  }), /in use/);
  assert.deepEqual(twice, [9000, 9001], "one retry, not more");

  const other: number[] = [];
  await assert.rejects(withFreePort(choose, async (port) => {
    other.push(port);
    throw new Error("disk full");
  }), /disk full/);
  assert.deepEqual(other, [9000], "a different failure is not retried");
});
