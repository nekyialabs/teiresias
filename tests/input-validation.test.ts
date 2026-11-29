// Phase 2, part A, item 6: validate what comes in.
//
// Observations are checked before the first write (every one a non-empty
// string); a write that fails part-way says which observations were kept;
// every string and array in a tool's schema has a ceiling that the parameter
// check enforces without echoing the value; n_results is cut to 50; HTTP bodies
// that are not JSON are a 400 that says nothing of the input; and a failure the
// caller has no business reading goes to the server log, not the response.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { handleMindSearch } from "../src/tools/mind/search";
import { handleMindWrite } from "../src/tools/mind/write";
import { handleApiBulkObservations } from "../src/http/handlers/bulk-observations";
import { handleApiContext } from "../src/http/handlers/context";
import { handleApiIdentity } from "../src/http/handlers/identity";
import { handleApiThreads } from "../src/http/handlers/threads";
import { routeRequest } from "../src/http/router";
import { handleMcpProtocolRequest } from "../src/mcp/protocol";
import { mcpToolHandlers, TOOLS } from "../src/mcp/registry";
import { DEFAULT_MAX_ITEMS, DEFAULT_MAX_LENGTH, limitInput } from "../src/mcp/input-limits";
import { MAX_N_RESULTS } from "../src/shared/constants";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { coerceToolParameters, toolParameterProblem } from "../src/shared/parameters";
import type { Env } from "../src/types";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { tapDb, tapConnections } from "./helpers/spy-db";
import { dbOf } from "../src/db";

let t: TestDb;
let restoreEmbedder: () => void;
before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
  restoreEmbedder = setEmbedderForTests(async () => Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));
});
after(async () => { restoreEmbedder(); await t.stop(); });
beforeEach(async () => {
  await t.db.exec(`TRUNCATE observations, entities, embeddings, threads, identity, context_entries RESTART IDENTITY CASCADE`);
});

const count = async () => Number((await t.db.query<{ n: string }>(`SELECT COUNT(*) AS n FROM observations`)).rows[0].n);
const tool = (name: string) => TOOLS.find((x) => x.name === name)!;

// --- observations are checked before the first write ---

test("an observation that is empty, blank or not text refuses the whole write, says which, and writes nothing", async () => {
  for (const bad of [["fine", "", "also fine"], ["fine", "   \n"], ["fine", 7], [null], [{ text: "x" }], [["nested"]]]) {
    const reply = await handleMindWrite(t.env, { type: "observation", entity_name: "Tova", observations: bad });
    assert.match(reply, /^Error: observation \d+ is empty or is not text\. Each one needs words of its own\. Nothing was written\.$/, JSON.stringify(bad));
  }
  assert.equal(await count(), 0);
  assert.equal((await t.db.query(`SELECT 1 FROM entities`)).rows.length, 0, "and no entity was made for it");
  // The same on the entity path.
  const entity = await handleMindWrite(t.env, { type: "entity", name: "Linnet", observations: ["a", ""] });
  assert.match(entity, /^Error: observation 2 is empty or is not text\. Each one needs words of its own\. Nothing was written\.$/);
  assert.equal(await count(), 0);
  // A thing that is not a list at all.
  assert.match(await handleMindWrite(t.env, { type: "observation", entity_name: "Tova", observations: { a: 1 } }), /must be an array of strings/);
  assert.match(await handleMindWrite(t.env, { type: "observation", entity_name: "Tova", observations: 5 }), /must be an array of strings/);
});

test("what minds send is still taken: a JSON array in a string, and a plain string as one observation, on both paths", async () => {
  assert.match(await handleMindWrite(t.env, { type: "observation", entity_name: "Tova", observations: '["one","two"]' }), /Added 2 observations/);
  assert.match(await handleMindWrite(t.env, { type: "observation", entity_name: "Tova", observations: "just one" }), /Added 1 observation /);
  assert.match(await handleMindWrite(t.env, { type: "entity", name: "Linnet", observations: '["a","b"]' }), /created\/updated with 2 observations/);
  // On the entity path a plain string used to be dropped without a word; it is the one observation it looks like.
  assert.match(await handleMindWrite(t.env, { type: "entity", name: "Birch", observations: "tall and pale" }), /created\/updated with 1 observation /);
  assert.equal(await count(), 6);
  // A JSON string that opens like a list but is not one is one observation too, as on the observation path.
  assert.match(await handleMindWrite(t.env, { type: "observation", entity_name: "Tova", observations: "[not json" }), /Added 1 observation /);
  // And an entity with none is an entity with none.
  assert.match(await handleMindWrite(t.env, { type: "entity", name: "Empty" }), /created\/updated with 0 observations/);
});

