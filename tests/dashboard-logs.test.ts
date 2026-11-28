import assert from "node:assert/strict";
import test from "node:test";

import {
  KNOWN_FILTERS, buildLogsQuery, callsSummary, chosenFilter, isOpenTick, logsAskOf, logsParams, normalizeLogs, resultTone, resultWords, scheduleWords, toggleTick, withFilter,
} from "../dashboard/src/lib/views/logs";

const params = (query: string) => new URLSearchParams(query);

const answer = {
  view: "logs",
  calls: {
    today: 24, week: 312, failed_today: 1, filter: "all", filters: ["all", "writes", "reads", "rituals", "failed"],
    page: 1, size: 25, total: 312, pages: 13,
    rows: [
      { id: 9, at: "2026-10-26T15:26:00Z", tool: "mind_search", kind: "read", client: "claude-desktop", result: "ok", reason: null, ms: 212 },
      { id: 8, at: "2026-10-26T15:24:00Z", tool: "mind_write", kind: "write", client: null, result: "refused", reason: "the tool refused the call; its reply to the mind says why", ms: 3 },
      { id: 7, at: "2026-10-26T15:23:00Z", tool: "mind_write", kind: "banana", client: "x", result: "exploded", reason: "23505", ms: "640" },
      { id: 6, at: null },
    ],
    note: "Tool names and results only.",
  },
  ticks: {
    every_minutes: 30, next_expected: "2026-10-26T16:00:00Z", page: 1, size: 10, total: 2, pages: 1,
    rows: [
      { at: "2026-10-26T15:30:00Z", night: false, passes: 2, passes_ok: 2, passes_failed: 0, ms: 4200, notes: null, detail: [{ pass: "Redolence", status: "ok", ms: 640, n: 1, ref: null, note: "1 older memory rose" }] },
      { at: "2026-10-26T15:00:00Z", night: false, passes: 1, passes_ok: 1, passes_failed: 0, ms: 3900, notes: "quiet", detail: [] },
      { passes: 1 },
    ],
    note: "A pass that is switched off leaves no row.",
  },
};

test("logs: calls and ticks are read tolerantly", () => {
  const logs = normalizeLogs(answer);
  assert.equal(logs.calls.rows.length, 3, "a call with no tool is dropped");
  assert.equal(logs.calls.rows[2].kind, "write", "a kind we do not know reads as a write");
  assert.equal(logs.calls.rows[2].result, "ok");
  assert.equal(logs.calls.rows[2].ms, 640);
  assert.equal(logs.ticks.rows.length, 2, "a tick with no time is dropped");
  assert.equal(logs.ticks.rows[0].detail[0].note, "1 older memory rose");
  assert.deepEqual(logs.calls.filters, ["all", "writes", "reads", "rituals", "failed"]);
  const empty = normalizeLogs(null);
  assert.deepEqual(empty.calls.rows, []);
  assert.deepEqual(empty.ticks.rows, []);
  assert.deepEqual(empty.calls.filters, [...KNOWN_FILTERS], "a server that lists no filters is offered the known ones");
  assert.equal(empty.calls.page, 1);
  assert.equal(empty.calls.pages, 1);
  assert.match(empty.calls.note, /Tool names and results only/);
});

test("logs: only the filters the server offers are asked for, and a filter returns to the first page", () => {
  const offered = ["all", "writes", "reads", "failed"];
  assert.equal(chosenFilter("failed", offered), "failed");
  assert.equal(chosenFilter("rituals", offered), "all", "a filter this server does not offer is not used");
  assert.equal(chosenFilter("; drop table", offered), "all");
  assert.deepEqual(buildLogsQuery({ filter: "writes", callsPage: 1, ticksPage: 1 }, offered), { filter: "writes" });
  assert.deepEqual(buildLogsQuery({ filter: "all", callsPage: 1, ticksPage: 1 }, offered), {});
  assert.deepEqual(buildLogsQuery({ filter: "rituals", callsPage: 2, ticksPage: 3 }, offered), { calls_page: 2, ticks_page: 3 });
  assert.deepEqual(buildLogsQuery({ filter: "rituals", callsPage: 1, ticksPage: 1 }), { filter: "rituals" }, "with no list from the server, the known filters are used");
  assert.deepEqual(withFilter({ filter: "all", callsPage: 7, ticksPage: 2 }, "failed"), { filter: "failed", callsPage: 1, ticksPage: 2 });
});

test("logs: the address holds the filter and the pages, and reads back as the same", () => {
  const ask = { filter: "failed", callsPage: 3, ticksPage: 2 };
  assert.deepEqual(logsAskOf(new URLSearchParams(logsParams(ask))), ask);
  assert.deepEqual(logsParams({ filter: "all", callsPage: 1, ticksPage: 1 }), {});
  assert.deepEqual(logsAskOf(params("")), { filter: "all", callsPage: 1, ticksPage: 1 });
  assert.deepEqual(logsAskOf(params("calls_page=0&ticks_page=abc&filter=reads")), { filter: "reads", callsPage: 1, ticksPage: 1 });
});

test("logs: results and the summary in words", () => {
  const rows = normalizeLogs(answer).calls.rows;
  assert.equal(resultWords(rows[0]), "ok");
  assert.match(resultWords(rows[1]), /^refused · the tool refused the call/);
  assert.equal(resultWords({ result: "failed", reason: "23505" }), "failed · 23505");
  assert.equal(resultTone("ok"), "green");
  // A refusal is the tool saying no, not a fault (audit 3#1): grey.
  assert.equal(resultTone("refused"), "muted");
  assert.equal(resultTone("failed"), "red");
  assert.equal(callsSummary({ today: 24, week: 312, failed_today: 0 }), "24 today · 312 in 7 days");
  assert.equal(callsSummary({ today: 24, week: 312, failed_today: 2 }), "24 today · 312 in 7 days · 2 failed today");
  assert.equal(callsSummary({ today: 24, week: 312, failed_today: 0, refused_today: 3 }), "24 today · 312 in 7 days · 3 refused");
  assert.equal(scheduleWords(30, "16:00"), "every 30 minutes · next at about 16:00");
  assert.equal(scheduleWords(1, null), "every minute");
});

test("logs: the newest tick is open until anyone chooses, then only the ticks chosen", () => {
  const newest = "2026-10-26T15:30:00Z";
  const older = "2026-10-26T15:00:00Z";
  assert.equal(isOpenTick(null, newest, newest), true);
  assert.equal(isOpenTick(null, older, newest), false);
  // Closing the one that was open: nothing is open (it does not spring back).
  const closed = toggleTick(null, newest, newest);
  assert.equal(isOpenTick(closed, newest, newest), false);
  assert.equal(isOpenTick(closed, older, newest), false);
  // Opening another keeps the newest open as well.
  const both = toggleTick(null, older, newest);
  assert.equal(isOpenTick(both, newest, newest), true);
  assert.equal(isOpenTick(both, older, newest), true);
  assert.equal(isOpenTick(toggleTick(both, older, newest), older, newest), false);
  // On an older page there is no newest to open.
  assert.equal(isOpenTick(null, older, null), false);
  assert.deepEqual([...toggleTick(null, older, null)], [older]);
});
