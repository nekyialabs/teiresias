/**
 * Sleep wave P5, lesson proposals:
 * the night pass that drafts a lesson from linked memories that look like a
 * mistake, a correction or a repair (src/daemon/lesson-proposals.ts), and the
 * tend glue that shows, keeps and rejects the draft
 * (src/memory/lesson-proposals.ts).
 *
 * The text model and the lesson writer (P1's keepLesson) are stubs, so this
 * holds before and after P1's body lands. A mind with external_consolidation
 * off (Rusty) must send nothing: the stub model counts its calls.
 */

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { carriesMarkWord, LESSON_GROUP_MAX, MARK_WORDS, runLessonProposals } from "../src/daemon/lesson-proposals";
import { LESSON_PENDING_CAP, LESSON_TEXT_MAX } from "../src/shared/constants";
import { mcpContext } from "../src/memory/context";
import { lessonDetailOf, lessonPrompt, offerCue, parseLessonAnswer, keepLesson } from "../src/memory/lessons";
import {
  acceptLessonProposal, lessonOffersSection, rejectLessonProposal, setLessonKeeperForTests,
} from "../src/memory/lesson-proposals";
import type { Env } from "../src/types";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import {
  LESSON_KEPT_OWN, LESSON_MEMBER_GONE, LESSON_REJECTED, LESSON_UNREADABLE, TEND_LESSON_OFFER, TEND_LESSONS_HEADING,
  TEND_LESSONS_INTRO,
} from "../src/voice/tend";
import { LESSON_KEPT } from "../src/voice/lessons";
import { FRAGMENT_REMOVED } from "../src/voice/dreams";

let t: TestDb;
const real = { log: console.log, error: console.error };

before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
});

after(async () => {
  await t.stop();
});

beforeEach(async () => {
  console.log = () => {};
  console.error = () => {};
  await t.db.exec(`
    TRUNCATE entities, observations, citations, daemon_proposals, memory_links, predictions, lessons, lesson_outcomes, embeddings
    RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key IN ('lesson_proposals', 'lessons', 'external_consolidation', 'ageing');
    ALTER TABLE observations DISABLE TRIGGER derived_must_cite;
  `);
  await allowExternalFlowsForTests(t);
});

afterEach(() => {
  console.log = real.log;
  console.error = real.error;
});

async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await t.db.query<T>(sql, params)).rows;
}

async function setting(key: string, value: unknown): Promise<void> {
  await t.db.query(
    `INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [key, JSON.stringify(value)]);
}

const GOOD_ANSWER = JSON.stringify({
  text: "Check the fixture's clock before trusting a green test.", goal: "ship a fix", task_kind: "debugging",
  failure_mode: "trusted a stale fixture", broke: "that the test measured the new code",
});

/** A model stub: its prompts, and whatever it is told to answer or throw. */
function model(answer: string | Error = GOOD_ANSWER) {
  const asked: string[] = [];
  const generate = async (_env: Env, prompt: string) => {
    asked.push(prompt);
    if (answer instanceof Error) throw answer;
    return { text: answer, model: "stub-model" };
  };
  return { asked, generate };
}

type KeepArgs = Parameters<typeof keepLesson>;
let kept: Array<{ ctx: KeepArgs[1]; input: KeepArgs[2] }> = [];
let restoreKeeper: () => void = () => {};
afterEach(() => { restoreKeeper(); restoreKeeper = () => {}; });

/** A fake lesson writer that records what it was given and answers lesson #(n). */
function fakeKeeper(fail = false): void {
  kept = [];
  restoreKeeper = setLessonKeeperForTests(async (_env, ctx, input) => {
    if (fail) throw new Error("lessons table is not there");
    kept.push({ ctx, input });
    return { id: 70 + kept.length, embedded: false };
  });
}

async function entity(name = "Linnet"): Promise<number> {
  return (await rows<{ id: number }>(
    `INSERT INTO entities (name, entity_type) VALUES ($1, 'person') ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [name]))[0].id;
}

