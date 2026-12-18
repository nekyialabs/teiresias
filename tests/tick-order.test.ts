/**
 * The order of a tick, pinned. The passes run in stages (src/daemon/stages),
 * and the order they run in is not free: later passes read what earlier ones
 * wrote in the same tick (the list is in the comment at the top of
 * src/daemon/index.ts). This test runs ticks with every switch on, by night,
 * by day, with a dormant mind, with the dormancy read failing (the forgetting
 * holds) and with the outward flows kept home, and asserts the order the
 * passes ran in, from the night log (one row per pass, in the order the tick
 * recorded them), against the order they have always run in. Move a pass, or
 * a stage, and this fails loudly.
 *
 * The order is spelled out in full on purpose: a reader of this file should
 * be able to see what a tick does. tests/tick.test.ts holds the default
 * switches' order and what each pass counted.
 *
 * No network: the embedder and the voices are stubbed.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";

import { processSubconscious } from "../src/daemon/index";
import { openTick, clockOf, leavesOf } from "../src/daemon/stages/context";
import { forget } from "../src/daemon/stages/forget";
import { consolidate, rise } from "../src/daemon/stages/consolidate";
import { setLessonGlueForTests } from "../src/memory/link-proposals";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { setCuePassagesOnForTests } from "../src/shared/cue-defaults";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import type { Env } from "../src/types";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { holdBaselineBarsForTests } from "./helpers/bars";
import { dbOf } from "../src/db";
import { vectorUpsert } from "../src/vectors";
import { failWhen } from "./helpers/spy-db";

holdBaselineBarsForTests();

// ---------------------------------------------------------------------------
// The order, as it has always been
// ---------------------------------------------------------------------------

/** openTick and feel: the reads that are passes, and the first three. */
const OPENING = ["Mood read", "mood_log insert", "Weather front", "Dormancy"];
/** feel, for a mind that switched lived_days on: the lived-day clock, read right after dormancy's. */
const LIVED = ["Lived days"];
/** propose. */
const PROPOSE = ["Proposals", "Orphans"];
/** forget, with nothing held. Deep archive is a night pass. */
const FORGET_NIGHT = ["Novelty", "Deep archive", "Embedding backfill", "Retention"];
const FORGET_DAY = ["Novelty", "Embedding backfill"];
/** forget, with the dormancy read failed: the clock-based passes hold. Novelty still progresses charge. */
const FORGET_HELD_NIGHT = ["Novelty", "Embedding backfill", "Retention"];
/** consolidate. */
const CONSOLIDATE = ["Consolidation", "Reflection", "Dream processing"];
/** feelBody, then rise (the record only when something rose). */
const FEEL_BODY = ["Bond warmth", "Somatic markers", "Drive tick"];
const RISE_NIGHT = ["Redolence", "Risen record", "Risen prune"];
const RISE_DAY = ["Redolence", "Risen record"];
/** audit: night only. */
const AUDIT = ["Parity check", "Ledger audit"];
/** offer: the identity hunt every tick; the rest at night, the sleep wave when its switches are on. */
const OFFER_DAY = ["Identity-hunt"];
const OFFER_NIGHT = ["Identity-hunt", "Lexicon proposals", "Event gathering"];
const SLEEP_WAVE = ["Night links", "Link fade", "Lesson proposals"];
/** surfaceThreads, offerCommitments (night, switch on), surfaceCompass, forgetAgeing (an armed mind, a week due). */
const THREADS = ["Stale-threads"];
const COMMITMENTS = ["Commitments"];
const COMPASS = ["Compass-exercise"];
const AGEING = ["Ageing"];
/** projectMeaning: night only, and only for a mind that switched meaning_projection on; the last pass before the snapshot. */
const MEANING = ["Meaning projection"];
/** projectMeaning, first: the cue's commonness, night only, and only for a mind whose cue switch is on. */
const CUE_HUBS = ["Cue commonness"];
/** projectMeaning, after the hubs: the cue's passages, night only, for a mind whose cue switch is on AND whose external_embedding is on. */
const CUE_PASSAGES = ["Cue passages"];
/** projectMeaning, after the cue's passes: the name pass, night only, for a mind with links AND link_names on (links round 2). */
const NAMES = ["Name pass"];
/** projectMeaning, after the name pass and before the Meaning projection: the cue's index, night only, for a mind with cue_index on. */
const CUE_INDEX = ["Cue index"];

