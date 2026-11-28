// Phase 2, part A, item 2: when Workers AI is down, fail fast.
//
// A per-process breaker in the Workers embedding provider (open for 60 s after
// a timeout or a 5xx; a call while it is open fails at once, without a
// request), an overall time budget per tool call, and a deadline on the dream
// voice. Nothing here reaches Cloudflare: env.WORKERS_AI is a fake.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, mock, test } from "node:test";

import { composeManifestDream } from "../src/daemon/dream-compose";
import { EMBED_BREAKER_OPEN_MS, EmbedBreakerOpen, embedBreakerOpen, isEmbedOutage, resetEmbedBreakerForTests, workersProvider, WORKERS_EMBED_TIMEOUT_MS } from "../src/shared/embedding-providers";
import { EmbedBudgetExhausted, embedBudgetLeftMs, withEmbedBudget } from "../src/shared/embed-budget";
import { EMBEDDING_DIMENSIONS } from "../src/shared/embedding-models";
import { getEmbedding, getEmbeddingsOrNull, getEmbeddingsPartial, isEmbedFailure, setEmbeddingProvidersForTests } from "../src/shared/mind-helpers";
import { createRestWorkersAi } from "../src/local/workers-ai";
import type { Env } from "../src/types";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
});
after(async () => t.stop());

const unit = (): number[] => Array.from({ length: EMBEDDING_DIMENSIONS }, (_, i) => (i === 0 ? 1 : 0));

/** A fake env.WORKERS_AI that does what `step` says for each call. */
function ai(step: (n: number, input: Record<string, unknown>) => Promise<unknown> | unknown) {
  let n = 0;
  const run = async (_model: string, input: Record<string, unknown>) => {
    n++;
    return step(n, input);
  };
  const env = { ...t.env, WORKERS_AI: { run } } as unknown as Env;
  return { env, calls: () => n };
}
const answers = (input: Record<string, unknown>) => {
  const texts = input.text as string[];
  return { shape: [texts.length, EMBEDDING_DIMENSIONS], data: texts.map(unit) };
};
const status = (code: number) => Object.assign(new Error(`Workers AI @cf/google/embeddinggemma-300m: HTTP ${code}`), { status: code });
/** What fetch throws when the connection cannot be made. */
const refused = () => Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });

const real = { error: console.error, log: console.log };
beforeEach(() => {
  resetEmbedBreakerForTests();
  console.error = () => {};
  console.log = () => {};
});
afterEach(() => {
  mock.timers.reset();
  mock.restoreAll();
  resetEmbedBreakerForTests();
  console.error = real.error;
  console.log = real.log;
});

test("a connection that cannot be made opens the breaker; the next call fails at once with a clear error, without a request", async () => {
  const fake = ai(() => { throw refused(); });
  await assert.rejects(workersProvider.embed(fake.env, ["a"], "document"), /fetch failed/);
  assert.equal(fake.calls(), 1);
  assert.ok(embedBreakerOpen());

  const started = Date.now();
  await assert.rejects(workersProvider.embed(fake.env, ["b"], "document"), (e: unknown) => {
    assert.ok(e instanceof EmbedBreakerOpen);
    assert.match((e as Error).message, /Embedding is paused for about \d+ s/);
    assert.ok(isEmbedOutage(e));
    return true;
  });
  assert.equal(fake.calls(), 1, "no second request was sent");
  assert.ok(Date.now() - started < 500, "and it did not wait");
});

test("a timeout opens it too, and the error callers see is still an embed failure (the backfill will retry)", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const fake = ai(() => new Promise(() => {}));
  const asked = workersProvider.embed(fake.env, ["a"], "document");
  const settled = assert.rejects(asked, /timed out after 15000ms/);
  mock.timers.tick(WORKERS_EMBED_TIMEOUT_MS);
  await settled;
  assert.ok(embedBreakerOpen());

  const env = fake.env;
  const restore = setEmbeddingProvidersForTests({ workers: workersProvider });
  try {
    const failure = await getEmbedding(env, "b").catch((e: unknown) => e);
    assert.ok(failure instanceof EmbedBreakerOpen);
    assert.ok(isEmbedFailure(failure), "marked as an embed failure: callers degrade as they always did");
    assert.equal(fake.calls(), 1);
  } finally {
    restore();
  }
});

