import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { runProposals } from "../src/daemon/proposals";
import { handleMindProposals } from "../src/tools/ritual/tend";
import { PROPOSAL_CONFIDENCE_CO_SURFACE, PROPOSAL_CONFIDENCE_PROXIMITY } from "../src/shared/constants";
import { startTestDb, type TestDb } from "./helpers/test-db";

// Item 19 (25 Oct 2026): the daemon's offers are filed under constants marked
// uncalibrated, not formulas that looked like evidence; and the offer text no
// longer shows them as a percentage.

let t: TestDb;
const real = { log: console.log };
before(async () => { t = await startTestDb(); });
after(async () => { console.log = real.log; await t.stop(); });
beforeEach(async () => {
  console.log = () => {};
  await t.db.exec(`TRUNCATE observations, entities, co_surfacing, daemon_proposals, relations, memory_links RESTART IDENTITY CASCADE;`);
});

async function entity(name: string): Promise<number> {
  return (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, 'person') RETURNING id`, [name])).rows[0].id;
}
let second = 0;
async function memory(entityId: number, text: string): Promise<number> {
  // Each row in a second of its own: rows from one write call are not offered as proximity (daemon/proposals.ts).
  return (await t.db.query<{ id: number }>(`INSERT INTO observations (entity_id, content, added_at) VALUES ($1, $2, NOW() - ($3 || ' seconds')::interval) RETURNING id`, [entityId, text, String(second++)])).rows[0].id;
}

test("a pair that co-surfaced twice and one that co-surfaced nine times are filed under the same confidence", async () => {
  const a = await entity("Maud");
  const b = await entity("Linnet");
  const [a1, a2, a3, a4] = [await memory(a, "one"), await memory(a, "two"), await memory(a, "three"), await memory(a, "four")];
  const b1 = await memory(b, "five");
  await t.db.query(`INSERT INTO co_surfacing (obs_a_id, obs_b_id, co_count) VALUES ($1, $2, 2), ($3, $4, 9), ($5, $6, 4)`, [a1, a2, a3, a4, a1, b1]);
  await runProposals(t.env);
  const rows = (await t.db.query<{ proposal_type: string; confidence: number }>(
    `SELECT proposal_type, confidence FROM daemon_proposals WHERE proposal_type IN ('resonance', 'relation') ORDER BY id`)).rows;
  assert.equal(rows.length, 3);
  for (const r of rows) assert.equal(r.confidence, PROPOSAL_CONFIDENCE_CO_SURFACE, r.proposal_type);
});

test("proximity offers are filed under their constant, whatever the observation counts", async () => {
  const a = await entity("Maud");
  const b = await entity("Linnet");
  for (let i = 0; i < 5; i++) await memory(a, `maud ${i}`);
  for (let i = 0; i < 40; i++) await memory(b, `rowan ${i}`);
  await runProposals(t.env);
  const rows = (await t.db.query<{ confidence: number }>(`SELECT confidence FROM daemon_proposals WHERE proposal_type = 'proximity'`)).rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].confidence, PROPOSAL_CONFIDENCE_PROXIMITY);
});

test("the constants are the numbers the old formulas produced for the commonest case, and the list shows no percentage", async () => {
  assert.equal(PROPOSAL_CONFIDENCE_PROXIMITY, 0.6, "proximity was capped at 0.6 for every offerable pair");
  const a = await entity("Maud");
  const b = await entity("Linnet");
  const a1 = await memory(a, "one");
  const a2 = await memory(a, "two");
  const b1 = await memory(b, "three");
  await t.db.query(`INSERT INTO co_surfacing (obs_a_id, obs_b_id, co_count) VALUES ($1, $2, 3), ($3, $4, 3)`, [a1, a2, a1, b1]);
  await runProposals(t.env);
  const out = await handleMindProposals(t.env, { action: "list" });
  assert.match(out, /### Internal Resonances \(1\)/);
  assert.match(out, /### Cross-Entity Relations \(1\)/);
  assert.doesNotMatch(out, /\[\d+%\]/);
});
