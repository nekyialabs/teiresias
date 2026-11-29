import assert from "node:assert/strict";
import test from "node:test";

import {
  FAILING_RUN, LANDING_KEYS, LOGS_KEYS, RECORDS_KEYS, SILENT_HOURS, anchorOf, answeringOf, downWords, failingRun, floorTitle, floorWhisper, landingHeading, lastCallParts, mergeParams, recordRows, storyOf, thereWords, todayWords, wordsFor,
} from "../dashboard/src/lib/views/floor";
import { normalizeCounts } from "../dashboard/src/lib/views/lab";
import { normalizeLogs, type CallRow } from "../dashboard/src/lib/views/logs";

const NOW = Date.parse("2026-11-17T10:00:00Z");
const hoursAgo = (h: number): string => new Date(NOW - h * 3_600_000).toISOString();

const call = (over: Partial<CallRow> & { at: string | null }): CallRow => ({ id: 1, tool: "mind_search", kind: "read", client: "Claude Desktop", result: "ok", reason: null, ms: 10, ...over });

const card = (over: Record<string, unknown> = {}) => ({
  last_seen: hoursAgo(1),
  attention: [] as Array<{ kind: "tick_failed" | "tick_late" | "calls_failed"; text: string }>,
  last_tick: { at: hoursAgo(1), passes: 5, passes_failed: 0 },
  ...over,
});

const page = (rows: CallRow[], over: Record<string, unknown> = {}) => ({ rows, today: 31, failed_today: 0, ...over });

test("a mind with a recent working call is answering, with her last call and today's counts", () => {
  const a = answeringOf({ card: card(), calls: page([call({ at: hoursAgo(1) }), call({ at: hoursAgo(2) })]), nowMs: NOW });
  assert.equal(a.verdict, "answering");
  assert.deepEqual(a.chip, { tone: "green", word: "answering" });
  assert.equal(a.last?.tool, "mind_search");
  assert.equal(a.today, 31);
  assert.deepEqual(a.troubles, []);
});

test("a mind that has never called is new, not in trouble", () => {
  const a = answeringOf({ card: card({ last_seen: null }), calls: page([], { today: 0 }), nowMs: NOW });
  assert.equal(a.verdict, "new");
  assert.equal(a.chip.word, "no call yet");
  assert.equal(storyOf({ name: "Wren", a, memories: 3, client: null, nextTick: null, timezone: "UTC", nowMs: NOW }), null);
});

test("the newest calls all refused or failed are a trouble of their own, not silence: they reached her; one refusal behind a working call is nothing", () => {
  const bad = [call({ at: hoursAgo(1), result: "refused" }), call({ at: hoursAgo(1), result: "failed" }), call({ at: hoursAgo(2), result: "refused" }), call({ at: hoursAgo(3) })];
  assert.equal(failingRun(bad), 3);
  const a = answeringOf({ card: card(), calls: page(bad, { failed_today: 1, refused_today: 2 }), nowMs: NOW });
  assert.equal(a.verdict, "refusing");
  assert.equal(a.chip.word, "calls failing");
  assert.deepEqual(a.troubles[0], { kind: "failing", run: 3, refused: 2, failed: 1, newest: hoursAgo(1) });
  assert.equal(floorTitle("Orrin", a), "Instruments", "a mind whose calls reach the tools is answering");
  assert.equal(downWords({ mind: { name: "Orrin", pronouns: "they/them" } } as never, a).to, "self");

  const mixed = [call({ at: hoursAgo(1), result: "refused" }), call({ at: hoursAgo(2) }), call({ at: hoursAgo(3), result: "failed" })];
  assert.equal(failingRun(mixed), 1);
  assert.equal(answeringOf({ card: card(), calls: page(mixed), nowMs: NOW }).verdict, "answering");
  assert.ok(FAILING_RUN >= 2, "a single refusal is the tool saying no, not a mind that cannot be heard");
});

