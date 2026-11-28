// Looking for updates, end to end but for the network: the list read from a folder (or a stand-in for the request), the
// signature checked with a throwaway key, and what the house then knows and remembers. Nothing here changes the
// installed program, and nothing is sent about the house.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { afterEach, beforeEach } from "node:test";

import { Updates, LookThrottled, NotTheWaitingVersion, MAX_MANUAL_LOOKS, platformName, type UpdatesOptions } from "../src/updates/updates";
import { UPDATES_FILE } from "../src/updates/state";
import { DailyLook } from "../src/updates/daily";
import { ISSUED, fakeRequest, feedBytes, makeFeed, makeFeedIssued, makeKey, makeRelease, signBytes, writeFeedFolder, type TestKey } from "./helpers/updates-fixtures";

let root: string;
let feedDir: string;
let home: string;
let key: TestKey;
let clock = Date.parse("2026-11-02T09:00:00Z");

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "updates-look-"));
  feedDir = path.join(root, "feed");
  home = path.join(root, "home");
  key = makeKey();
  clock = Date.parse("2026-11-02T09:00:00Z");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function house(over: Partial<UpdatesOptions> = {}): Updates {
  return new Updates({
    dir: home,
    version: "3.1.0",
    appRoot: null,
    env: { TEIRESIAS_RELEASES: feedDir },
    keys: [key.trusted],
    platform: "linux-x64",
    now: () => clock,
    random: () => 0.5,
    isRelease: () => true,
    ...over,
  });
}

const stateOnDisk = (): Record<string, unknown> => JSON.parse(readFileSync(path.join(home, UPDATES_FILE), "utf8")) as Record<string, unknown>;

// ─── What a look finds ──────────────────────────────────────────────────────────

test("before any look: nothing is claimed", () => {
  const u = house();
  const v = u.view();
  assert.equal(v.status, "never-looked");
  assert.equal(v.release, null);
  assert.equal(v.lastLook, null);
  assert.deepEqual(v.switch, { on: true, since: null }, "on by default");
});

test("a newer release waits, with what the card needs", async () => {
  writeFeedFolder(feedDir, makeFeed("3.2.0", "3.1.0"), key);
  const v = await house().look();
  assert.equal(v.status, "waiting");
  assert.equal(v.release?.version, "3.2.0");
  assert.equal(v.release?.kind, "minor");
  assert.equal(v.release?.migrations.count, 1);
  assert.equal(v.release?.forForks.summary, "Nothing a house layer relies on has changed.");
  assert.equal(v.canUpdate, true);
  assert.equal(v.lastLook?.outcome, "waiting");
  assert.equal(v.lastLook?.at, new Date(clock).toISOString());
  assert.ok(!JSON.stringify(v).includes("sha256"), "the view carries no archive hashes: only what is shown");
});

test("the running version being the newest is up to date, and a house that has looked says when", async () => {
  writeFeedFolder(feedDir, makeFeed("3.1.0", "3.0.0"), key);
  const v = await house().look();
  assert.equal(v.status, "up-to-date");
  assert.equal(v.release, null);
  assert.equal(v.lastLook?.outcome, "up-to-date");
});

test("a list that can't be believed is 'couldn't look', never 'up to date'", async () => {
  const cases: Array<[string, () => void, string]> = [
    ["unsigned", () => writeFeedFolder(feedDir, makeFeed("3.1.0"), null), "unsigned"],
    ["a flipped byte", () => {
      const bytes = feedBytes(makeFeed("3.1.0"));
      writeFeedFolder(feedDir, null, key, bytes);
      bytes[12] ^= 1;
      writeFileSync(path.join(feedDir, "releases.json"), bytes);
    }, "bad-signature"],
    ["another key's signature", () => writeFeedFolder(feedDir, makeFeed("3.1.0"), makeKey("other")), "bad-signature"],
    ["malformed JSON, well signed", () => writeFeedFolder(feedDir, null, key, Buffer.from("{ not json")), "malformed"],
    ["an empty list, well signed", () => writeFeedFolder(feedDir, { format: 1, issued: ISSUED, releases: [] }, key), "empty"],
    ["no build for this computer", () => writeFeedFolder(feedDir, makeFeed(makeRelease("3.2.0", { archives: {} })), key), "no-build"],
    ["no list at all", () => rmSync(feedDir, { recursive: true, force: true }), "folder-unreadable"],
  ];
  for (const [what, set, code] of cases) {
    rmSync(home, { recursive: true, force: true });
    set();
    const v = await house().look();
    assert.equal(v.status, "couldnt-look", what);
    assert.equal(v.lastLook?.outcome, "couldnt-look", what);
    assert.equal(v.lastLook?.reason?.code, code, what);
    assert.ok((v.lastLook?.reason?.text ?? "").length > 20, `${what}: a sentence`);
    assert.equal(v.release, null, what);
  }
});

