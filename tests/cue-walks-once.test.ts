// Item 17 (25 Oct 2026; Corin: the overlap was never intended). A fresh memory is
// a cue for one tick: redolence leaves out the cues it has walked, and a
// reflection leaves out the memories an earlier one reflected on.

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, mock, test } from "node:test";

import { keepWalkedCues } from "../src/daemon/cue-cursor";
import { runRedolence } from "../src/daemon/redolence";
import { generateSessionReflection } from "../src/daemon/reflection";
import { REDOLENCE_MAX_CUES } from "../src/shared/constants";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import { resetEmbeddingProviderCacheForTests } from "../src/shared/mind-settings";
import { setEmbeddingProvidersForTests, type EmbeddingProvider } from "../src/shared/mind-helpers";
import type { Env } from "../src/types";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { dbOf } from "../src/db";
import { vectorUpsert } from "../src/vectors";

const vec = (tilt: number) => {
  const v = Array.from({ length: 768 }, () => 0);
  v[0] = 1;
  v[1] = tilt;
  const m = Math.hypot(1, tilt);
  return v.map((x) => x / m);
};

let t: TestDb;
let restoreProviders: () => void;
let embedded: string[] = [];
const fakeWorkers: EmbeddingProvider = {
  model: WORKERS_EMBEDDING_MODEL,
  embed: async (_env, texts) => { embedded.push(...texts); return texts.map(() => vec(0)); },
};

before(async () => { t = await startTestDb(); await allowExternalFlowsForTests(t); });
after(async () => { await t.stop(); });
beforeEach(async () => {
  embedded = [];
  restoreProviders = setEmbeddingProvidersForTests({ workers: fakeWorkers });
  console.log = () => {};
  await t.db.exec(`
    TRUNCATE citations, journals, observations, entities, risen, subconscious RESTART IDENTITY CASCADE;
    DELETE FROM embeddings;
    DELETE FROM mind_settings WHERE key IN ('embedding_provider');
    ALTER TABLE journals DISABLE TRIGGER derived_must_cite;
    UPDATE mind_settings SET value = '{"consolidation": false, "reflection": false, "dream": false}'::jsonb WHERE key = 'derived_must_cite';
  `);
  resetEmbeddingProviderCacheForTests();
  await allowExternalFlowsForTests(t);
});
afterEach(() => restoreProviders());

async function flat(): Promise<number> {
  return (await t.db.query<{ id: number }>(
    `INSERT INTO entities (name, entity_type) VALUES ('The old flat', 'project') ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id`)).rows[0].id;
}
async function deepMemory(entityId: number): Promise<number> {
  const id = (await t.db.query<{ id: number }>(
    `INSERT INTO observations (entity_id, content, weight, added_at, archived_at)
     VALUES ($1, 'the lamp', 'heavy', NOW() - interval '400 days', NOW() - interval '30 days') RETURNING id`, [entityId])).rows[0].id;
  await vectorUpsert(dbOf(t.env), [{ id: `obs-${entityId}-${id}`, values: vec(0), model: WORKERS_EMBEDDING_MODEL, metadata: { source: "observation", content: "the lamp" } }]);
  return id;
}
async function cue(entityId: number, text: string, minutesAgo = 5, weight = "medium"): Promise<number> {
  return (await t.db.query<{ id: number }>(
    `INSERT INTO observations (entity_id, content, weight, added_at) VALUES ($1, $2, $3, NOW() - make_interval(secs => $4)) RETURNING id`,
    [entityId, text, weight, minutesAgo * 60])).rows[0].id;
}
const pass = (options: { walkOnce?: boolean } = {}) => runRedolence(t.env, 0, { touch: false, ...options });

test("a cue raises its riser on one tick; the next tick, with nothing new, raises nothing", async () => {
  const e = await flat();
  const deep = await deepMemory(e);
  const first = await cue(e, "a lamp left on tonight");
  const one = await pass();
  assert.deepEqual(one.map((r) => [r.observation_id, r.cue_id]), [[deep, first]]);
  assert.deepEqual(embedded, ["a lamp left on tonight"]);

  embedded = [];
  assert.deepEqual(await pass(), [], "the same cue, ten minutes on, is not walked again");
  assert.deepEqual(embedded, []);

  // A new memory is a cue of its own, and the old one still is not.
  const second = await cue(e, "the lamp again, in the window", 1);
  embedded = [];
  const three = await pass();
  assert.deepEqual(three.map((r) => [r.observation_id, r.cue_id]), [[deep, second]]);
  assert.deepEqual(embedded, ["the lamp again, in the window"]);
});

