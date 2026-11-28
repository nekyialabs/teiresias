/**
 * The name scanner's per-mind allow list (a name that is a common English word, kept on purpose, with a case rule) and the hyphen
 * fixes. Pure: no database. The words are invented: Wren, Orrin, Bramble.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { buildNameScanner, nameKey, nameSetHash, parseNameAllow, scanNames, type AllowedName, type ScanThing } from "../src/memory/name-scan";

const COMMON = new Set(["aware", "bramble", "clock", "mind", "socket", "watch", "lantern", "server"]);
const scan = (things: readonly ScanThing[], text: string, allow: readonly AllowedName[] = []) => scanNames(things, text, { common: COMMON, allow });
const ids = (things: readonly ScanThing[], text: string, allow: readonly AllowedName[] = []): number[] => scan(things, text, allow).things.map((h) => h.id);

const AWARE: ScanThing = { id: 1, name: "Aware" };
const WREN: ScanThing = { id: 2, name: "Wren" };

// ---------------------------------------------------------------------------
// The allow list
// ---------------------------------------------------------------------------

test("without an allow list a common name is skipped, as it was", () => {
  const r = scan([AWARE, WREN], "Aware and aware, with Wren.");
  assert.deepEqual(r.things.map((h) => h.id), [2]);
  assert.deepEqual(r.skipped, [{ name: "Aware", reason: "common", count: 2 }]);
});

test("rule any: the name is matched in any case", () => {
  const r = scan([AWARE, WREN], "Aware and aware and AWARE.", [{ name: "Aware", case: "any" }]);
  assert.deepEqual(r.things.map((h) => [h.id, h.count]), [[1, 3]]);
  assert.deepEqual(r.skipped, []);
});

test("rule capital: only where the text has a capital first letter; the lower-case word is not counted, not even as a skip", () => {
  const allow: AllowedName[] = [{ name: "aware", case: "capital" }];
  const r = scan([AWARE, WREN], "I was aware of it. Aware came in. She is AWARE. Wren stayed, aware.", allow);
  assert.deepEqual(r.things.map((h) => [h.id, h.count]), [[1, 2], [2, 1]]);
  assert.deepEqual(r.skipped, []);
  assert.deepEqual(ids([AWARE], "just aware, all day", allow), []);
});

test("rule capital: the capital is read from the original text across a line break, a run of spaces, a curly apostrophe and a letter that changes length when folded", () => {
  const allow: AllowedName[] = [{ name: "Aware", case: "capital" }];
  const upper = "İstanbul ’s\n\n   Aware now";
  const lower = "İstanbul ’s\n\n   aware now";
  assert.deepEqual(ids([AWARE], upper, allow), [1]);
  assert.deepEqual(ids([AWARE], lower, allow), []);
  // The start of the text, after a line break, and after a curly-quoted name.
  assert.deepEqual(ids([AWARE], "Aware\nWren’s\naware", allow), [1]);
  assert.deepEqual(ids([AWARE], "x\r\n\r\nAware", allow), [1]);
  assert.deepEqual(ids([AWARE], "x\r\n\r\naware", allow), []);
  // A name that is several words, split by a line break in the text, is still one match, and its first letter is the one checked.
  const server: ScanThing = { id: 3, name: "Lantern Server" };
  const phrase: AllowedName[] = [{ name: "Lantern Server", case: "capital" }];
  const common = new Set([...COMMON, "lantern server"]);
  const of = (text: string): number[] => scanNames([server], text, { common, allow: phrase }).things.map((h) => h.id);
  assert.deepEqual(of("in the Lantern\n Server today"), [3]);
  assert.deepEqual(of("in the lantern\n Server today"), []);
});

test("a curly apostrophe inside an allowed name still matches, and its capital is read", () => {
  const thing: ScanThing = { id: 4, name: "Mind's Eye" };
  const allow: AllowedName[] = [{ name: "Mind’s Eye", case: "capital" }];
  const common = new Set([...COMMON, "mind's eye"]);
  const of = (text: string): number[] => scanNames([thing], text, { common, allow }).things.map((h) => h.id);
  assert.deepEqual(of("the Mind’s Eye opened"), [4]);
  assert.deepEqual(of("the mind's eye opened"), []);
  assert.deepEqual(of("the Mind's\n eye opened"), [4]);
});

test("an allowed name skips the common reason only: short, shared and self still apply", () => {
  const allow: AllowedName[] = [{ name: "Aware", case: "any" }, { name: "Mind", case: "any" }, { name: "Ox", case: "any" }];
  const common = new Set(["aware", "mind", "ox"]);
  const things: ScanThing[] = [
    { id: 1, name: "Aware", self: true },
    { id: 2, name: "Mind" }, { id: 3, name: "Mind" },
    { id: 4, name: "Ox" },
  ];
  const sc = buildNameScanner(things, { common, allow });
  assert.deepEqual(sc.skips.map((s) => [s.name, s.reason]), [["Aware", "self"], ["Mind", "shared"], ["Ox", "short"]]);
  assert.equal(sc.kept, 0);
  assert.deepEqual(sc.allowed, []);
});

test("an allowed name is listed as kept, with its rule; a name allowed but not common is not listed", () => {
  const sc = buildNameScanner([AWARE, WREN], { common: COMMON, allow: [{ name: "Aware", case: "capital" }, { name: "Wren", case: "any" }] });
  assert.deepEqual(sc.allowed.map((a) => [a.name, a.rule, a.things]), [["Aware", "capital", [1]]]);
  assert.equal(sc.kept, 2);
  assert.deepEqual(sc.skips, []);
});

test("an alias can be allowed the same way, and a name written in another case finds its entry", () => {
  const thing: ScanThing = { id: 5, name: "Orrin", aliases: ["Bramble"] };
  const allow: AllowedName[] = [{ name: "BRAMBLE", case: "capital" }];
  assert.deepEqual(ids([thing], "Bramble and bramble and Orrin", allow), [5]);
  assert.equal(scan([thing], "Bramble and bramble", allow).things[0].count, 1);
});

test("the same name twice in the list: the stricter rule stands", () => {
  const allow: AllowedName[] = [{ name: "Aware", case: "any" }, { name: "aware", case: "capital" }];
  assert.deepEqual(scan([AWARE], "aware Aware", allow).things.map((h) => h.count), [1]);
});

test("the fingerprint moves with an allowed name or its rule, and not with an entry that changes nothing", () => {
  const things = [AWARE, WREN];
  const none = buildNameScanner(things, { common: COMMON }).hash;
  const any = buildNameScanner(things, { common: COMMON, allow: [{ name: "Aware", case: "any" }] }).hash;
  const cap = buildNameScanner(things, { common: COMMON, allow: [{ name: "Aware", case: "capital" }] }).hash;
  assert.notEqual(any, none);
  assert.notEqual(cap, any);
  assert.equal(buildNameScanner(things, { common: COMMON, allow: [{ name: "Nobody", case: "any" }, { name: "Wren", case: "any" }] }).hash, none, "nothing it allows was skipped");
  assert.equal(nameSetHash(things), buildNameScanner(things, { common: new Set() }).hash, "no allow list: the fingerprint is what it was");
});

test("parseNameAllow reads what is stored and drops what is not an entry", () => {
  assert.deepEqual(parseNameAllow(null), []);
  assert.deepEqual(parseNameAllow("Aware"), []);
  assert.deepEqual(parseNameAllow({ name: "Aware" }), []);
  assert.deepEqual(
    parseNameAllow(["Grainy", { name: "Aware", case: "capital" }, { name: "Mind" }, { name: "Odd", case: "shout" }, { name: "  " }, 7, null, { case: "any" }]),
    [{ name: "Grainy", case: "any" }, { name: "Aware", case: "capital" }, { name: "Mind", case: "any" }],
  );
});

// ---------------------------------------------------------------------------
// The hyphen
// ---------------------------------------------------------------------------

test("a hyphenated name made of common words is a name, not a common word", () => {
  const things: ScanThing[] = [{ id: 1, name: "bramble-clock" }, { id: 2, name: "socket-watch" }];
  const sc = buildNameScanner(things, { common: COMMON });
  assert.deepEqual(sc.skips, []);
  assert.deepEqual(ids(things, "the bramble-clock fired, and the Socket-Watch too"), [1, 2]);
});

test("a hyphenated name that the list holds whole is still common", () => {
  const sc = buildNameScanner([{ id: 1, name: "day-to-day" }], { common: new Set(["day-to-day"]) });
  assert.deepEqual(sc.skips.map((s) => s.reason), ["common"]);
});

test("a name inside a hyphenated name is not hit when the whole is a thing: bramble-clock stands over Bramble", () => {
  const things: ScanThing[] = [{ id: 1, name: "bramble-clock" }, { id: 2, name: "Bramble" }];
  const allow: AllowedName[] = [{ name: "Bramble", case: "any" }];
  const r = scan(things, "the bramble-clock fired", allow);
  assert.deepEqual(r.things.map((h) => [h.id, h.count, h.names]), [[1, 1, ["bramble-clock"]]]);
  assert.deepEqual(r.skipped, []);
  // The same with the hyphen typed as a non-breaking or Unicode hyphen.
  assert.deepEqual(ids(things, "the bramble‑clock fired", allow), [1]);
  assert.deepEqual(ids(things, "the bramble‐clock fired", allow), [1]);
  assert.equal(nameKey("bramble‑clock"), "bramble-clock");
});

test("a name next to a hyphen is still a name: Bramble-ish names Bramble, and so does 'a Bramble-clock' when there is no such thing", () => {
  const bramble: ScanThing = { id: 2, name: "Bramble" };
  const allow: AllowedName[] = [{ name: "Bramble", case: "any" }];
  assert.deepEqual(ids([bramble], "Bramble-ish, very", allow), [2]);
  assert.deepEqual(ids([bramble], "ex-Bramble", allow), [2]);
  assert.deepEqual(ids([bramble], "a Bramble-clock", allow), [2]);
});

test("a hyphenated name does not match inside a longer hyphenated word, and a part of it alone is not it", () => {
  const things: ScanThing[] = [{ id: 1, name: "bramble-clock" }];
  assert.deepEqual(ids(things, "the bramble-clockwork ran"), []);
  assert.deepEqual(ids(things, "the bramble ran, the clock stopped"), []);
  assert.deepEqual(ids(things, "the anti-bramble-clock"), [1], "a hyphen is a boundary, as it was");
});
