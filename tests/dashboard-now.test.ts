import assert from "node:assert/strict";
import test from "node:test";

import { normalizeRoom, type RoomWeatherNow } from "../dashboard/src/lib/views/room";
import {
  carryList, carryingSaid, drivesOf, latelyOf, nowLabels, nowSentence, nowSentenceText, risingLine, she, her, her2, subjectOf, towardOf,
  weatherBars, weatherDescription, weatherNote, type Who,
} from "../dashboard/src/lib/views/now";

const wren: Who = { you: false, name: "Wren", pronouns: "she/her" };
const me: Who = { you: true, name: "Wren", pronouns: "she/her" };
const unknown: Who = { you: false, name: "Orrin", pronouns: null };

const now = (over: Partial<RoomWeatherNow> = {}): RoomWeatherNow => ({
  word: "worried", source: "daemon", texture: "easy, unhurried", as_of: "2026-11-17T08:00:00.000Z", stale: false, from_feelings: 13, running_days: 1, front: null, frontLeftOut: [], ...over,
});

test("now: the pronouns, said as a person or a mind says them", () => {
  assert.equal(subjectOf("she/her"), "she");
  assert.equal(subjectOf("They/Them"), "they");
  assert.equal(subjectOf("xe/xem"), null);
  assert.equal(subjectOf(null), null);
  assert.equal(she(wren), "she");
  assert.equal(she(me), "you");
  assert.equal(she(unknown), "Orrin");
  assert.equal(her(wren), "her");
  assert.equal(her(unknown), "Orrin's");
  assert.equal(her(me), "your");
  assert.equal(her2(wren), "her");
  assert.equal(her2({ ...wren, pronouns: "he/him" }), "him");
  assert.equal(her2(me), "you");
  assert.equal(her2(unknown), "Orrin");
});

test("now: the first sentence", () => {
  assert.deepEqual(nowSentence(wren, now()), { lead: "Wren is ", word: "worried", tail: ", a day now." });
  assert.equal(nowSentenceText(nowSentence(me, now({ running_days: 3 }))), "You are worried, three days now.");
  assert.equal(nowSentenceText(nowSentence(wren, now({ running_days: 0 }))), "Wren is worried.");
  assert.equal(nowSentenceText(nowSentence(wren, now({ running_days: 14 }))), "Wren is worried, 14 days now.");
  assert.deepEqual(nowSentence(wren, now({ word: null })), { lead: "Wren has no weather yet.", word: null, tail: "" });
  assert.equal(nowSentenceText(nowSentence(me, now({ word: null }))), "You have no weather yet.");
});

test("now: the weather bars, today brightest, a day without a reading a sliver", () => {
  const days = [
    { day: "2026-11-14", word: null, readings: 0, word_count: 0 },
    { day: "2026-11-15", word: "easy", readings: 4, word_count: 4 },
    { day: "2026-11-16", word: "uneasy", readings: 2, word_count: 1 },
    { day: "2026-11-17", word: "worried", readings: 1, word_count: 1 },
  ];
  const bars = weatherBars(days);
  assert.deepEqual(bars.map((b) => b.tone), ["none", "past", "past", "today"]);
  assert.equal(bars[0].height, 8);
  assert.equal(bars[1].height, 100);
  assert.equal(bars[2].height, 50);
  assert.equal(bars[3].height, 25);
  assert.equal(bars[3].label, "today, Tue 17 Nov: worried");
  assert.equal(bars[0].label, "Sat 14 Nov: no reading");
  assert.deepEqual(bars.map((b) => b.tick), ["S", "S", "M", "now"]);
  // The word's own count of the day's feeling words (round 2, dashboard #13: it was the day's every reading).
  assert.equal(bars[3].detail, "Today, Tue 17 Nov · worried · 1 of 1 feeling word");
  assert.equal(bars[1].detail, "Sun 15 Nov · easy · 4 of 4 feeling words");
  assert.equal(bars[2].detail, "Mon 16 Nov · uneasy · 1 of 2 feeling words");
  assert.equal(bars[0].detail, "Sat 14 Nov · no reading");
  assert.equal(weatherBars([{ day: "2026-11-17", word: null, readings: 2, word_count: 0 }])[0].detail, "Today, Tue 17 Nov · no reading · 2 feeling words, too few to read");
  assert.equal(weatherBars([{ day: "2026-11-17", word: "easy", readings: 9, word_count: 0 }])[0].detail, "Today, Tue 17 Nov · easy", "an older server sends no word count: no count is said");
  // All days empty: nothing is taller than a sliver, and the count is not divided by zero.
  assert.deepEqual(weatherBars([{ day: "2026-11-17", word: "easy", readings: 0, word_count: 0 }]).map((b) => b.height), [8]);
  assert.deepEqual(weatherBars([]), []);
});

