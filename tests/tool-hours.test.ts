/**
 * tool_hours (migration 0025) and the tool_log trim (audit 27 Nov 2026, forgetting finding 10, tool_log finding 5).
 *
 * Dormancy and the lived-day clock now read tool_hours, one row per UTC hour of tool use, so tool_log can be trimmed.
 * What must hold: the clocks read from the hours are the clocks read from every row (in any zone, with any `now`), and
 * they stay the same when tool_log is trimmed, so no memory fades sooner or later for it.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { cutoffSql, DORMANT_AFTER_DAYS, readDormancy } from "../src/daemon/dormancy";
import { readLivedClock, readLivedDays } from "../src/daemon/lived-days";
import { runRetention, TOOL_LOG_KEEP_DAYS } from "../src/daemon/retention";
import type { Env } from "../src/types";
import { startTestDb, type TestDb } from "./helpers/test-db";

const DAY = 86_400_000;
let t: TestDb;
const real = { log: console.log, error: console.error };
const zoned = (tz: string): Env => ({ ...t.env, MIND_TIMEZONE: tz }) as Env;

before(async () => { t = await startTestDb(); });
after(async () => { await t.stop(); });
beforeEach(async () => {
  console.log = () => {};
  console.error = () => {};
  await t.db.exec(`TRUNCATE tool_log RESTART IDENTITY;
    DELETE FROM mind_settings WHERE key IN ('dormancy', 'lived_days', 'tool_log_trim');`);
});
afterEach(() => { console.log = real.log; console.error = real.error; });

const setting = (key: string, on: boolean) => t.db.query(
  `INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key, JSON.stringify(on)]);
const call = (at: Date | string) => t.db.query(`INSERT INTO tool_log (tool, ok, duration_ms, at) VALUES ('mind_search', true, 3, $1)`, [at instanceof Date ? at.toISOString() : at]);
const hours = async () => (await t.db.query<{ hour: string; first_at: string; last_at: string; calls: number }>(
  `SELECT to_char(hour AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') AS hour, to_char(first_at AT TIME ZONE 'UTC', 'HH24:MI:SS') AS first_at,
          to_char(last_at AT TIME ZONE 'UTC', 'HH24:MI:SS') AS last_at, calls FROM tool_hours ORDER BY hour`)).rows;

/** The skip scan as it read tool_log before 0025: the reference the hours must agree with. */
const OLD_LIVED_DAYS_SQL = `
    WITH RECURSIVE days(d, n) AS (
      (SELECT (t.at AT TIME ZONE $2::text)::date, 1 FROM tool_log t WHERE t.at <= $1::timestamptz ORDER BY t.at DESC LIMIT 1)
      UNION ALL
      SELECT (SELECT (p.at AT TIME ZONE $2::text)::date FROM tool_log p
               WHERE p.at < (days.d::timestamp AT TIME ZONE $2::text) ORDER BY p.at DESC LIMIT 1),
             days.n + 1
      FROM days WHERE days.d IS NOT NULL AND days.n < $3::int
    )
    SELECT to_char(d, 'YYYY-MM-DD') AS day FROM days WHERE d IS NOT NULL ORDER BY d DESC`;
/** Dormancy's reads as they were before 0025. */
const OLD_LAST = `SELECT MAX(at) AS last FROM tool_log WHERE at <= $1`;
const OLD_GAPS = `SELECT prev, at FROM (SELECT at, LAG(at) OVER (ORDER BY at) AS prev FROM tool_log WHERE at <= $1) g
  WHERE prev IS NOT NULL AND at - prev >= INTERVAL '${DORMANT_AFTER_DAYS} days' ORDER BY at`;

/** A seeded spread of calls over 400 days: busy days, quiet weeks, calls near every kind of local midnight. */
async function seed(now: Date): Promise<void> {
  let x = 7;
  const rand = () => { x = (x * 1103515245 + 12345) % 2147483648; return x / 2147483648; };
  const ats: string[] = [];
  for (let d = 400; d >= 0; d--) {
    if (d % 50 >= 37) continue; // a 13-day quiet every 50 days
    if (rand() < 0.3) continue; // and single days off
    const n = 1 + Math.floor(rand() * 6);
    for (let i = 0; i < n; i++) ats.push(new Date(now.getTime() - d * DAY - Math.floor(rand() * DAY)).toISOString());
  }
  // Inside the quiet 39 to 46 days back, one minute either side of a local midnight of each zone, one zone a day: in a
  // zone off the hour both calls fall in one UTC hour, which is then the only trace of the day after.
  for (const [i, tz] of ZONES.entries()) {
    const { rows: [m] } = await t.db.query<{ at: Date }>(`SELECT ((now() AT TIME ZONE $1)::date - $2::int)::timestamp AT TIME ZONE $1 AS at`, [tz, 39 + i]);
    const midnight = new Date(m.at).getTime();
    ats.push(new Date(midnight - 60_000).toISOString(), new Date(midnight + 60_000).toISOString());
  }
  await t.db.query(`INSERT INTO tool_log (tool, ok, duration_ms, at) SELECT 'mind_search', true, 3, unnest($1::timestamptz[])`, [ats]);
}

