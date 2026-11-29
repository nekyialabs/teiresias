// Per-embedder similarity thresholds (shared/thresholds.ts): a Workers mind has
// WORKERS_THRESHOLDS, a result with no calibrated model is held to the baseline
// (the named constants), and a failed provider read never throws a tool.

import assert from "node:assert/strict";
import { after, before, beforeEach, mock, test } from "node:test";

import { SEARCH_SCORING } from "../src/shared/constants";
import { deriveModulation, type CoreAffect } from "../src/daemon/affect";
import { GEMMA2_EMBEDDING_MODEL, WORKERS_EMBEDDING_MODEL, tagResult, tagVector } from "../src/shared/embedding-models";
import { setEmbeddingProvidersForTests } from "../src/shared/mind-helpers";
import { resetEmbeddingProviderCacheForTests } from "../src/shared/mind-settings";
import {
  BASELINE_THRESHOLDS, GEMMA2_THRESHOLDS, WORKERS_GAP_SLOPE, WORKERS_THRESHOLDS, resetThresholdsLogForTests, workersGap, thresholdsFor, thresholdsForModel, thresholdsForResult, thresholdsForVector,
  type SimilarityThresholds,
} from "../src/shared/thresholds";
import type { Env } from "../src/types";
import { startBareTestDb, startTestDb, type TestDb } from "./helpers/test-db";
import { OTHER_EMBEDDING_MODEL, OTHER_EMBEDDING_PROVIDER } from "./helpers/tag";
import { failingDb } from "./helpers/spy-db";

let t: TestDb;
before(async () => { t = await startTestDb(); });
after(async () => { await t.stop(); });
beforeEach(async () => {
  await t.db.exec(`DELETE FROM mind_settings WHERE key = 'embedding_provider'`);
  resetEmbeddingProviderCacheForTests();
  resetThresholdsLogForTests();
});

const setProvider = async (json: string) => {
  await t.db.query(
    `INSERT INTO mind_settings (key, value) VALUES ('embedding_provider', $1::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`, [json]);
  resetEmbeddingProviderCacheForTests();
};

test("BASELINE_THRESHOLDS: every number, as it stood before the bars moved into this file", () => {
  assert.deepEqual({ ...BASELINE_THRESHOLDS }, {
    vectorScoreCore: 0.75, vectorScoreEdge: 0.55, contradictionSimilarity: 0.8, autoSupersede: 0.85,
    redolenceEmotional: 0.55, redolence: 0.65, dreamZoneMin: 0.25, dreamZoneMax: 0.82,
    dreamZoneDistressedMin: 0.2, dreamZoneDistressedMax: 0.85, threadSearchFloor: 0.6, spineSearchFloor: 0.685,
    carriedMinScore: 0.6, entitySearchBar: 0.7, threadDedupe: 0.85, commitmentDuplicate: 0.85, probeCosine: 0.95,
    linkNeighbour: 0.65, linkContinues: 0.72, linkRestates: 0.88, lessonCue: 0.7, threadDedupeSameSource: 0.75,
    archivedDemotion: 0.15, recordFirstDemotion: 0.1, entityNamedBoost: 0.08, searchMoodBoost: 0.1, closestArchivedGap: 0.3,
    redolenceShiftDistressed: -0.04, redolenceShiftAroused: -0.03,
  });
});

