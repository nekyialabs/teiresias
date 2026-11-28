// Looking for updates, as the dashboard holds it: the answer read tolerantly, the words each state of the Version card
// says (the Updates design's own), the times in words, what the rail shows, and the calls it makes (as plain data, none
// of which starts an update). Pure: no DOM, no React, no fetch.
import assert from "node:assert/strict";
import test from "node:test";

import {
  AWAY_LONG_MS, REPORT_A_PROBLEM_URL, STATE_PROBLEM, awayLongNote, awayPollMs, dayWords, faceOf, fillOf, hostWords, isLink, mindsWords, nextWords, normalizeProgress, normalizeReady, normalizeUpdates, putBackWords, railChipVersion, releasedWords, rowsFor, secondsWords, startNoAnswerWords, stepTime,
  switchChipWords, switchHint, whenWords, type UpdatesView,
} from "../dashboard/src/lib/views/updates";
import * as req from "../dashboard/src/lib/views/requests";

const NOW = Date.parse("2026-11-02T10:00:00Z");
const TZ = "UTC";

const release = {
  version: "3.2.0", date: "2026-11-01", kind: "minor",
  notes: ["Search answers faster on minds with many memories", "Fix: a thread resolved twice keeps its first resolution"],
  notesUrl: "https://releases.example.org/notes/3.2.0.html",
  forForks: { summary: "Nothing a house layer relies on has changed.", items: [] },
  migrations: { count: 1, summary: "a new index for search" },
};

const answer = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  version: "3.1.0", install: "release", platform: "linux-x64", status: "up-to-date", looking: false,
  switch: { on: true, since: null }, feed: { set: true, label: "releases.example.org", byHand: false },
  lastLook: { at: "2026-11-02T09:12:00Z", outcome: "up-to-date", reason: null }, nextLookAt: "2026-11-03T08:30:00Z",
  release: null, current: { version: "3.1.0", notesUrl: "https://releases.example.org/notes/3.1.0.html" }, canUpdate: false,
  skipped: [], inProgress: null, putBack: null, stateProblem: null, ...over,
});

const view = (over: Record<string, unknown> = {}): UpdatesView => normalizeUpdates(answer(over))!;
const face = (over: Record<string, unknown> = {}, looking = false) => faceOf(view(over), { nowMs: NOW, timeZone: TZ, looking });

// ─── Reading the answer ─────────────────────────────────────────────────────────

test("the answer is read with every field, and what is not an answer is null", () => {
  const v = view({ status: "waiting", release, canUpdate: true, skipped: [{ version: "3.0.5", at: "2026-10-20T08:00:00Z" }, { nope: 1 }] });
  assert.equal(v.status, "waiting");
  assert.equal(v.release?.version, "3.2.0");
  assert.equal(v.release?.migrations.count, 1);
  assert.deepEqual(v.skipped, [{ version: "3.0.5", at: "2026-10-20T08:00:00Z" }]);
  assert.equal(v.canUpdate, true);
  assert.equal(v.stateProblem, false);
  for (const bad of [null, undefined, 3, "x", {}, { version: "3.1.0" }, { version: "3.1.0", status: "nonsense" }, { status: "waiting" }]) {
    assert.equal(normalizeUpdates(bad), null, JSON.stringify(bad));
  }
  assert.equal(view({ stateProblem: "unreadable" }).stateProblem, true);
  assert.equal(view({ install: "other" }).install, "release");
  assert.equal(view({ switch: {} }).switch.on, true, "on unless it says otherwise: the default");
  assert.equal(view({ release: { version: "3.2.0", kind: "huge" } }).release?.kind, "minor");
  assert.equal(view({ release: {} }).release, null);
});

// ─── Times in words ─────────────────────────────────────────────────────────────

