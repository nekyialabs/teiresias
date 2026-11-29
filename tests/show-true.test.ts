// Show what is true (round 2 plan, phase 2; cross-system conflict 2, 29 Nov 2026). Four states, one rule each:
// a replaced fact is never shown, cued, offered or raised as current; a memory in the deep is reached by search and
// recall but rises only by redolence; a memory she let go never rises (the house's answer 2); the daemon's own rows
// are never the mind's activity. These invert the audit's probes. Names and memories are invented.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { runEmbeddingBackfill } from "../src/daemon/embedding-backfill";
import { runRedolence } from "../src/daemon/redolence";
import { readUnshownRisen } from "../src/daemon/risen";
import { consolidateRelatedObservations } from "../src/daemon/consolidation";
import { computeBondWarmth } from "../src/daemon/bond-warmth";
import { readTickBasis } from "../src/daemon/tick-reads";
import { computeEntityCounts } from "../src/daemon/warmth";
import { insertDerived } from "../src/memory/derive";
import { daemonContext } from "../src/memory/context";
import { withTx } from "../src/memory/tx";
import { archiveObservation } from "../src/shared/archive-observation";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import type { Env } from "../src/types";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
let restore: () => void;
const q = async (sql: string, p: unknown[] = []) => (await t.db.query<any>(sql, p)).rows;
const env = () => t.env as Env;

// Texts about the tide house are one point in vector space; everything else another.
function vec(text: string): number[] {
  const v = new Array(768).fill(0);
  if (/tide house/i.test(text)) v[0] = 1; else v[1] = 1;
  return v;
}

before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
  restore = setEmbedderForTests(async (_env, text) => vec(text));
});
after(async () => { restore(); await t.stop(); });
beforeEach(async () => {
  await q(`TRUNCATE observations, entities, embeddings, risen, deep_moves, subconscious, co_surfacing, consolidation_groups, daemon_proposals RESTART IDENTITY CASCADE`);
});

async function person(name: string): Promise<number> {
  return (await q(`INSERT INTO entities (name, entity_type) VALUES ($1, 'person') RETURNING id`, [name]))[0].id;
}

async function write(entity: number, content: string, extra: { addedDaysAgo?: number; weight?: string } = {}): Promise<number> {
  return (await q(`INSERT INTO observations (entity_id, content, added_at, weight) VALUES ($1, $2, NOW() - make_interval(days => $3), $4) RETURNING id`,
    [entity, content, extra.addedDaysAgo ?? 0, extra.weight ?? "medium"]))[0].id;
}

test("X2: a replaced fact in the deep never rises, even cued by the memory that replaced it", async () => {
  const juno = await person("Juno");
  const old = await write(juno, "Juno keeps the tide house in Leeds", { addedDaysAgo: 90, weight: "light" });
  await runEmbeddingBackfill(env());
  const fix = await write(juno, "Juno keeps the tide house in York now", { addedDaysAgo: 50 });
  await q(`UPDATE observations SET superseded_by = $1, valid_until = NOW() - INTERVAL '50 days', archived_at = NOW() - INTERVAL '1 day' WHERE id = $2`, [fix, old]);
  await q(`UPDATE observations SET supersedes = $1 WHERE id = $2`, [old, fix]);
  await write(juno, "Went to the tide house with Juno, the York one");
  await runEmbeddingBackfill(env());
  const risen = await runRedolence(env(), 0, { touch: false });
  assert.ok(!risen.some((r) => r.observation_id === old), "a superseded fact never rises");
});

test("X2: a fact whose valid_until has passed is replaced too, and never rises", async () => {
  const juno = await person("Juno");
  const old = await write(juno, "Juno rents the tide house until the summer", { addedDaysAgo: 90, weight: "light" });
  await runEmbeddingBackfill(env());
  await q(`UPDATE observations SET valid_until = NOW() - INTERVAL '10 days', archived_at = NOW() - INTERVAL '1 day' WHERE id = $1`, [old]);
  await write(juno, "Juno talked about the tide house again");
  await runEmbeddingBackfill(env());
  const risen = await runRedolence(env(), 0, { touch: false });
  assert.ok(!risen.some((r) => r.observation_id === old));
});

test("let go never rises (the house's answer 2); a memory the deep pass took still does", async () => {
  const juno = await person("Juno");
  const letGo = await write(juno, "The tide house smelled of rope that winter", { addedDaysAgo: 90, weight: "light" });
  const faded = await write(juno, "The tide house had a blue door", { addedDaysAgo: 90, weight: "light" });
  await runEmbeddingBackfill(env());
  assert.ok(await archiveObservation(env(), letGo, { by: "self", rule: "let_go", reason: "it taught nothing" }));
  // The deep pass's own move: archived with its own rule, not hers.
  await q(`UPDATE observations SET archived_at = NOW() - INTERVAL '1 day' WHERE id = $1`, [faded]);
  await q(`INSERT INTO deep_moves (observation_id, move, by, rule) VALUES ($1, 'to_deep', 'daemon:archive', 'light')`, [faded]);
  await write(juno, "Back at the tide house today");
  await runEmbeddingBackfill(env());
  const risen = await runRedolence(env(), 0, { touch: false });
  const ids = risen.map((r) => r.observation_id);
  assert.ok(!ids.includes(letGo), "let go never rises");
  assert.ok(ids.includes(faded), "the deep pass's memory still rises by redolence");
});

