// A tool name from the caller is looked up by own key, never through Object.prototype
// ("constructor" used to resolve to Object and run it with the server env).
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { handleMcpProtocolRequest } from "../src/mcp/protocol";
import { TOOLS, mcpToolHandlers } from "../src/mcp/registry";
import { listTools, resetToolSurfaceForTests, resolveTool } from "../src/mcp/surface";
import { takesReceipt, withAllowRepeat } from "../src/memory/receipts";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
before(async () => { t = await startTestDb(); });
after(async () => { resetToolSurfaceForTests(); await t.stop(); });

const NAMES = ["constructor", "toString", "__proto__", "hasOwnProperty", "valueOf", "isPrototypeOf"];

test("resolveTool answers no handler for a name only the prototype chain has", async () => {
  for (const name of NAMES) assert.equal(await resolveTool(t.env, name), undefined, name);
});

test("tools/call with a prototype name is the ordinary unknown tool, over both dispatch paths", async () => {
  for (const name of NAMES) {
    for (const withSurface of [true, false]) {
      const options = withSurface
        ? { serverName: "t", serverVersion: "0", tools: TOOLS, toolHandlers: mcpToolHandlers, surface: { list: listTools, resolve: resolveTool } }
        : { serverName: "t", serverVersion: "0", tools: TOOLS, toolHandlers: mcpToolHandlers };
      const res = await handleMcpProtocolRequest(
        new Request("http://mind/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: {} } }) }),
        t.env, options as never,
      );
      const body = await res.json() as { result?: unknown; error?: { message: string } };
      assert.equal(body.result, undefined, `${name} (surface: ${withSurface}) must not run anything`);
      assert.match(body.error?.message ?? "", new RegExp(`Unknown tool: ${name}`));
    }
  }
});

test("receipts: a prototype name takes no receipt and gets no allow_repeat", () => {
  for (const name of NAMES) {
    assert.equal(takesReceipt(name, {}), false, name);
    const def = { name, inputSchema: { type: "object", properties: {} } };
    assert.equal(withAllowRepeat(def), def, name);
  }
  assert.equal(takesReceipt("mind_write", {}), true);
});
