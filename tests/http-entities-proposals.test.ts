import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { handleApiEntities } from "../src/http/handlers/entities";
import { handleApiProposals } from "../src/http/handlers/proposals";
import { startTestDb, type TestDb } from "./helpers/test-db";

// HTTP doors for merge and the proposals list. The merge route used to sit
// behind the generic create (unreachable); the proposals list returned only the
// stored reason, whose names and counts go stale after renames/merges.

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

function post(path: string, body: unknown): Request {
  return new Request(`https://mind.test${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function entityCount(): Promise<number> {
  return Number((await t.db.query<{ c: number }>(`SELECT COUNT(*)::int AS c FROM entities`)).rows[0].c);
}

test("POST /api/entities/merge merges instead of creating an entity", async () => {
  const from = await entity("Corin Lusk", 2);
  const into = await entity("Corin", 1);
  const d = await entity("Linnet", 1);
  await t.db.query(
    `INSERT INTO relations (from_entity, to_entity, relation_type) VALUES ('Corin Lusk', 'Linnet', 'knows')`
  );
  const moved = (await t.db.query<{ id: number }>(
    `INSERT INTO daemon_proposals (proposal_type, from_entity_id, to_entity_id, reason)
     VALUES ('proximity', $1, $2, 'stale') RETURNING id`, [from, d]
  )).rows[0].id;

  const res = await handleApiEntities(
    post("/api/entities/merge", { merge_from_id: from, merge_into_id: into }), t.env, ["api", "entities", "merge"]
  );
  assert.equal(res.status, 200);
  const body = await res.json() as Record<string, unknown>;
  assert.deepEqual(body, { success: true, merged_from: "Corin Lusk", merged_into: "Corin", observations_moved: 2, relations_between_dropped: 0, relations_duplicate_dropped: 0 });

  assert.equal(await entityCount(), 2);
  const obs = await t.db.query(`SELECT 1 FROM observations WHERE entity_id = $1`, [into]);
  assert.equal(obs.rows.length, 3);
  const rel = await t.db.query<{ from_entity: string }>(`SELECT from_entity FROM relations`);
  assert.equal(rel.rows[0].from_entity, "Corin");
  const prop = await t.db.query<{ from_entity_id: number }>(`SELECT from_entity_id FROM daemon_proposals WHERE id = $1`, [moved]);
  assert.equal(prop.rows[0].from_entity_id, into);
});

test("POST /api/entities/merge refuses merging an entity into itself", async () => {
  const id = await entity("Selfsame", 2);
  const res = await handleApiEntities(
    post("/api/entities/merge", { merge_from_id: id, merge_into_id: id }), t.env, ["api", "entities", "merge"]
  );
  assert.equal(res.status, 400);
  assert.match(String((await res.json() as { error: string }).error), /same entity/);
  assert.equal(await entityCount(), 1);
  assert.equal((await t.db.query(`SELECT 1 FROM observations WHERE entity_id = $1`, [id])).rows.length, 2);
});

test("POST /api/entities/merge: missing ids 400, unknown ids 404, nothing created", async () => {
  const a = await entity("A");
  let res = await handleApiEntities(post("/api/entities/merge", { merge_from_id: a }), t.env, ["api", "entities", "merge"]);
  assert.equal(res.status, 400);
  res = await handleApiEntities(
    post("/api/entities/merge", { merge_from_id: 999999, merge_into_id: a }), t.env, ["api", "entities", "merge"]
  );
  assert.equal(res.status, 404);
  assert.equal(await entityCount(), 1);
});

test("POST /api/entities still creates", async () => {
  const res = await handleApiEntities(post("/api/entities", { name: "Fresh" }), t.env, ["api", "entities"]);
  assert.equal(res.status, 201);
  assert.equal(await entityCount(), 1);
});

test("GET /api/proposals renders current names and counts alongside the stored reason", async () => {
  const a = await entity("Corin", 3);
  const b = await entity("Tova", 2);
  const stale = "Entity proximity: Corin Lusk (22 obs) and Tova (2 obs) — 24 combined observations, no existing relation";
  await t.db.query(
    `INSERT INTO daemon_proposals (proposal_type, from_entity_id, to_entity_id, reason)
     VALUES ('proximity', $1, $2, $3)`, [a, b, stale]
  );
  // A co-surfacing proposal: its reason quotes content, not names — passed through.
  await t.db.query(
    `INSERT INTO daemon_proposals (proposal_type, from_entity_id, to_entity_id, reason)
     VALUES ('relation', $1, $2, 'Co-surfaced 3x')`, [a, b]
  );

  const res = await handleApiProposals(new Request("https://mind.test/api/proposals"), t.env, ["api", "proposals"]);
  assert.equal(res.status, 200);
  const rows = await res.json() as Record<string, unknown>[];
  const prox = rows.find((r) => r.proposal_type === "proximity")!;
  assert.equal(prox.reason, stale); // existing field untouched
  assert.equal(prox.from_entity_name, "Corin");
  assert.equal(prox.to_entity_name, "Tova");
  assert.equal(prox.rendered_reason, "Two things with no relation yet: Corin (3 observations) and Tova (2 observations)");
  const rel = rows.find((r) => r.proposal_type === "relation")!;
  assert.equal(rel.rendered_reason, "Co-surfaced 3x");
});

test("GET /api/proposals leaves out organ growths and gatherings, which only the mind tends", async () => {
  const a = await entity("Corin", 1);
  const b = await entity("Tova", 1);
  await t.db.query(
    `INSERT INTO daemon_proposals (proposal_type, from_entity_id, to_entity_id, reason)
     VALUES ('relation', $1, $2, 'Co-surfaced 3x')`, [a, b]
  );
  await t.db.query(`INSERT INTO daemon_proposals (proposal_type, reason) VALUES ('organ_growth', 'grow a garden'), ('event_gather', 'the park')`);

  for (const status of ["pending", "all"]) {
    const res = await handleApiProposals(new Request(`https://mind.test/api/proposals?status=${status}`), t.env, ["api", "proposals"]);
    const rows = await res.json() as Record<string, unknown>[];
    assert.deepEqual(rows.map((r) => r.proposal_type), ["relation"], status);
  }
});
