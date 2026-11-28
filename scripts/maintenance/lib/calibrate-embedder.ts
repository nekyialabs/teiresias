/**
 * Calibrating the bars of a new embedder against the old one on one mind's own memories (the library behind
 * scripts/maintenance/calibrate-embedder.ts). READ-ONLY: it reads rows and the old model's stored vectors, asks the new
 * model for vectors in memory, and writes nothing to the database. It prints NUMBERS ONLY: no row text, no query text and
 * no vector is printed, logged or kept past the run.
 *
 * The method (brief of 15 Nov 2026, item 4):
 *   - every embedded row of the 300m model is a document; its text is rebuilt as reembed-mind does (src/shared/rebuild-text.ts)
 *     and embedded with gemma-2 as a document, in memory;
 *   - 200 rows are picked at random (--seed); the first 160 characters of each rebuilt text are a query, embedded with BOTH
 *     models as a query;
 *   - every query is scored against every document in both spaces (its own row is left out, which would be a perfect match
 *     in both and tell nothing; --keep-self puts it back), and the numbers below are taken from those scores.
 */

import type { Env } from "../../../src/types";
import { CUE_FLOOR, CUE_GATE_HOUSE } from "../../../src/shared/cue-defaults";
import { GEMMA2_EMBEDDING_MODEL, WORKERS_EMBEDDING_MODEL } from "../../../src/shared/embedding-models";
import { loadExtras, rebuildText, type Db, type ShadowRow } from "../../../src/shared/rebuild-text";
import { WORKERS_THRESHOLDS } from "../../../src/shared/thresholds";

// --- the maths (pure; held by tests/calibrate-embedder.test.ts on fake vectors) ---

export const QUANTILE_POINTS = [0.1, 0.25, 0.5, 0.75, 0.9] as const;
export const QUERIES = 200;
export const QUERY_CHARS = 160;
/** A fit is taken over the pairs in either space's top this many. */
export const FIT_TOP = 50;
export const OVERLAP_TOP = 5;

export interface Quantiles { p10: number; p25: number; p50: number; p75: number; p90: number }

/** The q-quantile of values sorted ascending, by linear interpolation between ranks (NaN for no values). */
export function quantileOfSorted(sorted: readonly number[], q: number): number {
  if (!sorted.length) return Number.NaN;
  const at = Math.min(1, Math.max(0, q)) * (sorted.length - 1);
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
}

export const sortedCopy = (values: readonly number[]): number[] => [...values].sort((a, b) => a - b);

export function quantilesOf(values: readonly number[]): Quantiles {
  const s = sortedCopy(values);
  return { p10: quantileOfSorted(s, 0.1), p25: quantileOfSorted(s, 0.25), p50: quantileOfSorted(s, 0.5), p75: quantileOfSorted(s, 0.75), p90: quantileOfSorted(s, 0.9) };
}

export interface Fit { a: number; b: number; n: number; r2: number }

/** y = a x + b by least squares. A fit of fewer than two distinct x is NaN, said as such. */
export function fitLine(xs: readonly number[], ys: readonly number[]): Fit {
  const n = Math.min(xs.length, ys.length);
  if (n < 2) return { a: Number.NaN, b: Number.NaN, n, r2: Number.NaN };
  let sx = 0, sy = 0;
  for (let i = 0; i < n; i++) { sx += xs[i]; sy += ys[i]; }
  const mx = sx / n, my = sy / n;
  let sxx = 0, sxy = 0, syy = 0;
  for (let i = 0; i < n; i++) { const dx = xs[i] - mx, dy = ys[i] - my; sxx += dx * dx; sxy += dx * dy; syy += dy * dy; }
  if (sxx === 0) return { a: Number.NaN, b: Number.NaN, n, r2: Number.NaN };
  const a = sxy / sxx;
  return { a, b: my - a * mx, n, r2: syy === 0 ? 1 : (sxy * sxy) / (sxx * syy) };
}

export function dot(x: ArrayLike<number>, y: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < x.length; i++) s += x[i] * y[i];
  return s;
}

/** The indices of the `k` highest scores, best first (ties: the lower index first). `skip` is left out. */
export function topIndices(scores: ArrayLike<number>, k: number, skip = -1): number[] {
  const all: number[] = [];
  for (let i = 0; i < scores.length; i++) if (i !== skip) all.push(i);
  all.sort((i, j) => scores[j] - scores[i] || i - j);
  return all.slice(0, k);
}

