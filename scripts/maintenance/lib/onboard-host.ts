/**
 * The real things onboarding reaches through on the server (scripts/maintenance/lib/
 * onboard.ts has the logic; scripts/maintenance/onboard-mind.ts is the CLI):
 *
 *   psqlSuperuser  psql as postgres, through runuser, with the SQL on stdin.
 *                  SQL never appears in argv, so a CREATE ROLE is never on a
 *                  command line (ps, the journal).
 *   pgConnectAs    a pg.Client logged in as a mind's role, with the password
 *                  as a field: no connection string, no PGPASSWORD.
 *   envFilesAt     the two root-only env files: each must be root's and mode
 *                  0600; a backup beside it before its first write in a
 *                  run, named for the run's attempt (both files alike); every
 *                  write atomic (a temp file written in full, fsynced and
 *                  read back, a re-read of the original, rename), and the
 *                  temp file removed on any failure before the rename.
 *   (the migration files are read by readMigrationFiles, src/db/migrate.ts,
 *                  and applied by that module's migrate(), as the server and
 *                  tests/helpers/test-db.ts do.)
 *   hexSecret      32 random bytes as hex.
 */

import { spawnSync, type SpawnSyncOptionsWithStringEncoding, type SpawnSyncReturns } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants as fsConstants,
  copyFileSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

import { Client } from "pg";

import { scrub, type AppSession, type ConnectAs, type EnvFileName, type EnvFiles, type Row, type Superuser } from "./onboard";
import { ONBOARD_LOCK } from "./onboard-cli";

/** psql's argv: the database, and nothing else that varies. The SQL goes on stdin. */
export function psqlArgv(database: string): string[] {
  return ["-u", "postgres", "--", "psql", "-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", "-d", database];
}

export type SpawnLike = (
  command: string,
  args: readonly string[],
  options: SpawnSyncOptionsWithStringEncoding,
) => SpawnSyncReturns<string>;

/**
 * Postgres as its superuser: `runuser -u postgres -- psql ...`, the SQL on
 * stdin. A non-zero exit throws psql's stderr, scrubbed of every secret
 * secrets() knows.
 */
export function psqlSuperuser(run: SpawnLike = ((command, args, options) => spawnSync(command, args, { ...options, windowsHide: true })) as SpawnLike, secrets: () => readonly string[] = () => []): Superuser {
  const call = (database: string, sql: string): string => {
    const r = run("runuser", psqlArgv(database), {
      input: sql,
      encoding: "utf8",
      cwd: "/",
      env: { PATH: process.env.PATH ?? "/usr/sbin:/usr/bin:/sbin:/bin" },
      maxBuffer: 64 * 1024 * 1024,
    });
    if (r.error) throw new Error(scrub(`could not run psql: ${r.error.message}`, secrets()));
    if (r.status !== 0) {
      throw new Error(scrub(`psql in ${database} exited ${r.status}: ${(r.stderr ?? "").trim() || "no message"}`, secrets()));
    }
    return r.stdout ?? "";
  };
  return {
    async rows(database: string, selectSql: string): Promise<Row[]> {
      const out = call(database, `SET default_transaction_read_only = on;\nSELECT coalesce(jsonb_agg(q), '[]'::jsonb)::text FROM (${selectSql}) q;\n`);
      const last = out.split("\n").map((l) => l.trim()).filter(Boolean).pop() ?? "[]";
      return JSON.parse(last) as Row[];
    },
    async exec(database: string, sql: string): Promise<void> {
      call(database, sql.trimEnd().endsWith(";") ? `${sql}\n` : `${sql};\n`);
    },
  };
}

/** A pg session as a mind's own role. A refused login keeps its SQLSTATE in .code. */
export function pgConnectAs(host: string, port: number): ConnectAs {
  return async ({ database, user, password }, { readOnly }) => {
    const client = new Client({
      host,
      port,
      database,
      user,
      password,
      connectionTimeoutMillis: 10_000,
      application_name: "teiresias-onboard",
    });
    await client.connect();
    try {
      if (readOnly) await client.query("SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY");
    } catch (e) {
      await client.end().catch(() => undefined);
      throw e;
    }
    const session: AppSession = {
      async query(sql, params) {
        return (await client.query(sql, params as unknown[] | undefined)).rows as Row[];
      },
      async exec(sql) {
        // No parameters: the simple query protocol, so a whole migration file goes as one.
        await client.query(sql);
      },
      async transaction(fn) {
        await client.query("BEGIN");
        try {
          const out = await fn(async (sql, params) => (await client.query(sql, params as unknown[] | undefined)).rows as Row[]);
          await client.query("COMMIT");
          return out;
        } catch (e) {
          await client.query("ROLLBACK").catch(() => undefined);
          throw e;
        }
      },
      async end() {
        await client.end();
      },
    };
    return session;
  };
}