test("a long silence is its own trouble, at the line and not before", () => {
  const justUnder = answeringOf({ card: card(), calls: page([call({ at: hoursAgo(SILENT_HOURS - 1) })]), nowMs: NOW });
  assert.equal(justUnder.verdict, "answering");
  const silent = answeringOf({ card: card({ last_seen: hoursAgo(30) }), calls: page([call({ at: hoursAgo(30) })], { today: 0 }), nowMs: NOW });
  assert.equal(silent.verdict, "not-answering");
  assert.deepEqual(silent.troubles, [{ kind: "silent", last: hoursAgo(30) }]);
});

test("a failed or late night pass alone leaves her answering, with a smaller story", () => {
  const failed = answeringOf({ card: card({ attention: [{ kind: "tick_failed", text: "1 pass failed at the last tick (reflection)." }] }), calls: page([call({ at: hoursAgo(1) })]), nowMs: NOW });
  assert.equal(failed.verdict, "night");
  assert.equal(failed.chip.word, "answering");
  assert.equal(floorTitle("Wren", failed), "Instruments");
  const late = answeringOf({ card: card({ attention: [{ kind: "tick_late", text: "The daemon has not ticked for 2 h 5 min." }] }), calls: page([call({ at: hoursAgo(1) })]), nowMs: NOW });
  assert.equal(late.verdict, "night");
  // Said from the tick itself when the card carries no attention line for it.
  const bare = answeringOf({ card: card({ last_tick: { at: hoursAgo(1), passes: 5, passes_failed: 2 } }), calls: page([call({ at: hoursAgo(1) })]), nowMs: NOW });
  assert.equal(bare.verdict, "night");
  assert.deepEqual(bare.troubles, [{ kind: "night", text: "2 passes failed at the last tick." }]);

  const story = storyOf({ name: "Wren", a: failed, memories: 162, client: null, nextTick: "2026-11-17T10:30:00Z", timezone: "UTC", nowMs: NOW });
  assert.ok(story);
  assert.match(story.lead, /Wren is answering, but the night's work needs a look\. 1 pass failed/);
  assert.deepEqual(story.steps.map((s) => s.id), ["logs", "again"]);
  assert.match(story.steps[1].hint ?? "", /tries again at 10:30/);
  assert.equal(story.waiting, null);
  assert.equal(story.cannotTell, null);
});

test("the story for calls that were refused or failed says they reached her, points at the logs, and never at the secret", () => {
  const rows = [call({ at: hoursAgo(1), result: "refused" }), call({ at: hoursAgo(1), result: "refused" }), call({ at: hoursAgo(2), result: "failed" })];
  const a = answeringOf({ card: card({ attention: [{ kind: "tick_failed", text: "A pass failed." }] }), calls: page(rows), nowMs: NOW });
  const story = storyOf({ name: "Orrin", a, memories: 612, client: "Claude Desktop", nextTick: null, timezone: "UTC", nowMs: NOW });
  assert.ok(story);
  assert.equal(story.lead, "Calls reach Orrin, but the last 3 were refused or failed, the newest at today 09:00.");
  assert.equal(story.detail, "Nothing is lost: Orrin's 612 memories are safe on this computer.");
  assert.match(story.cannotTell ?? "", /secret work/);
  assert.deepEqual(story.steps.map((s) => s.id), ["logs", "keep"]);
  assert.deepEqual(story.steps[0].action, { to: "logs", label: "Open the logs", filter: "failed" });
  assert.ok(!story.steps.some((s) => s.id === "secret" || s.action?.to === "settings"), "a working secret is never sent to be rotated");
  assert.doesNotMatch(JSON.stringify(story), /Make a new secret|Rotating/);
  assert.equal(story.waiting, null);
  assert.equal(story.also, "Also: A pass failed.");
});

test("the audit's case: three refused writes from one app are refusals, with the logs filtered on them", () => {
  const rows = [1, 2, 3].map((h) => call({ at: hoursAgo(h), tool: "mind_write", kind: "write", result: "refused", client: "claude-desktop" }));
  const a = answeringOf({ card: card(), calls: page(rows, { refused_today: 3 }), nowMs: NOW });
  assert.equal(a.chip.word, "calls refused");
  assert.equal(floorTitle("Wren", a), "Instruments");
  const story = storyOf({ name: "Wren", a, memories: 10, client: "claude-desktop", nextTick: null, timezone: "UTC", nowMs: NOW })!;
  assert.equal(story.lead, "Calls reach Wren, but the last 3 were refused, the newest at today 09:00.");
  assert.match(story.cannotTell ?? "", /telling Wren why/);
  assert.equal(story.steps[0].text, "See what was refused, and why.");
  assert.equal(story.steps[0].action?.filter, "refused");
  assert.doesNotMatch(JSON.stringify(story), /new secret for/);
});

test("a long silence after refusals is still silence: the secret steps are for silence only", () => {
  const rows = [call({ at: hoursAgo(30), result: "refused" }), call({ at: hoursAgo(31), result: "refused" }), call({ at: hoursAgo(32), result: "refused" })];
  const a = answeringOf({ card: card({ last_seen: hoursAgo(30) }), calls: page(rows, { today: 0 }), nowMs: NOW });
  assert.equal(a.verdict, "not-answering");
  const story = storyOf({ name: "Orrin", a, memories: 3, client: "Claude Desktop", nextTick: null, timezone: "UTC", nowMs: NOW })!;
  assert.match(story.lead, /Orrin hasn't made a call since/);
  assert.match(story.cannotTell ?? "", /cannot see why/);
  assert.deepEqual(story.steps.map((s) => s.id), ["secret", "paste", "wait"]);
  assert.equal(story.steps[0].text, "Make a new secret for Claude Desktop.");
  assert.equal(story.steps[0].action?.to, "settings");
  assert.equal(story.waiting, "Waiting for Orrin");
});

test("today's line counts refused and failed apart (4 refused and 1 failed is not '1 refused or failed')", () => {
  const a = answeringOf({ card: card(), calls: page([call({ at: hoursAgo(1) })], { today: 12, failed_today: 1, refused_today: 4 }), nowMs: NOW });
  assert.equal(a.refusedToday, 4);
  assert.equal(todayWords(a), "12 calls today · 1 failed · 4 refused");
  assert.equal(todayWords({ today: 1, failedToday: 0, refusedToday: 0 }), "1 call today · 0 failed · 0 refused");
  // A server that does not send refusals counts none.
  assert.equal(answeringOf({ card: card(), calls: page([call({ at: hoursAgo(1) })]), nowMs: NOW }).refusedToday, 0);
});

test("the story for silence names the last call, and a client it does not know is just 'the app'", () => {
  const a = answeringOf({ card: card({ last_seen: hoursAgo(40) }), calls: page([call({ at: hoursAgo(40), client: null })], { today: 0 }), nowMs: NOW });
  const story = storyOf({ name: "Orrin", a, memories: 1, client: null, nextTick: null, timezone: "UTC", nowMs: NOW });
  assert.ok(story);
  assert.match(story.lead, /Orrin hasn't made a call since 15 Nov\./);
  assert.equal(story.detail, "Nothing is lost: Orrin's 1 memory is safe on this computer.");
  assert.equal(story.steps[0].text, "Make a new secret for the app.");
  assert.equal(story.also, null);
  const none = storyOf({ name: "Orrin", a, memories: 0, client: null, nextTick: null, timezone: "UTC", nowMs: NOW });
  assert.equal(none?.detail, null);
});

test("the gauge says 'not answering' only when the card alone shows a long silence", () => {
  assert.equal(floorWhisper({ last_seen: hoursAgo(30) }, NOW), "not answering");
  assert.equal(floorWhisper({ last_seen: hoursAgo(3) }, NOW), null);
  assert.equal(floorWhisper({ last_seen: null }, NOW), null, "a mind that has not called yet is new, not silent");
});

test("the threshold at the foot goes up to her self, or back to the minds when she is not answering", () => {
  const her = { mind: { name: "Wren", pronouns: "she/her" } } as never;
  const they = { mind: { name: "Orrin", pronouns: "they/them" } } as never;
  const nobody = { mind: { name: "Ash", pronouns: null } } as never;
  assert.deepEqual(downWords(her, null), { to: "self", carve: "Back up to her self ↑", say: "Who she is, and how she has grown." });
  assert.equal(downWords(they, null).say, "Who they are, and how they have grown.");
  assert.deepEqual(downWords(nobody, null), { to: "self", carve: "Back up to Ash's self ↑", say: "Who Ash is, and how Ash has grown." });
  const silent = answeringOf({ card: card({ last_seen: hoursAgo(40) }), calls: page([call({ at: hoursAgo(40) })]), nowMs: NOW });
  assert.deepEqual(downWords(her, silent), { to: "house", carve: "Back to the minds", say: "The house, and everyone in it." });
});

test("the words under Answering follow the mind's pronouns", () => {
  assert.equal(thereWords({ mind: { name: "Wren", pronouns: "she/her" } } as never), "is she there");
  assert.equal(thereWords({ mind: { name: "Orrin", pronouns: "they/them" } } as never), "are they there");
  assert.equal(thereWords({ mind: { name: "Ash", pronouns: null } } as never), "is Ash there");
});

test("the last call is told as when and from whom, and not at all before the first", () => {
  const a = answeringOf({ card: card(), calls: page([call({ at: hoursAgo(1), tool: "mind_write" })]), nowMs: NOW });
  const mind = { name: "Wren", timezone: "UTC", pronouns: "she/her" } as never;
  assert.deepEqual(lastCallParts(a, { last_seen: null, mind }, NOW), { when: "today 09:00", tool: "mind_write", from: "Claude Desktop" });
  const none = answeringOf({ card: card({ last_seen: null }), calls: page([]), nowMs: NOW });
  assert.equal(lastCallParts(none, { last_seen: null, mind }, NOW), null);
});

test("pronouns give a subject and a possessive, or nothing", () => {
  assert.deepEqual(wordsFor("she/her"), { sub: "she", poss: "her" });
  assert.deepEqual(wordsFor("they/them"), { sub: "they", poss: "their" });
  assert.deepEqual(wordsFor(null), { sub: null, poss: null });
});

test("an address names the section it scrolls to; #records with a table means the browser", () => {
  const q = (s: string) => new URLSearchParams(s);
  assert.equal(anchorOf("", q("")), null);
  assert.equal(anchorOf("#instruments", q("")), null);
  assert.equal(anchorOf("#landing", q("tool=ritual_orient")), "landing");
  assert.equal(anchorOf("#logs", q("filter=failed")), "logs");
  assert.equal(anchorOf("#records", q("")), "records");
  assert.equal(anchorOf("#records", q("table=threads")), "database");
  assert.equal(anchorOf("#records", q("q=pond")), "database");
  assert.equal(anchorOf("#database", q("")), "database");
  assert.equal(anchorOf("#nonsense", q("")), null);
  assert.equal(anchorOf("#LOGS", q("")), "logs");
});

test("a section changes only its own keys in the shared address", () => {
  const now = new URLSearchParams("table=threads&sort=at&tool=ritual_ground&id=7&filter=failed&calls_page=2");
  const next = mergeParams(now, RECORDS_KEYS, { table: "compass" });
  assert.equal(next.get("table"), "compass");
  assert.equal(next.get("sort"), null, "its own old keys go");
  assert.equal(next.get("tool"), "ritual_ground");
  assert.equal(next.get("id"), "7");
  assert.equal(next.get("filter"), "failed");
  const logs = mergeParams(now, LOGS_KEYS, { filter: "writes" });
  assert.equal(logs.get("filter"), "writes");
  assert.equal(logs.get("calls_page"), null);
  assert.equal(logs.get("table"), "threads");
  const landing = mergeParams(now, LANDING_KEYS, new URLSearchParams("tool=ritual_orient&preview=1&stray=1"));
  assert.equal(landing.get("preview"), "1");
  assert.equal(landing.get("stray"), null, "a key it does not own is not let in");
  assert.equal(landing.get("id"), null);
  assert.equal(landing.get("table"), "threads");
  assert.equal(now.get("table"), "threads", "the address it was given is not changed");
});

test("the landing's heading says when, in the mind's own day", () => {
  const mind = { name: "Wren", timezone: "UTC", pronouns: "she/her" } as never;
  assert.deepEqual(landingHeading({ last_landing: { at: hoursAgo(1), model: null, client: null }, mind }, NOW), { title: "What she was handed at 09:00", sub: "her last landing" });
  assert.equal(landingHeading({ last_landing: { at: hoursAgo(20), model: null, client: null }, mind }, NOW).title, "What she was handed yesterday at 14:00");
  assert.equal(landingHeading({ last_landing: { at: hoursAgo(24 * 5), model: null, client: null }, mind }, NOW).title, "What she was handed on 12 Nov");
  assert.equal(landingHeading({ last_landing: null, mind }, NOW).title, "What she was handed");
  const nameless = { name: "Orrin", timezone: "UTC", pronouns: null } as never;
  assert.deepEqual(landingHeading({ last_landing: null, mind: nameless }, NOW), { title: "What Orrin was handed", sub: "the landing" });
});

test("the Records rows say what is kept in plain counts and each opens its table", () => {
  const counts = normalizeCounts({
    entities: 30, memories: { total: 162, live: 160, archived: 1, superseded: 1 }, threads: { open: 7, resolved: 3, stale: 2 }, episodes: { total: 4, week: 1 },
    spine: 5, compass: 3, lessons: { kept: 2, used_week: 0 }, predictions: { open: 1, next_due: "2026-11-30" },
  });
  const rows = recordRows(counts, "Wren", "she/her");
  assert.deepEqual(rows.map((r) => r.label), ["Memories", "Entities", "Threads", "Episodes", "Spine", "Compass", "Lessons", "Predictions"]);
  assert.equal(rows[0].value, "162");
  assert.equal(rows[0].what, "Things she kept, in her own words. 1 archived, 1 superseded.");
  assert.equal(rows[0].table, "observations");
  assert.equal(rows[2].what, "Open, with 3 resolved and 2 stale.");
  assert.equal(rows[4].value, "5 lines");
  assert.equal(rows[4].what, "What she holds as true of herself.");
  assert.equal(rows[7].what, "Open; the next is due 2026-11-30.");
  const one = recordRows(normalizeCounts({ spine: 1 }), "Orrin", null);
  assert.equal(one[4].value, "1 line");
  assert.equal(one[0].what, "Things Orrin kept, in Orrin's own words.");
  assert.equal(one[4].what, "What Orrin holds as true of the self.");
  // A view with no counts is all zeros, never a blank.
  assert.equal(recordRows(normalizeCounts(undefined), "Orrin", null)[0].value, "0");
});

test("the first page of the logs is enough to answer from", () => {
  const logs = normalizeLogs({
    calls: { today: 2, failed_today: 1, rows: [{ id: 2, at: hoursAgo(1), tool: "mind_write", result: "refused" }, { id: 1, at: hoursAgo(2), tool: "mind_search", result: "ok", client: "Claude Desktop" }] },
    ticks: {},
  });
  const a = answeringOf({ card: card(), calls: logs.calls, nowMs: NOW });
  assert.equal(a.verdict, "answering");
  assert.equal(a.failedToday, 1);
  assert.equal(a.last?.result, "refused");
});