test("a write that fails part-way for any reason says which observations were kept", async () => {
  // A trigger refuses the third, with an error that is not a CHECK (SQLSTATE P0001).
  await t.db.exec(`
    CREATE OR REPLACE FUNCTION refuse_boom() RETURNS TRIGGER AS $$
    BEGIN IF NEW.content = 'boom' THEN RAISE EXCEPTION 'the disk is on fire'; END IF; RETURN NEW; END;
    $$ LANGUAGE plpgsql;
    CREATE TRIGGER refuse_boom BEFORE INSERT ON observations FOR EACH ROW EXECUTE FUNCTION refuse_boom();
  `);
  try {
    await assert.rejects(
      handleMindWrite(t.env, { type: "observation", entity_name: "Tova", observations: ["one", "two", "boom", "four"] }),
      (e: Error) => {
        // The accepted sentence, whole; the database's own words are not repeated to the mind.
        assert.equal(e.message, "it stopped partway. Observation ids 1, 2 were kept before it; nothing after them was written. Add the rest again.");
        return true;
      },
    );
    assert.equal(await count(), 2);
    // The first failing: nothing was kept, so nothing is said.
    await assert.rejects(handleMindWrite(t.env, { type: "observation", entity_name: "Tova", observations: ["boom"] }), (e: Error) => !/kept before it|stopped partway/.test(e.message));
  } finally {
    await t.db.exec(`DROP TRIGGER refuse_boom ON observations; DROP FUNCTION refuse_boom()`);
  }
});

// --- ceilings in the schemas ---

test("every string and array in a tool's schema has a ceiling, and the ones that matter have the named ones", () => {
  const missing: string[] = [];
  const walk = (schema: Record<string, unknown>, path: string) => {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (types.includes("string") && !Array.isArray(schema.enum) && typeof schema.maxLength !== "number") missing.push(`${path} maxLength`);
    if (types.includes("array") && typeof schema.maxItems !== "number") missing.push(`${path} maxItems`);
    if (schema.items && typeof schema.items === "object") walk(schema.items as Record<string, unknown>, `${path}[]`);
    for (const [name, child] of Object.entries((schema.properties ?? {}) as Record<string, Record<string, unknown>>)) walk(child, `${path}.${name}`);
  };
  for (const x of TOOLS) walk(x.inputSchema, x.name);
  assert.deepEqual(missing, []);

  const write = tool("mind_write").inputSchema.properties as Record<string, Record<string, unknown>>;
  assert.equal(write.observations.maxItems, 100);
  assert.equal((write.observations.items as Record<string, unknown>).maxLength, 20_000);
  assert.equal(write.entry.maxLength, 200_000);
  assert.equal(write.name.maxLength, 500);
  const episode = tool("episode_record").inputSchema.properties as Record<string, Record<string, unknown>>;
  for (const [name, items] of [["facets", 100], ["who", 100], ["felt", 50], ["links", 100]] as const) assert.equal(episode[name].maxItems, items, name);
  assert.equal((tool("ritual_tend").inputSchema.properties as Record<string, Record<string, unknown>>).ids.maxItems, 200);
  // A ceiling a schema declares itself is kept, and applying them again changes nothing.
  const own = { inputSchema: { type: "object", properties: { note: { type: "string", maxLength: 7 }, list: { type: "array", items: { type: "string" } } } } };
  limitInput(limitInput(own));
  assert.equal((own.inputSchema.properties.note as Record<string, unknown>).maxLength, 7);
  assert.equal((own.inputSchema.properties.list as Record<string, unknown>).maxItems, DEFAULT_MAX_ITEMS);
  assert.equal(((own.inputSchema.properties.list as Record<string, unknown>).items as Record<string, unknown>).maxLength, DEFAULT_MAX_LENGTH);
});

test("the parameter check refuses a string or an array past its ceiling, names the property and the limit, and never the value", () => {
  const schema = tool("mind_write").inputSchema;
  const long = "SECRET-WORDS ".repeat(2000); // 26,000 characters
  const tooLongObservation = toolParameterProblem(schema, coerceToolParameters(schema, { type: "observation", entity_name: "Tova", observations: [long] }));
  assert.equal(tooLongObservation, "arguments.observations[0] is too long (the most is 20,000 characters)");
  const tooMany = toolParameterProblem(schema, { type: "observation", entity_name: "Tova", observations: Array.from({ length: 101 }, () => "x") });
  assert.equal(tooMany, "arguments.observations has too many items (the most is 100)");
  const longName = toolParameterProblem(schema, { type: "entity", name: "n".repeat(501) });
  assert.equal(longName, "arguments.name is too long (the most is 500 characters)");
  assert.equal(toolParameterProblem(schema, { type: "observation", entity_name: "Tova", observations: Array.from({ length: 100 }, () => "x".repeat(20_000)) }), null, "the ceilings themselves are allowed");
  assert.ok(!String(tooLongObservation).includes("SECRET"));
  // Nested: an episode's facets.
  const episode = tool("episode_record").inputSchema;
  assert.equal(toolParameterProblem(episode, { title: "t", facets: Array.from({ length: 101 }, () => ({ about: "Tova", note: "x" })) }), "arguments.facets has too many items (the most is 100)");
  assert.equal(toolParameterProblem(episode, { title: "t", facets: [{ about: "Tova", note: "x".repeat(50_001) }] }), "arguments.facets[0].note is too long (the most is 20,000 characters)");
});

