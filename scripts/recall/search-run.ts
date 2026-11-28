/**
 * The harness's door into the real search.
 *
 * Two stages are measured, because they answer different questions:
 *
 *   mind_search   handleMindSearch(env, { query, n_results: 10 }): the whole call a mind makes, with the composite,
 *                 the sections, Closest and Connected. It returns text, so the memories in it are found by their
 *                 words (matchKeyOf: the first 100 characters, unique per life) inside the section they sit in. The
 *                 section headings are read from src/voice/memory.ts, not copied, so a reworded heading still parses.
 *   fused         The candidates the search starts from: searchHybrid(env, query, 10, the filter mind_search uses),
 *                 the vector lane and the word lane fused by reciprocal rank, each with its own cosine. This is the
 *                 list the cue gate reads, and where rrf k, the lanes and a cosine floor can be varied (params.ts).
 *
 * Not reachable from here, and said so in the report: the sections for entities, happenings, images, threads and the
 * spine are present in the text but not scored (a life has no happenings or images; entities and threads are there as
 * company, and an Entities line needs a cosine of 0.7); the lesson line (a life has no lessons); the date and
 * how-known filters; and a lexical-only path, which search does not have (every query makes one embedding call, so
 * "embedding calls avoided" cannot be measured yet).
 */

import { handleMindSearch } from "../../src/tools/mind/search";
import { ownCosine } from "../../src/tools/mind/search-closest";
import { CARRIED_SOURCE_TYPES } from "../../src/shared/carried-vectors";
import { SEARCH_SCORING } from "../../src/shared/constants";
import { fuseRankings } from "../../src/shared/hybrid-search";
import { readYields, settleBelow } from "../../src/shared/newer-first";
import { getQueryEmbedding, queryVectors, searchHybrid } from "../../src/shared/mind-helpers";
import { vectorModel } from "../../src/shared/embedding-models";
import { vectorLexical, type VectorMatch } from "../../src/vectors";
import { dbOf } from "../../src/db";
import {
  CONNECTED_HEADING, SEARCH_CLOSEST_HEADING, SEARCH_CLOSEST_SCALE, SEARCH_DERIVED_HEADING,
  SEARCH_MEMORIES_HEADING, SEARCH_SPINE_HEADING, SEARCH_THREADS_HEADING,
} from "../../src/voice/memory";
import type { Env } from "../../src/types";
import { matchKeyOf, type LifeMemory, type LifeQuery } from "./life";
import type { Loaded } from "./load";
import { SHIPPED_RRF_K, SHIPPED_SCORING, type Lanes, type ParamSet, type Scoring } from "./params";

export const TOP_K = 10;

// ---------------------------------------------------------------------------
// Reading the text
// ---------------------------------------------------------------------------

export interface ParsedSearch {
  /** Memory keys in the Memories section, in the order shown. */
  memories: string[];
  /** Memory keys in the Closest block, in the order shown. */
  closest: string[];
  /** Memory keys in the Connected block. */
  connected: string[];
}

const CONNECTED_START = `**${CONNECTED_HEADING}:**`;

/** The text between a heading and the first of the headings that can follow it (or the end). */
function sectionOf(text: string, heading: string, enders: readonly string[]): string {
  const start = text.indexOf(heading);
  if (start < 0) return "";
  const from = start + heading.length;
  const ends = enders.map((e) => text.indexOf(e, from)).filter((i) => i >= 0);
  return text.slice(from, ends.length ? Math.min(...ends) : text.length);
}

/** Keys of the memories whose words appear in `section`, by where they appear. */
function keysIn(section: string, byMatchKey: ReadonlyMap<string, string>): string[] {
  const found: Array<{ at: number; key: string }> = [];
  for (const [matchKey, key] of byMatchKey) {
    const at = section.indexOf(matchKey);
    if (at >= 0) found.push({ at, key });
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.key);
}

export function matchKeyIndex(memories: readonly LifeMemory[]): Map<string, string> {
  return new Map(memories.map((m) => [matchKeyOf(m.content), m.key]));
}

/** What the text of one mind_search shows, as memory keys. Pure: tests/recall-harness.test.ts feeds it hand-made text. */
export function parseSearch(text: string, byMatchKey: ReadonlyMap<string, string>): ParsedSearch {
  const afterMemories = [SEARCH_DERIVED_HEADING, SEARCH_THREADS_HEADING, SEARCH_SPINE_HEADING, CONNECTED_START];
  const memories = keysIn(sectionOf(text, SEARCH_MEMORIES_HEADING(""), afterMemories), byMatchKey);
  const closestSection = sectionOf(text, SEARCH_CLOSEST_HEADING, [SEARCH_CLOSEST_SCALE]);
  const closest = keysIn(closestSection, byMatchKey);
  const connected = keysIn(sectionOf(text, CONNECTED_START, []), byMatchKey);
  return { memories, closest, connected };
}

