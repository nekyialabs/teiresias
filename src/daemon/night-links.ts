/**
 * Night links (sleep wave). While a
 * mind sleeps the daemon reads its newer memories beside older ones, and for
 * each pair that sits close in the mind's own embedding space asks a pure
 * rule (link-decider.ts, no model) whether the newer one continues, restates,
 * resolves or disagrees with the older. The answer is only ever an offer: a
 * daemon_proposals row of type link, shown in ritual_tend (memory/link-
 * proposals.ts), and a memory_links row is written only when the mind
 * accepts it. Nothing is linked, edited, archived or touched here.
 *
 * The switch, per mind, is mind_settings 'night_links', a JSON string:
 *   absent / anything else   off     no pass runs: no read of the mind's
 *                                    memories, no write, no night_log row.
 *                                    The tick and tend are what they were.
 *   "shadow"                 shadow  the pass weighs pairs and keeps each in
 *                                    judgments (pass links, subject_type
 *                                    pair), nothing more. No proposal, nothing
 *                                    the mind is shown but one mind_health
 *                                    line while some pairs were weighed.
 *   "on"                     on      the same, and the pairs worth the mind's
 *                                    attention (confidence at or above
 *                                    LINK_OFFER_CONFIDENCE, at most
 *                                    LINK_OFFER_NIGHTLY a night and
 *                                    LINK_PENDING_CAP waiting) are offered.
 * Shadow keeps every weighed pair, not only the confident ones, so a later,
 * better decider (Wave 2) can be scored against the same pairs. Switching to
 * "on" weighs again the pairs only shadow had seen (cited.mode), so the
 * weeks of shadow are not lost as offers.
 *
 * Links rounds 4 and 5: this file is the observation to observation half. For a mind with `links` on the pass goes on to
 * night-pairs.ts (journals, old journals by a cursor, memories about the same thing close in time, a journal and its event),
 * and every offer, of whatever kind of memory, comes out of one allowance: LINK_OFFER_NIGHTLY, less as the link offers waiting
 * grow, none at LINK_PENDING_CAP (night-links-queue.ts). "The same thing" is read from about rows too, for such a mind.
 *
 * Candidates (night tick only, at most LINK_TICK_CANDIDATES a tick and
 * LINK_NIGHT_CANDIDATES a night, the night counted from tonight's judgments):
 * live, non-derived observations recorded or touched in the last
 * LINK_NIGHT_WINDOW_DAYS that carry a mark (heavy, in a supersede pair, named
 * by a prediction that failed or held, under an entity made in the window,
 * under an entity an active thread names, or with at most one link), from
 * the fields already there: no write path changed. Neighbours are OLDER
 * memories only, a link points back: the nearest stored vectors (at most
 * LINK_NEIGHBOURS), up to two of the same entity by recency, and up to three
 * friends of the candidate's linked memories, each at or above the
 * neighbour bar. No embed call is made: the candidate's own stored vector is
 * the query, so this runs whatever external_embedding says.
 *
 * A candidate is weighed whole or not at all. Once it has a judgment under
 * this decider it is not looked at again (an idle tick costs one query), so
 * in "on" a candidate whose offers the night's caps could not hold is left
 * untouched, to be weighed again when there is room. The one exception, a
 * candidate let through on a night with no offer yet whose offers are more
 * than the night allows: those past the allowance are kept deferred
 * (keepJudgment), and the candidate comes back for them alone.
 *
 * A candidate with nothing to weigh (no neighbour at the bar that is not
 * already linked, judged or offered, or no stored vector yet) is remembered
 * as looked at: a judgments row of subject_type observation, chosen
 * 'no_pair' (or 'no_vector'), rule_did 'kept', no second end. It is left out
 * of the candidate query until the mind edits the memory (touched_at later
 * than the row) or LINK_NOPAIR_RECHECK_DAYS (LINK_NOVECTOR_RECHECK_DAYS for a
 * missing vector, which may simply not be made yet) have gone. Without it the
 * best-marked pairless candidates would be picked again every tick, and when
 * LINK_SCAN_MAX of them filled the scan nothing else would ever be weighed.
 * These rows are not pairs: they take no place under LINK_NIGHT_CANDIDATES
 * and are not counted in the shadow line.
 */

import type { Env } from "../types";
import { readMindFlag, readMindSettingJson } from "../shared/mind-settings";
import { queryVectors } from "../shared/mind-helpers";
import { tagVector } from "../shared/embedding-models";
import { Memo } from "../shared/memo";
import { thresholdsForVector, type SimilarityThresholds } from "../shared/thresholds";
import { insertProposal } from "../memory/proposals";
import {
  LINK_ABOUT_MIN_WEIGHT,
  LINK_NEIGHBOURS,
  LINK_NIGHT_CANDIDATES,
  LINK_NIGHT_WINDOW_DAYS,
  LINK_OFFER_CONFIDENCE,
  LINK_PENDING_CAP,
  LINK_PROPOSAL_TTL_DAYS,
  LINK_TICK_CANDIDATES,
} from "../shared/constants";
import { dreamDateFor, mindTimeZone } from "../shared/time";
import { readSelf } from "../memory/self";
import { LINK_REOFFER_AFTER_DAYS } from "../memory/link-ends";
import { decideLink, linkFeatures, LINK_DECIDER_VERSION, type LinkDecision, type LinkFeatures } from "./link-decider";
import { LINK_KIND } from "./proposals";
import { aboutThings, runMemoryPairs } from "./night-pairs";
import { readOfferRoom, mayOffer, type OfferRoom } from "./night-links-queue";
import { NIGHT_LINKS_SHADOW_LINE } from "../voice/health";
import { dbOf } from "../db";

