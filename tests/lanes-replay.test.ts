// scripts/replay/lanes-replay.mjs: the blind test's sheet maker and scorer. A standalone file, tested through its exported functions; the
// house is a stub fetch, never a server.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// @ts-expect-error plain JavaScript module without type declarations
import * as raw from "../scripts/replay/lanes-replay.mjs";

interface Entry { lane: string; rank: number; shown: boolean; id: string }
interface Lane { lines_shown: number; fair_shown: number; noise_shown: number; noise_rate: number | null; fair_ranks_2_3: number; noise_ranks_2_3: number; silent_cues: number; silence_rate: number | null; unmarked_shown: number; lines_shown_per_cue: number | null }
interface Report { label: string; cues: number; lines: number; marked: number; unmarked: number; floor_met: boolean; margin: number; verdict: string; lanes: { hub: Lane; structure: Lane } }
interface Sheet { marks: Array<{ cue: number; line: string; message: string; text: string; mark: string }>; key: { read_after_marking: boolean; seed: number; cues: number; lines: Record<string, Record<string, Entry[]>>; per_cue: Record<string, unknown> } }
const lib = raw as unknown as {
  buildSheet(cues: unknown[], answers: unknown[], seed: number): Sheet;
  combineReports(reports: Report[]): { overall: string; agree: boolean; minds: Array<{ verdict: string }> };
  FLOOR_MARKED_LINES: number;
  linesOfAnswer(answer: unknown): { lines: Array<{ id: string; text: string; entries: Entry[] }> };
  main(argv: string[], env: Record<string, string | undefined>, io: { log(s: string): void }): Promise<number>;
  makeSet(args: Record<string, unknown>): Promise<{ lines: number; cues: number; seed: number }>;
  parseArgs(argv: string[]): { flags: Record<string, string>; positional: string[] };
  parseCues(text: string): Array<{ message: string; at: string }>;
  renderReport(report: Report): string;
  scoreSet(args: { set: string; label?: string }): Report;
  scoreSheet(marksText: string, key: unknown, label?: string): Report;
  seededShuffle<T>(items: T[], seed: number): T[];
  verdictOf(args: { marked: number; margin: number; structureShown: number; structureNoise: number }): string;
};
const { buildSheet, combineReports, FLOOR_MARKED_LINES, linesOfAnswer, main, makeSet, parseArgs, parseCues, renderReport, scoreSet, scoreSheet, seededShuffle, verdictOf } = lib;

const folder = (): string => mkdtempSync(join(tmpdir(), "lanes-replay-"));

// ---------------------------------------------------------------------------
// The answers a house gives, as a stub
// ---------------------------------------------------------------------------

interface HubSpec { id: string; rank: number | null; kind?: string; words?: string | null; day?: string | null }
interface LaneSpec { id: string; kind?: string; words?: string | null; day?: string | null }
/** A candidate as the house gives it: the printed line (kind and id in it) and, beside it, its day and words. */
function cand(id: string, rank: number | null, s: { kind?: string; words?: string | null; day?: string | null }): Record<string, unknown> {
  const tail = id.split("-").pop();
  const words = s.words === undefined ? `words of memory ${tail}` : s.words;
  const day = s.day === undefined ? "2026-10-03" : s.day;
  return { id, rank, kind: s.kind ?? "observation", line: `· ${s.kind ?? "observation"} ${tail}${day ? `, ${day}` : ""}: ${words}`, day, words };
}
function answer(hub: HubSpec[], wouldShow: string[], structure: LaneSpec[], extra: { silent?: string | null; reason?: string } = {}): Record<string, unknown> {
  return {
    dry: true, reason: extra.reason ?? "cued", would_show: wouldShow,
    candidates: hub.map((h) => cand(h.id, h.rank, h)),
    structure: {
      silent: extra.silent ?? null,
      candidates: structure.map((s, i) => cand(s.id, i + 1, s)),
    },
  };
}

const cuesText = (n: number): string => Array.from({ length: n }, (_, i) => JSON.stringify({ message: `message number ${i + 1} about the harbour`, at: `2026-10-${String((i % 28) + 1).padStart(2, "0")}T09:00:00Z` })).join("\n");

// ---------------------------------------------------------------------------
// The cues, the shuffle
// ---------------------------------------------------------------------------

