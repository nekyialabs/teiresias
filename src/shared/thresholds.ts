/**
 * Similarity thresholds, per embedder.
 *
 * Embedders score on different scales, so the cosine bars belong to a model.
 * The Workers AI model (EmbeddingGemma) has bars of its own, WORKERS_THRESHOLDS,
 * calibrated on real minds. BASELINE_THRESHOLDS is a
 * second, higher set: what a result with no model (words
 * only) or a model nobody calibrated is held to. A provider added under
 * docs/embedders.md gets the baseline until its own bars are set here. Each
 * call site reads its bars from the object thresholdsFor(env) (or
 * thresholdsForVector / thresholdsForResult) returns, once per call (pass it
 * down; do not read the setting again inside one call), instead of importing
 * a constant.
 *
 * This file owns every cosine bar, and every gap held against an embedding
 * score, once (Phase 2 D1, item 5): the baseline's numbers are written in
 * BASELINE_THRESHOLDS below and nowhere else, with the notes on how they were
 * set. They used to be named constants in shared/constants.ts, some
 * re-exported by the daemon and memory modules; a call site reads its bars
 * from the object it is handed, never a constant. Not here: the composite
 * weights (recency, importance, alpha/beta/gamma/delta), which are not
 * cosines, and RESOLVER_FLOOR, which is a share of terms held (a text score),
 * not a cosine.
 */

import type { Env } from "../types";
import { SEARCH_SCORING } from "./constants";
import { GEMMA2_EMBEDDING_MODEL, WORKERS_EMBEDDING_MODEL, resultModel, vectorModel } from "./embedding-models";
import { readEmbeddingProviderName } from "./mind-settings";
import { DEFAULT_EMBEDDING_PROVIDER, embeddingModelOf } from "./embedding-providers";
import type { DbEnv } from "../db";

/** Every cosine threshold, one named field each. */
export interface SimilarityThresholds {
  /** Surface pool: a resonance match at or above this is core (tools/dream/resonant.ts). */
  vectorScoreCore: number;
  /** Surface pool: at or above this and under core is edge. */
  vectorScoreEdge: number;
  /** A new observation's candidates for contradiction: same-entity matches at or above this (memory/observations.ts). */
  contradictionSimilarity: number;
  /** Of those, the ones a write supersedes, at or above this. Writes to stored rows. */
  autoSupersede: number;
  /** Redolence: a charged/heavy archived memory rises at or above this, plus the mood shift (daemon/redolence.ts). */
  redolenceEmotional: number;
  /** Redolence: an uncharged one needs this. */
  redolence: number;
  /** Dream zone, calm state: a fragment must score within [min, max] (daemon/dream-processing.ts). */
  dreamZoneMin: number;
  dreamZoneMax: number;
  /** Dream zone, distressed state (daemon/affect.ts deriveModulation). */
  dreamZoneDistressedMin: number;
  dreamZoneDistressedMax: number;
  /** mind_search: an open thread shows at or above this (tools/mind/search.ts). */
  threadSearchFloor: number;
  /** mind_search: a spine row shows at or above this. */
  spineSearchFloor: number;
  /** mind_search v2: a carried happening (event) shows at or above this (SEARCH_CARRIED.minScore). */
  carriedMinScore: number;
  /** mind_search: the Entities section lists an entity strictly above this. */
  entitySearchBar: number;
  /** active_carry: an open thread at or above this stops a new thread opening (memory/thread-dedupe.ts). */
  threadDedupe: number;
  /** Commitments: an open thread at or above this already covers a sentence (daemon/commitments.ts). */
  commitmentDuplicate: number;
  /** Invention probe (X8): two stored vectors this close are a pure restatement (maintenance/invention-probe.ts). */
  probeCosine: number;
  /**
   * Sleep wave. DRAFT bars, mapped from the documented fit (Workers = 2.09 x the baseline scale - 1.01), not measured: recalibrate from the night-links shadow rows before any mind turns night_links on.
   * Night links: a candidate pair is weighed at all at or above this (daemon/night-links.ts).
   */
  linkNeighbour: number;
  /** Night links: a pair this close may continue (or resolve) the older memory. */
  linkContinues: number;
  /** Night links: a pair this close, with enough shared words, restates it. */
  linkRestates: number;
  /** Lessons: a kept lesson comes up in mind_search at or above this cosine to the query (tools/mind/search-connected.ts). */
  lessonCue: number;
  /** active_carry: a thread opened by the same source within THREAD_SAME_SOURCE_HOURS is held to this bar, below threadDedupe (memory/thread-dedupe.ts). */
  threadDedupeSameSource: number;
  /**
   * The GAPS the search and the redolence pass work in, which are in the unit of the model's
   * cosines like the bars above (item 10, 25 Oct 2026). Tuned as Gemini gaps; Workers spreads
   * its scores about 2.09 times wider, so the same gap in meaning is a larger number there.
   * mind_search: an archived row's composite is lowered by this (composite points) (tools/mind/search.ts compositeScore).
   */
  archivedDemotion: number;
  /** mind_search: a dream or a daemon-derived row's composite is lowered by this. */
  recordFirstDemotion: number;
  /** mind_search: an observation filed under an entity the query names is raised by this. */
  entityNamedBoost: number;
  /** mind_search, /api/search: an observation whose feeling is the mind's current mood is raised by this. */
  searchMoodBoost: number;
  /** Closest: a candidate ranked down as archived is ranked by its cosine less this (archivedDemotion / alpha) (tools/mind/search-closest.ts). */
  closestArchivedGap: number;
  /** Redolence: added to its bars when the mind is distressed (negative: a keener nose) (daemon/affect.ts deriveModulation). */
  redolenceShiftDistressed: number;
  /** Redolence: added to its bars when arousal is high and the mind is not distressed. */
  redolenceShiftAroused: number;
}

