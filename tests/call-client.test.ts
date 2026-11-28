// Which program called: a name, from X-Mind-Client or the User-Agent's product, kept on tool_log and the landing log.
// Never an address, a key, a version, or anything a call carried.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { fetchWith, appHandlers } from "../src/index";
import { callClient, clientFromRequest, withCallClient } from "../src/shared/call-client";
import { startWorld, BASE_KEY, type World } from "./helpers/screens-world";

let w: World;
before(async () => { w = await startWorld(); });
after(async () => { await w.stop(); });

const from = (headers: Record<string, string>) => clientFromRequest(new Request("http://localhost/mcp", { headers }));

test("a client is a short name: the header, else the product of the User-Agent, else nothing", () => {
  assert.equal(from({ "User-Agent": "claude-code/2.1.0 (cli)" }), "claude-code");
  assert.equal(from({ "User-Agent": "Claude-User" }), "Claude-User");
  assert.equal(from({ "User-Agent": "node" }), "node");
  assert.equal(from({ "X-Mind-Client": "Claude Desktop", "User-Agent": "claude-code/2.1.0" }), "Claude Desktop", "the header says it outright");
  assert.equal(from({}), null);
  assert.equal(from({ "User-Agent": "   " }), null);
  assert.equal(from({ "X-Mind-Client": "bad;name", "User-Agent": "tool/1" }), "tool", "a name that is not a name is passed over");
  assert.equal(from({ "User-Agent": "(((" }), null);
  assert.equal(from({ "X-Mind-Client": "a".repeat(200) }), "a".repeat(64), "cut, not refused");
});

test("outside a tool call there is no client; inside, the one it was run under", async () => {
  assert.equal(callClient(), null);
  assert.equal(await withCallClient("x-client", async () => callClient()), "x-client");
  assert.equal(await withCallClient(null, async () => callClient()), null);
});

async function call(tool: string, headers: Record<string, string>) {
  const response = await fetchWith(new Request("http://localhost/mcp", {
    method: "POST",
    headers: { Authorization: `Bearer ${BASE_KEY}`, "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: {} } }),
  }), w.env, appHandlers);
  assert.equal(response.status, 200);
  return response.json() as Promise<any>;
}

test("a tool call through /mcp names its client on tool_log, and a landing on the landing log", async () => {
  await w.base.db.exec(`DELETE FROM tool_log; DELETE FROM landing_log`);
  await call("ritual_ground", { "User-Agent": "claude-code/2.1.0 (cli)" });
  await call("ritual_ground", { "X-Mind-Client": "Claude Desktop" });
  await call("ritual_ground", {});
  const logged = (await w.base.db.query<{ tool: string; client: string | null; ok: boolean }>(`SELECT tool, client, ok FROM tool_log ORDER BY id`)).rows;
  assert.deepEqual(logged.map((r) => r.client), ["claude-code", "Claude Desktop", null]);
  const kept = (await w.base.db.query<{ tool: string; client: string | null }>(`SELECT tool, client FROM landing_log ORDER BY id`)).rows;
  assert.deepEqual(kept.map((r) => r.client), ["claude-code", "Claude Desktop", null]);
  // And the dashboard reads them back.
  const view = (await w.get("/api/self/landing", "base-key")).body;
  assert.deepEqual(view.recent.map((r: { client: string | null }) => r.client), [null, "Claude Desktop", "claude-code"]);
  const logs = (await w.get("/api/self/logs", "base-key")).body;
  assert.deepEqual(logs.calls.rows.slice(0, 3).map((r: { client: string | null }) => r.client), [null, "Claude Desktop", "claude-code"]);
});

test("a refused call is logged with its client too, and with no argument or message", async () => {
  await w.base.db.exec(`DELETE FROM tool_log`);
  const answer = await call("mind_write", { "User-Agent": "claude-code/2.1.0" });
  assert.match(JSON.stringify(answer), /Nothing was written/);
  const row = (await w.base.db.query<Record<string, unknown>>(`SELECT tool, ok, err, client FROM tool_log`)).rows[0];
  assert.deepEqual(row, { tool: "mind_write", ok: false, err: "refused", client: "claude-code" });
});
