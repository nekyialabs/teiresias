// Sleep wave P1: a lesson's vector (lesson-<id>, source_type 'lesson', a CARRIED kind, D10).
// It never appears in mind_search (legacy or v2), redolence or the dream zone, so with lessons kept
// a seeded mind's search, dreams and redolence are what they were; the sweep withdraws a retired or
// deleted lesson's vector; the backfill makes up a missing or stale one under the same cap; and the
// re-embed to the mind's own model covers it with no edit of its own.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { tagForTests, OTHER_EMBEDDING_MODEL } from "./helpers/tag";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { DREAM_ZONE_EXCLUDED_SOURCE_TYPES } from "../src/daemon/dream-processing";
import { runEmbeddingBackfill } from "../src/daemon/embedding-backfill";
import { runRedolence } from "../src/daemon/redolence";
import { handleMindSearch } from "../src/tools/mind/search";
import { mcpContext } from "../src/memory/context";
import { keepLesson, recordOutcome } from "../src/memory/lessons";
import { CARRIED_SOURCE_TYPES, SEARCHED_CARRIED_SOURCE_TYPES, sweepCarriedVectors } from "../src/shared/carried-vectors";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import { searchVectors, setEmbedderForTests, setEmbeddingProvidersForTests, type EmbeddingProvider } from "../src/shared/mind-helpers";
import { resetEmbeddingProviderCacheForTests } from "../src/shared/mind-settings";
import type { Env } from "../src/types";
import { holdBaselineBarsForTests } from "./helpers/bars";

// These fixtures craft their cosines against the baseline bars, not the Workers bars.
holdBaselineBarsForTests();

// Unit vector on axis 0, tipped towards axis 1 by `tilt`; the query sits on axis 0.
const vec = (tilt = 0) => {
  const v = Array.from({ length: 768 }, () => 0);
  v[0] = 1;
  v[1] = tilt;
  const m = Math.hypot(1, tilt);
  return v.map((x) => x / m);
};
const lit = (v: number[]) => `[${v.join(",")}]`;

let t: TestDb;
let restore: () => void = () => {};
let restoreProviders: () => void = () => {};
let embedded: string[] = [];
const fakeEmbed = async (_env: Env, text: string) => {
  embedded.push(text);
  return tagForTests(vec(0));
};
const real = { log: console.log };
const self = mcpContext({ knownAs: "inferred" });

before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
});
after(async () => {
  await t.stop();
});
beforeEach(async () => {
  embedded = [];
  restore = setEmbedderForTests(fakeEmbed);
  await t.db.exec(`
    TRUNCATE lessons, lesson_outcomes, embeddings, observations, entities, risen, co_surfacing RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key = 'external_embedding';
    DELETE FROM mind_settings WHERE key = 'embedding_provider';
  `);
  await allowExternalFlowsForTests(t);
  resetEmbeddingProviderCacheForTests();
});
afterEach(() => {
  restore();
  restoreProviders();
  restoreProviders = () => {};
  console.log = real.log;
});

const rows = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await t.db.query<T>(sql, params)).rows;
const vectorIds = async () => (await rows<{ id: string }>(`SELECT id FROM embeddings ORDER BY id`)).map((r) => r.id);

