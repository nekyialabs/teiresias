import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { handleMindEntity } from "../src/tools/graph/shape";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;

// The entities trigger mirrors each row into people (person/self/peer_ai)
// or nodes (everything else), which is what routing resolves against.
async function entity(name: string, type: string): Promise<number> {
  const r = await t.db.query<{ id: number }>(
    `INSERT INTO entities (name, entity_type) VALUES ($1, $2) RETURNING id`,
    [name, type],
  );
  return r.rows[0].id;
}

async function obs(entityId: number, content: string): Promise<number> {
  const r = await t.db.query<{ id: number }>(
    `INSERT INTO observations (entity_id, content) VALUES ($1, $2) RETURNING id`,
    [entityId, content],
  );
  return r.rows[0].id;
}

async function routing(table: string, id: number) {
  const r = await t.db.query<{ person_id: number | null; node_id: number | null }>(
    `SELECT person_id, node_id FROM ${table} WHERE id = $1`,
    [id],
  );
  return r.rows[0];
}

before(async () => {
  t = await startTestDb();
});

after(async () => {
  await t.stop();
});

test("updating an observation's entity_id re-routes person_id/node_id", async () => {
  const maud = await entity("Maud", "person");
  const tea = await entity("Tea", "concept");
  const id = await obs(tea, "likes it strong");
  assert.deepEqual(await routing("observations", id), { person_id: null, node_id: tea });

  await t.db.query(`UPDATE observations SET entity_id = $1 WHERE id = $2`, [maud, id]);
  assert.deepEqual(await routing("observations", id), { person_id: maud, node_id: null });

  await t.db.query(`UPDATE observations SET entity_id = $1 WHERE id = $2`, [tea, id]);
  assert.deepEqual(await routing("observations", id), { person_id: null, node_id: tea });
});

test("graph_shape merge leaves observations routed to the surviving entity", async () => {
  const dup = await entity("Maud Hale", "person");
  const keep = await entity("Maud V", "person");
  const id = await obs(dup, "the duplicate's memory");

  const out = await handleMindEntity(t.env, { action: "merge", merge_from_id: dup, merge_into_id: keep });
  assert.match(out, /Moved 1 observations/);
  assert.deepEqual(await routing("observations", id), { person_id: keep, node_id: null });
});

test("images lose their routing when their entity is deleted", async () => {
  const gone = await entity("Old Sigil", "artifact");
  const img = await t.db.query<{ id: number }>(
    `INSERT INTO images (path, description, entity_id) VALUES ('x.png', 'a sigil', $1) RETURNING id`,
    [gone],
  );
  const id = img.rows[0].id;
  assert.deepEqual(await routing("images", id), { person_id: null, node_id: gone });

  await t.db.query(`DELETE FROM entities WHERE id = $1`, [gone]);
  assert.deepEqual(await routing("images", id), { person_id: null, node_id: null });
});

