/**
 * The "Closest" block of mind_search (search plan 2026-10-11, step 5).
 *
 * The test found the best answer (a thread, 76%) listed last, because the
 * sections come in a fixed order by kind. A search opens
 * with the top SEARCH_CLOSEST_SHOWN results across every kind the call
 * already fetched, ranked by each one's OWN cosine to the query. Not by the
 * composite: that mixes recency, importance and access, which only memories
 * have, so it is not comparable across kinds.
 *
 * Rules, the same in both texts (search.ts):
 *   - Nothing is fetched for it. The caller hands over what it already has,
 *     after its own filters; Closest draws only from what passed them.
 *   - A candidate without a cosine of its own (a word-only hit, marked
 *     wordMatch) is not one: it has no similarity to rank by.
 *   - Fewer than SEARCH_CLOSEST_MIN candidates: no block (a "closest of one"
 *     says nothing the section below does not).
 *   - Provenance travels with the line: a told, read or derived row, an
 *     archived or superseded one, carries the same tags its section gives it
 *     (`tags`), and a derived row (the daemon's reading) is labelled so and
 *     held to the same cap as its section, never passed off as a memory.
 *   - A mind that is armed for ageing is told of a quiet belief it is shown:
 *     the caller adds the vector ids of the lines printed (closestShownIds)
 *     to what it reports as rendered.
 *   - Showing a result here does not count as an access, and neither does
 *     a section's (since 25 Oct mind_search writes no access at all:
 *     search.ts). A result that appears only in Closest is not bumped.
 *   - Entity named (search-entity.ts): the questions that
 *     name an entity ("who is Wren to me") are the ones where the memories
 *     filed under it sit a few places down by cosine. If none of them is among
 *     the three nearest, the nearest one (not superseded) among those the call fetched
 *     takes the third seat, tagged ENTITY_NAMED_TAG so the line does not
 *     pass for a nearest-three by cosine. The caller names which vector ids
 *     are the named entity's; without them the block is exactly as above.
 *     Record first picks the pool first, so a
 *     derived row never takes the named seat nor stands in the top three.
 *   - Record first: a candidate marked
 *     `derived` (a dream or a daemon-derived row, search.ts isDerivedRow) is
 *     left out of the top SEARCH_CLOSEST_SHOWN when the other candidates can
 *     make a block of their own (at least SEARCH_CLOSEST_MIN of them). With
 *     fewer, no block is made while any other candidate exists (a "closest of
 *     one" says nothing, and the derived rows must not stand in for it); with
 *     none other, the derived ones are shown as before. They stay in their
 *     sections whatever happens here.
 *   - Archived demotion: a candidate the
 *     section ranked down as archived (`demoted`) is ranked here by its cosine less the cosine gap
 *     the composite's demotion is worth (archivedDemotion / alpha, 0.30), so it no longer heads
 *     the block (Simon, 11 Oct 2026: #159, archived, first
 *     on a "right now" question). The number shown is still its own cosine, with
 *     the section's [archived, ranked down] tag.
 *   - Sinking is not vanishing (item 10, 25 Oct 2026; Simon): the demotion ranks an archived
 *     candidate down, but an archived candidate that leads the best LIVE candidate of the pool clearly
 *     (by at least half the demotion's gap: see sunkSeats) keeps a line: it takes the last line that is
 *     not the top one nor the entity-named one, still tagged as the section tags it. One decision,
 *     over one pool (every kind, with record first), is taken by the caller and handed to this block and
 *     to the Memories section alike (opts.sunk), so the two cannot disagree. A query whose only relevant
 *     memory is an archived one still shows it; one that has a fresh memory about as near does not.
 *   - The current fact before the one it replaced (shared/newer-first.ts): among the lines of the block, an older line the
 *     mind's own record says a newer one overtook is placed below it (opts.yields). The same lines, in another order.
 *   - It is added above the sections and takes nothing out of them. An item
 *     in Closest is still in its section (unless the composite or a section
 *     cap left it out of the section, where Closest is then the only place it
 *     shows).
 */

import { scoreText } from "../../shared/hybrid-search";
import { settleBelow, type Yields } from "../../shared/newer-first";
import { BASELINE_THRESHOLDS } from "../../shared/thresholds";
import {
  SEARCH_CLOSEST_SCALE, ENTITY_NAMED_TAG, SEARCH_CLOSEST_KIND, SEARCH_CLOSEST_HEADING, SEARCH_CLOSEST_ROW, SEARCH_TAG_SUPERSEDED,
  SEARCH_REF_OBS, SEARCH_REF_JOURNAL_TITLED, SEARCH_REF_JOURNAL, SEARCH_REF_DREAM, SEARCH_REF_DREAM_ID,
} from "../../voice/memory";
import { oneLine } from "../../shared/text";
import type { ClosestKind } from "../../shared/constants";

/** How many Closest shows, and how many candidates with a cosine it needs before it shows at all. */
export const SEARCH_CLOSEST_SHOWN = 3;
export const SEARCH_CLOSEST_MIN = 2;
/** The one-line preview, as the nested lines of the sections keep it. */
const SEARCH_CLOSEST_PREVIEW = 160;