test("a source checkout can look, is told what waits, and needs no build for its computer", async () => {
  writeFeedFolder(feedDir, makeFeed(makeRelease("3.2.0", { archives: {} })), key);
  const v = await house({ isRelease: () => false }).look();
  assert.equal(v.install, "source");
  assert.equal(v.status, "waiting");
  assert.equal(v.release?.version, "3.2.0");
  assert.equal(v.canUpdate, false, "the button is not offered: a checkout is updated with git");
});

test("a failed look after a good one does not take back what is known to be waiting", async () => {
  writeFeedFolder(feedDir, makeFeed("3.2.0"), key);
  const u = house();
  assert.equal((await u.look("daily")).status, "waiting");
  rmSync(path.join(feedDir, "releases.json.sig"));
  const v = await u.look("daily");
  assert.equal(v.status, "waiting");
  assert.equal(v.lastLook?.outcome, "couldnt-look", "and the failed look is still told");
});

// ─── Where the list comes from ──────────────────────────────────────────────────

test("no release host: its own state, no look is made, and it is not an error", async () => {
  const u = house({ env: {}, defaultFeed: "" });
  assert.equal(u.view().status, "no-host");
  assert.equal(u.view().feed.set, false);
  const v = await u.look();
  assert.equal(v.status, "no-host");
  assert.equal(v.lastLook?.outcome, "no-host");
  assert.equal(u.dueForDailyLook(), false, "nothing to ask, so nothing is asked");
});

test("the address: the environment first, then the settings file, then the host built in", () => {
  const settings = path.join(root, "teiresias.env");
  writeFileSync(settings, "TEIRESIAS_RELEASES=https://from-settings.example.org/r\n");
  const base = { settingsFile: settings, defaultFeed: "https://built-in.example.org/r" };
  const env = house({ ...base, env: { TEIRESIAS_RELEASES: "https://from-env.example.org/r" } });
  assert.deepEqual(env.feedLocation(), { text: "https://from-env.example.org/r", byHand: true });
  assert.equal(env.view().feed.label, "from-env.example.org");
  assert.deepEqual(house({ ...base, env: {} }).feedLocation(), { text: "https://from-settings.example.org/r", byHand: true });
  writeFileSync(settings, "# nothing\n");
  assert.deepEqual(house({ ...base, env: {} }).feedLocation(), { text: "https://built-in.example.org/r", byHand: false });
  assert.equal(house({ ...base, env: { TEIRESIAS_RELEASES: "   " } }).feedLocation().byHand, false, "a blank value is no value");
});

test("a release candidate is offered to a house on one, or one whose address was named by hand, not otherwise", async () => {
  writeFeedFolder(feedDir, makeFeed("3.2.0-rc.1", "3.1.0"), key);
  assert.equal((await house().look()).status, "waiting", "named by hand (the folder is TEIRESIAS_RELEASES)");
  const settings = path.join(root, "teiresias.env");
  const viaDefault = house({ env: {}, defaultFeed: feedDir, settingsFile: settings });
  rmSync(home, { recursive: true, force: true });
  assert.equal((await viaDefault.look()).status, "up-to-date", "the built-in host never offers a candidate to a stable house");
  rmSync(home, { recursive: true, force: true });
  assert.equal((await house({ env: {}, defaultFeed: feedDir, version: "3.1.0-rc.0" }).look()).status, "waiting", "a house on a pre-release is offered the next");
});

// ─── Skipping ───────────────────────────────────────────────────────────────────

