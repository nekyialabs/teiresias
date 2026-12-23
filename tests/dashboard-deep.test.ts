import assert from "node:assert/strict";
import test from "node:test";

import { deepWhisper, dreamsOf, fadingOf, letGoOf, nightOf, type DeepData } from "../dashboard/src/lib/views/deep";
import { normalizeLab } from "../dashboard/src/lib/views/lab";
import { floorLine, type Who } from "../dashboard/src/lib/views/now";
import { normalizeRecordsPage } from "../dashboard/src/lib/views/records";

const wren: Who = { you: false, name: "Wren", pronouns: "she/her" };
const me: Who = { you: true, name: "Wren", pronouns: "she/her" };

const NOW = Date.parse("2026-11-17T16:10:00Z");

function lab(over: Record<string, unknown> = {}, counts: Record<string, unknown> = {}) {
  return normalizeLab({
    generated_at: "2026-11-17T16:10:00.000Z",
    counts: {
      memories: { total: 200, live: 137, archived: 63, superseded: 0 },
      dreams: { dreaming: false, model_voice: false, total: 0, last_date: null },
      ...counts,
    },
    last_tick: {
      at: "2026-11-17T15:30:00.000Z", night: false, passes: 21, passes_ok: 21, passes_failed: 0, ms: 900, notes: null,
      detail: [
        { pass: "Consolidation", status: "ok", ms: 10, n: 3, ref: null, note: "3 groups gathered" },
        { pass: "Reflection", status: "ok", ms: 10, n: null, ref: null, note: null },
        { pass: "Deep archive", status: "ok", ms: 10, n: 2, ref: null, note: "2 memories moved to the deep" },
      ],
    },
    next_tick_expected: "2026-11-17T16:30:00.000Z",
    ...over,
  });
}

function observations(rows: Array<Record<string, unknown>>, total = rows.length) {
  return normalizeRecordsPage({
    table: "observations", label: "observations", group: "memory", state: "archived", sort: "archived", dir: "desc", page: 1, size: 100, total, pages: 1,
    columns: [
      { key: "id", type: "number", sortable: true }, { key: "memory", type: "text", sortable: false, long: true }, { key: "archived", type: "time", sortable: true },
    ],
    rows,
  });
}

function moves(rows: Array<Record<string, unknown>>) {
  return normalizeRecordsPage({
    table: "deep_moves", label: "deep moves", group: "records", state: "to_deep", sort: "id", dir: "desc", page: 1, size: 100, total: rows.length, pages: 1,
    columns: [
      { key: "id", type: "number", sortable: true }, { key: "at", type: "time", sortable: true }, { key: "observation_id", type: "number", sortable: true },
      { key: "move", type: "text", sortable: true }, { key: "rule", type: "text", sortable: true }, { key: "reason", type: "text", sortable: true },
    ],
    rows,
  });
}

const data = (over: Partial<DeepData> = {}): DeepData => ({ lab: lab(), archived: null, moves: null, nowMs: NOW, ...over });

test("deep: what has gone quiet, without what she let go", () => {
  const archived = observations([
    { id: 30, memory: "The bus times for the 14.", archived: "2026-08-09T03:00:00Z" },
    { id: 29, memory: "The pond argument.", archived: "2026-10-29T03:00:00Z" },
    { id: 28, memory: "A list of seeds.", archived: "2026-08-21T03:00:00Z" },
  ], 63);
  const mv = moves([
    { id: 5, at: "2026-10-29T03:00:00Z", observation_id: 29, move: "to_deep", rule: "let_go", reason: "It was settled." },
    { id: 4, at: "2026-08-09T03:00:00Z", observation_id: 30, move: "to_deep", rule: "light", reason: null },
  ]);
  const f = fadingOf(data({ archived, moves: mv }));
  assert.equal(f.said, "63 memories lie further down: not gone, just quiet.");
  assert.deepEqual(f.items.map((i) => i.id), [30, 28]);
  assert.equal(f.items[0].note, "moved down 9 Aug");
  assert.equal(f.unread, null);
});

test("deep: nothing quiet, one quiet, and a list that could not be read", () => {
  assert.equal(fadingOf(data({ lab: lab({}, { memories: { total: 5, live: 5, archived: 0, superseded: 0 } }) })).said, "Nothing has gone quiet yet.");
  assert.equal(fadingOf(data({ lab: lab({}, { memories: { total: 5, live: 4, archived: 1, superseded: 0 } }) })).said, "One memory lies further down: not gone, just quiet.");
  const f = fadingOf(data());
  assert.deepEqual(f.items, []);
  assert.equal(f.unread, "The list of them could not be read just now.");
});

