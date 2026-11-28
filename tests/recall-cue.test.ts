// The harness's cue run (scripts/recall/cue-run.ts): the real cue path (cueFor) on a tiny seeded life under the stand-in
// embedder. It checks the plumbing, not how good the cue is: that both sides run, that the switch is what lets it fire, that
// the words-only side makes no embedder call, that nothing fails but by the gate's choice, and that the report carries it.
import assert from "node:assert/strict";
import { test } from "node:test";

import { runHarness } from "../scripts/recall/harness";
import { paramSetByName } from "../scripts/recall/params";
import { markdownOf } from "../scripts/recall/report";
import { CUE_FLOOR, CUE_GATE_HOUSE } from "../src/shared/cue-defaults";

test("the cue run measures the endpoint's own function with the embedder on and off", { timeout: 240_000 }, async () => {
  const result = await runHarness({
    seed: 42, size: "tiny", backend: "pglite", embedder: "standin", grid: [paramSetByName("baseline")], cue: true,
  });
  assert.ok(result.cue, "the cue was run");
  const [embedding, wordsOnly] = result.cue.sides;
  assert.deepEqual([embedding.mode, wordsOnly.mode], ["embedding", "words-only"]);
  assert.deepEqual(
    [result.cue.parameters.cosineStrong, result.cue.parameters.cosineWeak, result.cue.parameters.maxLines, result.cue.parameters.floor],
    [CUE_GATE_HOUSE.cosineStrong, CUE_GATE_HOUSE.cosineWeak, CUE_GATE_HOUSE.maxLines, CUE_FLOOR],
    "the numbers are the house's, from the one place",
  );
  for (const side of [embedding, wordsOnly]) {
    assert.equal(side.overall.n, result.meta.life.queries);
    assert.equal(side.notTheGate, 0, `${side.mode}: no timeout, error or switch-off hid behind a silence`);
    assert.equal(side.overall.silenceOnEmpty, 1, `${side.mode}: a question about nothing gets nothing`);
    assert.ok(side.overall.avgLines === null || side.overall.avgLines <= CUE_GATE_HOUSE.maxLines);
  }
  assert.ok(embedding.queryEmbedTexts > 0, "with the embedder on, questions were sent to it");
  assert.equal(wordsOnly.queryEmbedTexts, 0, "with it off, not one");
  // Short questions are not cued, whichever side.
  assert.equal(embedding.overall.tooShortRate, wordsOnly.overall.tooShortRate);
  // The report carries both.
  const markdown = markdownOf(result);
  assert.match(markdown, /## The cue, on the real path/);
  assert.match(markdown, /\| embedding \|/);
  assert.match(markdown, /\| words-only \|/);
  // Asked for nothing, it is not run.
  assert.equal((await runHarness({ seed: 42, size: "tiny", backend: "pglite", embedder: "standin", grid: [paramSetByName("baseline")] })).cue, undefined);
});
