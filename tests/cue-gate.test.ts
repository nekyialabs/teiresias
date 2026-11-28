// The cue gate (src/shared/cue-gate.ts): a pure function, so these are hand-made cases with no database.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  CUE_GATE_DEFAULTS, contentWords, corpusOf, cueGate, isRareWord, sharedRareWords, type CueCandidate,
} from "../src/shared/cue-gate";

const memories = [
  "Orrin planted the leeks beside the old greenhouse",
  "Mira repaired the kettle and the cracked mug",
  "The marrowby dinghy leaks near the harbour wall",
  ...Array.from({ length: 60 }, (_, i) => `An ordinary note about the weather on day ${i} by the harbour wall`),
];
const corpus = corpusOf(memories);

const cand = (id: string, rank: number, cosine: number | null, text = "an ordinary memory"): CueCandidate => ({ id, rank, cosine, text });
const MESSAGE = "I was thinking about planting the leeks again this morning";

test("content words: lowercase, at least three letters, no stopwords, order and repeats kept", () => {
  assert.deepEqual(contentWords("The Leeks, the LEEKS and I am at it"), ["leeks", "leeks"]);
  assert.deepEqual(contentWords("a don't-care day"), ["don't-care", "day"]);
  assert.deepEqual(contentWords(""), []);
});

test("rare words: held by some memory but by at most 2% of them (or one memory, however small the mind)", () => {
  // 63 memories: 2% is 1.26, so a word in one memory is rare and a word in two is not.
  assert.equal(isRareWord("leeks", corpus), true);
  assert.equal(isRareWord("marrowby", corpus), true);
  assert.equal(isRareWord("harbour", corpus), false); // in 61 of them
  assert.equal(isRareWord("nothinghasthisword", corpus), false); // absent is not rare
  const tiny = corpusOf(["alpha beta", "alpha gamma"]);
  assert.equal(isRareWord("beta", tiny), true); // one memory of two: over 2%, but the floor of one document holds
  assert.equal(isRareWord("alpha", tiny), false);
  assert.equal(isRareWord("beta", tiny, { rareShare: 0.02, rareMinDocs: 0 }), false);
});

test("shared rare words are those of the message that the memory also holds", () => {
  assert.deepEqual(sharedRareWords(MESSAGE, memories[0], corpus), ["leeks"]);
  assert.deepEqual(sharedRareWords(MESSAGE, memories[1], corpus), []);
});

test("a cosine at the strong bar passes by itself; just under it does not", () => {
  const at = cueGate(MESSAGE, [cand("a", 1, 0.40)], corpus);
  assert.equal(at.reason, "cued");
  assert.deepEqual(at.lines.map((l) => l.id), ["a"]);
  const under = cueGate(MESSAGE, [cand("a", 1, 0.3999)], corpus);
  assert.equal(under.reason, "nothing-passed");
  assert.deepEqual(under.lines, []);
});

test("between the weak and the strong bar it needs a shared rare word", () => {
  const withWord = cand("w", 1, 0.25, memories[0]); // holds "leeks"
  const without = cand("n", 2, 0.39, "an ordinary memory about nothing in the message");
  const common = cand("c", 3, 0.39, "we talked about the morning again by the harbour wall"); // shares only common words
  const out = cueGate(MESSAGE, [withWord, without, common], corpus);
  assert.deepEqual(out.lines.map((l) => l.id), ["w"]);
  assert.equal(cueGate(MESSAGE, [cand("w", 1, 0.2499, memories[0])], corpus).lines.length, 0, "under the weak bar nothing helps");
});

test("only the top ten of the fused recall are in play", () => {
  const out = cueGate(MESSAGE, [cand("tenth", 10, 0.9), cand("eleventh", 11, 0.95)], corpus);
  assert.deepEqual(out.lines.map((l) => l.id), ["tenth"]);
  assert.equal(cueGate(MESSAGE, [cand("e", 11, 0.95)], corpus).reason, "nothing-passed");
  // The bar is a parameter.
  assert.deepEqual(cueGate(MESSAGE, [cand("e", 11, 0.95)], corpus, { topRank: 11 }).lines.map((l) => l.id), ["e"]);
});