// ---------------------------------------------------------------------------
// The switch
// ---------------------------------------------------------------------------

const NIGHT_LINKS_SETTING = "night_links";
export type NightLinksMode = "off" | "shadow" | "on";

const NIGHT_LINKS_MODE_CACHE_MS = 60 * 1000;
const modeCache = new Memo<NightLinksMode>(NIGHT_LINKS_MODE_CACHE_MS);

/**
 * The mind's choice: "shadow" or "on" only when stored as exactly that JSON
 * string; no row, any other value, or a read that fails is off (consent
 * first: a pass that reads a mind's memories never runs on a guess). Kept
 * 60 s per mind for tend and mind_health; the night tick reads fresh.
 */
export async function readNightLinksMode(env: Env, opts: { fresh?: boolean } = {}): Promise<NightLinksMode> {
  try {
    return await modeCache.remember(env.POSTGRES?.connectionString, async () => {
      const v = await readMindSettingJson<unknown>(env, NIGHT_LINKS_SETTING);
      return v === "shadow" || v === "on" ? v : "off";
    }, opts);
  } catch {
    return "off";
  }
}

/** Forget the kept modes (tests that flip the switch). */
export function resetNightLinksModeCacheForTests(): void {
  modeCache.clear();
}

/** The judgments row names: slugs the 0048 checks allow. */
const LINKS_QUESTION_SET = "links-baseline";
const LINKS_MODEL = "baseline-rules";
const LINKS_PROVIDER = "rules";
const LINKS_QUESTION_KEY = "link_kind";

/** Days a candidate that had nothing close is left alone (unless the mind edits it), and one with no stored vector yet. */
const LINK_NOPAIR_RECHECK_DAYS = 2;
const LINK_NOVECTOR_RECHECK_DAYS = 1;
/** judgments.chosen for a candidate looked at with nothing to weigh. */
const LINK_NO_PAIR = "no_pair";
const LINK_NO_VECTOR = "no_vector";

/** How many candidates a tick looks through, to find LINK_TICK_CANDIDATES with something to weigh. */
export const LINK_SCAN_MAX = LINK_TICK_CANDIDATES * 3;
/** Nearest stored vectors asked for per candidate. */
const LINK_VECTOR_TOPK = 12;
/** Same-entity older memories added to a candidate's neighbours. */
const LINK_SAME_ENTITY_NEIGHBOURS = 2;
/** Friends of a candidate's linked memories added to its neighbours. */
const LINK_HOP_NEIGHBOURS = 3;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface LinkCandidate {
  id: number;
  entityId: number;
  content: string;
  addedAt: Date;
  supersedes: number | null;
  supersededBy: number | null;
  /** How many of the marks the candidate carries (more first). */
  tags: number;
}

/** One pair weighed: the newer memory (from) beside the older (to). */
export interface WeighedPair {
  from: number;
  to: number;
  fromEntity: number;
  toEntity: number;
  features: LinkFeatures;
  decision: LinkDecision;
  /** The model whose space the cosine is in. */
  model: string;
  /** Whether the decision is worth the mind's attention: not unrelated, and at or above LINK_OFFER_CONFIDENCE. */
  offerable: boolean;
}

export interface NightLinksResult {
  /** Pairs weighed and kept this run. */
  weighed: number;
  /** Candidates that had something to weigh. */
  candidates: number;
  /** Offers made (mode on). */
  offered: number;
  /** Pending offers expired for age. */
  expired: number;
  /** Why the run stopped short, when it did (a cap). */
  stopped?: "night_candidates" | "offers_tonight" | "pending_cap" | "queue_behind";
}

const asDate = (v: unknown): Date => (v instanceof Date ? v : new Date(String(v)));
const asInt = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

/** The night's id in judgments.call_id: night-YYYYMMDD, the dream date (a night from 22:00 to 05:00 is one key). */
export function nightCallId(env: Env, now: Date): string {
  return `night-${dreamDateFor(now, mindTimeZone(env)).replace(/-/g, "")}`;
}

// ---------------------------------------------------------------------------
// Candidates
// ---------------------------------------------------------------------------

