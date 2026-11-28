/**
 * Integration of the embedding and the search behaviours together (faber/emb-int): a
 * "workers" mind (Workers AI EmbeddingGemma, its own vector space) asking
 * "who is Grain to me" (entity named and record first both apply):
 * Grain's observations are ranked low by the fake vectors and a dream is
 * ranked high. mind_search must put Grain's observations in the top three and
 * demote the dream (it is in the daemon's reading, below the memories, with a
 * lower score, and out of Closest), and the entity pull must read only rows
 * stamped with the workers model (the generic model filter).
 */

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { handleMindSearch } from "../src/tools/mind/search";
import { resetEntityNamesForTests } from "../src/tools/mind/search-entity";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import { OTHER_EMBEDDING_MODEL } from "./helpers/tag";
import { setEmbedderForTests, setEmbeddingProvidersForTests } from "../src/shared/mind-helpers";
import { resetEmbeddingProviderCacheForTests } from "../src/shared/mind-settings";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { holdBaselineBarsForTests } from "./helpers/bars";
import { SEARCH_CLOSEST_HEADER } from "../src/voice/memory";
import { dbOf } from "../src/db";
import { vectorUpsert } from "../src/vectors";

// These fixtures craft their cosines against the baseline bars, not the Workers bars.
holdBaselineBarsForTests();

// Unit vector along axis 0, tipped towards axis 1 by `tilt`; the query sits on axis 0.
const vec = (tilt: number) => {
  const v = Array.from({ length: 768 }, () => 0);
  v[0] = 1;
  v[1] = tilt;
  const m = Math.hypot(1, tilt);
  return v.map((x) => x / m);
};

let t: TestDb;
let restoreEmbedder: () => void;
let restoreWorkers: (() => void) | undefined;

before(async () => {
  t = await startTestDb({ MIND_API_KEY: "test-key" });
  await allowExternalFlowsForTests(t);
  restoreEmbedder = setEmbedderForTests(async () => vec(0));
});
after(async () => {
  restoreEmbedder();
  await t.stop();
});
beforeEach(async () => {
  await t.db.exec(`
    TRUNCATE observations, journals, entities, entity_aliases, mind_self, events, event_participants, identity, threads, embeddings, dreams,
             subconscious, citations, memory_links
    RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key IN ('embedding_provider', 'ageing');
  `);
  resetEntityNamesForTests();
  resetEmbeddingProviderCacheForTests();
  // A workers mind: its provider answers the query on axis 0, and its rows are stamped with the Workers model.
  restoreWorkers = setEmbeddingProvidersForTests({ workers: { model: WORKERS_EMBEDDING_MODEL, embed: async (_env, texts) => texts.map(() => vec(0)) } });
  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('embedding_provider', '"workers"'::jsonb)
                    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`);
  resetEmbeddingProviderCacheForTests();
});
afterEach(() => {
  restoreWorkers?.();
  restoreWorkers = undefined;
});

async function one<T>(sql: string, params: unknown[] = []): Promise<T> {
  return (await t.db.query<T>(sql, params)).rows[0];
}

async function entity(name: string): Promise<number> {
  return (await one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, 'person') RETURNING id`, [name])).id;
}

async function observation(entityId: number, entityName: string, content: string, tilt: number, model = WORKERS_EMBEDDING_MODEL) {
  const id = (await one<{ id: number }>(
    `INSERT INTO observations (entity_id, content, weight, added_at) VALUES ($1, $2, 'medium', NOW()) RETURNING id`, [entityId, content])).id;
  await vectorUpsert(dbOf(t.env), [{ id: `obs-${entityId}-${id}`, values: vec(tilt), model, metadata: { source: "observation", entity: entityName, content } }]);
  return id;
}

