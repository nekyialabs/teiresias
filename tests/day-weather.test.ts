// A day's weather is read from that day's own feelings (round 2 plan, phase 4, fix 13; daemon M1, dashboard #2, reads
// L6 and cross-system X7, 29 Nov 2026). One meaning for the front at landing, the dashboard's chart and weather_trend.
// The first test inverts the audit's probe A. Names and feelings are invented.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, test } from "node:test";

import { readDayWeather, dayWeatherOf } from "../src/daemon/day-weather";
import { readWeatherFront } from "../src/daemon/weather-front";
import { computeMoodFromAffect } from "../src/daemon/mood";
import { computeCoreAffect, loadMindLexicon } from "../src/daemon/affect";
import { processSubconscious } from "../src/daemon/index";
import { handleWeatherTrend } from "../src/tools/weather/trend";
import { addDays, localDay } from "../src/shared/time";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import type { Env } from "../src/types";
import { startTestDb, type TestDb } from "./helpers/test-db";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
let t: TestDb;
let restore: () => void;
const utc = (): Env => ({ ...t.env, MIND_TIMEZONE: "UTC" }) as Env;

before(async () => {
  restore = setEmbedderForTests(async () => Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));
  t = await startTestDb();
});
after(async () => { restore(); await t.stop(); });
beforeEach(async () => {
  await t.db.exec(`TRUNCATE observations, entities, mood_log, affect, relational_state, journals, subconscious, night_log RESTART IDENTITY CASCADE`);
  await t.db.exec(`DELETE FROM mind_settings WHERE key = 'mood_own_feelings'`);
});

