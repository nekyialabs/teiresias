/**
 * A Postgres cluster for the onboarding tests, over one bare PGlite
 * (PG 18), with the env files in a temp directory.
 *
 * Shaped like a server set up by hand: PUBLIC has no CONNECT on postgres or template1,
 * and one other mind is there already (role mind_corin_app, database
 * mind_corin, PUBLIC revoked).
 *
 * What is real: every catalog read and write (roles with SCRAM verifiers,
 * CREATE DATABASE, REVOKE, has_database_privilege, aclexplode, pg_depend),
 * every migration, run as the mind's role, and the settings it writes.
 *
 * What is faked, and how:
 *   - PGlite has one physical database. CREATE DATABASE makes the catalog
 *     row; every statement, whichever database it names, runs in the one
 *     database, so "the mind's database" is its public schema. A session
 *     answers current_database() with the database it logged in to.
 *   - The owner of a database owns its public schema on a real server; here that is
 *     stood in for by GRANT USAGE, CREATE ON SCHEMA public TO the owner, run
 *     with each CREATE DATABASE. That is the one difference from a real server.
 *   - Logging in: connectAs refuses with 28P01 unless the role can log in
 *     and the password matches its stored SCRAM verifier, and with 42501
 *     unless has_database_privilege(role, database, 'CONNECT'). It then runs
 *     each query under SET LOCAL ROLE in a transaction (READ ONLY when the
 *     session is), and a migration under SET ROLE ... RESET ROLE.
 *   - The superuser's reads run in a READ ONLY transaction, through the
 *     same jsonb_agg the real psql adapter uses.
 * Only the rehearsal on a real server (onboard-a-mind.md section 5) proves SCRAM
 * login, pg_hba and the 42501 refusals for real.
 */

import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  scramMatches,
  scramVerifier,
  type AppSession,
  type ConnectAs,
  type EnvFiles,
  type OnboardDeps,
  type Row,
  type Superuser,
} from "../../scripts/maintenance/lib/onboard";
import { envFilesAt, hexSecret } from "../../scripts/maintenance/lib/onboard-host";
import { readMigrationFiles } from "../../src/db/migrate";
import { startBareTestDb, type TestDb } from "./test-db";

export const MIGRATIONS_DIR = join(__dirname, "..", "..", "migrations", "postgres");

/** The other mind's password, in the env files and in its role's verifier. */
export const CORIN_PASSWORD = "corin-password-0f1e2d3c4b5a69788796a5b4c3d2e1f0";

/** postgres-tenants.env as the tests start it: Corin and Rusty, Rusty quoted. */
export const TENANTS_ENV = [
  "# Copy to /etc/teiresias/postgres-tenants.env, keep mode 0600, and never commit populated values.",
  "MIND_CORIN_DATABASE=mind_corin",
  "MIND_CORIN_USER=mind_corin_app",
  `MIND_CORIN_PASSWORD=${CORIN_PASSWORD}`,
  "",
  "MIND_RUSTY_DATABASE=mind_rusty",
  "MIND_RUSTY_USER=mind_rusty_app",
  `MIND_RUSTY_PASSWORD="rusty-password-9a8b7c6d5e4f3a2b1c0d"`,
  "",
].join("\n");

/** runtime.env as the tests start it, with TENANT_SLUGS=RUSTY. */
export const RUNTIME_ENV = [
  "LOCAL_MIND_HOST=127.0.0.1",
  "LOCAL_MIND_PORT=8797",
  "LOCAL_POSTGRES_HOST=127.0.0.1",
  "LOCAL_POSTGRES_PORT=5432",
  "",
  "BASE_MIND_SLUG=CORIN",
  "MIND_NAME=Corin",
  "# Comma-separated non-Corin tenants.",
  "TENANT_SLUGS=RUSTY",
  "",
  "MIND_API_KEY=example-api-key-1a2b3c4d5e6f7a8b9c0d",
  "MCP_CONNECTOR_SECRET=corin-connector-1a2b3c4d5e6f7a8b",
  "RUSTY_MIND_API_KEY=second-api-key-2b3c4d5e6f7a8b9c0d1e",
  "RUSTY_MCP_CONNECTOR_SECRET=rusty-connector-2b3c4d5e6f7a8b9c",
  "ADMIN_KEY=admin-key-3c4d5e6f7a8b9c0d1e2f",
  "GEMINI_API_KEY=gemini-key-4d5e6f7a8b9c0d1e2f3a",
  "",
].join("\n");

const ident = (s: string) => `"${s.replace(/"/g, '""')}"`;
const literal = (s: string) => `'${s.replace(/'/g, "''")}'`;

class PgError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

export interface Transcript {
  /** Every statement sent, by the superuser or a session, in order. */
  sql: string[];
  execs: Array<{ database: string; sql: string }>;
  sessions: Array<{ database: string; user: string; readOnly: boolean }>;
}

export interface FakeCluster {
  t: TestDb;
  su: Superuser;
  connectAs: ConnectAs;
  files: EnvFiles;
  dir: string;
  paths: { tenants: string; runtime: string };
  transcript: Transcript;
  /** Deps for onboardMind, as the CLI builds them, over this cluster. */
  deps(over?: Partial<OnboardDeps>): OnboardDeps;
  /** A raw superuser query on the one PGlite (for setup and assertions). */
  q<T = Row>(sql: string, params?: unknown[]): Promise<T[]>;
  stop(): Promise<void>;
}

