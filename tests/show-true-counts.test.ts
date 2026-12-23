// Show what is true, the offers and the counts (round 2 plan, phase 2; links #3, #4, #11; cross-system X6, X8,
// 29 Nov 2026). An offer pairs live memories only, and one made before shows its memory's state; a thing's size is its
// live memories; the dashboard's "live" leaves out an expired fact; Home counts what she can reach, and "today" what
// she wrote. These invert the probes P5 and P10. Names and memories are invented.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { runProposals } from "../src/daemon/proposals";
import { insertProposal } from "../src/memory/proposals";
import { handleMindProposals } from "../src/tools/ritual/tend";
import { mcpContext } from "../src/memory/context";
import { memoryCounts } from "../src/http/screens/lab";
import { homeCard } from "../src/http/screens/home";
import { obsStateSql, obsStatesOf, screenCtx } from "../src/http/screens/common";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { dbOf } from "../src/db";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { tagForTests } from "./helpers/tag";

let t: TestDb;
let restoreEmbedder: () => void;
let seq = 0;
const real = { log: console.log };
const unit = (axis: number): number[] => Array.from({ length: 768 }, (_, i) => (i === axis ? 1 : 0));

before(async () => {
  restoreEmbedder = setEmbedderForTests(async () => tagForTests(unit(700)));
  t = await startTestDb();
});
after(async () => { restoreEmbedder(); await t.stop(); });
beforeEach(async () => {
  console.log = () => {};
  for (const table of ["daemon_proposals", "co_surfacing", "observations", "relations", "entities"]) await t.db.exec(`DELETE FROM ${table}`);
  await allowExternalFlowsForTests(t);
  seq = 0;
});
afterEach(() => { console.log = real.log; });

async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await t.db.query<T>(sql, params)).rows;
}
async function entity(name = `Thing ${++seq}`): Promise<number> {
  return (await rows<{ id: number }>(
    `INSERT INTO entities (name, entity_type, created_at) VALUES ($1, 'concept', NOW() - INTERVAL '100 days') RETURNING id`, [name]))[0].id;
}
async function obs(e: number, content: string, hours: number): Promise<number> {
  return (await rows<{ id: number }>(
    `INSERT INTO observations (entity_id, content, written_by, known_as, source, added_at) VALUES ($1, $2, 'self', 'lived', 'conversation', NOW() - $3::interval) RETURNING id`,
    [e, content, `${hours} hours`]))[0].id;
}

test("P5: co-surface offers pair live memories only: none with a memory in the deep, replaced or past its end date", async () => {
  const a = await entity();
  const b = await entity();
  const c = await entity();
  const kept = await obs(a, "the thimble hangs by the door", 24 * 10);
  const deep = await obs(b, "the ladle was in the drawer", 24 * 10);
  const newer = await obs(b, "the ladle is on the desk", 24 * 5);
  const replaced = await obs(a, "the thimble hung in the hall", 24 * 10);
  const expired = await obs(c, "the kettle is on loan until October", 24 * 10);
  const live = await obs(c, "the kettle whistles", 24 * 10);
  await rows(`UPDATE observations SET archived_at = NOW() WHERE id = $1`, [deep]);
  await rows(`UPDATE observations SET superseded_by = $1, valid_until = NOW() WHERE id = $2`, [newer, replaced]);
  await rows(`UPDATE observations SET valid_until = NOW() - INTERVAL '1 day' WHERE id = $1`, [expired]);
  for (const [x, y] of [[kept, deep], [replaced, newer], [expired, kept], [live, kept]]) {
    await rows(`INSERT INTO co_surfacing (obs_a_id, obs_b_id, co_count) VALUES ($1, $2, 3)`, [Math.min(x, y), Math.max(x, y)]);
  }
  await runProposals(t.env);
  const offered = await rows<{ from_obs_id: number; to_obs_id: number }>(
    `SELECT from_obs_id, to_obs_id FROM daemon_proposals WHERE proposal_type IN ('relation', 'resonance')`);
  assert.deepEqual(offered.map((o) => [o.from_obs_id, o.to_obs_id].sort((x, y) => x - y)), [[kept, live].sort((x, y) => x - y)]);
});

test("tend: an offer made before shows a memory gone to the deep or replaced since, tagged", async () => {
  const a = await entity("Thimble");
  const b = await entity("Ladle");
  const deep = await obs(a, "the thimble was silver once", 24 * 10);
  const replaced = await obs(b, "the ladle lives in the drawer", 24 * 10);
  const newer = await obs(b, "the ladle lives on the desk", 24 * 2);
  await insertProposal(dbOf(t.env), {
    type: "relation", fromObsId: deep, toObsId: replaced, fromEntityId: a, toEntityId: b, confidence: 0.6, reason: "They surfaced together 3 times",
  });
  await rows(`UPDATE observations SET archived_at = NOW() WHERE id = $1`, [deep]);
  await rows(`UPDATE observations SET superseded_by = $1 WHERE id = $2`, [newer, replaced]);
  const listed = await handleMindProposals(t.env, { action: "list" }, mcpContext({ actor: "self:tend" }));
  assert.match(listed, /"the thimble was silver once\.\.\." \[in the deep\]/, listed);
  assert.match(listed, /"the ladle lives in the drawer\.\.\." \[replaced\]/, listed);
});

