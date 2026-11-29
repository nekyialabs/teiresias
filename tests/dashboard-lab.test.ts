import assert from "node:assert/strict";
import test from "node:test";

import {
  COUNT_TABLE, countCards, dayStrength, dayTitle, dreamsWords, drivesWords, normalizeLab, stateColour, stateWord, statusWords, tickHeading, weatherCaption,
} from "../dashboard/src/lib/views/lab";
import { normalizeTick, normalizeTicks, passDoing, passTook, tickResult } from "../dashboard/src/lib/views/ticks";
import { bytesLabel, msLabel, whenLabel } from "../dashboard/src/lib/views/units";

const NOW = Date.parse("2026-10-26T15:34:00Z");

const labAnswer = {
  view: "lab",
  slug: "WREN",
  generated_at: "2026-10-26T15:34:00.000Z",
  status: "1 to look at",
  instruments: [
    { key: "subconscious", label: "Subconscious", state: "ok", detail: "fresh · 1 min ago", numbers: { age_minutes: 1 } },
    { key: "graph", label: "Graph", state: "watch", detail: "206 of 214 connected · 8 alone", numbers: {} },
    { key: "mystery", label: "Mystery", state: "on fire", detail: "?" },
    { label: "no key" },
  ],
  counts: {
    entities: 214,
    memories: { total: 1284, live: 1269, archived: 12, superseded: 3 },
    threads: { open: 2, resolved: 41, stale: 0 },
    episodes: { total: 18, week: 1 },
    spine: 9,
    compass: 6,
    lessons: { kept: 4, used_week: 1 },
    predictions: { open: 2, next_due: "2026-11-14" },
    weather: { days: [{ day: "2026-10-25", word: "easy", readings: 9, word_count: 4, valence: 0.5 }, { day: "2026-10-26", word: null, readings: 0, word_count: 0, valence: null }], now: "easy, unhurried", fronts: 0, running_days: 3 },
    dreams: { dreaming: false, model_voice: false, total: 0, last_date: null },
    drives: { count: 3, highest: { name: "curiosity", level: 0.71 } },
  },
  last_tick: {
    at: "2026-10-26T15:30:00.000Z", night: false, passes: 3, passes_ok: 2, passes_failed: 1, ms: 790, notes: "1 older memory rose",
    detail: [
      { pass: "Redolence", status: "ok", ms: 640, n: 1, ref: null, note: "1 older memory rose" },
      { pass: "Proposals", status: "ok", ms: 112, n: 0, ref: null, note: null },
      { pass: "Reflection", status: "fail", ms: 38, n: null, ref: null, note: "failed; the cause is in the server log" },
    ],
  },
  next_tick_expected: "2026-10-26T16:00:00.000Z",
  tick_every_minutes: 30,
  unembedded_note: null,
};

test("units: sizes, durations and moments in plain words", () => {
  assert.equal(bytesLabel(0), "0 B");
  assert.equal(bytesLabel(1536), "1.5 KB");
  assert.equal(bytesLabel(43_000_000), "41 MB");
  assert.equal(bytesLabel(-1), "unknown size");
  assert.equal(msLabel(38), "38 ms");
  assert.equal(msLabel(1900), "1.9 s");
  assert.equal(msLabel(12_400), "12 s");
  assert.equal(msLabel(64_000), "1 min 4 s");
  assert.equal(msLabel(120_000), "2 min");
  assert.equal(msLabel(null), "none");
  assert.equal(whenLabel("2026-10-26T15:24:00Z", NOW, "UTC"), "today 15:24");
  assert.equal(whenLabel("2026-10-25T21:40:00Z", NOW, "UTC"), "yesterday 21:40");
  assert.equal(whenLabel("2026-10-12T08:00:00Z", NOW, "UTC"), "12 Oct");
  assert.equal(whenLabel("2025-10-12T08:00:00Z", NOW, "UTC"), "12 Oct 2025");
  assert.equal(whenLabel(null, NOW), "never");
  // The day is the mind's day, not the machine's: 23:30 UTC is already tomorrow in Auckland.
  assert.equal(whenLabel("2026-10-26T23:30:00Z", Date.parse("2026-10-26T23:40:00Z"), "Pacific/Auckland"), "today 12:30");
  assert.equal(whenLabel("2026-10-26T23:30:00Z", Date.parse("2026-10-27T12:40:00Z"), "UTC"), "yesterday 23:30");
});

test("ticks: read tolerantly, and put in a line", () => {
  const tick = normalizeTick(labAnswer.last_tick)!;
  assert.equal(tick.passes, 3);
  assert.equal(tick.detail.length, 3);
  assert.deepEqual(tickResult(tick), { text: "2 of 3 ok · 1 failed", failed: true });
  assert.deepEqual(tickResult({ ...tick, passes_failed: 0, passes_ok: 3 }), { text: "3 of 3 ok", failed: false });
  assert.equal(passDoing(tick.detail[0]), "1 older memory rose");
  assert.equal(passDoing(tick.detail[1]), "ran; nothing to count");
  assert.equal(passDoing(tick.detail[2]), "failed; the cause is in the server log");
  assert.equal(passTook(tick.detail[0]), "640 ms");
  // A tick with no time cannot be placed; a pass with no name is dropped; a missing list is empty.
  assert.equal(normalizeTick({ passes: 2 }), null);
  assert.equal(normalizeTick(null), null);
  assert.deepEqual(normalizeTick({ at: "2026-10-26T15:30:00Z", detail: [{ status: "ok" }, { pass: "Archive" }] })!.detail.map((p) => p.pass), ["Archive"]);
  assert.deepEqual(normalizeTicks("not a list"), []);
  assert.equal(normalizeTick({ at: "2026-10-26T15:30:00Z" })!.night, false);
});

