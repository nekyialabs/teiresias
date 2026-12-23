/**
 * Sleep wave P2: the night links decider (src/daemon/link-decider.ts). Pure:
 * table tests for each kind, each boundary, and each embedding model's bars.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  decideLink, hasNegationCue, hasResolveCue, linkFeatures, wordOverlap, LINK_DECIDER_VERSION, type LinkFeatures,
} from "../src/daemon/link-decider";
import { BASELINE_THRESHOLDS, WORKERS_THRESHOLDS } from "../src/shared/thresholds";
import { LINK_OFFER_CONFIDENCE } from "../src/shared/constants";

const G = BASELINE_THRESHOLDS;

/** Features with nothing remarkable, to vary one at a time. */
const base = (over: Partial<LinkFeatures> = {}): LinkFeatures => ({
  cosine: 0.5, sameEntity: false, gapDays: 3, supersedeRelation: false, overlap: 0,
  contradictionSignal: false, resolveCue: false, negationMismatch: false, ...over,
});

test("the version stamped on the judgments is v4 (audit 5: a negated resolve cue is no cue; round 2: within its clause)", () => {
  assert.equal(LINK_DECIDER_VERSION, "v4");
});

test("the same features give the same answer, every time", () => {
  const f = base({ cosine: 0.8, sameEntity: true, overlap: 0.3 });
  assert.deepEqual(decideLink(f, G), decideLink({ ...f }, G));
});

test("rule 1: a supersede relation is a contradicts at 0.9, whatever else holds", () => {
  const d = decideLink(base({ supersedeRelation: true, cosine: 0.1 }), G);
  assert.equal(d.kind, "contradicts");
  assert.equal(d.confidence, 0.9);
  // It wins over a restatement too.
  assert.equal(decideLink(base({ supersedeRelation: true, cosine: 0.95, overlap: 0.9 }), G).kind, "contradicts");
});

test("rule 2: restates needs cosine at the restates bar and half the words shared; confidence 0.6 + overlap / 4", () => {
  const at = decideLink(base({ cosine: G.linkRestates, overlap: 0.5 }), G);
  assert.deepEqual([at.kind, at.confidence], ["restates", 0.73]);
  assert.equal(decideLink(base({ cosine: G.linkRestates, overlap: 1 }), G).confidence, 0.85);
  // One step under either boundary is not a restatement.
  assert.notEqual(decideLink(base({ cosine: G.linkRestates - 0.001, overlap: 0.5 }), G).kind, "restates");
  assert.notEqual(decideLink(base({ cosine: G.linkRestates, overlap: 0.499 }), G).kind, "restates");
});

test("rule 3: resolves needs the cue in the newer memory, the continues bar, and the same entity or 0.15 of the words", () => {
  const f = base({ cosine: G.linkContinues, resolveCue: true, sameEntity: true });
  const d = decideLink(f, G);
  assert.equal(d.kind, "resolves");
  assert.equal(d.confidence, 0.7);
  assert.equal(decideLink({ ...f, sameEntity: false, overlap: 0.15 }, G).kind, "resolves");
  assert.notEqual(decideLink({ ...f, sameEntity: false, overlap: 0.149 }, G).kind, "resolves");
  assert.notEqual(decideLink({ ...f, cosine: G.linkContinues - 0.001 }, G).kind, "resolves");
  assert.notEqual(decideLink({ ...f, resolveCue: false }, G).kind, "resolves");
  assert.equal(decideLink({ ...f, overlap: 1 }, G).confidence, 0.9, "capped at 0.9");
});

test("rule 4: continues needs the bar, the same entity or 0.2 of the words, and a gap from 1 hour to 60 days", () => {
  const f = base({ cosine: G.linkContinues, sameEntity: true, gapDays: 3 });
  const d = decideLink(f, G);
  assert.equal(d.kind, "continues");
  assert.ok(d.confidence >= LINK_OFFER_CONFIDENCE, "a continues that passes its rule is worth offering");
  assert.equal(decideLink({ ...f, sameEntity: false, overlap: 0.2 }, G).kind, "continues");
  assert.equal(decideLink({ ...f, sameEntity: false, overlap: 0.199 }, G).kind, "unrelated");
  assert.equal(decideLink({ ...f, cosine: G.linkContinues - 0.001 }, G).kind, "unrelated");
  // The gap, at each end.
  assert.equal(decideLink({ ...f, gapDays: 1 / 24 }, G).kind, "continues");
  assert.equal(decideLink({ ...f, gapDays: 1 / 24 - 0.001 }, G).kind, "unrelated");
  assert.equal(decideLink({ ...f, gapDays: 60 }, G).kind, "continues");
  assert.equal(decideLink({ ...f, gapDays: 60.01 }, G).kind, "unrelated");
});

