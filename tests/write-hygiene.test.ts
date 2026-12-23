import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { handleMindWrite } from "../src/tools/mind/write";
import { handleMindEntity } from "../src/tools/graph/shape";
import { handleMindDelete } from "../src/tools/mind/delete";
import { handleMindProposals } from "../src/tools/ritual/tend";
import { startTestDb, type TestDb } from "./helpers/test-db";

// Hygiene audit 2026-08-03 #9: relations to nothing, and proposals left
// pointing at entities that were deleted or merged away.

let t: TestDb;

before(async () => {
  t = await startTestDb();
});

after(async () => {
  await t.stop();
});

beforeEach(async () => {
  await t.db.exec(`DELETE FROM daemon_proposals; DELETE FROM relations; DELETE FROM observations; DELETE FROM entities;`);
});

async function entity(name: string, obs = 0): Promise<number> {
  const r = await t.db.query<{ id: number }>(
    `INSERT INTO entities (name, entity_type) VALUES ($1, 'person') RETURNING id`, [name]
  );
  const id = r.rows[0].id;
  for (let i = 0; i < obs; i++) {
    await t.db.query(`INSERT INTO observations (entity_id, content) VALUES ($1, $2)`, [id, `${name} note ${i}`]);
  }
  return id;
}

async function proximity(a: number, b: number, reason = "Entity proximity: stale", status = "pending"): Promise<number> {
  const r = await t.db.query<{ id: number }>(
    `INSERT INTO daemon_proposals (proposal_type, from_entity_id, to_entity_id, reason, status)
     VALUES ('proximity', $1, $2, $3, $4) RETURNING id`, [a, b, reason, status]
  );
  return r.rows[0].id;
}

async function proposals(): Promise<{ id: number; from_entity_id: number; to_entity_id: number; status: string }[]> {
  const r = await t.db.query<{ id: number; from_entity_id: number; to_entity_id: number; status: string }>(
    `SELECT id, from_entity_id, to_entity_id, status FROM daemon_proposals ORDER BY id`
  );
  return r.rows;
}

test("a relation to a missing entity is refused, naming it, and nothing is written", async () => {
  await entity("Tova");
  const out = await handleMindWrite(t.env, {
    type: "relation", from_entity: "Tova", to_entity: "Linnet (the cat)", relation_type: "loves",
  });
  assert.match(out, /^Error: no entity named 'Linnet \(the cat\)'/);
  assert.doesNotMatch(out, /'Tova'/);
  const rows = await t.db.query(`SELECT 1 FROM relations`);
  assert.equal(rows.rows.length, 0);
});

test("both missing ends are named", async () => {
  const out = await handleMindWrite(t.env, {
    type: "relation", from_entity: "Nobody", to_entity: "Nowhere", relation_type: "near",
  });
  assert.match(out, /'Nobody' and 'Nowhere'/);
  assert.equal((await t.db.query(`SELECT 1 FROM relations`)).rows.length, 0);
});

test("a relation between existing entities is still created", async () => {
  await entity("Tova");
  await entity("Corin");
  const out = await handleMindWrite(t.env, {
    type: "relation", from_entity: "Tova", to_entity: "Corin", relation_type: "knows",
  });
  assert.match(out, /^Relation made: Tova --\[knows\]--> Corin/);
  assert.equal((await t.db.query(`SELECT 1 FROM relations`)).rows.length, 1);
});

test("deleting an entity removes the proposals that name it", async () => {
  const a = await entity("Old");
  const b = await entity("Keeper");
  const c = await entity("Other");
  await proximity(a, b);
  await proximity(c, a, "x", "rejected");
  const kept = await proximity(b, c);

  const out = await handleMindDelete(t.env, { entity_name: "Old" });
  assert.match(out, /^Deleted the thing 'Old'/);
  assert.deepEqual((await proposals()).map((p) => p.id), [kept]);
});

test("merging repoints proposals, dropping duplicates and self-pairs", async () => {
  const from = await entity("Corin Lusk", 1);
  const into = await entity("Corin", 1);
  const c = await entity("Tova", 1);
  const d = await entity("Linnet", 1);

  const survivorPair = await proximity(into, c, "x", "rejected"); // survivor already has Corin–Tova
  await proximity(c, from);                                       // duplicate of that pair once merged
  const moved = await proximity(from, d);                         // unique: should move onto Corin
  await proximity(from, into);                                    // becomes Corin–Corin: dropped
  // An obs-linked proposal: observations move with the merge, the entity id must too.
  const obsRow = await t.db.query<{ id: number }>(`SELECT id FROM observations WHERE entity_id = $1`, [from]);
  const mateRow = await t.db.query<{ id: number }>(`SELECT id FROM observations WHERE entity_id = $1`, [c]);
  const rel = await t.db.query<{ id: number }>(
    `INSERT INTO daemon_proposals (proposal_type, from_obs_id, to_obs_id, from_entity_id, to_entity_id, reason)
     VALUES ('relation', $1, $2, $3, $4, 'co-surfaced') RETURNING id`,
    [obsRow.rows[0].id, mateRow.rows[0].id, from, c]
  );

  const out = await handleMindEntity(t.env, { action: "merge", merge_from_id: from, merge_into_id: into });
  assert.match(out, /^Merged 'Corin Lusk'/);

  const rows = await proposals();
  assert.deepEqual(rows.map((p) => p.id), [survivorPair, moved, rel.rows[0].id]);
  assert.equal(rows.find((p) => p.id === survivorPair)!.status, "rejected");
  assert.deepEqual([rows[1].from_entity_id, rows[1].to_entity_id], [into, d]);
  assert.deepEqual([rows[2].from_entity_id, rows[2].to_entity_id], [into, c]);
  assert.ok(rows.every((p) => p.from_entity_id !== from && p.to_entity_id !== from));
});

test("proximity proposals render live names and counts, not the stored reason", async () => {
  const a = await entity("Corin", 3);
  const b = await entity("Tova", 2);
  await proximity(a, b, "Entity proximity: Corin Lusk (22 obs) and Tova (2 obs) — stale");
  const out = await handleMindProposals(t.env, { action: "list" });
  assert.match(out, /Two things with no relation yet: Corin \(3 observations\) and Tova \(2 observations\)/);
  assert.doesNotMatch(out, /Corin Lusk/);
});

test("merging an entity into itself is refused and changes nothing", async () => {
  const { handleMindEntity } = await import("../src/tools/graph/shape");
  const id = (await t.db.query<{ id: number }>(
    `INSERT INTO entities (name, entity_type) VALUES ('Selfsame', 'concept') RETURNING id`
  )).rows[0].id;
  const out = await handleMindEntity(t.env, { action: "merge", merge_from_id: id, merge_into_id: id });
  assert.match(String(out), /same thing, so there is nothing to merge/);
  const still = await t.db.query(`SELECT id FROM entities WHERE id = $1`, [id]);
  assert.equal(still.rows.length, 1);
});
