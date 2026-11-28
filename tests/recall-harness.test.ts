// The recall harness (scripts/recall): the generator, the metrics, the stand-in embedder, the reading of search text
// and the gate's measurement, each on small hand-made cases. No database: tests/recall-smoke.test.ts runs a life.

import assert from "node:assert/strict";
import { test } from "node:test";

import { contentWords } from "../src/shared/cue-gate";
import { SEARCH_CLOSEST_HEADING, SEARCH_CLOSEST_SCALE, SEARCH_CONNECTED_BLOCK, SEARCH_MEMORIES_HEADING, SEARCH_THREADS_HEADING } from "../src/voice/memory";
import { evaluateGate, summarizeGate, type GateRecord } from "../scripts/recall/gate-eval";
import { generateGrowth, generateLife, matchKeyOf, QUERY_KINDS, SIZES, type LifeQuery, type LifeSize } from "../scripts/recall/life";
import {
  crowdedOut, exactMatch, percentile, recallAtK, reciprocalRank, summarize, type Outcome,
} from "../scripts/recall/metrics";
import { DEFAULT_GRID, fusedKey, searchKey } from "../scripts/recall/params";
import { Rng } from "../scripts/recall/rng";
import { parseSearch } from "../scripts/recall/search-run";
import { cosineOf, standinVector, STANDIN_DIMENSIONS } from "../scripts/recall/standin-embedder";
import { ACTIONS, TOPICS } from "../scripts/recall/vocab";

// ---------------------------------------------------------------------------
// The random source and the generator
// ---------------------------------------------------------------------------

test("the random source repeats for a seed and differs between seeds", () => {
  const draw = (seed: number | string) => { const r = new Rng(seed); return Array.from({ length: 6 }, () => r.int(1000)); };
  assert.deepEqual(draw(7), draw(7));
  assert.notDeepEqual(draw(7), draw(8));
  assert.deepEqual(draw("a"), draw("a"));
  const r = new Rng(1);
  const items = [1, 2, 3, 4, 5, 6];
  assert.deepEqual([...r.shuffle(items)].sort(), items, "a shuffle keeps every item");
  assert.deepEqual(items, [1, 2, 3, 4, 5, 6], "and does not change its input");
  // A fork is a stream of its own that does not move when the parent has drawn more.
  const a = new Rng(5); const b = new Rng(5);
  a.next(); a.next();
  assert.equal(a.fork("x").next(), b.fork("x").next());
});

test("a life is the same life for the same seed, and another for another seed", () => {
  for (const size of ["tiny", "small"] as LifeSize[]) {
    assert.deepEqual(generateLife(11, size), generateLife(11, size), `${size}: deterministic`);
    assert.notDeepEqual(generateLife(11, size).memories.map((m) => m.content), generateLife(12, size).memories.map((m) => m.content));
  }
});

test("a life holds what it promises: kinds, counts, supersession, twins, links", () => {
  const life = generateLife(3, "small");
  const spec = SIZES.small;
  assert.equal(life.topics.length, spec.topics);
  const byRole = (role: string) => life.memories.filter((m) => m.role === role);
  assert.equal(byRole("primary").length, spec.topics * spec.actions);
  assert.equal(byRole("twin").length, spec.topics * spec.twinsPerTopic);
  assert.equal(byRole("temporal-old").length, spec.topics * spec.tempPerTopic);
  assert.equal(byRole("filler").length, spec.topics * spec.fillersPerTopic);
  assert.ok(byRole("journal").length > 0, "journals are written");
  assert.ok(life.threads.length === spec.topics && life.entities.length > spec.topics);
  const keys = new Set(life.memories.map((m) => m.key));
  assert.equal(keys.size, life.memories.length, "keys are unique");
  assert.equal(new Set(life.memories.map((m) => matchKeyOf(m.content))).size, life.memories.length, "no two memories share their first hundred characters");
  for (const old of byRole("temporal-old")) {
    const fresh = life.memories.find((m) => m.key === old.supersededBy)!;
    assert.equal(fresh.role, "temporal-new");
    assert.ok(fresh.daysAgo < old.daysAgo, "the newer one is newer");
    assert.deepEqual(fresh.names, old.names);
  }
  for (const twin of byRole("twin")) {
    const original = life.memories.find((m) => m.key === twin.twinOf)!;
    assert.notEqual(twin.entity, original.entity, "a twin is about someone else");
    assert.notDeepEqual(twin.names, original.names);
  }
  for (const link of life.links) assert.ok(keys.has(link.from) && keys.has(link.to));
  // Entities named by memories exist; no memory is older than the life or newer than now.
  const entityNames = new Set(life.entities.map((e) => e.name));
  for (const m of life.memories) {
    if (m.entity) assert.ok(entityNames.has(m.entity), `${m.key}: ${m.entity}`);
    assert.ok(m.daysAgo >= 0 && m.daysAgo <= life.days);
  }
});