export interface ClosestCandidate {
  kind: ClosestKind;
  /** How the section names it, so a mind can act on it: 'obs #12', 'event #3', a thread id, a spine section, 'dream 2026-09-20', 'img-7'. */
  ref: string;
  /** The vector id of what it is (obs-1-2, thread-..., identity-7): what the ageing line is looked up by. */
  vectorId: string;
  /** The section's own provenance tags, each with its leading space: ' [told by Sam · heard 22 Sep 2026] [archived]'. */
  tags?: string;
  /** Its own cosine to the query, 0..1. Never a composite, never a stand-in. */
  cosine: number;
  preview: string;
  /** A dream or a daemon-derived row (see the header). */
  derived?: true;
  /** Archived and ranked down by the archived demotion: ranked here by cosine less archivedDemotion / alpha (see the header). */
  demoted?: true;
}

/** The options the block takes. */
export interface ClosestOptions {
  /** The vector ids that keep a line though the demotion sank them (sunkSeats): decided once by the caller; without it, decided here. */
  sunk?: readonly string[];
  /** The vector ids of the observations filed under an entity the query names. */
  named?: ReadonlySet<string>;
  /** The cosine gap an archived demotion is worth in the model's units (thresholds.closestArchivedGap); the baseline's without it. */
  archivedGap?: number;
  /**
   * Which vector ids go below which (shared/newer-first.ts): an older line the mind's own record says a newer one overtook
   * is placed below that one when both are among the lines. Only the order of the lines changes, never which are shown.
   */
  yields?: Yields;
}

/**
 * What a match offers as a candidate: its own cosine, or null when it has
 * none (a word match) or when the number is not one.
 */
export function ownCosine(match: { score: number; wordMatch?: true }): number | null {
  return !match.wordMatch && Number.isFinite(match.score) ? match.score : null;
}

/**
 * The lines the block prints, nearest first; none when fewer than SEARCH_CLOSEST_MIN were given. Equal cosines keep the order given.
 * Order of operations: record first (it picks the pool: derived rows out when the rest can make a block, or no block at all),
 * then the ranking by cosine, then the entity-named seat on that ranking.
 * `opts.named`: the vector ids of the observations filed under an entity the query names. When none of
 * them is among the nearest, the nearest of them that is not superseded (and not derived) takes the last seat, keeping the tags its section gives it (an archived or told row says so) with ENTITY_NAMED_TAG after them.
 */
/** The cosine gap the composite's archived demotion is worth (0.15 composite points at alpha 0.5: 0.30), the baseline's; each model has its own (thresholds.closestArchivedGap). */
export const CLOSEST_ARCHIVED_GAP = BASELINE_THRESHOLDS.closestArchivedGap;
/** What Closest ranks by: the candidate's own cosine, less the gap when its section ranked it down as archived. */
const rankOf = (c: ClosestCandidate, gap: number): number => (c.demoted ? c.cosine - gap : c.cosine);

export function closestTop(candidates: ClosestCandidate[], opts?: ClosestOptions): ClosestCandidate[] {
  if (candidates.length < SEARCH_CLOSEST_MIN) return [];
  let pool = candidates;
  const record = candidates.filter((c) => !c.derived);
  if (record.length > 0 && record.length < SEARCH_CLOSEST_MIN) return [];
  if (record.length > 0) pool = record;
  const named = opts?.named;
  const gap = opts?.archivedGap ?? CLOSEST_ARCHIVED_GAP;
  const ranked = pool
    .map((c, i) => ({ c, i }))
    .sort((a, b) => rankOf(b.c, gap) - rankOf(a.c, gap) || a.i - b.i)
    .map((x) => x.c);
  const top = ranked.slice(0, SEARCH_CLOSEST_SHOWN);
  let lines = top;
  if (named?.size && !top.some((c) => named.has(c.vectorId))) {
    const seat = ranked.slice(SEARCH_CLOSEST_SHOWN).find((c) => c.kind === "observation" && named.has(c.vectorId) && !c.tags?.includes(SEARCH_TAG_SUPERSEDED.trim()));
    if (seat) lines = [...top.slice(0, SEARCH_CLOSEST_SHOWN - 1), { ...seat, tags: `${seat.tags ?? ""}${ENTITY_NAMED_TAG}` }];
  }
  // Sinking, not vanishing: an archived candidate that leads the live ones clearly keeps a line, in the place of the last
  // line that is not the top one, not the entity-named seat, and not itself a sunk seat.
  const sunk = new Set(opts?.sunk ?? sunkSeats(candidates, gap));
  if (sunk.size) {
    const seats = pool.filter((c) => sunk.has(c.vectorId)).sort((a, b) => b.cosine - a.cosine);
    for (const seat of seats) {
      if (lines.some((c) => c.vectorId === seat.vectorId)) continue;
      let at = -1;
      for (let i = lines.length - 1; i >= 1; i--) {
        if (!sunk.has(lines[i].vectorId) && !lines[i].tags?.includes(ENTITY_NAMED_TAG)) { at = i; break; }
      }
      if (at < 0) break;
      lines = [...lines.slice(0, at), seat, ...lines.slice(at + 1)];
    }
  }
  // The current fact before the one it replaced: the same lines, a stale one below the newer line that overtook it.
  return opts?.yields?.size ? settleBelow(lines, (c) => c.vectorId, opts.yields) : lines;
}

