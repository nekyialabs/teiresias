/**
 * The migration runner. One place applies the files in migrations/postgres:
 * the tests, the CLI (npm run migrate), onboarding and the server (at start,
 * before it listens: src/db/migrate-database.ts) all call this, so a database
 * is only ever changed one way.
 *
 * What it does, in order:
 *   0. refuses an empty set of files (the wrong directory), before it touches
 *      the database;
 *   1. takes a Postgres advisory lock, so two runners (two processes starting
 *      together) cannot interleave. It polls pg_try_advisory_lock rather than
 *      blocking, and gives up with a clear message after lockTimeoutMs
 *      (default two minutes), so a stuck holder is said and not waited on for
 *      ever. A runner that waited reads schema_migrations only after it has
 *      the lock, so it sees what the one before it applied;
 *   2. creates schema_migrations if it is not there:
 *        schema_migrations(version text primary key, applied_at timestamptz, checksum text)
 *      version is the number before the first underscore in the file name,
 *      compared as a number and kept to at least four digits (0001 and 00001
 *      are the same version, so two files with them are refused); checksum is
 *      the SHA-256 of the file with line endings normalised to \n, so a
 *      Windows checkout and a Linux one agree;
 *   3. refuses to go on if a file already applied has changed on disk since
 *      (an applied file is history: change the schema with a new file), if
 *      the database holds a version this checkout has no file for (the code
 *      is older than the database), or if a file not yet applied has a lower
 *      version than the highest one applied (out of order: renumber it);
 *   4. applies, in version order, each file not yet recorded, in its own
 *      transaction, and records it in that same transaction, so a file is
 *      either wholly applied and recorded or not at all;
 *   5. a file whose first line is `-- teiresias: no-transaction` is the
 *      exception, for statements Postgres will not run inside a transaction
 *      (CREATE INDEX CONCURRENTLY). It is run one statement at a time, and is
 *      recorded only when it finished and no index is left INVALID; a failed
 *      concurrent build leaves an INVALID index behind, which the runner
 *      refuses to step over. Such a file must be safe to run again (IF NOT
 *      EXISTS), because a failure part way leaves it unrecorded.
 *
 * No file, marked or not, may open or end a transaction (BEGIN, START
 * TRANSACTION, COMMIT, END, ROLLBACK, ABORT) or use SAVEPOINT or RELEASE: a
 * file that did would leave the connection in a transaction the runner does
 * not know about, and its record could be lost with it. migrationFile refuses
 * such a file when it is read.
 *
 * The runner works on one connection and takes it as a MigrationExecutor, so
 * it does not import pg or PGlite; pgClientExecutor and pgliteExecutor adapt
 * either.
 */

import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** The first line that marks a file to run outside a transaction. */
export const NO_TRANSACTION_MARKER = "-- teiresias: no-transaction";

/** A connection that can run a script and a parameterised query. One connection: the lock and the transactions live on it. */
export interface MigrationExecutor {
  /** Run SQL with no parameters, possibly several statements (the simple protocol). */
  exec(sql: string): Promise<void>;
  /** Run one parameterised statement and return its rows. */
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}

export interface MigrationFile {
  /** The number before the first underscore: "0001". */
  version: string;
  /** The file name: "0001_baseline.sql". */
  name: string;
  /** The file's text, line endings normalised to \n. */
  sql: string;
  /** SHA-256 hex of sql. */
  checksum: string;
  /** The first line is NO_TRANSACTION_MARKER. */
  noTransaction: boolean;
}

export interface MigrateResult {
  /** Names of the files applied by this call, in order. */
  applied: string[];
  /** Names of the files already recorded and left alone. */
  alreadyApplied: string[];
}

export interface MigrateOptions {
  /** One line per file applied. Silent by default. */
  log?: (line: string) => void;
  /** How long to wait for another runner's lock before refusing (milliseconds; default 120000). */
  lockTimeoutMs?: number;
  /** How often to ask for the lock while waiting (milliseconds; default 250). */
  lockPollMs?: number;
}

