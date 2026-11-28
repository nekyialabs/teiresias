import assert from "node:assert/strict";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import { EventEmitter } from "node:events";
import { after, before, test } from "node:test";

import { tryDaemonLock, withDaemonLock } from "../src/daemon/lock";
import { getPool } from "../src/pool";
import { assertTickHeld } from "../src/shared/tick-cancellation";
import type { Env } from "../src/types";
import { startTestDb, type TestDb } from "./helpers/test-db";
import { dbOf } from "../src/db";
import { vectorUpsert } from "../src/vectors";

/**
 * A stand-in for Postgres's advisory-lock semantics: every connect() is a
 * new session, locks are held per session and re-entrant within it, and a
 * destroyed connection drops its session's locks. Needed because PGlite is a
 * single backend session behind the socket server — every "connection" shares
 * it — so it cannot show one session refusing another.
 */
function fakePostgres() {
  const held = new Map<string, number>();
  // What the lock told each session about idle transactions (and took back on unlock).
  const sessionIdleTimeout = new Map<number, string>();
  const checkedOut = new Set<number>();
  let nextSession = 1;
  const pool = {
    async connect() {
      const session = nextSession++;
      checkedOut.add(session);
      return Object.assign(new EventEmitter(), {
        async query(sql: string, params: unknown[]) {
          if (sql === "RESET idle_in_transaction_session_timeout") {
            sessionIdleTimeout.delete(session);
            return { rows: [] };
          }
          if (sql.includes("set_config('idle_in_transaction_session_timeout', $1")) {
            sessionIdleTimeout.set(session, params[0] as string);
            return { rows: [{ set_config: params[0] }] };
          }
          const key = String(params[0]);
          if (/pg_try_advisory_lock/.test(sql)) {
            const owner = held.get(key);
            if (owner !== undefined && owner !== session) return { rows: [{ locked: false }] };
            held.set(key, session);
            return { rows: [{ locked: true }] };
          }
          if (/pg_advisory_unlock/.test(sql)) {
            const mine = held.get(key) === session;
            if (mine) held.delete(key);
            return { rows: [{ pg_advisory_unlock: mine }] };
          }
          throw new Error(`unexpected SQL: ${sql}`);
        },
        release(destroy?: unknown) {
          checkedOut.delete(session);
          if (destroy) for (const [k, s] of held) if (s === session) held.delete(k);
        },
      });
    },
  };
  return { pool: pool as never, held, checkedOut, sessionIdleTimeout };
}

test("a second tick on the same mind is refused while the first holds the lock", async () => {
  const pg = fakePostgres();
  const first = await tryDaemonLock(pg.pool);
  assert.ok(first, "first tick takes the lock");
  assert.equal(await tryDaemonLock(pg.pool), null, "second tick is refused");
  assert.equal(pg.checkedOut.size, 1, "the refused attempt gave its client back; the holder keeps one");
  await first.release();
  assert.equal(pg.checkedOut.size, 0);
  const third = await tryDaemonLock(pg.pool);
  assert.ok(third, "after release the lock can be taken again");
  await third.release();
});

test("withDaemonLock skips the work while held, and releases even when the work throws", async () => {
  const pg = fakePostgres();
  const env = {} as Env;
  let calls = 0;

  let inner: { ran: boolean } | undefined;
  const outer = await withDaemonLock(env, async () => {
    calls++;
    inner = await withDaemonLock(env, async () => { calls++; }, pg.pool);
  }, pg.pool);
  assert.deepEqual(outer, { ran: true });
  assert.deepEqual(inner, { ran: false }, "overlapping tick skipped");
  assert.equal(calls, 1);

  await assert.rejects(
    withDaemonLock(env, async () => { throw new Error("pass blew up"); }, pg.pool),
    /pass blew up/
  );
  assert.equal(pg.held.size, 0, "a failing tick still releases the lock");
  assert.deepEqual(await withDaemonLock(env, async () => { calls++; }, pg.pool), { ran: true });
  assert.equal(calls, 2);
});

let t: TestDb;
before(async () => { t = await startTestDb(); });
after(async () => { await t.stop(); });

