/**
 * Round 2, fix 20: counts and small writes (writes #5, #6; daemon ML1, L1, L3, L4, L5; links #8, #9). Each test failed before the
 * fix; the missed ageing week is tests/ageing.test.ts (19b), and Self's "named" is tests/dashboard-self.test.ts.
 *
 * The world is invented (Tova, the Ledger, the Shore): no real mind's.
 */
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { computeCompassExercise } from "../src/daemon/compass-exercise";
import { consolidateRelatedObservations } from "../src/daemon/consolidation";
import { analyzeRelationGraph } from "../src/daemon/graph";
import { unaccessedPenaltySql } from "../src/daemon/novelty";
import { cleanupStaleOrphans } from "../src/daemon/orphans";
import { computeStaleThreads } from "../src/daemon/stale-threads";
import { dbOf } from "../src/db";
import { handleApiIdentity } from "../src/http/handlers/identity";
import { readRemovedSince } from "../src/memory/removals";
import { SEARCH_LINK_RANK } from "../src/shared/constants";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { toolParameterProblem } from "../src/shared/parameters";
import { COMPASS_ASSERT_TOOL } from "../src/tools/compass/assert";
import { COMPASS_CALIBRATE_TOOL } from "../src/tools/compass/calibrate";
import { handleGraphShape } from "../src/tools/graph/shape";
import { handleMindDelete } from "../src/tools/mind/delete";
import { handleMindWrite } from "../src/tools/mind/write";
import { linkTerms } from "../src/tools/mind/search-links";
import { SPINE_AMEND_TOOL } from "../src/tools/spine/amend";
import type { Env } from "../src/types";
import { failWhen } from "./helpers/spy-db";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";

const DAY = 86_400_000;
let t: TestDb;
let restore: () => void;
const utc = (): Env => ({ ...t.env, MIND_TIMEZONE: "UTC" }) as Env;

// A vector that says only whether the text is about the tide.
function vec(text: string): number[] {
  const v = new Array(768).fill(0);
  if (/tide/i.test(text)) v[0] = 1; else v[1] = 1;
  return v;
}

before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
  restore = setEmbedderForTests(async (_env, text) => vec(text));
});
after(async () => { restore(); await t.stop(); });
beforeEach(async () => {
  await t.db.exec(`TRUNCATE observations, entities, embeddings, co_surfacing, daemon_proposals, compass, identity, deep_moves,
      consolidation_groups, removals, orphan_observations, threads RESTART IDENTITY CASCADE`);
});

const q = async (sql: string, p: unknown[] = []) => (await t.db.query<any>(sql, p)).rows;
async function entity(name: string, type = "concept"): Promise<number> {
  return (await q(`INSERT INTO entities (name, entity_type) VALUES ($1, $2) RETURNING id`, [name, type]))[0].id;
}
async function obs(entityId: number, content: string, at: Date, extra: { weight?: string; known_as?: string } = {}): Promise<number> {
  return (await q(
    `INSERT INTO observations (entity_id, content, added_at, weight, context, known_as) VALUES ($1, $2, $3, $4, 'default', $5) RETURNING id`,
    [entityId, content, at.toISOString(), extra.weight ?? "medium", extra.known_as ?? null]))[0].id;
}

// ── writes #5: what went with a removal is not counted as removed ─────────

test("writes #5 (R2-W1): deleting one gist counts one removed, not two (its group row went with it)", async () => {
  await handleMindWrite(t.env, { type: "observation", entity_name: "Garden", observations: ["The beans came up.", "The beans need poles."] });
  const ids = (await q(`SELECT o.id FROM observations o JOIN entities e ON e.id = o.entity_id WHERE e.name = 'Garden' ORDER BY o.id`)).map((r) => Number(r.id));
  const ent = (await q(`SELECT id FROM entities WHERE name = 'Garden'`))[0].id;
  const gist = (await q(`INSERT INTO observations (entity_id, content, source, known_as, written_by) VALUES ($1, 'The beans are growing and need poles.', 'consolidated', 'derived', 'daemon:consolidation') RETURNING id`, [ent]))[0].id;
  await q(`INSERT INTO consolidation_groups (summary, entity_id, source_observation_ids, consolidated_observation_id) VALUES ('The beans are growing and need poles.', $1, $2, $3)`, [ent, ids, gist]);
  const since = new Date(Date.now() - 1000);
  await handleMindDelete(t.env, { observation_id: Number(gist) });
  const removed = await readRemovedSince(t.env, since);
  assert.equal(removed.reduce((s, r) => s + r.count, 0), 1, "one memory was deleted");
});