/** A refusal: the runner stopped without changing anything it should not have. */
export class MigrationError extends Error {
  /** The files this call had applied before it stopped (set by migrate()). */
  applied: string[] = [];
  constructor(message: string) {
    super(message);
    this.name = "MigrationError";
  }
}

/**
 * migrations/postgres, relative to this checkout; or TEIRESIAS_MIGRATIONS_DIR when that is set (the installed app
 * is one bundled file and says where its migrations are: src/cli/app-root.ts).
 */
export function defaultMigrationsDir(): string {
  const named = process.env.TEIRESIAS_MIGRATIONS_DIR?.trim();
  if (named) return named;
  return join(__dirname, "..", "..", "migrations", "postgres");
}

const FILE_NAME = /^(\d{4,})_[a-z0-9][a-z0-9_]*\.sql$/;

/** What a file may not do: open or end a transaction, or nest one. The first word (or two) of a statement. */
const TRANSACTION_CONTROL = /^(BEGIN|START\s+TRANSACTION|COMMIT|END|ROLLBACK|ABORT|SAVEPOINT|RELEASE)\b/i;

/** The version as a number written with at least four digits: 0001 and 00001 are one version. */
function normalVersion(digits: string): string {
  return BigInt(digits).toString().padStart(4, "0");
}

export function checksumOf(sql: string): string {
  return createHash("sha256").update(sql, "utf8").digest("hex");
}

/** Turn a file's text and name into a MigrationFile (the name is checked). */
export function migrationFile(name: string, text: string): MigrationFile {
  const m = FILE_NAME.exec(name);
  if (!m) throw new MigrationError(`migration file "${name}" is not named NNNN_what_it_does.sql (lower case, digits and underscores)`);
  const sql = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  const firstLine = sql.split("\n", 1)[0].trim();
  const noTransaction = firstLine === NO_TRANSACTION_MARKER;
  for (const statement of splitStatements(sql)) {
    const lead = TRANSACTION_CONTROL.exec(withoutLeadingComments(statement));
    if (lead) {
      throw new MigrationError(
        `${name} has a ${lead[1].toUpperCase().replace(/\s+/g, " ")} statement; no migration may control a transaction. ` +
        (noTransaction
          ? "A no-transaction file runs its statements outside one, and must not open or end one."
          : `The runner wraps each file in one (a file that must not be in one starts with ${NO_TRANSACTION_MARKER}).`),
      );
    }
  }
  return { version: normalVersion(m[1]), name, sql, checksum: checksumOf(sql), noTransaction };
}

/** Every *.sql directly in dir, in version order. Down files live in dir/down and are not read. */
export function readMigrationFiles(dir: string = defaultMigrationsDir()): MigrationFile[] {
  const files = readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(".sql"))
    .map((e) => migrationFile(e.name, readFileSync(join(dir, e.name), "utf8")));
  files.sort((a, b) => compareVersions(a.version, b.version));
  const seen = new Map<string, string>();
  for (const f of files) {
    const earlier = seen.get(f.version);
    if (earlier) throw new MigrationError(`${earlier} and ${f.name} share version ${f.version}`);
    seen.set(f.version, f.name);
  }
  return files;
}

function compareVersions(a: string, b: string): number {
  return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
}

/** The advisory lock key every runner takes (a fixed number, so all runners agree). */
const LOCK_KEY = "hashtext('teiresias:schema_migrations')";

