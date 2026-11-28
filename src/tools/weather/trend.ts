/** The weather over days: what weather_notice answers when it is given days. */

import type { Env } from "../../types";
import { localDay, mindTimeZone } from "../../shared/time";
import { queryRows } from "../../memory/marks";
import { textureOf } from "../../daemon/affect";
import { getSubconsciousState } from "../../daemon/state";
import {
  WEATHER_HEADING, WEATHER_MOOD_CURVE, WEATHER_TOWARD_HEADING, WEATHER_TOWARD_ROW, WEATHER_NO_ONE_HEADING,
  WEATHER_NONE, WEATHER_FRONT,
} from "../../voice/weather";

export async function handleWeatherTrend(env: Env, params: Record<string, unknown>): Promise<string> {
  const days = (params.days as number | undefined) ?? 7;
  const d = await gatherTrend(env, days);
  return renderTrend(d, await gatherTrendByDay(env, d));
}

interface TrendData {
  days: number;
  cutoff: string;
  front: { kind: string; days: number; avg_valence: number } | null;
}

/** The reads the trend makes besides its days: the window, the standing front. */
async function gatherTrend(env: Env, days: number): Promise<TrendData> {
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

  // Standing front, if the homeostat has named one.
  let front: TrendData["front"] = null;
  try {
    const subconscious = await getSubconsciousState(env);
    front = (((subconscious as unknown as Record<string, unknown>)?.living_surface as Record<string, unknown> | undefined)
      ?.weather_front as TrendData["front"] | undefined) ?? null;
  } catch { /* non-fatal */ }

  return { days, cutoff, front };
}

/**
 * The mood curve, and the affect stream by felt day, toward someone and
 * toward no one, each day a day in the mind's own zone (tz).
 */
interface TrendByDay {
  tz: string;
  mood: Array<Record<string, unknown>>;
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
  const mood = await queryRows(env, "trend mood", `
    SELECT DATE_TRUNC('day', logged_at, $1) AS day,
           AVG(valence) AS v, AVG(arousal) AS a, COUNT(*) AS n,
           mode() WITHIN GROUP (ORDER BY dominant) AS dom
    FROM mood_log
    WHERE logged_at > $2 AND valence IS NOT NULL
    GROUP BY 1
    ORDER BY day DESC
  `, tz, d.cutoff);
  // A weather_log row whose person resolved to no entity was still toward
  // someone: it keeps the name it was written with, and is never read as a
  // feeling toward no one.
  const byDay = (where: string) => queryRows(env, "trend affect", `
    SELECT DATE_TRUNC('day', COALESCE(a.felt_at, a.recorded_at), $1) AS day, a.words, a.intensity,
           COALESCE(e.name, rs.person) AS toward, COUNT(*) AS n
    FROM affect a
    LEFT JOIN entities e ON e.id = a.target_entity_id
    LEFT JOIN relational_state rs ON a.legacy_table = 'relational_state' AND rs.id = a.legacy_id
    WHERE COALESCE(a.felt_at, a.recorded_at) > $2 AND a.retracted_at IS NULL AND ${where}
    GROUP BY 1, 2, 3, 4
    ORDER BY day DESC, n DESC, MAX(COALESCE(a.felt_at, a.recorded_at)) DESC
  `, tz, d.cutoff);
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

  // The curve is the daemon's reading of the mind, dated as the feelings are.
  if (v2.mood.length) {
    out += WEATHER_MOOD_CURVE;
    for (const r of v2.mood) {
      const day = dayOf(r.day, v2.tz);
      const v = Math.round(Number(r.v) * 100) / 100;
      const a = Math.round(Number(r.a) * 100) / 100;
      const vSign = v >= 0 ? '+' : '';
      out += `${day}: ${textureOf(v, a)} (valence ${vSign}${v}, arousal ${a}) — dominant: ${r.dom} [${r.n} ticks]\n`;
    }
  }

  if (d.front) {
    const front = d.front;
    out += WEATHER_FRONT(front.kind, front.days, front.days > 1 ? 's' : '', front.avg_valence);
  }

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
