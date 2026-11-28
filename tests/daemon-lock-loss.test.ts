import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { after, before, mock, test } from "node:test";
import { tryDaemonLock, withDaemonLock } from "../src/daemon/lock";
import { withTx } from "../src/memory/tx";
import { startTestDb, type TestDb } from "./helpers/test-db";
import { dbOf } from "../src/db";

let t: TestDb;
before(async () => { t = await startTestDb(); });
after(async () => { await t.stop(); });
function latch() { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r; }); return { promise, resolve }; }
function lockSource() {
  const released: unknown[] = [];
  const client = Object.assign(new EventEmitter(), {
    query: async () => ({ rows: [{ locked: true }] }), release: (reason?: unknown) => { released.push(reason); },
  });
  return { client, released, pool: { connect: async () => client } as never };
}

test("losing the lock rejects the tick and fences later writes while unrelated requests still work", async () => {
  const source = lockSource();
  const started = latch(), resume = latch(), finished = latch();
  const tick = withDaemonLock(t.env, async () => {
    try {
      started.resolve(); await resume.promise;
      await dbOf(t.env).exec(`INSERT INTO entities (name, entity_type) VALUES ('late tick write', 'concept')`);
    } finally { finished.resolve(); }
  }, source.pool);
  const stopped = assert.rejects(tick, /daemon lock lost/i);
  await started.promise;
  source.client.emit("error", new Error("session gone"));
  resume.resolve();
  await stopped;
  await finished.promise;
  assert.equal((await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM entities WHERE name = 'late tick write'`)).rows[0].n, 0);
  assert.equal(source.released.length, 1);
  assert.ok(source.released[0] instanceof Error);
  await dbOf(t.env).exec(`INSERT INTO entities (name, entity_type) VALUES ('independent request', 'concept')`);
});

test("a lost lock cannot commit a transaction begun by that tick; rollback remains available", async () => {
  const source = lockSource();
  const started = latch(), resume = latch(), finished = latch();
  const tick = withDaemonLock(t.env, async () => {
    try {
      await withTx(t.env, async tx => {
        await tx.exec(`INSERT INTO entities (name, entity_type) VALUES ('uncommitted tick write', 'concept')`);
        started.resolve(); await resume.promise;
      });
    } finally { finished.resolve(); }
  }, source.pool);
  const stopped = assert.rejects(tick, /daemon lock lost/i);
  await started.promise;
  source.client.emit("end");
  resume.resolve();
  await stopped;
  await finished.promise;
  assert.equal((await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM entities WHERE name = 'uncommitted tick write'`)).rows[0].n, 0);
});

