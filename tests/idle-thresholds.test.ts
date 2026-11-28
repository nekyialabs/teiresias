/**
 * Sleep wave P5, idle thresholds (switch
 * idle_thresholds, off by default):
 *
 *   reflection     a quiet mind: at night, when the 35-minute window is short
 *                  and no reflection stands in the last 20 hours, reflect on
 *                  the last 24 hours (3 memories or more, 40 at most), once
 *   consolidation  in proposal mode only: entities of 6 live memories, and
 *                  clusters made of accepted links as well as co-surfacing
 *
 * With the switch off, or for a mind that keeps its data home
 * (external_reflection / external_consolidation false), nothing changes and
 * nothing is sent. The text model is a stub throughout.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { consolidateRelatedObservations } from "../src/daemon/consolidation";
import { generateSessionReflection } from "../src/daemon/reflection";
import {
  CONSOLIDATION_LINKED_MIN_OBS, CONSOLIDATION_MIN_OBS, REFLECTION_MIN_OBS, REFLECTION_NIGHT_MAX_OBS, REFLECTION_NIGHT_MIN_OBS,
} from "../src/shared/constants";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { isNightAt, mindTimeZone } from "../src/shared/time";
import type { Env } from "../src/types";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
let restoreEmbedder: () => void;
const real = { log: console.log, error: console.error };
const HOUR = 3_600_000;

async function fakeEmbed(_env: unknown, text: string): Promise<number[]> {
  const out: number[] = [];
  let block = Buffer.alloc(0);
  for (let i = 0; out.length < 768; i++) {
    if (block.length === 0) block = createHash("sha256").update(`${i}:${text}`).digest();
    out.push(block[0] / 255 - 0.5);
    block = block.subarray(1);
  }
  const norm = Math.hypot(...out);
  return out.map((v) => v / norm);
}

before(async () => {
  restoreEmbedder = setEmbedderForTests(fakeEmbed);
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
});

after(async () => {
  restoreEmbedder();
  await t.stop();
});

beforeEach(async () => {
  console.log = () => {};
  console.error = () => {};
  await t.db.exec(`
    TRUNCATE entities, observations, citations, consolidation_groups, co_surfacing, daemon_proposals, embeddings, journals, memory_links
    RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key IN ('forgetting', 'external_consolidation', 'external_reflection', 'external_embedding', 'idle_thresholds');
    ALTER TABLE observations DISABLE TRIGGER derived_must_cite;
    ALTER TABLE journals DISABLE TRIGGER derived_must_cite;
    UPDATE mind_settings SET value = '{"consolidation": false, "reflection": false, "dream": false}'::jsonb WHERE key = 'derived_must_cite';
  `);
  await allowExternalFlowsForTests(t);
});

afterEach(() => {
  console.log = real.log;
  console.error = real.error;
});

async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await t.db.query<T>(sql, params)).rows;
}

async function setting(key: string, value: unknown): Promise<void> {
  await t.db.query(
    `INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [key, JSON.stringify(value)]);
}

/** A model stub that records the prompts it was asked. */
function model(text = "A quiet day, and the same few things coming back to Linnet.") {
  const asked: string[] = [];
  const generate = async (_env: Env, prompt: string) => { asked.push(prompt); return { text, model: "stub-model" }; };
  return { asked, generate };
}

/** The latest moment in the last 23 hours that is (or is not) the mind's night, on the hour. */
function moment(night: boolean): Date {
  const tz = mindTimeZone(t.env);
  const base = Math.floor(Date.now() / HOUR) * HOUR;
  for (let h = 1; h <= 23; h++) {
    const d = new Date(base - h * HOUR);
    if (isNightAt(tz, d) === night) return d;
  }
  throw new Error("no such hour");
}