test("deep: a row with no memory in it is left out, and the cut is by the number asked for", () => {
  const archived = observations(Array.from({ length: 6 }, (_, i) => ({ id: 100 - i, memory: `Memory ${i}.`, archived: "2026-09-01T00:00:00Z" })).concat([{ id: 1, memory: "", archived: null } as never]));
  const f = fadingOf(data({ archived }));
  assert.equal(f.items.length, 3);
  assert.equal(fadingOf(data({ archived }), 10).items.length, 6);
  assert.equal(fadingOf(data({ archived: observations([{ id: 2, memory: "Quiet.", archived: null }]) })).items[0].note, "moved down");
});

test("deep: what she let go, with her own reason", () => {
  const archived = observations([
    { id: 29, memory: "The argument about the pond, in October.", archived: "2026-10-29T03:00:00Z" },
    { id: 27, memory: "A guess about Mrs Pell.", archived: "2026-11-09T03:00:00Z" },
  ]);
  const mv = moves([
    { id: 9, at: "2026-11-09T03:00:00Z", observation_id: 27, move: "to_deep", rule: "let_go", reason: "It was only a guess, and it was unkind." },
    { id: 8, at: "2026-10-29T03:00:00Z", observation_id: 29, move: "to_deep", rule: "let_go", reason: "It was settled. Keeping it kept it alive." },
    { id: 7, at: "2026-10-01T03:00:00Z", observation_id: 11, move: "to_deep", rule: "medium", reason: null },
  ]);
  const g = letGoOf(wren, data({ archived, moves: mv }));
  assert.deepEqual(g.items.map((i) => i.id), [27, 29]);
  assert.equal(g.items[0].reason, "It was only a guess, and it was unkind.");
  assert.equal(g.items[0].note, "let go 9 Nov");
  assert.equal(g.items[1].text, "The argument about the pond, in October.");
  assert.equal(g.empty, null);
});

test("deep: a memory let go and later brought back up is not let go now", () => {
  const archived = observations([{ id: 1, memory: "Some other memory.", archived: "2026-10-01T00:00:00Z" }]);
  const mv = moves([{ id: 2, at: "2026-10-29T03:00:00Z", observation_id: 29, move: "to_deep", rule: "let_go", reason: "Settled." }]);
  const g = letGoOf(wren, data({ archived, moves: mv }));
  assert.deepEqual(g.items, []);
  assert.equal(g.empty, "Wren has not let anything go yet.");
  assert.equal(letGoOf(me, data({ archived, moves: mv })).empty, "You have not let anything go yet.");
});

test("deep: a let-go memory on a page we do not hold is told without its words, never guessed at", () => {
  // The archive has more rows than the page we hold, so the memory may be on a later page.
  const archived = observations([{ id: 1, memory: "Some other memory.", archived: "2026-10-01T00:00:00Z" }], 400);
  const mv = moves([{ id: 2, at: "2026-10-29T03:00:00Z", observation_id: 29, move: "to_deep", rule: "let_go", reason: null }]);
  const g = letGoOf(wren, data({ archived, moves: mv }));
  assert.equal(g.items.length, 1);
  assert.equal(g.items[0].text, null);
  assert.equal(g.items[0].reason, null);
  assert.equal(g.items[0].note, "let go 29 Oct");
  // With no list of memories at all the moves are still told.
  assert.equal(letGoOf(wren, data({ archived: null, moves: mv })).items[0].text, null);
});

test("deep: what was let go could not be read", () => {
  const g = letGoOf(wren, data());
  assert.deepEqual(g.items, []);
  assert.equal(g.empty, null);
  assert.equal(g.unread, "What was let go could not be read just now.");
});

test("deep: dreams, in plain words", () => {
  const off = dreamsOf(wren, { dreaming: false, model_voice: false, total: 0, last_date: null });
  assert.equal(off.said, "Dreams are off.");
  assert.equal(off.on, false);
  assert.equal(off.note, "Dreams begin when search by meaning is turned on for her.");
  assert.match(dreamsOf(me, { dreaming: false, model_voice: false, total: 0, last_date: null }).note, /turned on for you; the people who keep this house decide that\.$/);
  const none = dreamsOf(wren, { dreaming: true, model_voice: false, total: 0, last_date: null });
  assert.equal(none.said, "Dreams are on.");
  assert.equal(none.note, "None has come yet. They are written plainly, from a template; no outside model is asked.");
  const some = dreamsOf(wren, { dreaming: true, model_voice: true, total: 12, last_date: "2026-11-16" });
  assert.equal(some.note, "12 dreams so far, the last on 16 Nov. They are written in a model's voice.");
  assert.equal(dreamsOf(wren, { dreaming: true, model_voice: true, total: 1, last_date: null }).note, "1 dream so far. They are written in a model's voice.");
  assert.equal(deepWhisper(lab()), "dreams are off");
  assert.equal(deepWhisper(lab({}, { dreams: { dreaming: true, model_voice: false, total: 0, last_date: null } })), "dreams are on");
});

