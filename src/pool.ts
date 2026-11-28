/**
 * Shared Postgres connection pools, one per connection string.
 *
 * The query layer (db.ts) used to open a fresh pg.Client for every statement:
 * a TCP + auth handshake per query, and an unbounded number of server
 * connections when a daemon tick and the HTTP service fan out at once. Now
 * everything for a tenant draws from that tenant's one pool, so six tenants × (HTTP service + daemon run) stay well under the server's
 * max_connections=100.
 */

import { Pool, type PoolClient } from "pg";
import { assertTickHeld, assertTickQuery } from "./shared/tick-cancellation";

// Per-tenant ceiling. 6 tenants × 5 × 2 processes (HTTP service + a daemon
// run) = 60 at the very worst, leaving headroom for migrations, psql and
// one-off scripts under max_connections=100.
const POOL_MAX = 5;
// Idle clients close after 10s so a quiet tenant holds nothing open.
const IDLE_TIMEOUT_MS = 10_000;
// Bounds both the connect handshake and the wait for a free pooled client,
// so a wedged database fails a statement instead of hanging a tick forever.
const CONNECTION_TIMEOUT_MS = 10_000;

// No statement may hang for ever. A statement that runs longer than this is cancelled by the
// server (SQLSTATE 57014) and the caller sees an ordinary failure, as for any other. The reads and
// writes of a tool call, and of a tick's passes, are milliseconds; the nightly scans and the
// maintenance scripts ask for more for their own session (SessionTimeouts, below).
export const STATEMENT_TIMEOUT_MS = 30_000;
// A transaction that sits open and silent longer than this is ended by the server (its locks and its
// connection with it). The write layer never holds one across a network call (memory/tx.ts); the
// tick's lock session is not in a transaction at all, and says so (daemon/lock.ts).
export const IDLE_IN_TRANSACTION_TIMEOUT_MS = 60_000;

/** A timeout from the environment (milliseconds; 0 is none), or the default when it is unset or not a number. */
function timeoutFromEnv(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? Math.trunc(value) : fallback;
}

const pools = new Map<string, Pool>();

function fenceQueries<T extends object>(target: T): T {
  return new Proxy(target, {
    get(source, key) {
      const value = Reflect.get(source, key, source);
      if (key === "query" && typeof value === "function") {
        return (...args: unknown[]) => {
          const first = args[0];
          const sql = typeof first === "string" ? first : String((first as { text?: unknown } | undefined)?.text ?? "");
          // Fence BEFORE issuing the statement, never after: once sent it may
          // already have run (a COMMIT included), and throwing then would report
          // a committed write as failed, inviting a duplicate on the next tick.
          assertTickQuery(sql);
          return Reflect.apply(value, source, args);
        };
      }
      return typeof value === "function" ? value.bind(source) : value;
    },
  });
}

/** The shared pool for this connection string, created on first use. */
export function getPool(connectionString: string): Pool {
  let pool = pools.get(connectionString);
  if (!pool) {
    pool = new Pool({
      connectionString,
      max: POOL_MAX,
      idleTimeoutMillis: IDLE_TIMEOUT_MS,
      connectionTimeoutMillis: CONNECTION_TIMEOUT_MS,
      // Sent to the server with every connection (a zero is none). PG_STATEMENT_TIMEOUT_MS and
      // PG_IDLE_IN_TRANSACTION_TIMEOUT_MS override them for a deployment.
      statement_timeout: timeoutFromEnv("PG_STATEMENT_TIMEOUT_MS", STATEMENT_TIMEOUT_MS),
      idle_in_transaction_session_timeout: timeoutFromEnv("PG_IDLE_IN_TRANSACTION_TIMEOUT_MS", IDLE_IN_TRANSACTION_TIMEOUT_MS),
      // Idle pooled sockets must never be what keeps a short-lived process
      // (the daemon tick, a maintenance script, a test file) alive.
      allowExitOnIdle: true,
    });
    // An idle client whose connection drops (server restart, network blip)
    // emits 'error' on the pool; unhandled, that crashes the process. The
    // pool has already discarded the client, so logging is all there is to do.
    pool.on("error", (error: Error) => {
      console.error(`postgres pool idle client error: ${error.message}`);
    });
    pool = fenceQueries(pool);
    pools.set(connectionString, pool);
  }
  return pool;
}

/**
 * Timeouts for one checked-out session, in place of the pool's (milliseconds; 0 is none).
 * Left out, a field keeps the pool's value.
 */
export interface SessionTimeouts {
  statementTimeoutMs?: number;
  idleInTransactionMs?: number;
}

/** For a maintenance script: its statements scan whole tables and its transactions hold for as long as the work does. */
export const NO_TIMEOUTS: SessionTimeouts = { statementTimeoutMs: 0, idleInTransactionMs: 0 };

function milliseconds(value: number): number {
  if (!Number.isFinite(value) || value < 0) throw new Error(`a timeout is a number of milliseconds, 0 or more (got ${value})`);
  return Math.trunc(value);
}

/**
 * Check out a dedicated client (caller must release it). With `session`, the client runs under
 * those timeouts instead of the pool's, and is destroyed when it is released rather than returned
 * to the pool, so no other caller ever inherits them.
 */
export async function connectClient(connectionString: string, session?: SessionTimeouts): Promise<PoolClient> {
  assertTickHeld();
  const client = await getPool(connectionString).connect();
  try { assertTickHeld(); } catch (e) { client.release(true); throw e; }
  if (!session) return fenceQueries(client);
  try {
    if (session.statementTimeoutMs !== undefined) await client.query(`SET statement_timeout = ${milliseconds(session.statementTimeoutMs)}`);
    if (session.idleInTransactionMs !== undefined) await client.query(`SET idle_in_transaction_session_timeout = ${milliseconds(session.idleInTransactionMs)}`);
  } catch (e) {
    client.release(true);
    throw e;
  }
  const fenced = fenceQueries(client);
  return new Proxy(fenced, {
    get(source, key) {
      if (key === "release") return (error?: Error | boolean) => source.release(error ?? true);
      const value = Reflect.get(source, key, source);
      return typeof value === "function" ? value.bind(source) : value;
    },
  });
}

/** Close one connection string's pool (a test database going away). */
export async function closePool(connectionString: string): Promise<void> {
  const pool = pools.get(connectionString);
  if (!pool) return;
  pools.delete(connectionString);
  await pool.end();
}

/** Close every pool. Short-lived processes call this when their work is done. */
export async function closeAllPools(): Promise<void> {
  const all = [...pools.values()];
  pools.clear();
  await Promise.allSettled(all.map((pool) => pool.end()));
}

/** How many pools exist — for tests asserting reuse. */
export function poolCount(): number {
  return pools.size;
}