test("WORKERS_THRESHOLDS: every number, as it stood before the bars moved into this file", () => {
  assert.deepEqual({ ...WORKERS_THRESHOLDS }, {
    vectorScoreCore: 0.57, vectorScoreEdge: 0.22, contradictionSimilarity: 0.62, autoSupersede: 0.85,
    redolenceEmotional: 0.44, redolence: 0.5, dreamZoneMin: 0.1, dreamZoneMax: 0.62,
    dreamZoneDistressedMin: 0.08, dreamZoneDistressedMax: 0.65, threadSearchFloor: 0.26, spineSearchFloor: 0.28,
    carriedMinScore: 0.26, entitySearchBar: 0.48, threadDedupe: 0.66, commitmentDuplicate: 0.66, probeCosine: 0.85,
    linkNeighbour: 0.35, linkContinues: 0.5, linkRestates: 0.8, lessonCue: 0.45, threadDedupeSameSource: 0.56,
    archivedDemotion: 0.314, recordFirstDemotion: 0.209, entityNamedBoost: 0.167, searchMoodBoost: 0.209, closestArchivedGap: 0.628,
    redolenceShiftDistressed: -0.084, redolenceShiftAroused: -0.063,
  });
});

/** The fields that are gaps (item 10), not bars: Workers scales them up, not down. */
const GAPS = ["archivedDemotion", "recordFirstDemotion", "entityNamedBoost", "searchMoodBoost", "closestArchivedGap", "redolenceShiftDistressed", "redolenceShiftAroused"] as const;

test("WORKERS_THRESHOLDS: its own object, every bar set, and none above the baseline's", () => {
  assert.notEqual(WORKERS_THRESHOLDS, BASELINE_THRESHOLDS);
  assert.deepEqual(Object.keys(WORKERS_THRESHOLDS).sort(), Object.keys(BASELINE_THRESHOLDS).sort());
  for (const [k, v] of Object.entries(WORKERS_THRESHOLDS)) {
    if ((GAPS as readonly string[]).includes(k)) continue;
    assert.ok(typeof v === "number" && v > 0 && v < 1, k);
    assert.ok(v <= BASELINE_THRESHOLDS[k as keyof SimilarityThresholds], `${k}: Workers scores run lower, so its bar is never above the baseline's`);
  }
  assert.equal(WORKERS_THRESHOLDS.autoSupersede, 0.85, "the write bar errs high");
});

test("WORKERS_THRESHOLDS gaps: each is the Gemini gap times the fit's slope, to three places (item 10)", () => {
  assert.equal(WORKERS_GAP_SLOPE, 2.09, "Workers = 2.09 x Gemini - 1.01");
  assert.deepEqual(
    Object.fromEntries(GAPS.map((k) => [k, WORKERS_THRESHOLDS[k]])),
    { archivedDemotion: 0.314, recordFirstDemotion: 0.209, entityNamedBoost: 0.167, searchMoodBoost: 0.209, closestArchivedGap: 0.628, redolenceShiftDistressed: -0.084, redolenceShiftAroused: -0.063 },
  );
  for (const k of GAPS) {
    const base = BASELINE_THRESHOLDS[k];
    assert.ok(Math.abs(WORKERS_THRESHOLDS[k] / base - WORKERS_GAP_SLOPE) < 0.03, `${k}: about 2.09 times the baseline's (rounded to three places)`);
    assert.ok(Math.sign(WORKERS_THRESHOLDS[k]) === Math.sign(base), `${k}: the same direction`);
  }
  assert.equal(workersGap(0.15), 0.314);
  // Closest's gap is the demotion over alpha, in each model's units.
  assert.ok(Math.abs(WORKERS_THRESHOLDS.closestArchivedGap - WORKERS_THRESHOLDS.archivedDemotion / SEARCH_SCORING.alpha) < 1e-9);
  assert.ok(Math.abs(BASELINE_THRESHOLDS.closestArchivedGap - BASELINE_THRESHOLDS.archivedDemotion / SEARCH_SCORING.alpha) < 1e-9);
});

test("deriveModulation: the redolence shift is the model's own", () => {
  const distressed = { valence: -0.5, arousal: 0.8, signals: 5, matched: 5, coverage: 1, texture: "x" } as CoreAffect;
  const aroused = { valence: 0.3, arousal: 0.7, signals: 5, matched: 5, coverage: 1, texture: "x" } as CoreAffect;
  assert.equal(deriveModulation(distressed, BASELINE_THRESHOLDS).redolenceShift, -0.04);
  assert.equal(deriveModulation(aroused, BASELINE_THRESHOLDS).redolenceShift, -0.03);
  assert.equal(deriveModulation(distressed, WORKERS_THRESHOLDS).redolenceShift, -0.084);
  assert.equal(deriveModulation(aroused, WORKERS_THRESHOLDS).redolenceShift, -0.063);
});

