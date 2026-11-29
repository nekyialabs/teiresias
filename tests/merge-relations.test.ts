// Bug 24 (Corin, 21 Oct, after a dedupe of 13 merges): graph_shape merge
// moved the source's relations to the survivor by name, so a relation the two
// had with each other became a self-link (vault-search → vault-search,
// mentions), and a relation each had to the same third entity was there twice.
// A merge now drops both, recorded, and says so; a merge with neither reads as
// it always did.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { handleGraphShape } from "../src/tools/graph/shape";
import { mergeEntities } from "../src/shared/surgery";
import { startTestDb, type TestDb } from "./helpers/test-db";
import { MERGE_RELATIONS_DROPPED } from "../src/voice/graph";

let t: TestDb;

before(async () => {
  t = await startTestDb();
});

after(async () => {
  await t.stop();
});

beforeEach(async () => {
  await t.db.exec(`
    TRUNCATE observations, entities, people, nodes, relations, removals, embeddings RESTART IDENTITY CASCADE;
  `);
});

async function entity(name: string, type = "concept"): Promise<number> {
  return (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, $2) RETURNING id`, [name, type])).rows[0].id;
}

async function relate(from: string, to: string, type: string): Promise<void> {
  await t.db.query(`INSERT INTO relations (from_entity, to_entity, relation_type) VALUES ($1, $2, $3)`, [from, to, type]);
}

const relations = async () =>
  (await t.db.query<{ id: number; from_entity: string; to_entity: string; relation_type: string }>(
    `SELECT id, from_entity, to_entity, relation_type FROM relations ORDER BY id`)).rows
    .map((r) => `${r.from_entity} -${r.relation_type}-> ${r.to_entity}`);

test("a relation between the two goes, either way round, and is recorded; nothing joins the survivor to itself", async () => {
  const from = await entity("vault search");
  const into = await entity("vault-search");
  await relate("vault search", "vault-search", "mentions");
  await relate("vault-search", "vault search", "part_of");
  await relate("vault search", "Mind", "part_of");
  await entity("Mind");

  const r = await mergeEntities(t.env, from, into, "self");
  assert.equal(r.status, "merged");
  assert.ok(r.status === "merged" && r.relationsBetween === 2 && r.relationsDuplicate === 0);
  assert.deepEqual(await relations(), ["vault-search -part_of-> Mind"]);
  // Kept as the merge's own rows (round 2, fix 20): they went with the merge, and "since you landed" does not count them.
  const removed = (await t.db.query<{ n: number }>(`SELECT COALESCE(SUM(n_rows), 0)::int AS n FROM removals WHERE table_name = 'merged_relations'`)).rows[0].n;
  assert.equal(removed, 2);
});

test("a relation each had to the same third is kept once, the oldest; a different type is not a duplicate", async () => {
  const from = await entity("Mochi cat");
  const into = await entity("Mochi");
  await entity("Tova", "person");
  await relate("Mochi", "Tova", "lives_with");
  await relate("Mochi cat", "Tova", "lives_with");
  await relate("Mochi cat", "Tova", "naps_on");
  await relate("Tova", "Mochi cat", "feeds");

  const r = await mergeEntities(t.env, from, into, "self");
  assert.ok(r.status === "merged" && r.relationsBetween === 0 && r.relationsDuplicate === 1);
  const kept = (await t.db.query<{ id: number }>(`SELECT id FROM relations WHERE relation_type = 'lives_with'`)).rows;
  assert.deepEqual(kept.map((k) => k.id), [1], "the oldest stays");
  assert.deepEqual(await relations(), ["Mochi -lives_with-> Tova", "Mochi -naps_on-> Tova", "Tova -feeds-> Mochi"]);
});

test("only what the merge makes goes: a self-link either had stays, a pair the survivor already had twice stays, a copy in another store stays", async () => {
  const from = await entity("Mochi cat");
  const into = await entity("Mochi");
  await entity("Tova", "person");
  await relate("Mochi", "Mochi", "is");
  await relate("Mochi cat", "Mochi cat", "chases");
  await relate("Mochi", "Tova", "loves");
  await relate("Mochi", "Tova", "loves");
  await relate("Mochi", "Tova", "lives_with");
  await t.db.query(`INSERT INTO relations (from_entity, to_entity, relation_type, store_in) VALUES ('Mochi cat', 'Tova', 'lives_with', 'private')`);

  const r = await mergeEntities(t.env, from, into, "self");
  assert.ok(r.status === "merged" && r.relationsBetween === 0 && r.relationsDuplicate === 0, JSON.stringify(r));
  assert.deepEqual(await relations(), [
    "Mochi -is-> Mochi", "Mochi -chases-> Mochi", "Mochi -loves-> Tova", "Mochi -loves-> Tova", "Mochi -lives_with-> Tova", "Mochi -lives_with-> Tova",
  ]);
});

test("graph_shape merge says what it dropped, and says nothing more when it dropped nothing", async () => {
  const a = await entity("lamp");
  const b = await entity("the lamp");
  await relate("lamp", "the lamp", "same_as");
  const said = await handleGraphShape(t.env, { action: "merge", merge_from_id: a, merge_into_id: b }) as string;
  assert.equal(said, `Merged 'lamp' (#${a}) into 'the lamp' (#${b})\nMoved 0 observations` + MERGE_RELATIONS_DROPPED("the lamp", 1, 0));
  assert.match(said, /Dropped 1 relation between the two: it would have joined 'the lamp' to itself\.$/);

  const c = await entity("kettle");
  const d = await entity("the kettle");
  const plain = await handleGraphShape(t.env, { action: "merge", merge_from_id: c, merge_into_id: d }) as string;
  assert.equal(plain, `Merged 'kettle' (#${c}) into 'the kettle' (#${d})\nMoved 0 observations`);
});

test("the wording counts in the singular and the plural", () => {
  assert.equal(MERGE_RELATIONS_DROPPED("X", 0, 0), "");
  assert.equal(MERGE_RELATIONS_DROPPED("X", 2, 3),
    "\nDropped 2 relations between the two: they would have joined 'X' to itself.\nDropped 3 relations 'X' now had twice (kept the oldest of each).");
});