let tick = 0;
async function memory(content: string, entityId?: number, extra: { known_as?: string; archived?: boolean } = {}): Promise<number> {
  const e = entityId ?? (await entity());
  // Each memory recorded a minute after the last, so "newest" is the later id.
  return (await rows<{ id: number }>(
    `INSERT INTO observations (entity_id, content, known_as, archived_at, added_at)
     VALUES ($1, $2, COALESCE($3, 'lived'), CASE WHEN $4::boolean THEN NOW() END, NOW() - ($5 || ' minutes')::interval) RETURNING id`,
    [e, content, extra.known_as ?? null, extra.archived ?? false, String(1000 - tick++)]))[0].id;
}

async function link(from: number, to: number, kind = "continues", status = "confirmed", shadow = false): Promise<void> {
  const daemon = shadow;
  await t.db.query(
    `INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by, judgment, shadow, resolved_at)
     VALUES ('observations', $1, 'observations', $2, 'history', $3, $4, $5, $6, $7, $8, CASE WHEN $4 IN ('declined','retracted') THEN NOW() END)`,
    [String(from), String(to), kind, status, daemon ? "derived" : "lived", daemon ? "daemon:nightlinks" : "self", daemon ? "baseline" : null, shadow]);
}

/** Two linked memories, both carrying a mark word. */
async function shape(label = "a"): Promise<{ ids: number[]; entityId: number }> {
  const entityId = await entity();
  const a = await memory(`${label}: I forgot to rerun the migration, and the app broke`, entityId);
  const b = await memory(`${label}: fixed it by rerunning the migration first`, entityId);
  await link(b, a, "resolves");
  return { ids: [a, b], entityId };
}

async function withLessonsOn(): Promise<void> {
  await setting("lesson_proposals", true);
  await setting("lessons", true);
}

const now = () => new Date();

// --- the words ----------------------------------------------------------------------

test("mark words: errors and repairs both count, whole words only, any case", () => {
  for (const w of MARK_WORDS) assert.ok(carriesMarkWord(`I ${w} it`), w);
  for (const s of ["Fixed it in the end", "that was a Mistake", "we Sorted Out the rota", "It all got worked out", "I should have asked", "I did it again"]) assert.ok(carriesMarkWord(s), s);
  for (const s of ["a prefix of nothing", "the wrongdoer", "unfixed", "againstthe"]) assert.ok(!carriesMarkWord(s), s);
  // Audit 5, finding 5: the ordinary senses of "again", "missed" and "sorted" are no mark.
  for (const s of ["We met again at the cafe.", "I missed her today.", "Sorted the books by colour."]) assert.ok(!carriesMarkWord(s), s);
  assert.ok(!carriesMarkWord("a quiet afternoon by the gate"));
  assert.ok(carriesMarkWord("it didn’t work"), "a curly apostrophe");
});

test("the model's answer: JSON, fenced or not; bad shapes are not lessons", () => {
  assert.deepEqual(parseLessonAnswer("```json\n" + GOOD_ANSWER + "\n```"), {
    text: "Check the fixture's clock before trusting a green test.", goal: "ship a fix", task_kind: "debugging",
    failure_mode: "trusted a stale fixture", broke: "that the test measured the new code",
  });
  assert.deepEqual(parseLessonAnswer('Here you go: {"text": "Run the migration before the app.", "goal": "  "}'),
    { text: "Run the migration before the app.", goal: null, task_kind: null, failure_mode: null, broke: null });
  for (const bad of ["no json here", "{not json}", '{"text": 7}', '{"text": "short"}', "", `{"text": "${"x".repeat(LESSON_TEXT_MAX + 1)}"}`]) {
    assert.equal(parseLessonAnswer(bad), null, bad.slice(0, 30));
  }
});

// --- shape detection and the pass -----------------------------------------------------

