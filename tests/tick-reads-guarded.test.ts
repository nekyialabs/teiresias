/**
 * Phase 2, part A, item 3: the tick's opening reads (the 48-hour observation
 * window and the relation graph) are guarded as the mood read is. A read that
 * fails is recorded as a failed pass, the tick goes on with a "basis
 * unavailable" mark, only the analysis that needs the missing read is held
 * back, and every other pass runs. One mind's failure never ends its tick
 * before the passes, and another mind's tick is untouched.
 */
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { processSubconscious } from "../src/daemon/index";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import type { Env } from "../src/types";
import { startTestDb, type TestDb } from "./helpers/test-db";
import { dbOf } from "../src/db";
import { failWhen } from "./helpers/spy-db";

let a: TestDb;
let b: TestDb;
let restoreEmbedder: () => void;

before(async () => {
  restoreEmbedder = setEmbedderForTests(async () => Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));
  a = await startTestDb();
  b = await startTestDb();
});
after(async () => {
  restoreEmbedder();
  await a.stop();
  await b.stop();
});
beforeEach(async () => {
  for (const t of [a, b]) {
    await t.db.exec(`TRUNCATE night_log, subconscious, landings, mood_log, relations, observations, entities RESTART IDENTITY CASCADE`);
    await t.db.query(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person'), ('Corin', 'person')`);
    await t.db.query(`INSERT INTO observations (entity_id, content, context, weight) VALUES (1, 'tea in the park', 'default', 'heavy'), (2, 'a long walk', 'default', 'medium')`);
    await t.db.query(`INSERT INTO relations (from_entity, to_entity, relation_type) VALUES ('Tova', 'Corin', 'friend')`);
  }
});

const nightLog = async (t: TestDb) => (await t.db.query<{ pass: string; ok: boolean }>(`SELECT pass, ok FROM night_log ORDER BY id`)).rows;
const snapshot = async (t: TestDb) => JSON.parse((await t.db.query<{ data: string }>(`SELECT data FROM subconscious WHERE id = 1`)).rows[0].data);

/** An env whose statements matching `fails` throw a statement timeout. */
function failing(t: TestDb, fails: RegExp): Env {
  return {
    ...t.env,
    DB_OVERRIDE: failWhen(dbOf(t.env), fails, () => Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" }), { later: true }),
  } as unknown as Env;
}

test("a good tick: the snapshot has the analysis, and no read is put on the night's record", async () => {
  assert.deepEqual(await processSubconscious(a.env), { ran: true });
  const state = await snapshot(a);
  assert.ok(Array.isArray(state.hot_entities) && state.hot_entities.length > 0);
  assert.ok(state.graph_stats.total_relations === 1);
  assert.equal(state.observations_unavailable, undefined);
  assert.equal(state.relations_unavailable, undefined);
  const log = await nightLog(a);
  assert.ok(!log.some((r) => /read$/.test(r.pass) && r.pass !== "Mood read"), "the opening reads are not passes of the night unless they fail");
});

test("the observation window failing: the tick completes, the failure is recorded, nothing built from the window is invented, and the other mind is untouched", async () => {
  const bad = failing(a, /FROM observations o\s+JOIN entities e ON o\.entity_id = e\.id\s+WHERE o\.added_at > \$1[\s\S]*?ORDER BY o\.added_at DESC/);
  const [ra, rb] = await Promise.allSettled([processSubconscious(bad), processSubconscious(b.env)]);
  assert.equal(ra.status, "fulfilled", "the mind whose read fails still completes its tick");
  assert.equal(rb.status, "fulfilled");
  assert.deepEqual((await nightLog(a)).find((r) => r.pass === "Recent observations read"), { pass: "Recent observations read", ok: false });
  assert.ok((await nightLog(a)).some((r) => r.pass === "Weather front" && r.ok), "the other passes ran");
  const state = await snapshot(a);
  assert.equal(state.observations_unavailable, true);
  assert.equal(state.hot_entities, undefined, "no hot list from a window that was not read");
  assert.equal(state.recurring_patterns, undefined);
  assert.equal(state.context_clusters, undefined);
  assert.equal(state.graph_stats.total_relations, 1, "the graph, which does not need the window, is there");
  assert.ok(state.living_surface.failed_passes.some((p: { pass: string }) => p.pass === "Recent observations read"), "mind_health sees it");
  // The other mind has all of it.
  const other = await snapshot(b);
  assert.ok(other.hot_entities.length > 0);
  assert.equal(other.observations_unavailable, undefined);
});

test("the relation graph failing: the tick completes, and only the graph (and what needs it) is held back", async () => {
  const bad = failing(a, /FROM relations\s*$/);
  assert.deepEqual(await processSubconscious(bad), { ran: true });
  assert.deepEqual((await nightLog(a)).find((r) => r.pass === "Relations read"), { pass: "Relations read", ok: false });
  const state = await snapshot(a);
  assert.equal(state.relations_unavailable, true);
  assert.equal(state.central_nodes, undefined);
  assert.equal(state.graph_stats, undefined);
  assert.equal(state.hot_entities, undefined, "warmth rides on connectivity: held back with the graph");
  assert.ok(Array.isArray(state.context_clusters), "the clusters need only the window");
  assert.ok((await nightLog(a)).some((r) => r.pass === "Weather front" && r.ok));
});
