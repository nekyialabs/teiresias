// Request bodies are read whole before any route checks who is calling, so only the route that needs more than 1 MB gets more:
// the MCP endpoint (16 MB). Every other route is cut at 1 MB.
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { request as httpRequest } from "node:http";
import test from "node:test";

import { parseLocalRuntimeConfig } from "../src/local/config";
import { buildLocalEnv } from "../src/local/env";
import { createLocalMindServer } from "../src/local/server";

function testEnv() {
  const config = parseLocalRuntimeConfig({
    LOCAL_MIND_DATA_DIR: "/tmp/teiresias-server-test",
    BASE_MIND_SLUG: "CORIN",
    MIND_CORIN_DATABASE: "mind_corin",
    MIND_CORIN_USER: "mind_corin_app",
    MIND_CORIN_PASSWORD: "test-password",
    MIND_API_KEY: "example-api-key-for-test",
    MCP_CONNECTOR_SECRET: "corin-connector-for-test",
  });
  return buildLocalEnv(config, {});
}

/** POST `bytes` of body to `path` on a server whose worker answers 204; resolves to the status and how many times the worker was reached. */
async function post(path: string, bytes: number, chunked: boolean): Promise<{ status: number; reached: number }> {
  let reached = 0;
  const server = createLocalMindServer({ async fetch() { reached += 1; return new Response(null, { status: 204 }); } }, testEnv());
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  try {
    const { port } = server.address() as AddressInfo;
    const status = await new Promise<number>((resolve, reject) => {
      const req = httpRequest({ host: "127.0.0.1", port, path, method: "POST", headers: chunked ? { "Transfer-Encoding": "chunked" } : { "Content-Length": String(bytes) } },
        (res) => { res.resume(); res.once("end", () => resolve(res.statusCode || 0)); });
      req.once("error", (e) => { if ((e as { code?: string }).code === "EPIPE" || (e as { code?: string }).code === "ECONNRESET") resolve(413); else reject(e); });
      const chunk = Buffer.alloc(256 * 1024);
      let left = bytes;
      while (left > 0) { const n = Math.min(left, chunk.length); req.write(n === chunk.length ? chunk : chunk.subarray(0, n)); left -= n; }
      req.end();
    });
    return { status, reached };
  } finally {
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  }
}

const MB = 1024 * 1024;

test("a 2 MB body to an ordinary route is refused with the too-large answer, declared or chunked, before the worker", async () => {
  for (const path of ["/api/observations", "/api/session", "/api/admin/minds", "/process"]) {
    for (const chunked of [false, true]) {
      const r = await post(path, 2 * MB, chunked);
      assert.deepEqual(r, { status: 413, reached: 0 }, `${path} chunked=${chunked}`);
    }
  }
});

test("a body under 1 MB to an ordinary route still reaches the worker", async () => {
  assert.deepEqual(await post("/api/observations", MB - 1024, false), { status: 204, reached: 1 });
});

test("the MCP endpoint keeps room for a base64 image", async () => {
  assert.deepEqual(await post("/mcp/some-secret", 3 * MB, false), { status: 204, reached: 1 });
  assert.deepEqual(await post("/mcp", 15 * MB, false), { status: 204, reached: 1 });
  assert.deepEqual(await post("/mcp", 17 * MB, false), { status: 413, reached: 0 });
});