async function seedMind(): Promise<{ obs: number }> {
  const e = (await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Maud', 'person') RETURNING id`))[0].id;
  const o = (await rows<{ id: number }>(`INSERT INTO observations (entity_id, content, added_at) VALUES ($1, 'the orange hedge-apple', NOW() - interval '10 minutes') RETURNING id`, [e]))[0].id;
  await t.db.query(
    `INSERT INTO embeddings (id, source_type, source_id, embedding, content, metadata, embedding_model) VALUES ($1, 'observation', $2, $3, 'the orange hedge-apple', $4, $5)`,
    [`obs-${e}-${o}`, o, lit(vec(0.1)), JSON.stringify({ source: "observation", entity: "Maud", content: "the orange hedge-apple" }), WORKERS_EMBEDDING_MODEL]);
  return { obs: o };
}

/** A lesson with its vector sitting exactly on the query: the best match anything could be. */
async function lessonOnTheQuery(text = "the orange hedge-apple lesson"): Promise<number> {
  const { id } = await keepLesson(t.env, self, { text, goal: "the orange hedge-apple", source: "self" }, fakeEmbed);
  await t.db.query(`UPDATE embeddings SET embedding = $2 WHERE id = $1`, [`lesson-${id}`, lit(vec(0))]);
  return id;
}

test("lesson is a carried kind, left out of the dream zone, and not one of the carried sections mind_search shows", () => {
  assert.ok(CARRIED_SOURCE_TYPES.includes("lesson"));
  assert.ok(!SEARCHED_CARRIED_SOURCE_TYPES.includes("lesson"));
  assert.ok(DREAM_ZONE_EXCLUDED_SOURCE_TYPES.includes("lesson"));
  assert.ok(!DREAM_ZONE_EXCLUDED_SOURCE_TYPES.includes("event"), "events stay dreamable; only the kind added here is held out");
});

test("a lesson vector never takes a slot: the dream zone's search and mind_search answer as they did without it", async () => {
  console.log = () => {};
  await seedMind();
  const dreamOf = async () => (await searchVectors(t.env, "the orange hedge-apple", 10, { excludeSourceTypes: DREAM_ZONE_EXCLUDED_SOURCE_TYPES })).matches.map((m) => m.id);
  // A search counts a read (access_count), which moves the next one's score: put it back between runs.
  const unread = () => t.db.query(`UPDATE observations SET access_count = 0`);
  const searchBefore = await handleMindSearch(t.env, { query: "the orange hedge-apple" });
  await unread();
  const dreamBefore = await dreamOf();

  const lessonId = await lessonOnTheQuery();
  assert.ok((await vectorIds()).includes(`lesson-${lessonId}`));
  assert.equal(await handleMindSearch(t.env, { query: "the orange hedge-apple" }), searchBefore, "mind_search: byte for byte");
  await unread();
  assert.deepEqual(await dreamOf(), dreamBefore);
  assert.ok(dreamBefore.length > 0 && dreamBefore.every((id) => id.startsWith("obs-")));
  assert.doesNotMatch(searchBefore, /lesson/i);
});

test("redolence does not let a lesson rise: the same memories rise with a lesson vector on the cue as without", async () => {
  console.log = () => {};
  const { obs } = await seedMind();
  // A second, older observation for the cue to find.
  const e = (await rows<{ id: number }>(`SELECT id FROM entities`))[0].id;
  const old = (await rows<{ id: number }>(`INSERT INTO observations (entity_id, content, weight, added_at, archived_at) VALUES ($1, 'older hedge-apple memory', 'heavy', NOW() - interval '400 days', NOW() - interval '30 days') RETURNING id`, [e]))[0].id;
  await t.db.query(
    `INSERT INTO embeddings (id, source_type, source_id, embedding, content, metadata, embedding_model) VALUES ($1, 'observation', $2, $3, 'older', $4, $5)`,
    [`obs-${e}-${old}`, old, lit(vec(0.05)), JSON.stringify({ source: "observation", entity: "Maud", content: "older hedge-apple memory" }), WORKERS_EMBEDDING_MODEL]);

  const without = await runRedolence(t.env, 0, { touch: false, walkOnce: false });
  assert.deepEqual(without.map((r) => r.observation_id), [old], "the cue is the recent observation; the older one rises");
  // Eight of them, so that if they could be searched they would fill every slot the cue has (topK 8) and push the older one out.
  for (let i = 0; i < 8; i++) await lessonOnTheQuery(`the orange hedge-apple lesson ${i}`);
  const withLesson = await runRedolence(t.env, 0, { touch: false, walkOnce: false });
  assert.deepEqual(withLesson, without);
  assert.ok(!withLesson.some((r) => r.observation_id === obs));
});

test("the sweep withdraws the vector of a retired or deleted lesson, keeps a kept one's, and counts them", async () => {
  const kept = await lessonOnTheQuery("kept");
  const retired = await lessonOnTheQuery("retired");
  const deleted = await lessonOnTheQuery("deleted");
  // A retirement through the code withdraws at once; put the vector back as a late writer's, to see the sweep catch it.
  await recordOutcome(t.env, self, retired, { outcome: "retire" });
  await t.db.query(`INSERT INTO embeddings (id, source_type, source_id, embedding, content, metadata, embedding_model) VALUES ($1, 'lesson', $2, $3, 'late', '{}', '@cf/google/embeddinggemma-300m')`, [`lesson-${retired}`, retired, lit(vec(0))]);
  await t.db.query(`DELETE FROM lessons WHERE id = $1`, [deleted]);
  assert.deepEqual(await vectorIds(), [`lesson-${kept}`, `lesson-${retired}`, `lesson-${deleted}`].sort());

  const swept = await sweepCarriedVectors(t.env);
  assert.equal(swept.lessons, 2);
  assert.deepEqual([swept.threads, swept.identity, swept.events], [0, 0, 0]);
  assert.deepEqual(await vectorIds(), [`lesson-${kept}`]);
  assert.equal((await sweepCarriedVectors(t.env)).lessons, 0, "nothing left to withdraw");
});

test("the sweep runs on the backfill's every tick, even with external_embedding off, and embeds nothing then", async () => {
  const retired = await lessonOnTheQuery("retired");
  await t.db.query(`UPDATE lessons SET status = 'retired' WHERE id = $1`, [retired]);
  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('external_embedding', 'false'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
  await keepLesson(t.env, self, { text: "kept at home", source: "self" }, fakeEmbed);
  embedded = [];
  assert.deepEqual(await runEmbeddingBackfill(t.env, { embed: fakeEmbed }), { embedded: 0, failed: 0 });
  assert.deepEqual(embedded, []);
  assert.deepEqual(await vectorIds(), [], "the retired lesson's vector is swept; the kept one waits");
});

test("the backfill gives a kept lesson with no vector one, re-embeds a stale one, leaves a current one and a retired one alone", async () => {
  const missing = (await keepLesson(t.env, self, { text: "no vector yet", goal: "g", source: "self" }, async () => { throw new Error("down"); }, )).id;
  console.log = () => {};
  const stale = await lessonOnTheQuery("will be edited");
  const current = await lessonOnTheQuery("up to date");
  const retired = (await keepLesson(t.env, self, { text: "gone", source: "self" }, async () => { throw new Error("down"); })).id;
  await t.db.query(`UPDATE lessons SET status = 'retired' WHERE id = $1`, [retired]);
  await t.db.query(`UPDATE lessons SET cue_text = 'a new cue', text = 'a new cue' WHERE id = $1`, [stale]);
  assert.deepEqual(await vectorIds(), [`lesson-${stale}`, `lesson-${current}`].sort());

  embedded = [];
  assert.deepEqual(await runEmbeddingBackfill(t.env, { embed: fakeEmbed }), { embedded: 2, failed: 0 });
  assert.deepEqual(embedded, ["g\nno vector yet", "a new cue"], "id order: the missing one, then the stale one");
  assert.deepEqual(await vectorIds(), [`lesson-${missing}`, `lesson-${stale}`, `lesson-${current}`].sort());
  assert.equal((await rows<{ content: string }>(`SELECT content FROM embeddings WHERE id = $1`, [`lesson-${stale}`]))[0].content, "a new cue");
  assert.ok(!(await vectorIds()).includes(`lesson-${retired}`));

  embedded = [];
  assert.deepEqual(await runEmbeddingBackfill(t.env, { embed: fakeEmbed }), { embedded: 0, failed: 0 });
  assert.deepEqual(embedded, [], "a current vector is left alone");
});

test("a lesson makes up its share of the cap and a failing embed is counted and retried next tick", async () => {
  console.log = () => {};
  const down = async () => { throw new Error("down"); };
  const a = (await keepLesson(t.env, self, { text: "a", source: "self" }, down)).id;
  const b = (await keepLesson(t.env, self, { text: "b", source: "self" }, down)).id;
  assert.deepEqual(await runEmbeddingBackfill(t.env, { embed: down }), { embedded: 0, failed: 2 });
  assert.deepEqual(await runEmbeddingBackfill(t.env, { embed: fakeEmbed, cap: 1 }), { embedded: 1, failed: 0 }, "the cap holds");
  assert.deepEqual(await vectorIds(), [`lesson-${a}`]);
  assert.deepEqual(await runEmbeddingBackfill(t.env, { embed: fakeEmbed, cap: 1 }), { embedded: 1, failed: 0 });
  assert.deepEqual(await vectorIds(), [`lesson-${a}`, `lesson-${b}`]);
});

test("a mind that moves to its own embedding model has its lesson vectors re-embedded in it, from the cue the vector holds", async () => {
  console.log = () => {};
  const id = await lessonOnTheQuery("an old lesson");
  const cue = (await rows<{ cue_text: string }>(`SELECT cue_text FROM lessons WHERE id = $1`, [id]))[0].cue_text;
  assert.equal((await rows<{ embedding_model: string }>(`SELECT embedding_model FROM embeddings WHERE id = $1`, [`lesson-${id}`]))[0].embedding_model, WORKERS_EMBEDDING_MODEL);

  const asked: string[] = [];
  const other: EmbeddingProvider = {
    model: OTHER_EMBEDDING_MODEL,
    embed: async (_env, texts) => { asked.push(...texts); return texts.map(() => tagForTests(vec(0), OTHER_EMBEDDING_MODEL)); },
  };
  restoreProviders = setEmbeddingProvidersForTests({ other });
  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('embedding_provider', '"other"'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
  resetEmbeddingProviderCacheForTests();

  assert.deepEqual(await runEmbeddingBackfill(t.env), { embedded: 1, failed: 0 });
  assert.deepEqual(asked, [cue], "re-embedded from the text its writer embedded");
  const [row] = await rows<{ embedding_model: string; source_type: string; content: string }>(`SELECT embedding_model, source_type, content FROM embeddings WHERE id = $1`, [`lesson-${id}`]);
  assert.deepEqual([row.embedding_model, row.source_type, row.content], [OTHER_EMBEDDING_MODEL, "lesson", cue]);
});