test("more fresh memories than a tick walks: the rest are walked on the next, none twice", async () => {
  const e = await flat();
  await deepMemory(e);
  const texts: string[] = [];
  for (let i = 0; i < REDOLENCE_MAX_CUES + 2; i++) {
    texts.push(`cue ${i}`);
    await cue(e, `cue ${i}`, 10 - i, i < 2 ? "heavy" : "medium");   // two heavy ones, then medium, newest first
  }
  await pass();
  assert.equal(embedded.length, REDOLENCE_MAX_CUES);
  assert.ok(embedded.includes("cue 0") && embedded.includes("cue 1"), "heavy first");
  const firstPass = [...embedded];

  embedded = [];
  await pass();
  assert.equal(embedded.length, 2, "the two left over");
  assert.ok(embedded.every((x) => !firstPass.includes(x)));
  const secondPass = [...embedded];

  embedded = [];
  await pass();
  assert.deepEqual(embedded, []);
  assert.deepEqual([...firstPass, ...secondPass].sort(), [...texts].sort(), "every one walked, once");
});

test("a memory older than the 40-minute window is never a cue", async () => {
  const e = await flat();
  await deepMemory(e);
  await cue(e, "too old to smell of anything", 50);
  assert.deepEqual(await pass(), []);
  assert.deepEqual(embedded, []);
});

test("a run that must not use cues up leaves them for the tick (walkOnce: false)", async () => {
  const e = await flat();
  const deep = await deepMemory(e);
  await cue(e, "a lamp left on tonight");
  assert.equal((await pass({ walkOnce: false })).length, 1);
  assert.equal((await pass({ walkOnce: false })).length, 1, "walked again: nothing was kept");
  assert.equal((await pass()).map((r) => r.observation_id)[0], deep, "and the tick still has it");
  assert.deepEqual(await pass(), []);
});

test("the cursor drops ids once their memory could not be in the window", async () => {
  const e = await flat();
  await deepMemory(e);
  await cue(e, "a lamp left on tonight");
  await pass();
  const read = async () => JSON.parse((await t.db.query<{ data: string }>(`SELECT data FROM subconscious WHERE state_type = 'redolence_cues'`)).rows[0].data) as { walked: Array<{ id: number }> };
  assert.equal((await read()).walked.length, 1);
  // A walk four hours on: an id from four hours before is past the cursor's reach and is not carried.
  await keepWalkedCues(t.env, [{ id: 99999, at: new Date(Date.now() - 4 * 3600e3).toISOString() }], [], new Date());
  assert.deepEqual((await read()).walked, []);
});

test("an unreadable cursor walks what is in the window, as before, and is mended", async () => {
  const e = await flat();
  await deepMemory(e);
  await cue(e, "a lamp left on tonight");
  await t.db.query(`INSERT INTO subconscious (id, state_type, data) VALUES (5, 'redolence_cues', 'not json at all')`);
  const log = mock.method(console, "error", () => {});
  try {
    assert.equal((await pass()).length, 1);
    assert.match(String(log.mock.calls[0]?.arguments[0] ?? ""), /cue cursor not read/);
  } finally {
    log.mock.restore();
  }
  assert.deepEqual(await pass(), [], "kept after the walk, so it is walked once from here");
});

// ---- reflection -------------------------------------------------------------

function model() {
  const asked: string[] = [];
  const generate = async (_env: Env, prompt: string) => { asked.push(prompt); return { text: "The same few things keep coming back to the lamp.", model: "stub-model" }; };
  return { asked, generate };
}
async function recent(entityId: number, label: string, n: number, minutesAgo = 10): Promise<number[]> {
  const ids: number[] = [];
  for (let i = 0; i < n; i++) ids.push(await cue(entityId, `${label} ${i}`, minutesAgo - i * 0.1));
  return ids;
}
const citedIds = async (journalId: number) => (await t.db.query<{ source_id: string }>(
  `SELECT source_id FROM citations WHERE derived_table = 'journals' AND derived_id = $1 AND role = 'reflects_on' ORDER BY source_id::int`, [journalId])).rows.map((r) => Number(r.source_id));