test("a group of two linked memories that both carry a mistake or repair word is drafted, once, as a pending proposal", async () => {
  await withLessonsOn();
  const { ids } = await shape();
  const m = model();
  const r = await runLessonProposals(t.env, now(), m.generate);
  assert.deepEqual(r, { proposed: 1 });
  assert.equal(m.asked.length, 1);
  assert.match(m.asked[0], /Memories, newest first:\n1\. .*fixed it.*\n2\. .*forgot/s, "the whole memories, newest first");
  const [p] = await rows<{ proposal_type: string; status: string; from_entity_id: number | null; reason: string; detail: Record<string, unknown> }>(
    `SELECT proposal_type, status, from_entity_id, reason, detail FROM daemon_proposals`);
  assert.equal(p.proposal_type, "lesson");
  assert.equal(p.status, "pending");
  assert.equal(p.from_entity_id, null);
  assert.match(p.reason, /^2 linked memories/);
  assert.deepEqual(p.detail, {
    members: ids, text: "Check the fixture's clock before trusting a green test.", goal: "ship a fix", task_kind: "debugging",
    failure_mode: "trusted a stale fixture", broke: "that the test measured the new code", model: "stub-model",
  });
});

test("only one failure mark in the group: nothing is drafted and the voice is not asked", async () => {
  await withLessonsOn();
  const e = await entity();
  const a = await memory("I forgot the key", e);
  const b = await memory("a calm afternoon with the garden", e);
  await link(b, a);
  const m = model();
  const r = await runLessonProposals(t.env, now(), m.generate);
  assert.equal(r.proposed, 0);
  assert.match(r.skipped!, /no linked group/);
  assert.equal(m.asked.length, 0);
});

test("structural marks count: a superseded memory, an incoming overturned or changed_mind link, a failed prediction citing it", async () => {
  await withLessonsOn();
  const e = await entity();
  const calm = (i: number) => memory(`a calm afternoon, number ${i}`, e);
  // supersedes / superseded_by
  const [a, b, c, d, f] = [await calm(1), await calm(2), await calm(3), await calm(4), await calm(5)];
  await link(b, a); await link(c, b); await link(d, c); await link(f, d);
  await t.db.query(`UPDATE observations SET superseded_by = $2 WHERE id = $1`, [a, b]);
  await t.db.query(`UPDATE observations SET supersedes = $2 WHERE id = $1`, [b, a]);
  const m = model();
  assert.deepEqual(await runLessonProposals(t.env, now(), m.generate), { proposed: 1 });
  // Clear, and try the other two ways.
  await t.db.exec(`TRUNCATE daemon_proposals, memory_links RESTART IDENTITY; UPDATE observations SET supersedes = NULL, superseded_by = NULL`);
  await link(b, a); await link(c, b);
  await link(c, a, "changed_mind");
  await t.db.query(`INSERT INTO predictions (claim, status, resolved_at, evidence_table, evidence_id) VALUES ('it holds', 'failed', NOW(), 'observations', $1)`, [b]);
  assert.deepEqual(await runLessonProposals(t.env, now(), m.generate), { proposed: 1 });
  const [p] = await rows<{ detail: { members: number[] } }>(`SELECT detail FROM daemon_proposals`);
  assert.deepEqual(p.detail.members, [a, b, c]);
});

test("links that are shadow, not accepted, or not of a shape kind do not make a group", async () => {
  await withLessonsOn();
  const e = await entity();
  const a = await memory("I forgot the key", e);
  const b = await memory("fixed it later", e);
  const c = await memory("wrong again, missed it", e);
  await link(b, a, "continues", "proposed");
  await link(c, b, "continues", "declined");
  await link(c, a, "overturned");
  await link(b, c, "continues", "proposed", true);
  const m = model();
  assert.equal((await runLessonProposals(t.env, now(), m.generate)).proposed, 0);
  assert.equal(m.asked.length, 0);
});

test("a derived or archived memory, or one on a closed entity, is not read or sent", async () => {
  await withLessonsOn();
  const e = await entity();
  const a = await memory("I forgot the key", e);
  const derived = await memory("fixed it later (the daemon's reading)", e, { known_as: "derived" });
  const archived = await memory("wrong again", e, { archived: true });
  await link(derived, a); await link(archived, a);
  const m = model();
  assert.equal((await runLessonProposals(t.env, now(), m.generate)).proposed, 0);
  assert.equal(m.asked.length, 0);

  // A closed entity: the whole group is out.
  const { ids, entityId } = await shape("b");
  await t.db.query(`UPDATE entities SET closed_at = NOW(), closed_reason = 'done' WHERE id = $1`, [entityId]);
  assert.ok(ids.length === 2);
  assert.equal((await runLessonProposals(t.env, now(), m.generate)).proposed, 0);
  assert.equal(m.asked.length, 0);
});

