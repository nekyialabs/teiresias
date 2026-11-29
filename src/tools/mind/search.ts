/**
 * handleMindSearch — hybrid (vector + full-text) search across the mind.
 * Filters, multi-factor composite scoring (mood is one small term in it).
 *
 * Being shown in search is not being used (Simon, 25 Oct 2026): search writes
 * no access (`access_count`/`last_accessed_at`) for what it shows. A memory is
 * touched by citing it, linking it, opening it by id or sitting with it. With
 * the mind's search_seen switch on, the three highest ranked memories shown
 * get seen_in_search_at, which only the deep pass reads (stampSeenInSearch).
 *
 * design.json tool_surface: "mind_search: event grouping, badges, a separate
 * derived section, a how_known filter, happened_at date filters". The hybrid
 * core, the composite on recorded time ("recency scoring stays on recorded
 * time, so old imports do not sink") and the mood term are the search the
 * house has always run. On top of it:
 *
 *   - Happenings: a memory kept with a happening (event_id) is listed under
 *     it, and a happening whose own vector (event-{id}, title and gist) is
 *     close to the query is listed even when none of its memories is.
 *   - Badges: only told rows ('[told by Sam · heard 22 Sep 2026]') and
 *     derived ones. Every other row reads as it always did. Each memory is
 *     dated: when it happened, or "by at least" the day it was recorded.
 *   - The daemon's reading: derived rows (consolidations, reflections,
 *     dreams) never take a memory's slot. They are listed after the
 *     memories under Simon's heading, "The daemon's reading — cited, not
 *     mine", each with what it cites, or "sources not recorded".
 *   - how_known filters on how a memory is known (a row with none is
 *     'unknown'); date_from / date_to filter on happened_at, in the mind's
 *     days. Where nothing says when it happened, recorded time is only an
 *     upper bound: such a row can meet date_to, never date_from. Both apply to
 *     every memory kind and to happenings, on the nearest rows the search
 *     found, so a reply with none says "none of the nearest N". keyword is
 *     the search's own filter, on every kind, before its cut (round 2, fix 18).
 *     source, entity and weight stay observation filters.
 *
 * Grown organs (phase 3 step 11, 0034): entries of a grown organ that feeds
 * search are matched by text and listed after the results when the query has
 * no filter. A mind with no matching entry sees the results unchanged.
 *
 * entity naming a name merged away (0050), where no live entity has it in
 * any case, filters by the entity it went into, and the filter line says so
 * (memory/aliases.ts; Ghost, 5 Oct). With no such name, it is as it was.
 *
 * Ageing (phase 7 n6; Simon 1, Ghost 2): a search returns a belief the
 * mind overturned at full strength, ranked and shown as any other. For an
 * armed mind, when one it shows is quiet where memories come unprompted,
 * one line after the results names it with its overturn
 * (memory/ageing.ts quietFoundLine). For any other mind, and any search
 * that shows none, nothing is added.
 */

import type { Env, MCPToolDefinition } from "../../types";
import {
  searchHybrid, searchVectors, wordsOnlyLine,
} from "../../shared/mind-helpers";
import { clampShare, pickShown, scoreText } from "../../shared/hybrid-search";
import { readYieldsOrNone, settleBelow, type Yields } from "../../shared/newer-first";
import { getSubconsciousState } from "../../daemon/state";
import { emotionMatchesMood } from "../../daemon/mood";
import {
  SEARCH_SCORING, RECENCY_DECAY_RATE, ACCESS_GROWTH_RATE, SEARCH_CARRIED, MAX_N_RESULTS, HOW_KNOWN_FILTER,
} from "../../shared/constants";
import { CARRIED_SOURCE_TYPES } from "../../shared/carried-vectors";
import { BASELINE_THRESHOLDS, thresholdsForResult, type SimilarityThresholds } from "../../shared/thresholds";
import type { VectorMatch } from "../../vectors";
import { entryDay, searchOrganEntries, type EntryRow } from "../../memory/organs";
import { houseDay } from "../../shared/time";
import { zoneFor } from "../../memory/when";
import { onFirstLine, MergedName } from "../../memory/aliases";
import { resolveEntity } from "../../memory/entity-resolve";
import { describeFragmentProvenance, parseFragmentId, type LatentFragment } from "../../memory/dreams";
import { daemonPassOf } from "../../memory/context";
import { ageingKey, quietFoundLine, readAgeingLens } from "../../memory/ageing";
import { entityNamedFor } from "./search-entity";
import { searchExtras, shownEndpoints } from "./search-connected";
import { aboutNamedSections, linkTermsFor, namedThingsOf, type RankCandidate } from "./search-links";
import { readMindFlag } from "../../shared/mind-settings";
import { ABOUT_THIS_CHARS } from "../../shared/constants";
import { ABOUT_THIS_LINE } from "../../voice/about";
import {
  candidateOf, candidatesOf, closestBlock, closestShownIds, closestTop, memoryRef, ownCosine, SEARCH_CLOSEST_MIN, sunkSeats, type ClosestCandidate,
} from "./search-closest";
import { badge, happeningLine, markWhen, readHappenings, readMarks, queryRows, Happening, Mark } from "../../memory/marks";
import { modelTag } from "../../memory/written-model";
import {
  ARCHIVED_RANKED_DOWN_TAG, WORD_MATCH_LABEL, MERGED_NAME_READ, SEARCH_ORGAN_TOLD, SEARCH_ORGAN_OPEN,
  SEARCH_ORGAN_CLOSED, SEARCH_ORGAN_NAME, SEARCH_ORGANS_HEADING, SEARCH_HOW_KNOWN_ONE_OF, SEARCH_TITLE,
  SEARCH_NO_RESULTS, SEARCH_ONLY_RETIRED, SEARCH_FILTERS_MATCHED_NONE, SEARCH_FILTERS_NONE_NEAREST, SEARCH_TEXT_MATCH_TITLE, SEARCH_TEXT_MATCH_ROW, SEARCH_ENTITIES_HEADING, SEARCH_ENTITY_ROW,
  SEARCH_HAPPENING_TAGS, SEARCH_EVENT_REF, SEARCH_FILTER_DATES_NOTE, SEARCH_FILTERS_LINE, SEARCH_JOURNAL_NESTED,
  SEARCH_JOURNAL_ROW, SEARCH_MEMORY_NESTED, SEARCH_TAG_ARCHIVED, SEARCH_TAG_SUPERSEDED, SEARCH_MEMORY_ROW,
  SEARCH_HAPPENINGS_HEADING, SEARCH_MEMORIES_HEADING,
  SEARCH_DERIVED_HEADING, SEARCH_SOURCES_NOT_RECORDED, SEARCH_DREAM_ROW,
  SEARCH_ABOUT_JOURNAL, SEARCH_DERIVED_ROW, SEARCH_THREADS_HEADING, SEARCH_THREAD_ROW, SEARCH_SPINE_HEADING,
  SEARCH_SPINE_ROW, SEARCH_IDENTITY_REF, SEARCH_CITES_MORE, SEARCH_CITES, MIND_SEARCH_DESCRIPTION, MIND_SEARCH_PARAMS,
  SEARCH_ABOUT_NAMED_HEADING,
} from "../../voice/memory";
import { oneLine, snippet } from "../../shared/text";
import { readLabel } from "../../voice/common";
import { dbOf, marks } from "../../db";

/** badge, and, with model_stamp on, the model beside a line written under one other than this session's (memory/written-model.ts). */
const badged = (mark: Mark | undefined): string => badge(mark) + modelTag(mark?.writtenModel);

type MatchType = "entity" | "image" | "dream" | "journal" | "thread" | "identity" | "observation";

/**
 * Which kind a vector match is. Dreams fell through to 'observation' once and
 * printed twice (there and under Dreams); each match now has exactly one kind
 * and so renders exactly once.
 */
export function searchMatchType(id: string, meta: Record<string, unknown> | undefined): MatchType {
  if (meta?.source === "entity") return "entity";
  if (meta?.source === "image" || id.startsWith("img-")) return "image";
  if (meta?.source === "dream" || id.startsWith("dream-")) return "dream";
  if (meta?.source === "journal" || id.startsWith("journal-")) return "journal";
  if (meta?.source === "thread" || id.startsWith("thread-")) return "thread";
  if (meta?.source === "identity" || id.startsWith("identity-")) return "identity";
  return "observation";
}