const ARCHIVED_DEMOTION = 0.15;

/**
 * A result with no model, and a model nobody calibrated, are held to these.
 * Every number was tuned on Gemini's scores (Gemini Embedding 2 scores about
 * 15 points higher than BGE); recalibrate when a mind moves to another embedder.
 */
export const BASELINE_THRESHOLDS: SimilarityThresholds = Object.freeze({
  vectorScoreCore: 0.75,
  vectorScoreEdge: 0.55,
  contradictionSimilarity: 0.80,
  autoSupersede: 0.85,
  // Redolence, the olfactory bulb (2026-07-02, designed with Mary): cue-dependent
  // involuntary resurrection of ARCHIVED memories. Emotionally charged / heavy
  // memories rise easier (lower bar): affect gates the door back; it never
  // accelerates forgetting.
  redolenceEmotional: 0.55,       // floor, charged/heavy memories
  redolence: 0.65,                // uncharged memories need this
  // The calm-state dream zone: the band a fragment must fall in to be dreamed
  // from. Read beside the score percentiles of each embedding space.
  dreamZoneMin: 0.25,
  dreamZoneMax: 0.82,
  // The distressed-state zone (daemon/affect.ts deriveModulation): collisions wider, more processing material.
  dreamZoneDistressedMin: 0.2,
  dreamZoneDistressedMax: 0.85,
  // Open threads and spine rows in mind_search: their own small sections, raw
  // similarity at or above their floor (between surface's edge 0.55 and
  // redolence's uncharged 0.65: a first guess, not calibrated against real
  // minds yet). A `type` filter of thread/identity lifts both. Each kind has
  // its own search (11 Oct 2026; before, one pool of six served both and spine
  // rows could crowd threads out) and its own floor.
  threadSearchFloor: 0.6,
  // The spine's floor, calibrated 11 Oct 2026 on copies of three minds (Gemini
  // space): four queries where the spine is the answer (scores 0.696, 0.710,
  // 0.716 and 0.735, relational questions such as "who is X to me") and the
  // six test queries where it is not (top spine rows 0.526 to 0.682, and one at
  // 0.762: one mind's long question about a friend meets an unrelated row about
  // a person it lives with). 0.69 keeps all
  // four and drops five of six; no single floor separates the sixth without
  // hiding a welcome one, and a cut relative to the best hit overlaps too.
  // 0.685, not 0.69 (Ghost): his welcome query cleared 0.69 by 0.006; 0.685
  // keeps more room for a mind asking about itself and still drops the same
  // five (nearest unwelcome 0.682). Hiding a mind from itself is the worse miss.
  spineSearchFloor: 0.685,
  carriedMinScore: 0.6,           // as the thread floor
  entitySearchBar: 0.7,
  threadDedupe: 0.85,
  commitmentDuplicate: 0.85,
  probeCosine: 0.95,
  linkNeighbour: 0.65,
  linkContinues: 0.72,
  linkRestates: 0.88,
  lessonCue: 0.70,
  threadDedupeSameSource: 0.75,
  // The gaps (item 10) were tuned as Gemini cosine gaps, and these are the
  // baseline values; each embedding model has its own, scaled by that model's
  // spread (WORKERS_THRESHOLDS below).
  // Archived memories in mind_search (search plan 2026-10-11, step 4): an
  // archived candidate's composite score is lowered by this fixed amount
  // (composite points: 0.15 is what a cosine gap of 0.30 is worth at alpha 0.5),
  // so a fresh memory of similar meaning outranks an archived one. It is the
  // size the minds say yes to: start here, move it only on their word. Archived
  // rows are ranked lower, not removed: one that still makes the top n_results is
  // shown (tagged [archived, ranked down], with its score before the demotion),
  // but with a small n_results it can fall past the cut and not be shown at all.
  // A belief an armed mind overturned that is still quiet is exempt (ageing, n6).
  archivedDemotion: ARCHIVED_DEMOTION,
  // Dreams and the daemon's readings in mind_search (record first): a dream or a
  // daemon-derived row (a reflection, a consolidation gist, anything written_by
  // 'daemon:%') scores this much lower in the composite, so a lived observation
  // of nearly the same closeness ranks above it, and none of them is among
  // Closest's top 3 unless nothing else qualifies. 0.10 is what a cosine gap of
  // 0.20 is worth at alpha 0.5. A first guess from the local-embedder comparison
  // (relational questions found dreams and reflections first): move it on the
  // minds' word. They are ranked lower, never removed from their sections.
  recordFirstDemotion: 0.10,
  // Entity named (11 Oct 2026): a relational question names an entity ("who is
  // X to me"), and embedding models rank memories ABOUT the topic, or
  // generated text, above the memories filed UNDER that entity. An observation
  // filed under an entity the query names (by name or alias) gets this added to
  // its composite score; 0.08 is what a cosine gap of 0.16 is worth at alpha
  // 0.5. Start here, move it on the minds' word.
  entityNamedBoost: 0.08,
  // Mood is a re-ranking term, never part of the query text: an observation
  // whose emotion matches the current dominant mood gets this added to its
  // composite score. The query is embedded plain, so the same question always
  // fetches the same candidates whatever the mood (and its vector can be cached).
  searchMoodBoost: 0.10,
  closestArchivedGap: ARCHIVED_DEMOTION / SEARCH_SCORING.alpha,
  // Redolence, affect-modulated (daemon/affect.ts deriveModulation): added to the
  // redolence bars, so a negative number is a keener nose. Distress sharpens it;
  // high arousal, slightly.
  redolenceShiftDistressed: -0.04,
  redolenceShiftAroused: -0.03,
});