test("when: today, yesterday, a date; in the zone given", () => {
  assert.equal(whenWords("2026-11-02T09:12:00Z", NOW, TZ), "today at 09:12");
  assert.equal(whenWords("2026-11-01T23:59:00Z", NOW, TZ), "yesterday at 23:59");
  assert.equal(whenWords("2026-10-28T08:00:00Z", NOW, TZ), "28 Oct at 08:00");
  assert.equal(whenWords("2026-11-02T23:30:00Z", Date.parse("2026-11-03T05:00:00Z"), "Asia/Tokyo"), "today at 08:30", "the same moment is another day in another zone");
  assert.equal(whenWords("nonsense", NOW, TZ), "");
  assert.equal(dayWords("2026-11-02T09:00:00Z", TZ), "2 Nov");
});

test("next: tomorrow morning, later today, a date, or soon when it is due", () => {
  assert.equal(nextWords("2026-11-03T08:30:00Z", NOW, TZ), "tomorrow morning");
  assert.equal(nextWords("2026-11-03T14:30:00Z", NOW, TZ), "tomorrow afternoon");
  assert.equal(nextWords("2026-11-03T19:30:00Z", NOW, TZ), "tomorrow evening");
  assert.equal(nextWords("2026-11-02T18:00:00Z", NOW, TZ), "later today");
  assert.equal(nextWords("2026-11-05T08:00:00Z", NOW, TZ), "on 5 Nov");
  assert.equal(nextWords("2026-11-02T08:00:00Z", NOW, TZ), "soon");
  assert.equal(nextWords(null, NOW, TZ), "");
});

test("released: the day and the size of the step", () => {
  assert.equal(releasedWords({ date: "2026-11-01", kind: "minor" }), "released 1 Nov · a minor update");
  assert.equal(releasedWords({ date: "2026-11-01", kind: "patch" }), "released 1 Nov · a patch update");
  assert.equal(releasedWords({ date: "", kind: "major" }), "a major update");
});

// ─── The Version card, state by state (the design's words) ──────────────────────

test("up to date: when it looked, when it looks next, and 'the newest there is'", () => {
  const f = face();
  assert.deepEqual(f.chip, { text: "up to date", tone: "plain" });
  assert.equal(f.beside, "the newest there is");
  assert.deepEqual(f.lines, ["Looked today at 09:12. Next look tomorrow morning."]);
  assert.deepEqual(f.actions, ["check"]);
  assert.equal(f.wide, false);
  // with the switch off, a look by hand says only when it looked
  assert.deepEqual(face({ status: "up-to-date", switch: { on: false, since: "2026-11-01T08:00:00Z" } }).lines, ["Looked today at 09:12."]);
});

test("looking: a status line with the host's name, and the button busy", () => {
  const f = face({}, true);
  assert.deepEqual(f.chip, { text: "looking", tone: "blue" });
  assert.deepEqual(f.lines, ["Asking releases.example.org for the newest version…"]);
  assert.equal(f.busy, true);
  assert.deepEqual(f.actions, []);
  assert.deepEqual(faceOf(view({ feed: { set: true, label: null, byHand: false } }), { nowMs: NOW, timeZone: TZ, looking: true }).lines, ["Asking the release host for the newest version…"]);
  assert.equal(hostWords({ set: true, label: "the folder rc", byHand: true }), "the folder rc");
});

test("an update is waiting: the amber chip, the full width, and a source checkout says it is updated with git", () => {
  const f = face({ status: "waiting", release, canUpdate: true });
  assert.deepEqual(f.chip, { text: "update waiting", tone: "amber", star: true });
  assert.equal(f.wide, true);
  assert.deepEqual(f.lines, []);
  const source = face({ status: "waiting", release, install: "source" });
  assert.deepEqual(source.lines, ["This runs from source, so it is updated with git, not from here."]);
  // a failed look after the one that found it is told
  const failed = face({ status: "waiting", release, lastLook: { at: "2026-11-02T09:12:00Z", outcome: "couldnt-look", reason: { code: "timeout", text: "releases.example.org didn't answer (timed out after 10 s)." } } });
  assert.match(failed.lines[0], /^The last look, today at 09:12, didn't work: releases\.example\.org didn't answer/);
});