/** The row id behind a vector id: obs-{entity}-{obs}, journal-{id}, dream-{id}. */
export function rowId(id: string): number | null {
  const parts = id.split("-");
  const n = parseInt(id.startsWith("obs-") ? parts[2] : parts[1]);
  return Number.isFinite(n) ? n : null;
}

const IMPORTANCE: Record<string, number> = { heavy: 1.0, medium: 0.6, light: 0.3 };

/** When a happening entered the memory, for its recency: when it was recorded, else when it happened. */
function happeningTime(h: Happening): string | null {
  const t = h.recordedAt ?? h.at;
  return t ? new Date(t).toISOString() : null;
}

/** Once per process: a memory's date that cannot be read is logged, not repeated on every search. */
let warnedBadDate = false;

/**
 * The composite score every memory kind is ranked by, so an observation, a
 * journal and a dream in one list are on one scale. A journal or dream has
 * no weight and no access count: it scores as an unweighted ('medium'),
 * never-read observation would — the same defaults an observation missing
 * those fields gets — rather than being exempt from the composite.
 *
 * Archived demotion: a candidate whose facts say it is archived scores
 * archivedDemotion lower (the model's own, bars.archivedDemotion).
 *
 * Record first: a candidate whose facts say it is derived (a dream or a
 * daemon-derived row, see isDerivedRow) scores recordFirstDemotion lower.
 * Both demotions can apply to one row.
 *
 * Entity named: a candidate whose facts say it is filed under an entity the
 * query names scores entityNamedBoost higher (tools/mind/search-entity.ts).
 *
 * Order of operations (the three are plain additions, so none depends on
 * another):
 *   base composite
 *   - archivedDemotion      (facts.archived)
 *   - recordFirstDemotion  (facts.derived)
 *   + entityNamedBoost     (facts.named)
 * and the caller adds the mood boost after. One row can carry all three.
 */
export function compositeScore(
  similarity: number,
  facts: { addedAt: string | null; weight: string | null; accessCount: number; archived?: boolean; derived?: boolean; named?: boolean },
  now: number,
  // The gaps of the model the similarity is in (shared/thresholds.ts; item 10): thresholdsForResult(the search).
  // Without them, the baseline's, which are the constants.
  bars: Pick<SimilarityThresholds, "archivedDemotion" | "recordFirstDemotion" | "entityNamedBoost"> = BASELINE_THRESHOLDS,
): number {
  let addedAt = facts.addedAt ? new Date(facts.addedAt).getTime() : now;
  if (!Number.isFinite(addedAt)) {
    // A date that cannot be read used to make the whole score NaN, and a NaN
    // sorts anywhere. It scores as a row with no date does: written now.
    if (!warnedBadDate) {
      warnedBadDate = true;
      console.error(`[search] a memory's date could not be read (${JSON.stringify(facts.addedAt)}); it is ranked as written now (logged once per process)`);
    }
    addedAt = now;
  }
  const daysSince = Math.max(0, (now - addedAt) / 86400000);
  const recencyScore = Math.exp(-RECENCY_DECAY_RATE * daysSince);
  const importanceScore = IMPORTANCE[facts.weight || 'medium'] || 0.6;
  const accessScore = 1.0 - Math.exp(-ACCESS_GROWTH_RATE * (facts.accessCount || 0));
  const score = SEARCH_SCORING.alpha * similarity +
    SEARCH_SCORING.beta * recencyScore +
    SEARCH_SCORING.gamma * importanceScore +
    SEARCH_SCORING.delta * accessScore;
  const archivedScore = facts.archived ? score - bars.archivedDemotion : score;
  const recordScore = facts.derived ? archivedScore - bars.recordFirstDemotion : archivedScore;
  return facts.named ? recordScore + bars.entityNamedBoost : recordScore;
}

/**
 * Whether record-first ranking treats a memory as derived: a dream (the daemon's
 * work by definition, 0027), a consolidation (an observation whose source is
 * 'consolidated'), a reflection (a journal whose journal_type is 'reflection'),
 * or any row its provenance mark says is derived (known_as) or that a daemon
 * wrote (written_by 'daemon:%'). The first three are the shapes that
 * search v2's derived group reads; the mark catches a row of any shape
 * whose columns say more.
 */
export function isDerivedRow(row: {
  kind: "observation" | "journal" | "dream"; source?: string | null; journalType?: string | null;
  mark?: Pick<Mark, "knownAs" | "writtenBy"> | undefined;
}): boolean {
  if (row.kind === "dream") return true;
  if (row.kind === "observation" && row.source === "consolidated") return true;
  if (row.kind === "journal" && row.journalType === "reflection") return true;
  return row.mark?.knownAs === "derived" || (row.mark?.writtenBy ?? "").startsWith("daemon:");
}

/**
 * The keys (ageingKey) of the beliefs an armed mind overturned that are still
 * quiet: the ones a query-driven read names after its results (ageing, n6).
 * Empty for a mind that is not armed. The archived demotion leaves these
 * where they rank, so the overturn line is not lost with them.
 */
export async function quietKeys(env: Env): Promise<ReadonlySet<string>> {
  try {
    const lens = await readAgeingLens(env, { weights: false });
    return lens ? new Set(lens.quiet.keys()) : new Set();
  } catch (e) {
    console.error(`[search] ageing not read, no belief exempted from the archived demotion: ${e instanceof Error ? e.message : e}`);
    return new Set();
  }
}

/** Whether the archived demotion applies to this observation: archived, and not a quiet belief. */
export function isDemoted(archivedAt: string | null, id: number | null, quiet: ReadonlySet<string>): boolean {
  return archivedAt != null && !(id !== null && quiet.has(ageingKey("observations", id)));
}

/**
 * The carried kinds a search shows beside the memories, each from a search
 * of its own (up to SEARCH_CARRIED.perKind) and kept at its own floor, so
 * one kind cannot take the other's places. Threads first, then the rest in
 * the order given. The query embedding is cached: each costs an index scan,
 * not another embed.
 */
/** Which of the thresholds a carried kind is kept at. */
export type CarriedFloor = "threadSearchFloor" | "spineSearchFloor" | "carriedMinScore";

export async function searchCarriedKinds(
  env: Env, query: string, kinds: ReadonlyArray<{ sourceType: string; floor: CarriedFloor }>,
): Promise<VectorMatch[]> {
  // One after another, on purpose: each is a vector query in a transaction of its own (SET LOCAL), and the
  // query is embedded once whatever the order (the cache). They were looked at for running together, and
  // are left alone: three index scans are milliseconds beside the embed, and the test database (one
  // backend session behind every connection) cannot run two such transactions at once.
  const out: VectorMatch[] = [];
  for (const k of kinds) {
    const found = await searchVectors(env, query, SEARCH_CARRIED.perKind, { sourceTypes: [k.sourceType] });
    // The floor is the bar of the space this search's own vector is in.
    const floor = thresholdsForResult(found)[k.floor];
    out.push(...(found.matches || []).filter((m) => m.score >= floor));
  }
  return out;
}

export async function handleMindSearch(env: Env, params: Record<string, unknown>): Promise<string> {
  // entity naming a name merged away (0050) that no live entity has: the
  // memories of the entity it went into, and the filter line says so
  // (memory/aliases.ts); the first line, where no filter line is shown.
  const merged = await entityFilterMerged(env, params.entity);
  const filtered = merged ? { ...params, entity: merged.name } : params;
  const said = merged ? MERGED_NAME_READ(merged) : "";
  // The vector ids of the memories the text renders, for ageing below.
  const rendered: string[] = [];
  const top: string[] = [];
  const shown = await searchMemories(env, filtered, { entitySaid: said, rendered, top });
  await stampSeenInSearch(env, top);
  const found = said && !shown.includes(said) ? onFirstLine(shown, said) : shown;
  const organs = await organSection(env, params);
  const out = !organs ? found : found === "No results found." ? organs : `${found.trimEnd()}\n\n${organs}`;
  const quiet = await quietRendered(env, rendered);
  return quiet ? `${out.trimEnd()}\n\n${quiet}` : out;
}

/** How many of a search's highest ranked memories count as seen, for the deep pass (search_seen). */
export const SEARCH_SEEN_TOP = 3;