/** Every switch on, by night, with something to rise. */
const NIGHT_EVERYTHING = [
  ...OPENING, ...LIVED, ...PROPOSE, ...FORGET_NIGHT, ...CONSOLIDATE, ...FEEL_BODY, ...RISE_NIGHT, ...AUDIT,
  ...OFFER_NIGHT, ...SLEEP_WAVE, ...THREADS, ...COMMITMENTS, ...COMPASS, ...AGEING, ...CUE_HUBS, ...CUE_PASSAGES, ...NAMES, ...CUE_INDEX, ...MEANING,
];
/** The same by day: no deep passes, no audit, no night offers, no sleep wave, no prune, no commitments, no meaning projection; the week is counted at any hour. */
const DAY_EVERYTHING = [
  ...OPENING, ...LIVED, ...PROPOSE, ...FORGET_DAY, ...CONSOLIDATE, ...FEEL_BODY, ...RISE_DAY,
  ...OFFER_DAY, ...THREADS, ...COMPASS, ...AGEING,
];

// ---------------------------------------------------------------------------
// A mind with something to rise, and every switch on
// ---------------------------------------------------------------------------

function hashUnit(text: string): number[] {
  const out: number[] = [];
  let block = Buffer.alloc(0);
  for (let i = 0; out.length < 768; i++) {
    if (block.length === 0) block = createHash("sha256").update(`${i}:${text}`).digest();
    out.push(block[0] / 255 - 0.5);
    block = block.subarray(1);
  }
  const norm = Math.hypot(...out);
  return out.map((v) => v / norm);
}

let embedCalls = 0;
let embedTexts: string[] = [];

async function fakeEmbed(_env: unknown, text: string): Promise<number[]> {
  embedCalls++;
  embedTexts.push(text);
  const own = hashUnit(text.toLowerCase().replace(/[^\p{L}\s]/gu, "").replace(/\s+/g, " ").trim());
  const shared = hashUnit("what every memory of this mind has in common");
  const v = own.map((x, i) => x + shared[i]);
  const norm = Math.hypot(...v);
  return v.map((x) => x / norm);
}

const DREAM = "I carry a lantern up stairs that keep arriving at the same landing.";
const LAMP = "the lamp she kept on in the old flat";

let restoreEmbedder: () => void;
let restoreLessons: () => void;
// The pinned lists are of a tick with every switch on, and the house default for the passages is one of them (CUE_PASSAGES_ON, off):
// it is turned on for this file, and the test of the default turns it back.
setCuePassagesOnForTests(true);
let t: TestDb;

before(async () => {
  restoreEmbedder = setEmbedderForTests(fakeEmbed);
  restoreLessons = setLessonGlueForTests({ runLessonProposals: async () => ({ proposed: 0 }) });
  t = await startTestDb({
    WORKERS_AI: { async run() { return { response: DREAM }; } } as unknown as Env["WORKERS_AI"],
  });
});

after(async () => {
  setCuePassagesOnForTests(undefined);
  restoreEmbedder();
  restoreLessons();
  await t.stop();
});

const TABLES = [
  "risen", "night_log", "deep_moves", "citations", "dreams", "daemon_proposals", "co_surfacing",
  "orphan_observations", "drive_states", "mood_log", "migration_reports", "threads", "tool_log",
  "journals", "embeddings", "observations", "relations", "entities", "subconscious", "mind_settings",
  "ageing_armed", "ageing_weeks", "judgments", "memory_links", "meaning_points", "meaning_clusters", "meaning_run",
  "cue_index_topics", "cue_index_things", "cue_index_run",
];

async function setting(key: string, value: unknown): Promise<void> {
  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key, JSON.stringify(value)]);
}

/** A zone where it is `hour` o'clock now (whole-hour offsets: the minute is UTC's). */
function zoneAt(hour: number): string {
  const off = ((((hour - new Date().getUTCHours()) % 24) + 24 + 12) % 24) - 12;
  return off === 0 ? "Etc/GMT" : off > 0 ? `Etc/GMT-${off}` : `Etc/GMT+${-off}`;
}

