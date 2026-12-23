/**
 * F2, forgetting F: closed
 * entities (0042). graph_shape close {reason} and reopen. A closed entity's
 * memories stay where they are and are still found by search, but none of
 * them rises from the deep, waits in the not-surfaced list, or is put forward in
 * ritual_tend, and (F2b, Corin, 5 Oct) none goes to the deep by the night's
 * numbers; reopening undoes all of it. An entity nobody closed is treated
 * exactly as before.
 */

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { runDeepArchivePass } from "../src/daemon/archive";
import { cleanupStaleOrphans, identifyOrphans } from "../src/daemon/orphans";
import { runRedolence } from "../src/daemon/redolence";
import { readUnshownRisen, recordRisen } from "../src/daemon/risen";
import { runProposals } from "../src/daemon/proposals";
import { runLexiconProposals } from "../src/daemon/lexicon-proposals";
import { runIdentityHunt } from "../src/daemon/identity-hunt";
import { PROPOSAL_PENDING_CAP } from "../src/shared/constants";
import { runEventGather } from "../src/daemon/event-gather";
import { handleMindProposals } from "../src/tools/ritual/tend";
import { handleMindHealth } from "../src/tools/mind/health";
import { handleMindArchive } from "../src/tools/mind/archive";
import { previewDeep } from "../src/memory/forgetting-counts";
import { HOUSE_FORGETTING } from "../src/shared/mind-settings";
import { PENDING_SHOWN_COUNT_SQL } from "../src/shared/held-proposals";
import { readRisingCandidates, risingSourcesFor } from "../src/tools/ritual/orient-reads";
import { handleMindSearch } from "../src/tools/mind/search";
import { handleGraphShape } from "../src/tools/graph/shape";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { holdBaselineBarsForTests } from "./helpers/bars";
import {
  LET_GO, CLOSE_NEEDS_REASON, CLOSED, NOT_CLOSED, REOPENED, UNKNOWN_ENTITY_ACTION_FORGETTING,
} from "../src/voice/archive";
import { dbOf } from "../src/db";

// These fixtures craft their cosines against the baseline bars, not the Workers bars.
holdBaselineBarsForTests();

let t: TestDb;
let restoreEmbedder: () => void;
const VECTOR = new Array(768).fill(0.01);
const real = { log: console.log, error: console.error };

before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
  restoreEmbedder = setEmbedderForTests(async () => VECTOR);
});

after(async () => {
  restoreEmbedder();
  await t.stop();
});

beforeEach(async () => {
  console.log = () => {};
  await t.db.exec(`
    TRUNCATE observations, entities, embeddings, orphan_observations, risen, co_surfacing, daemon_proposals, relations, images
    RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key = 'forgetting';
  `);
});

afterEach(() => {
  console.log = real.log;
  console.error = real.error;
});

async function entity(name: string): Promise<number> {
  return (await t.db.query<{ id: number }>(
    `INSERT INTO entities (name, entity_type) VALUES ($1, 'project') RETURNING id`, [name])).rows[0].id;
}

async function obs(e: number, content: string, extra: { weight?: string; age?: number; archived?: boolean } = {}): Promise<number> {
  return (await t.db.query<{ id: number }>(`
    INSERT INTO observations (entity_id, content, weight, added_at, archived_at)
    VALUES ($1, $2, $3, NOW() - $4::interval, CASE WHEN $5 THEN NOW() - interval '30 days' END) RETURNING id`,
  [e, content, extra.weight ?? "medium", `${extra.age ?? 60} days`, extra.archived ?? false])).rows[0].id;
}

async function vector(e: number, id: number, content: string): Promise<void> {
  await t.db.query(`INSERT INTO embeddings (id, source_type, source_id, embedding, content, metadata, embedding_model) VALUES ($1, 'observation', $2, $3, $4, $5, '@cf/google/embeddinggemma-300m')`,
    [`obs-${e}-${id}`, id, `[${VECTOR.join(",")}]`, content, JSON.stringify({ source: "observation", content })]);
}

