import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { Env } from "../src/types";
import { WORKERS_EMBEDDING_MODEL, modelOfVector } from "../src/shared/embedding-models";
import { getQueryEmbedding, isEmbedFailure, setEmbeddingProvidersForTests } from "../src/shared/mind-helpers";
import { isKeptHome } from "../src/shared/leaves";
import { rowsDb } from "./helpers/spy-db";

function env(allowed = true, connectionString?: string): Env {
  return {
    ...(connectionString === undefined ? {} : { POSTGRES: { connectionString } }),
    DB_OVERRIDE: rowsDb([{ is_on: allowed, kind: "string", name: "workers" }]),
  } as unknown as Env;
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

let restore: (() => void) | undefined;
afterEach(() => { restore?.(); restore = undefined; });

test("simultaneous identical queries share one Workers call and retain the model stamp", async () => {
  const answer = deferred<number[][]>();
  let calls = 0;
  restore = setEmbeddingProvidersForTests({ workers: {
    model: WORKERS_EMBEDDING_MODEL,
    embed: async () => { calls++; return answer.promise; },
  } });
  const requests = Array.from({ length: 12 }, () => getQueryEmbedding(env(), "same question"));
  await new Promise<void>(resolve => setImmediate(resolve));
  answer.resolve([[1, 0]]);
  const vectors = await Promise.all(requests);
  assert.equal(calls, 1);
  assert.ok(vectors.every(v => v === vectors[0]));
  assert.equal(modelOfVector(vectors[0]), WORKERS_EMBEDDING_MODEL);
  assert.equal(await getQueryEmbedding(env(), "same question"), vectors[0]);
  assert.equal(calls, 1);
  await assert.rejects(getQueryEmbedding(env(false), "same question"), isKeptHome);
});

test("a shared failure is marked for every reader, discarded, and retried on the next call", async () => {
  const answer = deferred<number[][]>();
  const error = new Error("provider unavailable");
  let calls = 0;
  restore = setEmbeddingProvidersForTests({ workers: {
    model: WORKERS_EMBEDDING_MODEL,
    embed: async () => { calls++; return calls === 1 ? answer.promise : [[0, 1]]; },
  } });
  const results = Promise.allSettled(Array.from({ length: 4 }, () => getQueryEmbedding(env(), "retry me")));
  await new Promise<void>(resolve => setImmediate(resolve));
  answer.reject(error);
  for (const r of await results) {
    assert.equal(r.status, "rejected");
    if (r.status === "rejected") { assert.equal(r.reason, error); assert.ok(isEmbedFailure(r.reason)); }
  }
  assert.equal(calls, 1);
  assert.deepEqual(await getQueryEmbedding(env(), "retry me"), [0, 1]);
  assert.equal(calls, 2);
});

test("provider replacement cannot let an old in-flight answer refill the new cache", async () => {
  const oldAnswer = deferred<number[][]>();
  const oldRestore = setEmbeddingProvidersForTests({ workers: {
    model: WORKERS_EMBEDDING_MODEL, embed: () => oldAnswer.promise,
  } });
  const oldQuery = getQueryEmbedding(env(), "same model, new provider");
  await new Promise<void>(resolve => setImmediate(resolve));
  oldRestore();
  let calls = 0;
  restore = setEmbeddingProvidersForTests({ workers: {
    model: WORKERS_EMBEDDING_MODEL, embed: async () => { calls++; return [[0, 1]]; },
  } });
  assert.deepEqual(await getQueryEmbedding(env(), "same model, new provider"), [0, 1]);
  oldAnswer.resolve([[1, 0]]);
  assert.deepEqual(await oldQuery, [1, 0]);
  assert.deepEqual(await getQueryEmbedding(env(), "same model, new provider"), [0, 1]);
  assert.equal(calls, 1);
});

test("a synchronously throwing provider is still marked as an embedding failure", async () => {
  const error = new Error("bad provider setup");
  restore = setEmbeddingProvidersForTests({ workers: {
    model: WORKERS_EMBEDDING_MODEL, embed: () => { throw error; },
  } });
  await assert.rejects(getQueryEmbedding(env(), "sync failure"), e => e === error && isEmbedFailure(e));
});

test("two minds embedding the same string share neither the in-flight call nor the cache", async () => {
  const answers = [deferred<number[][]>(), deferred<number[][]>()];
  let calls = 0;
  restore = setEmbeddingProvidersForTests({ workers: {
    model: WORKERS_EMBEDDING_MODEL,
    embed: async () => answers[calls++].promise,
  } });
  const a = getQueryEmbedding(env(true, "postgres://mind-a"), "one string");
  const b = getQueryEmbedding(env(true, "postgres://mind-b"), "one string");
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(calls, 2);
  answers[0].resolve([[1, 0]]);
  answers[1].resolve([[0, 1]]);
  assert.deepEqual(await a, [1, 0]);
  assert.deepEqual(await b, [0, 1]);
  assert.deepEqual(await getQueryEmbedding(env(true, "postgres://mind-a"), "one string"), [1, 0]);
  assert.deepEqual(await getQueryEmbedding(env(true, "postgres://mind-b"), "one string"), [0, 1]);
  assert.equal(calls, 2);
});
