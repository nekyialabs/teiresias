// The dashboard speaks one clock (round 2 plan, phase 5, fix 16; dashboard #7 and #8, cross-system X3, 29 Nov 2026).
// A moment (every `*_at`) is shown on the day it fell on in the mind's zone; a calendar date is shown as given; a bare
// clock time gets its day; "yesterday" and "N days" are calendar days. These invert the audit's probes Z1, H2, H3 and
// X3. Names are invented.
import assert from "node:assert/strict";
import test from "node:test";

import { ago, calendarDaysBetween, dayKey, shortDate } from "../dashboard/src/lib/format";
import { cardFacts, cardLine, houseFacts, summarise, tickNote } from "../dashboard/src/lib/home";
import { latelyTime, threadMeta, type RoomThread } from "../dashboard/src/lib/views/room";
import { normalizeLab } from "../dashboard/src/lib/views/lab";
import { fadingOf, letGoOf, nightOf } from "../dashboard/src/lib/views/deep";
import { whenLabel } from "../dashboard/src/lib/views/units";
import { growthEntries, standingLine, voiceOf, normalizeSelf } from "../dashboard/src/lib/views/self";
import { getRelativeTime } from "../src/shared/time";
import type { HomeCardOk, HomeResponse } from "../dashboard/src/lib/types";

const LONDON = "Europe/London";

function card(over: Partial<HomeCardOk> = {}): HomeCardOk {
  return {
    available: true,
    slug: "WREN",
    mind: { slug: "WREN", name: "Wren", pronouns: "she/her", timezone: LONDON, hue: null },
    last_seen: "2026-11-29T11:58:00Z",
    connected: true,
    weather: { word: "easy", source: "daemon", as_of: null, stale: false, running_days: 1, from_feelings: 5 },
    last_landing: { at: "2026-11-29T08:40:00Z", model: "m", client: "c" },
    memories: { total: 120, today: 2, week: 9 },
    threads_open: 1,
    last_tick: { at: "2026-11-29T11:30:00Z", passes: 21, passes_failed: 0 },
    attention: [],
    ...over,
  };
}

test("Z1: a moment is shown on the mind's day; a calendar date as given", () => {
  // 00:30 on 14 Aug in London is 23:30 on 13 Aug in UTC.
  const at = "2026-08-13T23:30:00Z";
  const nowMs = Date.parse("2026-08-15T12:00:00Z");
  assert.equal(shortDate(at, LONDON), "14 Aug");
  assert.equal(shortDate(at), "13 Aug", "with no zone, the day as UTC keeps it: a calendar date is never moved");
  assert.equal(shortDate("2026-09-15T00:00:00Z", "America/New_York"), "14 Sep", "a zone moves a moment, which is why a date is given none");
  assert.equal(latelyTime(at, nowMs, LONDON), "14 Aug");
  const lab = normalizeLab({ generated_at: new Date(nowMs).toISOString(), last_tick: { at, passes: 3, passes_ok: 3, passes_failed: 0, detail: [] }, counts: {} });
  assert.match(nightOf({ lab, archived: null, moves: null, nowMs }, LONDON).said, /on 14 Aug at 00:30/);
  assert.equal(whenLabel(at, Date.parse("2026-08-20T12:00:00Z"), LONDON), "14 Aug", "the Floor's label too: its date was the UTC day beside the zone's clock");
  assert.equal(whenLabel(at, nowMs, LONDON), "yesterday 00:30");
  assert.equal(whenLabel(at, Date.parse("2026-08-14T12:00:00Z"), LONDON), "today 00:30");
});

test("Z1: The deep's moved-down and let-go days, a thread's return and a value's last stand are the mind's days", () => {
  const at = "2026-08-13T23:30:00Z";
  const nowMs = Date.parse("2026-08-20T12:00:00Z");
  const page = (rows: unknown[][], columns: string[]) => ({ columns, rows, total: rows.length, shown: rows.length, offset: 0 });
  const lab = normalizeLab({ generated_at: new Date(nowMs).toISOString(), counts: { memories: { total: 3, live: 2, archived: 1, superseded: 0 } } });
  const d = {
    lab,
    archived: page([[7, "the old kettle", at]], ["id", "content", "archived_at"]) as never,
    moves: page([[8, "to_deep", "let_go", "it was done", at]], ["observation_id", "move", "rule", "reason", "at"]) as never,
    nowMs,
  };
  const fading = fadingOf(d, 3, LONDON);
  if (fading.items.length) assert.equal(fading.items[0].note, "moved down 14 Aug");
  const who = { you: false, name: "Wren", pronouns: "she/her" };
  const letGo = letGoOf(who, d, 3, LONDON);
  if (letGo.items.length) assert.equal(letGo.items[0].note, "let go 14 Aug");
  const thread = { id: "t", kind: "task", priority: "medium", label: "Ask Ada", age_days: 2, resurface_at: at, waiting_on: null } as unknown as RoomThread;
  assert.match(threadMeta(thread, LONDON), /back 14 Aug/);
  assert.equal(standingLine({ id: 1, kind: "value", content: "c", weight: 1, reason: null, stood_by: 2, last: at, since: null }, LONDON), "stood by 2 times · last 14 Aug");
});

