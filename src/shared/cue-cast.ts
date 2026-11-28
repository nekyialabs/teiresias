/**
 * The cue's cast: how its candidates are weighed before the gate sees them (docs/cue.md, "The cast").
 *
 * Two small things, both about which memories are in the list and in what order, neither about the message:
 *
 *   journals   a mind chooses how many journals the cast may hold (mind_settings 'cue_journals', a JSON string):
 *              "capped" (the default) lets at most one journal stand among any four candidates in a row, "all" does not
 *              cap, "none" leaves journals out and casts observations only. Journals are not filtered by their tags: a
 *              routine journal (a morning grounding and the like) often holds a lived moment, so what is capped is how
 *              many journals there are, never which.
 *   commonness a memory that sits close to very many others (a list, a policy note) matches almost any message. The cue
 *              ranks its cosine-bearing candidates by cosine - lambda * (hub - median hub): see cue-defaults.ts and
 *              daemon/cue-hubs.ts for how a hub is made. A candidate with no hub counts as the median.
 *
 * The pure parts are here (capJournals, rerankByHub, parseJournalsMode) so the tests and the recall harness use the
 * code the cue uses. The two reads (the setting, the hubs) are readCueJournals and readHubs.
 */

import { dbOf } from "../db";
import type { Env } from "../types";
import { errClass } from "./err-class";
import { readMindSettingJson } from "./mind-settings";
import { settleBelow } from "./newer-first";
import {
  CUE_JOURNALS_DEFAULT, CUE_JOURNALS_MODES, CUE_JOURNALS_PER_WINDOW, CUE_JOURNALS_WINDOW, type CueJournalsMode,
} from "./cue-defaults";

const AS_OF = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})?)?$/;

/**
 * An `as_of` as an ISO timestamp, or null when it is not one. Strict: an ISO 8601 date ("2026-10-14") or timestamp
 * ("2026-10-14T09:30:00Z", "2026-10-14T09:30:00.250+01:00"; no zone means UTC), with a real calendar day, a year from 1 to 9999
 * (also after the zone is applied), and nothing else: "2026-02-30", "last spring", "10/14/2026" and "99999-01-01" are not.
 */
export function parseAsOf(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const m = AS_OF.exec(raw.trim());
  if (!m) return null;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const [hour, minute, second] = [Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0)];
  if (year < 1 || month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59 || second > 59) return null;
  const when = new Date(0);
  when.setUTCFullYear(year, month - 1, day);
  if (when.getUTCMonth() !== month - 1 || when.getUTCDate() !== day) return null;
  when.setUTCHours(hour, minute, second, 0);
  const zone = m[7];
  if (zone && zone !== "Z") {
    const [zh, zm] = [Number(zone.slice(1, 3)), Number(zone.slice(4, 6))];
    if (zh > 23 || zm > 59) return null;
    when.setTime(when.getTime() - (zone[0] === "-" ? -1 : 1) * (zh * 60 + zm) * 60_000);
  }
  const fraction = /\.(\d{1,9})/.exec(raw);
  if (fraction) when.setUTCMilliseconds(Number(fraction[1].padEnd(3, "0").slice(0, 3)));
  const y = when.getUTCFullYear();
  if (y < 1 || y > 9999) return null;
  return when.toISOString();
}

/** A stored value as a mode: one of the three words, else the default (a junk row is the house's choice, not a failure). */
export function parseJournalsMode(raw: unknown): CueJournalsMode {
  return typeof raw === "string" && (CUE_JOURNALS_MODES as readonly string[]).includes(raw) ? (raw as CueJournalsMode) : CUE_JOURNALS_DEFAULT;
}

/**
 * The mind's choice. A missing row or a junk value is the default, and so is a read that fails: the setting only shapes the cast, it
 * is never a reason for the cue to fail, so the failure is logged by its class alone and the default is used.
 */
export async function readCueJournals(env: Env): Promise<CueJournalsMode> {
  try {
    return parseJournalsMode(await readMindSettingJson<unknown>(env, "cue_journals"));
  } catch (e) {
    console.error(`[cue] cue_journals not read (${errClass(e)}); using ${CUE_JOURNALS_DEFAULT}`);
    return CUE_JOURNALS_DEFAULT;
  }
}

export interface Capped<T> {
  kept: T[];
  /** The journals the mode left out, in rank order. */
  dropped: T[];
}

/**
 * The candidates the mode lets through, in rank order. "capped": walking the list best first, a journal is kept only if
 * none of the last (window - per window) kept candidates is a journal, so among any four candidates in a row of what is
 * kept there is at most one. An observation is never dropped. Ranks are not renumbered: the gate's window is the ranks
 * the search gave, and a dropped journal leaves its place empty rather than moving a lower candidate up into it.
 */
