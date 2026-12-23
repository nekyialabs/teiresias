// Sleep wave P1: the lessons core (src/memory/lessons.ts, 0056). Keep, list, outcome, the child lesson
// a break writes, strength and its read-time decay, the weak use a display is (D9), and the CHECKs the
// table keeps for what the code does not. PGlite, no network: the embedder is a stub.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { tagForTests } from "./helpers/tag";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { mcpContext } from "../src/memory/context";
import {
  LessonInputError, effectiveStrength, keepLesson, lessonCueText, lessonStrength, listLessons, missingEvidence,
  noteLessonsShown, readKeptLessonsByIds, recordOutcome, LessonRow,
} from "../src/memory/lessons";
import { LESSON_DECAY_DAYS, LESSON_SHOWN_CAP, LESSON_TEXT_MAX, LESSON_WRONG_WEIGHT } from "../src/shared/constants";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import type { Env } from "../src/types";
import { holdBaselineBarsForTests } from "./helpers/bars";
import { LESSON_BLANK, LESSON_MISSING, LESSON_RETIRED, LESSON_TOO_LONG } from "../src/voice/lessons";

// These fixtures craft their cosines against the baseline bars, not the Workers bars.
holdBaselineBarsForTests();

let t: TestDb;
let restore: () => void;
let embedded: string[] = [];
let down = false;
const vec = () => tagForTests(Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));
const fakeEmbed = async (_env: Env, text: string) => {
  embedded.push(text);
  if (down) throw new Error("embedder down");
  return vec();
};

const real = { log: console.log };
before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
});
after(async () => {
  await t.stop();
});
beforeEach(async () => {
  embedded = [];
  down = false;
  restore = setEmbedderForTests(fakeEmbed);
  await t.db.exec(`
    TRUNCATE lessons, lesson_outcomes, embeddings, predictions, observations, entities RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key = 'external_embedding';
  `);
  await allowExternalFlowsForTests(t);
});
afterEach(() => {
  restore();
  console.log = real.log;
});

const self = mcpContext({ knownAs: "inferred" });
const rows = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await t.db.query<T>(sql, params)).rows;
const lesson = async (id: number) => (await rows<Record<string, any>>(`SELECT * FROM lessons WHERE id = $1`, [id]))[0];
const quiet = () => { console.log = () => {}; };

test("lessonCueText leaves a line for each cue field that has words, then the text", async () => {
  assert.equal(lessonCueText({ text: "check the date" }), "check the date");
  assert.equal(
    lessonCueText({ goal: "ship the fix", taskKind: " deploy ", failureMode: null, broke: "the migration ran first", text: "run migrations last" }),
    "ship the fix\ndeploy\nthe migration ran first\nrun migrations last",
  );
});

test("keepLesson writes the mind's row first, then its vector: lesson-<id>, the cue as content, source lesson", async () => {
  const { id, embedded: ok } = await keepLesson(t.env, self, {
    text: "Read the file before editing it", goal: "edit a config", taskKind: "edit", failureMode: "stale copy", broke: "the copy was old", source: "self",
  });
  assert.equal(ok, true);
  const row = await lesson(id);
  assert.equal(row.text, "Read the file before editing it");
  assert.equal(row.cue_text, "edit a config\nedit\nstale copy\nthe copy was old\nRead the file before editing it");
  assert.equal(row.status, "kept");
  assert.equal(row.source, "self");
  assert.equal(row.known_as, "inferred");
  assert.equal(row.written_by, "self");
  assert.equal(row.confirmed_by, "self", "the mind's own: it wrote it");
  assert.equal(row.strength, 0);
  assert.deepEqual([row.uses, row.shown_count, row.wrong_count, row.last_used_at], [0, 0, 0, null]);
  assert.deepEqual(row.evidence, []);
  const [v] = await rows<{ id: string; source_type: string; source_id: number; content: string; metadata: Record<string, unknown> }>(
    `SELECT id, source_type, source_id, content, metadata FROM embeddings`);
  assert.deepEqual([v.id, v.source_type, v.source_id, v.content], [`lesson-${id}`, "lesson", id, row.cue_text]);
  assert.equal(v.metadata.source, "lesson");
  assert.equal(v.metadata.lesson_id, id);
  assert.deepEqual(embedded, [row.cue_text]);
});

