import assert from "node:assert/strict";
import test from "node:test";

import { admitFragments, pickDreamFragments, type CandidateFragment } from "../src/daemon/dream-processing";

const frag = (id: string, entity: string): CandidateFragment => ({
  id, entity, type: "observation", score: 0.7, content: id, source: "seed",
});

test("with nothing recent, selection is the original round-robin", () => {
  const candidates = [frag("m1", "Maud"), frag("m2", "Maud"), frag("s1", "Silas"), frag("h1", "home")];
  assert.deepEqual(
    pickDreamFragments(candidates, new Set()).map((f) => f.id),
    ["m1", "s1", "h1", "m2"]
  );
});

test("recently dreamt fragments yield to fresh ones in the same group", () => {
  const candidates = [frag("m1", "Maud"), frag("m2", "Maud"), frag("s1", "Silas")];
  const picked = pickDreamFragments(candidates, new Set(["m1"]), 2).map((f) => f.id);
  assert.deepEqual(picked, ["m2", "s1"]);
});

test("a group that is all recent goes to the back of the round", () => {
  const candidates = [frag("m1", "Maud"), frag("s1", "Silas"), frag("h1", "home")];
  const picked = pickDreamFragments(candidates, new Set(["m1"]), 2).map((f) => f.id);
  assert.deepEqual(picked, ["s1", "h1"]);
});

test("nothing is excluded: narrow material still dreams, and still recurs", () => {
  const candidates = [frag("m1", "Maud"), frag("m2", "Maud")];
  const picked = pickDreamFragments(candidates, new Set(["m1", "m2"])).map((f) => f.id);
  assert.deepEqual(picked, ["m1", "m2"]);
});

test("never more than seven", () => {
  const candidates = Array.from({ length: 20 }, (_, i) => frag(`x${i}`, `e${i % 5}`));
  assert.equal(pickDreamFragments(candidates, new Set()).length, 7);
});

test("a recent fragment is never chosen while a fresh one anywhere is unpicked", () => {
  // Silas's case: group A is fresh and deep, group B holds only recent material.
  const candidates = [frag("a1", "A"), frag("a2", "A"), frag("b1", "B")];
  assert.deepEqual(
    pickDreamFragments(candidates, new Set(["b1"]), 2).map((f) => f.id),
    ["a1", "a2"]
  );
});

test("a round takes at most three from a group; the next round takes more (item 16)", () => {
  const candidates = [frag("a1", "A"), frag("a2", "A"), frag("a3", "A"), frag("a4", "A"), frag("a5", "A")];
  // Fresh a1-a3 in the first round, fresh nothing more; the two recent ones fill the places left: five in all, not three.
  assert.deepEqual(pickDreamFragments(candidates, new Set(["a4", "a5"])).map((f) => f.id), ["a1", "a2", "a3", "a4", "a5"]);
});

test("item 16 probe: 10 fragments of one entity fill the seven places (it was three)", () => {
  const ten = Array.from({ length: 10 }, (_, i) => frag(`obs-1-${i}`, "Grain"));
  assert.deepEqual(pickDreamFragments(ten, new Set()).map((f) => f.id), ten.slice(0, 7).map((f) => f.id));
  // And with recent ones among them, the fresh still come first.
  const picked = pickDreamFragments(ten, new Set(ten.slice(0, 5).map((f) => f.id))).map((f) => f.id);
  assert.deepEqual(picked, ["obs-1-5", "obs-1-6", "obs-1-7", "obs-1-8", "obs-1-9", "obs-1-0", "obs-1-1"]);
});

test("item 16 probe: two entities of five, four of them recent, make seven (it was six)", () => {
  const two = [
    ...Array.from({ length: 5 }, (_, i) => frag(`obs-1-${i}`, "Grain")),
    ...Array.from({ length: 5 }, (_, i) => frag(`obs-2-${i}`, "Maud")),
  ];
  const recent = new Set(two.slice(0, 4).map((f) => f.id));
  const picked = pickDreamFragments(two, recent);
  assert.equal(picked.length, 7);
  // Variety first: the first round is the one fresh Grain and three of Maud, and no recent one before every fresh one is in.
  assert.deepEqual(picked.slice(0, 5).map((f) => f.id), ["obs-1-4", "obs-2-0", "obs-2-1", "obs-2-2", "obs-2-3"]);
  const freshFirst = picked.map((f) => recent.has(f.id));
  assert.ok(freshFirst.indexOf(true) >= freshFirst.lastIndexOf(false), "no recent fragment before a fresh one");
});

test("two entities, all recent: still seven, the cap is per round", () => {
  const two = [
    ...Array.from({ length: 5 }, (_, i) => frag(`obs-1-${i}`, "Grain")),
    ...Array.from({ length: 5 }, (_, i) => frag(`obs-2-${i}`, "Maud")),
  ];
  assert.equal(pickDreamFragments(two, new Set(two.map((f) => f.id))).length, 7);
});

test("the first round is the original loop, exactly, when nothing is recent", () => {
  const candidates = [
    frag("a1", "A"), frag("a2", "A"), frag("a3", "A"), frag("a4", "A"),
    frag("b1", "B"), frag("c1", "C"), frag("c2", "C"),
  ];
  // Reference: the pre-novelty Step 4 loop.
  const groups: Record<string, CandidateFragment[]> = {};
  for (const f of candidates) (groups[f.entity!] ??= []).push({ ...f });
  const keys = Object.keys(groups);
  const ref: string[] = [];
  let i = 0;
  while (ref.length < 7 && i < keys.length * 3) {
    const g = groups[keys[i % keys.length]];
    if (g.length > 0) ref.push(g.shift()!.id);
    i++;
  }
  const picked = pickDreamFragments(candidates, new Set()).map((f) => f.id);
  assert.deepEqual(picked.slice(0, ref.length), ref, "the first round is the original loop");
  assert.deepEqual(picked.slice(ref.length), ["a4"], "and the place it left empty is filled (item 16)");
});

// ---- Step 3: a fragment is seen only when it is admitted (item 16a) ----------

const BAND = { min: 0.1, max: 0.62 };
const match = (id: string, score: number, source = "observation") => ({ id, score, metadata: { source, content: id, entity: "Grain" } });

test("a fragment out of band for one seed is admitted for a later seed that puts it in", () => {
  const seen = new Set<string>();
  const first = admitFragments([match("obs-1-1", 0.9), match("obs-1-2", 0.4)], BAND, seen, "first seed");
  assert.deepEqual(first.map((f) => f.id), ["obs-1-2"], "0.9 is over the band for the first seed");
  const second = admitFragments([match("obs-1-1", 0.5), match("obs-1-2", 0.5)], BAND, seen, "second seed");
  assert.deepEqual(second.map((f) => f.id), ["obs-1-1"], "0.5 puts the first one in; the second was already in");
  assert.equal(second[0].source, "second seed");
  assert.deepEqual([...seen].sort(), ["obs-1-1", "obs-1-2"]);
});

test("a fragment admitted once is not admitted again, and dreams are never admitted", () => {
  const seen = new Set<string>();
  assert.equal(admitFragments([match("obs-1-1", 0.3)], BAND, seen, "a").length, 1);
  assert.equal(admitFragments([match("obs-1-1", 0.3)], BAND, seen, "b").length, 0);
  assert.equal(admitFragments([match("dream-4", 0.3, "dream"), match("obs-1-9", 0.3, "dream")], BAND, seen, "c").length, 0);
  assert.equal(seen.has("dream-4"), false);
});
