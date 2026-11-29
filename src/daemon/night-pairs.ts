/**
 * Night links for pairs of any kind of memory (links rounds 4 and 5). night-links.ts reads observations beside older observations;
 * this reads the rest, in the same two modes and on the same terms: the daemon proposes and the mind decides, so nothing here writes
 * a link. A pair worth the mind's attention is a daemon_proposals row of type link (memory/link-ends.ts says where its ends live),
 * shown in ritual_tend and kept as a link only when the mind accepts; a pair the mind rejects is never offered again.
 *
 * It runs only for a mind with `links` on and night_links shadow or on, and writes nothing in shadow but what it weighed
 * (judgments, subject_type memory_pair), so a mind can watch what it would have offered. With either switch off it is not called.
 *
 * Four sources, each its own cap inside the night's allowance (night-links-queue.ts: LINK_OFFER_NIGHTLY, fewer when the mind is behind):
 *
 *   journals        a journal of the last LINK_NIGHT_WINDOW_DAYS beside older observations and journals that sit close in the mind's own
 *                   embedding space (the stored vector is the query: no embed call), and beside older memories about the same thing. The
 *                   same pure rules decide (link-decider.ts); an offer is continues, restates or resolves. "The same thing" is read from
 *                   about rows (memory_entities) as well as from an observation's own thing.
 *   cursor          the same for OLD journals, a few a night (LINK_CURSOR_NIGHTLY), walking from the oldest and never back
 *                   (night_link_cursor, one cursor for shadow and one for on), so old memory gets linked over time without a flood. An old
 *                   journal is weighed against neighbours of any age; the pair is put the right way round (later to earlier) when kept.
 *   about_close     memories about the same thing, written at most LINK_ABOUT_CLOSE_HOURS apart, of any two kinds but two observations
 *                   (those are the night links' own). Both must be ABOUT it (an about row of at least LINK_ABOUT_MIN_WEIGHT, or an
 *                   observation filed on it); a mention never counts, and the mind's own self thing never does. The rules have no meaning
 *                   for such a pair, so it is offered as "together": the mind says what the two are to each other, or declines. Ordered by
 *                   confidence (the lighter of the two weights, a little less for a longer gap), at most LINK_ABOUT_CLOSE_NIGHTLY a night.
 *   event_part_of   a journal written the same day as an event, about some of the event's things, offered as part_of that event
 *                   (event-gather.ts readEventPartOf), at most LINK_PART_OF_NIGHTLY a night.
 *
 * A pair is looked at once under this decider (a judgments row), except that "on" weighs again the pairs only shadow had seen, and a
 * pair the night's caps could not hold is left unweighed, to be found again when there is room.
 */

import type { Env } from "../types";
import { dbOf } from "../db";
import { readMindFlag } from "../shared/mind-settings";
import { queryVectors } from "../shared/mind-helpers";
import { tagVector } from "../shared/embedding-models";
import { thresholdsForVector, type SimilarityThresholds } from "../shared/thresholds";
import { readSelf } from "../memory/self";
import { insertProposal } from "../memory/proposals";
import { aboutKindSpec, type AboutTable } from "../memory/memory-entities";
import { canonicalEnd, endShape, type Endpoint } from "../memory/links";
import { LINK_REOFFER_AFTER_DAYS, pairKeyOf, pairsTaken, endKey } from "../memory/link-ends";
import {
  LINK_ABOUT_CLOSE_HOURS, LINK_ABOUT_CLOSE_NIGHTLY, LINK_ABOUT_MIN_WEIGHT, LINK_CURSOR_NIGHTLY, LINK_NEIGHBOURS,
  LINK_NIGHT_CANDIDATES, LINK_NIGHT_WINDOW_DAYS, LINK_OFFER_CONFIDENCE, LINK_PAIR_SCAN, LINK_PART_OF_NIGHTLY, LINK_PART_OF_WINDOW_DAYS,
  LINK_PENDING_CAP, LINK_TICK_CANDIDATES,
} from "../shared/constants";
import { mindTimeZone } from "../shared/time";
import { decideLink, linkFeatures, LINK_DECIDER_VERSION, type LinkFeatures } from "./link-decider";
import { readEventPartOf } from "./event-gather";
import { readOfferRoom, mayOffer, type OfferRoom } from "./night-links-queue";
import { LINK_KIND } from "./proposals";
import { LINK_REASON_ABOUT_CLOSE, LINK_REASON_PART_OF } from "../voice/tend";

export type PairMode = "shadow" | "on";
export type PairSource = "journals" | "cursor" | "about_close" | "event_part_of";

/** What a run of the pairs did. */
export interface PairsResult {
  /** Pairs weighed and kept (shadow: all of them; on: those offered and those the rules turned down). */
  weighed: number;
  /** Candidates (a journal) or pairs (the other sources) that had something to weigh. */
  candidates: number;
  /** Offers made (mode on). */
  offered: number;
  /** Per source, the same two counts. */
  bySource: Record<PairSource, { weighed: number; offered: number }>;
  /** Why the run stopped short, when it did. */
  stopped?: "offers_tonight" | "pending_cap" | "queue_behind";
}

/** The judgments row names: the slugs the 0048 checks allow, the same as night-links.ts. */
const QUESTION_SET = "links-baseline";
const MODEL = "baseline-rules";
const PROVIDER = "rules";
const QUESTION_KEY = "link_kind";
const NO_PAIR = "no_pair";
const NO_VECTOR = "no_vector";
/** Days a journal with nothing close is left alone, and one with no stored vector yet (the same as an observation's, night-links.ts). */
const NOPAIR_RECHECK_DAYS = 2;
const NOVECTOR_RECHECK_DAYS = 1;
/** Nearest stored vectors asked for per journal, and the older memories about the same thing added to its neighbours. */
const VECTOR_TOPK = 12;
const SAME_THING_NEIGHBOURS = 2;
/** The kinds of a pair the rules may offer for a journal: a disagreement is not found this way (no supersede relation is read for a journal). */
const OFFERED_DECISIONS = new Set(["continues", "restates", "resolves"]);

