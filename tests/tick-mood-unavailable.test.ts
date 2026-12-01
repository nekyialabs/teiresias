/**
 * One mind's mood read failing costs that mind the mood-dependent steps of
 * its tick, and nothing else: its other passes run, the failure is recorded,
 * orient says the mood is unavailable (never an older mood as current), and
 * another mind's tick is untouched.
 */
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { processSubconscious } from "../src/daemon/index";
import { handleMindOrient } from "../src/tools/ritual/orient";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import type { Env } from "../src/types";
import { startTestDb, type TestDb } from "./helpers/test-db";
import { MOOD_UNAVAILABLE } from "../src/voice/orient";
import { HEALTH_MOOD_UNAVAILABLE } from "../src/voice/health";
import { handleMindHealth } from "../src/tools/mind/health";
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
    await t.db.exec(`TRUNCATE night_log, subconscious, landings, mood_log, relational_state, affect RESTART IDENTITY CASCADE`);
    await t.db.query(`INSERT INTO relational_state (person, feeling, intensity, timestamp) VALUES ('Tova', 'tender, tender, tender', 'strong', NOW())`);
  }
});

const nightLog = async (t: TestDb) => (await t.db.query<{ pass: string; ok: boolean }>(`SELECT pass, ok FROM night_log ORDER BY id`)).rows;
const snapshot = async (t: TestDb) => JSON.parse((await t.db.query<{ data: string }>(`SELECT data FROM subconscious WHERE id = 1`)).rows[0].data);

test("a failed mood read: the tick completes, it is recorded as a failed pass, the other passes run, no mood is invented, and the other mind is unaffected", async () => {
  // A good tick first: a mood is on record as the last reading.
  assert.deepEqual(await processSubconscious(a.env), { ran: true });
  assert.ok((await snapshot(a)).mood?.dominant, "a mood was read");
  assert.match(await handleMindOrient(a.env), /Mood, the daemon's reading \(as of/);
  await a.db.exec(`DELETE FROM night_log`);

  const failing = {
    ...a.env,
    // Mood's own read (by recorded time); the day's weather reads the same stream by felt day, and is another pass.
    DB_OVERRIDE: failWhen(dbOf(a.env), /^(?=[^]*FROM affect\b)(?=[^]*organ IN \('memory', 'journal', 'weather'\))(?=[^]*\brecorded_at AS at\b)/,
      () => Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" }), { later: true }),
  } as unknown as Env;
  const [ra, rb] = await Promise.allSettled([processSubconscious(failing), processSubconscious(b.env)]);
  assert.equal(ra.status, "fulfilled", "the mind whose mood read fails still completes its tick");
  assert.equal(rb.status, "fulfilled", "and the other mind's tick is untouched");
  const log = await nightLog(a);
  assert.deepEqual(log.find((r) => r.pass === "Mood read"), { pass: "Mood read", ok: false });
  assert.ok(log.some((r) => r.pass === "Weather front" && r.ok), "the other passes ran");
  assert.ok(!log.some((r) => r.pass === "mood_log insert"), "no mood, no mood_log row");
  const state = await snapshot(a);
  assert.equal(state.mood, undefined, "the snapshot carries no mood, stale or invented");
  assert.equal(state.mood_unavailable, true);
  assert.ok(state.living_surface.failed_passes.some((p: { pass: string }) => p.pass === "Mood read"), "mind_health sees it");

  const orient = await handleMindOrient(a.env);
  assert.ok(orient.includes(MOOD_UNAVAILABLE), orient);
  assert.doesNotMatch(orient, /Mood, the daemon's reading \(as of/, "no older mood is shown as current");
  // mind_health says it too, never "none detected" (issue #19).
  assert.ok((await handleMindHealth(a.env)).includes(`Current Mood:   ${HEALTH_MOOD_UNAVAILABLE}\n`));

  const other = await nightLog(b);
  assert.ok(other.some((r) => r.pass === "mood_log insert"), "the other mind read its mood");
  assert.ok((await snapshot(b)).mood?.dominant);
});
