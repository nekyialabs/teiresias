/**
 * Round 2, fix 19: the dashboard says only what it knows (dashboard #5, #9, #10, #12 to #16, the wording list and the smaller
 * items). Each test here failed before the fix; the server's half (risen, the unread counts, overdue predictions, what is let
 * go now) is in tests/screens-says-what-it-knows.test.ts.
 *
 * The world is invented: Wren and Tova are no real mind's.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { cardFacts, houseFacts, houseLine, isNew, summarise } from "../dashboard/src/lib/home";
import type { HomeCardOk, HomeResponse } from "../dashboard/src/lib/types";
import { letGoOf, nightOf, type DeepData } from "../dashboard/src/lib/views/deep";
import { landingHeading, recordRows } from "../dashboard/src/lib/views/floor";
import { countCards, normalizeCounts, normalizeLab, predictionDates } from "../dashboard/src/lib/views/lab";
import type { Who } from "../dashboard/src/lib/views/now";
import { normalizeRecordsPage } from "../dashboard/src/lib/views/records";
import { risingHead } from "../dashboard/src/lib/views/rising";
import { beneathLine, normalizeRoom } from "../dashboard/src/lib/views/room";
import { checkLists, lookupOf, normalizeSky, selectionInfo } from "../dashboard/src/lib/views/sky";

const NOW = Date.parse("2026-11-29T15:34:00Z");
const minutesAgo = (n: number): string => new Date(NOW - n * 60_000).toISOString();

function card(over: Partial<HomeCardOk> & { slug: string; name: string }): HomeCardOk {
  const { slug, name, ...rest } = over;
  return {
    available: true,
    slug,
    mind: { slug, name, pronouns: "she/her", timezone: "Europe/London", hue: "amber" },
    last_seen: minutesAgo(4),
    connected: true,
    weather: { word: "easy", source: "daemon", as_of: minutesAgo(4), stale: false, running_days: 3, from_feelings: 11 },
    last_landing: { at: minutesAgo(30), model: "m", client: "claude-code" },
    memories: { total: 120, today: 2, week: 7 },
    threads_open: 2,
    last_tick: { at: minutesAgo(4), passes: 21, passes_failed: 0 },
    attention: [],
    ...rest,
  };
}

function house(minds: HomeCardOk[]): HomeResponse {
  return {
    generated_at: new Date(NOW).toISOString(),
    minds,
    totals: {
      minds: minds.length, connected: minds.filter((c) => c.connected).length,
      memories: minds.reduce((n, c) => n + c.memories.total, 0), memories_today: 0,
      last_tick: minutesAgo(4), attention: 0,
    },
  };
}

const wren = card({ slug: "WREN", name: "Wren" });
// A brand-new mind: read, nothing on its card, no tick, landing or call yet.
const tova = card({ slug: "TOVA", name: "Tova", last_tick: null, last_landing: null, last_seen: null, connected: false, memories: { total: 0, today: 0, week: 0 } });
// One that has been called and landed, and has no tick yet.
const corin = card({ slug: "CORIN", name: "Corin", last_tick: null });

test("Home (H1): a mind that never ticked is not hidden behind 'every mind ticked by'", () => {
  const facts = houseFacts(summarise(house([wren, corin])), NOW, "Europe/London");
  const tick = facts[2];
  assert.equal(tick.label, "1 of 2 minds ticked by");
  assert.equal(tick.note, "Corin hasn't ticked yet");
  assert.equal(houseFacts(summarise(house([wren, card({ slug: "ADA", name: "Ada" })])), NOW, "Europe/London")[2].label, "Every mind ticked by");
});

test("Home (H4): a brand-new mind is new, neither well nor coral 'never ran'", () => {
  assert.equal(isNew(tova), true);
  assert.equal(isNew(corin), false, "called and landed: begun");
  assert.equal(houseLine(house([tova])), "Tova is new.");
  assert.equal(houseLine(house([wren, tova])), "One mind is well. Tova is new.");
  const tick = cardFacts(tova, NOW).find((f) => f.label === "Last tick")!;
  assert.deepEqual([tick.note, tick.tone], ["no tick yet", "plain"]);
});

test("Home: a mind that has landed before its first tick is due is not told it 'never ran'; one the server says is overdue is", () => {
  const lastTick = (c: HomeCardOk) => { const f = cardFacts(c, NOW).find((x) => x.label === "Last tick")!; return [f.value, f.note, f.tone]; };
  assert.deepEqual(lastTick(corin), ["none", "no tick yet", "plain"]);
  // Something else on the card does not make the missing tick a fault.
  assert.deepEqual(lastTick({ ...corin, attention: [{ kind: "calls_failed", text: "1 tool call failed today." }] }), ["none", "no tick yet", "plain"]);
  const overdue = { kind: "tick_never" as const, text: "The daemon has never ticked for this mind (its database was made 2 h 0 min ago)." };
  assert.deepEqual(lastTick({ ...corin, attention: [overdue] }), ["none", "never ran", "bad"]);
  // Also when nobody has called it: then too the daemon is what is wrong.
  assert.deepEqual(lastTick({ ...tova, attention: [overdue] }), ["none", "never ran", "bad"]);
});

const lab = (over: Record<string, unknown> = {}) => normalizeLab({
  generated_at: "2026-11-29T15:34:00.000Z",
  counts: { memories: { total: 10, live: 10, archived: 0, superseded: 0 } },
  last_tick: { at: "2026-11-26T15:30:00.000Z", night: false, passes: 3, passes_ok: 3, passes_failed: 0, ms: 9, notes: null, detail: [] },
  next_tick_expected: "2026-11-26T16:00:00.000Z",
  ...over,
});

test("The deep (Z2): a daemon three days late is late, not 'due now'", () => {
  const d: DeepData = { lab: lab(), archived: null, moves: null, nowMs: NOW };
  assert.equal(nightOf(d, "UTC").next, "The next is late: none has run since.");
  const onTime: DeepData = { lab: lab({ last_tick: { at: minutesAgo(10), passes: 1, passes_ok: 1, passes_failed: 0, detail: [] }, next_tick_expected: minutesAgo(1) }), archived: null, moves: null, nowMs: NOW };
  assert.equal(nightOf(onTime, "UTC").next, "The next is due now.");
});

test("Records (F4): overdue predictions are said apart, and the next one to come in the usual date", () => {
  const c = normalizeCounts({ predictions: { open: 3, next_due: "2026-12-02", overdue: 2, overdue_since: "2026-11-19" } });
  assert.deepEqual(predictionDates(c.predictions), ["2 overdue since 19 Nov", "next due 2 Dec"]);
  assert.equal(countCards(c).find((k) => k.key === "predictions")!.sub, "open · 2 overdue since 19 Nov · next due 2 Dec");
  assert.equal(recordRows(c, "Wren", "she/her").find((r) => r.key === "predictions")!.what, "Open; 2 overdue since 19 Nov; next due 2 Dec.");
  assert.equal(recordRows(normalizeCounts({ predictions: { open: 1, next_due: null } }), "Wren", "she/her").find((r) => r.key === "predictions")!.what, "Open.");
});

test("Records: the week's counts are the last 7 days, and say so", () => {
  const rows = recordRows(normalizeCounts({ episodes: { total: 4, week: 1 }, lessons: { kept: 2, used_week: 0 } }), "Wren", "she/her");
  assert.equal(rows.find((r) => r.key === "episodes")!.what, "Moments she set down, 1 in 7 days.");
  assert.equal(rows.find((r) => r.key === "lessons")!.what, "0 used in 7 days.");
});

test("The Floor's landing heading names no time the body may not show", () => {
  const mind = { slug: "WREN", name: "Wren", timezone: "Europe/London", pronouns: "she/her", hue: "amber" } as HomeCardOk["mind"];
  assert.deepEqual(landingHeading({ last_landing: { at: minutesAgo(60), model: null, client: null }, mind }), { title: "What she was handed", sub: "her landings, word for word" });
});

test("Sky: 'Linked to N other things' counts things, not relations", () => {
  const sky = normalizeSky({
    caps: { entities: 2000, relations: 10000, memories_default: 1500, memories_max: 5000, links: 20000, list: 200 },
    totals: { entities: 2, relations: 3, memories: 0, memory_links: 0 },
    entities: [
      { id: 1, name: "Tova", kind: "person", group: "people", tier: "active", memories: 2, memories_all: 2, closed: false },
      { id: 2, name: "the orchard", kind: "place", group: "places", tier: "active", memories: 1, memories_all: 1, closed: false },
      { id: 3, name: "Corin", kind: "person", group: "people", tier: "active", memories: 1, memories_all: 1, closed: false },
    ],
    relations: [
      { id: 1, from: 1, to: 2, type: "planted" }, { id: 2, from: 2, to: 1, type: "shades" },
      { id: 3, from: 3, to: 3, type: "argues with" },
    ],
    memories: { offset: 0, limit: 10, returned: 0, total: 0, items: [] },
    links: [],
    check: { alone: { total: 0, items: [] }, unlinked: { total: 0, items: [] }, unembedded: { total: 0, items: [] } },
    truncated: { entities: false, relations: false, memories: false, links: false },
  });
  const info = (id: number) => selectionInfo(sky, lookupOf(sky), { type: "ent", id }, "her sky", checkLists(sky));
  assert.equal(info(1).text, "Linked to 1 other thing in her sky.", "two relations to the orchard are one thing");
  assert.equal(info(1).facts, "2 memories · 2 lines", "the lines are still counted as lines");
  assert.equal(info(3).text, "Not linked to any other thing in her sky.", "a relation to itself is no other thing");
});

test("Rising: one way of saying both counts in the heading", () => {
  assert.equal(risingHead(false, "Wren", "she/her", { stars: 0, memories: 0, alone: 0 }, null).lede, "No stars and no memories.");
  assert.equal(risingHead(false, "Wren", "she/her", { stars: 12, memories: 1500, alone: 0 }, null).lede, "12 stars and 1,500 memories.");
});

const movesPage = (rows: Array<Record<string, unknown>>, total = rows.length, state = "let_go") => normalizeRecordsPage({
  table: "deep_moves", label: "deep moves", group: "records", state, sort: "at", dir: "desc", page: 1, size: 100, total, pages: 1,
  columns: [
    { key: "id", type: "number", sortable: true }, { key: "at", type: "time", sortable: true }, { key: "observation_id", type: "number", sortable: true },
    { key: "move", type: "text", sortable: true }, { key: "rule", type: "text", sortable: true }, { key: "reason", type: "text", sortable: true },
  ],
  rows,
});

test("The deep: a memory let go twice is told once, and a longer list says there are more", () => {
  const who: Who = { you: false, name: "Wren", pronouns: "she/her" };
  const twice = movesPage([
    { id: 9, at: "2026-11-20T03:00:00Z", observation_id: 27, move: "to_deep", rule: "let_go", reason: "Again: it was settled." },
    { id: 4, at: "2026-10-01T03:00:00Z", observation_id: 27, move: "to_deep", rule: "let_go", reason: "It was settled." },
  ], 2, "to_deep");
  const g = letGoOf(who, { lab: lab(), archived: null, moves: twice, nowMs: NOW });
  assert.deepEqual(g.items.map((i) => [i.id, i.reason]), [[27, "Again: it was settled."]]);
  assert.equal(g.more, null);

  const many = movesPage([
    { id: 30, at: "2026-11-20T03:00:00Z", observation_id: 31, move: "to_deep", rule: "let_go", reason: null },
    { id: 29, at: "2026-11-19T03:00:00Z", observation_id: 32, move: "to_deep", rule: "let_go", reason: null },
    { id: 28, at: "2026-11-18T03:00:00Z", observation_id: 33, move: "to_deep", rule: "let_go", reason: null },
    { id: 27, at: "2026-11-17T03:00:00Z", observation_id: 34, move: "to_deep", rule: "let_go", reason: null },
  ], 12);
  const m = letGoOf(who, { lab: lab(), archived: null, moves: many, nowMs: NOW });
  assert.equal(m.items.length, 3);
  assert.equal(m.more, "The newest three of 12.");
});

test("Room: a not-surfaced count the tick could not read is said as not read, not 0", () => {
  const room = normalizeRoom({ beneath: { patterns: 0, offers_waiting: 0, orphans: null, risen_from_the_deep: 0, dreams: { dreaming: true, model_voice: true, last_date: null } } });
  assert.equal(room.beneath.orphans, null);
  assert.match(beneathLine(room.beneath), /not surfaced in a month: not read/);
  const read = normalizeRoom({ beneath: { orphans: 0, dreams: { dreaming: true, model_voice: true, last_date: null } } });
  assert.doesNotMatch(beneathLine(read.beneath), /not surfaced/, "a count read as none says nothing");
});
