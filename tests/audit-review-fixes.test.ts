// Review of the audit fixes: field-name limits by own key, HTTP rename collisions, the embed-budget words reaching the mind.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { handleApiEntities } from "../src/http/handlers/entities";
import { routeRequest } from "../src/http/router";
import { arrayLimitFor, stringLimitFor, DEFAULT_MAX_ITEMS, DEFAULT_MAX_LENGTH } from "../src/mcp/input-limits";
import { handleMcpProtocolRequest } from "../src/mcp/protocol";
import { EmbedBudgetExhausted } from "../src/shared/embed-budget";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import type { Env } from "../src/types";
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
after(async () => { restoreEmbedder(); await t.stop(); });
beforeEach(async () => {
  await t.db.exec(`TRUNCATE observations, entities, people, nodes, relations, relational_state, affect, embeddings RESTART IDENTITY CASCADE`);
});

const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> => (await t.db.query<T>(sql, params)).rows;

test("a field called constructor, toString or __proto__ gets the default ceiling, not a function", () => {
  for (const key of ["constructor", "toString", "__proto__", "hasOwnProperty", "valueOf"]) {
    assert.equal(stringLimitFor(key), DEFAULT_MAX_LENGTH, key);
    assert.equal(arrayLimitFor(key), DEFAULT_MAX_ITEMS, key);
  }
  assert.equal(stringLimitFor("observations"), 20_000);
  assert.equal(arrayLimitFor("observations"), 100);
});

test("PUT /api/entities/:id onto a taken name is a 409 with nothing written; a plain rename still moves relations", async () => {
  const [a, b] = [(await q<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Alder', 'concept') RETURNING id`))[0].id,
    (await q<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Birch', 'concept') RETURNING id`))[0].id];
  await q(`INSERT INTO relations (from_entity, to_entity, relation_type) VALUES ('Alder', 'Birch', 'knows')`);
  const put = (id: number, body: unknown) => routeRequest(new Request(`http://mind/api/entities/${id}`, {
    method: "PUT", body: JSON.stringify(body), headers: { Authorization: "Bearer test-key", "Content-Type": "application/json" },
  }), env, { handleApiEntities } as never);

  const clash = await put(a, { name: "Birch", entity_type: "person" });
  assert.equal(clash.status, 409);
  assert.match((await clash.json() as { error: string }).error, /already another entity's/);
  assert.deepEqual(await q(`SELECT name, entity_type FROM entities ORDER BY id`), [{ name: "Alder", entity_type: "concept" }, { name: "Birch", entity_type: "concept" }]);
  assert.deepEqual(await q(`SELECT from_entity, to_entity FROM relations`), [{ from_entity: "Alder", to_entity: "Birch" }]);

  const ok = await put(a, { name: "Elder" });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { id: a, name: "Elder" });
  assert.deepEqual(await q(`SELECT from_entity, from_entity_id, to_entity_id FROM relations`), [{ from_entity: "Elder", from_entity_id: a, to_entity_id: b }]);
  assert.equal((await put(999999, { name: "Nobody" })).status, 404);
});

test("the embed-budget words reach the mind, and another error's message still does not", async () => {
  const SECRET = "what I only told the garden";
  const handlers = {
    budget: async () => { throw new EmbedBudgetExhausted(); },
    boom: async () => { throw new Error(SECRET); },
  };
  const call = async (name: string) => ((await (await handleMcpProtocolRequest(
    new Request("http://mind/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: {} } }) }),
    env, { serverName: "t", serverVersion: "0", tools: [], toolHandlers: handlers },
  )).json()) as { result: { content: Array<{ text: string }> } }).result.content[0].text;
  const realError = console.error; console.error = () => {};
  try {
    assert.match(await call("budget"), /^budget failed: This call has used up its time for embedding/);
    assert.doesNotMatch(await call("boom"), new RegExp(SECRET));
  } finally { console.error = realError; }
});
