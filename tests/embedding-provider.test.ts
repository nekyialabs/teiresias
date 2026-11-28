import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, mock, test } from "node:test";

import {
  DEFAULT_EMBEDDING_PROVIDER,
  EMBEDDING_PROVIDERS,
  chunkByBudget,
  embeddingModelOf,
  workersProvider,
  type EmbeddingProvider,
  type EmbeddingTask,
} from "../src/shared/embedding-providers";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import {
  embeddingProviderFor,
  getEmbedding,
  getQueryEmbedding,
  isEmbedFailure,
  searchHybrid,
  searchVectorsOrWords,
  setEmbedderForTests,
  setEmbeddingProvidersForTests,
} from "../src/shared/mind-helpers";
import { EMBEDDING_PROVIDER_CACHE_MS, readEmbeddingProviderName, resetEmbeddingProviderCacheForTests } from "../src/shared/mind-settings";
import type { Env } from "../src/types";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { OTHER_EMBEDDING_MODEL, OTHER_EMBEDDING_PROVIDER } from "./helpers/tag";
import { dbOf } from "../src/db";
import { vectorUpsert } from "../src/vectors";
import { failingDb } from "./helpers/spy-db";

const unit = (axis: number, length = 768): number[] => Array.from({ length }, (_, i) => (i === axis ? 1 : 0));

// --- the registry ---

test("the registry has the two Workers AI providers, EmbeddingGemma 2 the default; the other tests add a provider the way a user would", () => {
  assert.deepEqual(Object.keys(EMBEDDING_PROVIDERS), ["workers", "workers-gemma-2"]);
  assert.equal(DEFAULT_EMBEDDING_PROVIDER, "workers-gemma-2");
  assert.equal(EMBEDDING_PROVIDERS.workers, workersProvider);
  assert.equal(embeddingModelOf("workers-gemma-2"), "@cf/google/embeddinggemma-2");
  assert.equal(embeddingModelOf("workers"), WORKERS_EMBEDDING_MODEL);
  assert.throws(() => embeddingModelOf("gemini"), /no embedding provider named "gemini"/);
});

// --- which provider a mind has ---

