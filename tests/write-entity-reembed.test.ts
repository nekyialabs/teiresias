// Review 2026-09-29 item 12c and 12d. (c) mind_write type='entity' on an
// existing entity, with entity_type or context left out, re-embedded it as
// "<name> is a concept. Context: default" although the row kept its own type
// and context. The vector is built from the stored row now. (d) mind_write's
// reply names the ids of the observations it added.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { handleMindWrite } from "../src/tools/mind/write";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
let restoreEmbedder: () => void;
let embedded: string[] = [];

before(async () => {
  restoreEmbedder = setEmbedderForTests(async (_env, text) => {
    embedded.push(text);
    return Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0));
  });
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
});

after(async () => {
  restoreEmbedder();
  await t.stop();
});

beforeEach(async () => {
  await t.db.exec(`TRUNCATE observations, entities, embeddings, affect RESTART IDENTITY CASCADE`);
  embedded = [];
});

async function entityVector(name: string): Promise<Record<string, unknown> | undefined> {
  const [row] = (await t.db.query<{ metadata: Record<string, unknown> }>(`
    SELECT v.metadata FROM embeddings v JOIN entities e ON v.id = 'entity-' || e.id WHERE e.name = $1
  `, [name])).rows;
  return row?.metadata;
}

test("a new entity is embedded with the type and context it was given", async () => {
  await handleMindWrite(t.env, { type: "entity", name: "Maud", entity_type: "person", context: "relational-models", observations: ["my person"] });
  assert.ok(embedded.includes("Maud is a person. Context: relational-models"));
});

test("an existing entity written again without entity_type or context keeps its own in the vector", async () => {
  await handleMindWrite(t.env, { type: "entity", name: "Maud", entity_type: "person", context: "relational-models", observations: ["my person"] });
  embedded = [];
  await handleMindWrite(t.env, { type: "entity", name: "Maud", observations: ["laughs at ducks"] });

  assert.ok(embedded.includes("Maud is a person. Context: relational-models"), embedded.join(" | "));
  assert.ok(!embedded.some((s) => s.includes("is a concept")), "never re-embedded as a concept");
  const meta = await entityVector("Maud");
  if (meta) {
    assert.equal(meta.entity_type, "person");
    assert.equal(meta.context, "relational-models");
  }
  const [row] = (await t.db.query<{ entity_type: string; primary_context: string }>(
    `SELECT entity_type, primary_context FROM entities WHERE name = 'Maud'`)).rows;
  assert.deepEqual(row, { entity_type: "person", primary_context: "relational-models" }, "the row is as it was");
});

test("a different type named on an existing entity does not change the row, and the vector follows the row", async () => {
  await handleMindWrite(t.env, { type: "entity", name: "Linnet", entity_type: "person", observations: ["a cat"] });
  embedded = [];
  await handleMindWrite(t.env, { type: "entity", name: "Linnet", entity_type: "object", observations: ["orange"] });
  assert.ok(embedded.includes("Linnet is a person. Context: default"), embedded.join(" | "));
});

test("mind_write names the ids of the observations it added", async () => {
  const one = await handleMindWrite(t.env, { type: "observation", entity_name: "Maud", observations: ["likes the rain"] });
  const two = await handleMindWrite(t.env, { type: "observation", entity_name: "Maud", observations: ["reads late", "drinks tea"] });
  const entity = await handleMindWrite(t.env, { type: "entity", name: "Linnet", entity_type: "person", observations: ["a cat", "orange"] });
  const ids = (await t.db.query<{ id: number; content: string }>(`SELECT id, content FROM observations ORDER BY id`)).rows;
  const id = (c: string) => ids.find((r) => r.content === c)!.id;

  const endsWith = (s: string, tail: string) => assert.ok(s.includes(`${tail} (`), `${s} names ${tail}, then the count`);
  endsWith(one, `: observation id ${id("likes the rain")}`);
  endsWith(two, `: observation ids ${id("reads late")}, ${id("drinks tea")}`);
  endsWith(entity, `: observation ids ${id("a cat")}, ${id("orange")}`);

  const none = await handleMindWrite(t.env, { type: "entity", name: "Empty", entity_type: "concept", observations: [] });
  assert.equal(none, "Entity 'Empty' created/updated with 0 observations (vectorized)", "no ids when nothing was added");
});