/** A memory archived a month ago, and a fresh one with its very words: the fresh one is a cue that raises the old. */
async function seedRiser(): Promise<void> {
  const entity = (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person') RETURNING id`)).rows[0].id;
  const obs = async (content: string, age: string, archived: string | null) => {
    const id = (await t.db.query<{ id: number }>(
      `INSERT INTO observations (entity_id, content, emotion, weight, added_at, archived_at) VALUES ($1, $2, 'tender', 'heavy', NOW() - $3::interval, ${archived ? "NOW() - $4::interval" : "NULL"}) RETURNING id`,
      archived ? [entity, content, age, archived] : [entity, content, age],
    )).rows[0].id;
    await vectorUpsert(dbOf(t.env), [{
      id: `obs-${entity}-${id}`, values: await fakeEmbed(null, content), model: WORKERS_EMBEDDING_MODEL,
      metadata: { source: "observation", entity: "Tova", content, weight: "heavy" },
    }]);
  };
  await obs(LAMP, "400 days", "30 days");
  await obs("The lamp she kept on, in the old flat.", "5 minutes", null);
}

beforeEach(async () => {
  for (const table of TABLES) await t.db.exec(`DELETE FROM ${table}`);
  await allowExternalFlowsForTests(t);
  await t.db.exec(`ALTER TABLE dreams DISABLE TRIGGER derived_must_cite`);
  (t.env as unknown as { MIND_TIMEZONE?: string }).MIND_TIMEZONE = zoneAt(2);
});

/** Every switch the optional passes ask: the sleep wave, commitments, an armed mind with last week to count. */
async function everythingOn(): Promise<void> {
  await setting("night_links", "shadow");
  await setting("link_fade", true);
  await setting("lesson_proposals", true);
  await setting("lessons", true);
  await setting("commitment_proposals", "shadow");
  await setting("ageing", true);
  await setting("meaning_projection", true);
  await setting("cue", true);
  await setting("lived_days", true);
  await t.db.query(`INSERT INTO ageing_armed (id, armed_at, links) VALUES (1, NOW() - interval '30 days', 30)`);
  await setting("links", true);
  await setting("link_names", true);
  await setting("cue_index", true);
}

/** One tick on `env`; the passes it recorded, in order. */
async function tick(env: Env = t.env): Promise<string[]> {
  await t.db.exec(`DELETE FROM night_log`);
  const quiet = console.log;
  console.log = () => {};
  try {
    assert.deepEqual(await processSubconscious(env), { ran: true });
  } finally {
    console.log = quiet;
  }
  const rows = (await t.db.query<{ pass: string; ok: boolean }>(`SELECT pass, ok FROM night_log ORDER BY id`)).rows;
  return rows.map((r) => r.pass);
}

// ---------------------------------------------------------------------------
// The tests
// ---------------------------------------------------------------------------

test("by night, with every switch on: the passes in the order they have always run", async () => {
  await seedRiser();
  await everythingOn();
  assert.deepEqual(await tick(), NIGHT_EVERYTHING);
});

test("by day, with every switch on: the same order, without the night's passes", async () => {
  await seedRiser();
  await everythingOn();
  (t.env as unknown as { MIND_TIMEZONE?: string }).MIND_TIMEZONE = zoneAt(14);
  assert.deepEqual(await tick(), DAY_EVERYTHING);
});

test("a dormant mind (no tool use for 12 days) runs every pass, in the same order", async () => {
  await seedRiser();
  await everythingOn();
  await t.db.query(`INSERT INTO tool_log (tool, ok, duration_ms, at) VALUES ('mind_search', true, 3, NOW() - interval '12 days')`);
  assert.deepEqual(await tick(), NIGHT_EVERYTHING);
});

test("the dormancy read failing holds the clock-based forgetting, and nothing else moves", async () => {
  await seedRiser();
  await everythingOn();
  const env = {
    ...t.env,
    DB_OVERRIDE: failWhen(dbOf(t.env), /tool_log/, () => Object.assign(new Error("Connection terminated unexpectedly"), { code: "57P01" }), { later: true }),
  } as unknown as Env;
  const quiet = console.error;
  console.error = () => {};
  try {
    const held = await tick(env);
    // The failed read is the pass "Dormancy", recorded as failed, in its place; deep archive and decay wait.
    assert.deepEqual(held, [
      ...OPENING, ...PROPOSE, ...FORGET_HELD_NIGHT, ...CONSOLIDATE, ...FEEL_BODY, ...RISE_NIGHT, ...AUDIT,
      ...OFFER_NIGHT, ...SLEEP_WAVE, ...THREADS, ...COMMITMENTS, ...COMPASS, ...AGEING, ...CUE_HUBS, ...CUE_PASSAGES, ...NAMES, ...CUE_INDEX, ...MEANING,
    ]);
    const failed = (await t.db.query<{ pass: string }>(`SELECT pass FROM night_log WHERE NOT ok`)).rows.map((r) => r.pass);
    assert.deepEqual(failed, ["Dormancy"]);
  } finally {
    console.error = quiet;
  }
});

test("a mind that keeps its model flows home runs none of the passes that send them out, and the rest keep their order", async () => {
  await seedRiser();
  await everythingOn();
  await setting("external_consolidation", false);
  await setting("external_reflection", false);
  await setting("external_embedding", false);
  const without = new Set(["Consolidation", "Reflection", "Redolence", "Risen record", "Lesson proposals", ...CUE_PASSAGES]);
  assert.deepEqual(await tick(), NIGHT_EVERYTHING.filter((p) => !without.has(p)));
});

test("the switches off: a mind with none of the optional passes on has none of their rows, and the rest keep their order", async () => {
  await seedRiser();
  const optional = new Set([...LIVED, ...SLEEP_WAVE, ...COMMITMENTS, ...AGEING, ...CUE_HUBS, ...CUE_PASSAGES, ...NAMES, ...CUE_INDEX, ...MEANING]);
  assert.deepEqual(await tick(), NIGHT_EVERYTHING.filter((p) => !optional.has(p)));
});

test("the Meaning projection runs last but for the snapshot, by night, for a mind that switched it on, and counts what it placed", async () => {
  await seedRiser();
  await everythingOn();
  const passes = await tick();
  assert.equal(passes[passes.length - 1], "Meaning projection", "after Ageing, the last pass");
  const row = (await t.db.query<{ n: number | null; ok: boolean }>(`SELECT n, ok FROM night_log WHERE pass = 'Meaning projection'`)).rows[0];
  assert.equal(row.ok, true);
  // seedRiser leaves one live memory with a vector (the other is archived): that is what it placed.
  assert.equal(row.n, 1);
  assert.equal((await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM meaning_points`)).rows[0].n, 1);

  // Another tick the same night: nothing changed, so the pass is recorded with no count and writes nothing.
  const again = await tick();
  assert.equal(again[again.length - 1], "Meaning projection");
  assert.equal((await t.db.query<{ n: number | null }>(`SELECT n FROM night_log WHERE pass = 'Meaning projection'`)).rows[0].n, null);

  // By day, or with the switch off, it is not run at all.
  await t.db.exec(`DELETE FROM meaning_points; DELETE FROM meaning_run`);
  (t.env as unknown as { MIND_TIMEZONE?: string }).MIND_TIMEZONE = zoneAt(14);
  assert.ok(!(await tick()).includes("Meaning projection"));
  (t.env as unknown as { MIND_TIMEZONE?: string }).MIND_TIMEZONE = zoneAt(2);
  await setting("meaning_projection", false);
  assert.ok(!(await tick()).includes("Meaning projection"));
  assert.equal((await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM meaning_run`)).rows[0].n, 0);
});

