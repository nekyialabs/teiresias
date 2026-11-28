import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { buildLexicalSql, buildQuerySql, vectorLexical, vectorUpsert } from "../src/vectors";
import { GEMMA2_EMBEDDING_MODEL, WORKERS_EMBEDDING_MODEL, modelOfVector, tagVector, vectorModel } from "../src/shared/embedding-models";
import {
  getEmbedding,
  getQueryEmbedding,
  queryVectors,
  searchHybrid,
  searchVectors,
  setEmbeddingProvidersForTests,
  type EmbeddingProvider,
} from "../src/shared/mind-helpers";
import { resetEmbeddingProviderCacheForTests } from "../src/shared/mind-settings";
import { embedThreadRow } from "../src/shared/carried-vectors";
import type { Env } from "../src/types";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { OTHER_EMBEDDING_MODEL, OTHER_EMBEDDING_PROVIDER } from "./helpers/tag";
import { dbOf } from "../src/db";
import { tapConnections } from "./helpers/spy-db";

const unit = (axis: number): number[] => Array.from({ length: 768 }, (_, i) => (i === axis ? 1 : 0));
const lit = (v: number[]) => `[${v.join(",")}]`;

let t: TestDb;
before(async () => { t = await startTestDb(); await allowExternalFlowsForTests(t); });
after(async () => { await t.stop(); });

