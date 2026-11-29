import assert from "node:assert/strict";
import { test } from "node:test";

import { MigrationError, migrationFile, readMigrationFiles } from "../src/db/migrate";
import { StartupMigrationError, migrateDatabase, migrateMinds } from "../src/db/migrate-database";
import { startBareTestDb } from "./helpers/test-db";

// The server brings every mind's database up to date before it listens
// (src/local/main.ts). These run the same step over the wire protocol against
// an empty PGlite served as Postgres.

// Every file there is, so a new migration changes nothing here: what these tests say is what the start does with them.
const ALL_FILES = readMigrationFiles();
const APPLIED = ALL_FILES.map((f) => f.name).join(", ");
const ALL_VERSIONS = ALL_FILES.map((f) => f.version);

const url = (t: Awaited<ReturnType<typeof startBareTestDb>>) => t.env.POSTGRES.connectionString;
const versions = async (t: Awaited<ReturnType<typeof startBareTestDb>>) =>
  (await t.db.query<{ version: string }>(`SELECT version FROM schema_migrations ORDER BY version`)).rows.map((r) => r.version);

test("an empty database is migrated to the baseline, and a second start applies nothing", async () => {
  const t = await startBareTestDb();
  try {
    const log: string[] = [];
    await migrateMinds([{ slug: "CORIN", databaseUrl: url(t) }], { log: (l) => log.push(l) });
    assert.deepEqual(log, [`CORIN: applied ${APPLIED}`]);
    assert.deepEqual(await versions(t), ALL_VERSIONS);
    assert.equal((await t.db.query(`SELECT 1 FROM organs`)).rows.length, 12);

    log.length = 0;
    await migrateMinds([{ slug: "CORIN", databaseUrl: url(t) }], { log: (l) => log.push(l) });
    assert.deepEqual(log, ["CORIN: schema up to date"]);
  } finally {
    await t.stop();
  }
});

test("two minds on one database are migrated once; each distinct database is migrated", async () => {
  const a = await startBareTestDb();
  const b = await startBareTestDb();
  try {
    const log: string[] = [];
    await migrateMinds(
      [{ slug: "CORIN", databaseUrl: url(a) }, { slug: "LINNET", databaseUrl: url(b) }, { slug: "ALIAS", databaseUrl: url(a) }],
      { log: (l) => log.push(l) },
    );
    assert.deepEqual(log, [`CORIN: applied ${APPLIED}`, `LINNET: applied ${APPLIED}`, "ALIAS: same database as CORIN"]);
    assert.deepEqual(await versions(a), ALL_VERSIONS);
    assert.deepEqual(await versions(b), ALL_VERSIONS);
  } finally {
    await a.stop();
    await b.stop();
  }
});

test("a migration that fails stops the start, naming the mind and the file, and the database is as it was", async () => {
  const t = await startBareTestDb();
  try {
    const files = [...readMigrationFiles(), migrationFile("0099_breaks.sql", "CREATE TABLE half (x int);\nSELECT 1/0;")];
    await assert.rejects(
      migrateMinds([{ slug: "LINNET", databaseUrl: url(t) }], { files }),
      (e: unknown) => e instanceof StartupMigrationError && /^LINNET: 0099_breaks\.sql failed and was rolled back: .*division by zero/.test(e.message),
    );
    assert.deepEqual(await versions(t), ALL_VERSIONS, "the real files went in, the failed one did not");
    assert.equal((await t.db.query<{ t: string | null }>(`SELECT to_regclass('half')::text AS t`)).rows[0].t, null);
  } finally {
    await t.stop();
  }
});

test("a database with a version this code does not know stops the start (the code is older than the database)", async () => {
  const t = await startBareTestDb();
  try {
    await migrateDatabase(url(t));
    await t.db.exec(`INSERT INTO schema_migrations (version, checksum) VALUES ('0099', 'abc')`);
    await assert.rejects(
      migrateMinds([{ slug: "CORIN", databaseUrl: url(t) }]),
      (e: unknown) => e instanceof StartupMigrationError && /^CORIN: this database has migration 0099 applied and this checkout has no file for it/.test(e.message),
    );
  } finally {
    await t.stop();
  }
});

test("an applied file that has changed on disk stops the start", async () => {
  const t = await startBareTestDb();
  try {
    await migrateDatabase(url(t));
    await t.db.exec(`UPDATE schema_migrations SET checksum = 'something-else' WHERE version = '0001'`);
    await assert.rejects(
      migrateMinds([{ slug: "CORIN", databaseUrl: url(t) }]),
      (e: unknown) => e instanceof StartupMigrationError && /0001_baseline\.sql has changed since it was applied/.test(e.message),
    );
  } finally {
    await t.stop();
  }
});

test("a database that cannot be reached stops the start with the mind's name", async () => {
  await assert.rejects(
    migrateMinds([{ slug: "LINNET", databaseUrl: "postgresql://nobody@127.0.0.1:1/none" }]),
    (e: unknown) => e instanceof StartupMigrationError && /^LINNET: could not migrate its database: /.test(e.message) && !(e instanceof MigrationError),
  );
});