test("the cue's commonness runs for a mind with cue on, and by night only", async () => {
  await seedRiser();
  await t.db.exec(`DELETE FROM hub_run`);
  const ran = async (): Promise<boolean> => (await tick()).includes("Cue commonness");
  const hubs = async (): Promise<number> => Number((await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM embedding_hubs`)).rows[0].n);
  assert.equal(await ran(), false, "cue off");
  assert.equal(await hubs(), 0, "and no hub was written");
  assert.equal((await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM hub_run`)).rows[0].n, 0, "not even its progress row");
  await setting("cue", true);
  assert.equal(await ran(), true, "cue on");
  assert.ok(await hubs() > 0, "and the hubs were written");
  await setting("cue", false);
  assert.equal(await ran(), false, "cue off again");
  (t.env as unknown as { MIND_TIMEZONE?: string }).MIND_TIMEZONE = zoneAt(14);
  await setting("cue", true);
  assert.equal(await ran(), false, "by day, never");
  (t.env as unknown as { MIND_TIMEZONE?: string }).MIND_TIMEZONE = zoneAt(2);
  await setting("cue", false);
});

test("the cue's index runs once a night, after the name pass, for a mind with cue_index on, and never by day", async () => {
  await seedRiser();
  const ran = async (): Promise<boolean> => (await tick()).includes("Cue index");
  const made = async (): Promise<number> => Number((await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM cue_index_run`)).rows[0].n);
  assert.equal(await ran(), false, "cue_index off");
  assert.equal(await made(), 0, "and nothing was written");
  await setting("cue_index", true);
  assert.equal(await ran(), true, "cue_index on");
  assert.equal(await made(), 1, "and the index was made");
  const counted = async (): Promise<number | null> =>
    (await t.db.query<{ n: number | null }>(`SELECT n FROM night_log WHERE pass = 'Cue index' ORDER BY id DESC LIMIT 1`)).rows[0]?.n ?? null;
  await t.db.exec(`DELETE FROM night_log`);
  assert.equal(await ran(), true, "the next tick of the same night still records the pass");
  assert.equal(await counted(), null, "with no count: the index was already made this night");
  (t.env as unknown as { MIND_TIMEZONE?: string }).MIND_TIMEZONE = zoneAt(14);
  assert.equal(await ran(), false, "by day, never");
  (t.env as unknown as { MIND_TIMEZONE?: string }).MIND_TIMEZONE = zoneAt(2);

  // A pass that failed tonight is not tried again tonight: not the whole read and arithmetic every tick (Ghost's review of #22, item 3).
  // tick() empties the night log first, so these ticks keep it and read only their own rows.
  let said: string[] = [];
  const ranKeepingLog = async (): Promise<boolean> => {
    const before = Number((await t.db.query<{ n: number }>(`SELECT COALESCE(max(id), 0)::int AS n FROM night_log`)).rows[0].n);
    const quiet = console.log;
    said = [];
    console.log = (...line: unknown[]) => { said.push(line.map(String).join(" ")); };
    try {
      assert.deepEqual(await processSubconscious(t.env), { ran: true });
    } finally {
      console.log = quiet;
    }
    return (await t.db.query<{ pass: string }>(`SELECT pass FROM night_log WHERE id > $1`, [before])).rows.some((r) => r.pass === "Cue index");
  };
  await t.db.exec(`DELETE FROM cue_index_run; DELETE FROM night_log`);
  await t.db.exec(`INSERT INTO night_log (tick_at, night, pass, ok) VALUES (NOW(), true, 'Cue index', false)`);
  const waiting = (): number => said.filter((l) => l.includes("Cue index: not tried again tonight after a failure")).length;
  assert.equal(await ranKeepingLog(), false, "failed tonight: waits for the next night");
  assert.equal(await made(), 0);
  assert.equal(waiting(), 1, "and says so, at the first tick after the failure");
  assert.equal(await ranKeepingLog(), false, "still waiting at the next tick of the night");
  assert.equal(waiting(), 0, "and says nothing more: once a night, not every tick (Ghost's re-review of #22)");
  await t.db.exec(`UPDATE night_log SET tick_at = NOW() - interval '2 days' WHERE pass = 'Cue index' AND NOT ok`);
  assert.equal(await ranKeepingLog(), true, "a failure of an earlier night does not hold it back");
  assert.equal(await made(), 1);

  // Switched off, the map made while it was on is emptied at the next night tick (item 5): its labels are memories' words.
  await setting("cue_index", false);
  assert.equal(await ran(), false);
  assert.equal(await made(), 0, "the night's row is gone, so switching it on again makes it afresh");
  assert.equal(Number((await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM cue_index_things`)).rows[0].n), 0);
});