/**
 * The candidates that keep a line though the archived demotion sank them: every demoted candidate of the pool
 * (derived rows out when the rest can make a block, as closestTop has it) that leads the best LIVE candidate by
 * at least half the demotion's gap, nearest first; all of the demoted ones if there is no live candidate to
 * lose to. Compared with the live ones only, never with each other, so two archived memories tied for nearest
 * are both kept. `gap` is the model's (thresholds.closestArchivedGap), the baseline's without it.
 */
export function sunkSeats(candidates: readonly ClosestCandidate[], gap: number = CLOSEST_ARCHIVED_GAP): string[] {
  if (candidates.length < SEARCH_CLOSEST_MIN) return [];
  const record = candidates.filter((c) => !c.derived);
  if (record.length > 0 && record.length < SEARCH_CLOSEST_MIN) return [];
  const pool = record.length > 0 ? record : candidates;
  const live = pool.filter((c) => !c.demoted).map((c) => c.cosine);
  return pool
    .filter((c) => c.demoted && leadsClearly(c.cosine, live, gap))
    .sort((a, b) => b.cosine - a.cosine)
    .map((c) => c.vectorId);
}

/**
 * Whether the nearest leads the others clearly enough that a demotion should sink it and not remove it:
 * by at least half the demotion's cosine gap. Closer than that, a fresh memory of similar meaning is what
 * the demotion is for, and it wins the seat. Half is a guess (Simon's #159 on 11 Oct was a lead of 0.08
 * against a gap of 0.30; a lone relevant memory leads by about the gap): calibrate with the gap itself.
 */
export function leadsClearly(nearest: number, others: readonly number[], gap: number): boolean {
  return others.every((o) => nearest - o >= gap / 2);
}

/** The vector ids of the lines the block prints, for the caller's `rendered` (ageing's quiet-belief line). */
export function closestShownIds(candidates: ClosestCandidate[], opts?: ClosestOptions): string[] {
  return closestTop(candidates, opts).map((c) => c.vectorId);
}

/** The block, with its trailing blank line, or "" when fewer than SEARCH_CLOSEST_MIN candidates were given. */
export function closestBlock(candidates: ClosestCandidate[], opts?: ClosestOptions): string {
  const top = closestTop(candidates, opts);
  if (!top.length) return "";
  let out = SEARCH_CLOSEST_HEADING;
  for (const c of top) {
    const preview = oneLine(c.preview, SEARCH_CLOSEST_PREVIEW);
    out += SEARCH_CLOSEST_ROW(SEARCH_CLOSEST_KIND[c.kind], c.ref, scoreText(c.cosine, undefined), c.tags ?? "", preview ? `: ${preview}` : "");
  }
  return `${out}${SEARCH_CLOSEST_SCALE}\n\n`;
}

/** A candidate from a vector match, or null when the match has no cosine of its own. */
export function candidateOf(
  kind: ClosestKind, match: { id: string; score: number; wordMatch?: true }, ref: string, preview: unknown, tags = "", derived = false, demoted = false,
): ClosestCandidate | null {
  const cosine = ownCosine(match);
  return cosine === null ? null : { kind, ref, vectorId: match.id, cosine, preview: String(preview ?? ""), ...(tags ? { tags } : {}), ...(derived ? { derived: true as const } : {}), ...(demoted ? { demoted: true as const } : {}) };
}

/** The candidates among `found`, nulls dropped. */
export function candidatesOf(found: Array<ClosestCandidate | null>): ClosestCandidate[] {
  return found.filter((c): c is ClosestCandidate => c !== null);
}

/**
 * How a memory is named for a mind to act on it, by kind. The tools that
 * take a journal act on journal_id (mind_edit, mind_delete) and none reads one
 * by id, so a journal is its title (its entry date) with its id; a dream is
 * its date, as dream_surface and orient refer to dreams; an observation is
 * obs #id. `id` is the row id, null for a vector id of no known shape.
 */
export function memoryRef(kind: "observation" | "journal" | "dream", vectorId: string, id: number | null, meta: Record<string, string> | undefined): string {
  if (kind === "observation") return vectorId.startsWith("obs-") && id !== null ? SEARCH_REF_OBS(id) : vectorId;
  if (kind === "journal") {
    if (id === null) return vectorId;
    return meta?.title ? SEARCH_REF_JOURNAL_TITLED(meta.title, id) : SEARCH_REF_JOURNAL(id);
  }
  return meta?.dream_date ? SEARCH_REF_DREAM(meta.dream_date) : id !== null ? SEARCH_REF_DREAM_ID(id) : vectorId;
}