test("a group over six is cut to six, the marked newest first, and the prompt shows them newest first", async () => {
  await withLessonsOn();
  const e = await entity();
  const ids: number[] = [];
  for (let i = 0; i < 9; i++) ids.push(await memory(i % 3 === 0 ? `I forgot step ${i}` : `ordinary step ${i}`, e));
  for (let i = 1; i < ids.length; i++) await link(ids[i], ids[i - 1]);
  const m = model();
  assert.equal((await runLessonProposals(t.env, now(), m.generate)).proposed, 1);
  const [p] = await rows<{ detail: { members: number[] } }>(`SELECT detail FROM daemon_proposals`);
  assert.equal(p.detail.members.length, LESSON_GROUP_MAX);
  // The three marked (0, 3, 6) are in, then the newest others.
  for (const marked of [ids[0], ids[3], ids[6]]) assert.ok(p.detail.members.includes(marked));
  assert.match(m.asked[0], /1\. ordinary step 8/);
});

test("a group a lesson already rests on, or a proposal covers (pending, rejected, accepted, or a skipped draft), is not drafted again", async () => {
  await withLessonsOn();
  const { ids } = await shape();
  const m = model();
  // A kept lesson that rests on them.
  await t.db.query(
    `INSERT INTO lessons (text, cue_text, evidence, source, known_as, written_by) VALUES ('kept', 'kept', $1::jsonb, 'self', 'inferred', 'self')`,
    [JSON.stringify(ids.map((id) => ({ t: "observations", id })))]);
  assert.match((await runLessonProposals(t.env, now(), m.generate)).skipped!, /no linked group/);
  await t.db.exec(`DELETE FROM lessons`);
  for (const status of ["pending", "rejected", "accepted", "expired"]) {
    await t.db.exec(`DELETE FROM daemon_proposals`);
    await t.db.query(`INSERT INTO daemon_proposals (proposal_type, reason, status, detail, proposed_at) VALUES ('lesson', 'r', $1, $2::jsonb, NOW() - INTERVAL '3 days')`,
      [status, JSON.stringify({ members: ids, text: FRAGMENT_REMOVED })]);
    assert.match((await runLessonProposals(t.env, now(), m.generate)).skipped!, /no linked group/, status);
  }
  assert.equal(m.asked.length, 0);
  // A group that grew by more than a quarter is new.
  await t.db.exec(`DELETE FROM daemon_proposals`);
  await t.db.query(`INSERT INTO daemon_proposals (proposal_type, reason, status, detail, proposed_at) VALUES ('lesson', 'r', 'rejected', $1::jsonb, NOW() - INTERVAL '3 days')`,
    [JSON.stringify({ members: [ids[0]], text: FRAGMENT_REMOVED })]);
  assert.equal((await runLessonProposals(t.env, now(), m.generate)).proposed, 1);
});

test("a night takes one: a lesson proposal in the last 20 hours, of any status, holds the pass; the pending cap holds it too", async () => {
  await withLessonsOn();
  await shape();
  const m = model();
  await t.db.query(`INSERT INTO daemon_proposals (proposal_type, reason, status, detail, proposed_at) VALUES ('lesson', 'r', 'rejected', '{"members":[9001,9002]}'::jsonb, NOW() - INTERVAL '5 hours')`);
  assert.match((await runLessonProposals(t.env, now(), m.generate)).skipped!, /already drafted tonight/);
  // Twenty-one hours on, it is a new night.
  assert.equal((await runLessonProposals(t.env, new Date(Date.now() + 21 * 3_600_000), m.generate)).proposed, 1);

  await t.db.exec(`DELETE FROM daemon_proposals`);
  for (let i = 0; i < LESSON_PENDING_CAP; i++) {
    await t.db.query(`INSERT INTO daemon_proposals (proposal_type, reason, status, detail, proposed_at) VALUES ('lesson', 'r', 'pending', $1::jsonb, NOW() - INTERVAL '5 days')`,
      [JSON.stringify({ members: [8000 + i, 8100 + i], text: "x" })]);
  }
  const before = m.asked.length;
  assert.match((await runLessonProposals(t.env, now(), m.generate)).skipped!, /already wait in tend/);
  assert.equal(m.asked.length, before);
});