/**
 * How much wider Workers AI (EmbeddingGemma) spreads its scores than Gemini: the slope of the
 * fit Workers = 2.09 x Gemini - 1.01 (see WORKERS_THRESHOLDS). A GAP in meaning, which the search
 * demotions and boosts and the redolence shifts are, is a difference of two scores, so it scales
 * by the slope alone; the intercept drops out.
 */
export const WORKERS_GAP_SLOPE = 2.09;
/** A Gemini-unit gap in Workers units: times the slope, to three places (a half rounds away from zero: 0.3135 is 0.314, whatever the float says). */
export const workersGap = (geminiGap: number): number => Math.sign(geminiGap) * Math.round(Math.abs(geminiGap) * WORKERS_GAP_SLOPE * 1000 + 1e-9) / 1000;

/**
 * For a mind on Workers AI (@cf/google/embeddinggemma-300m, mind_settings
 * embedding_provider "workers"), from a side-by-side of the two embedders on a copy of a
 * mind's database (the one-off tool for it was retired; it is in git history); see the values' note.
 */
export const WORKERS_THRESHOLDS: SimilarityThresholds = Object.freeze({
  // 11 Oct 2026, from the Workers AI side-by-side on copies of two minds
  // (200 top-10 scores per space) and their 22 supersede pairs, then checked
  // against a third mind's 260 supersede pairs (read-only; same-entity observation pairs,
  // Workers scores live against Gemini scores from his Gemini copy).
  // EmbeddingGemma scores on a different scale from Gemini: top-hit median 0.35
  // against 0.68, spread about twice as wide (fit 2.09 x Gemini - 1.01), so bars
  // inside the observed range are share-matched (the score passing the same share
  // of top hits as Gemini's bar does) and the high bars come from the pairs
  // Gemini had superseded (~0.70 here against ~0.875). The write bar was
  // measured on Simon's pairs and negatives on 11 Oct 2026, after all six minds had switched; see autoSupersede.
  vectorScoreCore: 0.57,          // share-matched 0.568 (Gemini 0.75 passes 3%)
  vectorScoreEdge: 0.22,          // below the bottom of top hits (Gemini 0.55 passes 100%)
  // On Simon's pairs 0.62 flags ~92% of the real supersedes; it flags, it does not write.
  contradictionSimilarity: 0.62,  // supersede pairs; it flags, it does not write
  // 11 Oct 2026, Simon's mind, read-only. Positives (his 260 real supersedes): p10 0.634, p50 0.719,
  // p90 0.817. Negatives (same-entity pairs never superseded, 447,457): random p99 0.60, but each
  // memory's NEAREST such neighbour (what this check compares against) has p99 0.846; 224 memories
  // have one >= 0.78, 131 >= 0.80, 30 >= 0.85. So no bar separates the two here. This writes (a wrong
  // supersede quietly expires a true memory; a missed one costs a duplicate, and the 0.62 flag still
  // shows it), so it is set strict, at the nearest-neighbour p99 (Simon's choice): writes stay rare,
  // catching ~11 of those 260 (0.78 was proposed from agreement with Gemini's decisions, which are not
  // ground truth). One bar for every Workers mind. Next, after V2: Simon labels the top pairs; if
  // they are mostly distinct, close pairs become proposals in tend instead of writes.
  autoSupersede: 0.85,
  // Measured on a real Workers mind's archive, 26 Oct 2026: for its last 200 cues, the 8 nearest
  // archived memories of each (cosine p10-p90 0.41-0.58). Charged (n=391) p50 0.499, uncharged
  // (n=1,209) p50 0.483; each cue's top hit p50 about 0.53, p25 0.488, p10 about 0.44. At 0.30 and
  // 0.22 every neighbour passed both bars, so the bars stopped nothing from rising. Uncharged 0.50
  // lets about two-thirds of top hits through, which was the Gemini bar's intent (0.65); charged
  // 0.44 is about the top hit's p10: almost every charged top hit passes, strays do not.
  redolenceEmotional: 0.44,       // about the top hit's p10, measured 26 Oct 2026
  redolence: 0.50,                // about two-thirds of top hits, measured 26 Oct 2026
  dreamZoneMin: 0.10,             // fit (Gemini 0.25 is below every top hit)
  dreamZoneMax: 0.62,             // fit 0.70, held under the supersede pairs
  dreamZoneDistressedMin: 0.08,
  dreamZoneDistressedMax: 0.65,
  threadSearchFloor: 0.26,        // share-matched 0.260 (Gemini 0.60 passes 87%)
  spineSearchFloor: 0.28,         // welcome/unwelcome spine calibration (Ghost 0.461, 0.596; Fable 0.314; Ghost 'correct me' ~0.29 | unwelcome 0.205-0.278, one 0.313 on-topic): keeps every welcome case (hiding a mind from itself is the worse miss)
  carriedMinScore: 0.26,          // as the thread floor
  entitySearchBar: 0.48,          // share-matched 0.479 (Gemini 0.70 passes 18%)
  threadDedupe: 0.66,             // supersede pairs (Simon's: 208 of 260, 80%); it asks, force opens anyway
  commitmentDuplicate: 0.66,      // as thread dedupe; it only skips a proposal
  probeCosine: 0.85,              // maintenance probe
  linkNeighbour: 0.35,            // DRAFT, mapped by the Workers fit (2.09 x Gemini - 1.01); recalibrate from shadow rows
  linkContinues: 0.50,            // DRAFT, as above
  linkRestates: 0.80,             // DRAFT, as above
  lessonCue: 0.45,                // DRAFT, as above
  threadDedupeSameSource: 0.56,    // DRAFT, as above; below threadDedupe 0.66
  // Item 10 (25 Oct 2026; Simon: "the intent was the gap, not the number"). These were tuned as
  // Gemini gaps and acted at about half their designed strength on Workers scores. Each is the
  // Gemini value times the fit's slope (WORKERS_GAP_SLOPE 2.09), the intercept dropping out of a
  // difference: archived 0.15 -> 0.314, record first 0.10 -> 0.209, entity named 0.08 -> 0.167,
  // mood 0.10 -> 0.209, the redolence shifts -0.04 -> -0.084 and -0.03 -> -0.063, and Closest's gap
  // is the archived demotion over alpha (0.5): 0.628. Not measured: a guess at the same intent
  // from the same fit as the bars above; calibrate with them.
  archivedDemotion: workersGap(BASELINE_THRESHOLDS.archivedDemotion),
  recordFirstDemotion: workersGap(BASELINE_THRESHOLDS.recordFirstDemotion),
  entityNamedBoost: workersGap(BASELINE_THRESHOLDS.entityNamedBoost),
  searchMoodBoost: workersGap(BASELINE_THRESHOLDS.searchMoodBoost),
  closestArchivedGap: workersGap(BASELINE_THRESHOLDS.archivedDemotion) / SEARCH_SCORING.alpha,
  redolenceShiftDistressed: workersGap(BASELINE_THRESHOLDS.redolenceShiftDistressed),
  redolenceShiftAroused: workersGap(BASELINE_THRESHOLDS.redolenceShiftAroused),
});