const asDate = (v: unknown): Date => (v instanceof Date ? v : new Date(String(v)));
const round2 = (n: number): number => Math.round(n * 100) / 100;

// ---------------------------------------------------------------------------
// A pair, weighed
// ---------------------------------------------------------------------------

interface Weighed {
  /** The ends as the link would be kept (the later memory first for a history kind; part to whole for part_of). */
  from: Endpoint;
  to: Endpoint;
  /** What the offer says: a kind of link the rules named, "together" (the mind says the kind) or "part_of". */
  kind: "continues" | "restates" | "resolves" | "together" | "part_of";
  /** What the rules decided, for the judgments row (a pair they turned down is kept as "unrelated", not as an offer's kind). Default: kind. */
  decided?: string;
  confidence: number;
  /** Whether it is worth the mind's attention (offered in "on", and counted as "would offer" in shadow). */
  offerable: boolean;
  reason: string;
  /** The memory the night looked at to find it ("journals:12"), and the source. */
  candidate: string;
  source: PairSource;
  /** The rules' features and the model whose space the cosine is in, for a pair the rules weighed. */
  features?: LinkFeatures;
  model?: string;
  /** The thing two memories are about, for about_close. */
  entity?: number;
}

const keyOf = (w: Weighed): string => pairKeyOf(w.from, w.to);

/** The judgments row for one weighed pair, kept whatever the mode. */
async function keepJudgment(env: Env, w: Weighed, o: { callId: string; mode: PairMode; proposalId?: number; deferred?: boolean }): Promise<void> {
  // A pair worth offering that the night's allowance held back is deferred (cited.deferred, rule_did NULL), as in night-links.ts: not judged, weighed again later.
  const deferred = !!o.deferred && !o.proposalId;
  const cited = {
    candidate: w.candidate, pair: keyOf(w), source: w.source, mode: o.mode, why: w.reason,
    ...(w.features ?? {}), ...(w.model ? { embedding_model: w.model } : {}), ...(w.entity ? { entity: w.entity } : {}),
    ...(o.proposalId ? { proposal: o.proposalId } : {}), ...(deferred ? { deferred: true } : {}),
  };
  await dbOf(env).exec(`
    INSERT INTO judgments (pass, question_set, question_set_version, model, provider, call_id, question_key,
                           confidence, chosen, rule_did, cited, subject_type)
    VALUES ('links', $1, $2, $3, $4, $5, $6, $7::real, $8, $9, $10::jsonb, 'memory_pair')
  `, [QUESTION_SET, LINK_DECIDER_VERSION, MODEL, PROVIDER, o.callId, QUESTION_KEY, w.confidence, w.decided ?? w.kind,
    o.proposalId ? "offered" : deferred ? null : "kept", JSON.stringify(cited)]);
}

/**
 * SQL: the journal candidate `cand` (a text expression, 'journals:<id>') has a deferred pair (keepJudgment) not weighed since, in
 * mode "on". $V is the decider version's bind.
 */
function openDeferredSql(cand: string, v: string): string {
  return `EXISTS (
    SELECT 1 FROM judgments d
    WHERE d.pass = 'links' AND d.subject_type = 'memory_pair' AND d.question_set_version = ${v} AND d.cited ->> 'candidate' = ${cand}
      AND d.cited ->> 'deferred' = 'true' AND d.cited ->> 'mode' = 'on' AND d.chosen NOT IN ('${NO_PAIR}', '${NO_VECTOR}')
      AND NOT EXISTS (
        SELECT 1 FROM judgments y
        WHERE y.pass = 'links' AND y.subject_type = 'memory_pair' AND y.question_set_version = ${v}
          AND y.cited ->> 'pair' = d.cited ->> 'pair' AND COALESCE(y.cited ->> 'deferred', '') <> 'true' AND y.cited ->> 'mode' = 'on'))`;
}

/** Remember that a journal was looked at and had nothing to weigh, so it is not picked again every tick (night-links.ts keepPassedOver). */
async function keepPassedOver(env: Env, candidate: string, why: typeof NO_PAIR | typeof NO_VECTOR, o: { callId: string; mode: PairMode; source: PairSource }): Promise<void> {
  await dbOf(env).exec(`
    INSERT INTO judgments (pass, question_set, question_set_version, model, provider, call_id, question_key,
                           chosen, rule_did, cited, subject_type)
    VALUES ('links', $1, $2, $3, $4, $5, $6, $7, 'kept', $8::jsonb, 'memory_pair')
  `, [QUESTION_SET, LINK_DECIDER_VERSION, MODEL, PROVIDER, o.callId, QUESTION_KEY, why,
    JSON.stringify({ candidate, reason: why, source: o.source, mode: o.mode })]);
}

/** Offer one pair to the mind: a pending link proposal that carries its ends (memory/link-ends.ts). Returns its id. */
async function offerPair(env: Env, w: Weighed): Promise<number> {
  const obsId = (e: Endpoint): number | null => (e.table === "observations" ? Number(e.id) : null);
  return insertProposal(dbOf(env), {
    type: LINK_KIND, pairKey: keyOf(w), fromObsId: obsId(w.from), toObsId: obsId(w.to),
    reason: w.reason, confidence: w.confidence,
    detail: {
      kind: w.kind, source: w.source, version: LINK_DECIDER_VERSION,
      ends: [{ t: w.from.table, id: w.from.id }, { t: w.to.table, id: w.to.id }],
      ...(w.features ? { features: w.features } : {}), ...(w.model ? { model: w.model } : {}),
    },
  });
}

