import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { startTestDb, type TestDb } from "./helpers/test-db";

/**
 * The schema's own refusals for a dream's recurrence rule, the compass
 * history, and a prediction's lesson, evidence and due_shown_at. One database
 * for the file; every test uses its own dates and rows.
 */

let t: TestDb;

before(async () => {
  t = await startTestDb();
});

after(async () => {
  await t.stop();
});

async function dream(date: string, extra = "", values: unknown[] = []): Promise<number> {
  const r = await t.db.query<{ id: number }>(
    `INSERT INTO dreams (dream_date, content${extra ? `, ${extra}` : ""}) VALUES ($1, 'a stair'${values.map((_, i) => `, $${i + 2}`).join("")}) RETURNING id`,
    [date, ...values],
  );
  return r.rows[0].id;
}

const formulaOf = async (id: number) =>
  (await t.db.query<{ f: string | null }>(`SELECT recurrence_formula AS f FROM dreams WHERE id = $1`, [id])).rows[0].f;

test("a dream says which recurrence rule counted it, v1 or v2, or nothing", async () => {
  const root = await dream("2026-09-01");
  const repeat = await dream("2026-09-02", "recurring_dream_id, recurrence_count", [root, 2]);
  // No default: a writer that names no rule leaves none.
  assert.equal(await formulaOf(root), null);
  assert.equal(await formulaOf(repeat), null);

  const v1 = await dream("2026-09-04", "recurrence_formula", ["v1"]);
  const v2 = await dream("2026-09-05", "recurrence_formula", ["v2"]);
  assert.equal(await formulaOf(v1), "v1");
  assert.equal(await formulaOf(v2), "v2");
});

test("a dream's recurrence rule that is not a rule is refused", async () => {
  await assert.rejects(dream("2026-09-06", "recurrence_formula", ["v3"]), /dreams_recurrence_formula_check/);
  await assert.rejects(dream("2026-09-07", "recurrence_formula", [""]), /dreams_recurrence_formula_check/);
  await assert.rejects(dream("2026-09-08", "recurrence_formula", ["V1"]), /dreams_recurrence_formula_check/);
  // And an existing dream cannot be relabelled to one.
  const id = await dream("2026-09-09", "recurrence_formula", ["v1"]);
  await assert.rejects(t.db.query(`UPDATE dreams SET recurrence_formula = 'v3' WHERE id = $1`, [id]), /dreams_recurrence_formula_check/);
  assert.equal(await formulaOf(id), "v1");
});

test("a compass row's history is written by a slug and goes with its compass row", async () => {
  const [{ id: compassId }] = (await t.db.query<{ id: number }>(
    `INSERT INTO compass (kind, content, weight) VALUES ('value', 'tend what grows', 0.7) RETURNING id`)).rows;

  await t.db.query(
    `INSERT INTO compass_history (compass_id, content, weight, written_by) VALUES ($1, 'tend what grows', 0.7, 'self')`, [compassId]);
  // The slug form allows the colon, dot, dash and underscore writers use.
  for (const by of ["self:tend", "http:dashboard", "daemon:night", "host:merge-a_b.c"]) {
    await t.db.query(`INSERT INTO compass_history (compass_id, content, written_by) VALUES ($1, 'x', $2)`, [compassId, by]);
  }

  await assert.rejects(
    t.db.query(`INSERT INTO compass_history (compass_id, content, written_by) VALUES ($1, 'x', 'Self Wrote This')`, [compassId]),
    /compass_history_written_by_check/);
  await assert.rejects(
    t.db.query(`INSERT INTO compass_history (compass_id, content, written_by) VALUES ($1, 'x', '')`, [compassId]),
    /compass_history_written_by_check/);
  await assert.rejects(
    t.db.query(`INSERT INTO compass_history (compass_id, content) VALUES ($1, 'x')`, [compassId]),
    /written_by/);
  await assert.rejects(
    t.db.query(`INSERT INTO compass_history (compass_id, content, written_by) VALUES (99999, 'x', 'self')`), /foreign key/);

  // A history row stamps when it was replaced.
  const stamped = await t.db.query<{ replaced_at: Date | null }>(
    `SELECT replaced_at FROM compass_history WHERE compass_id = $1 AND written_by = 'self'`, [compassId]);
  assert.ok(stamped.rows[0].replaced_at, "replaced_at defaults to now");

  // It goes with its compass row.
  const [{ id: other }] = (await t.db.query<{ id: number }>(
    `INSERT INTO compass (kind, content) VALUES ('belief', 'a passing one') RETURNING id`)).rows;
  await t.db.query(`INSERT INTO compass_history (compass_id, content, written_by) VALUES ($1, 'a passing one', 'self')`, [other]);
  await t.db.query(`DELETE FROM compass WHERE id = $1`, [other]);
  assert.equal((await t.db.query(`SELECT 1 FROM compass_history WHERE compass_id = $1`, [other])).rows.length, 0);
  // The other compass row's history is untouched.
  assert.ok((await t.db.query(`SELECT 1 FROM compass_history WHERE compass_id = $1`, [compassId])).rows.length > 0);
});

