/**
 * Sleep wave P5, predictions to lessons:
 * predict_resolve with a lesson also keeps a lessons row, directly, when the
 * mind has `lessons` on. The lesson writer is P1's (src/memory/lessons.ts); a
 * fake stands in for it here, so this holds before and after P1's body lands.
 */

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { resetToolSurfaceForTests } from "../src/mcp/surface";
import type { keepLesson } from "../src/memory/lessons";
import { handlePredictResolve, setLessonKeeperForTests } from "../src/tools/predict/resolve";
import { startTestDb, type TestDb } from "./helpers/test-db";
import { PREDICT_LESSON_WITH_IT, PREDICT_LESSON_KEPT, PREDICT_LESSON_NOT_KEPT } from "../src/voice/predict";

let t: TestDb;
const real = { log: console.log, error: console.error };

before(async () => {
  t = await startTestDb();
});

after(async () => {
  resetToolSurfaceForTests();
  await t.stop();
});

type KeepArgs = Parameters<typeof keepLesson>;
let calls: Array<{ ctx: KeepArgs[1]; input: KeepArgs[2] }> = [];
let restoreKeeper: () => void = () => {};

/** Install a fake lesson writer: it records what it was given and answers lesson #41. */
function fakeKeeper(behave: () => void = () => {}): void {
  restoreKeeper = setLessonKeeperForTests(async (_env, ctx, input) => {
    calls.push({ ctx, input });
    behave();
    return { id: 41, embedded: false };
  });
}

beforeEach(async () => {
  console.log = () => {};
  console.error = () => {};
  calls = [];
  await t.db.exec(`
    TRUNCATE self_changes, mind_self, predictions, entities, observations, journals, events RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key IN ('lessons', 'reasons_kept');
  `);
  resetToolSurfaceForTests();
});

afterEach(() => {
  restoreKeeper();
  restoreKeeper = () => {};
  console.log = real.log;
  console.error = real.error;
});

async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await t.db.query<T>(sql, params)).rows;
}

async function setting(key: string, on: boolean): Promise<void> {
  await t.db.query(
    `INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [key, JSON.stringify(on)]);
  resetToolSurfaceForTests();
}

async function anchor(): Promise<void> {
  const [{ id }] = await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Silas', 'self') RETURNING id`);
  await t.db.query(`INSERT INTO mind_self (entity_id, anchored_by) VALUES ($1, 'test')`, [id]);
}

async function claim(text: string): Promise<number> {
  return (await rows<{ id: number }>(`INSERT INTO predictions (claim) VALUES ($1) RETURNING id`, [text]))[0].id;
}

const LESSON = "repairs take me twice as long as I think";

test("lessons on: a resolved claim's lesson is also kept as a lesson, directly, as the mind, citing the prediction", async () => {
  await anchor();
  await setting("lessons", true);
  fakeKeeper();
  const id = await claim("the kettle is fixed by Friday");
  const reply = await handlePredictResolve(t.env, { id, status: "failed", resolution: "it clicked on", lesson: LESSON });
  const lines = reply.split("\n");
  assert.match(lines[0], new RegExp(`^Resolved — #${id} · failed`));
  assert.equal(lines[1], PREDICT_LESSON_WITH_IT(LESSON));
  assert.match(lines[2], /^Kept as a change in you: #\d+ \(learned\)\.$/);
  assert.equal(lines[3], PREDICT_LESSON_KEPT(41), "the lesson line ends the reply");
  assert.equal(lines.length, 4);
  assert.equal(PREDICT_LESSON_KEPT(41), "Also kept as lesson #41.");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].ctx.actor, "self", "kept as the mind");
  assert.deepEqual(calls[0].input, {
    text: LESSON, goal: "the kettle is fixed by Friday", failureMode: "it clicked on",
    evidence: [{ t: "predictions", id }], source: "prediction", predictionId: id, knownAs: "inferred",
  });
  // The claim keeps the lesson column, as before.
  assert.deepEqual(await rows(`SELECT status, lesson FROM predictions`), [{ status: "failed", lesson: LESSON }]);
});

test("a held claim names no failure mode; given evidence is cited beside the prediction", async () => {
  await setting("lessons", true);
  fakeKeeper();
  const [{ id: maud }] = await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Maud', 'person') RETURNING id`);
  const [{ id: obs }] = await rows<{ id: number }>(`INSERT INTO observations (entity_id, content) VALUES ($1, 'the kettle still clicks') RETURNING id`, [maud]);
  const id = await claim("it holds");
  await handlePredictResolve(t.env, { id, status: "held", resolution: "it did", lesson: LESSON, evidence: { t: "observations", id: obs } });
  assert.equal(calls[0].input.failureMode, null);
  assert.deepEqual(calls[0].input.evidence, [{ t: "predictions", id }, { t: "observations", id: obs }]);
});

test("the lesson row failing never undoes the resolution: the reply says so", async () => {
  await anchor();
  await setting("lessons", true);
  restoreKeeper = setLessonKeeperForTests(async () => { throw new Error('relation "lessons" does not exist'); });
  const id = await claim("it rains on Sunday");
  const reply = await handlePredictResolve(t.env, { id, status: "held", lesson: LESSON });
  const lines = reply.split("\n");
  assert.match(lines[0], new RegExp(`^Resolved — #${id} · held`));
  assert.equal(lines[1], PREDICT_LESSON_WITH_IT(LESSON));
  assert.equal(lines[lines.length - 1], PREDICT_LESSON_NOT_KEPT);
  assert.equal(PREDICT_LESSON_NOT_KEPT, "(The lesson is on the claim; it could not be kept as a lesson just now.)");
  assert.deepEqual(await rows(`SELECT status, lesson FROM predictions`), [{ status: "held", lesson: LESSON }]);
});

test("lessons off: the verb answers and writes what it did, and the writer is never asked", async () => {
  await anchor();
  fakeKeeper();
  const id = await claim("it rains on Sunday");
  const reply = await handlePredictResolve(t.env, { id, status: "held", lesson: LESSON });
  assert.deepEqual(reply.split("\n").slice(0, 2), [`Resolved — #${id} · held · "it rains on Sunday"`, PREDICT_LESSON_WITH_IT(LESSON)]);
  assert.doesNotMatch(reply, /Also kept as lesson|could not be kept as a lesson/);
  assert.equal(calls.length, 0);
});

test("lessons on but no lesson given, or a refusal: no lesson row is asked for", async () => {
  await setting("lessons", true);
  fakeKeeper();
  // No lesson given.
  let id = await claim("b");
  assert.equal(await handlePredictResolve(t.env, { id, status: "held" }), `Resolved — #${id} · held · "b"`);
  // Already closed: nothing changed, nothing kept.
  assert.match(await handlePredictResolve(t.env, { id, status: "failed", lesson: LESSON }), /is already 'held'/);
  // Evidence missing: not resolved.
  id = await claim("c");
  assert.match(await handlePredictResolve(t.env, { id, status: "held", lesson: LESSON, evidence: { t: "journals", id: 99999 } }), /^Not resolved/);
  // Over the claim lesson limit.
  assert.match(await handlePredictResolve(t.env, { id, status: "held", lesson: "x".repeat(1001) }), /^Not resolved/);
  assert.equal(calls.length, 0);
});
