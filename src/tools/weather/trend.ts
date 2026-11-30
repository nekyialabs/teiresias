/** The weather over days: what weather_notice answers when it is given days. */

import type { Env } from "../../types";
import { addDays, localDay, mindTimeZone } from "../../shared/time";
import { queryRows } from "../../memory/marks";
import { textureOf } from "../../daemon/affect";
import { readDayWeather, type DayWeather } from "../../daemon/day-weather";
import { getSubconsciousState } from "../../daemon/state";
import {
  WEATHER_HEADING, WEATHER_MOOD_CURVE, WEATHER_DAY_ROW, WEATHER_TOWARD_HEADING, WEATHER_TOWARD_ROW, WEATHER_NO_ONE_HEADING,
  WEATHER_NONE, WEATHER_FRONT, WEATHER_FRONT_LEFT_OUT,
} from "../../voice/weather";

export async function handleWeatherTrend(env: Env, params: Record<string, unknown>): Promise<string> {
  const asked = Number(params.days ?? 7);
  const days = Number.isFinite(asked) && asked > 0 ? Math.ceil(asked) : 7;
  const d = await gatherTrend(env, days, new Date());
  return renderTrend(d, await gatherTrendByDay(env, d));
}

interface TrendData {
  days: number;
  now: Date;
  /** The first day of the window, 'YYYY-MM-DD' in the mind's zone: N days back, today the last. */
  first: string;
  front: { kind: string; days: number; avg_valence: number } | null;
  /** The days the front_coverage floor left out of the front, newest first; none with the switch off. */
  leftOut: string[];
}

/**
 * The reads the trend makes besides its days: the window, the standing front.
 * The window is the last N local days, today included (round 2, reads L6: it was
 * the last N times 24 hours, so 7 days spanned 8 local days, the first in part).
 */
async function gatherTrend(env: Env, days: number, now: Date): Promise<TrendData> {
  const first = addDays(localDay(now, mindTimeZone(env)), -(days - 1));

  // Standing front, if the homeostat has named one.
  let front: TrendData["front"] = null;
  let leftOut: string[] = [];
  try {
    const subconscious = await getSubconsciousState(env);
    const living = (subconscious as unknown as Record<string, unknown>)?.living_surface as Record<string, unknown> | undefined;
    front = (living?.weather_front as TrendData["front"] | undefined) ?? null;
    const out = living?.weather_front_left_out;
    if (Array.isArray(out)) leftOut = out.filter((d): d is string => typeof d === "string");
  } catch { /* non-fatal */ }

  return { days, now, first, front, leftOut };
}

/**
 * The mood curve, and the affect stream by felt day, toward someone and
 * toward no one, each day a day in the mind's own zone (tz).
 */
interface TrendByDay {
  tz: string;
  /** Each day's own weather (daemon/day-weather.ts), oldest first. */
  mood: DayWeather[];
  toward: Array<Record<string, unknown>>;
  noOne: Array<Record<string, unknown>>;
}

/**
 * Every day the trend shows is a day in the mind's own zone: DATE_TRUNC with the
 * zone gives that day's local midnight whatever the server's TimeZone, and
 * dayOf labels it in the same zone. Plain DATE_TRUNC took the server's
 * midnight (London's, for a mind in that zone), and toISOString labelled it with the UTC
 * day, the day before all summer (tools_v2 report, 5 Oct, point 11).
 */
