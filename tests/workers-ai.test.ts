import assert from "node:assert/strict";
import test from "node:test";

import { createRestWorkersAi, workersAiRestConfig } from "../src/local/workers-ai";

test("Workers AI REST config is absent unless both account and token are set", () => {
  assert.equal(workersAiRestConfig({}), null);
  assert.equal(workersAiRestConfig({ CF_ACCOUNT_ID: "abc" }), null);
  assert.deepEqual(workersAiRestConfig({ CF_ACCOUNT_ID: " abc ", CF_API_TOKEN: "tok" }), { accountId: "abc", apiToken: "tok" });
});

test("unconfigured Workers AI fails explicitly so the dream keeps its template floor", async () => {
  const ai = createRestWorkersAi(null);
  await assert.rejects(ai.run("@cf/openai/gpt-oss-120b", {}), /not configured/);
});

test("malformed model ids never reach the network", async () => {
  const ai = createRestWorkersAi({ accountId: "abc", apiToken: "tok" });
  await assert.rejects(ai.run("../../evil", {}), /malformed/);
  for (const id of ["@a/../../x", "@cf/../../../other/accounts/x", "@cf/meta//llama", "@cf/meta/..", "@cf/meta/a..b", "@cf/./x", "@cf/meta/."]) {
    await assert.rejects(ai.run(id, {}), /malformed/, id);
  }
});

test("every real model id the repo uses passes the id check", async () => {
  const ids = ["@cf/google/embeddinggemma-300m", "@cf/openai/gpt-oss-120b", "@cf/meta/llama-3.3-70b-instruct-fp8-fast"];
  const result = { ok: true };
  await withFetch(ok(result), async calls => {
    const ai = createRestWorkersAi({ accountId: "acct", apiToken: "tok" });
    for (const id of ids) assert.deepEqual(await ai.run(id, {}), result);
    assert.deepEqual(calls.map(c => c.url), ids.map(id => `https://api.cloudflare.com/client/v4/accounts/acct/ai/run/${id}`));
  });
});

/** fetch replaced for one call: every request is kept, the reply is canned. */
async function withFetch<T>(reply: () => Promise<Response>, fn: (calls: Array<{ url: string; init: RequestInit }>) => Promise<T>): Promise<T> {
  const real = globalThis.fetch;
  const calls: Array<{ url: string; init: RequestInit }> = [];
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return reply();
  }) as typeof fetch;
  try {
    return await fn(calls);
  } finally {
    globalThis.fetch = real;
  }
}

const ok = (result: unknown) => async () => new Response(JSON.stringify({ success: true, result }), { status: 200 });

test("the regular Workers door sends options to the model path and unwraps the result", async () => {
  const result = { data: [[1, 0]] };
  await withFetch(ok(result), async calls => {
    const ai = createRestWorkersAi({ accountId: "acct", apiToken: "tok" });
    const options = { text: ["a memory"] };
    assert.deepEqual(await ai.run("@cf/google/embeddinggemma-300m", options), result);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://api.cloudflare.com/client/v4/accounts/acct/ai/run/@cf/google/embeddinggemma-300m");
    assert.deepEqual(JSON.parse(String(calls[0].init.body)), options);
    assert.equal((calls[0].init.headers as Record<string, string>).Authorization, "Bearer tok");
  });
});

test("a partner model id is refused: the Workers door takes only @cf ids", async () => {
  await withFetch(ok({}), async (calls) => {
    const ai = createRestWorkersAi({ accountId: "acct", apiToken: "tok" });
    await assert.rejects(ai.run("typesafe/jev", {}), /malformed/);
    assert.equal(calls.length, 0, "nothing reached the network");
  });
});

test("the Workers door, unconfigured, fails before the network; an error reply is thrown with its code", async () => {
  await withFetch(ok({}), async (calls) => {
    await assert.rejects(createRestWorkersAi(null).run("@cf/openai/gpt-oss-120b", {}), /not configured/);
    assert.equal(calls.length, 0);
  });
  await withFetch(async () => new Response(JSON.stringify({ success: false, errors: [{ code: 5007, message: "no such model" }] }), { status: 400 }),
    async () => {
      await assert.rejects(createRestWorkersAi({ accountId: "a", apiToken: "t" }).run("@cf/openai/gpt-oss-120b", {}), /5007 no such model/);
    });
});