test("skip: the skipped version stops waiting; a newer one waits again; 'show again' undoes it", async () => {
  writeFeedFolder(feedDir, makeFeed("3.2.0"), key);
  const u = house();
  await u.look();
  assert.equal(u.waitingForLanding()?.version, "3.2.0");
  const skipped = u.skip("3.2.0");
  assert.equal(skipped.status, "skipped");
  assert.equal(skipped.release?.version, "3.2.0", "what was skipped is still told, for 'show again'");
  assert.equal(skipped.skipped[0].version, "3.2.0");
  assert.equal(u.waitingForLanding(), null, "minds are not told of what the person skipped");
  // a look that finds the same version leaves it skipped
  assert.equal((await u.look("daily")).status, "skipped");
  // a newer one waits again
  writeFeedFolder(feedDir, makeFeed("3.3.0", "3.2.0"), key);
  const newer = await u.look("daily");
  assert.equal(newer.status, "waiting");
  assert.equal(newer.release?.version, "3.3.0");
  // and the first can be brought back
  assert.equal(u.unskip("3.2.0").skipped.length, 0);
});

test("skip: only the waiting version can be skipped, and only a skipped one un-skipped", async () => {
  const u = house();
  assert.throws(() => u.skip("3.2.0"), NotTheWaitingVersion);
  writeFeedFolder(feedDir, makeFeed("3.2.0"), key);
  await u.look();
  assert.throws(() => u.skip("3.9.9"), NotTheWaitingVersion);
  assert.throws(() => u.skip("not a version"), NotTheWaitingVersion);
  assert.throws(() => u.unskip("3.2.0"), NotTheWaitingVersion);
  u.skip("3.2.0");
  u.skip("3.2.0");
  assert.equal(u.view().skipped.length, 1, "skipping twice is one skip");
});

test("skip: a skip the running version has passed is forgotten at the next look", async () => {
  writeFeedFolder(feedDir, makeFeed("3.2.0"), key);
  await house().look();
  house().skip("3.2.0");
  writeFeedFolder(feedDir, makeFeed("3.2.0"), key);
  const now32 = house({ version: "3.2.0" });
  const v = await now32.look();
  assert.equal(v.status, "up-to-date");
  assert.deepEqual(v.skipped, []);
});

// ─── The switch ─────────────────────────────────────────────────────────────────

test("the switch: on by default, remembered with when, and a look by hand works with it off", async () => {
  writeFeedFolder(feedDir, makeFeed("3.1.0"), key);
  const u = house();
  clock = Date.parse("2026-11-02T10:00:00Z");
  const off = u.setLooking(false);
  assert.deepEqual(off.switch, { on: false, since: "2026-11-02T10:00:00.000Z" });
  assert.equal(off.status, "looking-off");
  assert.equal(house().view().switch.on, false, "remembered by the next process");
  assert.equal(u.dueForDailyLook(), false);
  const looked = await u.look();
  assert.equal(looked.lastLook?.outcome, "up-to-date", "a look by hand is made whether the switch is on or off");
  assert.equal(looked.status, "looking-off", "and it is still off");
  clock = Date.parse("2026-11-03T08:00:00Z");
  assert.deepEqual(u.setLooking(true).switch, { on: true, since: "2026-11-03T08:00:00.000Z" });
  // setting it to what it already is changes nothing, not even when
  clock += 3600_000;
  assert.equal(u.setLooking(true).switch.since, "2026-11-03T08:00:00.000Z");
});

// ─── Not too much, not at the same minute, not at the wrong time ───────────────

test("by hand it is limited to a few a minute; the daily look is not, and a minute later it is allowed again", async () => {
  writeFeedFolder(feedDir, makeFeed("3.1.0"), key);
  const u = house();
  for (let i = 0; i < MAX_MANUAL_LOOKS; i++) await u.look();
  await assert.rejects(u.look(), LookThrottled);
  await u.look("daily");
  clock += 61_000;
  await u.look();
});

