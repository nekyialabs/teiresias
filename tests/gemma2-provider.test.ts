// EmbeddingGemma 2 on Workers AI (@cf/google/embeddinggemma-2, provider "workers-gemma-2"): the request it is
// sent, the answer it must give, the tag its vectors carry, and the 300m provider beside it staying as it was.
// Nothing here reaches Cloudflare: env.WORKERS_AI is a fake.

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import {
  DEFAULT_EMBEDDING_PROVIDER, EMBEDDING_PROVIDERS, checkGemma2Answer, checkWorkersAnswer, embeddingModelOf, resetEmbedBreakerForTests,
  workersGemma2Provider, workersPrompt, workersProvider,
} from "../src/shared/embedding-providers";
import { CUE_FLOOR, CUE_GATE_HOUSE, CUE_GATE_GEMMA2, CUE_FLOOR_GEMMA2, cueBarsForModel } from "../src/shared/cue-defaults";
import { EMBEDDING_DIMENSIONS, GEMMA2_EMBEDDING_MODEL, WORKERS_EMBEDDING_MODEL, vectorModel } from "../src/shared/embedding-models";
import type { Env } from "../src/types";

const unit = (axis: number): number[] => Array.from({ length: EMBEDDING_DIMENSIONS }, (_, i) => (i === axis ? 1 : 0));
const norm = (v: readonly number[]) => Math.sqrt(v.reduce((n, x) => n + x * x, 0));
const answer = (...vectors: unknown[]) => ({ object: "list", data: vectors.map((embedding, index) => ({ object: "embedding", index, embedding })) });

beforeEach(() => resetEmbedBreakerForTests());

/** A fake env.WORKERS_AI that records what it was asked and answers as `reply` says. */
function fakeAi(reply: (input: Record<string, unknown>) => unknown) {
  const calls: Array<{ model: string; input: Record<string, unknown> }> = [];
  const env = { WORKERS_AI: { run: async (model: string, input: Record<string, unknown>) => { calls.push({ model, input }); return reply(input); } } } as unknown as Env;
  return { calls, env };
}

test("the gemma-2 model id, its registry entry, and the default", () => {
  assert.equal(GEMMA2_EMBEDDING_MODEL, "@cf/google/embeddinggemma-2");
  assert.equal(workersGemma2Provider.model, GEMMA2_EMBEDDING_MODEL);
  assert.equal(EMBEDDING_PROVIDERS["workers-gemma-2"], workersGemma2Provider);
  assert.equal(embeddingModelOf("workers-gemma-2"), GEMMA2_EMBEDDING_MODEL);
  assert.equal(DEFAULT_EMBEDDING_PROVIDER, "workers-gemma-2");
  // The 300m provider is what it was.
  assert.equal(EMBEDDING_PROVIDERS.workers, workersProvider);
  assert.equal(workersProvider.model, WORKERS_EMBEDDING_MODEL);
  assert.equal(WORKERS_EMBEDDING_MODEL, "@cf/google/embeddinggemma-300m");
});

test("the gemma-2 answer check: a good answer is normalised and tagged with the gemma-2 model", () => {
  const out = checkGemma2Answer(answer(unit(3).map((x) => x * 4), unit(5)), 2);
  assert.equal(out.length, 2);
  assert.ok(Math.abs(norm(out[0]) - 1) < 1e-12, "normalised");
  assert.equal(out[0].indexOf(Math.max(...out[0])), 3);
  for (const v of out) assert.equal(vectorModel(v), GEMMA2_EMBEDDING_MODEL);
});

test("the gemma-2 answer check refuses: the wrong count, the wrong width, the bare-array shape, NaN, a zero vector, and no data", () => {
  assert.throws(() => checkGemma2Answer(answer(unit(0)), 2), /answered 1 vectors for 2 texts/);
  assert.throws(() => checkGemma2Answer(answer(unit(0), unit(1), unit(2)), 2), /answered 3 vectors for 2 texts/);
  assert.throws(() => checkGemma2Answer(answer(unit(0).slice(0, 767)), 1), /has 767 dimensions, not 768/);
  assert.throws(() => checkGemma2Answer(answer([...unit(0), 0]), 1), /has 769 dimensions, not 768/);
  assert.throws(() => checkGemma2Answer(answer("not a vector"), 1), /no dimensions/);
  // The 300m model's shape ({ data: number[][] }) is not gemma-2's: refused, not guessed at.
  assert.throws(() => checkGemma2Answer({ shape: [1, 768], data: [unit(0)] }, 1), /not an object with an embedding/);
  const withNaN = unit(0); withNaN[10] = Number.NaN;
  assert.throws(() => checkGemma2Answer(answer(withNaN), 1), /not a number/);
  const withInfinity = unit(0); withInfinity[10] = Number.POSITIVE_INFINITY;
  assert.throws(() => checkGemma2Answer(answer(withInfinity), 1), /not a number/);
  const withString = unit(0) as unknown[]; withString[10] = "0.5";
  assert.throws(() => checkGemma2Answer(answer(withString), 1), /not a number/);
  assert.throws(() => checkGemma2Answer(answer(new Array(EMBEDDING_DIMENSIONS).fill(0)), 1), /has no length/);
  assert.throws(() => checkGemma2Answer({}, 1), /without data/);
  assert.throws(() => checkGemma2Answer(null, 1), /without data/);
  assert.throws(() => checkGemma2Answer({ data: "x" }, 1), /without data/);
  assert.throws(() => checkGemma2Answer({ data: [{ index: 1, embedding: unit(0) }] }, 1), /out of order/);
  // And the 300m check still refuses gemma-2's shape, and accepts its own.
  assert.throws(() => checkWorkersAnswer(answer(unit(0)), 1), /dimensions/);
  assert.equal(vectorModel(checkWorkersAnswer({ data: [unit(0)] }, 1)[0]), WORKERS_EMBEDDING_MODEL);
});