/**
 * search_seen (migration 0029; the house's answer to question 1, 29 Nov 2026): for a mind with it on, the observations
 * among the SEARCH_SEEN_TOP highest ranked memories a search showed get seen_in_search_at, which only the deep pass
 * reads (daemon/archive.ts). Never access_count or last_accessed_at: being shown in search is still not being used for
 * anything else (Simon, 25 Oct). Off, nothing is written, as before. Never throws: a search is answered whatever this does.
 */
async function stampSeenInSearch(env: Env, top: readonly string[]): Promise<void> {
  const ids = top.map((id) => parseFragmentId(id)).filter((t): t is { table: string; id: string } => t?.table === "observations")
    .map((t) => Number(t.id)).filter((id) => Number.isSafeInteger(id) && id > 0);
  if (!ids.length) return;
  try {
    if (!(await readMindFlag(env, "search_seen"))) return;
    await dbOf(env).exec(`UPDATE observations SET seen_in_search_at = NOW() WHERE id IN (${marks(ids.length)})`, ids);
  } catch (e) {
    console.error(`[search_seen] ${ids.length} not stamped: ${e instanceof Error ? e.message : e}`);
  }
}

/**
 * Ageing (n6): the line naming the quiet beliefs among the memories a
 * search showed, for an armed mind; null for any other, or none quiet.
 */
async function quietRendered(env: Env, rendered: string[]): Promise<string | null> {
  if (!rendered.length) return null;
  const keys = rendered.map((id) => parseFragmentId(id)).filter((t): t is { table: string; id: string } => t !== null)
    .map((t) => ageingKey(t.table, t.id));
  if (!keys.length) return null;
  return quietFoundLine(await readAgeingLens(env, { weights: false }), keys);
}

/**
 * The entity a filter name was merged into, where no live entity has that
 * name in any case (the filter matches apart from case); null otherwise.
 */
async function entityFilterMerged(env: Env, entity: unknown): Promise<MergedName | null> {
  if (typeof entity !== "string" || !entity) return null;
  return (await resolveEntity(env, entity, { live: ["case"], alias: true }))?.merged ?? null;
}

// A filter narrows by what only memories have (source, entity, weight, dates, type, how known).
const SEARCH_FILTERS = ["keyword", "source", "entity", "weight", "date_from", "date_to", "type", "how_known"];

/** Entries of grown organs that match the query, or null when none do. */
async function organSection(env: Env, params: Record<string, unknown>): Promise<string | null> {
  const query = typeof params.query === "string" ? params.query : "";
  if (!query.trim() || SEARCH_FILTERS.some((f) => params[f] !== undefined && params[f] !== null && params[f] !== "")) return null;
  let entries: EntryRow[];
  try {
    entries = await searchOrganEntries(env, query);
  } catch (e) {
    console.error(`[search] organ entries not read: ${e instanceof Error ? e.message : e}`);
    return null;
  }
  if (!entries.length) return null;
  const lines = entries.map((e) => {
    const fields = Object.entries(e.fields).map(([k, v]) => `${k}: ${v}`).join(", ");
    const told = e.knownAs === "told" ? SEARCH_ORGAN_TOLD(e.toldBy) : e.knownAs === "read" ? ` [${readLabel(e.toldBy)}]` : "";
    const status = e.status === "open" ? SEARCH_ORGAN_OPEN : e.status === "closed" ? SEARCH_ORGAN_CLOSED(e.outcome ? `: ${e.outcome}` : "") : "";
    const organ = SEARCH_ORGAN_NAME(e.organ, e.retired);
    return `· [${organ} #${e.id}, ${entryDay(e)}]${told} ${e.body}${fields ? ` (${fields})` : ""}${status}`;
  });
  return SEARCH_ORGANS_HEADING(lines.join("\n"));
}
/** The daemon's reading shows at most this many. */
const SEARCH_DERIVED_CAP = 5;
/**
 * The carried kinds v2 searches beside the memories: threads, spine rows, and
 * happenings, each in a search of its own and at its own floor (happenings at
 * the threads' first guess, as they were).
 */
const V2_CARRIED: ReadonlyArray<{ sourceType: string; floor: CarriedFloor }> = [
  { sourceType: "thread", floor: "threadSearchFloor" },
  { sourceType: "identity", floor: "spineSearchFloor" },
  { sourceType: "event", floor: "carriedMinScore" },
];

type Kind = "observation" | "journal" | "dream";

interface ObsDetail {
  source: string | null;
  entity_name: string;
  weight: string | null;
  archived_at: string | null;
  content: string;
  access_count: number;
  added_at: string | null;
  emotion: string | null;
  valid_until: string | null;
  superseded_by: number | null;
}

/**
 * Whether a row or a happening falls within [from, to], the mind's days, both
 * inclusive. By when it happened where it says (a span meets the range if
 * any of it does). Where it does not, its recorded time bounds the happening
 * from above only: it happened by then, so it can meet `to`; nothing says it
 * happened on or after `from`, so a `from` leaves it out. An arrival (an
 * import, a re-embedding) is never taken for the happening.
 */
export function inDateRange(
  happened: { at: Date | null; until: Date | null; precision?: string | null; tz?: string | null },
  recorded: Date | null,
  from: string | undefined,
  to: string | undefined,
): boolean {
  const ok = (d: Date | null): d is Date => !!d && Number.isFinite(d.getTime());
  if (ok(happened.at)) {
    // A date kept as one is that date; a moment's day is the mind's (round 2, fix 17), as whenOf says them.
    const zone = zoneFor(happened.precision ?? "day", happened.tz ?? null);
    const end = ok(happened.until) ? happened.until : happened.at;
    if (from && houseDay(end, zone) < from) return false;
    if (to && houseDay(happened.at, zone) > to) return false;
    return true;
  }
  if (from) return false;
  if (!to) return true;
  return ok(recorded) && houseDay(recorded) <= to;
}

function knownAs(mark: Mark | undefined, derivedShape: boolean): string {
  if (derivedShape) return "derived";
  return mark?.knownAs ?? "unknown";
}

/**
 * The memories, journals, dreams, happenings, threads and spine rows a query
 * finds, as handleMindSearch shows them (before the grown organs' entries and
 * the ageing line). opts.entitySaid follows the entity filter where it was a
 * name merged away.
 */