test("couldn't look: the real reason, 'Try again', and what it means for the house", () => {
  const lastLook = { at: "2026-11-02T09:12:00Z", outcome: "couldnt-look", reason: { code: "timeout", text: "releases.example.org didn't answer (timed out after 10 s)." } };
  const f = face({ status: "couldnt-look", lastLook });
  assert.deepEqual(f.chip, { text: "couldn't look", tone: "red" });
  assert.equal(f.lines[0], "releases.example.org didn't answer (timed out after 10 s). Nothing is wrong with the house; it tries again tomorrow.");
  assert.equal(f.lines[1], "Tried today at 09:12.");
  assert.deepEqual(f.actions, ["try-again"]);
  assert.equal(face({ status: "couldnt-look", lastLook, switch: { on: false, since: null } }).lines[0].endsWith("Nothing is wrong with the house."), true, "it doesn't promise a try tomorrow when looking is off");
  const signature = face({ status: "couldnt-look", lastLook: { at: lastLook.at, outcome: "couldnt-look", reason: { code: "bad-signature", text: "The list of releases is not signed by a key this version trusts, so it was not used. Nothing was changed." } } });
  assert.match(signature.lines[0], /not signed by a key this version trusts/);
  assert.ok(!/newest there is|up to date/.test(JSON.stringify(signature)), "never 'up to date'");
});

test("looking is off, and skipped, and put back, and no host, and not yet looked, and updating", () => {
  const off = face({ status: "looking-off", switch: { on: false, since: "2026-11-02T08:00:00Z" } });
  assert.deepEqual(off.chip, { text: "looking is off", tone: "plain" });
  assert.equal(off.lines[0], "Teiresias doesn't look for updates on its own. You can still look now.");
  assert.deepEqual(off.actions, ["check"]);

  const skipped = face({ status: "skipped", release, skipped: [{ version: "3.2.0", at: "2026-11-02T09:00:00Z" }] });
  assert.deepEqual(skipped.chip, { text: "skipped 3.2.0", tone: "plain" });
  assert.deepEqual(skipped.lines, ["You skipped 3.2.0 on 2 Nov. You'll hear about the next one."]);
  assert.deepEqual(skipped.actions, ["show-again"]);

  const put = face({ status: "put-back", putBack: { version: "3.2.0", at: "2026-11-02T11:20:00Z", note: null, failed: false, backup: null } });
  assert.deepEqual(put.chip, { text: "put back", tone: "amber" });
  assert.equal(put.amber, true);
  assert.equal(put.lines[0], "The update to 3.2.0 at 11:20 didn't take, so 3.1.0 is back and nothing was lost.");
  assert.deepEqual(put.actions, ["what-happened"]);
  // The card keeps to one sentence; what the database said is on the Update page, not here.
  assert.deepEqual(face({ status: "put-back", putBack: { version: "3.2.0", at: "2026-10-30T11:20:00Z", note: "Orrin's database refused its change.", failed: false, backup: null } }).lines, ["The update to 3.2.0 30 Oct at 11:20 didn't take, so 3.1.0 is back and nothing was lost."]);
  // Putting it back failing too is said louder, and says nothing was deleted.
  const louder = face({ status: "put-back", putBack: { version: "3.2.0", at: "2026-11-02T11:20:00Z", note: "the words to act on", failed: true, backup: "C:\\backups\\before-3.2.0" } });
  assert.equal(louder.lines[0], "The update to 3.2.0 didn't take, and putting 3.1.0 back did not work either. Nothing was deleted.");

  const nohost = face({ status: "no-host", feed: { set: false, label: null, byHand: false } });
  assert.equal(nohost.chip.text, "not switched on");
  assert.match(nohost.lines[0], /^Updates are not switched on for this build/, "said plainly: the feature is dormant, not broken");
  assert.deepEqual(nohost.actions, []);

  assert.deepEqual(face({ status: "never-looked", lastLook: null }).actions, ["check"]);
  const updating = face({ status: "updating", inProgress: { version: "3.2.0", startedAt: "2026-11-02T09:59:00Z" } });
  assert.equal(updating.busy, true);
  assert.match(updating.lines[0], /^An update to 3\.2\.0 is running/);
  // while an update runs, "looking" is not shown over it
  assert.equal(face({ status: "updating", inProgress: { version: "3.2.0", startedAt: "x" } }, true).chip.text, "updating");
});