/** How many of two lists' members are in both. */
export function overlapCount(a: readonly number[], b: readonly number[]): number {
  const set = new Set(a);
  return b.filter((x) => set.has(x)).length;
}

/** The share of `sorted` strictly below `v`, with a tie counting half: where `v` sits among them, 0 to 1. */
export function percentileOf(sorted: readonly number[], v: number): number {
  if (!sorted.length) return Number.NaN;
  let below = 0, equal = 0;
  for (const x of sorted) { if (x < v) below++; else if (x === v) equal++; }
  return (below + equal / 2) / sorted.length;
}

export interface ShareMatch { value: number; /** where the 300m bar sits among the 300m top hits, 0 to 1 */ percentile: number; /** the bar is outside the top hits' range, so the value is the nearest end of the gemma-2 range */ clipped: boolean }

/** The gemma-2 top-hit score at the same percentile of its top hits as `bar` is of the 300m top hits. */
export function shareMatch(bar: number, topHits300: readonly number[], topHits2: readonly number[]): ShareMatch {
  const a = sortedCopy(topHits300), b = sortedCopy(topHits2);
  const percentile = percentileOf(a, bar);
  const clipped = bar < a[0] || bar > a[a.length - 1];
  return { value: quantileOfSorted(b, percentile), percentile, clipped };
}

