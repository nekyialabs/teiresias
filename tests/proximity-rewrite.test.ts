/**
 * The proximity query's rewrite (27 Nov 2026, the optimisation plan's A1): the per-pair probes (offers ever made, relations, the
 * per-hub pending cap) are read once instead of once per pair. It must pick exactly the pairs the old query picked, so the old
 * query is kept here, word for word, and both are run on the same seeded worlds. And when the query fails (a timeout, say), the
 * rest of Proposals still runs and the tick puts a failed "Proximity offers" pass on its record, where the night log and
 * mind_health read it, instead of only a log line.
 */

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { PASS } from "../src/daemon/night-log";
import { proximityPairsSql, resetProximityFilterLogForTests, runProposals } from "../src/daemon/proposals";
import { writeKeySql } from "../src/daemon/event-gather";
import { propose } from "../src/daemon/stages/propose";
import type { TickContext } from "../src/daemon/stages/context";
import { runPass, type PassRecord } from "../src/daemon/tick-pass";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;

before(async () => { t = await startTestDb(); });
after(async () => { await t.stop(); });
beforeEach(async () => {
  console.log = () => {};
  resetProximityFilterLogForTests();
  await t.db.exec(`TRUNCATE daemon_proposals, co_surfacing, relations, observations, entities RESTART IDENTITY CASCADE`);
});

/** The query as it stood on main 9429a46, before the rewrite: the reference. */
const OLD_SQL = `
      WITH live_counts AS (
        SELECT entity_id, COUNT(*) as obs_count,
               COUNT(DISTINCT ${writeKeySql("observations")}) AS writes
        FROM observations
        WHERE archived_at IS NULL AND entity_id IS NOT NULL
        GROUP BY entity_id
        HAVING COUNT(*) >= 5
      ),
      eligible AS (
        SELECT e.id, e.name, lc.obs_count
        FROM entities e
        JOIN live_counts lc ON lc.entity_id = e.id
        WHERE e.closed_at IS NULL
          AND lc.writes >= 2
      ),
      pairs AS (
        SELECT ea.id as entity_a_id, eb.id as entity_b_id,
               ea.name as entity_a_name, eb.name as entity_b_name,
               ea.obs_count as count_a,
               eb.obs_count as count_b
        FROM eligible ea
        JOIN eligible eb ON ea.id < eb.id
        WHERE ea.name != eb.name
          AND NOT EXISTS (
            SELECT 1 FROM relations r
            WHERE (r.from_entity = ea.name AND r.to_entity = eb.name)
               OR (r.from_entity = eb.name AND r.to_entity = ea.name)
          )
          AND NOT EXISTS (
            SELECT 1 FROM daemon_proposals dp
            WHERE dp.proposal_type = 'proximity'
              AND ((dp.from_entity_id = ea.id AND dp.to_entity_id = eb.id)
                OR (dp.from_entity_id = eb.id AND dp.to_entity_id = ea.id))
          )
          AND (SELECT COUNT(*) FROM daemon_proposals dpa
               WHERE dpa.status = 'pending' AND dpa.proposal_type = 'proximity'
                 AND (dpa.from_entity_id = ea.id OR dpa.to_entity_id = ea.id)) < 3
          AND (SELECT COUNT(*) FROM daemon_proposals dpb
               WHERE dpb.status = 'pending' AND dpb.proposal_type = 'proximity'
                 AND (dpb.from_entity_id = eb.id OR dpb.to_entity_id = eb.id)) < 3
      )
      SELECT * FROM pairs
      WHERE count_a >= 5 AND count_b >= 5
`;