test("the pass writes once however often the tick runs it", async () => {
  await withLessonsOn();
  await shape("a");
  const m = model();
  assert.equal((await runLessonProposals(t.env, now(), m.generate)).proposed, 1);
  await shape("b");
  assert.equal((await runLessonProposals(t.env, now(), m.generate)).proposed, 0);
  assert.equal(m.asked.length, 1);
});

test("a voice that throws fails the pass and writes nothing; an answer that cannot be read is skipped and not asked again", async () => {
  await withLessonsOn();
  const { ids } = await shape();
  const down = model(new Error("Workers AI is down"));
  await assert.rejects(runLessonProposals(t.env, now(), down.generate), /Lesson proposals skipped, nothing written: voice: Workers AI is down/);
  assert.equal((await rows(`SELECT 1 FROM daemon_proposals`)).length, 0);

  for (const bad of ["I am afraid I cannot", "{not json", JSON.stringify({ text: "tiny" }), JSON.stringify({ text: "y".repeat(LESSON_TEXT_MAX + 1) })]) {
    await t.db.exec(`DELETE FROM daemon_proposals`);
    const m = model(bad);
    const r = await runLessonProposals(t.env, now(), m.generate);
    assert.equal(r.proposed, 0);
    assert.match(r.skipped!, /could not be read/);
    const marks = await rows<{ status: string; detail: { members: number[]; skipped: string; text?: string } }>(`SELECT status, detail FROM daemon_proposals`);
    assert.deepEqual(marks.map((x) => [x.status, x.detail.members, x.detail.skipped, x.detail.text]), [["expired", ids, "unreadable", undefined]]);
    // Not asked again that night, nor on the next, until it has grown.
    assert.match((await runLessonProposals(t.env, now(), m.generate)).skipped!, /already drafted tonight/);
    assert.match((await runLessonProposals(t.env, new Date(Date.now() + 21 * 3_600_000), m.generate)).skipped!, /no linked group/);
    assert.equal(m.asked.length, 1);
  }
});

test("Rusty: with external_consolidation off the pass reads nothing and sends nothing, whatever lesson_proposals says", async () => {
  await withLessonsOn();
  await setting("external_consolidation", false);
  await shape();
  const m = model();
  const r = await runLessonProposals(t.env, now(), m.generate);
  assert.deepEqual(r, { proposed: 0, skipped: "external_consolidation is off" });
  assert.equal(m.asked.length, 0);
  assert.equal((await rows(`SELECT 1 FROM daemon_proposals`)).length, 0);
});

test("with lesson_proposals off (the default) the pass sends nothing", async () => {
  await shape();
  const m = model();
  assert.deepEqual(await runLessonProposals(t.env, now(), m.generate), { proposed: 0, skipped: "lesson_proposals or lessons is off" });
  assert.equal(m.asked.length, 0);
  assert.equal((await rows(`SELECT 1 FROM daemon_proposals`)).length, 0);
});

test("with lesson_proposals on and lessons off the pass sends nothing: a kept lesson could never be found (system check S2)", async () => {
  await setting("lesson_proposals", true);
  await shape();
  const m = model();
  assert.deepEqual(await runLessonProposals(t.env, now(), m.generate), { proposed: 0, skipped: "lesson_proposals or lessons is off" });
  assert.equal(m.asked.length, 0);
  assert.equal((await rows(`SELECT 1 FROM daemon_proposals`)).length, 0);
});

