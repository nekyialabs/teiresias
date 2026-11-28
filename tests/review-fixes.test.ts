// Fixes from the review of part A: bulk operations that take their locks in one
// order, ceilings counted in code points and applied to HTTP bodies, the retention thin in chunks, and a text the
// embedder will not take costing only its own row in the re-embed.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { handleApiBulkObservations } from "../src/http/handlers/bulk-observations";
import { handleApiContext } from "../src/http/handlers/context";
import { thinTickRows } from "../src/daemon/drives";
import { reembedRows } from "../src/daemon/reembed";
import { runEmbeddingBackfill } from "../src/daemon/embedding-backfill";
import { handleMindWrite } from "../src/tools/mind/write";
import { routeRequest } from "../src/http/router";
import { handleMcpProtocolRequest } from "../src/mcp/protocol";
import { mcpToolHandlers, TOOLS } from "../src/mcp/registry";
import { workersProvider, type EmbeddingProvider } from "../src/shared/embedding-providers";
import { setEmbeddingProvidersForTests } from "../src/shared/mind-helpers";
import { MAX_BODY_CHARS, characterCount, toolParameterProblem } from "../src/shared/parameters";
import { getPool } from "../src/pool";
import type { Env } from "../src/types";
import { tagForTests } from "./helpers/tag";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { dbOf } from "../src/db";
import { vectorRestamp, vectorUpsert } from "../src/vectors";
import { tapDb } from "./helpers/spy-db";

let t: TestDb;
let restore: () => void;
let failEmbeds = false;
const axis0 = () => tagForTests(Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));
const provider: EmbeddingProvider = {
  model: workersProvider.model,
  async embed(_env, texts) {
    if (failEmbeds) throw new Error("Workers AI said no");
    return texts.map(axis0);
  },
};
before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
});
after(async () => t.stop());
beforeEach(async () => {
  failEmbeds = false;
  restore = setEmbeddingProvidersForTests({ workers: provider });
  await t.db.exec(`TRUNCATE images, observations, entities, embeddings, drive_states, context_entries RESTART IDENTITY CASCADE`);
});
afterEach(() => restore());

const rows = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await t.db.query<T>(sql, params)).rows;
const real = { error: console.error, log: console.log };
beforeEach(() => { console.error = () => {}; console.log = () => {}; });
afterEach(() => { console.error = real.error; console.log = real.log; });

// --- bulk ---