test("a prediction's lesson is words, at most 1000 characters", async () => {
  const [{ id: claim }] = (await t.db.query<{ id: number }>(
    `INSERT INTO predictions (claim, expect_by) VALUES ('the rowan fruits', '2026-09-30') RETURNING id`)).rows;

  // A prediction starts with no lesson, evidence or due_shown_at.
  assert.deepEqual((await t.db.query(
    `SELECT lesson, evidence_table, evidence_id, due_shown_at FROM predictions WHERE id = $1`, [claim])).rows,
    [{ lesson: null, evidence_table: null, evidence_id: null, due_shown_at: null }]);

  await t.db.query(`UPDATE predictions SET lesson = 'it needed the rain' WHERE id = $1`, [claim]);
  await t.db.query(`UPDATE predictions SET lesson = $2 WHERE id = $1`, [claim, "x".repeat(1000)]);
  await assert.rejects(t.db.query(`UPDATE predictions SET lesson = '   ' WHERE id = $1`, [claim]), /predictions_lesson_check/);
  await assert.rejects(t.db.query(`UPDATE predictions SET lesson = '' WHERE id = $1`, [claim]), /predictions_lesson_check/);
  await assert.rejects(t.db.query(`UPDATE predictions SET lesson = $2 WHERE id = $1`, [claim, "x".repeat(1001)]), /predictions_lesson_check/);
  // And a new prediction cannot be born with one.
  await assert.rejects(
    t.db.query(`INSERT INTO predictions (claim, expect_by, lesson) VALUES ('the plum', '2026-10-01', ' ')`), /predictions_lesson_check/);
});

test("a prediction's evidence is a table and an id, both or neither", async () => {
  const [{ id: claim }] = (await t.db.query<{ id: number }>(
    `INSERT INTO predictions (claim, expect_by) VALUES ('the pear fruits', '2026-09-30') RETURNING id`)).rows;

  await t.db.query(`UPDATE predictions SET evidence_table = 'observations', evidence_id = 1 WHERE id = $1`, [claim]);
  for (const table of ["journals", "events"]) {
    await t.db.query(`UPDATE predictions SET evidence_table = $2, evidence_id = 7 WHERE id = $1`, [claim, table]);
  }
  await t.db.query(`UPDATE predictions SET evidence_table = NULL, evidence_id = NULL WHERE id = $1`, [claim]);

  await t.db.query(`UPDATE predictions SET evidence_table = 'observations', evidence_id = 1 WHERE id = $1`, [claim]);
  // A table not on the list.
  await assert.rejects(t.db.query(`UPDATE predictions SET evidence_table = 'dreams' WHERE id = $1`, [claim]), /predictions_evidence_check/);
  // A table with no id, and an id that points at nothing.
  await assert.rejects(t.db.query(`UPDATE predictions SET evidence_id = NULL WHERE id = $1`, [claim]), /predictions_evidence_check/);
  await assert.rejects(t.db.query(`UPDATE predictions SET evidence_id = 0 WHERE id = $1`, [claim]), /predictions_evidence_check/);
  await assert.rejects(t.db.query(`UPDATE predictions SET evidence_id = -3 WHERE id = $1`, [claim]), /predictions_evidence_check/);
  assert.deepEqual((await t.db.query(`SELECT evidence_table, evidence_id FROM predictions WHERE id = $1`, [claim])).rows,
    [{ evidence_table: "observations", evidence_id: 1 }]);
});

test("a prediction records when its due notice was shown", async () => {
  const [{ id: claim }] = (await t.db.query<{ id: number }>(
    `INSERT INTO predictions (claim, expect_by) VALUES ('the quince fruits', '2026-09-30') RETURNING id`)).rows;
  await t.db.query(`UPDATE predictions SET due_shown_at = NOW() WHERE id = $1`, [claim]);
  assert.ok((await t.db.query<{ due_shown_at: Date | null }>(`SELECT due_shown_at FROM predictions WHERE id = $1`, [claim])).rows[0].due_shown_at);
  await t.db.query(`UPDATE predictions SET due_shown_at = NULL WHERE id = $1`, [claim]);
});
