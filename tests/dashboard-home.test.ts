import assert from "node:assert/strict";
import test from "node:test";

import {
  ago, clockTime, groupDigits, nameFromSlug, numberWord, plural, possessiveOf, runningDays, shortDate,
} from "../dashboard/src/lib/format";
import {
  cardAction, cardFacts, cardLine, houseFacts, houseKicker, houseLine, needsYou, updateLine,
  attentionCount, attentionNote, connectedNote, failureNote, identityLine, presenceOf, readableCards, summarise, tickNote, todayNote, weatherNote,
} from "../dashboard/src/lib/home";
import type { HomeCardOk, HomeResponse } from "../dashboard/src/lib/types";

const NOW = Date.parse("2026-10-26T15:34:00Z");
const minutesAgo = (n: number): string => new Date(NOW - n * 60_000).toISOString();

function card(over: Partial<HomeCardOk> & { slug: string; name: string }): HomeCardOk {
  const { slug, name, ...rest } = over;
  return {
    available: true,
    slug,
    mind: { slug, name, pronouns: "she/her", timezone: "Europe/London", hue: "amber" },
    last_seen: minutesAgo(4),
    connected: true,
    weather: { word: "easy, unhurried", source: "daemon", as_of: minutesAgo(4), stale: false, running_days: 3, from_feelings: 11 },
    last_landing: { at: minutesAgo(30), model: "m", client: "claude-code" },
    memories: { total: 1284, today: 12, week: 27 },
    threads_open: 2,
    last_tick: { at: "2026-10-26T15:30:00Z", passes: 21, passes_failed: 0 },
    attention: [],
    ...rest,
  };
}

const wren = card({ slug: "WREN", name: "Wren" });
const orrin = card({
  slug: "ORRIN", name: "Orrin", connected: false, last_seen: minutesAgo(2 * 24 * 60),
  mind: { slug: "ORRIN", name: "Orrin", pronouns: "they/them", timezone: "America/Toronto", hue: "sky" },
  memories: { total: 612, today: 0, week: 0 },
  last_tick: { at: "2026-10-26T15:30:00Z", passes: 21, passes_failed: 1 },
  attention: [{ kind: "tick_failed", text: "1 pass failed at the last tick (reflection)." }],
});

function house(minds: HomeResponse["minds"]): HomeResponse {
  const ok = minds.filter((m): m is HomeCardOk => m.available);
  return {
    generated_at: new Date(NOW).toISOString(),
    minds,
    totals: {
      minds: minds.length,
      connected: ok.filter((c) => c.connected).length,
      memories: ok.reduce((n, c) => n + c.memories.total, 0),
      memories_today: ok.reduce((n, c) => n + c.memories.today, 0),
      last_tick: "2026-10-26T15:30:00Z",
      attention: ok.reduce((n, c) => n + c.attention.length, 0),
    },
  };
}

test("ago: plain words that step up with the age", () => {
  assert.equal(ago(null, NOW), "never");
  assert.equal(ago("nonsense", NOW), "never");
  assert.equal(ago(minutesAgo(0), NOW), "just now");
  assert.equal(ago(new Date(NOW + 5 * 60_000).toISOString(), NOW), "just now");
  assert.equal(ago(minutesAgo(4), NOW), "4 min ago");
  assert.equal(ago(minutesAgo(60), NOW), "1 hour ago");
  assert.equal(ago(minutesAgo(5 * 60), NOW), "5 hours ago");
  assert.equal(ago(minutesAgo(30 * 60), NOW), "yesterday");
  assert.equal(ago(minutesAgo(3 * 24 * 60), NOW), "3 days ago");
  assert.equal(ago("2026-09-01T10:00:00Z", NOW), "1 Sep");
});

