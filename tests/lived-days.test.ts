/**
 * The lived-day clock (switch lived_days; src/daemon/lived-days.ts; docs/forgetting.md "Lived days"). The idea is
 * mnemos's (Apache-2.0), re-implemented on the house's ActiveClock.
 *
 * Off, the forgetting clocks are exactly what they were (dormancy's). On, a memory ages by the days its mind did
 * anything, in the mind's own time zone: a mind away three weeks does not lose a memory that has ten lived days on it.
 */

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { activeAgeDaysSql, activeCutoff, cutoffSql, readDormancy, type ActiveClock } from "../src/daemon/dormancy";
import { LIVED_DAYS_SQL, LIVED_LOOKBACK_DAYS, pausedBetweenLivedDays, readLivedClock, readLivedDays } from "../src/daemon/lived-days";
import { runDeepArchivePass } from "../src/daemon/archive";
import { readTickClock, type PassRecord } from "../src/daemon/index";
import { recalcNoveltyScores } from "../src/daemon/novelty";
import { NOVELTY_AGE_DECAY_RATE } from "../src/shared/constants";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import type { Env } from "../src/types";
import { dbOf } from "../src/db";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { failWhen } from "./helpers/spy-db";

const DAY = 86_400_000;
let t: TestDb;
let restoreEmbedder: () => void;
const real = { log: console.log, error: console.error };

/** A mind whose days are UTC days, so the fixtures do not depend on the zone the suite runs in. */
const utc = (): Env => ({ ...t.env, MIND_TIMEZONE: "UTC" }) as Env;

before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
  restoreEmbedder = setEmbedderForTests(async () => new Array(768).fill(0.01));
});
after(async () => {
  restoreEmbedder();
  await t.stop();
});
beforeEach(async () => {
  console.log = () => {};
  await t.db.exec(`
    TRUNCATE tool_log, observations, entities, landings RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key IN ('dormancy', 'lived_days', 'forgetting');
  `);
});
afterEach(() => {
  console.log = real.log;
  console.error = real.error;
});

const setting = (key: string, on: boolean) => t.db.query(
  `INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key, JSON.stringify(on)]);

/** UTC midnight, `n` days before today's. */
const midnight = (n: number): Date => {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - n));
};
const noon = (n: number): Date => new Date(midnight(n).getTime() + 12 * 3_600_000);
async function toolUse(...when: Date[]) {
  for (const w of when) await t.db.query(`INSERT INTO tool_log (tool, ok, duration_ms, at) VALUES ('mind_search', true, 3, $1)`, [w.toISOString()]);
}
async function entity(name: string): Promise<number> {
  return (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, 'concept') RETURNING id`, [name])).rows[0].id;
}
const archived = async () => (await t.db.query<{ id: number }>(`SELECT id FROM observations WHERE archived_at IS NOT NULL ORDER BY id`)).rows.map((r) => r.id);

// ---------------------------------------------------------------------------
// What a lived day is
// ---------------------------------------------------------------------------

test("a lived day is a local day with a tool call in tool_log; the zone decides which day", async () => {
  // 03:00 UTC on 2 March is still the evening of 1 March in Los Angeles, and already the 2nd in Auckland and UTC.
  await toolUse(new Date("2026-03-02T03:00:00Z"));
  const now = new Date("2026-03-10T12:00:00Z");
  const days = async (tz: string) => (await readLivedDays(t.env, now, tz)).map((d) => d.day);
  assert.deepEqual(await days("UTC"), ["2026-03-02"]);
  assert.deepEqual(await days("America/Los_Angeles"), ["2026-03-01"]);
  assert.deepEqual(await days("Pacific/Auckland"), ["2026-03-02"]);
  // The day is the zone's whole day: 25 hours when the clocks go back (New York, 1 Nov 2026), 24 otherwise.
  await toolUse(new Date("2026-11-01T12:00:00Z"));
  const ny = (await readLivedDays(t.env, new Date("2026-11-03T00:00:00Z"), "America/New_York"))[0];
  assert.equal(ny.day, "2026-11-01");
  assert.equal((new Date(ny.day_end).getTime() - new Date(ny.day_start).getTime()) / 3_600_000, 25);
  // Rows after `now` are not seen.
  assert.deepEqual(await days("UTC"), ["2026-03-02"]);
});