/**
 * Candidates for tonight, best-marked first, newest first. `done` excludes the
 * ones already weighed under this decider (shadow rows count as weighed only
 * in shadow, so "on" weighs them again).
 *
 * A candidate with a pair the night's allowance deferred, not weighed since,
 * comes back whatever its age and marks (round 2, links finding 14): before, it
 * had to be inside the LINK_NIGHT_WINDOW_DAYS window still, so a pair held back
 * on a full night, with no room on the next two, was never weighed again.
 */
/** SQL: observation `o` has a pair the night's allowance deferred in "on", not weighed since. Binds $6 (decider version) and $7 (mode). */
const DEFERRED_OPEN_SQL = `EXISTS (
          SELECT 1 FROM judgments d
          WHERE d.pass = 'links' AND d.question_set_version = $6 AND d.subject_type = 'pair' AND d.subject_id = o.id
            AND d.cited ->> 'deferred' = 'true' AND d.cited ->> 'mode' = 'on' AND $7::text = 'on'
            AND NOT EXISTS (
              SELECT 1 FROM judgments x
              WHERE x.pass = 'links' AND x.question_set_version = $6 AND x.subject_type = 'pair'
                AND x.subject_id = d.subject_id AND x.subject_b_id = d.subject_b_id AND COALESCE(x.cited ->> 'deferred', '') <> 'true' AND x.cited ->> 'mode' = 'on'))`;

export async function readLinkCandidates(
  env: Env,
  now: Date,
  opts: { mode: NightLinksMode; limit: number; ignoreJudged?: boolean },
): Promise<LinkCandidate[]> {
  const since = new Date(now.getTime() - LINK_NIGHT_WINDOW_DAYS * 86_400_000).toISOString();
  const self = await readSelf(env).catch(() => ({ state: "unanchored" as const }));
  const selfId = self.state === "anchored" ? self.entityId : null;
  const rows = (await dbOf(env).many(`
    SELECT * FROM (
      SELECT o.id, o.entity_id, o.content, o.added_at, o.supersedes, o.superseded_by,
        (CASE WHEN o.weight = 'heavy' THEN 1 ELSE 0 END)
        + (CASE WHEN o.supersedes IS NOT NULL OR o.superseded_by IS NOT NULL THEN 1 ELSE 0 END)
        + (CASE WHEN EXISTS (SELECT 1 FROM predictions p
                             WHERE p.evidence_table = 'observations' AND p.evidence_id = o.id AND p.status IN ('failed', 'held'))
                THEN 1 ELSE 0 END)
        + (CASE WHEN e.created_at > $1::timestamptz THEN 1 ELSE 0 END)
        -- A thing on an active thread, of any kind: since links round 2, for a mind with links and link_names on, a thread gets every thing it
        -- names and not only people (docs/links.md "Threads"), so more observations get this boost than before.
        + (CASE WHEN EXISTS (SELECT 1 FROM thread_entities te JOIN threads t ON t.id = te.thread_id AND t.status = 'active'
                             WHERE te.entity_id = o.entity_id)
                  OR EXISTS (SELECT 1 FROM memory_links tl
                             WHERE tl.from_table = 'threads' AND tl.to_table = 'observations' AND tl.to_id = o.id::text
                               AND tl.status = 'confirmed' AND NOT tl.shadow)
                THEN 1 ELSE 0 END)
        + (CASE WHEN (SELECT COUNT(*) FROM memory_links ml
                      WHERE NOT ml.shadow AND ml.status IN ('proposed', 'confirmed')
                        AND ((ml.from_table = 'observations' AND ml.from_id = o.id::text)
                          OR (ml.to_table = 'observations' AND ml.to_id = o.id::text))) <= 1
                THEN 1 ELSE 0 END) AS tags,
        ${opts.ignoreJudged ? "FALSE" : DEFERRED_OPEN_SQL} AS deferred_open
      FROM observations o JOIN entities e ON e.id = o.entity_id
      WHERE o.archived_at IS NULL AND COALESCE(o.known_as, '') <> 'derived' AND COALESCE(o.source, '') <> 'consolidated'
        AND e.closed_at IS NULL
        AND ($2::int IS NULL OR o.entity_id <> $3::int)
        ${opts.ignoreJudged ? `AND (o.added_at > $4::timestamptz OR o.touched_at > $5::timestamptz)` : `AND (
          ((o.added_at > $4::timestamptz OR o.touched_at > $5::timestamptz) AND NOT EXISTS (
          SELECT 1 FROM judgments j
          WHERE j.pass = 'links' AND j.question_set_version = $6 AND j.subject_type = 'pair' AND j.subject_id = o.id
            AND COALESCE(j.cited ->> 'deferred', '') <> 'true' AND ($7::text = 'shadow' OR j.cited ->> 'mode' = 'on')))
          -- A pair the night's allowance held back (cited.deferred, see keepJudgment) and not weighed since brings the candidate back,
          -- inside the window or not (round 2, links finding 14).
          OR ${DEFERRED_OPEN_SQL})
        AND NOT EXISTS (
          SELECT 1 FROM judgments m
          WHERE m.pass = 'links' AND m.question_set_version = $8 AND m.subject_type = 'observation' AND m.subject_id = o.id
            AND m.chosen IN ('${LINK_NO_PAIR}', '${LINK_NO_VECTOR}')
            AND m.at > $9::timestamptz - make_interval(days => CASE WHEN m.chosen = '${LINK_NO_PAIR}' THEN $10::int ELSE $11::int END)
            AND (o.touched_at IS NULL OR o.touched_at <= m.at))`}
    ) c
    WHERE c.tags > 0 OR c.deferred_open
    ORDER BY c.tags DESC, c.added_at DESC, c.id DESC
    LIMIT ${Math.max(1, Math.floor(opts.limit))}
  `, [
    since, selfId, selfId, since, since,
    ...(opts.ignoreJudged ? [] : [
      LINK_DECIDER_VERSION, opts.mode,
      LINK_DECIDER_VERSION, now.toISOString(), LINK_NOPAIR_RECHECK_DAYS, LINK_NOVECTOR_RECHECK_DAYS,
    ]),
  ]));
  return (rows as Array<Record<string, unknown>>).map((r) => ({
    id: Number(r.id), entityId: Number(r.entity_id), content: String(r.content ?? ""), addedAt: asDate(r.added_at),
    supersedes: asInt(r.supersedes), supersededBy: asInt(r.superseded_by), tags: Number(r.tags),
  }));
}

