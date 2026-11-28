/**
 * withTx: real transactions for the write layer (phase 3, step 4).
 *
 * dbOf(env) autocommits every statement (each one borrows a pooled client and
 * gives it back), so a write that takes two statements has never been
 * atomic. withTx checks one client out of the tenant's pool (db.ts, pool.ts),
 * runs BEGIN, hands the callback a handle bound to that client (the same
 * one/many/exec), and COMMITs, or ROLLBACKs and rethrows. Same idiom as
 * vectors.ts vectorSearch.
 *
 * Rules for callers:
 *   - Only the tx handle inside the callback. dbOf(env) inside it runs on
 *     another client, outside the transaction, and with POOL_MAX=5 a handful
 *     of those can starve the pool while this client is held.
 *   - No embedding calls inside. An embedding is a network round trip; it
 *     is computed before BEGIN or written after COMMIT (the returned ids say
 *     what to embed).
 *   - A statement allowed to fail goes through tx.savepoint, so its failure
 *     does not abort the transaction.
 */

import { dbOf, type Q } from "../db";
import type { Env } from "../types";

export interface Tx extends Q {
  /**
   * Run fn inside a SAVEPOINT. If it throws, only its own statements are
   * rolled back and the error is rethrown; the transaction stays usable.
   */
  savepoint<T>(fn: () => Promise<T>): Promise<T>;
}

export async function withTx<T>(env: Env, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return dbOf(env).connection(async (conn) => {
    let savepoints = 0;
    const tx: Tx = {
      one: conn.one,
      many: conn.many,
      exec: conn.exec,
      async savepoint<S>(inner: () => Promise<S>): Promise<S> {
        const name = `sp_${++savepoints}`;
        await conn.exec(`SAVEPOINT ${name}`);
        try {
          const result = await inner();
          await conn.exec(`RELEASE SAVEPOINT ${name}`);
          return result;
        } catch (e) {
          await conn.exec(`ROLLBACK TO SAVEPOINT ${name}`);
          throw e;
        }
      },
    };

    // The connection is marked suspect only when the connection itself is (the pool then destroys the
    // client instead of handing a broken session to the next caller): a constraint violation that
    // rolled back cleanly leaves a healthy client.
    try {
      await conn.exec("BEGIN");
    } catch (e) {
      conn.discard(e);
      throw e;
    }
    try {
      const result = await fn(tx);
      // A deferred constraint trigger (derived_must_cite) raises here.
      await conn.exec("COMMIT");
      return result;
    } catch (e) {
      await conn.exec("ROLLBACK").catch((rollbackError: unknown) => conn.discard(rollbackError));
      throw e;
    }
  });
}