test("a memory is reflected on once: the next reflection reads only what the last did not", async () => {
  const e = await flat();
  const m = model();
  const early = await recent(e, "morning memory", 6);
  const j1 = await generateSessionReflection(t.env, m.generate);
  assert.ok(j1);
  assert.match(m.asked[0], /Based on these 6 recent memories/);
  assert.deepEqual(await citedIds(j1!), early);

  // Later: three new memories. The six are still inside 35 minutes and are not read again, so three is under the floor of five.
  const three = await recent(e, "afternoon memory", 3, 4);
  assert.equal(await generateSessionReflection(t.env, m.generate), null);
  assert.equal(m.asked.length, 1, "no second reflection from three");

  // Two more: five that no reflection has read.
  const two = await recent(e, "evening memory", 2, 2);
  const j2 = await generateSessionReflection(t.env, m.generate);
  assert.ok(j2);
  assert.match(m.asked[1], /Based on these 5 recent memories/);
  assert.ok(!m.asked[1].includes("morning memory"), "none of the first six");
  assert.deepEqual(await citedIds(j2!), [...three, ...two]);

  // And now nothing is left to read.
  assert.equal(await generateSessionReflection(t.env, m.generate), null);
});

test("a reflection that wrote nothing used nobody up", async () => {
  const e = await flat();
  await recent(e, "memory", 6);
  const failing = async (): Promise<{ text: string; model: string }> => { throw new Error("no voice tonight"); };
  await assert.rejects(generateSessionReflection(t.env, failing), /nothing written/);
  const m = model();
  assert.ok(await generateSessionReflection(t.env, m.generate), "the same six are still there to be read");
  assert.match(m.asked[0], /Based on these 6 recent memories/);
});

// ---- review fixes: the guard, the night fallback, junk ----------------------

test("the night fallback leaves out memories a reflection already read", async () => {
  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('idle_thresholds', 'true'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
  resetEmbeddingProviderCacheForTests();
  const e = await flat();
  // A night moment more than 20 hours after the last reflection, so the quiet hours do not hold it.
  const tz = "Europe/London";
  const base = Math.floor(Date.now() / 3600e3) * 3600e3;
  let night: Date | null = null;
  for (let h = 1; h <= 23 && !night; h++) {
    const d = new Date(base - h * 3600e3);
    const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", hourCycle: "h23" }).format(d));
    if (hour >= 22 || hour < 5) night = d;
  }
  assert.ok(night);
  const ids: number[] = [];
  for (let i = 0; i < 4; i++) {
    ids.push((await t.db.query<{ id: number }>(
      `INSERT INTO observations (entity_id, content, added_at) VALUES ($1, $2, $3::timestamptz) RETURNING id`,
      [e, `quiet note ${i}`, new Date(night.getTime() - (i + 1) * 3600e3).toISOString()])).rows[0].id);
  }
  // An old reflection (30 hours back) that read the first two.
  const j = (await t.db.query<{ id: number }>(
    `INSERT INTO journals (entry_date, content, journal_type, created_at) VALUES ('2026-10-20', 'an earlier reading', 'reflection', $1::timestamptz) RETURNING id`,
    [new Date(night.getTime() - 30 * 3600e3).toISOString()])).rows[0].id;
  for (const id of ids.slice(0, 2)) {
    await t.db.query(`INSERT INTO citations (derived_table, derived_id, source_table, source_id, role, pass) VALUES ('journals', $1, 'observations', $2, 'reflects_on', 'daemon:reflection:x')`, [j, String(id)]);
  }
  const m = model();
  assert.equal(await generateSessionReflection(t.env, m.generate, night), null, "two uncited memories are under the floor of three");
  assert.equal(m.asked.length, 0);
  // A third uncited one is enough, and only those three are read.
  const third = (await t.db.query<{ id: number }>(
    `INSERT INTO observations (entity_id, content, added_at) VALUES ($1, 'a fifth note', $2::timestamptz) RETURNING id`,
    [e, new Date(night.getTime() - 5 * 3600e3).toISOString()])).rows[0].id;
  const id = await generateSessionReflection(t.env, m.generate, night);
  assert.ok(id);
  assert.match(m.asked[0], /Based on these 3 recent memories/);
  assert.deepEqual(await citedIds(id!), [ids[2], ids[3], third].sort((a, b) => a - b));
  await t.db.query(`DELETE FROM mind_settings WHERE key = 'idle_thresholds'`);
});

test("a degenerate reading is not written and cites nothing, so it uses up no memory", async () => {
  const e = await flat();
  await recent(e, "memory", 6);
  const junk = async () => ({ text: "!".repeat(120), model: "stub-model" });
  assert.equal(await generateSessionReflection(t.env, junk), null);
  assert.deepEqual((await t.db.query(`SELECT 1 FROM citations WHERE role = 'reflects_on'`)).rows, []);
  assert.deepEqual((await t.db.query(`SELECT 1 FROM journals WHERE journal_type = 'reflection'`)).rows, []);
  const m = model();
  assert.ok(await generateSessionReflection(t.env, m.generate), "the same six are still there");
  assert.match(m.asked[0], /Based on these 6 recent memories/);
});