test("the prompt asks for JSON and shows the memories whole", () => {
  const p = lessonPrompt([{ content: "first\nsecond line" }, { content: "older" }]);
  assert.match(p, /JSON only/);
  assert.match(p, /1\. first\nsecond line\n2\. older/);
});

// --- tend ----------------------------------------------------------------------------

async function offer(ids: number[], extra: Record<string, unknown> = {}): Promise<number> {
  const detail = { members: ids, text: "Check the fixture's clock first.", goal: "ship a fix", task_kind: "debugging", failure_mode: null, broke: "that the test was fresh", model: "stub-model", ...extra };
  return (await rows<{ id: number }>(`INSERT INTO daemon_proposals (proposal_type, reason, detail) VALUES ('lesson', 'r', $1::jsonb) RETURNING id`, [JSON.stringify(detail)]))[0].id;
}

const tend = () => mcpContext({ actor: "self:tend", knownAs: "lived" });

test("the section: Corin's heading, intro and offer line; none when none wait; a rejected one is not shown", async () => {
  assert.deepEqual(await lessonOffersSection(t.env), { count: 0, text: "" });
  const { ids } = await shape();
  const id = await offer(ids);
  const done = await offer(ids);
  await rejectLessonProposal(t.env, tend(), { id: done });
  const s = await lessonOffersSection(t.env);
  assert.equal(s.count, 1);
  assert.equal(s.text,
    TEND_LESSONS_HEADING(1) + TEND_LESSONS_INTRO +
    `**#${id}** From 2 memories (#${ids[0]}, #${ids[1]}): "Check the fixture's clock first.". It would come up when: ship a fix; debugging; that the test was fresh.\n\n`);
  assert.equal(TEND_LESSONS_HEADING(2), "### Lessons the daemon drafted (2)\n");
  assert.equal(TEND_LESSON_OFFER(5, [1, 2, 3], "T", "C"), `**#5** From 3 memories (#1, #2, #3): "T". It would come up when: C.\n`);
  assert.equal(TEND_LESSON_OFFER(5, [1, 2], "T", null), `**#5** From 2 memories (#1, #2): "T".\n`, "no cue, no sentence");
  assert.equal(offerCue({ goal: null, task_kind: null, failure_mode: null, broke: null }), null);
});

test("accept as offered keeps the daemon's reading: derived, daemon:lessons, confirmed by the mind in tend, citing its memories", async () => {
  fakeKeeper();
  const { ids } = await shape();
  const id = await offer(ids);
  const reply = await acceptLessonProposal(t.env, tend(), { id }, {});
  assert.equal(reply, LESSON_KEPT(71));
  assert.equal(LESSON_KEPT(71), "Lesson #71 kept.");
  assert.equal(kept.length, 1);
  assert.deepEqual(kept[0].input, {
    text: "Check the fixture's clock first.", goal: "ship a fix", taskKind: "debugging", failureMode: null, broke: "that the test was fresh",
    evidence: ids.map((i) => ({ t: "observations", id: i })), source: "tend", knownAs: "derived", writtenBy: "daemon:lessons", confirmedBy: "self:tend",
  });
  const [p] = await rows<{ status: string; detail: { accepted_as: number } }>(`SELECT status, detail FROM daemon_proposals WHERE id = $1`, [id]);
  assert.deepEqual([p.status, p.detail.accepted_as], ["accepted", 71]);
  // The memories are where they were.
  assert.equal((await rows(`SELECT 1 FROM observations WHERE archived_at IS NULL`)).length, 2);
});

test("accept with content keeps the mind's own words: inferred, self:tend", async () => {
  fakeKeeper();
  const { ids } = await shape();
  const id = await offer(ids);
  const reply = await acceptLessonProposal(t.env, tend(), { id }, { content: "  Rerun the migration, then the tests.  " });
  assert.equal(reply, LESSON_KEPT_OWN(71));
  assert.equal(LESSON_KEPT_OWN(71), "Lesson #71 kept, in your words.");
  assert.equal(kept[0].input.text, "Rerun the migration, then the tests.");
  assert.equal(kept[0].input.knownAs, "inferred");
  assert.equal(kept[0].input.writtenBy, "self:tend");
  assert.equal(kept[0].input.confirmedBy, "self:tend");
  assert.deepEqual(kept[0].input.evidence, ids.map((i) => ({ t: "observations", id: i })));
});

