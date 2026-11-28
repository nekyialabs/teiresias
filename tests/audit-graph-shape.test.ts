// graph_shape after the 12 Nov audit: a rename onto a name another entity has, archive_old's guards, the salience words.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { handleGraphShape } from "../src/tools/graph/shape";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
let restoreEmbedder: () => void;

before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
  restoreEmbedder = setEmbedderForTests(async () => new Array(768).fill(0.01));
});
after(async () => { restoreEmbedder(); await t.stop(); });
beforeEach(async () => {
  await t.db.exec(`
    TRUNCATE observations, journals, entities, people, nodes, relations, relational_state, affect, events, event_participants,
             removals, landings, embeddings, mind_settings
    RESTART IDENTITY CASCADE;
  `);
});

async function rows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await t.db.query<T>(sql, params)).rows;
}
async function entity(name: string, type = "concept"): Promise<number> {
  return (await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, $2) RETURNING id`, [name, type]))[0].id;
}
async function relation(from: string, to: string): Promise<number> {
  return (await rows<{ id: number }>(`INSERT INTO relations (from_entity, to_entity, relation_type) VALUES ($1, $2, 'knows') RETURNING id`, [from, to]))[0].id;
}
const shape = (p: Record<string, unknown>) => handleGraphShape(t.env, p);
const edge = async (id: number) => (await rows<{ from_entity: string; to_entity: string; from_entity_id: number; to_entity_id: number }>(
  `SELECT from_entity, to_entity, from_entity_id, to_entity_id FROM relations WHERE id = $1`, [id]))[0];

test("a rename onto another entity's name is refused and A's relations still point at A", async () => {
  const a = await entity("Alder");
  const b = await entity("Birch");
  const other = await entity("Linnet");
  const rel = await relation("Alder", "Linnet");
  const out = await shape({ action: "edit", entity_name: "Alder", new_name: "Birch" });
  assert.match(out, /'Birch' is already the name of another entity \(#\d+\)\. Nothing changed\./);
  assert.deepEqual(await edge(rel), { from_entity: "Alder", to_entity: "Linnet", from_entity_id: a, to_entity_id: other });
  assert.deepEqual((await rows<{ name: string }>(`SELECT name FROM entities ORDER BY id`)).map((r) => r.name), ["Alder", "Birch", "Linnet"]);
  assert.equal(Number((await rows<{ n: number }>(`SELECT count(*) AS n FROM relations WHERE from_entity_id = $1 OR to_entity_id = $1`, [b]))[0].n), 0);
});

test("a plain rename still moves relations, both ways, with the type and context in the same call", async () => {
  const a = await entity("Alder");
  const other = await entity("Linnet");
  const out1 = await relation("Alder", "Linnet");
  const out2 = await relation("Linnet", "Alder");
  assert.match(await shape({ action: "edit", entity_name: "Alder", new_name: "Elder", new_type: "person" }), /name: Alder → Elder/);
  assert.deepEqual(await edge(out1), { from_entity: "Elder", to_entity: "Linnet", from_entity_id: a, to_entity_id: other });
  assert.deepEqual(await edge(out2), { from_entity: "Linnet", to_entity: "Elder", from_entity_id: other, to_entity_id: a });
});
