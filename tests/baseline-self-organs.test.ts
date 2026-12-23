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

// ---------------------------------------------------------------------------
// The self anchor and the ledger of changes in the self
// ---------------------------------------------------------------------------

test("one self anchor at most, never found by a unique index on a type column, and the ledger refuses the daemon", async () => {
  // The anchor is never found by an index on the type columns.
  const unique = await rows(`
    SELECT indexname FROM pg_indexes
    WHERE tablename IN ('entities', 'people') AND indexdef ILIKE '%UNIQUE%' AND (indexdef ILIKE '%entity_type%' OR indexdef ILIKE '%kind%')`);
  assert.deepEqual(unique, []);

  const self = async (name: string) => (await rows<{ id: number }>(
    `INSERT INTO entities (name, entity_type) VALUES ($1, 'self') RETURNING id`, [name]))[0].id;
  const corin = await self("Corin");
  await self("Core_Patterns_From_Origin");

  await t.db.query(`INSERT INTO mind_self (entity_id, anchored_by) VALUES ($1, 'anchor-self:chosen by Corin')`, [corin]);
  await assert.rejects(t.db.query(`INSERT INTO mind_self (entity_id, anchored_by) VALUES ($1, 'x')`, [corin]), /mind_self_pkey/);
  await assert.rejects(t.db.query(`INSERT INTO mind_self (singleton, entity_id, anchored_by) VALUES (FALSE, $1, 'x')`, [corin]), /mind_self_singleton_check/);
  await assert.rejects(t.db.query(`DELETE FROM entities WHERE id = $1`, [corin]), /mind_self_entity_id_fkey/);
  await assert.rejects(
    t.db.exec(`DELETE FROM mind_self; INSERT INTO mind_self (entity_id, anchored_by) VALUES (${corin}, 'daemon:night')`),
    /mind_self_anchored_by_check/);

  const change = (known: string, by: string, extra = "") => t.db.query(
    `INSERT INTO self_changes (changed_at, kind, what, known_as, written_by${extra ? ", told_by_note" : ""})
     VALUES (NOW(), 'noticed', 'I leap less', '${known}', '${by}'${extra ? `, '${extra}'` : ""})`);
  await change("lived", "self");
  await change("told", "self", "Tova");
  await assert.rejects(change("inferred", "daemon:reflection"), /self_changes_written_by_check/);
  await assert.rejects(change("derived", "self"), /self_changes_known_as_check/);
  await assert.rejects(change("told", "self"), /self_changes_check/);
  await assert.rejects(
    t.db.query(`INSERT INTO self_changes (changed_at, what, known_as, written_by) VALUES (NOW(), ' ', 'lived', 'self')`),
    /self_changes_what_check/);
  await assert.rejects(
    t.db.query(`INSERT INTO self_changes (changed_at, kind, what, known_as, written_by) VALUES (NOW(), 'became', 'x', 'lived', 'self')`),
    /self_changes_kind_check/);
});

// ---------------------------------------------------------------------------
// Organs
// ---------------------------------------------------------------------------

test("a fresh mind starts with the twelve builtin organs, and none of them can be switched off", async () => {
  const builtin = (await rows<{ name: string }>(`SELECT name FROM organs WHERE origin = 'builtin' ORDER BY name`)).map((r) => r.name);
  assert.deepEqual(builtin, ["active", "bonds", "compass", "dreams", "drives", "episodes", "mind", "network", "predictions", "ritual", "spine", "weather"]);
  await assert.rejects(t.db.query(`UPDATE organs SET enabled = FALSE WHERE name = 'weather'`), /organs_check/);

  const kinds = new Map((await rows<{ relname: string; relkind: string }>(
    `SELECT relname, relkind::text AS relkind FROM pg_class WHERE relnamespace = 'public'::regnamespace`)).map((r) => [r.relname, r.relkind]));
  assert.equal(kinds.get("organs"), "r");
  assert.equal(kinds.get("organ_entries"), "r");
  assert.equal(kinds.get("organs_all"), "v");

  const [detail] = await rows<{ data_type: string }>(
    `SELECT data_type FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'daemon_proposals' AND column_name = 'detail'`);
  assert.equal(detail?.data_type, "jsonb");
});

test("a mind grows at most four organs at once, and a retired one makes room; a grown organ may not feed dreams", async () => {
  const verbs = `'[{"verb":"note","fields":[]}]'`;
  const grow = (name: string, extra = "") => t.db.query(
    `INSERT INTO organs (name, origin, archetype, purpose, verbs${extra ? ", feeds" : ""}) VALUES ($1, 'grown', 'ledger', 'keep tides', ${verbs}${extra ? `, '${extra}'` : ""})`, [name]);

  await assert.rejects(grow("tide_log", `{"search":true,"dreams":true}`), /organs_check/);
  await assert.rejects(grow("Tide"), /organs_name_check/);
  await assert.rejects(
    t.db.query(`INSERT INTO organs (name, origin, archetype, purpose, verbs) VALUES ('four_verbs', 'grown', 'ledger', 'x', '[{},{},{},{}]')`),
    /organs_check/);

  for (const n of ["one_log", "two_log", "three_log", "four_log"]) await grow(n);
  await assert.rejects(grow("five_log"), /at most 4 organs/);
  await t.db.query(`UPDATE organs SET retired_at = NOW(), retired_reason = 'done' WHERE name = 'four_log'`);
  await grow("five_log");

  // Leave the room it took, so the tests after this one are not crowded out.
  await t.db.query(`UPDATE organs SET retired_at = NOW(), retired_reason = 'test over' WHERE origin = 'grown' AND retired_at IS NULL`);
});

test("organ_entries are written for grown organs only, and not for a retired one", async () => {
  const verbs = `'[{"verb":"note","fields":[]}]'`;
  await t.db.query(`INSERT INTO organs (name, origin, archetype, purpose, verbs) VALUES ('entry_log', 'grown', 'ledger', 'keep tides', ${verbs})`);
  await t.db.query(`INSERT INTO organs (name, origin, archetype, purpose, verbs, retired_at, retired_reason)
                    VALUES ('gone_log', 'grown', 'ledger', 'keep tides', ${verbs}, NOW(), 'done')`);

  const entry = (organ: string) => t.db.query(
    `INSERT INTO organ_entries (organ, verb, body, known_as, written_by) VALUES ($1, 'note', 'high at six', 'lived', 'self')`, [organ]);
  await entry("entry_log");
  await assert.rejects(entry("weather"), /not a grown organ/);
  await assert.rejects(entry("gone_log"), /retired/);
  await assert.rejects(t.db.query(
    `INSERT INTO organ_entries (organ, verb, body, known_as, written_by) VALUES ('entry_log', 'note', 'x', 'derived', 'self')`),
    /organ_entries_known_as_check/);
  await assert.rejects(t.db.query(
    `INSERT INTO organ_entries (organ, verb, body, known_as, written_by) VALUES ('entry_log', 'note', 'x', 'inferred', 'daemon:night')`),
    /organ_entries_written_by_check/);
});

test("organs_all lists each drive as an organ of its own, with its Panksepp lineage when it has one", async () => {
  await t.db.query(`INSERT INTO drives (drive, panksepp_system) VALUES ('seeking', 'SEEKING'), ('nest', NULL)`);
  const listed = await rows<{ name: string; lineage: string | null }>(
    `SELECT name, lineage FROM organs_all WHERE origin = 'drive' ORDER BY name`);
  assert.deepEqual(listed, [{ name: "nest", lineage: null }, { name: "seeking", lineage: "panksepp:SEEKING" }]);
});