test("only one look runs at a time: asking while one runs joins it and does not ask the host again", async () => {
  const asked: string[] = [];
  const request = fakeRequest((s) => {
    asked.push(s.path ?? "");
    return { status: 404 };
  });
  const u = house({ env: { TEIRESIAS_RELEASES: "https://releases.example.org/r/" }, io: { request } });
  const a = u.look();
  assert.equal(u.isLooking(), true);
  assert.equal(u.view().looking, true);
  const b = u.look();
  assert.equal(a, b, "the same look");
  await Promise.all([a, b]);
  assert.equal(asked.length, 1, "one request for the list (it was not there, so none for the signature)");
  assert.equal(u.isLooking(), false);
});

test("the next daily look is a day away plus a random part, so houses do not all ask together", async () => {
  writeFeedFolder(feedDir, makeFeed("3.1.0"), key);
  const base = Date.parse("2026-11-02T09:00:00Z");
  await house({ random: () => 0 }).look();
  assert.equal(stateOnDisk().nextLookAt, new Date(base + 24 * 3600_000).toISOString());
  rmSync(home, { recursive: true, force: true });
  await house({ random: () => 0.999999 }).look();
  const latest = Date.parse(stateOnDisk().nextLookAt as string);
  assert.ok(latest > base + 25.9 * 3600_000 && latest <= base + 26 * 3600_000);
  // different houses (different random parts) get different times
  const times = new Set<string>();
  for (const r of [0.1, 0.35, 0.6, 0.85]) {
    rmSync(home, { recursive: true, force: true });
    await house({ random: () => r }).look();
    times.add(stateOnDisk().nextLookAt as string);
  }
  assert.equal(times.size, 4);
});

test("the first look of a house that has never looked is soon, at a random moment", () => {
  for (const [r, wantMin] of [[0, 5], [0.5, 25], [0.999, 44.9]] as const) {
    rmSync(home, { recursive: true, force: true });
    const u = house({ random: () => r });
    u.scheduleFirstLookIfNone();
    const at = Date.parse(stateOnDisk().nextLookAt as string);
    assert.ok(Math.abs((at - clock) / 60_000 - wantMin) < 0.2, `${r}: ${(at - clock) / 60_000} minutes`);
  }
  // a house that already has a time keeps it
  const u = house();
  const before = stateOnDisk().nextLookAt;
  u.scheduleFirstLookIfNone();
  assert.equal(stateOnDisk().nextLookAt, before);
});

test("the daily look: only when due, and never while off, in setup, or updating", async () => {
  writeFeedFolder(feedDir, makeFeed("3.1.0"), key);
  let setup = false;
  const u = house({ inSetup: () => setup });
  const daily = new DailyLook(u);
  assert.equal(u.dueForDailyLook(), true, "a house that has never looked is due");
  setup = true;
  assert.equal(await daily.tick(), false, "not while the house is in setup");
  assert.equal(u.view().lastLook, null, "and nothing was looked at");
  setup = false;
  assert.equal(await daily.tick(), true);
  assert.equal(u.view().lastLook?.outcome, "up-to-date");
  assert.equal(await daily.tick(), false, "looked just now: not due");
  clock += 23 * 3600_000;
  assert.equal(await daily.tick(), false, "23 hours: not yet");
  clock += 4 * 3600_000;
  u.markInProgress("3.2.0");
  assert.equal(await daily.tick(), false, "not while an update is in progress");
  assert.equal(u.view().status, "updating");
  u.clearInProgress();
  u.setLooking(false);
  assert.equal(await daily.tick(), false, "not while the switch is off");
  u.setLooking(true);
  assert.equal(await daily.tick(), true, "and when it is due and everything allows it, it looks");
});

test("the daily look never throws: a failing look is a view saying so", async () => {
  const u = house();
  const daily = new DailyLook(u, { warn: () => undefined });
  assert.equal(await daily.tick(), true, "it looked, and the folder was not there");
  assert.equal(u.view().status, "couldnt-look");
  daily.stop();
});

// ─── Remembering, and not being fooled ──────────────────────────────────────────

test("an older list than one already seen is refused, even if it is well signed (the usual list)", async () => {
  const other = path.join(root, "usual");
  const usual = house({ env: {}, defaultFeed: other });
  writeFeedFolder(other, makeFeed("3.3.0"), key);
  await usual.look("daily");
  writeFeedFolder(other, makeFeedIssued("2026-11-01T01:00:00.000Z", "3.2.0"), key);
  const v = await usual.look("daily");
  assert.equal(v.lastLook?.reason?.code, "older-than-seen");
  assert.equal(v.release?.version, "3.3.0", "and what is known stays known");
});