test("the day the clocks go back in London (last Sunday of October) is one lived day of 25 hours, and the spans around it follow it", async () => {
  // 2026-10-25: BST ends at 01:00 UTC, so the London day runs 2026-10-24T23:00Z to 2026-10-26T00:00Z.
  await toolUse(new Date("2026-10-23T12:00:00Z"), new Date("2026-10-25T08:00:00Z"), new Date("2026-10-28T12:00:00Z"));
  const now = new Date("2026-10-30T12:00:00Z");
  const days = await readLivedDays(t.env, now, "Europe/London");
  assert.deepEqual(days.map((d) => d.day), ["2026-10-28", "2026-10-25", "2026-10-23"]);
  const sunday = days[1];
  assert.equal(new Date(sunday.day_start).toISOString(), "2026-10-24T23:00:00.000Z");
  assert.equal(new Date(sunday.day_end).toISOString(), "2026-10-26T00:00:00.000Z");
  assert.equal((new Date(sunday.day_end).getTime() - new Date(sunday.day_start).getTime()) / 3_600_000, 25);
  // The quiet between the Sunday and the Wednesday starts when the Sunday ends, not an hour either side of it.
  const spans = pausedBetweenLivedDays(days, now).map((s) => [s.from.toISOString(), s.to.toISOString()]);
  assert.deepEqual(spans, [
    ["2026-10-29T00:00:00.000Z", "2026-10-30T12:00:00.000Z"],
    ["2026-10-26T00:00:00.000Z", "2026-10-28T00:00:00.000Z"],
    ["2026-10-23T23:00:00.000Z", "2026-10-24T23:00:00.000Z"],
  ]);
  // And a row at 00:30 UTC on the 25th (01:30 BST, the first pass of that hour) is still the Sunday.
  await toolUse(new Date("2026-10-25T00:30:00Z"));
  assert.deepEqual((await readLivedDays(t.env, now, "Europe/London")).map((d) => d.day), ["2026-10-28", "2026-10-25", "2026-10-23"]);
});

test("the paused spans are every quiet stretch between lived days and the one since the last", async () => {
  const base = new Date("2026-06-01T09:00:00Z");
  await toolUse(base, new Date(base.getTime() + 1 * DAY), new Date(base.getTime() + 2 * DAY), new Date(base.getTime() + 6 * DAY), new Date(base.getTime() + 8 * DAY));
  const now = new Date(base.getTime() + 12 * DAY);
  const days = await readLivedDays(t.env, now, "UTC");
  assert.deepEqual(days.map((d) => d.day), ["2026-06-09", "2026-06-07", "2026-06-03", "2026-06-02", "2026-06-01"]);
  const spans = pausedBetweenLivedDays(days, now).map((s) => [s.from.toISOString().slice(0, 10), s.to.toISOString().slice(0, 10)]);
  assert.deepEqual(spans, [["2026-06-10", "2026-06-13"], ["2026-06-08", "2026-06-09"], ["2026-06-04", "2026-06-07"]]);
  assert.deepEqual(pausedBetweenLivedDays([], now), []);
});

test("a mind with no tool use on record is aged as today: no spans", async () => {
  await setting("lived_days", true);
  const clock = await readLivedClock(utc(), new Date());
  assert.deepEqual([clock?.spans, clock?.livedDays, clock?.lastLived], [[], 0, null]);
});

// ---------------------------------------------------------------------------
// Off is today's clock exactly; on takes its place
// ---------------------------------------------------------------------------