test("clock and date, in a zone given", () => {
  assert.equal(clockTime("2026-10-26T15:30:00Z", "UTC"), "15:30");
  assert.equal(clockTime("2026-10-26T15:30:00Z", "America/Toronto"), "11:30");
  assert.equal(clockTime("2026-10-26T00:05:00Z", "UTC"), "00:05");
  assert.equal(clockTime("2026-10-26T15:30:00Z", "Not/AZone").length, 5, "an unknown zone falls back to the machine's");
  assert.equal(clockTime(null), "none yet");
  assert.equal(shortDate("2026-10-26T23:59:00Z"), "26 Oct");
  assert.equal(shortDate(null), "");
});

test("numbers in words and digits", () => {
  assert.equal(groupDigits(1896), "1,896");
  assert.equal(numberWord(3), "three");
  assert.equal(numberWord(11), "11");
  assert.equal(numberWord(1284), "1,284");
  assert.equal(runningDays(3), "three days running");
  assert.equal(runningDays(1), "one day running");
  assert.equal(runningDays(0), null);
  assert.equal(plural(1, "memory", "memories"), "1 memory");
  assert.equal(plural(1284, "memory", "memories"), "1,284 memories");
});

test("pronouns: her, his, their; and a mind is named by what she is called", () => {
  assert.equal(possessiveOf("she/her"), "her");
  assert.equal(possessiveOf("he/him"), "his");
  assert.equal(possessiveOf("they/them"), "their");
  assert.equal(possessiveOf("it/its"), "its");
  assert.equal(possessiveOf("she"), "her");
  assert.equal(possessiveOf("xe/xem"), null);
  assert.equal(possessiveOf(null), null);
  assert.equal(nameFromSlug("WREN"), "Wren");
});

test("the house's one line says how many are well and who needs you", () => {
  const unavailable = { slug: "GONE", available: false as const, reason: "this mind could not be read just now" };
  assert.equal(houseLine(house([])), "No mind lives here yet.");
  assert.equal(houseLine(house([wren])), "Wren is well.");
  assert.equal(houseLine(house([wren, card({ slug: "ADA", name: "Ada" })])), "Every mind is well.");
  assert.equal(houseLine(house([wren, orrin])), "One mind is well. Orrin needs you.");
  assert.equal(houseLine(house([orrin])), "Orrin needs you.");
  assert.equal(houseLine(house([wren, orrin, unavailable])), "One mind is well. Orrin and Gone need you.");
  const two = card({ slug: "ADA", name: "Ada" });
  assert.equal(houseLine(house([wren, two, orrin])), "Two minds are well. Orrin needs you.");
  const sick = (slug: string, name: string): HomeCardOk => card({ slug, name, attention: [{ kind: "tick_failed", text: "x" }] });
  assert.equal(houseLine(house([sick("A", "A"), sick("B", "B"), sick("C", "C"), sick("D", "D")])), "Four minds need you.");
  assert.equal(needsYou(wren), false);
  assert.equal(needsYou(orrin), true);
  assert.equal(needsYou(unavailable), true);
});

test("the kicker, a card's one line and its action, and the update line", () => {
  assert.equal(houseKicker(Date.parse("2026-11-17T16:02:00Z"), "UTC"), "The house · Tuesday 17 Nov · 16:02");
  assert.equal(cardAction(wren).label, "Go to Wren");
  assert.equal(cardAction(wren).to, "self");
  assert.equal(cardAction(orrin).label, "See what happened");
  assert.equal(cardAction(orrin).to, "floor");
  assert.equal(cardLine(wren, NOW), "answering · landed today 15:04 · 1,284 memories");
  assert.equal(cardLine(orrin, NOW), "1 pass failed at the last tick (reflection).");
  const quiet = card({ slug: "A", name: "A", connected: false, last_landing: null, last_seen: null, memories: { total: 1, today: 0, week: 0 } });
  assert.equal(cardLine(quiet, NOW), "not seen yet · 1 memory");
  assert.deepEqual(updateLine({ version: "1.1.0", notes: ["A calmer dashboard.", "Two fixes."] }), { head: "Teiresias 1.1.0 is out.", rest: "A calmer dashboard." });
  assert.equal(updateLine(null), null);
});