/** Of these pair keys, the ones already judged under this decider (shadow rows count only in shadow, so "on" weighs them again). */
async function judgedPairs(env: Env, keys: string[], mode: PairMode): Promise<Set<string>> {
  const out = new Set<string>();
  if (!keys.length) return out;
  const rows = await dbOf(env).many(`
    SELECT DISTINCT cited ->> 'pair' AS pair FROM judgments
    WHERE pass = 'links' AND subject_type = 'memory_pair' AND question_set_version = $1
      AND cited ->> 'pair' = ANY($2::text[]) AND COALESCE(cited ->> 'deferred', '') <> 'true' AND ($3::text = 'shadow' OR cited ->> 'mode' = 'on')
  `, [LINK_DECIDER_VERSION, keys, mode]);
  for (const r of rows as Array<Record<string, unknown>>) out.add(String(r.pair));
  return out;
}

/** The ends the night may not offer again, in one place: offered or linked before, or already judged. */
async function unavailable(env: Env, pairs: Array<[Endpoint, Endpoint]>, mode: PairMode, kind?: string): Promise<Set<string>> {
  const taken = await pairsTaken(env, pairs, kind);
  for (const k of await judgedPairs(env, pairs.map(([a, b]) => pairKeyOf(a, b)), mode)) taken.add(k);
  return taken;
}

// ---------------------------------------------------------------------------
// The same thing, from about rows
// ---------------------------------------------------------------------------

/**
 * The things each memory is about, by "table:id": its about rows (an `about` row of at least LINK_ABOUT_MIN_WEIGHT that the mind has
 * not declined) and, for an observation, the thing it is filed on. The mind's own self thing is in nearly every memory and is left out.
 */
export async function aboutThings(env: Env, ends: Endpoint[], selfId: number | null): Promise<Map<string, Set<number>>> {
  const out = new Map<string, Set<number>>();
  for (const e of ends) out.set(endKey(e), new Set());
  if (!ends.length) return out;
  const rows = await dbOf(env).many(`
    SELECT k.key, me.entity_id FROM unnest($1::text[], $2::text[], $3::text[]) AS k(key, t, id)
    JOIN memory_entities me ON me.mem_table = k.t AND me.mem_id = k.id
    WHERE me.role = 'about' AND me.status IN ('confirmed', 'proposed') AND me.weight >= $4::real
    UNION
    SELECT k.key, o.entity_id FROM unnest($1::text[], $2::text[], $3::text[]) AS k(key, t, id)
    JOIN observations o ON k.t = 'observations' AND o.id::text = k.id
  `, [ends.map(endKey), ends.map((e) => e.table), ends.map((e) => e.id), LINK_ABOUT_MIN_WEIGHT]);
  for (const r of rows as Array<Record<string, unknown>>) {
    const id = Number(r.entity_id);
    if (selfId !== null && id === selfId) continue;
    out.get(String(r.key))?.add(id);
  }
  return out;
}

const share = (a: Set<number> | undefined, b: Set<number> | undefined): boolean => !!a && !!b && [...a].some((x) => b.has(x));

// ---------------------------------------------------------------------------
// Journals: candidates, neighbours, weighing
// ---------------------------------------------------------------------------

interface Journal { id: number; at: Date; content: string }
interface Neighbour { end: Endpoint; at: Date; content: string; cosine: number }

/** A journal's stored vector, tagged with the model that made it; null when it has none stamped. */
async function journalVector(env: Env, id: number): Promise<{ vec: number[]; model: string } | null> {
  const row = await dbOf(env).one(`
    SELECT embedding::text AS v, embedding_model FROM embeddings
    WHERE source_type = 'journal' AND source_id = $1 ORDER BY created_at DESC NULLS LAST LIMIT 1
  `, [id]);
  if (!row?.v) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(String(row.v)); } catch { return null; }
  if (!Array.isArray(parsed) || !parsed.length) return null;
  const model = typeof row.embedding_model === "string" ? row.embedding_model : "";
  return model ? { vec: tagVector((parsed as unknown[]).map(Number), model), model } : null;
}

/**
 * Journals of the last LINK_NIGHT_WINDOW_DAYS that carry a mark (at most one link, or about a thing made in the window or on an active
 * thread), newest first, not yet weighed under this decider in this mode, nor passed over lately; and, in "on", any journal with a pair
 * the night's allowance deferred and not weighed since, whatever its age or marks.
 */
async function recentJournals(env: Env, now: Date, mode: PairMode, limit: number): Promise<Journal[]> {
  const since = new Date(now.getTime() - LINK_NIGHT_WINDOW_DAYS * 86_400_000).toISOString();
  const rows = await dbOf(env).many(`
    SELECT * FROM (
      SELECT j.id, j.created_at, j.content,
        (CASE WHEN (SELECT COUNT(*) FROM memory_links ml
                    WHERE NOT ml.shadow AND ml.status IN ('proposed', 'confirmed')
                      AND ((ml.from_table = 'journals' AND ml.from_id = j.id::text) OR (ml.to_table = 'journals' AND ml.to_id = j.id::text))) <= 1
              THEN 1 ELSE 0 END)
        + (CASE WHEN EXISTS (SELECT 1 FROM memory_entities me JOIN entities e ON e.id = me.entity_id
                             WHERE me.mem_table = 'journals' AND me.mem_id = j.id::text AND me.status <> 'declined' AND e.created_at > $1::timestamptz)
                THEN 1 ELSE 0 END)
        + (CASE WHEN EXISTS (SELECT 1 FROM memory_entities me JOIN thread_entities te ON te.entity_id = me.entity_id
                             JOIN threads t ON t.id = te.thread_id AND t.status = 'active'
                             WHERE me.mem_table = 'journals' AND me.mem_id = j.id::text AND me.status <> 'declined')
                THEN 1 ELSE 0 END) AS tags,
        ($4::text = 'on' AND ${openDeferredSql("'journals:' || j.id::text", "$3")}) AS deferred_open
      FROM journals j
      WHERE COALESCE(j.known_as, '') <> 'derived'
        -- A journal with a pair the night's allowance deferred comes back whatever its age (round 2, links finding 14).
        AND ((j.created_at > $2::timestamptz AND NOT EXISTS (
          SELECT 1 FROM judgments x
          WHERE x.pass = 'links' AND x.subject_type = 'memory_pair' AND x.question_set_version = $3
            AND x.cited ->> 'candidate' = 'journals:' || j.id::text
            AND ((x.chosen NOT IN ('${NO_PAIR}', '${NO_VECTOR}') AND COALESCE(x.cited ->> 'deferred', '') <> 'true' AND ($4::text = 'shadow' OR x.cited ->> 'mode' = 'on'))
              OR (x.chosen IN ('${NO_PAIR}', '${NO_VECTOR}')
                  AND x.at > $5::timestamptz - make_interval(days => CASE WHEN x.chosen = '${NO_PAIR}' THEN $6::int ELSE $7::int END)))))
          OR ($4::text = 'on' AND ${openDeferredSql("'journals:' || j.id::text", "$3")}))
    ) c
    WHERE c.tags > 0 OR c.deferred_open
    ORDER BY c.tags DESC, c.created_at DESC, c.id DESC
    LIMIT ${Math.max(1, Math.floor(limit))}
  `, [since, since, LINK_DECIDER_VERSION, mode, now.toISOString(), NOPAIR_RECHECK_DAYS, NOVECTOR_RECHECK_DAYS]);
  return (rows as Array<Record<string, unknown>>).map((r) => ({ id: Number(r.id), at: asDate(r.created_at), content: String(r.content ?? "") }));
}