test("off: the tick's clock is dormancy's, no pass is added, and the ages are the ones it always gave", async () => {
  const now = new Date();
  await toolUse(new Date(now.getTime() - 40 * DAY), new Date(now.getTime() - 12 * DAY));
  const passes: PassRecord[] = [];
  const tick = await readTickClock(t.env, now, passes);
  assert.deepEqual(passes.map((p) => [p.pass, p.ok]), [["Dormancy", true]], "no Lived days pass is recorded");
  const dormancy = await readDormancy(t.env, now);
  assert.deepEqual(tick.clock?.spans, dormancy.spans);
  assert.equal(tick.clock?.indexed, undefined);
  const wall = "NOW() - INTERVAL '30 days'";
  assert.equal(cutoffSql(tick.clock, 30, wall), cutoffSql(dormancy, 30, wall));
  assert.equal(activeAgeDaysSql(tick.clock, "added_at", "WALL"), activeAgeDaysSql(dormancy, "added_at", "WALL"));
  // And with dormancy off too, there is no clock at all: the calendar.
  await setting("dormancy", false);
  assert.equal((await readTickClock(t.env, now)).clock, undefined);
});

test("on: the tick reads the lived-day clock in dormancy's place, as a pass of its own", async () => {
  await setting("lived_days", true);
  const now = new Date();
  await toolUse(noon(5), noon(4));
  const passes: PassRecord[] = [];
  const tick = await readTickClock(utc(), now, passes);
  assert.deepEqual(passes.map((p) => [p.pass, p.ok]), [["Dormancy", true], ["Lived days", true]]);
  assert.equal(tick.holdForgetting, false);
  assert.equal(tick.clock?.indexed, true);
  // Dormancy's own facts stay for what reads them (the dream gate, the away line).
  assert.equal(tick.clock?.dormant, false);
  assert.equal(tick.dormancy?.enabled, true);
  // Paused from the end of the last lived day to now.
  assert.equal(tick.clock?.spans.length, 1);
  assert.equal(tick.clock?.spans[0].from.getTime(), midnight(3).getTime());
});

test("on: a lived-day read that fails holds the forgetting and says so, rather than aging on the calendar", async () => {
  await setting("lived_days", true);
  await toolUse(noon(5));
  // The skip scan is the one statement that says RECURSIVE; it fails as a dropped connection would.
  const broken = {
    ...utc(),
    DB_OVERRIDE: failWhen(dbOf(utc()), /WITH RECURSIVE/, () => Object.assign(new Error("Connection terminated unexpectedly"), { code: "57P01" }), { later: true }),
  } as unknown as Env;
  console.error = () => {};
  const passes: PassRecord[] = [];
  const tick = await readTickClock(broken, new Date(), passes);
  assert.deepEqual([tick.clock, tick.holdForgetting], [undefined, true]);
  assert.deepEqual(passes.map((p) => [p.pass, p.ok]), [["Dormancy", true], ["Lived days", false]]);
});

// ---------------------------------------------------------------------------
// The point of it: a mind away for weeks does not lose memories to days it never lived
// ---------------------------------------------------------------------------

/** A light memory 30 days and a couple of hours old, written on the first of ten lived days; the mind then went away. */
async function awayThreeWeeks(): Promise<number> {
  const e = await entity("tide tables");
  const added = new Date(Date.now() - 30 * DAY - 2 * 3_600_000);
  const first = new Date(Date.UTC(added.getUTCFullYear(), added.getUTCMonth(), added.getUTCDate()));
  const rows = [];
  for (let i = 0; i < 10; i++) rows.push(new Date(first.getTime() + i * DAY + 12 * 3_600_000));
  await toolUse(...rows);
  const { rows: [{ id }] } = await t.db.query<{ id: number }>(
    `INSERT INTO observations (entity_id, content, weight, added_at) VALUES ($1, 'ten lived days, then away', 'light', $2) RETURNING id`, [e, added.toISOString()]);
  return id;
}

