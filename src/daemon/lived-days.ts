/**
 * The lived-day clock (the lived_days switch, off by default; docs/forgetting.md "Lived days").
 *
 * The idea is mnemos's (Apache-2.0): a mind that was away for two weeks comes back to memories faded by days it never
 * lived, so count only the days on which the mind did anything. Re-implemented here on the clock the house already has.
 *
 * What the house had: ActiveClock (./dormancy), a `now` and a list of paused spans that activeCutoff / cutoffSql /
 * activeAgeDaysSql step over. Dormancy fills it with every quiet of seven or more days in tool_log, starting seven days
 * after the last tool use (the first seven quiet days still count). That is the whole of it: a mind that is away for
 * six days, or that is quiet every other week, ages on the calendar.
 *
 * What this adds: with lived_days on, the same ActiveClock is filled with every day on which the mind did nothing.
 * A LIVED DAY is a calendar day, in the mind's own time zone (MIND_TIMEZONE, as everything else in the house), on
 * which tool_log holds at least one row: a tool call of the mind's own through the MCP door, which is how it writes,
 * searches and lands (a refused call counts: it was the mind acting). That is the definition dormancy already uses
 * for "tool use" (Mary's), and the only record that covers all three; a write over HTTP is not the mind's tool use, and
 * a landing is a tool call, so landings and events add no day that tool_log lacks. A day with no row is paused whole,
 * from its first instant to its last, and so is the stretch from the last lived day to now. A lived day is the whole of
 * that local day, which is 24 hours except on the day the clocks change (23 or 25), plus the hours of today so far; the
 * forgetting passes are unchanged, they are only handed a different clock.
 *
 * lived_days is the mind's own choice, whether or not dormancy is on. With it on, the fading ages count lived days even
 * with the dormancy switch off. This clock pauses every quiet day, so it pauses everything dormancy would (and the first
 * seven days of a long quiet as well) and takes dormancy's place as the forgetting clock; dormancy's other behaviours
 * (the dream gate, the away line, mind_health) go on as dormancy's own switch says.
 *
 * Cost. The lived days are read by a skip scan over tool_hours (the hours of tool_log, kept when tool_log is trimmed;
 * migration 0025), on its index on first_at: one indexed probe per lived day (never a scan of the rows), for the last LIVED_LOOKBACK_DAYS (730) lived days. Anything older than the oldest of
 * those, and anything before the first hour of tool use, ages on the calendar (no span is paused there), so the clock never
 * ages a memory less than the evidence allows and never more than the calendar does. The ages the novelty pass reads are found by a binary search over the spans
 * (activeAgeDaysSql, `indexed`), not a sum over each of them, so a mind with hundreds of gaps costs the same per row.
 *
 * Nothing about what is kept changes: the per-night caps, kept, heavy, foundational and closed rules are applied
 * by the passes exactly as before.
 */

import type { Env } from "../types";
import { dbOf } from "../db";
import { mindTimeZone } from "../shared/time";
import { readMindFlag, readMindFlagStrict } from "../shared/mind-settings";
import type { ActiveClock, PausedSpan } from "./dormancy";

/** How many lived days back the clock looks. Older days count as lived (the calendar), see above. */
export const LIVED_LOOKBACK_DAYS = 730;

export interface LivedClock extends ActiveClock {
  /** Ages by binary search over `spans` (activeAgeDaysSql). */
  indexed: true;
  tz: string;
  /** How many lived days were read (at most LIVED_LOOKBACK_DAYS). */
  livedDays: number;
  /** The oldest and newest lived day read, as 'YYYY-MM-DD' in `tz`; null with no tool_log rows. */
  firstLived: string | null;
  lastLived: string | null;
}

interface DayRow {
  day: string;
  day_start: Date | string;
  day_end: Date | string;
}

const asDate = (v: Date | string): Date => (v instanceof Date ? v : new Date(v));

/**
 * The lived days up to `now`, newest first, by the skip scan over tool_hours (one row per UTC hour of tool use, kept
 * when tool_log is trimmed; migration 0025): the local day of the last tool use, then the local day of the newest call
 * before that day began, and so on. Each step is one backward probe of the index on tool_hours.first_at.
 */
