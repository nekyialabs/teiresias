/**
 * A real Postgres for tests: PGlite (Postgres compiled to WASM) with
 * pgvector, served over the wire protocol so the production query layer
 * (src/db.ts) connects to it exactly as it connects to the VPS database. The migrations
 * are applied by the same runner the server uses (src/db/migrate.ts), so a
 * test runs against the real schema.
 */

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";

import { migrate, pgliteExecutor, readMigrationFiles } from "../../src/db/migrate";
import { closePool } from "../../src/pool";
import type { Env } from "../../src/types";

/** The migration files, read once: every test database applies the same ones. */
const FILES = readMigrationFiles();

export interface TestDb {
  env: Env;
  /** Direct PGlite handle for seeding and assertions (uses $1 params). */
  db: PGlite;
  /** The socket server PGlite is served over (getStats(), 'connection' events). */
  server: PGLiteSocketServer;
  stop(): Promise<void>;
}

export async function startTestDb(extraEnv: Partial<Env> = {}): Promise<TestDb> {
  const db = await PGlite.create({ extensions: { vector }, loadDataDir: await migratedTemplate() });
  // The template keeps the time its migrations ran, which can be hours or days ago. A database is made when the test
  // starts, as it was before the template: the house reads a mind's age from its first migration (a mind that never
  // ticked is flagged once its database is older than the late bar), so an old template would flag every test mind.
  await db.query(`UPDATE schema_migrations SET applied_at = now()`);
  return serve(db, extraEnv);
}

/*
 * Making a database from nothing (PGlite's initdb, then every migration) costs about two seconds, and the suite makes
 * some 350 of them: about half of all the suite's time. So it is done once: the migrated data directory is kept as a
 * tarball and each test database starts from a copy of it (about half a second), as fresh and as separate as before.
 *
 * The same is done for the bare database (startBareTestDb), which costs most of those two seconds too.
 *
 * The tarball is kept on disk, so every test file (each its own process) shares it. Its name is a hash of every input
 * that could change what is in it: the migration files' checksums and the installed PGlite and pgvector. A changed
 * migration or a new PGlite gives a new name, and the old tarball is simply never read again. TEIRESIAS_TEST_DB_CACHE=0
 * turns the disk copy off (the template is then made once per test file).
 */
const templates = new Map<string, Promise<Blob>>();

/** The data directory of a database with every migration applied. */
function migratedTemplate(): Promise<Blob> {
  return templateOf("migrated", (db) => migrate(pgliteExecutor(db), FILES));
}

/** The data directory of an empty database, as PGlite's initdb leaves it (startBareTestDb). */
function bareTemplate(): Promise<Blob> {
  return templateOf("bare", async () => {});
}

function templateOf(kind: string, fill: (db: PGlite) => Promise<unknown>): Promise<Blob> {
  let made = templates.get(kind);
  if (!made) {
    made = loadOrMakeTemplate(kind, fill);
    templates.set(kind, made);
  }
  return made;
}

const ROOT = join(__dirname, "..", "..");

function templateKey(): string {
  const h = createHash("sha256");
  for (const f of FILES) h.update(`${f.version}:${f.checksum}\n`);
  for (const pkg of ["@electric-sql/pglite", "@electric-sql/pglite-pgvector"]) {
    h.update(readFileSync(join(ROOT, "node_modules", pkg, "package.json")));
  }
  return h.digest("hex").slice(0, 16);
}

async function loadOrMakeTemplate(kind: string, fill: (db: PGlite) => Promise<unknown>): Promise<Blob> {
  const useDisk = process.env.TEIRESIAS_TEST_DB_CACHE !== "0";
  const dir = join(tmpdir(), "teiresias-test-db");
  const file = join(dir, `${kind}-${templateKey()}.tar`);
  if (useDisk) {
    try {
      return new Blob([readFileSync(file)]);
    } catch {
      // Not made yet: make it below.
    }
  }
  const db = await PGlite.create({ extensions: { vector } });
  await fill(db);
  const dump = await db.dumpDataDir("none");
  await db.close();
  if (useDisk) {
    // Written aside and renamed, so a test file starting at the same moment reads the whole tarball or none of it.
    mkdirSync(dir, { recursive: true });
    const aside = `${file}.${process.pid}.tmp`;
    writeFileSync(aside, Buffer.from(await dump.arrayBuffer()));
    renameSync(aside, file);
  }
  return dump;
}

/** The flows that send a mind's material out; a missing row is off (src/shared/leaves.ts). */
const EXTERNAL_FLOW_KEYS = ["external_embedding", "external_reflection", "external_consolidation", "external_dreams"] as const;

/**
 * Store the outward flows true, so a test that embeds, reflects, consolidates
 * or dreams says that it assumes they are on. With no argument, the four
 * everyday flows (embedding, reflection, consolidation, dreams); pass keys to
 * switch on only those, or any other external flow.
 */
export async function allowExternalFlowsForTests(
  target: TestDb | PGlite,
  ...keys: string[]
): Promise<void> {
  const db = "env" in target ? target.db : target;
  for (const key of keys.length ? keys : EXTERNAL_FLOW_KEYS) {
    await db.query(
      `INSERT INTO mind_settings (key, value) VALUES ($1, 'true'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [key],
    );
  }
}

/**
 * The same, with no migration applied and no extension created: an empty
 * database, as a new mind's is before onboarding (tests/onboard*.test.ts).
 */
export async function startBareTestDb(extraEnv: Partial<Env> = {}): Promise<TestDb> {
  return serve(await PGlite.create({ extensions: { vector }, loadDataDir: await bareTemplate() }), extraEnv);
}

async function serve(db: PGlite, extraEnv: Partial<Env>): Promise<TestDb> {
  // Port 0: the OS picks a free one, so parallel test files never collide.
  const server = new PGLiteSocketServer({ db, host: "127.0.0.1", port: 0, maxConnections: 32 });
  await server.start();
  const connectionString = `postgresql://postgres@${server.getServerConn()}/postgres`;
  const env = {
    POSTGRES: { connectionString },
    // CORIN is only a fixture value here: the code has no default base slug, so the test env names one.
    BASE_MIND_SLUG: "CORIN",
    MIND_TENANT_SLUG: "CORIN",
    ...extraEnv,
  } as unknown as Env;
  return {
    env,
    db,
    server,
    async stop() {
      // Close the shared pool first so its clients end cleanly instead of
      // erroring when the server drops their sockets.
      await closePool(connectionString);
      await server.stop();
      // A socket that closed while the server stopped (a client the pool
      // dropped after a failed statement, say) is detached in a setImmediate,
      // and detaching asks PGlite whether a transaction is open: let that run
      // before PGlite is closed, or it throws after the test file has ended.
      await new Promise((resolve) => setImmediate(resolve));
      await db.close();
    },
  };
}
