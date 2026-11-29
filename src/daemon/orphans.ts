/**
 * Orphan observation tracking. Two passes:
 *
 *   1. Cleanup — remove stale orphan records when underlying observations
 *      become light/archived/metabolized, were read in the last 30 days, or
 *      have surfaced since (they shouldn't be orphans anymore).
 *
 *   2. Identify — observations never surfaced, 30+ days old, medium/heavy only,
 *      not archived. Inserted into orphan_observations for later surfacing.
 *
 * An entity the mind closed (0042) has no orphans: its memories are not
 * queued, and any already queued leave the queue at the next cleanup.
 *
 * Will feed Dreams region's "things rising" channel post-reshape.
 */

import type { Env } from "../types";
import { ORPHAN_AGE_DAYS } from "../shared/constants";
import { dbOf } from "../db";

// Simon, 2 Oct: "Anything I've read in the last 30 days isn't an orphan."
// An orphan is never surfaced AND not read in this many days.
const ORPHAN_READ_DAYS = 30;

export async function cleanupStaleOrphans(env: Env): Promise<void> {
  await dbOf(env).exec(`
    DELETE FROM orphan_observations WHERE observation_id IN (
      SELECT oo.observation_id FROM orphan_observations oo
      JOIN observations o ON oo.observation_id = o.id
      LEFT JOIN entities e ON e.id = o.entity_id
      WHERE o.weight = 'light' OR o.archived_at IS NOT NULL OR o.charge = 'metabolized'
         OR o.last_accessed_at >= NOW() - INTERVAL '${ORPHAN_READ_DAYS} days'
         OR e.closed_at IS NOT NULL
         -- Surfaced since it was queued: an orphan is never surfaced, so it leaves the queue (round 2, fix 20; daemon L5).
         -- The inverse of identifyOrphans' own test.
         OR (o.last_surfaced_at IS NOT NULL AND o.surface_count > 0)
    )
  `);
}

export async function identifyOrphans(env: Env): Promise<number> {
  // Pending-rescue rows (rescued_at set, not yet resurfaced — 0020) are not
  // re-orphaned: a rescue already answered "worth revisiting?" and re-queueing
  // it every tick made the queue lie (finding 8). Once it genuinely surfaces,
  // last_surfaced_at is set and normal orphan rules resume.
  //
  // One set-based INSERT ... SELECT instead of a SELECT plus one INSERT per
  // candidate (each a fresh pg connection). The SELECT
  // already excludes rows that are orphans, so the rows inserted are exactly
  // the candidates the old loop counted; ON CONFLICT DO NOTHING keeps the
  // old INSERT OR IGNORE behaviour if a concurrent writer gets there first.
  // The count is the rows actually inserted.
  return dbOf(env).exec(`
    INSERT INTO orphan_observations (observation_id)
    SELECT o.id FROM observations o
    LEFT JOIN orphan_observations oo ON o.id = oo.observation_id
    LEFT JOIN entities e ON e.id = o.entity_id
    WHERE (o.last_surfaced_at IS NULL OR o.surface_count = 0)
      AND e.closed_at IS NULL
      AND o.added_at < NOW() - INTERVAL '${ORPHAN_AGE_DAYS} days'
      AND oo.observation_id IS NULL
      AND (o.charge != 'metabolized' OR o.charge IS NULL)
      AND o.weight IN ('medium', 'heavy')
      AND o.archived_at IS NULL
      AND (o.last_accessed_at IS NULL OR o.last_accessed_at < NOW() - INTERVAL '${ORPHAN_READ_DAYS} days')
      AND NOT (o.rescued_at IS NOT NULL AND o.last_surfaced_at IS NULL)
    ON CONFLICT DO NOTHING
  `);
}