/**
 * Writes all of text to an open file, or throws. writeFileSync on a file
 * descriptor loops until every byte is written and throws on an error such
 * as ENOSPC, where a single writeSync may return a short count instead.
 */
export type WriteAll = (fd: number, text: string) => void;

const writeAll: WriteAll = (fd, text) => writeFileSync(fd, text);

/**
 * The two env files at these paths. On POSIX each must be owned by root and
 * mode 0600, or reading it is refused: the script then never writes a
 * secret into a file anyone else can read.
 *
 * A write goes to a temp file beside the original (0600, made exclusively),
 * which is written in full, fsynced, closed, and read back byte for byte
 * before the original is re-read and replaced by rename. Any failure before
 * the rename removes the temp file, so a new secret is never left in a
 * stray file, and a short or failed write never replaces the original.
 * opts.writeAll is a test seam for that write.
 */
export function envFilesAt(
  paths: Record<EnvFileName, string>,
  opts: { owner: "root" | "anyone"; writeAll?: WriteAll } = { owner: "root" },
): EnvFiles {
  const posix = process.platform !== "win32";
  const write = opts.writeAll ?? writeAll;
  // Tests pass owner "anyone" (their temp files are the test user's); the mode is checked either way.
  const guard = (path: string) => {
    if (!posix) return;
    const st = statSync(path);
    if ((opts.owner === "root" && st.uid !== 0) || (st.mode & 0o777) !== 0o600) {
      throw new Error(`${path} must be ${opts.owner === "root" ? "owned by root, " : ""}mode 0600 (it is uid ${st.uid}, mode ${(st.mode & 0o777).toString(8)}); not touched`);
    }
  };
  return {
    path: (which) => paths[which],
    read(which) {
      guard(paths[which]);
      return readFileSync(paths[which], "utf8");
    },
    backup(which, attempt) {
      const to = `${paths[which]}.bak-onboard-${attempt}`;
      copyFileSync(paths[which], to, fsConstants.COPYFILE_EXCL);
      if (posix) chmodSync(to, 0o600);
      return to;
    },
    write(which, newText, expectedOld) {
      const path = paths[which];
      const tmp = join(dirname(path), `.${basename(path)}.onboard-${process.pid}.tmp`);
      const fd = openSync(tmp, "wx", 0o600);
      try {
        try {
          write(fd, newText);
          fsyncSync(fd);
        } finally {
          closeSync(fd);
        }
        if (posix) chmodSync(tmp, 0o600);
        if (!readFileSync(tmp).equals(Buffer.from(newText, "utf8"))) {
          throw new Error(`the new ${basename(path)} did not read back as written (a short write?); ${path} was not touched`);
        }
        if (readFileSync(path, "utf8") !== expectedOld) {
          throw new Error(`${path} changed while onboarding ran; nothing was written to it`);
        }
        renameSync(tmp, path);
      } catch (e) {
        try {
          unlinkSync(tmp);
        } catch {
          // gone already
        }
        throw e;
      }
      if (posix) {
        const dir = openSync(dirname(path), "r");
        try {
          fsyncSync(dir);
        } finally {
          closeSync(dir);
        }
      }
    },
  };
}

/** A secret: 32 random bytes as 64 hex characters. */
export function hexSecret(): string {
  return randomBytes(32).toString("hex");
}

/** Only one onboarding at a time: the lock file (onboard-cli.ts ONBOARD_LOCK), made exclusively. */
export function takeLock(path = ONBOARD_LOCK): () => void {
  const fd = openSync(path, "wx", 0o600);
  writeSync(fd, `${process.pid}\n`);
  closeSync(fd);
  return () => {
    try {
      unlinkSync(path);
    } catch {
      // gone already
    }
  };
}
