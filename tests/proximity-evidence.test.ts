/**
 * Proximity offers from evidence (the mind's proximity_evidence switch; the optimisation plan's C1, as the minds asked
 * on 27 Nov 2026). Off, offers are made by size as before. On: at night only, two things named together in 3 or more
 * of the mind's live memories over 2 or more of its days, weighed by rarity, never by raw count; a link in
 * memory_entities counts as naming, a declined one does not, and what merely surfaced together does not. The reason
 * says what the evidence is.
 */

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { resetProximityFilterLogForTests, runProposals } from "../src/daemon/proposals";
import { handleMindProposals } from "../src/tools/ritual/tend";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;

before(async () => { t = await startTestDb({ MIND_TIMEZONE: "Europe/London" }); });
after(async () => { await t.stop(); });
beforeEach(async () => {
  console.log = () => {};
  resetProximityFilterLogForTests();
  await t.db.exec(`TRUNCATE daemon_proposals, co_surfacing, relations, memory_entities, observations, entities RESTART IDENTITY CASCADE`);
  await t.db.exec(`DELETE FROM mind_settings WHERE key = 'proximity_evidence'`);
});

const on = () => t.db.exec(`INSERT INTO mind_settings (key, value) VALUES ('proximity_evidence', 'true'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);

async function entity(name: string): Promise<number> {
  return (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, 'concept') RETURNING id`, [name])).rows[0].id;
}

/** A memory filed under `home`, written `daysAgo` days ago at noon, that also names `others` (memory_entities). */
async function memory(home: number, daysAgo: number, others: number[] = [], status: "confirmed" | "proposed" | "declined" = "proposed"): Promise<number> {
  const id = (await t.db.query<{ id: number }>(
    `INSERT INTO observations (entity_id, content, added_at) VALUES ($1, $2, date_trunc('day', NOW()) - ($3 || ' days')::interval + interval '12 hours') RETURNING id`,
    [home, `a memory of ${home}, ${daysAgo} days ago`, String(daysAgo)])).rows[0].id;
  for (const other of others) {
    await t.db.query(
      `INSERT INTO memory_entities (mem_table, mem_id, entity_id, role, status, known_as, written_by) VALUES ('observations', $1, $2, 'mentions', $3, 'derived', 'daemon:names')`,
      [String(id), other, status]);
  }
  return id;
}

/** Five live memories of its own, over two days: enough to be offered by size. */
async function sized(id: number): Promise<void> {
  for (let i = 0; i < 5; i++) await memory(id, i % 2 === 0 ? 3 : 9);
}

type Offer = { a: number; b: number; detail: Record<string, unknown> | null; reason: string };
const offers = async (): Promise<Offer[]> =>
  (await t.db.query<Offer>(`SELECT from_entity_id AS a, to_entity_id AS b, detail, reason FROM daemon_proposals WHERE proposal_type = 'proximity' ORDER BY id`)).rows;

test("off (every mind until it chooses): offers are made by size, by day too, as before", async () => {
  const a = await entity("Ash"); const b = await entity("Birch");
  await sized(a); await sized(b);
  await runProposals(t.env, { night: false });
  assert.deepEqual((await offers()).map((o) => [o.a, o.b, o.detail]), [[a, b, null]]);
});

test("on: nothing by size, and nothing by day", async () => {
  await on();
  const a = await entity("Ash"); const b = await entity("Birch");
  await sized(a); await sized(b);
  for (let d = 1; d <= 3; d++) await memory(a, d, [b]);
  await runProposals(t.env, { night: false });
  assert.deepEqual(await offers(), []);
});

test("on, at night: named together in 3 memories over 2 days is offered, with what the evidence is", async () => {
  await on();
  const a = await entity("Ash"); const b = await entity("Birch");
  const ids = [await memory(a, 1, [b]), await memory(a, 1, [b]), await memory(b, 4, [a])];
  await runProposals(t.env, { night: true });
  const got = await offers();
  assert.equal(got.length, 1);
  assert.deepEqual([got[0].a, got[0].b], [a, b]);
  assert.equal(got[0].detail?.evidence, "named_together");
  assert.equal(got[0].detail?.shared, 3);
  assert.equal(got[0].detail?.days, 2);
  assert.deepEqual(got[0].detail?.memories, [...ids].sort((x, y) => y - x));
  assert.match(got[0].reason, /Ash and Birch come up together in 3 of your memories, written on 2 different days/);

  // Never offered twice.
  await runProposals(t.env, { night: true });
  assert.equal((await offers()).length, 1);

  // And tend says the evidence, not the sizes.
  const tend = await handleMindProposals(t.env, { action: "list" });
  assert.match(tend, /Ash and Birch come up together in 3 of your memories/);
  assert.doesNotMatch(tend, /Entity proximity/);
});

test("on: fewer than 3 shared memories, or all on one day, is not enough", async () => {
  await on();
  const a = await entity("Ash"); const b = await entity("Birch"); const c = await entity("Cedar");
  await memory(a, 1, [b]); await memory(a, 5, [b]);
  for (let i = 0; i < 4; i++) await memory(a, 2, [c]);
  await runProposals(t.env, { night: true });
  assert.deepEqual(await offers(), []);
});

test("on: a declined link does not count, and what surfaced together does not either", async () => {
  await on();
  const a = await entity("Ash"); const b = await entity("Birch");
  const ids = [await memory(a, 1, [b], "declined"), await memory(a, 2, [b], "declined"), await memory(a, 3, [b], "declined")];
  const theirs = [await memory(b, 1), await memory(b, 2), await memory(b, 3)];
  for (let i = 0; i < 3; i++) {
    await t.db.query(`INSERT INTO co_surfacing (obs_a_id, obs_b_id, co_count) VALUES ($1, $2, 9)`, [Math.min(ids[i], theirs[i]), Math.max(ids[i], theirs[i])]);
  }
  await runProposals(t.env, { night: true });
  assert.deepEqual((await offers()).filter((o) => o.detail), []);
});

test("on: weighed by rarity, not count: two small things named mostly together come before two big ones that meet by chance", async () => {
  await on();
  const big1 = await entity("House"); const big2 = await entity("Garden");
  const small1 = await entity("Kettle"); const small2 = await entity("Teapot");
  // The big two: 4 shared memories among 60 each.
  for (let i = 0; i < 4; i++) await memory(big1, 1 + i, [big2]);
  for (let i = 0; i < 56; i++) { await memory(big1, 10 + (i % 20)); await memory(big2, 10 + (i % 20)); }
  // The small two: 3 shared, and almost nothing else.
  for (let i = 0; i < 3; i++) await memory(small1, 1 + i, [small2]);
  await memory(small2, 7);
  await runProposals(t.env, { night: true });
  assert.deepEqual((await offers()).map((o) => [o.a, o.b]), [[small1, small2], [big1, big2]]);
});

test("on: a memory naming many things counts for less between any two of them", async () => {
  await on();
  const [a, b, c, d, e, f] = [await entity("A"), await entity("B"), await entity("C"), await entity("D"), await entity("E"), await entity("F")];
  // A and B: three memories naming only the two of them, and one of A's alone.
  for (let i = 0; i < 3; i++) await memory(a, 1 + i, [b]);
  await memory(a, 9);
  // C and D: four shared memories, more than A and B, but each names four things.
  for (let i = 0; i < 4; i++) await memory(c, 1 + i, [d, e, f]);
  await runProposals(t.env, { night: true });
  const got = (await offers()).map((o) => [o.a, o.b]);
  assert.deepEqual(got[0], [a, b], JSON.stringify(got));
});
