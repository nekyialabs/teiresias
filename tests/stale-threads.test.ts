import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { STALE_SAMPLE_MAX, computeStaleThreads, sampleStale } from "../src/daemon/stale-threads";
import { startTestDb, type TestDb } from "./helpers/test-db";

// Item 19 (25 Oct 2026): the sample is the oldest of EACH stratum, not the five oldest overall.

const thread = (id: string, age_days: number) => ({ id, content: `thread ${id}`, age_days });

test("with a full graveyard, a stale and a cooling thread are still in the sample", () => {
  const list = [
    ...[400, 300, 200, 100, 90, 80, 70].map((d, i) => thread(`g${i}`, d)),
    thread("s0", 25), thread("s1", 15),
    thread("c0", 12), thread("c1", 8),
  ];
  const ids = sampleStale(list).map((t) => t.id);
  assert.equal(ids.length, STALE_SAMPLE_MAX);
  // The oldest of each stratum, then the next oldest of each, oldest first.
  assert.deepEqual(ids, ["g0", "g1", "s0", "s1", "c0"].sort((a, b) => list.find((t) => t.id === b)!.age_days - list.find((t) => t.id === a)!.age_days));
  assert.ok(ids.includes("s0") && ids.includes("c0"));
});

test("a stratum with nothing in it is skipped, and fewer than five threads are all shown", () => {
  assert.deepEqual(sampleStale([thread("a", 50), thread("b", 40), thread("c", 9)]).map((t) => t.id), ["a", "b", "c"]);
  assert.deepEqual(sampleStale([]), []);
  assert.deepEqual(sampleStale([thread("a", 50), thread("b", 49), thread("c", 48), thread("d", 47), thread("e", 46), thread("f", 45)]).map((t) => t.id), ["a", "b", "c", "d", "e"]);
});

let t: TestDb;
before(async () => { t = await startTestDb(); });
after(async () => { await t.stop(); });
beforeEach(async () => { await t.db.exec(`DELETE FROM threads`); });

test("computeStaleThreads: counts as before, samples from every stratum", async () => {
  const add = async (id: string, days: number) =>
    t.db.query(`INSERT INTO threads (id, content, thread_type, status, updated_at) VALUES ($1, $2, 'intention', 'active', NOW() - make_interval(days => $3))`, [id, `thread ${id}`, days]);
  for (const [i, d] of [400, 300, 200, 100, 90, 80].entries()) await add(`g${i}`, d);
  await add("s0", 20);
  await add("c0", 9);
  await add("fresh", 1);
  const snap = await computeStaleThreads(t.env);
  assert.deepEqual([snap.cooling, snap.stale, snap.graveyard], [1, 1, 6]);
  const ids = snap.samples.map((s) => s.id);
  assert.equal(ids.length, 5);
  assert.ok(ids.includes("s0") && ids.includes("c0") && !ids.includes("fresh"), ids.join(","));
  assert.equal(ids[0], "g0", "oldest first");
});