test("the questions: right kinds, answers that exist, and the rules each kind promises", () => {
  for (const size of ["tiny", "small", "medium"] as LifeSize[]) {
    const life = generateLife(5, size);
    const byKey = new Map(life.memories.map((m) => [m.key, m]));
    assert.deepEqual(life.dropped, [], `${size}: no question was dropped for breaking a rule`);
    assert.equal(new Set(life.queries.map((q) => q.id)).size, life.queries.length);
    for (const kind of QUERY_KINDS) assert.ok(life.queries.some((q) => q.kind === kind), `${size}: has ${kind}`);
    const corpus = life.memories.map((m) => m.content.toLowerCase().replace(/[^\p{L}\p{N}\s'-]/gu, " ").replace(/\s+/g, " "));
    for (const q of life.queries) {
      for (const k of [...q.relevant, ...q.wrong, ...q.partners]) assert.ok(byKey.has(k), `${q.id} names ${k}`);
      assert.ok(!q.relevant.some((k) => q.wrong.includes(k)), `${q.id}: nothing is both right and wrong`);
      if (q.kind === "empty") {
        assert.deepEqual(q.relevant, []);
        const held = new Set(life.memories.flatMap((m) => contentWords(m.content)));
        assert.ok(contentWords(q.text).every((w) => !held.has(w)), `${q.id}: an empty question uses words no memory holds`);
        continue;
      }
      assert.ok(q.relevant.length > 0, `${q.id} has an answer`);
      if (q.kind === "exact_phrase") {
        const phrase = q.text.toLowerCase();
        assert.equal(corpus.filter((c) => c.includes(phrase)).length, 1, `${q.id}: the phrase is in exactly one memory`);
        assert.ok(corpus[life.memories.indexOf(byKey.get(q.relevant[0])!)].includes(phrase));
      }
      if (q.kind === "paraphrase") {
        const target = byKey.get(q.relevant[0])!;
        const shared = contentWords(q.text).filter((w) => contentWords(target.content).includes(w));
        assert.deepEqual(shared, [], `${q.id}: a paraphrase shares no content word with its answer`);
        assert.equal(q.relevant.length, 1);
        assert.ok(!life.memories.some((m) => m.role === "twin" && m.twinOf === target.key), "a twinned fact is never asked as a paraphrase");
      }
      if (q.kind === "rare_name" || q.kind === "rare_name_in_sentence") {
        const everyName = new Set(life.memories.flatMap((m) => m.names));
        const name = q.text.split(/[^A-Za-z]+/).map((w) => w.toLowerCase()).find((w) => everyName.has(w))!;
        assert.ok(name, `${q.id}: the question holds a made-up name`);
        for (const k of q.relevant) assert.ok(byKey.get(k)!.names.includes(name), `${q.id}: ${k} holds ${name}`);
        // And every live memory that holds it is an answer.
        const holders = life.memories.filter((m) => m.names.includes(name) && !m.supersededBy && !m.expired).map((m) => m.key).sort();
        assert.deepEqual([...q.relevant].sort(), holders);
      }
      if (q.kind === "temporal") {
        assert.ok(q.wrong.length > 0);
        if (q.params?.include_expired) assert.ok(q.relevant.some((k) => byKey.get(k)!.supersededBy), "the past question wants the superseded memory");
        else assert.ok(q.wrong.some((k) => byKey.get(k)!.supersededBy), "the present question counts the superseded memory wrong");
      }
      if (q.kind === "distractor") {
        const twin = byKey.get(q.wrong[0])!;
        assert.equal(twin.twinOf, q.relevant[0]);
      }
    }
  }
});

test("the vocabulary keeps its promise: a topic's and an action's two ways of saying it share no word", () => {
  for (const t of TOPICS) {
    for (const [a, b] of [[t.obj.mem, t.obj.q], [t.setting.mem, t.setting.q]]) {
      assert.deepEqual(contentWords(a).filter((w) => contentWords(b).includes(w)), [], `${a} / ${b}`);
    }
  }
  for (const a of ACTIONS) assert.deepEqual(contentWords(a.mem).filter((w) => contentWords(a.q).includes(w)), [], `${a.mem} / ${a.q}`);
});

test("growth is new rows only: new names, continuing keys, no fact that could change an answer", () => {
  const life = generateLife(9, "tiny");
  const used = new Set(life.usedWords);
  const first = generateGrowth(life, 0, 6, used);
  const second = generateGrowth(life, 1, 6, used);
  assert.equal(first.length, 6);
  const all = [...life.memories, ...first, ...second];
  assert.equal(new Set(all.map((m) => m.key)).size, all.length, "keys continue after the life's");
  const names = [...first, ...second].map((m) => m.names[0]);
  assert.equal(new Set(names).size, names.length, "no made-up name repeats across sessions");
  assert.ok(names.every((n) => !life.memories.some((m) => m.names.includes(n))), "and none is the life's");
  assert.ok([...first, ...second].every((m) => m.role === "growth" && !m.concept && !m.supersededBy && !m.twinOf));
  // The same inputs give the same growth.
  assert.deepEqual(generateGrowth(life, 0, 6, new Set(life.usedWords)), first);
});

// ---------------------------------------------------------------------------
// Metrics, on hand-made lists
// ---------------------------------------------------------------------------

test("recall@k counts the share of answers in the first k", () => {
  assert.equal(recallAtK(["a", "b", "c"], ["a"], 1), 1);
  assert.equal(recallAtK(["x", "a", "c"], ["a"], 1), 0);
  assert.equal(recallAtK(["x", "a", "c"], ["a"], 3), 1);
  assert.equal(recallAtK(["a", "x", "b"], ["a", "b"], 1), 0.5);
  assert.equal(recallAtK(["a", "x", "b"], ["a", "b"], 3), 1);
  assert.equal(recallAtK([], ["a"], 10), 0);
  assert.equal(recallAtK(["a"], [], 3), null, "a question with no answer is not scored for recall");
});

test("reciprocal rank is one over the place of the first answer", () => {
  assert.equal(reciprocalRank(["a"], ["a"]), 1);
  assert.equal(reciprocalRank(["x", "y", "a"], ["a", "b"]), 1 / 3);
  assert.equal(reciprocalRank(["x"], ["a"]), 0);
  assert.equal(reciprocalRank([], []), null);
});

test("exact-match is the first result being an answer", () => {
  assert.equal(exactMatch(["a", "b"], ["a"]), true);
  assert.equal(exactMatch(["b", "a"], ["a"]), false);
  assert.equal(exactMatch([], ["a"]), false);
  assert.equal(exactMatch(["a"], []), null);
});

test("crowd-out is a wrong memory above the first answer, or shown with no answer found", () => {
  assert.equal(crowdedOut(["w", "a"], ["a"], ["w"]), true);
  assert.equal(crowdedOut(["a", "w"], ["a"], ["w"]), false, "a wrong one below the answer is not crowding it");
  assert.equal(crowdedOut(["w"], ["a"], ["w"]), true);
  assert.equal(crowdedOut(["x", "a"], ["a"], ["w"]), false);
  assert.equal(crowdedOut(["w"], ["a"], []), null, "no wrong memories named, nothing to measure");
});

test("percentiles are nearest-rank", () => {
  const v = [5, 1, 4, 2, 3, 10, 9, 8, 7, 6];
  assert.equal(percentile(v, 50), 5);
  assert.equal(percentile(v, 95), 10);
  assert.equal(percentile(v, 0), 1);
  assert.equal(percentile([], 50), null);
  assert.equal(percentile([7], 95), 7);
});

test("a summary averages the questions that can be scored and counts the rest apart", () => {
  const outcomes: Outcome[] = [
    { id: "1", kind: "k", ranked: ["a", "x"], relevant: ["a"], wrong: [], ms: 10 },
    { id: "2", kind: "k", ranked: ["x", "y", "b"], relevant: ["b"], wrong: ["x"], ms: 30 },
    { id: "3", kind: "k", ranked: ["z"], relevant: [], wrong: [], ms: 20 },
    { id: "4", kind: "k", ranked: [], relevant: [], wrong: [], ms: 40 },
  ];
  const s = summarize(outcomes);
  assert.equal(s.n, 4);
  assert.equal(s.answerable, 2);
  assert.equal(s.recall1, 0.5);
  assert.equal(s.recall3, 1);
  assert.equal(s.mrr, (1 + 1 / 3) / 2);
  assert.equal(s.exactMatch, 0.5);
  assert.deepEqual([s.crowdN, s.crowdOut], [1, 1]);
  assert.deepEqual([s.emptyN, s.noise], [2, 0.5]);
  assert.deepEqual([s.p50ms, s.p95ms], [20, 40]);
});

// ---------------------------------------------------------------------------
// The stand-in embedder
// ---------------------------------------------------------------------------

test("the stand-in is a unit vector, the same for the same text, near texts that share words and far from those that do not", () => {
  const a = standinVector("Orrin repaired the kiln named marrowby at the studio");
  assert.equal(a.length, STANDIN_DIMENSIONS);
  assert.ok(Math.abs(cosineOf(a, a) - 1) < 1e-9);
  assert.deepEqual(standinVector("Orrin repaired the kiln named marrowby at the studio"), a);
  const sharing = standinVector("marrowby kiln repaired");
  const apart = standinVector("parliament cathedral volcano");
  assert.ok(cosineOf(a, sharing) > 0.4, `${cosineOf(a, sharing)}`);
  assert.ok(Math.abs(cosineOf(a, apart)) < 0.2, `${cosineOf(a, apart)}`);
  const empty = standinVector("the and of");
  assert.ok(Math.abs(cosineOf(empty, empty) - 1) < 1e-9, "a text of only stopwords is still a unit vector");
});

// ---------------------------------------------------------------------------
// Reading mind_search's text
// ---------------------------------------------------------------------------

test("search text is read by the headings the voice file gives, and memories by their words", () => {
  const a = "The kiln named marrowby is kept at the studio for now.";
  const b = "Mira repaired the kiln named quilicken at the studio; it cost 40 pounds.";
  const c = "I cleaned the dinghy named dovowick with Orrin Vesk near the harbour after the rain.";
  const d = "2026-06-03: Left the kiln named marrowby at the studio, as before.";
  const index = new Map([a, b, c, d].map((t, i) => [matchKeyOf(t), `m${i}`]));
  const text =
    `## Search Results for "kiln"\n\n` +
    `${SEARCH_CLOSEST_HEADING}- [memory] obs #2 (61.0%): ${b}\n- [memory] obs #1 (50.0%): ${a}\n${SEARCH_CLOSEST_SCALE}\n\n` +
    `${SEARCH_MEMORIES_HEADING("")}**[observation] Mira** (62.0%)\n${a}...\n\n**[journal] 2026-06-03** (40.0%)\n${d}...\n\n` +
    `${SEARCH_THREADS_HEADING}thread about ${c}\n\n` +
    SEARCH_CONNECTED_BLOCK(`→ obs #2 "${b}" — linked with obs #1, you linked these.`);
  const parsed = parseSearch(text, index);
  assert.deepEqual(parsed.memories, ["m0", "m3"], "only the Memories section, in the order shown");
  assert.deepEqual(parsed.closest, ["m1", "m0"], "Closest, in its order");
  assert.deepEqual(parsed.connected, ["m1"]);
  assert.deepEqual(parseSearch("No results found.", index), { memories: [], closest: [], connected: [] });
});

// ---------------------------------------------------------------------------
// The grid and the gate's measurement
// ---------------------------------------------------------------------------

test("the default grid starts at the shipped values, names are unique, and a set shares a run only when it should", () => {
  assert.equal(DEFAULT_GRID[0].name, "baseline");
  assert.equal(new Set(DEFAULT_GRID.map((p) => p.name)).size, DEFAULT_GRID.length);
  const [baseline, floor, , , , vectorOnly, , simHeavy, , gateLoose] = DEFAULT_GRID;
  assert.equal(searchKey(baseline), searchKey(gateLoose), "a gate-only set shares the baseline's mind_search run");
  assert.equal(fusedKey(baseline), fusedKey(gateLoose));
  assert.notEqual(searchKey(baseline), searchKey(simHeavy));
  assert.notEqual(fusedKey(baseline), fusedKey(floor));
  assert.notEqual(fusedKey(baseline), fusedKey(vectorOnly));
});

test("the gate's numbers on hand-made records", () => {
  const rec = (kind: string, reason: GateRecord["reason"], lines: string[], relevant: string[], top: string[]): GateRecord => ({ kind, reason, lines, relevant, top });
  const s = summarizeGate([
    rec("a", "cued", ["x", "y"], ["x"], ["x", "y"]),         // fired, first line right, one of two right
    rec("a", "cued", ["w"], ["x"], ["w"]),                    // fired, wrong
    rec("a", "nothing-passed", [], ["x"], ["x"]),             // silent although the answer was there: missed
    rec("a", "too-short", [], ["x"], ["x"]),                  // short: not counted as missed
    rec("empty", "nothing-passed", [], [], ["z"]),            // silent on an empty question
    rec("empty", "cued", ["z"], [], ["z"]),                   // fired on an empty question
  ]);
  assert.equal(s.n, 6);
  assert.equal(s.fired, 3);
  assert.equal(s.silenceRate, 0.5);
  assert.equal(s.tooShortRate, 1 / 6);
  assert.equal(s.lines, 4);
  assert.equal(s.linePrecision, 1 / 4);
  assert.equal(s.topLinePrecision, 1 / 3);
  assert.equal(s.coverage, 1 / 4);
  assert.equal(s.silenceOnEmpty, 0.5);
  assert.equal(s.missed, 1 / 2, "two answerable questions had the answer in the top ten and were long enough to cue: one cued, one silent");
  assert.equal(s.avgLines, 4 / 3);
});

test("the gate is run on a question as a message, with the memory's own text and the corpus of live memories", () => {
  const life = generateLife(2, "tiny");
  const target = life.memories.find((m) => m.role === "primary")!;
  const query: LifeQuery = { id: "q", kind: "exact_phrase", text: `${target.entity!} went over the ${target.content.split(" named ")[0]} again this evening`, relevant: [target.key], wrong: [], partners: [] };
  const strong = new Map([["q", [{ rank: 1, key: target.key, vectorId: "v", cosine: 0.9, foundByWords: false }]]]);
  const [fired] = evaluateGate([query], strong, life.memories);
  assert.deepEqual([fired.reason, fired.lines], ["cued", [target.key]]);
  const weak = new Map([["q", [{ rank: 1, key: target.key, vectorId: "v", cosine: 0.1, foundByWords: false }]]]);
  assert.equal(evaluateGate([query], weak, life.memories)[0].reason, "nothing-passed");
  assert.equal(evaluateGate([query], weak, life.memories, { cosineStrong: 0.05 })[0].reason, "cued", "overrides reach the gate");
  // A candidate that is not a life memory (an entity line) is ignored.
  const entity = new Map([["q", [{ rank: 1, key: null, vectorId: "entity-1", cosine: 0.9, foundByWords: false }]]]);
  assert.equal(evaluateGate([query], entity, life.memories)[0].reason, "nothing-passed");
});