test("now: the drawing is described in full for a screen reader", () => {
  const text = weatherDescription([
    { day: "2026-11-16", word: "easy", readings: 3, word_count: 3 },
    { day: "2026-11-17", word: null, readings: 0, word_count: 0 },
  ]);
  assert.match(text, /^Weather over the last two days, oldest first\./);
  assert.match(text, /Mon 16 Nov: easy/);
  assert.match(text, /today, Tue 17 Nov: no reading/);
  assert.match(text, /today is the brightest/);
  assert.equal(weatherDescription([]), "No weather has been read in the last days.");
});

test("now: where the word came from", () => {
  assert.equal(weatherNote(wren, now()), "The night read her mood from 13 feelings; it is not a word she chose. The texture of it: easy, unhurried.");
  assert.equal(weatherNote(me, now()), "The night read your mood from 13 feelings. It is not a word you chose. The texture of it: easy, unhurried.");
  assert.equal(weatherNote(unknown, now({ from_feelings: null, texture: null })), "The night read Orrin's mood; it is not a word Orrin chose.");
  assert.match(weatherNote(wren, now({ source: "cloud" })), /^Wren's own words, weighted/);
  assert.match(weatherNote(me, now({ source: "cloud" })), /^Your own words/);
  assert.match(weatherNote(wren, now({ stale: true })), /This is an older reading\.$/);
  assert.match(weatherNote(wren, now({ front: { kind: "settled_warm", days: 3 } })), /A standing front: settled warm, 3 days\./);
  // Ghost's review of #12: with front_coverage on, the days its floor left out are said beside the front.
  assert.match(weatherNote(wren, now({ frontLeftOut: ["2026-11-28", "2026-11-27"] })), /Two recent days not counted toward a front: too few of their feeling words could be read\./);
  assert.match(weatherNote(wren, now({ frontLeftOut: ["2026-11-28"] })), /One recent day not counted toward a front: too few of its feeling words could be read\./);
  assert.doesNotMatch(weatherNote(wren, now()), /not counted/);
  assert.equal(weatherNote(wren, now({ word: null })), "Nothing has read the mood yet.");
  assert.equal(weatherNote(me, now({ word: null })), "Nothing has read your mood yet.");
});

test("now: the section labels follow who is speaking", () => {
  assert.equal(nowLabels(wren).carrying, "what she means to do");
  assert.equal(nowLabels(unknown).carrying, "what Orrin means to do");
  assert.equal(nowLabels(me).carrying, "what you have said you will do");
  assert.equal(nowLabels(me).toward, "how you feel about people and things");
  assert.equal(nowLabels(wren).toward, "how she feels about people and things");
});

test("now: the drives are drawn again, and a mind with none sees no section", () => {
  const drives = { note: null, open_wants: 2, gauge: [{ name: "making", level: 0.62, feel: "itchy" }, { name: "rest", level: 0.2, feel: null }] };
  assert.deepEqual(drivesOf(wren, drives), {
    rows: [{ name: "making", percent: 62, feel: "itchy" }, { name: "rest", percent: 20, feel: null }],
    wants: "2 quiet wants are open.",
    empty: null,
  });
  assert.equal(drivesOf(wren, { ...drives, open_wants: 1 })?.wants, "1 quiet want is open.");
  assert.equal(drivesOf(wren, null), null);
  assert.equal(drivesOf(wren, { note: "no drives walked in yet", open_wants: 0, gauge: [] }), null);
  assert.equal(drivesOf(me, { note: "no drives walked in yet", open_wants: 1, gauge: [] })?.empty, "You have walked in no drive yet.");
  assert.equal(nowLabels(wren).drives, "what moves her, and how strongly");
  assert.equal(nowLabels(me).drives, "what moves you, and how strongly");
});

const thread = (over: Record<string, unknown>) => ({ id: "1", kind: "question", priority: "medium", label: "Ask Ada.", age_days: 3, resurface_at: null, waiting_on: null, ...over }) as never;

test("now: what is carried, lettered, with what is pressing", () => {
  const list = carryList(wren, {
    open: 14,
    stale: 2,
    threads: [
      thread({ id: "7", priority: "high", label: "Ask Ada how Ines is.", age_days: 1, waiting_on: "Ada" }),
      thread({ id: "8", label: "Buy the pond liner.", age_days: 8, resurface_at: "2026-11-28T00:00:00Z" }),
      thread({ id: "9", label: "Something new.", age_days: 0 }),
    ],
  });
  assert.deepEqual(list.items.map((i) => i.letter), ["a", "b", "c"]);
  assert.equal(list.items[0].side, "high · 1 day");
  assert.equal(list.items[0].hot, true);
  assert.equal(list.items[0].note, "waiting on Ada");
  assert.equal(list.items[1].side, "8 days");
  assert.equal(list.items[1].hot, false);
  assert.equal(list.items[1].note, "back 28 Nov");
  assert.equal(list.items[2].side, "today");
  assert.equal(list.more, "11 more are open, and not shown here. Two have gone untouched for a while.");
  assert.equal(list.empty, null);
});

test("now: a high thread left three weeks reads as medium, and says what it was set to", () => {
  const list = carryList(wren, { open: 1, stale: 1, threads: [thread({ priority: "medium", stored_priority: "high", decayed_from_days: 24, waiting_on: "Ada" })] });
  assert.equal(list.items[0].hot, false);
  assert.equal(list.items[0].note, "set high, untouched 24 days · waiting on Ada");
  const fresh = carryList(wren, { open: 1, stale: 0, threads: [thread({ priority: "high", stored_priority: null, decayed_from_days: null })] });
  assert.equal(fresh.items[0].note, null);
});

test("now: nothing carried, and a thread with nothing known", () => {
  assert.deepEqual(carryList(wren, { open: 0, stale: 0, threads: [] }), { items: [], more: null, empty: "Wren is carrying nothing just now." });
  assert.equal(carryList(me, { open: 0, stale: 0, threads: [] }).empty, "You are carrying nothing just now.");
  const bare = carryList(wren, { open: 1, stale: 0, threads: [thread({ age_days: null, priority: null })] });
  assert.equal(bare.items[0].side, null);
  assert.equal(bare.items[0].note, null);
  assert.equal(bare.more, null);
  // Past the 26th letter a thread is numbered, so the list never says "undefined".
  const many = carryList(wren, { open: 30, stale: 0, threads: Array.from({ length: 28 }, (_, i) => thread({ id: String(i) })) });
  assert.equal(many.items[26].letter, "27");
});

test("now: the line above the sections in the own view", () => {
  assert.equal(carryingSaid(me, 2), "You are carrying two things.");
  assert.equal(carryingSaid(me, 1), "You are carrying one thing.");
  assert.equal(carryingSaid(me, 0), "You are carrying nothing just now.");
  assert.equal(carryingSaid(me, 15), "You are carrying 15 things.");
});

test("now: how the mind feels toward people", () => {
  const t = towardOf(wren, [
    { name: "Ada", feeling: "worried", intensity: 0.6, at: null, feelings: 4 },
    { name: "Ines", feeling: "concern", intensity: null, at: null, feelings: 1 },
  ]);
  assert.deepEqual(t.pairs, [{ name: "Ada", feeling: "worried" }, { name: "Ines", feeling: "concern" }]);
  assert.equal(t.empty, null);
  assert.equal(towardOf(wren, []).empty, "Nothing is written yet about how she feels about anyone.");
  assert.equal(towardOf(me, []).empty, "You have not written down how you feel about anyone yet.");
});

test("now: the three newest things written", () => {
  const nowMs = Date.parse("2026-11-17T12:00:00Z");
  const lately = [
    { kind: "memory", id: "9", at: "2026-11-17T09:24:00Z", entity: "the sea", text: "I keep trying to picture it.", emotion: "worried" },
    { kind: "journal", id: "4", at: "2026-11-16T22:00:00Z", entity: null, text: "Writing this so I remember.", emotion: "steady" },
    { kind: "memory", id: "3", at: "2026-11-15T10:00:00Z", entity: "owls", text: "No owls tonight.", emotion: null },
    { kind: "memory", id: "2", at: "2026-11-14T10:00:00Z", entity: "x", text: "Fourth, not shown.", emotion: null },
  ] as never;
  const out = latelyOf(me, lately, 162, nowMs, "Europe/London");
  assert.equal(out.items.length, 3);
  assert.deepEqual(out.items.map((i) => i.when), ["09:24", "16 Nov", "15 Nov"]);
  assert.deepEqual(out.items.map((i) => i.meta), ["the sea · worried", "journal · steady", "owls"]);
  assert.deepEqual(out.items.map((i) => i.journal), [false, true, false]);
  assert.equal(out.total, "You hold 162 memories in all.");
  assert.equal(latelyOf(wren, lately, 1, nowMs, "UTC").total, "Wren holds 1 memory in all.");
  const none = latelyOf(wren, [], 0, nowMs, "UTC");
  assert.equal(none.total, null);
  assert.equal(none.empty, "Wren has written nothing yet.");
  assert.equal(latelyOf(me, [], 0, nowMs, "UTC").empty, "You have written nothing yet.");
});

test("now: the line at the foot, down to Rising", () => {
  const b = (over: Record<string, unknown>) => ({ patterns: 0, pattern_pairs: [], offers_waiting: 0, orphans: 0, risen_from_the_deep: 0, dreams: { model_voice: false, last_date: null }, ...over }) as never;
  assert.equal(risingLine(wren, b({ offers_waiting: 16, risen_from_the_deep: 2 })), "16 offers wait for her. Two have risen from the deep in the last day.");
  assert.equal(risingLine(me, b({ offers_waiting: 1 })), "One offer waits for you.");
  assert.equal(risingLine(unknown, b({ offers_waiting: 3 })), "Three offers wait for Orrin.");
  assert.equal(risingLine(wren, b({})), "Nothing is rising just now.");
});

test("now: it reads a server's Room, and an empty one", () => {
  const room = normalizeRoom({
    slug: "WREN",
    mind: { slug: "WREN", name: "Wren", pronouns: "she/her", timezone: "UTC" },
    weather: { now: { word: "easy", running_days: 2, source: "daemon", from_feelings: 5 }, days: [{ day: "2026-11-17", word: "easy", readings: 3 }] },
    carrying: { open: 1, stale: 0, threads: [{ id: 1, label: "Ask Ada.", age_days: 2, priority: "high" }] },
  });
  assert.equal(nowSentenceText(nowSentence(wren, room.weather.now)), "Wren is easy, two days now.");
  assert.equal(carryList(wren, room.carrying).items[0].side, "high · 2 days");
  const empty = normalizeRoom(null);
  assert.equal(nowSentenceText(nowSentence(wren, empty.weather.now)), "Wren has no weather yet.");
  assert.deepEqual(weatherBars(empty.weather.days), []);
});
