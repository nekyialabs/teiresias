// A Workers mind is held to WORKERS_THRESHOLDS, taken from the space of the
// vector that made the score. This swaps in values it controls
// (setWorkersThresholdsForTests; the baseline, with a few bars changed) and
// checks four call sites follow them, and that the same scenario with the
// unchanged baseline does the other thing.

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { runRedolence } from "../src/daemon/redolence";
import { searchCarriedKinds } from "../src/tools/mind/search";
import { handleActiveCarry } from "../src/tools/active/carry";
import { mcpContext } from "../src/memory/context";
import { addObservations } from "../src/memory/observations";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import { resetEmbeddingProviderCacheForTests } from "../src/shared/mind-settings";
import { setEmbeddingProvidersForTests, type EmbeddingProvider } from "../src/shared/mind-helpers";
import { BASELINE_THRESHOLDS, WORKERS_THRESHOLDS, setWorkersThresholdsForTests, type SimilarityThresholds } from "../src/shared/thresholds";
import { resetToolSurfaceForTests } from "../src/mcp/surface";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { dbOf } from "../src/db";
import { vectorUpsert } from "../src/vectors";

// Unit vector on axis 0 tipped toward axis 1 by `tilt`: its cosine with the
// untilted one is 1 / sqrt(1 + tilt^2).
const vec = (tilt: number) => {
  const v = Array.from({ length: 768 }, () => 0);
  v[0] = 1;
  v[1] = tilt;
  const m = Math.hypot(1, tilt);
  return v.map((x) => x / m);
};
const tiltFor = (cosine: number) => Math.sqrt(1 / (cosine * cosine) - 1);

let t: TestDb;
let restoreProviders: () => void;
let restoreBars: (() => void) | null = null;
// The tilt a text embeds to (a text containing a key); anything else is untilted.
let tilts: Array<[string, number]> = [];
const fakeWorkers: EmbeddingProvider = {
  model: WORKERS_EMBEDDING_MODEL,
  embed: async (_env, texts) => texts.map((text) => vec(tilts.find(([k]) => text.includes(k))?.[1] ?? 0)),
};

const withBars = (over: Partial<SimilarityThresholds>) => {
  restoreBars?.();
  restoreBars = setWorkersThresholdsForTests({ ...BASELINE_THRESHOLDS, ...over });
};

before(async () => { t = await startTestDb(); await allowExternalFlowsForTests(t); });
after(async () => { await t.stop(); });
beforeEach(async () => {
  tilts = [];
  restoreProviders = setEmbeddingProvidersForTests({ workers: fakeWorkers });
  withBars({});
  await t.db.exec(`
    TRUNCATE threads, journals, identity, subconscious, observations, entities, risen RESTART IDENTITY CASCADE;
    DELETE FROM embeddings;
    DELETE FROM mind_settings WHERE key IN ('embedding_provider');
  `);
  resetEmbeddingProviderCacheForTests();
  resetToolSurfaceForTests();
});
afterEach(() => {
  restoreBars?.();
  restoreBars = null;
  restoreProviders();
});

test("thread dedupe: a Workers mind's threadDedupe decides what looks like an open thread", async () => {
  tilts = [["first thread", 0], ["second thread", tiltFor(0.82)]];
  withBars({ threadDedupe: 0.85 });
  await handleActiveCarry(t.env, { content: "first thread" });
  assert.match(await handleActiveCarry(t.env, { content: "second thread" }), /^Thread created: /, "0.82 is under 0.85");

  await t.db.exec(`TRUNCATE threads RESTART IDENTITY CASCADE; DELETE FROM embeddings`);
  withBars({ threadDedupe: 0.5 });
  await handleActiveCarry(t.env, { content: "first thread" });
  assert.match(await handleActiveCarry(t.env, { content: "second thread" }), /^This looks like thread /, "0.82 is over 0.5");
});

test("contradiction and auto-supersede: a Workers mind's two bars decide what a write retires", async () => {
  tilts = [["ALPHA", 0], ["BETA", tiltFor(0.82)]];
  const write = async (text: string) => (await addObservations(t.env, mcpContext(), "Garden", [text], { context: "default" })).superseded;

  assert.equal(await write("ALPHA the rowan"), 0);
  assert.equal(await write("BETA the rowan"), 0, "0.82 is a contradiction candidate (0.80) but under auto-supersede (0.85)");

  await t.db.exec(`TRUNCATE observations, entities RESTART IDENTITY CASCADE; DELETE FROM embeddings`);
  withBars({ autoSupersede: 0.6 });
  await write("ALPHA the rowan");
  assert.equal(await write("BETA the rowan"), 1, "over an auto-supersede of 0.6");

  await t.db.exec(`TRUNCATE observations, entities RESTART IDENTITY CASCADE; DELETE FROM embeddings`);
  withBars({ autoSupersede: 0.6, contradictionSimilarity: 0.9 });
  await write("ALPHA the rowan");
  assert.equal(await write("BETA the rowan"), 0, "under a contradiction bar of 0.9, no candidate to retire");
});