async function dream(content: string, tilt: number) {
  const id = (await one<{ id: number }>(`INSERT INTO dreams (dream_date, content, created_at) VALUES ('2026-10-10', $1, NOW()) RETURNING id`, [content])).id;
  await vectorUpsert(dbOf(t.env), [{ id: `dream-${id}`, values: vec(tilt), model: WORKERS_EMBEDDING_MODEL, metadata: { source: "dream", content, dream_date: "2026-10-10", recurring: "no" } }]);
  return id;
}

/**
 * Seven topic observations (filed under Notes) and a dream, all near the
 * query (cosine 99.9% .. 96.2%); three observations under Grain, far off
 * (87.6% .. 85.7%); and two more under Grain stamped with other models (an older embedder,
 * another one), the nearest to the query of Grain's: the pull must not read them.
 */
async function seedWorld() {
  const notes = await entity("Notes");
  const grain = await entity("Grain");
  for (const [i, tilt] of [0.12, 0.15, 0.18, 0.2, 0.22, 0.25, 0.28].entries()) await observation(notes, "Notes", `TOPIC-${i + 1} what relations are`, tilt);
  await dream("DREAM-1 a gateway made of water", 0.05);
  for (const [i, tilt] of [0.55, 0.58, 0.6].entries()) await observation(grain, "Grain", `MARKER-G${i + 1} sat with me`, tilt);
  await observation(grain, "Grain", "MARKER-GOLDER a row from the wrong space", 0.3, "some-older-embedder");
  await observation(grain, "Grain", "MARKER-GOTHER a row from the wrong space", 0.31, OTHER_EMBEDDING_MODEL);
}

/** The markers in the order the Memories section shows them. */
function shownOrder(text: string): string[] {
  const at = text.indexOf("**Memories:**");
  const section = at < 0 ? "" : text.slice(at);
  return [...section.matchAll(/(MARKER-G[A-Z0-9]+|TOPIC-\d|DREAM-\d)/g)].map((m) => m[1]).filter((m, i, all) => all.indexOf(m) === i);
}

/** Access tracking is fire-and-forget; let it land and undo it, so two calls meet one state. */
async function search(params: Record<string, unknown>): Promise<string> {
  await new Promise((r) => setTimeout(r, 60));
  const out = await handleMindSearch(t.env, params);
  await new Promise((r) => setTimeout(r, 60));
  await t.db.exec(`UPDATE observations SET access_count = 0, last_accessed_at = NULL`);
  return out;
}

const closestOf = (out: string): string => {
  const header = `**${SEARCH_CLOSEST_HEADER}:**`;
  const i = out.indexOf(header);
  return i < 0 ? "" : out.slice(i, out.indexOf("\n\n", i) + 2);
};

test(`a workers mind asking "who is Grain to me": Grain's memories in the top 3, the dream demoted, the pull in the Workers space only`, async () => {
  await seedWorld();
  const ask = { query: "who is Grain to me", n_results: 5 };

  // The pull brings Grain's workers-stamped rows in and the boost lifts them; the dream is demoted
  // (a lower score, still after the memories), and out of Closest.
  const text = await search(ask);
  const order = shownOrder(text);
  assert.deepEqual(order.slice(0, 3), ["MARKER-G1", "MARKER-G2", "MARKER-G3"], `${order}`);
  const dreamAt = order.indexOf("DREAM-1");
  assert.ok(dreamAt === -1 || dreamAt > order.indexOf("TOPIC-1"), `the dream is below the lived topic memories: ${order}`);
  assert.ok(dreamAt === -1 || dreamAt > 3, `and out of the top 3: ${order}`);
  const closest = closestOf(text);
  assert.ok(closest && !/gateway made of water/.test(closest), `Closest keeps the derived row out: ${closest}`);

  // The pull read only rows stamped with the Workers model: not the older one, not the other, though they sit nearer the query.
  assert.ok(!order.includes("MARKER-GOLDER") && !order.includes("MARKER-GOTHER"), `${order}`);
  const everything = await search({ ...ask, n_results: 20 });
  assert.ok(!everything.includes("MARKER-GOLDER") && !everything.includes("MARKER-GOTHER"), "not even with room for every row");
});