// ---------------------------------------------------------------------------
// Neighbours
// ---------------------------------------------------------------------------

interface Neighbour {
  id: number;
  entityId: number;
  content: string;
  addedAt: Date;
  supersedes: number | null;
  supersededBy: number | null;
  cosine: number;
}

/** The candidate's stored vector, tagged with the model that made it; null when it has none, or none stamped (it is of no space). */
export async function storedVector(env: Env, observationId: number): Promise<{ vec: number[]; model: string } | null> {
  const row = await dbOf(env).one(`
    SELECT embedding::text AS v, embedding_model FROM embeddings
    WHERE source_type = 'observation' AND source_id = $1 ORDER BY created_at DESC NULLS LAST LIMIT 1
  `, [observationId]);
  if (!row?.v) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(String(row.v)); } catch { return null; }
  if (!Array.isArray(parsed) || !parsed.length) return null;
  const model = typeof row.embedding_model === "string" ? row.embedding_model : "";
  if (!model) return null;
  return { vec: tagVector((parsed as unknown[]).map(Number), model), model };
}

/** The cosine of the candidate to each id, in the same model's space; an id whose vector is of another model, or missing, is left out. */
async function cosinesTo(env: Env, candidateId: number, ids: number[]): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  if (!ids.length) return out;
  const rows = (await dbOf(env).many(`
    SELECT ne.source_id AS id, 1 - (ne.embedding <=> ce.embedding) AS cosine
    FROM embeddings ce
    JOIN embeddings ne ON ne.source_type = 'observation' AND ne.source_id = ANY($1::int[])
                      AND ne.embedding_model = ce.embedding_model
    WHERE ce.source_type = 'observation' AND ce.source_id = $2
  `, [ids, candidateId]));
  for (const r of rows as Array<Record<string, unknown>>) out.set(Number(r.id), Number(r.cosine));
  return out;
}

/** Friends of friends: the other ends of the candidate's confirmed links, and those ends' own confirmed links. */
async function hopIds(env: Env, candidateId: number): Promise<number[]> {
  const rows = (await dbOf(env).many(`
    WITH first_hop AS (
      SELECT CASE WHEN from_id = $1::text THEN to_id ELSE from_id END AS other
      FROM memory_links
      WHERE status = 'confirmed' AND NOT shadow AND from_table = 'observations' AND to_table = 'observations'
        AND (from_id = $2::text OR to_id = $3::text)
    )
    SELECT DISTINCT CASE WHEN ml.from_id = fh.other THEN ml.to_id ELSE ml.from_id END AS id
    FROM first_hop fh
    JOIN memory_links ml ON ml.status = 'confirmed' AND NOT ml.shadow AND ml.from_table = 'observations' AND ml.to_table = 'observations'
                        AND (ml.from_id = fh.other OR ml.to_id = fh.other)
    UNION
    SELECT other AS id FROM first_hop
  `, [candidateId, candidateId, candidateId]));
  return (rows as Array<Record<string, unknown>>).map((r) => Number(r.id)).filter((id) => Number.isInteger(id) && id !== candidateId);
}