async function gatherTrendByDay(env: Env, d: TrendData): Promise<TrendByDay> {
  const tz = mindTimeZone(env);
  // The curve is each day's own weather, read from the feelings felt that day, as the front and the
  // dashboard read it (round 2, X7). It was the ticks' mood_log, each reading the 48 hours before it.
  const mood = await readDayWeather(env, d.now, d.days);
  // A weather_log row whose person resolved to no entity was still toward
  // someone: it keeps the name it was written with, and is never read as a
  // feeling toward no one.
  const byDay = (where: string) => queryRows(env, "trend affect", `
    SELECT DATE_TRUNC('day', COALESCE(a.felt_at, a.recorded_at), $1) AS day, a.words, a.intensity,
           COALESCE(e.name, rs.person) AS toward, COUNT(*) AS n
    FROM affect a
    LEFT JOIN entities e ON e.id = a.target_entity_id
    LEFT JOIN relational_state rs ON a.legacy_table = 'relational_state' AND rs.id = a.legacy_id
    WHERE COALESCE(a.felt_at, a.recorded_at) >= ($2::date::timestamp AT TIME ZONE $1::text)
      AND a.retracted_at IS NULL AND ${where}
    GROUP BY 1, 2, 3, 4
    ORDER BY day DESC, n DESC, MAX(COALESCE(a.felt_at, a.recorded_at)) DESC
  `, tz, d.first);
  const someone = "(a.target_entity_id IS NOT NULL OR COALESCE(a.legacy_table, '') = 'relational_state')";
  return {
    tz,
    mood,
    toward: await byDay(someone),
    noOne: await byDay(`NOT ${someone} AND a.counts_for_mood`),
  };
}

/**
 * 'YYYY-MM-DD' of a day read (DATE_TRUNC('day', ..., tz)), in the zone it
 * was cut in: a Date is that day's midnight there. Text is taken as given.
 */
function dayOf(v: unknown, tz: string): string {
  return v instanceof Date ? localDay(v, tz) : String(v).slice(0, 10);
}

/** The first row of each day: the rows come ordered by day, then by how often. */
function topPerDay(rows: Array<Record<string, unknown>>, tz: string): Array<[string, Record<string, unknown>]> {
  const byDay = new Map<string, Record<string, unknown>>();
  for (const r of rows) {
    const day = dayOf(r.day, tz);
    if (!byDay.has(day)) byDay.set(day, r);
  }
  return [...byDay];
}

/** The trend from `d`, the feelings read from the affect stream by `v2`. */
function renderTrend(d: TrendData, v2: TrendByDay): string {
  const { days } = d;
  const header = WEATHER_HEADING(days);
  let out = header;

  // The curve: each day read from the feelings felt on it, newest first. A day with too few feelings for a word
  // or a valence is left out, as a day with no reading always was.
  const curve = v2.mood.filter((r) => r.word !== null || r.valence !== null).reverse();
  if (curve.length) {
    out += WEATHER_MOOD_CURVE;
    for (const r of curve) {
      const texture = r.valence !== null && r.arousal !== null ? textureOf(r.valence, r.arousal) : null;
      out += WEATHER_DAY_ROW(r.day, texture, r.valence, r.arousal, r.word, r.feelings);
    }
  }

  if (d.front) {
    const front = d.front;
    out += WEATHER_FRONT(front.kind, front.days, front.days > 1 ? 's' : '', front.avg_valence);
  }
  if (d.leftOut.length) out += WEATHER_FRONT_LEFT_OUT(d.leftOut);

  // Every feeling toward someone, whatever door it came in by, by the day it
  // was felt (recorded where no felt time was given); retracted ones are no
  // longer read. Then the feelings toward no one in particular, which
  // relational_state never held.
  const toward = topPerDay(v2.toward, v2.tz);
  const noOne = topPerDay(v2.noOne, v2.tz);
  const said = (r: Record<string, unknown>) => `${r.words}${r.intensity ? ` (${r.intensity})` : ""}`;
  if (toward.length) {
    out += WEATHER_TOWARD_HEADING;
    for (const [day, top] of toward) out += WEATHER_TOWARD_ROW(day, said(top), top.toward, Number(top.n));
  }
  if (noOne.length) {
    out += WEATHER_NO_ONE_HEADING;
    for (const [day, top] of noOne) out += `${day}: ${said(top)} — ${Number(top.n)}x\n`;
  }
  if (!toward.length && !noOne.length && out === header) {
    return WEATHER_NONE(days);
  }
  return out;
}
