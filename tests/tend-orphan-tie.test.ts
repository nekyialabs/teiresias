/**
 * ritual_tend lists the orphans oldest first. Two marked at the same instant (identifyOrphans marks a batch in one
 * statement, so they share first_marked) used to come back in whatever order the plan produced, which changed with the
 * shape of the tables. A tie is now broken by the observation's id, so the list is the same whatever the plan.
 */

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { handleMindProposals } from "../src/tools/ritual/tend";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
before(async () => { t = await startTestDb(); });
after(async () => { await t.stop(); });
beforeEach(async () => {
  await t.db.exec(`TRUNCATE orphan_observations, observations, entities RESTART IDENTITY CASCADE`);
});

test("orphans marked at the same instant are listed by observation id, whichever was inserted first", async () => {
  const e = (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Garden', 'project') RETURNING id`)).rows[0].id;
  const ids: number[] = [];
  // Many memories and a few orphans among them, so the plan has a reason to walk the orphans first and not the memories.
  await t.db.query(`INSERT INTO observations (entity_id, content, weight) SELECT $1, 'filler ' || g, 'light' FROM generate_series(1, 400) g`, [e]);
  for (let i = 0; i < 6; i++) {
    ids.push((await t.db.query<{ id: number }>(
      `INSERT INTO observations (entity_id, content, weight) VALUES ($1, $2, 'medium') RETURNING id`, [e, `orphan number ${i}`])).rows[0].id);
  }
  // Marked together, inserted in the reverse of their ids.
  for (const id of [...ids].reverse()) {
    await t.db.query(`INSERT INTO orphan_observations (observation_id, first_marked) VALUES ($1, '2026-10-01T00:00:00Z')`, [id]);
  }
  await t.db.exec(`ANALYZE observations; ANALYZE orphan_observations`);
  const out = await handleMindProposals(t.env, { action: "list" });
  const seen = [...out.matchAll(/\*\*#(\d+)\*\*/g)].map((m) => Number(m[1]));
  assert.deepEqual(seen, ids);
});
