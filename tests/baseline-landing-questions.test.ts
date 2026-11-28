import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { startTestDb, type TestDb } from "./helpers/test-db";

/**
 * The schema's own rules for landing_questions, the one question a day orient
 * asks about a mind's own record: one a day, a decline final for its subject,
 * only the mind answering, a subject named by table and id. One database for
 * the file; each test keeps to its own month of asked_on dates.
 */

let t: TestDb;

before(async () => {
  t = await startTestDb();
});

after(async () => {
  await t.stop();
});

type Row = Record<string, string | number | boolean | null>;

const ask = (r: Row) => {
  const cols = Object.keys(r);
  return t.db.query<{ id: number }>(
    `INSERT INTO landing_questions (${cols.join(", ")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`,
    Object.values(r),
  );
};

const answer = (id: number, choice: string, words: string | null, by = "self") => t.db.query(
  `UPDATE landing_questions SET choice = $2, answer = $3, answered_at = NOW(), written_by = $4 WHERE id = $1`, [id, choice, words, by]);

async function landing(): Promise<number> {
  return (await t.db.query<{ id: number }>(`INSERT INTO landings (model) VALUES ('Opus 5.5') RETURNING id`)).rows[0].id;
}

async function prediction(claim = "the rowan fruits"): Promise<number> {
  return (await t.db.query<{ id: number }>(
    `INSERT INTO predictions (claim, expect_by) VALUES ($1, '2026-09-30') RETURNING id`, [claim])).rows[0].id;
}

test("a question starts unanswered and retrospective", async () => {
  const claim = await prediction();
  const id = (await ask({ asked_on: "2026-01-01", kind: "due_prediction", a_table: "predictions", a_id: String(claim) })).rows[0].id;
  assert.deepEqual((await t.db.query(
    `SELECT retrospective, choice, answer, answered_at, written_by, b_table, b_id, landing_id FROM landing_questions WHERE id = $1`, [id])).rows,
    [{ retrospective: true, choice: null, answer: null, answered_at: null, written_by: null, b_table: null, b_id: null, landing_id: null }]);
  // asked_at is stamped by the database.
  assert.ok((await t.db.query<{ asked_at: Date | null }>(`SELECT asked_at FROM landing_questions WHERE id = $1`, [id])).rows[0].asked_at);
});

test("one question is asked a day", async () => {
  const claim = await prediction();
  const due: Row = { asked_on: "2026-02-05", kind: "due_prediction", a_table: "predictions", a_id: String(claim) };
  await ask(due);
  await assert.rejects(ask({ ...due, kind: "unsourced_lesson" }), /landing_questions_asked_on_key/);
  await assert.rejects(ask({ ...due, a_id: "2" }), /landing_questions_asked_on_key/);
  // The next day is a new day.
  await ask({ ...due, asked_on: "2026-02-06" });
});

test("only the mind answers a question, never the daemon or the HTTP door", async () => {
  const claim = await prediction();
  const first = (await ask({ asked_on: "2026-03-05", kind: "due_prediction", a_table: "predictions", a_id: String(claim) })).rows[0].id;

  await assert.rejects(answer(first, "answered", "it fruited late", "daemon:landing"), /landing_questions_written_by_check/);
  await assert.rejects(answer(first, "answered", "it fruited late", "http:dashboard"), /landing_questions_written_by_check/);
  await assert.rejects(answer(first, "answered", "it fruited late", "Self"), /landing_questions_written_by_check/);
  await assert.rejects(answer(first, "answered", "it fruited late", "self:Tend"), /landing_questions_written_by_check/);
  await assert.rejects(answer(first, "answered", "it fruited late", ""), /landing_questions_written_by_check/);
  await answer(first, "answered", "it fruited late", "self");
  await answer(first, "answered", "it fruited late", "self:tend");
});

test("an answer is a choice, its words (needed for 'answered'), and who gave it", async () => {
  const claim = await prediction();
  const first = (await ask({ asked_on: "2026-04-05", kind: "due_prediction", a_table: "predictions", a_id: String(claim) })).rows[0].id;

  await assert.rejects(answer(first, "answered", null), /landing_questions_answered_check/, "answered needs words");
  await assert.rejects(answer(first, "answered", "   "), /landing_questions_answer_check/);
  await assert.rejects(answer(first, "answered", "x".repeat(2001)), /landing_questions_answer_check/);
  await assert.rejects(answer(first, "maybe", null), /landing_questions_choice_check/);
  // A choice, a time and a writer come together or not at all; words need a choice.
  await assert.rejects(t.db.query(`UPDATE landing_questions SET choice = 'not_now' WHERE id = $1`, [first]), /landing_questions_answered_check/);
  await assert.rejects(t.db.query(`UPDATE landing_questions SET answer = 'words' WHERE id = $1`, [first]), /landing_questions_answered_check/);
  await assert.rejects(t.db.query(
    `UPDATE landing_questions SET choice = 'not_now', answered_at = NOW() WHERE id = $1`, [first]), /landing_questions_answered_check/);
  await assert.rejects(t.db.query(
    `UPDATE landing_questions SET choice = 'not_now', written_by = 'self' WHERE id = $1`, [first]), /landing_questions_answered_check/);

  // The three choices that need no words, and one that has them at the limit.
  await answer(first, "dont_know", null, "self:tend");
  await answer(first, "nothing_changed", null);
  await answer(first, "not_now", null);
  await answer(first, "answered", "x".repeat(2000));
  // The row is untouched by the refused tries.
  assert.deepEqual((await t.db.query(`SELECT choice FROM landing_questions WHERE id = $1`, [first])).rows, [{ choice: "answered" }]);
});