async function takeLock(db: MigrationExecutor, timeoutMs: number, pollMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const [row] = await db.query<{ ok: boolean }>(`SELECT pg_try_advisory_lock(${LOCK_KEY}) AS ok`);
    if (row?.ok === true) return;
    if (Date.now() >= deadline) {
      throw new MigrationError(`another process has held the migration lock for ${Math.round(timeoutMs / 1000)} s; it may be migrating this database, or stuck: nothing was changed`);
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

/**
 * Apply every file not yet recorded. Safe to call on every start: with
 * nothing to do it takes the lock, reads schema_migrations and returns.
 */
export async function migrate(
  db: MigrationExecutor,
  files: MigrationFile[] = readMigrationFiles(),
  options: MigrateOptions = {},
): Promise<MigrateResult> {
  const log = options.log ?? (() => {});
  if (files.length === 0) {
    throw new MigrationError("there are no migration files to apply (is the migrations directory the right one?)");
  }
  const ordered = [...files].sort((a, b) => compareVersions(a.version, b.version));
  const versions = new Set<string>();
  for (const f of ordered) {
    if (versions.has(f.version)) throw new MigrationError(`two migration files share version ${f.version}`);
    versions.add(f.version);
  }

  await takeLock(db, options.lockTimeoutMs ?? 120_000, options.lockPollMs ?? 250);
  try {
    await db.exec(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         version    text PRIMARY KEY,
         applied_at timestamptz NOT NULL DEFAULT now(),
         checksum   text NOT NULL
       )`,
    );
    const recorded = new Map<string, string>();
    for (const r of await db.query<{ version: string; checksum: string }>(`SELECT version, checksum FROM schema_migrations`)) {
      recorded.set(r.version, r.checksum);
    }

    // History is not rewritten: every recorded file must still be here, unchanged.
    for (const [version, checksum] of recorded) {
      const file = ordered.find((f) => f.version === version);
      if (!file) {
        throw new MigrationError(`this database has migration ${version} applied and this checkout has no file for it; refusing to run (is the code older than the database?)`);
      }
      if (file.checksum !== checksum) {
        throw new MigrationError(`${file.name} has changed since it was applied (recorded checksum ${checksum.slice(0, 12)}, file ${file.checksum.slice(0, 12)}); an applied migration is never edited, add a new one`);
      }
    }

    // Files go in in order: one not yet applied that sorts before the newest applied would be
    // applied after changes it was written to precede.
    let newest: string | null = null;
    for (const version of recorded.keys()) if (newest === null || compareVersions(version, newest) > 0) newest = version;
    for (const file of ordered) {
      if (!recorded.has(file.version) && newest !== null && compareVersions(file.version, newest) < 0) {
        throw new MigrationError(`${file.name} has not been applied, but version ${newest} has: migrations apply in order, so renumber it after ${newest}`);
      }
    }

    const result: MigrateResult = { applied: [], alreadyApplied: [] };
    try {
      for (const file of ordered) {
        if (recorded.has(file.version)) {
          result.alreadyApplied.push(file.name);
          continue;
        }
        await applyOne(db, file);
        result.applied.push(file.name);
        log(`applied ${file.name}${file.noTransaction ? " (no transaction)" : ""}`);
      }
    } catch (e) {
      if (e instanceof MigrationError) e.applied = [...result.applied];
      throw e;
    }
    return result;
  } finally {
    await db.query(`SELECT pg_advisory_unlock(${LOCK_KEY})`).catch(() => {});
  }
}

/** Version and checksum are digits and hex by construction, so they go in as literals. */
const recordSql = (file: MigrationFile) =>
  `INSERT INTO schema_migrations (version, checksum) VALUES ('${file.version}', '${file.checksum}')`;

async function applyOne(db: MigrationExecutor, file: MigrationFile): Promise<void> {
  if (file.noTransaction) {
    for (const statement of splitStatements(file.sql)) {
      try {
        await db.exec(statement);
      } catch (e) {
        throw new MigrationError(`${file.name} failed: ${(e as Error).message}. It ran outside a transaction, so what ran before the failure stays; the file is not recorded and can be run again once any INVALID index it left is dropped.`);
      }
    }
    const invalid = await db.query<{ name: string }>(
      `SELECT c.relname AS name
         FROM pg_index i
         JOIN pg_class c ON c.oid = i.indexrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE NOT i.indisvalid AND n.nspname = current_schema()
        ORDER BY 1`,
    );
    if (invalid.length) {
      throw new MigrationError(`${file.name} left INVALID index(es): ${invalid.map((r) => r.name).join(", ")}. A concurrent build failed part way; drop them (DROP INDEX CONCURRENTLY) and run again. The file is not recorded.`);
    }
    await db.exec(recordSql(file));
    return;
  }

  // One script, so it goes in one round trip on any connection: the file, then
  // its record, inside one BEGIN ... COMMIT. A failure leaves the connection
  // inside an aborted transaction; ROLLBACK clears it.
  const script = `BEGIN;
${file.sql}
;
${recordSql(file)};
COMMIT;`;
  try {
    await db.exec(script);
  } catch (e) {
    await db.exec("ROLLBACK").catch(() => {});
    throw new MigrationError(`${file.name} failed and was rolled back: ${(e as Error).message}`);
  }
}

/** A statement without the whitespace and comments that come before its first word. */
function withoutLeadingComments(statement: string): string {
  let s = statement;
  for (;;) {
    const t = s.replace(/^\s+/, "");
    if (t.startsWith("--")) {
      const nl = t.indexOf("\n");
      s = nl === -1 ? "" : t.slice(nl + 1);
    } else if (t.startsWith("/*")) {
      const end = t.indexOf("*/");
      s = end === -1 ? "" : t.slice(end + 2);
    } else return t;
  }
}

/**
 * Split a script into its statements, respecting quotes, dollar quoting and
 * comments, so each can be sent on its own. The no-transaction path sends
 * them one at a time, and migrationFile looks at the first word of each. A
 * SQL-standard function body (BEGIN ATOMIC ... END) holds semicolons of its
 * own and is kept whole.
 */
export function splitStatements(sql: string): string[] {
  const out: string[] = [];
  let start = 0;
  let i = 0;
  const n = sql.length;
  let prev = "";
  let atomic = 0; // inside BEGIN ATOMIC ... END: the depth of CASE ... END within it, plus one
  const push = (end: number) => {
    const s = sql.slice(start, end).trim();
    // Only comments? The line's end is required (or the end of the text), so each line can be matched one way only: with the end
    // optional, `[^\n]*` could give back characters to `\n?\s*` and the test took exponential time on a long comment header.
    if (s && !/^(?:--[^\n]*(?:\n|$)\s*)*$/.test(s)) out.push(s);
    start = end + 1;
  };
  while (i < n) {
    const c = sql[i];
    const next = sql[i + 1];
    if (c === "-" && next === "-") {
      const nl = sql.indexOf("\n", i);
      i = nl === -1 ? n : nl + 1;
    } else if (c === "/" && next === "*") {
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (sql[i] === "/" && sql[i + 1] === "*") { depth++; i += 2; }
        else if (sql[i] === "*" && sql[i + 1] === "/") { depth--; i += 2; }
        else i++;
      }
    } else if (c === "'" || c === '"') {
      i++;
      while (i < n) {
        if (sql[i] === c) {
          if (sql[i + 1] === c) i += 2;
          else { i++; break; }
        } else i++;
      }
    } else if (c === "$") {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i, i + 64));
      if (m) {
        const close = sql.indexOf(m[0], i + m[0].length);
        i = close === -1 ? n : close + m[0].length;
      } else i++;
    } else if (/[A-Za-z_]/.test(c)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_]/.test(sql[j])) j++;
      const word = sql.slice(i, j).toLowerCase();
      if (atomic === 0) {
        if (word === "atomic" && prev === "begin") atomic = 1;
      } else if (word === "case") atomic++;
      else if (word === "end") atomic--;
      prev = word;
      i = j;
    } else if (c === ";") {
      if (atomic === 0) {
        push(i);
        prev = "";
      }
      i++;
    } else i++;
  }
  push(n);
  return out;
}

// ---------------------------------------------------------------------------
// Adapters
// ---------------------------------------------------------------------------

/** A pg Client (already connected) or a PoolClient: the one connection the runner needs. */
export function pgClientExecutor(client: {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}): MigrationExecutor {
  return {
    async exec(sql) {
      await client.query(sql);
    },
    async query<T>(sql: string, params?: unknown[]) {
      const res = params ? await client.query(sql, params) : await client.query(sql);
      return res.rows as T[];
    },
  };
}

/** A PGlite instance (the tests' database). */
export function pgliteExecutor(db: {
  exec(sql: string): Promise<unknown>;
  query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}): MigrationExecutor {
  return {
    async exec(sql) {
      await db.exec(sql);
    },
    async query<T>(sql: string, params?: unknown[]) {
      return (await db.query<T>(sql, params)).rows;
    },
  };
}
