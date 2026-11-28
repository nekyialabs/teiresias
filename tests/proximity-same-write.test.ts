/**
 * Proximity offers (daemon/proposals.ts 1b): two things with no relation, each with five live rows. A thing counts toward proximity only
 * if its live rows span two or more write calls (the same second and context is one call: event-gather's key). One written in a single
 * call was stored, not lived, and is never offered, whoever it pairs with. A pair whose sides both span two or more calls still is, and a
 * proposal already pending is never touched. The operator log line says what the filter held back, once per mind per process.
 */

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { resetProximityFilterLogForTests, runProposals } from "../src/daemon/proposals";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;

before(async () => { t = await startTestDb(); });
after(async () => { await t.stop(); });
beforeEach(async () => {
  console.log = () => {};
  resetProximityFilterLogForTests();
  await t.db.exec(`TRUNCATE daemon_proposals, co_surfacing, relations, observations, entities RESTART IDENTITY CASCADE`);
});

async function entity(name: string): Promise<number> {
  return (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, 'concept') RETURNING id`, [name])).rows[0].id;
}

/** `n` live rows on one entity, all at one instant and one context: what one mind_write call leaves. */
async function oneCall(entityId: number, at: string, context: string | null, n = 5): Promise<void> {
  for (let i = 0; i < n; i++) {
    await t.db.query(`INSERT INTO observations (entity_id, content, added_at, context) VALUES ($1, $2, $3::timestamptz + ($4 || ' milliseconds')::interval, $5)`,
      [entityId, `row ${i} of ${entityId}`, at, String(i * 10), context]);
  }
}

/** Five live rows from two calls (3 and 2), the second a day later: lived over time. */
async function twoCalls(entityId: number, at = "2026-01-05 10:00:00+00", context: string | null = "episodic"): Promise<void> {
  await oneCall(entityId, at, context, 3);
  await oneCall(entityId, new Date(Date.parse(at) + 86_400_000).toISOString(), context, 2);
}

const proximity = async (): Promise<Array<{ a: number; b: number; status: string }>> =>
  (await t.db.query<{ a: number; b: number; status: string }>(
    `SELECT from_entity_id AS a, to_entity_id AS b, status FROM daemon_proposals WHERE proposal_type = 'proximity' ORDER BY id`)).rows;

test("two things whose rows all came from one write call are not offered as close", async () => {
  const a = await entity("seed A");
  const b = await entity("seed B");
  await oneCall(a, "2026-01-05 10:00:00+00", "default");
  await oneCall(b, "2026-01-05 10:00:00+00", "default");
  await runProposals(t.env);
  assert.deepEqual(await proximity(), []);
});

test("a thing written in one call is never offered, even against one lived over several; two lived things are offered", async () => {
  const once = await entity("written once");
  const lived = await entity("lived");
  await oneCall(once, "2026-01-05 10:00:00+00", "episodic");
  await twoCalls(lived);
  await runProposals(t.env);
  assert.deepEqual(await proximity(), [], "one side stored in a single call: skipped");

  const other = await entity("also lived");
  await twoCalls(other, "2026-02-09 18:30:00+00");
  await runProposals(t.env);
  assert.deepEqual(await proximity(), [{ a: lived, b: other, status: "pending" }], "both sides span two calls: offered, and nothing with the single-call thing");
});

test("rows from separate seconds are separate writes, and the same second with another context is another write too", async () => {
  const a = await entity("A");
  const b = await entity("B");
  await oneCall(a, "2026-01-05 10:00:00+00", "default", 3);
  await oneCall(a, "2026-01-05 10:00:00+00", "research", 2);
  await oneCall(b, "2026-01-05 10:00:00+00", "default", 3);
  await oneCall(b, "2026-01-05 10:00:01+00", "default", 2);
  await runProposals(t.env);
  assert.deepEqual(await proximity(), [{ a, b, status: "pending" }]);
});

test("rows with no context: one call with none is one write; none and a named context are two writes; a row with no time is its own write", async () => {
  const a = await entity("A");
  const b = await entity("B");
  await oneCall(a, "2026-01-05 10:00:00+00", null);
  await oneCall(b, "2026-01-05 10:00:00+00", null);
  await runProposals(t.env);
  assert.deepEqual(await proximity(), [], "each thing written in one call with no context");

  // C: no context and a named one in the same second (two writes). D: five rows with no added_at, plus a timed call (two writes).
  await t.db.exec(`TRUNCATE daemon_proposals, observations, entities RESTART IDENTITY CASCADE`);
  const c = await entity("C");
  const d = await entity("D");
  await oneCall(c, "2026-01-05 10:00:00+00", null, 3);
  await oneCall(c, "2026-01-05 10:00:00+00", "default", 2);
  await oneCall(d, "2026-01-05 10:00:00+00", null, 3);
  await t.db.query(`UPDATE observations SET added_at = NULL WHERE entity_id = $1`, [d]);
  await oneCall(d, "2026-03-01 10:00:00+00", null, 2);
  await runProposals(t.env);
  assert.deepEqual(await proximity(), [{ a: c, b: d, status: "pending" }]);

  // E: all five rows with no time and no context is one write, not two things merged by a NULL.
  await t.db.exec(`TRUNCATE daemon_proposals, observations, entities RESTART IDENTITY CASCADE`);
  const e = await entity("E");
  const f = await entity("F");
  await twoCalls(f);
  await oneCall(e, "2026-01-05 10:00:00+00", null);
  await t.db.query(`UPDATE observations SET added_at = NULL WHERE entity_id = $1`, [e]);
  await runProposals(t.env);
  assert.deepEqual(await proximity(), [], "a thing whose rows have no time is still one write");
});

test("a proposal already pending for a pair the filter would hold back is left as it is", async () => {
  const a = await entity("seed A");
  const b = await entity("seed B");
  await oneCall(a, "2026-01-05 10:00:00+00", null);
  await oneCall(b, "2026-01-05 10:00:00+00", null);
  await t.db.query(`INSERT INTO daemon_proposals (proposal_type, from_entity_id, to_entity_id, reason) VALUES ('proximity', $1, $2, 'old')`, [a, b]);
  await runProposals(t.env);
  assert.deepEqual(await proximity(), [{ a, b, status: "pending" }]);
});

test("the log line says how many pairs the broader rule held back and how many the one-write-pair rule would have, once per mind per process", async () => {
  const a = await entity("seed A");
  const b = await entity("seed B");
  const c = await entity("written once");
  const d = await entity("lived");
  await oneCall(a, "2026-01-05 10:00:00+00", "default");
  await oneCall(b, "2026-01-05 10:00:00+00", "default");
  await oneCall(c, "2026-01-06 10:00:00+00", "default");
  await twoCalls(d);
  const lines: string[] = [];
  console.log = (...args: unknown[]) => { lines.push(args.join(" ")); };
  await runProposals(t.env);
  await runProposals(t.env);
  const said = lines.filter((l) => l.includes("Proximity filter:"));
  assert.match(said[0] ?? "", /^\[daemon [A-Z0-9_]+\] Proximity filter:/);
  // Four things, six candidate pairs, and every pair has a side written in one call (a, b, c): all six held back by the broader rule.
  // Only a-b is two things from the very same single call.
  assert.deepEqual(said.map((l) => l.replace(/^\[daemon [^\]]+\] /, "")), ["Proximity filter: 6 pairs held back (broader rule); the one-write-pair rule alone would have held back 1"]);
});
