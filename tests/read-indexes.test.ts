// Phase 2, part A, item 4: indexes for the reads the daemon and the tools make
// most. Each test builds the query the code runs and asks
// Postgres (PGlite) for its plan with sequential scans switched off, so that
// "an index is usable for this query" is what is checked: the query and the
// index must match, which is what these are for.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { readLatestDriveSamples } from "../src/daemon/drives";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
before(async () => { t = await startTestDb(); });
after(async () => t.stop());

/** The plan text for `sql` with sequential scans off. */
async function plan(sql: string, params: unknown[] = []): Promise<string> {
  await t.db.exec(`SET enable_seqscan = off`);
  try {
    const rows = (await t.db.query<Record<string, string>>(`EXPLAIN ${sql}`, params)).rows;
    return rows.map((r) => Object.values(r)[0]).join("\n");
  } finally {
    await t.db.exec(`RESET enable_seqscan`);
  }
}

const exists = async (name: string) =>
  (await t.db.query(`SELECT 1 FROM pg_indexes WHERE indexname = $1`, [name])).rows.length === 1;

test("every index is there", async () => {
  const names = [
    "idx_observations_added_at", "idx_relations_from_entity", "idx_relations_to_entity",
    "idx_daemon_proposals_from_obs", "idx_daemon_proposals_to_obs", "idx_entities_lower_name",
    "idx_entities_squashed_name", "idx_drive_states_retention", "idx_drive_states_type_c", "idx_embeddings_reembed",
  ];
  for (const name of names) assert.ok(await exists(name), name);
});

test("the tick's 48-hour window is read by added_at", async () => {
  const p = await plan(`
    SELECT e.name, e.entity_type, o.context, o.content, o.added_at, o.emotion, o.weight
    FROM observations o JOIN entities e ON o.entity_id = e.id
    WHERE o.added_at > $1 ORDER BY o.added_at DESC`, ["2026-10-01T00:00:00Z"]);
  assert.match(p, /idx_observations_added_at/);
});

test("the night links pass's edited-since test reads both columns by index (migration 0016)", async () => {
  assert.ok(await exists("idx_observations_touched_at"));
  const p = await plan(`SELECT o.id FROM observations o WHERE o.added_at > $1::timestamptz OR o.touched_at > $2::timestamptz`,
    ["2026-10-01T00:00:00Z", "2026-10-01T00:00:00Z"]);
  assert.match(p, /idx_observations_added_at/);
  assert.match(p, /idx_observations_touched_at/);
  // Only rows that were touched are in it.
  const def = (await t.db.query<{ indexdef: string }>(`SELECT indexdef FROM pg_indexes WHERE indexname = 'idx_observations_touched_at'`)).rows[0].indexdef;
  assert.match(def, /WHERE \(?touched_at IS NOT NULL\)?/);
});

test("migration 0016 down drops the index and its record, twice over, and the file puts it back", async () => {
  const { readFileSync } = await import("node:fs");
  const down = readFileSync("migrations/postgres/down/0016.down.sql", "utf8");
  const up = readFileSync("migrations/postgres/0016_observations_touched_at_index.sql", "utf8");
  try {
    await t.db.exec(down);
    assert.equal(await exists("idx_observations_touched_at"), false);
    assert.equal((await t.db.query(`SELECT 1 FROM schema_migrations WHERE version = '0016'`)).rows.length, 0);
    await t.db.exec(down); // twice
    await t.db.exec(up);
    await t.db.exec(up); // and the up is safe to run twice
    assert.equal(await exists("idx_observations_touched_at"), true);
  } finally {
    if (!(await exists("idx_observations_touched_at"))) await t.db.exec(up);
    await t.db.exec(`INSERT INTO schema_migrations (version, checksum) VALUES ('0016', 'test') ON CONFLICT DO NOTHING`);
  }
});

test("every relation of a name is a bitmap of the two entity indexes", async () => {
  const p = await plan(`SELECT id FROM relations WHERE from_entity = $1 OR to_entity = $1`, ["Tova"]);
  assert.match(p, /idx_relations_from_entity/);
  assert.match(p, /idx_relations_to_entity/);
});

test("a proposal is found by either of its observations", async () => {
  assert.match(await plan(`SELECT id FROM daemon_proposals WHERE from_obs_id = $1`, [1]), /idx_daemon_proposals_from_obs/);
  assert.match(await plan(`SELECT id FROM daemon_proposals WHERE to_obs_id = $1`, [1]), /idx_daemon_proposals_to_obs/);
});

