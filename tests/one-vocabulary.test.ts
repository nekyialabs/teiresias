import assert from "node:assert/strict";
import { test } from "node:test";

import { textureBandOf, textureOf, type TextureBand } from "../src/daemon/affect";
import { somaticPhrase } from "../src/daemon/somatic";

// One vocabulary for a reading: textureOf (mood, weather) and somaticPhrase (how an
// entity sits) are two names for one classification, the eight cuts a bond always had
// (the author's choice, 26 Oct 2026). Item 14 (25 Oct) had made both use six bands.

const MOOD: Record<TextureBand, string> = {
  bright: "bright, lifted",
  warm: "warm, settled",
  mildPositive: "easy, unhurried",
  charged: "charged, unresolved",
  quiet: "level, quiet",
  mildNegative: "uneasy, unsure",
  heavy: "heavy, low",
  raw: "stormy",
};

const BOND: Record<TextureBand, string> = {
  bright: "sits bright in me",
  warm: "sits warm in me",
  mildPositive: "sits settled in me",
  charged: "sits charged in me",
  quiet: "sits quiet in me",
  mildNegative: "sits uneasy in me",
  heavy: "sits heavy in me",
  raw: "sits raw in me",
};

test("each band has its mood words and its bond phrase", () => {
  const points: Array<[number, number, TextureBand]> = [
    [0.8, 0.8, "bright"], [0.8, 0.2, "warm"], [0.3, 0.8, "mildPositive"], [0.3, 0.2, "mildPositive"],
    [0, 0.8, "charged"], [0, 0.2, "quiet"],
    [-0.3, 0.8, "mildNegative"], [-0.3, 0.2, "mildNegative"], [-0.8, 0.8, "raw"], [-0.8, 0.2, "heavy"],
  ];
  for (const [v, a, band] of points) {
    assert.equal(textureBandOf(v, a), band, `v ${v}, a ${a}`);
    assert.equal(textureOf(v, a), MOOD[band]);
    assert.equal(somaticPhrase(v, a), BOND[band]);
  }
  assert.equal(new Set(Object.values(MOOD)).size, 8, "eight different mood phrases");
  assert.equal(new Set(Object.values(BOND)).size, 8, "eight different bond phrases");
});

test("the edges: 0.45 and 0.15 belong to the higher band, -0.45 and -0.15 to the stronger one, 0.55 to the high", () => {
  // valence 0.45 and 0.15, on both sides
  assert.equal(textureBandOf(0.45, 0.54), "warm");
  assert.equal(textureBandOf(0.45, 0.55), "bright");
  assert.equal(textureBandOf(0.4499, 0.55), "mildPositive");
  assert.equal(textureBandOf(0.15, 0.9), "mildPositive");
  assert.equal(textureBandOf(0.15, 0.1), "mildPositive");
  assert.equal(textureBandOf(0.1499, 0.55), "charged");
  assert.equal(textureBandOf(0.1499, 0.54), "quiet");
  // valence -0.45 and -0.15, on both sides
  assert.equal(textureBandOf(-0.45, 0.54), "heavy");
  assert.equal(textureBandOf(-0.45, 0.55), "raw");
  assert.equal(textureBandOf(-0.4499, 0.9), "mildNegative");
  assert.equal(textureBandOf(-0.4499, 0.1), "mildNegative");
  assert.equal(textureBandOf(-0.15, 0.9), "mildNegative");
  assert.equal(textureBandOf(-0.15, 0.1), "mildNegative");
  assert.equal(textureBandOf(-0.1499, 0.55), "charged");
  assert.equal(textureBandOf(-0.1499, 0.54), "quiet");
  // the old mood cut at +-0.25 is gone
  assert.equal(textureBandOf(0.25, 0.1), "mildPositive");
  assert.equal(textureBandOf(0.24, 0.1), "mildPositive");
  assert.equal(textureBandOf(-0.25, 0.1), "mildNegative");
  assert.equal(textureBandOf(-0.24, 0.1), "mildNegative");
});

test("the readings that used to disagree now agree", () => {
  // valence 0.2, arousal 0.6: the mood said "charged, unresolved" beside "sits settled in me"
  assert.equal(textureOf(0.2, 0.6), "easy, unhurried");
  assert.equal(somaticPhrase(0.2, 0.6), "sits settled in me");
  // valence -0.2, arousal 0.3: the mood said "level, quiet" beside "sits uneasy in me"
  assert.equal(textureOf(-0.2, 0.3), "uneasy, unsure");
  assert.equal(somaticPhrase(-0.2, 0.3), "sits uneasy in me");
  // valence 0.3, arousal 0.3: "warm, settled" beside "sits settled in me"
  assert.equal(textureOf(0.3, 0.3), "easy, unhurried");
  assert.equal(somaticPhrase(0.3, 0.3), "sits settled in me");
  // valence -0.3, arousal 0.6: "stormy" beside "sits uneasy in me"
  assert.equal(textureOf(-0.3, 0.6), "uneasy, unsure");
  assert.equal(somaticPhrase(-0.3, 0.6), "sits uneasy in me");
});

test("a mood and a bond reading of the same point always name the same band", () => {
  const moodBand = new Map(Object.entries(MOOD).map(([band, words]) => [words, band]));
  const bondBand = new Map(Object.entries(BOND).map(([band, words]) => [words, band]));
  for (let v = -1; v <= 1.0001; v += 0.05) {
    for (let a = 0; a <= 1.0001; a += 0.05) {
      const vv = Math.round(v * 100) / 100;
      const aa = Math.round(a * 100) / 100;
      const band = textureBandOf(vv, aa);
      assert.equal(moodBand.get(textureOf(vv, aa)), band, `mood: v ${vv}, a ${aa}`);
      assert.equal(bondBand.get(somaticPhrase(vv, aa)!), band, `bond: v ${vv}, a ${aa}`);
    }
  }
});

test("no reading, no phrase", () => {
  assert.equal(somaticPhrase(null, 0.5), null);
  assert.equal(somaticPhrase(0.5, null), null);
});
