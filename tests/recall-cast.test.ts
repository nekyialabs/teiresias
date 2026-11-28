// The cast experiment of the recall harness (scripts/recall/life.ts addGenerics, cue-run.ts CAST_VARIANTS): generic rows and
// routine journals added to a life without changing a single one of its other memories or questions, and the cue run under
// four settings on the stand-in embedder. It checks the plumbing and the fairness of the fixture, not how good the cue is.
import assert from "node:assert/strict";
import { test } from "node:test";

import { runHarness } from "../scripts/recall/harness";
import { generateLife, GENERIC_SIZES } from "../scripts/recall/life";
import { paramSetByName } from "../scripts/recall/params";
import { markdownOf } from "../scripts/recall/report";

test("generics are added after the life's own memories and questions, which stay exactly as they were", () => {
  const plain = generateLife(42, "small");
  const cast = generateLife(42, "small", { generics: true });
  assert.deepEqual(cast.memories.slice(0, plain.memories.length), plain.memories, "every memory of the plain life is the same");
  assert.deepEqual(cast.queries.slice(0, plain.queries.length), plain.queries, "and so is every question");
  const spec = GENERIC_SIZES.small;
  const added = cast.memories.slice(plain.memories.length);
  assert.equal(added.filter((m) => m.role === "generic").length, spec.generic);
  assert.equal(added.filter((m) => m.role === "routine").length, spec.routine);
  assert.equal(added.filter((m) => m.role === "routine-lived").length, spec.lived);
  assert.equal(cast.queries.length - plain.queries.length, spec.lived, "one question for each lived moment");
  // Deterministic.
  assert.deepEqual(generateLife(42, "small", { generics: true }).memories, cast.memories);
});

test("a generic row is never the answer to a question, and a routine journal is tagged routine and holds a lived moment only when it is asked about", () => {
  const plain = generateLife(7, "small");
  const life = generateLife(7, "small", { generics: true });
  const generic = life.memories.filter((m) => m.role === "generic");
  const answers = new Set(life.queries.flatMap((q) => q.relevant));
  assert.ok(generic.every((m) => !answers.has(m.key)), "no generic row answers a question");
  assert.ok(generic.every((m) => m.kind === "observation" && m.names.length === 0));
  const norm = (s: string): string => s.replace(/[^\p{L}\p{N}'’\s-]/gu, " ").split(/\s+/).filter(Boolean).join(" ").toLowerCase();
  for (const q of plain.queries.filter((x) => x.kind === "exact_phrase")) {
    assert.ok(generic.every((m) => !norm(m.content).includes(norm(q.text))), `no generic row holds the phrase "${q.text}"`);
  }
  const routine = life.memories.filter((m) => m.role === "routine" || m.role === "routine-lived");
  assert.ok(routine.every((m) => m.kind === "journal" && m.tags?.includes("routine")));
  const lived = life.queries.filter((q) => q.kind === "lived_routine");
  assert.ok(lived.length > 0);
  for (const q of lived) {
    assert.equal(q.relevant.length, 1);
    const m = life.memories.find((x) => x.key === q.relevant[0])!;
    assert.equal(m.role, "routine-lived");
    assert.ok(m.names.length === 1 && !life.memories.some((o) => o !== m && o.content.toLowerCase().includes(m.names[0])), "its made-up name is written nowhere else");
  }
});

test("the cast run: four settings on both sides, the hubs made by the night pass, the same questions asked each time", { timeout: 240_000 }, async () => {
  const result = await runHarness({
    seed: 42, size: "tiny", backend: "pglite", embedder: "standin", grid: [paramSetByName("baseline")], cast: true,
  });
  assert.ok(result.cue?.cast, "the cast variants ran");
  const cast = result.cue.cast;
  assert.deepEqual(cast.variants.map((v) => v.name), ["before", "journals capped", "hub", "combined"]);
  assert.deepEqual(cast.variants.map((v) => [v.hub, v.journals]), [[false, "all"], [false, "capped"], [true, "all"], [true, "capped"]]);
  assert.ok(cast.hubs.computed > 0 && cast.hubs.median !== null, "the night pass made hubs");
  assert.ok(Object.keys(cast.hubs.byRole).includes("generic"));
  for (const v of cast.variants) {
    for (const side of v.sides) {
      assert.equal(side.overall.n, result.meta.life.queries, `${v.name} ${side.mode}: every question was asked`);
      assert.equal(side.notTheGate, 0, `${v.name} ${side.mode}: nothing hid behind a silence`);
      assert.equal(side.overall.silenceOnEmpty, 1);
      assert.ok(side.byKind.lived_routine, "the lived-moment questions are scored");
    }
  }
  // Journals "all" with no hub is the cue before the cast: with no journals at all in a line, "none" would show less; here "capped" never shows more journals.
  const journalLines = (name: string): number => Object.entries(cast.variants.find((v) => v.name === name)!.sides[0].linesByRole)
    .filter(([role]) => role === "journal" || role === "routine" || role === "routine-lived" || role === "temporal-journal").reduce((n, [, c]) => n + c, 0);
  assert.ok(journalLines("journals capped") <= journalLines("before"));
  const markdown = markdownOf(result);
  assert.match(markdown, /The cue's cast, before and after/);
  assert.match(markdown, /\| journals capped \|/);
});