test("continues is more confident the more words it shares, and never past 0.85", () => {
  const low = decideLink(base({ cosine: G.linkContinues, sameEntity: true, overlap: 0.2 }), G).confidence;
  const high = decideLink(base({ cosine: 0.87, sameEntity: true, overlap: 0.45 }), G).confidence;
  assert.ok(high > low);
  assert.ok(decideLink(base({ cosine: 0.879, sameEntity: true, overlap: 0.49 }), G).confidence <= 0.85);
});

test("rule 4: a contradicts at 0.55 needs the contradiction signal, the same entity and exactly one negation; it is kept, never offered", () => {
  const f = base({ cosine: 0.7, sameEntity: true, contradictionSignal: true, negationMismatch: true });
  const d = decideLink(f, G);
  assert.deepEqual([d.kind, d.confidence], ["contradicts", 0.55]);
  assert.ok(d.confidence < LINK_OFFER_CONFIDENCE);
  assert.equal(decideLink({ ...f, sameEntity: false }, G).kind, "unrelated");
  assert.equal(decideLink({ ...f, negationMismatch: false }, G).kind, "unrelated");
  assert.equal(decideLink({ ...f, contradictionSignal: false }, G).kind, "unrelated");
});

test("rule order: restates before resolves before contradicts before continues", () => {
  const all = base({ cosine: 0.9, overlap: 0.6, sameEntity: true, resolveCue: true, contradictionSignal: true, negationMismatch: true });
  assert.equal(decideLink(all, G).kind, "restates");
  assert.equal(decideLink({ ...all, overlap: 0.4 }, G).kind, "resolves");
  // Item 15: a close pair of one entity where exactly one says not is a disagreement, not a continuation.
  assert.equal(decideLink({ ...all, overlap: 0.4, resolveCue: false }, G).kind, "contradicts");
  // Without the negation mismatch it is the continuation it always was.
  assert.equal(decideLink({ ...all, overlap: 0.4, resolveCue: false, negationMismatch: false }, G).kind, "continues");
});

test("item 15: same entity, cosine 0.90, two days apart, one side negated is a contradiction, on either model's bars", () => {
  const newer = "The oak gate does not stick any more after the planing.";
  const older = "The oak gate sticks in the damp and needs a shoulder to open.";
  for (const bars of [BASELINE_THRESHOLDS, WORKERS_THRESHOLDS]) {
    const f = linkFeatures({ cosine: 0.9, sameEntity: true, gapDays: 2, supersedeRelation: false, newerText: newer, olderText: older, bars });
    assert.equal(f.negationMismatch, true);
    assert.equal(f.contradictionSignal, true);
    const d = decideLink(f, bars);
    assert.deepEqual([d.kind, d.confidence], ["contradicts", 0.55]);
    // The same pair with no negation on either side continues, as before.
    const plain = linkFeatures({ cosine: 0.9, sameEntity: true, gapDays: 2, supersedeRelation: false, newerText: "The oak gate swings freely after the planing.", olderText: older, bars });
    assert.equal(decideLink(plain, bars).kind, "continues");
  }
});

test("anything else is unrelated, at confidence 0, and says why in numbers", () => {
  const d = decideLink(base({ cosine: 0.4, overlap: 0.1 }), G);
  assert.deepEqual([d.kind, d.confidence], ["unrelated", 0]);
  assert.match(d.why, /likeness 0\.40/);
});

test("each embedding model is held to its own bars", () => {
  // 0.55 is a continues for a Workers mind (bar 0.50) and nothing at the baseline (bar 0.72).
  const f = base({ cosine: 0.55, sameEntity: true });
  assert.equal(decideLink(f, WORKERS_THRESHOLDS).kind, "continues");
  assert.equal(decideLink(f, BASELINE_THRESHOLDS).kind, "unrelated");
  // The restates bars: Workers 0.80, baseline 0.88.
  for (const [th, cos] of [[WORKERS_THRESHOLDS, 0.80], [BASELINE_THRESHOLDS, 0.88]] as const) {
    assert.equal(decideLink(base({ cosine: cos, overlap: 0.5 }), th).kind, "restates", `at ${cos}`);
    assert.notEqual(decideLink(base({ cosine: cos - 0.01, overlap: 0.5 }), th).kind, "restates", `under ${cos}`);
  }
});

test("why never quotes a memory: it holds numbers and plain words only", () => {
  const f = linkFeatures({
    cosine: 0.8, sameEntity: true, gapDays: 2, supersedeRelation: false,
    newerText: "The secret garden code is rowan 4471 and I fixed the gate", olderText: "The secret garden code is rowan 4471",
    bars: G,
  });
  for (const th of [G, WORKERS_THRESHOLDS]) {
    const why = decideLink(f, th).why;
    assert.doesNotMatch(why, /secret|garden|rowan|4471/);
  }
});