test("a server error (5xx), a refusal (4xx) or a bad answer is not an outage and does not open it", async () => {
  const fake = ai((n) => { if (n === 1) throw status(400); if (n === 2) throw status(500); return { data: [[1, 2, 3]] }; });
  await assert.rejects(workersProvider.embed(fake.env, ["a"], "document"), /HTTP 400/);
  assert.ok(!embedBreakerOpen());
  await assert.rejects(workersProvider.embed(fake.env, ["a"], "document"), /HTTP 500/);
  assert.ok(!embedBreakerOpen(), "one text that always draws a 5xx must not stop the texts behind it");
  await assert.rejects(workersProvider.embed(fake.env, ["a"], "document"), /dimensions/);
  assert.ok(!embedBreakerOpen());
  assert.equal(fake.calls(), 3);
});

test("it closes after 60 s: the next call is let through, and a failure then opens it again", async () => {
  mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  let down = true;
  const fake = ai((_n, input) => { if (down) throw refused(); return answers(input); });
  await assert.rejects(workersProvider.embed(fake.env, ["a"], "document"), /fetch failed/);
  assert.ok(embedBreakerOpen());

  mock.timers.tick(EMBED_BREAKER_OPEN_MS - 1);
  await assert.rejects(workersProvider.embed(fake.env, ["a"], "document"), EmbedBreakerOpen);
  assert.equal(fake.calls(), 1);

  mock.timers.tick(2);
  assert.ok(!embedBreakerOpen());
  await assert.rejects(workersProvider.embed(fake.env, ["a"], "document"), /fetch failed/);
  assert.equal(fake.calls(), 2, "the probe was sent");
  assert.ok(embedBreakerOpen(), "and its failure opened it again");

  mock.timers.tick(EMBED_BREAKER_OPEN_MS + 1);
  down = false;
  assert.equal((await workersProvider.embed(fake.env, ["a"], "document")).length, 1);
  assert.ok(!embedBreakerOpen(), "an answer leaves it closed");
});

test("the REST stand-in carries the status of a gateway page that is not JSON, which is not an outage; a refused connection is", async () => {
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () => new Response("<html>bad gateway</html>", { status: 502 })) as typeof fetch;
    const rest = createRestWorkersAi({ accountId: "acct", apiToken: "tok" });
    const env = { WORKERS_AI: rest } as unknown as Env;
    await assert.rejects(workersProvider.embed(env, ["a"], "document"), (e: unknown) => (e as { status?: number }).status === 502);
    assert.ok(!embedBreakerOpen());
    globalThis.fetch = (async () => { throw refused(); }) as typeof fetch;
    await assert.rejects(workersProvider.embed(env, ["a"], "document"), /fetch failed/);
    assert.ok(embedBreakerOpen());
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("a tool call's embedding budget: what is left is each request's deadline, and once spent the next fails at once", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 5_000_000 });
  const fake = ai(() => new Promise(() => {}));
  assert.equal(embedBudgetLeftMs(), null, "outside a tool call there is no budget");
  await withEmbedBudget(4_000, async () => {
    assert.equal(embedBudgetLeftMs(), 4_000);
    const first = workersProvider.embed(fake.env, ["a"], "document");
    const settled = assert.rejects(first, /timed out after 4000ms/);
    mock.timers.tick(4_000);
    await settled;
    assert.ok(!embedBreakerOpen(), "a timeout the budget cut short says nothing about Workers AI");
    await assert.rejects(workersProvider.embed(fake.env, ["b"], "document"), EmbedBudgetExhausted);
    assert.equal(fake.calls(), 1, "the second request was not sent");
  });
});

test("a batch of more than 16 has 30 s of its own and the call 25: it is the budget that ends it, and that is an outage, so the next call does not wait again", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 7_000_000 });
  const fake = ai(() => new Promise(() => {}));
  const many = Array.from({ length: 20 }, (_, i) => `text ${i}`);
  await withEmbedBudget(25_000, async () => {
    const asked = workersProvider.embed(fake.env, many, "document");
    const settled = assert.rejects(asked, /timed out after 25000ms/);
    mock.timers.tick(25_000);
    await settled;
  });
  assert.ok(embedBreakerOpen(), "it had more than a small request's 15 s and did not answer");
  await assert.rejects(workersProvider.embed(fake.env, ["b"], "document"), EmbedBreakerOpen);
  assert.equal(fake.calls(), 1);
});

test("a request the budget left under 15 s is short of time, not an outage", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 8_000_000 });
  const fake = ai(() => new Promise(() => {}));
  await withEmbedBudget(25_000, async () => {
    mock.timers.tick(20_000);
    const asked = workersProvider.embed(fake.env, ["a"], "document");
    const settled = assert.rejects(asked, /timed out after 5000ms/);
    mock.timers.tick(5_000);
    await settled;
  });
  assert.ok(!embedBreakerOpen());
});

