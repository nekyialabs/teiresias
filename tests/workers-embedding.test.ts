// The embedding provider the Mind ships with: Cloudflare Workers AI's
// EmbeddingGemma (@cf/google/embeddinggemma-300m, mind_settings
// embedding_provider "workers"), through the env.WORKERS_AI binding. Nothing here
// reaches Cloudflare: env.WORKERS_AI is a fake.
//
// The provider itself (prompts, batching, normalising, tagging, failures), the
// setting that selects it, the search space filter, the thresholds, and the
// re-embed / backfill of a workers mind. The leaves line is below, last.

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, mock, test } from "node:test";

import { runEmbeddingBackfill } from "../src/daemon/embedding-backfill";
import { handleMindHealth } from "../src/tools/mind/health";
import {
  WORKERS_EMBED_BATCH_TIMEOUT_MS,
  WORKERS_EMBED_MAX_BATCH,
  WORKERS_EMBED_MAX_BATCH_CHARS,
  WORKERS_EMBED_MAX_TEXT_CHARS,
  WORKERS_EMBED_TIMEOUT_MS,
  checkWorkersAnswer,
  resetEmbedBreakerForTests,
  resetWorkersTruncationLogForTests,
  workersEmbedDeadlineMs,
  workersPrompt,
  workersProvider,
  embeddingModelOf,
  type EmbeddingProvider,
} from "../src/shared/embedding-providers";
import {
  EMBEDDING_DIMENSIONS,
  WORKERS_EMBEDDING_MODEL,
  modelOfVector,
  vectorModel,
} from "../src/shared/embedding-models";
import {
  embeddingProviderFor,
  getEmbedding,
  getQueryEmbedding,
  isEmbedFailure,
  queryVectors,
  searchVectors,
  setEmbeddingProvidersForTests,
} from "../src/shared/mind-helpers";
import { readEmbeddingProviderName, resetEmbeddingProviderCacheForTests } from "../src/shared/mind-settings";
import {
  BASELINE_THRESHOLDS,
  WORKERS_THRESHOLDS,
  setWorkersThresholdsForTests,
  thresholdsFor,
  thresholdsForModel,
  thresholdsForResult,
  thresholdsForVector,
} from "../src/shared/thresholds";
import { countForeign } from "../src/daemon/reembed";
import { ReembedRefused, formatMindReembed, reembedMind } from "../scripts/maintenance/lib/reembed-mind";
import { whatLeavesLines, Leaves, ReportedEmbeddingProvider } from "../src/shared/leaves";
import type { Db } from "../src/shared/rebuild-text";
import type { Env } from "../src/types";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { OTHER_EMBEDDING_MODEL, OTHER_EMBEDDING_PROVIDER } from "./helpers/tag";
import {
  EMBEDDING_GOES_GEMMA2, EMBEDDING_GOES_UNREADABLE, EMBEDDING_GOES_WORKERS, embeddingGoesCustom, EXTERNAL_FLOWS,
} from "../src/voice/common";
import { dbOf } from "../src/db";
import { buildQuerySql, vectorUpsert } from "../src/vectors";
import { tapConnections, failWhen } from "./helpers/spy-db";

const unit = (axis: number): number[] => Array.from({ length: EMBEDDING_DIMENSIONS }, (_, i) => (i === axis ? 1 : 0));
const lit = (v: number[]) => `[${v.join(",")}]`;
const norm = (v: readonly number[]) => Math.sqrt(v.reduce((n, x) => n + x * x, 0));

/**
 * A fake env.WORKERS_AI: records each run(model, input), answers {shape, data} with one
 * vector per text. `vectorOf` decides the vector from the prompted text; the
 * default is a unit vector on the axis of the number after "t" in the text.
 */
function fakeAi(vectorOf: (text: string) => number[] = (text) => unit(Number(/t(\d+)/.exec(text)?.[1] ?? 0))) {
  const calls: Array<{ model: string; text: string[] }> = [];
  const AI = {
    run: async (model: string, input: Record<string, unknown>) => {
      const text = input.text as string[];
      calls.push({ model, text });
      return { shape: [text.length, EMBEDDING_DIMENSIONS], data: text.map(vectorOf) };
    },
  };
  return { calls, env: { WORKERS_AI: AI } as unknown as Env };
}

// --- the provider ---