test("accept is claimed first: a second accept keeps nothing; a writer that fails puts the offer back pending", async () => {
  fakeKeeper();
  const { ids } = await shape();
  const id = await offer(ids);
  assert.equal(await acceptLessonProposal(t.env, tend(), { id }, {}), LESSON_KEPT(71));
  assert.equal(await acceptLessonProposal(t.env, tend(), { id }, {}), `There is no proposal #${id} waiting (it may be answered already). Nothing was written.`);
  assert.equal(kept.length, 1);

  restoreKeeper();
  fakeKeeper(true);
  const second = await offer(ids);
  await assert.rejects(acceptLessonProposal(t.env, tend(), { id: second }, {}), /lessons table is not there/);
  assert.deepEqual(await rows(`SELECT status, resolved_at FROM daemon_proposals WHERE id = $1`, [second]), [{ status: "pending", resolved_at: null }]);
});

test("accept refuses, and leaves the offer pending, when a memory is gone, the words were let go, or someone but the mind asks", async () => {
  fakeKeeper();
  const { ids } = await shape();
  const id = await offer(ids);
  await t.db.query(`DELETE FROM observations WHERE id = $1`, [ids[0]]);
  assert.equal(await acceptLessonProposal(t.env, tend(), { id }, {}), `${LESSON_MEMBER_GONE([ids[0]])}\nProposal #${id} is still waiting.`);

  const { ids: more } = await shape("c");
  const blanked = await offer(more, { text: FRAGMENT_REMOVED });
  assert.equal(await acceptLessonProposal(t.env, tend(), { id: blanked }, {}), `${LESSON_UNREADABLE(blanked)}\nProposal #${blanked} is still waiting.`);
  // With words of its own the mind may still keep it.
  assert.equal(await acceptLessonProposal(t.env, tend(), { id: blanked }, { content: "Rerun it." }), LESSON_KEPT_OWN(71));

  const fresh = await offer(more);
  assert.match(await acceptLessonProposal(t.env, mcpContext({ actor: "daemon:proposals", knownAs: "derived" }), { id: fresh }, {}), /only the mind keeps a lesson/);
  assert.match(await acceptLessonProposal(t.env, tend(), { id: fresh }, { content: "x".repeat(LESSON_TEXT_MAX + 1) }), /at most 600 characters/);
  assert.deepEqual(await rows(`SELECT status FROM daemon_proposals WHERE id = $1`, [fresh]), [{ status: "pending" }]);
  assert.equal(kept.length, 1, "only the one with words of its own was kept");
});

test("reject is permanent and keeps only ids: the drafted words are blanked", async () => {
  const { ids } = await shape();
  const id = await offer(ids);
  assert.equal(await rejectLessonProposal(t.env, tend(), { id }), LESSON_REJECTED(id));
  assert.equal(LESSON_REJECTED(id), `Proposal #${id} rejected.`);
  const [p] = await rows<{ status: string; detail: Record<string, unknown> }>(`SELECT status, detail FROM daemon_proposals WHERE id = $1`, [id]);
  assert.equal(p.status, "rejected");
  assert.deepEqual(p.detail, { members: ids, text: FRAGMENT_REMOVED, goal: null, task_kind: null, failure_mode: null, broke: null, model: "stub-model" });
  assert.deepEqual(lessonDetailOf(p.detail)?.members, ids);
  assert.equal(await rejectLessonProposal(t.env, tend(), { id }), `There is no proposal #${id} waiting (it may be answered already). Nothing was written.`);
  // The same group is never drafted again.
  await withLessonsOn();
  const m = model();
  assert.match((await runLessonProposals(t.env, new Date(Date.now() + 48 * 3_600_000), m.generate)).skipped!, /no linked group/);
  assert.equal(m.asked.length, 0);
  // And only the mind rejects.
  const other = await offer(ids);
  assert.match(await rejectLessonProposal(t.env, mcpContext({ actor: "http:dashboard", knownAs: "unknown" }), { id: other }), /only the mind rejects a lesson/);
  assert.deepEqual(await rows(`SELECT status FROM daemon_proposals WHERE id = $1`, [other]), [{ status: "pending" }]);
});