test("no sentence of the house says room: a mind is gone to, not opened", () => {
  for (const line of [cardAction(wren).label, cardAction(orrin).label, houseLine(house([wren, orrin])), cardLine(wren, NOW)]) assert.doesNotMatch(line, /room/i);
});

test("a card says whether the mind is connected, last seen, or not seen", () => {
  assert.deepEqual(presenceOf(wren, NOW), { connected: true, text: "connected · 4 min ago" });
  assert.deepEqual(presenceOf(orrin, NOW), { connected: false, text: "last seen 2 days ago" });
  assert.deepEqual(presenceOf(card({ slug: "NEW", name: "New", connected: false, last_seen: null }), NOW), { connected: false, text: "not seen yet" });
});

test("the weather note and the tick note", () => {
  assert.equal(weatherNote(wren), "three days running · from 11 feelings");
  assert.equal(weatherNote(card({ slug: "A", name: "A", weather: { word: null, source: null, as_of: null, stale: false, running_days: 0, from_feelings: null } })), "No reading yet");
  assert.equal(weatherNote(card({ slug: "A", name: "A", weather: { word: "quiet", source: "daemon", as_of: null, stale: true, running_days: 1, from_feelings: 1 } })), "one day running · from 1 feeling · an older reading");
  assert.equal(tickNote(wren, NOW), "last tick today 15:30 · 0 failed");
  assert.equal(tickNote(card({ slug: "A", name: "A", last_tick: null })), "no tick yet");
  assert.equal(identityLine(wren), "she/her · Europe/London");
  assert.equal(identityLine(card({ slug: "A", name: "A", mind: { slug: "A", name: "A", pronouns: null, timezone: "UTC", hue: null } })), "UTC");
});

test("the house in numbers", () => {
  const unavailable = { slug: "GONE", available: false as const, reason: "this mind could not be read just now" };
  const s = summarise(house([wren, orrin, unavailable]));
  assert.equal(s.minds, 3);
  assert.equal(s.connectedNow, 1);
  assert.equal(s.memories, 1896);
  assert.equal(s.memoriesToday, 12);
  assert.equal(s.failedPasses, 1);
  assert.deepEqual(s.failedIn, ["Orrin"]);
  assert.equal(s.attention, 1);
  assert.equal(s.unavailable, 1);
  assert.equal(connectedNote(s), "1 connected now");
  assert.equal(todayNote(s), "+12 today");
  assert.deepEqual(failureNote(s), { text: "1 pass failed (Orrin)", bad: true });
  assert.equal(attentionNote(s), "thing wants a look");
  assert.equal(readableCards(house([wren, unavailable])).length, 1);
  assert.equal(attentionCount(unavailable), 0);
  assert.equal(attentionCount(orrin), 1);
});

test("a quiet house reads as quiet", () => {
  const s = summarise(house([wren]));
  assert.deepEqual(failureNote(s), { text: "every pass finished", bad: false });
  assert.equal(attentionNote(s), "all quiet");
  const none = summarise({ ...house([]), totals: { ...house([]).totals, connected: 0, memories_today: 0, last_tick: null } });
  assert.equal(connectedNote(none), "none connected now");
  assert.equal(todayNote(none), "none added today");
  assert.deepEqual(failureNote(none), { text: "no tick yet", bad: false });
});

test("the unreadable line is the accepted wording, naming the minds when the server names them all", async () => {
  const { unreadableNote, unreadableOf, ROSTER_UNREADABLE, ROSTER_UNREADABLE_NAMED } = await import("../dashboard/src/lib/roster");
  assert.equal(unreadableNote(unreadableOf({})), null);
  assert.equal(unreadableNote(unreadableOf({ unreadable_minds: 1, unreadable_slugs: ["JEM"] })), "JEM could not be read just now: its database did not answer, so it is left out here.");
  assert.equal(unreadableNote(unreadableOf({ unreadable_minds: 3, unreadable_slugs: ["A", "B", "C"] })), ROSTER_UNREADABLE_NAMED(["A", "B", "C"]));
  assert.match(ROSTER_UNREADABLE_NAMED(["A", "B", "C"]), /^A, B and C could not be read just now/);
  assert.equal(unreadableNote(unreadableOf({ unreadable_minds: 2, unreadable_slugs: ["A"] })), ROSTER_UNREADABLE(2));
});

