/**
 * The ends of a night link offer, for any two kinds of memory (links rounds 4 and 5).
 *
 * An offer of two observations is read, and always was, from daemon_proposals.from_obs_id and to_obs_id, and those offers are untouched.
 * An offer of any other pair carries `pair_key` (migration 0021) and its ends in `detail.ends`, from first: [{t, id}, {t, id}]. An end
 * that is an observation is also set in from_obs_id / to_obs_id by the writer, so a closed entity still holds the offer and deleting
 * the observation still takes one that was never answered.
 *
 * What is decided here, and nowhere else:
 *   pairKeyOf       the key of a pair: the two ends, "table:id", sorted and joined with "|", so one pair has one key from either side.
 *   offerEndsOf     the ends of an offer row, whichever shape it has (null when it cannot be read).
 *   pairsTaken      which of some pairs must not be offered: offered before (a rejected or accepted offer for good, a pending one while it
 *                   waits, an expired one until LINK_REOFFER_AFTER_DAYS have gone), or linked, or declined as a link.
 */

import { dbOf, type Q } from "../db";
import type { Env } from "../types";
import { LINK_TABLES } from "../shared/constants";
import { canonicalEnd, type Endpoint, type FromTable } from "./links";

/** Oldest an expired offer may be before the pair can be offered again (the same 60 days as an offer of two observations). */
export const LINK_REOFFER_AFTER_DAYS = 60;

/** "journals:12", the way an end is written in a pair key. */
export const endKey = (e: Endpoint): string => `${e.table}:${e.id}`;

/** The key of a pair: the same whichever end is first. Ends are made canonical here, so "07" and "7" are one memory. */
export function pairKeyOf(a: Endpoint, b: Endpoint): string {
  return [endKey(canonicalEnd(a)), endKey(canonicalEnd(b))].sort().join("|");
}

/** An end from {t, id}, or null for anything that is not a kind of memory a link may name. */
export function endFromDetail(v: unknown): Endpoint | null {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const t = typeof o.t === "string" ? o.t : "";
  const id = typeof o.id === "string" || typeof o.id === "number" ? String(o.id) : "";
  if (!id || !(LINK_TABLES as readonly string[]).includes(t)) return null;
  return { table: t as FromTable, id };
}

/** The ends of an offer, from first, or null when it cannot be read (no ids, nothing in detail). */
export function offerEndsOf(row: { from_obs_id?: unknown; to_obs_id?: unknown; detail?: unknown }): [Endpoint, Endpoint] | null {
  let d: unknown = row.detail;
  if (typeof d === "string") {
    try { d = JSON.parse(d); } catch { d = null; }
  }
  const ends = (d as { ends?: unknown } | null)?.ends;
  if (Array.isArray(ends) && ends.length === 2) {
    const a = endFromDetail(ends[0]);
    const b = endFromDetail(ends[1]);
    return a && b ? [a, b] : null;
  }
  const a = Number(row.from_obs_id);
  const b = Number(row.to_obs_id);
  if (!Number.isInteger(a) || !Number.isInteger(b)) return null;
  return [{ table: "observations", id: String(a) }, { table: "observations", id: String(b) }];
}

/**
 * Of these pairs, the keys that must not be offered: a link offer for the pair exists and is not an expiry old enough to ask again, or
 * the pair is linked already (a live link, or one the mind declined: a no stays a no). With `kind`, only a link of that kind counts (an
 * event's part_of offer is not stopped by some other kind of link between the two).
 */
export async function pairsTaken(env: Env | Q, pairs: Array<[Endpoint, Endpoint]>, kind?: string): Promise<Set<string>> {
  const out = new Set<string>();
  if (!pairs.length) return out;
  const db: Q = "one" in env ? env : dbOf(env);
  const ends = pairs.map(([a, b]) => [canonicalEnd(a), canonicalEnd(b)] as const);
  const keys = ends.map(([a, b]) => pairKeyOf(a, b));
  const offered = await db.many(`
    SELECT DISTINCT pair_key FROM daemon_proposals
    WHERE proposal_type = 'link' AND pair_key = ANY($1::text[])
      AND NOT (status = 'expired' AND resolved_at < NOW() - make_interval(days => $2))
  `, [keys, LINK_REOFFER_AFTER_DAYS]);
  for (const r of offered as Array<Record<string, unknown>>) out.add(String(r.pair_key));
  const linked = await db.many(`
    SELECT k.key FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[]) AS k(key, ft, fi, tt, ti)
    WHERE EXISTS (
      SELECT 1 FROM memory_links ml
      WHERE NOT ml.shadow AND ml.status IN ('proposed', 'confirmed', 'declined')
        AND ($6::text IS NULL OR ml.kind = $6::text)
        AND ((ml.from_table = k.ft AND ml.from_id = k.fi AND ml.to_table = k.tt AND ml.to_id = k.ti)
          OR (ml.from_table = k.tt AND ml.from_id = k.ti AND ml.to_table = k.ft AND ml.to_id = k.fi))
    )
  `, [keys, ends.map(([a]) => a.table), ends.map(([a]) => a.id), ends.map(([, b]) => b.table), ends.map(([, b]) => b.id), kind ?? null]);
  for (const r of linked as Array<Record<string, unknown>>) out.add(String(r.key));
  return out;
}
