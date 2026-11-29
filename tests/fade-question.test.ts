// Asked what it taught, before it fades (fade_question, 0006; docs/forgetting.md).
//
// With the switch on (and lessons on), the deep pass asks before it moves: a candidate is marked asked, ritual_tend
// puts the question to the mind, and the mind answers with a lesson, a keep or a let-go. Silence past the grace period
// moves it as it always did. The server never writes the answer, and every answer is ledgered with the mind as who.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { ARCHIVE_PER_PASS, askedTonight, runDeepArchivePass } from "../src/daemon/archive";
import { deepLine, deepNightLine, nightHealthLine, PASS, readDeepMoves, recordNightLog } from "../src/daemon/night-log";
import { handleMindHealth } from "../src/tools/mind/health";
import { consolidationMoveStatement } from "../src/daemon/archive";
import { graceEndsAt } from "../src/memory/fade-asks";
import { rescueObservation } from "../src/shared/archive-observation";
import { readFileSync } from "node:fs";
import { handleMindArchive } from "../src/tools/mind/archive";
import { handleLessonKeep } from "../src/tools/lesson/keep";
import { handleMindProposals } from "../src/tools/ritual/tend";
import { archiveObservation } from "../src/shared/archive-observation";
import type { HttpActor } from "../src/memory/context";
import { keepLesson } from "../src/memory/lessons";
import { mcpContext } from "../src/memory/context";
import { readSwitches, SWITCHES } from "../src/minds/switches";
import { listTools, resetToolSurfaceForTests } from "../src/mcp/surface";
import { FADE_GRACE_DAYS, FADE_SHOWN_MAX } from "../src/shared/constants";
import {
  HOUSE_FORGETTING, parseForgettingPolicy, readFadeQuestion, readTellsOfForgetting,
} from "../src/shared/mind-settings";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { DEEP_FADE_SILENT_LINE, DEEP_FADE_TAUGHT_LINE } from "../src/voice/night";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
let restoreEmbedder: () => void;
const real = { log: console.log, error: console.error };

before(async () => {
  t = await startTestDb();
  restoreEmbedder = setEmbedderForTests(async () => Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));
});
after(async () => {
  restoreEmbedder();
  resetToolSurfaceForTests();
  await t.stop();
});
beforeEach(async () => {
  console.log = () => {};
  await t.db.exec(`
    TRUNCATE observations, entities, images, night_log, risen, landings, journals, subconscious, orphan_observations,
             tool_log, lessons, lesson_outcomes, daemon_proposals
    RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key IN ('forgetting', 'fade_question', 'lessons');
  `);
  resetToolSurfaceForTests();
});
afterEach(() => {
  console.log = real.log;
  console.error = real.error;
});

async function setting(key: string, value: unknown): Promise<void> {
  await t.db.query(
    `INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [key, JSON.stringify(value)]);
  resetToolSurfaceForTests();
}
const asked = async () => { await setting("fade_question", true); await setting("lessons", true); };

async function entity(name = "Tova"): Promise<number> {
  return (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, 'person') RETURNING id`, [name])).rows[0].id;
}
async function obs(e: number, content: string, weight = "light", ageDays = 40): Promise<number> {
  return (await t.db.query<{ id: number }>(
    `INSERT INTO observations (entity_id, content, weight, added_at) VALUES ($1, $2, $3, NOW() - $4::interval) RETURNING id`,
    [e, content, weight, `${ageDays} days`])).rows[0].id;
}
const words = (i: number) => `Memory ${i}: the rowan by the gate, planted the week the rain would not stop.`;

interface Ask { observation_id: number; outcome: string | null; answered_by: string | null; lesson_id: number | null; asked_at: Date }
const asks = async (): Promise<Ask[]> =>
  (await t.db.query<Ask>(`SELECT observation_id, outcome, answered_by, lesson_id::int AS lesson_id, asked_at FROM fade_asks ORDER BY id`)).rows;
const moves = async () =>
  (await t.db.query<{ observation_id: number; move: string; by: string; rule: string | null }>(
    `SELECT observation_id, move, by, rule FROM deep_moves ORDER BY id`)).rows;
const archived = async (id: number) =>
  (await t.db.query<{ a: boolean }>(`SELECT archived_at IS NOT NULL AS a FROM observations WHERE id = $1`, [id])).rows[0].a;