test("Self: a change kept as a moment is on her day; one kept as a date is as she gave it", () => {
  const view = normalizeSelf({
    anchored: true,
    held: { since: "2026-08-01T10:00:00Z", days: 120, landings: 3, models: [], remembered: [] },
    changes: [
      { id: 1, at: "2026-08-13T23:30:00Z", precision: "minute", kind: "named", what: "I keep the kettle", part: "spine" },
      { id: 2, at: "2026-09-15T00:00:00Z", precision: "day", kind: "named", what: "A day she gave", part: "other" },
      { id: 3, at: "2026-09-01T00:00:00Z", precision: "month", kind: "named", what: "A month she gave", part: "other" },
    ],
  });
  const when = growthEntries(view, voiceOf(false, "Wren", "she/her"), "America/New_York", Date.parse("2026-11-29T12:00:00Z"))
    .filter((e) => e.kind === "change").map((e) => e.when);
  assert.deepEqual(when.sort(), ["13 Aug · spine, named", "15 Sep · self, named", "Sep 2026 · self, named"],
    "New York: the moment is 13 Aug there; the dates stay as given, never a day or a month early");
});

test("H2: a last tick three days ago gets its day, and a late one is not in the ok tone", () => {
  const nowMs = Date.parse("2026-11-29T12:00:00Z");
  const stalled = card({ last_tick: { at: "2026-11-26T15:30:00Z", passes: 21, passes_failed: 0 }, attention: [{ kind: "tick_late", text: "The daemon has not ticked for 68 h 30 min." }] });
  const facts = houseFacts(summarise({ generated_at: new Date(nowMs).toISOString(), minds: [stalled], totals: { minds: 1, connected: 1, memories: 120, memories_today: 2, last_tick: "2026-11-26T15:30:00Z", oldest_last_tick: "2026-11-26T15:30:00Z", attention: 1 } } as HomeResponse), nowMs, LONDON);
  const strip = facts.find((f) => /tick/i.test(f.label))!;
  assert.deepEqual([strip.value, strip.tone, strip.note], ["26 Nov", "bad", "late (Wren)"]);
  const own = cardFacts(stalled, nowMs)[0];
  assert.deepEqual([own.value, own.tone, own.note], ["26 Nov", "bad", "late"]);
  assert.equal(tickNote(stalled, nowMs), "last tick 26 Nov · 0 failed");
  // Yesterday evening is "yesterday", today is "today": the card is in the mind's zone, not the machine's.
  assert.equal(cardFacts(card({ last_tick: { at: "2026-11-28T21:40:00Z", passes: 21, passes_failed: 0 } }), nowMs)[0].value, "yesterday 21:40");
  const ny = card({ mind: { slug: "WREN", name: "Wren", pronouns: "she/her", timezone: "America/New_York", hue: null }, last_tick: { at: "2026-11-29T03:30:00Z", passes: 21, passes_failed: 0 } });
  assert.equal(cardFacts(ny, nowMs)[0].value, "yesterday 22:30", "03:30 UTC is 22:30 the evening before in New York");
});

test("H3: a landing five days ago is not 'landed 08:40'", () => {
  const nowMs = Date.parse("2026-11-29T12:00:00Z");
  const old = card({ connected: false, last_seen: "2026-11-24T08:41:00Z", last_landing: { at: "2026-11-24T08:40:00Z", model: "m", client: "c" } });
  assert.equal(cardLine(old, nowMs), "last seen 5 days ago · landed 24 Nov · 120 memories");
  assert.equal(cardLine(card(), nowMs), "answering · landed today 08:40 · 120 memories");
});

test("X3: 'yesterday' is the calendar day before, in the mind's zone, as the mind's own tools say it", () => {
  const now = new Date("2026-11-29T10:00:00Z");
  const then = new Date("2026-11-27T23:00:00Z"); // 35 hours earlier, two calendar days ago in London
  assert.equal(ago(then.toISOString(), now.getTime(), LONDON), getRelativeTime(then, LONDON, now));
  assert.equal(ago(then.toISOString(), now.getTime(), LONDON), "2 days ago");
  assert.equal(ago("2026-11-28T08:00:00Z", now.getTime(), LONDON), "yesterday", "26 hours, the day before");
  assert.equal(ago("2026-11-28T23:30:00Z", now.getTime(), "Asia/Tokyo"), "10 hours ago");
  assert.equal(ago("2026-11-28T09:00:00Z", now.getTime(), "Asia/Tokyo"), "yesterday");
  // Across the clocks going back (25 Oct 2026 in London, a 25-hour day): 25 hours, and still one calendar day.
  assert.equal(ago("2026-10-24T23:10:00Z", Date.parse("2026-10-26T00:20:00Z"), LONDON), "yesterday");
  assert.equal(getRelativeTime(new Date("2026-10-24T23:10:00Z"), LONDON, new Date("2026-10-26T00:20:00Z")), "yesterday");
  assert.equal(calendarDaysBetween("2026-10-24", "2026-10-26"), 2);
  assert.equal(dayKey(Date.parse("2026-08-13T23:30:00Z"), LONDON), "2026-08-14");
});
