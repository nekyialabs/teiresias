import assert from "node:assert/strict";
import { after, before, beforeEach, mock, test } from "node:test";

import {
  currentLevel, envFreshnessWeight, readFreshPulseSignals, readLatestDriveSamples, runDriveTick, type DriveRow,
} from "../src/daemon/drives";
import type { CoreAffect } from "../src/daemon/affect";
import { compositeScore } from "../src/tools/mind/search";
import type { Env } from "../src/types";
import { startTestDb, type TestDb } from "./helpers/test-db";
import { rowsDb } from "./helpers/spy-db";

// Item 19 (25 Oct 2026): a date that cannot be read is a defined value, never
// NaN; and the arousal a drive hears is centred (-1..1) as its contract says.

const NOW = new Date("2026-10-25T12:00:00Z");
const facts = { weight: "medium", accessCount: 0 };

test("compositeScore: an unparseable date scores as a row written now, and is logged once", () => {
  const log = mock.method(console, "error", () => {});
  try {
    const now = NOW.getTime();
    const wellFormed = compositeScore(0.5, { ...facts, addedAt: null }, now);
    const bad = compositeScore(0.5, { ...facts, addedAt: "not a date" }, now);
    assert.ok(Number.isFinite(bad));
    assert.equal(bad, wellFormed, "the same as a row with no date: written now");
    compositeScore(0.5, { ...facts, addedAt: "31st of Smarch" }, now);
    assert.equal(log.mock.calls.length, 1, "logged once per process, not once per row");
    assert.match(String(log.mock.calls[0].arguments[0]), /date could not be read/);
    // A good date is untouched.
    const old = compositeScore(0.5, { ...facts, addedAt: "2026-04-25T12:00:00Z" }, now);
    assert.ok(old < wellFormed && Number.isFinite(old));
  } finally {
    log.mock.restore();
  }
});

test("a bad timestamp gives a drive no freshness, not NaN", () => {
  assert.equal(envFreshnessWeight(new Date("garbage"), NOW), 0);
  assert.equal(envFreshnessWeight(NOW, NOW), 1);
  assert.equal(envFreshnessWeight(new Date(NOW.getTime() - 3 * 3600e3), NOW), 0);
});

const DRIVE = {
  drive: "seeking", baseline: 0.2, floor: 0, ceiling: 1, half_life_hours: 6, env_sensitivity: {}, body_feel: [], action_bias: [],
  enabled: true, touch_affinities: {}, panksepp_system: null, display_name: null, regulation_note: null,
} as DriveRow;

test("currentLevel: a last sample with a bad time or level is skipped, the drive sits at its baseline", () => {
  assert.equal(currentLevel(DRIVE, 0.2, { level: 0.9, at: new Date("garbage") }, NOW), 0.2);
  assert.equal(currentLevel(DRIVE, 0.2, { level: Number.NaN, at: NOW }, NOW), 0.2);
  assert.ok(Math.abs(currentLevel(DRIVE, 0.2, { level: 0.8, at: new Date(NOW.getTime() - 6 * 3600e3) }, NOW) - 0.5) < 1e-9, "a good sample decays as before");
});

/** An Env whose DB answers every statement with these rows. */
const envWith = (results: Array<Record<string, unknown>>): Env => ({
  DB_OVERRIDE: rowsDb(results),
} as unknown as Env);

test("pulse signals: a pulse with an unreadable time is skipped, the others stand", async () => {
  const fresh = new Date(NOW.getTime() - 60e3).toISOString();
  const env = envWith([
    { content: '{"person_presence": 0.9}', created_at: "not a time" },
    { content: '{"contact_hunger": 0.5}', created_at: fresh },
  ]);
  const got = await readFreshPulseSignals(env, NOW);
  assert.deepEqual(got.signals, { contact_hunger: 0.5 });
  assert.equal(got.freshest, 1);
  assert.ok(Object.values(got.signals).every(Number.isFinite));
});

test("latest drive samples: a row with a bad time or level is left out", async () => {
  const env = envWith([
    { state_type: "drive:seeking", level: 0.6, created_at: "garbage" },
    { state_type: "drive:care", level: "oops", created_at: NOW.toISOString() },
    { state_type: "drive:play", level: 0.4, created_at: NOW.toISOString() },
  ]);
  const samples = await readLatestDriveSamples(env);
  assert.deepEqual([...samples.keys()], ["drive:play"]);
});

// ---- inner_arousal is centred ---------------------------------------------

let t: TestDb;
before(async () => { t = await startTestDb(); });
after(async () => { await t.stop(); });
beforeEach(async () => { await t.db.query(`DELETE FROM drive_states`); });

const affect = (valence: number, arousal: number): CoreAffect => ({ valence, arousal, signals: 5, matched: 5, coverage: 1, texture: "x" });
async function tickPayload(): Promise<Record<string, number>> {
  const r = await t.db.query<{ content: Record<string, number> }>(
    `SELECT content FROM drive_states WHERE state_type = 'environment' AND source = 'tick' ORDER BY id DESC LIMIT 1`);
  return r.rows[0].content;
}

test("inner_arousal is arousal centred: 0..1 becomes -1..1, and valence is untouched", async () => {
  for (const [arousal, centred] of [[0.8, 0.6], [0.5, 0], [0.1, -0.8], [0, -1], [1, 1]] as const) {
    await t.db.query(`DELETE FROM drive_states`);
    await runDriveTick(t.env, affect(0.4, arousal), new Date());
    const payload = await tickPayload();
    assert.equal(payload.inner_arousal, centred, `arousal ${arousal}`);
    assert.equal(payload.inner_valence, 0.4);
  }
});