test("lab: every field is read through the tolerant helpers", () => {
  const lab = normalizeLab(labAnswer);
  assert.equal(lab.instruments.length, 3, "an instrument with no key is dropped");
  assert.equal(lab.instruments[2].state, "unknown", "a state we do not know reads as unknown, never as a fault");
  assert.equal(lab.counts.memories.superseded, 3);
  assert.equal(lab.counts.weather.days.length, 2);
  assert.equal(lab.counts.drives.highest?.name, "curiosity");
  assert.equal(lab.last_tick?.at, "2026-10-26T15:30:00.000Z");
  assert.equal(lab.tick_every_minutes, 30);

  // An empty or wrong answer is a Lab with nothing in it, not a blank page.
  for (const bad of [null, undefined, 7, "x", [], {}]) {
    const empty = normalizeLab(bad);
    assert.deepEqual(empty.instruments, []);
    assert.equal(empty.counts.entities, 0);
    assert.equal(empty.counts.weather.days.length, 0);
    assert.equal(empty.counts.predictions.next_due, null);
    assert.equal(empty.last_tick, null);
    assert.equal(empty.tick_every_minutes, 30);
  }
  // A count that pg sent as a string is a number.
  assert.equal(normalizeLab({ counts: { entities: "214", memories: { total: "1284" } } }).counts.memories.total, 1284);
});

test("lab: the states have a colour from a token, and a word for a screen reader; there is no red", () => {
  for (const state of ["ok", "watch", "unknown"] as const) {
    assert.match(stateColour(state), /^var\(--[a-z0-9-]+\)$/);
    assert.ok(stateWord(state).length > 0);
  }
  assert.notEqual(stateColour("watch"), "var(--red)");
  assert.equal(statusWords(normalizeLab(labAnswer)), "1 to look at");
  assert.equal(statusWords(normalizeLab({ instruments: [{ key: "a", state: "watch" }, { key: "b", state: "watch" }] })), "2 to look at");
  assert.equal(statusWords(normalizeLab({ instruments: [{ key: "a", state: "ok" }] })), "all well");
});

test("lab: the counts become cards that open a table of the database", () => {
  const cards = countCards(normalizeLab(labAnswer).counts);
  assert.deepEqual(cards.map((c) => c.key), ["entities", "memories", "threads", "episodes", "spine", "compass", "lessons", "predictions"]);
  const byKey = Object.fromEntries(cards.map((c) => [c.key, c]));
  assert.equal(byKey.memories.value, "1,284");
  assert.equal(byKey.memories.sub, "12 archived · 3 superseded");
  assert.equal(byKey.memories.table, "observations");
  assert.equal(byKey.threads.value, "2");
  assert.equal(byKey.threads.sub, "open · 41 resolved");
  assert.equal(byKey.episodes.table, "events");
  assert.equal(byKey.spine.table, "identity");
  assert.equal(byKey.predictions.sub, "open · next due 14 Nov");
  assert.equal(countCards(normalizeLab({ counts: { memories: { total: 5 } } }).counts)[1].sub, "all live");
  for (const card of cards) assert.equal(card.table, (COUNT_TABLE as Record<string, string>)[card.key]);
});

test("lab: the weather boxes, dreams and drives", () => {
  const weather = normalizeLab(labAnswer).counts.weather;
  assert.equal(dayStrength(weather.days[1]), null, "a day with no reading has no box colour");
  assert.equal(dayStrength({ day: "d", word: "w", readings: 1, word_count: 1, valence: 1 }), 1);
  assert.equal(dayStrength({ day: "d", word: "w", readings: 1, word_count: 1, valence: -1 }), 0.35);
  assert.equal(dayStrength({ day: "d", word: "w", readings: 1, word_count: 1, valence: null }), 0.55);
  assert.equal(dayStrength({ day: "d", word: "w", readings: 1, word_count: 1, valence: 9 }), 1, "valence is held to its range");
  // The word's own count of the day's feeling words (round 2, dashboard #13), never the day's every reading.
  assert.equal(dayTitle(weather.days[0]), "2026-10-25: easy (4 of 9 feeling words)");
  assert.equal(dayTitle(weather.days[1]), "2026-10-26: no reading");
  assert.equal(dayTitle({ day: "2026-10-25", word: "easy", readings: 4, word_count: 0, valence: null }), "2026-10-25: easy", "an older server sends no word count: no count is said");
  assert.deepEqual(weatherCaption(weather), { days: "2 days", fronts: "0 fronts" });
  assert.equal(dreamsWords(normalizeLab(labAnswer).counts.dreams).value, "off");
  assert.match(dreamsWords({ dreaming: true, model_voice: false, total: 3, last_date: "2026-10-25" }).sub, /plain template · last 25 Oct/);
  assert.equal(drivesWords({ count: 3, highest: { name: "curiosity", level: 0.7 } }).sub, "curiosity highest");
  assert.equal(drivesWords({ count: 0, highest: null }).value, "0");
});

test("lab: the tick heading says night only for a night tick", () => {
  const tick = normalizeLab(labAnswer).last_tick!;
  assert.equal(tickHeading(tick), "The latest tick's work");
  assert.equal(tickHeading({ ...tick, night: true }), "Last night's work");
});