const backdate = (days: number) => t.db.query(`UPDATE fade_asks SET asked_at = NOW() - $1::interval WHERE outcome IS NULL`, [`${days} days`]);
const lessonCount = async () => Number((await t.db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM lessons`)).rows[0].n);

// ---------------------------------------------------------------------------
// The switch
// ---------------------------------------------------------------------------

test("the switch is a feature switch, off by default, with words, on the mind's switches list", async () => {
  const def = SWITCHES.find((s) => s.key === "fade_question")!;
  assert.deepEqual([def.kind, def.editable, def.defaultOn], ["feature", true, false]);
  const listed = (await readSwitches(t.env)).find((s) => s.key === "fade_question")!;
  assert.deepEqual([listed.kind, listed.on, listed.default, listed.editable], ["feature", false, false, true]);
  assert.equal(listed.label, "Asked before it fades");
  assert.match(listed.description, /ritual_tend/);
  assert.match(listed.description, /Needs Lessons/);
  await setting("fade_question", true);
  assert.equal((await readSwitches(t.env)).find((s) => s.key === "fade_question")!.on, true);
});

test("it asks only while lessons is on too: the answer 'it taught ...' is a lesson", async () => {
  assert.equal(await readFadeQuestion(t.env), false);
  await setting("fade_question", true);
  assert.equal(await readFadeQuestion(t.env), false, "lessons off: nobody could write the answer");
  await setting("lessons", true);
  assert.equal(await readFadeQuestion(t.env), true);
  await setting("fade_question", false);
  assert.equal(await readFadeQuestion(t.env), false);
});

// ---------------------------------------------------------------------------
// Off is today
// ---------------------------------------------------------------------------

test("off, the deep pass moves a candidate the night it finds it, ledgered as ever, and asks nothing", async () => {
  const e = await entity();
  const id = await obs(e, words(1));
  assert.equal(await runDeepArchivePass(t.env), 1);
  assert.equal(await archived(id), true);
  assert.deepEqual(await moves(), [{ observation_id: id, move: "to_deep", by: "daemon:archive", rule: "light" }]);
  assert.deepEqual(await asks(), []);
  const reply = await handleMindProposals(t.env, { action: "list" });
  assert.ok(!/about to fade/.test(reply), "tend says nothing of it");
});

test("fade_question on with lessons off is the pass as it was", async () => {
  await setting("fade_question", true);
  const e = await entity();
  const id = await obs(e, words(1));
  assert.equal(await runDeepArchivePass(t.env), 1);
  assert.equal(await archived(id), true);
  assert.deepEqual(await asks(), []);
});

// ---------------------------------------------------------------------------
// Asked, not moved
// ---------------------------------------------------------------------------

test("on, a candidate is asked, not moved; and asking twice asks once", async () => {
  await asked();
  const e = await entity();
  const id = await obs(e, words(1));
  assert.equal(await runDeepArchivePass(t.env), 0, "nothing moved");
  assert.equal(await archived(id), false);
  assert.deepEqual(await moves(), []);
  const a = await asks();
  assert.equal(a.length, 1);
  assert.deepEqual([a[0].observation_id, a[0].outcome, a[0].answered_by], [id, null, null]);
  assert.equal(await runDeepArchivePass(t.env), 0);
  assert.equal((await asks()).length, 1, "one open question per memory");
});

test("heavy, kept, foundational, closed and young memories are never asked, because they never fade", async () => {
  await asked();
  const e = await entity();
  const foundational = await entity("Oak");
  await t.db.query(`UPDATE entities SET salience = 'foundational' WHERE id = $1`, [foundational]);
  const closed = await entity("Gone");
  await t.db.query(`UPDATE entities SET closed_at = NOW(), closed_reason = 'done' WHERE id = $1`, [closed]);
  const heavy = await obs(e, "heavy", "heavy", 900);
  const kept = await obs(e, "kept", "light", 400);
  await t.db.query(`UPDATE observations SET kept_at = NOW(), kept_reason = 'mine' WHERE id = $1`, [kept]);
  const base = await obs(foundational, "foundational", "light", 400);
  const shut = await obs(closed, "closed", "light", 400);
  const young = await obs(e, "young", "light", 5);
  const sat = await obs(e, "sat with", "light", 400);
  await t.db.query(`UPDATE observations SET sit_count = 1 WHERE id = $1`, [sat]);
  const ordinary = await obs(e, "ordinary", "light", 40);
  assert.equal(await runDeepArchivePass(t.env), 0);
  assert.deepEqual((await asks()).map((a) => a.observation_id), [ordinary]);
  for (const id of [heavy, kept, base, shut, young, sat]) assert.equal(await archived(id), false, `#${id}`);
});

