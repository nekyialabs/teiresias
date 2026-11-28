/**
 * Named parameter sets for the grid. A set changes only what it names; everything else is the shipped value.
 *
 * What each knob reaches, honestly (the doc has the same table):
 *   scoring   The composite's four weights (SEARCH_SCORING in shared/constants.ts), changed in place for the run of
 *             that set and put back after. This is the real mind_search with other weights.
 *   rrfK      The reciprocal-rank constant, and
 *   lanes     which retrieval lanes run, and
 *   floor     a floor on a candidate's own cosine (a word match with no cosine is kept):
 *             these three apply to the FUSED CANDIDATES stage, which the harness runs from the same parts
 *             searchHybrid is built from (queryVectors, vectorLexical, fuseRankings). They are not applied inside
 *             mind_search, because mind_search takes none of them as input (its k is a constant in the module, its
 *             lanes always both, its similarity bars per-model constants that are frozen). The baseline set calls
 *             searchHybrid itself. A set that changes none of the three also does, so the baseline row is the
 *             shipped function, not a re-implementation.
 *   gate      The cue gate's parameters (src/shared/cue-gate.ts), evaluated on the fused candidates of the same set.
 */

import type { CueGateParams } from "../../src/shared/cue-gate";

export interface Scoring { alpha: number; beta: number; gamma: number; delta: number }
export type Lanes = "both" | "vector" | "words";

export interface ParamSet {
  name: string;
  description: string;
  scoring?: Scoring;
  rrfK?: number;
  lanes?: Lanes;
  floor?: number;
  gate?: Partial<CueGateParams>;
}

/** The shipped composite weights (docs/ARCHITECTURE.md section 8). */
export const SHIPPED_SCORING: Scoring = { alpha: 0.5, beta: 0.2, gamma: 0.2, delta: 0.1 };
export const SHIPPED_RRF_K = 60;

export const DEFAULT_GRID: readonly ParamSet[] = [
  { name: "baseline", description: "As shipped." },
  { name: "floor-0.15", description: "Fused candidates below 0.15 cosine dropped.", floor: 0.15 },
  { name: "floor-0.30", description: "Fused candidates below 0.30 cosine dropped.", floor: 0.30 },
  { name: "rrf-k20", description: "Rank fusion with k = 20 (the top ranks weigh more).", rrfK: 20 },
  { name: "rrf-k200", description: "Rank fusion with k = 200 (the ranks weigh nearly alike).", rrfK: 200 },
  { name: "vector-only", description: "Ablation: the meaning lane alone.", lanes: "vector" },
  { name: "words-only", description: "Ablation: the word lane alone.", lanes: "words" },
  { name: "sim-heavy", description: "Composite: 0.7 cosine, 0.1 each for recency, importance, access.", scoring: { alpha: 0.7, beta: 0.1, gamma: 0.1, delta: 0.1 } },
  { name: "sim-only", description: "Composite: cosine alone.", scoring: { alpha: 1, beta: 0, gamma: 0, delta: 0 } },
  { name: "gate-loose", description: "Cue gate with bars 0.30 and 0.18.", gate: { cosineStrong: 0.30, cosineWeak: 0.18 } },
  { name: "gate-strict", description: "Cue gate with bars 0.55 and 0.35.", gate: { cosineStrong: 0.55, cosineWeak: 0.35 } },
  { name: "gate-short", description: "Cue gate that allows a message of two content words.", gate: { minContentWords: 2 } },
];

export function paramSetByName(name: string, grid: readonly ParamSet[] = DEFAULT_GRID): ParamSet {
  const found = grid.find((p) => p.name === name);
  if (!found) throw new Error(`No parameter set named "${name}" (have: ${grid.map((p) => p.name).join(", ")})`);
  return found;
}

/** A key for the parts of a set that decide the mind_search stage, so sets that differ only elsewhere share one run. */
export const searchKey = (p: ParamSet): string => JSON.stringify(p.scoring ?? SHIPPED_SCORING);
/** The same for the fused-candidates stage. */
export const fusedKey = (p: ParamSet): string => JSON.stringify([p.rrfK ?? SHIPPED_RRF_K, p.lanes ?? "both", p.floor ?? 0]);
