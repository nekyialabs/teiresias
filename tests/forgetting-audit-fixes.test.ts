/**
 * The forgetting and archive audit of 27 Nov 2026 (findings 1, 2, 3, 5, 8, 9). Each test is the probe that showed the
 * fault on main, turned round to hold the fix.
 */

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { runDeepArchivePass } from "../src/daemon/archive";
import { recalcNoveltyScores } from "../src/daemon/novelty";
import { readTickClock, type PassRecord } from "../src/daemon/index";
import { runRetention } from "../src/daemon/retention";
import { handleMindProposals } from "../src/tools/ritual/tend";
import { handleMindHealth } from "../src/tools/mind/health";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { HEALTH_DORMANCY_UNREAD } from "../src/voice/health";
import type { Env } from "../src/types";
import { dbOf } from "../src/db";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { failWhen } from "./helpers/spy-db";

const DAY = 86_400_000;
let t: TestDb;
let restore: () => void;
const real = { log: console.log, error: console.error };
const utc = (): Env => ({ ...t.env, MIND_TIMEZONE: "UTC" }) as Env;
const dropped = () => Object.assign(new Error("Connection terminated unexpectedly"), { code: "57P01" });

before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
  restore = setEmbedderForTests(async () => new Array(768).fill(0.01));
});
after(async () => { restore(); await t.stop(); });
beforeEach(async () => {
  console.log = () => {};
  console.error = () => {};
  await t.db.exec(`TRUNCATE tool_log, observations, entities, images, fade_asks, deep_moves, mood_log RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key IN ('dormancy', 'lived_days', 'forgetting', 'fade_question', 'lessons');`);
});
afterEach(() => { console.log = real.log; console.error = real.error; });

const setting = (key: string, v: unknown) => t.db.query(
  `INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key, JSON.stringify(v)]);
const ago = (d: number) => new Date(Date.now() - d * DAY).toISOString();
const entity = async (name: string) =>
  (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, 'concept') RETURNING id`, [name])).rows[0].id;
