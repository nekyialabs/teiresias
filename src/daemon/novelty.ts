/**
 * Novelty + charge progression. Three passes:
 *
 *   1. recalcNoveltyScores — idempotent recalculation:
 *      novelty = GREATEST(weight_floor, LEAST(1.0, base_decay + time_recovery - age_penalty))
 *      base_decay = 1.0 - (surface_count * decay_rate_by_weight)
 *      time_recovery = MIN(cap, days_since_last_surfaced * rate) — only if previously surfaced
 *      age_penalty = MIN(cap, days_since_added * rate) — only if NEVER surfaced
 *
 *   2. progressCharge — fresh → active (2+ surfaces) → processing (5+ surfaces or 30d+2 sits).
 *
 *   The unaccessed penalty — a flat ACCESS_DECAY_PENALTY off observations 30d+ old with zero accesses, part
 *      of the recalc's formula (unaccessedPenaltySql). It used to be a third pass, run on top of the score the
 *      recalc had just written: every tick the recalc put the penalty back and the decay took it off again, so
 *      about half of all live rows were rewritten twice a tick for the same number (27 Nov 2026, the
 *      optimisation plan's A3). Folded in, each score is the number the two passes left, written once, and only
 *      when it changes. The penalty stays flat (the minds, 27 Nov: keep it flat).
 *
 * Both are idempotent — running them N times produces the same result as running once.
 */

import type { Env } from "../types";
import {
  NOVELTY_FLOORS,
  NOVELTY_DECAY_RATES,
  NOVELTY_TIME_RECOVERY_RATE,
  NOVELTY_TIME_RECOVERY_CAP,
  NOVELTY_AGE_DECAY_RATE,
  NOVELTY_AGE_DECAY_CAP,
  ACCESS_DECAY_PENALTY,
  ACCESS_DECAY_AGE_DAYS,
  ACCESS_DECAY_FLOORS,
} from "../shared/constants";
import { activeAgeDaysSql, cutoffSql, type ActiveClock } from "./dormancy";
import { dbOf } from "../db";

export async function recalcNoveltyScores(env: Env, clock?: ActiveClock): Promise<void> {
  // Pending-rescue rows (rescued_at set, not yet resurfaced — 0020) are held
  // out of the recalc: a deliberate rescue pins novelty at 1.0 until the
  // observation genuinely surfaces, otherwise this idempotent pass flattens
  // the rescue within one tick (finding 8).
  // The target value, written once and used twice: as the SET and as the
  // change filter. Most live rows sit at a clamp (1.0 ceiling, weight floor,
  // or a capped recovery/penalty), so rewriting them every tick was pure
  // churn — a new row version per observation per tick, for the same number.
  // Skipping rows already at their value leaves every result identical.
  // NOW() is the statement's transaction time, so both uses agree exactly.
  // The ::double precision cast makes the comparison the same rounding the
  // assignment to the float8 column does.
  // The never-surfaced age penalty counts active days (./dormancy): a
  // dormant spell does not age a memory. With no clock, or none paused, the
  // expressions are the text they always were.
  const ageGrace = cutoffSql(clock, 7, "NOW() - INTERVAL '7 days'");
  const ageDays = activeAgeDaysSql(clock, 'added_at', 'EXTRACT(EPOCH FROM (NOW() - added_at)) / 86400.0');
  const target = `GREATEST(
      CASE weight
        WHEN 'heavy' THEN ${NOVELTY_FLOORS.heavy}
        WHEN 'medium' THEN ${NOVELTY_FLOORS.medium}
        ELSE ${NOVELTY_FLOORS.light}
      END,
      LEAST(1.0,
        (1.0 - COALESCE(surface_count, 0) *
          CASE weight
            WHEN 'heavy' THEN ${NOVELTY_DECAY_RATES.heavy}
            WHEN 'medium' THEN ${NOVELTY_DECAY_RATES.medium}
            ELSE ${NOVELTY_DECAY_RATES.light}
          END)
        + CASE
            WHEN last_surfaced_at IS NOT NULL
            THEN LEAST(${NOVELTY_TIME_RECOVERY_CAP},
              EXTRACT(EPOCH FROM (NOW() - last_surfaced_at)) / 86400.0 * ${NOVELTY_TIME_RECOVERY_RATE})
            ELSE 0
          END
        - CASE
            WHEN last_surfaced_at IS NULL
              AND added_at < ${ageGrace}
            THEN LEAST(${NOVELTY_AGE_DECAY_CAP},
              ${ageDays} * ${NOVELTY_AGE_DECAY_RATE})
            ELSE 0
          END
      )
    )`;
  const score = unaccessedPenaltySql(target, clock);
  await dbOf(env).exec(`
    UPDATE observations
    SET novelty_score = ${score}
    WHERE archived_at IS NULL
      AND (charge != 'metabolized' OR charge IS NULL)
      AND NOT (rescued_at IS NOT NULL AND last_surfaced_at IS NULL)
      AND novelty_score IS DISTINCT FROM (${score})::double precision
  `);
}

/**
 * The unaccessed penalty on a recalculated score (`target`, the formula's SQL): ACCESS_DECAY_PENALTY off an
 * observation 30 days old on the forgetting clock (./dormancy: a dormant spell is not counted) that was never
 * accessed, and neither read nor surfaced in those 30 days, when the score is above 0.3; never below its weight's
 * ACCESS_DECAY_FLOORS. Exactly the arithmetic the old decayUnaccessed pass did on the score the recalc had just
 * stored: the score as a float8 first (the column's rounding), then the subtraction.
 */
export function unaccessedPenaltySql(target: string, clock?: ActiveClock): string {
  const ago = cutoffSql(clock, ACCESS_DECAY_AGE_DAYS, `NOW() - INTERVAL '${ACCESS_DECAY_AGE_DAYS} days'`);
  const stored = `(${target})::double precision`;
  return `CASE
      WHEN COALESCE(access_count, 0) = 0
        AND (last_accessed_at IS NULL OR last_accessed_at < ${ago})
        AND (last_surfaced_at IS NULL OR last_surfaced_at < ${ago})
        AND added_at < ${ago}
        AND ${stored} > 0.3
      THEN GREATEST(
        CASE weight WHEN 'heavy' THEN ${ACCESS_DECAY_FLOORS.heavy} WHEN 'medium' THEN ${ACCESS_DECAY_FLOORS.medium} ELSE ${ACCESS_DECAY_FLOORS.light} END,
        ${stored} - ${ACCESS_DECAY_PENALTY}
      )
      ELSE ${stored}
    END`;
}

export async function progressCharge(env: Env): Promise<void> {
  // fresh -> active: system has engaged with this observation (surfaced 2+ times)
  await dbOf(env).exec(`
    UPDATE observations SET charge = 'active'
    WHERE charge = 'fresh'
      AND COALESCE(surface_count, 0) >= 2
      AND archived_at IS NULL
  `);

  // active -> processing: deeply familiar or sat with multiple times
  await dbOf(env).exec(`
    UPDATE observations SET charge = 'processing'
    WHERE charge = 'active'
      AND (
        COALESCE(surface_count, 0) >= 5
        OR (added_at < NOW() - INTERVAL '30 days' AND COALESCE(sit_count, 0) >= 2)
      )
      AND archived_at IS NULL
  `);
}
