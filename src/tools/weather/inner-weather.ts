/**
 * handleMindInnerWeather — current felt atmosphere.
 *
 * Composes actual weather (via getCurrentWeather), time-of-day energy,
 * thread workload (high priority / total active), recent emotional
 * observations, and heavy 24h items into a mood palette. The mind's
 * "what does it feel like right now" snapshot.
 *
 * Read by weather_notice (below it, tools/weather/notice.ts) and by the
 * Observatory's endpoint (http/handlers/inner-weather.ts).
 *
 * innerWeatherResult is the reading itself, so weather_notice v2 (phase 3
 * step 10, tools/weather/notice.ts) can add to it without asking the sky twice.
 */

import type { Env } from "../../types";
import { WEATHER_MOODS, getCurrentWeather, tempSuffix } from "../../shared/weather-api";
import { getRelativeTime, getTimeOfDayContext, mindTimeZone } from "../../shared/time";
import { MOOD_STALE_HOURS } from "../../shared/constants";
import { getSubconsciousState } from "../../daemon/state";
import { moodWord } from "../../daemon/mood";
import { HEALTH_MOOD_TOO_FEW, HEALTH_MOOD_UNAVAILABLE } from "../../voice/health";
import { dbOf } from "../../db";
import { isPressing, priorityOrderSql } from "../../memory/thread-areas";

export async function handleMindInnerWeather(env: Env): Promise<string> {
  try {
    return JSON.stringify(await innerWeatherResult(env), null, 2);
  } catch (error) {
    return JSON.stringify({ error: String(error) });
  }
}

/** The reading handleMindInnerWeather prints. Throws where it would print an error. */
export async function innerWeatherResult(env: Env): Promise<Record<string, any>> {
  // Get actual weather
  const weather = await getCurrentWeather(env);
  const timeCtx = getTimeOfDayContext(mindTimeZone(env));

  const atmosphere = weather.atmosphere;
  // No weather read (no place set, or the lookup failed): it lends the palette nothing, and is not said as one.
  const weatherMood = atmosphere === null ? null : WEATHER_MOODS[atmosphere] ?? null;

  // Get threads for workload context
  const threads = await dbOf(env).many(`SELECT priority, COUNT(*) as count FROM threads
     WHERE status = 'active' GROUP BY priority`);

  // COUNT(*) is int8, which pg hands over as a string: summed raw, 1 + 3
  // threads read as "013" and made the palette "full" (review 2026-09-29
  // item 12a). Number() here; a global type parser would change JSON elsewhere.
  // High and above (urgent, critical): one order for every reader (memory/thread-areas.ts).
  const highPriority = threads.filter((r: any) => isPressing(r.priority)).reduce((sum: number, r: any) => sum + (Number(r.count) || 0), 0);
  const totalActive = threads.reduce((sum: number, r: any) => sum + (Number(r.count) || 0), 0);

  // Get high priority thread content
  const pressingThreads = await dbOf(env).many(`SELECT content, thread_type FROM threads
     WHERE status = 'active' AND priority IN ('high', 'urgent', 'critical') ORDER BY ${priorityOrderSql()}, created_at DESC, id LIMIT 3`);

  const pressing = pressingThreads.map((t: any) => ({
    content: String(t.content).slice(0, 100),
    type: t.thread_type
  }));

  // Get recent emotional observations
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const recentEmotional = await dbOf(env).many(`SELECT o.content FROM observations o
     WHERE o.context = 'emotional-processing' AND o.added_at > $1
     ORDER BY o.added_at DESC LIMIT 3`, [cutoff]);

  const emotionalContent = recentEmotional.map((r: any) =>
    String(r.content).slice(0, 80)
  );

  // Get heavy observations from last 24h
  const heavyObs = await dbOf(env).one(`SELECT COUNT(*) as count FROM observations WHERE weight = 'heavy' AND added_at > $1`, [cutoff]) as {count: number} | null;

  // Build mood palette
  const palette = new Set<string>();
  weatherMood?.textures.slice(0, 2).forEach(t => palette.add(t));
  timeCtx.textures.slice(0, 1).forEach(t => palette.add(t));

  if (highPriority > 0) palette.add("weighted");
  if (totalActive > 5) palette.add("full");

  // The inner reading is the daemon's mood; the sky's energy is reported
  // separately as weather_energy. They were once the same field.
  const inner = await getSubconsciousState(env).catch(() => null);
  const innerMood = moodWord(inner?.mood);
  // No mood word: a failed read, or a reading of too few feelings, is said in mind_health's words, never left as a bare
  // null that reads as nothing felt (issue #19).
  const noMoodNote = innerMood ? null
    : inner?.mood_unavailable ? HEALTH_MOOD_UNAVAILABLE
    : inner?.mood ? HEALTH_MOOD_TOO_FEW
    : null;
  // The response is timestamped now; the mood is not. Say when it's from.
  const moodAt = inner?.as_of ? new Date(inner.as_of) : null;
  const moodAsOf = moodAt && Number.isFinite(moodAt.getTime()) ? moodAt : null;
  const moodStale = moodAsOf ? (Date.now() - moodAsOf.getTime()) / 3_600_000 > MOOD_STALE_HOURS : false;

  const result: Record<string, any> = {
    timestamp: new Date().toISOString(),
    conditions: {
      weather: typeof weather.temp_f === "number" ? `${atmosphere} (${weather.temp_f}${tempSuffix(weather)})` : atmosphere,
      location: weather.location,
      time: timeCtx.period,
      time_energy: timeCtx.energy,
      active_threads: totalActive,
      high_priority: highPriority,
      heavy_observations_24h: Number(heavyObs?.count) || 0,
      dominant_emotion: innerMood,
      mood_as_of: innerMood && moodAsOf ? moodAsOf.toISOString() : null,
      mood_age: innerMood && moodAsOf ? getRelativeTime(moodAsOf, mindTimeZone(env)) : null,
      ...(innerMood && moodStale ? { mood_note: "last reading before the gap, not now" } : {}),
      ...(noMoodNote ? { mood_note: noMoodNote } : {}),
    },
    mood_palette: Array.from(palette),
    weather_energy: weatherMood?.energy ?? null,
    guidance: `Textures present: ${Array.from(palette).join(", ")}`
  };

  // Only include if there's data
  if (pressing.length > 0) {
    result.pressing = pressing;
  }
  if (emotionalContent.length > 0) {
    result.recent_emotional = emotionalContent.slice(0, 2);
  }

  // Debug: include raw weather data
  if (weather.error || weather.weather_code !== undefined) {
    result.weather_debug = {
      code: weather.weather_code,
      temp: weather.temp_f,
      error: weather.error
    };
  }

  return result;
}