// ---------------------------------------------------------------------------
// mind_search
// ---------------------------------------------------------------------------

/** Run `work` with the composite's weights set to `scoring`, and put the shipped ones back after, however it ends. */
export async function withScoring<T>(scoring: Scoring | undefined, work: () => Promise<T>): Promise<T> {
  const was = { ...SEARCH_SCORING };
  Object.assign(SEARCH_SCORING, scoring ?? SHIPPED_SCORING);
  try {
    return await work();
  } finally {
    Object.assign(SEARCH_SCORING, was);
  }
}

export interface SearchRun {
  query: LifeQuery;
  parsed: ParsedSearch;
  ms: number;
  /** Texts embedded as queries during this call (0 when the query vector was already cached). */
  queryEmbeds: number;
}

export async function runMindSearch(
  env: Env, query: LifeQuery, byMatchKey: ReadonlyMap<string, string>, queryEmbedTexts: () => number,
): Promise<SearchRun> {
  const before = queryEmbedTexts();
  const started = performance.now();
  const text = await handleMindSearch(env, { query: query.text, n_results: TOP_K, ...(query.params ?? {}) });
  const ms = performance.now() - started;
  return { query, parsed: parseSearch(text, byMatchKey), ms, queryEmbeds: queryEmbedTexts() - before };
}

// ---------------------------------------------------------------------------
// The fused candidates
// ---------------------------------------------------------------------------

export interface FusedCandidate {
  /** 1-based place in the fused list. */
  rank: number;
  /** The memory's key, or null for something that is not a life memory (an entity line). */
  key: string | null;
  vectorId: string;
  /** Its own cosine, or null for a word match with none. */
  cosine: number | null;
  foundByWords: boolean;
}

export interface FusedRun {
  candidates: FusedCandidate[];
  ms: number;
  queryEmbeds: number;
}

/** The filter mind_search puts on its main list. */
const FILTER = { excludeSourceTypes: CARRIED_SOURCE_TYPES };

export async function runFused(
  env: Env, text: string, keyOf: (vectorId: string) => string | undefined, p: ParamSet, queryEmbedTexts: () => number,
): Promise<FusedRun> {
  const before = queryEmbedTexts();
  const started = performance.now();
  const k = p.rrfK ?? SHIPPED_RRF_K;
  const lanes: Lanes = p.lanes ?? "both";
  let matches: VectorMatch[];
  if (k === SHIPPED_RRF_K && lanes === "both") {
    // The shipped function itself.
    matches = (await searchHybrid(env, text, TOP_K, FILTER)).matches;
  } else {
    // The same parts it is made of, with the knob turned. The query is embedded in either case (the lexical lane
    // computes each word hit's cosine from it), so a words-only run still costs the call; it is the lane that is off.
    const embedding = await getQueryEmbedding(env, text);
    const ownModel = vectorModel(embedding);
    const vector = lanes === "words" ? { matches: [] as VectorMatch[] } : await queryVectors(env, embedding, { topK: TOP_K, returnMetadata: "all", filter: FILTER });
    const lexical = lanes === "vector"
      ? { matches: [] }
      : await vectorLexical(dbOf(env), text, { topK: TOP_K, mode: "any", embedding, ...(ownModel === undefined ? {} : { embeddingModel: ownModel }), filter: FILTER });
    matches = fuseRankings(vector.matches ?? [], lexical.matches, k);
  }
  // What the cue does with this list before its gate (src/shared/cue.ts): the current fact before the older line the mind's
  // own record says it overtook (src/shared/newer-first.ts). Moves lines, never drops one. Applied to every set alike.
  // `replaced`: this list is the raw one, so a superseded row can be in it; the cue itself never has one (it drops them first).
  matches = settleBelow(matches, (m) => m.id, await readYields(env, matches.map((m) => m.id), { replaced: true }));
  const ms = performance.now() - started;
  const floor = p.floor ?? 0;
  const candidates = matches
    .map((m, i): FusedCandidate => ({ rank: i + 1, key: keyOf(m.id) ?? null, vectorId: m.id, cosine: ownCosine(m), foundByWords: !!m.foundByWords }))
    // A floor drops a candidate whose own cosine is under it; a word match with no cosine of its own has none to fail.
    .filter((c) => c.cosine === null || c.cosine >= floor);
  return { candidates, ms, queryEmbeds: queryEmbedTexts() - before };
}

export const rankedKeys = (run: FusedRun): string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const c of run.candidates) if (c.key && !seen.has(c.key)) { seen.add(c.key); out.push(c.key); }
  return out;
};

export type { Loaded };
