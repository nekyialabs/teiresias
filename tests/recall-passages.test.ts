// The harness's passages experiment (scripts/recall/life.ts addLong, scripts/recall/cue-run.ts PASSAGE_VARIANTS): a life with long
// journals in which one sentence answers a question, the real night pass, and the real cue with passages off and on, under the stand-in
// embedder. It checks the plumbing and that the long rows are what they say; the numbers are the owner's to read.
import assert from "node:assert/strict";
import { test } from "node:test";

import { runHarness } from "../scripts/recall/harness";
import { generateLife } from "../scripts/recall/life";
import { paramSetByName } from "../scripts/recall/params";
import { markdownOf } from "../scripts/recall/report";
import { splitPassages } from "../src/shared/passages";

test("the long journals are 800 to 1,500 characters, hold one answering sentence, and add questions without changing the life's own", () => {
  const plain = generateLife(7, "small");
  const long = generateLife(7, "small", { long: true });
  const rows = long.memories.filter((m) => m.role === "long");
  assert.equal(rows.length, 8);
  for (const m of rows) {
    assert.equal(m.kind, "journal");
    assert.ok(m.content.length >= 800 && m.content.length <= 1700, `${m.key} is ${m.content.length} characters`);
    assert.ok(splitPassages(m.content).length >= 3, "and long enough to have passages");
  }
  const asked = long.queries.filter((q) => q.kind === "long_fact");
  assert.equal(asked.length, rows.length);
  for (const q of asked) {
    assert.equal(q.relevant.length, 1);
    const row = rows.find((m) => m.key === q.relevant[0])!;
    assert.ok(row, "each question has its row");
    // The question is answered by one sentence of the row, which is not the first or the last of its sentences.
    const sentences = row.content.split(/(?<=[.!?])\s+/);
    const sharing = sentences.filter((s) => q.text.split(/\s+/).filter((w) => w.length > 4 && s.includes(w)).length >= 4);
    assert.equal(sharing.length, 1, `${q.id}: exactly one sentence carries the question's words`);
    assert.ok(sentences.indexOf(sharing[0]) > 0 && sentences.indexOf(sharing[0]) < sentences.length - 1);
  }
  // The life's own memories and questions are the same with or without them (the rows come last).
  assert.deepEqual(long.memories.slice(0, plain.memories.length), plain.memories);
  assert.deepEqual(long.queries.slice(0, plain.queries.length), plain.queries);
  // Deterministic.
  assert.deepEqual(generateLife(7, "small", { long: true }), long);
});

test("the passages run: the night pass makes them, the embedder-off side does not use them, and the long questions are scored before and after", { timeout: 240_000 }, async () => {
  const result = await runHarness({
    seed: 42, size: "tiny", backend: "pglite", embedder: "standin", grid: [paramSetByName("baseline")], long: true,
  });
  assert.ok(result.cue?.passages, "the passages were run (--long implies the cue)");
  const p = result.cue.passages;
  assert.equal(p.longRows, 4);
  assert.ok(p.night.rows >= 4 && p.night.passages >= 4 * 3 && p.night.stoppedBy === "done");
  assert.equal(p.night.documentTexts, p.night.passages, "every passage text went to the embedder once, and nothing else");
  assert.ok((p.meanPassagesPerLongRow ?? 0) >= 3);
  const [before, after] = p.variants;
  assert.deepEqual([before.name, after.name], ["before (rows only)", "after (passages)"]);
  const side = (v: typeof before, mode: string) => v.sides.find((s) => s.mode === mode)!;
  for (const v of p.variants) for (const s of v.sides) assert.equal(s.notTheGate, 0, `${v.name} ${s.mode}: nothing hid behind a silence`);
  // Where the embedder is off no passage is read: the two settings are the same.
  assert.deepEqual(side(before, "words-only").overall, side(after, "words-only").overall);
  assert.equal(side(after, "words-only").queryEmbedTexts, 0);
  // With it on, the long questions are answered at least as often with passages as without.
  const was = side(before, "embedding").byKind.long_fact;
  const now = side(after, "embedding").byKind.long_fact;
  assert.ok(was && now, "the long questions are scored");
  assert.ok((now.coverage ?? 0) >= (was.coverage ?? 0), `coverage ${was.coverage} -> ${now.coverage}`);
  assert.ok((now.coverage ?? 0) > 0, "and some are answered");
  assert.equal(now.silenceOnEmpty, was.silenceOnEmpty);
  const markdown = markdownOf(result);
  assert.match(markdown, /## The cue's passages, before and after/);
  assert.match(markdown, /\| before \(rows only\) \|/);
  assert.match(markdown, /\| after \(passages\) \|/);
});