test("a list named by hand never raises the floor, and is not held to it: going back to the usual list is allowed (a stable version too)", async () => {
  const usual = path.join(root, "usual");
  const byHandFeed = path.join(root, "by-hand");
  writeFeedFolder(byHandFeed, makeFeedIssued("2026-11-02T08:00:00.000Z", "3.4.0", "3.1.0"), key);
  writeFeedFolder(usual, makeFeed("3.2.0", "3.1.0"), key);
  const byHand = house({ env: { TEIRESIAS_RELEASES: byHandFeed } });
  assert.equal((await byHand.look("daily")).release?.version, "3.4.0");
  assert.equal(byHand.rawState().newestSeen, null, "a stable release on a list named by hand sets no floor");
  assert.equal(byHand.rawState().newestIssued, null);
  // back to the usual list (the setting taken out): 3.2.0 is not 'older than one seen'
  const back = house({ env: {}, defaultFeed: usual });
  const v = await back.look("daily");
  assert.equal(v.lastLook?.outcome, "waiting");
  assert.equal(v.release?.version, "3.2.0");
  assert.equal(back.rawState().newestSeen, "3.2.0", "the usual list does set it");
  // and a list named by hand is not held to the floor the usual list set
  writeFeedFolder(byHandFeed, makeFeedIssued("2026-10-01T00:00:00.000Z", "3.0.0"), key);
  assert.equal((await byHand.look("daily")).lastLook?.outcome, "ahead");
});

test("a replayed old list is refused as couldn't look, with a plain reason; a list from far ahead of the clock too", async () => {
  const usual = path.join(root, "usual");
  const u = house({ env: {}, defaultFeed: usual });
  writeFeedFolder(usual, makeFeedIssued("2026-11-02T06:00:00.000Z", "3.2.0"), key);
  assert.equal((await u.look("daily")).status, "waiting");
  assert.equal(u.rawState().newestIssued, "2026-11-02T06:00:00.000Z");
  // an old, genuinely signed list of the same release, put back
  writeFeedFolder(usual, makeFeedIssued("2026-10-25T06:00:00.000Z", "3.2.0"), key);
  const replay = await u.look("daily");
  assert.equal(replay.lastLook?.outcome, "couldnt-look");
  assert.equal(replay.lastLook?.reason?.code, "replayed");
  assert.match(replay.lastLook?.reason?.text ?? "", /made on 2026-10-25, earlier than one already seen \(2026-11-02\)/);
  assert.equal(u.rawState().newestIssued, "2026-11-02T06:00:00.000Z", "the floor did not move");
  // a list issued later is accepted and moves it
  writeFeedFolder(usual, makeFeedIssued("2026-11-02T08:30:00.000Z", "3.2.0"), key);
  assert.equal((await u.look("daily")).lastLook?.outcome, "waiting");
  assert.equal(u.rawState().newestIssued, "2026-11-02T08:30:00.000Z");
  // issued days ahead of this computer's clock
  writeFeedFolder(usual, makeFeedIssued("2026-11-09T00:00:00.000Z", "3.2.0"), key);
  const future = await u.look("daily");
  assert.equal(future.lastLook?.reason?.code, "from-the-future");
  assert.match(future.lastLook?.reason?.text ?? "", /Check the date and time on this computer/);
  assert.equal(u.rawState().newestIssued, "2026-11-02T08:30:00.000Z", "a list from the future does not raise the floor either");
});

test("ahead: a house newer than anything listed gets its own quiet state, not couldn't look", async () => {
  writeFeedFolder(feedDir, makeFeed("3.0.5", "3.0.0"), key);
  const v = await house().look();
  assert.equal(v.status, "ahead");
  assert.equal(v.lastLook?.outcome, "ahead");
  assert.equal(v.lastLook?.reason, null);
  assert.equal(v.release, null);
  // a candidate that is not listed yet
  const rc = await house({ version: "3.2.0-rc.1" }).look();
  assert.equal(rc.status, "ahead");
  // a checkout ahead of the newest release
  assert.equal((await house({ isRelease: () => false, version: "3.1.0" }).look()).status, "ahead");
});