export async function readLivedDays(env: Env, now: Date, tz: string, limit: number = LIVED_LOOKBACK_DAYS): Promise<DayRow[]> {
  return dbOf(env).many<DayRow>(LIVED_DAYS_SQL, [now.toISOString(), tz, limit]);
}

/**
 * The skip scan, $1 now, $2 the zone, $3 how many lived days at most. Exported for the plan test.
 *
 * An hour's calls fall on the local days of its first and its last call, and on no other (an hour holds at most one
 * local midnight, in any zone). So the newest call before a day's start D is in the newest hour whose first call is
 * before D: its last call when that is before D too, else its first. The first step is the last tool use up to $1, as
 * dormancy reads it (LAST_TOOL_USE_SQL).
 */
export const LIVED_DAYS_SQL = `
    WITH RECURSIVE days(d, n) AS (
      (SELECT ((CASE WHEN h.last_at <= $1::timestamptz THEN h.last_at
                     ELSE COALESCE((SELECT MAX(t.at) FROM tool_log t WHERE t.at >= h.hour AND t.at <= $1::timestamptz), h.first_at) END)
                AT TIME ZONE $2::text)::date, 1
         FROM tool_hours h WHERE h.first_at <= $1::timestamptz ORDER BY h.first_at DESC LIMIT 1)
      UNION ALL
      SELECT (SELECT ((CASE WHEN p.last_at < (days.d::timestamp AT TIME ZONE $2::text) THEN p.last_at ELSE p.first_at END)
                       AT TIME ZONE $2::text)::date
                FROM tool_hours p
               WHERE p.first_at < (days.d::timestamp AT TIME ZONE $2::text) ORDER BY p.first_at DESC LIMIT 1),
             days.n + 1
      FROM days WHERE days.d IS NOT NULL AND days.n < $3::int
    )
    SELECT to_char(d, 'YYYY-MM-DD') AS day,
           (d::timestamp AT TIME ZONE $2::text) AS day_start,
           ((d + 1)::timestamp AT TIME ZONE $2::text) AS day_end
      FROM days WHERE d IS NOT NULL ORDER BY d DESC`;

/** The paused spans for these lived days (newest first): every stretch between two lived days, and the one since the last. */
export function pausedBetweenLivedDays(days: ReadonlyArray<{ day_start: Date | string; day_end: Date | string }>, now: Date): PausedSpan[] {
  const spans: PausedSpan[] = [];
  if (!days.length) return spans;
  const newestEnd = asDate(days[0].day_end);
  if (newestEnd.getTime() < now.getTime()) spans.push({ from: newestEnd, to: now });
  for (let i = 0; i + 1 < days.length; i++) {
    const from = asDate(days[i + 1].day_end);
    const to = asDate(days[i].day_start);
    if (to.getTime() > from.getTime()) spans.push({ from, to });
  }
  return spans;
}

/**
 * The lived-day clock as of `now`, or null when the mind has not switched lived_days on (the caller then keeps
 * the clock it had). `strict` is the tick's: a read that fails is thrown, so the forgetting passes hold rather
 * than run on a clock that is not the mind's choice. Not strict, a failed read gives null too (logged).
 */
export async function readLivedClock(env: Env, now: Date = new Date(), opts: { strict?: boolean } = {}): Promise<LivedClock | null> {
  if (!(await (opts.strict ? readMindFlagStrict(env, "lived_days") : readMindFlag(env, "lived_days")))) return null;
  const tz = mindTimeZone(env);
  try {
    const days = await readLivedDays(env, now, tz);
    return {
      now,
      spans: pausedBetweenLivedDays(days, now),
      indexed: true,
      tz,
      livedDays: days.length,
      firstLived: days.length ? days[days.length - 1].day : null,
      lastLived: days.length ? days[0].day : null,
    };
  } catch (e) {
    if (opts.strict) throw e;
    console.error(`[lived days] tool_log read failed (clock not changed): ${e instanceof Error ? e.message : e}`);
    return null;
  }
}