test("a statement in flight when the lock is lost returns its result; the next one is refused", async () => {
  const source = lockSource();
  const started = latch(), finished = latch();
  let inFlight: unknown, next: unknown;
  const tick = withDaemonLock(t.env, async () => {
    try {
      // Already sent to the database when the connection drops below.
      const slow = dbOf(t.env).exec(`INSERT INTO entities (name, entity_type) SELECT 'in flight tick write', 'concept' FROM pg_sleep(0.4)`);
      started.resolve();
      inFlight = await slow.then(() => "returned", (e) => e);
      next = await dbOf(t.env).exec(`INSERT INTO entities (name, entity_type) VALUES ('after loss tick write', 'concept')`).then(() => "ran", (e) => e);
    } finally { finished.resolve(); }
  }, source.pool);
  const stopped = assert.rejects(tick, /daemon lock lost/i);
  await started.promise;
  await new Promise((r) => setTimeout(r, 150));
  source.client.emit("error", new Error("session gone"));
  await stopped;
  await finished.promise;
  assert.equal(inFlight, "returned", "a statement already sent is never reported as failed");
  assert.match(String((next as Error)?.message ?? next), /daemon lock lost/i, "the next statement is refused");
  const count = (name: string) => t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM entities WHERE name = $1`, [name]);
  assert.equal((await count("in flight tick write")).rows[0].n, 1, "the in-flight write committed and was reported as such");
  assert.equal((await count("after loss tick write")).rows[0].n, 0);
});

test("the lock heartbeat probes the connection and treats a failed probe as lock loss", async () => {
  mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  try {
    const probes: string[] = [];
    let healthy = true;
    const client = Object.assign(new EventEmitter(), {
      query: async (sql: string) => {
        probes.push(sql);
        if (/SELECT 1$/.test(sql) && !healthy) throw new Error("connection reset");
        return { rows: [{ locked: true }] };
      },
      release: () => {},
    });
    const lock = await tryDaemonLock({ connect: async () => client } as never);
    assert.ok(lock);
    mock.timers.tick(60_000);
    await Promise.resolve();
    assert.deepEqual(probes.filter((q) => q === "SELECT 1"), ["SELECT 1"], "one probe a minute");
    assert.equal(lock.signal.aborted, false);
    healthy = false;
    mock.timers.tick(60_000);
    for (let i = 0; i < 5; i++) await Promise.resolve();
    assert.equal(lock.signal.aborted, true, "a failed probe aborts the lock signal");
    await lock.release();
    const before = probes.length;
    mock.timers.tick(180_000);
    assert.equal(probes.length, before, "no probes after release");
  } finally { mock.timers.reset(); }
});

test("a released lock stops probing", async () => {
  mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  try {
    const source = lockSource();
    const lock = await tryDaemonLock(source.pool);
    assert.ok(lock);
    await lock.release();
    mock.timers.tick(180_000);
    assert.equal(source.released.length, 1);
  } finally { mock.timers.reset(); }
});

test("a tick cancelled from outside (the scheduler's time limit) is fenced like a lost lock, and its session is dropped", async () => {
  const { withTickCancellation } = await import("../src/shared/tick-cancellation");
  const source = lockSource();
  const outside = new AbortController();
  const started = latch(), resume = latch(), finished = latch();
  const tick = withTickCancellation(outside.signal, () => withDaemonLock(t.env, async () => {
    try {
      started.resolve(); await resume.promise;
      await dbOf(t.env).exec(`INSERT INTO entities (name, entity_type) VALUES ('cancelled tick write', 'concept')`);
    } finally { finished.resolve(); }
  }, source.pool));
  const stopped = assert.rejects(tick, /took longer than 20 minutes/);
  await started.promise;
  outside.abort(new Error("the tick took longer than 20 minutes"));
  resume.resolve();
  await stopped;
  await finished.promise;
  assert.equal((await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM entities WHERE name = 'cancelled tick write'`)).rows[0].n, 0);
  assert.equal(source.released.length, 1);
  assert.ok(source.released[0] instanceof Error, "the connection is destroyed, which drops the lock server-side");
});

test("a tick run with no outside cancellation behaves exactly as before", async () => {
  const source = lockSource();
  const result = await withDaemonLock(t.env, async () => undefined, source.pool);
  assert.deepEqual(result, { ran: true });
  assert.equal(source.released.length, 1);
  assert.equal(source.released[0], undefined);
});

test("a tick cancelled from outside is not let go of until its running work has finished, so a new one is not started on top of it", async () => {
  const { withTickCancellation } = await import("../src/shared/tick-cancellation");
  const source = lockSource();
  const outside = new AbortController();
  const started = latch(), resume = latch();
  let workFinished = false;
  const tick = withTickCancellation(outside.signal, () => withDaemonLock(t.env, async () => {
    started.resolve(); await resume.promise;
    await new Promise((resolve) => setTimeout(resolve, 150)); // a model call that runs on after the cancel
    workFinished = true;
  }, source.pool, { settleMs: 5000 }));
  const settled = tick.then(() => "ran", () => "rejected");
  await started.promise;
  outside.abort(new Error("the tick took longer than 20 minutes"));
  resume.resolve();
  assert.equal(await settled, "rejected");
  assert.equal(workFinished, true, "the caller was told only after the work had really finished");
  assert.equal(source.released.length, 1);
});

test("and if that work does not finish in the time allowed, it is said and the tick is let go of anyway", async () => {
  const { withTickCancellation } = await import("../src/shared/tick-cancellation");
  const source = lockSource();
  const outside = new AbortController();
  const started = latch();
  const said: string[] = [];
  const realError = console.error;
  console.error = (...args: unknown[]) => { said.push(args.join(" ")); };
  const hold = setInterval(() => undefined, 20);
  try {
    const tick = withTickCancellation(outside.signal, () => withDaemonLock(t.env, async () => {
      started.resolve();
      await new Promise(() => undefined); // never ends
    }, source.pool, { settleMs: 60 }));
    const settled = tick.then(() => "ran", () => "rejected");
    await started.promise;
    outside.abort(new Error("the tick took longer than 20 minutes"));
    assert.equal(await settled, "rejected");
  } finally {
    clearInterval(hold);
    console.error = realError;
  }
  assert.match(said.join("\n"), /still running after \d+ s; letting go of it/);
  assert.equal(source.released.length, 1);
});