test("absent settings use the gemma-2 thresholds, \"workers\" the 300m ones; a provider nobody calibrated gets the baseline, and an unreadable setting the default's bars", async () => {
  assert.equal(await thresholdsFor(t.env), GEMMA2_THRESHOLDS, "no row");
  await setProvider('"workers"');
  assert.equal(await thresholdsFor(t.env), WORKERS_THRESHOLDS);
  await setProvider('"workers-gemma-2"');
  assert.equal(await thresholdsFor(t.env), GEMMA2_THRESHOLDS);
  const logged = mock.method(console, "error", () => {});
  try {
    for (const unknown of ['"Workers"', '"gemini"', "true", "null", '["workers"]']) {
      await setProvider(unknown);
      assert.equal(await thresholdsFor(t.env), GEMMA2_THRESHOLDS, unknown);
    }
  } finally {
    logged.mock.restore();
  }
  // A provider someone added (docs/embedders.md) is held to the baseline until its own bars are set.
  const restore = setEmbeddingProvidersForTests({ [OTHER_EMBEDDING_PROVIDER]: { model: OTHER_EMBEDDING_MODEL, embed: async () => [] } });
  try {
    await setProvider(`"${OTHER_EMBEDDING_PROVIDER}"`);
    assert.equal(await thresholdsFor(t.env), BASELINE_THRESHOLDS);
  } finally {
    restore();
  }
});

test("a tenant with no mind_settings gets the default's (gemma-2) thresholds", async () => {
  const bare = await startBareTestDb();
  try {
    assert.equal(await thresholdsFor(bare.env), GEMMA2_THRESHOLDS);
  } finally {
    await bare.stop();
  }
});

test("a failed provider read does not throw: the Workers thresholds, and one log line the first time only", async () => {
  const broken = { DB_OVERRIDE: failingDb(() => new Error("connection terminated")) } as unknown as Env;
  const logged = mock.method(console, "error", () => {});
  try {
    assert.equal(await thresholdsFor(broken), GEMMA2_THRESHOLDS);
    assert.equal(await thresholdsFor(broken), GEMMA2_THRESHOLDS);
    // Not the baseline: its dream zone is higher and narrower than Workers scores can reach.
    const calm: CoreAffect = { valence: 0, arousal: 0.3, signals: 5, matched: 5, coverage: 1, texture: "x" } as unknown as CoreAffect;
    const shaken: CoreAffect = { ...calm, valence: -0.5, arousal: 0.8 };
    const zone = async (a: CoreAffect) => { const m = deriveModulation(a, await thresholdsFor(broken)); return [m.dreamZoneMin, m.dreamZoneMax]; };
    assert.deepEqual(await zone(calm), [GEMMA2_THRESHOLDS.dreamZoneMin, GEMMA2_THRESHOLDS.dreamZoneMax]);
    assert.deepEqual(await zone(shaken), [GEMMA2_THRESHOLDS.dreamZoneDistressedMin, GEMMA2_THRESHOLDS.dreamZoneDistressedMax]);
    assert.equal(logged.mock.callCount(), 1, "logged once");
    assert.match(String(logged.mock.calls[0]!.arguments[0]), /\[thresholds\].*connection terminated/);
  } finally {
    logged.mock.restore();
  }
});