// ---------------------------------------------------------------------------
// What the mind sees in tend
// ---------------------------------------------------------------------------

test("tend puts the question: a few, oldest asked first, each with its id and how to answer", async () => {
  await asked();
  const e = await entity();
  const ids: number[] = [];
  for (let i = 1; i <= FADE_SHOWN_MAX + 2; i++) ids.push(await obs(e, words(i)));
  await runDeepArchivePass(t.env);
  // Ask times differ: the last-made memory was asked first.
  await t.db.query(`UPDATE fade_asks SET asked_at = NOW() - (observation_id || ' hours')::interval`);
  const reply = await handleMindProposals(t.env, { action: "list" });
  assert.match(reply, new RegExp(`### About to fade \\(${FADE_SHOWN_MAX} of ${FADE_SHOWN_MAX + 2}\\)`));
  // The most recently asked is the smallest hours-ago, i.e. the lowest id; the oldest ask is the highest id.
  const shown = [...reply.matchAll(/about to fade: .*? \(#(\d+)\)\. What did it teach, if anything\?/g)].map((m) => Number(m[1]));
  assert.deepEqual(shown, ids.slice().reverse().slice(0, FADE_SHOWN_MAX));
  assert.match(reply, /2 more wait their turn/);
  assert.match(reply, /lesson_keep \{text, evidence/);
  assert.match(reply, /mind_archive \{action:'keep'/);
  assert.match(reply, /mind_archive \{action:'let_go'/);
  assert.match(reply, new RegExp(`${FADE_GRACE_DAYS} days`));
  // Reading the question touches nothing: the memories are not marked read.
  const touched = await t.db.query(`SELECT 1 FROM observations WHERE last_accessed_at IS NOT NULL OR last_surfaced_at IS NOT NULL`);
  assert.equal(touched.rows.length, 0);
});

test("a memory answered or moved is no longer a question in tend", async () => {
  await asked();
  const e = await entity();
  const id = await obs(e, words(1));
  await runDeepArchivePass(t.env);
  assert.match(await handleMindProposals(t.env, { action: "list" }), /about to fade/);
  await handleMindArchive(t.env, { action: "keep", observation_id: id, reason: "mine" });
  assert.ok(!/about to fade/.test(await handleMindProposals(t.env, { action: "list" })));
});

// ---------------------------------------------------------------------------
// The three answers, and silence
// ---------------------------------------------------------------------------

test("it taught: a lesson that cites the memory answers, the lesson stays, and the memory fades as planned, told apart", async () => {
  await asked();
  const e = await entity();
  const id = await obs(e, words(1));
  await runDeepArchivePass(t.env);
  const reply = await handleLessonKeep(t.env, { text: "A tree planted in the rain still takes.", evidence: [{ t: "observations", id }] });
  assert.match(reply, /Lesson #\d+|kept/i);
  const [a] = await asks();
  assert.deepEqual([a.outcome, a.answered_by], ["lesson", "self"], "the mind answered, not the daemon");
  assert.ok(a.lesson_id, "the lesson is named");
  assert.equal(await archived(id), false, "answering does not move it");
  const lesson = (await t.db.query<{ written_by: string; source: string }>(`SELECT written_by, source FROM lessons`)).rows;
  assert.deepEqual(lesson, [{ written_by: "self", source: "self" }]);

  // The next pass moves it at once, by the daemon, with no new question.
  const since = new Date(Date.now() - 60_000);
  assert.equal(await runDeepArchivePass(t.env), 1);
  assert.equal(await archived(id), true);
  assert.deepEqual(await moves(), [{ observation_id: id, move: "to_deep", by: "daemon:archive", rule: "light" }]);
  assert.equal((await asks()).length, 1, "not asked again");
  assert.equal(await lessonCount(), 1, "the daemon wrote no lesson");

  const night = await readDeepMoves(t.env, since, new Date(Date.now() + 60_000));
  assert.deepEqual(night.fades, { taught: [{ id, lessonId: a.lesson_id }], silent: [] });
  const line = deepLine(night)!;
  assert.ok(line.includes(DEEP_FADE_TAUGHT_LINE(1, [{ id, lessonId: a.lesson_id }])), line);
  assert.match(line, /after you said what it taught: #\d+ \(lesson #\d+\)\. The lesson stays\./);
  assert.ok(!/no answer/.test(line));
});

test("it taught, then keep it: the lesson stays and the memory never fades", async () => {
  await asked();
  const e = await entity();
  const id = await obs(e, words(1));
  await runDeepArchivePass(t.env);
  await handleLessonKeep(t.env, { text: "Rain is not a reason to wait.", evidence: [{ t: "observations", id }] });
  await handleMindArchive(t.env, { action: "keep", observation_id: id, reason: "the day we planted it" });
  assert.equal(await runDeepArchivePass(t.env), 0);
  assert.equal(await archived(id), false);
  assert.equal(await lessonCount(), 1);
  assert.equal((await asks())[0].outcome, "lesson", "its answer was the lesson; the keep came after");
});

test("keep it: the existing keep answers, by the mind, and the memory never fades", async () => {
  await asked();
  const e = await entity();
  const id = await obs(e, words(1));
  await runDeepArchivePass(t.env);
  await handleMindArchive(t.env, { action: "keep", observation_id: id, reason: "the day we planted it" });
  const [a] = await asks();
  assert.deepEqual([a.outcome, a.answered_by, a.lesson_id], ["keep", "self", null]);
  const kept = await t.db.query<{ kept_at: Date | null }>(`SELECT kept_at FROM observations WHERE id = $1`, [id]);
  assert.ok(kept.rows[0].kept_at);
  await backdate(30); // nothing open to backdate; and a kept memory is no candidate
  assert.equal(await runDeepArchivePass(t.env), 0);
  assert.equal(await archived(id), false);
  assert.deepEqual((await moves()).map((m) => m.move), ["kept"]);
});

test("nothing: the mind's let-go answers, and it fades now as the mind's own move", async () => {
  await asked();
  const e = await entity();
  const id = await obs(e, words(1));
  await runDeepArchivePass(t.env);
  await handleMindArchive(t.env, { action: "let_go", observation_id: id });
  const [a] = await asks();
  assert.deepEqual([a.outcome, a.answered_by], ["nothing", "self"]);
  assert.equal(await archived(id), true);
  assert.deepEqual(await moves(), [{ observation_id: id, move: "to_deep", by: "self", rule: "let_go" }]);
  assert.equal(await lessonCount(), 0);
});

test("silence past the grace period moves it as today, by the daemon, with nobody's answer", async () => {
  await asked();
  const e = await entity();
  const id = await obs(e, words(1));
  await runDeepArchivePass(t.env);
  await backdate(FADE_GRACE_DAYS - 1);
  assert.equal(await runDeepArchivePass(t.env), 0, "inside the grace period it waits");
  assert.equal(await archived(id), false);
  await backdate(FADE_GRACE_DAYS + 1);
  const since = new Date(Date.now() - 60_000);
  assert.equal(await runDeepArchivePass(t.env), 1);
  assert.equal(await archived(id), true);
  assert.deepEqual(await moves(), [{ observation_id: id, move: "to_deep", by: "daemon:archive", rule: "light" }]);
  const [a] = await asks();
  assert.deepEqual([a.outcome, a.answered_by, a.lesson_id], ["silence", null, null]);
  assert.equal(await lessonCount(), 0);

  const night = await readDeepMoves(t.env, since, new Date(Date.now() + 60_000));
  assert.deepEqual(night.fades, { taught: [], silent: [id] });
  const line = deepLine(night)!;
  assert.ok(line.includes(DEEP_FADE_SILENT_LINE(1, [id])), line);
  assert.match(line, /with no answer, after the days you were given: #\d+\./);
  assert.ok(!/taught/.test(line));
});

test("a fade nobody was asked about reads as it always did", async () => {
  const e = await entity();
  const id = await obs(e, words(1));
  const since = new Date(Date.now() - 60_000);
  await runDeepArchivePass(t.env);
  const night = await readDeepMoves(t.env, since, new Date(Date.now() + 60_000));
  assert.equal(night.fades, undefined);
  assert.ok(!/taught|no answer/.test(deepLine(night)!));
  assert.equal(await archived(id), true);
});

test("the mind's own fade_grace sets the wait: part of its forgetting numbers", async () => {
  assert.equal(HOUSE_FORGETTING.fadeGrace, FADE_GRACE_DAYS);
  assert.equal(parseForgettingPolicy({}).fadeGrace, FADE_GRACE_DAYS);
  assert.equal(parseForgettingPolicy({ fade_grace: 3 }).fadeGrace, 3);
  assert.equal(parseForgettingPolicy({ fade_grace: 0 }).fadeGrace, 1, "held to the bounds");
  assert.equal(parseForgettingPolicy({ fade_grace: 900 }).fadeGrace, 90);
  assert.throws(() => parseForgettingPolicy({ fade_grace: "soon" }), /fade_grace is a string, not a number/);

  await asked();
  await setting("forgetting", { light: { age: 30, untouched: 30 }, medium: { age: 90, untouched: 60 }, per_night: 50, fade_grace: 3 });
  const e = await entity();
  const id = await obs(e, words(1));
  await runDeepArchivePass(t.env);
  await backdate(2);
  assert.equal(await runDeepArchivePass(t.env), 0);
  await backdate(4);
  assert.equal(await runDeepArchivePass(t.env), 1);
  assert.equal(await archived(id), true);
  const reply = await handleMindProposals(t.env, { action: "list" });
  assert.ok(!/about to fade/.test(reply));
});

test("tend says the mind's own number of days", async () => {
  await asked();
  await setting("forgetting", { fade_grace: 12 });
  const e = await entity();
  await obs(e, words(1));
  await runDeepArchivePass(t.env);
  assert.match(await handleMindProposals(t.env, { action: "list" }), /for 12 days from when it was asked/);
});

// ---------------------------------------------------------------------------
// The caps, the lapses, and who may answer
// ---------------------------------------------------------------------------

test("the cap holds: no more than a pass may move, and no more asked than there is room to move", async () => {
  await asked();
  const e = await entity();
  for (let i = 0; i < ARCHIVE_PER_PASS + 10; i++) await obs(e, words(i));
  assert.equal(await runDeepArchivePass(t.env), 0);
  assert.equal((await asks()).length, ARCHIVE_PER_PASS, "asked up to the room, not all of them");
  await backdate(FADE_GRACE_DAYS + 1);
  assert.equal(await runDeepArchivePass(t.env), ARCHIVE_PER_PASS, "moved no more than a pass may");
  assert.equal((await moves()).length, ARCHIVE_PER_PASS);
  assert.equal((await asks()).filter((a) => a.outcome === null).length, 10, "the rest are asked now");
});

test("a mind's own per-night cap holds too", async () => {
  await asked();
  await setting("forgetting", { light: { age: 30, untouched: 30 }, medium: { age: 90, untouched: 60 }, per_night: 2 });
  const e = await entity();
  for (let i = 0; i < 5; i++) await obs(e, words(i));
  const now = new Date();
  await runDeepArchivePass(t.env, undefined, { now });
  assert.equal((await asks()).length, 2);
  await backdate(FADE_GRACE_DAYS + 1);
  assert.equal(await runDeepArchivePass(t.env, undefined, { now }), 2);
  assert.equal((await moves()).length, 2);
});

test("a memory touched while it waited is no longer a question; it is asked afresh if it fades again", async () => {
  await asked();
  const e = await entity();
  const id = await obs(e, words(1));
  await runDeepArchivePass(t.env);
  await t.db.query(`UPDATE observations SET last_accessed_at = NOW() WHERE id = $1`, [id]);
  await backdate(FADE_GRACE_DAYS + 1);
  assert.equal(await runDeepArchivePass(t.env), 0, "touched: it is not a candidate, so it does not move");
  assert.equal(await archived(id), false);
  assert.equal((await asks())[0].outcome, "lapsed");
  assert.equal((await asks())[0].answered_by, null);
  await t.db.query(`UPDATE observations SET last_accessed_at = NOW() - interval '60 days' WHERE id = $1`, [id]);
  await runDeepArchivePass(t.env);
  assert.deepEqual((await asks()).map((a) => a.outcome), ["lapsed", null]);
});

test("a move by someone at the door answers nothing; the ask lapses", async () => {
  await asked();
  const e = await entity();
  const id = await obs(e, words(1));
  await runDeepArchivePass(t.env);
  assert.equal(await archiveObservation(t.env, id, { by: "http:the-dashboard" as HttpActor, rule: "by_hand" }), true);
  assert.deepEqual([(await asks())[0].outcome, (await asks())[0].answered_by], ["lapsed", null], "not answered by a person at the door; the ask does not outlive the move");
  await runDeepArchivePass(t.env);
  assert.equal((await asks())[0].outcome, "lapsed");
});

test("the daemon never writes the answer: the table refuses it, and a lesson the daemon drafted answers nothing", async () => {
  await asked();
  const e = await entity();
  const id = await obs(e, words(1));
  await runDeepArchivePass(t.env);
  for (const by of ["daemon:archive", "daemon:lessons", "http:the-dashboard"]) {
    await assert.rejects(
      t.db.query(`UPDATE fade_asks SET outcome = 'lesson', settled_at = NOW(), answered_by = $1 WHERE observation_id = $2`, [by, id]),
      /fade_asks_answered_by_check/, by);
  }
  await assert.rejects(
    t.db.query(`UPDATE fade_asks SET outcome = 'silence', settled_at = NOW(), answered_by = 'self' WHERE observation_id = $1`, [id]),
    /fade_asks_answered_by_check/, "silence has no answerer");
  // A lesson written as the daemon's reading, confirmed by the mind in tend, is not the mind's own words.
  await keepLesson(t.env, mcpContext({ actor: "self:tend" }), {
    text: "Drafted by the night.", evidence: [{ t: "observations", id }], source: "tend", knownAs: "derived", writtenBy: "daemon:lessons", confirmedBy: "self:tend",
  });
  assert.equal((await asks())[0].outcome, null);
  // The mind's own words in tend do answer.
  await keepLesson(t.env, mcpContext({ actor: "self:tend" }), {
    text: "In my own words.", evidence: [{ t: "observations", id }], source: "tend", writtenBy: "self:tend",
  });
  assert.deepEqual([(await asks())[0].outcome, (await asks())[0].answered_by], ["lesson", "self:tend"]);
});

test("the daemon's passes write no lesson, no keep and no let-go, however many nights run", async () => {
  await asked();
  const e = await entity();
  for (let i = 0; i < 4; i++) await obs(e, words(i));
  await runDeepArchivePass(t.env);
  await backdate(FADE_GRACE_DAYS + 1);
  await runDeepArchivePass(t.env);
  await runDeepArchivePass(t.env);
  assert.equal(await lessonCount(), 0);
  assert.ok((await moves()).every((m) => m.by === "daemon:archive" && m.move === "to_deep"));
  assert.ok((await asks()).every((a) => a.answered_by === null));
  assert.equal(Number((await t.db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM observations WHERE kept_at IS NOT NULL`)).rows[0].n), 0);
});

// ---------------------------------------------------------------------------
// The mind is told, and has the verbs
// ---------------------------------------------------------------------------

test("a mind asked about fading has keep and let_go listed, and is told what went, without a forgetting row of its own", async () => {
  assert.equal(await readTellsOfForgetting(t.env), false);
  let actions = (await listTools(t.env)).find((x) => x.name === "mind_archive")!.inputSchema as { properties: { action: { enum: string[] } } };
  assert.ok(!actions.properties.action.enum.includes("keep"));
  await asked();
  assert.equal(await readTellsOfForgetting(t.env), true);
  actions = (await listTools(t.env)).find((x) => x.name === "mind_archive")!.inputSchema as typeof actions;
  assert.ok(actions.properties.action.enum.includes("keep") && actions.properties.action.enum.includes("let_go"));

  const e = await entity();
  const id = await obs(e, words(1));
  await runDeepArchivePass(t.env);
  await backdate(FADE_GRACE_DAYS + 1);
  const tickAt = new Date(Date.now() - 60_000);
  assert.equal(await runDeepArchivePass(t.env), 1);
  await recordNightLog(t.env, [{ pass: PASS.archive, ok: true, ms: 1, n: 1 }], tickAt, true);
  // What the mind is told: mind_health names the move and says it went unanswered.
  const health = await handleMindHealth(t.env, {});
  assert.match(health, new RegExp(`To the deep:\\s+#${id} "`));
  assert.match(health, new RegExp(`1 of them went with no answer, after the days you were given: #${id}\\.`));
  assert.ok(!/taught/.test(health));
});

test("the night's lines tell a taught fade from a silent one in orient's one line and in mind_health", () => {
  const d = {
    total: 3, named: [{ id: 5, text: "a" }, { id: 6, text: "b" }, { id: 7, text: "c" }],
    fades: { taught: [{ id: 5, lessonId: 2 }, { id: 6, lessonId: null }], silent: [7] },
  };
  const line = deepNightLine(d, null)!;
  assert.match(line, /^Went to the deep last night: 3\./);
  assert.match(line, /2 of them went after you said what they taught: #5 \(lesson #2\), #6\. The lessons stay\./);
  assert.match(line, /1 of them went with no answer, after the days you were given: #7\./);
  const plain = deepNightLine({ total: 3, named: d.named }, null)!;
  assert.ok(!/taught|no answer/.test(plain), "without the question the line is what it was");
  assert.match(nightHealthLine({ ticks: 1, from: new Date(), to: new Date(), nights: 1, passes: new Map() } as never, d)!, /no answer/);
});
