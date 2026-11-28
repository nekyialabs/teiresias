import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { handleMindEntity } from "../src/tools/graph/shape";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
let restoreEmbedder: () => void;
// No network: the legacy entity edit re-embeds the renamed entity.
const fakeEmbed = async () => Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0));

async function entity(name: string, type: string): Promise<number> {
  const r = await t.db.query<{ id: number }>(
    `INSERT INTO entities (name, entity_type) VALUES ($1, $2) RETURNING id`,
    [name, type],
  );
  return r.rows[0].id;
}

async function relation(from: string, to: string, type = "knows"): Promise<number> {
  const r = await t.db.query<{ id: number }>(
    `INSERT INTO relations (from_entity, to_entity, relation_type) VALUES ($1, $2, $3) RETURNING id`,
    [from, to, type],
  );
  return r.rows[0].id;
}

async function edge(id: number) {
  const r = await t.db.query<{ from_entity: string; to_entity: string; from_entity_id: number | null; to_entity_id: number | null }>(
    `SELECT from_entity, to_entity, from_entity_id, to_entity_id FROM relations WHERE id = $1`,
    [id],
  );
  return r.rows[0];
}

async function feeling(person: string): Promise<number> {
  const r = await t.db.query<{ id: number }>(
    `INSERT INTO relational_state (person, feeling, intensity) VALUES ($1, 'warm', 'present') RETURNING id`,
    [person],
  );
  return r.rows[0].id;
}

async function feelingRow(id: number) {
  const r = await t.db.query<{ person: string; entity_id: number | null }>(
    `SELECT person, entity_id FROM relational_state WHERE id = $1`,
    [id],
  );
  return r.rows[0];
}

async function rejects(sql: string, params: unknown[], constraint: RegExp) {
  await assert.rejects(t.db.query(sql, params), (e: Error) => constraint.test(e.message));
}

before(async () => {
  restoreEmbedder = setEmbedderForTests(fakeEmbed);
  t = await startTestDb();
});

after(async () => {
  restoreEmbedder();
  await t.stop();
});

// ---------------------------------------------------------------------------
// 0027: provenance guards and the consolidation safety net
// ---------------------------------------------------------------------------

test("legacy writes carry no provenance and are never refused", async () => {
  const e = await entity("Linnet Tree", "concept");
  const r = await t.db.query<{ known_as: string | null; written_by: string | null }>(
    `INSERT INTO observations (entity_id, content) VALUES ($1, 'it flowered') RETURNING known_as, written_by`,
    [e],
  );
  assert.deepEqual(r.rows[0], { known_as: null, written_by: null });
  await t.db.query(`INSERT INTO journals (content, journal_type) VALUES ('a reading', 'reflection')`);
  await t.db.query(`INSERT INTO dreams (dream_date, content) VALUES ('2026-09-26', 'a stair')`);
});

test("a consolidation gist is derived, daemon-written, and cites what it summarizes", async () => {
  const e = await entity("Consolidation Subject", "concept");
  const src: number[] = [];
  for (const c of ["one", "two", "three"]) {
    const r = await t.db.query<{ id: number }>(`INSERT INTO observations (entity_id, content) VALUES ($1, $2) RETURNING id`, [e, c]);
    src.push(r.rows[0].id);
  }
  // Exactly the insert src/daemon/consolidation.ts makes today.
  const gist = await t.db.query<{ id: number; known_as: string; written_by: string }>(`
    INSERT INTO observations (entity_id, content, salience, weight, certainty, source, context, valid_from)
    VALUES ($1, 'one, two, three', 'active', 'medium', 'believed', 'consolidated', 'default', NOW())
    RETURNING id, known_as, written_by`, [e]);
  assert.equal(gist.rows[0].known_as, "derived");
  assert.equal(gist.rows[0].written_by, "daemon:consolidation");

  await t.db.query(
    `INSERT INTO consolidation_groups (summary, entity_id, source_observation_ids, consolidated_observation_id) VALUES ('one, two, three', $1, $2, $3)`,
    [e, src, gist.rows[0].id],
  );
  const cites = await t.db.query<{ source_id: string; role: string; pass: string }>(
    `SELECT source_id, role, pass FROM citations WHERE derived_table = 'observations' AND derived_id = $1 ORDER BY source_id::int`,
    [gist.rows[0].id],
  );
  assert.deepEqual(cites.rows, src.map((id) => ({ source_id: String(id), role: "summarizes", pass: "daemon:consolidation" })));

  // A consolidated row cannot be passed off as lived.
  await rejects(
    `INSERT INTO observations (entity_id, content, source, known_as) VALUES ($1, 'x', 'consolidated', 'lived')`,
    [e], /observations_consolidated_is_derived_check/,
  );
});