test("features: overlap is the Jaccard of the content words, stop words and numbers left out", () => {
  assert.equal(wordOverlap("the rowan by the gate", "the rowan by the gate"), 1);
  assert.equal(wordOverlap("rowan gate", "rowan fence"), 1 / 3);
  assert.equal(wordOverlap("and the of", "the of and"), 0, "only stop words");
  assert.equal(wordOverlap("2026 4471", "2026 4471"), 0, "numbers are not words");
  assert.equal(wordOverlap("", "rowan"), 0);
});

test("features: the cues", () => {
  for (const yes of ["It is resolved", "we sorted it out", "I figured out the label", "fixed the gate", "Sorted out."]) assert.ok(hasResolveCue(yes), yes);
  for (const no of ["unresolved matters", "the fixture", "prefixed"]) assert.ok(!hasResolveCue(no), no);
  for (const yes of ["I will not go", "never again", "no longer true", "she stopped", "it isn't so", "didn't happen"]) assert.ok(hasNegationCue(yes), yes);
  for (const no of ["knot", "nothing happened", "notable", "the stoppage"]) assert.ok(!hasNegationCue(no), no);
});

test("linkFeatures: contradictionSignal reads the model's bar, negationMismatch is exactly one side", () => {
  const mk = (cosine: number, newerText: string, olderText: string, bars = G) =>
    linkFeatures({ cosine, sameEntity: true, gapDays: 1, supersedeRelation: false, newerText, olderText, bars });
  assert.equal(mk(0.80, "a", "b").contradictionSignal, true);
  assert.equal(mk(0.79, "a", "b").contradictionSignal, false);
  assert.equal(mk(0.65, "a", "b", WORKERS_THRESHOLDS).contradictionSignal, true, "Workers' bar is 0.62");
  assert.equal(mk(0.8, "it is not", "it is").negationMismatch, true);
  assert.equal(mk(0.8, "it is not", "it is never").negationMismatch, false, "both");
  assert.equal(mk(0.8, "it is", "it was").negationMismatch, false, "neither");
});

test("audit 5, finding 3: a negated resolve cue is no cue, so \"still not fixed\" is never offered as settled", () => {
  const bars = { ...BASELINE_THRESHOLDS, linkContinues: 0.6, linkRestates: 0.85, contradictionSimilarity: 0.8 };
  const pairs: Array<[string, string]> = [
    ["The leak under the sink is still not fixed.", "The leak under the sink started dripping again."],
    ["I never figured out why the build breaks.", "The build breaks every Tuesday morning."],
    ["Nothing is resolved with Ines yet.", "Ines and I argued about the move."],
    ["It hasn't been sorted out.", "The boiler is making that noise."],
  ];
  for (const [newer, older] of pairs) {
    assert.equal(hasResolveCue(newer), false, newer);
    const f = linkFeatures({ cosine: 0.7, sameEntity: true, gapDays: 2, supersedeRelation: false, newerText: newer, olderText: older, bars });
    assert.notEqual(decideLink(f, bars).kind, "resolves", newer);
  }
  for (const t of ["We fixed the leak at last.", "Resolved: the build was the cache.", "I'm not sure, but I think we fixed it.", "Figured it out!"]) {
    assert.equal(hasResolveCue(t), true, t);
  }
});

test("round 2, links finding 1 (v4): a negation in an earlier sentence or clause does not cancel a later fix", () => {
  const bars = { ...BASELINE_THRESHOLDS, linkContinues: 0.6, linkRestates: 0.85, contradictionSimilarity: 0.8 };
  const settled = [
    "The heater wasn't working yesterday. Fixed it this morning.",
    "No longer stuck: figured it out.",
    "I couldn't sleep, so I fixed the shelf.",
    "It did not start at first. Sorted it out after lunch.",
    "It wasn't easy - fixed it anyway.",
    "Not quick — but resolved.",
  ];
  for (const newer of settled) assert.equal(hasResolveCue(newer), true, newer);
  // The audit's pair: the heater, offered as settled again.
  const f = linkFeatures({
    cosine: 0.85, sameEntity: true, gapDays: 1, supersedeRelation: false, bars,
    newerText: "The heater was not working yesterday. Fixed it this morning.", olderText: "The heater in the hall is broken.",
  });
  assert.equal(decideLink(f, bars).kind, "resolves");
  // Within one clause a negation still cancels, a word's own hyphen included.
  for (const no of ["Still not fixed.", "Never figured it out.", "It hasn't been sorted out.", "It's not half-fixed.", "not yet fixed"]) {
    assert.equal(hasResolveCue(no), false, no);
  }
});