test("the dream zone follows the thresholds it is given (calm and distressed)", () => {
  const calm: CoreAffect = { valence: 0, arousal: 0.3, signals: 5, matched: 5, coverage: 1, texture: "x" } as unknown as CoreAffect;
  const shaken: CoreAffect = { ...calm, valence: -0.5, arousal: 0.8 };
  const odd: SimilarityThresholds = { ...BASELINE_THRESHOLDS, dreamZoneMin: 0.1, dreamZoneMax: 0.7, dreamZoneDistressedMin: 0.05, dreamZoneDistressedMax: 0.75 };

  assert.deepEqual(pick(deriveModulation(calm, BASELINE_THRESHOLDS)), { min: 0.25, max: 0.82 });
  assert.deepEqual(pick(deriveModulation(shaken, BASELINE_THRESHOLDS)), { min: 0.2, max: 0.85 });
  assert.deepEqual(pick(deriveModulation(null, BASELINE_THRESHOLDS)), { min: 0.25, max: 0.82 });
  assert.deepEqual(pick(deriveModulation(calm, odd)), { min: 0.1, max: 0.7 });
  assert.deepEqual(pick(deriveModulation(shaken, odd)), { min: 0.05, max: 0.75 });
  assert.deepEqual(pick(deriveModulation(null, odd)), { min: 0.1, max: 0.7 });
});

function pick(m: { dreamZoneMin: number; dreamZoneMax: number }) {
  return { min: m.dreamZoneMin, max: m.dreamZoneMax };
}

test("the log latch is per mind, and the line names the mind", async () => {
  const blip = (slug: string, conn: string) => ({ MIND_TENANT_SLUG: slug, POSTGRES: { connectionString: conn }, DB_OVERRIDE: failingDb(() => new Error("blip")) }) as unknown as Env;
  const logged = mock.method(console, "error", () => {});
  try {
    await thresholdsFor(blip("rusty", "postgres://rusty"));
    await thresholdsFor(blip("rusty", "postgres://rusty"));
    await thresholdsFor(blip("ewart", "postgres://ewart"));
    const lines = logged.mock.calls.map((c) => String(c.arguments[0]));
    assert.equal(lines.length, 2, "once for each mind");
    assert.match(lines[0], /\[thresholds\] rusty:/);
    assert.match(lines[1], /\[thresholds\] ewart:/);
  } finally {
    logged.mock.restore();
  }
});

test("GEMMA2_THRESHOLDS: its own object with every key of the 300m set, calibrated 15 Nov 2026, in the order the bars must keep", () => {
  const g = GEMMA2_THRESHOLDS;
  assert.notEqual(g, WORKERS_THRESHOLDS);
  assert.deepEqual(Object.keys(g).sort(), Object.keys(WORKERS_THRESHOLDS).sort(), "every key exists");
  for (const [k, v] of Object.entries(g)) assert.ok(typeof v === "number" && Number.isFinite(v), `${k} is a number`);
  assert.ok(Object.isFrozen(g));
  // What was measured (calibrate-embedder on one mind, posted in #forge before it was set): a few of each kind of rule.
  assert.deepEqual([g.vectorScoreCore, g.redolence, g.autoSupersede], [0.797, 0.763, 0.925], "share-matched");
  assert.deepEqual([g.vectorScoreEdge, g.threadSearchFloor, g.dreamZoneMin], [0.62, 0.64, 0.558], "under the range, by the 0.51 ratio");
  assert.deepEqual([g.archivedDemotion, g.closestArchivedGap], [0.161, 0.322], "gaps x 0.51");
  // The order the bars must keep, whatever is recalibrated later.
  assert.ok(g.vectorScoreEdge < g.vectorScoreCore, "edge under core");
  assert.ok(g.contradictionSimilarity < g.autoSupersede, "the flag under the write");
  assert.ok(g.redolenceEmotional <= g.redolence, "the emotional bar no higher than the plain one");
  assert.ok(g.dreamZoneMin < g.dreamZoneMax && g.dreamZoneDistressedMin < g.dreamZoneDistressedMax, "dream zones are ranges");
  assert.ok(g.threadDedupeSameSource < g.threadDedupe, "same source under dedupe");
  assert.ok(g.linkNeighbour < g.linkContinues && g.linkContinues < g.linkRestates, "neighbour < continues < restates");
  assert.equal(g.closestArchivedGap, g.archivedDemotion * 2, "Closest's gap is the archived demotion over alpha 0.5");
  for (const k of ["archivedDemotion", "recordFirstDemotion", "entityNamedBoost", "searchMoodBoost", "closestArchivedGap"] as const) {
    assert.ok(g[k] > 0 && g[k] < WORKERS_THRESHOLDS[k], `${k}: a gap, narrower than on 300m`);
  }
  for (const k of ["redolenceShiftDistressed", "redolenceShiftAroused"] as const) {
    assert.ok(g[k] < 0 && g[k] > WORKERS_THRESHOLDS[k], `${k}: a negative shift, narrower than on 300m`);
  }
});

