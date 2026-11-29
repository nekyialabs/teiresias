/**
 * Stale-threads daemon (D3).
 *
 * Surfaces threads not updated in N+ days. Stratifies into cooling/stale/graveyard
 * and writes counts + sample IDs to subconscious.living_surface.stale_threads.
 *
 * Cheap — single aggregation query. Runs every tick.
 */

import type { Env } from "../types";
import { dbOf } from "../db";

export interface StaleThreadSnapshot {
  cooling: number;        // 7-14d
  stale: number;          // 14-30d
  graveyard: number;      // 30d+
  samples: { id: string; content: string; age_days: number }[];
}

/** Samples in the snapshot at most. */
export const STALE_SAMPLE_MAX = 5;

type Aged = { id: string; content: string; age_days: number };

/**
 * The oldest of EACH stratum first, then the next oldest of each, up to
 * STALE_SAMPLE_MAX, shown oldest first (item 19, 25 Oct 2026). The five
 * oldest overall are all graveyard whenever the graveyard has five, so a
 * cooling or stale thread was never in the sample. `list` is oldest first.
 */
export function sampleStale(list: Aged[]): Aged[] {
  const strata: Aged[][] = [[], [], []]; // graveyard, stale, cooling
  for (const t of list) strata[t.age_days >= 30 ? 0 : t.age_days >= 14 ? 1 : 2].push(t);
  const picked: Aged[] = [];
  for (let round = 0; picked.length < STALE_SAMPLE_MAX; round++) {
    let any = false;
    for (const s of strata) {
      if (round < s.length && picked.length < STALE_SAMPLE_MAX) { picked.push(s[round]); any = true; }
    }
    if (!any) break;
  }
  return picked.sort((a, b) => b.age_days - a.age_days);
}

/** Thrown when the threads cannot be read (daemon L3). */
export async function computeStaleThreads(env: Env): Promise<StaleThreadSnapshot> {
  const rows = await dbOf(env).many(`
    SELECT id, content,
           EXTRACT(EPOCH FROM (NOW() - updated_at)) / 86400.0 AS age_days
    FROM threads
    WHERE status = 'active'
      AND updated_at < NOW() - INTERVAL '7 days'
    ORDER BY updated_at ASC
  `);
  // A failed read is thrown (round 2, fix 20; daemon L3): the pass is recorded as failed and the snapshot keeps it as not read,
  // where it was stored as "nothing stale".

  const list = (rows as Array<Record<string, unknown>>).map((r) => ({
    id: r.id as string,
    content: r.content as string,
    age_days: Number(r.age_days),
  }));

  let cooling = 0;
  let stale = 0;
  let graveyard = 0;
  for (const t of list) {
    if (t.age_days >= 30) graveyard++;
    else if (t.age_days >= 14) stale++;
    else cooling++;
  }

  // Sample: oldest of each stratum, up to 5 total (sampleStale)
  const samples = sampleStale(list).map((t) => ({
    id: t.id,
    content: t.content.length > 120 ? `${t.content.slice(0, 120)}...` : t.content,
    age_days: Math.round(t.age_days * 10) / 10,
  }));

  return { cooling, stale, graveyard, samples };
}
