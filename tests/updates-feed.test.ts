// The list of releases and what makes it believable: the signature (Ed25519, checked with Node's own crypto against
// keys built into the running version), what a list has to look like, and what it says to a house. Every key is a
// throwaway made here; nothing is fetched.
import assert from "node:assert/strict";
import test from "node:test";

import { FeedError, checkIssued, decide, parseFeed, verifyFeed, type FeedErrorCode } from "../src/updates/feed";
import { compareVersions, isPrerelease, kindOfStep, parseVersion } from "../src/updates/version";
import { ISSUED, feedBytes, makeFeed, makeFeedIssued, makeKey, makeRelease, signBytes } from "./helpers/updates-fixtures";

const throwsCode = (fn: () => unknown, code: FeedErrorCode): FeedError => {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof FeedError, `a FeedError, not ${String(error)}`);
    assert.equal(error.code, code, error.message);
    return error;
  }
  assert.fail(`expected a FeedError ${code}`);
};

const OPTIONS = { running: "3.1.0", platform: "linux-x64", source: false, allowPre: false, newestSeen: null };

// ─── Versions ───────────────────────────────────────────────────────────────────

test("versions: semver order, with pre-releases before the release they lead to", () => {
  const order = ["3.0.9", "3.1.0-rc.1", "3.1.0-rc.2", "3.1.0-rc.10", "3.1.0", "3.1.1", "3.2.0", "10.0.0"];
  for (let i = 0; i + 1 < order.length; i++) {
    assert.ok(compareVersions(order[i], order[i + 1]) < 0, `${order[i]} < ${order[i + 1]}`);
    assert.ok(compareVersions(order[i + 1], order[i]) > 0);
  }
  assert.equal(compareVersions("3.1.0", "3.1.0+build5"), 0, "a build part never counts");
  assert.equal(compareVersions("3.1.0-alpha", "3.1.0-alpha.1"), -1);
  assert.equal(compareVersions("3.1.0-1", "3.1.0-a"), -1, "numbers sort before words");
  assert.ok(isPrerelease("3.2.0-rc.1") && !isPrerelease("3.2.0"));
  for (const bad of ["3.1", "v3.1.0", "3.1.0.0", "03.1.0", "latest", "", "3.1.0-", "1.2.3-é", "3.1.0-rc.01", "3.1.0-01", "3.1.0-0.00"]) assert.equal(parseVersion(bad), null, bad);
  for (const good of ["3.1.0-rc.0", "3.1.0-rc.10", "3.1.0-0", "3.1.0-0a", "3.1.0-alpha.1.beta"]) assert.notEqual(parseVersion(good), null, good);
  assert.throws(() => compareVersions("3.1", "3.1.0"));
});

test("versions: how big a step is", () => {
  assert.equal(kindOfStep("3.1.0", "3.1.1"), "patch");
  assert.equal(kindOfStep("3.1.0", "3.2.0"), "minor");
  assert.equal(kindOfStep("3.1.5", "4.0.0"), "major");
  assert.equal(kindOfStep(null, "4.0.0"), "major");
  assert.equal(kindOfStep(null, "3.2.0"), "minor");
  assert.equal(kindOfStep(null, "3.2.4"), "patch");
});

// ─── The signature ──────────────────────────────────────────────────────────────

test("signature: a list signed by a trusted key is believed, and the key is named", () => {
  const key = makeKey("2026-a");
  const bytes = feedBytes(makeFeed("3.2.0"));
  assert.equal(verifyFeed(bytes, signBytes(bytes, key), [key.trusted]), "2026-a");
  // The signature file may or may not end in a newline, and may be wrapped in nothing else.
  assert.equal(verifyFeed(bytes, signBytes(bytes, key).trim(), [key.trusted]), "2026-a");
});

test("signature: one flipped byte in the list is refused", () => {
  const key = makeKey();
  const bytes = feedBytes(makeFeed("3.2.0"));
  const sig = signBytes(bytes, key);
  const flipped = Buffer.from(bytes);
  flipped[10] ^= 1;
  throwsCode(() => verifyFeed(flipped, sig, [key.trusted]), "bad-signature");
  // and the same list with one character of the version changed, as a person would try it
  const changed = Buffer.from(bytes.toString().replace("3.2.0", "9.9.9"));
  throwsCode(() => verifyFeed(changed, sig, [key.trusted]), "bad-signature");
});

