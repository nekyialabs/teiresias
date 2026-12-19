// Thread dedupe, same source (sleep wave, 0058): with thread_areas on, a thread opened by the
// same source (written_by and context) within THREAD_SAME_SOURCE_HOURS is held to threadDedupeSameSource, below threadDedupe:
// the clock-wake case, the same wake writing near the same thread again. Under the Workers bars (0.66 and 0.56) a cosine of 0.60
// is between them.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { tagForTests } from "./helpers/tag";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { handleActiveCarry } from "../src/tools/active/carry";
import { handleApiThreads } from "../src/http/handlers/threads";
import { resetToolSurfaceForTests } from "../src/mcp/surface";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import { setEmbeddingProvidersForTests } from "../src/shared/mind-helpers";
import { thresholdsForModel } from "../src/shared/thresholds";
import { THREAD_SAME_SOURCE_HOURS } from "../src/shared/constants";
import type { Env } from "../src/types";
import { THREAD_DEDUPE_LOOKS_LIKE, THREAD_DEDUPE_SAME_SOURCE } from "../src/voice/threads";

const vec = (tilt = 0) => {
  const v = Array.from({ length: 768 }, () => 0);
  v[0] = 1;
  v[1] = tilt;
  const m = Math.hypot(1, tilt);
  return v.map((x) => x / m);
};
const cosineAtTilt = (tilt: number) => 1 / Math.sqrt(1 + tilt * tilt);
/** The tilt giving cosine c against the vector at tilt 0. */
const tiltFor = (c: number) => Math.sqrt(1 / (c * c) - 1);

let t: TestDb;
let restore: () => void;
let tilts = new Map<string, number | number[]>();
/** A vector with cosine c to the one at tilt 0 and none to any other built on another axis (2 and up). */
const ortho = (c: number, axis: number): number[] => Array.from({ length: 768 }, (_, i) => (i === 0 ? c : i === axis ? Math.sqrt(1 - c * c) : 0));
const farOff = () => tagForTests(Array.from({ length: 768 }, (_, i) => (i === 5 ? 1 : 0)), WORKERS_EMBEDDING_MODEL);
const fakeEmbed = async (_env: Env, text: string) => {
  const v = tilts.get(text);
  return v === undefined ? farOff() : tagForTests(typeof v === "number" ? vec(v) : [...v], WORKERS_EMBEDDING_MODEL);
};

before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
});
after(async () => {
  resetToolSurfaceForTests();
  await t.stop();
});
beforeEach(async () => {
  tilts = new Map();
  restore = setEmbeddingProvidersForTests({ workers: { model: WORKERS_EMBEDDING_MODEL, embed: (env, texts) => Promise.all(texts.map((text) => fakeEmbed(env, text))) } });
  await t.db.exec(`
    TRUNCATE threads, thread_areas, journals, identity, subconscious RESTART IDENTITY CASCADE;
    DELETE FROM embeddings;
    DELETE FROM mind_settings WHERE key IN ('thread_areas', 'ground_holding', 'tool_aliases');
  `);
  resetToolSurfaceForTests();
});
afterEach(() => restore());