test("by the house default the cue's passages do not run: no pass, no embed call, no passages written", async () => {
  setCuePassagesOnForTests(undefined);
  try {
  await seedRiser();
  await setting("cue", true);
  await setting("external_embedding", true);
  await t.db.exec(`DELETE FROM embedding_passages`);
  // A long live memory with a vector: the one the passages pass would cut up and send to the embedder if it ran.
  const long = `LONGMARK ${"The lamp she kept on in the old flat, and the stairs that keep arriving at the same landing. ".repeat(6)}`;
  const entity = (await t.db.query<{ id: number }>(`SELECT id FROM entities WHERE name = 'Tova'`)).rows[0].id;
  const id = (await t.db.query<{ id: number }>(
    `INSERT INTO observations (entity_id, content, emotion, weight, added_at) VALUES ($1, $2, 'tender', 'heavy', NOW() - interval '2 days') RETURNING id`, [entity, long])).rows[0].id;
  await vectorUpsert(dbOf(t.env), [{
    id: `obs-${entity}-${id}`, values: await fakeEmbed(null, long), model: WORKERS_EMBEDDING_MODEL,
    metadata: { source: "observation", entity: "Tova", content: long, weight: "heavy" },
  }]);
  embedTexts = [];
  const passes = await tick();
  assert.ok(passes.includes("Cue commonness"), "the hub pass beside it still runs");
  assert.ok(!passes.includes("Cue passages"), "the passages pass does not");
  assert.ok(!embedTexts.some((x) => x.includes("lamp she kept on in the old flat, and the stairs")), "no piece of the long memory went to the embedder");
  assert.equal((await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM embedding_passages`)).rows[0].n, 0);
  assert.equal((await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM night_log WHERE pass = 'Cue passages'`)).rows[0].n, 0);
  await setting("cue", false);
  } finally { setCuePassagesOnForTests(true); }
});