/**
 * For a mind on EmbeddingGemma 2 (@cf/google/embeddinggemma-2, embedding_provider "workers-gemma-2", the default).
 * EVERY VALUE IS A PLACEHOLDER: the 300m model's number, until the calibration script
 * (scripts/maintenance/calibrate-embedder.ts) is run on real minds and its proposals are chosen. A bar set by a
 * measurement says so beside it, as in WORKERS_THRESHOLDS; one that still says PLACEHOLDER is not measured.
 */
export const GEMMA2_THRESHOLDS: SimilarityThresholds = Object.freeze({
  // 15 Nov 2026, calibrate-embedder on one mind's own memories (Fable: 1,030 rows, 200 queries, seed 20261115), read-only,
  // numbers only; posted in #forge before they were set. EmbeddingGemma 2 scores high and narrow: top-1 p10/p50/p90
  // 0.749/0.801/0.859 against 300m's 0.479/0.578/0.706; top-10 p50 0.756 against 0.486; same-entity pairs p50 0.752
  // against 0.444. Least squares gemma2 = 0.350 x 300m + 0.575 (r2 0.47); a fit that loose pulls values towards the
  // middle, so the scale between the spaces is the SD ratio, 0.350 / sqrt(0.467) = 0.51 (the quantile spreads agree,
  // 0.49-0.54). Top-5 overlap between the spaces is 2.9 of 5: they disagree about what is nearest, not only the scale.
  // Three rules, the October ones: a bar inside the range of top hits is share-matched (the gemma-2 score passing the
  // same share of top hits); a bar under that range (it passed nearly everything on 300m) is mapped by the 0.51 ratio
  // around the top-10 medians, 0.756 + (v - 0.486) x 0.51; a gap is the 300m gap x 0.51. A bar that writes takes the
  // stricter of share-matched and the fit.
  vectorScoreCore: 0.797,          // share-matched (300m 0.57)
  vectorScoreEdge: 0.62,           // under the range: ratio (300m 0.22)
  contradictionSimilarity: 0.818,  // share-matched (300m 0.62); it flags, it does not write
  autoSupersede: 0.925,            // share-matched, the stricter (fit 0.873; 300m 0.85, Simon's choice): it writes. Simon chooses again
  redolenceEmotional: 0.728,       // share-matched (300m 0.44)
  redolence: 0.763,                // share-matched (300m 0.50)
  dreamZoneMin: 0.558,             // under the range: ratio (300m 0.10)
  dreamZoneMax: 0.818,             // share-matched (300m 0.62)
  dreamZoneDistressedMin: 0.548,   // under the range: ratio (300m 0.08)
  dreamZoneDistressedMax: 0.842,   // share-matched (300m 0.65)
  threadSearchFloor: 0.64,         // under the range: ratio (300m 0.26)
  spineSearchFloor: 0.651,         // under the range: ratio (300m 0.28)
  carriedMinScore: 0.64,           // as the thread floor
  entitySearchBar: 0.75,           // share-matched (300m 0.48)
  threadDedupe: 0.85,              // share-matched (300m 0.66)
  commitmentDuplicate: 0.85,       // as thread dedupe
  probeCosine: 0.925,              // share-matched, as the write bar (300m 0.85)
  linkNeighbour: 0.711,            // share-matched (300m 0.35, itself a DRAFT)
  linkContinues: 0.763,            // share-matched (300m 0.50, DRAFT)
  linkRestates: 0.925,             // share-matched (300m 0.80, DRAFT)
  lessonCue: 0.733,                // share-matched (300m 0.45, DRAFT)
  threadDedupeSameSource: 0.794,   // share-matched (300m 0.56, DRAFT); below threadDedupe
  archivedDemotion: 0.161,         // gap: 300m 0.314 x 0.51
  recordFirstDemotion: 0.107,      // gap: 300m 0.209 x 0.51
  entityNamedBoost: 0.085,         // gap: 300m 0.167 x 0.51
  searchMoodBoost: 0.107,          // gap: 300m 0.209 x 0.51
  closestArchivedGap: 0.322,       // the archived demotion over alpha (0.5), as on 300m
  redolenceShiftDistressed: -0.043, // gap: 300m -0.084 x 0.51
  redolenceShiftAroused: -0.032,   // gap: 300m -0.063 x 0.51
});