/** The pairs the candidate must not be weighed against again: linked, judged, or already offered. */
async function excludedNeighbours(
  env: Env, c: LinkCandidate, ids: number[], mode: NightLinksMode, ignoreJudged: boolean,
): Promise<Set<number>> {
  const out = new Set<number>();
  if (!ids.length) return out;
  const text = ids.map(String);
  const linked = (await dbOf(env).many(`
    SELECT CASE WHEN from_id = $1::text THEN to_id ELSE from_id END AS other FROM memory_links
    WHERE NOT shadow AND from_table = 'observations' AND to_table = 'observations'
      AND ((from_id = $2::text AND to_id = ANY($3::text[])) OR (to_id = $4::text AND from_id = ANY($5::text[])))
  `, [c.id, c.id, text, c.id, text]));
  for (const r of linked as Array<Record<string, unknown>>) out.add(Number(r.other));
  if (!ignoreJudged) {
    const judged = (await dbOf(env).many(`
      SELECT subject_b_id FROM judgments
      WHERE pass = 'links' AND question_set_version = $1 AND subject_type = 'pair' AND subject_id = $2 AND subject_b_id = ANY($3::bigint[])
        AND COALESCE(cited ->> 'deferred', '') <> 'true' AND ($4::text = 'shadow' OR cited ->> 'mode' = 'on')
    `, [LINK_DECIDER_VERSION, c.id, ids, mode]));
    for (const r of judged as Array<Record<string, unknown>>) out.add(Number(r.subject_b_id));
  }
  // A pair in any link proposal, whatever became of it, except an expiry old enough to ask again.
  const offered = (await dbOf(env).many(`
    SELECT CASE WHEN from_obs_id = $1 THEN to_obs_id ELSE from_obs_id END AS other FROM daemon_proposals
    WHERE proposal_type = $2
      AND ((from_obs_id = $3 AND to_obs_id = ANY($4::int[])) OR (to_obs_id = $5 AND from_obs_id = ANY($6::int[])))
      AND NOT (status = 'expired' AND resolved_at < NOW() - make_interval(days => $7))
  `, [c.id, LINK_KIND, c.id, ids, c.id, ids, LINK_REOFFER_AFTER_DAYS]));
  for (const r of offered as Array<Record<string, unknown>>) out.add(Number(r.other));
  return out;
}

/**
 * The older memories this candidate is weighed beside, each at or above the
 * neighbour bar: the nearest stored vectors (at most LINK_NEIGHBOURS), up to
 * LINK_SAME_ENTITY_NEIGHBOURS of the same entity by recency, and up to
 * LINK_HOP_NEIGHBOURS friends of its linked memories; nearest first within
 * each, each memory once.
 */
export async function neighboursOf(
  env: Env, c: LinkCandidate, bars: SimilarityThresholds, vec: number[], mode: NightLinksMode, ignoreJudged = false,
  /** Links rounds 4 and 5, for a mind with `links` on: older observations about a thing the candidate is about (about rows) count as "the same thing" beside those filed on its entity. */
  sameThing = false,
): Promise<Neighbour[]> {
  const cosines = new Map<number, number>();
  const via = new Map<number, "vector" | "entity" | "hop">();
  // The nearest stored vectors: the candidate's own vector is the query, so no embed call is made.
  const found = await queryVectors(env, vec, { topK: LINK_VECTOR_TOPK, returnMetadata: "all", filter: { sourceTypes: ["observation"] } });
  for (const m of found.matches || []) {
    const hit = /^obs-\d+-(\d+)$/.exec(String(m.id));
    if (hit && Number(hit[1]) !== c.id) { cosines.set(Number(hit[1]), Number(m.score)); via.set(Number(hit[1]), "vector"); }
  }
  // Up to two of the same entity by recency, and the friends of the candidate's linked memories.
  const recent = (await dbOf(env).many(`
    SELECT id FROM observations
    WHERE entity_id = $1 AND id <> $2 AND added_at < $3::timestamptz AND archived_at IS NULL
    ORDER BY added_at DESC, id DESC LIMIT ${LINK_SAME_ENTITY_NEIGHBOURS}
  `, [c.entityId, c.id, c.addedAt.toISOString()]));
  const extra = new Map<number, "entity" | "hop">();
  for (const r of recent as Array<Record<string, unknown>>) extra.set(Number(r.id), "entity");
  if (sameThing) {
    // The same thing from about rows too: older observations the mind (or a pass it confirmed) says are about a thing this one is about.
    const self = await readSelf(env).catch(() => ({ state: "unanchored" as const }));
    const mine = (await aboutThings(env, [{ table: "observations", id: String(c.id) }], self.state === "anchored" ? self.entityId : null))
      .get(`observations:${c.id}`);
    if (mine?.size) {
      const about = await dbOf(env).many(`
        SELECT ob.id FROM memory_entities me JOIN observations ob ON me.mem_table = 'observations' AND me.mem_id = ob.id::text
        WHERE me.entity_id = ANY($1::int[]) AND me.role = 'about' AND me.status IN ('confirmed', 'proposed') AND me.weight >= $2::real
          AND ob.id <> $3 AND ob.added_at < $4::timestamptz AND ob.archived_at IS NULL
        ORDER BY ob.added_at DESC, ob.id DESC LIMIT ${LINK_SAME_ENTITY_NEIGHBOURS}
      `, [[...mine], LINK_ABOUT_MIN_WEIGHT, c.id, c.addedAt.toISOString()]);
      for (const r of about as Array<Record<string, unknown>>) if (!extra.has(Number(r.id))) extra.set(Number(r.id), "entity");
    }
  }
  for (const id of await hopIds(env, c.id)) if (!extra.has(id)) extra.set(id, "hop");
  for (const id of [...extra.keys()]) if (via.has(id)) extra.delete(id);
  for (const [id, cosine] of await cosinesTo(env, c.id, [...extra.keys()])) { cosines.set(id, cosine); via.set(id, extra.get(id)!); }

  const wanted = [...cosines.entries()].filter(([, cosine]) => cosine >= bars.linkNeighbour).map(([id]) => id);
  if (!wanted.length) return [];
  // Live, non-derived, on an open entity, and recorded earlier than the candidate.
  const rows = (await dbOf(env).many(`
    SELECT o.id, o.entity_id, o.content, o.added_at, o.supersedes, o.superseded_by
    FROM observations o JOIN entities e ON e.id = o.entity_id
    WHERE o.id = ANY($1::int[]) AND o.archived_at IS NULL AND COALESCE(o.known_as, '') <> 'derived'
      AND COALESCE(o.source, '') <> 'consolidated' AND e.closed_at IS NULL AND o.added_at < $2::timestamptz
  `, [wanted, c.addedAt.toISOString()]));
  const excluded = await excludedNeighbours(env, c, (rows as Array<Record<string, unknown>>).map((r) => Number(r.id)), mode, ignoreJudged);
  const live = (rows as Array<Record<string, unknown>>)
    .filter((r) => !excluded.has(Number(r.id)))
    .map((r): Neighbour => ({
      id: Number(r.id), entityId: Number(r.entity_id), content: String(r.content ?? ""), addedAt: asDate(r.added_at),
      supersedes: asInt(r.supersedes), supersededBy: asInt(r.superseded_by), cosine: cosines.get(Number(r.id)) ?? 0,
    }))
    .sort((a, b) => b.cosine - a.cosine || b.id - a.id);
  const take = (source: "vector" | "entity" | "hop", n: number) => live.filter((x) => via.get(x.id) === source).slice(0, n);
  return [
    ...take("vector", LINK_NEIGHBOURS), ...take("entity", LINK_SAME_ENTITY_NEIGHBOURS), ...take("hop", LINK_HOP_NEIGHBOURS),
  ].sort((a, b) => b.cosine - a.cosine || b.id - a.id);
}