test("the provenance CHECKs refuse what the design forbids", async () => {
  const e = await entity("Check Subject", "concept");
  await rejects(`INSERT INTO observations (entity_id, content, known_as, written_by) VALUES ($1, 'x', 'lived', 'daemon:reflection')`,
    [e], /observations_daemon_is_derived_check/);
  await rejects(`INSERT INTO observations (entity_id, content, written_by) VALUES ($1, 'x', 'daemon:reflection')`,
    [e], /observations_daemon_is_derived_check/);
  await rejects(`INSERT INTO observations (entity_id, content, known_as) VALUES ($1, 'x', 'told')`,
    [e], /observations_told_has_teller_check/);
  await rejects(`INSERT INTO observations (entity_id, content, known_as) VALUES ($1, 'x', 'imported')`,
    [e], /observations_known_as_check/);
  await rejects(`INSERT INTO observations (entity_id, content, happened_precision) VALUES ($1, 'x', 'week')`,
    [e], /observations_happened_precision_check/);
  await rejects(`INSERT INTO journals (content, journal_type, known_as) VALUES ('x', 'reflection', 'lived')`,
    [], /journals_reflection_is_derived_check/);
  await rejects(`INSERT INTO dreams (dream_date, content, known_as) VALUES ('2026-09-26', 'x', 'lived')`,
    [], /dreams_is_derived_check/);

  const maud = await entity("Told Teller", "person");
  await t.db.query(`INSERT INTO observations (entity_id, content, known_as, told_by_entity_id) VALUES ($1, 'x', 'told', $2)`, [e, maud]);
  await t.db.query(`INSERT INTO observations (entity_id, content, known_as, told_by_note) VALUES ($1, 'x', 'told', 'a paper')`, [e]);
  await t.db.query(`INSERT INTO threads (id, thread_type, content, known_as, written_by, happened_precision) VALUES ('t-1', 'intention', 'x', 'lived', 'self', 'day')`);
});

test("derived_must_cite: off until both the trigger and the pass flag are on, then refuses an uncited derived row at COMMIT", async () => {
  const e = await entity("Cite Subject", "concept");
  const insertDerived = `INSERT INTO journals (content, journal_type, known_as, written_by) VALUES ('a reading', 'reflection', 'derived', 'daemon:reflection') RETURNING id`;

  // Created disabled: an uncited derived row still lands.
  await t.db.query(insertDerived);

  await t.db.exec(`ALTER TABLE journals ENABLE TRIGGER derived_must_cite`);
  try {
    // Trigger on, flag off for this pass: still lands.
    await t.db.query(insertDerived);

    await t.db.exec(`UPDATE mind_settings SET value = jsonb_set(value, '{reflection}', 'true') WHERE key = 'derived_must_cite'`);
    await assert.rejects(
      t.db.transaction(async (tx) => { await tx.query(insertDerived); }),
      /derived_must_cite: journals\.\d+ \(written_by daemon:reflection\) is derived and cites nothing/,
    );

    // Deferred: the citation may follow the row inside the transaction.
    const src = await t.db.query<{ id: number }>(`INSERT INTO observations (entity_id, content) VALUES ($1, 'source') RETURNING id`, [e]);
    const id = await t.db.transaction(async (tx) => {
      const j = await tx.query<{ id: number }>(insertDerived);
      await tx.query(
        `INSERT INTO citations (derived_table, derived_id, source_table, source_id, role, pass) VALUES ('journals', $1, 'observations', $2, 'reflects_on', 'daemon:reflection')`,
        [j.rows[0].id, String(src.rows[0].id)],
      );
      return j.rows[0].id;
    });
    assert.ok(id > 0);

    // Another pass whose flag is off is not held to it.
    await t.db.query(`INSERT INTO journals (content, known_as, written_by) VALUES ('x', 'derived', 'daemon:other')`);
  } finally {
    await t.db.exec(`ALTER TABLE journals DISABLE TRIGGER derived_must_cite`);
    await t.db.exec(`UPDATE mind_settings SET value = jsonb_set(value, '{reflection}', 'false') WHERE key = 'derived_must_cite'`);
  }
});

// ---------------------------------------------------------------------------
// 0028: link by id
// ---------------------------------------------------------------------------

test("a new relation links by id; the name stays as the display cache", async () => {
  const a = await entity("Link A", "person");
  const b = await entity("Link B", "place");
  const id = await relation("Link A", "Link B");
  assert.deepEqual(await edge(id), { from_entity: "Link A", to_entity: "Link B", from_entity_id: a, to_entity_id: b });

  // An id given wins and sets the name.
  const r = await t.db.query<{ id: number }>(
    `INSERT INTO relations (from_entity, to_entity, relation_type, from_entity_id) VALUES ('stale', 'Link B', 'x', $1) RETURNING id`,
    [a],
  );
  assert.equal((await edge(r.rows[0].id)).from_entity, "Link A");
});