/** A deterministic generator (mulberry32) from a whole-number seed: 0 up to but not including 1. */
export function seededRandom(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/** `count` distinct indices of 0..n-1 chosen with `random` (fewer if n is smaller), in the order chosen. */
export function sampleIndices(n: number, count: number, random: () => number): number[] {
  const pool = Array.from({ length: n }, (_, i) => i);
  const take = Math.min(count, n);
  for (let i = 0; i < take; i++) {
    const j = i + Math.floor(random() * (n - i));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, take);
}

// --- the analysis ---

export interface AnalysisInput {
  /** 300m document vectors (the stored ones) and gemma-2 document vectors, one per row, in the same order. */
  docs300: ReadonlyArray<ArrayLike<number>>;
  docs2: ReadonlyArray<ArrayLike<number>>;
  /** For each query, the vectors in each space and the index of its own row among the documents. */
  queries: ReadonlyArray<{ q300: ArrayLike<number>; q2: ArrayLike<number>; own: number }>;
  /** The entity each document belongs to when it is an observation (the same entity's observations are paired), else null. */
  entities: ReadonlyArray<string | null>;
  keepSelf?: boolean;
  /** Most doc-doc pairs taken (a mind with a large entity has far too many to take all). */
  maxPairs?: number;
  random: () => number;
}

export interface SpaceNumbers { top1: Quantiles; top10: Quantiles }
export interface Report {
  documents: number;
  queries: number;
  space300: SpaceNumbers;
  space2: SpaceNumbers;
  /** gemma2 = a x 300m + b over the (query, doc) pairs in either space's top 50. */
  fitPairs: Fit;
  overlap: { mean: number; all5: number; atLeast3: number; none: number };
  entityPairs: { pairs: number; space300: Quantiles; space2: Quantiles; fit: Fit };
  /** The top-1 scores themselves, kept in memory for the proposals (numbers only; never printed whole). */
  topHits300: number[];
  topHits2: number[];
}

export function analyse(input: AnalysisInput): Report {
  const { docs300, docs2, queries } = input;
  const n = docs300.length;
  const topHits300: number[] = [], topHits2: number[] = [], top10of300: number[] = [], top10of2: number[] = [];
  const fitX: number[] = [], fitY: number[] = [];
  const overlaps: number[] = [];
  for (const q of queries) {
    const s300 = new Float64Array(n), s2 = new Float64Array(n);
    for (let d = 0; d < n; d++) { s300[d] = dot(q.q300, docs300[d]); s2[d] = dot(q.q2, docs2[d]); }
    const skip = input.keepSelf ? -1 : q.own;
    const t300 = topIndices(s300, FIT_TOP, skip), t2 = topIndices(s2, FIT_TOP, skip);
    if (t300.length) topHits300.push(s300[t300[0]]);
    if (t2.length) topHits2.push(s2[t2[0]]);
    for (const i of t300.slice(0, 10)) top10of300.push(s300[i]);
    for (const i of t2.slice(0, 10)) top10of2.push(s2[i]);
    for (const d of new Set([...t300, ...t2])) { fitX.push(s300[d]); fitY.push(s2[d]); }
    overlaps.push(overlapCount(t300.slice(0, OVERLAP_TOP), t2.slice(0, OVERLAP_TOP)));
  }
  const share = (test: (k: number) => boolean) => (overlaps.length ? overlaps.filter(test).length / overlaps.length : Number.NaN);

  // The same entity's observations, paired: how close two memories of one subject are in each space.
  const byEntity = new Map<string, number[]>();
  input.entities.forEach((e, i) => { if (e !== null) byEntity.set(e, [...(byEntity.get(e) ?? []), i]); });
  const pairs: Array<[number, number]> = [];
  for (const members of byEntity.values()) for (let i = 0; i < members.length; i++) for (let j = i + 1; j < members.length; j++) pairs.push([members[i], members[j]]);
  const maxPairs = input.maxPairs ?? 20_000;
  const chosen = pairs.length > maxPairs ? sampleIndices(pairs.length, maxPairs, input.random).map((i) => pairs[i]) : pairs;
  const p300 = chosen.map(([i, j]) => dot(docs300[i], docs300[j]));
  const p2 = chosen.map(([i, j]) => dot(docs2[i], docs2[j]));

  return {
    documents: n,
    queries: queries.length,
    space300: { top1: quantilesOf(topHits300), top10: quantilesOf(top10of300) },
    space2: { top1: quantilesOf(topHits2), top10: quantilesOf(top10of2) },
    fitPairs: fitLine(fitX, fitY),
    overlap: { mean: overlaps.length ? overlaps.reduce((a, b) => a + b, 0) / overlaps.length : Number.NaN, all5: share((k) => k === OVERLAP_TOP), atLeast3: share((k) => k >= 3), none: share((k) => k === 0) },
    entityPairs: { pairs: chosen.length, space300: quantilesOf(p300), space2: quantilesOf(p2), fit: fitLine(p300, p2) },
    topHits300,
    topHits2,
  };
}

// --- the proposals ---

type Way = "share-matched" | "fit" | "measured" | "measured on pairs" | "chosen" | "no basis noted" | "a gap (the 300m value times the fit's slope)";

/** How each 300m bar's own comment (src/shared/thresholds.ts, src/shared/cue-defaults.ts) says it was set. */
export const HOW_300M_WAS_SET: Readonly<Record<string, Way>> = Object.freeze({
  vectorScoreCore: "share-matched",
  vectorScoreEdge: "share-matched",
  contradictionSimilarity: "measured on pairs",
  autoSupersede: "measured on pairs",
  redolenceEmotional: "measured",
  redolence: "measured",
  dreamZoneMin: "fit",
  dreamZoneMax: "fit",
  dreamZoneDistressedMin: "no basis noted",
  dreamZoneDistressedMax: "no basis noted",
  threadSearchFloor: "share-matched",
  spineSearchFloor: "measured",
  carriedMinScore: "share-matched",
  entitySearchBar: "share-matched",
  threadDedupe: "measured on pairs",
  commitmentDuplicate: "measured on pairs",
  probeCosine: "no basis noted",
  linkNeighbour: "fit",
  linkContinues: "fit",
  linkRestates: "fit",
  lessonCue: "fit",
  threadDedupeSameSource: "fit",
  archivedDemotion: "a gap (the 300m value times the fit's slope)",
  recordFirstDemotion: "a gap (the 300m value times the fit's slope)",
  entityNamedBoost: "a gap (the 300m value times the fit's slope)",
  searchMoodBoost: "a gap (the 300m value times the fit's slope)",
  closestArchivedGap: "a gap (the 300m value times the fit's slope)",
  redolenceShiftDistressed: "a gap (the 300m value times the fit's slope)",
  redolenceShiftAroused: "a gap (the 300m value times the fit's slope)",
  cueCosineStrong: "chosen",
  cueCosineWeak: "chosen",
  cueFloor: "chosen",
});

/** The keys that are DIFFERENCES between two scores (a gap), so a fit's intercept drops out of them. */
export const GAP_KEYS: ReadonlySet<string> = new Set([
  "archivedDemotion", "recordFirstDemotion", "entityNamedBoost", "searchMoodBoost", "closestArchivedGap", "redolenceShiftDistressed", "redolenceShiftAroused",
]);

/** Every bar a gemma-2 value is proposed for: all of WORKERS_THRESHOLDS, and the cue's three. */
export function barsToCalibrate(): Array<{ key: string; value: number }> {
  return [
    ...Object.entries(WORKERS_THRESHOLDS).map(([key, value]) => ({ key, value })),
    { key: "cueCosineStrong", value: CUE_GATE_HOUSE.cosineStrong },
    { key: "cueCosineWeak", value: CUE_GATE_HOUSE.cosineWeak },
    { key: "cueFloor", value: CUE_FLOOR },
  ];
}

export interface Proposal {
  key: string;
  bar300: number;
  way300: Way;
  /** By share-matching; null for a gap, which is not a score. */
  shareMatched: ShareMatch | null;
  /** By the fit: a x v + b for a bar, a x v for a gap. */
  byFit: number;
}

export function propose(report: Report, bars: ReadonlyArray<{ key: string; value: number }> = barsToCalibrate()): Proposal[] {
  return bars.map(({ key, value }) => {
    const gap = GAP_KEYS.has(key);
    return {
      key,
      bar300: value,
      way300: HOW_300M_WAS_SET[key] ?? "no basis noted",
      shareMatched: gap ? null : shareMatch(value, report.topHits300, report.topHits2),
      byFit: gap ? report.fitPairs.a * value : report.fitPairs.a * value + report.fitPairs.b,
    };
  });
}

// --- the report, as lines (numbers and fixed words only) ---

const num = (x: number, places = 3): string => (Number.isFinite(x) ? x.toFixed(places) : "n/a");
const q5 = (q: Quantiles): string => `p10 ${num(q.p10)}  p25 ${num(q.p25)}  p50 ${num(q.p50)}  p75 ${num(q.p75)}  p90 ${num(q.p90)}`;
const fitLine5 = (f: Fit): string => `gemma2 = ${num(f.a)} x 300m + ${num(f.b)}   (n ${f.n}, r2 ${num(f.r2)})`;
const pct = (x: number): string => (Number.isFinite(x) ? `${(x * 100).toFixed(1)}%` : "n/a");

export function formatReport(report: Report, proposals: readonly Proposal[]): string[] {
  const lines: string[] = [];
  lines.push(`documents ${report.documents}   queries ${report.queries}`);
  lines.push("", "(a) scores, per space (a query's own row left out unless --keep-self)");
  lines.push(`  300m    top-1   ${q5(report.space300.top1)}`);
  lines.push(`  300m    top-10  ${q5(report.space300.top10)}`);
  lines.push(`  gemma2  top-1   ${q5(report.space2.top1)}`);
  lines.push(`  gemma2  top-10  ${q5(report.space2.top10)}`);
  lines.push("", "(b) fit over the pairs in either space's top 50", `  ${fitLine5(report.fitPairs)}`);
  lines.push("", `(c) top-5 overlap between the spaces, per query: mean ${num(report.overlap.mean, 2)} of 5`);
  lines.push(`  5 of 5: ${pct(report.overlap.all5)}   at least 3 of 5: ${pct(report.overlap.atLeast3)}   0 of 5: ${pct(report.overlap.none)}`);
  lines.push("", `(d) observations of the same entity, doc to doc (${report.entityPairs.pairs} pairs)`);
  lines.push(`  300m    ${q5(report.entityPairs.space300)}`);
  lines.push(`  gemma2  ${q5(report.entityPairs.space2)}`);
  lines.push(`  ${fitLine5(report.entityPairs.fit)}`);
  lines.push("", "proposed gemma-2 values (nothing is changed by this program; choose, then set them in src/shared/thresholds.ts and cue-defaults.ts)");
  lines.push(`  ${"key".padEnd(26)}${"300m".padStart(8)}  ${"share-matched".padStart(14)}  ${"by the fit".padStart(10)}  how the 300m comment says it was set`);
  for (const p of proposals) {
    const matched = p.shareMatched === null ? "n/a (a gap)" : `${num(p.shareMatched.value)}${p.shareMatched.clipped ? "*" : ""}`;
    lines.push(`  ${p.key.padEnd(26)}${num(p.bar300).padStart(8)}  ${matched.padStart(14)}  ${num(p.byFit).padStart(10)}  ${p.way300}`);
  }
  lines.push("  * the 300m bar lies outside the range of its top hits, so the share-matched value is the nearest end of gemma-2's range");
  return lines;
}

// --- reading the mind (read-only) ---

export interface CalibrationDeps {
  /** One vector per text, in order, from the model named. These go through the providers (the breaker and the budgets hold). */
  embed: (model: typeof WORKERS_EMBEDDING_MODEL | typeof GEMMA2_EMBEDDING_MODEL, texts: string[], task: "document" | "query") => Promise<number[][]>;
  /** Progress, as counts only. */
  progress?: (line: string) => void;
}

export interface CalibrationOptions {
  seed: number;
  queries?: number;
  keepSelf?: boolean;
  /** Rows read and embedded to a step. */
  batch?: number;
}

interface MindRow extends ShadowRow { entity: string | null }

const parseVector = (text: string): Float64Array => Float64Array.from(JSON.parse(text) as number[]);

/** Read, embed in memory and analyse. Writes nothing. Returns the report and the proposals. */
export async function calibrate(env: Env, db: Db, deps: CalibrationDeps, options: CalibrationOptions): Promise<{ report: Report; proposals: Proposal[] }> {
  const batch = Math.max(1, options.batch ?? 200);
  const say = deps.progress ?? (() => undefined);
  const docs300: Float64Array[] = [];
  const docs2: Float64Array[] = [];
  const texts: string[] = [];
  const entities: Array<string | null> = [];

  let after = "";
  for (;;) {
    const rows: Array<ShadowRow & { vector: string }> = (await db.query(
      `SELECT id, source_type, source_id, content, metadata, embedding::text AS vector FROM embeddings
       WHERE embedding_model = $1 AND id > $2 ORDER BY id LIMIT $3`,
      [WORKERS_EMBEDDING_MODEL, after, batch])).rows;
    if (!rows.length) break;
    after = rows[rows.length - 1].id;
    const extras = await loadExtras(db, rows);
    const keep: Array<{ row: ShadowRow & { vector: string }; text: string }> = [];
    for (const row of rows) {
      const text = rebuildText(row, extras.get(row.id));
      if (text.trim()) keep.push({ row, text });
    }
    if (keep.length) {
      const vectors = await deps.embed(GEMMA2_EMBEDDING_MODEL, keep.map((k) => k.text), "document");
      if (vectors.length !== keep.length) throw new Error(`the embedder answered ${vectors.length} vectors for ${keep.length} texts`);
      keep.forEach((k, i) => {
        docs300.push(parseVector(k.row.vector));
        docs2.push(Float64Array.from(vectors[i]));
        texts.push(k.text);
        const meta = typeof k.row.metadata === "string" ? JSON.parse(k.row.metadata) : k.row.metadata ?? {};
        const entity = k.row.source_type === "observation" ? String((meta as Record<string, unknown>).entity ?? (meta as Record<string, unknown>).entity_name ?? "") : "";
        entities.push(entity ? entity : null);
      });
    }
    say(`read and embedded ${docs2.length} rows so far`);
  }
  if (docs2.length < 2) throw new Error(`this mind has ${docs2.length} embedded rows of the 300m model: too few to calibrate on`);

  const random = seededRandom(options.seed);
  const picked = sampleIndices(docs2.length, options.queries ?? QUERIES, random);
  const queryTexts = picked.map((i) => Array.from(texts[i]).slice(0, QUERY_CHARS).join(""));
  const q300 = await deps.embed(WORKERS_EMBEDDING_MODEL, queryTexts, "query");
  const q2 = await deps.embed(GEMMA2_EMBEDDING_MODEL, queryTexts, "query");
  say(`embedded ${picked.length} queries with both models`);

  const report = analyse({
    docs300, docs2,
    queries: picked.map((own, i) => ({ q300: q300[i], q2: q2[i], own })),
    entities, keepSelf: options.keepSelf, random,
  });
  return { report, proposals: propose(report) };
}
