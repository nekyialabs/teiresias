/**
 * Doubles for the query layer (src/db.ts): the mind's real Db with a look at,
 * or a hand in, every statement. An env carries one as DB_OVERRIDE.
 *
 *   const env = { ...t.env, DB_OVERRIDE: tapDb(dbOf(t.env), (sql) => seen.push(sql)) };
 *
 * The tap runs when the statement is issued, before it is sent, and may throw:
 * that is a statement that fails at the call (as a refused connection does),
 * not one that fails once sent. Statements on a connection (a transaction, a
 * vector search) are not seen by tapDb, as they were not by the pool's;
 * tapConnections is for those.
 */

import type { Conn, Db, Params, Q, Row } from "../../src/db";

/** Called as a statement is issued. It may throw, or return a promise the statement waits for. */
export type Tap = (sql: string, params?: Params) => void | Promise<void>;

function after<R>(first: void | Promise<void>, run: () => Promise<R>): Promise<R> {
  return first && typeof (first as Promise<void>).then === "function" ? (first as Promise<void>).then(run) : run();
}

function tapped<T extends Q>(real: T, tap: Tap): T {
  return {
    ...real,
    one: <R = Row>(sql: string, params?: Params) => after(tap(sql, params), () => real.one<R>(sql, params)),
    many: <R = Row>(sql: string, params?: Params) => after(tap(sql, params), () => real.many<R>(sql, params)),
    exec: (sql: string, params?: Params) => after(tap(sql, params), () => real.exec(sql, params)),
  };
}

/** `real`, with `tap` called for every statement issued on its pool. */
export function tapDb(real: Db, tap: Tap): Db {
  return tapped(real, tap);
}

/** `real`, with `tap` called for every statement issued on a connection it lends out (withTx, vector search). */
export function tapConnections(real: Db, tap: Tap): Db {
  return {
    ...real,
    connection: (work, session) => real.connection((conn: Conn) => work(tapped(conn, tap)), session),
  };
}

/**
 * `real`, except that a statement whose SQL matches fails with `error`: when it is issued (as a refused
 * connection does), or with `later` once sent (as a statement the server cancels does).
 */
export function failWhen(real: Db, match: RegExp, error: () => Error, opts: { later?: boolean } = {}): Db {
  const refuse = (sql: string): void => { if (match.test(sql)) throw error(); };
  if (!opts.later) return tapped(real, refuse);
  const settle = <R>(sql: string, run: () => Promise<R>): Promise<R> => (match.test(sql) ? Promise.reject(error()) : run());
  return {
    ...real,
    one: <R = Row>(sql: string, params?: Params) => settle(sql, () => real.one<R>(sql, params)),
    many: <R = Row>(sql: string, params?: Params) => settle(sql, () => real.many<R>(sql, params)),
    exec: (sql: string, params?: Params) => settle(sql, () => real.exec(sql, params)),
  };
}

/** `real`, except that straight after the first statement whose SQL matches `look` has run, `then` runs (a write that lands between two of a caller's statements). */
export function afterFirst(real: Db, look: RegExp, then: () => Promise<unknown>): Db {
  let fired = false;
  const run = async <R>(sql: string, go: () => Promise<R>): Promise<R> => {
    const result = await go();
    if (!fired && look.test(sql)) {
      fired = true;
      await then();
    }
    return result;
  };
  return {
    ...real,
    one: <R = Row>(sql: string, params?: Params) => run(sql, () => real.one<R>(sql, params)),
    many: <R = Row>(sql: string, params?: Params) => run(sql, () => real.many<R>(sql, params)),
    exec: (sql: string, params?: Params) => run(sql, () => real.exec(sql, params)),
  };
}

/** A Db that answers every statement with these rows (the first one for one()), and counts nothing changed. */
export function rowsDb(rows: Row[]): Db {
  return {
    key: "rows",
    one: async <R = Row>() => ((rows[0] as R | undefined) ?? null),
    many: async <R = Row>() => rows as R[],
    exec: async () => 0,
    connection: async () => { throw new Error("rowsDb has no connection"); },
  };
}

/** A Db whose every statement fails with `error`, when it is issued (as a refused connection does) or, with `later`, once sent. */
export function failingDb(error: () => Error, later = false): Db {
  const fail = (): never => { throw error(); };
  const failLater = async (): Promise<never> => { throw error(); };
  const verb = later ? failLater : fail;
  return {
    key: "failing",
    one: verb as Db["one"],
    many: verb as Db["many"],
    exec: verb as Db["exec"],
    connection: verb as Db["connection"],
  };
}
