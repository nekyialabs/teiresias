import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import {
  FRONT_BRIGHT_MIN_DAYS, FRONT_BRIGHT_VALENCE, FRONT_HEAVY_MIN_DAYS, FRONT_HEAVY_VALENCE, FRONT_MIN_COVERAGE, FRONT_MIN_FEELINGS,
  frontDaysLeftOut, readFrontReading, readWeatherFront, weatherFrontFrom, type FrontDay,
} from "../src/daemon/weather-front";
import { handleWeatherTrend } from "../src/tools/weather/trend";
import { LEXICON_COVERAGE_FLOOR } from "../src/daemon/affect";
import { addDays, localDay } from "../src/shared/time";
import { startTestDb, type TestDb } from "./helpers/test-db";
import { handleMindOrient } from "../src/tools/ritual/orient";
import { ORIENT_FRONT_LEFT_OUT } from "../src/voice/orient";
import { WEATHER_FRONT_LEFT_OUT } from "../src/voice/weather";

// Item 13 (25 Oct 2026): the weather front is a streak of real calendar days
// in the mind's zone, a missing day breaks it, and the front and
// weather_notice's trend cut days in the same place. Round 2, phase 4 (29 Nov
// 2026): a day is read from the feelings felt on it, and needs three known
// feeling words to count (it needed 12 ticks of rolling 48-hour readings).

const TODAY = "2026-10-25";
const day = (offset: number, v: number, n = 20): FrontDay => ({ day: addDays(TODAY, offset), v, n });

test("the thresholds keep the values they always had; a day needs three known feeling words", () => {
  assert.deepEqual(
    [FRONT_HEAVY_VALENCE, FRONT_BRIGHT_VALENCE, FRONT_HEAVY_MIN_DAYS, FRONT_BRIGHT_MIN_DAYS, FRONT_MIN_FEELINGS],
    [-0.15, 0.35, 2, 3, 3],
  );
});

test("two heavy days in a row make a heavy front", () => {
  assert.deepEqual(weatherFrontFrom([day(-1, -0.3), day(-2, -0.5)], TODAY), { kind: "heavy", days: 2, avg_valence: -0.4 });
});

test("a missing day breaks the streak: Saturday and Monday are not consecutive", () => {
  // the 24th and 22nd heavy, nothing logged on the 23rd (the old code read this as two days in a row)
  assert.equal(weatherFrontFrom([day(-1, -0.3), day(-3, -0.5)], TODAY), null);
  // and three bright days with a hole in the middle are one bright day and two more behind it
  assert.equal(weatherFrontFrom([day(-1, 0.5), day(-3, 0.5), day(-4, 0.5)], TODAY), null);
  assert.deepEqual(weatherFrontFrom([day(-1, 0.5), day(-2, 0.5), day(-3, 0.5), day(-5, 0.5)], TODAY), { kind: "bright", days: 3, avg_valence: 0.5 });
});

test("a day with fewer than three known feeling words does not count, and breaks a streak behind it", () => {
  assert.equal(weatherFrontFrom([day(-1, -0.3), day(-2, -0.5, 2)], TODAY), null, "two words are not a day");
  assert.deepEqual(weatherFrontFrom([day(-1, -0.3), day(-2, -0.5, 3)], TODAY), { kind: "heavy", days: 2, avg_valence: -0.4 }, "three are");
});

test("today never counts and never breaks: the front is read from yesterday back, at any hour", () => {
  const heavyBefore = [day(-1, -0.3), day(-2, -0.5)];
  for (const n of [0, 5, 12, 30, 48]) {
    assert.deepEqual(weatherFrontFrom([day(0, 0.6, n), ...heavyBefore], TODAY), { kind: "heavy", days: 2, avg_valence: -0.4 }, `a bright today of ${n} words does not end it`);
    assert.deepEqual(weatherFrontFrom([day(0, -0.6, n), ...heavyBefore], TODAY), { kind: "heavy", days: 2, avg_valence: -0.4 }, `a heavy today of ${n} words does not lengthen it`);
  }
  // Nor does a full today start a front on its own, or make a second heavy day with yesterday.
  assert.equal(weatherFrontFrom([day(0, -0.6, 12), day(-1, -0.3)], TODAY), null);
});

