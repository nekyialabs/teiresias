/**
 * The night links decider (sleep wave, docs/sleep/build-plan.md P2 step 3).
 *
 * Pure: no model, no clock, no database. The same features give the same
 * answer, so a pair weighed tonight and weighed on a copy next week reads
 * the same, and a better decider (Wave 2) can be compared with this one row
 * for row (the judgments table keeps the features beside the answer).
 *
 * The rules, in order (the first that holds decides):
 *   1. supersede relation (one memory supersedes the other)   contradicts 0.9
 *   2. cosine >= linkRestates and overlap >= 0.5               restates 0.6 + overlap / 4
 *   3. a resolve cue in the newer memory, cosine >= linkContinues and
 *      (same entity or overlap >= 0.15)                        resolves   0.7 + overlap / 5 (to 0.9)
 *   4. contradictionSignal (cosine >= contradictionSimilarity, set in
 *      linkFeatures), same entity, and exactly one side carrying a
 *      negation cue                                            contradicts 0.55
 *   5. cosine >= linkContinues and (same entity or overlap >= 0.2)
 *      and a gap from 1 hour to 60 days                        continues  0.55 + 0.3 x overlap
 *                                                              + 0.05 same entity + up to 0.2 for cosine above the bar (to 0.85)
 *   6. otherwise                                                unrelated  0
 *
 * v2 (item 15, 25 Oct 2026): the contradiction (4) is asked BEFORE the
 * continuation (5). The other way round, two close memories of one entity
 * where one says "not" could only ever be a continuation, since a pair that
 * close, that late and of one entity always passes the continues rule first.
 *
 * v3 (audit 5, finding 3, 27 Nov 2026): a resolve cue that is negated is no
 * cue. "Still not fixed", "never figured it out" and "nothing is resolved"
 * said the opposite of settled and were offered as resolves at 0.74 to 0.83.
 * A negation word up to three words before the cue now cancels it; such a
 * pair falls to the rules below (a contradiction, a continuation or nothing).
 *
 * v4 (round 2, links finding 1, 29 Nov 2026): the three words stop at a
 * sentence or clause end (. ! ? ; : , or a dash). v3 reached across them, so
 * "The heater wasn't working yesterday. Fixed it this morning." and "I
 * couldn't sleep, so I fixed the shelf." lost their fix, and the more
 * naturally a mind wrote a fix, the likelier it was missed. A word's own
 * hyphen ("half-fixed") is not a dash.
 *
 * A contradicts at 0.55 sits under LINK_OFFER_CONFIDENCE, so only a supersede
 * relation is ever offered as a disagreement; the 0.55 is kept as a judgment.
 * The offer bar and the caps live in night-links.ts, not here.
 *
 * The bars are per embedding model (shared/thresholds.ts), so the caller
 * passes the ones for the space the cosine is in.
 *
 * `why` is a short factual phrase with the numbers. It never quotes a
 * memory: a link outlives a memory the mind deletes (memory/links.ts), and
 * so does the proposal that carried it.
 */

import type { SimilarityThresholds } from "../shared/thresholds";
import {
  LINK_DECIDER_NUMBERS as numbers, LINK_REASON_SUPERSEDES, LINK_REASON_SAME_WORDS, LINK_REASON_SETTLED,
  LINK_REASON_NEGATED, LINK_REASON_LATER, LINK_REASON_WEAK,
} from "../voice/tend";

export type LinkDecisionKind = "continues" | "contradicts" | "restates" | "resolves" | "unrelated";

/** What the decider reads of a pair. The newer memory is the candidate, the older the neighbour. */
export interface LinkFeatures {
  cosine: number;
  sameEntity: boolean;
  /** Days from the neighbour being recorded to the candidate being recorded. */
  gapDays: number;
  /** One memory supersedes the other (observations.supersedes / superseded_by). */
  supersedeRelation: boolean;
  /** Jaccard of the non-stop content words of the two memories, 0 to 1. */
  overlap: number;
  /** The cosine is at or above the contradiction bar for the model (thresholds.contradictionSimilarity). */
  contradictionSignal: boolean;
  /** The newer memory says something was resolved, sorted out, figured out or fixed. */
  resolveCue: boolean;
  /** Exactly one of the two carries a negation cue. */
  negationMismatch: boolean;
}

export interface LinkDecision {
  kind: LinkDecisionKind;
  confidence: number;
  why: string;
}

/** The bars the decider reads, from the model's thresholds. */
export type LinkBars = Pick<SimilarityThresholds, "linkContinues" | "linkRestates">;

/** The version stamped on every judgment this decider writes (question_set_version). */
export const LINK_DECIDER_VERSION = "v4";

const HOUR_DAYS = 1 / 24;
const CONTINUES_MAX_GAP_DAYS = 60;

const round2 = (n: number): number => Math.round(n * 100) / 100;
const clamp01 = (n: number): number => Math.max(0, Math.min(1, n));

// ---------------------------------------------------------------------------
// Words: stop list, overlap, cues
// ---------------------------------------------------------------------------

// The stop list: words that say nothing about which memory.
const STOP = new Set(`
  about above after again against all also although always among and another any anyone anything are around
  because been before being below between both but can cannot could did does doing done down during each
  either else even ever every few for from further had has have having her here hers herself him himself his
  how however into its itself just last least less like made make many maybe might mine more most much must
  myself near need never next nor not now off often once one only onto other our ours ourselves out over own
  perhaps quite rather really said same say says shall she should since some something still such than that
  the their theirs them themselves then there these they thing things this those though through thus till
  today together too under until upon very was way well were what whatever when where whether which while
  who whom whose why will with within without would wrote yes yet yesterday you your yours yourself
  week weeks day days month months year years time times ago night morning tonight earlier later
  don didn doesn isn wasn weren aren won wouldn couldn shouldn haven hasn hadn cant dont didnt wont ive
  january february march april may june july august september october november december
  jan feb mar apr jun jul aug sep sept oct nov dec
  monday tuesday wednesday thursday friday saturday sunday
  two three four five six seven eight nine ten eleven twelve first second third
`.split(/\s+/).filter(Boolean));

