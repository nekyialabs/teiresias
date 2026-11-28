/**
 * told_once (0051): what a landing has told a mind once.
 *
 * A telling is keyed by a moment the caller read (ageing: when the mind
 * armed, ageing_armed.armed_at), and claimed in one statement: INSERT ... ON
 * CONFLICT writes the row only when that moment differs from the one told,
 * and returns it only then. Two landings at once tell it once between them.
 * Nothing here is the mind's: a key, two times and the landing.
 */

import type { Env } from "../types";
import { dbOf } from "../db";

/** What this landing tells of: since when (null when the moment has no time). */
export interface Told {
  since: Date | null;
}

/**
 * Claim the telling of `key` for this landing, for a moment the caller read
 * (ageing: when the mind armed, ageing_armed.armed_at): written, and
 * returned, only when `since` differs from the one told, so it is told once
 * per moment, and two landings at once tell it once between them. Null when
 * told already or the claim failed (said in the server log). Never throws.
 */
export async function claimToldSince(env: Env, key: string, since: Date, landingId: number | null): Promise<Told | null> {
  try {
    const row = await dbOf(env).one(`
      INSERT INTO told_once (key, since, landing_id) VALUES ($1, $2::timestamptz, $3)
      ON CONFLICT (key) DO UPDATE SET since = EXCLUDED.since, told_at = NOW(), landing_id = EXCLUDED.landing_id
      WHERE told_once.since IS DISTINCT FROM EXCLUDED.since
      RETURNING since
    `, [key, since.toISOString(), landingId]);
    if (!row) return null;
    const at = row.since == null ? null : row.since instanceof Date ? row.since : new Date(String(row.since));
    return { since: at && Number.isFinite(at.getTime()) ? at : null };
  } catch (e) {
    console.error(`[told_once] ${key} not told: ${e instanceof Error ? e.message : e}`);
    return null;
  }
}