test("writes #5 (R2-W2): merging two names removes nothing the mind wrote; the ledger keeps the merge's rows under its own name", async () => {
  await handleMindWrite(t.env, { type: "observation", entity_name: "Tova", observations: ["Tova likes tea."] });
  await handleMindWrite(t.env, { type: "observation", entity_name: "Tova Hale", observations: ["Tova Hale lives by the river."] });
  const since = new Date(Date.now() - 1000);
  const from = Number((await q(`SELECT id FROM entities WHERE name = 'Tova Hale'`))[0].id);
  const into = Number((await q(`SELECT id FROM entities WHERE name = 'Tova'`))[0].id);
  await handleGraphShape(t.env, { action: "merge", merge_from_id: from, merge_into_id: into });
  assert.deepEqual(await readRemovedSince(t.env, since), [], "two names became one");
  assert.deepEqual((await q(`SELECT table_name, row_id FROM removals`)).map((r) => [r.table_name, r.row_id]), [["merged_entities", String(from)]]);
});

// ── writes #6: weights are 0 to 1 ─────────────────────────────────────────

test("writes #6 (R2-W3): a compass or spine weight outside 0 to 1 is refused, over MCP and over HTTP", async () => {
  assert.match(toolParameterProblem(COMPASS_ASSERT_TOOL.inputSchema as Record<string, unknown>, { content: "Tell the truth kindly", kind: "value", weight: 70 }) ?? "", /weight/);
  assert.match(toolParameterProblem(COMPASS_CALIBRATE_TOOL.inputSchema as Record<string, unknown>, { compass_id: 1, new_weight: -3 }) ?? "", /new_weight/);
  assert.match(toolParameterProblem(SPINE_AMEND_TOOL.inputSchema as Record<string, unknown>, { action: "add", section: "core.x", content: "c", weight: 1.5 }) ?? "", /weight/);
  assert.equal(toolParameterProblem(COMPASS_ASSERT_TOOL.inputSchema as Record<string, unknown>, { content: "c", kind: "value", weight: 0.7 }), null);

  const post = (body: unknown) => handleApiIdentity(new Request("http://mind/api/identity", { method: "POST", body: JSON.stringify(body) }), t.env, ["", "identity"]);
  await assert.rejects(post({ section: "core.tide", content: "I keep the tide tables", weight: 70 }), /weight/);
  assert.equal((await q(`SELECT 1 FROM identity`)).length, 0, "nothing was written");
});

// ── daemon ML1 and L5: consolidation walks on, and counts what it can gather ──

test("daemon ML1 (probe G): the house way walks past big entities with nothing to gather, to a smaller one that has a cluster", async () => {
  const env = utc();
  const old = new Date(Date.now() - 3 * DAY);
  const big1 = await entity("Ledger");
  const big2 = await entity("Workshop");
  const small = await entity("Shore");
  for (let i = 0; i < 14; i++) await obs(big1, `ledger line ${i}`, old);
  for (let i = 0; i < 13; i++) await obs(big2, `workshop note ${i}`, old);
  const tide: number[] = [];
  for (let i = 0; i < 3; i++) tide.push(await obs(small, `the tide came in fast, time ${i}`, old));
  for (let i = 0; i < 7; i++) await obs(small, `gulls on the wall, note ${i}`, old);
  for (const [a, b] of [[tide[0], tide[1]], [tide[1], tide[2]]]) {
    await q(`INSERT INTO co_surfacing (obs_a_id, obs_b_id, co_count, last_co_surfaced) VALUES ($1, $2, 5, NOW())`, [a, b]);
  }
  const gist = async () => ({ text: "The tide kept coming in fast.", model: "fake" });
  // A day tick looks at one entity: it was always the Ledger, which has nothing to gather.
  assert.equal(await consolidateRelatedObservations(env, 1, gist), 1);
});

test("daemon L5: the bar of 10 counts what this way can gather: not heavy memories, not the night's own gists", async () => {
  const env = utc();
  const old = new Date(Date.now() - 3 * DAY);
  const shore = await entity("Shore");
  const tide: number[] = [];
  for (let i = 0; i < 3; i++) tide.push(await obs(shore, `the tide came in fast, time ${i}`, old));
  for (let i = 0; i < 4; i++) await obs(shore, `gulls on the wall, note ${i}`, old);
  for (let i = 0; i < 3; i++) await obs(shore, `the storm of the year, part ${i}`, old, { weight: "heavy" });
  for (let i = 0; i < 2; i++) await obs(shore, `an older gist ${i}`, old, { known_as: "derived" });
  for (const [a, b] of [[tide[0], tide[1]], [tide[1], tide[2]]]) {
    await q(`INSERT INTO co_surfacing (obs_a_id, obs_b_id, co_count, last_co_surfaced) VALUES ($1, $2, 5, NOW())`, [a, b]);
  }
  const gist = async () => ({ text: "The tide kept coming in fast.", model: "fake" });
  assert.equal(await consolidateRelatedObservations(env, 2, gist), 0, "seven gatherable memories: under the bar (it counted twelve)");
});