export async function searchMemories(
  env: Env, params: Record<string, unknown>,
  // rendered (ageing, n6): given, it gets the vector id of each memory and
  // spine row the text shows; the text is the same with it or without.
  // retiredProbe: internal. Given, the search runs only as far as its filters and sets `count` to how many retired
  // observations would be shown with include_expired (at most n_results), then returns "". Used to say "N older lines
  // do" honestly when nothing current matches (below).
  // top (search_seen): given, it gets the vector ids of the SEARCH_SEEN_TOP highest ranked memories shown.
  opts: { entitySaid?: string; rendered?: string[]; top?: string[]; retiredProbe?: { count: number } } = {},
): Promise<string> {
  const query = params.query as string;
  // At least one (round 2, fix 18; reads L2): -3 reached SQL as LIMIT -3, a raw database error.
  const n_results = Math.min(Math.max(1, Math.floor(Number(params.n_results)) || 10), MAX_N_RESULTS);

  const filterKeyword = params.keyword as string | undefined;
  const filterSource = params.source as string | undefined;
  const filterEntity = params.entity as string | undefined;
  const filterWeight = params.weight as string | undefined;
  const filterDateFrom = params.date_from as string | undefined;
  const filterDateTo = params.date_to as string | undefined;
  const filterType = params.type as string | undefined;
  const filterHowKnown = params.how_known as string | undefined;
  if (filterHowKnown !== undefined && !(HOW_KNOWN_FILTER as readonly string[]).includes(filterHowKnown)) {
    return SEARCH_HOW_KNOWN_ONE_OF;
  }
  const hasFilters = filterKeyword || filterSource || filterEntity || filterWeight || filterDateFrom || filterDateTo || filterType || filterHowKnown;

  // Links round 6: with the switch on, the link term in the ranking, a thing the query names, and Connected's wider reach. Off: none of it is read.
  const linksOn = await readMindFlag(env, "links");

  const subconscious = await getSubconsciousState(env);
  const confidence = subconscious?.mood?.confidence;
  const mood = confidence !== "low" && confidence !== "insufficient" ? subconscious?.mood?.dominant : undefined;

  // Retired observations and the entity, source and weight filters are applied inside the search, before its top-K
  // cut, so they never take a place a current or matching memory would have had (audit, 27 Nov 2026: applied after
  // the cut, five retired rows in a top five answered "nothing current matches" with current ones just behind).
  // The filters that need more than a column (keyword, dates, how_known) and a type still run below, on a wider list.
  const includeExpiredAsked = !!params.include_expired;
  // keyword is in the search's own filter now (round 2, fix 18; reads M1, M2), on every kind; the dates and how_known
  // still need a row's marks, so they run below, and a reply that finds nothing says "of the nearest N", not "none".
  const cutAfter = filterDateFrom || filterDateTo || filterHowKnown;
  const narrowedAfter = filterType || cutAfter;
  const searchLimit = narrowedAfter ? n_results * 10 : n_results;
  const searchFilter = {
    ...(filterType ? { sourceTypes: [filterType] } : { excludeSourceTypes: CARRIED_SOURCE_TYPES }),
    ...(includeExpiredAsked ? {} : { currentObservationsOnly: true }),
    ...(filterEntity ? { observationEntity: filterEntity } : {}),
    ...(filterSource ? { observationSource: filterSource } : {}),
    ...(filterWeight ? { observationWeight: filterWeight } : {}),
    ...(filterKeyword ? { keyword: filterKeyword } : {}),
  };
  // The daemon's reading (dreams, gists, reflections) has a search of its own, at most what its section shows, so it
  // never takes a memory's place (round 2, reads H3: five dreams a little nearer left no Memories section at all).
  // The query is embedded once (the cache).
  const vectorResults = await searchHybrid(env, query, searchLimit, { ...searchFilter, derived: "exclude" });
  if (!opts.retiredProbe) {
    const derivedFound = await searchHybrid(env, query, narrowedAfter ? SEARCH_DERIVED_CAP * 10 : SEARCH_DERIVED_CAP, { ...searchFilter, derived: "only" });
    const seen = new Set(vectorResults.matches.map((m) => m.id));
    vectorResults.matches.push(...derivedFound.matches.filter((m) => !seen.has(m.id)));
  }
  // The bars and gaps of the space this search's vector was in: the composite's demotions and boosts are in its units.
  const bars = thresholdsForResult(vectorResults);
  // With the embedder down (wordsOnly) there is no vector to look for
  // threads and spine rows with: they are left out, and the line says so.
  const carriedFound = filterType || vectorResults.wordsOnly || opts.retiredProbe ? [] : await searchCarriedKinds(env, query, V2_CARRIED);
  const carriedMatches = [
    ...(filterType ? vectorResults.matches || [] : []),
    ...carriedFound,
  ];

  const title = SEARCH_TITLE(oneLine(query, 80));
  // The embedder was down: one honest line above whatever is shown.
  const said = (text: string) => (vectorResults.wordsOnly ? `${wordsOnlyLine(vectorResults)}\n\n${text}` : text);

  // The filters as asked, for the line that names them.
  let filtersLine = "";
  if (hasFilters) {
    const parts: string[] = [];
    if (filterType) parts.push(`type=${filterType}`);
    if (filterKeyword) parts.push(`keyword="${filterKeyword}"`);
    if (filterSource) parts.push(`source=${filterSource}`);
    if (filterEntity) parts.push(`entity=${filterEntity}${opts.entitySaid ?? ""}`);
    if (filterWeight) parts.push(`weight=${filterWeight}`);
    if (filterHowKnown) parts.push(`how_known=${filterHowKnown}`);
    if (filterDateFrom) parts.push(`from=${filterDateFrom}`);
    if (filterDateTo) parts.push(`to=${filterDateTo}`);
    if (filterDateFrom || filterDateTo) parts.push(SEARCH_FILTER_DATES_NOTE);
    filtersLine = SEARCH_FILTERS_LINE(parts.join(", "));
  }
  const memoryKindsAsked = !filterType || filterType === "observation" || filterType === "journal";

  if (!vectorResults.matches?.length && !carriedMatches.length) {
    if (opts.retiredProbe) return "";
    if (hasFilters) {
      // The filters left nothing inside the search. The plain-text fallback below reads no filter, so it is not asked:
      // what is said is what the filters found, and whether older lines would match them.
      let olderLines = 0;
      if (!params.include_expired) {
        const probe = { count: 0 };
        await searchMemories(env, { ...params, include_expired: true }, { retiredProbe: probe });
        olderLines = probe.count;
      }
      const none = olderLines > 0 ? SEARCH_ONLY_RETIRED(olderLines) : memoryKindsAsked ? SEARCH_FILTERS_MATCHED_NONE : SEARCH_NO_RESULTS;
      return said(`${title}${filtersLine}${none}\n`);
    }
    // The same rows the search keeps: a superseded or expired observation is left out unless include_expired asks for it.
    const textResults = await dbOf(env).many(`SELECT 'entity' as source, name as title, content
       FROM entities e JOIN observations o ON e.id = o.entity_id
       WHERE o.content ILIKE $1
       ${params.include_expired ? "" : "AND o.superseded_by IS NULL AND (o.valid_until IS NULL OR o.valid_until >= NOW())"}
       UNION ALL
       SELECT 'journal' as source, entry_date as title, content
       FROM journals WHERE content ILIKE $2
       LIMIT $3`, [`%${query}%`, `%${query}%`, n_results]);
    if (!textResults?.length) {
      // Nothing current: say so if older lines would match.
      const older = params.include_expired ? null : await dbOf(env).one<{ n: number | string }>(
        `SELECT count(*) AS n FROM observations o WHERE o.content ILIKE $1 AND (o.superseded_by IS NOT NULL OR (o.valid_until IS NOT NULL AND o.valid_until < NOW()))`,
        [`%${query}%`]);
      let olderLines = Number(older?.n ?? 0);
      if (olderLines === 0 && !params.include_expired) {
        // The search left retired rows out before its cut: ask once more as include_expired would.
        const probe = { count: 0 };
        await searchMemories(env, { ...params, include_expired: true }, { retiredProbe: probe });
        olderLines = probe.count;
      }
      return said(olderLines > 0 ? SEARCH_ONLY_RETIRED(olderLines) : SEARCH_NO_RESULTS);
    }
    let output = SEARCH_TEXT_MATCH_TITLE;
    for (const r of textResults) output += SEARCH_TEXT_MATCH_ROW(r.source, r.title, String(r.content).slice(0, 300));
    return said(output);
  }

  // Entity named (search-entity.ts): the entities the query names, and,
  // for exactly one besides the mind itself, its live observations the vector
  // search missed, joined to the candidates before every filter below.
  const entityNamed = await entityNamedFor(env, query, vectorResults.matches ?? [], !!vectorResults.wordsOnly || (!!filterType && filterType !== "observation"), !!params.include_expired);
  if (entityNamed?.extra.length) vectorResults.matches.push(...entityNamed.extra);
  // Closest's seat for the named entity (search-closest.ts): the vector ids of its observations among the candidates.
  const namedVectorIds = new Set<string>();

  type Match = (typeof vectorResults.matches)[number];
  const entityMatches: Match[] = [];
  const memoryMatches: Array<Match & { kind: Kind }> = [];
  for (const match of vectorResults.matches) {
    const matchType = searchMatchType(match.id, match.metadata);
    if (filterType && matchType !== filterType) continue;
    // An image is never shown (images are removed until rebuilt, 27 Nov 2026); the queries leave them out already.
    if (matchType === "thread" || matchType === "identity" || matchType === "image") continue;
    if (matchType === "entity") entityMatches.push(match);
    else memoryMatches.push({ ...match, kind: matchType });
  }

  let output = "";
  let moodNote = "";

  // Closest (search-closest.ts): what this call fetched and
  // kept, with each one's own cosine, in no extra query. A filter that only memories (and happenings, which
  // keepHappening below holds to it) can meet leaves out the kinds it cannot
  // be tested on: entities, threads, spine rows, which the sections
  // do show.
  const closestPool: ClosestCandidate[] = [];
  const closestOnlyMemories = !!(filterKeyword || filterSource || filterEntity || filterWeight || filterDateFrom || filterDateTo || filterHowKnown);

  // The Entities list is by cosine alone (above 0.7). A word match with no
  // cosine of its own has no similarity to put over that bar, so it is left
  // out here on purpose (it is not shown as a bare number, nor let in free).
  // A word match that does have its own cosine is held to the bar like any.
  // The bar of the space the search's own vector was in.
  const entityBar = bars.entitySearchBar;
  const relevantEntities = entityMatches.filter((m) => m.score > entityBar && !m.wordMatch);
  if (!closestOnlyMemories) {
    closestPool.push(...candidatesOf(relevantEntities.slice(0, 5).map((m) => {
      const meta = m.metadata as Record<string, string>;
      return candidateOf("entity", m, String(meta?.name ?? m.id), meta?.content ?? meta?.entity_type);
    })));
  }
  if (relevantEntities.length > 0) {
    output += SEARCH_ENTITIES_HEADING;
    for (const match of relevantEntities.slice(0, 5)) {
      const meta = match.metadata as Record<string, string>;
      output += SEARCH_ENTITY_ROW(meta?.name, meta?.entity_type, (clampShare(match.score) * 100).toFixed(0));
    }
    output += "\n";
  }

  // ---- what each memory is, and how it is known ----
  const idsOf = (kind: Kind) => memoryMatches
    .filter((m) => m.kind === kind && (kind !== "observation" || m.id.startsWith("obs-")))
    .map((m) => rowId(m.id))
    .filter((id): id is number => id !== null);
  const obsIds = idsOf("observation");
  const journalIds = idsOf("journal");
  const dreamIds = idsOf("dream");

  // What each is, and how it is known: six reads that do not depend on one another, together.
  const [obsRows, journalRows, dreamRows, obsMarks, journalMarks, dreamMarks] = await Promise.all([
    obsIds.length ? queryRows(env, "search observations", `
    SELECT o.id, o.source, o.weight, o.archived_at, o.content, e.name as entity_name,
           COALESCE(o.access_count, 0) as access_count, o.added_at, o.emotion, o.valid_until, o.superseded_by
    FROM observations o JOIN entities e ON o.entity_id = e.id
    WHERE o.id IN (${marks(obsIds.length)})
  `, ...obsIds) : [],
    journalIds.length ? queryRows(env, "search journals",
      `SELECT id, created_at, emotion, journal_type, content FROM journals WHERE id IN (${marks(journalIds.length)})`, ...journalIds) : [],
    dreamIds.length ? queryRows(env, "search dreams",
      `SELECT id, created_at, fragments FROM dreams WHERE id IN (${marks(dreamIds.length)})`, ...dreamIds) : [],
    readMarks(env, "observations", obsIds),
    readMarks(env, "journals", journalIds),
    readMarks(env, "dreams", dreamIds),
  ]);
  const obsDetails = new Map<number, ObsDetail>();
  for (const o of obsRows) {
    obsDetails.set(Number(o.id), {
      source: (o.source as string | null) ?? null, entity_name: String(o.entity_name), weight: (o.weight as string | null) ?? null,
      archived_at: o.archived_at == null ? null : String(o.archived_at), content: String(o.content),
      access_count: Number(o.access_count) || 0, added_at: o.added_at == null ? null : String(o.added_at),
      emotion: (o.emotion as string | null) ?? null, valid_until: o.valid_until == null ? null : String(o.valid_until),
      superseded_by: o.superseded_by == null ? null : Number(o.superseded_by),
    });
  }
  const journalDetails = new Map<number, { created_at: string | null; emotion: string | null; journal_type: string | null; content: string | null }>();
  for (const r of journalRows) {
    journalDetails.set(Number(r.id), {
      created_at: r.created_at == null ? null : String(r.created_at), emotion: (r.emotion as string | null) ?? null,
      journal_type: (r.journal_type as string | null) ?? null, content: r.content == null ? null : String(r.content),
    });
  }
  const dreamDetails = new Map<number, { created_at: string | null; fragments: string | null }>();
  for (const r of dreamRows) {
    dreamDetails.set(Number(r.id), {
      created_at: r.created_at == null ? null : String(r.created_at), fragments: (r.fragments as string | null) ?? null,
    });
  }

  interface Facts {
    id: number | null;
    mark: Mark | undefined;
    recorded: string | null;
    derivedShape: boolean;
    obs?: ObsDetail;
    journal?: { created_at: string | null; emotion: string | null; journal_type: string | null; content: string | null };
    dream?: { created_at: string | null; fragments: string | null };
  }
  const facts = (m: Match & { kind: Kind }): Facts => {
    const id = rowId(m.id);
    if (id === null || (m.kind === "observation" && !m.id.startsWith("obs-"))) return { id, mark: undefined, recorded: null, derivedShape: false };
    if (m.kind === "observation") {
      const d = obsDetails.get(id);
      return { id, obs: d, mark: obsMarks.get(String(id)), recorded: d?.added_at ?? null, derivedShape: d?.source === "consolidated" };
    }
    if (m.kind === "journal") {
      const d = journalDetails.get(id);
      return { id, journal: d, mark: journalMarks.get(String(id)), recorded: d?.created_at ?? null, derivedShape: d?.journal_type === "reflection" };
    }
    const d = dreamDetails.get(id);
    // A dream is the daemon's work by definition (0027: dreams are derived).
    return { id, dream: d, mark: dreamMarks.get(String(id)), recorded: d?.created_at ?? null, derivedShape: true };
  };

  // ---- filters ----
  const includeExpired = params.include_expired as boolean;
  // Observations that matched in every other way but are superseded or expired, left out unless include_expired asks: counted,
  // so an answer with nothing current in it can say that older lines match.
  let retiredLeftOut = 0;
  const filtered = memoryMatches.filter((match) => {
    const f = facts(match);
    let retired = false;
    if (match.kind === "observation" && f.obs) {
      const d = f.obs;
      if (filterSource && d.source !== filterSource) return false;
      if (filterEntity && d.entity_name.toLowerCase() !== filterEntity.toLowerCase()) return false;
      // The search applied keyword already; a memory pulled in by a name it did not find is held to it here.
      if (filterKeyword && !d.content.toLowerCase().includes(filterKeyword.toLowerCase())) return false;
      if (filterWeight && d.weight !== filterWeight) return false;
      retired = !includeExpired && !!((d.valid_until && new Date(d.valid_until) < new Date()) || d.superseded_by);
    }
    if (filterHowKnown && knownAs(f.mark, f.derivedShape) !== filterHowKnown) return false;
    if ((filterDateFrom || filterDateTo) && !inDateRange(
      { at: f.mark?.happenedAt ?? null, until: f.mark?.happenedUntil ?? null, precision: f.mark?.precision },
      f.mark?.recordedAt ?? (f.recorded ? new Date(f.recorded) : null),
      filterDateFrom, filterDateTo,
    )) return false;
    if (retired) { retiredLeftOut++; return false; }
    return true;
  });
  if (opts.retiredProbe) {
    const now = Date.now();
    opts.retiredProbe.count = Math.min(n_results, filtered.filter((m) => {
      const d = m.kind === "observation" ? facts(m).obs : undefined;
      return !!d && (d.superseded_by !== null || (d.valid_until !== null && new Date(d.valid_until).getTime() < now));
    }).length);
    return "";
  }

  // ---- the composite ----
  // Record first: dreams and the daemon's readings ranked below lived memories, and kept out of Closest's top 3.
  // Beyond the derived group's own shapes it takes in any row a daemon wrote (written_by 'daemon:%'), which stays in its section.
  const closestOpts: { named: Set<string>; archivedGap: number; sunk?: string[]; yields?: Yields } = { named: namedVectorIds, archivedGap: bars.closestArchivedGap };
  const now = Date.now();
  const quiet = [...obsDetails.values()].some((d) => d.archived_at != null) ? await quietKeys(env) : new Set<string>();
  const named = linksOn ? await namedThingsOf(env, query) : [];
  const scoredBase = filtered.map((match) => {
    const f = facts(match);
    let unmoodedScore = match.score;
    let emotion: string | null = null;
    // The score before an archived demotion, to show beside the tag.
    let undemotedScore: number | undefined;
    // Record first: a dream or a daemon-derived row (isDerivedRow).
    const recordDerived = isDerivedRow({ kind: match.kind, source: f.obs?.source, journalType: f.journal?.journal_type, mark: f.mark });
    if (f.obs) {
      const demoted = isDemoted(f.obs.archived_at, f.id, quiet);
      const named = !!entityNamed?.named.names.has(f.obs.entity_name.toLowerCase());
      if (named) namedVectorIds.add(match.id);
      const obsFacts = { addedAt: f.obs.added_at, weight: f.obs.weight, accessCount: f.obs.access_count, archived: demoted, derived: recordDerived, named };
      unmoodedScore = compositeScore(match.score, obsFacts, now, bars);
      if (demoted) undemotedScore = compositeScore(match.score, { ...obsFacts, archived: false }, now, bars);
      emotion = f.obs.emotion;
    } else if (f.journal) {
      unmoodedScore = compositeScore(match.score, { addedAt: f.journal.created_at, weight: null, accessCount: 0, derived: recordDerived }, now, bars);
      emotion = f.journal.emotion;
    } else if (f.dream) {
      unmoodedScore = compositeScore(match.score, { addedAt: f.dream.created_at, weight: null, accessCount: 0, derived: recordDerived }, now, bars);
    }
    const moodBoost = emotionMatchesMood(emotion, mood) ? bars.searchMoodBoost : 0;
    const derived = knownAs(f.mark, f.derivedShape) === "derived";
    return {
      ...match, f, derived, recordDerived, compositeScore: unmoodedScore + moodBoost, unmoodedScore,
      shownScore: (undemotedScore ?? unmoodedScore) + moodBoost, demoted: undemotedScore !== undefined,
    };
  });
  // Links round 6 (search-links.ts): a result linked to another strong result, or kept as about a thing the query names, rises a little.
  // Observations and journals only (what a link can name here), never the daemon's reading.
  const endOf = (m: (typeof scoredBase)[number]): RankCandidate["end"] | null => {
    if (m.derived || m.f.id === null) return null;
    if (m.kind === "observation" && m.id.startsWith("obs-")) return { table: "observations", id: String(m.f.id) };
    return m.kind === "journal" ? { table: "journals", id: String(m.f.id) } : null;
  };
  const rankable = linksOn ? scoredBase.flatMap((m) => { const end = endOf(m); return end ? [{ end, base: m.unmoodedScore }] : []; }) : [];
  const linkTerm = rankable.length ? await linkTermsFor(env, rankable, named) : new Map<string, number>();
  const scored = linkTerm.size
    ? scoredBase.map((m) => {
      const end = endOf(m);
      const term = end ? linkTerm.get(`${end.table}:${end.id}`) ?? 0 : 0;
      return term ? { ...m, compositeScore: m.compositeScore + term, unmoodedScore: m.unmoodedScore + term, shownScore: m.shownScore + term } : m;
    })
    : scoredBase;

  // Derived rows never take a memory's slot.
  const lived = scored.filter((m) => !m.derived);
  // Only when a mood tints the search is the untinted order needed, to say so (it is compared below).
  const unmoodedPicked = mood ? pickShown(lived, n_results, (m) => m.unmoodedScore) : [];
  const derivedShown = scored.filter((m) => m.derived).sort((a, b) => b.compositeScore - a.compositeScore).slice(0, SEARCH_DERIVED_CAP);

  // A memory's words as they now read, from its row (round 2, reads M4): the vector's copy is from its last embed, and
  // after an edit whose re-embed did not land (the embedder down, or embeddings kept home) it is the old words.
  const wordsOf = (m: (typeof scored)[number]): string | undefined =>
    m.f.obs?.content ?? m.f.journal?.content ?? (m.metadata as Record<string, string> | undefined)?.content;

  // Closest: every memory that passed the filters, not only those the composite
  // lets into the Memories section (a happening's vector, event-N, is a happening
  // below, not a memory). The daemon's reading is held to its section's cap and
  // labelled as the section labels it; the rest carry the tags the section gives them.
  closestPool.push(...candidatesOf([...lived, ...derivedShown].filter((m) => !m.id.startsWith("event-")).map((m) => {
    const meta = m.metadata as Record<string, string>;
    const ref = memoryRef(m.kind, m.id, rowId(m.id), meta);
    if (m.derived) return candidateOf("derived", m, ref, wordsOf(m), "", m.recordDerived, m.demoted);
    const tags = `${m.f.obs?.archived_at != null ? (m.demoted ? ARCHIVED_RANKED_DOWN_TAG : SEARCH_TAG_ARCHIVED) : ""}${m.f.obs?.superseded_by ? SEARCH_TAG_SUPERSEDED : ""}${badged(m.f.mark)}`;
    return candidateOf(m.kind, m, ref, wordsOf(m), tags, m.recordDerived, m.demoted);
  })));

  // Sinking is not vanishing (item 10): ONE decision, over the pool Closest ranks (every kind, record first), of which
  // archived candidates keep a seat though the demotion sank them: those that lead the best live candidate clearly
  // (search-closest.ts sunkSeats). Closest is handed it (closestOpts.sunk) and the Memories section follows it, so the two
  // cannot disagree. A seat never takes the top place (with n_results 1 the archived memory shows in Closest, not instead
  // of the top memory), and a fresh memory about as near as the archived one keeps its place, as the demotion is for.
  const carriedLimit = filterType ? n_results : SEARCH_CARRIED.perKind;
  const kindOfCarried = (m: { id: string; metadata?: unknown }) => searchMatchType(m.id, m.metadata as Record<string, unknown> | undefined);
  const unseen: ClosestCandidate[] = closestOnlyMemories ? [] : candidatesOf([
    ...carriedMatches.filter((m) => kindOfCarried(m) === "thread").slice(0, carriedLimit).map((m) => candidateOf("thread", m, m.id, "")),
    ...carriedMatches.filter((m) => kindOfCarried(m) === "identity").slice(0, carriedLimit).map((m) => candidateOf("identity", m, m.id, "")),
  ]);
  const eventVectors: ClosestCandidate[] = candidatesOf(carriedMatches
    .filter((m) => m.id.startsWith("event-") || (m.metadata as Record<string, unknown> | undefined)?.source === "event")
    .map((m) => candidateOf("event", m, m.id, "")));
  closestOpts.sunk = sunkSeats([...closestPool, ...unseen, ...eventVectors], bars.closestArchivedGap);
  const picked = pickShown(lived, n_results, (m) => m.compositeScore);
  for (const id of closestOpts.sunk) {
    const seat = lived.find((m) => m.id === id);
    if (!seat || picked.includes(seat)) continue;
    let at = -1;
    for (let i = picked.length - 1; i >= 1; i--) if (!closestOpts.sunk.includes(picked[i].id)) { at = i; break; }
    if (at < 0) break;
    picked[at] = seat;
  }
  // The current fact before the one it replaced (shared/newer-first.ts). Who is shown is decided; among the lines that will be
  // shown (the Memories, the lines Closest will print, and the untinted order when a mood tints), an older line the mind's own
  // record says a newer one overtook goes below it: the same lines, in another order. A search that asked for expired rows
  // asked for the history, so it is left as ranked. The read looks at those lines only.
  const closestLines = closestTop([...closestPool, ...unseen, ...eventVectors], closestOpts);
  const yields: Yields = includeExpired ? new Map() : await readYieldsOrNone(env, [
    ...picked.map((m) => m.id), ...closestLines.map((c) => c.vectorId), ...unmoodedPicked.map((m) => m.id),
  ]);
  closestOpts.yields = yields;
  const shown = settleBelow(picked, (m) => m.id, yields);
  const unmoodedTop = settleBelow(unmoodedPicked, (m) => m.id, yields).map((m) => m.id).join("|");
  if (mood && shown.map((m) => m.id).join("|") !== unmoodedTop) moodNote = `*Search tinted by current mood: ${mood}*\n\n`;

  // ---- happenings: the events the shown memories were kept with, and the events found by their own vector ----
  const eventHits = new Map<number, number>();
  for (const m of carriedMatches) {
    if (!(m.id.startsWith("event-") || (m.metadata as Record<string, unknown> | undefined)?.source === "event")) continue;
    const id = Number(m.id.slice("event-".length));
    if (Number.isFinite(id)) eventHits.set(id, Math.max(eventHits.get(id) ?? 0, m.score));
  }
  const memberEvent = (m: (typeof shown)[number]) => m.f.mark?.eventId ?? null;
  const happenings = await readHappenings(env, [...eventHits.keys(), ...shown.map(memberEvent).filter((e): e is number => e !== null)]);
  const keepHappening = (h: Happening): boolean => {
    if (filterHowKnown && h.knownAs !== filterHowKnown) return false;
    if ((filterDateFrom || filterDateTo) && !inDateRange({ at: h.at, until: h.until, precision: h.precision, tz: h.tz }, h.recordedAt, filterDateFrom, filterDateTo)) return false;
    // The observation filters narrow what a happening is found by, not what it holds.
    if (filterKeyword && !`${h.title} ${h.gist ?? ""}`.toLowerCase().includes(filterKeyword.toLowerCase())) return false;
    return !(filterSource || filterEntity || filterWeight);
  };
  // score orders the groups; real is the best a group has of its own to show
  // (a member's composite, or its happening's cosine), and stays null when
  // all it has are word matches, which are then shown as such.
  const groups = new Map<number, { h: Happening; score: number; real: number | null; members: typeof shown }>();
  for (const m of shown) {
    const e = memberEvent(m);
    const h = e === null ? undefined : happenings.get(e);
    if (!h) continue;
    const g = groups.get(h.id) ?? { h, score: 0, real: null, members: [] };
    g.members.push(m);
    g.score = Math.max(g.score, m.compositeScore);
    if (!m.wordMatch) g.real = Math.max(g.real ?? 0, m.compositeScore);
    groups.set(h.id, g);
  }
  const eventCosine = new Map<number, number>();
  for (const m of carriedMatches) {
    const cosine = ownCosine(m);
    if (cosine === null || !(m.id.startsWith("event-") || (m.metadata as Record<string, unknown> | undefined)?.source === "event")) continue;
    const id = Number(m.id.slice("event-".length));
    if (Number.isFinite(id)) eventCosine.set(id, Math.max(eventCosine.get(id) ?? 0, cosine));
  }
  for (const [id, score] of eventHits) {
    const h = happenings.get(id);
    if (!h || (!groups.has(id) && !keepHappening(h))) continue;
    // Its own vector's cosine, never a member's: a happening found only through its memories has none.
    const own = eventCosine.get(id);
    if (own !== undefined && keepHappening(h)) {
      // The tags happeningLine gives it: its kind when not a plain happening, and who told it or what was read.
      const tags = SEARCH_HAPPENING_TAGS(h.kind, h.knownAs, h.teller);
      closestPool.push({ kind: "event", ref: SEARCH_EVENT_REF(id), vectorId: `event-${id}`, ...(tags ? { tags } : {}), cosine: own, preview: h.gist ? `${h.title}: ${h.gist}` : h.title });
    }
    // The happening's own cosine put on its members' scale (1#8): a raw cosine (about 0.8 on gemma-2) beat most composites
    // (about 0.5 to 0.7), so a happening found by its own vector always sorted first. Scored as a memory is: its recency from
    // when it was recorded, its weight, no access count.
    const onScale = compositeScore(score, { addedAt: happeningTime(h), weight: h.weight, accessCount: 0 }, now, bars);
    const g = groups.get(id) ?? { h, score: 0, real: null, members: [] };
    g.score = Math.max(g.score, onScale);
    g.real = Math.max(g.real ?? 0, onScale);
    groups.set(id, g);
  }
  const grouped = new Set([...groups.values()].flatMap((g) => g.members.map((m) => m.id)));
  const flat = shown.filter((m) => !grouped.has(m.id));

  let filterDesc = filtersLine;

  const memoryLine = (m: (typeof scored)[number], nested = false): string => {
    const meta = m.metadata as Record<string, string>;
    const score = scoreText(m.shownScore, m.wordMatch);
    const when = markWhen(m.f.mark, m.f.recorded ? new Date(m.f.recorded) : null);
    const whenTag = when ? ` · ${when}` : "";
    const mark = m.derived ? "" : badged(m.f.mark);
    if (m.kind === "journal") {
      const label = meta?.title || m.id;
      const kind = meta?.journal_type ? ` [${meta.journal_type}]` : "";
      if (nested) return SEARCH_JOURNAL_NESTED(label, whenTag, mark, score, oneLine(wordsOf(m), 160));
      return SEARCH_JOURNAL_ROW(label, kind, whenTag, mark, score, wordsOf(m)?.slice(0, 300) || "");
    }
    const label = m.f.obs?.entity_name || meta?.entity || meta?.entity_name || meta?.title || m.id;
    if (nested) return SEARCH_MEMORY_NESTED(label, oneLine(wordsOf(m), 160), mark, m.f.id, score);
    const sourceType = meta?.source || "unknown";
    const context = meta?.context ? ` [${meta.context}]` : "";
    const archivedTag = m.f.obs?.archived_at != null ? (m.demoted ? ARCHIVED_RANKED_DOWN_TAG : SEARCH_TAG_ARCHIVED) : "";
    const supersededTag = m.f.obs?.superseded_by ? SEARCH_TAG_SUPERSEDED : "";
    const sourceTag = m.f.obs?.source ? ` (${m.f.obs.source})` : "";
    return SEARCH_MEMORY_ROW(sourceType, context, label, archivedTag, supersededTag, sourceTag, whenTag, mark, score, wordsOf(m)?.slice(0, 300) || "");
  };

  if (groups.size) {
    output += SEARCH_HAPPENINGS_HEADING;
    for (const g of [...groups.values()].sort((a, b) => b.score - a.score)) {
      const extra = [g.real === null ? WORD_MATCH_LABEL : scoreText(g.real, false, 0)];
      output += `- ${happeningLine(g.h, extra)}\n`;
      for (const m of g.members) output += `${memoryLine(m, true)}\n`;
    }
    output += "\n";
  }

  // Only when a memory kind was asked for (round 2, fix 18; reads L3): type=thread or type=entity printed an empty
  // "Memories:" heading above or below its own section, and asked a second, wasted search for older lines.
  if (memoryKindsAsked && (flat.length || (!groups.size && !derivedShown.length))) {
    // Nothing current matches: are there older lines that would? The search left them out before its cut, so it asks
    // once more as include_expired would (only now, when the answer is otherwise empty).
    let olderLines = retiredLeftOut;
    if (!flat.length && !includeExpired && olderLines === 0) {
      const probe = { count: 0 };
      await searchMemories(env, { ...params, include_expired: true }, { retiredProbe: probe });
      olderLines = probe.count;
    }
    if (!flat.length && olderLines > 0) {
      // Nothing current matches, but older lines do: said once, with how to see them, not an empty list.
      output += `${SEARCH_ONLY_RETIRED(olderLines)}\n\n`;
    } else if (!flat.length && hasFilters && memoryKindsAsked) {
      // Filters that left nothing: said, not a heading with an empty list under it.
      output += `${filterDesc}${cutAfter ? SEARCH_FILTERS_NONE_NEAREST(searchLimit) : SEARCH_FILTERS_MATCHED_NONE}\n\n`;
      filterDesc = "";
    } else {
      output += SEARCH_MEMORIES_HEADING(filterDesc);
      filterDesc = "";
      for (const m of flat) output += `${memoryLine(m)}\n`;
    }
  }

  if (derivedShown.length) {
    output += SEARCH_DERIVED_HEADING;
    const cites = await readCitations(env, derivedShown.map((m) => ({ table: tableOf(m.kind), id: m.f.id ?? 0 })));
    for (const m of derivedShown) {
      const meta = m.metadata as Record<string, string>;
      const score = scoreText(m.shownScore, m.wordMatch);
      const c = cites.get(`${tableOf(m.kind)}:${m.f.id}`);
      if (m.kind === "dream") {
        let from = SEARCH_SOURCES_NOT_RECORDED;
        try {
          const parsed = JSON.parse(m.f.dream?.fragments ?? "null") as LatentFragment[] | null;
          from = (Array.isArray(parsed) && describeFragmentProvenance(parsed)) || (c?.ids.length ? citesPhrase(c) : from);
        } catch { /* a latent record that does not parse says nothing */ }
        output += SEARCH_DREAM_ROW(meta?.dream_date, score, from, meta?.content?.slice(0, 300) || "");
        continue;
      }
      const pass = passOf(m.f.mark, m.kind === "journal" ? "reflection" : "consolidation");
      const about = m.kind === "observation" ? ` ${meta?.entity || meta?.entity_name || m.f.obs?.entity_name || ""}`.trimEnd() : SEARCH_ABOUT_JOURNAL(m.f.id);
      output += SEARCH_DERIVED_ROW(pass, about, score, c?.ids.length ? citesPhrase(c) : SEARCH_SOURCES_NOT_RECORDED, wordsOf(m)?.slice(0, 300) || "");
    }
  }

  // What the mind is carrying, as today, with the told and derived marked.
  const threadHits = carriedMatches.filter((m) => searchMatchType(m.id, m.metadata) === "thread");
  const identityHits = carriedMatches.filter((m) => searchMatchType(m.id, m.metadata) === "identity");
  const threadMarks = await readMarks(env, "threads", threadHits.map((m) => String((m.metadata as Record<string, string>)?.thread_id || m.id.slice("thread-".length))));
  const identityMarks = await readMarks(env, "identity", identityHits.map((m) => m.id.slice("identity-".length)));
  if (threadHits.length > 0) {
    output += SEARCH_THREADS_HEADING;
    for (const match of threadHits.slice(0, carriedLimit)) {
      const meta = match.metadata as Record<string, string>;
      const id = meta?.thread_id || match.id.slice("thread-".length);
      const kind = meta?.thread_type ? ` [${meta.thread_type}]` : "";
      output += SEARCH_THREAD_ROW(id, kind, badged(threadMarks.get(id)), scoreText(match.score, match.wordMatch));
      output += `${meta?.content?.slice(0, 300) || ""}\n\n`;
    }
  }
  if (identityHits.length > 0) {
    output += SEARCH_SPINE_HEADING;
    for (const match of identityHits.slice(0, carriedLimit)) {
      const meta = match.metadata as Record<string, string>;
      output += SEARCH_SPINE_ROW(meta?.section || match.id, badged(identityMarks.get(match.id.slice("identity-".length))), scoreText(match.score, match.wordMatch));
      output += `${meta?.content?.slice(0, 300) || ""}\n\n`;
    }
  }

  if (!closestOnlyMemories) {
    closestPool.push(...candidatesOf([
      ...threadHits.slice(0, carriedLimit).map((m) => {
        const meta = m.metadata as Record<string, string>;
        const threadId = meta?.thread_id || m.id.slice("thread-".length);
        return candidateOf("thread", m, threadId, meta?.content, badged(threadMarks.get(threadId)));
      }),
      ...identityHits.slice(0, carriedLimit).map((m) => {
        const meta = m.metadata as Record<string, string>;
        const n = m.id.slice("identity-".length);
        // Named by its section, as spine_read and the Spine section name it.
        return candidateOf("identity", m, meta?.section || SEARCH_IDENTITY_REF(n), meta?.content, badged(identityMarks.get(n)));
      }),
    ]));
  }

  opts.rendered?.push(...shown.map((m) => m.id), ...identityHits.slice(0, carriedLimit).map((m) => m.id));
  opts.top?.push(...shown.slice(0, SEARCH_SEEN_TOP).map((m) => m.id));
  const closest = closestPool.length >= SEARCH_CLOSEST_MIN ? closestBlock(closestPool, closestOpts) : "";
  // Ageing (n6): a quiet belief shown only in Closest is named too. (Nothing shown here is an access.)
  if (closest && opts.rendered) for (const id of closestShownIds(closestPool, closestOpts)) if (!opts.rendered.includes(id)) opts.rendered.push(id);

  // The lesson line opens (advice before results) and Connected closes (after the sections, so Closest keeps the top).
  // Filters that cut the pool (closestOnlyMemories): neither.
  const extras = await searchExtras(env, { query, shown: shownEndpoints(shown), onlyMemories: !closestOnlyMemories, wordsOnly: !!vectorResults.wordsOnly, includeExpired: !!includeExpired, links: linksOn });
  // Links round 6: what is kept as about a thing the query names, in a section of its own, after the sections and before Connected.
  // Not with a filter that cuts the pool or a type asked for, and never what the sections above already show.
  let aboutNamed = "";
  if (linksOn && named.length && !closestOnlyMemories && !filterType) {
    const already = new Set<string>();
    for (const m of [...shown, ...derivedShown]) {
      if (m.f.id !== null && m.kind !== "dream") already.add(`${m.kind === "journal" ? "journals" : "observations"}:${m.f.id}`);
    }
    for (const s of await aboutNamedSections(env, named, already)) {
      aboutNamed += SEARCH_ABOUT_NAMED_HEADING(s.thing.name);
      for (const r of s.rows) aboutNamed += `${ABOUT_THIS_LINE(r.label, r.memory.id, r.role, r.weight, r.derived, snippet(r.words, ABOUT_THIS_CHARS))}\n`;
      aboutNamed += "\n";
    }
  }
  return said(title + moodNote + filterDesc + extras.lessonLines + closest + output + aboutNamed + extras.connected);
}

