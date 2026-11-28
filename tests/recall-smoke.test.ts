// A CI-safe smoke test of the recall harness: one tiny life, loaded into PGlite with the real migrations, searched with
// the real search code under the stand-in embedder. It checks that the pieces are wired together and the run is
// repeatable, not how good search is: the numbers it asserts are the ones the plumbing alone decides (a made-up name
// is found by the word lane, a question about nothing finds no answer, the same seed gives the same numbers).
// No network, no real Postgres, nothing outside the temp database it makes and removes.

import assert from "node:assert/strict";
import { test } from "node:test";

import { runHarness, type HarnessResult } from "../scripts/recall/harness";
import { paramSetByName } from "../scripts/recall/params";
import { markdownOf } from "../scripts/recall/report";

const options = {
  seed: 42, size: "tiny" as const, backend: "pglite" as const, embedder: "standin" as const,
  grid: [paramSetByName("baseline"), paramSetByName("vector-only"), paramSetByName("words-only"), paramSetByName("gate-loose")],
  drift: { sessions: 2, perSession: 6, tolerance: 0.5 },
};

/** The same run without the clock's numbers. */
const withoutTimes = (r: HarnessResult): string => JSON.stringify(r, (key, value) => (key === "p50ms" || key === "p95ms" ? null : value));

test("a tiny life runs end to end under the stand-in embedder, and a re-run gives the same numbers", { timeout: 240_000 }, async () => {
  const first = await runHarness(options);
  const again = await runHarness(options);
  assert.equal(withoutTimes(first), withoutTimes(again), "same seed, same commit, same embedder: the same result apart from time");

  assert.equal(first.meta.embedder, "standin");
  assert.match(first.meta.caveat, /plumbing and the word lane, not real meaning/);
  assert.equal(first.meta.life.memories, 42);
  assert.equal(first.meta.life.dropped.length, 0);
  assert.deepEqual(first.sets.map((s) => s.name), ["baseline", "vector-only", "words-only", "gate-loose"]);

  const base = first.sets[0];
  // The word lane finds a made-up name whatever the vectors say; the stand-in is the plumbing, so this must hold.
  assert.equal(base.search.byKind.rare_name.recall10, 1);
  assert.equal(base.search.byKind.exact_phrase.recall10, 1);
  assert.equal(base.fused.byKind.rare_name.recall10, 1);
  // Every question was embedded once, none twice: the query cache and the counting agree.
  assert.equal(base.search.queryEmbedTexts, first.meta.life.queries);
  assert.equal(base.fused.queryEmbedTexts, first.meta.life.queries);
  // A question about nothing has no answer, and the cue stays silent on it.
  assert.equal(base.search.byKind.empty.recall1, null);
  assert.equal(base.gate.overall.silenceOnEmpty, 1);

  // The ablations do what they say: with no meaning lane the stand-in's word-overlap questions still work by words; with no
  // word lane a made-up name is found only as far as its vector goes (the stand-in shares its word, so it still is).
  const wordsOnly = first.sets[2];
  assert.ok(wordsOnly.fused.byKind.paraphrase.recall10 !== null && wordsOnly.fused.byKind.paraphrase.recall10 <= base.fused.byKind.paraphrase.recall10! + 1e-9);

  // The gate set shares the baseline's searches (it only changes the gate), and its bars reached the gate.
  const loose = first.sets[3];
  assert.deepEqual(loose.search.byKind.all, base.search.byKind.all);
  assert.equal(loose.gate.parameters.cosineStrong, 0.30);
  assert.ok((loose.gate.overall.silenceRate ?? 1) <= (base.gate.overall.silenceRate ?? 0), "looser bars do not make the gate quieter");

  // Drift: three points (before, and after each session), growing, with the early set asked each time.
  assert.ok(first.drift);
  assert.deepEqual(first.drift.points.map((p) => p.session), [0, 1, 2]);
  assert.deepEqual(first.drift.points.map((p) => p.memories), [42, 48, 54]);
  assert.equal(first.drift.points[2].freshRecall3, 1, "what was just written is found by its name");
  assert.equal(first.drift.collapsed, false);

  // The summary names where the numbers came from.
  const markdown = markdownOf(first);
  assert.match(markdown, /seed `42`/);
  assert.match(markdown, new RegExp(`commit \`${first.meta.commit}\``));
  assert.match(markdown, /Stand-in vectors/);
});