// ── daemon L1 and L3: the compass and threads ─────────────────────────────

test("daemon L1 (probe E): a compass row with no assertion stamp is never asserted, not 'unexercised (90d+)'", async () => {
  await q(`INSERT INTO compass (kind, content) VALUES ('value', 'say the hard thing kindly')`);
  await q(`INSERT INTO compass (kind, content, last_asserted_at) VALUES ('value', 'keep the tide tables', NOW() - interval '120 days')`);
  const snap = await computeCompassExercise(utc());
  assert.deepEqual([snap.fresh, snap.stale, snap.unexercised, snap.never], [0, 0, 1, 1]);
});

test("daemon L3: a compass or threads read that fails is thrown, never stored as an empty compass or no stale threads", async () => {
  const failing = (match: RegExp): Env => ({
    ...t.env,
    DB_OVERRIDE: failWhen(dbOf(t.env), match, () => Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" }), { later: true }),
  }) as unknown as Env;
  await assert.rejects(computeCompassExercise(failing(/FROM compass/)), /statement timeout/);
  await assert.rejects(computeStaleThreads(failing(/FROM threads/)), /statement timeout/);
});

// ── daemon L5: orphans and the novelty floor ──────────────────────────────

test("daemon L5: a queued memory that has since surfaced leaves the not-surfaced queue", async () => {
  const shore = await entity("Shore");
  const id = await obs(shore, "the harbour wall in winter", new Date(Date.now() - 60 * DAY));
  await q(`INSERT INTO orphan_observations (observation_id) VALUES ($1)`, [id]);
  await q(`UPDATE observations SET last_surfaced_at = NOW(), surface_count = 1 WHERE id = $1`, [id]);
  await cleanupStaleOrphans(t.env);
  assert.equal((await q(`SELECT 1 FROM orphan_observations`)).length, 0);
});

test("daemon L5: the unaccessed penalty never takes a score under its weight's novelty floor", async () => {
  const shore = await entity("Shore");
  const id = await obs(shore, "the storm of the year", new Date(Date.now() - 60 * DAY), { weight: "heavy" });
  await q(`UPDATE observations SET access_count = 0 WHERE id = $1`, [id]);
  const n = Number((await q(`SELECT ${unaccessedPenaltySql("0.32")} AS n FROM observations WHERE id = $1`, [id]))[0].n);
  assert.ok(Math.abs(n - 0.3) < 1e-9, `the heavy floor is 0.3 (it was 0.27): ${n}`);
});

// ── links #8, #9 and daemon L4: the graph and search's link term ──────────

test("links #9 (P2): a relation from a thing to itself is one connection, and density never passes 1", () => {
  const g = analyzeRelationGraph([
    { from_entity: "Thimble", to_entity: "Thimble", relation_type: "echoes" },
    { from_entity: "Thimble", to_entity: "Ladle", relation_type: "near" },
    { from_entity: "Ladle", to_entity: "Ladle", relation_type: "echoes" },
  ]);
  assert.equal(g.centralNodes.find((n) => n.name === "Thimble")!.connections, 2);
  const [cluster] = g.relationClusters;
  assert.equal(cluster.density, 1);
});

test("daemon L4: relation clusters are biggest first by the whole cluster, not by its list cut to eight", () => {
  const chain = (prefix: string, n: number) =>
    Array.from({ length: n - 1 }, (_, i) => ({ from_entity: `${prefix}${i}`, to_entity: `${prefix}${i + 1}`, relation_type: "next" }));
  const g = analyzeRelationGraph([...chain("a", 9), ...chain("b", 10)]);
  assert.equal(g.relationClusters[0].entities[0].charAt(0), "b", "the cluster of ten comes first");
  assert.equal(g.relationClusters[0].entities.length, 8);
});

test("links #8 (P3): two links between the same two results lift once, by the stronger", () => {
  const A = { table: "observations" as const, id: "1" };
  const B = { table: "observations" as const, id: "2" };
  const candidates = [{ end: A, base: 0.9 }, { end: B, base: 0.8 }];
  const two = linkTerms(candidates, [
    { from: B, to: A, kind: "continues", strength: 0.5 },
    { from: B, to: A, kind: "resonates", strength: 1 },
  ], []);
  assert.equal(two.get("observations:2"), SEARCH_LINK_RANK.perLink);
});