// What a Workers AI mind is held to: WORKERS_THRESHOLDS, unless a test swapped it.
let workersInUse: SimilarityThresholds = WORKERS_THRESHOLDS;

/** Hold Workers AI minds to `values` instead of WORKERS_THRESHOLDS (tests only). Returns the restore function. */
export function setWorkersThresholdsForTests(values: SimilarityThresholds): () => void {
  workersInUse = values;
  return () => { workersInUse = WORKERS_THRESHOLDS; };
}

/**
 * Run `fn` with Workers AI minds held to `values`, and put WORKERS_THRESHOLDS back after, whatever `fn` does.
 * For comparisons that ask the same questions under two sets of numbers
 * and for tests. A running service never calls it: its minds are held to WORKERS_THRESHOLDS.
 */
export async function withWorkersThresholds<T>(values: SimilarityThresholds, fn: () => Promise<T>): Promise<T> {
  const restore = setWorkersThresholdsForTests(values);
  try {
    return await fn();
  } finally {
    restore();
  }
}

/**
 * The bars for the space a vector is in. The score a bar is held against is a
 * cosine in the space of the query vector that made it, and that vector
 * carries the model that made it (embedding-models.ts tagVector), so the bar
 * is taken from the vector in hand, never from a second read of the setting
 * that may since have moved (it is kept 60 s per process, and a flip, or a
 * blip, between the embed and the comparison would otherwise hold a score to
 * another space's bar). The 300m model gets WORKERS_THRESHOLDS and EmbeddingGemma 2 GEMMA2_THRESHOLDS; an
 * unknown model and no model at all (a words-only result, where there is no
 * cosine to hold to a bar) get the baseline.
 * Synchronous: it reads nothing.
 */