test("the bars follow the space of the vector or result in hand, not the setting", async () => {
  assert.equal(thresholdsForModel(WORKERS_EMBEDDING_MODEL), WORKERS_THRESHOLDS);
  assert.equal(thresholdsForModel(GEMMA2_EMBEDDING_MODEL), GEMMA2_THRESHOLDS);
  assert.equal(thresholdsForVector(tagVector([1], GEMMA2_EMBEDDING_MODEL)), GEMMA2_THRESHOLDS);
  assert.equal(thresholdsForResult(tagResult({ matches: [] }, GEMMA2_EMBEDDING_MODEL)), GEMMA2_THRESHOLDS);
  for (const m of [OTHER_EMBEDDING_MODEL, "something-else", undefined]) assert.equal(thresholdsForModel(m), BASELINE_THRESHOLDS);
  assert.equal(thresholdsForVector(tagVector([1], WORKERS_EMBEDDING_MODEL)), WORKERS_THRESHOLDS);
  assert.equal(thresholdsForVector(tagVector([1], OTHER_EMBEDDING_MODEL)), BASELINE_THRESHOLDS);
  assert.equal(thresholdsForVector([1]), BASELINE_THRESHOLDS, "an untagged vector: no space known, nothing to hold to a bar");
  assert.equal(thresholdsForResult(tagResult({ matches: [] }, WORKERS_EMBEDDING_MODEL)), WORKERS_THRESHOLDS);
  assert.equal(thresholdsForResult({ matches: [] }), BASELINE_THRESHOLDS, "a words-only result");
  // The setting says workers; the vector in hand says another model: the vector wins.
  await setProvider('"workers"');
  assert.equal(await thresholdsFor(t.env), WORKERS_THRESHOLDS);
  assert.equal(thresholdsForVector(tagVector([1], OTHER_EMBEDDING_MODEL)), BASELINE_THRESHOLDS);
});

test("sleep wave bars (build plan D6): the five values per model, in order, and the same-source bar below the general one", () => {
  const want = {
    baseline: { linkNeighbour: 0.65, linkContinues: 0.72, linkRestates: 0.88, lessonCue: 0.7, threadDedupeSameSource: 0.75 },
    workers: { linkNeighbour: 0.35, linkContinues: 0.5, linkRestates: 0.8, lessonCue: 0.45, threadDedupeSameSource: 0.56 },
  };
  const by = { baseline: BASELINE_THRESHOLDS, workers: WORKERS_THRESHOLDS };
  for (const [name, bars] of Object.entries(want)) {
    const got = by[name as keyof typeof by];
    for (const [k, v] of Object.entries(bars)) assert.equal(got[k as keyof SimilarityThresholds], v, `${name}.${k}`);
    assert.ok(got.linkNeighbour < got.linkContinues && got.linkContinues < got.linkRestates, `${name}: neighbour < continues < restates`);
    assert.ok(got.threadDedupeSameSource < got.threadDedupe, `${name}: the same-source bar is below the general one`);
  }
});