export function capJournals<T extends { rank: number }>(
  candidates: readonly T[], kindOf: (c: T) => "observation" | "journal", mode: CueJournalsMode,
  /**
   * `fits`: whether a candidate could be shown at all (it passes the gate's bars). Only a journal that fits counts toward the
   * cap, and only one that fits can be dropped by it: a weak journal that could never be a line neither crowds out a strong
   * one nor is itself dropped (it stays, and the gate says no to it as it always did). Left out, every journal fits.
   * `strongest`: the best candidate that fits. It is never dropped by the cap, and a weaker journal that fits and stands just
   * before it gives way instead, so the cap still holds. ("none" is the mind's own choice of observations only, and drops all.)
   */
  options: { fits?: (c: T) => boolean; strongest?: T | null } = {},
): Capped<T> {
  const ordered = [...candidates].sort((a, b) => a.rank - b.rank);
  if (mode === "all") return { kept: ordered, dropped: [] };
  const fits = options.fits ?? (() => true);
  const counts = (c: T): boolean => kindOf(c) === "journal" && fits(c);
  const kept: T[] = [];
  const dropped: T[] = [];
  for (const c of ordered) {
    if (kindOf(c) === "observation") { kept.push(c); continue; }
    if (mode === "none") { dropped.push(c); continue; }
    if (!fits(c)) { kept.push(c); continue; }
    if (c === options.strongest) { kept.push(c); continue; }
    const back = kept.slice(-(CUE_JOURNALS_WINDOW - CUE_JOURNALS_PER_WINDOW));
    const crowded = back.filter(counts).length >= CUE_JOURNALS_PER_WINDOW;
    (crowded ? dropped : kept).push(c);
  }
  // The strongest was let in whatever stood before it: a weaker counted journal within the three places before it gives way.
  let at = kept.indexOf(options.strongest as T);
  if (mode === "capped" && options.strongest && at >= 0 && counts(options.strongest)) {
    for (let i = Math.max(0, at - (CUE_JOURNALS_WINDOW - CUE_JOURNALS_PER_WINDOW)); i < at; i++) {
      if (counts(kept[i])) { dropped.push(kept[i]); kept.splice(i, 1); i--; at--; }
    }
    dropped.sort((a, b) => a.rank - b.rank);
  }
  return { kept, dropped };
}

export interface HubReading {
  /** The mind's median hub, or null when no hub has been computed yet. */
  median: number | null;
  /** The hubs of the vectors asked for that have one (a memory checked and found to have no neighbour has none). */
  hubs: Map<string, number>;
  /** When the night pass last computed hubs (hub_run.computed_at, ISO), or null. The hubs are as of the last night, never rewound by as_of. */
  computedAt?: string | null;
}

/** The hubs of these vectors and the median, in one statement. A mind with no hubs yet reads { median: null, hubs: empty }. */
export async function readHubs(env: Env, vectorIds: readonly string[]): Promise<HubReading> {
  const rows = await dbOf(env).many<{ median: number | null; computed_at: Date | string | null; embedding_id: string | null; hub: number | null }>(
    `SELECT r.median, r.computed_at, h.embedding_id, h.hub
       FROM (SELECT 1) one
       LEFT JOIN hub_run r ON r.id = 1
       LEFT JOIN embedding_hubs h ON h.embedding_id = ANY($1::text[])`,
    [[...vectorIds]],
  );
  const hubs = new Map<string, number>();
  let median: number | null = null;
  let computedAt: string | null = null;
  for (const r of rows) {
    if (r.median !== null && r.median !== undefined) median = Number(r.median);
    if (r.computed_at) computedAt = new Date(r.computed_at).toISOString();
    if (r.embedding_id && r.hub !== null && r.hub !== undefined) hubs.set(r.embedding_id, Number(r.hub));
  }
  return { median, hubs, computedAt };
}

/** readHubs, as an addition that is never a way for the cue to fail: a read that fails is logged by its class only and the order stays as it was. */
export async function readHubsOrNone(env: Env, vectorIds: readonly string[]): Promise<HubReading> {
  try {
    return await readHubs(env, vectorIds);
  } catch (e) {
    console.error(`[cue] commonness not read (${errClass(e)}); left as ranked`);
    return { median: null, hubs: new Map(), computedAt: null };
  }
}

export interface Weighed<T> {
  item: T;
  /** Its place after the reorder (the ranks of the cosine-bearing candidates are shuffled among themselves). */
  rank: number;
  /** The hub it was weighed with: its own, or the median when it has none. Null when no hub exists for this mind. */
  commonness: number | null;
  /** cosine - lambda * (hub - median), or null for a candidate with no cosine (a word match). */
  adjusted: number | null;
}

/**
 * The candidates with commonness weighed in: each cosine-bearing candidate has the number  cosine - lambda * (hub - median)
 * (CSLS-style), and a candidate goes below a later one only when that number is what decides it: the later one has no higher
 * cosine of its own but a higher weighed number. Everywhere else the order the search gave stands (the fused order, which
 * puts a word-lane hit that a pure cosine order would bury where it was), so with every hub at the median, or lambda 0, nothing
 * moves; and a generic row sits below a specific one of an equal cosine. The cosine-bearing candidates are settled among
 * themselves (newer-first's settleBelow) and take the places the cosine-bearing ones had; a word match with no cosine keeps
 * its own place, so which places the gate can see never changes, only who stands in them. With no median (no hub computed
 * yet) nothing moves.
 */
export function rerankByHub<T extends { rank: number; cosine: number | null; vectorId: string }>(
  items: readonly T[], reading: HubReading, lambda: number,
): Weighed<T>[] {
  const median = reading.median;
  const weigh = (item: T): Weighed<T> => {
    if (median === null) return { item, rank: item.rank, commonness: null, adjusted: null };
    const hub = reading.hubs.get(item.vectorId) ?? median;
    return { item, rank: item.rank, commonness: hub, adjusted: item.cosine === null ? null : item.cosine - lambda * (hub - median) };
  };
  const weighed = items.map(weigh);
  if (median === null || lambda === 0) return weighed;
  const scored = weighed.filter((w) => w.adjusted !== null).sort((a, b) => a.item.rank - b.item.rank);
  const places = scored.map((w) => w.item.rank);
  const yields = new Map<string, string[]>();
  scored.forEach((a, i) => {
    const over = scored.slice(i + 1)
      .filter((b) => b.item.cosine! <= a.item.cosine! && b.adjusted! > a.adjusted!)
      .map((b) => b.item.vectorId);
    if (over.length) yields.set(a.item.vectorId, over);
  });
  settleBelow(scored, (w) => w.item.vectorId, yields).forEach((w, i) => { w.rank = places[i]; });
  return weighed;
}
