import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { join } from "node:path";
import { test } from "node:test";

import { readMigrationFiles } from "../src/db/migrate";
import { startBareTestDb } from "./helpers/test-db";

// The one-command install: src/local/main.ts migrates the database before it
// listens. These start the real entry point as a child process, against an
// empty PGlite served as Postgres.

const MAIN = join(__dirname, "..", "src", "local", "main.ts");
const TSX = join(__dirname, "..", "node_modules", "tsx", "dist", "cli.mjs");

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
}

function startMain(pgPort: number, port: number): { child: ChildProcess; out: () => string; exited: Promise<number | null> } {
  const child = spawn(process.execPath, [TSX, MAIN], {
    env: {
      ...process.env,
      LOCAL_MIND_HOST: "127.0.0.1",
      LOCAL_MIND_PORT: String(port),
      LOCAL_POSTGRES_HOST: "127.0.0.1",
      LOCAL_POSTGRES_PORT: String(pgPort),
      LOCAL_MIND_DATA_DIR: join(__dirname, "..", ".tmp-local-start"),
      BASE_MIND_SLUG: "SILAS",
      MIND_SILAS_DATABASE: "postgres",
      MIND_SILAS_USER: "postgres",
      MIND_SILAS_PASSWORD: "unused",
      MIND_API_KEY: "a-key-for-the-start-test",
      TENANT_SLUGS: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let text = "";
  child.stdout!.on("data", (d) => { text += String(d); });
  child.stderr!.on("data", (d) => { text += String(d); });
  const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));
  return { child, out: () => text, exited };
}

async function until(check: () => boolean, what: string, ms = 30_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

test("the server migrates an empty database before it listens", async () => {
  const t = await startBareTestDb();
  const pgPort = Number(new URL(t.env.POSTGRES.connectionString).port);
  const run = startMain(pgPort, await freePort());
  try {
    await until(() => /local Mind ready/.test(run.out()) || /will not start/.test(run.out()), "the server to be ready");
    assert.match(run.out(), /migrations: SILAS: applied 0001_baseline\.sql/);
    assert.ok(run.out().indexOf("migrations:") < run.out().indexOf("local Mind ready"), "migrated first");
    const rows = (await t.db.query<{ version: string }>(`SELECT version FROM schema_migrations`)).rows;
    assert.deepEqual(rows.map((r) => r.version).sort(), readMigrationFiles().map((f) => f.version));
  } finally {
    run.child.kill("SIGTERM");
    await run.exited;
    await t.stop();
  }
});

test("the server does not start on a database that has a version it does not know", async () => {
  const t = await startBareTestDb();
  const pgPort = Number(new URL(t.env.POSTGRES.connectionString).port);
  try {
    await t.db.exec(`CREATE TABLE schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now(), checksum text NOT NULL);
      INSERT INTO schema_migrations (version, checksum) VALUES ('0099', 'from-a-newer-release')`);
    const run = startMain(pgPort, await freePort());
    const code = await run.exited;
    assert.equal(code, 1);
    assert.match(run.out(), /local Mind will not start: SILAS: this database has migration 0099 applied and this checkout has no file for it/);
    assert.doesNotMatch(run.out(), /local Mind ready/);
  } finally {
    await t.stop();
  }
});