test("the lock SQL runs on real Postgres: held during the tick, released after, client returned", async () => {
  const pool = getPool(t.env.POSTGRES.connectionString);
  const advisoryLocks = async () => Number((await t.db.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM pg_locks WHERE locktype = 'advisory'`
  )).rows[0].n);

  let during = -1;
  const result = await withDaemonLock(t.env, async () => { during = await advisoryLocks(); });
  assert.deepEqual(result, { ran: true });
  assert.equal(during, 1, "lock held for the duration of the tick");
  assert.equal(await advisoryLocks(), 0, "lock released afterwards");
  assert.equal(pool.totalCount - pool.idleCount, 0, "the lock's client went back to the pool");
});

/** Wraps a pool so the test can reach the client the lock checked out. */
function capturingPool(pool: ReturnType<typeof getPool>) {
  const clients: import("pg").PoolClient[] = [];
  return {
    clients,
    source: { async connect() { const c = await pool.connect(); clients.push(c); return c; } },
  };
}

/** Kill a checked-out client's socket, as a server restart or pg_terminate_backend would. */
async function dropConnection(client: import("pg").PoolClient): Promise<void> {
  const ended = new Promise((resolve) => client.once("end", resolve));
  (client as unknown as { connection: { stream: { destroy(): void } } }).connection.stream.destroy();
  await ended;
}

test("a connection dropped while the lock client sits idle mid-tick does not crash the process", async () => {
  // Before the fix: pg emitted 'error' on the checked-out lock client with no
  // listener, an uncaught exception that killed the whole daemon process.
  const pool = getPool(t.env.POSTGRES.connectionString);
  const cap = capturingPool(pool);
  const logged: string[] = [];
  const origError = console.error;
  console.error = (...args: unknown[]) => { logged.push(args.join(" ")); };
  let finished = false;
  try {
    await assert.rejects(withDaemonLock(t.env, async () => {
      await dropConnection(cap.clients[0]);
      // A resumed pass cannot continue after the lock session disappeared.
      assertTickHeld();
      finished = true;
    }, cap.source), /daemon lock lost/i);
  } finally {
    console.error = origError;
  }
  assert.equal(finished, false, "the tick stops when its session is lost");
  assert.ok(logged.some((l) => /daemon lock connection lost/.test(l)), `logged: ${logged.join(" | ")}`);
  // pg-pool re-attaches its own idle listener on release; ours must be gone.
  assert.equal(cap.clients[0].listenerCount("error"), 1, "the lock's listener is detached on release");
  assert.equal(pool.totalCount - pool.idleCount, 0, "nothing left checked out");
  // The dead client was discarded, not pooled: the next tick gets a live one.
  assert.deepEqual(await withDaemonLock(t.env, async () => {}), { ran: true });
});

test("a connection dropped mid-upsert rejects the upsert instead of crashing the process", async () => {
  const pool = getPool(t.env.POSTGRES.connectionString);
  const realConnect = pool.connect.bind(pool);
  let victim: import("pg").PoolClient | undefined;
  (pool as unknown as { connect: () => Promise<import("pg").PoolClient> }).connect = async () => {
    const client = await realConnect();
    victim = client;
    // Drop the socket while the first INSERT is in flight.
    setImmediate(() => (client as unknown as { connection: { stream: { destroy(): void } } }).connection.stream.destroy());
    return client;
  };
  try {
    const vec = Array.from({ length: 768 }, (_, j) => (j === 0 ? 1 : 0));
    await assert.rejects(
      vectorUpsert(dbOf(t.env), [{ id: "entity-9001", values: vec, model: WORKERS_EMBEDDING_MODEL, metadata: { content: "x" } }]),
      /Connection terminated|closed|ECONNRESET/i
    );
  } finally {
    delete (pool as unknown as { connect?: unknown }).connect;
  }
  // Give pg's 'end' handling a turn to run (it is what used to throw).
  await new Promise((resolve) => setTimeout(resolve, 20));
  // pg-pool re-attaches its own idle listener on release; ours must be gone.
  assert.equal(victim!.listenerCount("error"), 1, "upsert detached its listener");
  assert.equal(pool.totalCount - pool.idleCount, 0, "the broken client was not left checked out");
  assert.deepEqual(await withDaemonLock(t.env, async () => {}), { ran: true }, "pool still serves live clients");
});

test("the skip line names the mind", async () => {
  const pg = fakePostgres();
  const env = { MIND_TENANT_SLUG: "MAUD" } as Env;
  const logged: string[] = [];
  const origLog = console.log;
  console.log = (...args: unknown[]) => { logged.push(args.join(" ")); };
  try {
    await withDaemonLock(env, async () => { await withDaemonLock(env, async () => {}, pg.pool); }, pg.pool);
  } finally {
    console.log = origLog;
  }
  assert.ok(logged.some((l) => /skipped for MAUD/.test(l)), `logged: ${logged.join(" | ")}`);
});