test("every state has words in its chip (no meaning by colour alone)", () => {
  const states = ["updating", "put-back", "waiting", "skipped", "couldnt-look", "no-host", "looking-off", "never-looked", "up-to-date"];
  for (const status of states) {
    const f = face({ status, release, putBack: { version: "3.2.0", at: "2026-11-02T11:20:00Z", note: null }, inProgress: { version: "3.2.0", startedAt: "2026-11-02T09:00:00Z" }, skipped: [{ version: "3.2.0", at: "2026-11-02T09:00:00Z" }] });
    assert.ok(f.chip.text.length > 3, status);
  }
});

// ─── The pieces of the waiting card ─────────────────────────────────────────────

test("your minds: who is paused and what each gets", () => {
  assert.equal(mindsWords(["Wren", "Orrin"], 1), "Wren and Orrin are paused for about a minute. Each gets 1 database change.");
  assert.equal(mindsWords(["Wren", "Orrin", "Sorrel"], 3), "Wren, Orrin and Sorrel are paused for about a minute. Each gets 3 database changes.");
  assert.equal(mindsWords(["Wren"], 1), "Wren is paused for about a minute and gets 1 database change.");
  assert.equal(mindsWords(["Wren", "Orrin"], 0), "Wren and Orrin are paused for about a minute. Their databases stay as they are.");
  assert.equal(mindsWords([], 2), "Your minds are paused for about a minute. Each gets 2 database changes.");
});

test("the switch: on since a day, off since a day, and the hint says nothing is sent", () => {
  assert.equal(switchChipWords({ on: true, since: "2026-11-02T08:00:00Z" }, TZ), "on since 2 Nov");
  assert.equal(switchChipWords({ on: false, since: "2026-11-02T08:00:00Z" }, TZ), "off since 2 Nov");
  assert.equal(switchChipWords({ on: true, since: null }, TZ), "on by default");
  assert.match(switchHint({ set: true, label: "releases.example.org", byHand: false }), /^It fetches the list of releases from releases\.example\.org and compares it here\. Nothing is sent: not your minds, not how many there are, not even which version you run\.$/);
});

test("the rail: the version that waits, and nothing for a skipped or absent update", () => {
  assert.equal(railChipVersion(view({ status: "waiting", release })), "3.2.0");
  assert.equal(railChipVersion(view({ status: "skipped", release })), null);
  assert.equal(railChipVersion(view()), null);
  assert.equal(railChipVersion(null), null);
});

test("links: only an https address is a link", () => {
  assert.equal(isLink("https://releases.example.org/notes/3.2.0.html"), true);
  for (const no of ["notes/3.2.0.html", "http://x.example.org/", "javascript:alert(1)", "", "https://a b"]) assert.equal(isLink(no), false, no);
});

