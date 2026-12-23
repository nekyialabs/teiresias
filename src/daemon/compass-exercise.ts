/**
 * Compass-exercise daemon (D4).
 *
 * For each compass row, classify how recently it was asserted/refused/held
 * (all three set last_asserted_at; a hold only since 27 Nov 2026):
 *   - fresh        — last_asserted_at within 30d
 *   - stale        — 30-90d
 *   - unexercised  — 90d+
 *   - never        — no stamp at all (an older row, from before rows were
 *                    stamped when named): never asserted, not "90d+" (round 2,
 *                    fix 20; daemon L1)
 *
 * Stores counts + unexercised IDs in subconscious.living_surface.compass_exercise.
 *
 * Cadence note: compass state changes slowly. Could run less often, but
 * cheap enough to fire every tick. Tune by observation.
 */

import type { Env } from "../types";
import { dbOf } from "../db";

export interface CompassExerciseSnapshot {
  fresh: number;
  stale: number;
  unexercised: number;
  /** Rows with no assertion stamp; absent from a snapshot before round 2 (they were counted as unexercised). */
  never?: number;
  unexercised_ids: number[];
}

/** One bucketing for the night's count and /api/compass, over a compass row's columns. */
export const COMPASS_FRESHNESS_SQL = `CASE
        WHEN last_asserted_at IS NULL THEN 'never'
        WHEN last_asserted_at > NOW() - INTERVAL '30 days' THEN 'fresh'
        WHEN last_asserted_at > NOW() - INTERVAL '90 days' THEN 'stale'
        ELSE 'unexercised'
      END`;

/** Thrown when the compass cannot be read, so the pass is recorded as failed, never stored as an empty compass (daemon L3). */
export async function computeCompassExercise(env: Env): Promise<CompassExerciseSnapshot> {
  const rows = await dbOf(env).many(`SELECT id, ${COMPASS_FRESHNESS_SQL} AS bucket FROM compass ORDER BY id`);

  let fresh = 0, stale = 0, unexercised = 0, never = 0;
  const unexercisedIds: number[] = [];
  for (const r of rows as Array<Record<string, unknown>>) {
    const bucket = r.bucket as string;
    if (bucket === "fresh") fresh++;
    else if (bucket === "stale") stale++;
    else if (bucket === "never") never++;
    else {
      unexercised++;
      unexercisedIds.push(r.id as number);
    }
  }

  return { fresh, stale, unexercised, never, unexercised_ids: unexercisedIds.slice(0, 10) };
}