const setting = async (key: string, value: unknown) => {
  await t.db.query(
    `INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [key, JSON.stringify(value)]
  );
  resetToolSurfaceForTests();
};
const idOf = (reply: string) => /Thread created: (\S+)/.exec(reply)![1];
const count = async () => (await t.db.query(`SELECT 1 FROM threads`)).rows.length;

const WAKE = "wake: aware 10:30";
const BASE = "look at the Aware item about agents";
const NEAR = "follow the Aware item on agents";
const AT = 0.6;

test("the bars the test stands on: Workers, 0.56 same source and 0.66 general, with 0.60 between", () => {
  const th = thresholdsForModel(WORKERS_EMBEDDING_MODEL);
  assert.equal(th.threadDedupeSameSource, 0.56);
  assert.equal(th.threadDedupe, 0.66);
  assert.ok(th.threadDedupeSameSource < AT && AT < th.threadDedupe);
  assert.equal(THREAD_SAME_SOURCE_HOURS, 48);
  assert.ok(Math.abs(cosineAtTilt(tiltFor(AT)) - AT) < 1e-9);
});

test("thread_areas on: a near-duplicate from the same wake at 0.60 is caught, with the same-source clause", async () => {
  await setting("thread_areas", true);
  tilts.set(`${BASE}\n${WAKE}`, 0).set(`${NEAR}\n${WAKE}`, tiltFor(AT));
  const id = idOf(await handleActiveCarry(t.env, { content: BASE, context: WAKE }));
  const reply = await handleActiveCarry(t.env, { content: NEAR, context: WAKE });
  assert.equal(reply, THREAD_DEDUPE_SAME_SOURCE(id, BASE, 60, 1));
  assert.equal(reply, `This looks like thread ${id} (${BASE}, 60%), opened by the same source 1 hour ago. Add to it with carry {action: "add"}, or open anyway with force: true.`);
  assert.equal(await count(), 1);
  // force opens it anyway.
  assert.match(await handleActiveCarry(t.env, { content: NEAR, context: WAKE, force: true }), /^Thread created: /);
  assert.equal(await count(), 2);
});

test("the same-source reply: the hours are the hours since it was opened", async () => {
  await setting("thread_areas", true);
  tilts.set(`${BASE}\n${WAKE}`, 0).set(`${NEAR}\n${WAKE}`, tiltFor(AT));
  const id = idOf(await handleActiveCarry(t.env, { content: BASE, context: WAKE }));
  await t.db.query(`UPDATE threads SET created_at = NOW() - interval '5 hours' WHERE id = $1`, [id]);
  assert.equal(await handleActiveCarry(t.env, { content: NEAR, context: WAKE }), THREAD_DEDUPE_SAME_SOURCE(id, BASE, 60, 5));
});

test("a different source gets through at 0.60: another context, none, another writer, or opened longer ago than the window", async () => {
  await setting("thread_areas", true);
  const other = "wake: research 14:00";
  tilts.set(`${BASE}
${WAKE}`, 0);
  // Each near-duplicate is 0.60 from the first and unrelated to the rest, so only the first can catch it.
  tilts.set(`${NEAR} one
${other}`, ortho(AT, 2)).set(`${NEAR} two`, ortho(AT, 3)).set(`${NEAR} three
${WAKE}`, ortho(AT, 4))
    .set(`${NEAR} four
${WAKE}`, ortho(AT, 5)).set(`${NEAR} five
${WAKE}`, ortho(AT, 6));
  const id = idOf(await handleActiveCarry(t.env, { content: BASE, context: WAKE }));

  // Another context: another source. No context at all says nothing about the source.
  assert.match(await handleActiveCarry(t.env, { content: `${NEAR} one`, context: other }), /^Thread created: /);
  assert.match(await handleActiveCarry(t.env, { content: `${NEAR} two` }), /^Thread created: /);
  assert.equal(await count(), 3);

  // The same context, written by another writer.
  await t.db.query(`UPDATE threads SET written_by = 'http:dashboard' WHERE id = $1`, [id]);
  assert.match(await handleActiveCarry(t.env, { content: `${NEAR} three`, context: WAKE }), /^Thread created: /);
  await t.db.query(`UPDATE threads SET written_by = 'self' WHERE id = $1`, [id]);
  // The same writer and context, but opened outside the window.
  await t.db.query(`UPDATE threads SET created_at = NOW() - interval '49 hours' WHERE id = $1`, [id]);
  assert.match(await handleActiveCarry(t.env, { content: `${NEAR} four`, context: WAKE }), /^Thread created: /);
  // Inside the window it is caught.
  await t.db.query(`UPDATE threads SET created_at = NOW() - interval '47 hours' WHERE id = $1`, [id]);
  assert.match(await handleActiveCarry(t.env, { content: `${NEAR} five`, context: WAKE }), /opened by the same source 47 hours ago/);
});

test("thread_areas off: the general bar alone, so 0.60 opens a second thread as it did", async () => {
  tilts.set(`${BASE}\n${WAKE}`, 0).set(`${NEAR}\n${WAKE}`, tiltFor(AT));
  await handleActiveCarry(t.env, { content: BASE, context: WAKE });
  assert.match(await handleActiveCarry(t.env, { content: NEAR, context: WAKE }), /^Thread created: /);
  assert.equal(await count(), 2);
});

test("above the general bar the thread is caught either way; from the same source the reply adds the clause, from another it is the accepted line", async () => {
  await setting("thread_areas", true);
  const high = cosineAtTilt(tiltFor(0.8));
  assert.ok(high > 0.66);
  tilts.set(`${BASE}\n${WAKE}`, 0).set(`${NEAR}\n${WAKE}`, tiltFor(0.8)).set(`${NEAR}\nelsewhere`, tiltFor(0.8));
  const id = idOf(await handleActiveCarry(t.env, { content: BASE, context: WAKE }));
  assert.equal(await handleActiveCarry(t.env, { content: NEAR, context: WAKE }), THREAD_DEDUPE_SAME_SOURCE(id, BASE, 80, 1));
  assert.equal(await handleActiveCarry(t.env, { content: NEAR, context: "elsewhere" }), THREAD_DEDUPE_LOOKS_LIKE(id, BASE, 80));
});

test("the HTTP door holds the same bar: the same actor and context within the window answers 409 with the hours", async () => {
  await setting("thread_areas", true);
  tilts.set(`${BASE}\n${WAKE}`, 0).set(`${NEAR}\n${WAKE}`, tiltFor(AT));
  const post = (actor: string, content: string) => handleApiThreads(
    new Request("https://mind.test/api/threads", { method: "POST", headers: { "content-type": "application/json", "x-mind-actor": actor }, body: JSON.stringify({ content, context: WAKE }) }),
    t.env, ["api", "threads"]);
  assert.equal((await post("clock", BASE)).status, 201);
  const caught = await post("clock", NEAR);
  assert.equal(caught.status, 409);
  const body = await caught.json() as { similar: { sameSourceHours: number; score: number } };
  assert.equal(body.similar.sameSourceHours, 1);
  assert.ok(Math.abs(body.similar.score - AT) < 0.01);
  assert.equal((await post("someone-else", NEAR)).status, 201, "another actor is another source");
});