test("deep: the night's work, and the passes that did something", () => {
  const n = nightOf(data(), "UTC");
  assert.equal(n.said, "The night's work last ran at 15:30, and all 21 passes went well.");
  assert.equal(n.next, "The next is about 16:30.");
  // One that was due at 16:00 when it is 16:10 is due now.
  assert.equal(nightOf(data({ lab: lab({ next_tick_expected: "2026-11-17T16:00:00.000Z" }) }), "UTC").next, "The next is due now.");
  assert.deepEqual(n.passes.map((p) => p.doing), ["Gathered what belonged together.", "Moved what had gone quiet down to the deep."]);
  assert.deepEqual(n.passes.map((p) => p.note), ["3 groups gathered", "2 memories moved to the deep"]);
  assert.equal(n.shown, "Two of the 21 passes are shown: the ones that did something.");
});

test("deep: a pass that failed is told first, in its own name when there is no sentence for it", () => {
  const tick = {
    at: "2026-11-16T23:30:00.000Z", night: true, passes: 3, passes_ok: 2, passes_failed: 1, ms: 5, notes: null,
    detail: [
      { pass: "Consolidation", status: "ok", ms: 1, n: 1, ref: null, note: "1 group gathered" },
      { pass: "Weathervane", status: "fail", ms: 1, n: null, ref: null, note: "failed; the cause is in the server log" },
      { pass: "Cite guard: Reflection (journals)", status: "ok", ms: 1, n: 2, ref: null, note: "the cite guard refused Reflection (journals)" },
    ],
  };
  const n = nightOf(data({ lab: lab({ last_tick: tick }) }), "UTC");
  assert.equal(n.said, "The night's work last ran on 16 Nov at 23:30; 2 of 3 passes went well and 1 did not.");
  assert.deepEqual(n.passes.map((p) => [p.doing, p.failed]), [["Weathervane.", true], ["Gathered what belonged together.", false]]);
});

test("deep: no tick yet, nothing to do, and a next that is already due", () => {
  assert.deepEqual(nightOf(data({ lab: lab({ last_tick: null, next_tick_expected: null }) }), "UTC"), { said: "The night's work has not run yet.", next: null, passes: [], shown: null });
  const idle = nightOf(data({ lab: lab({ last_tick: { at: "2026-11-17T15:30:00.000Z", passes: 2, passes_ok: 2, passes_failed: 0, detail: [{ pass: "Parity check", status: "ok", n: 0 }] } }) }), "UTC");
  assert.deepEqual(idle.passes, []);
  assert.equal(idle.shown, "None of the passes had anything to do this time.");
  assert.equal(nightOf(data({ lab: lab({ last_tick: { at: "2026-11-17T15:30:00.000Z", passes: 1, passes_ok: 1, passes_failed: 0, detail: [] }, next_tick_expected: "2026-11-17T15:45:00.000Z" }) }), "UTC").next, "The next is due now.");
  assert.equal(nightOf(data({ lab: lab({ last_tick: { at: "2026-11-17T15:30:00.000Z", passes: 0, passes_ok: 0, passes_failed: 0, detail: [] } }) }), "UTC").said, "The night's work last ran at 15:30, and had nothing to do.");
  assert.equal(nightOf(data({ lab: lab({ last_tick: { at: "2026-11-17T15:30:00.000Z", passes: 1, passes_ok: 1, passes_failed: 0, detail: [] } }) }), "UTC").said, "The night's work last ran at 15:30, and its one pass went well.");
});

test("deep: it reads a bare lab without breaking", () => {
  const bare = normalizeLab(null);
  const d: DeepData = { lab: bare, archived: null, moves: null, nowMs: NOW };
  assert.equal(fadingOf(d).said, "Nothing has gone quiet yet.");
  assert.equal(dreamsOf(wren, bare.counts.dreams).said, "Dreams are off.");
  assert.equal(nightOf(d, "UTC").said, "The night's work has not run yet.");
});

test("the line under The floor speaks of the mind in its own pronouns, or by its name", () => {
  const who = (pronouns: string | null) => ({ you: false, name: "Wren", pronouns }) as Who;
  assert.equal(floorLine(who("she/her")), "Is she answering, and what was she handed when she landed.");
  assert.equal(floorLine(who("he/him")), "Is he answering, and what was he handed when he landed.");
  assert.equal(floorLine(who("they/them")), "Are they answering, and what were they handed when they landed.");
  assert.equal(floorLine(who(null)), "Is Wren answering, and what was Wren handed when Wren landed.");
});
