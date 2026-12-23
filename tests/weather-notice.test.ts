import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { handleWeatherNotice } from "../src/tools/weather/notice";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;

before(async () => {
  t = await startTestDb();
});

after(async () => {
  await t.stop();
});

test("dominant_emotion is the inner mood, not the sky", async () => {
  await t.db.query(
    `INSERT INTO subconscious (state_type, data) VALUES ('daemon', $1)`,
    [JSON.stringify({ mood: { dominant: "tender", confidence: "high" } })]
  );
  const out = JSON.parse(await handleWeatherNotice(t.env));
  assert.equal(out.conditions.dominant_emotion, "tender");
  assert.equal(out.conditions.weather, null, "no place is set, so no weather is said");
  assert.equal(out.weather_energy, null, "nor an energy for it");
});

test("with no confident mood, dominant_emotion is null rather than borrowed", async () => {
  await t.db.query(`DELETE FROM subconscious`);
  await t.db.query(
    `INSERT INTO subconscious (state_type, data) VALUES ('daemon', $1)`,
    [JSON.stringify({ mood: { dominant: "insufficient data", confidence: "insufficient" } })]
  );
  const out = JSON.parse(await handleWeatherNotice(t.env));
  assert.equal(out.conditions.dominant_emotion, null);
});

test("a mood from before a gap says when it's from", async () => {
  await t.db.query(`DELETE FROM subconscious`);
  await t.db.query(
    `INSERT INTO subconscious (state_type, data, updated_at) VALUES ('daemon', $1, NOW() - interval '5 hours')`,
    [JSON.stringify({ mood: { dominant: "tender", confidence: "high" } })]
  );
  const out = JSON.parse(await handleWeatherNotice(t.env));
  assert.equal(out.conditions.dominant_emotion, "tender");
  assert.equal(out.conditions.mood_age, "5h ago");
  assert.ok(out.conditions.mood_as_of);
  assert.equal(out.conditions.mood_note, "last reading before the gap, not now");
});

test("a fresh mood carries its age and no gap note", async () => {
  await t.db.query(`DELETE FROM subconscious`);
  await t.db.query(
    `INSERT INTO subconscious (state_type, data) VALUES ('daemon', $1)`,
    [JSON.stringify({ mood: { dominant: "tender", confidence: "high" } })]
  );
  const out = JSON.parse(await handleWeatherNotice(t.env));
  assert.equal(out.conditions.mood_age, "just now");
  assert.equal(out.conditions.mood_note, undefined);
});

test("thread counts are numbers: 1 high + 3 normal is 4 active, not \"013\", and not 'full'", async () => {
  // COUNT(*) is int8 and arrives as a string (review 2026-09-29 item 12a).
  // The sky is stubbed out: no network in this test.
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => { throw new Error("no network in tests"); }) as typeof fetch;
  try {
    await t.db.query(`DELETE FROM threads`);
    await t.db.query(`INSERT INTO threads (id, thread_type, content, priority, status) VALUES ('th-h', 'intention', 'pressing', 'high', 'active')`);
    for (const n of [1, 2, 3]) {
      await t.db.query(`INSERT INTO threads (id, thread_type, content, priority, status) VALUES ($1, 'intention', 'ordinary', 'medium', 'active')`, [`th-${n}`]);
    }
    const out = JSON.parse(await handleWeatherNotice(t.env));
    assert.strictEqual(out.conditions.active_threads, 4);
    assert.strictEqual(out.conditions.high_priority, 1);
    assert.strictEqual(out.conditions.heavy_observations_24h, 0);
    assert.ok(out.mood_palette.includes("weighted"), "a high-priority thread weighs");
    assert.ok(!out.mood_palette.includes("full"), "four threads are not more than five");
  } finally {
    globalThis.fetch = realFetch;
    await t.db.query(`DELETE FROM threads`);
  }
});