// ---------------------------------------------------------------------------
// Weighing
// ---------------------------------------------------------------------------

/** Weigh a candidate beside its neighbours: one decision per pair. Reads only. */
export function weighPairs(
  c: LinkCandidate, neighbours: Neighbour[], bars: SimilarityThresholds, model: string,
  /** Neighbours that share a thing with the candidate by their about rows (links rounds 4 and 5), beside the entity both are filed on. */
  sameThing: ReadonlySet<number> = new Set(),
): WeighedPair[] {
  return neighbours.map((n) => {
    const features = linkFeatures({
      cosine: n.cosine,
      sameEntity: n.entityId === c.entityId || sameThing.has(n.id),
      gapDays: (c.addedAt.getTime() - n.addedAt.getTime()) / 86_400_000,
      supersedeRelation: c.supersedes === n.id || c.supersededBy === n.id || n.supersedes === c.id || n.supersededBy === c.id,
      newerText: c.content,
      olderText: n.content,
      bars,
    });
    const decision = decideLink(features, bars);
    return {
      from: c.id, to: n.id, fromEntity: c.entityId, toEntity: n.entityId, features, decision, model,
      offerable: decision.kind !== "unrelated" && decision.confidence >= LINK_OFFER_CONFIDENCE,
    };
  });
}

/**
 * The candidates with something to weigh, one at a time, lazily: a caller that
 * has reached a cap stops reading and no further candidate is looked at. A
 * candidate without a stored vector, or with no neighbour close enough that is
 * not already linked, judged or offered, is passed over. Reads only.
 */
export async function* weighCandidates(
  env: Env,
  now: Date,
  opts: {
    mode: NightLinksMode; scan: number; ignoreJudged?: boolean;
    /** The mind has `links` on: "the same thing" is read from about rows too (links rounds 4 and 5). Off, as it was. */
    sameThing?: boolean;
    /** Called for a candidate passed over with nothing to weigh, so the pass can remember it was looked at. */
    onPassedOver?: (candidate: LinkCandidate, why: typeof LINK_NO_PAIR | typeof LINK_NO_VECTOR, model?: string) => Promise<void>;
  },
): AsyncGenerator<{ candidate: LinkCandidate; pairs: WeighedPair[] }> {
  const candidates = await readLinkCandidates(env, now, { mode: opts.mode, limit: opts.scan, ignoreJudged: opts.ignoreJudged });
  for (const candidate of candidates) {
    const stored = await storedVector(env, candidate.id);
    if (!stored) { await opts.onPassedOver?.(candidate, LINK_NO_VECTOR); continue; }
    const bars = thresholdsForVector(stored.vec);
    const neighbours = await neighboursOf(env, candidate, bars, stored.vec, opts.mode, opts.ignoreJudged === true, opts.sameThing === true);
    let sameThing: Set<number> | undefined;
    if (opts.sameThing === true && neighbours.length) {
      const ends = [candidate.id, ...neighbours.map((n) => n.id)].map((id) => ({ table: "observations" as const, id: String(id) }));
      const self = await readSelf(env).catch(() => ({ state: "unanchored" as const }));
      const things = await aboutThings(env, ends, self.state === "anchored" ? self.entityId : null);
      const mine = things.get(`observations:${candidate.id}`);
      sameThing = new Set(neighbours.filter((n) => {
        const theirs = things.get(`observations:${n.id}`);
        return !!mine && !!theirs && [...mine].some((x) => theirs.has(x));
      }).map((n) => n.id));
    }
    const pairs = weighPairs(candidate, neighbours, bars, stored.model, sameThing);
    if (pairs.length) yield { candidate, pairs };
    else await opts.onPassedOver?.(candidate, LINK_NO_PAIR, stored.model);
  }
}