test("a cues file: one JSON object a line with a message and an ISO time; a mistake names its line and not its words", () => {
  const cues = parseCues(`${cuesText(2)}\n\n`);
  assert.equal(cues.length, 2);
  assert.deepEqual(Object.keys(cues[0]), ["message", "at"]);
  assert.throws(() => parseCues("not json"), /cues line 1: not JSON/);
  assert.throws(() => parseCues(`${cuesText(1)}\n{"message":"x secret words"}`), (e: Error) => /cues line 2: needs an "at"/.test(e.message) && !/secret/.test(e.message));
  assert.throws(() => parseCues(`{"message":"x","at":"yesterday-ish"}`), /needs an "at"/);
  assert.throws(() => parseCues(""), /no cues/);
});

test("the seeded shuffle is stable: the same seed gives the same order, another seed another, and nothing is lost or changed", () => {
  const items = ["a", "b", "c", "d", "e", "f"];
  const once = seededShuffle(items, 42);
  assert.deepEqual(seededShuffle(items, 42), once);
  assert.deepEqual([...once].sort(), items);
  assert.deepEqual(items, ["a", "b", "c", "d", "e", "f"], "the input is not changed");
  const others = new Set([1, 2, 3, 4, 5, 6, 7, 8].map((s) => seededShuffle(items, s).join("")));
  assert.ok(others.size > 1, "different seeds make different orders");
  // Pinned: a seed's order is a fact a sheet's key depends on, so it never changes with a version of Node or of this file.
  assert.equal(seededShuffle(["a", "b", "c", "d", "e", "f"], 42).join(""), once.join(""));
  assert.equal(seededShuffle([], 1).length, 0);
});

// ---------------------------------------------------------------------------
// The sheet
// ---------------------------------------------------------------------------

test("the hub's first three in its cast order and the structure lane's first three; shown is would_show for the hub and rank 1 for the structure", () => {
  const { lines } = linesOfAnswer(answer(
    [{ id: "obs-1-4", rank: 2 }, { id: "obs-1-1", rank: 1 }, { id: "obs-1-9", rank: 4 }, { id: "obs-1-7", rank: 3 }, { id: "obs-1-8", rank: null }],
    ["obs-1-1", "obs-1-4"],
    [{ id: "obs-2-20" }, { id: "obs-2-21" }, { id: "obs-2-22" }, { id: "obs-2-23" }],
  ));
  const hub = lines.flatMap((l) => l.entries).filter((e) => e.lane === "hub").map((e) => [e.id, e.rank, e.shown]);
  assert.deepEqual(hub, [["obs-1-1", 1, true], ["obs-1-4", 2, true], ["obs-1-7", 3, false]], "cast order by rank, a dropped one (rank null) and a fourth left out");
  const structure = lines.flatMap((l) => l.entries).filter((e) => e.lane === "structure").map((e) => [e.id, e.rank, e.shown]);
  assert.deepEqual(structure, [["obs-2-20", 1, true], ["obs-2-21", 2, false], ["obs-2-22", 3, false]]);
});

test("a memory both lanes give is one line whose key lists both", () => {
  const { lines } = linesOfAnswer(answer([{ id: "obs-1-1", rank: 1 }, { id: "obs-1-2", rank: 2 }], ["obs-1-1"], [{ id: "obs-1-2" }, { id: "obs-1-3" }]));
  assert.equal(lines.length, 3, "three memories, not four lines");
  const shared = lines.find((l) => l.id === "obs-1-2")!;
  assert.deepEqual(shared.entries, [
    { lane: "hub", rank: 2, shown: false, id: "obs-1-2" },
    { lane: "structure", rank: 1, shown: true, id: "obs-1-2" },
  ]);
});

test("an answer from a house without the lane, or without printed lines, is said to be so", () => {
  assert.throws(() => linesOfAnswer({ dry: true, candidates: [], would_show: [] }), /no structure block/);
  assert.throws(() => linesOfAnswer(answer([{ id: "obs-1-1", rank: 1, words: null }], [], [])), /no `day` and `words`/);
  assert.throws(() => linesOfAnswer(answer([], [], [{ id: "obs-1-1", words: "" }])), /no `day` and `words`/);
  assert.throws(() => linesOfAnswer({ reason: "off" }), /did not answer a dry run/);
});

