/**
 * The numbers, on plain lists, so they can be checked by hand (tests/recall-harness.test.ts does).
 *
 * A "ranked" list is the memory keys a search put in front of a reader, best first, with repeats removed.
 *
 *   recall@k          of the memories that answer the question, the share in the first k. A question with two answers
 *                     and one found at rank 1 has recall@1 of 0.5. Questions with no answer (the empty kind) are not
 *                     scored for recall; they have their own number, noise.
 *   MRR               1 / the rank of the first answer, 0 when none is in the list.
 *   exact-match       the first result is an answer (success at rank 1). It is the number for the questions that have
 *                     one right place to land: an exact phrase, a name, a moved thing.
 *   wrong-source      among the questions that name wrong memories (a stale version, a near-duplicate twin), the share
 *   crowd-out         where a wrong one is ranked above the first answer, or shown with no answer found at all.
 *   noise             among the questions with no answer, the share that returned any memory at all.
 */

export interface Outcome {
  id: string;
  kind: string;
  /** Memory keys shown, best first. */
  ranked: readonly string[];
  relevant: readonly string[];
  wrong: readonly string[];
  /** Milliseconds the search took. */
  ms: number;
}

export function recallAtK(ranked: readonly string[], relevant: readonly string[], k: number): number | null {
  if (!relevant.length) return null;
  const top = new Set(ranked.slice(0, k));
  return relevant.filter((r) => top.has(r)).length / relevant.length;
}

export function reciprocalRank(ranked: readonly string[], relevant: readonly string[]): number | null {
  if (!relevant.length) return null;
  const at = ranked.findIndex((k) => relevant.includes(k));
  return at < 0 ? 0 : 1 / (at + 1);
}

export function exactMatch(ranked: readonly string[], relevant: readonly string[]): boolean | null {
  if (!relevant.length) return null;
  return ranked.length > 0 && relevant.includes(ranked[0]);
}

/** True when a wrong memory is above the first answer (or shown while no answer is). Null when the question names no wrong memory. */
export function crowdedOut(ranked: readonly string[], relevant: readonly string[], wrong: readonly string[]): boolean | null {
  if (!wrong.length) return null;
  const firstWrong = ranked.findIndex((k) => wrong.includes(k));
  if (firstWrong < 0) return false;
  const firstRight = ranked.findIndex((k) => relevant.includes(k));
  return firstRight < 0 || firstWrong < firstRight;
}

/** Nearest-rank percentile of a list (p in 0..100); null for an empty list. */
export function percentile(values: readonly number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

const mean = (values: readonly number[]): number | null => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);

export interface Summary {
  /** Questions in the group. */
  n: number;
  /** Questions that have an answer (recall and MRR are over these). */
  answerable: number;
  recall1: number | null;
  recall3: number | null;
  recall10: number | null;
  mrr: number | null;
  exactMatch: number | null;
  /** Questions that name wrong memories, and the share of them crowded out. */
  crowdN: number;
  crowdOut: number | null;
  /** Questions with no answer, and the share that returned any memory. */
  emptyN: number;
  noise: number | null;
  p50ms: number | null;
  p95ms: number | null;
}

export function summarize(outcomes: readonly Outcome[]): Summary {
  const pick = <T>(f: (o: Outcome) => T | null): T[] => outcomes.map(f).filter((v): v is T => v !== null);
  const rate = (flags: boolean[]): number | null => (flags.length ? flags.filter(Boolean).length / flags.length : null);
  const empties = outcomes.filter((o) => !o.relevant.length);
  const crowd = pick((o) => crowdedOut(o.ranked, o.relevant, o.wrong));
  const times = outcomes.map((o) => o.ms);
  return {
    n: outcomes.length,
    answerable: outcomes.length - empties.length,
    recall1: mean(pick((o) => recallAtK(o.ranked, o.relevant, 1))),
    recall3: mean(pick((o) => recallAtK(o.ranked, o.relevant, 3))),
    recall10: mean(pick((o) => recallAtK(o.ranked, o.relevant, 10))),
    mrr: mean(pick((o) => reciprocalRank(o.ranked, o.relevant))),
    exactMatch: rate(pick((o) => exactMatch(o.ranked, o.relevant))),
    crowdN: crowd.length,
    crowdOut: rate(crowd),
    emptyN: empties.length,
    noise: rate(empties.map((o) => o.ranked.length > 0)),
    p50ms: percentile(times, 50),
    p95ms: percentile(times, 95),
  };
}

/** One Summary per kind, and one over everything, in the order given. */
export function summarizeByKind(outcomes: readonly Outcome[], kinds: readonly string[]): Record<string, Summary> {
  const out: Record<string, Summary> = {};
  for (const kind of kinds) {
    const group = outcomes.filter((o) => o.kind === kind);
    if (group.length) out[kind] = summarize(group);
  }
  out.all = summarize(outcomes);
  return out;
}