test("the Workers provider: the model id, and each text sent with EmbeddingGemma's task prompt", async () => {
  assert.equal(WORKERS_EMBEDDING_MODEL, "@cf/google/embeddinggemma-300m");
  assert.equal(workersProvider.model, WORKERS_EMBEDDING_MODEL);
  assert.equal(embeddingModelOf("workers"), WORKERS_EMBEDDING_MODEL);

  assert.equal(workersPrompt("the rowan", "query"), "task: search result | query: the rowan");
  assert.equal(workersPrompt("the rowan", "document"), "title: none | text: the rowan");

  const { calls, env } = fakeAi();
  const asDoc = await workersProvider.embed(env, ["t1 a", "t2 b"], "document");
  const asQuery = await workersProvider.embed(env, ["t3 c"], "query");
  assert.deepEqual(calls, [
    { model: WORKERS_EMBEDDING_MODEL, text: ["title: none | text: t1 a", "title: none | text: t2 b"] },
    { model: WORKERS_EMBEDDING_MODEL, text: ["task: search result | query: t3 c"] },
  ]);
  assert.deepEqual([asDoc.length, asQuery.length], [2, 1]);
  assert.deepEqual(await workersProvider.embed(env, [], "document"), [], "nothing to embed, nothing asked");
  assert.equal(calls.length, 2);
});