let t: TestDb;
before(async () => { t = await startTestDb(); await allowExternalFlowsForTests(t); });
after(async () => { await t.stop(); });
// Each test starts as the live house's minds are: set to "workers" (the 300m model) in so many words. The default test deletes the row itself.
beforeEach(async () => {
  await t.db.exec(`INSERT INTO mind_settings (key, value) VALUES ('embedding_provider', '"workers"'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
  resetEmbeddingProviderCacheForTests();
});

// The provider is kept 60 s per mind, so a test that flips it forgets what was kept.
const setProvider = async (json: string) => {
  await t.db.query(
    `INSERT INTO mind_settings (key, value) VALUES ('embedding_provider', $1::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`, [json]);
  resetEmbeddingProviderCacheForTests();
};

/** The mind's env with its provider read made to fail (or counted), and everything else passed through. */
function flaky(fail: { error: unknown } | null = null) {
  const reads = { n: 0 };
  const env = {
    ...t.env,
    DB_OVERRIDE: {
      ...dbOf(t.env),
      one: async (sql: string, params?: readonly unknown[]) => {
        if (/AS kind, value #>> /.test(sql)) {
          reads.n++;
          if (fail?.error) throw fail.error;
        }
        return dbOf(t.env).one(sql, params);
      },
    },
  } as unknown as Env;
  return { env, reads };
}

test("missing settings default to Workers and configured providers must be exact JSON strings naming a registered provider", async () => {
  const restoreOther = setEmbeddingProvidersForTests({ [OTHER_EMBEDDING_PROVIDER]: recorder(OTHER_EMBEDDING_MODEL, 2).provider });
  try {
    await t.db.exec(`DELETE FROM mind_settings WHERE key = 'embedding_provider'`);
    resetEmbeddingProviderCacheForTests();
    assert.equal(await readEmbeddingProviderName(t.env), "workers-gemma-2", "no row: the default, EmbeddingGemma 2");
    assert.equal((await embeddingProviderFor(t.env)).model, "@cf/google/embeddinggemma-2", "a mind with no row embeds with gemma-2");
    await setProvider('"workers"');
    assert.equal(await readEmbeddingProviderName(t.env), "workers");
    await setProvider(`"${OTHER_EMBEDDING_PROVIDER}"`);
    assert.equal(await readEmbeddingProviderName(t.env), OTHER_EMBEDDING_PROVIDER);
    // "gemini" and "local" were providers once; an unknown name refuses, with the names that would work.
    for (const unreadable of ['"gemini"', '"local"', '"Workers"', "true", "null", '"workers "', '["workers"]', "{}", '"toString"', '"__proto__"']) {
      await setProvider(unreadable);
      await assert.rejects(readEmbeddingProviderName(t.env), /Invalid embedding_provider: .*one of "workers", "workers-gemma-2", "other"/, unreadable);
    }
    await setProvider('"workers"');
    assert.equal((await embeddingProviderFor(t.env)).model, WORKERS_EMBEDDING_MODEL);
    await setProvider(`"${OTHER_EMBEDDING_PROVIDER}"`);
    assert.equal((await embeddingProviderFor(t.env)).model, OTHER_EMBEDDING_MODEL);
  } finally {
    restoreOther();
  }
});

test("a failure to read is thrown, never read as a default", async () => {
  for (const error of [new Error("Connection terminated unexpectedly"), Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" }),
                       Object.assign(new Error("column does not exist"), { code: "42703" })]) {
    await assert.rejects(readEmbeddingProviderName(flaky({ error }).env), (e: unknown) => e === error);
  }
  const broken = { DB_OVERRIDE: failingDb(() => new Error("connection terminated")) } as unknown as Env;
  await assert.rejects(readEmbeddingProviderName(broken), /connection terminated/);
});

test("a mind hit by a database blip embeds nothing anywhere: every embed path fails as an embed failure, and no provider is reached", async () => {
  const workers = recorder(WORKERS_EMBEDDING_MODEL, 1);
  const other = recorder(OTHER_EMBEDDING_MODEL, 2);
  restore = setEmbeddingProvidersForTests({ workers: workers.provider, [OTHER_EMBEDDING_PROVIDER]: other.provider });
  await setProvider(`"${OTHER_EMBEDDING_PROVIDER}"`);
  const blip = flaky({ error: new Error("Connection terminated unexpectedly") });
  const isEmbedFailureOf = (e: unknown) => isEmbedFailure(e) && /Connection terminated/.test(String(e));
  await assert.rejects(getEmbedding(blip.env, "x"), isEmbedFailureOf);
  await assert.rejects(getQueryEmbedding(blip.env, "x"), isEmbedFailureOf);
  await assert.rejects(embeddingProviderFor(blip.env), /Connection terminated/);
  assert.deepEqual([workers.calls, other.calls], [[], []]);

  // A search degrades to words only, marked, as when the embedder is down; it does not search unfiltered.
  await t.db.exec(`DELETE FROM embeddings`);
  await vectorUpsert(dbOf(t.env), [{ id: "obs-1-1", values: unit(0), model: WORKERS_EMBEDDING_MODEL, metadata: { content: "rowan tree" } }]);
  const quiet = console.error;
  const logged: string[] = [];
  console.error = (...a: unknown[]) => { logged.push(a.join(" ")); };
  try {
    const found = await searchHybrid(blip.env, "rowan", 5);
    assert.equal(found.wordsOnly, true);
    assert.deepEqual(found.matches.map((m) => m.id), ["obs-1-1"]);
    const viaThreads = await searchVectorsOrWords(blip.env, "rowan", 5);
    assert.equal(viaThreads.wordsOnly, true);
  } finally {
    console.error = quiet;
  }
  assert.ok(logged.some((l) => /query embedding failed/.test(l)));
  assert.deepEqual([workers.calls, other.calls], [[], []]);
});

test("the provider is read once per mind per minute: not on a query-cache hit, not again until it has expired, and a failed read is not kept", async () => {
  const workers = recorder(WORKERS_EMBEDDING_MODEL, 1);
  restore = setEmbeddingProvidersForTests({ workers: workers.provider, [OTHER_EMBEDDING_PROVIDER]: recorder(OTHER_EMBEDDING_MODEL, 2).provider });
  const counted = flaky();
  await getQueryEmbedding(counted.env, "same question");
  assert.equal(counted.reads.n, 1);
  await getQueryEmbedding(counted.env, "same question");
  await getEmbedding(counted.env, "a document");
  assert.equal(counted.reads.n, 1, "a cache hit and a document read the kept name");
  assert.equal(workers.calls.length, 2, "the second identical query was served from the query cache");

  // A flip is seen when the minute is up.
  const realNow = Date.now(); // the kept name was stamped at or before this
  const clock = mock.method(Date, "now", () => realNow + EMBEDDING_PROVIDER_CACHE_MS - 1000);
  try {
    await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('embedding_provider', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [`"${OTHER_EMBEDDING_PROVIDER}"`]);
    assert.equal((await embeddingProviderFor(counted.env)).model, WORKERS_EMBEDDING_MODEL, "still the kept one inside the minute");
    clock.mock.mockImplementation(() => realNow + EMBEDDING_PROVIDER_CACHE_MS + 1000);
    assert.equal((await embeddingProviderFor(counted.env)).model, OTHER_EMBEDDING_MODEL);
    assert.equal(counted.reads.n, 2);
  } finally {
    clock.mock.restore();
  }

  // A failure is not kept: the next call asks again.
  resetEmbeddingProviderCacheForTests();
  const blip = flaky({ error: new Error("Connection terminated unexpectedly") });
  await assert.rejects(embeddingProviderFor(blip.env));
  await assert.rejects(embeddingProviderFor(blip.env));
  assert.equal(blip.reads.n, 2);
  // An env with no connection string is keyed on nothing, so nothing is kept for it.
  const bare = { DB_OVERRIDE: dbOf(t.env) } as unknown as Env;
  await embeddingProviderFor(bare);
  await setProvider('"workers"');
  assert.equal((await embeddingProviderFor(bare)).model, WORKERS_EMBEDDING_MODEL);
});

// --- the seam: task, model, cache ---

interface Call { texts: string[]; task: EmbeddingTask }
function recorder(model: string, axis: number): { provider: EmbeddingProvider; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    provider: { model, embed: async (_env, texts, task) => { calls.push({ texts, task }); return texts.map(() => unit(axis)); } },
  };
}

let restore: () => void = () => {};
afterEach(() => restore());

test("getEmbedding asks for a document and getQueryEmbedding for a query, from the mind's own provider", async () => {
  const workers = recorder(WORKERS_EMBEDDING_MODEL, 1);
  const other = recorder(OTHER_EMBEDDING_MODEL, 2);
  restore = setEmbeddingProvidersForTests({ workers: workers.provider, [OTHER_EMBEDDING_PROVIDER]: other.provider });

  assert.deepEqual(await getEmbedding(t.env, "a memory"), unit(1));
  assert.deepEqual(await getQueryEmbedding(t.env, "a question"), unit(1));
  assert.deepEqual(workers.calls, [{ texts: ["a memory"], task: "document" }, { texts: ["a question"], task: "query" }]);
  assert.deepEqual(other.calls, [], "a Workers mind never reaches the other provider");

  await setProvider(`"${OTHER_EMBEDDING_PROVIDER}"`);
  assert.deepEqual(await getEmbedding(t.env, "a memory"), unit(2));
  assert.deepEqual(await getQueryEmbedding(t.env, "a question"), unit(2), "the cached Workers vector is not served to a mind on the other provider");
  assert.deepEqual(other.calls, [{ texts: ["a memory"], task: "document" }, { texts: ["a question"], task: "query" }]);
  assert.equal(workers.calls.length, 2);

  // And each space keeps its own cache entry for the same text.
  await getQueryEmbedding(t.env, "a question");
  assert.equal(other.calls.length, 2, "the other query is cached");
  await setProvider('"workers"');
  assert.deepEqual(await getQueryEmbedding(t.env, "a question"), unit(1));
  assert.equal(workers.calls.length, 2, "back on Workers, its own cached vector");
});

test("setEmbedderForTests wraps the Workers provider: one fake(env, text) per text, whatever the task", async () => {
  const seen: string[] = [];
  restore = setEmbedderForTests(async (_env, text) => { seen.push(text); return unit(7); });
  assert.deepEqual(await getEmbedding(t.env, "one"), unit(7));
  assert.deepEqual(await getQueryEmbedding(t.env, "two"), unit(7));
  assert.deepEqual(seen, ["one", "two"]);
  assert.equal((await embeddingProviderFor(t.env)).model, WORKERS_EMBEDDING_MODEL);
});

test("an embedder failure is marked an embed failure, from either provider", async () => {
  const failing = (model: string): EmbeddingProvider => ({ model, embed: async () => { throw new Error("down"); } });
  restore = setEmbeddingProvidersForTests({ workers: failing(WORKERS_EMBEDDING_MODEL), [OTHER_EMBEDDING_PROVIDER]: failing(OTHER_EMBEDDING_MODEL) });
  for (const json of ['"workers"', `"${OTHER_EMBEDDING_PROVIDER}"`]) {
    await setProvider(json);
    for (const embed of [getEmbedding, getQueryEmbedding]) {
      await assert.rejects(embed(t.env, "x"), (e: unknown) => isEmbedFailure(e) && /down/.test(String(e)));
    }
  }
});

test("external_embedding off: nothing is sent to the embedder", async () => {
  const workers = recorder(WORKERS_EMBEDDING_MODEL, 1);
  restore = setEmbeddingProvidersForTests({ workers: workers.provider });
  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('external_embedding', 'false'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
  try {
    await assert.rejects(getEmbedding(t.env, "x"), (e: unknown) => isEmbedFailure(e));
    assert.deepEqual(workers.calls, []);
  } finally {
    await allowExternalFlowsForTests(t, "external_embedding");
  }
});

test("batches go by a character budget too: long texts make smaller batches, an over-budget text goes alone", () => {
  assert.deepEqual(chunkByBudget(["a", "b", "c"], 2, 100).map((b) => b.length), [2, 1]);
  const long = "x".repeat(5000);
  assert.deepEqual(chunkByBudget(Array(10).fill(long), 64, 24000).map((b) => b.length), [4, 4, 2]);
  assert.deepEqual(chunkByBudget(Array(10).fill(long), 64, 12000).map((b) => b.length), [2, 2, 2, 2, 2]);
  assert.deepEqual(chunkByBudget(["y".repeat(30000), "z"], 64, 24000).map((b) => b.length), [1, 1]);
  assert.deepEqual(chunkByBudget([], 64, 24000), []);
});
