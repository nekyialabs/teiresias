import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;

before(async () => {
  t = await startTestDb();
});

after(async () => {
  await t.stop();
});

const rows = async <R extends Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<R[]> =>
  (await t.db.query<R>(sql, params)).rows;

/** Every table that says how, by whom, through what and when each row came to be known. */
const PROVENANCE_TABLES = ["observations", "journals", "dreams", "images", "identity", "compass",
  "relations", "threads", "predictions", "inner_entries", "context_entries"];

const PROVENANCE_COLUMNS = ["known_as", "written_by", "told_by_entity_id", "told_by_note", "channel",
  "happened_at", "happened_until", "happened_precision", "landing_id", "provenance_basis"];

test("every table that keeps what the mind knows carries the provenance columns", async () => {
  const have = await rows<{ table_name: string; column_name: string }>(
    `SELECT table_name, column_name FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = ANY($1) AND column_name = ANY($2)`,
    [PROVENANCE_TABLES, PROVENANCE_COLUMNS]);
  const got = new Set(have.map((r) => `${r.table_name}.${r.column_name}`));
  for (const table of PROVENANCE_TABLES) {
    for (const column of PROVENANCE_COLUMNS) assert.ok(got.has(`${table}.${column}`), `${table}.${column}`);
  }
});

test("each of those tables holds the same seven guards: a teller, a landing, and four vocabularies", async () => {
  const names = new Set((await rows<{ conname: string }>(
    `SELECT conname FROM pg_constraint WHERE connamespace = 'public'::regnamespace`)).map((r) => r.conname));
  for (const table of PROVENANCE_TABLES) {
    for (const guard of ["told_by_entity_fk", "landing_fk", "known_as_check", "happened_precision_check", "channel_check",
                         "daemon_is_derived_check", "told_has_teller_check"]) {
      assert.ok(names.has(`${table}_${guard}`), `${table}_${guard}`);
    }
  }
  // The rows that must be derived by their kind, and the edges and feelings that point at an entity by id.
  for (const name of ["observations_consolidated_is_derived_check", "journals_reflection_is_derived_check", "dreams_is_derived_check",
                      "relations_from_entity_fk", "relations_to_entity_fk", "relational_state_entity_fk"]) {
    assert.ok(names.has(name), name);
  }
});

test("a row cannot name a teller or a landing that is not there", async () => {
  await assert.rejects(
    t.db.query(`INSERT INTO journals (content, told_by_entity_id) VALUES ('x', 424242)`),
    /journals_told_by_entity_fk/);
  await assert.rejects(
    t.db.query(`INSERT INTO journals (content, landing_id) VALUES ('x', 424242)`),
    /journals_landing_fk/);
});

test("the provenance support tables and the citations view are there, and a landing records the model", async () => {
  const relkinds = new Map((await rows<{ relname: string; relkind: string }>(
    `SELECT relname, relkind::text AS relkind FROM pg_class WHERE relnamespace = 'public'::regnamespace`))
    .map((r) => [r.relname, r.relkind]));
  for (const table of ["citations", "landings", "mind_settings", "migration_reports"]) {
    assert.equal(relkinds.get(table), "r", table);
  }
  assert.equal(relkinds.get("citations_all"), "v");
  await t.db.query(`SELECT * FROM citations_all LIMIT 0`);

  const [model] = await rows<{ data_type: string }>(
    `SELECT data_type FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'landings' AND column_name = 'model'`);
  assert.equal(model.data_type, "text");
});

test("derived_must_cite starts disabled on the three tables it guards; the consolidation guards are enabled", async () => {
  const state = async (table: string, trigger: string) => (await rows<{ tgenabled: string }>(
    `SELECT tgenabled::text AS tgenabled FROM pg_trigger WHERE tgrelid = $1::regclass AND tgname = $2 AND NOT tgisinternal`,
    [table, trigger])).map((r) => r.tgenabled);

  for (const table of ["observations", "journals", "dreams"]) {
    assert.deepEqual(await state(table, "derived_must_cite"), ["D"], `${table}.derived_must_cite is disabled`);
  }
  assert.deepEqual(await state("observations", "observations_consolidated_is_derived"), ["O"]);
  assert.deepEqual(await state("consolidation_groups", "consolidation_groups_cite"), ["O"]);
});

test("a fresh mind starts with three switches, all off", async () => {
  const flags = await rows<{ key: string; value: unknown }>(`SELECT key, value FROM mind_settings ORDER BY key`);
  assert.deepEqual(flags.map((r) => [r.key, r.value]), [
    ["derived_must_cite", { consolidation: false, reflection: false, dream: false }],
    ["event_gather", false],
    ["mood_cloud", false],
  ]);
});