test("a look changes only what it owns: a switch turned off or a version skipped while it was in flight is still so", async () => {
  writeFeedFolder(feedDir, makeFeed("3.2.0"), key);
  const u0 = house();
  await u0.look("daily");
  // a second look, held open
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const served: Record<string, string> = {};
  const bytes = feedBytes(makeFeed("3.3.0", "3.2.0"));
  served["/r/releases.json"] = bytes.toString();
  served["/r/releases.json.sig"] = signBytes(bytes, key);
  const request = fakeRequest((s) => (served[s.path ?? ""] !== undefined ? { status: 200, body: served[s.path ?? ""] } : { status: 404 }), [], gate);
  const u = house({ env: { TEIRESIAS_RELEASES: "https://releases.example.org/r/" }, io: { request } });
  const looking = u.look("daily");
  assert.equal(u.isLooking(), true);
  // while it is asking: the person turns looking off and skips the version that waits
  u.setLooking(false);
  u.skip("3.2.0");
  release();
  const v = await looking;
  assert.equal(v.release?.version, "3.3.0", "what the look found is kept");
  assert.equal(v.switch.on, false, "the switch turned off during the look is still off");
  assert.deepEqual(v.skipped.map((s) => s.version), ["3.2.0"], "the skip made during the look is still there");
});

test("what is kept is a small file, with no secret and nothing about the minds", async () => {
  writeFeedFolder(feedDir, makeFeed("3.2.0"), key);
  const u = house();
  await u.look();
  u.skip("3.2.0");
  const text = readFileSync(path.join(home, UPDATES_FILE), "utf8");
  assert.ok(text.length < 5000);
  assert.ok(!/password|secret|token|mind_|MIND_/i.test(text));
  assert.equal((JSON.parse(text) as { format: number }).format, 1);
});

test("a damaged state file is kept aside, looking is turned off, and the card says so until the person turns it on", async () => {
  writeFeedFolder(feedDir, makeFeed("3.2.0"), key);
  mkdirSync(home, { recursive: true });
  writeFileSync(path.join(home, UPDATES_FILE), "{ broken");
  const u = house();
  const v = u.view();
  assert.equal(v.stateProblem, "unreadable");
  assert.equal(v.status, "looking-off");
  assert.equal(v.switch.on, false, "what the person chose is not known, so looking stays off until they say");
  assert.match(v.keptAs ?? "", /^updates\.json\.unreadable-\d{8}T\d{6}Z$/);
  assert.equal(readFileSync(path.join(home, v.keptAs!), "utf8"), "{ broken", "the damaged file is kept, as it was");
  assert.equal(u.dueForDailyLook(), false, "no look of its own");
  // the card still tells it on the next read (it is in the new file), and a look by hand works
  assert.equal(house().view().stateProblem, "unreadable");
  const looked = await u.look();
  assert.equal(looked.release?.version, "3.2.0");
  assert.equal(looked.stateProblem, "unreadable", "a look does not clear it");
  assert.equal(looked.switch.on, false);
  // turning looking on is the person's answer
  const on = u.setLooking(true);
  assert.equal(on.stateProblem, null);
  assert.equal(on.switch.on, true);
  assert.equal(house().view().stateProblem, null);
});

test("a state file with a note that isn't text keeps the release and drops the note", () => {
  mkdirSync(home, { recursive: true });
  const good = makeRelease("3.2.0");
  writeFileSync(path.join(home, UPDATES_FILE), JSON.stringify({
    format: 1, newest: { release: { ...good, notes: ["a real note", 5, null, { x: 1 }, "  ", "another"], migrations: "not an object", forForks: 7 }, archive: null, seenAt: "2026-11-02T08:00:00Z" },
  }));
  const u = house();
  const v = u.view();
  assert.equal(v.status, "waiting", "the release is still there");
  assert.deepEqual(v.release?.notes, ["a real note", "another"]);
  assert.equal(v.release?.migrations.count, 0);
  assert.equal(u.waitingForLanding()?.notes.length, 2);
  assert.equal(v.stateProblem, null);
});

