/**
 * A day's weather (round 2, phase 4; daemon M1 and cross-system X7, 29 Nov
 * 2026): read from the feelings felt on that local day, in the mind's zone.
 * One meaning, used by the weather front at landing (weather-front.ts), the
 * dashboard's chart (http/screens/weather.ts) and weather_trend.
 *
 * It used to be read from mood_log, every tick's reading of the 48 hours
 * before it. A day's figure was then an average of rolling means, so one
 * heavy afternoon was counted on up to three calendar days (probe A: three
 * heavy feelings on one afternoon became "heavy for 3 days"). The mood_log
 * row stays what it is, the reading at that tick.
 *
 * The feelings are the ones mood reads (mood.ts computeMoodFromAffect): the
 * memory, journal and weather organs, counted for mood, not retracted, not
 * written in over HTTP, and only the mind's own when mood_own_feelings is on.
 * Journal and weather keep their ten most recent of the day, as mood keeps ten
 * of its window. A feeling belongs to the day it was felt (recorded, where no
 * felt time was given), as weather_trend's lines and weather_notice date it.
 * No recency weight: a day is the whole day.
 *
 * The word is the feeling word felt most that day, by mood's own tally (a tie
 * goes the way mood's does), and none under three feeling words, as mood names
 * none. The valence and arousal are the core affect of the same counts
 * (computeCoreAffect: three known words at least), so the word and the figure
 * are two halves of one reading.
 */

import type { Env } from "../types";
import { addDays, localDay, mindTimeZone } from "../shared/time";
import { computeCoreAffect, loadMindLexicon, lookup, type Lexicon } from "./affect";
import { MOOD_ORGANS_SQL, MOOD_ORGAN_ORDER_SQL, ownFeelingsSql, tallyFeelings, type FeelingRow } from "./mood";
import { dbOf } from "../db";

/** Feeling words a day needs before it has a word, as mood needs them to name one. */
export const DAY_WORD_MIN_FEELINGS = 3;

export interface DayWeather {
  /** 'YYYY-MM-DD' in the mind's zone. */
  day: string;
  /** The feeling word felt most that day; null under three feeling words. */
  word: string | null;
  /** How many times the word was felt that day; 0 with no word. */
  wordCount: number;
  /** Every feeling word felt that day, the word's and the others'. */
  feelings: number;
  /** The day's core affect, from the feeling words the lexicon knows; null under three of them. */
  valence: number | null;
  arousal: number | null;
  /** Feeling words the lexicon knows, of `feelings`. */
  matched: number;
  /** matched / feelings, 0 to 1; null with no feelings. */
  coverage: number | null;
}

/** When a feeling counts from: the moment it was felt, or recorded where no felt time was given. */
const FELT = "COALESCE(felt_at, recorded_at)";

/**
 * The last `days` local days, oldest first, the last one today (the day `now`
 * falls on in the mind's zone). Every day is there, a day with no feelings
 * too. A failed read throws: it never reads as a quiet day.
 */
export async function readDayWeather(env: Env, now: Date, days: number, mind?: Lexicon): Promise<DayWeather[]> {
  const tz = mindTimeZone(env);
  const today = localDay(now, tz);
  const first = addDays(today, -(days - 1));
  const own = await ownFeelingsSql(env);
  const rows = await dbOf(env).many(`
    SELECT day, organ, words, at FROM (
      SELECT id, organ, words, ${FELT} AS at,
             to_char((${FELT} AT TIME ZONE $1::text)::date, 'YYYY-MM-DD') AS day,
             row_number() OVER (PARTITION BY organ, (${FELT} AT TIME ZONE $1::text)::date ORDER BY ${FELT} DESC, id DESC) AS rn
      FROM affect
      WHERE counts_for_mood AND retracted_at IS NULL
        AND written_by NOT LIKE 'http:%'
        AND ${own}
        AND ${MOOD_ORGANS_SQL}
        AND ${FELT} >= ($2::date::timestamp AT TIME ZONE $1::text)
        AND ${FELT} < ($3::date::timestamp AT TIME ZONE $1::text)
    ) s
    WHERE organ = 'memory' OR rn <= 10
    ORDER BY day, ${MOOD_ORGAN_ORDER_SQL}, at DESC, id DESC
  `, [tz, first, addDays(today, 1)]);

  const byDay = new Map<string, FeelingRow[]>();
  for (const r of rows as Array<Record<string, unknown>>) {
    const day = String(r.day);
    const list = byDay.get(day) ?? [];
    list.push(r as unknown as FeelingRow);
    byDay.set(day, list);
  }
  const lexicon = mind ?? await loadMindLexicon(env);
  const out: DayWeather[] = [];
  for (let day = first; day <= today; day = addDays(day, 1)) out.push(dayWeatherOf(day, byDay.get(day) ?? [], lexicon));
  return out;
}

/** One day's weather from its feeling rows, in mood's order. Pure. */
export function dayWeatherOf(day: string, rows: FeelingRow[], mind?: Lexicon): DayWeather {
  const tally = tallyFeelings(rows, null);
  const feelings = tally.totalEmotionSignals;
  const word = feelings >= DAY_WORD_MIN_FEELINGS ? tally.dominantEmotion : null;
  const core = computeCoreAffect(tally.emotionCounts, DAY_WORD_MIN_FEELINGS, mind);
  // Under the floor the figure is null, but how many words were known is still said.
  let matched = 0;
  for (const [token, n] of Object.entries(tally.emotionCounts)) if (lookup(token, mind)) matched += n;
  return {
    day,
    word,
    wordCount: word ? tally.emotionCounts[word] ?? 0 : 0,
    feelings,
    valence: core?.valence ?? null,
    arousal: core?.arousal ?? null,
    matched,
    coverage: feelings > 0 ? Math.round((matched / feelings) * 100) / 100 : null,
  };
}
