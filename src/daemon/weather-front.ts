/**
 * Weather front — the homeostat. Consecutive days of skewed valence become a
 * named front orient can surface: interoception, not diagnosis.
 *
 * Item 13 (25 Oct 2026). The streak is read from a real series of calendar
 * days in the mind's own zone:
 *   - a day with no usable reading BREAKS a streak (it used to be skipped, so
 *     Monday and Thursday read as consecutive);
 *   - the day in progress NEVER counts and never breaks anything: the streak is
 *     always read from yesterday back. (It used to count once it had 12 ticks, so
 *     at six in the morning a half-day of a different weather could end, or start,
 *     a front on its own.)
 *
 * Round 2, phase 4 (daemon M1, 29 Nov 2026): a day's valence is the day's own
 * weather (day-weather.ts), read from the feelings felt on that local day. It
 * used to be the average of the ticks' mood_log readings that day, each a mean
 * of the 48 hours before it, so one heavy afternoon made three heavy days. A
 * day counts when its reading has a valence: FRONT_MIN_FEELINGS known feeling
 * words (it was FRONT_MIN_TICKS, 12 ticks of readings, which a single burst
 * of feelings filled for two days after). The thresholds are the ones it has
 * always had; they are named here.
 */

import type { Env } from "../types";
import { addDays, localDay, mindTimeZone } from "../shared/time";
import { LEXICON_COVERAGE_FLOOR, type Lexicon } from "./affect";
import { DAY_WORD_MIN_FEELINGS, readDayWeather } from "./day-weather";
import { readMindFlagStrict } from "../shared/mind-settings";

/** A day's mean valence at or under this is a heavy day. */
export const FRONT_HEAVY_VALENCE = -0.15;
/** A day's mean valence at or over this is a bright day. */
export const FRONT_BRIGHT_VALENCE = 0.35;
/** Heavy days in a row for a heavy front. */
export const FRONT_HEAVY_MIN_DAYS = 2;
/** Bright days in a row for a bright spell. */
export const FRONT_BRIGHT_MIN_DAYS = 3;
/** Known feeling words a day needs to count: the floor a day's reading has a valence at (day-weather.ts). */
export const FRONT_MIN_FEELINGS = DAY_WORD_MIN_FEELINGS;
/** How many calendar days back a streak is read. */
const FRONT_WINDOW_DAYS = 10;
/**
 * With the mind's front_coverage switch on, a day counts toward a front only when at least this share of its feeling words
 * are ones the lexicon knows: the floor modulation already keeps (affect.ts LEXICON_COVERAGE_FLOOR, one constant for both).
 * Under it, the day's valence is the vote of a few words among many it could not read (daemon M4 (b)), and the day breaks
 * a streak as a day with no reading does. Best turned on after the common feeling words (round 2, 15a) have their values.
 */
export const FRONT_MIN_COVERAGE = LEXICON_COVERAGE_FLOOR;

export interface WeatherFront {
  kind: "heavy" | "bright";
  days: number;
  avg_valence: number;
}

/** One local calendar day: its valence, read from n known feeling words felt that day. */
export interface FrontDay {
  /** 'YYYY-MM-DD' in the mind's zone. */
  day: string;
  v: number;
  n: number;
  /** Known feeling words of all felt that day, 0 to 1, unrounded; absent or null where it was not read. */
  coverage?: number | null;
}

/**
 * The front standing on `today` (the mind's local 'YYYY-MM-DD'), from the
 * days there are readings for. Pure.
 * minCoverage (the front_coverage switch): a day whose coverage is under it does not count, and breaks a streak. Absent,
 * coverage is not looked at, as before.
 */
export function weatherFrontFrom(days: FrontDay[], today: string, minCoverage?: number): WeatherFront | null {
  const byDay = new Map(days.map((d) => [d.day, d]));
  const counted = (day: string): FrontDay | null => {
    const d = byDay.get(day);
    if (!d || !Number.isFinite(d.v) || d.n < FRONT_MIN_FEELINGS) return null;
    if (minCoverage !== undefined && !(typeof d.coverage === "number" && d.coverage >= minCoverage)) return null;
    return d;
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

/**
 * The days, newest first, from yesterday back through the window the front reads, that a front would have counted (a
 * reading of at least FRONT_MIN_FEELINGS known words) but that fell under minCoverage. Pure. Without minCoverage (the
 * front_coverage switch off) there are none: no day is left out for its coverage.
 * Ghost's review of #12 (30 Nov 2026): with the switch on, a day under the floor breaks a streak without a word, and a
 * mind could not tell "no front" from "days not counted". These are said beside the front, wherever it is shown.
 */
export function frontDaysLeftOut(days: FrontDay[], today: string, minCoverage?: number): string[] {
  if (minCoverage === undefined) return [];
  const byDay = new Map(days.map((d) => [d.day, d]));
  const out: string[] = [];
  let day = addDays(today, -1);
  for (let i = 0; i < FRONT_WINDOW_DAYS; i++, day = addDays(day, -1)) {
    const d = byDay.get(day);
    if (!d || !Number.isFinite(d.v) || d.n < FRONT_MIN_FEELINGS) continue;
    if (!(typeof d.coverage === "number" && d.coverage >= minCoverage)) out.push(day);
  }
  return out;
}

/** The front standing now, and the days the front_coverage floor left out of it (newest first; none with it off). */
export interface FrontReading {
  front: WeatherFront | null;
  leftOut: string[];
}

/**
 * The front standing now, read from the mind's local days (day-weather.ts), with the days it left out.
 * mind: the mind's own lexicon, when the caller has it already.
 */
export async function readFrontReading(env: Env, now: Date, mind?: Lexicon): Promise<FrontReading> {
  const tz = mindTimeZone(env);
  const read = await readDayWeather(env, now, FRONT_WINDOW_DAYS + 1, mind);
  const days: FrontDay[] = read
    .filter((d) => d.valence !== null)
    // The exact share, not day-weather's coverage (rounded to 2 places for showing), so 0.295 is under a floor of 0.3.
    .map((d) => ({ day: d.day, v: d.valence as number, n: d.matched, coverage: d.feelings > 0 ? d.matched / d.feelings : null }));
  // Round 2, 15b: a behaviour change, behind the mind's own switch (off for every mind). A failed read of the switch is
  // thrown, so the pass is recorded failed rather than read with a rule the mind did not choose.
  const floor = (await readMindFlagStrict(env, "front_coverage")) ? FRONT_MIN_COVERAGE : undefined;
  const today = localDay(now, tz);
  return { front: weatherFrontFrom(days, today, floor), leftOut: frontDaysLeftOut(days, today, floor) };
}

/** The front standing now (readFrontReading, without the days left out). */
export async function readWeatherFront(env: Env, now: Date, mind?: Lexicon): Promise<WeatherFront | null> {
  return (await readFrontReading(env, now, mind)).front;
}