test("signature: one flipped byte in the signature is refused, and so is a signature that isn't one", () => {
  const key = makeKey();
  const bytes = feedBytes(makeFeed("3.2.0"));
  const raw = Buffer.from(signBytes(bytes, key).trim(), "base64");
  raw[5] ^= 1;
  throwsCode(() => verifyFeed(bytes, raw.toString("base64"), [key.trusted]), "bad-signature");
  for (const junk of ["", "not base64 at all!", "AAAA", Buffer.alloc(63).toString("base64"), Buffer.alloc(65).toString("base64"), "<html>404</html>"]) {
    throwsCode(() => verifyFeed(bytes, junk, [key.trusted]), "bad-signature");
  }
});

test("signature: a list signed by a key this version does not trust is refused", () => {
  const trusted = makeKey("ours");
  const stranger = makeKey("stranger");
  const bytes = feedBytes(makeFeed("3.2.0"));
  const error = throwsCode(() => verifyFeed(bytes, signBytes(bytes, stranger), [trusted.trusted]), "bad-signature");
  assert.match(error.message, /not signed by a key this version trusts/);
  assert.match(error.message, /Nothing was changed/);
});

test("signature: during a hand-over either of two keys will do, and a key that was dropped will not", () => {
  const oldKey = makeKey("old");
  const newKey = makeKey("new");
  const bytes = feedBytes(makeFeed("3.2.0"));
  assert.equal(verifyFeed(bytes, signBytes(bytes, oldKey), [oldKey.trusted, newKey.trusted]), "old");
  assert.equal(verifyFeed(bytes, signBytes(bytes, newKey), [oldKey.trusted, newKey.trusted]), "new");
  throwsCode(() => verifyFeed(bytes, signBytes(bytes, oldKey), [newKey.trusted]), "bad-signature");
});

test("signature: a build with no key trusts nothing, and says so, however well signed the list is", () => {
  const key = makeKey();
  const bytes = feedBytes(makeFeed("3.2.0"));
  throwsCode(() => verifyFeed(bytes, signBytes(bytes, key), []), "no-keys");
  // A key written wrongly in the source is no key either (it never makes a list believable by accident).
  throwsCode(() => verifyFeed(bytes, signBytes(bytes, key), [{ id: "broken", publicKey: "AAAA" }, { id: "also", publicKey: "" }]), "no-keys");
});

// ─── The shape of a list ────────────────────────────────────────────────────────

test("a list: a good one is read, with every field", () => {
  const feed = parseFeed(feedBytes(makeFeed("3.2.0", "3.1.0")));
  assert.equal(feed.releases.length, 2);
  assert.equal(feed.releases[0].version, "3.2.0");
  assert.equal(feed.releases[0].migrations.summary, "a new index for search");
  assert.equal(Object.keys(feed.releases[0].archives).length, 5);
});

test("a list: malformed JSON, a list that isn't one, and a list missing what it needs are refused", () => {
  throwsCode(() => parseFeed(Buffer.from("{ not json")), "malformed");
  throwsCode(() => parseFeed(Buffer.from("")), "malformed");
  throwsCode(() => parseFeed(Buffer.from("[]")), "malformed");
  throwsCode(() => parseFeed(Buffer.from("null")), "malformed");
  throwsCode(() => parseFeed(Buffer.from(JSON.stringify({ releases: [] }))), "malformed");
  throwsCode(() => parseFeed(Buffer.from(JSON.stringify({ format: 0, releases: [makeRelease("3.2.0")] }))), "malformed");
  throwsCode(() => parseFeed(Buffer.from(JSON.stringify({ format: 1 }))), "malformed");
  const broken = (change: (r: Record<string, unknown>) => void): Buffer => {
    const r = JSON.parse(JSON.stringify(makeRelease("3.2.0"))) as Record<string, unknown>;
    change(r);
    return feedBytes({ format: 1, issued: ISSUED, releases: [r] });
  };
  for (const change of [
    (r: Record<string, unknown>) => (r.version = "three"),
    (r: Record<string, unknown>) => delete r.date,
    (r: Record<string, unknown>) => (r.kind = "huge"),
    (r: Record<string, unknown>) => (r.notes = "one long string"),
    (r: Record<string, unknown>) => (r.notesUrl = "http://plain.example/notes"),
    (r: Record<string, unknown>) => delete r.forForks,
    (r: Record<string, unknown>) => (r.migrations = { count: -1, summary: "" }),
    (r: Record<string, unknown>) => delete r.surface,
    (r: Record<string, unknown>) => ((r.archives as Record<string, Record<string, unknown>>)["linux-x64"].sha256 = "abc"),
    (r: Record<string, unknown>) => ((r.archives as Record<string, Record<string, unknown>>)["linux-x64"].url = "file:///etc/passwd"),
    (r: Record<string, unknown>) => ((r.archives as Record<string, Record<string, unknown>>)["linux-x64"].url = "../../elsewhere.tar.gz"),
    (r: Record<string, unknown>) => ((r.archives as Record<string, unknown>)["Not A Platform"] = {}),
  ]) {
    throwsCode(() => parseFeed(broken(change)), "malformed");
  }
  assert.throws(() => parseFeed(feedBytes({ format: 1, issued: ISSUED, releases: [makeRelease("3.2.0"), makeRelease("3.2.0")] })), /listed twice/);
});

