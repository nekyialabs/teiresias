import assert from "node:assert/strict";
import test from "node:test";

import {
  beneathLine, beneathVoice, calendarDate, carryingTitle, constellation, dayLabel, feelingsNote, frontSentence, hourBars, hoursOf, isRoomEmpty,
  latelyMeta, latelyTime, ledgerLabel, levelPercent, normalizeRoom, runningSentence, sourceSentence, threadChip, threadMeta, tickLine, topToolsLine,
  weatherFoot, weatherStrip, type RoomView, type RoomThread,
} from "../dashboard/src/lib/views/room";

/** What the server sends for a Room (src/http/screens/room.ts), for a mind with something in it. */
function serverRoom(): Record<string, unknown> {
  return {
    view: "room",
    slug: "WREN",
    generated_at: "2026-10-26T15:34:00.000Z",
    mind: { slug: "WREN", name: "Wren", pronouns: "she/her", timezone: "Europe/London", hue: "amber", last_seen: "2026-10-26T15:30:00.000Z", connected: true },
    weather: {
      now: { word: "easy, unhurried", source: "cloud", dominant: "easy", texture: "soft", valence: 0.4, arousal: 0.2, as_of: "2026-10-26T15:30:00.000Z", age_minutes: 4, stale: false, from_feelings: 11, running_days: 3, cloud: null, front: { kind: "settled_warm", days: 3, avg_valence: 0.4 } },
      days: [
        { day: "2026-10-24", word: null, readings: 0, valence: null },
        { day: "2026-10-25", word: "easy", readings: 4, valence: 0.3 },
        { day: "2026-10-26", word: "uneasy", readings: 2, valence: -0.1 },
      ],
    },
    carrying: {
      open: 14,
      stale: 2,
      threads: [{ id: "7", kind: "question", priority: "high", label: "Ask Ada how Ines is.", age_days: 3, resurface_at: null, waiting_on: "Ada" }],
    },
    how_they_sit: [{ name: "Ada", feeling: "warm", intensity: 0.7, at: "2026-10-26T15:00:00.000Z", feelings: 8 }],
    drives: { note: "As the last tick left them.", open_wants: 2, gauge: [{ name: "Connection", level: 0.724, feel: "full" }] },
    beneath: { patterns: 1, pattern_pairs: [{ a: "Ada", b: "things left unfinished", count: 4 }], offers_waiting: 2, orphans: 0, risen_from_the_deep: 1, dreams: { model_voice: false, last_date: null } },
    lately: [{ kind: "memory", id: "1300", at: "2026-10-26T15:24:00.000Z", entity: "Ada", text: "Ada laughed.", emotion: "warm", weight: null }],
    memories: { total: 1284, today: 12, week: 27 },
    ledger_today: { since: "2026-10-26T00:00:00.000Z", calls: 24, by_hour: Array.from({ length: 24 }, (_, h) => (h === 14 ? 19 : h === 15 ? 5 : 0)), top_tools: [{ tool: "mind_write", count: 19 }], last_tick: { at: "2026-10-26T15:30:00.000Z", passes: 21, passes_failed: 0 }, next_tick_expected: "2026-10-26T16:00:00.000Z" },
    search_by_meaning: true,
  };
}

test("room: the reader keeps what the server sent", () => {
  const r = normalizeRoom(serverRoom());
  assert.equal(r.slug, "WREN");
  assert.equal(r.mind.name, "Wren");
  assert.equal(r.mind.connected, true);
  assert.equal(r.weather.now.word, "easy, unhurried");
  assert.equal(r.weather.now.source, "cloud");
  assert.deepEqual(r.weather.now.front, { kind: "settled_warm", days: 3 });
  assert.equal(r.weather.days.length, 3);
  assert.equal(r.carrying.threads[0].label, "Ask Ada how Ines is.");
  assert.equal(r.carrying.threads[0].age_days, 3);
  assert.equal(r.how_they_sit[0].feelings, 8);
  assert.equal(r.drives?.gauge[0].level, 0.724);
  assert.equal(r.beneath.pattern_pairs[0].b, "things left unfinished");
  assert.equal(r.lately[0].kind, "memory");
  assert.equal(r.ledger_today.by_hour[14], 19);
  assert.equal(r.search_by_meaning, true);
});