/** The cosine of one journal to each of some observations and journals, in the same model's space; one of another model, or none, is left out. */
async function cosinesFromJournal(env: Env, journalId: number, obsIds: number[], journalIds: number[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!obsIds.length && !journalIds.length) return out;
  const rows = await dbOf(env).many(`
    SELECT ne.source_type AS st, ne.source_id AS sid, 1 - (ne.embedding <=> ce.embedding) AS cosine
    FROM embeddings ce
    JOIN embeddings ne ON ne.embedding_model = ce.embedding_model
                      AND ((ne.source_type = 'observation' AND ne.source_id = ANY($1::int[]))
                        OR (ne.source_type = 'journal' AND ne.source_id = ANY($2::int[])))
    WHERE ce.source_type = 'journal' AND ce.source_id = $3
  `, [obsIds, journalIds, journalId]);
  for (const r of rows as Array<Record<string, unknown>>) {
    out.set(`${r.st === "observation" ? "observations" : "journals"}:${r.sid}`, Number(r.cosine));
  }
  return out;
}

/**
 * The memories a journal is weighed beside: the nearest stored vectors of observations and journals (at most LINK_NEIGHBOURS), and up
 * to SAME_THING_NEIGHBOURS more that are about a thing the journal is about, nearest first, each at or above the neighbour bar. A
 * recent journal is weighed against older memories only (a link points back); an old one, from the cursor, against any age.
 */
async function neighboursOfJournal(
  env: Env, j: Journal, bars: SimilarityThresholds, vec: number[], o: { anyAge: boolean; selfId: number | null },
): Promise<Neighbour[]> {
  const cosines = new Map<string, number>();
  const via = new Map<string, "vector" | "thing">();
  const found = await queryVectors(env, vec, { topK: VECTOR_TOPK, returnMetadata: "all", filter: { sourceTypes: ["observation", "journal"] } });
  for (const m of found.matches || []) {
    const obs = /^obs-\d+-(\d+)$/.exec(String(m.id));
    const jr = /^journal-(\d+)$/.exec(String(m.id));
    const key = obs ? `observations:${obs[1]}` : jr ? `journals:${jr[1]}` : null;
    if (key && key !== `journals:${j.id}`) { cosines.set(key, Number(m.score)); via.set(key, "vector"); }
  }
  // Memories about a thing this journal is about, most recent first.
  const mine = (await aboutThings(env, [{ table: "journals", id: String(j.id) }], o.selfId)).get(`journals:${j.id}`);
  if (mine?.size) {
    const rows = await dbOf(env).many(`
      SELECT t, id FROM (
        SELECT 'observations' AS t, ob.id::text AS id, ob.added_at AS at FROM observations ob
        WHERE ob.entity_id = ANY($1::int[]) AND ob.archived_at IS NULL
        UNION ALL
        SELECT 'observations', ob.id::text, ob.added_at FROM memory_entities me JOIN observations ob ON me.mem_table = 'observations' AND me.mem_id = ob.id::text
        WHERE me.entity_id = ANY($1::int[]) AND me.role = 'about' AND me.status IN ('confirmed', 'proposed') AND me.weight >= $2::real AND ob.archived_at IS NULL
        UNION ALL
        SELECT 'journals', jo.id::text, jo.created_at FROM memory_entities me JOIN journals jo ON me.mem_table = 'journals' AND me.mem_id = jo.id::text
        WHERE me.entity_id = ANY($1::int[]) AND me.role = 'about' AND me.status IN ('confirmed', 'proposed') AND me.weight >= $2::real AND jo.id <> $3
      ) s
      WHERE ($4::boolean OR s.at < $5::timestamptz)
      ORDER BY s.at DESC LIMIT ${SAME_THING_NEIGHBOURS * 3}
    `, [[...mine], LINK_ABOUT_MIN_WEIGHT, j.id, o.anyAge, j.at.toISOString()]);
    const extraObs: number[] = [];
    const extraJournals: number[] = [];
    for (const r of rows as Array<Record<string, unknown>>) {
      const key = `${r.t}:${r.id}`;
      if (via.has(key)) continue;
      (r.t === "observations" ? extraObs : extraJournals).push(Number(r.id));
      via.set(key, "thing");
    }
    for (const [key, cosine] of await cosinesFromJournal(env, j.id, extraObs, extraJournals)) cosines.set(key, cosine);
    for (const [key, v] of [...via]) if (v === "thing" && !cosines.has(key)) via.delete(key);
  }
  const wanted = [...cosines.entries()].filter(([, c]) => c >= bars.linkNeighbour).map(([key]) => key);
  if (!wanted.length) return [];
  const obsIds = wanted.filter((k) => k.startsWith("observations:")).map((k) => Number(k.slice("observations:".length)));
  const journalIds = wanted.filter((k) => k.startsWith("journals:")).map((k) => Number(k.slice("journals:".length)));
  const rows = await dbOf(env).many(`
    SELECT 'observations' AS t, ob.id::text AS id, ob.added_at AS at, ob.content FROM observations ob JOIN entities e ON e.id = ob.entity_id
    WHERE ob.id = ANY($1::int[]) AND ob.archived_at IS NULL AND COALESCE(ob.known_as, '') <> 'derived'
      AND COALESCE(ob.source, '') <> 'consolidated' AND e.closed_at IS NULL
    UNION ALL
    SELECT 'journals', jo.id::text, jo.created_at, jo.content FROM journals jo
    WHERE jo.id = ANY($2::int[]) AND COALESCE(jo.known_as, '') <> 'derived' AND jo.id <> $3
  `, [obsIds, journalIds, j.id]);
  const all = (rows as Array<Record<string, unknown>>)
    .map((r): Neighbour & { via: string } => {
      const end: Endpoint = { table: r.t as "observations" | "journals", id: String(r.id) };
      return { end, at: asDate(r.at), content: String(r.content ?? ""), cosine: cosines.get(endKey(end)) ?? 0, via: via.get(endKey(end)) ?? "vector" };
    })
    .filter((n) => o.anyAge || n.at.getTime() < j.at.getTime())
    .sort((a, b) => b.cosine - a.cosine || (a.end.id < b.end.id ? 1 : -1));
  const take = (source: string, n: number) => all.filter((x) => x.via === source).slice(0, n);
  return [...take("vector", LINK_NEIGHBOURS), ...take("thing", SAME_THING_NEIGHBOURS)].sort((a, b) => b.cosine - a.cosine);
}

