// Lessons and their outcomes, the columns night links added to memory_links,
// thread areas and titles, the widened judgments checks, and the model stamps
// on embeddings and consolidation groups, against the baseline schema.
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

const rows = async <R extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  (await t.db.query<R>(sql, params)).rows;

// ---------------------------------------------------------------------------
// embeddings.embedding_model, consolidation_groups.composed_by
// ---------------------------------------------------------------------------

test("embeddings.embedding_model is a nullable text with no default: a vector written without a stamp has none, one written with it keeps it", async () => {
  const vec = `[${Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)).join(",")}]`;
  const [column] = await rows(
    `SELECT data_type, is_nullable, column_default FROM information_schema.columns
     WHERE table_name = 'embeddings' AND column_name = 'embedding_model'`);
  assert.deepEqual(column, { data_type: "text", is_nullable: "YES", column_default: null });

  await t.db.query(`INSERT INTO embeddings (id, source_type, source_id, embedding, content) VALUES ('obs-1-1', 'observation', 1, $1, 'no stamp')`, [vec]);
  await t.db.query(
    `INSERT INTO embeddings (id, source_type, source_id, embedding, content, embedding_model) VALUES ('obs-2-1', 'observation', 2, $1, 'stamped', 'gemini-embedding-2-preview')`, [vec]);
  assert.deepEqual(await rows(`SELECT id, embedding_model FROM embeddings ORDER BY id`),
    [{ id: "obs-1-1", embedding_model: null }, { id: "obs-2-1", embedding_model: "gemini-embedding-2-preview" }],
    "a row with no stamp is NULL, not guessed");
});