const ZONES = ["UTC", "Pacific/Auckland", "Asia/Kathmandu", "Australia/Lord_Howe", "America/St_Johns", "Asia/Kolkata", "America/Los_Angeles"];

async function oldClockFacts(now: Date, tz: string) {
  const days = (await t.db.query<{ day: string }>(OLD_LIVED_DAYS_SQL, [now.toISOString(), tz, 730])).rows.map((r) => r.day);
  const last = (await t.db.query<{ last: Date | null }>(OLD_LAST, [now.toISOString()])).rows[0].last;
  const gaps = (await t.db.query<{ prev: Date; at: Date }>(OLD_GAPS, [now.toISOString()])).rows.map((g) => [new Date(g.prev).toISOString(), new Date(g.at).toISOString()]);
  return { days, last: last ? new Date(last).toISOString() : null, gaps };
}

async function newClockFacts(now: Date, tz: string) {
  const days = (await readLivedDays(zoned(tz), now, tz)).map((r) => r.day);
  const d = await readDormancy(zoned(tz), now, { strict: true });
  // Each span is a quiet's last call + 7 days to its next call; while dormant the last one runs to now and is no gap.
  const gaps = (d.dormant ? d.spans.slice(0, -1) : d.spans).map((s) => [new Date(s.from.getTime() - DORMANT_AFTER_DAYS * DAY).toISOString(), s.to.toISOString()]);
  return { days, last: d.lastToolUse ? d.lastToolUse.toISOString() : null, gaps };
}

test("the triggers keep tool_hours: an insert widens its hour, an update or delete refits it, a truncate empties it", async () => {
  await call("2026-11-01T10:20:00Z");
  await call("2026-11-01T10:05:00Z");
  await call("2026-11-01T10:59:59Z");
  await call("2026-11-01T11:00:00Z");
  assert.deepEqual(await hours(), [
    { hour: "2026-11-01 10:00", first_at: "10:05:00", last_at: "10:59:59", calls: 3 },
    { hour: "2026-11-01 11:00", first_at: "11:00:00", last_at: "11:00:00", calls: 1 },
  ]);
  await t.db.query(`UPDATE tool_log SET at = '2026-11-01T12:30:00Z' WHERE at = '2026-11-01T10:59:59Z'`);
  await t.db.query(`DELETE FROM tool_log WHERE at = '2026-11-01T11:00:00Z'`);
  assert.deepEqual(await hours(), [
    { hour: "2026-11-01 10:00", first_at: "10:05:00", last_at: "10:20:00", calls: 2 },
    { hour: "2026-11-01 12:00", first_at: "12:30:00", last_at: "12:30:00", calls: 1 },
  ]);
  await t.db.exec(`TRUNCATE tool_log`);
  assert.deepEqual(await hours(), []);
});

test("the trim's own delete leaves the hours as they were; any other delete does not", async () => {
  await call("2026-11-01T10:05:00Z");
  await call("2026-11-01T10:20:00Z");
  await t.db.exec(`BEGIN; SELECT set_config('teiresias.tool_log_trim', 'on', true); DELETE FROM tool_log; COMMIT;`);
  assert.deepEqual(await hours(), [{ hour: "2026-11-01 10:00", first_at: "10:05:00", last_at: "10:20:00", calls: 2 }]);
  // The flag was the transaction's own: the next delete refits again.
  await call("2026-11-02T08:00:00Z");
  await t.db.query(`DELETE FROM tool_log`);
  assert.deepEqual((await hours()).map((h) => h.hour), ["2026-11-01 10:00"]);
});