/** Weigh a journal beside its neighbours, one decision for each pair: the later of the two is the newer in the rules. */
function weighJournalPairs(
  j: Journal, neighbours: Neighbour[], things: Map<string, Set<number>>, bars: SimilarityThresholds, model: string, source: PairSource,
): Weighed[] {
  const me: Endpoint = { table: "journals", id: String(j.id) };
  return neighbours.map((n) => {
    const jLater = j.at.getTime() >= n.at.getTime();
    const [later, earlier] = jLater ? [{ end: me, at: j.at, content: j.content }, n] : [n, { end: me, at: j.at, content: j.content }];
    const features = linkFeatures({
      cosine: n.cosine,
      sameEntity: share(things.get(endKey(me)), things.get(endKey(n.end))),
      gapDays: (later.at.getTime() - earlier.at.getTime()) / 86_400_000,
      supersedeRelation: false,
      newerText: later.content,
      olderText: earlier.content,
      bars,
    });
    const decision = decideLink(features, bars);
    return {
      from: later.end, to: earlier.end,
      kind: (OFFERED_DECISIONS.has(decision.kind) ? decision.kind : "continues") as Weighed["kind"], decided: decision.kind,
      confidence: decision.confidence, reason: decision.why, features, model, candidate: endKey(me), source,
      offerable: OFFERED_DECISIONS.has(decision.kind) && decision.confidence >= LINK_OFFER_CONFIDENCE,
    };
  });
}

// ---------------------------------------------------------------------------
// The pass
// ---------------------------------------------------------------------------

interface Ctx {
  env: Env;
  now: Date;
  mode: PairMode;
  callId: string;
  selfId: number | null;
  room: OfferRoom;
  result: PairsResult;
}

/** Offers made tonight by one source (its own cap). */
async function offeredBy(env: Env, callId: string, source: PairSource): Promise<number> {
  const row = await dbOf(env).one(`
    SELECT COUNT(*) AS n FROM judgments WHERE pass = 'links' AND call_id = $1 AND rule_did = 'offered' AND cited ->> 'source' = $2
  `, [callId, source]);
  return Number(row?.n ?? 0);
}

/** Journals (recent and, as the cursor walks them, old) weighed whole or not at all. Returns false when a cap ended the run. */
async function weighJournals(
  ctx: Ctx, journals: Journal[], source: "journals" | "cursor", budget: { candidates: number }, handled: Set<number> = new Set(),
): Promise<boolean> {
  const { env, mode, callId } = ctx;
  for (const j of journals) {
    if (budget.candidates <= 0) return true;
    const cand = `journals:${j.id}`;
    // `handled` is every journal this call is finished with (the cursor moves past exactly these), added once its pairs are kept or it is passed over.
    const stored = await journalVector(env, j.id);
    if (!stored) { if (source === "journals") await keepPassedOver(env, cand, NO_VECTOR, { callId, mode, source }); handled.add(j.id); continue; }
    const bars = thresholdsForVector(stored.vec);
    const neighbours = await neighboursOfJournal(env, j, bars, stored.vec, { anyAge: source === "cursor", selfId: ctx.selfId });
    const ends = neighbours.map((n) => n.end);
    const me: Endpoint = { table: "journals", id: String(j.id) };
    const things = await aboutThings(env, [me, ...ends], ctx.selfId);
    const taken = await unavailable(env, ends.map((e) => [me, e] as [Endpoint, Endpoint]), mode);
    const free = neighbours.filter((n) => !taken.has(pairKeyOf(me, n.end)));
    const pairs = weighJournalPairs(j, free, things, bars, stored.model, source);
    if (!pairs.length) { if (source === "journals") await keepPassedOver(env, cand, NO_PAIR, { callId, mode, source }); handled.add(j.id); continue; }
    const offerable = pairs.filter((p) => p.offerable);
    if (mode === "on" && offerable.length) {
      // A candidate whose offers a cap would hold back is not kept at all: it is weighed again whole when there is room.
      const r = ctx.room;
      if (r.linkPending >= LINK_PENDING_CAP || (r.linkPending > 0 && r.linkPending + offerable.length > LINK_PENDING_CAP)) {
        ctx.result.stopped = "pending_cap";
        return false;
      }
      if (r.offeredTonight >= r.limit || (r.offeredTonight > 0 && r.offeredTonight + offerable.length > r.limit)) {
        ctx.result.stopped = r.limit === 0 ? "queue_behind" : "offers_tonight";
        return false;
      }
    }
    budget.candidates--;
    ctx.result.candidates++;
    let deferred = false;
    for (const p of pairs) {
      if (mode === "on" && p.offerable && mayOffer(ctx.room)) {
        const proposalId = await offerPair(env, p);
        await keepJudgment(env, p, { callId, mode, proposalId });
        ctx.room.offeredTonight++;
        ctx.room.linkPending++;
        ctx.result.offered++;
        ctx.result.bySource[source].offered++;
      } else {
        const hold = mode === "on" && p.offerable;
        await keepJudgment(env, p, { callId, mode, deferred: hold });
        if (hold) deferred = true;
      }
      ctx.result.weighed++;
      ctx.result.bySource[source].weighed++;
    }
    // A journal with a pair held back is not finished with: the cursor stops before it, and it is weighed again later.
    if (!deferred) handled.add(j.id);
  }
  return true;
}