export async function startFakeCluster(opts: { tenants?: string; runtime?: string; now?: Date } = {}): Promise<FakeCluster> {
  const t = await startBareTestDb();
  const db = t.db;
  const transcript: Transcript = { sql: [], execs: [], sessions: [] };
  const q = async <T = Row>(sql: string, params?: unknown[]) => (await db.query<T>(sql, params)).rows;

  // One at a time: CREATE DATABASE cannot run in the implicit transaction of a multi-statement exec.
  for (const sql of [
    "REVOKE CONNECT ON DATABASE postgres FROM PUBLIC",
    "REVOKE CONNECT ON DATABASE template1 FROM PUBLIC",
    `CREATE ROLE mind_corin_app LOGIN PASSWORD ${literal(scramVerifier(CORIN_PASSWORD))}`,
    "CREATE DATABASE mind_corin OWNER mind_corin_app",
    "REVOKE CONNECT ON DATABASE mind_corin FROM PUBLIC",
  ]) {
    await db.exec(sql);
  }

  const exists = async (database: string) =>
    (await q<{ n: number }>(`SELECT count(*)::int AS n FROM pg_database WHERE datname = $1`, [database]))[0].n === 1;
  const needDatabase = async (database: string) => {
    if (!(await exists(database))) throw new PgError("3D000", `database "${database}" does not exist`);
  };

  const su: Superuser = {
    async rows(database, selectSql) {
      await needDatabase(database);
      const sql = `SELECT coalesce(jsonb_agg(q), '[]'::jsonb)::text AS j FROM (${selectSql}) q`;
      transcript.sql.push(sql);
      return db.transaction(async (tx) => {
        await tx.exec("SET TRANSACTION READ ONLY");
        const rows = (await tx.query<{ j: string }>(sql)).rows;
        return JSON.parse(rows[0].j) as Row[];
      });
    },
    async exec(database, sql) {
      await needDatabase(database);
      transcript.sql.push(sql);
      transcript.execs.push({ database, sql });
      await db.exec(sql);
      const made = /^\s*CREATE DATABASE\s+"?([A-Za-z0-9_]+)"?\s+OWNER\s+"?([A-Za-z0-9_]+)"?/i.exec(sql);
      if (made) await db.exec(`GRANT USAGE, CREATE ON SCHEMA public TO ${ident(made[2])}`);
    },
  };

  const connectAs: ConnectAs = async ({ database, user, password }, { readOnly }) => {
    transcript.sql.push(`-- login ${user} to ${database}${readOnly ? " (read only)" : ""}`);
    const [role] = await q<{ login: boolean; verifier: string | null }>(
      `SELECT rolcanlogin AS login, rolpassword AS verifier FROM pg_authid WHERE rolname = $1`, [user],
    );
    if (!role || !role.login || !role.verifier || !scramMatches(role.verifier, password)) {
      throw new PgError("28P01", `password authentication failed for user "${user}"`);
    }
    await needDatabase(database);
    const [can] = await q<{ ok: boolean }>(`SELECT has_database_privilege($1, $2, 'CONNECT') AS ok`, [user, database]);
    if (!can.ok) throw new PgError("42501", `permission denied for database "${database}"`);
    transcript.sessions.push({ database, user, readOnly });
    // One physical database: a session answers current_database() with the one it logged in to.
    const here = (sql: string) => sql.replace(/current_database\(\)/g, literal(database));
    const inRole = async <T>(fn: (tx: { query: (s: string, p?: unknown[]) => Promise<Row[]> }) => Promise<T>) =>
      db.transaction(async (tx) => {
        if (readOnly) await tx.exec("SET TRANSACTION READ ONLY");
        await tx.exec(`SET LOCAL ROLE ${ident(user)}`);
        return fn({
          query: async (s, p) => {
            transcript.sql.push(s);
            return (await tx.query<Row>(here(s), p)).rows;
          },
        });
      });
    let open = true;
    const session: AppSession = {
      async query(sql, params) {
        if (!open) throw new Error("session ended");
        return inRole((tx) => tx.query(sql, params));
      },
      async exec(sql) {
        if (!open) throw new Error("session ended");
        if (readOnly) throw new PgError("25006", "cannot execute in a read-only transaction");
        transcript.sql.push(sql);
        await db.exec(`SET ROLE ${ident(user)}`);
        try {
          await db.exec(sql);
        } finally {
          if (db.isInTransaction()) await db.exec("ROLLBACK");
          await db.exec("RESET ROLE");
        }
      },
      async transaction(fn) {
        if (!open) throw new Error("session ended");
        return inRole((tx) => fn(tx.query));
      },
      async end() {
        open = false;
      },
    };
    return session;
  };

  const dir = mkdtempSync(join(tmpdir(), "onboard-"));
  const paths = { tenants: join(dir, "postgres-tenants.env"), runtime: join(dir, "runtime.env") };
  writeFileSync(paths.tenants, opts.tenants ?? TENANTS_ENV, { mode: 0o600 });
  writeFileSync(paths.runtime, opts.runtime ?? RUNTIME_ENV, { mode: 0o600 });
  if (process.platform !== "win32") {
    chmodSync(paths.tenants, 0o600);
    chmodSync(paths.runtime, 0o600);
  }
  const files = envFilesAt(paths, { owner: "anyone" });
  const migrations = readMigrationFiles(MIGRATIONS_DIR);

  return {
    t,
    su,
    connectAs,
    files,
    dir,
    paths,
    transcript,
    q,
    deps: (over = {}) => ({
      su,
      connectAs,
      files,
      migrations,
      // As on a real server: 32 random bytes, as hex.
      secret: hexSecret,
      now: () => opts.now ?? new Date("2026-10-05T11:00:00Z"),
      ...over,
    }),
    async stop() {
      await t.stop();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