test("accept is one transaction: if the stamp on the proposal fails, no lesson remains and the offer is pending; after success a second accept keeps no duplicate", async () => {
  // The real writer, not the fake: the lesson row is the thing under test.
  const { ids } = await shape();
  const id = await offer(ids);
  await t.db.exec(`
    CREATE OR REPLACE FUNCTION fail_accepted_as() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'stamp refused'; END $$;
    CREATE TRIGGER fail_accepted_as_trg BEFORE UPDATE ON daemon_proposals
      FOR EACH ROW WHEN (NEW.detail ? 'accepted_as') EXECUTE FUNCTION fail_accepted_as();
  `);
  try {
    await assert.rejects(acceptLessonProposal(t.env, tend(), { id }, {}), /stamp refused/);
  } finally {
    await t.db.exec(`DROP TRIGGER fail_accepted_as_trg ON daemon_proposals; DROP FUNCTION fail_accepted_as()`);
  }
  assert.equal((await rows(`SELECT 1 FROM lessons`)).length, 0, "the lesson row went with the rollback");
  assert.deepEqual(await rows(`SELECT status, resolved_at FROM daemon_proposals WHERE id = $1`, [id]), [{ status: "pending", resolved_at: null }]);
  assert.equal((await rows<{ detail: Record<string, unknown> }>(`SELECT detail FROM daemon_proposals WHERE id = $1`, [id]))[0].detail.accepted_as, undefined);

  // The trigger gone, the same offer is kept: one lesson, the proposal stamped with it.
  const reply = await acceptLessonProposal(t.env, tend(), { id }, {});
  const lessons = await rows<{ id: number; known_as: string; written_by: string; confirmed_by: string }>(`SELECT id, known_as, written_by, confirmed_by FROM lessons`);
  assert.equal(lessons.length, 1);
  assert.equal(reply, LESSON_KEPT(lessons[0].id));
  assert.deepEqual([lessons[0].known_as, lessons[0].written_by, lessons[0].confirmed_by], ["derived", "daemon:lessons", "self:tend"]);
  const [p] = await rows<{ status: string; detail: { accepted_as: number } }>(`SELECT status, detail FROM daemon_proposals WHERE id = $1`, [id]);
  assert.deepEqual([p.status, p.detail.accepted_as], ["accepted", lessons[0].id]);

  // A second accept refuses and keeps nothing more, even at once with another.
  assert.equal(await acceptLessonProposal(t.env, tend(), { id }, {}), `There is no proposal #${id} waiting (it may be answered already). Nothing was written.`);
  const second = await offer(ids);
  const both = await Promise.all([acceptLessonProposal(t.env, tend(), { id: second }, {}), acceptLessonProposal(t.env, tend(), { id: second }, {})]);
  assert.equal(both.filter((r) => /kept/.test(r)).length, 1, "two at once keep one");
  assert.equal((await rows(`SELECT 1 FROM lessons`)).length, 2);
});

test("accept refusals inside the transaction leave nothing behind: no lesson, the offer pending, the claim rolled back", async () => {
  const { ids } = await shape();
  const id = await offer(ids);
  await t.db.query(`DELETE FROM observations WHERE id = $1`, [ids[0]]);
  assert.equal(await acceptLessonProposal(t.env, tend(), { id }, {}), `${LESSON_MEMBER_GONE([ids[0]])}\nProposal #${id} is still waiting.`);
  assert.equal((await rows(`SELECT 1 FROM lessons`)).length, 0);
  assert.deepEqual(await rows(`SELECT status, resolved_at FROM daemon_proposals WHERE id = $1`, [id]), [{ status: "pending", resolved_at: null }]);
});