/** The cursor walk: the next few old journals after the cursor, a bounded number a night. The cursor moves past every journal read. */
async function walkOldJournals(ctx: Ctx): Promise<boolean> {
  const { env, mode, callId } = ctx;
  const key = `journals:${mode}`;
  const cur = await dbOf(env).one(`SELECT after_id, night, night_rows FROM night_link_cursor WHERE cursor_key = $1`, [key]);
  const used = cur && cur.night === callId ? Number(cur.night_rows) : 0;
  const take = LINK_CURSOR_NIGHTLY - used;
  if (take <= 0) return true;
  const after = cur ? Number(cur.after_id) : 0;
  const rows = await dbOf(env).many(`
    SELECT id, created_at, content FROM journals WHERE id > $1 AND COALESCE(known_as, '') <> 'derived' ORDER BY id LIMIT ${take}
  `, [after]);
  const journals = (rows as Array<Record<string, unknown>>).map((r) => ({ id: Number(r.id), at: asDate(r.created_at), content: String(r.content ?? "") }));
  if (!journals.length) return true;
  // The ones the recent pass has already weighed are passed over, but the cursor still moves past them.
  const judged = await dbOf(env).many(`
    SELECT DISTINCT cited ->> 'candidate' AS candidate FROM judgments
    WHERE pass = 'links' AND subject_type = 'memory_pair' AND question_set_version = $1 AND cited ->> 'candidate' = ANY($2::text[])
      AND chosen NOT IN ('${NO_PAIR}', '${NO_VECTOR}') AND COALESCE(cited ->> 'deferred', '') <> 'true' AND ($3::text = 'shadow' OR cited ->> 'mode' = 'on')
      AND NOT ($3::text = 'on' AND ${openDeferredSql("cited ->> 'candidate'", "$1")})
  `, [LINK_DECIDER_VERSION, journals.map((j) => `journals:${j.id}`), mode]);
  const done = new Set((judged as Array<Record<string, unknown>>).map((r) => String(r.candidate)));
  const fresh = journals.filter((j) => !done.has(`journals:${j.id}`));
  const handled = new Set<number>();
  const ok = await weighJournals(ctx, fresh, "cursor", { candidates: take }, handled);
  // The cursor moves past every journal read from the start up to the first one a cap left unweighed.
  let readUpTo = after;
  let readCount = 0;
  for (const j of journals) {
    if (!done.has(`journals:${j.id}`) && !handled.has(j.id)) break;
    readUpTo = j.id;
    readCount++;
  }
  if (readCount > 0) {
    await dbOf(env).exec(`
      INSERT INTO night_link_cursor (cursor_key, after_id, night, night_rows, updated_at) VALUES ($1, $2, $3, $4, NOW())
      ON CONFLICT (cursor_key) DO UPDATE SET after_id = EXCLUDED.after_id, night = EXCLUDED.night, night_rows = EXCLUDED.night_rows, updated_at = NOW()
    `, [key, readUpTo, callId, used + readCount]);
  }
  return ok;
}

// ---------------------------------------------------------------------------
// About the same thing, close in time
// ---------------------------------------------------------------------------

/** The kinds about_close reads, with their ids as text. Observations are only ever the partner of another kind. */
const CLOSE_KINDS: readonly AboutTable[] = ["journals", "lessons", "predictions", "inner_entries", "threads", "tensions", "events", "observations"];

/** One select over a kind's live, non-derived rows recorded after $1: (t, id, at). */
function closeKindSql(table: AboutTable): string {
  const s = endShape(table as Parameters<typeof endShape>[0]);
  const live = aboutKindSpec(table).live;
  return `SELECT '${table}'::text AS t, id::text AS id, ${s.at} AS at FROM ${table} WHERE ${s.at} > $1::timestamptz AND (${live}) AND NOT COALESCE(${s.derived}, FALSE)`;
}

/**
 * Pairs of memories about the same thing, written close in time, newest pair first within the window: the newer one recorded in the last
 * LINK_NIGHT_WINDOW_DAYS, the other at most LINK_ABOUT_CLOSE_HOURS before it. Both must be about it (see the header). Two observations
 * are left to the observation pass; a pair written in one second is one write. The best claim comes first (confidence), one row a pair.
 * A pair already judged, offered or linked is left out before the LIMIT (round 2, links finding 12), as unavailable() would after it:
 * otherwise the top of a busy thing's list could be all old pairs, and the night would see nothing new.
 */
