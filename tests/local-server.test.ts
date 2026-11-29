import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import worker from "../src/index";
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

test("local HTTP server executes the existing Worker fetch handler", async () => {
  const server = createLocalMindServer(worker, testEnv());
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  try {
    const address = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${address.port}/health`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      status: "ok",
      service: "teiresias",
    });

    const initialize = await fetch(
      `http://127.0.0.1:${address.port}/mcp/corin-connector-for-test`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "local-runtime-test", version: "1" },
          },
        }),
      },
    );
    assert.equal(initialize.status, 200);
    const initializeBody = (await initialize.json()) as {
      result?: { serverInfo?: { name?: string } };
    };
    assert.equal(initializeBody.result?.serverInfo?.name, "mind-cloud");
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("local HTTP server serves the dashboard SPA without shadowing Worker routes", async () => {
  const assetsDir = await mkdtemp(path.join(tmpdir(), "mind-assets-"));
  await writeFile(path.join(assetsDir, "index.html"), "<h1>Local Observatory</h1>");
  const server = createLocalMindServer(worker, testEnv(), { assetsDir });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  try {
    const address = server.address() as AddressInfo;
    const dashboard = await fetch(`http://127.0.0.1:${address.port}/m/linnet`);
    assert.equal(dashboard.status, 200);
    assert.equal(await dashboard.text(), "<h1>Local Observatory</h1>");

    const retiredStorageRoute = await fetch(`http://127.0.0.1:${address.port}/r2/_tmp_old-image`);
    assert.equal(retiredStorageRoute.status, 410);

    const health = await fetch(`http://127.0.0.1:${address.port}/health`);
    assert.deepEqual(await health.json(), {
      status: "ok",
      service: "teiresias",
    });
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    await rm(assetsDir, { recursive: true, force: true });
  }
});

test("local HTTP server rejects declared oversized bodies before invoking the worker", async () => {
  let workerCalls = 0;
  const fakeWorker = {
    async fetch() {
      workerCalls += 1;
      return new Response(null, { status: 204 });
    },
  };
  const server = createLocalMindServer(fakeWorker, testEnv());
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  try {
    const address = server.address() as AddressInfo;
    for (const path of ["/api/observations", "/api/observations/"]) {
      const status = await new Promise<number>((resolve, reject) => {
        const request = httpRequest({
          host: "127.0.0.1",
          port: address.port,
          path,
          method: "POST",
          headers: { "Content-Length": String(12 * 1024 * 1024) },
        }, (response) => {
          response.resume();
          response.once("end", () => resolve(response.statusCode || 0));
        });
        request.once("error", reject);
        request.end();
      });
      assert.equal(status, 413, path);
    }
    assert.equal(workerCalls, 0);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("local HTTP server stops chunked bodies at the transport limit", async () => {
  let workerCalls = 0;
  const fakeWorker = {
    async fetch() {
      workerCalls += 1;
      return new Response(null, { status: 204 });
    },
  };
  const server = createLocalMindServer(fakeWorker, testEnv());
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  try {
    const address = server.address() as AddressInfo;
    const status = await new Promise<number>((resolve, reject) => {
      const request = httpRequest({
        host: "127.0.0.1",
        port: address.port,
        path: "/api/observations",
        method: "POST",
        headers: { "Transfer-Encoding": "chunked" },
      }, (response) => {
        response.resume();
        response.once("end", () => resolve(response.statusCode || 0));
      });
      request.once("error", reject);
      const chunk = Buffer.alloc(1024 * 1024);
      for (let index = 0; index < 12; index += 1) request.write(chunk);
      request.end();
    });
    assert.equal(status, 413);
    assert.equal(workerCalls, 0);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});