test("a streak turns when the sign does, and bright needs three", () => {
  assert.equal(weatherFrontFrom([day(-1, -0.3), day(-2, 0.5), day(-3, -0.5)], TODAY), null, "heavy then bright: one heavy day");
  assert.equal(weatherFrontFrom([day(-1, 0.5), day(-2, 0.5)], TODAY), null, "two bright days are not a spell");
  assert.deepEqual(weatherFrontFrom([day(-1, 0.5), day(-2, 0.4), day(-3, 0.6)], TODAY), { kind: "bright", days: 3, avg_valence: 0.5 });
  assert.equal(weatherFrontFrom([day(-1, -0.1), day(-2, -0.3), day(-3, -0.5)], TODAY), null, "-0.1 is not heavy");
});

// ---- the days are the mind's, not the server's ----------------------------

let t: TestDb;
before(async () => { t = await startTestDb(); });
after(async () => { delete (t.env as unknown as { MIND_TIMEZONE?: string }).MIND_TIMEZONE; await t.stop(); });
beforeEach(async () => {
  await t.db.exec(`DELETE FROM mood_log; DELETE FROM affect; DELETE FROM subconscious`);
});

const ZONE = "Pacific/Auckland";   // 12-13 hours ahead of UTC: every local day straddles a UTC midnight

/** A feeling felt at a local time on a local day in ZONE, n times, ten minutes apart. */
async function feel(localDate: string, hhmm: string, words: string, n = 1): Promise<void> {
  await t.db.query(
    `INSERT INTO affect (words, organ, recorded_at, known_as, written_by)
     SELECT $1, 'memory', (($2::text || ' ' || $3::text)::timestamp AT TIME ZONE $4) + (i * interval '10 minutes'), 'lived', 'self'
     FROM generate_series(0, $5::int - 1) AS i`, [words, localDate, hhmm, ZONE, n]);
}

/** A heavy local day in ZONE: two griefs just after its midnight (the UTC day before) and one late (the UTC day itself). */
async function heavyDay(localDate: string): Promise<void> {
  await feel(localDate, "00:30", "grief", 2);
  await feel(localDate, "23:00", "grief");
}

test("the front cuts days where the mind's zone does, so feelings across a UTC midnight are one day", async () => {
  (t.env as unknown as { MIND_TIMEZONE?: string }).MIND_TIMEZONE = ZONE;
  const now = new Date();
  const today = localDay(now, ZONE);
  await heavyDay(addDays(today, -1));
  await heavyDay(addDays(today, -2));
  // Cut at the server's (UTC) midnight, each of those days would be two days of one and two feelings, under the floor.
  assert.deepEqual(await readWeatherFront(t.env, now), { kind: "heavy", days: 2, avg_valence: -0.6 });

  // The trend shows the same two days, labelled the same way, with the same counts.
  const trend = await handleWeatherTrend(t.env, { days: 5 });
  assert.match(trend, new RegExp(`${addDays(today, -1)}: .*; dominant: grief \\[3 feeling words\\]`));
  assert.match(trend, new RegExp(`${addDays(today, -2)}: .*; dominant: grief \\[3 feeling words\\]`));
});

test("through the database too, a missing local day breaks the streak", async () => {
  (t.env as unknown as { MIND_TIMEZONE?: string }).MIND_TIMEZONE = ZONE;
  const now = new Date();
  const today = localDay(now, ZONE);
  await heavyDay(addDays(today, -1));
  await heavyDay(addDays(today, -3));       // the day between has nothing
  assert.equal(await readWeatherFront(t.env, now), null);
  await feel(addDays(today, -2), "12:00", "grief", 2);       // two feelings are no better
  assert.equal(await readWeatherFront(t.env, now), null);
});

