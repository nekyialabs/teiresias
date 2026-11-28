import assert from "node:assert/strict";
import { test } from "node:test";
import { workersAiText } from "../src/daemon/text-model";
import { createRestWorkersAi } from "../src/local/workers-ai";
import { withTimeout } from "../src/shared/with-timeout";
import type { Env } from "../src/types";
import { workersProvider, WORKERS_EMBED_TIMEOUT_MS } from "../src/shared/embedding-providers";

test("a text deadline aborts the primary HTTP request before trying the fallback", async () => {
  const realFetch = globalThis.fetch;
  let primaryAborted = false;
  let fallbackStartedAfterAbort = false;
  let cleanUp: () => void = () => {};
  let calls = 0;
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    if (++calls === 1) {
      return new Promise<Response>((_resolve, reject) => {
        cleanUp = () => reject(new Error("test cleanup"));
        init?.signal?.addEventListener("abort", () => { primaryAborted = true; reject(init.signal?.reason); }, { once: true });
      });
    }
    fallbackStartedAfterAbort = primaryAborted;
    return new Response(JSON.stringify({ success: true, result: { response: "The memories show a steady return to the work, with room to reconsider what the evidence means." } }));
  }) as typeof fetch;
  try {
    const answer = await workersAiText({ WORKERS_AI:createRestWorkersAi({ accountId: "test-account", apiToken: "test-token" }) } as Env,
      "a test prompt", { timeoutMs: 15 });
    assert.ok(answer.text.includes("steady return"));
    assert.equal(calls, 2);
    assert.equal(primaryAborted, true);
    assert.equal(fallbackStartedAfterAbort, true);
  } finally { cleanUp(); globalThis.fetch = realFetch; }
});

test("REST propagates a caller's abort rather than waiting for its own 120-second timer", async () => {
  const realFetch = globalThis.fetch;
  let signal: AbortSignal | null | undefined;
  let cleanUp: () => void = () => {};
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    signal = init?.signal;
    return new Promise<Response>((_resolve, reject) => {
      cleanUp = () => reject(new Error("test cleanup"));
      signal?.addEventListener("abort", () => reject(signal?.reason), { once: true });
    });
  }) as typeof fetch;
  const controller = new AbortController();
  const run = createRestWorkersAi({ accountId: "test-account", apiToken: "test-token" }).run;
  const request = run("@cf/openai/gpt-oss-120b", {}, { signal: controller.signal });
  const settled = request.catch(e => e);
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    controller.abort(new Error("caller stopped"));
    assert.equal(signal?.aborted, true);
    assert.match(String(await settled), /caller stopped/);
  } finally { cleanUp(); await settled; globalThis.fetch = realFetch; }
});

test("the shared deadline aborts its producer and retains the timeout error", async () => {
  const controller = new AbortController();
  await assert.rejects(withTimeout(new Promise(() => {}), 5, "test request", controller), /test request timed out/);
  assert.equal(controller.signal.aborted, true);
});

test("the Workers embedding deadline cancels its REST producer", async t => {
  const realFetch = globalThis.fetch;
  let aborted = false;
  let cleanUp: () => void = () => {};
  t.mock.timers.enable({ apis: ["setTimeout"] });
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
    cleanUp = () => reject(new Error("test cleanup"));
    init?.signal?.addEventListener("abort", () => { aborted = true; reject(init.signal?.reason); }, { once: true });
  })) as typeof fetch;
  try {
    const request = workersProvider.embed({ WORKERS_AI:createRestWorkersAi({ accountId: "test-account", apiToken: "test-token" }) } as Env, ["a memory"], "query");
    const failed = assert.rejects(request, /Workers AI getEmbedding timed out/);
    await new Promise<void>(resolve => setImmediate(resolve));
    t.mock.timers.tick(WORKERS_EMBED_TIMEOUT_MS);
    await failed;
    assert.equal(aborted, true);
  } finally { cleanUp(); t.mock.timers.reset(); globalThis.fetch = realFetch; }
});