test("the Workers provider batches by count (50) and by characters (24,000 on the prompted text), in order, none lost", async () => {
  assert.equal(WORKERS_EMBED_MAX_BATCH, 50);
  assert.equal(WORKERS_EMBED_MAX_BATCH_CHARS, 24000);

  // 120 short texts: 50, 50, 20.
  const a = fakeAi();
  const many = Array.from({ length: 120 }, (_, i) => `t${i}`);
  const vectors = await workersProvider.embed(a.env, many, "document");
  assert.deepEqual(a.calls.map((c) => c.text.length), [50, 50, 20]);
  assert.deepEqual(a.calls.flatMap((c) => c.text), many.map((m) => workersPrompt(m, "document")), "in order");
  // Each vector is the one for its own text: the axis is the text's number.
  vectors.forEach((v, i) => assert.equal(v.indexOf(1), i, `vector ${i}`));

  // Long texts: 5,000 characters each (plus the prompt), so four to a call by characters.
  const b = fakeAi();
  const long = (n: number) => `t${n} ` + "x".repeat(4990);
  const texts = Array.from({ length: 9 }, (_, i) => long(i));
  const out = await workersProvider.embed(b.env, texts, "document");
  assert.deepEqual(b.calls.map((c) => c.text.length), [4, 4, 1]);
  assert.deepEqual(out.map((v) => v.indexOf(1)), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  for (const call of b.calls) {
    const chars = call.text.reduce((n, x) => n + x.length, 0);
    assert.ok(chars <= WORKERS_EMBED_MAX_BATCH_CHARS, `${call.text.length} texts, ${chars} chars`);
  }
});

test("the Workers provider cuts each text to 8,000 characters (prompt kept), logs once per process with lengths only, and a cut never splits a surrogate pair", async () => {
  assert.equal(WORKERS_EMBED_MAX_TEXT_CHARS, 8000);
  resetWorkersTruncationLogForTests();
  const logged: string[] = [];
  const log = console.log;
  console.log = (...a: unknown[]) => { logged.push(a.join(" ")); };
  try {
    const { calls, env } = fakeAi();
    const huge = "t0 the private words " + "z".repeat(100000);
    const out = await workersProvider.embed(env, [huge, "t1 short", "t2 " + "y".repeat(9000)], "document");
    assert.equal(out.length, 3);
    const sent = calls.flatMap((c) => c.text);
    assert.deepEqual(sent.map((x) => x.length), [8000, "title: none | text: t1 short".length, 8000]);
    assert.ok(sent[0].startsWith("title: none | text: t0 the private words zzz"), "the prompt and the start survive");
    // A query is cut the same way, its prompt kept.
    const q = await workersProvider.embed(env, ["t0 " + "q".repeat(50000)], "query");
    assert.equal(q.length, 1);
    assert.equal(calls.at(-1)!.text[0].length, 8000);
    assert.ok(calls.at(-1)!.text[0].startsWith("task: search result | query: t0 q"));
    // Once per process, and only lengths in it.
    assert.equal(logged.length, 1, logged.join("\n"));
    assert.match(logged[0], /text of 100041 characters cut to 8000/);
    assert.ok(!logged[0].includes("private"), "no text in the log");

    // The cut falls between the two halves of an emoji: the half is dropped, not sent.
    const prefix = "title: none | text: ".length;
    const split = "a".repeat(8000 - prefix - 1) + "\u{1F33F}tail";
    const cutCalls = fakeAi();
    await workersProvider.embed(cutCalls.env, [split], "document");
    const sentSplit = cutCalls.calls[0].text[0];
    assert.equal(sentSplit.length, 7999);
    const last = sentSplit.charCodeAt(sentSplit.length - 1);
    assert.ok(!(last >= 0xd800 && last <= 0xdbff), "no dangling high surrogate");
  } finally {
    console.log = log;
  }
});

test("the Workers provider returns unit vectors whatever the model sent, tagged with the Workers model after normalising", async () => {
  // Scaled up, scaled down, and already unit.
  const scales = [3, 0.25, 1];
  const { env } = fakeAi((text) => unit(Number(/t(\d+)/.exec(text)![1])).map((x) => x * scales[Number(/t(\d+)/.exec(text)![1])]));
  const out = await workersProvider.embed(env, ["t0", "t1", "t2"], "document");
  out.forEach((v, i) => {
    assert.ok(Math.abs(norm(v) - 1) < 1e-12, `vector ${i} has length ${norm(v)}`);
    assert.equal(v.indexOf(Math.max(...v)), i, "direction kept");
    assert.equal(vectorModel(v), WORKERS_EMBEDDING_MODEL, "tagged");
    assert.equal(modelOfVector(v), WORKERS_EMBEDDING_MODEL);
  });
  // An off-axis vector keeps its direction.
  const diag = fakeAi(() => Array.from({ length: EMBEDDING_DIMENSIONS }, (_, i) => (i < 4 ? 5 : 0)));
  const [v] = await workersProvider.embed(diag.env, ["x"], "query");
  assert.ok(Math.abs(v[0] - 0.5) < 1e-12 && Math.abs(norm(v) - 1) < 1e-12);
  // The tag is on the array that comes back: a copy loses it (as for every provider), the original keeps it.
  assert.equal(vectorModel([...v]), undefined);
  assert.equal(vectorModel(v), WORKERS_EMBEDDING_MODEL);
});

test("the Workers provider throws on anything but a clean answer, so the words-only fallbacks apply", async () => {
  const answering = (answer: unknown, calls?: { n: number }): Env => ({ WORKERS_AI: { run: async () => { if (calls) calls.n++; return answer; } } }) as unknown as Env;
  const good = (n: number) => Array.from({ length: n }, () => unit(2));
  const bad: Array<[string, unknown, RegExp]> = [
    ["nothing", undefined, /without data/],
    ["no data", { shape: [2, 768] }, /without data/],
    ["data that is not a list", { data: "x" }, /without data/],
    ["too few vectors", { data: good(1) }, /1 vectors for 2 texts/],
    ["too many vectors", { data: good(3) }, /3 vectors for 2 texts/],
    ["a short vector", { data: [unit(0), unit(0).slice(0, 512)] }, /vector 1 has 512 dimensions, not 768/],
    ["a vector that is not a list", { data: [unit(0), "x"] }, /vector 1 has no dimensions/],
    ["a null in a vector", { data: [unit(0), unit(0).map((x, i) => (i === 5 ? null : x))] }, /not a number/],
    ["a NaN", { data: [unit(0), unit(0).map((x, i) => (i === 5 ? NaN : x))] }, /not a number/],
    ["a vector of zeros", { data: [unit(0), new Array(768).fill(0)] }, /has no length/],
  ];
  for (const [what, answer, message] of bad) {
    await assert.rejects(workersProvider.embed(answering(answer), ["a", "b"], "document"), message, what);
  }
  assert.equal(checkWorkersAnswer({ data: good(2) }, 2).length, 2, "and a clean answer is accepted");
});

test("the Workers provider: a failed call, an absent binding, and a call that never answers are thrown", async () => {
  const down = { WORKERS_AI: { run: async () => { throw new Error("Workers AI @cf/google/embeddinggemma-300m: 3040 capacity temporarily exceeded"); } } } as unknown as Env;
  await assert.rejects(workersProvider.embed(down, ["a"], "document"), /capacity temporarily exceeded/);
  await assert.rejects(workersProvider.embed({} as Env, ["a"], "document"), /no AI binding/);

  // The deadline: 15 s for a small request, 30 s for a batch of more than 16, plus 0.5 ms a character; length decides.
  assert.equal(WORKERS_EMBED_TIMEOUT_MS, 15000);
  assert.equal(WORKERS_EMBED_BATCH_TIMEOUT_MS, 30000);
  assert.equal(workersEmbedDeadlineMs(["a", "b"]), 15000);
  assert.equal(workersEmbedDeadlineMs(Array.from({ length: 17 }, () => "a")), 30000);
  assert.equal(workersEmbedDeadlineMs(["x".repeat(100000)]), 50000, "a lone long text gets more than the floor");
  assert.equal(workersEmbedDeadlineMs(["x".repeat(24000)]), 15000, "a full batch's characters stay under the floor");

  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const hung = { WORKERS_AI: { run: () => new Promise(() => undefined) } } as unknown as Env;
    const pending = assert.rejects(workersProvider.embed(hung, ["a"], "query"), /Workers AI getEmbedding timed out after 15000ms/);
    mock.timers.tick(15000);
    await pending;
  } finally {
    mock.timers.reset();
  }
});