const setProvider = async (json: string | null) => {
  if (json === null) await t.db.query(`DELETE FROM mind_settings WHERE key = 'embedding_provider'`);
  else {
    await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('embedding_provider', $1::jsonb)
                      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`, [json]);
  }
  resetEmbeddingProviderCacheForTests();
};
const models = async () => Object.fromEntries((await t.db.query<{ id: string; embedding_model: string | null }>(
  `SELECT id, embedding_model FROM embeddings ORDER BY id`)).rows.map((r) => [r.id, r.embedding_model]));

function fixed(model: string, answer: number[]): EmbeddingProvider {
  return { model, embed: async (_env, texts) => texts.map(() => [...answer]) };
}

let restore: () => void = () => {};
beforeEach(async () => { await t.db.exec(`DELETE FROM embeddings`); await setProvider(null); });
afterEach(() => restore());

// --- the stamp: the model that made the vector, carried with it ---

test("an upsert stamps the model its item names, and a re-upsert restamps", async () => {
  await vectorUpsert(dbOf(t.env), [
    { id: "obs-1-1", values: unit(0), model: WORKERS_EMBEDDING_MODEL, metadata: { content: "a" } },
    { id: "obs-1-2", values: unit(1), model: OTHER_EMBEDDING_MODEL, metadata: { content: "b" } },
  ]);
  assert.deepEqual(await models(), { "obs-1-1": WORKERS_EMBEDDING_MODEL, "obs-1-2": OTHER_EMBEDDING_MODEL });
  await vectorUpsert(dbOf(t.env), [{ id: "obs-1-1", values: unit(4), model: OTHER_EMBEDDING_MODEL, metadata: { content: "a again" } }]);
  assert.equal((await models())["obs-1-1"], OTHER_EMBEDDING_MODEL);
});

test("a vector carries the model of the provider that made it, whatever the setting is by the time it is stored", async () => {
  restore = setEmbeddingProvidersForTests({ workers: fixed(WORKERS_EMBEDDING_MODEL, unit(1)), [OTHER_EMBEDDING_PROVIDER]: fixed(OTHER_EMBEDDING_MODEL, unit(2)) });
  const fromWorkers = await getEmbedding(t.env, "made before the flip");
  const query = await getQueryEmbedding(t.env, "a question");
  assert.equal(vectorModel(fromWorkers), WORKERS_EMBEDDING_MODEL);
  assert.equal(vectorModel(query), WORKERS_EMBEDDING_MODEL);

  await setProvider(`"${OTHER_EMBEDDING_PROVIDER}"`);
  const fromOther = await getEmbedding(t.env, "made after the flip");
  assert.equal(vectorModel(fromOther), OTHER_EMBEDDING_MODEL);
  assert.equal(vectorModel(await getQueryEmbedding(t.env, "a question")), OTHER_EMBEDDING_MODEL);

  // Stored after the flip, the Workers vector is still stamped Workers', and the other one the other's.
  await vectorUpsert(dbOf(t.env), [
    { id: "obs-1-1", values: fromWorkers, model: modelOfVector(fromWorkers), metadata: { content: "a" } },
    { id: "obs-1-2", values: fromOther, model: modelOfVector(fromOther), metadata: { content: "b" } },
  ]);
  assert.deepEqual(await models(), { "obs-1-1": WORKERS_EMBEDDING_MODEL, "obs-1-2": OTHER_EMBEDDING_MODEL });

  // A writer's own path (a thread, through the helper the daemon uses) does the same.
  await t.db.query(`INSERT INTO threads (id, thread_type, content, status) VALUES ('thread-1', 'intention', 'finish the garden', 'active')`);
  await embedThreadRow(t.env, { id: "thread-1", thread_type: "intention", content: "finish the garden", context: null, priority: "medium" });
  assert.equal((await models())["thread-thread-1"], OTHER_EMBEDDING_MODEL);

  await setProvider(null);

  // Fails closed: an untagged vector, or a copy of a tagged one, has no model to stamp.
  assert.equal(vectorModel(unit(0)), undefined);
  assert.throws(() => modelOfVector(unit(0)), /vector has no model: it was copied after the provider made it/);
  assert.throws(() => modelOfVector([...fromOther]), /no model/);
  assert.throws(() => modelOfVector(fromOther.slice()), /no model/);
  assert.equal(modelOfVector(fromOther), OTHER_EMBEDDING_MODEL);
  assert.equal(modelOfVector(tagVector([...fromOther], "x")), "x");
});

// --- search never mixes spaces ---

async function seedMixed() {
  // Four rows at the query's own point, in four states of stamp. Only one is the same space as the other provider.
  for (const [id, model] of [["obs-1-1", WORKERS_EMBEDDING_MODEL], ["obs-1-2", null], ["obs-1-3", OTHER_EMBEDDING_MODEL], ["obs-1-4", "some-other-model"]] as const) {
    await t.db.query(
      `INSERT INTO embeddings (id, source_type, source_id, embedding, content, metadata, embedding_model)
       VALUES ($1, 'observation', $2, $3, 'rowan tree', '{}', $4)`, [id, Number(id.split("-")[2]), lit(unit(0)), model]);
  }
}

test("a mind's vector search compares only rows stamped with its own model; an unstamped row is of no space", async () => {
  await seedMixed();
  restore = setEmbeddingProvidersForTests({ workers: fixed(WORKERS_EMBEDDING_MODEL, unit(0)), [OTHER_EMBEDDING_PROVIDER]: fixed(OTHER_EMBEDDING_MODEL, unit(0)) });
  const ids = async (search: typeof searchVectors) => (await search(t.env, "rowan", 10)).matches.map((m) => m.id).sort();

  assert.deepEqual(await ids(searchVectors), ["obs-1-1"], "Workers: its own stamped rows only, not the unstamped one");
  await setProvider(`"${OTHER_EMBEDDING_PROVIDER}"`);
  assert.deepEqual(await ids(searchVectors), ["obs-1-3"], "the other provider: its own space only");
  assert.deepEqual(await ids(searchHybrid), ["obs-1-1", "obs-1-2", "obs-1-3", "obs-1-4"], "hybrid: the words still find every row");
  // Direct callers (sit, archive, contradiction check) go through the same filter.
  const direct = await queryVectors(t.env, unit(0), { topK: 10, returnMetadata: "all", filter: { sourceTypes: ["observation"] } });
  assert.deepEqual(direct.matches.map((m) => m.id), ["obs-1-3"]);
  await setProvider(null);
  assert.equal((await queryVectors(t.env, unit(0), { topK: 10 })).matches.length, 1);
});

test("hybrid search keeps every word match, but gives a similarity only to rows of its own space", async () => {
  await seedMixed();
  const out = await vectorLexical(dbOf(t.env), "rowan", { topK: 10, embedding: unit(0), embeddingModel: OTHER_EMBEDDING_MODEL });
  const similarity = Object.fromEntries(out.matches.map((m) => [m.id, m.similarity]));
  assert.deepEqual(Object.keys(similarity).sort(), ["obs-1-1", "obs-1-2", "obs-1-3", "obs-1-4"], "words still find everything");
  assert.ok(Math.abs(similarity["obs-1-3"]! - 1) < 1e-6);
  for (const other of ["obs-1-1", "obs-1-2", "obs-1-4"]) assert.equal(similarity[other], undefined, other);
  // No model asked for: every row's, as before.
  const all = await vectorLexical(dbOf(t.env), "rowan", { topK: 10, embedding: unit(0) });
  assert.ok(all.matches.every((m) => Math.abs(m.similarity! - 1) < 1e-6));
});

test("a search's SQL is exactly what it was; only a model filter adds to it", () => {
  const vec = unit(0);
  // The statement as it was before 0055, whitespace and all.
  const OLD = (join: string, where: string) => `SELECT e.id, e.metadata,
                  1 - (e.embedding <=> $1) as score
           FROM embeddings e
           ${join}
           ${where}
           ORDER BY e.embedding <=> $1
           LIMIT $2`;
  const plain = buildQuerySql(vec, { topK: 7, returnMetadata: "all" });
  assert.equal(plain.sql, OLD("", ""));
  assert.deepEqual(plain.params, [lit(vec), 7]);
  assert.equal(plain.filtered, false);

  const filtered = buildQuerySql(vec, { topK: 7, filter: { sourceTypes: ["observation"], excludeSourceTypes: ["dream"] } });
  assert.equal(filtered.sql, OLD("", "WHERE e.source_type = ANY($3) AND e.source_type <> ALL($4)"));
  assert.deepEqual(filtered.params, [lit(vec), 7, ["observation"], ["dream"]]);

  const other = buildQuerySql(vec, { topK: 7, filter: { sourceTypes: ["observation"] }, embeddingModel: OTHER_EMBEDDING_MODEL });
  assert.equal(other.sql, OLD("", "WHERE e.source_type = ANY($3) AND e.embedding_model = $4"));
  assert.deepEqual(other.params, [lit(vec), 7, ["observation"], OTHER_EMBEDDING_MODEL]);
  assert.equal(other.filtered, true, "a model filter is a filtered query (ef_search)");
  assert.equal(buildQuerySql(vec, { topK: 7, embeddingModel: OTHER_EMBEDDING_MODEL }).sql, OLD("", "WHERE e.embedding_model = $3"));

  // The lexical statement without a model is the one it was; with one, only the similarity column differs.
  const lexical = buildLexicalSql("rowan", { topK: 5, embedding: vec });
  assert.match(lexical.sql, /, 1 - \(e\.embedding <=> \$3\) as similarity\n/);
  assert.doesNotMatch(lexical.sql, /embedding_model/);
  assert.doesNotMatch(buildLexicalSql("rowan", { topK: 5 }).sql, /embedding_model/);
  assert.match(buildLexicalSql("rowan", { topK: 5, embedding: vec, embeddingModel: OTHER_EMBEDDING_MODEL }).sql,
    /CASE WHEN e\.embedding_model = \$4 THEN 1 - \(e\.embedding <=> \$3\) END as similarity/);
});

test("queryVectors adds the model filter for every provider, and leaves stored images out, without mutating options", async () => {
  // The options reach the search as its statement: the nearest-neighbour SELECT and the values bound to it.
  const seen: unknown[][] = [];
  const spy = { ...t.env, DB_OVERRIDE: tapConnections(dbOf(t.env), (sql, params) => { if (/FROM embeddings e\b/.test(sql) && /<=>/.test(sql)) seen.push([...(params ?? [])]); }) } as unknown as Env;
  const options = { topK: 3, returnMetadata: "all", filter: { sourceTypes: ["observation"] } };
  const sent = { ...options, filter: { sourceTypes: ["observation"], excludeSourceTypes: ["image"] } };
  await setProvider('"workers"');
  await queryVectors(spy, unit(0), options);
  assert.deepEqual(seen[0], buildQuerySql(unit(0), { ...sent, embeddingModel: WORKERS_EMBEDDING_MODEL }).params);
  await setProvider(null);
  await queryVectors(spy, unit(0), options);
  assert.deepEqual(seen[1], buildQuerySql(unit(0), { ...sent, embeddingModel: GEMMA2_EMBEDDING_MODEL }).params, "no row: the default's space");
  seen.splice(1, 1);
  restore = setEmbeddingProvidersForTests({ [OTHER_EMBEDDING_PROVIDER]: fixed(OTHER_EMBEDDING_MODEL, unit(0)) });
  await setProvider(`"${OTHER_EMBEDDING_PROVIDER}"`);
  await queryVectors(spy, unit(0), options);
  assert.deepEqual(seen[1], buildQuerySql(unit(0), { ...sent, embeddingModel: OTHER_EMBEDDING_MODEL }).params);
  assert.deepEqual(Object.keys(options), ["topK", "returnMetadata", "filter"], "the caller's options are not mutated");
  assert.deepEqual(options.filter, { sourceTypes: ["observation"] }, "nor is the caller's filter");
});