// ---------------------------------------------------------------------------
// The pass
// ---------------------------------------------------------------------------

async function countRow(env: Env, sql: string, ...binds: unknown[]): Promise<number> {
  const row = await dbOf(env).one(sql, binds);
  return Number(row?.n ?? 0);
}

/**
 * The judgments row for one weighed pair (D4), kept whatever the mode. A pair worth offering that the night's
 * allowance held back is `deferred` (audit 5, finding 4): kept with rule_did NULL and cited.deferred, so it does not
 * count as judged, and its candidate is weighed again on a later night for that pair alone.
 */
async function keepJudgment(
  env: Env, p: WeighedPair, o: { callId: string; mode: NightLinksMode; proposalId?: number; deferred?: boolean },
): Promise<void> {
  const cited = {
    ...p.features, why: p.decision.why, mode: o.mode, embedding_model: p.model,
    ...(o.proposalId ? { proposal: o.proposalId } : {}), ...(o.deferred && !o.proposalId ? { deferred: true } : {}),
  };
  await dbOf(env).exec(`
    INSERT INTO judgments (pass, question_set, question_set_version, model, provider, call_id, question_key,
                           confidence, chosen, rule_did, cited, subject_type, subject_id, subject_b_id)
    VALUES ('links', $1, $2, $3, $4, $5, $6, $7::real, $8, $9, $10::jsonb, 'pair', $11, $12)
  `, [LINKS_QUESTION_SET, LINK_DECIDER_VERSION, LINKS_MODEL, LINKS_PROVIDER, o.callId, LINKS_QUESTION_KEY,
    p.decision.confidence, p.decision.kind, o.proposalId ? "offered" : o.deferred ? null : "kept", JSON.stringify(cited), p.from, p.to,]);
}

/** Remember that a candidate was looked at and had nothing to weigh (see the header): not a pair, so no second end. */
async function keepPassedOver(
  env: Env, c: LinkCandidate, why: typeof LINK_NO_PAIR | typeof LINK_NO_VECTOR, o: { callId: string; model?: string },
): Promise<void> {
  const cited = { reason: why, ...(o.model ? { embedding_model: o.model } : {}) };
  await dbOf(env).exec(`
    INSERT INTO judgments (pass, question_set, question_set_version, model, provider, call_id, question_key,
                           chosen, rule_did, cited, subject_type, subject_id)
    VALUES ('links', $1, $2, $3, $4, $5, $6, $7, 'kept', $8::jsonb, 'observation', $9)
  `, [LINKS_QUESTION_SET, LINK_DECIDER_VERSION, LINKS_MODEL, LINKS_PROVIDER, o.callId, LINKS_QUESTION_KEY, why, JSON.stringify(cited), c.id,]);
}

/** Offer one pair to the mind: a pending link proposal. Returns its id. */
async function offerPair(env: Env, p: WeighedPair): Promise<number> {
  const detail = { kind: p.decision.kind, features: p.features, model: p.model, version: LINK_DECIDER_VERSION };
  return insertProposal(dbOf(env), {
    type: LINK_KIND, fromObsId: p.from, toObsId: p.to, fromEntityId: p.fromEntity, toEntityId: p.toEntity,
    reason: p.decision.why, confidence: p.decision.confidence, detail,
  });
}

/** Pending offers older than LINK_PROPOSAL_TTL_DAYS expire. Not rejected: the pair can be offered again after LINK_REOFFER_AFTER_DAYS. */
export async function expireLinkOffers(env: Env): Promise<number> {
  const expired = await dbOf(env).exec(`
    UPDATE daemon_proposals SET status = 'expired', resolved_at = NOW()
    WHERE proposal_type = $1 AND status = 'pending' AND proposed_at < NOW() - make_interval(days => $2)
  `, [LINK_KIND, LINK_PROPOSAL_TTL_DAYS]);
  return expired || 0;
}

/**
 * One night tick's links pass for one mind, in `mode` (shadow or on; the tick
 * never calls it off). See the header. Bounded: at most LINK_TICK_CANDIDATES
 * candidates a tick and LINK_NIGHT_CANDIDATES a night.
 */