function tableOf(kind: Kind): "observations" | "journals" | "dreams" {
  return kind === "observation" ? "observations" : kind === "journal" ? "journals" : "dreams";
}

/** 'consolidation' from 'daemon:consolidation' (and 'reflection' from 'daemon:reflection:<model>'), or the fallback for a row the backfill has not reached. */
function passOf(mark: Mark | undefined, fallback: string): string {
  return daemonPassOf(mark?.writtenBy) ?? fallback;
}

interface Cited {
  ids: string[];
  /** Every cited observation is archived: the originals rest. */
  resting: boolean;
}

function citesPhrase(c: Cited): string {
  const shown = c.ids.slice(0, 6).map((id) => `#${id}`).join(" ");
  const more = c.ids.length > 6 ? SEARCH_CITES_MORE(c.ids.length - 6) : "";
  return SEARCH_CITES(shown, more, c.resting);
}

/** What each derived row cites, keyed 'table:id'. */
async function readCitations(env: Env, rows: Array<{ table: string; id: number }>): Promise<Map<string, Cited>> {
  const out = new Map<string, Cited>();
  const obsCited = new Map<string, string[]>();
  for (const table of ["observations", "journals", "dreams"]) {
    const ids = rows.filter((r) => r.table === table).map((r) => r.id);
    if (!ids.length) continue;
    for (const c of await queryRows(env, "search citations", `
      SELECT derived_id, source_table, source_id FROM citations
      WHERE derived_table = $1 AND derived_id IN (${marks(ids.length, 2)})
      ORDER BY derived_id, source_table, length(source_id), source_id
    `, table, ...ids)) {
      const key = `${table}:${c.derived_id}`;
      const cited = out.get(key) ?? { ids: [], resting: false };
      const src = String(c.source_table);
      cited.ids.push(src === "observations" ? String(c.source_id) : `${src}:${c.source_id}`);
      out.set(key, cited);
      if (src === "observations") obsCited.set(key, [...(obsCited.get(key) ?? []), String(c.source_id)]);
    }
  }
  const all = [...new Set([...obsCited.values()].flat())];
  if (!all.length) return out;
  const awake = new Set((await queryRows(env, "search resting", `
    SELECT id::text AS id FROM observations WHERE archived_at IS NULL AND id::text IN (${marks(all.length)})
  `, ...all)).map((r) => String(r.id)));
  for (const [key, ids] of obsCited) {
    const c = out.get(key);
    if (c) c.resting = ids.every((id) => !awake.has(id));
  }
  return out;
}

export const MIND_SEARCH_TOOL: MCPToolDefinition = {
  name: "mind_search",
  description: MIND_SEARCH_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      query: { type: "string" },
      n_results: { type: "number" },
      keyword: { type: "string", description: MIND_SEARCH_PARAMS.keyword },
      source: { type: "string", description: MIND_SEARCH_PARAMS.source },
      entity: { type: "string", description: MIND_SEARCH_PARAMS.entity },
      weight: { type: "string", enum: ["light", "medium", "heavy"], description: MIND_SEARCH_PARAMS.weight },
      date_from: { type: "string", description: MIND_SEARCH_PARAMS.date_from },
      date_to: { type: "string", description: MIND_SEARCH_PARAMS.date_to },
      type: { type: "string", enum: ["observation", "entity", "journal", "thread", "identity"], description: MIND_SEARCH_PARAMS.type },
      include_expired: { type: "boolean", description: MIND_SEARCH_PARAMS.include_expired },
      how_known: { type: "string", enum: ["lived", "told", "read", "inferred", "derived", "unknown"], description: MIND_SEARCH_PARAMS.how_known }
    },
    required: ["query"]
  }
};