test("consolidation_groups.composed_by is a nullable model id, NULL unless the group says which model composed it", async () => {
  const [column] = await rows(
    `SELECT data_type, is_nullable, column_default FROM information_schema.columns
     WHERE table_name = 'consolidation_groups' AND column_name = 'composed_by'`);
  assert.deepEqual(column, { data_type: "text", is_nullable: "YES", column_default: null });

  const maud = (await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Maud composed_by', 'person') RETURNING id`))[0].id;
  await t.db.query(`INSERT INTO consolidation_groups (summary, entity_id, source_observation_ids) VALUES ('written without', $1, ARRAY[1])`, [maud]);
  await t.db.query(
    `INSERT INTO consolidation_groups (summary, entity_id, source_observation_ids, composed_by) VALUES ('written with', $1, ARRAY[1], '@cf/test/model')`, [maud]);
  assert.deepEqual(await rows(`SELECT summary, composed_by FROM consolidation_groups WHERE entity_id = $1 ORDER BY id`, [maud]),
    [{ summary: "written without", composed_by: null }, { summary: "written with", composed_by: "@cf/test/model" }]);
});

// ---------------------------------------------------------------------------
// lessons and lesson_outcomes
// ---------------------------------------------------------------------------

const lesson = (cols: string, vals: string) =>
  t.db.query(`INSERT INTO lessons (text, cue_text, source, ${cols}) VALUES ('a thing learned', 'a cue', 'self', ${vals})`);

test("lessons take the mind's own inferred lesson and a daemon's derived one that cites a row", async () => {
  await lesson("known_as, written_by", `'inferred', 'self'`);
  await lesson("known_as, written_by, evidence", `'derived', 'daemon:lessons', '[{"t":"observations","id":1}]'`);
  const [row] = await rows<{ status: string; strength: number; uses: number; shown_count: number; wrong_count: number }>(
    `SELECT status, strength, uses, shown_count, wrong_count FROM lessons WHERE written_by = 'self' ORDER BY id DESC LIMIT 1`);
  assert.deepEqual(row, { status: "kept", strength: 0, uses: 0, shown_count: 0, wrong_count: 0 });
});

test("lessons: a derived lesson cites, a daemon writes only derived ones, only the mind confirms, a lesson is kept or retired, its text is short", async () => {
  await assert.rejects(lesson("known_as, written_by", `'derived', 'daemon:lessons'`), /lessons_cited_check/, "a derived lesson cites");
  await assert.rejects(lesson("known_as, written_by, evidence", `'derived', 'daemon:lessons', '[]'`), /lessons_cited_check/, "an empty citation is none");
  await assert.rejects(lesson("known_as, written_by", `'inferred', 'daemon:lessons'`), /lessons_daemon_check/);
  await assert.rejects(lesson("known_as, written_by, evidence", `'derived', 'self', '[{"t":"observations","id":1}]'`), /lessons_daemon_check/);
  await assert.rejects(lesson("known_as, written_by, confirmed_by", `'inferred', 'self', 'daemon:x'`), /lessons_confirmed_check/);
  await assert.rejects(lesson("known_as, written_by, status", `'inferred', 'self', 'proposed'`), /lessons_status_check/, "kept or retired, nothing proposed");
  await assert.rejects(t.db.query(
    `INSERT INTO lessons (text, cue_text, source, known_as, written_by) VALUES ($1, 'c', 'self', 'inferred', 'self')`, ["x".repeat(601)]), /lessons_text_check/);
  await t.db.query(
    `INSERT INTO lessons (text, cue_text, source, known_as, written_by) VALUES ($1, 'c', 'self', 'inferred', 'self')`, ["x".repeat(600)]);
});

test("lesson_outcomes take helped, wrong, retired and broke, and nothing else; they go with their lesson", async () => {
  const [{ id }] = await rows<{ id: number }>(
    `INSERT INTO lessons (text, cue_text, source, known_as, written_by) VALUES ('outcome lesson', 'c', 'self', 'inferred', 'self') RETURNING id`);
  const outcome = (name: string) => t.db.query(`INSERT INTO lesson_outcomes (lesson_id, outcome, by) VALUES ($1, $2, 'self')`, [id, name]);
  for (const name of ["helped", "wrong", "retired", "broke"]) await outcome(name);
  await assert.rejects(outcome("maybe"), /lesson_outcomes_outcome_check/);
  await assert.rejects(t.db.query(`INSERT INTO lesson_outcomes (lesson_id, outcome, by) VALUES (999999, 'helped', 'self')`), /foreign key|violates/);
  assert.equal((await rows<{ n: number }>(`SELECT count(*)::int AS n FROM lesson_outcomes WHERE lesson_id = $1`, [id]))[0].n, 4);
  await t.db.query(`DELETE FROM lessons WHERE id = $1`, [id]);
  assert.equal((await rows<{ n: number }>(`SELECT count(*)::int AS n FROM lesson_outcomes WHERE lesson_id = $1`, [id]))[0].n, 0);
});

// ---------------------------------------------------------------------------
// memory_links: strength and the fade log
// ---------------------------------------------------------------------------

test("memory_links strength defaults to 1, is held between 0 and 1, and last_followed_at starts empty", async () => {
  const link = (strength?: number) => t.db.query<{ id: number }>(
    `INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by, reason${strength === undefined ? "" : ", strength"})
     VALUES ('observations', $1, 'observations', '1', 'history', 'continues', 'confirmed', 'lived', 'self', 'because'${strength === undefined ? "" : ", " + strength})
     RETURNING id`, [`strength-${strength ?? "default"}`]);
  const [{ id }] = (await link()).rows;
  assert.deepEqual(await rows(`SELECT strength, last_followed_at FROM memory_links WHERE id = $1`, [id]), [{ strength: 1, last_followed_at: null }]);
  await link(0);
  await link(0.5);
  await assert.rejects(link(-0.1), /memory_links_strength_check/);
  await assert.rejects(link(1.5), /memory_links_strength_check/);
});

test("link_fade_log records a fade or a restoring, with strengths between 0 and 1", async () => {
  const log = (reason: string, from = 1, to = 0.9) =>
    t.db.query(`INSERT INTO link_fade_log (link_id, reason, from_strength, to_strength) VALUES (1, $1, $2, $3)`, [reason, from, to]);
  await log("not_followed");
  await log("restored", 0.4, 1);
  await assert.rejects(log("forgotten"), /link_fade_log_reason_check/);
  await assert.rejects(log("not_followed", 1.2, 0.9), /link_fade_log_strength_check/);
  await assert.rejects(log("not_followed", 1, -0.1), /link_fade_log_strength_check/);
});

// ---------------------------------------------------------------------------
// judgments: pairs, and the passes, subjects and rules the checks allow
// ---------------------------------------------------------------------------

test("judgments take a pair with both ends, the links pass, and the offered and kept rules; a pair needs both ends and only a pair has two", async () => {
  const judge = (pass: string, subjectType: string | null, a: number | null, b: number | null = null, ruleDid: string | null = null) =>
    t.db.query(`INSERT INTO judgments (pass, subject_type, subject_id, subject_b_id, rule_did) VALUES ($1, $2, $3, $4, $5)`, [pass, subjectType, a, b, ruleDid]);

  await judge("links", "pair", 2, 1, "kept");
  await judge("links", "pair", 3, 1, "offered");
  await assert.rejects(judge("links", "pair", 1), /judgments_pair_check/, "a pair has both ends");
  await assert.rejects(judge("links", "pair", null, 1), /judgments_pair_check/);
  await assert.rejects(judge("links", "observation", 1, 2), /judgments_pair_check/, "only a pair has two");
  // An old judgment still passes, with no second end.
  await judge("redolence", "observation", 1, null, "rose");
  assert.equal((await rows<{ n: number }>(`SELECT count(*)::int AS n FROM judgments WHERE subject_b_id IS NOT NULL`))[0].n, 2);
  // The widening did not open the checks to anything.
  await assert.rejects(judge("sleeping", "observation", 1), /judgments_pass_check/);
  await assert.rejects(judge("links", "dream", 1), /judgments_subject_check/);
  await assert.rejects(judge("links", "pair", 1, 2, "maybe"), /judgments_rule_did_check/);
});

// ---------------------------------------------------------------------------
// thread areas and thread titles
// ---------------------------------------------------------------------------

test("thread_areas: a name is unique under its parent without regard to case, never blank, and an area is not its own parent", async () => {
  const us = (await rows<{ id: number }>(`INSERT INTO thread_areas (name) VALUES ('Us') RETURNING id`))[0].id;
  await assert.rejects(t.db.query(`INSERT INTO thread_areas (name) VALUES ('us')`), /thread_areas_name_key/, "unique per parent, case blind");
  await assert.rejects(t.db.query(`INSERT INTO thread_areas (name) VALUES ('  ')`), /thread_areas_name_check/);
  await assert.rejects(t.db.query(`INSERT INTO thread_areas (name) VALUES ($1)`, ["x".repeat(61)]), /thread_areas_name_check/);
  await t.db.query(`INSERT INTO thread_areas (name) VALUES ($1)`, ["x".repeat(60)]);
  // The same name under another parent is another area.
  const child = (await rows<{ id: number }>(`INSERT INTO thread_areas (name, parent_id) VALUES ('us', $1) RETURNING id`, [us]))[0].id;
  await assert.rejects(t.db.query(`INSERT INTO thread_areas (name, parent_id) VALUES ('US', $1)`, [us]), /thread_areas_name_key/);
  await assert.rejects(t.db.query(`UPDATE thread_areas SET parent_id = id WHERE id = $1`, [us]), /thread_areas_parent_check/);
  // A parent goes: its children move up, they are not deleted.
  await t.db.query(`DELETE FROM thread_areas WHERE id = $1`, [us]);
  assert.deepEqual(await rows(`SELECT parent_id FROM thread_areas WHERE id = $1`, [child]), [{ parent_id: null }]);
});

test("a thread's title is short and not blank, and an area that goes unfiles its threads rather than deleting them", async () => {
  const insertThread = (id: string, title: string | null) =>
    t.db.query(`INSERT INTO threads (id, thread_type, content, title) VALUES ($1, 'project', 'c', $2)`, [id, title]);
  await insertThread("t-title-ok", "x".repeat(80));
  await insertThread("t-title-none", null);
  await assert.rejects(insertThread("t-title-long", "x".repeat(81)), /threads_title_check/);
  await assert.rejects(insertThread("t-title-blank", "   "), /threads_title_check/);

  const area = (await rows<{ id: number }>(`INSERT INTO thread_areas (name) VALUES ('Filing area') RETURNING id`))[0].id;
  await t.db.query(`INSERT INTO threads (id, thread_type, content, area_id) VALUES ('t-filed', 'project', 'c', $1)`, [area]);
  await assert.rejects(t.db.query(`INSERT INTO threads (id, thread_type, content, area_id) VALUES ('t-nowhere', 'project', 'c', 99999)`), /threads_area_fk|foreign key/);
  await t.db.query(`DELETE FROM thread_areas WHERE id = $1`, [area]);
  assert.deepEqual(await rows(`SELECT id, area_id FROM threads WHERE id = 't-filed'`), [{ id: "t-filed", area_id: null }]);
});

test("thread_versions belong to their thread and go with it", async () => {
  await t.db.query(`INSERT INTO threads (id, thread_type, content) VALUES ('t-versioned', 'project', 'c')`);
  const version = (thread: string, n: number) =>
    t.db.query(`INSERT INTO thread_versions (thread_id, version_num, content, edited_by) VALUES ($1, $2, 'earlier words', 'self')`, [thread, n]);
  await version("t-versioned", 1);
  await version("t-versioned", 2);
  await assert.rejects(version("t-versioned", 2), /thread_versions_thread_id_version_num_key/);
  await assert.rejects(version("t-nowhere-at-all", 1), /thread_versions_thread_fk|foreign key/);
  await t.db.query(`DELETE FROM threads WHERE id = 't-versioned'`);
  assert.equal((await rows<{ n: number }>(`SELECT count(*)::int AS n FROM thread_versions WHERE thread_id = 't-versioned'`))[0].n, 0);
});
