import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import worker from "../src/index";
import { handleMcpProtocolRequest } from "../src/mcp/protocol";
import { TOOLS } from "../src/mcp/registry";
import { coerceToolParameters, toolParameterProblem } from "../src/shared/parameters";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb, restore: () => void;
const key = "parameter-test-key";
before(async () => {
  t = await startTestDb({ MIND_API_KEY: key });
  restore = setEmbedderForTests(async () => Array.from({ length: 768 }, (_, i) => i === 0 ? 1 : 0));
  await t.db.exec(`INSERT INTO entities (name, entity_type) VALUES ('Maud', 'person');
    INSERT INTO observations (entity_id, content, emotion) VALUES (1, 'a memory', 'joy');`);
});
after(async () => { restore(); await t.stop(); });
function http(path: string, method = "GET", body?: string) {
  return worker.fetch(new Request(`http://mind${path}`, { method, headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body }), t.env);
}

test("malformed row IDs return 400 rather than becoming list requests or truncated IDs", async () => {
  for (const path of ["/api/entities/not-a-number", "/api/entities/merge", "/api/observations/0", "/api/observations/1.5", "/api/observations/1oops", "/api/observations/x/versions", "/api/relations/-1"]) {
    assert.equal((await http(path)).status, 400, path);
  }
});
test("malformed pagination and entity filters return 400 before a database query fails", async () => {
  for (const query of ["limit=-1", "limit=oops", "limit=1.5", "limit=", "offset=-1", "offset=1oops", "entity_id=oops", "limit=999999999999999999999999"]) {
    assert.equal((await http(`/api/observations?${query}`)).status, 400, query);
  }
  assert.equal((await http("/api/relations?limit=oops")).status, 400);
  const empty = await http("/api/observations?limit=0&offset=0");
  assert.equal(empty.status, 200);
  assert.deepEqual(await empty.json(), []);
});
test("malformed JSON/body types are client errors and cannot create entities", async () => {
  for (const body of ["{", "null", "[]", "42", '{"name":42}', '{"name":"   "}']) {
    assert.equal((await http("/api/entities", "POST", body)).status, 400, body);
  }
  assert.equal((await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM entities`)).rows[0].n, 1);
});
test("optional null emotion retains the existing unset/default behavior", async () => {
  assert.equal((await http("/api/observations/1", "PUT", '{"emotion":null}')).status, 200);
  assert.equal((await t.db.query<{ emotion: string | null }>(`SELECT emotion FROM observations WHERE id = 1`)).rows[0].emotion, "joy");
});

const definition = { name: "probe", description: "test", inputSchema: {
  type: "object", properties: { limit: { type: "number" }, force: { type: "boolean" }, ids: { type: "array", items: { type: "number" } } }, required: [],
} };
let calls = 0;
let seen: unknown;
const options = { serverName: "test", serverVersion: "1", tools: [definition], toolHandlers: { probe: async (_env: unknown, p: unknown) => { calls++; seen = p; return "kept"; } } };
async function rpc(body: string, opts: Parameters<typeof handleMcpProtocolRequest>[2] = options) {
  return (await handleMcpProtocolRequest(new Request("http://mind/mcp", { method: "POST", body }), t.env, opts)).json() as Promise<{ error: { code: number }; result: { isError?: boolean; content: Array<{ text: string }> } }>;
}
test("malformed MCP JSON, envelopes and argument containers receive structured errors", async () => {
  assert.equal((await rpc("{")).error.code, -32700);
  for (const body of [null, [], { jsonrpc: "2.0", id: 1, method: 42 }]) {
    assert.equal((await rpc(JSON.stringify(body))).error.code, -32600);
  }
  for (const args of [[], "not an object", 3]) {
    const out = await rpc(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "probe", arguments: args } }));
    assert.equal(out.error.code, -32602);
  }
});
test("null or absent arguments are no arguments", async () => {
  for (const params of [{ name: "probe", arguments: null }, { name: "probe" }]) {
    const out = await rpc(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params }));
    assert.equal(out.result.content[0].text, "kept");
    assert.deepEqual(seen, {});
  }
});
test("wrong tool types and fractional/negative counts refuse before the handler", async () => {
  const before = calls;
  for (const args of [{ limit: -1 }, { limit: 1.5 }, { limit: "1garbage" }, { limit: "abc" }, { limit: "1e5" }, { limit: "1.5" }, { limit: "" , ids: "x" }, { force: "yes" }, { ids: ["oops"] }, { ids: [1.5] }, { ids: ["2", "x"] }]) {
    const out = await rpc(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "probe", arguments: args } }));
    assert.equal(out.result.isError, undefined);
    assert.match(out.result.content[0].text, /Nothing was written/);
  }
  assert.equal(calls, before);
  const valid = await rpc(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "probe", arguments: { limit: 5, force: false, ids: [1, 2] } } }));
  assert.equal(valid.result.isError, undefined);
  assert.equal(calls, before + 1);
});

test("custom grown fields keep their declared fractional/negative number semantics", async () => {
  const handler = async () => "kept";
  const out = await rpc(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
    name: "custom_measure", arguments: { offset: -0.5 },
  } }), { serverName: "test", serverVersion: "1", tools: [], toolHandlers: {}, surface: {
    resolve: async () => handler,
    list: async () => [{ name: "custom_measure", description: "test", inputSchema: {
      type: "object", properties: { offset: { type: "number" } },
    } }],
  } });
  assert.equal(out.result.isError, undefined);
  assert.equal(out.result.content[0].text, "kept");
});

test("canonical numeric strings and booleans reach the handler as the real values; an optional empty string is not given", async () => {
  const args = { limit: " 5 ", force: "false", ids: ["1", 2, "3"] };
  const out = await rpc(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "probe", arguments: args } }));
  assert.equal(out.result.content[0].text, "kept");
  assert.deepEqual(seen, { limit: 5, force: false, ids: [1, 2, 3] });
  const empty = await rpc(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "probe", arguments: { limit: "" } } }));
  assert.equal(empty.result.content[0].text, "kept");
  // Dropped, not passed on as "": the handler sees it as not given and uses its own default.
  assert.deepEqual(seen, {});
  // An optional limit of 0 is not given too (bugs 19); a negative one is still refused above.
  for (const limit of [0, "0", " 0 "]) {
    const zero = await rpc(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "probe", arguments: { limit, force: true } } }));
    assert.equal(zero.result.content[0].text, "kept", String(limit));
    assert.deepEqual(seen, { force: true }, String(limit));
  }
});
test("an optional enum given an empty string is accepted, a required one is refused", () => {
  const schema = { type: "object", properties: { filter: { type: "string", enum: ["open", "all"] }, mode: { type: "string", enum: ["a", "b"] } }, required: ["mode"] };
  assert.equal(toolParameterProblem(schema, { filter: "", mode: "a" }), null);
  assert.match(toolParameterProblem(schema, { filter: "", mode: "" }) ?? "", /arguments.mode must be one of/);
  assert.match(toolParameterProblem(schema, { filter: "x", mode: "a" }) ?? "", /arguments.filter must be one of/);
});
test("an id may carry the # a memory is shown with", async () => {
  const schema = { type: "object", properties: { from: { type: "object", properties: { t: { type: "string" }, id: { type: "number" } }, required: ["t", "id"] } } };
  assert.deepEqual(coerceToolParameters(schema, { from: { t: "observations", id: "#12" } }), { from: { t: "observations", id: 12 } });
  const bad = coerceToolParameters(schema, { from: { t: "observations", id: "#x" } });
  assert.match(toolParameterProblem(schema, bad) ?? "", /must be number/);
});

// Every static tool: each numeric property takes its number as a numeric string.
type Schema = Record<string, unknown>;
function numericProperties(schema: Schema, path: string, out: Array<{ schema: Schema; path: string }>): void {
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  if (types.includes("integer") || types.includes("number")) out.push({ schema, path });
  if (schema.properties && typeof schema.properties === "object") for (const [n, c] of Object.entries(schema.properties)) numericProperties(c as Schema, path + "." + n, out);
  if (schema.items && typeof schema.items === "object") numericProperties(schema.items as Schema, path + "[0]", out);
}
test("every numeric property of every static tool accepts a numeric string", () => {
  let count = 0;
  for (const tool of TOOLS) {
    const found: Array<{ schema: Schema; path: string }> = [];
    numericProperties(tool.inputSchema as Schema, "arguments", found);
    for (const { schema, path } of found) {
      count++;
      const min = typeof schema.minimum === "number" ? schema.minimum : 0, max = typeof schema.maximum === "number" ? schema.maximum : Infinity;
      const sample = Math.min(max, Math.max(5, min));
      const coerced = coerceToolParameters(schema, String(sample));
      assert.equal(coerced, sample, tool.name + " " + path);
      assert.equal(toolParameterProblem(schema, coerced, path, true), null, tool.name + " " + path);
      assert.notEqual(toolParameterProblem(schema, coerceToolParameters(schema, "1garbage"), path, true), null, tool.name + " " + path + " garbage");
    }
  }
  assert.ok(count >= 50, "numeric properties found: " + count);
});