test("room: a server that leaves things out does not break the reader", () => {
  for (const bad of [null, undefined, 7, "x", [], {}, { weather: 3, carrying: "no", ledger_today: [] }]) {
    const r = normalizeRoom(bad);
    assert.equal(r.view, "room");
    assert.equal(r.weather.now.word, null);
    assert.deepEqual(r.weather.days, []);
    assert.equal(r.carrying.open, 0);
    assert.deepEqual(r.carrying.threads, []);
    assert.equal(r.drives, null);
    assert.equal(r.ledger_today.by_hour.length, 24);
    assert.equal(r.ledger_today.calls, 0);
    assert.equal(r.search_by_meaning, false);
    assert.ok(isRoomEmpty(r));
  }
});

test("room: rows with no name, text or id are dropped; counts that came as strings are numbers", () => {
  const r = normalizeRoom({
    ...serverRoom(),
    carrying: { open: "5", stale: "1", threads: [{ label: "no id" }, { id: 3, label: "with an id" }, null] },
    how_they_sit: [{ feeling: "warm" }, { name: "Ada", feeling: "warm", feelings: "2" }],
    lately: [{ text: "" }, { kind: "journal", id: 9, text: "A quiet day." }],
    ledger_today: { calls: "3", by_hour: [1, "2", -4, "x"], top_tools: [{ tool: "a", count: "2" }, { count: 1 }] },
  });
  assert.equal(r.carrying.open, 5);
  assert.equal(r.carrying.stale, 1);
  assert.deepEqual(r.carrying.threads.map((t) => t.id), ["3"]);
  assert.deepEqual(r.how_they_sit.map((f) => f.name), ["Ada"]);
  assert.equal(r.how_they_sit[0].feelings, 2);
  assert.deepEqual(r.lately.map((l) => l.kind), ["journal"]);
  assert.equal(r.ledger_today.calls, 3);
  assert.deepEqual(r.ledger_today.by_hour.slice(0, 5), [1, 2, 0, 0, 0]);
  assert.deepEqual(r.ledger_today.top_tools, [{ tool: "a", count: 2 }]);
});

test("room: a drive's level stays between 0 and 1", () => {
  const r = normalizeRoom({ ...serverRoom(), drives: { gauge: [{ name: "a", level: 4 }, { name: "b", level: -2 }, { name: "c", level: 0.5 }] } });
  assert.deepEqual(r.drives?.gauge.map((d) => d.level), [1, 0, 0.5]);
  assert.equal(levelPercent(0.724), 72);
  assert.equal(levelPercent(9), 100);
});

test("room: the weather strip says which days are the weather now, which are another, and which have no reading", () => {
  const days = [
    { day: "2026-10-22", word: null, readings: 0, word_count: 0 },
    { day: "2026-10-23", word: "uneasy", readings: 2, word_count: 2 },
    { day: "2026-10-24", word: "easy", readings: 3, word_count: 3 },
    { day: "2026-10-25", word: "Easy, unhurried", readings: 3, word_count: 3 },
  ];
  const strip = weatherStrip(days, "easy, unhurried");
  assert.deepEqual(strip.map((c) => c.tone), ["none", "other", "same", "same"]);
  assert.equal(strip[0].label, "Thu 22 Oct: no reading");
  assert.equal(strip[1].label, "Fri 23 Oct: uneasy");
  // With no word now, no day is the same as it.
  assert.deepEqual(weatherStrip(days, null).map((c) => c.tone), ["none", "other", "other", "other"]);
  assert.equal(dayLabel("not a day"), "not a day");
});

