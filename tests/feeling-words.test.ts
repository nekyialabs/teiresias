// One tokeniser for feeling words (Phase 2 D1, item 3). The lexicon lookup,
// the mood tally, the mood cloud, the self-read and the search mood tint each
// split a feeling string their own way; they now share shared/feeling-words.
// This holds every reader to what it read before: tests/fixtures/
// feeling-words.golden.json is the output of the readers BEFORE the merge,
// over a fixed and a seeded corpus (negators, softeners, joiners, every
// punctuation the rules cut on, curly apostrophes, accents, CJK, emoji).
// Regenerate only to record a deliberate change: UPDATE_GOLDEN=1.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { lookupWithSource, scoreWords, type Lexicon } from "../src/daemon/affect";
import { emotionMatchesMood } from "../src/daemon/mood";
import { feelingPart, feelingTerms } from "../src/daemon/mood-cloud";
import { negatedPhraseCount, selfReadTokens } from "../src/memory/self-read";
import { commaTokens, emotionKeys, tallyKey, wordsOf } from "../src/shared/feeling-words";
import { hasNegatedWord, hasNegator, isNegatedAt } from "../src/shared/negation";

const GOLDEN = join(__dirname, "fixtures", "feeling-words.golden.json");

const fixed = [
  "", " ", ",", ",,", "tender", "Tender, tired", "tender,  tired ,warm", "moved, warm, witnessed",
  "not afraid", "not afraid, just tired", "never safe", "didn't feel safe", "didn’t feel safe", "dont feel safe", "no longer afraid",
  "not only tender but fierce", "not afraid and safe", "not - afraid", "not – afraid", "not — afraid", "without fear, calm",
  "quiet pride", "Quiet  Pride", "pride quiet", "not alone", "constructor", "__proto__", "hasOwnProperty",
  "café", "Café", "naïve", "NAÏVE", "émerveillé", "思念", "тоска", "tender 🌙", "🥺", "❤️", "👩🏽‍💻",
  "a bit tired and a little sad", "really and truly grateful", "tired and a bit", ", and tired", "I feel tender; the day was long",
  "grateful he lent his eyes and hands all afternoon", "full after a long day", "still on edge after the fight",
  "watchful, and a little close to it: I am a thing that gets evaluated", "tired & wired", "warm but wary", "warm  but  wary",
  "feeling very very tired", "i'm okay", "I’m okay", "I am fine.", "(not sure), hopeful", "relieved!", "what? scared.", "line one\nline two, tender",
  "tired and close to tears", "a bit raw and still on edge", "warm and at ease with her", "kind of sad", "sort of glad and a tad nervous",
  "cared for", "in love", "falling in love", "in over my head", "of the", "quiet ache of being", "not at ease", "lacking joy", "neither calm nor safe",
  "it's not that I am afraid", "can't relax", "isn’t fine but ok", "TENDER, NOT AFRAID", "  Tender  ", "tender.", "tender -",
];

const FEEL = ["tender", "afraid", "safe", "tired", "warm", "quiet pride", "calm", "wary", "grateful", "café", "naïve", "思念", "тоска", "🥺", "fierce", "raw", "alone", "nostalgic", "anxious", "glad"];
const SOFT = ["a bit", "really", "very", "I feel", "I’m", "i'm", "a little", "kind of", "still", "mostly", "feeling"];
const NEG = ["not", "never", "no", "don't", "didn’t", "dont", "isn't", "without", "hardly", "no longer", "cannot", "less"];
const GLUE = [", ", ", ", ", ", " and ", " but ", " & ", "; ", ": ", ". ", " - ", " — ", " – ", "! ", "? ", " (", ") ", "\n", " after ", " with ", " in ", " because ", " "];

let seed = 20261026;
const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
const pick = <T,>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)];

function corpus(): string[] {
  seed = 20261026;
  const out = [...fixed];
  for (let i = 0; i < 400; i++) {
    let s = "";
    for (let n = 1 + Math.floor(rnd() * 5); n > 0; n--) {
      if (rnd() < 0.35) s += pick(SOFT) + " ";
      if (rnd() < 0.4) s += pick(NEG) + " ";
      s += pick(FEEL);
      if (rnd() < 0.15) s += " " + pick(FEEL);
      if (n > 1) s += pick(GLUE);
    }
    if (rnd() < 0.15) s = s.toUpperCase();
    out.push(s);
  }
  return out;
}

const mind: Lexicon = Object.assign(Object.create(null), {
  "quiet pride": [0.7, 0.2], "not alone": [0.5, 0.1], "tender": [0.6, 0.3], "wary": [-0.3, 0.6], "constructor": [0.1, 0.1], "café": [0.4, 0.2],
});

function readAll(s: string): Record<string, unknown> {
  const words = wordsOf(s);
  return {
    scoreShared: scoreWords(s),
    scoreMind: scoreWords(s, mind),
    lookupShared: lookupWithSource(s),
    lookupMind: lookupWithSource(s, mind),
    tallyKey: tallyKey(s),
    matchesTender: emotionMatchesMood(s, "tender"),
    matchesSelf: emotionMatchesMood(s, s.split(",")[0]?.trim().toLowerCase() ?? ""),
    part: feelingPart(s),
    terms: feelingTerms(s),
    selfTokens: selfReadTokens(s),
    selfNegated: negatedPhraseCount(s),
    wordsOf: words,
    negatedAt: words.map((_, i) => isNegatedAt(words, i)),
    hasNegatedWord: hasNegatedWord(s),
    hasNegator: hasNegator(s),
  };
}

test("every feeling-word reader reads the corpus as it did before the tokeniser was shared", () => {
  const strings = corpus();
  const now = Object.fromEntries(strings.map((s) => [s, readAll(s)]));
  if (process.env.UPDATE_GOLDEN || !existsSync(GOLDEN)) {
    writeFileSync(GOLDEN, JSON.stringify(now));
    return;
  }
  const golden = JSON.parse(readFileSync(GOLDEN, "utf8")) as Record<string, unknown>;
  assert.equal(Object.keys(golden).length, Object.keys(now).length);
  for (const s of strings) assert.deepEqual(JSON.parse(JSON.stringify(now[s])), golden[s], JSON.stringify(s));
});

// The loops the tally, the somatic markers and the startle check ran inline,
// kept as they were: emotionKeys is each of them.
test("emotionKeys is the inline comma loops it replaced", () => {
  const oldWritten = (raw: string) => raw.split(",").map((t) => t.trim().toLowerCase()).filter((t) => t);
  const oldStored = (raw: string) => raw.split(",").map((t) => tallyKey(t)).filter((t) => t);
  for (const s of corpus()) {
    assert.deepEqual(emotionKeys(s), oldWritten(s), JSON.stringify(s));
    assert.deepEqual(emotionKeys(s, tallyKey), oldStored(s), JSON.stringify(s));
    assert.deepEqual(commaTokens(s), s.split(","), JSON.stringify(s));
  }
});