test("P10: a proximity offer says how many live memories each thing has, not the deep or the replaced", async () => {
  const a = await entity("Thimble");
  const b = await entity("Ladle");
  for (let i = 0; i < 5; i++) { await obs(a, `thimble live ${i}`, 24 * (i + 1)); await obs(b, `ladle live ${i}`, 24 * (i + 1)); }
  for (let i = 0; i < 10; i++) await rows(`UPDATE observations SET archived_at = NOW() WHERE id = $1`, [await obs(a, `thimble old ${i}`, 24 * 400)]);
  const fix = await obs(a, "thimble corrected", 24);
  await rows(`UPDATE observations SET superseded_by = $1 WHERE id = $2`, [fix, await obs(a, "thimble wrong", 48)]);
  await insertProposal(dbOf(t.env), {
    type: "proximity", fromEntityId: a, toEntityId: b, confidence: 0.5,
    reason: "Entity proximity: Thimble (6 obs) and Ladle (5 obs) — 11 combined observations, no existing relation",
  });
  const listed = await handleMindProposals(t.env, { action: "list" }, mcpContext({ actor: "self:tend" }));
  assert.equal(/Thimble \((\d+) observations\)/.exec(listed)?.[1], "6", listed);
});

test("X8: the dashboard's states call a fact past its end date replaced, not live, in the counts and the Database", async () => {
  const a = await entity("Wren");
  const live = await obs(a, "Wren sings", 24);
  const ending = await obs(a, "Wren stays until spring", 24);
  const expired = await obs(a, "Wren was here until summer", 24 * 200);
  const deep = await obs(a, "Wren's old coat", 24 * 300);
  await rows(`UPDATE observations SET valid_until = NOW() + INTERVAL '30 days' WHERE id = $1`, [ending]);
  await rows(`UPDATE observations SET valid_until = NOW() - INTERVAL '30 days' WHERE id = $1`, [expired]);
  await rows(`UPDATE observations SET archived_at = NOW() WHERE id = $1`, [deep]);
  const states = await rows<{ id: number; state: string }>(`SELECT t.id, ${obsStateSql("t")} AS state FROM observations t ORDER BY t.id`);
  assert.deepEqual(states.map((s) => [s.id, s.state]), [[live, "live"], [ending, "live"], [expired, "superseded"], [deep, "archived"]]);
  for (const [state, ids] of [["live", [live, ending]], ["superseded", [expired]], ["archived", [deep]]] as const) {
    const got = await rows<{ id: number }>(`SELECT t.id FROM observations t WHERE ${obsStatesOf("t")[state]} ORDER BY t.id`);
    assert.deepEqual(got.map((r) => r.id), ids, state);
  }
  const counts = await memoryCounts(screenCtx(t.env, new URL("http://x/"), "T"));
  assert.deepEqual({ total: counts.total, live: counts.live, superseded: counts.superseded, archived: counts.archived }, { total: 4, live: 2, superseded: 1, archived: 1 });
});

test("X6: Home counts the memories she can reach, and 'today' what she wrote, not the night's gists", async () => {
  const a = await entity("Wren");
  // Written now, so "today" holds at any hour (1 to 3 hours ago was yesterday between midnight and 3:00).
  await obs(a, "Wren sings", 0);
  const fix = await obs(a, "Wren lives in York", 0);
  await rows(`UPDATE observations SET superseded_by = $1 WHERE id = $2`, [fix, await obs(a, "Wren lives in Leeds", 0)]);
  await rows(`UPDATE observations SET archived_at = NOW() WHERE id = $1`, [await obs(a, "Wren's old coat", 24 * 300)]);
  // A gist the night wrote today: the daemon's own.
  await rows(`INSERT INTO observations (entity_id, content, source, known_as, written_by, added_at) VALUES ($1, 'Wren, lately', 'consolidated', 'derived', 'daemon:consolidation', NOW())`, [a]);
  const card = await homeCard(screenCtx(t.env, new URL("http://x/"), "T"));
  const memories = card.memories as { total: number; today: number; week: number };
  // Live: sings, York and the gist (a gist is live, and is hers to read); not Leeds, not the coat.
  assert.equal(memories.total, 3);
  // Written today by her: sings, York and Leeds (replaced since, but she wrote it today). Not the gist.
  assert.equal(memories.today, 3);
  assert.equal(memories.week, 3);
});
