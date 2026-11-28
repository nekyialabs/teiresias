import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { migrate, pgliteExecutor, readMigrationFiles } from "../src/db/migrate";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
before(async () => { t = await startTestDb(); });
after(async () => t.stop());

const rows = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await t.db.query<T>(sql, params)).rows;

test("a fresh database is the baseline, recorded once with the checksum of the file", async () => {
  const files = readMigrationFiles();
  assert.equal(files[0].name, "0001_baseline.sql");
  const recorded = await rows<{ version: string; checksum: string }>(`SELECT version, checksum FROM schema_migrations ORDER BY version`);
  assert.deepEqual(recorded, files.map((f) => ({ version: f.version, checksum: f.checksum })));
  // Running the runner again against it applies nothing.
  const again = await migrate(pgliteExecutor(t.db), files);
  assert.deepEqual(again.applied, []);
});

test("every constraint is valid and no index is invalid", async () => {
  assert.deepEqual(await rows(`SELECT conrelid::regclass::text AS t, conname FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND NOT convalidated`), []);
  assert.deepEqual(await rows(`SELECT c.relname FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE NOT i.indisvalid`), []);
});

test("the tables that nothing used are not there", async () => {
  const present = (await rows<{ t: string }>(`SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public'`)).map((r) => r.t);
  for (const gone of ["note_sits", "session_chunks", "vault_chunks", "shadow_diffs"]) assert.ok(!present.includes(gone), gone);
  for (const here of ["observations", "entities", "affect", "memory_links", "write_receipts", "schema_migrations"]) assert.ok(present.includes(here), here);
});

test("a fresh database starts with three switches off and the twelve built-in organs, and nothing else", async () => {
  const settings = await rows<{ key: string; value: unknown }>(`SELECT key, value FROM mind_settings ORDER BY key`);
  assert.deepEqual(settings.map((r) => [r.key, r.value]), [
    ["derived_must_cite", { consolidation: false, reflection: false, dream: false }],
    ["event_gather", false],
    ["mood_cloud", false],
  ]);
  assert.equal((await rows<{ n: number }>(`SELECT count(*)::int AS n FROM organs`))[0].n, 12);
  // Every other table is empty, apart from the runner's own record.
  const tables = (await rows<{ t: string }>(`SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' AND tablename NOT IN ('mind_settings', 'organs', 'schema_migrations')`)).map((r) => r.t);
  for (const table of tables) {
    assert.equal((await rows<{ n: number }>(`SELECT count(*)::int AS n FROM "${table}"`))[0].n, 0, `${table} starts empty`);
  }
});

test("ids come from sequences each table owns, so a dump and restore keeps them", async () => {
  const owned = await rows<{ seq: string; tbl: string; col: string }>(`
    SELECT s.relname AS seq, t.relname AS tbl, a.attname AS col
      FROM pg_depend d
      JOIN pg_class s ON s.oid = d.objid AND s.relkind = 'S'
      JOIN pg_class t ON t.oid = d.refobjid
      JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = d.refobjsubid
     WHERE d.deptype = 'a'`);
  assert.ok(owned.length >= 40, `${owned.length} serial columns`);
  for (const o of owned) assert.equal(o.seq, `${o.tbl}_${o.col}_seq`);
});