test("the budget ends with the call that had it", async () => {
  mock.timers.enable({ apis: ["Date"], now: 5_000_000 });
  const fake = ai((_n, input) => answers(input));
  await withEmbedBudget(100, async () => {
    mock.timers.tick(500);
    await assert.rejects(workersProvider.embed(fake.env, ["a"], "document"), EmbedBudgetExhausted);
  });
  assert.equal((await workersProvider.embed(fake.env, ["a"], "document")).length, 1);
});

test("getEmbeddingsOrNull: one request for the lot; an outage or a spent budget is not retried text by text; a refusal is", async () => {
  const providerCalls: string[][] = [];
  let failure: Error | null = null;
  const restore = setEmbeddingProvidersForTests({
    workers: {
      model: workersProvider.model,
      async embed(_env, texts) {
        providerCalls.push(texts);
        if (failure && (texts.length > 1 || texts[0] === "bad")) throw failure;
        return texts.map(unit);
      },
    },
  });
  const env = t.env;
  try {
    assert.deepEqual(await getEmbeddingsOrNull(env, []), []);
    assert.equal(providerCalls.length, 0, "nothing to embed, nothing asked");
    assert.equal((await getEmbeddingsOrNull(env, ["a", "b", "c"])).filter(Boolean).length, 3);
    assert.equal(providerCalls.length, 1);

    providerCalls.length = 0;
    failure = new EmbedBreakerOpen(10_000);
    assert.deepEqual(await getEmbeddingsOrNull(env, ["a", "b"]), [null, null]);
    assert.equal(providerCalls.length, 1, "an outage: no per-text retry");

    providerCalls.length = 0;
    failure = new EmbedBudgetExhausted();
    assert.deepEqual(await getEmbeddingsOrNull(env, ["a", "b"]), [null, null]);
    assert.equal(providerCalls.length, 1);

    providerCalls.length = 0;
    failure = new Error("the embedder refused a text");
    const out = await getEmbeddingsOrNull(env, ["a", "bad", "c"]);
    assert.deepEqual(out.map((v) => v !== null), [true, false, true]);
    assert.equal(providerCalls.length, 1 + 3);

    providerCalls.length = 0;
    assert.deepEqual(await getEmbeddingsOrNull(env, ["bad"]), [null], "a single text is not asked twice");
    assert.equal(providerCalls.length, 1);
  } finally {
    restore();
  }
});

test("the dream voice has a deadline of its own and is aborted with it; the next voice is tried, then the template floor", async () => {
  const signals: Array<AbortSignal | undefined> = [];
  const env = {
    ...t.env,
    WORKERS_AI: {
      run: (_model: string, _options: unknown, request?: { signal?: AbortSignal }) => {
        signals.push(request?.signal);
        return new Promise(() => {});
      },
    },
  } as unknown as Env;
  const out = await composeManifestDream(env, { emotionalSeed: "longing", fragments: [{ content: "a hallway" }] }, undefined, { timeoutMs: 20 });
  assert.equal(out, null, "both voices hung: the caller keeps its template dream");
  assert.equal(signals.length, 2);
  assert.ok(signals.every((s) => s?.aborted), "each hung call was aborted");
});

test("getEmbeddingsPartial: a batch that draws a 5xx is tried text by text; the text that still fails is its own failure, an outage stops it", async () => {
  const seen: string[][] = [];
  let outageOn: string | null = null;
  const restore = setEmbeddingProvidersForTests({
    workers: {
      model: workersProvider.model,
      async embed(_env, texts) {
        seen.push(texts);
        if (outageOn && texts.includes(outageOn)) throw new EmbedBreakerOpen(10_000);
        if (texts.length > 1 || texts[0] === "poison") throw status(500);
        return texts.map(unit);
      },
    },
  });
  try {
    const out = await getEmbeddingsPartial(t.env, ["a", "poison", "c"]);
    assert.deepEqual(out.map((v) => v !== null), [true, false, true], "the rows behind the poisoned one are not starved");
    assert.equal(seen.length, 1 + 3);
    seen.length = 0;
    outageOn = "b";
    await assert.rejects(getEmbeddingsPartial(t.env, ["a", "b", "c"]), EmbedBreakerOpen);
    assert.ok(seen.length <= 3, "and nothing more is tried after the outage");
  } finally {
    restore();
  }
});
