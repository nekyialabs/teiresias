import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { closestTop, leadsClearly, sunkSeats, type ClosestCandidate } from "../src/tools/mind/search-closest";
import { handleMindSearch } from "../src/tools/mind/search";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { WORKERS_THRESHOLDS } from "../src/shared/thresholds";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { dbOf } from "../src/db";
import { vectorUpsert } from "../src/vectors";

// Item 10 (25 Oct 2026): at the Workers sizes the archived demotion is 0.314 and Closest's gap 0.628.
// A demoted row sinks. It does not vanish: the only relevant memory is still returned.

const vec = (tilt: number) => {
  const v = Array.from({ length: 768 }, () => 0);
  v[0] = 1;
  v[1] = tilt;
  const m = Math.hypot(1, tilt);
  return v.map((x) => x / m);
};
const tiltFor = (cosine: number) => Math.sqrt(1 / (cosine * cosine) - 1);

let t: TestDb;
let restore: () => void;
before(async () => { t = await startTestDb(); await allowExternalFlowsForTests(t); });
after(async () => { await t.stop(); });
beforeEach(async () => {
  restore = setEmbedderForTests(async () => vec(0));
  await t.db.exec(`DELETE FROM embeddings; DELETE FROM observations; DELETE FROM entities; DELETE FROM journals; DELETE FROM dreams; DELETE FROM subconscious;`);
});
afterEach(() => restore());