test("room: the sentences under the weather word", () => {
  assert.equal(runningSentence(3), "Three days running.");
  assert.equal(runningSentence(1), "One day running.");
  assert.equal(runningSentence(0), null);
  assert.equal(runningSentence(Number.NaN), null);
  const now = normalizeRoom(serverRoom()).weather.now;
  assert.match(sourceSentence(now, "Wren") ?? "", /Wren's own words/);
  assert.match(sourceSentence({ ...now, source: "daemon" }, "Wren") ?? "", /night's reading/);
  assert.equal(sourceSentence({ ...now, word: null }, "Wren"), null);
  assert.equal(frontSentence(now), "A standing front: settled warm, 3 days.");
  assert.equal(frontSentence({ ...now, front: null }), null);
  assert.deepEqual(now.frontLeftOut, [], "a server that sends no days left out: none");
  const sent = serverRoom();
  ((sent.weather as Record<string, Record<string, unknown>>).now).front_left_out = ["2026-10-25", 7, "2026-10-24"];
  assert.deepEqual(normalizeRoom(sent).weather.now.frontLeftOut, ["2026-10-25", "2026-10-24"], "the days, and nothing that is not one");
  assert.equal(weatherFoot(now, "Europe/London"), "from 11 feelings · read 15:30");
  assert.equal(weatherFoot({ ...now, stale: true }, "Europe/London"), "from 11 feelings · read 15:30 · an older reading");
  assert.equal(weatherFoot({ ...now, word: null }, "Europe/London"), "no reading yet");
});

test("room: a thread's chip says its urgency when it has one, and what kind it is when not", () => {
  const t = (over: Partial<RoomThread>): RoomThread => ({ id: "1", kind: "task", priority: "medium", label: "x", age_days: null, resurface_at: null, waiting_on: null, ...over });
  assert.deepEqual(threadChip(t({ priority: "high" })), { text: "high", tone: "amber" });
  assert.deepEqual(threadChip(t({ priority: "urgent" })), { text: "urgent", tone: "red" });
  assert.deepEqual(threadChip(t({ priority: "critical" })), { text: "critical", tone: "red" });
  assert.deepEqual(threadChip(t({})), { text: "task", tone: "plain" });
  assert.deepEqual(threadChip(t({ kind: null, priority: null })), { text: "thread", tone: "plain" });
  assert.equal(threadMeta(t({ age_days: 3, waiting_on: "Ada" })), "open 3 days · waiting on Ada");
  assert.equal(threadMeta(t({ age_days: 0 })), "opened today");
  // A high one shown as medium after three weeks untouched says what it was set to (fix plan PR 10).
  assert.equal(threadMeta(t({ age_days: 40, stored_priority: "high", decayed_from_days: 30 })), "open 40 days · set high, untouched 30 days");
  assert.equal(threadMeta(t({ age_days: 1, resurface_at: "2026-10-28T00:00:00Z" })), "open 1 day · back 28 Oct");
  assert.equal(threadMeta(t({})), "");
  assert.equal(carryingTitle({ open: 2, stale: 0, threads: [] }), "Carrying · 2 open");
  assert.equal(carryingTitle({ open: 1284, stale: 3, threads: [] }), "Carrying · 1,284 open · 3 untouched");
});

test("room: beneath says the strongest pattern, or that nothing is rising, and the line under it names only what is there", () => {
  const b = normalizeRoom(serverRoom()).beneath;
  assert.equal(beneathVoice(b), "Ada, and things left unfinished.");
  assert.equal(beneathVoice({ ...b, pattern_pairs: [] }), "Nothing is rising just now.");
  assert.equal(beneathVoice({ ...b, pattern_pairs: [{ a: "", b: "Frost", count: 2 }] }), "Frost.");
  // A server that does not send `dreaming` (line 32) is read the old way: the voice stands for both.
  assert.equal(beneathLine(b), "1 pattern returning · 2 offers waiting · 1 risen from the deep · no dreams (search by meaning is off)");
  const quiet = { ...b, patterns: 0, offers_waiting: 0, risen_from_the_deep: 0 };
  assert.equal(beneathLine(quiet), "no dreams (search by meaning is off)");
  assert.equal(beneathLine({ ...quiet, dreams: { dreaming: true, model_voice: true, last_date: "2026-10-25T00:00:00.000Z" } }), "last dream 25 Oct");
  assert.equal(beneathLine({ ...quiet, dreams: { dreaming: true, model_voice: true, last_date: null } }), "no dream yet");
  // Audit 3#4: dreaming with the model's voice off is the plain template, not "off".
  assert.equal(beneathLine({ ...quiet, dreams: { dreaming: true, model_voice: false, last_date: "2026-10-25" } }), "last dream 25 Oct (plain template)");
  assert.equal(beneathLine({ ...quiet, dreams: { dreaming: true, model_voice: false, last_date: null } }), "no dream yet (plain template)");
  assert.equal(beneathLine({ ...quiet, dreams: { dreaming: false, model_voice: true, last_date: "2026-10-25" } }), "no dreams (search by meaning is off)");
  assert.equal(calendarDate("2026-10-25"), "25 Oct");
  assert.equal(calendarDate("soon"), "soon");
});

test("room: how they sit and lately", () => {
  const r = normalizeRoom(serverRoom());
  assert.equal(feelingsNote(r.how_they_sit[0]), "from 8 feelings");
  const nowMs = Date.parse("2026-10-26T15:34:00Z");
  // The same day in the mind's own zone: a clock time. Another day: a date.
  assert.equal(latelyTime("2026-10-26T15:24:00Z", nowMs, "Europe/London"), "15:24");
  assert.equal(latelyTime("2026-10-25T15:24:00Z", nowMs, "Europe/London"), "25 Oct");
  assert.equal(latelyTime(null, nowMs, "Europe/London"), "");
  assert.equal(latelyTime("nonsense", nowMs, "Europe/London"), "");
  // 23:30 in London on the 26th is already the 27th in Tokyo.
  assert.equal(latelyTime("2026-10-26T23:30:00Z", Date.parse("2026-10-26T23:40:00Z"), "Asia/Tokyo"), "08:30");
  assert.equal(latelyMeta(r.lately[0]), "Ada · warm");
  assert.equal(latelyMeta({ ...r.lately[0], kind: "journal", entity: null, emotion: null }), "journal");
});

test("room: the ledger's bars, and what is said of them", () => {
  const by = Array.from({ length: 24 }, (_, h) => (h === 14 ? 19 : h === 15 ? 8 : h === 9 ? 2 : 0));
  const bars = hourBars(by);
  assert.equal(bars.length, 24);
  assert.equal(bars[14].height, 100);
  assert.equal(bars[14].hot, true);
  assert.equal(bars[15].height, Math.round((8 / 19) * 100));
  assert.equal(bars[15].hot, true, "8 of 19 is over 40%");
  assert.equal(bars[9].hot, false);
  assert.equal(bars[0].height, 4, "an empty hour is a sliver");
  assert.ok(hourBars([]).every((b) => b.height === 4 && !b.hot), "no calls: no hot hour");
  assert.equal(ledgerLabel(by), "Tool calls per hour today: most between 14:00 and 16:00");
  assert.equal(ledgerLabel(Array(24).fill(0)), "Tool calls per hour today: none yet");
  const late = Array(24).fill(0); late[23] = 5;
  assert.equal(ledgerLabel(late), "Tool calls per hour today: most between 22:00 and 00:00");
  assert.equal(hoursOf([1, 2]).length, 24);
  assert.equal(hoursOf(Array(40).fill(1)).length, 24);
  assert.equal(topToolsLine([{ tool: "mind_write", count: 19 }, { tool: "mind_search", count: 3 }]), "mind_write 19 · mind_search 3");
  const l = normalizeRoom(serverRoom()).ledger_today;
  assert.deepEqual(tickLine(l, "Europe/London"), { text: "last tick 15:30 · 0 failed of 21", bad: false });
  assert.equal(tickLine({ ...l, last_tick: { at: l.last_tick!.at, passes: 21, passes_failed: 2 } }, "Europe/London").bad, true);
  assert.deepEqual(tickLine({ ...l, last_tick: null }, "Europe/London"), { text: "no tick yet", bad: false });
});

test("room: a mind with nothing yet is empty, and one with anything is not", () => {
  const empty: RoomView = normalizeRoom({});
  assert.equal(isRoomEmpty(empty), true);
  assert.equal(isRoomEmpty(normalizeRoom(serverRoom())), false);
  assert.equal(isRoomEmpty(normalizeRoom({ memories: { total: 1 } })), false);
  assert.equal(isRoomEmpty(normalizeRoom({ ledger_today: { calls: 1 } })), false);
});

test("room: the little constellation is the same every time for the same seed, and stays inside its card", () => {
  const a = constellation(12345, 9);
  const b = constellation(12345, 9);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, constellation(54321, 9));
  assert.equal(a.stars.length, 9);
  assert.equal(a.lines.length, 8, "each star after the first is joined to the nearest before it");
  for (const s of a.stars) { assert.ok(s.x >= 0 && s.x <= 100 && s.y >= 0 && s.y <= 100); assert.ok(s.group >= 0 && s.group < 4); }
  for (const l of a.lines) assert.ok(l.a < l.b);
  assert.deepEqual(constellation(0, 1).lines, []);
});

test("room: the offers by kind are read as counts (round 2, dashboard finding 6); a server before them sends none, read as null", () => {
  const older = normalizeRoom(serverRoom());
  assert.equal(older.beneath.offers_by_kind, null, "not sent: the Rising page speaks of the offers in general");
  const raw = serverRoom();
  raw.beneath = { ...(raw.beneath as Record<string, unknown>), offers_by_kind: { link: 2, organ_growth: "1", stray: -3, lesson: 0 } };
  assert.deepEqual(normalizeRoom(raw).beneath.offers_by_kind, { link: 2, organ_growth: 1 });
});