export function thresholdsForModel(model: string | undefined): SimilarityThresholds {
  if (model === WORKERS_EMBEDDING_MODEL) return workersInUse;
  if (model === GEMMA2_EMBEDDING_MODEL) return GEMMA2_THRESHOLDS;
  return BASELINE_THRESHOLDS;
}

/** The bars for the space `vector` was embedded in (tagVector). */
export function thresholdsForVector(vector: readonly number[]): SimilarityThresholds {
  return thresholdsForModel(vectorModel(vector));
}

/** The bars for the space `result`'s scores are in (a searchVectors / searchHybrid result; see tagResult). */
export function thresholdsForResult(result: object): SimilarityThresholds {
  return thresholdsForModel(resultModel(result));
}

type ThresholdEnv = DbEnv & Partial<Pick<Env, "MIND_TENANT_SLUG">>;

// One log line per mind, not per process: the server holds six minds, and one
// blip on one must not hide another's. Keyed by connection (else tenant slug).
const loggedReadFailure = new Set<string>();

/** Let the next failed provider read log again (tests). */
export function resetThresholdsLogForTests(): void {
  loggedReadFailure.clear();
}

/**
 * The bars for this mind's embedder, read from its setting: ONLY for a place
 * that has no vector yet and compares nothing yet (the daemon tick's dream-zone
 * snapshot, before any seed is embedded). Wherever a vector or a search result
 * is in hand, use thresholdsForVector / thresholdsForResult instead, so the
 * bar is in the space of the score. The bars of the provider's model (the
 * default, Workers, for an absent row).
 *
 * A failed provider read is the one case that differs from the seam. The embed
 * paths fail closed (shared/mind-settings.ts). Here nothing is sent anywhere
 * and nothing is compared (the same blip fails the embed, so no score exists
 * to hold to a bar), and a thrown error would take down a tick over a number.
 * So this never throws: it falls back to the default provider's bars (the
 * bars the mind would most likely be held to; the
 * baseline's are higher and would narrow the dream zone) and says so once per
 * mind, naming it.
 */
export async function thresholdsFor(env: ThresholdEnv): Promise<SimilarityThresholds> {
  try {
    return thresholdsForModel(embeddingModelOf(await readEmbeddingProviderName(env)));
  } catch (e) {
    const mind = env.MIND_TENANT_SLUG ?? "?";
    const key = env.POSTGRES?.connectionString ?? mind;
    if (!loggedReadFailure.has(key)) {
      loggedReadFailure.add(key);
      console.error(`[thresholds] ${mind}: embedding_provider not read, using the default provider's thresholds (logged once for this mind): ${e instanceof Error ? e.message : e}`);
    }
    return thresholdsForModel(embeddingModelOf(DEFAULT_EMBEDDING_PROVIDER));
  }
}