const archivedCount = async () => Number((await t.db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM observations WHERE archived_at IS NOT NULL`)).rows[0].n);

test("finding 1: a failed read of the fade_question switch fails the deep pass, and nothing goes unasked", async () => {
  const e = await entity("pier");
  await t.db.query(`INSERT INTO observations (entity_id, content, weight, added_at) VALUES ($1, 'the pier at low tide', 'light', $2)`, [e, ago(45)]);
  await setting("fade_question", true);
  await setting("lessons", true);
  const env = { ...t.env, DB_OVERRIDE: failWhen(dbOf(t.env), /key IN \('fade_question', 'lessons'\)/, dropped) } as Env;
  await assert.rejects(runDeepArchivePass(env, undefined, { now: new Date() }), /Connection terminated/);
  assert.equal(await archivedCount(), 0, "nothing moved");
  // Read as it should be, the mind is asked first, and still nothing moves tonight.
  assert.equal(await runDeepArchivePass(t.env, undefined, { now: new Date() }), 0);
  assert.equal((await t.db.query(`SELECT 1 FROM fade_asks`)).rows.length, 1, "asked");
});

test("finding 2: a failed read of the lived_days switch holds the forgetting passes and is said as a failed pass", async () => {
  const e = await entity("lane");
  // Lived one day, 45 days ago, the day it was written; away since. On lived days it is a day old.
  await t.db.query(`INSERT INTO tool_log (tool, ok, duration_ms, at) VALUES ('mind_search', true, 3, $1)`, [ago(45)]);
  await t.db.query(`INSERT INTO observations (entity_id, content, weight, added_at) VALUES ($1, 'the lane in fog', 'light', $2)`, [e, ago(45)]);
  await setting("lived_days", true);
  await setting("dormancy", false);
  const now = new Date();
  const env = { ...utc(), DB_OVERRIDE: failWhen(dbOf(utc()), /AS is_on FROM mind_settings WHERE key = \$1/, dropped) } as Env;
  const passes: PassRecord[] = [];
  const clock = await readTickClock(env, now, passes);
  assert.equal(clock.holdForgetting, true, "the passes hold");
  assert.deepEqual(passes.map((p) => [p.pass, p.ok]), [["Dormancy", true], ["Lived days", false]]);
  // And read as it should be, the lived clock keeps it.
  assert.equal(await runDeepArchivePass(utc(), (await readTickClock(utc(), now)).clock, { now }), 0);
  assert.equal(await archivedCount(), 0);
});

test("finding 3: tend gives the day a memory goes on the lived clock the pass uses, never a day already past", async () => {
  const midnight = (n: number) => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - n)); };
  for (const n of [...Array.from({ length: 31 }, (_, i) => 30 + i), 9, 8, 7]) {
    await t.db.query(`INSERT INTO tool_log (tool, ok, duration_ms, at) VALUES ('mind_search', true, 3, $1)`, [new Date(midnight(n).getTime() + 12 * 3_600_000).toISOString()]);
  }
  const e = await entity("rowan");
  const { rows: [{ id }] } = await t.db.query<{ id: number }>(
    `INSERT INTO observations (entity_id, content, weight, added_at) VALUES ($1, 'the rowan by the gate', 'light', $2) RETURNING id`,
    [e, new Date(midnight(60).getTime() + 3_600_000).toISOString()]);
  await setting("fade_question", true);
  await setting("lessons", true);
  await setting("lived_days", true);
  const now = new Date();
  assert.equal(await runDeepArchivePass(utc(), (await readTickClock(utc(), now)).clock, { now }), 0);
  await t.db.query(`UPDATE fade_asks SET asked_at = $1 WHERE observation_id = $2`, [new Date(now.getTime() - 10 * DAY).toISOString(), id]);
  // Three lived days of seven since the asking: the pass still holds it, and tend agrees it is days off.
  assert.equal(await runDeepArchivePass(utc(), (await readTickClock(utc(), now)).clock, { now }), 0);
  const reply = await handleMindProposals(utc(), { action: "list" });
  const day = reply.match(/goes to the deep about (\d{4}-\d{2}-\d{2})/)?.[1];
  assert.ok(day, reply);
  assert.ok(day >= now.toISOString().slice(0, 10), `tend said ${day}, a day already past`);
});

test("finding 5: the daemon no longer touches an image's novelty (the image feature is removed; stored images are kept as they are)", async () => {
  await t.db.query(`INSERT INTO images (path, description, weight, created_at, novelty_score) VALUES ('/y.png', 'tide out', 'medium', $1, 0.3)`, [ago(40)]);
  await t.db.query(`INSERT INTO images (path, description, weight, created_at) VALUES ('/z.png', 'new', 'medium', $1)`, [ago(2)]);
  const novelty = async () => (await t.db.query<{ n: number }>(`SELECT novelty_score AS n FROM images ORDER BY id`)).rows.map((r) => Number(r.n));
  const before = await novelty();
  for (let i = 0; i < 3; i++) await recalcNoveltyScores(t.env);
  assert.deepEqual(await novelty(), before);
});

test("finding 8: mood_log keeps the last reading of each of the mind's own days, not each UTC day", async () => {
  // 05:00 and 13:00 UTC on one UTC day, 60 days ago: two different days in Auckland (UTC+13 in its summer, +12 in winter).
  const d = new Date(Date.now() - 60 * DAY);
  const at = (h: number) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h)).toISOString();
  await t.db.query(`INSERT INTO mood_log (logged_at, dominant) VALUES ($1, 'a'), ($2, 'b')`, [at(5), at(13)]);
  await runRetention({ ...t.env, MIND_TIMEZONE: "Pacific/Auckland" } as Env);
  assert.equal((await t.db.query(`SELECT 1 FROM mood_log`)).rows.length, 2, "two Auckland days, both kept");
  await runRetention(utc());
  assert.equal((await t.db.query(`SELECT 1 FROM mood_log`)).rows.length, 1, "one UTC day, the last kept");
});

test("finding 9: mind_health says dormancy could not be read, not that it is off", async () => {
  const env = { ...t.env, DB_OVERRIDE: failWhen(dbOf(t.env), /FROM tool_hours h WHERE h.first_at <= \$1/, dropped) } as Env;
  const out = await handleMindHealth(env);
  assert.ok(out.includes(HEALTH_DORMANCY_UNREAD), out);
});
