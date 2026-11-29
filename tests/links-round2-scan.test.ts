/**
 * Links round 2, item 2: the name scanner (src/memory/name-scan.ts). Pure: no database, no model. Every skip rule, the longest
 * match, word boundaries, aliases, the bounds, and the fingerprint the night pass uses to see that the names changed.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { buildNameScanner, nameSetHash, scanNames, type ScanThing } from "../src/memory/name-scan";

const TOVA: ScanThing = { id: 1, name: "Tova" };
const KEEP = (extra: ScanThing[] = []): ScanThing[] => [TOVA, { id: 2, name: "Sorrel", aliases: ["Rilla"] }, ...extra];
const ids = (text: string, things: readonly ScanThing[]): number[] => scanNames(things, text).things.map((h) => h.id);

test("a name is found apart from case, and a thing is counted once per time it is named", () => {
  const r = scanNames(KEEP(), "tova came; TOVA left. Then Tova slept.");
  assert.deepEqual(r.things.map((h) => [h.id, h.count, h.names]), [[1, 3, ["Tova"]]]);
  assert.deepEqual(r.skipped, []);
});

test("an alias finds its thing, and the names the text used are said", () => {
  const r = scanNames(KEEP(), "Rilla laughed, and Sorrel too.");
  assert.deepEqual(r.things.map((h) => [h.id, h.count, h.names]), [[2, 2, ["Rilla", "Sorrel"]]]);
});

test("a name inside a longer word is not a match; a possessive, a comma and a hyphen are boundaries", () => {
  assert.deepEqual(ids("Tovaland, saltova and Tovaanne are not her.", KEEP()), []);
  assert.deepEqual(ids("Tova's hat", KEEP()), [1]);
  assert.deepEqual(ids("Tova, who", KEEP()), [1]);
  assert.deepEqual(ids("(Tova)", KEEP()), [1]);
  assert.deepEqual(ids("Tova-Ann", KEEP()), [1]);
  assert.deepEqual(ids("xTova", KEEP()), []);
  assert.deepEqual(ids("Tova_two", KEEP()), []);
  // A name of one language's letters is not found inside another word of the same script, accents included.
  assert.deepEqual(ids("Marýland and Tova", KEEP()), [1]);
});

test("a curly apostrophe is the plain one, and white space inside a name may be a line break", () => {
  const things: ScanThing[] = [{ id: 7, name: "Tova O'Hara" }];
  assert.deepEqual(ids("It was Tova O’Hara.", things), [7]);
  assert.deepEqual(ids("It was Tova\n  O'Hara.", things), [7]);
});

test("composed and decomposed accents are the same name, in the name, an alias and the text", () => {
  const composed = "José";
  const decomposed = "José";
  assert.notEqual(composed, decomposed);
  assert.deepEqual(ids(`We met ${decomposed} today.`, [{ id: 3, name: composed }]), [3], "a decomposed text, a composed name");
  assert.deepEqual(ids(`We met ${composed} today.`, [{ id: 3, name: decomposed }]), [3], "a composed text, a decomposed name");
  assert.deepEqual(ids(`We met ${decomposed} today.`, [{ id: 3, name: "Joe", aliases: [composed] }]), [3], "an alias");
  assert.deepEqual(ids(`We met ${decomposed}s today.`, [{ id: 3, name: composed }]), [], "and the accent is still part of the word: Josés is not José");
  assert.equal(nameSetHash([{ id: 3, name: composed }]), nameSetHash([{ id: 3, name: decomposed }]), "one fingerprint for both");
});

test("a name that ends in something that is not a letter is bounded on the letter side only", () => {
  const things: ScanThing[] = [{ id: 3, name: "C++ Builder" }, { id: 4, name: "Node.js" }];
  assert.deepEqual(ids("we use c++ builder daily", things), [3]);
  assert.deepEqual(ids("we use Node.js, and more", things), [4]);
  assert.deepEqual(ids("we use xnode.js", things), []);
});

test("the longer name wins its span: Tova inside Tova Ann is not counted", () => {
  const things: ScanThing[] = [TOVA, { id: 5, name: "Tova Ann" }];
  const r = scanNames(things, "Tova Ann came, and Tova stayed.");
  assert.deepEqual(r.things.map((h) => [h.id, h.count]), [[5, 1], [1, 1]]);
  // Said in the other order of the names the thing was given: the same.
  const flipped = scanNames([...things].reverse(), "Tova Ann came, and Tova stayed.");
  assert.deepEqual(flipped.things.map((h) => [h.id, h.count]).sort(), [[1, 1], [5, 1]]);
  // A longer name that contains the shorter one in its middle holds the span too.
  const mid: ScanThing[] = [{ id: 1, name: "York" }, { id: 2, name: "New York City" }];
  assert.deepEqual(ids("in New York City today", mid), [2]);
});

test("two names that only overlap are both counted", () => {
  const things: ScanThing[] = [{ id: 5, name: "Tova Ann" }, { id: 6, name: "Ann Lee" }];
  assert.deepEqual(ids("Tova Ann Lee", things).sort(), [5, 6]);
});

test("short: under three letters is skipped, with its reason, and never linked", () => {
  const things: ScanThing[] = [{ id: 1, name: "Al" }, { id: 2, name: "J.R." }, { id: 3, name: "R2D2" }, { id: 4, name: "Bea" }, { id: 8, name: "X" }];
  const r = scanNames(things, "Al met J.R. and R2D2, and Bea, and X.");
  assert.deepEqual(r.things.map((h) => h.id), [4], "three letters is long enough");
  assert.deepEqual(r.skipped.map((s) => [s.name, s.reason, s.count]), [["Al", "short", 1], ["J.R.", "short", 1], ["R2D2", "short", 1], ["X", "short", 1]]);
});

test("common: a common English word is skipped, a phrase is common only if the whole phrase is", () => {
  const things: ScanThing[] = [{ id: 1, name: "Hope" }, { id: 2, name: "Hope Street" }, { id: 3, name: "Orchard" }];
  const r = scanNames(things, "Hope Street, and hope, and Orchard.");
  assert.deepEqual(r.things.map((h) => h.id), [2, 3], "Hope Street is a name though both its words are common, and Orchard is not on the list");
  assert.deepEqual(r.skipped.map((s) => [s.name, s.reason, s.count]), [["Hope", "common", 1]], "the Hope inside Hope Street is not counted at all");
  // The list is the cue's, and can be given.
  const mine = scanNames([{ id: 9, name: "Orchard" }], "an orchard", { common: new Set(["orchard"]) });
  assert.deepEqual([mine.things, mine.skipped.map((s) => s.reason)], [[], ["common"]]);
  // Compared as the cue compares: a possessive of a common word, and an accent, count.
  assert.equal(buildNameScanner([{ id: 1, name: "Hope's" }]).skips[0]?.reason, "common");
});

test("shared: a name or an alias that two live things hold is skipped, for each of them", () => {
  const things: ScanThing[] = [
    { id: 1, name: "Robin Lusk", aliases: ["Robin"] },
    { id: 2, name: "Robin Bryce", aliases: ["robin"] },
    { id: 3, name: "Tova", aliases: ["Robin Lusk"] },
  ];
  const r = scanNames(things, "Robin came, and Robin Lusk left, and Robin Bryce too.");
  assert.deepEqual(r.things.map((h) => h.id), [2], "only Robin Bryce is held by one thing alone");
  assert.deepEqual(r.skipped.map((s) => [s.name, s.reason, s.count]), [["Robin", "shared", 1], ["Robin Lusk", "shared", 1]]);
  // The same thing holding a name twice (as its name and an alias) is not shared with itself.
  assert.deepEqual(ids("Tova Ann", [{ id: 1, name: "Tova Ann", aliases: ["tova ann"] }]), [1]);
});

test("self: the mind's own thing is skipped, by every name it has, only when it is given as the self", () => {
  const things: ScanThing[] = [{ id: 10, name: "Odessa", aliases: ["Dessy"], self: true }, TOVA];
  const r = scanNames(things, "Odessa and Dessy and Tova.");
  assert.deepEqual(r.things.map((h) => h.id), [TOVA.id]);
  assert.deepEqual(r.skipped.map((s) => [s.name, s.reason]), [["Odessa", "self"], ["Dessy", "self"]]);
  // No anchor, no skip: a scanner never guesses the self.
  const unanchored = scanNames([{ id: 10, name: "Odessa" }, TOVA], "Odessa and Tova.");
  assert.deepEqual(unanchored.things.map((h) => h.id), [10, TOVA.id]);
  assert.deepEqual(unanchored.skipped, []);
});

test("the skips a scanner holds are listed with their reason and their things, whatever a text says", () => {
  const sc = buildNameScanner([{ id: 1, name: "Al" }, { id: 2, name: "Hope" }, { id: 3, name: "Zed Zed", aliases: ["Pim"] }, { id: 4, name: "Pim" }, { id: 5, name: "Ivo Quarrel", self: true }]);
  assert.deepEqual(sc.skips.map((s) => [s.name, s.reason, s.things]), [
    ["Al", "short", [1]], ["Hope", "common", [2]], ["Ivo Quarrel", "self", [5]], ["Pim", "shared", [3, 4]],
  ]);
  assert.equal(sc.kept, 1, "Zed Zed is the one name left to match");
});

test("a skipped name is tried in the order short, common, shared, self", () => {
  const sc = buildNameScanner([{ id: 1, name: "Ed", self: true }, { id: 2, name: "Hope", self: true }, { id: 3, name: "Hope" }]);
  assert.deepEqual(sc.skips.map((s) => [s.name, s.reason]), [["Ed", "short"], ["Hope", "common"]]);
});

test("a longer skipped name still takes its span from a shorter one that would link", () => {
  // Will Harrow is held by two things; Harrow alone is one thing's. Inside "Will Harrow" it is not Harrow's.
  const things: ScanThing[] = [{ id: 1, name: "Harrow" }, { id: 2, name: "Will Harrow" }, { id: 3, name: "Will Harrow", aliases: [] }];
  const r = scanNames(things, "Will Harrow came. Harrow left.");
  assert.deepEqual(r.things.map((h) => [h.id, h.count]), [[1, 1]]);
  assert.deepEqual(r.skipped.map((s) => [s.name, s.reason, s.count]), [["Will Harrow", "shared", 1]]);
});

test("empty, blank and odd input is nothing, not an error", () => {
  const sc = buildNameScanner(KEEP([{ id: 9, name: "   " }]));
  assert.deepEqual(sc.scan(""), { things: [], skipped: [] });
  assert.deepEqual(sc.scan("  \n\t "), { things: [], skipped: [] });
  assert.deepEqual(buildNameScanner([]).scan("Tova"), { things: [], skipped: [] });
  assert.deepEqual(sc.scan("\u{1F600} Tova \u{1F600}").things.map((h) => h.id), [1]);
});

test("the fingerprint follows the names: a new thing, a new alias, a rename and the anchor change it; the order of things does not", () => {
  const base: ScanThing[] = [TOVA, { id: 2, name: "Sorrel", aliases: ["Rilla"] }];
  const h = nameSetHash(base);
  assert.equal(nameSetHash([...base].reverse()), h, "order is not a change");
  assert.equal(nameSetHash([{ id: 2, name: "sorrel ", aliases: [" RILLA"] }, TOVA]), h, "case and spacing are not a change");
  assert.notEqual(nameSetHash([...base, { id: 3, name: "Rusty" }]), h, "a new thing");
  assert.notEqual(nameSetHash([TOVA, { id: 2, name: "Sorrel", aliases: ["Rilla", "KC"] }]), h, "a new alias");
  assert.notEqual(nameSetHash([TOVA, { id: 2, name: "Sorrel Lusk", aliases: ["Rilla"] }]), h, "a rename");
  assert.notEqual(nameSetHash([TOVA, { id: 2, name: "Sorrel", aliases: [] }]), h, "an alias gone");
  assert.notEqual(nameSetHash([{ ...TOVA, self: true }, base[1]]), h, "the anchor moved");
  assert.equal(buildNameScanner(base).hash, h);
});

test("bounds: a 50,000 character text against 1,000 things is fast, and one scanner serves many texts", () => {
  const things: ScanThing[] = [];
  for (let i = 0; i < 1000; i++) things.push({ id: i + 1, name: `Zorbel${i}Quast`, aliases: [`Wimblo ${i} Brack`, `Pip${i}ent`] });
  const started = Date.now();
  const sc = buildNameScanner(things);
  const built = Date.now() - started;
  const filler = "the quick brown fox jumps over the lazy dog and Wimblo 17 Brack walks home with Zorbel999Quast; ";
  const text = filler.repeat(Math.ceil(50_000 / filler.length)).slice(0, 50_000);
  assert.equal(text.length, 50_000);
  const t0 = Date.now();
  const r = sc.scan(text);
  const took = Date.now() - t0;
  assert.ok(r.things.some((h) => h.id === 18) && r.things.some((h) => h.id === 1000), "the two things the text names");
  assert.ok(built < 1500, `built in ${built} ms`);
  assert.ok(took < 1500, `scanned in ${took} ms`);
  // Many rows, one scanner: a thousand short texts.
  const t1 = Date.now();
  for (let i = 0; i < 1000; i++) sc.scan(`row ${i}: Pip${i % 1000}ent said hello`);
  assert.ok(Date.now() - t1 < 1500, "a thousand rows");
});
