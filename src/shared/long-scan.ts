/**
 * A session with room for a long scan.
 *
 * The pool cancels any statement that runs longer than STATEMENT_TIMEOUT_MS
 * (src/pool.ts), so that a hung query cannot hold a tick. The nightly audits
 * (provenance parity, the ledger audit) read whole tables, and are given more:
 * they run on one session of their own with a longer limit, which is destroyed
 * afterwards (the pool never hands those settings to anyone else).
 *
 * The work is handed an Env whose database (DB_OVERRIDE) runs its statements on that
 * session; everything else on it is the caller's, and anything the work checks a
 * connection out for (a transaction, a vector search) still draws from the pool.
 * An env with no Postgres behind it (a test double) runs the work as it is.
 */

import { dbOf } from "../db";
import type { Env } from "../types";

/** How long one statement of a long scan may run: five minutes. */
export const LONG_SCAN_STATEMENT_TIMEOUT_MS = 5 * 60_000;

export async function withLongScan<T>(
  env: Env,
  work: (env: Env) => Promise<T>,
  statementTimeoutMs: number = LONG_SCAN_STATEMENT_TIMEOUT_MS,
): Promise<T> {
  if (!env.POSTGRES?.connectionString) return work(env);
  const pooled = dbOf(env);
  return pooled.connection(
    (conn) => work({ ...env, DB_OVERRIDE: { ...pooled, one: conn.one, many: conn.many, exec: conn.exec } }),
    { statementTimeoutMs },
  );
}