test("bulk delete takes its locks in ascending id order, each id once, however it was asked", async () => {
  const entity = Number((await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Garden', 'concept') RETURNING id`))[0].id);
  for (const c of ["a", "b", "c"]) await t.db.query(`INSERT INTO observations (entity_id, content, written_by, known_as) VALUES ($1, $2, 'self', 'lived')`, [entity, c]);
  await t.db.exec(`
    CREATE TABLE IF NOT EXISTS delete_order (id INTEGER);
    CREATE OR REPLACE FUNCTION log_delete() RETURNS TRIGGER AS $$ BEGIN INSERT INTO delete_order VALUES (OLD.id); RETURN OLD; END; $$ LANGUAGE plpgsql;
    CREATE TRIGGER log_delete BEFORE DELETE ON observations FOR EACH ROW EXECUTE FUNCTION log_delete();
  `);
  try {
    const res = await handleApiBulkObservations(new Request("http://mind/api/observations/bulk", { method: "POST", body: JSON.stringify({ action: "delete", ids: [3, 1, 2, 3, 1] }) }), t.env);
    assert.deepEqual(await res.json(), { deleted: 3 });
    assert.deepEqual((await rows<{ id: number }>(`SELECT id FROM delete_order`)).map((r) => r.id), [1, 2, 3]);
  } finally {
    await t.db.exec(`DROP TRIGGER log_delete ON observations; DROP FUNCTION log_delete(); DROP TABLE delete_order`);
  }
});

// --- ceilings ---

test("ceilings count code points, as JSON Schema does: an emoji is one character", () => {
  assert.equal(characterCount("a\u{1F33F}b"), 3);
  const schema = TOOLS.find((x) => x.name === "mind_write")!.inputSchema;
  const emoji = (n: number) => "\u{1F33F}".repeat(n); // two UTF-16 units each
  assert.equal(toolParameterProblem(schema, { type: "observation", entity_name: "M", observations: [emoji(20_000)] }), null, "20,000 emoji are 20,000 characters");
  assert.equal(toolParameterProblem(schema, { type: "observation", entity_name: "M", observations: [emoji(20_001)] }), "arguments.observations[0] is too long (the most is 20,000 characters)");
  assert.equal(toolParameterProblem(schema, { type: "entity", name: emoji(500) }), null);
  assert.equal(toolParameterProblem(schema, { type: "entity", name: emoji(501) }), "arguments.name is too long (the most is 500 characters)");
});

test("over the wire, an observation of 20,000 emoji is taken", async () => {
  const call = (args: Record<string, unknown>) => handleMcpProtocolRequest(
    new Request("http://mind/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "mind_write", arguments: args } }) }),
    t.env, { serverName: "t", serverVersion: "0", tools: TOOLS, toolHandlers: mcpToolHandlers },
  ).then((r) => r.json() as Promise<{ result: { content: Array<{ text: string }> } }>);
  const out = await call({ type: "observation", entity_name: "Maud", observations: ["\u{1F33F}".repeat(20_000)] });
  assert.match(out.result.content[0].text, /^Added 1 observation/);
});

test("HTTP writes have the same ceilings as the tools, by field name, and a body cap", async () => {
  const env = { ...t.env, MIND_API_KEY: "test-key" } as unknown as Env;
  const handlers = { handleApiContext } as never;
  const post = (body: string) => routeRequest(new Request("http://mind/api/context", { method: "POST", body, headers: { Authorization: "Bearer test-key" } }), env, handlers);

  const long = await post(JSON.stringify({ scope: "s", content: "x".repeat(50_001) }));
  assert.equal(long.status, 400);
  assert.match(await long.text(), /body\.content is too long \(the most is 50,000 characters\)/);
  const emojis = await post(JSON.stringify({ scope: "s", content: "\u{1F33F}".repeat(50_000) }));
  assert.equal(emojis.status, 201, "50,000 emoji are 50,000 characters");
  const many = await post(JSON.stringify({ scope: "s", content: "x", links: Array.from({ length: 101 }, () => "l") }));
  assert.equal(many.status, 400);
  assert.match(await many.text(), /body\.links has too many items \(the most is 100\)/);
  const huge = await post(JSON.stringify({ scope: "s", content: "x", filler: "y".repeat(MAX_BODY_CHARS) }));
  assert.equal(huge.status, 400);
  assert.match(await huge.text(), /body is too large \(at most 1,000,000 characters\)/);
});

// --- the retention thin ---

test("the drive retention thin deletes in chunks, oldest first, within a time cap", async () => {
  const now = new Date("2026-10-25T00:00:00Z");
  for (let i = 0; i < 10; i++) {
    await t.db.query(`INSERT INTO drive_states (state_type, level, source, created_at) VALUES ('drive:seeking', 0.5, 'tick', $1)`, [new Date(now.getTime() - (100 + i) * 86_400_000).toISOString()]);
  }
  await t.db.query(`INSERT INTO drive_states (state_type, level, source, created_at) VALUES ('drive:seeking', 0.5, 'tick', $1)`, [new Date(now.getTime() - 5 * 86_400_000).toISOString()]);
  await t.db.query(`INSERT INTO drive_states (state_type, level, source, created_at) VALUES ('drive:seeking', 0.5, 'perceive', $1)`, [new Date(now.getTime() - 200 * 86_400_000).toISOString()]);
  const statements: string[] = [];
  const env = { ...t.env, DB_OVERRIDE: tapDb(dbOf(t.env), (sql) => { statements.push(sql); }) } as unknown as Env;

  // A time cap of nothing: one chunk, and the rest waits for the next tick.
  assert.equal(await thinTickRows(env, now, 4, 0), 4);
  assert.equal((await rows(`SELECT 1 FROM drive_states WHERE source = 'tick'`)).length, 7);
  // With time: the rest, in chunks (4, 4, 2).
  statements.length = 0;
  assert.equal(await thinTickRows(env, now, 4), 6);
  assert.equal(statements.length, 2, "6 left: a chunk of 4, then a chunk of 2 that ends it");
  const left = await rows<{ source: string }>(`SELECT source FROM drive_states ORDER BY id`);
  assert.deepEqual(left.map((r) => r.source).sort(), ["perceive", "tick"], "the recent tick sample and the non-tick sample stay");
  assert.equal(await thinTickRows(env, now), 0);
});

// --- re-embed ---

test("a text the embedder will not take costs its own row in the re-embed: the others are written, and the batch is not stuck", async () => {
  const entity = Number((await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Garden', 'concept') RETURNING id`))[0].id);
  for (const c of ["good one", "poison", "good two"]) {
    const id = Number((await rows<{ id: number }>(`INSERT INTO observations (entity_id, content, written_by, known_as) VALUES ($1, $2, 'self', 'lived') RETURNING id`, [entity, c]))[0].id);
    await vectorUpsert(dbOf(t.env), [{ id: `obs-${entity}-${id}`, values: axis0(), model: "some-old-model", metadata: { source: "observation", entity: "Garden", content: c } }]);
  }
  await t.db.query(`UPDATE embeddings SET content = metadata->>'content'`);
  const result = await reembedRows(getPool(t.env.POSTGRES.connectionString), {
    targetModel: workersProvider.model,
    batchSize: 16,
    embed: async (texts) => texts.map((text) => (text.includes("poison") ? null : axis0())),
    restamp: (items) => vectorRestamp(dbOf(t.env), items),
  });
  assert.equal(result.failed, 1);
  assert.equal(Object.values(result.written).reduce((n, x) => n + x, 0), 2);
  const models = await rows<{ content: string; embedding_model: string }>(`SELECT content, embedding_model FROM embeddings ORDER BY content`);
  assert.deepEqual(models.map((m) => [m.content, m.embedding_model === workersProvider.model]), [["good one", true], ["good two", true], ["poison", false]]);
});

test("it is the same through the backfill, with the real batch path: a provider that refuses one text of a batch", async () => {
  restore();
  restore = setEmbeddingProvidersForTests({
    workers: { model: workersProvider.model, async embed(_env, texts) {
      if (texts.length > 1 || texts[0].includes("poison")) throw Object.assign(new Error("HTTP 500"), { status: 500 });
      return texts.map(axis0);
    } },
  });
  await t.db.query(`INSERT INTO embeddings (id, source_type, source_id, embedding, content, embedding_model) VALUES ('journal-1', 'journal', 1, $1, 'a', 'old'), ('journal-2', 'journal', 2, $1, 'poison', 'old'), ('journal-3', 'journal', 3, $1, 'c', 'old')`, [`[${axis0().join(",")}]`]);
  await t.db.query(`INSERT INTO journals (id, entry_date, content) VALUES (1, '2026-10-01', 'a'), (2, '2026-10-01', 'poison'), (3, '2026-10-01', 'c')`);
  const result = await runEmbeddingBackfill(t.env);
  assert.ok(result.failed >= 1);
  const ok = await rows<{ id: string }>(`SELECT id FROM embeddings WHERE embedding_model = $1 AND id LIKE 'journal-%' ORDER BY id`, [workersProvider.model]);
  assert.deepEqual(ok.map((r) => r.id), ["journal-1", "journal-3"]);
});