async function aboutClosePairs(ctx: Ctx, limit: number): Promise<Weighed[]> {
  const { env, now } = ctx;
  const windowStart = new Date(now.getTime() - LINK_NIGHT_WINDOW_DAYS * 86_400_000);
  const earliest = new Date(windowStart.getTime() - LINK_ABOUT_CLOSE_HOURS * 3_600_000);
  const rows = await dbOf(env).many(`
    WITH m AS (
      ${CLOSE_KINDS.map(closeKindSql).join("\n      UNION ALL\n      ")}
    ), a AS (
      SELECT me.mem_table AS t, me.mem_id AS id, me.entity_id, me.weight::float AS weight FROM memory_entities me
      WHERE me.role = 'about' AND me.status IN ('confirmed', 'proposed') AND me.weight >= $2::real
      UNION ALL
      SELECT 'observations', ob.id::text, ob.entity_id, 1.0 FROM observations ob WHERE ob.added_at > $1::timestamptz
    ), ma AS (
      SELECT m.t, m.id, m.at, a.entity_id, a.weight FROM m JOIN a ON a.t = m.t AND a.id = m.id
      JOIN entities en ON en.id = a.entity_id AND en.closed_at IS NULL
      WHERE $5::int IS NULL OR a.entity_id <> $5::int
    ), p AS (
      SELECT n.t AS nt, n.id AS nid, n.at AS nat, o.t AS ot, o.id AS oid, o.at AS oat, n.entity_id,
             LEAST(n.weight, o.weight) AS w, EXTRACT(EPOCH FROM (n.at - o.at)) / 3600.0 AS gap_hours,
             -- pairKeyOf: the two "table:id" keys in code-unit order, joined by "|".
             CASE WHEN (n.t || ':' || n.id) COLLATE "C" < (o.t || ':' || o.id) COLLATE "C"
                  THEN n.t || ':' || n.id || '|' || o.t || ':' || o.id
                  ELSE o.t || ':' || o.id || '|' || n.t || ':' || n.id END AS pair_key
      FROM ma n JOIN ma o ON o.entity_id = n.entity_id AND NOT (o.t = n.t AND o.id = n.id)
      WHERE n.at > $3::timestamptz AND o.at < n.at AND n.at - o.at >= INTERVAL '2 seconds'
        AND n.at - o.at <= make_interval(hours => $4::int)
        AND NOT (n.t = 'observations' AND o.t = 'observations')
    )
    SELECT p.* FROM p
    -- Judged under this decider (judgedPairs: a deferred pair comes back, and in "on" only "on" rows count).
    WHERE NOT EXISTS (
        SELECT 1 FROM judgments j
        WHERE j.subject_type = 'memory_pair' AND (j.cited ->> 'pair') = p.pair_key AND j.pass = 'links' AND j.question_set_version = $6
          AND COALESCE(j.cited ->> 'deferred', '') <> 'true' AND ($7::text = 'shadow' OR j.cited ->> 'mode' = 'on'))
      -- Offered (pairsTaken: an offer that expired long ago may be made again).
      AND NOT EXISTS (
        SELECT 1 FROM daemon_proposals dp
        WHERE dp.pair_key = p.pair_key AND dp.proposal_type = 'link'
          AND NOT (dp.status = 'expired' AND dp.resolved_at < NOW() - make_interval(days => $8::int)))
      -- Linked, of any kind, or declined as a link (pairsTaken).
      AND NOT EXISTS (
        SELECT 1 FROM memory_links ml
        WHERE NOT ml.shadow AND ml.status IN ('proposed', 'confirmed', 'declined')
          AND ((ml.from_table = p.nt AND ml.from_id = p.nid AND ml.to_table = p.ot AND ml.to_id = p.oid)
            OR (ml.from_table = p.ot AND ml.from_id = p.oid AND ml.to_table = p.nt AND ml.to_id = p.nid)))
    ORDER BY p.w * (1 - 0.3 * p.gap_hours / $4::int) DESC, p.nat DESC
    LIMIT ${LINK_PAIR_SCAN * 4}
  `, [earliest.toISOString(), LINK_ABOUT_MIN_WEIGHT, windowStart.toISOString(), LINK_ABOUT_CLOSE_HOURS, ctx.selfId,
    LINK_DECIDER_VERSION, ctx.mode, LINK_REOFFER_AFTER_DAYS]);
  const best = new Map<string, Weighed>();
  for (const r of rows as Array<Record<string, unknown>>) {
    const newer: Endpoint = canonicalEnd({ table: r.nt as Endpoint["table"], id: String(r.nid) });
    const older: Endpoint = canonicalEnd({ table: r.ot as Endpoint["table"], id: String(r.oid) });
    const gap = Number(r.gap_hours);
    const w = Number(r.w);
    const confidence = round2(w * (1 - 0.3 * Math.min(1, gap / LINK_ABOUT_CLOSE_HOURS)));
    const pair: Weighed = {
      // The same bar as every other source (audit 5, finding 6): a light pair far apart in time is weighed and kept, not offered.
      from: newer, to: older, kind: "together", confidence, offerable: confidence >= LINK_OFFER_CONFIDENCE,
      reason: LINK_REASON_ABOUT_CLOSE(gap, `weights ${w.toFixed(2)}`),
      candidate: endKey(newer), source: "about_close", entity: Number(r.entity_id),
    };
    const key = keyOf(pair);
    if (!best.has(key) || best.get(key)!.confidence < confidence) best.set(key, pair);
  }
  return [...best.values()].sort((a, b) => b.confidence - a.confidence).slice(0, limit);
}

// ---------------------------------------------------------------------------
// A journal that is part of an event
// ---------------------------------------------------------------------------

