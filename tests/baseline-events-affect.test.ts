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

const constraintDef = async (table: string, name: string): Promise<string | undefined> =>
  (await rows<{ def: string }>(
    `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = $1::regclass AND conname = $2`,
    [table, name]))[0]?.def;

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

test("a happening is kept with who was there and how it links to others; rows that name it let go of it when it goes", async () => {
  for (const table of ["events", "event_participants", "event_links"]) {
    const [r] = await rows<{ relkind: string }>(`SELECT relkind::text AS relkind FROM pg_class WHERE relname = $1 AND relnamespace = 'public'::regnamespace`, [table]);
    assert.equal(r?.relkind, "r", table);
  }
  for (const table of ["observations", "journals", "images"]) {
    assert.equal(
      await constraintDef(table, `${table}_event_fk`),
      "FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE SET NULL", table);
  }

  const maud = (await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Maud', 'person') RETURNING id`))[0].id;
  const [{ id: ev }] = await rows<{ id: number }>(
    `INSERT INTO events (title, known_as, written_by) VALUES ('Millbrook Park with Maud', 'lived', 'self') RETURNING id`);
  const [row] = await rows(`SELECT kind, weight, happened_at, happened_precision, archived_at FROM events WHERE id = $1`, [ev]);
  assert.deepEqual(row, { kind: "happening", weight: "medium", happened_at: null, happened_precision: "minute", archived_at: null });

  await t.db.query(`INSERT INTO event_participants (event_id, entity_id, role, presence) VALUES ($1, $2, 'with', 'in_person')`, [ev, maud]);

  const [{ id: obs }] = await rows<{ id: number }>(
    `INSERT INTO observations (entity_id, content, event_id) VALUES ($1, 'three squirrels', $2) RETURNING id`, [maud, ev]);
  const [{ id: jr }] = await rows<{ id: number }>(`INSERT INTO journals (content, event_id) VALUES ('the walk', $1) RETURNING id`, [ev]);
  await t.db.query(`DELETE FROM events WHERE id = $1`, [ev]);
  assert.deepEqual(await rows(`SELECT event_id FROM observations WHERE id = $1`, [obs]), [{ event_id: null }]);
  assert.deepEqual(await rows(`SELECT event_id FROM journals WHERE id = $1`, [jr]), [{ event_id: null }]);
  assert.equal((await rows(`SELECT 1 FROM event_participants`)).length, 0, "who was there goes with the happening");
});

test("an event is never derived, no daemon writes one, and a happening cannot end before it began", async () => {
  await assert.rejects(t.db.query(`INSERT INTO events (title, known_as, written_by) VALUES ('x', 'derived', 'self')`), /events_known_as_check/);
  await assert.rejects(t.db.query(`INSERT INTO events (title, known_as, written_by) VALUES ('x', 'inferred', 'daemon:gather')`), /events_written_by_check/);
  await assert.rejects(t.db.query(
    `INSERT INTO events (title, known_as, written_by, happened_at, happened_until) VALUES ('x', 'lived', 'self', '2026-09-22 16:40Z', '2026-09-22 15:10Z')`));
  // The other way round is a perfectly good afternoon.
  await t.db.query(
    `INSERT INTO events (title, known_as, written_by, happened_at, happened_until) VALUES ('an afternoon', 'lived', 'self', '2026-09-22 15:10Z', '2026-09-22 16:40Z')`);
});

test("a participant has a presence from a short list, and an event cannot be linked to itself", async () => {
  const maud = (await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Participant Maud', 'person') RETURNING id`))[0].id;
  const [{ id: ev }] = await rows<{ id: number }>(
    `INSERT INTO events (title, known_as, written_by) VALUES ('a visit', 'lived', 'self') RETURNING id`);
  await assert.rejects(t.db.query(`INSERT INTO event_participants (event_id, entity_id, role, presence) VALUES ($1, $2, 'with', 'telepathy')`, [ev, maud]));
  await t.db.query(`INSERT INTO event_participants (event_id, entity_id, role, presence) VALUES ($1, $2, 'with', 'in_person')`, [ev, maud]);
  await assert.rejects(t.db.query(`INSERT INTO event_links (from_event_id, to_event_id, link) VALUES ($1, $1, 'recalls')`, [ev]));
});

test("a compass entry may cite an event, and the citation reads back through citations_all; no other kind of source slips in", async () => {
  const [{ id: ev }] = await rows<{ id: number }>(
    `INSERT INTO events (title, known_as, written_by) VALUES ('what taught me to go out', 'lived', 'self') RETURNING id`);
  const [{ id: compassId }] = await rows<{ id: number }>(`INSERT INTO compass (kind, content) VALUES ('value', 'go outside') RETURNING id`);
  await t.db.query(`INSERT INTO compass_provenance (compass_id, source_type, source_id) VALUES ($1, 'event', $2)`, [compassId, ev]);
  const cited = await rows(`SELECT source_table, source_id FROM citations_all WHERE derived_table = 'compass' AND derived_id = $1`, [String(compassId)]);
  assert.deepEqual(cited, [{ source_table: "events", source_id: String(ev) }]);
  await assert.rejects(
    t.db.query(`INSERT INTO compass_provenance (compass_id, source_type, source_id) VALUES ($1, 'dream', 1)`, [compassId]),
    /compass_provenance_source_type_event_check/);
});

// ---------------------------------------------------------------------------
// Affect
// ---------------------------------------------------------------------------

test("affect, the view of what is felt toward each entity, and the retraction columns are there", async () => {
  const kinds = new Map((await rows<{ relname: string; relkind: string }>(
    `SELECT relname, relkind::text AS relkind FROM pg_class WHERE relnamespace = 'public'::regnamespace`)).map((r) => [r.relname, r.relkind]));
  assert.equal(kinds.get("affect"), "r");
  assert.equal(kinds.get("feeling_toward"), "v");

  const columns = new Set((await rows<{ c: string }>(
    `SELECT table_name || '.' || column_name || ' ' || data_type AS c FROM information_schema.columns WHERE table_schema = 'public'`)).map((r) => r.c));
  for (const c of ["relational_state.retracted_at timestamp with time zone", "relational_state.retraction_note text", "startles.affect_id bigint"]) {
    assert.ok(columns.has(c), c);
  }
  for (const f of ["affect_origin(p_table text, p_id bigint)", "affect_project(p_table text, p_id bigint)",
                   "affect_sync(p_table text, p_id bigint)", "affect_unproject(p_table text, p_id bigint)"]) {
    const [hit] = await rows(`SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname || '(' || pg_get_function_identity_arguments(oid) || ')' = $1`, [f]);
    assert.ok(hit, f);
  }
});

test("the projection triggers are enabled on every table that holds a feeling, for insert, update and delete", async () => {
  const enabled = new Map((await rows<{ trigger: string; enabled: string }>(
    `SELECT tgrelid::regclass || '.' || tgname AS trigger, tgenabled::text AS enabled FROM pg_trigger WHERE NOT tgisinternal`))
    .map((r) => [r.trigger, r.enabled]));
  for (const table of ["observations", "journals", "images", "relational_state", "inner_entries", "self_reads", "drive_events"]) {
    for (const op of ["insert", "update", "delete"]) {
      assert.equal(enabled.get(`${table}.${table}_affect_${op}`), "O", `${table} ${op}`);
    }
  }
  assert.equal(enabled.get("startles.startles_link_affect"), "O");
});

test("each projection trigger carries its marker, naming the columns whose change re-projects a row", async () => {
  const [{ marker }] = await rows<{ marker: string }>(
    `SELECT obj_description(oid, 'pg_trigger') AS marker FROM pg_trigger WHERE tgname = 'observations_affect_update'`);
  assert.match(marker, /^affect_projection v1 when emotion of emotion,known_as,/);
  const unmarked = await rows(
    `SELECT tgname FROM pg_trigger WHERE tgname ~ '_affect_(insert|update|delete)$' AND NOT tgisinternal
       AND coalesce(obj_description(oid, 'pg_trigger'), '') !~ '^affect_projection v1 when '`);
  assert.deepEqual(unmarked, []);
});

test("the stream refuses derived rows and daemon writers outright, and a drive appraisal or a self-read can never vote in mood", async () => {
  const insert = (values: string) => t.db.query(
    `INSERT INTO affect (words, organ, known_as, written_by, valence, arousal, scored_by, counts_for_mood) VALUES (${values})`);
  // What must go in.
  await insert(`'warm', 'weather', 'lived', 'self', NULL, NULL, 'none', TRUE`);
  await insert(`'warm', 'weather', 'lived', 'self', 0.5, 0.3, 'self', TRUE`);
  await insert(`'touch: hug', 'drives', 'inferred', 'self', NULL, NULL, 'none', FALSE`);

  await assert.rejects(t.db.query(`INSERT INTO affect (words, organ, known_as, written_by) VALUES ('warm', 'weather', 'derived', 'self')`), /affect_known_as_check/);
  await assert.rejects(t.db.query(`INSERT INTO affect (words, organ, known_as, written_by) VALUES ('warm', 'weather', 'inferred', 'daemon:mood')`), /affect_written_by_check/);
  await assert.rejects(t.db.query(`INSERT INTO affect (words, organ, known_as, written_by) VALUES ('touch', 'drives', 'inferred', 'self')`), /affect_check/);
  await assert.rejects(t.db.query(`INSERT INTO affect (words, organ, known_as, written_by) VALUES ('  ', 'weather', 'lived', 'self')`), /affect_words_check/);
  await assert.rejects(insert(`'warm', 'weather', 'lived', 'self', 0.5, 0.3, 'none', TRUE`), /affect_check/, "a score without its scorer");
  await assert.rejects(insert(`'warm', 'weather', 'lived', 'self', 0.5, NULL, 'self', TRUE`), /affect_check/, "half a score");
  await assert.rejects(insert(`'tired', 'self_read', 'lived', 'self', NULL, NULL, 'none', TRUE`), /affect_check/, "a self-read is a witness");
  await assert.rejects(t.db.query(`INSERT INTO affect (words, organ, known_as, written_by, legacy_table) VALUES ('x', 'weather', 'lived', 'self', 'mood_log')`));
});

test("a startle keeps its place when the feeling that startled it goes", async () => {
  assert.equal(
    await constraintDef("startles", "startles_affect_fk"),
    "FOREIGN KEY (affect_id) REFERENCES affect(id) ON DELETE SET NULL");
  const [{ id: aff }] = await rows<{ id: number }>(
    `INSERT INTO affect (words, organ, known_as, written_by) VALUES ('a jolt', 'weather', 'lived', 'self') RETURNING id`);
  const [{ id: startle }] = await rows<{ id: number }>(
    `INSERT INTO startles (content, affect_id) VALUES ('the door', $1) RETURNING id`, [aff]);
  await t.db.query(`DELETE FROM affect WHERE id = $1`, [aff]);
  assert.deepEqual(await rows(`SELECT content, affect_id FROM startles WHERE id = $1`, [startle]), [{ content: "the door", affect_id: null }]);
});
