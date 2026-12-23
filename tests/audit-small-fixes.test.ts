// The small fixes of the 12 Nov audit: archive_old's guards, the salience words, a move's closed-target re-check, MCP failure text, and the list limits.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { handleMcpProtocolRequest } from "../src/mcp/protocol";
import { resetToolSurfaceForTests } from "../src/mcp/surface";
import { mcpContext } from "../src/memory/context";
import { moveObservation } from "../src/memory/observation-move";
import { handleApiObservations } from "../src/http/handlers/observations";
import { handleApiRelations } from "../src/http/handlers/relations";
import { routeRequest } from "../src/http/router";
import { handleGraphShape, GRAPH_SHAPE_TOOL } from "../src/tools/graph/shape";
import { ParameterError } from "../src/shared/parameters";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import type { Env, MCPToolHandlerMap } from "../src/types";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
let env: Env;
let restoreEmbedder: () => void;

before(async () => {
  t = await startTestDb({ MIND_API_KEY: "test-key" });
  await allowExternalFlowsForTests(t);
  restoreEmbedder = setEmbedderForTests(async () => new Array(768).fill(0.01));
  env = t.env;
});
after(async () => { restoreEmbedder(); resetToolSurfaceForTests(); await t.stop(); });
beforeEach(async () => {
  await t.db.exec(`
    TRUNCATE observations, observation_versions, journals, entities, people, nodes, relations, relational_state, affect, events, event_participants,
             removals, landings, embeddings, images, mind_self
    RESTART IDENTITY CASCADE;
  `);
});