test("the Update page's steps are read tolerantly, and it shows only what was said", () => {
  const doc = {
    progress: {
      runId: "r1", from: "3.1.0", to: "3.2.0", startedAt: "2026-11-02T10:00:00Z", mode: "background", minds: ["Wren", "Orrin"],
      steps: [
        { id: "backup", kind: "forward", doing: "Backing up Wren and Orrin", done: "Backed up Wren and Orrin", failed: "x", detail: "58 MB · all checked · before-3.2.0", state: "done", ms: 2100 },
        { id: "database:ORRIN", kind: "forward", doing: "Updating Orrin's database", done: "Updated Orrin's database", failed: "Orrin's database refused its change", detail: null, state: "failed", ms: 200 },
        { id: "restart", kind: "forward", doing: "Restarting", done: "Restarted", failed: "x", detail: null, state: "pending", ms: null },
        { id: "put-back", kind: "back", doing: "Putting 3.1.0 back", done: "Put 3.1.0 back", failed: "x", detail: null, state: "done", ms: 1200 },
        { nonsense: true },
        { id: "bad", state: "invented" },
      ],
      error: { step: "database:ORRIN", text: "ERROR: could not create index" },
      result: { outcome: "put-back", at: "2026-11-02T10:01:00Z", totalMs: 14_000, pausedMs: 9_000, summary: "It didn't take, so the house is back on 3.1.0.", error: { step: "database:ORRIN", text: "ERROR: could not create index" }, backup: "before-3.2.0", oldRemoved: null, writesDropped: false },
    },
    updater: "none",
  };
  const a = normalizeProgress(doc);
  assert.equal(a.progress?.steps.length, 4, "a step that is not one is left out");
  assert.equal(a.progress?.result?.outcome, "put-back");
  assert.equal(a.updater, "none");
  // Once it was put back, the steps that never began are not shown.
  assert.deepEqual(rowsFor(a.progress!).map((s) => s.id), ["backup", "database:ORRIN", "put-back"]);
  // While it goes, every step is shown, the ones to come among them.
  assert.deepEqual(rowsFor({ ...a.progress!, result: null }).map((s) => s.id), ["backup", "database:ORRIN", "restart", "put-back"]);
  assert.equal(normalizeProgress(null).progress, null);
  assert.equal(normalizeProgress({ progress: { steps: [] } }).progress, null, "no run, no document");
  assert.equal(normalizeProgress({ progress: null, updater: "gone" }).updater, "gone");
  assert.equal(normalizeProgress({ progress: null, updater: "damaged" }).updater, "damaged", "a lock that cannot be read is said, not 'none'");
  assert.equal(normalizeProgress({ progress: null, updater: "elsewhere" }).updater, "none");
  assert.equal(normalizeProgress({ progress: { ...doc.progress, result: { outcome: "finished-somehow" } } }).progress?.result, null, "an outcome it doesn't know is no result");
  assert.equal(normalizeProgress({ progress: { ...doc.progress, result: { ...doc.progress.result, oldRemoved: "later", outcome: "updated" } } }).progress?.result?.oldRemoved, "later");
  assert.equal(normalizeProgress({ progress: { ...doc.progress, result: { ...doc.progress.result, outcome: "updated", kept: "app.previous-3.1.0" } } }).progress?.result?.kept, "app.previous-3.1.0");
  assert.equal(normalizeProgress({ progress: { ...doc.progress, result: { ...doc.progress.result, outcome: "updated" } } }).progress?.result?.kept, null, "a result written before programs were kept names none");
  // The words of a put-back, from the step that failed.
  const words = putBackWords(a.progress!, a.progress!.result!);
  assert.equal(words.head[0], "It didn't take, so the house is back on 3.1.0, as it was.");
  assert.match(words.body, /Orrin's database refused its change\. Teiresias stopped there, put 3\.1\.0 back and restored the backup it made\. Every mind answers again\. Nothing was lost\./);
  // A new version that had been running may have been given writes: the words say they are not kept, and not that nothing was lost.
  const dropped = putBackWords(a.progress!, { ...a.progress!.result!, writesDropped: true });
  assert.match(dropped.body, /The minds are as they were when the update began; anything written in the moments the new version was running is not kept\./);
  assert.doesNotMatch(dropped.body, /Nothing was lost/);
  // The backup could not be made (it is taken with the house paused, before anything is changed): nothing was updated.
  const noBackup = putBackWords({ ...a.progress!, steps: [{ ...a.progress!.steps[0], id: "backup", state: "failed", failed: "The backup of Wren and Orrin could not be made" }] }, a.progress!.result!);
  assert.match(noBackup.body, /The backup of Wren and Orrin could not be made\. Teiresias did not go on without a backup: nothing was updated, and 3\.1\.0 was started again\./);
  assert.equal(normalizeProgress({ progress: { ...doc.progress, result: { ...doc.progress.result, writesDropped: true } } }).progress?.result?.writesDropped, true);
  assert.equal(normalizeProgress({ progress: { ...doc.progress, result: { ...doc.progress.result, writesDropped: "yes" } } }).progress?.result?.writesDropped, false);
  const louder = putBackWords(a.progress!, { ...a.progress!.result!, outcome: "put-back-failed", summary: "do this by hand" });
  assert.equal(louder.head[0], "It didn't take, and putting 3.1.0 back did not work either.");
  assert.equal(louder.body, "do this by hand");
  assert.match(REPORT_A_PROBLEM_URL, /^https:\/\//);
});

test("the answer to 'what is in the way' keeps only sentences", () => {
  assert.deepEqual(normalizeReady({ ok: true, refusals: [] }), { ok: true, refusals: [] });
  assert.deepEqual(normalizeReady({ ok: true, refusals: [{ code: "terminal", text: "Stop it first." }] }), { ok: false, refusals: [{ code: "terminal", text: "Stop it first." }] }, "a refusal means not ok, whatever ok says");
  assert.deepEqual(normalizeReady({ refusals: [{ code: "x" }, 3, null] }), { ok: false, refusals: [] }, "no ok, no go");
  assert.deepEqual(normalizeReady(null), { ok: false, refusals: [] });
});

test("times in words", () => {
  assert.equal(stepTime(null), "");
  assert.equal(stepTime(40), "<0.1s");
  assert.equal(stepTime(2149), "2.1s");
  assert.equal(stepTime(12_400), "12s");
  assert.equal(secondsWords(13_900), "13.9 seconds");
  assert.equal(secondsWords(72_000), "1 min 12 s");
});

test("a start that got no answer says so, and a refusal is shown as the server said it", () => {
  const words = startNoAnswerWords({ kind: "network", status: 0, message: "x" });
  assert.match(words ?? "", /did not answer in time/);
  assert.doesNotMatch(words ?? "", /Nothing was changed/);
  assert.equal(startNoAnswerWords({ kind: "conflict", status: 409 }), null, "a refusal keeps the server's own sentence");
  assert.equal(startNoAnswerWords(new Error("x")), null);
  assert.equal(startNoAnswerWords(null), null);
});

test("a house away for a long while: a calm note, and a slower ask", () => {
  assert.equal(awayLongNote(AWAY_LONG_MS - 1), null, "nothing said before about two minutes");
  const note = awayLongNote(AWAY_LONG_MS);
  assert.ok(note);
  const all = [note.head, ...note.steps].join(" ");
  assert.match(all, /teiresias status/);
  assert.match(all, /teiresias doctor/);
  assert.equal(awayPollMs(0), 1500);
  assert.equal(awayPollMs(AWAY_LONG_MS - 1), 1500);
  assert.equal(awayPollMs(AWAY_LONG_MS), 5000);
});

// ─── The calls ──────────────────────────────────────────────────────────────────

test("the calls: read, look, switch, skip, un-skip, what is in the way, start, follow, the log", () => {
  assert.deepEqual(req.updatesRead, { method: "GET", path: "/api/admin/updates" });
  assert.deepEqual(req.updatesLook, { method: "POST", path: "/api/admin/updates/look" });
  assert.deepEqual(req.updatesSwitch(false), { method: "PUT", path: "/api/admin/updates/looking", body: { on: false } });
  assert.deepEqual(req.updatesSkip("3.2.0"), { method: "POST", path: "/api/admin/updates/skip", body: { version: "3.2.0" } });
  assert.deepEqual(req.updatesUnskip("3.2.0"), { method: "POST", path: "/api/admin/updates/unskip", body: { version: "3.2.0" } });
  assert.deepEqual(req.updatesReady, { method: "GET", path: "/api/admin/updates/ready" });
  assert.deepEqual(req.updatesProgress, { method: "GET", path: "/api/admin/updates/progress" });
  assert.deepEqual(req.updatesLog, { method: "GET", path: "/api/admin/updates/log" });
  assert.deepEqual(req.updatesSeenPutBack, { method: "POST", path: "/api/admin/updates/acknowledge", body: { what: "put-back" } });
  // The one call that takes an update is a POST with the version in the body, to one address, and the page makes it from one button.
  assert.deepEqual(req.updatesStart("3.2.0"), { method: "POST", path: "/api/admin/updates/start", body: { version: "3.2.0" } });
  const everything = Object.entries(req).filter(([name]) => name.startsWith("updates"));
  assert.equal(everything.length, 10);
  for (const [, r] of everything) {
    const path = typeof r === "function" ? (r as (x: never) => { path: string })("3.2.0" as never).path : (r as { path: string }).path;
    assert.ok(path.startsWith("/api/admin/updates"), path);
    // Of all of them, only `start` starts anything, and it is the one with a POST and a version.
    if (/start/.test(path)) assert.equal((typeof r === "function" ? (r as (x: never) => { method: string })("3.2.0" as never).method : (r as { method: string }).method), "POST");
  }
});

test("ahead: a house newer than anything listed is a quiet state with its own words, not couldn't look", () => {
  const f = face({ status: "ahead", lastLook: { at: "2026-11-02T09:12:00Z", outcome: "ahead", reason: null } });
  assert.deepEqual(f.chip, { text: "ahead", tone: "plain" });
  assert.equal(f.beside, "newer than anything listed");
  assert.deepEqual(f.lines, ["You run 3.1.0, which is newer than anything the list of releases names. Looked today at 09:12."]);
  assert.deepEqual(f.actions, ["check"]);
  assert.equal(normalizeUpdates(answer({ status: "ahead" }))?.status, "ahead");
});

test("a file that could not be read: said on the card, and looking stays off until the person turns it on", () => {
  const f = face({ status: "looking-off", switch: { on: false, since: "2026-11-02T09:00:00Z" }, stateProblem: "unreadable", keptAs: "updates.json.unreadable-20261102T090000Z" });
  assert.equal(f.chip.text, "looking is off");
  assert.equal(f.lines[0], STATE_PROBLEM);
  assert.equal(STATE_PROBLEM, "Couldn't read what the house remembered about updates; looking is off until you turn it on.");
});

test("the fill line counts only what was said to be done, and names the step being worked on", () => {
  const step = (id: string, state: "pending" | "running" | "done" | "failed", doing: string) =>
    ({ id, kind: "forward", doing, done: doing, failed: doing, detail: null, state, ms: null }) as const;
  const steps = [step("a", "done", "Backing up"), step("b", "done", "Fetching"), step("c", "running", "Moving to the new version"), step("d", "pending", "Checking"), step("e", "pending", "Done")];
  assert.deepEqual(fillOf(steps), { done: 2, total: 5, percent: 40, words: "Moving to the new version, 3 of 5" });
  assert.equal(fillOf([]).percent, 0);
  assert.match(fillOf([]).words, /starting/);
  assert.equal(fillOf(steps.map((s) => ({ ...s, state: "done" as const }))).words, "Done, 5 of 5");
});

test("no word of the update page sends a person to System", () => {
  const words = startNoAnswerWords({ kind: "network", status: 0, message: "x" }) ?? "";
  assert.match(words, /Look at the house's rooms/);
  assert.doesNotMatch(words, /System/);
});