test("let go then rescued and faded again by the deep pass may rise: only the newest move counts", async () => {
  const juno = await person("Juno");
  const m = await write(juno, "The tide house's stairs creaked", { addedDaysAgo: 90, weight: "light" });
  await runEmbeddingBackfill(env());
  await archiveObservation(env(), m, { by: "self", rule: "let_go" });
  await q(`UPDATE observations SET archived_at = NULL WHERE id = $1`, [m]);
  await q(`INSERT INTO deep_moves (observation_id, move, by, rule, at) VALUES ($1, 'rescued', 'self', NULL, NOW() + INTERVAL '1 second')`, [m]);
  await q(`UPDATE observations SET archived_at = NOW() WHERE id = $1`, [m]);
  await q(`INSERT INTO deep_moves (observation_id, move, by, rule, at) VALUES ($1, 'to_deep', 'daemon:archive', 'light', NOW() + INTERVAL '2 seconds')`, [m]);
  await write(juno, "The tide house again");
  await runEmbeddingBackfill(env());
  const risen = await runRedolence(env(), 0, { touch: false });
  assert.ok(risen.some((r) => r.observation_id === m));
});

test("the landing's risers leave out one replaced or let go since it rose", async () => {
  const juno = await person("Juno");
  const a = await write(juno, "A riser that stays true", { addedDaysAgo: 90 });
  const b = await write(juno, "A riser replaced after it rose", { addedDaysAgo: 90 });
  const c = await write(juno, "A riser she let go after it rose", { addedDaysAgo: 90 });
  const fix = await write(juno, "What is true now");
  await q(`UPDATE observations SET archived_at = NOW() - INTERVAL '2 days' WHERE id IN ($1, $2)`, [a, b]);
  await archiveObservation(env(), c, { by: "self", rule: "let_go" });
  for (const id of [a, b, c]) await q(`INSERT INTO risen (source_type, source_id, score) VALUES ('observation', $1, 0.9)`, [id]);
  await q(`UPDATE observations SET superseded_by = $1 WHERE id = $2`, [fix, b]);
  const shown = await readUnshownRisen(env(), 10);
  assert.deepEqual(shown.rows.map((r) => r.sourceId), [a]);
  assert.equal(shown.total, 1);
});

// ---- the daemon's own rows are not the mind's activity (round 2: daemon H1, M2) ----

const DAY = 86_400_000;
const utc = (): Env => ({ ...t.env, MIND_TIMEZONE: "UTC" }) as Env;
async function at(entity: number, content: string, when: Date): Promise<number> {
  return (await q(`INSERT INTO observations (entity_id, content, added_at, weight, context) VALUES ($1, $2, $3, 'medium', 'default') RETURNING id`,
    [entity, content, when.toISOString()]))[0].id;
}

test("probe B: a gist the night just wrote does not raise its own originals from the deep in the same tick", async () => {
  const sea = (await q(`INSERT INTO entities (name, entity_type) VALUES ('Shore', 'concept') RETURNING id`))[0].id;
  const old = new Date(Date.now() - 3 * DAY);
  const tide: number[] = [];
  for (let i = 0; i < 3; i++) tide.push(await at(sea, `the tide house's tide came in fast, time ${i}`, old));
  for (let i = 0; i < 9; i++) await at(sea, `gulls on the wall, note ${i}`, old);
  for (const [a, b] of [[tide[0], tide[1]], [tide[1], tide[2]]]) {
    await q(`INSERT INTO co_surfacing (obs_a_id, obs_b_id, co_count, last_co_surfaced) VALUES ($1, $2, 2, NOW())`, [a, b]);
  }
  await runEmbeddingBackfill(utc());
  const groups = await consolidateRelatedObservations(utc(), 2, async () => ({ text: "The tide house's tide kept coming in fast.", model: "fake" }));
  assert.equal(groups, 1, "one gist made, its originals archived");
  const risen = await runRedolence(utc(), 0, { touch: false });
  assert.deepEqual(risen, [], "nothing the mind wrote cued a rising");
});

test("probe C: the night's gist neither warms a bond nor makes a thing hot", async () => {
  const odile = await person("Odile");
  const source = await at(odile, "Odile lent me the blue coat", new Date(Date.now() - 20 * DAY));
  assert.equal((await computeBondWarmth(utc())).find((b) => b.name === "Odile")!.state, "distant");
  await withTx(utc(), (tx) => insertDerived(tx, daemonContext("consolidation"), "observations", {
    entity_id: odile, content: "Odile is generous with what she has.", weight: "medium", source: "consolidated", context: "default",
  }, [{ sourceTable: "observations", sourceId: source, role: "summarizes" }]));
  const after = (await computeBondWarmth(utc())).find((b) => b.name === "Odile")!;
  assert.equal(after.state, "distant", "still 20 days since she wrote of Odile");
  const basis = await readTickBasis(utc(), new Date());
  assert.equal(computeEntityCounts(basis.recentObs ?? [])["Odile"], undefined, "the gist is not a mention");
  // What she writes still counts, as ever.
  await at(odile, "Odile came by for tea", new Date());
  assert.equal((await computeBondWarmth(utc())).find((b) => b.name === "Odile")!.state, "warm");
});