test("the name lookups use the expressions the code writes: lower(name), and the one with the spaces squashed", async () => {
  assert.match(await plan(`SELECT 1 FROM entities WHERE lower(name) = lower($1) LIMIT 1`, ["Tova"]), /idx_entities_lower_name/);
  // memory/entity-resolve.ts sameNameApartFromCase, word for word.
  const p = await plan(`
    SELECT id, name FROM entities
    WHERE name <> $1
      AND lower(regexp_replace(name, '[[:space:]]+', '', 'g')) = lower(regexp_replace($1, '[[:space:]]+', '', 'g'))
    ORDER BY id LIMIT 2`, ["Tova  Lusk"]);
  assert.match(p, /idx_entities_squashed_name/);
});

test("the drive retention thin deletes through its partial index", async () => {
  // daemon/drives.ts thinTickRows, word for word.
  const p = await plan(`
    DELETE FROM drive_states
    WHERE id IN (
      SELECT id FROM drive_states
      WHERE (source = 'tick' OR state_type = 'environment:house')
        AND created_at < $1
      ORDER BY created_at, id
      LIMIT $2
    )`, ["2026-10-01T00:00:00Z", 5000]);
  assert.match(p, /idx_drive_states_retention/);
});

test("the re-embed flag is read through its partial index", async () => {
  // embedding-backfill.ts, the renamed observations.
  const p = await plan(`
    SELECT em.id AS vector_id, o.id FROM embeddings em
    JOIN observations o ON em.source_type = 'observation' AND o.id = em.source_id
    WHERE em.metadata->>'reembed' = 'true'
    ORDER BY o.id ASC LIMIT 10`);
  assert.match(p, /idx_embeddings_reembed/);
  // And the edited journals.
  const journals = await plan(`
    SELECT j.id FROM embeddings em
    JOIN journals j ON em.source_type = 'journal' AND j.id = em.source_id
    WHERE em.metadata->>'reembed' = 'true'
    ORDER BY j.id ASC LIMIT 10`);
  assert.match(journals, /idx_embeddings_reembed/);
});

test("the latest drive sample per drive: the same answer as the LIKE query it replaces, from the range and the indexes", async () => {
  const rows: Array<[string, number | null, string, string]> = [
    // state_type, level, created_at, source
    ["drive:seeking", 0.2, "2026-10-20T10:00:00Z", "tick"],
    ["drive:seeking", 0.4, "2026-10-21T10:00:00Z", "perceive"],
    ["drive:seeking", 0.9, "2026-10-21T10:00:00Z", "pulse"], // same second: the higher id wins
    ["drive:rest", 0.7, "2026-10-19T08:00:00Z", "tick"],
    ["drive:rest", null, "2026-10-22T08:00:00Z", "safeword"], // the latest has no level: it is the answer, and skipped
    ["drive:old.retired", 0.1, "2026-09-01T00:00:00Z", "tick"], // a drive no longer defined still has its last sample
    ["drive:z", 0.5, "2026-10-01T00:00:00Z", "tick"],
    ["environment", null, "2026-10-22T09:00:00Z", "pulse"],
    ["environment:house", null, "2026-10-22T09:00:00Z", "tick"],
    ["driven", 0.3, "2026-10-22T09:00:00Z", "tick"], // not a drive: no colon
    ["drive;", 0.3, "2026-10-22T09:00:00Z", "tick"], // the character just above the range
    ["drive", 0.3, "2026-10-22T09:00:00Z", "tick"],
  ];
  await t.db.exec(`TRUNCATE drive_states RESTART IDENTITY`);
  for (const [type, level, at, source] of rows) {
    await t.db.query(`INSERT INTO drive_states (state_type, level, content, source, created_at) VALUES ($1, $2, '{}', $3, $4)`, [type, level, source, at]);
  }
  const got = await readLatestDriveSamples(t.env);
  const old = (await t.db.query<{ state_type: string; level: number | null }>(`
    SELECT DISTINCT ON (state_type) state_type, level, created_at
    FROM drive_states WHERE state_type LIKE 'drive:%'
    ORDER BY state_type, created_at DESC, id DESC`)).rows.filter((r) => r.level !== null);
  assert.deepEqual([...got.keys()].sort(), old.map((r) => r.state_type).sort());
  assert.deepEqual([...got.keys()].sort(), ["drive:old.retired", "drive:seeking", "drive:z"]);
  assert.equal(got.get("drive:seeking")!.level, 0.9);
  for (const r of old) assert.equal(got.get(r.state_type)!.level, r.level);

  // It runs on the range: with sequential scans off, the type index is what finds the types.
  const p = await plan(`
    SELECT state_type FROM drive_states
    WHERE state_type COLLATE "C" >= 'drive:' AND state_type COLLATE "C" < 'drive;'
    ORDER BY state_type COLLATE "C" LIMIT 1`);
  assert.match(p, /idx_drive_states_type_c/);
});