test("a cue the writer gives is the cue; a daemon writer is derived and must cite; a lesson written by a tend actor is confirmed by it", async () => {
  const mine = await keepLesson(t.env, self, { text: "x", cue: "when the tide is out", source: "self" });
  assert.equal((await lesson(mine.id)).cue_text, "when the tide is out");

  // The CHECK: a derived lesson cites at least one row.
  quiet();
  await assert.rejects(keepLesson(t.env, mcpContext(), { text: "drafted", source: "tend", knownAs: "derived", writtenBy: "daemon:lessons", confirmedBy: "self:tend" }),
    /lessons_cited_check/);
  assert.equal((await rows(`SELECT 1 FROM lessons WHERE text = 'drafted'`)).length, 0);
  const { id } = await keepLesson(t.env, mcpContext(), {
    text: "drafted", source: "tend", knownAs: "derived", writtenBy: "daemon:lessons", confirmedBy: "self:tend",
    evidence: [{ t: "observations", id: 4 }, { t: "journals", id: 9 }],
  });
  const row = await lesson(id);
  assert.deepEqual([row.known_as, row.written_by, row.confirmed_by, row.source], ["derived", "daemon:lessons", "self:tend", "tend"]);
  assert.deepEqual(row.evidence, [{ t: "observations", id: 4 }, { t: "journals", id: 9 }]);

  // The same with the writer alone: a daemon: writer is derived by default, a self one inferred.
  const dflt = await keepLesson(t.env, mcpContext(), { text: "again", source: "tend", writtenBy: "daemon:lessons", evidence: [{ t: "events", id: 1 }] });
  assert.equal((await lesson(dflt.id)).known_as, "derived");
  assert.equal((await lesson(dflt.id)).confirmed_by, "self", "no confirmed_by given: the actor, which is the mind");
  const tendOwn = await keepLesson(t.env, mcpContext({ actor: "self:tend" }), { text: "in my words", source: "tend" });
  assert.deepEqual([(await lesson(tendOwn.id)).known_as, (await lesson(tendOwn.id)).written_by, (await lesson(tendOwn.id)).confirmed_by], ["inferred", "self:tend", "self:tend"]);
});

test("a blank or over-long text is refused with nothing written; exactly the maximum is kept", async () => {
  await assert.rejects(keepLesson(t.env, self, { text: "   ", source: "self" }), (e: unknown) => e instanceof LessonInputError && e.message === LESSON_BLANK);
  await assert.rejects(keepLesson(t.env, self, { text: "x".repeat(LESSON_TEXT_MAX + 1), source: "self" }), (e: unknown) => e instanceof LessonInputError && e.message === LESSON_TOO_LONG);
  assert.equal((await rows(`SELECT 1 FROM lessons`)).length, 0);
  assert.deepEqual(embedded, []);
  const { id } = await keepLesson(t.env, self, { text: "x".repeat(LESSON_TEXT_MAX), source: "self" });
  assert.equal((await lesson(id)).text.length, LESSON_TEXT_MAX);
});