function rng(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

/** A world with every case the query weighs: small and closed things, one-call things, relations both ways, offers in every state and both directions. */
async function seedWorld(seed: number): Promise<void> {
  const r = rng(seed);
  const ids: number[] = [];
  const names: string[] = [];
  for (let i = 0; i < 26; i++) {
    const name = i === 25 ? names[3] + " " : `thing ${i}`;
    const closed = r() < 0.1;
    const id = (await t.db.query<{ id: number }>(
      `INSERT INTO entities (name, entity_type, closed_at, closed_reason) VALUES ($1, 'concept', $2, $3) RETURNING id`, [name, closed ? "2026-01-01" : null, closed ? "done" : null])).rows[0].id;
    ids.push(id); names.push(name);
    const rows = Math.floor(r() * 10);
    const oneCall = r() < 0.15;
    for (let k = 0; k < rows; k++) {
      const at = oneCall ? "2026-01-05 10:00:00+00" : new Date(Date.parse("2026-01-01T00:00:00Z") + k * 86_400_000).toISOString();
      await t.db.query(`INSERT INTO observations (entity_id, content, added_at, context, archived_at) VALUES ($1, $2, $3, 'default', $4)`,
        [id, `row ${k} of ${name}`, at, r() < 0.15 ? "2026-02-01" : null]);
    }
  }
  for (let k = 0; k < 30; k++) {
    const a = names[Math.floor(r() * names.length)], b = names[Math.floor(r() * names.length)];
    await t.db.query(`INSERT INTO relations (from_entity, to_entity, relation_type) VALUES ($1, $2, 'knows') ON CONFLICT DO NOTHING`, [a, b]);
  }
  const statuses = ["pending", "pending", "rejected", "accepted", "expired"];
  for (let k = 0; k < 60; k++) {
    const a = ids[Math.floor(r() * ids.length)], b = ids[Math.floor(r() * ids.length)];
    if (a === b) continue;
    await t.db.query(`INSERT INTO daemon_proposals (proposal_type, from_entity_id, to_entity_id, reason, status) VALUES ($1, $2, $3, 'seeded', $4)`,
      [r() < 0.8 ? "proximity" : "relation", a, b, statuses[Math.floor(r() * statuses.length)]]);
  }
}

type Pair = { entity_a_id: number; entity_b_id: number; count_a: string; count_b: string };
const key = (p: Pair) => `${p.entity_a_id}-${p.entity_b_id}:${p.count_a}/${p.count_b}`;

test("the rewritten proximity query picks exactly the pairs the old one picked, on many seeded worlds", async () => {
  let nonEmpty = 0;
  for (let seed = 1; seed <= 12; seed++) {
    await t.db.exec(`TRUNCATE daemon_proposals, co_surfacing, relations, observations, entities RESTART IDENTITY CASCADE`);
    await seedWorld(seed);
    const before = (await t.db.query<Pair>(OLD_SQL)).rows.map(key).sort();
    const now = (await t.db.query<Pair>(proximityPairsSql())).rows.map(key).sort();
    assert.deepEqual(now, before, `seed ${seed}`);
    if (before.length > 0) nonEmpty++;
  }
  assert.ok(nonEmpty >= 6, `most worlds have candidates to compare (${nonEmpty} of 12)`);
});

test("when the proximity query fails, Proposals still runs and the tick records a failed Proximity offers pass", async () => {
  // Relations are read only by the proximity query here (and by the operator log line, which never throws).
  await t.db.exec(`ALTER TABLE relations RENAME TO relations_away`);
  try {
    const result = await runProposals(t.env);
    assert.equal(typeof result.proximityFailed, "string");

    const passes: PassRecord[] = [];
    const ctx = {
      env: t.env,
      passes,
      found: {},
      pass: (name: string, fn: () => Promise<unknown>, measure?: (v: unknown) => { n?: number }) => runPass(t.env, name, fn, passes, measure),
    } as unknown as TickContext;
    const err = console.error;
    console.error = () => {};
    try { await propose(ctx); } finally { console.error = err; }
    const by = new Map(passes.map((p) => [p.pass, p.ok]));
    assert.equal(by.get(PASS.proposals), true, "Proposals itself ran");
    assert.equal(by.get(PASS.proximity), false, "the proximity failure is a failed pass of its own");
  } finally {
    await t.db.exec(`ALTER TABLE relations_away RENAME TO relations`);
  }
});

test("a healthy tick has no Proximity offers row", async () => {
  const passes: PassRecord[] = [];
  const ctx = {
    env: t.env, passes, found: {},
    pass: (name: string, fn: () => Promise<unknown>, measure?: (v: unknown) => { n?: number }) => runPass(t.env, name, fn, passes, measure),
  } as unknown as TickContext;
  await propose(ctx);
  assert.equal(passes.some((p) => p.pass === PASS.proximity), false);
});
