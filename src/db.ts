/**
 * The query layer: plain Postgres, written as Postgres. A statement is SQL
 * text with $1, $2, ... placeholders and an array of the values bound to them,
 * and what comes back is what pg returned: the rows (one, many) or the number
 * of rows changed (exec). Nothing rewrites the text on the way.
 *
 *   const row = await dbOf(env).one<{ id: number }>(`SELECT id FROM entities WHERE name = $1`, [name]);
 *   const rows = await dbOf(env).many<Obs>(`SELECT * FROM observations WHERE entity_id = $1`, [id]);
 *   const changed = await dbOf(env).exec(`UPDATE threads SET status = $1 WHERE id = $2`, [status, id]);
 *
 * A write that needs the id it made says so in its own SQL (`RETURNING id`) and
 * reads it with one(); a write that does not need it leaves it out.
 *
 * Whose database: the mind's, by its env. dbOf(env) draws from the pool of
 * env.POSTGRES.connectionString (pool.ts), so a tenant's env (tenant.ts) is
 * that tenant's database with no further wiring, and each statement borrows a
 * pooled client and gives it back. Nothing here may depend on session state
 * across statements: what must run on one session (a transaction, a SET LOCAL,
 * a scan with its own timeout) goes through Db.connection(), which checks one
 * client out for the length of the work.
 *
 * An env may carry DB_OVERRIDE, a Db to use in place of its pool: a long scan's
 * own session (shared/long-scan.ts), or a test's double.
 */

import type { PoolClient } from "pg";
import { connectClient, getPool, type SessionTimeouts } from "./pool";
import type { Env } from "./types";

export type Row = Record<string, unknown>;

/** What dbOf needs of an env: a connection, or a Db to use instead. (Every Env is one; so is a test's bare double.) */
export type DbEnv = Partial<Pick<Env, "POSTGRES" | "DB_OVERRIDE">>;

/** The values bound to a statement's $1, $2, ... in order. */
export type Params = readonly unknown[];

/** Run statements. A pooled Db, a transaction (memory/tx.ts) and one checked-out connection all are this. */
export interface Q {
  /** The first row, or null when the statement returned none. */
  one<T = Row>(sql: string, params?: Params): Promise<T | null>;
  /** Every row the statement returned. */
  many<T = Row>(sql: string, params?: Params): Promise<T[]>;
  /** Run a statement for what it does; resolves to the number of rows it changed. */
  exec(sql: string, params?: Params): Promise<number>;
}

/** One checked-out connection: every statement runs on its session, in the order sent. */
export interface Conn extends Q {
  /**
   * Say the session is suspect (a failed statement may mean a broken connection, an open
   * transaction): it is destroyed when the work ends instead of going back to the pool.
   * A connection that errors on its own is marked the same way.
   */
  discard(error: unknown): void;
}

/** A mind's database. */
export interface Db extends Q {
  /** Which database this is: its connection string. Per-database facts are cached by it (vectors.ts). */
  readonly key: string;
  /**
   * Check one client out of the pool, hand it to the work, and give it back (or destroy it, see
   * Conn.discard). With `session` the client runs under those timeouts and is never pooled again
   * (pool.ts connectClient).
   */
  connection<T>(work: (conn: Conn) => Promise<T>, session?: SessionTimeouts): Promise<T>;
}

/** Anything with pg's query(sql, values): a Pool, or one checked-out client. */
interface Queryable {
  query(sql: string, values: unknown[]): Promise<{ rows?: Row[]; rowCount?: number | null }>;
}

/** The three verbs over whatever target() hands back (the pool, or one client). */
export function over(target: () => Queryable): Q {
  const run = (sql: string, params: Params | undefined) => target().query(sql, (params ?? []) as unknown[]);
  return {
    async one<T = Row>(sql: string, params?: Params): Promise<T | null> {
      const result = await run(sql, params);
      return ((result.rows ?? [])[0] as T | undefined) ?? null;
    },
    async many<T = Row>(sql: string, params?: Params): Promise<T[]> {
      const result = await run(sql, params);
      return (result.rows ?? []) as T[];
    },
    async exec(sql: string, params?: Params): Promise<number> {
      const result = await run(sql, params);
      return result.rowCount ?? 0;
    },
  };
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

const pooled = new Map<string, Db>();

/** The Db over one connection string's pool (the pool itself is looked up per statement, so a closed one reopens). */
export function dbFor(connectionString: string): Db {
  let db = pooled.get(connectionString);
  if (!db) {
    const pool = over(() => getPool(connectionString));
    db = {
      ...pool,
      key: connectionString,
      async connection<T>(work: (conn: Conn) => Promise<T>, session?: SessionTimeouts): Promise<T> {
        const client: PoolClient = await connectClient(connectionString, session);
        // Set only when the connection is suspect, so the pool destroys the client instead of handing a
        // broken session to the next caller. A checked-out client has no pool 'error' listener: a dropped
        // connection must not become an uncaught crash, and is recorded here instead.
        let broken: Error | undefined;
        const onError = (error: Error) => { broken ??= error; };
        client.on("error", onError);
        try {
          return await work({ ...over(() => client), discard: (error) => { broken ??= asError(error); } });
        } finally {
          client.removeListener("error", onError);
          client.release(broken);
        }
      },
    };
    pooled.set(connectionString, db);
  }
  return db;
}

/** This mind's database: the env's override if it has one, else the pool of its connection string. */
export function dbOf(env: DbEnv): Db {
  if (env.DB_OVERRIDE) return env.DB_OVERRIDE;
  const connectionString = env.POSTGRES?.connectionString;
  if (!connectionString) throw new Error("no database: the env has no POSTGRES connection and no DB_OVERRIDE");
  return dbFor(connectionString);
}

/**
 * `$3, $4, $5`: the placeholders of `count` values bound from position `first`, for an IN list. The text of
 * a list built in code, numbered after whatever the statement binds before it.
 */
export function marks(count: number, first = 1): string {
  return Array.from({ length: count }, (_, i) => `$${first + i}`).join(", ");
}

/**
 * Bind `value` as the next parameter of `params` and give back its placeholder (`$3`): for SQL that is
 * assembled in pieces, where the number of a placeholder is the number of values bound before it.
 */
export function param(params: unknown[], value: unknown): string {
  params.push(value);
  return `$${params.length}`;
}

/**
 * `($1, $2), ($3, $4)`: `rows` tuples of `width` placeholders from position `first`, for a multi-row VALUES.
 */
export function tuples(rows: number, width: number, first = 1): string {
  return Array.from({ length: rows }, (_, r) => `(${marks(width, first + r * width)})`).join(", ");
}