async function linnet(): Promise<number> {
  return (await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Linnet', 'person') ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id`))[0].id;
}

/** `n` memories on an entity, the k-th recorded `hoursAgo[k]` before `at`; their ids, oldest first as given. */
async function memoriesAt(entityId: number, at: Date, hoursAgo: number[], label = "note"): Promise<number[]> {
  const ids: number[] = [];
  for (const [i, h] of hoursAgo.entries()) {
    ids.push((await rows<{ id: number }>(
      `INSERT INTO observations (entity_id, content, added_at) VALUES ($1, $2, $3::timestamptz) RETURNING id`,
      [entityId, `${label} ${i}`, new Date(at.getTime() - h * HOUR).toISOString()],
    ))[0].id);
  }
  return ids;
}

async function journals(): Promise<Array<{ id: number; written_by: string; journal_type: string; known_as: string }>> {
  return rows(`SELECT id, written_by, journal_type, known_as FROM journals ORDER BY id`);
}

async function cited(journalId: number): Promise<number[]> {
  return (await rows<{ source_id: string }>(
    `SELECT source_id FROM citations WHERE derived_table = 'journals' AND derived_id = $1 AND role = 'reflects_on' ORDER BY source_id::int`, [journalId],
  )).map((r) => Number(r.source_id));
}

// --- reflection ------------------------------------------------------------------------

test("reflection, switch on, at night: a quiet window falls back to the last 24 hours, as a derived reading citing what it read", async () => {
  await setting("idle_thresholds", true);
  const night = moment(true);
  const ids = await memoriesAt(await linnet(), night, [2, 9, 15]);
  const m = model();
  const id = await generateSessionReflection(t.env, m.generate, night);
  assert.ok(id, "a reflection was written");
  assert.equal(m.asked.length, 1);
  assert.match(m.asked[0], /Based on these 3 recent memories/);
  const [j] = await journals();
  assert.deepEqual({ ...j, id: undefined }, { id: undefined, written_by: "daemon:reflection:stub-model", journal_type: "reflection", known_as: "derived" });
  assert.deepEqual(await cited(j.id), [...ids].sort((a, b) => a - b));
});

test("reflection fallback reads at most 40 memories, the newest", async () => {
  await setting("idle_thresholds", true);
  const night = moment(true);
  const hours = Array.from({ length: REFLECTION_NIGHT_MAX_OBS + 5 }, (_, i) => 1 + (i * 20) / (REFLECTION_NIGHT_MAX_OBS + 5));
  const ids = await memoriesAt(await linnet(), night, hours);
  const m = model();
  const id = await generateSessionReflection(t.env, m.generate, night);
  assert.ok(id);
  assert.match(m.asked[0], new RegExp(`Based on these ${REFLECTION_NIGHT_MAX_OBS} recent memories`));
  // The newest 40 are those with the smallest hoursAgo, the first ones.
  assert.deepEqual(await cited(id!), ids.slice(0, REFLECTION_NIGHT_MAX_OBS).sort((a, b) => a - b));
});

test("reflection fallback: once a night, because a reflection in the last 20 hours holds it", async () => {
  await setting("idle_thresholds", true);
  const night = moment(true);
  await memoriesAt(await linnet(), night, [1, 2, 3]);
  const m = model();
  assert.ok(await generateSessionReflection(t.env, m.generate, night));
  assert.equal(await generateSessionReflection(t.env, m.generate, night), null);
  assert.equal(m.asked.length, 1, "the second was not even asked");
  assert.equal((await journals()).length, 1);
});

test("reflection fallback: a reflection 25 hours old no longer holds it; one 10 hours old does", async () => {
  await setting("idle_thresholds", true);
  const night = moment(true);
  await memoriesAt(await linnet(), night, [1, 2, 3]);
  const old = async (hoursAgo: number) => t.db.query(
    `INSERT INTO journals (content, journal_type, known_as, written_by, created_at) VALUES ('older', 'reflection', 'derived', 'daemon:reflection:x', $1::timestamptz)`,
    [new Date(night.getTime() - hoursAgo * HOUR).toISOString()]);
  await old(10);
  const m = model();
  assert.equal(await generateSessionReflection(t.env, m.generate, night), null);
  assert.equal(m.asked.length, 0);
  await t.db.exec(`DELETE FROM journals`);
  await old(25);
  assert.ok(await generateSessionReflection(t.env, m.generate, night));
});

test("reflection fallback: not by day, not with fewer than 3 memories in 24 hours, not when they are older than that", async () => {
  await setting("idle_thresholds", true);
  const m = model();
  const day = moment(false);
  await memoriesAt(await linnet(), day, [1, 2, 3, 4]);
  assert.equal(await generateSessionReflection(t.env, m.generate, day), null, "by day");

  await t.db.exec(`DELETE FROM observations`);
  const night = moment(true);
  await memoriesAt(await linnet(), night, [1, 2]);
  assert.equal(REFLECTION_NIGHT_MIN_OBS, 3);
  assert.equal(await generateSessionReflection(t.env, m.generate, night), null, "two is not enough");

  await memoriesAt(await linnet(), night, [26]);
  assert.equal(await generateSessionReflection(t.env, m.generate, night), null, "a third, 26 hours old, is outside the 24");
  assert.equal(m.asked.length, 0);
  assert.equal((await journals()).length, 0);
});

test("reflection, switch off: a quiet window writes nothing, at night as by day, and the voice is not asked", async () => {
  const night = moment(true);
  await memoriesAt(await linnet(), night, [1, 2, 3, 4]);
  const m = model();
  assert.equal(await generateSessionReflection(t.env, m.generate, night), null);
  assert.equal(await generateSessionReflection(t.env, m.generate, moment(false)), null);
  assert.equal(await generateSessionReflection(t.env, m.generate), null);
  assert.equal(m.asked.length, 0);
});

test("reflection, switch on: external_reflection off reads nothing and sends nothing", async () => {
  await setting("idle_thresholds", true);
  await setting("external_reflection", false);
  const night = moment(true);
  await memoriesAt(await linnet(), night, [1, 2, 3, 4]);
  const m = model();
  assert.equal(await generateSessionReflection(t.env, m.generate, night), null);
  assert.equal(m.asked.length, 0);
  assert.equal((await journals()).length, 0);
});

test("reflection, switch on: a busy window still reflects on the window, not on the 24 hours", async () => {
  await setting("idle_thresholds", true);
  const e = await linnet();
  const recent: number[] = [];
  for (let i = 0; i < REFLECTION_MIN_OBS; i++) {
    recent.push((await rows<{ id: number }>(`INSERT INTO observations (entity_id, content) VALUES ($1, $2) RETURNING id`, [e, `just now ${i}`]))[0].id);
  }
  await rows(`INSERT INTO observations (entity_id, content, added_at) VALUES ($1, 'this morning', NOW() - INTERVAL '5 hours')`, [e]);
  const m = model();
  const id = await generateSessionReflection(t.env, m.generate, moment(true));
  assert.ok(id);
  assert.match(m.asked[0], new RegExp(`Based on these ${REFLECTION_MIN_OBS} recent memories`));
  assert.deepEqual(await cited(id!), recent);
});

// --- consolidation ---------------------------------------------------------------------

const PROPOSE = { light: { age: 30, untouched: 30 }, medium: { age: 180, untouched: 90 }, per_night: 50, consolidation: "propose" };

async function entity(name: string): Promise<number> {
  return (await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, 'person') RETURNING id`, [name]))[0].id;
}

async function memories(entityId: number, name: string, n: number): Promise<number[]> {
  const ids: number[] = [];
  for (let i = 0; i < n; i++) {
    ids.push((await rows<{ id: number }>(
      `INSERT INTO observations (entity_id, content, weight) VALUES ($1, $2, 'light') RETURNING id`, [entityId, `${name} memory ${i}: the rowan by the gate`],
    ))[0].id);
  }
  return ids;
}

/** A confirmed, unshadowed link the mind wrote (kind continues unless said), newer to older. */
async function link(from: number, to: number, kind = "continues", status = "confirmed"): Promise<void> {
  await t.db.query(
    `INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by, resolved_at)
     VALUES ('observations', $1, 'observations', $2, 'history', $3, $4, 'lived', 'self', CASE WHEN $4 = 'declined' THEN NOW() END)`,
    [String(from), String(to), kind, status]);
}

/** Memories of a size, three of them linked in a chain by accepted links. */
async function linkedEntity(name: string, n: number): Promise<{ entityId: number; members: number[] }> {
  const entityId = await entity(name);
  const ids = await memories(entityId, name, n);
  await link(ids[1], ids[0]);
  await link(ids[2], ids[1], "restates");
  return { entityId, members: ids.slice(0, 3) };
}

test("consolidation, proposal mode, switch on: an entity of 6 whose memories are linked is offered a gist of the linked ones", async () => {
  await setting("forgetting", PROPOSE);
  await setting("idle_thresholds", true);
  assert.equal(CONSOLIDATION_LINKED_MIN_OBS, 6);
  const { members } = await linkedEntity("Maud", CONSOLIDATION_LINKED_MIN_OBS);
  const m = model("Maud keeps coming back to the same three things.");
  assert.equal(await consolidateRelatedObservations(t.env, 3, m.generate), 0, "a gist offered is not a group consolidated");
  assert.equal(m.asked.length, 1);
  const proposals = await rows<{ proposal_type: string; status: string; detail: { members: number[] } }>(`SELECT proposal_type, status, detail FROM daemon_proposals`);
  assert.equal(proposals.length, 1);
  assert.deepEqual({ type: proposals[0].proposal_type, status: proposals[0].status, members: proposals[0].detail.members },
    { type: "consolidation", status: "pending", members });
  // Proposal mode writes nothing else.
  assert.equal((await rows(`SELECT 1 FROM observations WHERE archived_at IS NOT NULL OR source = 'consolidated'`)).length, 0);
});

test("consolidation, proposal mode, switch on: links join clusters with co-surfacing, and every accepted kind counts", async () => {
  await setting("forgetting", PROPOSE);
  await setting("idle_thresholds", true);
  const entityId = await entity("Maud");
  const ids = await memories(entityId, "Maud", 8);
  // 0-1 co-surfaced twice, 1-2 linked (resolves), 2-3 linked (resonates): one cluster of four.
  await t.db.query(`INSERT INTO co_surfacing (obs_a_id, obs_b_id, co_count) VALUES ($1, $2, 2)`, [ids[0], ids[1]]);
  await link(ids[2], ids[1], "resolves");
  await link(ids[3], ids[2], "resonates");
  const m = model("Maud keeps coming back to the same four things.");
  await consolidateRelatedObservations(t.env, 3, m.generate);
  const [p] = await rows<{ detail: { members: number[] } }>(`SELECT detail FROM daemon_proposals`);
  assert.deepEqual(p.detail.members, ids.slice(0, 4));
});

test("consolidation, proposal mode, switch on: a link that is not accepted, shadow, or of another kind makes no cluster", async () => {
  await setting("forgetting", PROPOSE);
  await setting("idle_thresholds", true);
  const entityId = await entity("Maud");
  const ids = await memories(entityId, "Maud", 8);
  await link(ids[1], ids[0], "continues", "proposed");
  await link(ids[2], ids[1], "continues", "declined");
  await link(ids[3], ids[2], "overturned");
  await link(ids[4], ids[3], "changed_mind");
  await t.db.query(
    `INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by, judgment, shadow)
     VALUES ('observations', $1, 'observations', $2, 'history', 'continues', 'proposed', 'derived', 'daemon:nightlinks', 'shadow', true)`,
    [String(ids[6]), String(ids[5])]);
  const m = model();
  await consolidateRelatedObservations(t.env, 3, m.generate);
  assert.equal(m.asked.length, 0);
  assert.equal((await rows(`SELECT 1 FROM daemon_proposals`)).length, 0);
});

test("consolidation, proposal mode, switch on: an entity under 6 is no candidate, however linked", async () => {
  await setting("forgetting", PROPOSE);
  await setting("idle_thresholds", true);
  await linkedEntity("Maud", CONSOLIDATION_LINKED_MIN_OBS - 1);
  const m = model();
  await consolidateRelatedObservations(t.env, 3, m.generate);
  assert.equal(m.asked.length, 0);
  assert.equal((await rows(`SELECT 1 FROM daemon_proposals`)).length, 0);
});

test("consolidation, proposal mode, switch off: 6 linked memories offer nothing; the floor is 10 and only co-surfacing clusters", async () => {
  await setting("forgetting", PROPOSE);
  const small = await linkedEntity("Maud", CONSOLIDATION_LINKED_MIN_OBS);
  assert.ok(small.members.length === 3);
  const big = await linkedEntity("Linnet", CONSOLIDATION_MIN_OBS);
  const m = model();
  await consolidateRelatedObservations(t.env, 3, m.generate);
  assert.equal(m.asked.length, 0, "links alone are not a cluster, and 6 is not enough");
  assert.equal((await rows(`SELECT 1 FROM daemon_proposals`)).length, 0);
  // The co-surfacing way still works as it did, for the entity with 10.
  await t.db.query(`INSERT INTO co_surfacing (obs_a_id, obs_b_id, co_count) VALUES ($1, $2, 2), ($2, $3, 2)`, big.members);
  await consolidateRelatedObservations(t.env, 3, m.generate);
  const [p] = await rows<{ detail: { members: number[] } }>(`SELECT detail FROM daemon_proposals`);
  assert.deepEqual(p.detail.members, big.members);
});

test("consolidation, house mode (no proposal row), switch on: unchanged. Not 6 memories, not link clusters, nothing archived", async () => {
  await setting("idle_thresholds", true);
  await linkedEntity("Maud", CONSOLIDATION_LINKED_MIN_OBS);
  await linkedEntity("Linnet", CONSOLIDATION_MIN_OBS);
  const m = model();
  assert.equal(await consolidateRelatedObservations(t.env, 3, m.generate), 0);
  assert.equal(m.asked.length, 0);
  assert.equal((await rows(`SELECT 1 FROM observations WHERE archived_at IS NOT NULL OR source = 'consolidated'`)).length, 0);
  assert.equal((await rows(`SELECT 1 FROM daemon_proposals`)).length, 0);
});

test("consolidation, proposal mode, switch on: external_consolidation off reads and sends nothing", async () => {
  await setting("forgetting", PROPOSE);
  await setting("idle_thresholds", true);
  await setting("external_consolidation", false);
  await linkedEntity("Maud", CONSOLIDATION_LINKED_MIN_OBS);
  const m = model();
  assert.equal(await consolidateRelatedObservations(t.env, 3, m.generate), 0);
  assert.equal(m.asked.length, 0);
  assert.equal((await rows(`SELECT 1 FROM daemon_proposals`)).length, 0);
});