// ── Readers that tolerate what the server may leave out ─────────────────────────────────────────────────────

import { count, list, normalizeCard, normalizeHome, normalizeMe, record, text } from "../dashboard/src/lib/normalize";

test("the helpers: a missing thing is nothing, never a throw", () => {
  assert.deepEqual(record(null), {});
  assert.deepEqual(record([1]), {});
  assert.deepEqual(list("x"), []);
  assert.equal(count("42"), 42);
  assert.equal(count(undefined, 7), 7);
  assert.equal(count(Number.NaN), 0);
  assert.equal(text(3, "x"), "x");
  assert.equal(text("", "x"), "x");
});

test("an empty or garbled home answer still reads as a house", () => {
  for (const raw of [undefined, null, {}, [], "nope", { minds: "x", totals: 3 }, { minds: [null, 3, "a", {}] }]) {
    const home = normalizeHome(raw);
    assert.deepEqual(home.minds, [], JSON.stringify(raw));
    assert.deepEqual(home.totals, { minds: 0, connected: 0, memories: 0, memories_today: 0, last_tick: null, oldest_last_tick: null, attention: 0 });
    const s = summarise(home);
    assert.equal(s.minds, 0);
    assert.equal(failureNote(s).bad, false);
  }
});

test("a card with fields missing is filled in, not dropped or crashed on", () => {
  const card = normalizeCard({ slug: "WREN", available: true, mind: { name: "Wren" } });
  assert.ok(card && card.available);
  assert.deepEqual(card.attention, []);
  assert.deepEqual(card.memories, { total: 0, today: 0, week: 0 });
  assert.equal(card.weather.word, null);
  assert.equal(card.last_tick, null);
  assert.equal(card.last_landing, null);
  assert.equal(card.connected, false);
  assert.equal(card.mind.name, "Wren");
  assert.equal(card.mind.timezone, "UTC");
  assert.equal(weatherNote(card), "No reading yet");
  assert.equal(tickNote(card), "no tick yet");
  assert.equal(presenceOf(card, NOW).text, "not seen yet");
  // No mind block at all: the name comes from the slug.
  const bare = normalizeCard({ slug: "ORRIN", available: true });
  assert.ok(bare && bare.available && bare.mind.name === "Orrin");
  // An unreadable one, and a card that is no card.
  assert.deepEqual(normalizeCard({ slug: "GONE", available: false }), { slug: "GONE", available: false, reason: "this mind could not be read just now" });
  assert.equal(normalizeCard({ available: true }), null);
  assert.equal(normalizeCard(42), null);
  // Attention that is not a list of sentences is empty or cleaned.
  const messy = normalizeCard({ slug: "A", available: true, attention: [{ kind: "tick_failed", text: "one" }, { kind: "x" }, null, "z"] });
  assert.ok(messy && messy.available);
  assert.deepEqual(messy.attention.map((a) => a.text), ["one"]);
  // The two kinds added 27 Nov keep their own names (an unknown kind is read as calls_failed).
  const newer = normalizeCard({ slug: "A", available: true, attention: [{ kind: "tick_never", text: "never" }, { kind: "embedder_retiring", text: "retired" }] });
  assert.ok(newer && newer.available);
  assert.deepEqual(newer.attention.map((a) => a.kind), ["tick_never", "embedder_retiring"]);
});