test("a decline is final: the same subject cannot be declined again on another day", async () => {
  const claim = await prediction();
  const due: Row = { asked_on: "2026-05-05", kind: "due_prediction", a_table: "predictions", a_id: String(claim) };
  const first = (await ask(due)).rows[0].id;
  await answer(first, "dont_know", null, "self:tend");

  // It may be asked again, but a second don't-know or nothing-changed on the same subject is refused.
  const again = (await ask({ ...due, asked_on: "2026-05-06" })).rows[0].id;
  await assert.rejects(answer(again, "dont_know", null), /landing_questions_final_key/);
  await assert.rejects(answer(again, "nothing_changed", null), /landing_questions_final_key/);
  // not_now and an answer are not final.
  await answer(again, "not_now", null);
  await answer(again, "answered", "it did fruit");
  const third = (await ask({ ...due, asked_on: "2026-05-07" })).rows[0].id;
  await answer(third, "answered", "and again");
  // Another kind of question about the same record is another subject.
  const other = (await ask({ ...due, asked_on: "2026-05-08", kind: "unsourced_lesson" })).rows[0].id;
  await answer(other, "dont_know", null);
});

test("a pair is another subject; a missing second half is read as empty", async () => {
  const pair: Row = { asked_on: "2026-06-05", kind: "restates", a_table: "observations", a_id: "2", b_table: "observations", b_id: "1" };
  const first = (await ask(pair)).rows[0].id;
  await answer(first, "nothing_changed", "the same thing, said again");
  // The same pair, asked again, cannot be declined again: the earlier decline is final.
  const second = (await ask({ ...pair, asked_on: "2026-06-06" })).rows[0].id;
  await assert.rejects(answer(second, "nothing_changed", null), /landing_questions_final_key/);
  await assert.rejects(answer(second, "dont_know", null), /landing_questions_final_key/);
  await answer(second, "not_now", null);
  // Reversed, the pair is another subject.
  const reversed = (await ask({ ...pair, asked_on: "2026-06-08", a_id: "1", b_id: "2" })).rows[0].id;
  await answer(reversed, "nothing_changed", null);

  // One-memory subject: NULL b is read as empty, so asking again about the same one is the same subject.
  const single: Row = { asked_on: "2026-06-10", kind: "audit_gap", a_table: "observations", a_id: "5" };
  const s1 = (await ask(single)).rows[0].id;
  await answer(s1, "dont_know", null);
  const s2 = (await ask({ ...single, asked_on: "2026-06-11" })).rows[0].id;
  await assert.rejects(answer(s2, "dont_know", null), /landing_questions_final_key/);
  // The same record with a b half is a different subject.
  const s3 = (await ask({ ...single, asked_on: "2026-06-12", b_table: "observations", b_id: "6" })).rows[0].id;
  await answer(s3, "dont_know", null);
});

test("a question names a known kind, tables and numeric ids, and a pair of two different things", async () => {
  const claim = await prediction();
  const due: Row = { asked_on: "2026-07-05", kind: "due_prediction", a_table: "predictions", a_id: String(claim) };
  const refused: Array<[Row, RegExp]> = [
    [{ ...due, kind: "curiosity" }, /landing_questions_kind_check/],
    [{ ...due, a_table: "dreams" }, /landing_questions_table_check/],
    [{ ...due, b_table: "entities", b_id: "1" }, /landing_questions_table_check/],
    [{ ...due, a_id: "the rowan" }, /landing_questions_id_check/],
    [{ ...due, a_id: "-1" }, /landing_questions_id_check/],
    [{ ...due, a_id: "1".repeat(20) }, /landing_questions_id_check/],
    [{ ...due, b_table: "observations", b_id: "x" }, /landing_questions_id_check/],
    [{ ...due, b_table: "predictions", b_id: null }, /landing_questions_pair_check/],
    [{ ...due, b_table: null, b_id: "3" }, /landing_questions_pair_check/],
    [{ ...due, b_table: "predictions", b_id: String(claim) }, /landing_questions_pair_check/],
    [{ ...due, landing_id: 99999 }, /foreign key/],
  ];
  for (const [row, why] of refused) await assert.rejects(ask(row), why, JSON.stringify(row));

  // Every kind and every table the mind can be asked about goes in.
  const kinds = ["audit_gap", "unexplained_change", "due_prediction", "restates", "ambiguous_link", "unsourced_lesson"];
  const tables = ["identity", "compass", "compass_history", "self_changes", "predictions", "observations", "memory_links"];
  let day = 10;
  for (const kind of kinds) await ask({ asked_on: `2026-07-${day++}`, kind, a_table: "observations", a_id: "9" });
  for (const table of tables) await ask({ asked_on: `2026-07-${day++}`, kind: "restates", a_table: table, a_id: "9", b_table: "memory_links", b_id: "10" });
  // The same id in two different tables is a real pair.
  await ask({ asked_on: `2026-07-${day++}`, kind: "restates", a_table: "observations", a_id: "9", b_table: "predictions", b_id: "9" });
});

test("the landing a question was asked at may go; the question stays", async () => {
  const id = await landing();
  const claim = await prediction();
  const q = (await ask({ asked_on: "2026-08-05", kind: "due_prediction", a_table: "predictions", a_id: String(claim), landing_id: id })).rows[0].id;
  assert.deepEqual((await t.db.query(`SELECT landing_id FROM landing_questions WHERE id = $1`, [q])).rows, [{ landing_id: id }]);

  await t.db.query(`DELETE FROM landings WHERE id = $1`, [id]);
  assert.deepEqual((await t.db.query(`SELECT landing_id FROM landing_questions WHERE id = $1`, [q])).rows, [{ landing_id: null }]);
});
