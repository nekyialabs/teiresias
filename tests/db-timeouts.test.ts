// Phase 2, part A, item 5: database timeouts.
//
// The pool sends statement_timeout (30 s) and idle_in_transaction_session_timeout
// (60 s) with every connection, so a hung statement or a forgotten transaction
// cannot hold a tick for ever. A session that needs more (a nightly audit, a
// maintenance script) asks for its own, and is destroyed afterwards so no other
// caller inherits them. The tick's lock session is told it has no idle limit.
//
// PGlite, which these tests run against, does not read startup parameters, so
// what the pool sends is checked on the pool's own options, and what a session
// sets for itself is checked on the database.
import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";

import { tryDaemonLock } from "../src/daemon/lock";
import { connectClient, getPool, IDLE_IN_TRANSACTION_TIMEOUT_MS, NO_TIMEOUTS, STATEMENT_TIMEOUT_MS } from "../src/pool";
import { LONG_SCAN_STATEMENT_TIMEOUT_MS, withLongScan } from "../src/shared/long-scan";
import { startTestDb, type TestDb } from "./helpers/test-db";
import { dbOf } from "../src/db";

let t: TestDb;
before(async () => { t = await startTestDb(); });
after(async () => t.stop());
afterEach(() => {
  delete process.env.PG_STATEMENT_TIMEOUT_MS;
  delete process.env.PG_IDLE_IN_TRANSACTION_TIMEOUT_MS;
});

const optionsOf = (connectionString: string) => (getPool(connectionString) as unknown as { options: Record<string, unknown> }).options;
const connectionString = () => t.env.POSTGRES.connectionString;

test("the pool asks for a 30 s statement timeout and a 60 s idle-in-transaction timeout on every connection", () => {
  assert.equal(STATEMENT_TIMEOUT_MS, 30_000);
  assert.equal(IDLE_IN_TRANSACTION_TIMEOUT_MS, 60_000);
  const options = optionsOf("postgresql://nobody@127.0.0.1:1/timeouts-default");
  assert.equal(options.statement_timeout, 30_000);
  assert.equal(options.idle_in_transaction_session_timeout, 60_000);
});

test("a deployment can change them, or switch them off, in its environment; a value that is not a number is ignored", () => {
  process.env.PG_STATEMENT_TIMEOUT_MS = "45000";
  process.env.PG_IDLE_IN_TRANSACTION_TIMEOUT_MS = "0";
  const options = optionsOf("postgresql://nobody@127.0.0.1:1/timeouts-env");
  assert.equal(options.statement_timeout, 45_000);
  assert.equal(options.idle_in_transaction_session_timeout, 0);

  process.env.PG_STATEMENT_TIMEOUT_MS = "soon";
  assert.equal(optionsOf("postgresql://nobody@127.0.0.1:1/timeouts-bad").statement_timeout, 30_000);
});

test("a session can ask for its own timeouts, and is destroyed when it is released", async () => {
  const pool = getPool(connectionString());
  const client = await connectClient(connectionString(), { statementTimeoutMs: 5_000, idleInTransactionMs: 7_000 });
  try {
    assert.equal((await client.query("SHOW statement_timeout")).rows[0].statement_timeout, "5s");
    assert.equal((await client.query("SHOW idle_in_transaction_session_timeout")).rows[0].idle_in_transaction_session_timeout, "7s");
  } finally {
    client.release();
  }
  // (PGlite is one backend session behind every socket, so what a session SET is still there for the next
  // one; on Postgres a destroyed connection takes its settings with it. What is checked is that it was destroyed.)
  assert.equal(pool.totalCount, 0, "the client with its own settings did not go back to the pool");
  await t.db.exec("RESET ALL");
});

test("a maintenance script's session has no limits at all", async () => {
  const client = await connectClient(connectionString(), NO_TIMEOUTS);
  try {
    assert.equal((await client.query("SHOW statement_timeout")).rows[0].statement_timeout, "0");
    assert.equal((await client.query("SHOW idle_in_transaction_session_timeout")).rows[0].idle_in_transaction_session_timeout, "0");
  } finally {
    client.release();
  }
  await assert.rejects(connectClient(connectionString(), { statementTimeoutMs: -1 }), /milliseconds/);
  assert.equal(getPool(connectionString()).totalCount, 0, "a refused session gave its client back (destroyed)");
});

test("a long scan runs on a session of its own with five minutes a statement, and the work sees an env whose DB is that session", async () => {
  assert.equal(LONG_SCAN_STATEMENT_TIMEOUT_MS, 5 * 60_000);
  const seen = await withLongScan(t.env, async (scanEnv) => {
    const row = await dbOf(scanEnv).one("SHOW statement_timeout");
    return row!.statement_timeout;
  });
  assert.equal(seen, "5min");
  await t.db.exec("RESET ALL");
  assert.equal(getPool(connectionString()).totalCount, 0, "and that session is gone");
  // With no database behind the env, the work runs as it is.
  const bare = { marker: 1 } as never;
  assert.equal(await withLongScan(bare, async (e) => (e as unknown as { marker: number }).marker), 1);
});

/**
 * A pooled connection with Postgres's rules for this one setting: the pool starts it at 60 s, SET (or
 * set_config with a value) changes it, set_config with NULL does NOTHING (it is not a RESET), and RESET puts it
 * back to what it started at.
 */
function pooledConnection(startedAt: string) {
  let current = startedAt;
  return {
    show: () => current,
    client: {
      on() {}, removeListener() {},
      async query(sql: string, params?: unknown[]) {
        if (sql.startsWith("SELECT pg_try_advisory_lock")) return { rows: [{ locked: true }] };
        if (sql.startsWith("SELECT pg_advisory_unlock")) return { rows: [{ pg_advisory_unlock: true }] };
        if (sql.includes("set_config('idle_in_transaction_session_timeout', $1")) { current = String(params![0]); return { rows: [] }; }
        if (sql.includes("set_config('idle_in_transaction_session_timeout', NULL")) return { rows: [] }; // the no-op the review found
        if (sql === "RESET idle_in_transaction_session_timeout") { current = startedAt; return { rows: [] }; }
        throw new Error(`unexpected SQL: ${sql}`);
      },
      release() {},
    },
  };
}

test("the tick's lock session has no idle limit while it holds the lock, and goes back to the pool's setting at the unlock", async () => {
  const connection = pooledConnection("60s");
  const lock = await tryDaemonLock({ connect: async () => connection.client } as never);
  assert.ok(lock);
  assert.equal(connection.show(), "0", "no idle limit while it holds the lock");
  await lock.release();
  assert.equal(connection.show(), "60s", "the pool's setting is back: SHOW after the release");
});

test("on the database too: after the lock is released the session shows the setting it would have had", async () => {
  const real = getPool(connectionString());
  let held: { query(sql: string): Promise<{ rows: Array<Record<string, string>> }> } | undefined;
  const lock = await tryDaemonLock({ connect: async () => (held = await real.connect()) } as never);
  assert.ok(lock && held);
  assert.equal((await held.query("SHOW idle_in_transaction_session_timeout")).rows[0].idle_in_transaction_session_timeout, "0");
  await lock.release();
  // (PGlite starts every session at 0, so this shows the RESET ran without error and the connection is usable; the 60 s case is above.)
  assert.equal((await real.query("SHOW idle_in_transaction_session_timeout")).rows[0].idle_in_transaction_session_timeout, "0");
});