test("totals the server did not give are worked out from the cards", () => {
  const home = normalizeHome({ minds: [wren, orrin, { slug: "GONE", available: false }] });
  assert.equal(home.totals.minds, 3);
  assert.equal(home.totals.connected, 1);
  assert.equal(home.totals.memories, 1896);
  assert.equal(home.totals.attention, 1);
  assert.equal(home.totals.last_tick, "2026-10-26T15:30:00Z");
  // and when it did give them, they are its own.
  assert.equal(normalizeHome({ minds: [wren], totals: { minds: 9, memories: "5" } }).totals.memories, 5);
});

test("the readers of a house survive being handed nothing at all", () => {
  const bare = { generated_at: "", minds: [{ ...wren, attention: undefined, weather: undefined }], totals: undefined } as unknown as HomeResponse;
  const s = summarise(bare);
  assert.equal(s.attention, 0);
  assert.equal(attentionCount(bare.minds[0]), 0);
  assert.equal(weatherNote(bare.minds[0] as HomeCardOk), "No reading yet");
  assert.equal(summarise({ minds: undefined, totals: undefined } as unknown as HomeResponse).minds, 0);
});

test("a mind's own view with fields missing", () => {
  const me = normalizeMe({ mind: { name: "Wren" }, nights: {} });
  assert.equal(me.mind.name, "Wren");
  assert.deepEqual(me.what_leaves, []);
  assert.deepEqual(me.who_can_reach, []);
  assert.equal(me.nights.last_tick, null);
  assert.equal(me.weather.word, null);
  assert.equal(normalizeMe(undefined).mind.name, "Mind");
  const full = normalizeMe({ slug: "WREN", what_leaves: [{ key: "k", on: true, chosen_at: "2026-10-26T10:00:00Z" }, { nokey: 1 }], who_can_reach: [{ client: null, calls_7d: "4" }] });
  assert.equal(full.what_leaves.length, 1);
  assert.equal(full.what_leaves[0].label, "k");
  assert.equal(full.who_can_reach[0].calls_7d, 4);
});

test("home: the status strip on a card says each number, and says trouble in words as well as colour", () => {
  const ok = cardFacts(wren, NOW);
  assert.deepEqual(ok.map((f) => f.label), ["Last tick", "Needs a look", "In 7 days", "Threads open"]);
  assert.deepEqual(ok.map((f) => f.value), ["today 15:30", "0", "27", "2"], "in the mind's zone (London, GMT on 26 Oct), with its day");
  assert.deepEqual(ok.map((f) => f.tone), ["ok", "ok", "plain", "plain"]);
  const bad = cardFacts(orrin, NOW);
  assert.equal(bad[0].tone, "bad");
  assert.equal(bad[0].note, "1 pass failed");
  assert.deepEqual([bad[1].value, bad[1].tone, bad[1].note], ["1", "bad", "said above"]);
  const never = cardFacts(card({ slug: "NEW", name: "New", last_tick: null, attention: [{ kind: "tick_never", text: "The daemon has never ticked for this mind." }] }), NOW);
  assert.deepEqual([never[0].value, never[0].note, never[0].tone], ["none", "never ran", "bad"]);
});

test("home: the house strip shows the stalest mind's tick, so one healthy mind cannot hide a stalled one", () => {
  const home = {
    generated_at: minutesAgo(0), minds: [wren, orrin],
    totals: { minds: 2, connected: 1, memories: 1896, memories_today: 12, last_tick: "2026-10-26T15:30:00Z", oldest_last_tick: "2026-10-26T11:00:00Z", attention: 1 },
  } as HomeResponse;
  const facts = houseFacts(summarise(home), NOW, "UTC");
  assert.deepEqual(facts.map((f) => f.label), ["Minds", "Memories", "Every mind ticked by", "Needs a look"]);
  assert.equal(facts[2].value, "today 11:00");
  assert.equal(facts[2].tone, "bad");
  assert.equal(facts[3].tone, "bad");
  assert.equal(facts[1].value, groupDigits(1896));
});