async function entity(name: string): Promise<number> {
  return (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, 'concept') RETURNING id`, [name])).rows[0].id;
}
async function memory(entityId: number, content: string, at: Date, emotion: string): Promise<void> {
  await t.db.query(`INSERT INTO observations (entity_id, content, added_at, weight, emotion) VALUES ($1, $2, $3, 'medium', $4)`,
    [entityId, content, at.toISOString(), emotion]);
}
/** A feeling straight into the stream: organ memory unless said, felt (recorded) at `at`. */
async function feeling(words: string, at: Date, extra: Record<string, unknown> = {}): Promise<void> {
  const cols = { words, organ: "memory", recorded_at: at.toISOString(), known_as: "lived", written_by: "self", ...extra };
  const keys = Object.keys(cols);
  await t.db.query(`INSERT INTO affect (${keys.join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")})`, Object.values(cols));
}
const midnightUtc = (): number => { const n = new Date(); return Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate()); };

test("probe A: one heavy afternoon is one heavy day, never a three-day front", async () => {
  const env = utc();
  const now = new Date();
  const midnight = midnightUtc();
  const pell = await entity("Pell");
  // Every feeling there is: three heavy ones between 17:00 and 17:20 three days ago. Nothing before or after.
  const writes = [0, 10, 20].map((m) => new Date(midnight - 3 * DAY + 17 * HOUR + m * 60_000));
  const lexicon = await loadMindLexicon(env);
  // The ticks of the last four days, every half hour, as the daemon writes them: mood over the 48 hours before, then a
  // mood_log row. These readings were what the front averaged; they fill three days from one afternoon.
  let written = 0;
  for (let at = midnight - 4 * DAY; at < midnight; at += 30 * 60_000) {
    while (written < writes.length && writes[written].getTime() <= at) {
      await memory(pell, `a hard afternoon ${written}`, writes[written], "grief, heavy");
      written++;
    }
    const mood = await computeMoodFromAffect(env, new Date(at - 48 * HOUR).toISOString(), new Date(at));
    const core = computeCoreAffect(mood.emotionCounts, 3, lexicon);
    await t.db.query(`INSERT INTO mood_log (logged_at, dominant, valence, arousal, signals) VALUES ($1, $2, $3, $4, $5)`,
      [new Date(at).toISOString(), mood.confidence === "insufficient" ? null : mood.dominantEmotion, core?.valence ?? null, core?.arousal ?? null, mood.totalEmotionSignals]);
  }
  const heavyTicks = Number((await t.db.query<{ n: number }>(`SELECT count(DISTINCT DATE_TRUNC('day', logged_at, 'UTC'))::int AS n FROM mood_log WHERE valence <= -0.15`)).rows[0].n);
  assert.equal(heavyTicks, 3, "the ticks still read the afternoon on three days, as a tick's reading should");

  assert.equal(await readWeatherFront(env, now), null, "one heavy day is not a front");
  const days = await readDayWeather(env, now, 5);
  const today = localDay(now, "UTC");
  assert.deepEqual(days.map((d) => [d.day, d.word, d.valence]), [
    [addDays(today, -4), null, null],
    [addDays(today, -3), "grief", -0.55],
    [addDays(today, -2), null, null],
    [addDays(today, -1), null, null],
    [today, null, null],
  ]);

  // A heavy afternoon on each of the two days after it makes three heavy days in a row to yesterday: a front, read from
  // the feelings, at their own valence.
  for (const d of [2, 1]) {
    for (const m of [0, 10, 20]) await memory(pell, `another hard afternoon ${d}.${m}`, new Date(midnight - d * DAY + 15 * HOUR + m * 60_000), "grief, heavy");
  }
  assert.deepEqual(await readWeatherFront(env, now), { kind: "heavy", days: 3, avg_valence: -0.55 });
});

test("a day's word, its count, the day's feeling words and its valence come from the same feelings", async () => {
  const env = utc();
  const now = new Date();
  const noon = new Date(midnightUtc() - DAY + 12 * HOUR);
  await feeling("tired, worried", noon);
  await feeling("tired", new Date(noon.getTime() + HOUR));
  await feeling("fizzy, tired", new Date(noon.getTime() + 2 * HOUR));
  const [yesterday] = (await readDayWeather(env, now, 2));
  assert.deepEqual(yesterday, {
    day: addDays(localDay(now, "UTC"), -1),
    word: "tired",
    wordCount: 3,
    feelings: 5,
    valence: -0.41,
    arousal: 0.29,
    matched: 4,
    coverage: 0.8,
  }, "fizzy is not a word the shared lexicon knows (glad was the example until the common words joined it, 30 Nov 2026), so four of five are read for the valence");

  // Under three feeling words a day has no word (never "insufficient data"), and its words are still counted.
  assert.deepEqual(dayWeatherOf("2026-11-01", [{ organ: "memory", words: "calm, steady", at: "2026-11-01T09:00:00Z" }]),
    { day: "2026-11-01", word: null, wordCount: 0, feelings: 2, valence: null, arousal: null, matched: 2, coverage: 1 });
  assert.deepEqual(dayWeatherOf("2026-11-01", []),
    { day: "2026-11-01", word: null, wordCount: 0, feelings: 0, valence: null, arousal: null, matched: 0, coverage: null });
});

test("the day reads the feelings mood reads: her own, current, not over HTTP, and the day each was felt", async () => {
  const env = utc();
  const now = new Date();
  const noon = new Date(midnightUtc() - DAY + 12 * HOUR);
  const yesterday = async () => (await readDayWeather(env, now, 2))[0];
  await feeling("grief, grief, grief", noon, { known_as: "told", told_by_note: "a neighbour" });
  await feeling("grief, grief, grief", noon, { known_as: "read", provenance_basis: "a letter" });
  await feeling("grief, grief, grief", noon, { retracted_at: noon.toISOString() });
  await feeling("grief, grief, grief", noon, { written_by: "http:tenant" });
  await feeling("grief, grief, grief", noon, { counts_for_mood: false });
  await feeling("grief, grief, grief", noon, { organ: "image" });
  assert.equal((await yesterday()).feelings, 0, "none of those is hers to count");

  // Felt yesterday, written today: it is yesterday's weather. Written yesterday, felt the day before: not yesterday's.
  await feeling("calm, calm, calm", now, { felt_at: noon.toISOString(), felt_precision: "minute" });
  await feeling("worried, worried, worried", noon, { felt_at: new Date(noon.getTime() - DAY).toISOString(), felt_precision: "minute" });
  assert.deepEqual([(await yesterday()).word, (await yesterday()).feelings], ["calm", 3]);

  // With mood_own_feelings off, a told feeling counts again, as it does for mood.
  await t.db.exec(`INSERT INTO mind_settings (key, value) VALUES ('mood_own_feelings', 'false')`);
  assert.deepEqual([(await yesterday()).word, (await yesterday()).feelings], ["grief", 9], "told and read: six griefs, three calms");
});

test("journal and weather keep their ten most recent of the day, as mood keeps ten of its window", async () => {
  const env = utc();
  const now = new Date();
  const morning = midnightUtc() - DAY + 6 * HOUR;
  for (let i = 0; i < 12; i++) await feeling("warm", new Date(morning + i * 60_000), { organ: "weather" });
  for (let i = 0; i < 12; i++) await feeling("calm", new Date(morning + i * 60_000), { organ: "journal" });
  for (let i = 0; i < 12; i++) await feeling("tired", new Date(morning + i * 60_000));
  const [d] = await readDayWeather(env, now, 2);
  assert.equal(d.feelings, 32, "twelve from memory, ten from each of the others");
  assert.equal(d.word, "tired");
});

test("dashboard #2, probe W1: a tick of too few feelings writes no mood word; the old rows are cleaned once", async () => {
  await t.db.exec(`TRUNCATE relational_state, affect RESTART IDENTITY CASCADE`);
  await t.db.query(`INSERT INTO relational_state (person, feeling, intensity, timestamp) VALUES ('Tova', 'tender', 'present', NOW())`);
  assert.deepEqual(await processSubconscious(t.env), { ran: true });
  const row = (await t.db.query<{ dominant: string | null; signals: number }>(`SELECT dominant, signals FROM mood_log ORDER BY id DESC LIMIT 1`)).rows[0];
  assert.deepEqual(row, { dominant: null, signals: 2 }, "one tender feeling, counted twice as recent: no mood is named, and the count is kept");

  // Migration 0030 cleans the rows the old tick wrote, and its down file puts them back as they were.
  await t.db.exec(`DELETE FROM mood_log`);
  await t.db.query(`INSERT INTO mood_log (dominant, signals) VALUES ('insufficient data', 0), ('insufficient data', 2), ('tender', 6), (NULL, NULL)`);
  const up = readFileSync("migrations/postgres/0030_mood_log_no_word.sql", "utf8");
  const down = readFileSync("migrations/postgres/down/0030.down.sql", "utf8");
  const words = async () => (await t.db.query<{ dominant: string | null }>(`SELECT dominant FROM mood_log ORDER BY id`)).rows.map((r) => r.dominant);
  await t.db.exec(up);
  await t.db.exec(up);
  assert.deepEqual(await words(), [null, null, "tender", null], "safe to run twice");
  await t.db.exec(down.replace(/DELETE FROM schema_migrations[^;]*;/, ""));
  assert.deepEqual(await words(), ["insufficient data", "insufficient data", "tender", null]);
});

test("reads L6: weather_trend's seven days are seven local days, today the last, never part of an eighth", async (c) => {
  // Noon in London on a summer day; a feeling at 18:00 seven days before is within 7 x 24 hours of now, but on the
  // eighth local day back.
  const now = new Date("2026-07-15T11:00:00Z");
  c.mock.timers.enable({ apis: ["Date"], now: now.getTime() });
  const env = { ...t.env, MIND_TIMEZONE: "Europe/London" } as Env;
  const eighth = new Date("2026-07-08T17:00:00Z");
  const first = new Date("2026-07-09T08:00:00Z");
  await feeling("worried, worried, worried", eighth);
  await feeling("calm, calm, calm", first);
  await feeling("tender", eighth, { organ: "weather" });
  const trend = await handleWeatherTrend(env, { days: 7 });
  assert.match(trend, /^2026-07-09: .* — dominant: calm \[3 feeling words\]$/m);
  assert.doesNotMatch(trend, /2026-07-08/, `the eighth day back is not in a seven-day trend:\n${trend}`);
  assert.match(trend, /\[3 feeling words\]/, "the count is of feeling words, not ticks");
});