async function entity(): Promise<number> {
  const found = (await t.db.query<{ id: number }>(`SELECT id FROM entities WHERE name = 'Tova'`)).rows[0];
  if (found) return found.id;
  return (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person') RETURNING id`)).rows[0].id;
}
async function memory(content: string, cosine: number, opts: { archived?: boolean; daysAgo?: number } = {}) {
  const eid = await entity();
  const { rows } = await t.db.query<{ id: number }>(
    `INSERT INTO observations (entity_id, content, weight, added_at, archived_at) VALUES ($1, $2, 'medium', NOW() - make_interval(days => $3), $4) RETURNING id`,
    [eid, content, opts.daysAgo ?? 0, opts.archived ? new Date() : null]);
  const id = `obs-${eid}-${rows[0].id}`;
  await vectorUpsert(dbOf(t.env), [{ id, values: vec(tiltFor(cosine)), model: WORKERS_EMBEDDING_MODEL, metadata: { source: "observation", entity: "Tova", content } }]);
  return id;
}
async function dream(content: string, cosine: number): Promise<void> {
  const { rows } = await t.db.query<{ id: number }>(`INSERT INTO dreams (dream_date, content, created_at) VALUES ('2026-09-20', $1, NOW() - interval '1 day') RETURNING id`, [content]);
  await vectorUpsert(dbOf(t.env), [{ id: `dream-${rows[0].id}`, values: vec(tiltFor(cosine)), model: WORKERS_EMBEDDING_MODEL, metadata: { source: "dream", content, dream_date: "2026-09-20", recurring: "no" } }]);
}

const closestOf = (out: string) => out.slice(out.indexOf("**Closest"), out.indexOf("**Memories:**"));
const lines = (block: string) => block.split("\n").filter((l) => l.startsWith("- "));

test("at the Workers sizes the demotion is 0.314 and Closest's gap 0.628", () => {
  assert.equal(WORKERS_THRESHOLDS.archivedDemotion, 0.314);
  assert.equal(WORKERS_THRESHOLDS.closestArchivedGap, 0.628);
});

test("the only relevant memory is archived: it is returned, last, tagged, and has a line in Closest", async () => {
  await memory("the only memory about the gate: archived", 0.65, { archived: true, daysAgo: 100 });
  for (let i = 0; i < 9; i++) await memory(`unrelated fresh memory ${i}`, 0.3 - i * 0.01);
  const out = await handleMindSearch(t.env, { query: "the gate" });
  const memories = out.slice(out.indexOf("**Memories:**"));
  assert.ok(memories.includes("the only memory about the gate: archived"), out);
  assert.match(memories, /\[in the deep, ranked down\][^\n]*\nthe only memory about the gate/);
  assert.ok(memories.indexOf("unrelated fresh memory 8") < memories.indexOf("the only memory about the gate"), "it sinks to the bottom");
  const closest = lines(closestOf(out));
  assert.equal(closest.length, 3, "three lines, as ever");
  assert.ok(closest[0].includes("unrelated fresh memory 0") && closest[1].includes("unrelated fresh memory 1"), "the two nearest others keep the first seats");
  assert.match(closest[2], /obs #\d+ \(65\.0%\) \[in the deep, ranked down\]/, "and the archived one, nearest of all, the last");
});

test("a small n_results with an exact-name hit beside it does not cut the archived memory out", async () => {
  await memory("the only memory about the gate: archived", 0.65, { archived: true, daysAgo: 100 });
  for (let i = 0; i < 4; i++) await memory(`unrelated fresh memory ${i}`, 0.3 - i * 0.01);
  // Found by its words, nowhere near in vector space.
  await memory("we met at the Aberystwyth gate", 0.05);
  const out = await handleMindSearch(t.env, { query: "Aberystwyth gate", n_results: 3 });
  const memories = out.slice(out.indexOf("**Memories:**"));
  assert.ok(memories.includes("the only memory about the gate: archived"), out);
});

test("a memory that is not demoted is untouched by the seat: the nearest ones are the Closest lines", async () => {
  await memory("the nearest memory, fresh", 0.65);
  for (let i = 0; i < 5; i++) await memory(`unrelated fresh memory ${i}`, 0.3 - i * 0.01);
  const closest = lines(closestOf(await handleMindSearch(t.env, { query: "the gate" })));
  assert.equal(closest.length, 3);
  assert.match(closest[0], /obs #\d+ \(65\.0%\)/);
  assert.ok(closest.every((l) => !l.includes("[archived")));
});

test("an archived memory that is not the nearest is ranked down as before", async () => {
  await memory("the nearest memory, fresh", 0.65);
  await memory("a nearer-than-most archived one", 0.4, { archived: true, daysAgo: 100 });
  for (let i = 0; i < 5; i++) await memory(`unrelated fresh memory ${i}`, 0.3 - i * 0.01);
  const closest = lines(closestOf(await handleMindSearch(t.env, { query: "the gate" })));
  assert.ok(closest.every((l) => !l.includes("archived")), "0.40 less 0.628 is under every unrelated memory");
});

test("an archived memory with a fresh one about as near is ranked down as before: the demotion is for that", async () => {
  // Corin's #159 case at the Workers sizes: the archived one is nearest, by 0.10, less than half the 0.628 gap.
  await memory("the cat who owns the porch: archived", 0.6, { archived: true, daysAgo: 100 });
  await memory("the cat who owns the porch: fresh", 0.5);
  for (let i = 0; i < 4; i++) await memory(`unrelated fresh memory ${i}`, 0.3 - i * 0.01);
  const out = await handleMindSearch(t.env, { query: "quiet evening" });
  assert.ok(lines(closestOf(out)).every((l) => !l.includes("[archived")), "not among Closest's three: " + closestOf(out));
  // With one place and a type filter (which widens the pool), the fresh memory takes it and the archived one is past the cut.
  const one = await handleMindSearch(t.env, { query: "quiet evening", n_results: 1, type: "observation" });
  const memories = one.slice(one.indexOf("**Memories:**"));
  assert.ok(memories.includes("the cat who owns the porch: fresh"), one);
  assert.ok(!memories.includes("the cat who owns the porch: archived"), one);
});

// The reviewer's probes (review of 2b): one decision, one pool, and a seat never takes the top place.

async function thread(content: string, cosine: number): Promise<void> {
  await t.db.query(`INSERT INTO threads (id, thread_type, content, status) VALUES ('owe-1', 'task', $1, 'active')`, [content]);
  await vectorUpsert(dbOf(t.env), [{ id: "thread-owe-1", values: vec(tiltFor(cosine)), model: WORKERS_EMBEDDING_MODEL, metadata: { source: "thread", thread_id: "owe-1", thread_type: "task", content } }]);
}
const memoriesOf = (out: string) => out.slice(out.indexOf("**Memories:**"));

test("n_results 1: the live top memory keeps the one place; the archived nearest shows in Closest instead (F .50, M .82)", async () => {
  await memory("F the live memory", 0.5);
  await memory("M the archived memory", 0.82, { archived: true, daysAgo: 100 });
  await memory("L1 unrelated", 0.3);
  await memory("L2 unrelated", 0.2);
  const out = await handleMindSearch(t.env, { query: "quiet evening", n_results: 1, type: "observation" });
  assert.ok(memoriesOf(out).includes("F the live memory"), out);
  assert.ok(!memoriesOf(out).includes("M the archived memory"), "not instead of the top memory: " + out);
  const closest = lines(closestOf(out));
  assert.equal(closest.length, 3);
  assert.ok(closest[0].includes("F the live memory"));
  assert.ok(closest[2].includes("M the archived memory") && closest[2].includes("[in the deep, ranked down]"), closest.join("\n"));
});

test("n_results 3: the seat takes the last place, the top two are the live ones, and Closest agrees on who sank", async () => {
  await memory("F1 live", 0.5);
  await memory("F2 live", 0.49);
  await memory("F3 live", 0.48);
  await memory("M archived", 0.82, { archived: true, daysAgo: 100 });
  const out = await handleMindSearch(t.env, { query: "quiet evening", n_results: 3, type: "observation" });
  const mem = memoriesOf(out);
  assert.ok(mem.includes("F1 live") && mem.includes("F2 live") && mem.includes("M archived") && !mem.includes("F3 live"), out);
  assert.ok(mem.indexOf("M archived") > mem.indexOf("F2 live"), "last");
  const closest = lines(closestOf(out)).join("\n");
  assert.ok(closest.includes("M archived") && closest.includes("F1 live"), closest);
});

test("two archived memories tied for nearest are both kept (they are compared with the live ones, not with each other)", async () => {
  await memory("M1 archived", 0.8, { archived: true, daysAgo: 100 });
  await memory("M2 archived", 0.8, { archived: true, daysAgo: 100 });
  await memory("L1 live", 0.4);
  await memory("L2 live", 0.3);
  await memory("L3 live", 0.2);
  const out = await handleMindSearch(t.env, { query: "quiet evening" });
  const closest = lines(closestOf(out)).join("\n");
  assert.ok(closest.includes("M1 archived") && closest.includes("M2 archived") && closest.includes("L1 live"), closest);
  assert.ok(memoriesOf(out).includes("M1 archived") && memoriesOf(out).includes("M2 archived"), out);
});

test("a thread nearly as near as the archived memory keeps it down in both places: one pool for both sections", async () => {
  await memory("M archived", 0.7, { archived: true, daysAgo: 100 });
  await thread("I owe Bram the gateway fix", 0.68);
  await memory("L1 live", 0.2);
  await memory("L2 live", 0.1);
  const out = await handleMindSearch(t.env, { query: "quiet evening", n_results: 4 });
  assert.ok(!lines(closestOf(out)).join(" ").includes("M archived"), "the thread leads it by 0.02: no seat in Closest: " + closestOf(out));
  assert.equal(lines(closestOf(out)).length, 3);
  // The decision is one: without the thread the same archived memory leads by 0.50 and has its line.
  assert.deepEqual(sunkSeats([cand(1, 0.7, { demoted: true }), cand(2, 0.68, { kind: "thread" }), cand(3, 0.2), cand(4, 0.1)], 0.628), []);
  assert.deepEqual(sunkSeats([cand(1, 0.7, { demoted: true }), cand(3, 0.2), cand(4, 0.1)], 0.628), ["obs-1-1"]);
});

test("the only relevant row is a dream: it is returned under the daemon's reading; Closest keeps record first and leaves it out", async () => {
  await dream("the gate swung open on its own", 0.65);
  for (let i = 0; i < 5; i++) await memory(`unrelated fresh memory ${i}`, 0.3 - i * 0.01);
  const out = await handleMindSearch(t.env, { query: "the gate" });
  const memories = out.slice(out.indexOf("**Memories:**"));
  assert.ok(memories.includes("The daemon's reading") && memories.includes("the gate swung open on its own"), out);
  assert.ok(!closestOf(out).includes("dream"), "record first: a dream is not among Closest's lines while memories can fill them");
});

// ---- the block alone ----------------------------------------------------------

const cand = (n: number, cosine: number, extra: Partial<ClosestCandidate> = {}): ClosestCandidate =>
  ({ kind: "observation", ref: `obs #${n}`, vectorId: `obs-1-${n}`, cosine, preview: `m${n}`, ...extra });

test("closestTop: the nearest, demoted and sunk, takes the last seat; the gap is the model's", () => {
  const pool = [cand(1, 0.65, { demoted: true, tags: " [in the deep, ranked down]" }), cand(2, 0.3), cand(3, 0.29), cand(4, 0.28), cand(5, 0.27)];
  const wk = closestTop(pool, { archivedGap: WORKERS_THRESHOLDS.closestArchivedGap }).map((c) => c.vectorId);
  assert.deepEqual(wk, ["obs-1-2", "obs-1-3", "obs-1-1"]);
  // At the baseline's gap (0.30) it is above the unrelated ones anyway, and heads nothing it should not: 0.65 - 0.30 = 0.35 > 0.30.
  assert.deepEqual(closestTop(pool).map((c) => c.vectorId), ["obs-1-1", "obs-1-2", "obs-1-3"]);
});

test("closestTop: a sunk, demoted nearest and an entity-named seat both keep a line", () => {
  const named = new Set(["obs-1-9"]);
  const pool = [cand(1, 0.65, { demoted: true }), cand(2, 0.3), cand(3, 0.29), cand(4, 0.28), cand(9, 0.1)];
  const ids = closestTop(pool, { archivedGap: 0.628, named }).map((c) => c.vectorId);
  assert.equal(ids.length, 3);
  assert.ok(ids.includes("obs-1-1") && ids.includes("obs-1-9"), ids.join(","));
  assert.equal(ids[0], "obs-1-2");
});

test("closestTop: a lead of less than half the gap does not earn the seat; half or more does", () => {
  const near = (lead: number) => [cand(1, 0.3 + lead, { demoted: true }), cand(2, 0.3), cand(3, 0.29), cand(4, 0.28)];
  assert.deepEqual(closestTop(near(0.313), { archivedGap: 0.628 }).map((c) => c.vectorId), ["obs-1-2", "obs-1-3", "obs-1-4"], "0.313 is under half of 0.628");
  assert.deepEqual(closestTop(near(0.314), { archivedGap: 0.628 }).map((c) => c.vectorId), ["obs-1-2", "obs-1-3", "obs-1-1"], "0.314 is half");
});

test("closestTop: a demoted nearest already in the lines is not seated twice; a derived nearest follows record first", () => {
  const pool = [cand(1, 0.9, { demoted: true }), cand(2, 0.5), cand(3, 0.4)];
  assert.deepEqual(closestTop(pool, { archivedGap: 0.628 }).map((c) => c.vectorId), ["obs-1-2", "obs-1-3", "obs-1-1"], "three lines, once each");
  const withDerived = [cand(1, 0.95, { derived: true }), cand(2, 0.5), cand(3, 0.4), cand(4, 0.3)];
  assert.deepEqual(closestTop(withDerived).map((c) => c.vectorId), ["obs-1-2", "obs-1-3", "obs-1-4"]);
});

test("leadsClearly: by at least half the gap over every other, and trivially when there is no other", () => {
  assert.equal(leadsClearly(0.65, [0.3, 0.2], 0.628), true);
  assert.equal(leadsClearly(0.65, [0.34], 0.628), false);
  assert.equal(leadsClearly(0.65, [], 0.628), true);
});

test("sunkSeats: archived candidates that lead the best LIVE one by half the gap; never each other", () => {
  const live = [cand(2, 0.3), cand(3, 0.2)];
  assert.deepEqual(sunkSeats([cand(1, 0.65, { demoted: true }), ...live], 0.628), ["obs-1-1"]);
  assert.deepEqual(sunkSeats([cand(1, 0.65, { demoted: true }), cand(4, 0.65, { demoted: true }), ...live], 0.628), ["obs-1-1", "obs-1-4"], "a tie keeps both");
  assert.deepEqual(sunkSeats([cand(1, 0.5, { demoted: true }), ...live], 0.628), [], "0.20 is under 0.314");
  assert.deepEqual(sunkSeats([cand(1, 0.65, { demoted: true }), cand(5, 0.34), ...live], 0.628), [], "a live one within 0.314");
  assert.deepEqual(sunkSeats([cand(1, 0.5, { demoted: true }), cand(4, 0.2, { demoted: true })], 0.628), ["obs-1-1", "obs-1-4"], "no live candidate to lose to");
  assert.deepEqual(sunkSeats([cand(1, 0.95, { derived: true }), cand(4, 0.9, { demoted: true, derived: true }), cand(2, 0.3), cand(3, 0.2)], 0.628), [], "record first: derived rows are not in the pool");
});
