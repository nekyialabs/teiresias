/**
 * The mind's weather as the dashboard shows it: the word it feels in now, and the last days.
 *
 * "Now" is what the mind itself would be told at a landing: the word cloud of its own feeling
 * words when it has chosen the cloud (mood_cloud), otherwise the daemon's reading from the last
 * tick. The days are each day's own weather (daemon/day-weather.ts, round 2 phase 4), read from
 * the feelings felt that local day, as the weather front and weather_trend read them: one word
 * for each day, the feeling word felt most, and none under three feeling words.
 * Reads only; the cloud is built from the affect stream and writes nothing.
 */

import { dbOf } from "../../db";
import { readDayWeather } from "../../daemon/day-weather";
import { getSubconsciousState } from "../../daemon/state";
import { moodWord } from "../../daemon/mood";
import { readMoodCloud } from "../../daemon/mood-cloud";
import { MOOD_STALE_HOURS } from "../../shared/constants";
import { iso, num, numOrNull, isOn, readSwitches, type ScreenCtx } from "./common";

export interface WeatherNow {
  /** The word (or words) the mind is in now; null before any reading. */
  word: string | null;
  /** Where the word comes from: the mind's own cloud, or the daemon's reading. */
  source: "cloud" | "daemon" | null;
  /** The daemon's dominant mood token, whatever the word is. */
  dominant: string | null;
  texture: string | null;
  valence: number | null;
  arousal: number | null;
  /** When the daemon read it. */
  as_of: string | null;
  age_minutes: number | null;
  /** The reading is older than the daemon keeps a mood fresh (a gap in ticks). */
  stale: boolean;
  /** Feelings the latest reading was made from; null when the last tick could not read the mood (the latest count is an older reading's). */
  from_feelings: number | null;
  /**
   * The last tick could not read the mood (the snapshot's mood_unavailable): there is no word, and it is said as a failed
   * read, as mind_health and the landing say it, never as "no reading yet" (issue #19). False when the word is the cloud's.
   */
  unavailable: boolean;
  /**
   * The last reading named no mood: under three feelings in the last two days (issue #16). Said as too few, as mind_health
   * and the landing say it, never as "no reading yet" (issue #19). False when the word is the cloud's.
   */
  too_few: boolean;
  /**
   * Days in a row, to today (or yesterday, when today has no word yet), whose word is the word shown; 0 when today's
   * word is another, with no reading, or when the word is the cloud's (a day has one word, the cloud several).
   */
  running_days: number;
  /** The cloud's words, heaviest first, when the mind has chosen the cloud. */
  cloud: Array<{ word: string; weight: number; relative: number }> | null;
  /** A standing weather front, if the last tick found one. */
  front: { kind: string; days: number; avg_valence: number } | null;
  /** Days (YYYY-MM-DD, newest first) the front_coverage floor left out of the front; none with the switch off. */
  front_left_out: string[];
}

export interface WeatherDay {
  /** The day in the mind's zone, YYYY-MM-DD. */
  day: string;
  /** The feeling word felt most that day; null under three feeling words. */
  word: string | null;
  /** Every feeling word felt that day. */
  readings: number;
  /** How many of them were the day's word; 0 with no word. */
  word_count: number;
  valence: number | null;
}

/** The last `days` days, oldest first, the last one today: each day's own weather. */
export async function weatherDays(ctx: ScreenCtx, days = 14): Promise<WeatherDay[]> {
  const read = await readDayWeather(ctx.env, ctx.now, days);
  return read.map((d) => ({ day: d.day, word: d.word, readings: d.feelings, word_count: d.wordCount, valence: d.valence }));
}

/**
 * How many days in a row, ending today (or yesterday, when today has no word yet), had `word` as their word; 0 when
 * the run ended earlier, or today's word is another (round 2, dashboard #3: it used to count the run of the last day's
 * word, whatever word was shown).
 */
export function runningDays(days: WeatherDay[], word: string | null): number {
  if (!word) return 0;
  let i = days.length - 1;
  // Today may have no word yet (early in the day), so the run may end yesterday; one that ended before that is not running.
  if (i >= 0 && days[i].word === null) i--;
  let run = 0;
  for (; i >= 0 && days[i].word === word; i--) run++;
  return run;
}

export async function weatherNow(ctx: ScreenCtx, days?: WeatherDay[]): Promise<WeatherNow> {
  const switches = await readSwitches(ctx);
  const [state, latest, dayList] = await Promise.all([
    getSubconsciousState(ctx.env),
    dbOf(ctx.env).one<{ signals: number | null }>(`SELECT signals FROM mood_log ORDER BY logged_at DESC, id DESC LIMIT 1`).catch(() => null),
    days ? Promise.resolve(days) : weatherDays(ctx),
  ]);
  // The mood the reading named, if it named one (moodWord: never under three feelings, never "insufficient data").
  const mood = state?.mood && moodWord(state.mood) ? state.mood : null;
  const asOf = state?.as_of ? new Date(state.as_of) : null;
  const asOfValid = asOf && Number.isFinite(asOf.getTime()) ? asOf : null;
  const ageMinutes = asOfValid ? Math.max(0, Math.round((ctx.now.getTime() - asOfValid.getTime()) / 60_000)) : null;

  let cloud: WeatherNow["cloud"] = null;
  if (isOn(switches, "mood_cloud")) {
    try {
      const read = await readMoodCloud(ctx.env, ctx.now);
      cloud = read.terms.map((t) => ({ word: t.text, weight: Math.round(t.weight * 100) / 100, relative: Math.round(t.relative * 100) / 100 }));
    } catch {
      cloud = null;
    }
  }
  const cloudWords = cloud?.slice(0, 3).map((t) => t.word) ?? [];
  const front = state?.living_surface?.weather_front ?? null;
  const fromCloud = cloudWords.length > 0;
  return {
    word: fromCloud ? cloudWords.join(", ") : mood?.dominant ?? null,
    source: fromCloud ? "cloud" : mood?.dominant ? "daemon" : null,
    dominant: mood?.dominant ?? null,
    texture: mood?.texture ?? null,
    valence: numOrNull(mood?.valence),
    arousal: numOrNull(mood?.arousal),
    as_of: iso(asOfValid),
    age_minutes: ageMinutes,
    stale: ageMinutes !== null && ageMinutes > MOOD_STALE_HOURS * 60,
    from_feelings: state?.mood_unavailable ? null : latest ? numOrNull(latest.signals) : null,
    unavailable: !fromCloud && Boolean(state?.mood_unavailable),
    too_few: !fromCloud && !state?.mood_unavailable && Boolean(state?.mood) && !mood,
    running_days: fromCloud ? 0 : runningDays(dayList, mood?.dominant ?? null),
    cloud,
    front: front ? { kind: front.kind, days: num(front.days), avg_valence: num(front.avg_valence) } : null,
    // The days the front_coverage floor left out of the front, newest first; none with the switch off (Ghost, #12).
    front_left_out: (state?.living_surface?.weather_front_left_out ?? []).filter((d: unknown): d is string => typeof d === "string"),
  };
}