test("at 00:30, 06:00 and 23:30 the front is the same: today's feelings, however many, neither end it nor make it", async () => {
  (t.env as unknown as { MIND_TIMEZONE?: string }).MIND_TIMEZONE = ZONE;
  const today = localDay(new Date(), ZONE);
  await heavyDay(addDays(today, -1));
  await heavyDay(addDays(today, -2));
  const at = async (hhmm: string): Promise<Date> =>
    (await t.db.query<{ t: Date }>(`SELECT (($1::text || ' ' || $2::text)::timestamp AT TIME ZONE $3) AS t`, [today, hhmm, ZONE])).rows[0].t;
  const heavy = { kind: "heavy", days: 2, avg_valence: -0.6 };
  // Today so far: nothing at 00:30; then a bright morning (what 06:00 looks like); then a whole bright day by 23:30.
  assert.deepEqual(await readWeatherFront(t.env, await at("00:30")), heavy);
  await feel(today, "01:00", "joy", 12);
  assert.deepEqual(await readWeatherFront(t.env, await at("06:00")), heavy, "a bright morning does not end yesterday's front");
  await feel(today, "12:00", "joy", 40);
  assert.deepEqual(await readWeatherFront(t.env, await at("23:30")), heavy, "nor does a whole bright day, until it is over");
});

// ---- round 2, 15b: the front_coverage switch (off for every mind) ----------
// A day's valence is the vote of the words the lexicon knows. With front_coverage on, a day where they are under
// FRONT_MIN_COVERAGE of what was felt does not count, and breaks a streak (daemon M4 (b)). Off, coverage is not looked at.

const covered = (offset: number, v: number, coverage: number | null | undefined): FrontDay => ({ ...day(offset, v), coverage });

test("15b: with a coverage floor, a day mostly of unknown words breaks the streak; without one it counts as before", () => {
  const days = [covered(-1, -0.3, 0.9), covered(-2, -0.5, 0.2)];
  assert.deepEqual(weatherFrontFrom(days, TODAY), { kind: "heavy", days: 2, avg_valence: -0.4 }, "off: coverage is not looked at");
  assert.equal(weatherFrontFrom(days, TODAY, FRONT_MIN_COVERAGE), null, "on: 2 in 10 known is not a day");
  assert.deepEqual(weatherFrontFrom([covered(-1, -0.3, 0.9), covered(-2, -0.5, 0.3)], TODAY, FRONT_MIN_COVERAGE),
    { kind: "heavy", days: 2, avg_valence: -0.4 }, "on: 3 in 10 is enough");
  assert.equal(weatherFrontFrom([covered(-1, -0.3, 0.9), covered(-2, -0.5, null)], TODAY, FRONT_MIN_COVERAGE), null,
    "on: a day whose coverage was not read does not count");
  assert.equal(FRONT_MIN_COVERAGE, 0.3);
  assert.equal(FRONT_MIN_COVERAGE, LEXICON_COVERAGE_FLOOR, "one floor with modulation's, so they cannot drift");
});