test("the clocks read from the hours are the clocks read from every row, in any zone, at any instant", { timeout: 120_000 }, async () => {
  const now = new Date();
  await seed(now);
  // A `now` on the hour, one inside a busy hour (calls after it in the same hour), and now itself.
  const inside = (await t.db.query<{ at: Date }>(`SELECT at FROM tool_log ORDER BY at DESC OFFSET 40 LIMIT 1`)).rows[0].at;
  const instants = [now, new Date(new Date(inside).getTime() + 1), new Date(Math.floor((now.getTime() - 100 * DAY) / 3_600_000) * 3_600_000)];
  await t.db.query(`INSERT INTO tool_log (tool, ok, duration_ms, at) VALUES ('x', true, 1, $1), ('x', true, 1, $2)`,
    [new Date(new Date(inside).getTime() + 1000).toISOString(), new Date(new Date(inside).getTime() + 2000).toISOString()]);
  for (const tz of ZONES) {
    for (const at of instants) {
      const before = await oldClockFacts(at, tz);
      assert.ok(before.days.length > 100, `${tz}: ${before.days.length} days`);
      assert.deepEqual(await newClockFacts(at, tz), before, `${tz} at ${at.toISOString()}`);
    }
  }
});

test("tool_log_trim: rows older than 90 days go, and no clock, cutoff or age moves", { timeout: 120_000 }, async () => {
  const now = new Date();
  await seed(now);
  await setting("dormancy", true);
  await setting("lived_days", true);
  const total = Number((await t.db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM tool_log`)).rows[0].n);
  const old = Number((await t.db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM tool_log WHERE at < NOW() - interval '91 days'`)).rows[0].n);
  assert.ok(old > 100, String(old));

  // Off (the default): nothing goes.
  assert.equal((await runRetention(t.env)).tool_log_trimmed, 0);

  const facts = async () => {
    const hoursNow = await hours();
    const out: unknown[] = [hoursNow];
    for (const tz of ZONES) {
      const lived = await readLivedClock(zoned(tz), now, { strict: true });
      const dorm = await readDormancy(zoned(tz), now, { strict: true });
      out.push(tz, lived, dorm, [30, 60, 365].map((d) => [cutoffSql(lived!, d, "W"), cutoffSql(dorm, d, "W")]));
    }
    return JSON.stringify(out);
  };
  const before = await facts();

  await setting("tool_log_trim", true);
  const trimmed = (await runRetention(t.env)).tool_log_trimmed;
  assert.ok(trimmed >= old, `${trimmed} of ${old}`);
  const left = await t.db.query<{ n: number; oldest: Date }>(`SELECT COUNT(*)::int AS n, MIN(at) AS oldest FROM tool_log`);
  assert.equal(Number(left.rows[0].n), total - trimmed);
  assert.ok(new Date(left.rows[0].oldest).getTime() >= now.getTime() - (TOOL_LOG_KEEP_DAYS * DAY + 3_600_000), "90 days kept");
  assert.equal(await facts(), before, "the hours, both clocks and every cutoff are what they were");
  assert.equal((await runRetention(t.env)).tool_log_trimmed, 0, "a second night has nothing to trim");
});

test("the trim leaves a row whose hour tool_hours lacks", async () => {
  await call(new Date(Date.now() - 200 * DAY));
  await t.db.exec(`DELETE FROM tool_hours`);
  await setting("tool_log_trim", true);
  assert.equal((await runRetention(t.env)).tool_log_trimmed, 0);
  assert.equal((await t.db.query(`SELECT 1 FROM tool_log`)).rows.length, 1);
});

test("0025 run again keeps the widest hours, and its down file refuses once tool_log was trimmed", async () => {
  const up = readFileSync(join(__dirname, "..", "migrations", "postgres", "0025_tool_hours.sql"), "utf8");
  const down = readFileSync(join(__dirname, "..", "migrations", "postgres", "down", "0025.down.sql"), "utf8");
  await call("2026-11-01T10:05:00Z");
  await call("2026-11-01T10:20:00Z");
  await t.db.exec(`DELETE FROM tool_hours`);
  await t.db.exec(up);
  const filled = await hours();
  assert.deepEqual(filled, [{ hour: "2026-11-01 10:00", first_at: "10:05:00", last_at: "10:20:00", calls: 2 }], "backfilled");
  await t.db.exec(`BEGIN; SELECT set_config('teiresias.tool_log_trim', 'on', true); DELETE FROM tool_log WHERE at = '2026-11-01T10:05:00Z'; COMMIT;`);
  await t.db.exec(up);
  assert.deepEqual(await hours(), filled, "run again after a trim, nothing narrows");
  await t.db.exec(`BEGIN; SELECT set_config('teiresias.tool_log_trim', 'on', true); DELETE FROM tool_log; COMMIT;`);
  await assert.rejects(t.db.exec(down), /tool_log no longer has/);
  assert.equal((await t.db.query(`SELECT to_regclass('tool_hours') AS r`)).rows.length, 1);
});