test("a lesson is kept without a vector when the embedder is down or external_embedding is off; the backfill makes it up", async () => {
  quiet();
  down = true;
  const a = await keepLesson(t.env, self, { text: "kept while the embedder was down", source: "self" });
  assert.equal(a.embedded, false);
  assert.equal((await lesson(a.id)).status, "kept");
  assert.equal((await rows(`SELECT 1 FROM embeddings`)).length, 0);

  down = false;
  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('external_embedding', 'false'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
  embedded = [];
  const b = await keepLesson(t.env, self, { text: "kept at home", source: "self" });
  assert.equal(b.embedded, false);
  assert.deepEqual(embedded, [], "nothing leaves the box");
  assert.equal((await rows(`SELECT 1 FROM embeddings`)).length, 0);
});

test("missingEvidence names each row that is not there (an id past int4 is a row that is not there)", async () => {
  const e = (await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person') RETURNING id`))[0].id;
  const o = (await rows<{ id: number }>(`INSERT INTO observations (entity_id, content) VALUES ($1, 'a thing') RETURNING id`, [e]))[0].id;
  assert.deepEqual(await missingEvidence(t.env, [{ t: "observations", id: o }]), []);
  assert.deepEqual(await missingEvidence(t.env, [{ t: "observations", id: o }, { t: "journals", id: 999 }, { t: "predictions", id: 3_000_000_000 }]),
    ["journals #999", "predictions #3000000000"]);
});

test("strength is ln(1 + uses + 0.2 min(shown, 10)) - LESSON_WRONG_WEIGHT wrong, floored at 0; effective strength takes a day in 180 off, floored at 0", () => {
  assert.equal(lessonStrength({ uses: 0, shown_count: 0, wrong_count: 0 }), 0);
  assert.ok(Math.abs(lessonStrength({ uses: 1, shown_count: 0, wrong_count: 0 }) - Math.log(2)) < 1e-12);
  assert.ok(Math.abs(lessonStrength({ uses: 2, shown_count: 5, wrong_count: 1 }) - (Math.log(4) - LESSON_WRONG_WEIGHT)) < 1e-12);
  // Item 18: two wrongs against three uses used to zero a lesson (0.7 each); the weight is 0.35 now (an uncalibrated guess).
  assert.equal(LESSON_WRONG_WEIGHT, 0.35);
  const r2 = (x: number) => Math.round(x * 100) / 100;
  assert.equal(r2(lessonStrength({ uses: 3, shown_count: 0, wrong_count: 2 })), 0.69, "three uses, two wrongs: about one use's worth is left");
  assert.equal(r2(lessonStrength({ uses: 2, shown_count: 0, wrong_count: 2 })), 0.4, "as many wrongs as uses keeps a little");
  assert.ok(lessonStrength({ uses: 2, shown_count: 0, wrong_count: 3 }) < 0.06, "more wrongs than uses is down to about nothing");
  assert.equal(lessonStrength({ uses: 1, shown_count: 0, wrong_count: 3 }), 0, "and can reach nothing");
  assert.equal(lessonStrength({ uses: 0, shown_count: 0, wrong_count: 3 }), 0, "floored");
  assert.equal(lessonStrength({ uses: 0, shown_count: 99, wrong_count: 0 }), lessonStrength({ uses: 0, shown_count: LESSON_SHOWN_CAP, wrong_count: 0 }), "displays count to the cap");

  const now = new Date("2026-10-20T12:00:00Z");
  const base = { strength: 1, last_used_at: null, created_at: "2026-10-20T12:00:00Z" } as LessonRow;
  assert.equal(effectiveStrength(base, now), 1);
  assert.ok(Math.abs(effectiveStrength({ ...base, created_at: new Date(now.getTime() - 90 * 86400000).toISOString() }, now) - 0.5) < 1e-9);
  assert.ok(Math.abs(effectiveStrength({ ...base, created_at: "2020-01-01T00:00:00Z", last_used_at: new Date(now.getTime() - 90 * 86400000).toISOString() }, now) - 0.5) < 1e-9, "last use, not creation, once it has one");
  assert.equal(effectiveStrength({ ...base, created_at: new Date(now.getTime() - 3 * LESSON_DECAY_DAYS * 86400000).toISOString() }, now), 0);
  assert.equal(effectiveStrength({ ...base, created_at: "2099-01-01T00:00:00Z" }, now), 1, "a clock ahead never adds");
});

test("helped is a strong use: uses, last_used_at and strength move, a lesson_outcomes row is appended", async () => {
  const { id } = await keepLesson(t.env, self, { text: "back up first", source: "self" });
  const r = await recordOutcome(t.env, self, id, { outcome: "helped", note: "saved a bad migration" });
  assert.equal(r.child, undefined);
  assert.equal(r.lesson.uses, 1);
  assert.ok(Math.abs(r.lesson.strength - Math.log(2)) < 1e-6);
  assert.ok(r.lesson.last_used_at);
  await recordOutcome(t.env, self, id, { outcome: "helped" });
  const row = await lesson(id);
  assert.equal(row.uses, 2);
  assert.ok(Math.abs(row.strength - Math.log(3)) < 1e-6);
  const out = await rows(`SELECT lesson_id::int AS lesson_id, outcome, note, by, child_lesson_id FROM lesson_outcomes ORDER BY id`);
  assert.deepEqual(out, [
    { lesson_id: id, outcome: "helped", note: "saved a bad migration", by: "self", child_lesson_id: null },
    { lesson_id: id, outcome: "helped", note: null, by: "self", child_lesson_id: null },
  ]);
});

test("wrong lowers strength and counts; with broke it also keeps a child lesson beside it, linked to it, and embeds the child", async () => {
  const { id } = await keepLesson(t.env, self, { text: "retry once", goal: "call the api", taskKind: "api", failureMode: "flaky", source: "self" });
  await recordOutcome(t.env, self, id, { outcome: "helped" });
  await recordOutcome(t.env, self, id, { outcome: "helped" });
  const plain = await recordOutcome(t.env, self, id, { outcome: "wrong", note: "it was not flaky" });
  assert.equal(plain.child, undefined);
  assert.equal(plain.lesson.wrong_count, 1);
  assert.ok(Math.abs(plain.lesson.strength - (Math.log(3) - LESSON_WRONG_WEIGHT)) < 1e-6);
  assert.equal(plain.lesson.uses, 2, "wrong takes no use");

  embedded = [];
  const broke = await recordOutcome(t.env, self, id, { outcome: "wrong", broke: "I assumed the api was idempotent" });
  assert.equal(broke.lesson.wrong_count, 2);
  const child = broke.child!;
  assert.equal(child.parent_lesson_id, id);
  assert.equal(child.text, "I assumed the api was idempotent");
  assert.equal(child.broke, "I assumed the api was idempotent");
  assert.deepEqual([child.goal, child.task_kind, child.failure_mode], ["call the api", "api", "flaky"], "the parent's cue fields carry");
  assert.deepEqual([child.source, child.known_as, child.written_by, child.status], ["self", "inferred", "self", "kept"]);
  assert.deepEqual(embedded, [child.cue_text], "the child is embedded after the commit");
  assert.equal((await rows(`SELECT 1 FROM embeddings WHERE id = $1`, [`lesson-${child.id}`])).length, 1);

  const out = await rows(`SELECT lesson_id::int AS lesson_id, outcome, child_lesson_id::int AS child FROM lesson_outcomes ORDER BY id`);
  assert.deepEqual(out.slice(-2), [{ lesson_id: id, outcome: "wrong", child: null }, { lesson_id: id, outcome: "broke", child: child.id }]);
  assert.equal(out.length, 5);
  // broke is read only with wrong.
  const helped = await recordOutcome(t.env, self, id, { outcome: "helped", broke: "ignored" });
  assert.equal(helped.child, undefined);
});

test("a break that cannot be kept (over-long) writes nothing: no count, no outcome row", async () => {
  const { id } = await keepLesson(t.env, self, { text: "a", source: "self" });
  await assert.rejects(recordOutcome(t.env, self, id, { outcome: "wrong", broke: "y".repeat(LESSON_TEXT_MAX + 1) }), (e: unknown) => e instanceof LessonInputError && e.message === LESSON_TOO_LONG);
  assert.equal((await lesson(id)).wrong_count, 0);
  assert.equal((await rows(`SELECT 1 FROM lesson_outcomes`)).length, 0);
});

test("retire sets status retired with the note, withdraws the vector, and takes no further outcome; a lesson that is not there is refused", async () => {
  const { id } = await keepLesson(t.env, self, { text: "old habit", source: "self" });
  assert.equal((await rows(`SELECT 1 FROM embeddings`)).length, 1);
  const r = await recordOutcome(t.env, self, id, { outcome: "retire", note: "no longer true" });
  assert.equal(r.lesson.status, "retired");
  assert.equal(r.lesson.retired_note, "no longer true");
  assert.ok(r.lesson.retired_at);
  assert.equal((await rows(`SELECT 1 FROM embeddings`)).length, 0, "its vector is withdrawn");
  assert.equal((await rows<{ outcome: string }>(`SELECT outcome FROM lesson_outcomes`))[0].outcome, "retired");

  for (const outcome of ["helped", "wrong", "retire"] as const) {
    await assert.rejects(recordOutcome(t.env, self, id, { outcome }), (e: unknown) => e instanceof LessonInputError && e.message === LESSON_RETIRED(id));
  }
  await assert.rejects(recordOutcome(t.env, self, 404, { outcome: "helped" }), (e: unknown) => e instanceof LessonInputError && e.message === LESSON_MISSING(404));
  assert.equal((await rows(`SELECT 1 FROM lesson_outcomes`)).length, 1, "the refusals wrote nothing");
});

test("a display is a weak use: shown_count moves, uses and last_used_at never do, strength follows the formula, retired ones are not touched", async () => {
  const a = await keepLesson(t.env, self, { text: "a", source: "self" });
  const b = await keepLesson(t.env, self, { text: "b", source: "self" });
  const gone = await keepLesson(t.env, self, { text: "gone", source: "self" });
  await recordOutcome(t.env, self, gone.id, { outcome: "retire" });
  const at = new Date("2026-10-20T09:30:00Z");

  await noteLessonsShown(t.env, [a.id, gone.id], at);
  const A = await lesson(a.id);
  assert.deepEqual([A.shown_count, A.uses], [1, 0]);
  assert.equal(A.last_used_at, null, "a display does not reset the decay clock");
  assert.ok(Math.abs(A.strength - Math.log(1.2)) < 1e-6);
  assert.equal((await lesson(b.id)).shown_count, 0, "only those named");
  assert.equal((await lesson(gone.id)).shown_count, 0, "a retired lesson is not shown, so not counted");

  for (let i = 0; i < 14; i++) await noteLessonsShown(t.env, [a.id]);
  const capped = await lesson(a.id);
  assert.equal(capped.shown_count, 15);
  assert.equal(capped.uses, 0);
  assert.ok(Math.abs(capped.strength - Math.log(1 + 0.2 * LESSON_SHOWN_CAP)) < 1e-6, "displays count to the cap");

  // Only a real use moves last_used_at: shown after a use, it keeps the time of the use.
  const used = await keepLesson(t.env, self, { text: "used", source: "self" });
  await recordOutcome(t.env, self, used.id, { outcome: "helped" });
  const usedAt = new Date((await lesson(used.id)).last_used_at).toISOString();
  await new Promise((r) => setTimeout(r, 15));
  await noteLessonsShown(t.env, [used.id], new Date());
  const shownAfter = await lesson(used.id);
  assert.equal(new Date(shownAfter.last_used_at).toISOString(), usedAt, "shown, not used: the clock stays where the use put it");
  assert.equal(shownAfter.shown_count, 1);
  // So a lesson shown every day and never used fades from its creation, as one never shown does.
  const never = await keepLesson(t.env, self, { text: "shown, never used", source: "self" });
  for (let i = 0; i < 5; i++) await noteLessonsShown(t.env, [never.id]);
  const neverRow = await lesson(never.id);
  assert.equal(neverRow.last_used_at, null);
  const farFuture = new Date(Date.now() + 400 * 86400000);
  assert.equal(effectiveStrength(neverRow as LessonRow, farFuture), 0, "400 days on, with displays and no use, nothing is left");

  // A wrong lesson shown still pays for its wrongs.
  await recordOutcome(t.env, self, b.id, { outcome: "wrong" });
  await noteLessonsShown(t.env, [b.id]);
  assert.equal((await lesson(b.id)).strength, 0);
  await noteLessonsShown(t.env, []);
});

test("readKeptLessonsByIds returns kept lessons only, as typed rows; listLessons is strength order and filters by status", async () => {
  const a = await keepLesson(t.env, self, { text: "weakest", source: "self" });
  const b = await keepLesson(t.env, self, { text: "strongest", source: "self", evidence: [{ t: "events", id: 2 }] });
  const c = await keepLesson(t.env, self, { text: "middle", source: "self" });
  const d = await keepLesson(t.env, self, { text: "retired one", source: "self" });
  await recordOutcome(t.env, self, b.id, { outcome: "helped" });
  await recordOutcome(t.env, self, b.id, { outcome: "helped" });
  await recordOutcome(t.env, self, c.id, { outcome: "helped" });
  await recordOutcome(t.env, self, d.id, { outcome: "retire" });

  const read = await readKeptLessonsByIds(t.env, [a.id, b.id, d.id, 999]);
  assert.deepEqual(read.map((l) => l.id), [a.id, b.id]);
  assert.equal(typeof read[1].id, "number");
  assert.equal(typeof read[1].created_at, "string");
  assert.deepEqual(read[1].evidence, [{ t: "events", id: 2 }]);
  assert.deepEqual(await readKeptLessonsByIds(t.env, []), []);

  assert.deepEqual((await listLessons(t.env, {})).map((l) => l.text), ["strongest", "middle", "weakest"]);
  assert.deepEqual((await listLessons(t.env, { status: "retired" })).map((l) => l.text), ["retired one"]);
  assert.deepEqual((await listLessons(t.env, { limit: 2 })).map((l) => l.text), ["strongest", "middle"]);
});

test("the table's own checks hold what the code does not: a daemon writer is derived, a confirmer is the mind, counts do not go negative", async () => {
  quiet();
  const attempt = (sql: string, params: unknown[] = []) => t.db.query(sql, params);
  const ins = (cols: string, vals: string) => `INSERT INTO lessons (text, cue_text, source, ${cols}) VALUES ('t', 't', 'self', ${vals})`;
  await assert.rejects(attempt(ins("known_as, written_by", `'inferred', 'daemon:lessons'`)), /lessons_daemon_check/);
  await assert.rejects(attempt(ins("known_as, written_by, evidence", `'derived', 'self', '[{"t":"events","id":1}]'`)), /lessons_daemon_check/);
  await assert.rejects(attempt(ins("known_as, written_by, confirmed_by", `'inferred', 'self', 'daemon:x'`)), /lessons_confirmed_check/);
  await assert.rejects(attempt(ins("known_as, written_by, status", `'inferred', 'self', 'proposed'`)), /lessons_status_check/);
  await assert.rejects(attempt(ins("known_as, written_by, strength", `'inferred', 'self', -1`)), /lessons_counts_check/);
  await assert.rejects(attempt(`INSERT INTO lessons (text, cue_text, source, known_as, written_by) VALUES ('${"x".repeat(601)}', 't', 'self', 'inferred', 'self')`), /lessons_text_check/);
  await assert.rejects(attempt(`INSERT INTO lesson_outcomes (lesson_id, outcome, by) VALUES (1, 'helped', 'self')`), /foreign key|violates/);
});