test("rename keeps edges: raw UPDATE of entities.name rewrites the cached names", async () => {
  const a = await entity("Rename Me", "person");
  const b = await entity("Rename Other", "concept");
  const id = await relation("Rename Me", "Rename Other");
  const back = await relation("Rename Other", "Rename Me");
  const f = await feeling("Rename Me");
  assert.equal((await feelingRow(f)).entity_id, a);

  await t.db.query(`UPDATE entities SET name = 'Renamed' WHERE id = $1`, [a]);
  assert.deepEqual(await edge(id), { from_entity: "Renamed", to_entity: "Rename Other", from_entity_id: a, to_entity_id: b });
  assert.deepEqual(await edge(back), { from_entity: "Rename Other", to_entity: "Renamed", from_entity_id: b, to_entity_id: a });
  assert.deepEqual(await feelingRow(f), { person: "Renamed", entity_id: a });
});

test("rename keeps edges through the legacy entity edit, which renames relations before the entity", async () => {
  const a = await entity("Old Name", "person");
  const b = await entity("Edit Other", "concept");
  const id = await relation("Old Name", "Edit Other");
  const f = await feeling("Old Name");

  const out = await handleMindEntity(t.env, { action: "edit", entity_id: a, new_name: "New Name" });
  assert.match(out, /name: Old Name → New Name/);
  assert.deepEqual(await edge(id), { from_entity: "New Name", to_entity: "Edit Other", from_entity_id: a, to_entity_id: b });
  assert.deepEqual(await feelingRow(f), { person: "New Name", entity_id: a });
});

test("an edge to a name no entity has yet stays NULL, then attaches when the entity appears", async () => {
  const id = await relation("Later Thing", "Later Other");
  assert.equal((await edge(id)).from_entity_id, null);
  const later = await entity("Later Thing", "concept");
  assert.equal((await edge(id)).from_entity_id, later);
});

test("deleting an entity keeps its relations by name, with the id cleared", async () => {
  const gone = await entity("Gone Soon", "artifact");
  await entity("Stays", "concept");
  const id = await relation("Stays", "Gone Soon");
  await t.db.query(`DELETE FROM entities WHERE id = $1`, [gone]);
  const e = await edge(id);
  assert.equal(e.to_entity, "Gone Soon");
  assert.equal(e.to_entity_id, null);
});

test("relational_state: exact entities.name, then people.name, then one name apart from case and spaces; no match stays NULL and is reported", async () => {
  const julia = await entity("Julia Sync", "person");
  assert.equal((await feelingRow(await feeling("Julia Sync"))).entity_id, julia);
  // The same name apart from case and spaces is the same person (0039; Silas, 2 Oct).
  assert.equal((await feelingRow(await feeling("julia sync"))).entity_id, julia);
  assert.equal((await feelingRow(await feeling("JULIA  SYNC"))).entity_id, julia);
  // Two entities that match that loosely: nothing is guessed.
  await entity("Twin Sync", "person");
  await entity("TWIN SYNC", "person");
  assert.equal((await feelingRow(await feeling("twin sync"))).entity_id, null);

  // A people row whose name drifted from its entity still resolves.
  await t.db.exec(`SET session_replication_role = replica`);
  await t.db.query(`UPDATE people SET name = 'Jules Sync' WHERE id = $1`, [julia]);
  await t.db.exec(`SET session_replication_role = DEFAULT`);
  const viaPeople = await feeling("Jules Sync");
  assert.deepEqual(await feelingRow(viaPeople), { person: "Jules Sync", entity_id: julia });

  const unresolved = await feeling("Maud Hale Sync");
  assert.equal((await feelingRow(unresolved)).entity_id, null);
  const report = await t.db.query<{ detail: { id: number; person: string } }>(
    `SELECT detail FROM migration_reports WHERE step = '0028:relational_state_sync' AND (detail->>'id')::int = $1`,
    [unresolved],
  );
  assert.deepEqual(report.rows.map((r) => r.detail.person), ["Maud Hale Sync"]);

  // The report lists names: another feeling toward the same one adds nothing.
  await feeling("Maud Hale Sync");
  const reports = await t.db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM migration_reports WHERE step = '0028:relational_state_sync' AND detail->>'person' = 'Maud Hale Sync'`,
  );
  assert.equal(reports.rows[0].n, 1);
});