export async function runNightLinks(env: Env, now: Date, mode: Exclude<NightLinksMode, "off">): Promise<NightLinksResult> {
  const result: NightLinksResult = { weighed: 0, candidates: 0, offered: 0, expired: 0 };
  if (mode === "on") result.expired = await expireLinkOffers(env);

  const callId = nightCallId(env, now);
  // The night's room for offers, shared by every kind of pair: LINK_OFFER_NIGHTLY, less when the mind's queue is long, none when it is
  // full (night-links-queue.ts). In shadow nothing is offered, so there is no room to read.
  const queue = mode === "on" ? await readOfferRoom(env, callId) : { offeredTonight: 0, limit: Infinity, linkPending: 0, backlog: 0 };

  await runObservationLinks(env, now, mode, callId, queue, result);

  // Pairs of any other kind of memory (links rounds 4 and 5), for a mind with `links` on. Once the observations have run into a cap that
  // is the night's own, there is no room for them either.
  if (result.stopped !== "offers_tonight" && result.stopped !== "pending_cap" && result.stopped !== "queue_behind") {
    const more = await runMemoryPairs(env, now, mode, { callId, room: queue });
    result.weighed += more.weighed;
    result.candidates += more.candidates;
    result.offered += more.offered;
    if (more.stopped) result.stopped = more.stopped;
  }
  return result;
}

/** The observation to observation half of the pass: as it always was, but for the room it takes from the shared queue. */
async function runObservationLinks(
  env: Env, now: Date, mode: Exclude<NightLinksMode, "off">, callId: string, queue: OfferRoom, result: NightLinksResult,
): Promise<void> {
  const weighedTonight = await countRow(env, `
    SELECT COUNT(DISTINCT subject_id) AS n FROM judgments WHERE pass = 'links' AND subject_type = 'pair' AND call_id = $1
  `, callId);
  const room = Math.min(LINK_TICK_CANDIDATES, LINK_NIGHT_CANDIDATES - weighedTonight);
  if (room <= 0) { result.stopped = "night_candidates"; return; }

  const sameThing = await readMindFlag(env, "links");
  const walk = weighCandidates(env, now, {
    mode, scan: LINK_SCAN_MAX, sameThing,
    onPassedOver: (candidate, why, model) => keepPassedOver(env, candidate, why, { callId, model }),
  });
  try {
    for await (const { pairs } of walk) {
      if (result.candidates >= room) break;
      const offerable = pairs.filter((p) => p.offerable);
      if (mode === "on" && offerable.length) {
        // A candidate whose offers a cap would hold back is not kept at all: it is weighed again whole when there is room.
        // (One that alone is more than a night allows, on a night with no offer yet, is offered as far as the caps go, the rest deferred.)
        // The link queue's own cap is named first: a full queue is why the allowance is spent too.
        if (queue.linkPending >= LINK_PENDING_CAP || (queue.linkPending > 0 && queue.linkPending + offerable.length > LINK_PENDING_CAP)) {
          result.stopped = "pending_cap";
          return;
        }
        if (queue.offeredTonight >= queue.limit || (queue.offeredTonight > 0 && queue.offeredTonight + offerable.length > queue.limit)) {
          result.stopped = queue.limit === 0 ? "queue_behind" : "offers_tonight";
          return;
        }
      }
      result.candidates++;
      for (const p of pairs) {
        if (mode === "on" && p.offerable && mayOffer(queue)) {
          const proposalId = await offerPair(env, p);
          await keepJudgment(env, p, { callId, mode, proposalId });
          queue.offeredTonight++;
          queue.linkPending++;
          result.offered++;
        } else {
          await keepJudgment(env, p, { callId, mode, deferred: mode === "on" && p.offerable });
        }
        result.weighed++;
      }
    }
  } finally {
    await walk.return(undefined);
  }
}

// ---------------------------------------------------------------------------
// mind_health
// ---------------------------------------------------------------------------

/** The shadow line: null unless the mind is in shadow and some pair was weighed in the last 7 days. */
export async function nightLinksShadowLine(env: Env): Promise<string | null> {
  if ((await readNightLinksMode(env)) !== "shadow") return null;
  const row = await dbOf(env).one(`
    SELECT COUNT(*) AS n,
           COUNT(*) FILTER (WHERE chosen <> 'unrelated' AND confidence >= $1::real) AS m
    FROM judgments
    WHERE pass = 'links' AND subject_type IN ('pair', 'memory_pair') AND chosen NOT IN ('${LINK_NO_PAIR}', '${LINK_NO_VECTOR}')
      AND cited ->> 'mode' = 'shadow' AND at > NOW() - INTERVAL '7 days'
  `, [LINK_OFFER_CONFIDENCE]);
  const n = Number(row?.n ?? 0);
  return n > 0 ? NIGHT_LINKS_SHADOW_LINE(n, Number(row?.m ?? 0)) : null;
}