test("a message under four content words is never cued, whatever it finds", () => {
  const short = cueGate("the leeks again", [cand("a", 1, 0.99)], corpus);
  assert.equal(short.reason, "too-short");
  assert.equal(short.contentWordCount, 1);
  assert.deepEqual(short.lines, []);
  // Exactly four is enough.
  assert.equal(cueGate("leeks planted morning garden", [cand("a", 1, 0.99)], corpus).reason, "cued");
  assert.equal(cueGate("", [cand("a", 1, 0.99)], corpus).reason, "too-short");
});

test("at most three lines, in fused order, whatever order they come in", () => {
  const many = [cand("d", 4, 0.9), cand("b", 2, 0.9), cand("a", 1, 0.9), cand("c", 3, 0.9), cand("e", 5, 0.9)];
  assert.deepEqual(cueGate(MESSAGE, many, corpus).lines.map((l) => l.id), ["a", "b", "c"]);
  assert.deepEqual(cueGate(MESSAGE, many, corpus, { maxLines: 1 }).lines.map((l) => l.id), ["a"]);
  assert.deepEqual(cueGate(MESSAGE, many, corpus, { maxLines: 0 }).lines, []);
});

test("a candidate with no cosine of its own cannot pass, and no candidates is silence, not an error", () => {
  assert.equal(cueGate(MESSAGE, [cand("a", 1, null, memories[0])], corpus).reason, "nothing-passed");
  assert.equal(cueGate(MESSAGE, [cand("a", 1, Number.NaN)], corpus).reason, "nothing-passed");
  assert.deepEqual(cueGate(MESSAGE, [], corpus), { lines: [], reason: "nothing-passed", contentWordCount: 4 });
});

test("the defaults are the design's, and frozen", () => {
  assert.deepEqual({ ...CUE_GATE_DEFAULTS }, {
    topRank: 10, cosineStrong: 0.40, cosineWeak: 0.25, rareShare: 0.02, rareMinDocs: 1, minContentWords: 4, maxLines: 3,
  });
  assert.equal(Object.isFrozen(CUE_GATE_DEFAULTS), true);
});

test("the gate does not change its inputs", () => {
  const input = [cand("b", 2, 0.5), cand("a", 1, 0.5)];
  const copy = JSON.stringify(input);
  cueGate(MESSAGE, input, corpus);
  assert.equal(JSON.stringify(input), copy);
});

test("a word match with no cosine passes only when the caller allows it, by two shared rare words or a quoted phrase", async () => {
  const { quotedPhrases } = await import("../src/shared/cue-gate");
  const msg = "the marrowby dinghy leaks again near the greenhouse where Orrin planted the leeks";
  const two = cand("two", 1, null, "The marrowby dinghy leaks near the harbour wall"); // marrowby, dinghy, leaks: rare
  const one = cand("one", 2, null, "Orrin planted the leeks beside the old greenhouse"); // leeks (+ greenhouse, orrin, planted): rare
  const none = cand("none", 3, null, "An ordinary note about the weather on day 3 by the harbour wall");
  assert.deepEqual(cueGate(msg, [two, one, none], corpus).lines, [], "off by default: a candidate with no cosine never passes");
  const on = cueGate(msg, [two, one, none], corpus, { wordMatchSharedRare: 2, maxLines: 2 });
  assert.deepEqual(on.lines.map((l) => l.id), ["two", "one"]);
  assert.deepEqual(cueGate(msg, [none], corpus, { wordMatchSharedRare: 2 }).lines, []);
  assert.equal(cueGate("kettle mug", [two], corpus, { wordMatchSharedRare: 2 }).reason, "too-short", "the four-word rule holds");
  assert.deepEqual(quotedPhrases('he said "the old greenhouse" and "no"'), ["the old greenhouse"]);
  const quoted = cueGate('what about "cracked mug" in the kitchen cupboard today', [cand("q", 1, null, "Mira repaired the kettle and the cracked mug")], corpus, { wordMatchSharedRare: 3 });
  assert.deepEqual(quoted.lines.map((l) => l.id), ["q"]);
  assert.equal(cueGate(msg, [two], corpus, { wordMatchSharedRare: 2, maxLines: 1 }).lines.length, 1);
});