test("15b: through the database, the switch decides whether a day of mostly unknown feeling words counts", async () => {
  (t.env as unknown as { MIND_TIMEZONE?: string }).MIND_TIMEZONE = ZONE;
  const now = new Date();
  const today = localDay(now, ZONE);
  await heavyDay(addDays(today, -1));
  await heavyDay(addDays(today, -2));
  await feel(addDays(today, -2), "15:00", "glimmerfrost", 10);     // ten feelings in a word no lexicon knows: 3 of 13 known
  const heavy = { kind: "heavy", days: 2, avg_valence: -0.6 };
  try {
    assert.deepEqual(await readWeatherFront(t.env, now), heavy, "off for every mind: the day counts, as before");
    await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('front_coverage', 'true'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
    assert.equal(await readWeatherFront(t.env, now), null, "on: 3 known words of 13 felt do not decide the day");
    await feel(addDays(today, -2), "16:00", "grief", 3);     // 6 of 16 known
    assert.deepEqual(await readWeatherFront(t.env, now), heavy, "on: with enough of the day read, it counts again");
  } finally {
    await t.db.query(`DELETE FROM mind_settings WHERE key = 'front_coverage'`);
  }
});

test("15b: the floor is compared with the exact share, not the share rounded for showing", async () => {
  (t.env as unknown as { MIND_TIMEZONE?: string }).MIND_TIMEZONE = ZONE;
  const now = new Date();
  const today = localDay(now, ZONE);
  await heavyDay(addDays(today, -1));
  await heavyDay(addDays(today, -2));
  await feel(addDays(today, -2), "14:00", "grief", 5);           // 8 known ...
  await feel(addDays(today, -2), "15:00", "glimmerfrost", 19);   // ... of 27 felt: 0.296, shown as 0.30
  try {
    await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('front_coverage', 'true'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
    assert.equal(await readWeatherFront(t.env, now), null, "8 of 27 is under 3 in 10, though it rounds to 0.30");
    await feel(addDays(today, -2), "16:00", "grief");              // 9 of 28: 0.32
    assert.deepEqual(await readWeatherFront(t.env, now), { kind: "heavy", days: 2, avg_valence: -0.6 });
  } finally {
    await t.db.query(`DELETE FROM mind_settings WHERE key = 'front_coverage'`);
  }
});

// ---- Ghost's review of #12 (30 Nov 2026): the days the floor left out are said -----------------------------------
// With front_coverage on, a day under the floor breaks a streak quietly, and "no front" could not be told from "days
// not counted". The days it left out are kept beside the front, and the landing, weather_notice and the dashboard say them.

test("left out: with the floor, the recent days with a reading under it, newest first; without it, none", () => {
  const days = [
    covered(0, -0.6, 0.1),       // today: never read for a front
    covered(-1, -0.3, 0.9),      // counted
    covered(-2, -0.5, 0.2),      // left out
    { ...covered(-3, -0.5, 0.1), n: 2 },   // too few known words for a front anyway: not left out by the floor
    covered(-4, 0.5, null),      // coverage not read: left out
    covered(-11, -0.5, 0.1),     // beyond the ten days a front reads
  ];
  assert.deepEqual(frontDaysLeftOut(days, TODAY), [], "off: no day is left out for its coverage");
  assert.deepEqual(frontDaysLeftOut(days, TODAY, FRONT_MIN_COVERAGE), [addDays(TODAY, -2), addDays(TODAY, -4)]);
  assert.deepEqual(frontDaysLeftOut([covered(-1, -0.3, 0.3)], TODAY, FRONT_MIN_COVERAGE), [], "3 in 10 is counted, not left out");
});

test("left out: read through the database beside the front, only with the switch on", async () => {
  (t.env as unknown as { MIND_TIMEZONE?: string }).MIND_TIMEZONE = ZONE;
  const now = new Date();
  const today = localDay(now, ZONE);
  await heavyDay(addDays(today, -1));
  await heavyDay(addDays(today, -2));
  await feel(addDays(today, -2), "15:00", "glimmerfrost", 10);     // 3 of 13 known
  try {
    assert.deepEqual(await readFrontReading(t.env, now), { front: { kind: "heavy", days: 2, avg_valence: -0.6 }, leftOut: [] });
    await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('front_coverage', 'true'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
    assert.deepEqual(await readFrontReading(t.env, now), { front: null, leftOut: [addDays(today, -2)] });
  } finally {
    await t.db.query(`DELETE FROM mind_settings WHERE key = 'front_coverage'`);
  }
});

test("left out: the landing and weather_notice say the days; with none, they say nothing new", async () => {
  delete (t.env as unknown as { MIND_TIMEZONE?: string }).MIND_TIMEZONE;
  const state = (leftOut: string[]) => JSON.stringify({
    mood: { dominant: "settled", valence: 0.4, arousal: 0.3, texture: "calm-warm", confidence: "high" },
    living_surface: { weather_front: null, weather_front_left_out: leftOut },
  });
  await t.db.query(`INSERT INTO subconscious (state_type, data, updated_at) VALUES ('daemon', $1, NOW())`, [state(["2026-11-28", "2026-11-27"])]);
  assert.ok((await handleMindOrient(t.env)).includes(ORIENT_FRONT_LEFT_OUT(2)));
  assert.equal(ORIENT_FRONT_LEFT_OUT(2), "Weather front: 2 recent days not counted, too few of their feeling words could be read (shape {action: \"word_add\"} teaches one).\n");
  assert.ok((await handleWeatherTrend(t.env, { days: 7 })).includes(WEATHER_FRONT_LEFT_OUT(["2026-11-28", "2026-11-27"])));
  assert.match(WEATHER_FRONT_LEFT_OUT(["2026-11-28"]), /\*\*Not counted toward a front:\*\* 2026-11-28 \(too few of its feeling words/);

  await t.db.query(`UPDATE subconscious SET data = $1`, [state([])]);
  assert.ok(!(await handleMindOrient(t.env)).includes("not counted"));
  assert.ok(!(await handleWeatherTrend(t.env, { days: 7 })).includes("Not counted toward a front"));
});