const close = (name: string, reason?: string) => handleGraphShape(t.env, { action: "close", entity_name: name, reason });
const reopen = (name: string) => handleGraphShape(t.env, { action: "reopen", entity_name: name });

async function closedRow(name: string): Promise<{ closed: boolean; closed_reason: string | null }> {
  return (await t.db.query<{ closed: boolean; closed_reason: string | null }>(
    `SELECT closed_at IS NOT NULL AS closed, closed_reason FROM entities WHERE name = $1`, [name])).rows[0];
}

async function orphans(): Promise<number[]> {
  return (await t.db.query<{ observation_id: number }>(`SELECT observation_id FROM orphan_observations ORDER BY observation_id`))
    .rows.map((r) => r.observation_id);
}

test("close takes a one-line reason; closing again keeps the day and takes the new reason; reopen undoes it", async () => {
  await entity("The old flat");
  assert.equal(await close("The old flat"), CLOSE_NEEDS_REASON);
  assert.equal(await close("The old flat", "  "), CLOSE_NEEDS_REASON);
  assert.equal(await close("The old flat", "x".repeat(201)), CLOSE_NEEDS_REASON);
  assert.equal(await close("Nowhere", "gone"), "There is no such thing. Nothing changed.");
  assert.deepEqual(await closedRow("The old flat"), { closed: false, closed_reason: null });

  const reply = await close("The old flat", " we moved out in August ");
  assert.equal(reply, CLOSED("The old flat", "we moved out in August"));
  assert.match(reply, /^Closed The old flat\. search still finds its memories, opens them by id and shows them in the person view, but none rises, waits in the not-surfaced list, or comes to you in tend, and none goes to the deep on the night's clock \(let_go still sends one\)\. Reason: "we moved out in August"\. reopen undoes it\.$/);
  const [{ at }] = (await t.db.query<{ at: Date }>(`SELECT closed_at AS at FROM entities WHERE name = 'The old flat'`)).rows;
  await close("The old flat", "the keys are handed back");
  const again = (await t.db.query<{ at: Date; closed_reason: string }>(
    `SELECT closed_at AS at, closed_reason FROM entities WHERE name = 'The old flat'`)).rows[0];
  assert.deepEqual(again, { at, closed_reason: "the keys are handed back" });

  assert.equal(await reopen("The old flat"), REOPENED("The old flat"));
  assert.deepEqual(await closedRow("The old flat"), { closed: false, closed_reason: null });
  assert.equal(await reopen("The old flat"), NOT_CLOSED("The old flat"));
  assert.equal(await reopen("Nowhere"), "There is no such thing. Nothing changed.");
});

test("graph_shape's unknown action names close and reopen only for a mind with its own forgetting row", async () => {
  assert.equal(await handleGraphShape(t.env, { action: "shut" }), "shape has no action 'shut'. Use merge, alias_add, alias_remove, salience, archive_old, relation_date, close, reopen, names, name_allow, name_unallow, always_here, not_always_here, words, word_add or word_remove. Nothing changed.");
  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('forgetting', '{}'::jsonb)`);
  assert.equal(await handleGraphShape(t.env, { action: "shut" }), UNKNOWN_ENTITY_ACTION_FORGETTING("shut"));
});

test("a closed entity's memories never wait as orphans, and leave the queue; reopened, they come back", async () => {
  const flat = await entity("The old flat");
  const garden = await entity("Garden");
  const a = await obs(flat, "the damp in the hallway");
  const b = await obs(garden, "the rowan by the gate");
  assert.equal(await identifyOrphans(t.env), 2);
  assert.deepEqual(await orphans(), [a, b]);

  await close("The old flat", "we moved out");
  await cleanupStaleOrphans(t.env);
  assert.deepEqual(await orphans(), [b]);
  assert.equal(await identifyOrphans(t.env), 0);
  assert.deepEqual(await orphans(), [b]);

  await reopen("The old flat");
  assert.equal(await identifyOrphans(t.env), 1);
  assert.deepEqual(await orphans(), [a, b]);
});

test("ritual_tend neither lists nor counts a just-closed entity's orphans before the tick cleans them out; reopened, the list is what it was", async () => {
  const flat = await entity("The old flat");
  const garden = await entity("Garden");
  const a = await obs(flat, "the damp in the hallway");
  const b = await obs(garden, "the rowan by the gate");
  assert.equal(await identifyOrphans(t.env), 2);
  const listed = (out: string) => [a, b].filter((id) => out.includes(`**#${id}**`));

  const before = await handleMindProposals(t.env, { action: "list" });
  assert.deepEqual(listed(before), [a, b]);
  assert.match(before, /### Not surfaced in 30\+ days \(2 total, showing 2\)/);

  // Closed, and no tick yet: still in the queue, but not offered or counted.
  await close("The old flat", "we moved out");
  assert.deepEqual(await orphans(), [a, b]);
  const held = await handleMindProposals(t.env, { action: "list" });
  assert.deepEqual(listed(held), [b]);
  assert.match(held, /### Not surfaced in 30\+ days \(1 total, showing 1\)/);

  await reopen("The old flat");
  assert.equal(await handleMindProposals(t.env, { action: "list" }), before);
});

test("nothing of a closed entity rises from the deep, and a riser waiting unshown is held back until it reopens", async () => {
  const flat = await entity("The old flat");
  const deep = await obs(flat, "the lamp in the old flat", { weight: "heavy", age: 400, archived: true });
  await vector(flat, deep, "the lamp in the old flat");
  await t.db.query(`INSERT INTO observations (entity_id, content, added_at) VALUES ($1, 'a lamp left on tonight', NOW() - interval '5 minutes')`, [flat]);

  const open = await runRedolence(t.env, 0, { touch: false, walkOnce: false });
  assert.deepEqual(open.map((r) => r.observation_id), [deep], "open, it rises");
  await recordRisen(t.env, open, new Date(), false);
  assert.equal((await readUnshownRisen(t.env, 10))?.total, 1);

  await close("The old flat", "we moved out");
  assert.deepEqual(await runRedolence(t.env, 0, { touch: false, walkOnce: false }), []);
  assert.equal((await readUnshownRisen(t.env, 10))?.total, 0, "waiting, not shown");

  await reopen("The old flat");
  assert.equal((await readUnshownRisen(t.env, 10))?.total, 1);
  assert.deepEqual((await runRedolence(t.env, 0, { touch: false, walkOnce: false })).map((r) => r.observation_id), [deep]);
});

test("ritual_tend is offered nothing of a closed entity: no co-surfacing pair with a side on it, no proximity pair with it", async () => {
  const flat = await entity("The old flat");
  const garden = await entity("Garden");
  const park = await entity("Millbrook Park");
  const ids: Record<string, number[]> = { flat: [], garden: [], park: [] };
  for (const [key, e] of [["flat", flat], ["garden", garden], ["park", park]] as const) {
    // Ten days ago, each a minute apart: rows from one write call are not offered as proximity (daemon/proposals.ts).
    for (let i = 0; i < 5; i++) ids[key].push(await obs(e, `${key} ${i}`, { age: 10 }).then(async (id) => {
      await t.db.query(`UPDATE observations SET added_at = added_at - ($2 || ' minutes')::interval WHERE id = $1`, [id, String(i)]);
      return id;
    }));
  }
  const pair = (a: number, b: number) => t.db.query(`INSERT INTO co_surfacing (obs_a_id, obs_b_id, co_count) VALUES ($1, $2, 3)`, [a, b]);
  await pair(ids.flat[0], ids.garden[0]);
  await pair(ids.flat[1], ids.flat[2]);
  await pair(ids.garden[1], ids.park[1]);

  await close("The old flat", "we moved out");
  await runProposals(t.env);
  const proposed = (await t.db.query<{ proposal_type: string; from_entity_id: number; to_entity_id: number }>(
    `SELECT proposal_type, from_entity_id, to_entity_id FROM daemon_proposals ORDER BY id`)).rows;
  assert.ok(proposed.length > 0);
  for (const p of proposed) {
    assert.ok(p.from_entity_id !== flat && p.to_entity_id !== flat, JSON.stringify(p));
  }
  assert.deepEqual(proposed.map((p) => p.proposal_type).sort(), ["proximity", "relation"]);

  await reopen("The old flat");
  await t.db.exec(`DELETE FROM daemon_proposals`);
  await runProposals(t.env);
  const reopened = (await t.db.query<{ from_entity_id: number; to_entity_id: number }>(
    `SELECT from_entity_id, to_entity_id FROM daemon_proposals`)).rows;
  assert.ok(reopened.some((p) => p.from_entity_id === flat || p.to_entity_id === flat));
});

test("a proposal made before an entity closed waits unshown in ritual_tend, by its entities or its memories; reopened, the list is what it was", async () => {
  const flat = await entity("The old flat");
  const garden = await entity("Garden");
  const park = await entity("Millbrook Park");
  const f = [await obs(flat, "flat 0"), await obs(flat, "flat 1"), await obs(flat, "flat 2"), await obs(flat, "flat 3")];
  const g = await obs(garden, "garden 0");
  const propose = async (type: string, cols: { fromObs?: number; toObs?: number; fromEntity?: number; toEntity?: number }) =>
    (await t.db.query<{ id: number }>(`
      INSERT INTO daemon_proposals (proposal_type, from_obs_id, to_obs_id, from_entity_id, to_entity_id, reason, confidence)
      VALUES ($1, $2, $3, $4, $5, 'seen together', 0.7) RETURNING id`,
    [type, cols.fromObs ?? null, cols.toObs ?? null, cols.fromEntity ?? null, cols.toEntity ?? null])).rows[0].id;
  const relation = await propose("relation", { fromObs: f[0], toObs: g, fromEntity: flat, toEntity: garden });
  const resonance = await propose("resonance", { fromObs: f[1], toObs: f[2], fromEntity: flat, toEntity: flat });
  // By its memory alone: a compass addition carries no entity, only the observation.
  const compass = await propose("compass_addition", { fromObs: f[3] });
  const flatPark = await propose("proximity", { fromEntity: flat, toEntity: park });
  const gardenPark = await propose("proximity", { fromEntity: garden, toEntity: park });
  const listed = (out: string) => [relation, resonance, compass, flatPark, gardenPark].filter((id) => out.includes(`**#${id}**`));

  const before = await handleMindProposals(t.env, { action: "list" });
  assert.deepEqual(listed(before), [relation, resonance, compass, flatPark, gardenPark]);
  assert.match(before, /^## Waiting for your answer \(5\)/);

  await close("The old flat", "we moved out");
  const held = await handleMindProposals(t.env, { action: "list" });
  assert.deepEqual(listed(held), [gardenPark]);
  assert.match(held, /^## Waiting for your answer \(1\)/);
  // Held, not resolved: still pending.
  assert.equal((await t.db.query(`SELECT 1 FROM daemon_proposals WHERE status = 'pending'`)).rows.length, 5);

  await reopen("The old flat");
  assert.equal(await handleMindProposals(t.env, { action: "list" }), before);
});

test("event_gather offers nothing on a closed entity and counts a same-call group without it; a gathering proposed before the close waits unshown in tend", async () => {
  await t.db.exec(`UPDATE mind_settings SET value = 'true'::jsonb WHERE key = 'event_gather'; DELETE FROM events`);
  try {
    const flat = await entity("The old flat");
    const garden = await entity("Garden");
    const at = async (e: number, content: string, when: string, weight = "light") => (await t.db.query<{ id: number }>(`
      INSERT INTO observations (entity_id, content, weight, added_at, context) VALUES ($1, $2, $3, $4, 'episodic') RETURNING id`,
    [e, content, weight, when])).rows[0].id;
    // One mind_write call across both entities, and a near-in-time run on the flat.
    const call = [
      await at(flat, "the keys on the hook", "2026-08-12T14:02:07.100Z"),
      await at(garden, "the rowan by the gate", "2026-08-12T14:02:07.400Z"),
      await at(garden, "Tova dug, I held the lantern", "2026-08-12T14:02:07.900Z"),
    ];
    const near = [
      await at(flat, "the damp came back", "2026-08-20T09:00:00Z", "medium"),
      await at(flat, "we called the landlord", "2026-08-20T09:15:00Z", "medium"),
      await at(flat, "then we decided to go", "2026-08-20T09:30:00Z", "heavy"),
    ];
    const members = async () => (await t.db.query<{ detail: { members: number[] } }>(
      `SELECT detail FROM daemon_proposals WHERE proposal_type = 'event_gather' ORDER BY id`)).rows.map((r) => r.detail.members);

    await close("The old flat", "we moved out");
    assert.deepEqual(await runEventGather(t.env), { proposed: 1 });
    // The call is counted and offered without its row on the flat; the flat's run not at all.
    assert.deepEqual(await members(), [call.slice(1)]);

    await t.db.exec(`DELETE FROM daemon_proposals`);
    await reopen("The old flat");
    assert.deepEqual(await runEventGather(t.env), { proposed: 2 });
    assert.deepEqual(await members(), [call, near]);
    const shown = await handleMindProposals(t.env, { action: "list" });
    assert.match(shown, /### Gatherings \(2\)/);

    // Closed again: both have a member on the flat, and wait unshown.
    await close("The old flat", "we moved out");
    const held = await handleMindProposals(t.env, { action: "list" });
    assert.doesNotMatch(held, /### Gatherings/);
    assert.match(held, /^## Waiting for your answer \(0\)/);
    await reopen("The old flat");
    assert.equal(await handleMindProposals(t.env, { action: "list" }), shown);
  } finally {
    await t.db.exec(`UPDATE mind_settings SET value = 'false'::jsonb WHERE key = 'event_gather'`);
  }
});

test("event_gather sizes a call over every row it wrote: closing an entity never turns an import into a happening, nor offers a call of one", async () => {
  await t.db.exec(`UPDATE mind_settings SET value = 'true'::jsonb WHERE key = 'event_gather'; DELETE FROM events`);
  try {
    const flat = await entity("The old flat");
    const garden = await entity("Garden");
    const at = async (e: number, content: string, when: string) => (await t.db.query<{ id: number }>(`
      INSERT INTO observations (entity_id, content, weight, added_at, context) VALUES ($1, $2, 'light', $3, 'episodic') RETURNING id`,
    [e, content, when])).rows[0].id;
    // An import: 13 rows in one second, 2 on the flat. 11 alone would be a happening.
    for (let i = 0; i < 2; i++) await at(flat, `imported flat ${i}`, "2026-08-01T09:00:00.500Z");
    for (let i = 0; i < 11; i++) await at(garden, `imported garden ${i}`, "2026-08-01T09:00:00.500Z");
    // A call of three, two on the flat: one row left, which is no happening.
    const call = [
      await at(flat, "the keys", "2026-08-05T09:00:00.100Z"),
      await at(flat, "the hook", "2026-08-05T09:00:00.200Z"),
      await at(garden, "the gate", "2026-08-05T09:00:00.300Z"),
    ];

    await close("The old flat", "we moved out");
    assert.deepEqual(await runEventGather(t.env), { proposed: 0 });
    assert.equal((await t.db.query(`SELECT 1 FROM daemon_proposals WHERE proposal_type = 'event_gather'`)).rows.length, 0);

    // Reopened: the call of three is offered whole; the import, as ever, is not.
    await reopen("The old flat");
    assert.deepEqual(await runEventGather(t.env), { proposed: 1 });
    const [{ detail }] = (await t.db.query<{ detail: { members: number[] } }>(
      `SELECT detail FROM daemon_proposals WHERE proposal_type = 'event_gather'`)).rows;
    assert.deepEqual(detail.members, call);
  } finally {
    await t.db.exec(`UPDATE mind_settings SET value = 'false'::jsonb WHERE key = 'event_gather'`);
  }
});

test("held proposals take no place: three held gatherings do not block a new one, and the pending counts leave every held one out", async () => {
  await t.db.exec(`UPDATE mind_settings SET value = 'true'::jsonb WHERE key = 'event_gather'; DELETE FROM events`);
  try {
    const flat = await entity("The old flat");
    const garden = await entity("Garden");
    const park = await entity("Millbrook Park");
    const at = async (e: number, content: string, when: string) => (await t.db.query<{ id: number }>(`
      INSERT INTO observations (entity_id, content, weight, added_at, context) VALUES ($1, $2, 'light', $3, 'episodic') RETURNING id`,
    [e, content, when])).rows[0].id;
    // Three gatherings proposed before the close, each with a member on the flat: the cap is full.
    for (let i = 0; i < 3; i++) {
      const members = [await at(flat, `flat ${i}a`, `2026-08-1${i}T10:00:00Z`), await at(garden, `garden ${i}b`, `2026-08-1${i}T10:00:00Z`)];
      await t.db.query(`INSERT INTO daemon_proposals (proposal_type, reason, confidence, detail) VALUES ('event_gather', 'two at once', 0.8, $1::jsonb)`,
        [JSON.stringify({ signal: "same_write", members, title: `flat ${i}`, entities: ["The old flat", "Garden"], from: null, to: null, context: "episodic" })]);
    }
    // A relation that touches the flat, and a proximity that does not.
    const f = await at(flat, "the keys on the hook", "2026-07-01T10:00:00Z");
    const g = await at(garden, "the rowan by the gate", "2026-07-02T10:00:00Z");
    await t.db.query(`INSERT INTO daemon_proposals (proposal_type, from_obs_id, to_obs_id, from_entity_id, to_entity_id, reason)
      VALUES ('relation', $1, $2, $3, $4, 'seen together'), ('proximity', NULL, NULL, $4, $5, 'near')`, [f, g, flat, garden, park]);
    // Unplaced and waiting: one call on the garden.
    const call = [await at(garden, "Tova dug", "2026-09-01T14:02:07.100Z"), await at(garden, "I held the lantern", "2026-09-01T14:02:07.500Z")];

    const shownCount = async () => Number((await dbOf(t.env).one(PENDING_SHOWN_COUNT_SQL))?.count);
    const healthLine = async () => (await handleMindHealth(t.env)).split("\n").find((l) => l.includes("Proposals:"))!.trim();
    // Nothing closed: every pending proposal counts, as it always did.
    assert.equal(await shownCount(), 5);
    assert.equal(await healthLine(), "Proposals:        5 pending");
    assert.deepEqual(await runEventGather(t.env), { proposed: 0, skipped: "full" });

    await close("The old flat", "we moved out");
    assert.equal(await shownCount(), 1, "only the proximity: the gatherings and the relation are held");
    assert.equal(await healthLine(), "Proposals:        1 pending");
    assert.deepEqual(await runEventGather(t.env), { proposed: 1 });
    const [newest] = (await t.db.query<{ detail: { members: number[] } }>(
      `SELECT detail FROM daemon_proposals WHERE proposal_type = 'event_gather' ORDER BY id DESC LIMIT 1`)).rows;
    assert.deepEqual(newest.detail.members, call);
    assert.equal(await shownCount(), 2);
    assert.match(await handleMindProposals(t.env, { action: "list" }), /### Gatherings \(1\)/);

    await reopen("The old flat");
    assert.equal(await shownCount(), 6);
    assert.equal(await healthLine(), "Proposals:        6 pending");
    assert.equal(await shownCount(), Number((await t.db.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM daemon_proposals WHERE status = 'pending'`)).rows[0].n));
  } finally {
    await t.db.exec(`UPDATE mind_settings SET value = 'false'::jsonb WHERE key = 'event_gather'`);
  }
});

test("held proposals take no place under the shared cap either: proposals, lexicon words and the identity hunt are not stopped by what a closed entity holds (round 5, g-held-caps)", async () => {
  const flat = await entity("The old flat");
  const garden = await entity("Garden");
  // The shared cap's worth of pending proposals, every one held once the flat closes.
  await t.db.query(`
    INSERT INTO daemon_proposals (proposal_type, from_entity_id, to_entity_id, reason)
    SELECT 'proximity', $1, $2, 'near ' || g FROM generate_series(1, $3) AS g`, [flat, garden, PROPOSAL_PENDING_CAP]);
  // A word the lexicon cannot read, used three times on the garden.
  for (let i = 0; i < 3; i++) {
    await t.db.query(`INSERT INTO observations (entity_id, content, emotion) VALUES ($1, $2, 'zorbly')`, [garden, `the garden ${i}`]);
  }
  const logs: string[] = [];
  console.log = (...a: unknown[]) => void logs.push(a.map(String).join(" "));
  const skipped = () => logs.some((l) => l.startsWith("Proposal generation skipped"));

  // Nothing closed: the cap is full for all three, as it always was.
  await runProposals(t.env);
  assert.ok(skipped(), logs.join("\n"));
  assert.deepEqual(await runLexiconProposals(t.env), { proposed: 0 });
  assert.deepEqual(await runIdentityHunt(t.env), { proposed: 0, skipped: true });

  // Closed: what waits unshown takes no place, as under event gathering's cap.
  await close("The old flat", "we moved out");
  logs.length = 0;
  await runProposals(t.env);
  assert.ok(!skipped(), logs.join("\n"));
  assert.deepEqual(await runLexiconProposals(t.env), { proposed: 1 });
  assert.deepEqual(await runIdentityHunt(t.env), { proposed: 0, skipped: false });

  // Reopened: they count again, and the cap is full.
  await reopen("The old flat");
  logs.length = 0;
  await runProposals(t.env);
  assert.ok(skipped(), logs.join("\n"));
  assert.deepEqual(await runIdentityHunt(t.env), { proposed: 0, skipped: true });
});

test("v2 Rising draws nothing of a closed entity, nor raises a gist's source on one; reopened, it may rise again", async () => {
  await t.db.exec(`DELETE FROM citations`);
  const flat = await entity("The old flat");
  const garden = await entity("Garden");
  const damp = await obs(flat, "the damp in the hallway", { weight: "heavy", age: 300 });
  const rowanObs =await obs(garden, "the rowan by the gate", { weight: "heavy", age: 300 });
  const drawn = async () => (await readRisingCandidates(t.env, 10)).map((c) => c.id).sort((a, b) => a - b);
  assert.deepEqual(await drawn(), [damp, rowanObs]);

  await close("The old flat", "we moved out");
  for (let i = 0; i < 5; i++) assert.deepEqual(await drawn(), [rowanObs]);
  // A gist on an open entity that cites a memory of the closed one: the
  // source does not rise in the gist's place; the open one still does.
  const [{ id: gist }] = (await t.db.query<{ id: number }>(`
    INSERT INTO observations (entity_id, content, weight, source, known_as, written_by, added_at)
    VALUES ($1, 'The flat and the garden, that year.', 'heavy', 'consolidated', 'derived', 'daemon:consolidation', NOW() - interval '30 days')
    RETURNING id`, [garden])).rows;
  for (const source of [damp, rowanObs]) {
    await t.db.query(`INSERT INTO citations (derived_table, derived_id, source_table, source_id, role, pass)
      VALUES ('observations', $1, 'observations', $2, 'summarizes', 'daemon:consolidation')`, [gist, String(source)]);
  }
  const candidate = { id: gist, content: "The flat and the garden, that year.", entity_name: "Garden", weight: "heavy", known_as: "derived", source: "consolidated", emotion: null };
  for (let i = 0; i < 5; i++) {
    assert.deepEqual((await risingSourcesFor(t.env, [candidate], 2)).map((r) => r.id), [rowanObs]);
  }

  await reopen("The old flat");
  // One per entity: the flat's one memory, and the garden's rowan or its gist.
  const again = await drawn();
  assert.equal(again.length, 2);
  assert.ok(again.includes(damp), JSON.stringify(again));
  assert.deepEqual((await risingSourcesFor(t.env, [candidate], 2)).map((r) => r.id).sort((a, b) => a - b), [damp, rowanObs]);
  await t.db.exec(`DELETE FROM citations`);
});

test("a closed entity's memories are held from the deep, as a foundational one's are, under the house numbers and the mind's own; reopened, they fade again", async () => {
  // Corin, 5 Oct: "Closing is 'don't bring it to me', not 'let it fade'.
  // Letting it fade is let_go's job."
  const flat = await entity("The old flat");
  const garden = await entity("Garden");
  const light = await obs(flat, "the damp in the hallway", { weight: "light", age: 40 });
  const medium = await obs(flat, "the lamp by the stairs", { weight: "medium", age: 200 });
  const open = await obs(garden, "the rowan, planted", { weight: "light", age: 40 });
  await close("The old flat", "we moved out in August");
  const archived = async () => (await t.db.query<{ id: number }>(
    `SELECT id FROM observations WHERE archived_at IS NOT NULL ORDER BY id`)).rows.map((r) => r.id);

  // The forgetting preview counts none of them either: only the garden's.
  assert.deepEqual(await previewDeep(t.env, HOUSE_FORGETTING, { days: [0] }), [{ inDays: 0, light: 1, medium: 0 }]);
  assert.equal(await runDeepArchivePass(t.env), 1);
  assert.deepEqual(await archived(), [open]);
  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('forgetting', '{"per_night":50}'::jsonb)`);
  assert.equal(await runDeepArchivePass(t.env), 0);
  assert.deepEqual(await archived(), [open]);

  // let_go is still the mind's to use on one.
  assert.equal(await handleMindArchive(t.env, { action: "let_go", observation_id: light }), LET_GO(light));
  assert.deepEqual(await archived(), [light, open]);

  // Reopened, the rest fade by the mind's numbers again.
  await reopen("The old flat");
  assert.equal(await runDeepArchivePass(t.env), 1);
  assert.deepEqual(await archived(), [light, medium, open]);
  assert.deepEqual((await t.db.query<{ observation_id: number; by: string; rule: string }>(
    `SELECT observation_id, by, rule FROM deep_moves WHERE move = 'to_deep' ORDER BY id`)).rows, [
    { observation_id: open, by: "daemon:archive", rule: "light" },
    { observation_id: light, by: "self", rule: "let_go" },
    { observation_id: medium, by: "daemon:archive", rule: "medium" },
  ]);
});

test("a closed entity's memories are still found by search", async () => {
  const flat = await entity("The old flat");
  const id = await obs(flat, "the lamp in the hallway of the old flat", { age: 10 });
  await vector(flat, id, "the lamp in the hallway of the old flat");
  await close("The old flat", "we moved out");
  const found = await handleMindSearch(t.env, { query: "the lamp in the hallway" });
  assert.match(found, /the lamp in the hallway of the old flat/);
});
