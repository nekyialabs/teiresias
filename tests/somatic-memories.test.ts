import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { SOMATIC_MIN_MEMORIES, computeSomaticMarkers, readSomaticMarkers } from "../src/daemon/somatic";
import { handleBondEnter } from "../src/tools/bond/enter";
import { startTestDb, type TestDb } from "./helpers/test-db";

// Item 12 (25 Oct 2026): a somatic marker is read from at least two DISTINCT
// memories the lexicon can read. Weights only weight the average. The bond
// line says "from N memories", N being those memories.

let t: TestDb;
before(async () => { t = await startTestDb(); });
after(async () => { await t.stop(); });
beforeEach(async () => {
  await t.db.exec(`
    DELETE FROM startles; DELETE FROM citations; DELETE FROM affect; DELETE FROM mind_lexicon;
    DELETE FROM observations; DELETE FROM entities;
  `);
});

async function entity(name: string, type = "concept"): Promise<number> {
  return (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, $2) RETURNING id`, [name, type])).rows[0].id;
}
async function remember(entityId: number, emotion: string | null, weight: string | null): Promise<number> {
  return (await t.db.query<{ id: number }>(
    `INSERT INTO observations (entity_id, content, emotion, weight) VALUES ($1, 'x', $2, $3) RETURNING id`, [entityId, emotion, weight])).rows[0].id;
}
const markerRow = async (id: number) =>
  (await t.db.query<{ affect_valence: number | null; affect_arousal: number | null; affect_n: number | null }>(
    `SELECT affect_valence, affect_arousal, affect_n FROM entities WHERE id = $1`, [id])).rows[0];

test("the floor is two memories", () => assert.equal(SOMATIC_MIN_MEMORIES, 2));

test("one heavy memory with one feeling word makes no marker", async () => {
  const e = await entity("the cliff path");
  await remember(e, "afraid", "heavy");          // weight 3, once one token: the old rule counted this as three votes
  assert.equal((await readSomaticMarkers(t.env))!.has(e), false);
});

test("one memory with three readable words is still one memory", async () => {
  const e = await entity("the cliff path");
  await remember(e, "afraid, scared, fear", "heavy");
  assert.equal((await readSomaticMarkers(t.env))!.has(e), false);
});

test("two memories make a marker; n is the memories, not the weighted votes", async () => {
  const e = await entity("the cliff path");
  await remember(e, "afraid", "heavy");          // 3 votes
  await remember(e, "afraid", "medium");         // 2 votes: 5 weighted votes, 2 memories
  const m = (await readSomaticMarkers(t.env))!.get(e)!;
  assert.equal(m.n, 2);
  assert.ok(m.valence < -0.45, `afraid reads raw (${m.valence})`);
});

test("a memory whose feeling the lexicon cannot read is not one of the two", async () => {
  const e = await entity("the cliff path");
  await remember(e, "afraid", "heavy");
  await remember(e, "zxqvlorn", "heavy");        // not a word the lexicon knows
  assert.equal((await readSomaticMarkers(t.env))!.has(e), false);
  await remember(e, "scared", "light");
  assert.equal((await readSomaticMarkers(t.env))!.get(e)!.n, 2, "the unreadable one is still not counted");
});

test("a negated feeling is not a readable memory either", async () => {
  const e = await entity("the cliff path");
  await remember(e, "afraid", "heavy");
  await remember(e, "not afraid", "heavy");
  assert.equal((await readSomaticMarkers(t.env))!.has(e), false, "'not afraid' casts no vote, so it is no second memory");
});

test("weights only weight the average", async () => {
  const e = await entity("the garden");
  await remember(e, "afraid", "light");          // 1 vote at about -0.65
  await remember(e, "calm", "heavy");            // 3 votes at +0.6
  const m = (await readSomaticMarkers(t.env))!.get(e)!;
  assert.equal(m.n, 2);
  assert.equal(m.valence, Math.round(((-0.65 * 1 + 0.6 * 3) / 4) * 100) / 100, "weighted mean of the two words");
});

test("a marker whose entity no longer qualifies is cleared, one that does is rewritten", async () => {
  const stale = await entity("stale");
  await remember(stale, "afraid", "heavy");      // one memory only
  await t.db.query(`UPDATE entities SET affect_valence = -0.65, affect_arousal = 0.75, affect_n = 3 WHERE id = $1`, [stale]);
  const kept = await entity("kept");
  await remember(kept, "calm", "medium");
  await remember(kept, "calm", "light");
  const faded = await entity("faded");
  const a = await remember(faded, "afraid", "heavy");
  const b = await remember(faded, "afraid", "heavy");
  assert.equal(await computeSomaticMarkers(t.env), 2);
  assert.equal((await markerRow(faded)).affect_n, 2);
  // The heavy era is archived: the marker goes with it.
  await t.db.query(`UPDATE observations SET archived_at = NOW() WHERE id = ANY($1::int[])`, [[a, b]]);
  assert.equal(await computeSomaticMarkers(t.env), 1);
  assert.deepEqual(await markerRow(stale), { affect_valence: null, affect_arousal: null, affect_n: null });
  assert.deepEqual(await markerRow(faded), { affect_valence: null, affect_arousal: null, affect_n: null });
  assert.equal((await markerRow(kept)).affect_n, 2);
});

test("bond_enter says 'from N memories', and a stale one-memory marker shows no line", async () => {
  const tova = await entity("Tova", "person");
  await remember(tova, "tender", "medium");
  await remember(tova, "tender", "light");
  await remember(tova, "tender", "heavy");
  await computeSomaticMarkers(t.env);
  const out = await handleBondEnter(t.env, { name: "Tova" });
  assert.match(out, /\*\*Sits:\*\* sits \w+ in me \(valence \+[\d.]+, arousal [\d.]+, from 3 memories\)/);
  assert.doesNotMatch(out, /signals/);

  // A marker left at n = 1 (it cannot be written now) is not shown.
  await t.db.query(`UPDATE entities SET affect_n = 1 WHERE id = $1`, [tova]);
  assert.doesNotMatch(await handleBondEnter(t.env, { name: "Tova" }), /\*\*Sits:\*\*/);
});

test("graph_look of a non-person entity shows the felt charge only from two memories (the same floor as bond_enter)", async () => {
  const { handleGraphLook } = await import("../src/tools/graph/look");
  const garden = await entity("the garden");
  await remember(garden, "calm", "medium");
  await t.db.query(`UPDATE entities SET affect_valence = 0.6, affect_arousal = 0.15, affect_n = 1 WHERE id = $1`, [garden]);
  assert.doesNotMatch(await handleGraphLook(t.env, { name: "the garden" }), /felt charge/);
  await remember(garden, "calm", "light");
  await computeSomaticMarkers(t.env);
  assert.match(await handleGraphLook(t.env, { name: "the garden" }), /felt charge: leans \w+ \(valence \+0\.6\d?, arousal 0\.15, from 2\)/);
});
