// The calibration script's maths (scripts/maintenance/lib/calibrate-embedder.ts) on fake vectors, and the one thing it must
// never do: print a memory's words. No network, no database server: the reads are a stub.

import assert from "node:assert/strict";
import test from "node:test";

import {
  GAP_KEYS, HOW_300M_WAS_SET, analyse, barsToCalibrate, calibrate, dot, fitLine, formatReport, overlapCount, percentileOf, propose,
  quantileOfSorted, quantilesOf, sampleIndices, seededRandom, shareMatch, topIndices,
} from "../scripts/maintenance/lib/calibrate-embedder";
import { CUE_FLOOR, CUE_GATE_HOUSE } from "../src/shared/cue-defaults";
import { EMBEDDING_DIMENSIONS, GEMMA2_EMBEDDING_MODEL, WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import { WORKERS_THRESHOLDS } from "../src/shared/thresholds";
import type { Env } from "../src/types";

const near = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} is not ${b}`);

test("quantiles: linear between ranks, over sorted values", () => {
  const s = [1, 2, 3, 4, 5];
  near(quantileOfSorted(s, 0), 1);
  near(quantileOfSorted(s, 0.5), 3);
  near(quantileOfSorted(s, 0.25), 2);
  near(quantileOfSorted(s, 0.9), 4.6);
  near(quantileOfSorted(s, 1), 5);
  assert.ok(Number.isNaN(quantileOfSorted([], 0.5)));
  const q = quantilesOf([5, 1, 4, 2, 3]);
  assert.deepEqual([q.p10, q.p25, q.p50, q.p75, q.p90].map((x) => Math.round(x * 100) / 100), [1.4, 2, 3, 4, 4.6]);
});

test("the least-squares fit recovers a line exactly, and says so when it cannot", () => {
  const xs = [0.1, 0.2, 0.3, 0.4, 0.5];
  const fit = fitLine(xs, xs.map((x) => 2.09 * x - 1.01));
  near(fit.a, 2.09); near(fit.b, -1.01); near(fit.r2, 1); assert.equal(fit.n, 5);
  const noisy = fitLine(xs, [0.1, 0.5, 0.2, 0.6, 0.3]);
  assert.ok(noisy.r2 < 1 && noisy.r2 >= 0);
  assert.ok(Number.isNaN(fitLine([1], [1]).a));
  assert.ok(Number.isNaN(fitLine([2, 2, 2], [1, 2, 3]).a), "no spread in x: no slope");
});

test("top indices, the left-out row, and the overlap of two top lists", () => {
  const scores = [0.1, 0.9, 0.5, 0.9, 0.7];
  assert.deepEqual(topIndices(scores, 3), [1, 3, 4], "ties: the lower index first");
  assert.deepEqual(topIndices(scores, 3, 1), [3, 4, 2], "a skipped row is not there");
  assert.equal(overlapCount([1, 2, 3, 4, 5], [5, 4, 9, 8, 7]), 2);
  assert.equal(overlapCount([], [1]), 0);
});

test("share-matching: the gemma-2 top hit at the same percentile of top hits as the 300m bar", () => {
  const hits300 = [0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0, 0.1].map((x) => x * 0.8);   // 0.08 .. 0.8
  const hits2 = hits300.map((x) => x + 0.1);                                                  // the same shape, shifted up 0.1
  const bar = 0.4;                                                                            // the middle of the 300m hits
  const m = shareMatch(bar, hits300, hits2);
  near(m.percentile, percentileOf(hits300, bar));
  near(m.value, bar + 0.1, 0.05);
  assert.equal(m.clipped, false);
  // A bar above every top hit: the top of the gemma-2 range, and said so.
  const high = shareMatch(5, hits300, hits2);
  near(high.value, Math.max(...hits2)); assert.equal(high.clipped, true);
  const low = shareMatch(-5, hits300, hits2);
  near(low.value, Math.min(...hits2)); assert.equal(low.clipped, true);
  // Ties count half.
  near(percentileOf([1, 2, 2, 3], 2), 0.5);
});

test("the seeded sample is the same for the same seed, distinct, and in range", () => {
  const a = sampleIndices(1000, 200, seededRandom(7));
  const b = sampleIndices(1000, 200, seededRandom(7));
  const c = sampleIndices(1000, 200, seededRandom(8));
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
  assert.equal(new Set(a).size, 200);
  assert.ok(a.every((i) => i >= 0 && i < 1000));
  assert.equal(sampleIndices(5, 200, seededRandom(1)).length, 5, "a small mind gives what it has");
});

// A little world: documents on a handful of axes. In the 300m space the axes are as they are; in gemma-2 every score is
// 2 x the 300m score - 1 on the shared axis (so the fit is known), and the top lists agree.
const unitOf = (axis: number, tilt = 0): Float64Array => {
  const v = new Float64Array(EMBEDDING_DIMENSIONS);
  v[axis] = Math.cos(tilt);
  v[(axis + 1) % EMBEDDING_DIMENSIONS] = Math.sin(tilt);
  return v;
};

test("analysis on fake vectors: the quantiles, the fit, the overlap and the same-entity pairs come out as made", () => {
  const docs300: Float64Array[] = [], docs2: Float64Array[] = [], entities: Array<string | null> = [];
  // 30 documents, three per axis over ten axes, each tilted a little differently; the second space is the same vectors.
  for (let i = 0; i < 30; i++) { const v = unitOf(Math.floor(i / 3) * 2, (i % 3) * 0.2); docs300.push(v); docs2.push(v); entities.push(i < 6 ? "Tova" : null); }
  const queries = [0, 4, 9, 13, 20, 27].map((own) => ({ q300: unitOf(Math.floor(own / 3) * 2, 0.05), q2: unitOf(Math.floor(own / 3) * 2, 0.05), own }));
  const r = analyse({ docs300, docs2, queries, entities, random: seededRandom(1) });
  assert.equal(r.documents, 30); assert.equal(r.queries, 6);
  // Identical spaces: the fit is the identity, every top-5 agrees, and the quantiles of the two spaces are equal.
  near(r.fitPairs.a, 1, 1e-9); near(r.fitPairs.b, 0, 1e-9); near(r.fitPairs.r2, 1, 1e-9);
  assert.deepEqual({ ...r.overlap }, { mean: 5, all5: 1, atLeast3: 1, none: 0 });
  assert.deepEqual(r.space300, r.space2);
  assert.equal(r.entityPairs.pairs, 15, "six memories of Tova: 15 pairs");
  assert.deepEqual(r.entityPairs.space300, r.entityPairs.space2);
  assert.equal(r.topHits300.length, 6);
  // A query's own row is left out: with it kept, the top hit is the near-perfect match of its own row.
  const kept = analyse({ docs300, docs2, queries, entities, keepSelf: true, random: seededRandom(1) });
  assert.ok(kept.space300.top1.p50 >= r.space300.top1.p50);
});

test("a second space on a line: the fit finds the slope and the intercept, and the proposals follow them", () => {
  // gemma2 score = 2 x 300m score - 1 is not reachable by unit vectors in general, so scale instead: docs2 = docs300 for the
  // direction, and the fit is checked directly on lines in fitLine above. Here the proposals' arithmetic is held.
  const report = {
    documents: 100, queries: 10, space300: { top1: quantilesOf([0.5]), top10: quantilesOf([0.5]) }, space2: { top1: quantilesOf([0.5]), top10: quantilesOf([0.5]) },
    fitPairs: { a: 2, b: -0.5, n: 100, r2: 0.9 }, overlap: { mean: 3, all5: 0.1, atLeast3: 0.6, none: 0.1 },
    entityPairs: { pairs: 10, space300: quantilesOf([0.5]), space2: quantilesOf([0.5]), fit: { a: 1, b: 0, n: 10, r2: 1 } },
    topHits300: [0.3, 0.4, 0.5, 0.6, 0.7], topHits2: [0.1, 0.2, 0.3, 0.4, 0.5],
  };
  const rows = propose(report, [{ key: "vectorScoreCore", value: 0.5 }, { key: "archivedDemotion", value: 0.3 }]);
  near(rows[0].byFit, 2 * 0.5 - 0.5);                 // a bar: a x v + b
  near(rows[0].shareMatched!.value, 0.3);             // the middle of 300m's top hits is the middle of gemma-2's
  near(rows[1].byFit, 2 * 0.3);                       // a gap: a x v, the intercept drops out
  assert.equal(rows[1].shareMatched, null, "a gap is not a score: nothing to share-match");
});

test("every key of the 300m bars and the cue's three has a proposal and a note on how the 300m value was set", () => {
  const bars = barsToCalibrate();
  assert.deepEqual(bars.slice(0, Object.keys(WORKERS_THRESHOLDS).length).map((b) => b.key), Object.keys(WORKERS_THRESHOLDS));
  assert.deepEqual(bars.slice(-3), [
    { key: "cueCosineStrong", value: CUE_GATE_HOUSE.cosineStrong }, { key: "cueCosineWeak", value: CUE_GATE_HOUSE.cosineWeak }, { key: "cueFloor", value: CUE_FLOOR },
  ]);
  for (const { key } of bars) assert.ok(key in HOW_300M_WAS_SET, `${key} has no note`);
  for (const key of GAP_KEYS) assert.ok(key in WORKERS_THRESHOLDS, `${key} is a gap of the 300m set`);
});

// --- the program, end to end on a stub, and what it prints ---

const SENTINEL = "ZEPPELINWORD-the-secret-of-the-rowan";
const axisOfText = (text: string): number => Array.from(text).reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 40, 0);

test("the program prints numbers only: no row text, no query text, no vector; and it writes nothing", async () => {
  // 60 observation rows of the 300m model, each with its text hiding the sentinel, and their stored vectors.
  const rows = Array.from({ length: 60 }, (_, i) => {
    const vector = unitOf(axisOfText(`${SENTINEL} row ${i}`) % 40, 0.1 * (i % 5));
    return {
      id: `obs-1-${String(i).padStart(3, "0")}`, source_type: "observation", source_id: i, content: `${SENTINEL} row ${i}`,
      metadata: { entity: i < 20 ? "Tova" : "Ray", content: `${SENTINEL} row ${i}` }, vector: `[${Array.from(vector).join(",")}]`,
    };
  });
  const statements: string[] = [];
  const db = {
    query: async (sql: string, params: unknown[] = []) => {
      statements.push(sql);
      if (!/^\s*SELECT/i.test(sql)) throw new Error(`a write was attempted: ${sql.slice(0, 40)}`);
      const after = String(params[1]);
      return { rows: rows.filter((r) => r.id > after).slice(0, Number(params[2])) };
    },
  };
  const asked: Array<{ model: string; task: string; n: number }> = [];
  const embed = async (model: string, texts: string[], task: "document" | "query") => {
    asked.push({ model, task, n: texts.length });
    // The new model: the same direction as the old, slightly rotated. Every text is one of the sentinel rows.
    return texts.map((t) => { const v = unitOf(axisOfText(t.length > 0 ? t.replace(/^[^:]*: /, "") : t) % 40, model === GEMMA2_EMBEDDING_MODEL ? 0.15 : 0.05); return Array.from(v); });
  };
  const logged: string[] = [];
  const { report, proposals } = await calibrate({} as Env, db, { embed, progress: (l) => logged.push(l) }, { seed: 3, queries: 20, batch: 25 });
  const printed = formatReport(report, proposals).join("\n");

  for (const text of [printed, logged.join("\n")]) {
    assert.doesNotMatch(text, new RegExp(SENTINEL), "no row text");
    assert.doesNotMatch(text, /ZEPPELIN|rowan|Tova|Ray/i, "no words of a memory, and no entity's name");
    assert.doesNotMatch(text, /\[-?\d\.\d+,-?\d/, "no vector");
  }
  assert.match(printed, /documents 60\s+queries 20/);
  assert.match(printed, /\(a\)[\s\S]*\(b\)[\s\S]*\(c\)[\s\S]*\(d\)/);
  for (const { key } of barsToCalibrate()) assert.match(printed, new RegExp(`\\b${key}\\b`), `${key} is proposed`);
  assert.ok(statements.every((s) => /^\s*SELECT/i.test(s)), "reads only");
  // The calls: documents as documents with gemma-2, queries as queries with both.
  assert.ok(asked.some((a) => a.model === GEMMA2_EMBEDDING_MODEL && a.task === "document"));
  assert.deepEqual(asked.filter((a) => a.task === "query").map((a) => [a.model, a.n]), [[WORKERS_EMBEDDING_MODEL, 20], [GEMMA2_EMBEDDING_MODEL, 20]]);
  assert.ok(!asked.some((a) => a.model === WORKERS_EMBEDDING_MODEL && a.task === "document"), "the old model's documents are its stored vectors: not asked for");
  assert.equal(dot(new Float64Array([1, 2]), new Float64Array([3, 4])), 11);
});

test("too few rows is said, not calibrated", async () => {
  const db = { query: async () => ({ rows: [] }) };
  await assert.rejects(calibrate({} as Env, db, { embed: async () => [] }, { seed: 1 }), /too few to calibrate on/);
});