test("in memory only, when there is no home to write in", async () => {
  writeFeedFolder(feedDir, makeFeed("3.2.0"), key);
  const u = house({ dir: null });
  assert.equal((await u.look()).status, "waiting");
  assert.equal(u.skip("3.2.0").status, "skipped");
  assert.throws(() => readFileSync(path.join(home, UPDATES_FILE)), "nothing was written");
});

test("the name of the computer, as the list spells it", () => {
  assert.equal(platformName("linux", "x64"), "linux-x64");
  assert.equal(platformName("win32", "x64"), "windows-x64");
  assert.equal(platformName("darwin", "arm64"), "macos-arm64");
  void signBytes;
});

test("notes listed beside an address are made whole, and the running version's own notes are kept when the list has them", async () => {
  const bytes = feedBytes(makeFeed("3.2.0", "3.1.0"));
  const served: Record<string, string> = { "/r/releases.json": bytes.toString(), "/r/releases.json.sig": signBytes(bytes, key) };
  const request = fakeRequest((s) => (served[s.path ?? ""] !== undefined ? { status: 200, body: served[s.path ?? ""] } : { status: 404 }));
  const u = house({ env: { TEIRESIAS_RELEASES: "https://releases.example.org/r/" }, io: { request } });
  const v = await u.look();
  assert.equal(v.status, "waiting");
  assert.equal(v.release?.notesUrl, "https://releases.example.org/r/notes/3.2.0.html");
  assert.equal(v.current?.notesUrl, "https://releases.example.org/r/notes/3.1.0.html");
  // from a folder the path stays a path (there is nothing to make it into a link)
  writeFeedFolder(feedDir, makeFeed("3.2.0"), key);
  rmSync(home, { recursive: true, force: true });
  const folder = await house().look();
  assert.equal(folder.release?.notesUrl, "notes/3.2.0.html");
  assert.equal(folder.current, null, "a list that doesn't carry the running version has no notes for it");
});

test("buildUpdates alone: the address from the settings file, and no look of its own while the house is being set up (the whole server is tests/updates-wiring.test.ts)", async () => {
  const { buildUpdates } = await import("../src/local/env");
  const { House } = await import("../src/house/house");
  const { hashPassword } = await import("../src/house/store");
  const FAST = { N: 1024, r: 8, p: 1, keylen: 64 };
  const settings = path.join(root, "teiresias.env");
  writeFileSync(settings, `TEIRESIAS_RELEASES=${feedDir}\n`);
  writeFeedFolder(feedDir, makeFeed("3.2.0"), key);
  const saved = process.env.TEIRESIAS_RELEASES;
  delete process.env.TEIRESIAS_RELEASES;
  try {
    const dir = path.join(root, "server-home");
    const theHouse = new House({ dir, scrypt: FAST });
    const config = { dataDir: dir } as never;
    const built = buildUpdates(config, { LOCAL_MIND_SETTINGS_FILE: settings }, theHouse, { appRoot: null });
    assert.equal(built.feedLocation().text, feedDir, "read from the settings file");
    assert.equal(built.install, "source", "no app folder: a checkout");
    assert.equal(built.dueForDailyLook(), false, "no password yet: the house is being set up");
    assert.equal(theHouse.store.setPasswordIfNone(await hashPassword("a long enough house password", FAST, new Date())), true);
    theHouse.progress.start();
    assert.equal(built.dueForDailyLook(), false, "the first-run guide is not finished");
    theHouse.progress.mark("finished");
    assert.equal(built.dueForDailyLook(), true, "set up: it looks when its time comes");
  } finally {
    if (saved !== undefined) process.env.TEIRESIAS_RELEASES = saved;
  }
});

test("trying a release candidate by hand does not hold a house to it: the list can be changed back", async () => {
  writeFeedFolder(feedDir, makeFeed("3.3.0-rc.1", "3.1.0"), key);
  const u = house();
  assert.equal((await u.look("daily")).release?.version, "3.3.0-rc.1");
  writeFeedFolder(feedDir, makeFeed("3.2.0", "3.1.0"), key);
  const v = await u.look("daily");
  assert.equal(v.lastLook?.outcome, "waiting");
  assert.equal(v.release?.version, "3.2.0");
});
