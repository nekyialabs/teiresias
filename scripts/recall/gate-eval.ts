/**
 * Measure the cue gate (src/shared/cue-gate.ts) on a life's questions.
 *
 * For each question, the gate is given the fused candidates (search-run.ts runFused) and the question text as if it
 * were the user's message, and its lines are compared with the memories that answer the question.
 *
 *   precision (lines)   of the lines the gate let through, the share that answer the question.
 *   precision (top)     of the questions where it fired, the share whose first line answers it.
 *   silence rate        the share of all questions where it showed nothing.
 *   silence on empty    the share of no-answer questions where it showed nothing (should be all of them).
 *   missed              of the questions that have an answer in the top ten, long enough to be cued, the share where
 *                       it stayed silent anyway: the cost of caution.
 *   too short           the share silent by the four-word rule alone. A bare name is a search, not a message, and is
 *                       short by nature; this is the number to read that fact from.
 * Pure over its input, so it is tested on hand-made records.
 */

import { cueGate, corpusOf, type CueCandidate, type CueGateParams } from "../../src/shared/cue-gate";
import type { FusedCandidate } from "./search-run";
import type { LifeMemory, LifeQuery } from "./life";

/** The numbers among a gate's parameters, for a report's table (the switches and word sets are left out). */
export function numericParameters(p: object): Record<string, number> {
  return Object.fromEntries(Object.entries(p).filter((e): e is [string, number] => typeof e[1] === "number"));
}

export interface GateRecord {
  kind: string;
  reason: "cued" | "too-short" | "nothing-passed";
  /** Keys of the lines shown, in order. */
  lines: string[];
  relevant: readonly string[];
  /** Keys of the memories in the fused top ten. */
  top: readonly string[];
}

export function evaluateGate(
  queries: readonly LifeQuery[],
  fused: ReadonlyMap<string, readonly FusedCandidate[]>,
  memories: readonly LifeMemory[],
  overrides: Partial<CueGateParams> = {},
): GateRecord[] {
  const live = memories.filter((m) => !m.supersededBy && !m.expired);
  const corpus = corpusOf(live.map((m) => m.content));
  const textOf = new Map(memories.map((m) => [m.key, m.content]));
  return queries.map((q) => {
    const candidates: CueCandidate[] = (fused.get(q.id) ?? [])
      .filter((c): c is FusedCandidate & { key: string } => c.key !== null)
      .map((c) => ({ id: c.key, rank: c.rank, cosine: c.cosine, text: textOf.get(c.key) ?? "" }));
    const decision = cueGate(q.text, candidates, corpus, overrides);
    return {
      kind: q.kind, reason: decision.reason, lines: decision.lines.map((l) => l.id), relevant: q.relevant,
      top: candidates.map((c) => c.id),
    };
  });
}

export interface GateSummary {
  n: number;
  fired: number;
  silenceRate: number | null;
  tooShortRate: number | null;
  lines: number;
  linePrecision: number | null;
  topLinePrecision: number | null;
  /** Answerable questions where a line that answers was shown, over all answerable questions. */
  coverage: number | null;
  silenceOnEmpty: number | null;
  missed: number | null;
  avgLines: number | null;
}

const ratio = (num: number, den: number): number | null => (den ? num / den : null);

export function summarizeGate(records: readonly GateRecord[]): GateSummary {
  const fired = records.filter((r) => r.lines.length > 0);
  const lines = fired.reduce((n, r) => n + r.lines.length, 0);
  const rightLines = fired.reduce((n, r) => n + r.lines.filter((k) => r.relevant.includes(k)).length, 0);
  const answerable = records.filter((r) => r.relevant.length > 0);
  const empties = records.filter((r) => r.relevant.length === 0);
  const eligible = answerable.filter((r) => r.reason !== "too-short" && r.top.some((k) => r.relevant.includes(k)));
  return {
    n: records.length,
    fired: fired.length,
    silenceRate: ratio(records.length - fired.length, records.length),
    tooShortRate: ratio(records.filter((r) => r.reason === "too-short").length, records.length),
    lines,
    linePrecision: ratio(rightLines, lines),
    topLinePrecision: ratio(fired.filter((r) => r.relevant.includes(r.lines[0])).length, fired.length),
    coverage: ratio(answerable.filter((r) => r.lines.some((k) => r.relevant.includes(k))).length, answerable.length),
    silenceOnEmpty: ratio(empties.filter((r) => r.lines.length === 0).length, empties.length),
    missed: ratio(eligible.filter((r) => r.lines.length === 0).length, eligible.length),
    avgLines: ratio(lines, fired.length),
  };
}