// --- which provider a mind has, and what it does ---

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
const stamps = async () => Object.fromEntries((await t.db.query<{ id: string; embedding_model: string | null }>(
  `SELECT id, embedding_model FROM embeddings ORDER BY id`)).rows.map((r) => [r.id, r.embedding_model]));

let restore: () => void = () => {};
// Each test starts as the live house's minds are: set to "workers" (the 300m model) in so many words. A test of "no row" deletes it itself.
beforeEach(async () => { resetEmbedBreakerForTests(); await t.db.exec(`DELETE FROM embeddings`); await setProvider('"workers"'); });
afterEach(() => { restore(); restore = () => {}; });

test("mind_settings embedding_provider \"workers\" selects the 300m model and no row EmbeddingGemma 2; invalid values refuse; a blip still fails closed", async () => {
  await setProvider(null);
  assert.equal(await readEmbeddingProviderName(t.env), "workers-gemma-2", "no row");
  await setProvider('"workers"');
  assert.equal(await readEmbeddingProviderName(t.env), "workers");
  assert.equal((await embeddingProviderFor(t.env)).model, WORKERS_EMBEDDING_MODEL);
  for (const unreadable of ['"Workers"', '"workers "', '"cloudflare"', '"gemini"', '"local"', "true", "null", '["workers"]', "{}"]) {
    await setProvider(unreadable);
    await assert.rejects(readEmbeddingProviderName(t.env), /Invalid embedding_provider/, unreadable);
  }

  // A workers mind hit by a blip embeds nothing anywhere.
  await setProvider('"workers"');
  const blipped = {
    ...t.env,
    WORKERS_AI: { run: async () => { throw new Error("must not be called"); } },
    DB_OVERRIDE: failWhen(dbOf(t.env), /AS kind, value #>> /, () => new Error("Connection terminated unexpectedly")),
  } as unknown as Env;
  resetEmbeddingProviderCacheForTests();
  for (const attempt of [getEmbedding(blipped, "x"), getQueryEmbedding(blipped, "x")]) {
    await assert.rejects(attempt, (e: unknown) => isEmbedFailure(e) && /Connection terminated/.test(String(e)));
  }
});

test("a workers mind embeds through env.WORKERS_AI and its vectors carry the Workers model; a query is asked as a query", async () => {
  await setProvider('"workers"');
  const { calls, env } = fakeAi(() => unit(4).map((x) => x * 2));
  const wEnv = { ...t.env, WORKERS_AI: (env as Env).WORKERS_AI } as Env;
  const doc = await getEmbedding(wEnv, "a rowan morning");
  assert.equal(modelOfVector(doc), WORKERS_EMBEDDING_MODEL);
  assert.ok(Math.abs(norm(doc) - 1) < 1e-12);
  const q = await getQueryEmbedding(wEnv, "rowan");
  assert.equal(modelOfVector(q), WORKERS_EMBEDDING_MODEL);
  assert.deepEqual(calls.map((c) => c.text), [["title: none | text: a rowan morning"], ["task: search result | query: rowan"]]);
  // The query cache is keyed by model: the same words asked again are not sent again.
  await getQueryEmbedding(wEnv, "rowan");
  assert.equal(calls.length, 2);
});

test("a workers mind's vector search is filtered to its own model; an unstamped or foreign row is not compared", async () => {
  await vectorUpsert(dbOf(t.env), [
    { id: "obs-1-1", values: unit(0), model: WORKERS_EMBEDDING_MODEL, metadata: { content: "workers one" } },
    { id: "obs-1-2", values: unit(0), model: "some-older-embedder", metadata: { content: "older one" } },
    { id: "obs-1-3", values: unit(0), model: OTHER_EMBEDDING_MODEL, metadata: { content: "other one" } },
    { id: "obs-1-4", values: unit(0), model: WORKERS_EMBEDDING_MODEL, metadata: { content: "workers two" } },
  ]);
  await t.db.exec(`INSERT INTO embeddings (id, source_type, source_id, embedding, content, metadata, embedding_model)
                   VALUES ('obs-1-5', 'observation', 5, '${lit(unit(0))}', 'unstamped, before 0055', '{}', NULL)`);
  const { env } = fakeAi(() => unit(0));
  const wEnv = { ...t.env, WORKERS_AI: (env as Env).WORKERS_AI } as Env;
  const ids = async (e: Env) => (await searchVectors(e, "one", 10)).matches.map((m) => m.id).sort();

  await setProvider('"workers"');
  assert.deepEqual(await ids(wEnv), ["obs-1-1", "obs-1-4"], "only its own model");
  // The options handed on carry the model.
  const seen: unknown[][] = [];
  const spy = { ...wEnv, DB_OVERRIDE: tapConnections(dbOf(t.env), (sql, params) => { if (/FROM embeddings e\b/.test(sql) && /<=>/.test(sql)) seen.push([...(params ?? [])]); }) } as unknown as Env;
  const options = { topK: 3, returnMetadata: "all" };
  await queryVectors(spy, unit(0), options);
  // ...and leave stored images out (the image feature is removed; their vectors are kept).
  assert.deepEqual(seen[0], buildQuerySql(unit(0), { ...options, filter: { excludeSourceTypes: ["image"] }, embeddingModel: WORKERS_EMBEDDING_MODEL }).params);
  assert.deepEqual(Object.keys(options), ["topK", "returnMetadata"], "the caller's options are not mutated");
});

// --- thresholds ---

test("thresholds: the Workers model gets WORKERS_THRESHOLDS (its own, calibrated); any other model gets the baseline", async () => {
  assert.notEqual(WORKERS_THRESHOLDS, BASELINE_THRESHOLDS);
  assert.ok(WORKERS_THRESHOLDS.entitySearchBar < BASELINE_THRESHOLDS.entitySearchBar, "EmbeddingGemma scores run lower");
  // 11 Oct 2026, Silas's pairs and negatives: no bar separates them, so it is strict (0.85, the nearest-neighbour p99). The exact value,
  // so a change to it is a deliberate recalibration; and a floor: below 0.75 it would write on loose matches.
  assert.equal(WORKERS_THRESHOLDS.autoSupersede, 0.85);
  assert.ok(WORKERS_THRESHOLDS.autoSupersede >= 0.75, "the write bar never goes loose");
  assert.equal(thresholdsForModel(WORKERS_EMBEDDING_MODEL), WORKERS_THRESHOLDS);
  assert.equal(thresholdsForModel(undefined), BASELINE_THRESHOLDS);
  assert.equal(thresholdsForModel("something else"), BASELINE_THRESHOLDS);

  // Once Workers has bars of its own they follow the model of the vector in hand, never a second read of the setting.
  const own = { ...BASELINE_THRESHOLDS, vectorScoreCore: 0.61, threadDedupe: 0.77 };
  const undo = setWorkersThresholdsForTests(own);
  try {
    const { env } = fakeAi(() => unit(0));
    await setProvider('"workers"');
    const wEnv = { ...t.env, WORKERS_AI: (env as Env).WORKERS_AI } as Env;
    const vector = await getQueryEmbedding(wEnv, "rowan");
    assert.equal(thresholdsForVector(vector), own);
    assert.equal(thresholdsForVector([...vector]), BASELINE_THRESHOLDS, "an untagged copy has no model");
    assert.equal(thresholdsForModel(WORKERS_EMBEDDING_MODEL).vectorScoreCore, 0.61);
    // A search result remembers the space it was scored in.
    await vectorUpsert(dbOf(t.env), [{ id: "obs-1-1", values: unit(0), model: WORKERS_EMBEDDING_MODEL, metadata: { content: "rowan" } }]);
    assert.equal(thresholdsForResult(await searchVectors(wEnv, "rowan", 3)), own);
    // The bars for a place with no vector yet are read from the setting.
    assert.equal(await thresholdsFor(wEnv), own);
  } finally {
    undo();
  }
  assert.equal(thresholdsForModel(WORKERS_EMBEDDING_MODEL), WORKERS_THRESHOLDS, "restored");
});

// --- re-embed and backfill ---

const axisOf = (text: string) => (/rowan/.test(text) ? 5 : /frost/.test(text) ? 6 : 7);
const db = () => t.db as unknown as Db;

async function seedRows() {
  const rows: Array<[string, string, number, string, object, string | null]> = [
    ["obs-1-1", "observation", 1, "likes the rowan", { entity: "Maud", content: "likes the rowan" }, null],
    ["obs-1-2", "observation", 2, "dislikes frost", { entity: "Maud", content: "dislikes frost" }, "some-older-embedder"],
    ["journal-1", "journal", 1, "a rowan morning", {}, OTHER_EMBEDDING_MODEL],
    ["journal-2", "journal", 2, "already workers, frost", {}, WORKERS_EMBEDDING_MODEL],
  ];
  for (const [id, type, sid, content, metadata, model] of rows) {
    await t.db.query(
      `INSERT INTO embeddings (id, source_type, source_id, embedding, content, metadata, embedding_model) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [id, type, sid, lit(unit(0)), content, JSON.stringify(metadata), model]);
  }
}

test("reembed-mind refuses unless the setting is workers; then moves every other model's rows to the Workers model", async () => {
  await seedRows();
  const asked: string[] = [];
  const embedOwn = async (texts: string[]) => { asked.push(...texts); return texts.map((x) => unit(axisOf(x))); };

  // Not workers: another provider stored, or none stored. Refused, naming workers, nothing embedded.
  restore = setEmbeddingProvidersForTests({ [OTHER_EMBEDDING_PROVIDER]: { model: OTHER_EMBEDDING_MODEL, embed: async () => [] } });
  await setProvider(`"${OTHER_EMBEDDING_PROVIDER}"`);
  await assert.rejects(reembedMind(t.env, db(), embedOwn, { provider: "workers", apply: true }),
    (e: unknown) => e instanceof ReembedRefused && /not workers.*the setting flipped to "workers", then this script/.test(String(e)));
  await setProvider(null);
  assert.equal((await reembedMind(t.env, db(), embedOwn, {})).dryRun, true, "no row is the default (gemma-2): a run into the default is not refused for it");
  await assert.rejects(reembedMind(t.env, db(), embedOwn, { provider: "workers", apply: true }), (e: unknown) => e instanceof ReembedRefused, "and a run into 300m is, for a mind with no row");
  // And a workers mind is refused by a run that wants the other provider.
  await setProvider('"workers"');
  await assert.rejects(reembedMind(t.env, db(), embedOwn, { apply: true, provider: OTHER_EMBEDDING_PROVIDER }), (e: unknown) => e instanceof ReembedRefused && /not other/.test(String(e)));
  assert.deepEqual(asked, []);

  // A dry run counts the rows that are not of the Workers model, and writes nothing.
  const before = await stamps();
  const dry = await reembedMind(t.env, db(), embedOwn, { provider: "workers" });
  assert.equal(dry.target, WORKERS_EMBEDDING_MODEL);
  assert.deepEqual(dry.before, { bySource: { journal: 1, observation: 2 }, total: 3 });
  assert.deepEqual(await countForeign(db(), WORKERS_EMBEDDING_MODEL), dry.before);
  assert.deepEqual(asked, []);
  assert.deepEqual(await stamps(), before);
  assert.match(formatMindReembed(dry), /DRY RUN: vectors not of @cf\/google\/embeddinggemma-300m: 3/);

  const done = await reembedMind(t.env, db(), embedOwn, { provider: "workers", apply: true });
  assert.equal(done.result!.written.observation, 2);
  assert.equal(done.result!.written.journal, 1);
  assert.deepEqual(Object.values(await stamps()), Array(4).fill(WORKERS_EMBEDDING_MODEL));
  assert.deepEqual(asked.sort(), ["Maud: dislikes frost", "Maud: likes the rowan", "a rowan morning"].sort());
  assert.equal((await countForeign(db(), WORKERS_EMBEDDING_MODEL)).total, 0);
});

test("a workers mind's backfill re-embeds other models' vectors with the Workers provider, from the text their writers embedded", async () => {
  await seedRows();
  const { calls, env } = fakeAi((text) => unit(axisOf(text)));
  const wEnv = { ...t.env, WORKERS_AI: (env as Env).WORKERS_AI } as Env;
  const log = console.log;
  console.log = () => {};
  try {
    // A mind set to "workers" has its history moved into the 300m space.
    await setProvider('"workers"');
    assert.deepEqual(await runEmbeddingBackfill(wEnv, { cap: 20 }), { embedded: 3, failed: 0 });
  } finally {
    console.log = log;
  }
  assert.deepEqual(Object.values(await stamps()), [WORKERS_EMBEDDING_MODEL, WORKERS_EMBEDDING_MODEL, WORKERS_EMBEDDING_MODEL, WORKERS_EMBEDDING_MODEL]);
  assert.equal(calls.length, 1, "one env.WORKERS_AI.run for the batch");
  assert.ok(calls.every((c) => c.model === WORKERS_EMBEDDING_MODEL && c.text.every((x) => x.startsWith("title: none | text: "))), "as documents");
  assert.deepEqual(calls.flatMap((c) => c.text).map((x) => x.replace("title: none | text: ", "")).sort(),
    ["Maud: dislikes frost", "Maud: likes the rowan", "a rowan morning"].sort());
  // Nothing left: no embeds.
  const n = calls.length;
  assert.deepEqual(await runEmbeddingBackfill(wEnv, { cap: 20 }), { embedded: 0, failed: 0 });
  assert.equal(calls.length, n);
});

// --- what leaves the box ---

const leavesOn = (): Leaves => Object.fromEntries(EXTERNAL_FLOWS.map((f) => [f.key, true])) as Leaves;

test("what leaves: a mind on Workers reads the Workers line, a provider added by a user is named, and an unreadable provider says so", async () => {
  const always = whatLeavesLines(leavesOn(), { embeddingProvider: "workers-gemma-2" });
  assert.ok(always.some((l) => /Embeddings: +on +.*Cloudflare Workers AI \(embeddinggemma-2\)/.test(l)));
  // An absent provider is the default, EmbeddingGemma 2: no option reads the same as "workers-gemma-2".
  assert.deepEqual(whatLeavesLines(leavesOn()), always);
  assert.deepEqual(whatLeavesLines(leavesOn(), {}), always);
  // A mind still on the 300m model says so.
  assert.ok(whatLeavesLines(leavesOn(), { embeddingProvider: "workers" }).some((l) => /Embeddings: +on +.*Cloudflare Workers AI \(embeddinggemma-300m\)/.test(l)));

  const rest = (lines: string[]) => lines.filter((l) => !/Embeddings:|Reflection:|Consolidation:/.test(l));
  const cases: Array<[ReportedEmbeddingProvider, RegExp, string, string]> = [
    ["workers-gemma-2", /-> Cloudflare Workers AI \(embeddinggemma-2\)$/, "is then embedded by Cloudflare Workers AI, under Embeddings", EMBEDDING_GOES_GEMMA2],
    ["workers", /-> Cloudflare Workers AI \(embeddinggemma-300m\)$/, "is then embedded by Cloudflare Workers AI, under Embeddings", EMBEDDING_GOES_WORKERS],
    [OTHER_EMBEDDING_PROVIDER, /-> this mind's own embedding provider \("other"; where it sends them is its own\)$/, `is then embedded by this mind's own embedding provider ("other"), under Embeddings`, embeddingGoesCustom(OTHER_EMBEDDING_PROVIDER)],
    ["unreadable", /which could not be read just now$/, "is then embedded by this mind's embedding provider (could not be read just now), under Embeddings", EMBEDDING_GOES_UNREADABLE],
  ];
  for (const [embeddingProvider, destination, writtenLine, goes] of cases) {
    const lines = whatLeavesLines(leavesOn(), { embeddingProvider });
    const embeddings = lines.find((l) => /Embeddings:/.test(l))!;
    assert.match(embeddings, destination, embeddingProvider);
    assert.ok(embeddings.includes(goes), embeddingProvider);
    for (const label of ["Reflection:", "Consolidation:"]) {
      const line = lines.find((l) => l.includes(label))!;
      assert.ok(line.endsWith(writtenLine), `${embeddingProvider} ${label}: ${line}`);
    }
    // Nothing else moves.
    assert.deepEqual(rest(lines), rest(always), embeddingProvider);
    // Off is off, whoever the provider.
    const offLine = (opts: Parameters<typeof whatLeavesLines>[1]) => whatLeavesLines({ ...leavesOn(), external_embedding: false }, opts).find((l) => /Embeddings:/.test(l));
    assert.equal(offLine({ embeddingProvider }), offLine({}));
  }
});

test("mind_health reads the mind's provider for its leaves section", async () => {
  const section = async () => { const h = await handleMindHealth(t.env); return h.slice(h.indexOf("WHAT LEAVES THIS BOX")); };
  await setProvider(null);
  const standard = await section();
  assert.match(standard, /Embeddings: +on +.*Cloudflare Workers AI \(embeddinggemma-2\)/);
  await setProvider('"workers-gemma-2"');
  assert.equal(await section(), standard, "stored workers-gemma-2 reads as no row");
  await setProvider('"workers"');
  assert.match(await section(), /Embeddings: +on +.*Cloudflare Workers AI \(embeddinggemma-300m\)/, "a mind not yet moved says 300m");
  const restoreOther = setEmbeddingProvidersForTests({ [OTHER_EMBEDDING_PROVIDER]: { model: OTHER_EMBEDDING_MODEL, embed: async () => [] } });
  try {
    await setProvider(`"${OTHER_EMBEDDING_PROVIDER}"`);
    const other = await section();
    assert.match(other, /Embeddings: +on +.*this mind's own embedding provider \("other"/);
    assert.doesNotMatch(other.slice(0, other.indexOf("Dreams:")), /Cloudflare Workers AI \(embeddinggemma/);
  } finally {
    restoreOther();
  }

  // A provider that cannot be read is said to be unreadable, not described as Workers.
  resetEmbeddingProviderCacheForTests();
  const blipped = { ...t.env, DB_OVERRIDE: failWhen(dbOf(t.env), /AS kind, value #>> /, () => new Error("Connection terminated unexpectedly")) } as unknown as Env;
  const h = await handleMindHealth(blipped);
  const unreadable = h.slice(h.indexOf("WHAT LEAVES THIS BOX"));
  assert.match(unreadable, /Embeddings: +on +.*which could not be read just now/);
  assert.doesNotMatch(unreadable.slice(0, unreadable.indexOf("Dreams:")), /-> Cloudflare Workers AI \(embeddinggemma-300m\)$/m, "not described as Workers");
});

// --- the review's follow-ups ---

test("the re-embed backfill sends a batch as ONE provider call; a failed batch leaves its rows for the next tick", async () => {
  const log = console.log;
  console.log = () => {};
  try {
    // Workers: three foreign rows, one env.WORKERS_AI.run.
    await seedRows();
    const { calls, env } = fakeAi((text) => unit(axisOf(text)));
    const wEnv = { ...t.env, WORKERS_AI: (env as Env).WORKERS_AI } as Env;
    await setProvider('"workers"');
    assert.deepEqual(await runEmbeddingBackfill(wEnv, { cap: 20 }), { embedded: 3, failed: 0 });
    assert.equal(calls.length, 1, "one call for the batch, not one per text");
    assert.equal(calls[0].text.length, 3);
    assert.deepEqual(Object.values(await stamps()), Array(4).fill(WORKERS_EMBEDDING_MODEL));

    // Another provider: asked once, with the texts, and what it returns is stamped with its model.
    await t.db.exec(`DELETE FROM embeddings`);
    await seedRows();
    await t.db.query(`UPDATE embeddings SET embedding_model = 'some-older-embedder' WHERE id = 'journal-1'`);
    const asked: string[][] = [];
    const other: EmbeddingProvider = { model: OTHER_EMBEDDING_MODEL, embed: async (_e, texts, task) => { assert.equal(task, "document"); asked.push(texts); return texts.map((x) => unit(axisOf(x))); } };
    restore = setEmbeddingProvidersForTests({ [OTHER_EMBEDDING_PROVIDER]: other });
    await setProvider(`"${OTHER_EMBEDDING_PROVIDER}"`);
    assert.deepEqual(await runEmbeddingBackfill(t.env, { cap: 20 }), { embedded: 4, failed: 0 });
    assert.deepEqual(asked.map((b) => b.length), [4]);
    assert.equal((await stamps())["obs-1-1"], OTHER_EMBEDDING_MODEL);
    restore();
    restore = () => {};

    // A batch that fails is tried text by text; every row that still fails is left as it was, counted failed, for the next tick.
    await t.db.exec(`DELETE FROM embeddings`);
    await seedRows();
    const before = await stamps();
    const failing = { ...t.env, WORKERS_AI: { run: async () => { throw new Error("capacity temporarily exceeded"); } } } as unknown as Env;
    await setProvider('"workers"');
    assert.deepEqual(await runEmbeddingBackfill(failing, { cap: 20 }), { embedded: 0, failed: 3 });
    assert.deepEqual(await stamps(), before);
  } finally {
    console.log = log;
  }
});

test("queryVectors: a failed read of the provider is an embed failure (searches degrade), not a raw error", async () => {
  await setProvider(null);
  resetEmbeddingProviderCacheForTests();
  const blipped = { ...t.env, DB_OVERRIDE: failWhen(dbOf(t.env), /AS kind, value #>> /, () => new Error("Connection terminated unexpectedly")) } as unknown as Env;
  await assert.rejects(queryVectors(blipped, unit(0), { topK: 3 }), (e: unknown) => isEmbedFailure(e) && /Connection terminated/.test(String(e)));
});

test("embeddingModelOf: an unknown provider name throws rather than defaulting to a model; the known name is unchanged", () => {
  assert.throws(() => embeddingModelOf("someday"), /no embedding provider named "someday"/);
  assert.equal(embeddingModelOf("workers"), WORKERS_EMBEDDING_MODEL);
});