test("calendar: a mind away three weeks loses a thirty-day-old memory; lived days: it keeps it", async () => {
  await setting("dormancy", false); // so the contrast is the calendar's, not dormancy's
  const id = await awayThreeWeeks();
  const now = new Date();

  // Off: the calendar. 30 days and 2 hours old, untouched: it goes to the deep.
  assert.equal(await runDeepArchivePass(utc(), (await readTickClock(utc(), now)).clock, { now }), 1);
  assert.deepEqual(await archived(), [id]);

  // On: the same memory has ten lived days on it.
  await t.db.query(`UPDATE observations SET archived_at = NULL`);
  await setting("lived_days", true);
  const tick = await readTickClock(utc(), now);
  assert.equal(await runDeepArchivePass(utc(), tick.clock, { now }), 0);
  assert.deepEqual(await archived(), []);
  // Its lived age is ten days (and the hours of today so far), not thirty.
  const lived = activeCutoff(tick.clock!, 30).getTime();
  assert.ok(lived < new Date(Date.now() - 49 * DAY).getTime(), "thirty lived days reach back past seven weeks");
});

test("lived days also work with dormancy on (the default): the stricter clock decides", async () => {
  const id = await awayThreeWeeks();
  const now = new Date();
  await setting("lived_days", true);
  assert.equal(await runDeepArchivePass(utc(), (await readTickClock(utc(), now)).clock, { now }), 0);
  assert.deepEqual(await archived(), []);
  assert.notEqual(id, 0);
});

test("a mind that lives the days does fade: thirty-one lived days and the memory goes", async () => {
  const e = await entity("tide tables");
  const rows = [];
  for (let i = 0; i < 32; i++) rows.push(noon(i));
  await toolUse(...rows);
  const { rows: [{ id }] } = await t.db.query<{ id: number }>(
    `INSERT INTO observations (entity_id, content, weight, added_at) VALUES ($1, 'lived every day', 'light', $2) RETURNING id`, [e, new Date(midnight(31).getTime() + 3_600_000).toISOString()]);
  await setting("lived_days", true);
  const now = new Date();
  assert.equal(await runDeepArchivePass(utc(), (await readTickClock(utc(), now)).clock, { now }), 1);
  assert.deepEqual(await archived(), [id]);
});

test("fade_question with lived_days: the grace period counts lived days, so a mind that was away is not moved on silence", async () => {
  // The memory is 60 days old; the mind lived the days 60..30 ago (31 lived days: a candidate), was away, then lived 9, 8 and 7 days ago.
  const e = await entity("rowan");
  const days = [];
  for (let i = 30; i <= 60; i++) days.push(noon(i));
  days.push(noon(9), noon(8), noon(7));
  await toolUse(...days);
  const { rows: [{ id }] } = await t.db.query<{ id: number }>(
    `INSERT INTO observations (entity_id, content, weight, added_at) VALUES ($1, 'the rowan by the gate', 'light', $2) RETURNING id`, [e, new Date(midnight(60).getTime() + 3_600_000).toISOString()]);
  await setting("fade_question", true);
  await setting("lessons", true);
  const asksOf = async () => (await t.db.query<{ outcome: string | null }>(`SELECT outcome FROM fade_asks WHERE observation_id = $1`, [id])).rows;
  try {
    // Tonight the pass asks. It was asked ten calendar days ago, three of them lived (the grace period is seven days).
    await setting("lived_days", true);
    const now = new Date();
    assert.equal(await runDeepArchivePass(utc(), (await readTickClock(utc(), now)).clock, { now }), 0);
    assert.equal((await asksOf()).length, 1, "asked, not moved");
    await t.db.query(`UPDATE fade_asks SET asked_at = $1 WHERE observation_id = $2`, [new Date(now.getTime() - 10 * DAY).toISOString(), id]);

    // Lived days: three lived days since the asking, inside seven. Silence has not yet run out.
    assert.equal(await runDeepArchivePass(utc(), (await readTickClock(utc(), now)).clock, { now }), 0);
    assert.deepEqual(await archived(), [], "three lived days are inside the grace period");
    assert.equal((await asksOf())[0].outcome, null, "the question is still open");

    // The same asking on the calendar (lived_days off, dormancy off): ten days, past the seven. It moves.
    await setting("lived_days", false);
    await setting("dormancy", false);
    assert.equal(await runDeepArchivePass(utc(), (await readTickClock(utc(), now)).clock, { now }), 1);
    assert.deepEqual(await archived(), [id]);
  } finally {
    await t.db.exec(`DELETE FROM mind_settings WHERE key IN ('fade_question', 'lessons')`);
  }
});