test("the cue's passages run only for a mind with cue on AND external_embedding on, and by night (with the house default turned over)", async () => {
  await seedRiser();
  const ran = async (): Promise<boolean> => (await tick()).includes("Cue passages");
  await setting("cue", false);
  assert.equal(await ran(), false, "cue off");
  await setting("cue", true);
  assert.equal(await ran(), true, "cue on, embedding on");
  await setting("cue", false);
  assert.equal(await ran(), false, "cue off again");
  await setting("cue", true);
  await setting("external_embedding", false);
  assert.equal(await ran(), false, "cue on but external_embedding off: the pass is not even started");
  await setting("external_embedding", true);
  (t.env as unknown as { MIND_TIMEZONE?: string }).MIND_TIMEZONE = zoneAt(14);
  assert.equal(await ran(), false, "by day, never");
  (t.env as unknown as { MIND_TIMEZONE?: string }).MIND_TIMEZONE = zoneAt(2);
  await setting("cue", false);
});

test("the stages are held to their order: one asked for a read that an earlier stage makes fails, rather than guess", async () => {
  const ctx = await openTick(t.env, new Date());
  assert.throws(() => clockOf(ctx), /out of order/);
  assert.throws(() => leavesOf(ctx), /out of order/);
  await assert.rejects(forget(ctx), /out of order/);
  await assert.rejects(consolidate(ctx), /out of order/);
  await assert.rejects(rise(ctx), /out of order/);
});

test("a Meaning projection that fails does not hold up the snapshot, and is not tried again at full cost every tick, only the next night", async () => {
  await seedRiser();
  await everythingOn();
  const failing = {
    ...t.env,
    DB_OVERRIDE: failWhen(dbOf(t.env), /FROM meaning_run/, () => new Error("the meaning tables cannot be read"), { later: true }),
  } as unknown as Env;
  const run = async (env: Env): Promise<void> => {
    const quietLog = console.log;
    const quietError = console.error;
    console.log = () => {};
    console.error = () => {};
    try {
      assert.deepEqual(await processSubconscious(env), { ran: true });
    } finally {
      console.log = quietLog;
      console.error = quietError;
    }
  };
  const meaningRows = async () => (await t.db.query<{ ok: boolean }>(`SELECT ok FROM night_log WHERE pass = 'Meaning projection' ORDER BY id`)).rows.map((r) => r.ok);

  await t.db.exec(`DELETE FROM night_log; DELETE FROM subconscious`);
  await run(failing);
  assert.deepEqual(await meaningRows(), [false], "the failure is on the record");
  // The snapshot came after it, and carries it among the passes that failed.
  const snapshot = (await t.db.query<{ data: string }>(`SELECT data FROM subconscious WHERE data LIKE '%failed_passes%'`)).rows[0];
  assert.ok(snapshot, "the snapshot was written");
  assert.match(snapshot.data, /Meaning projection/);

  // Half an hour later, the same failing mind: not tried again.
  await run(failing);
  assert.deepEqual(await meaningRows(), [false], "no second attempt, so no second row");

  // The next night (the failure is more than 18 hours old): tried again, and, healthy now, it works.
  await t.db.exec(`UPDATE night_log SET tick_at = tick_at - interval '19 hours'`);
  await run(t.env);
  assert.deepEqual(await meaningRows(), [false, true]);
  assert.equal((await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM meaning_points`)).rows[0].n, 1);
});