test("search: a Workers mind's spine floor keeps or hides a spine row", async () => {
  tilts = [["query", 0]];
  await vectorUpsert(dbOf(t.env), [{ id: "identity-1", values: vec(tiltFor(0.64)), model: WORKERS_EMBEDDING_MODEL, metadata: { source: "identity", content: "I say it plainly" } }]);
  const spine = [{ sourceType: "identity", floor: "spineSearchFloor" as const }];
  assert.equal((await searchCarriedKinds(t.env, "query", spine)).length, 0, "0.64 is under the baseline 0.685");
  withBars({ spineSearchFloor: 0.3 });
  assert.deepEqual((await searchCarriedKinds(t.env, "query", spine)).map((m) => m.id), ["identity-1"]);
});

test("redolence: a Workers mind's redolenceEmotional decides what rises from the deep", async () => {
  tilts = [["cue", 0]];
  const flat = (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('The old flat', 'project') RETURNING id`)).rows[0].id;
  const deep = (await t.db.query<{ id: number }>(
    `INSERT INTO observations (entity_id, content, weight, added_at, archived_at)
     VALUES ($1, 'the lamp', 'heavy', NOW() - interval '400 days', NOW() - interval '30 days') RETURNING id`, [flat])).rows[0].id;
  await vectorUpsert(dbOf(t.env), [{ id: `obs-${flat}-${deep}`, values: vec(tiltFor(0.45)), model: WORKERS_EMBEDDING_MODEL, metadata: { source: "observation", content: "the lamp" } }]);
  await t.db.query(`INSERT INTO observations (entity_id, content, added_at) VALUES ($1, 'a cue left on tonight', NOW() - interval '5 minutes')`, [flat]);

  assert.deepEqual(await runRedolence(t.env, 0, { touch: false, walkOnce: false }), [], "0.45 is under the baseline 0.55");
  withBars({ redolenceEmotional: 0.3 });
  assert.deepEqual((await runRedolence(t.env, 0, { touch: false, walkOnce: false })).map((r) => r.observation_id), [deep]);
});

test("redolence, at the real Workers bars: charge lowers the bar, and below the floor nothing rises", async () => {
  // Measured on a Workers mind's archive, 26 Oct 2026. Charged: 0.44, uncharged: 0.50 (shared/thresholds.ts has the numbers).
  restoreBars?.();
  restoreBars = setWorkersThresholdsForTests(WORKERS_THRESHOLDS);
  tilts = [["cue", 0]];
  const flat = (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('The old flat', 'project') RETURNING id`)).rows[0].id;
  const archived = async (content: string, emotion: string | null, cosine: number) => {
    const id = (await t.db.query<{ id: number }>(
      `INSERT INTO observations (entity_id, content, emotion, weight, added_at, archived_at)
       VALUES ($1, $2, $3, 'medium', NOW() - interval '400 days', NOW() - interval '30 days') RETURNING id`, [flat, content, emotion])).rows[0].id;
    await vectorUpsert(dbOf(t.env), [{ id: `obs-${flat}-${id}`, values: vec(tiltFor(cosine)), model: WORKERS_EMBEDDING_MODEL, metadata: { source: "observation", content } }]);
    return id;
  };
  const charged = await archived("the lamp, charged", "wistful", 0.47);
  const plain = await archived("the lamp, plain", null, 0.47);
  const under = await archived("the lamp, under the floor", "wistful", 0.40);
  const closePlain = await archived("the lamp, close and plain", null, 0.53);
  await t.db.query(`INSERT INTO observations (entity_id, content, added_at) VALUES ($1, 'a cue left on tonight', NOW() - interval '5 minutes')`, [flat]);

  const rose = (await runRedolence(t.env, 0, { touch: false, walkOnce: false })).map((r) => r.observation_id).sort((a, b) => a - b);
  assert.deepEqual(rose, [charged, closePlain].sort((a, b) => a - b),
    "charged at 0.47 rises, plain at 0.47 does not, plain at 0.53 does, charged at 0.40 does not");
  assert.ok(!rose.includes(plain) && !rose.includes(under));
});