const WORD = /[\p{L}\p{N}]+/gu;

/** The content words of a text: lower-cased, 3 letters or more, no number, no stop word. */
export function contentWords(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(WORD)) {
    const w = m[0].toLowerCase();
    if (w.length >= 3 && !/^\p{N}+$/u.test(w) && !STOP.has(w)) out.add(w);
  }
  return out;
}

/** Jaccard overlap of the content words of two texts: 0 when either has none. */
export function wordOverlap(a: string, b: string): number {
  const x = contentWords(a);
  const y = contentWords(b);
  if (!x.size || !y.size) return 0;
  let shared = 0;
  for (const w of x) if (y.has(w)) shared++;
  return shared / (x.size + y.size - shared);
}

// The resolve cues, the plan's four.
const RESOLVE_CUE = /\b(?:resolved|sorted(?: it)? out|figured(?: it)? out|fixed)\b/iu;
// Negation cues: the plan's four, and the contracted forms of "not".
const NEGATION_CUE = /\b(?:not|never|no longer|stopped)\b|n[’']t\b/iu;

// Between two words within one clause: anything but a letter, a digit, or a sentence or clause end (. ! ? ; : , or a
// dash). A hyphen inside a word ("half-fixed") joins, it does not end a clause (v4).
const SAME_CLAUSE_GAP = String.raw`(?:[^\p{L}\p{N}.!?;:,\u2013\u2014-]|(?<=[\p{L}\p{N}])-(?=[\p{L}\p{N}]))+`;
// A resolve cue with a negation up to three words before it, in the same clause: "not fixed", "never figured it out",
// "nothing is resolved", "hasn't been sorted out". Never "wasn't working yesterday. Fixed it" (v4).
const NEGATED_RESOLVE = new RegExp(
  String.raw`(?:\b(?:not|never|nothing|no longer|yet to)|n[’']t)(?:${SAME_CLAUSE_GAP}[\p{L}\p{N}’']+){0,3}?${SAME_CLAUSE_GAP}(?:resolved|sorted|figured|fixed)\b`,
  "iu",
);

/** The newer memory says something was settled, and does not say it was not, in the same clause (v3, v4). */
export const hasResolveCue = (text: string): boolean => RESOLVE_CUE.test(text) && !NEGATED_RESOLVE.test(text);
export const hasNegationCue = (text: string): boolean => NEGATION_CUE.test(text);

/**
 * The features of a pair from its two texts and what the database says of
 * them. `newer` is the candidate, `older` the neighbour.
 */
export function linkFeatures(input: {
  cosine: number;
  sameEntity: boolean;
  gapDays: number;
  supersedeRelation: boolean;
  newerText: string;
  olderText: string;
  bars: Pick<SimilarityThresholds, "contradictionSimilarity">;
}): LinkFeatures {
  return {
    cosine: input.cosine,
    sameEntity: input.sameEntity,
    gapDays: input.gapDays,
    supersedeRelation: input.supersedeRelation,
    overlap: wordOverlap(input.newerText, input.olderText),
    contradictionSignal: input.cosine >= input.bars.contradictionSimilarity,
    resolveCue: hasResolveCue(input.newerText),
    negationMismatch: hasNegationCue(input.newerText) !== hasNegationCue(input.olderText),
  };
}

/** The decision for a pair. Pure. */
export function decideLink(f: LinkFeatures, bars: LinkBars): LinkDecision {
  if (f.supersedeRelation) {
    return { kind: "contradicts", confidence: 0.9, why: LINK_REASON_SUPERSEDES(numbers(f)) };
  }
  if (f.cosine >= bars.linkRestates && f.overlap >= 0.5) {
    return { kind: "restates", confidence: round2(0.6 + f.overlap / 4), why: LINK_REASON_SAME_WORDS(numbers(f)) };
  }
  if (f.resolveCue && f.cosine >= bars.linkContinues && (f.sameEntity || f.overlap >= 0.15)) {
    return {
      kind: "resolves", confidence: round2(Math.min(0.9, 0.7 + f.overlap / 5)),
      why: LINK_REASON_SETTLED(numbers(f), f.sameEntity),
    };
  }
  if (f.contradictionSignal && f.sameEntity && f.negationMismatch) {
    return { kind: "contradicts", confidence: 0.55, why: LINK_REASON_NEGATED(numbers(f)) };
  }
  if (f.cosine >= bars.linkContinues && (f.sameEntity || f.overlap >= 0.2) && f.gapDays >= HOUR_DAYS && f.gapDays <= CONTINUES_MAX_GAP_DAYS) {
    const above = clamp01((f.cosine - bars.linkContinues) / Math.max(1e-6, 1 - bars.linkContinues));
    const confidence = Math.min(0.85, 0.55 + 0.3 * f.overlap + (f.sameEntity ? 0.05 : 0) + 0.2 * above);
    return { kind: "continues", confidence: round2(confidence), why: LINK_REASON_LATER(numbers(f), f.sameEntity, Math.round(f.gapDays * 10) / 10) };
  }
  return { kind: "unrelated", confidence: 0, why: LINK_REASON_WEAK(numbers(f)) };
}