test("marks.jsonl says nothing of lane, rank, kind or id; key.json has it all, and says it is read after marking", () => {
  const cues = parseCues(cuesText(2));
  const answers = [
    answer([{ id: "obs-3-412", rank: 1 }, { id: "journal-12", rank: 2 }], ["obs-3-412"], [{ id: "obs-3-412" }, { id: "event-9", kind: "event", words: "a dinner" }]),
    answer([], [], [], { silent: "no-anchor", reason: "nothing-passed" }),
  ];
  const { marks, key } = buildSheet(cues, answers, 7);
  assert.equal(marks.length, 3);
  for (const m of marks) assert.deepEqual(Object.keys(m), ["cue", "line", "message", "text", "mark"]);
  const text = JSON.stringify(marks);
  for (const leak of ["hub", "structure", "lane", "rank", "shown", "obs-3-412", "journal-12", "event-9", "observation", "event", "journal", "·"]) assert.ok(!text.includes(leak), `marks say nothing of "${leak}"`);
  assert.deepEqual(marks.map((m) => m.text).sort(), ["2026-10-03: a dinner", "2026-10-03: words of memory 12", "2026-10-03: words of memory 412"], "a line is its day and its words, as one mind reads them");
  // A line with no day is just its words.
  assert.equal(linesOfAnswer(answer([{ id: "obs-1-5", rank: 1, day: null }], [], [])).lines[0].text, "words of memory 5");
  assert.ok(marks.every((m) => m.mark === ""));
  assert.deepEqual(marks.map((m) => m.line).sort(), ["a", "b", "c"], "lines are lettered per cue, in an order the seed made");
  assert.equal(Object.keys(key)[0], "read_after_marking");
  assert.equal(key.read_after_marking, true);
  assert.equal(key.seed, 7);
  assert.equal(key.cues, 2);
  assert.deepEqual(key.per_cue, { 1: { hub_reason: "cued", structure_silent: null }, 2: { hub_reason: "nothing-passed", structure_silent: "no-anchor" } });
  const entries = Object.values(key.lines["1"]).flat() as Array<{ lane: string; id: string }>;
  assert.deepEqual(entries.map((e) => `${e.lane}:${e.id}`).sort(), ["hub:journal-12", "hub:obs-3-412", "structure:event-9", "structure:obs-3-412"]);
  assert.deepEqual(key.lines["2"], {}, "a cue nothing was said for has no lines");
});

test("the same seed makes the same sheet; another seed may order it differently", () => {
  const cues = parseCues(cuesText(3));
  const a = () => answer([{ id: "obs-1-1", rank: 1 }, { id: "obs-1-2", rank: 2 }, { id: "obs-1-3", rank: 3 }], ["obs-1-1"], [{ id: "obs-2-4" }, { id: "obs-2-5" }, { id: "obs-2-6" }]);
  const answers = [a(), a(), a()];
  assert.deepEqual(buildSheet(cues, answers, 99), buildSheet(cues, answers, 99));
  const orders = new Set([1, 2, 3, 4, 5].map((s) => JSON.stringify(buildSheet(cues, answers, s).marks.map((m) => m.text))));
  assert.ok(orders.size > 1);
});

// ---------------------------------------------------------------------------
// make-set, against a stub house
// ---------------------------------------------------------------------------

interface Call { url: string; method: string; headers: Record<string, string>; body: Record<string, unknown> }
function stubHouse(make: (cue: number) => Record<string, unknown>, status = 200): { fetchImpl: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, method: String(init.method), headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify(status === 200 ? make(calls.length) : { error: "No." }), { status, headers: { "Content-Type": "application/json" } });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

