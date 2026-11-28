/**
 * The mind's weather as the dashboard shows it: the word it feels in now, and the last days.
 *
 * "Now" is what the mind itself would be told at a landing: the word cloud of its own feeling
 * words when it has chosen the cloud (mood_cloud), otherwise the daemon's reading from the last
 * tick. The days are the daemon's mood log, one word for each day: the one it read most that day.
 * Reads only; the cloud is built from the affect stream and writes nothing.
 */

import { dbOf } from "../../db";
import { getSubconsciousState } from "../../daemon/state";
import { readMoodCloud } from "../../daemon/mood-cloud";
import { MOOD_STALE_HOURS } from "../../shared/constants";
import { addDays, localDay } from "../../shared/time";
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
  /** Feelings the latest reading was made from. */
  from_feelings: number | null;
  /** Days in a row (to today) the day's word has been the same; 0 with no reading. */
  running_days: number;
  /** The cloud's words, heaviest first, when the mind has chosen the cloud. */
  cloud: Array<{ word: string; weight: number; relative: number }> | null;
  /** A standing weather front, if the last tick found one. */
  front: { kind: string; days: number; avg_valence: number } | null;
}

export interface WeatherDay {
  /** The day in the mind's zone, YYYY-MM-DD. */
  day: string;
  /** The mood the daemon read most that day; null when it read none. */
  word: string | null;
  readings: number;
  valence: number | null;
}

/** The last `days` days, oldest first, the last one today. */
export async function weatherDays(ctx: ScreenCtx, days = 14): Promise<WeatherDay[]> {
  const since = new Date(ctx.now.getTime() - (days + 1) * 86_400_000).toISOString();
  const rows = await dbOf(ctx.env).many<{ day: string; dominant: string; n: string; valence: number | null }>(
    `SELECT to_char((logged_at AT TIME ZONE $1::text)::date, 'YYYY-MM-DD') AS day, dominant, count(*) AS n, avg(valence) AS valence
     FROM mood_log WHERE logged_at >= $2 AND dominant IS NOT NULL
     GROUP BY 1, 2 ORDER BY 1 DESC, n DESC, dominant`,
    [ctx.tz, since],
  );
  const best = new Map<string, WeatherDay>();
  const readings = new Map<string, number>();
  for (const r of rows) {
    readings.set(r.day, (readings.get(r.day) ?? 0) + num(r.n));
    if (!best.has(r.day)) best.set(r.day, { day: r.day, word: r.dominant, readings: 0, valence: numOrNull(r.valence) });
  }
  const today = localDay(ctx.now, ctx.tz);
  const out: WeatherDay[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const day = addDays(today, -i);
    const found = best.get(day);
    out.push(found ? { ...found, readings: readings.get(day) ?? 0 } : { day, word: null, readings: 0, valence: null });
  }
  return out;
}

/** How many days in a row, ending today (or yesterday, when today has no reading yet), share the last day's word; 0 when the run ended earlier. */
export function runningDays(days: WeatherDay[]): number {
  let i = days.length - 1;
  // Today may have no reading yet (early in the day), so the run may end yesterday; one that ended before that is not running.
  if (i >= 0 && days[i].word === null) i--;
  if (i < 0 || days[i].word === null) return 0;
  const word = days[i].word;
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
  const mood = state?.mood && state.mood.confidence !== "insufficient" ? state.mood : null;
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
  return {
    word: cloudWords.length ? cloudWords.join(", ") : mood?.dominant ?? null,
    source: cloudWords.length ? "cloud" : mood?.dominant ? "daemon" : null,
    dominant: mood?.dominant ?? null,
    texture: mood?.texture ?? null,
    valence: numOrNull(mood?.valence),
    arousal: numOrNull(mood?.arousal),
    as_of: iso(asOfValid),
    age_minutes: ageMinutes,
    stale: ageMinutes !== null && ageMinutes > MOOD_STALE_HOURS * 60,
    from_feelings: latest ? numOrNull(latest.signals) : null,
    running_days: runningDays(dayList),
    cloud,
    front: front ? { kind: front.kind, days: num(front.days), avg_valence: num(front.avg_valence) } : null,
  };
}
