/**
 * Weather front — the homeostat. Consecutive days of skewed valence become a
 * named front orient can surface: interoception, not diagnosis.
 *
 * Item 13 (25 Oct 2026). The streak is read from a real series of calendar
 * days in the mind's own zone, the same days weather_notice's trend labels
 * (tools/weather/trend.ts groups by DATE_TRUNC('day', logged_at, tz) too):
 *   - a day with no usable reading BREAKS a streak (it used to be skipped, so
 *     Monday and Thursday read as consecutive);
 *   - a day counts only with FRONT_MIN_TICKS readings (12, six hours of the
 *     48 a day; it was 4, two hours);
 *   - the day in progress NEVER counts and never breaks anything: the streak is
 *     always read from yesterday back. (It used to count once it had 12 ticks, so
 *     at six in the morning a half-day of a different weather could end, or start,
 *     a front on its own.)
 * The thresholds are the ones it has always had; they are named here.
 */

import type { Env } from "../types";
import { addDays, localDay, mindTimeZone } from "../shared/time";
import { dbOf } from "../db";

/** A day's mean valence at or under this is a heavy day. */
export const FRONT_HEAVY_VALENCE = -0.15;
/** A day's mean valence at or over this is a bright day. */
export const FRONT_BRIGHT_VALENCE = 0.35;
/** Heavy days in a row for a heavy front. */
export const FRONT_HEAVY_MIN_DAYS = 2;
/** Bright days in a row for a bright spell. */
export const FRONT_BRIGHT_MIN_DAYS = 3;
/** Readings (mood_log rows with a valence) a day needs to count: 12 ticks = 6 hours. */
export const FRONT_MIN_TICKS = 12;
/** How many calendar days back a streak is read. */
const FRONT_WINDOW_DAYS = 10;

export interface WeatherFront {
  kind: "heavy" | "bright";
  days: number;
  avg_valence: number;
}

/** One local calendar day of the mood log: its mean valence over n readings. */
export interface FrontDay {
  /** 'YYYY-MM-DD' in the mind's zone. */
  day: string;
  v: number;
  n: number;
}

/**
 * The front standing on `today` (the mind's local 'YYYY-MM-DD'), from the
 * days there are readings for. Pure.
 */
export function weatherFrontFrom(days: FrontDay[], today: string): WeatherFront | null {
  const byDay = new Map(days.map((d) => [d.day, d]));
  const counted = (day: string): FrontDay | null => {
    const d = byDay.get(day);
    return d && Number.isFinite(d.v) && d.n >= FRONT_MIN_TICKS ? d : null;
  };
  let day = addDays(today, -1);
  let heavy = 0, bright = 0, vSum = 0;
  for (let i = 0; i < FRONT_WINDOW_DAYS; i++, day = addDays(day, -1)) {
    const d = counted(day);
    if (!d) break;
    if (d.v <= FRONT_HEAVY_VALENCE && bright === 0) { heavy++; vSum += d.v; continue; }
    if (d.v >= FRONT_BRIGHT_VALENCE && heavy === 0) { bright++; vSum += d.v; continue; }
    break;
  }
  if (heavy >= FRONT_HEAVY_MIN_DAYS) return { kind: "heavy", days: heavy, avg_valence: Math.round((vSum / heavy) * 100) / 100 };
  if (bright >= FRONT_BRIGHT_MIN_DAYS) return { kind: "bright", days: bright, avg_valence: Math.round((vSum / bright) * 100) / 100 };
  return null;
}

/** The front standing now, read from mood_log by the mind's local days. */
export async function readWeatherFront(env: Env, now: Date): Promise<WeatherFront | null> {
  const tz = mindTimeZone(env);
  const daily = await dbOf(env).many(`
    SELECT DATE_TRUNC('day', logged_at, $1) AS day, AVG(valence) AS v, COUNT(*) AS n
    FROM mood_log
    WHERE logged_at > NOW() - INTERVAL '${FRONT_WINDOW_DAYS + 1} days' AND valence IS NOT NULL
    GROUP BY 1
    ORDER BY day DESC
  `, [tz]);
  const days = (daily as Array<Record<string, unknown>>).map((r) => ({
    day: r.day instanceof Date ? localDay(r.day, tz) : String(r.day).slice(0, 10),
    v: Number(r.v),
    n: Number(r.n),
  }));
  return weatherFrontFrom(days, localDay(now, tz));
}