test("a list: an empty one is refused, not taken for 'nothing new'", () => {
  const error = throwsCode(() => parseFeed(feedBytes({ format: 1, issued: ISSUED, releases: [] })), "empty");
  assert.match(error.message, /says nothing about what is newest/);
});

test("a list: a newer format is said to be newer, not broken", () => {
  const error = throwsCode(() => parseFeed(feedBytes({ format: 2, releases: [] })), "too-new");
  assert.match(error.message, /newer format/);
});

// ─── What a list says to a house ────────────────────────────────────────────────

test("deciding: a newer release waits, with the build for this computer", () => {
  const d = decide(makeFeed("3.2.0", "3.1.0"), OPTIONS);
  assert.equal(d.release?.version, "3.2.0");
  assert.equal(d.archive?.name, "teiresias-3.2.0-linux-x64.tar.gz");
  assert.equal(d.newestListed, "3.2.0");
});

test("deciding: the order of the list does not matter, the versions do", () => {
  assert.equal(decide(makeFeed("3.1.0", "3.3.0", "3.2.0"), OPTIONS).release?.version, "3.3.0");
});

test("deciding: the running version being the newest is up to date", () => {
  const d = decide(makeFeed("3.1.0", "3.0.0"), OPTIONS);
  assert.equal(d.release, null);
  assert.equal(d.archive, null);
});

test("deciding: a house newer than anything listed is 'ahead', quietly: not a failure, and not 'up to date'", () => {
  const d = decide(makeFeed("3.0.5", "3.0.0"), OPTIONS);
  assert.equal(d.ahead, true);
  assert.equal(d.release, null);
  // a candidate not yet listed, a checkout ahead of the newest release
  assert.equal(decide(makeFeed("3.1.0"), { ...OPTIONS, running: "3.2.0-rc.1", allowPre: true }).ahead, true);
  assert.equal(decide(makeFeed("3.1.0"), { ...OPTIONS, source: true, running: "3.2.0" }).ahead, true);
  assert.equal(decide(makeFeed("3.1.0"), OPTIONS).ahead, false, "the newest itself is not ahead");
  assert.equal(decide(makeFeed("3.2.0"), OPTIONS).ahead, false);
});

test("a list says when it was made, and a list that does not is malformed", () => {
  assert.equal(parseFeed(feedBytes(makeFeed("3.2.0"))).issued, ISSUED);
  throwsCode(() => parseFeed(feedBytes({ format: 1, releases: [makeRelease("3.2.0")] })), "malformed");
  throwsCode(() => parseFeed(feedBytes({ format: 1, issued: "yesterday", releases: [makeRelease("3.2.0")] })), "malformed");
  throwsCode(() => parseFeed(feedBytes({ format: 1, issued: 5, releases: [makeRelease("3.2.0")] })), "malformed");
});