test("the gemma-2 provider sends { input } with the task prompts and no dimensions, and tags what comes back", async () => {
  const { calls, env } = fakeAi((input) => answer(...(input.input as string[]).map((_, i) => unit(i))));
  const docs = await workersGemma2Provider.embed(env, ["a rowan morning", "frost"], "document");
  const query = await workersGemma2Provider.embed(env, ["rowan"], "query");
  assert.deepEqual(calls.map((c) => c.model), [GEMMA2_EMBEDDING_MODEL, GEMMA2_EMBEDDING_MODEL]);
  assert.deepEqual(calls[0].input, { input: [workersPrompt("a rowan morning", "document"), workersPrompt("frost", "document")] });
  assert.deepEqual(calls[1].input, { input: ["task: search result | query: rowan"] });
  assert.ok(!("dimensions" in calls[0].input) && !("text" in calls[0].input));
  for (const v of [...docs, ...query]) assert.equal(vectorModel(v), GEMMA2_EMBEDDING_MODEL);
  assert.deepEqual(await workersGemma2Provider.embed(env, [], "document"), [], "nothing to embed, nothing asked");
  assert.equal(calls.length, 2);
});

test("the gemma-2 provider batches as the 300m one does: 50 texts a call, in order", async () => {
  const { calls, env } = fakeAi((input) => answer(...(input.input as string[]).map((t) => unit(Number(/t(\d+)/.exec(t)?.[1])))));
  const many = Array.from({ length: 120 }, (_, i) => `t${i}`);
  const vectors = await workersGemma2Provider.embed(env, many, "document");
  assert.deepEqual(calls.map((c) => (c.input.input as string[]).length), [50, 50, 20]);
  vectors.forEach((v, i) => assert.equal(v.indexOf(1), i));
});

test("the gemma-2 provider fails on a bad answer, and on the 300m shape, and tags nothing it threw away", async () => {
  const bare = fakeAi((input) => ({ data: (input.input as string[]).map(() => unit(0)) }));
  await assert.rejects(workersGemma2Provider.embed(bare.env, ["x"], "document"), /not an object with an embedding/);
  const short = fakeAi(() => answer(unit(0)));
  await assert.rejects(workersGemma2Provider.embed(short.env, ["x", "y"], "document"), /answered 1 vectors for 2 texts/);
  await assert.rejects(workersGemma2Provider.embed({} as Env, ["x"], "document"), /Workers AI is not available here/);
});

test("the 300m provider is unchanged: { text } in, { data: number[][] } out, the 300m model on every vector", async () => {
  const { calls, env } = fakeAi((input) => ({ shape: [1, 768], data: (input.text as string[]).map(() => unit(2)) }));
  const [v] = await workersProvider.embed(env, ["x"], "query");
  assert.deepEqual(calls, [{ model: WORKERS_EMBEDDING_MODEL, input: { text: ["task: search result | query: x"] } }]);
  assert.equal(vectorModel(v), WORKERS_EMBEDDING_MODEL);
  // Given gemma-2's answer it refuses.
  const wrong = fakeAi(() => answer(unit(0)));
  await assert.rejects(workersProvider.embed(wrong.env, ["x"], "document"), /dimensions/);
});

test("the cue's bars are per model: the 300m model keeps the house's numbers, gemma-2 has its calibrated ones", () => {
  assert.equal(cueBarsForModel(WORKERS_EMBEDDING_MODEL).gate, CUE_GATE_HOUSE);
  assert.equal(cueBarsForModel(WORKERS_EMBEDDING_MODEL).floor, CUE_FLOOR);
  assert.equal(cueBarsForModel(GEMMA2_EMBEDDING_MODEL).gate, CUE_GATE_GEMMA2);
  assert.equal(cueBarsForModel(GEMMA2_EMBEDDING_MODEL).floor, CUE_FLOOR_GEMMA2);
  // No model (a words-only result) and an unknown one: the house's, as before there were two.
  for (const m of [undefined, "something-else"]) assert.equal(cueBarsForModel(m).gate, CUE_GATE_HOUSE);
  // The 300m numbers, as they stood.
  assert.deepEqual([CUE_GATE_HOUSE.cosineStrong, CUE_GATE_HOUSE.cosineWeak, CUE_FLOOR], [0.55, 0.35, 0.30]);
  // Calibrated 15 Nov 2026 (thresholds.ts GEMMA2_THRESHOLDS says how): only the two bars and the floor differ from the house's gate.
  assert.deepEqual([CUE_GATE_GEMMA2.cosineStrong, CUE_GATE_GEMMA2.cosineWeak, CUE_FLOOR_GEMMA2], [0.793, 0.711, 0.661]);
  assert.deepEqual({ ...CUE_GATE_GEMMA2, cosineStrong: 0, cosineWeak: 0 }, { ...CUE_GATE_HOUSE, cosineStrong: 0, cosineWeak: 0 });
  assert.ok(CUE_FLOOR_GEMMA2 < CUE_GATE_GEMMA2.cosineWeak && CUE_GATE_GEMMA2.cosineWeak < CUE_GATE_GEMMA2.cosineStrong, "floor < weak < strong");
});