test("make-set: one dry call a cue, with as_of the time written and lanes structure, the key as a Bearer token; it writes the two files", async () => {
  const dir = folder();
  try {
    const cuesPath = join(dir, "cues.jsonl");
    writeFileSync(cuesPath, cuesText(3));
    const house = stubHouse((n) => answer([{ id: `obs-1-${n}`, rank: 1 }], [`obs-1-${n}`], [{ id: `obs-2-${n}` }]));
    const said: string[] = [];
    const result = await makeSet({ cuesPath, out: join(dir, "set"), seed: 5, url: "http://house.test:1234/", mindKey: "the-mind-key", fetchImpl: house.fetchImpl, log: (s: string) => said.push(s) });
    assert.deepEqual(result, { lines: 6, cues: 3, seed: 5 });
    assert.equal(house.calls.length, 3);
    const first = house.calls[0];
    assert.equal(first.url, "http://house.test:1234/api/cue");
    assert.equal(first.method, "POST");
    assert.equal(first.headers.Authorization, "Bearer the-mind-key");
    assert.deepEqual(first.body, { message: "message number 1 about the harbour", dry: true, as_of: "2026-10-01T09:00:00Z", lanes: "structure" });
    const marks = readFileSync(join(dir, "set", "marks.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(marks.length, 6);
    assert.ok(!readFileSync(join(dir, "set", "marks.jsonl"), "utf8").includes("the-mind-key"));
    const key = JSON.parse(readFileSync(join(dir, "set", "key.json"), "utf8"));
    assert.equal(key.read_after_marking, true);
    assert.equal(key.seed, 5);
    assert.ok(said.includes("6 lines to mark, in 3 cues"));
    assert.ok(!said.some((s) => /over 200/.test(s)));
    assert.ok(!said.join("\n").includes("the-mind-key"));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("make-set: over 200 lines it says to give three days, not two", async () => {
  const dir = folder();
  try {
    const cuesPath = join(dir, "cues.jsonl");
    writeFileSync(cuesPath, cuesText(50));
    const house = stubHouse((n) => answer([{ id: `obs-1-${n}`, rank: 1 }, { id: `obs-1-${n + 100}`, rank: 2 }, { id: `obs-1-${n + 200}`, rank: 3 }], [], [{ id: `obs-2-${n}` }, { id: `obs-2-${n + 100}` }, { id: `obs-2-${n + 200}` }]));
    const said: string[] = [];
    const result = await makeSet({ cuesPath, out: join(dir, "set"), url: "http://house.test", mindKey: "k", fetchImpl: house.fetchImpl, log: (s: string) => said.push(s) });
    assert.equal(result.lines, 300);
    assert.ok(said.includes("over 200 lines: give three days, not two"));
    assert.ok(Number.isInteger(result.seed), "with no seed one is taken from the clock and written into the key");
    assert.equal(JSON.parse(readFileSync(join(dir, "set", "key.json"), "utf8")).seed, result.seed);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("make-set: a marked sheet is never overwritten, a house that refuses stops it with nothing written, and the key is never read from the command line", async () => {
  const dir = folder();
  try {
    const cuesPath = join(dir, "cues.jsonl");
    writeFileSync(cuesPath, cuesText(2));
    const good = stubHouse((n) => answer([{ id: `obs-1-${n}`, rank: 1 }], [], []));
    await makeSet({ cuesPath, out: join(dir, "set"), url: "http://h", mindKey: "k", fetchImpl: good.fetchImpl, seed: 1 });
    await assert.rejects(makeSet({ cuesPath, out: join(dir, "set"), url: "http://h", mindKey: "k", fetchImpl: good.fetchImpl }), /already holds a sheet/);
    const refused = stubHouse(() => ({}), 401);
    await assert.rejects(makeSet({ cuesPath, out: join(dir, "fresh"), url: "http://h", mindKey: "wrong", fetchImpl: refused.fetchImpl }), (e: Error) => /cue 1: the house answered 401: No\./.test(e.message) && !/wrong/.test(e.message));
    assert.ok(!existsSync(join(dir, "fresh", "marks.jsonl")), "nothing is written on a failure");
    await assert.rejects(makeSet({ cuesPath, out: join(dir, "nokey"), url: "http://h", mindKey: undefined, fetchImpl: good.fetchImpl }), /TEIRESIAS_MIND_KEY/);
    // There is no flag for the key: one given is a flag nothing reads.
    await assert.rejects(main(["make-set", "--cues", cuesPath, "--out", join(dir, "argv"), "--key", "from-argv"], {}, { log: () => undefined }), /TEIRESIAS_MIND_KEY/);
    assert.deepEqual(parseArgs(["--key", "x", "pos"]), { flags: { key: "x" }, positional: ["pos"] });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------

type Item = { lane: "hub" | "structure" | "both"; shown?: boolean; rank?: number; mark: "fair" | "noise" | "" };
/** A sheet with one line in each of its own cues. `both` is one line both lanes gave (a shown line of each). */
function sheet(items: Item[]): { marksText: string; key: Record<string, unknown> } {
  const lines: Record<string, Record<string, unknown[]>> = {};
  const marks: unknown[] = [];
  items.forEach((it, i) => {
    const n = String(i + 1);
    const entries = it.lane === "both"
      ? [{ lane: "hub", rank: it.rank ?? 1, shown: it.shown ?? true, id: `x${n}` }, { lane: "structure", rank: it.rank ?? 1, shown: it.shown ?? true, id: `x${n}` }]
      : [{ lane: it.lane, rank: it.rank ?? 1, shown: it.shown ?? true, id: `x${n}` }];
    lines[n] = { a: entries };
    marks.push({ cue: i + 1, line: "a", message: "m", text: "t", mark: it.mark });
  });
  return { marksText: marks.map((m) => JSON.stringify(m)).join("\n"), key: { read_after_marking: true, seed: 1, cues: items.length, lines, per_cue: {} } };
}
const many = (n: number, item: Item): Item[] => Array.from({ length: n }, () => ({ ...item }));
const score = (items: Item[]) => { const s = sheet(items); return scoreSheet(s.marksText, s.key, "m"); };

test("the verdict rules, one by one (written down before the run)", () => {
  assert.equal(FLOOR_MARKED_LINES, 100);
  // helps: margin 10 (30 - 20), structure noise 3/33, 100 marked lines.
  const helps = score([...many(30, { lane: "structure", mark: "fair" }), ...many(3, { lane: "structure", mark: "noise" }), ...many(20, { lane: "hub", mark: "fair" }), ...many(47, { lane: "hub", mark: "noise" })]);
  assert.equal(helps.marked, 100);
  assert.equal(helps.margin, 10);
  assert.equal(helps.verdict, "helps");
  // margin exactly 8 helps; exactly 7 can't tell; 0 and below doesn't.
  const base = (s: number, h: number) => [...many(s, { lane: "structure", mark: "fair" }), ...many(h, { lane: "hub", mark: "fair" }), ...many(100 - s - h, { lane: "hub", mark: "noise", shown: false })];
  assert.equal(score(base(28, 20)).verdict, "helps");
  assert.equal(score(base(27, 20)).verdict, "can't tell");
  assert.equal(score(base(21, 20)).verdict, "can't tell", "margin 1");
  assert.equal(score(base(20, 20)).verdict, "doesn't", "margin 0");
  assert.equal(score(base(10, 20)).verdict, "doesn't", "margin -10");
});

test("noise exactly 0.10 still helps; a hair over does not, even with a margin of 8 or more", () => {
  // Structure: 36 fair + 4 noise = 40 shown, 4/40 = 0.10. Hub: 20 fair. Margin 16. Fill to 100 marked with hub lines not shown.
  const at = [...many(36, { lane: "structure", mark: "fair" }), ...many(4, { lane: "structure", mark: "noise" }), ...many(20, { lane: "hub", mark: "fair" }), ...many(40, { lane: "hub", mark: "noise", shown: false })];
  const exact = score(at);
  assert.equal(exact.marked, 100);
  assert.equal(exact.lanes.structure.noise_rate, 0.1);
  assert.equal(exact.verdict, "helps");
  const over = score([...many(35, { lane: "structure", mark: "fair" }), ...many(5, { lane: "structure", mark: "noise" }), ...many(20, { lane: "hub", mark: "fair" }), ...many(40, { lane: "hub", mark: "noise", shown: false })]);
  assert.ok(over.lanes.structure.noise_rate! > 0.1);
  assert.equal(over.margin, 15);
  assert.equal(over.verdict, "doesn't");
  // 1 noise in 10 is exactly 0.10 too, and 1 in 9 is not.
  assert.equal(verdictOf({ marked: 100, margin: 8, structureShown: 10, structureNoise: 1 }), "helps");
  assert.equal(verdictOf({ marked: 100, margin: 8, structureShown: 9, structureNoise: 1 }), "doesn't");
  assert.equal(verdictOf({ marked: 100, margin: 3, structureShown: 9, structureNoise: 1 }), "doesn't", "rules are read in the order written: a noisy lane is a doesn't, whatever its margin");
});

test("the floor wins: under 100 marked lines it is can't tell, whatever the margin or the noise", () => {
  const strong = [...many(30, { lane: "structure", mark: "fair" }), ...many(69, { lane: "hub", mark: "noise", shown: false })];
  assert.equal(score(strong).marked, 99);
  assert.equal(score(strong).margin, 30);
  assert.equal(score(strong).verdict, "can't tell");
  const worse = [...many(30, { lane: "structure", mark: "noise" }), ...many(10, { lane: "hub", mark: "fair" }), ...many(59, { lane: "hub", mark: "noise", shown: false })];
  assert.equal(score(worse).marked, 99);
  assert.equal(score(worse).verdict, "can't tell", "even a margin under 0 and all noise");
  assert.equal(score(worse).floor_met, false);
  assert.equal(verdictOf({ marked: 100, margin: 0, structureShown: 0, structureNoise: 0 }), "doesn't");
});

test("only marked lines count; an empty mark is no line, and the report says how many were left", () => {
  const r = score([...many(95, { lane: "hub", mark: "fair" }), ...many(10, { lane: "structure", mark: "" }), ...many(5, { lane: "structure", mark: "fair" })]);
  assert.equal(r.lines, 110);
  assert.equal(r.marked, 100);
  assert.equal(r.unmarked, 10);
  assert.equal(r.lanes.structure.unmarked_shown, 10);
  assert.equal(r.lanes.structure.lines_shown, 5);
  assert.match(renderReport(r), /10 lines were left unmarked/);
});

test("per lane: shown, fair, noise, noise rate, ranks 2-3, and the silence rate (cues where the lane showed nothing)", () => {
  const items: Item[] = [
    { lane: "hub", shown: true, rank: 1, mark: "fair" },
    { lane: "hub", shown: true, rank: 2, mark: "noise" },
    { lane: "hub", shown: false, rank: 3, mark: "fair" },
    { lane: "hub", shown: false, rank: 2, mark: "noise" },
    { lane: "structure", shown: true, rank: 1, mark: "fair" },
    { lane: "structure", shown: false, rank: 2, mark: "fair" },
    { lane: "structure", shown: false, rank: 3, mark: "noise" },
    { lane: "both", shown: true, rank: 1, mark: "noise" },
  ];
  const r = score(items);
  assert.deepEqual([r.lanes.hub.lines_shown, r.lanes.hub.fair_shown, r.lanes.hub.noise_shown, r.lanes.hub.noise_rate], [3, 1, 2, 2 / 3]);
  assert.deepEqual([r.lanes.hub.fair_ranks_2_3, r.lanes.hub.noise_ranks_2_3], [1, 2]);
  assert.deepEqual([r.lanes.structure.lines_shown, r.lanes.structure.fair_shown, r.lanes.structure.noise_shown, r.lanes.structure.noise_rate], [2, 1, 1, 0.5]);
  assert.deepEqual([r.lanes.structure.fair_ranks_2_3, r.lanes.structure.noise_ranks_2_3], [1, 1]);
  assert.equal(r.margin, 0);
  // Eight cues, one line each: hub showed in cues 1, 2, 8 (3 of 8), structure in 5 and 8 (2 of 8).
  assert.deepEqual([r.lanes.hub.silent_cues, r.lanes.hub.silence_rate], [5, 5 / 8]);
  assert.equal(r.lanes.structure.silent_cues, 6);
  assert.equal(r.lanes.structure.silence_rate, 6 / 8);
  assert.equal(r.lanes.structure.lines_shown_per_cue, 2 / 8);
});

test("a lane that showed nothing has no noise rate (n/a, not 0), and cannot help", () => {
  const r = score(many(100, { lane: "hub", mark: "fair" }));
  assert.equal(r.lanes.structure.noise_rate, null);
  assert.equal(r.lanes.structure.silence_rate, 1);
  assert.equal(r.verdict, "doesn't");
  assert.match(renderReport(r), /n\/a/);
});

test("a mark that is not fair or noise, a line twice, a line the key lacks or the sheet lacks: each is said", () => {
  const s = sheet([{ lane: "hub", mark: "fair" }, { lane: "hub", mark: "noise" }]);
  assert.throws(() => scoreSheet(s.marksText.replace('"mark":"fair"', '"mark":"good"'), s.key), /marks line 1: the mark is "fair" or "noise"/);
  assert.doesNotThrow(() => scoreSheet(s.marksText.replace('"mark":"fair"', '"mark":" FAIR "'), s.key), "case and spaces are forgiven");
  const lines = s.marksText.split("\n");
  assert.throws(() => scoreSheet([...lines, lines[0]].join("\n"), s.key), /twice/);
  assert.throws(() => scoreSheet(lines[0], s.key), /in the key but not in marks/);
  assert.throws(() => scoreSheet([...lines, JSON.stringify({ cue: 9, line: "a", mark: "fair" })].join("\n"), s.key), /the key does not know/);
  assert.throws(() => scoreSheet("{nope", s.key), /marks line 1: not JSON/);
});

test("score writes report.json and report.md beside the sheet", () => {
  const dir = folder();
  try {
    const s = sheet([...many(30, { lane: "structure", mark: "fair" }), ...many(3, { lane: "structure", mark: "noise" }), ...many(20, { lane: "hub", mark: "fair" }), ...many(47, { lane: "hub", mark: "noise" })]);
    writeFileSync(join(dir, "marks.jsonl"), `${s.marksText}\n`);
    writeFileSync(join(dir, "key.json"), JSON.stringify(s.key));
    const report = scoreSet({ set: dir, label: "Ada" });
    assert.equal(report.verdict, "helps");
    assert.deepEqual(JSON.parse(readFileSync(join(dir, "report.json"), "utf8")), report);
    const md = readFileSync(join(dir, "report.md"), "utf8");
    assert.match(md, /\*\*Verdict: helps\.\*\*/);
    assert.match(md, /# The two lanes: Ada/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------
// Several minds
// ---------------------------------------------------------------------------

test("combine: the shared verdict when every mind agrees, can't tell when they do not, never an average", () => {
  const helps = (label: string) => ({ ...score([...many(30, { lane: "structure", mark: "fair" }), ...many(3, { lane: "structure", mark: "noise" }), ...many(20, { lane: "hub", mark: "fair" }), ...many(47, { lane: "hub", mark: "noise" })]), label });
  const doesnt = (label: string) => ({ ...score(many(100, { lane: "hub", mark: "fair" })), label });
  assert.equal(combineReports([helps("a"), helps("b")]).overall, "helps");
  assert.equal(combineReports([doesnt("a"), doesnt("b"), doesnt("c")]).overall, "doesn't");
  const split = combineReports([helps("a"), doesnt("b")]);
  assert.equal(split.overall, "can't tell");
  assert.equal(split.agree, false);
  assert.deepEqual(split.minds.map((m: { verdict: string }) => m.verdict), ["helps", "doesn't"], "each mind's own verdict stays beside the overall");
  assert.equal(combineReports([helps("a")]).overall, "helps");
  assert.throws(() => combineReports([]), /at least one/);
});

test("the command line: help, score, combine", async () => {
  const dir = folder();
  try {
    const said: string[] = [];
    const io = { log: (s: string) => said.push(s) };
    assert.equal(await main([], {}, io), 0);
    assert.match(said[0], /make-set/);
    for (const name of ["one", "two"]) {
      mkdirSync(join(dir, name));
      const s = sheet([...many(30, { lane: "structure", mark: "fair" }), ...many(3, { lane: "structure", mark: "noise" }), ...many(20, { lane: "hub", mark: "fair" }), ...many(47, { lane: "hub", mark: "noise" })]);
      writeFileSync(join(dir, name, "marks.jsonl"), s.marksText);
      writeFileSync(join(dir, name, "key.json"), JSON.stringify(s.key));
      assert.equal(await main(["score", "--set", join(dir, name)], {}, io), 0);
    }
    said.length = 0;
    assert.equal(await main(["combine", join(dir, "one", "report.json"), join(dir, "two", "report.json"), "--out", join(dir, "both.md")], {}, io), 0);
    assert.match(said[0], /\*\*Overall: helps\.\*\*/);
    assert.match(readFileSync(join(dir, "both.md"), "utf8"), /\| one \| helps \|/);
    await assert.rejects(main(["nonsense"], {}, io), /unknown command/);
    await assert.rejects(main(["score"], {}, io), /needs --set/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