const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> => (await t.db.query<T>(sql, params)).rows;
async function entity(name: string, type = "concept"): Promise<number> {
  return (await q<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, $2) RETURNING id`, [name, type]))[0].id;
}
const salienceOf = async (name: string) => (await q<{ salience: string }>(`SELECT salience FROM entities WHERE name = $1`, [name]))[0].salience;
// Old: made and last changed 400 days ago (archive_old reads the thing's last activity, audit 6).
const old = (name: string) => q(`UPDATE entities SET updated_at = now() - interval '400 days', created_at = now() - interval '400 days' WHERE name = $1`, [name]);

// --- 6a archive_old ---

test("archive_old needs a whole number of days from 1, and never archives the anchored self", async () => {
  await entity("Odessa", "self");
  await entity("Shed");
  await q(`INSERT INTO mind_self (entity_id, anchored_by) SELECT id, 'test' FROM entities WHERE name = 'Odessa'`);
  await old("Odessa"); await old("Shed");
  for (const bad of [0, -5, 1.5, "30", Number.NaN]) {
    assert.match(await handleGraphShape(t.env, { action: "archive_old", older_than_days: bad }), /older_than_days must be a whole number of at least 1\. Nothing was archived\./, String(bad));
  }
  assert.equal(await salienceOf("Shed"), "active");
  assert.match(await handleGraphShape(t.env, { action: "archive_old", older_than_days: 30 }), /^Archived 1 thing /);
  assert.equal(await salienceOf("Shed"), "archive");
  assert.equal(await salienceOf("Odessa"), "active", "the self stays");
  assert.equal(await handleGraphShape(t.env, { action: "set_salience", entity_name: "Odessa", salience: "archive" }), "Odessa is the anchored self, so it is not archived. Nothing changed.");
  assert.equal(await salienceOf("Odessa"), "active");
  assert.match(await handleGraphShape(t.env, { action: "set_salience", entity_name: "Odessa", salience: "background" }), /^Odessa's salience is now/);
  // Left out, it is 30 days, as it was.
  await entity("Barn"); await old("Barn");
  assert.match(await handleGraphShape(t.env, { action: "archive_old" }), /nothing has happened on for 30 days/);
  assert.equal(await salienceOf("Barn"), "archive");
});

// --- 6b salience ---

test("the salience enum is what set_salience accepts, and nothing else", async () => {
  const listed = (GRAPH_SHAPE_TOOL.inputSchema.properties as Record<string, { enum?: string[] }>).salience.enum!;
  await entity("Hedge");
  for (const value of ["foundational", "active", "high", "background", "medium", "heavy", "archive", "loud"]) {
    const reply = await handleGraphShape(t.env, { action: "set_salience", entity_name: "Hedge", salience: value });
    assert.equal(!/^salience must be /.test(reply), listed.includes(value), `${value}: ${reply}`);
  }
  assert.deepEqual(listed.slice().sort(), ["active", "archive", "background", "foundational"]);
});

// --- 6d move re-check ---

test("a move onto a thing that was closed after the first check is refused, nothing moved", async () => {
  const from = await entity("Wrong");
  await entity("Shed");
  const obs = (await q<{ id: number }>(`INSERT INTO observations (entity_id, content) VALUES ($1, 'by the shed') RETURNING id`, [from]))[0].id;
  const reply = await moveObservation(t.env, mcpContext(), obs, { kind: "name", name: "Shed", newType: "concept", idFallback: null }, {
    beforeLock: async () => { await q(`UPDATE entities SET closed_at = now(), closed_reason = 'done with' WHERE name = 'Shed'`); },
  });
  assert.match(reply, /^Shed is closed \(done with\): its story is over, so nothing is moved onto it\./);
  assert.equal((await q<{ entity_id: number }>(`SELECT entity_id FROM observations WHERE id = $1`, [obs]))[0].entity_id, from);
  assert.equal((await q(`SELECT 1 FROM observation_versions`)).length, 0);
});

// --- 6e MCP failure text ---

test("a failed tool tells the client the class, not the message; a ParameterError and the unknown-tool words are said", async () => {
  const SECRET = "what I only told the garden";
  const handlers: MCPToolHandlerMap = {
    boom: async () => { throw new Error(`row ${SECRET} violates something`); },
    asked: async () => { throw new ParameterError("limit must be a whole number"); },
  };
  const rpc = async (method: string, params: Record<string, unknown>) => (await handleMcpProtocolRequest(
    new Request("http://mind/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }),
    t.env, { serverName: "t", serverVersion: "0", tools: [], toolHandlers: handlers },
  )).json() as Promise<{ result?: { content: Array<{ text: string }> }; error?: { code: number; message: string } }>;
  const realError = console.error; console.error = () => {};
  try {
    const boom = await rpc("tools/call", { name: "boom", arguments: {} });
    assert.equal(boom.result!.content[0].text, "boom failed: it did not work (exception). The cause is in the server log, not here.");
    const asked = await rpc("tools/call", { name: "asked", arguments: {} });
    assert.equal(asked.result!.content[0].text, "asked failed: limit must be a whole number");
    assert.equal((await rpc("tools/call", { name: "nope", arguments: {} })).error!.message, "Unknown tool: nope");
    assert.equal((await rpc("no/such", {})).error!.message, "Unknown method: no/such");
  } finally { console.error = realError; }
});

// --- 6f list limits ---

test("/api/observations and /api/relations cut a limit to 500", async () => {
  const id = await entity("Garden");
  await q(`INSERT INTO observations (entity_id, content) SELECT $1, 'o' || g FROM generate_series(1, 600) g`, [id]);
  await q(`INSERT INTO relations (from_entity, to_entity, relation_type) SELECT 'Garden', 'Shed', 'r' || g FROM generate_series(1, 600) g`);
  const handlers = { handleApiObservations, handleApiRelations } as never;
  const get = async (path: string) => (await (await routeRequest(new Request(`http://mind${path}`, { headers: { Authorization: "Bearer test-key" } }), env, handlers)).json()) as unknown[];
  assert.equal((await get("/api/observations?limit=100000")).length, 500);
  assert.equal((await get("/api/observations?limit=7")).length, 7);
  assert.equal((await get("/api/relations?limit=100000")).length, 500);
});