async function partOfPairs(ctx: Ctx, limit: number): Promise<Weighed[]> {
  const found = await readEventPartOf(ctx.env, ctx.now, {
    windowDays: LINK_PART_OF_WINDOW_DAYS, timeZone: mindTimeZone(ctx.env), selfEntityId: ctx.selfId, limit,
  });
  return found.map((f): Weighed => {
    const confidence = round2(0.5 + 0.4 * (f.shared / Math.max(1, f.ofThings)));
    return {
      from: { table: "journals", id: String(f.journalId) }, to: { table: "events", id: String(f.eventId) },
      kind: "part_of", confidence, offerable: confidence >= LINK_OFFER_CONFIDENCE,
      reason: LINK_REASON_PART_OF(f.shared, f.ofThings), candidate: `events:${f.eventId}`, source: "event_part_of",
    };
  });
}

/**
 * Settle pairs found by a source that has no candidate of its own (about_close, event_part_of): in shadow every one is kept as weighed;
 * in "on" the offerable ones are offered best first, as far as the source's own cap and the night's room go, and a pair the caps could
 * not hold is left unweighed so it is found again. Returns false when a night-wide cap ended the run.
 */
async function settle(ctx: Ctx, pairs: Weighed[], source: PairSource, cap: number): Promise<boolean> {
  const { env, mode, callId } = ctx;
  let offeredHere = mode === "on" ? await offeredBy(env, callId, source) : 0;
  for (const p of pairs) {
    if (mode === "on" && p.offerable) {
      if (offeredHere >= cap) continue;
      if (!mayOffer(ctx.room)) {
        ctx.result.stopped = ctx.room.linkPending >= LINK_PENDING_CAP ? "pending_cap" : ctx.room.limit === 0 ? "queue_behind" : "offers_tonight";
        return false;
      }
      const proposalId = await offerPair(env, p);
      await keepJudgment(env, p, { callId, mode, proposalId });
      offeredHere++;
      ctx.room.offeredTonight++;
      ctx.room.linkPending++;
      ctx.result.offered++;
      ctx.result.bySource[source].offered++;
    } else if (mode === "shadow" || !p.offerable) {
      await keepJudgment(env, p, { callId, mode });
    } else {
      continue;
    }
    ctx.result.candidates++;
    ctx.result.weighed++;
    ctx.result.bySource[source].weighed++;
  }
  return true;
}

/**
 * Candidates weighed tonight by every source here, against the night's bound (LINK_NIGHT_CANDIDATES is candidates, each with up to
 * LINK_NEIGHBOURS pairs). Round 2, links finding 2: this counted pairs, so eight journals with five neighbours each ended the night.
 */
async function weighedTonight(env: Env, callId: string): Promise<number> {
  const row = await dbOf(env).one(`
    SELECT COUNT(DISTINCT cited ->> 'candidate') AS n FROM judgments
    WHERE pass = 'links' AND subject_type = 'memory_pair' AND call_id = $1 AND chosen NOT IN ('${NO_PAIR}', '${NO_VECTOR}')
  `, [callId]);
  return Number(row?.n ?? 0);
}

/**
 * One night tick's pairs of any kind of memory for one mind, in `mode` (shadow or on). Nothing runs without the `links` switch. Bounded:
 * at most LINK_TICK_CANDIDATES journals a tick, LINK_CURSOR_NIGHTLY old ones a night, LINK_NIGHT_CANDIDATES things weighed a night.
 * The caller reads the night's room (night-links-queue.ts) and passes the same one to every part of the tick, so the nightly allowance,
 * which falls as the mind's queue grows, is shared.
 */
export async function runMemoryPairs(
  env: Env, now: Date, mode: PairMode, o: { callId: string; room: OfferRoom },
): Promise<PairsResult> {
  const zero = () => ({ weighed: 0, offered: 0 });
  const result: PairsResult = {
    weighed: 0, candidates: 0, offered: 0,
    bySource: { journals: zero(), cursor: zero(), about_close: zero(), event_part_of: zero() },
  };
  if (!(await readMindFlag(env, "links"))) return result;
  const self = await readSelf(env).catch(() => ({ state: "unanchored" as const }));
  const ctx: Ctx = { env, now, mode, callId: o.callId, selfId: self.state === "anchored" ? self.entityId : null, room: o.room, result };

  const tonight = await weighedTonight(env, o.callId);
  const budget = { candidates: Math.min(LINK_TICK_CANDIDATES, LINK_NIGHT_CANDIDATES - tonight) };
  if (budget.candidates > 0) {
    if (!(await weighJournals(ctx, await recentJournals(env, now, mode, LINK_TICK_CANDIDATES * 3), "journals", budget))) return result;
  }
  // The walk has its own nightly bound (LINK_CURSOR_NIGHTLY), so recent journals never starve it.
  if (!(await walkOldJournals(ctx))) return result;
  // about_close and event_part_of draw on the same night's bound, in both modes (round 2, links finding 2): "on" used to look through
  // LINK_PAIR_SCAN of each whatever the night had left, and keep a judgment for every one it could not offer, so one tick could end the
  // night for the journals. Each takes what is left when it runs.
  const scanRoom = LINK_NIGHT_CANDIDATES - (await weighedTonight(env, o.callId));
  if (scanRoom > 0) {
    const close = await aboutClosePairs(ctx, LINK_PAIR_SCAN);
    const free = await unavailable(env, close.map((p) => [p.from, p.to] as [Endpoint, Endpoint]), mode);
    if (!(await settle(ctx, close.filter((p) => !free.has(keyOf(p))).slice(0, scanRoom), "about_close", LINK_ABOUT_CLOSE_NIGHTLY))) return result;
  }
  const partRoom = LINK_NIGHT_CANDIDATES - (await weighedTonight(env, o.callId));
  if (partRoom > 0) {
    const parts = await partOfPairs(ctx, LINK_PAIR_SCAN);
    const freeParts = await unavailable(env, parts.map((p) => [p.from, p.to] as [Endpoint, Endpoint]), mode, "part_of");
    if (!(await settle(ctx, parts.filter((p) => !freeParts.has(keyOf(p))).slice(0, partRoom), "event_part_of", LINK_PART_OF_NIGHTLY))) return result;
  }
  return result;
}