test("issued: an old list put back is refused, a list from far ahead of the clock is refused, and one named by hand is held to neither floor", () => {
  const NOW = Date.parse("2026-11-02T09:00:00Z");
  const fed = (issued: string) => parseFeed(feedBytes(makeFeedIssued(issued, "3.2.0")));
  // the same time, or later: accepted, and the time to remember is returned
  assert.equal(checkIssued(fed("2026-11-01T00:00:00Z"), { nowMs: NOW, floor: "2026-11-01T00:00:00.000Z", byHand: false }), "2026-11-01T00:00:00.000Z");
  assert.equal(checkIssued(fed("2026-11-02T08:00:00Z"), { nowMs: NOW, floor: "2026-11-01T00:00:00.000Z", byHand: false }), "2026-11-02T08:00:00.000Z");
  assert.equal(checkIssued(fed("2026-11-01T00:00:00Z"), { nowMs: NOW, floor: null, byHand: false }), "2026-11-01T00:00:00.000Z");
  // earlier than one accepted: replayed
  const replay = throwsCode(() => checkIssued(fed("2026-10-30T00:00:00Z"), { nowMs: NOW, floor: "2026-11-01T00:00:00.000Z", byHand: false }), "replayed");
  assert.match(replay.message, /made on 2026-10-30, earlier than one already seen \(2026-11-01\)/);
  // by hand: the floor is not asked
  assert.equal(checkIssued(fed("2026-10-30T00:00:00Z"), { nowMs: NOW, floor: "2026-11-01T00:00:00.000Z", byHand: true }), "2026-10-30T00:00:00.000Z");
  // a day ahead of the clock is slack; more is refused, by hand or not
  assert.equal(checkIssued(fed("2026-11-03T08:00:00Z"), { nowMs: NOW, floor: null, byHand: false }), "2026-11-03T08:00:00.000Z");
  for (const byHand of [false, true]) {
    const future = throwsCode(() => checkIssued(fed("2026-11-04T00:00:00Z"), { nowMs: NOW, floor: null, byHand }), "from-the-future");
    assert.match(future.message, /2026-11-04.*later than this computer's clock allows/);
  }
});

test("deciding: a list older than one already seen is refused (an old copy put in its place)", () => {
  const error = throwsCode(() => decide(makeFeed("3.1.0"), { ...OPTIONS, newestSeen: "3.2.0" }), "older-than-seen");
  assert.match(error.message, /earlier look saw 3\.2\.0/);
  // The same version again, or a newer one, is fine.
  assert.equal(decide(makeFeed("3.2.0"), { ...OPTIONS, newestSeen: "3.2.0" }).release?.version, "3.2.0");
});

test("deciding: a pre-release is offered only to a house on one, or one that named its list by hand", () => {
  const feed = makeFeed("3.2.0-rc.1", "3.1.0");
  assert.equal(decide(feed, OPTIONS).release, null, "a stable house is not offered a release candidate");
  assert.equal(decide(feed, { ...OPTIONS, allowPre: true }).release?.version, "3.2.0-rc.1", "named by hand: offered");
  assert.equal(decide(feed, { ...OPTIONS, running: "3.1.0-rc.2", allowPre: true }).release?.version, "3.2.0-rc.1");
  // A list of nothing but release candidates says nothing to a stable house.
  assert.equal(decide(makeFeed("3.2.0-rc.1"), OPTIONS).release, null);
  // The release after its candidate is newer than it.
  assert.equal(decide(makeFeed("3.2.0", "3.2.0-rc.1"), { ...OPTIONS, running: "3.2.0-rc.1", allowPre: true }).release?.version, "3.2.0");
});

test("deciding: a list with no build for this computer says so; a source checkout needs none", () => {
  const feed = makeFeed("3.2.0");
  const error = throwsCode(() => decide(feed, { ...OPTIONS, platform: "freebsd-x64" }), "no-build");
  assert.match(error.message, /3\.2\.0 is out, but the list has no build of it for this computer \(freebsd-x64\)/);
  const d = decide(feed, { ...OPTIONS, platform: "freebsd-x64", source: true });
  assert.equal(d.release?.version, "3.2.0");
  assert.equal(d.archive, null);
});

test("deciding: only releases count as 'seen' (a list of candidates holds a house to nothing)", () => {
  assert.equal(decide(makeFeed("3.2.0-rc.1", "3.2.0-rc.0"), { ...OPTIONS, allowPre: true }).newestListed, null);
  assert.equal(decide(makeFeed("3.3.0-rc.1", "3.1.0"), { ...OPTIONS, allowPre: true, newestSeen: "3.1.0" }).newestListed, "3.1.0");
  assert.equal(decide(makeFeed("3.2.0-rc.1"), { ...OPTIONS, allowPre: true, newestSeen: "3.2.0" }).release?.version, "3.2.0-rc.1", "a candidate list says nothing about releases, so it is not an older list");
});