test("over the wire: a tool call past a ceiling is refused with nothing written", async () => {
  const call = (args: Record<string, unknown>) => handleMcpProtocolRequest(
    new Request("http://mind/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "mind_write", arguments: args } }) }),
    t.env, { serverName: "t", serverVersion: "0", tools: TOOLS, toolHandlers: mcpToolHandlers },
  ).then((r) => r.json() as Promise<{ result: { content: Array<{ text: string }> } }>);
  const out = await call({ type: "observation", entity_name: "Tova", observations: Array.from({ length: 101 }, (_, i) => `observation ${i}`) });
  assert.equal(out.result.content[0].text, "mind_write: arguments.observations has too many items (the most is 100). Nothing was written.");
  assert.equal(await count(), 0);
});

// --- n_results ---

test("n_results is cut to 50, not refused", async () => {
  assert.equal(MAX_N_RESULTS, 50);
  const asked: number[] = [];
  // How many each half of the search asked for: $2 of the nearest-neighbour SELECT and of the word search is the topK.
  const note = (sql: string, params?: readonly unknown[]) => { if (/FROM embeddings e\b/.test(sql) && /LIMIT \$2/.test(sql)) asked.push(Number(params?.[1])); };
  const env = {
    ...t.env,
    DB_OVERRIDE: tapConnections(tapDb(dbOf(t.env), note), note),
  } as unknown as Env;
  await handleMindSearch(env, { query: "the rowan", n_results: 5000 });
  assert.ok(asked.length > 0);
  assert.ok(Math.max(...asked) <= MAX_N_RESULTS * 3, `topK asked: ${asked.join(", ")}`);
  asked.length = 0;
  await handleMindSearch(env, { query: "the rowan", n_results: 2 });
  assert.ok(Math.max(...asked) < 20);
});

// --- HTTP ---

const ROUTES: Array<[string, string, string]> = [
  ["POST", "/api/observations/bulk", "bulk observations"],
  ["POST", "/api/context", "context create"],
  ["PUT", "/api/context/ctx-1", "context update"],
  ["POST", "/api/spine/identity", "identity create"],
  ["PUT", "/api/spine/identity/texture.garden", "identity update"],
  ["POST", "/api/active/threads", "thread open"],
  ["POST", "/api/active/threads/th-1/resolve", "thread resolve"],
  ["PUT", "/api/active/threads/th-1", "thread update"],
];

test("an HTTP body that is not JSON, or not an object, is a 400 that says nothing of what was sent", async () => {
  const env = { ...t.env, MIND_API_KEY: "test-key" } as unknown as Env;
  const handlers = { handleApiBulkObservations, handleApiContext, handleApiIdentity, handleApiThreads } as never;
  const send = (method: string, path: string, body: string) =>
    routeRequest(new Request(`http://mind${path}`, { method, body, headers: { Authorization: "Bearer test-key", "Content-Type": "application/json" } }), env, handlers);
  for (const [method, path, label] of ROUTES) {
    for (const body of ["{not json PRIVATE-WORDS", "[1,2,3]", '"PRIVATE-WORDS"', "null"]) {
      const res = await send(method, path, body);
      assert.equal(res.status, 400, `${label}: ${body}`);
      const text = await res.text();
      assert.match(text, /body must be (valid JSON|a JSON object)/, label);
      assert.ok(!text.includes("PRIVATE"), `${label} echoed the body`);
    }
  }
});

// --- what the caller is not shown ---

const real = console.error;
let logged: string[] = [];
beforeEach(() => { logged = []; console.error = (...a: unknown[]) => { logged.push(a.join(" ")); }; });
afterEach(() => { console.error = real; });

test("a failure inside a handler is logged on the server (its class, not its message) and the caller is told nothing of it", async () => {
  const env = { ...t.env, MIND_API_KEY: "test-key" } as unknown as Env;
  const handlers = { handleApiContext: async () => { throw new Error('relation "secret_table" does not exist (postgres://user:pw@host/db)'); } } as never;
  const res = await routeRequest(new Request("http://mind/api/context", { headers: { Authorization: "Bearer test-key" } }), env, handlers);
  assert.equal(res.status, 500);
  const text = await res.text();
  assert.ok(!text.includes("secret_table") && !text.includes("postgres://") && !text.includes("pw@"), text);
  assert.match(text, /server log/);
  // The log has the class and the request, not the message (it can carry SQL, a connection string or a row).
  assert.ok(!logged.some((l) => l.includes("secret_table") || l.includes("postgres://")), logged.join("\n"));
  assert.ok(logged.some((l) => /failed \(exception\)/.test(l)), "the class is in the log");
  assert.ok(logged.some((l) => l.includes("GET /api/context")), logged.join("\n"));
});