test("the rules around it do not move: the per-night cap, heavy, and the house cap hold on the lived clock", async () => {
  await setting("dormancy", false);
  const e = await entity("a shelf");
  // Eligible on the lived clock: lived every day for 45 days.
  await toolUse(...Array.from({ length: 46 }, (_, i) => noon(i)));
  const added = new Date(midnight(44).getTime() + 3_600_000).toISOString();
  for (let i = 0; i < 3; i++) await t.db.query(`INSERT INTO observations (entity_id, content, weight, added_at) VALUES ($1, $2, 'light', $3)`, [e, `light ${i}`, added]);
  await t.db.query(`INSERT INTO observations (entity_id, content, weight, added_at) VALUES ($1, 'heavy', 'heavy', $2)`, [e, added]);
  await setting("lived_days", true);
  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('forgetting', '{"per_night":2}'::jsonb)`);
  const now = new Date();
  const clock = (await readTickClock(utc(), now)).clock;
  assert.equal(await runDeepArchivePass(utc(), clock, { now }), 2, "the mind's own per_night caps the night");
  const rows = (await t.db.query<{ weight: string }>(`SELECT weight FROM observations WHERE archived_at IS NOT NULL`)).rows;
  assert.deepEqual(rows.map((r) => r.weight), ["light", "light"], "heavy is never taken");
});

// ---------------------------------------------------------------------------
// The age the novelty pass reads
// ---------------------------------------------------------------------------

test("the never-surfaced novelty penalty counts lived days", async () => {
  const e = await entity("a word");
  // Never surfaced, heavy, 20 days old; the mind lived only the first 12 of those days (20 back to 9 back).
  const added = new Date(midnight(20).getTime() + 3_600_000);
  await toolUse(...Array.from({ length: 12 }, (_, i) => noon(20 - i)));
  const { rows: [{ id }] } = await t.db.query<{ id: number }>(
    `INSERT INTO observations (entity_id, content, weight, added_at) VALUES ($1, 'twelve lived days', 'heavy', $2) RETURNING id`, [e, added.toISOString()]);
  const score = async () => Number((await t.db.query<{ n: number }>(`SELECT novelty_score AS n FROM observations WHERE id = $1`, [id])).rows[0].n);
  await setting("dormancy", false);
  await recalcNoveltyScores(utc(), undefined);
  const calendar = await score();
  await setting("lived_days", true);
  const clock = (await readTickClock(utc(), new Date())).clock;
  await recalcNoveltyScores(utc(), clock);
  const lived = await score();
  assert.ok(lived > calendar, `lived ${lived} is kept higher than calendar ${calendar}`);
  // 11.96 lived days (the 23 hours left of the first day, then eleven more), not 19.9; the penalty starts after seven.
  assert.ok(Math.abs(lived - (1 - 11.96 * NOVELTY_AGE_DECAY_RATE)) < 0.01, String(lived));
  assert.ok(Math.abs(calendar - (1 - 19.96 * NOVELTY_AGE_DECAY_RATE)) < 0.01, String(calendar));
});

test("the indexed age is the same number as the sum of the spans, for any row", async () => {
  const now = new Date("2026-10-01T12:00:00Z");
  const at = (d: number) => new Date(now.getTime() - d * DAY);
  const spans = [
    { from: at(55), to: at(50) }, { from: at(41.5), to: at(40) }, { from: at(33), to: at(12.25) },
    { from: at(9), to: at(8) }, { from: at(3), to: now },
  ];
  const plain: ActiveClock = { now, spans };
  const indexed: ActiveClock = { now, spans, indexed: true };
  await t.db.exec(`CREATE TEMP TABLE aged (id int, added_at timestamptz)`);
  for (let d = 0; d <= 70; d += 0.7) await t.db.query(`INSERT INTO aged VALUES ($1, $2)`, [Math.round(d * 10), at(d).toISOString()]);
  // NOW() is the database's, so compare the two forms on the same row at the same instant.
  const wall = "EXTRACT(EPOCH FROM (NOW() - added_at)) / 86400.0";
  const rows = (await t.db.query<{ a: number; b: number }>(
    `SELECT ${activeAgeDaysSql(plain, "added_at", wall)}::float8 AS a, ${activeAgeDaysSql(indexed, "added_at", wall)}::float8 AS b FROM aged`)).rows;
  assert.ok(rows.length > 90);
  for (const r of rows) assert.ok(Math.abs(Number(r.a) - Number(r.b)) < 1e-6, `${r.a} vs ${r.b}`);
  await t.db.exec(`DROP TABLE aged`);
});

// ---------------------------------------------------------------------------
// Cost on a large mind
// ---------------------------------------------------------------------------

test("a large mind: the lived days are found by index probes of tool_hours, one per day, never a scan", async () => {
  // 100,000 tool calls over 400 days, with gaps.
  await t.db.exec(`
    INSERT INTO tool_log (tool, ok, duration_ms, at)
    SELECT 'mind_search', true, 3,
           (date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') - (g % 400) * interval '1 day' + (g % 80000) * interval '1 second'
      FROM generate_series(1, 100000) g WHERE (g % 400) % 7 <> 3 AND (g % 400) > 0;
    ANALYZE tool_log; ANALYZE tool_hours;
  `);
  const total = Number((await t.db.query<{ n: number }>(`SELECT count(*) AS n FROM tool_log`)).rows[0].n);
  assert.ok(total > 80_000, String(total));

  const plan = (await t.db.query<{ "QUERY PLAN": string }>(`EXPLAIN ${LIVED_DAYS_SQL.replace(/\$1/g, "now()").replace(/\$2/g, "'UTC'").replace(/\$3/g, "730")}`))
    .rows.map((r) => r["QUERY PLAN"]).join("\n");
  assert.match(plan, /idx_tool_hours_first_at/, `the probes use the index on tool_hours.first_at:\n${plan}`);
  assert.doesNotMatch(plan, /Seq Scan on tool_(log|hours)/, `no sequential scan of tool_log or tool_hours:\n${plan}`);

  const started = Date.now();
  const days = await readLivedDays(utc(), new Date(), "UTC");
  const ms = Date.now() - started;
  // About 400 days minus every seventh: a few hundred probes, whatever the 100,000 rows.
  assert.ok(days.length > 300 && days.length <= LIVED_LOOKBACK_DAYS, String(days.length));
  assert.ok(ms < 5_000, `read in ${ms} ms`);
  const clock = await (async () => { await setting("lived_days", true); return readLivedClock(utc(), new Date()); })();
  assert.ok(clock && clock.spans.length > 40, `${clock?.spans.length} spans`);
  // The cutoff and the ages stay cheap to build: one literal each.
  assert.match(cutoffSql(clock!, 30, "WALL"), /^'20/);
  // Three arrays, each written once (the bucket is found once, in a subquery); it was 22,339 characters for 200 spans before.
  assert.ok(activeAgeDaysSql(clock!, "added_at", "WALL").length < 12 * clock!.spans.length * 60, "the age expression is three arrays, not a term per span");
});

test("a large mind: the novelty pass over 50,000 memories reads the lived age by binary search", async () => {
  await toolUse(...Array.from({ length: 200 }, (_, i) => noon(i * 2)));
  const e = await entity("a heap");
  await t.db.query(`INSERT INTO observations (entity_id, content, weight, added_at)
    SELECT $1, 'm' || g, 'light', now() - (g % 400) * interval '1 day' FROM generate_series(1, 50000) g`, [e]);
  await setting("lived_days", true);
  const clock = (await readTickClock(utc(), new Date())).clock!;
  assert.ok(clock.spans.length >= 100);
  const started = Date.now();
  await recalcNoveltyScores(utc(), clock);
  const ms = Date.now() - started;
  assert.ok(ms < 60_000, `50,000 memories aged on ${clock.spans.length} spans in ${ms} ms`);
  real.log(`lived-day novelty pass: 50,000 memories, ${clock.spans.length} spans, ${ms} ms`);
});
