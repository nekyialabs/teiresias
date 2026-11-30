/**
 * Feel: what reads how the mind is. The mood log row, the weather front and
 * the dormancy clock (feel), and, after the dream, the readings kept on the
 * body of the memory: bond warmth, somatic markers and the drive tick
 * (feelBody). The mood, core affect and modulation they ride on were read
 * with the rest of the tick's basis (../tick-reads readTickBasis) and are in
 * the context.
 *
 * Two functions, not one, because the tick has always run them apart: the
 * rest of the night sits between them (see the order at the top of ../index.ts).
 */

import { readFrontReading } from "../weather-front";
import { runDriveTick } from "../drives";
import { computeBondWarmth } from "../bond-warmth";
import { computeSomaticMarkers } from "../somatic";
import { readTickClock } from "../tick-reads";
import type { TickContext } from "./context";
import { dbOf } from "../../db";

/**
 * Mood log, weather front, dormancy: the first passes of a tick, in this order
 * (the forgetting stage reads the clock).
 */
export async function feel(ctx: TickContext): Promise<void> {
  const { env, now, pass } = ctx;
  const { mood, coreAffect, mindLexicon } = ctx.basis;

  // Mood history — one row per tick, the reading at that tick.
  // No mood read, no row: a reading is never invented for the trend. Under
  // three feelings the reading names no mood (round 2, dashboard #2): its
  // dominant is NULL, never "insufficient data", and signals still says how
  // many feelings it was read from.
  if (mood) await pass("mood_log insert", () => dbOf(env).exec(`
      INSERT INTO mood_log (dominant, valence, arousal, signals, coverage)
      VALUES ($1, $2, $3, $4, $5)
    `, [mood.confidence === "insufficient" ? null : mood.dominantEmotion,
      coreAffect?.valence ?? null,
      coreAffect?.arousal ?? null,
      mood.totalEmotionSignals,
      coreAffect?.coverage ?? null]));

  // Weather front — the homeostat (daemon/weather-front.ts): consecutive
  // calendar days, in the mind's zone, of skewed valence become a named front
  // orient can surface: interoception, not diagnosis. Each day is read from
  // the feelings felt on it (daemon/day-weather.ts).
  // With the mind's front_coverage switch on, the days its floor left out are kept beside the front, so the landing,
  // weather_notice and the dashboard can say them (Ghost's review of #12). A failed pass reads neither.
  const frontReading = await pass("Weather front", () => readFrontReading(env, now, mindLexicon));
  ctx.found.weatherFront = frontReading?.front ?? null;
  ctx.found.frontLeftOut = frontReading ? frontReading.leftOut : null;

  // Dormancy (review item 9, mind_settings.dormancy, on): with no tool use
  // for 7 days the forgetting passes below count active days, leaving the
  // dormant spells out, and the night dreams only on something new. Off, or
  // a mind never dormant, every pass runs the statement it always did.
  // A failed read is a failed pass, and the clock-based
  // forgetting below holds for this tick rather than run on calendar ages.
  ctx.found.clock = await readTickClock(env, now, ctx.passes);
}

/**
 * Bond warmth, somatic markers, drive tick: the readings the dream has not
 * seen. They run after it, and ahead of redolence (consolidate's rise).
 */
export async function feelBody(ctx: TickContext): Promise<void> {
  const { env, now, pass } = ctx;
  const { mindLexicon, coreAffect } = ctx.basis;

  // Bond-warmth precompute — per-person freshness, used by bond.enter facade (R1c)
  ctx.found.bondWarmth = (await pass("Bond warmth", () => computeBondWarmth(env))) ?? [];

  // Somatic markers (L4) — every entity carries how it sits in me, read from the affect stream.
  await pass("Somatic markers", () => computeSomaticMarkers(env, mindLexicon));

  // === Drive layer (DRIVE-LAYER-SPEC §1.3) — the wanting layer's tick.
  // The tick is INTEGRATION, not a redundant refresh: resampling re-anchors
  // each drive's decay under the environment of THIS moment — env moves the
  // attractor between ticks, and without a fresh sample the old anchor
  // lingers. Never "optimize away" or skip casually (port-map pitfall 3).
  // Undefined on failure → the key drops out of the persisted blob; readers
  // see absence, not a stale gauge. A failure means the wanting layer went
  // silent, and runPass says so with console.error.
  ctx.found.drivesGauge = await pass("Drive tick", () => runDriveTick(env, coreAffect, now));
}
