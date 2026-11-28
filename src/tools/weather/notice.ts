/**
 * Weather region — temperature. Interior state.
 *
 * Verbs (R2):
 *   - weather_notice  — current inner weather (mood + relational); with days,
 *                       the mood trend over time instead
 *   - weather_log     — log a feeling toward someone (writes relational_state)
 *   - weather_word    — the mind's own words for the affect lexicon (mind_lexicon)
 *
 * Wraps mind_inner_weather and parts of mind_feel_toward.
 *
 * Both readings read the affect stream (0030). weather_notice adds the last
 * day's feelings in the mind's own words, toward whom and whose. The trend
 * reads the feelings toward people from the stream by the day they were
 * felt, retracted ones left out, adds the feelings toward no one in
 * particular, and labels the mood curve the daemon's reading.
 *
 * Batch L: weather_log takes because, for a mind with the links flag: a
 * feeling that cites the memories it is about, kept as links from the
 * feeling recorded (relational_state). Each cited observation counts as
 * touched for a mind whose forgetting row names link (Simon and Ghost,
 * answer 5: a feeling that explicitly cites a memory).
 */

import type { Env, MCPToolDefinition } from "../../types";
import { handleWeatherTrend } from "./trend";
import {
  WEATHER_NOTICE_DESCRIPTION, WEATHER_NOTICE_PARAMS, WEATHER_NO_ONE, WEATHER_WHEN, WEATHER_TOLD_BY,
} from "../../voice/weather";
import { innerWeatherResult } from "./inner-weather";
import { formatClock } from "../../shared/time";
import { asDate, queryRows } from "../../memory/marks";
import { readLabel } from "../../voice/common";

// With days, the trend over those days instead.
export async function weatherNoticeVerb(env: Env, params: Record<string, unknown>): Promise<string> {
  if (params.days === undefined || params.days === null) return handleWeatherNotice(env);
  const days = Number(params.days);
  return handleWeatherTrend(env, { days: Number.isFinite(days) && days > 0 ? days : 7 });
}

export const WEATHER_NOTICE_TOOL: MCPToolDefinition = {
  name: "weather_notice",
  description: WEATHER_NOTICE_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      days: { type: "number", description: WEATHER_NOTICE_PARAMS.days }
    },
    required: []
  }
};

export async function handleWeatherNotice(env: Env): Promise<string> {
  let result: Record<string, unknown>;
  try {
    result = await innerWeatherResult(env);
  } catch (error) {
    return JSON.stringify({ error: String(error) });
  }
  return JSON.stringify(await weatherNoticeDetail(env, result), null, 2);
}

/** weather_notice v2 reads this many of the last day's feelings. */
const NOTICE_FEELINGS = 5;
const NOTICE_HOURS = 24;

/**
 * The reading, then what the affect stream holds for the last day
 * (felt time, or recorded time where none was given): the feelings in the
 * mind's own words, toward whom, and whose. A feeling the mind logged
 * itself is "mine", a told one names its teller, and a legacy one says
 * nothing. Retracted feelings, and the organs kept out of mood (drives,
 * self-reads), are left out. The mood is marked as the daemon's reading.
 */
async function weatherNoticeDetail(env: Env, reading: Record<string, unknown>): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = { ...reading };
  const conditions = reading.conditions as Record<string, unknown> | undefined;
  if (conditions?.dominant_emotion) out.mood_is = "the daemon's reading";
  const since = new Date(Date.now() - NOTICE_HOURS * 3_600_000).toISOString();
  const found = await queryRows(env, "notice feelings", `
    SELECT a.words, a.intensity, COALESCE(a.felt_at, a.recorded_at) AS at, a.felt_at IS NOT NULL AS felt,
           a.known_as, a.written_by, a.event_id, COALESCE(e.name, rs.person) AS toward,
           COALESCE(te.name, a.told_by_note) AS teller, COUNT(*) OVER () AS total
    FROM affect a
    LEFT JOIN entities e ON e.id = a.target_entity_id
    LEFT JOIN relational_state rs ON a.legacy_table = 'relational_state' AND rs.id = a.legacy_id
    LEFT JOIN entities te ON te.id = a.told_by_entity_id
    WHERE COALESCE(a.felt_at, a.recorded_at) > $1 AND a.retracted_at IS NULL AND a.counts_for_mood
    ORDER BY COALESCE(a.felt_at, a.recorded_at) DESC, a.id DESC
    LIMIT ${NOTICE_FEELINGS}
  `, since);
  out.feelings_last_day = {
    count: found.length ? Number(found[0].total) : 0,
    newest: found.map((r) => {
      const at = asDate(r.at);
      const f: Record<string, unknown> = { words: r.words };
      if (r.intensity) f.intensity = r.intensity;
      f.toward = r.toward ?? WEATHER_NO_ONE;
      if (at) f.at = WEATHER_WHEN(formatClock(at), r.felt);
      if (r.known_as === "lived" && r.written_by === "self") f.whose = "mine";
      else if (r.known_as === "told") f.whose = WEATHER_TOLD_BY(r.teller);
      else if (r.known_as === "read") f.whose = readLabel(r.teller as string | null);
      if (r.event_id != null) f.during = `#${r.event_id}`;
      return f;
    }),
  };
  return out;
}
