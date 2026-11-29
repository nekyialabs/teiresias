import assert from "node:assert/strict";
import test from "node:test";

import {
  AUDIT_LIMIT, CLEAN_WORDS, MAX_PASSWORD, auditCapNote, normalizeMessage, MIN_PASSWORD, auditSlice, auditWords, checkPasswordChange, connectorsWords, leftoverWords, mindTitle, normalizeAudit, normalizeHealth,
  normalizeHouseMinds, outcomeTone, reasonWords, registryNote, sourceWords, statusChip, whoWords,
} from "../dashboard/src/lib/views/system";
import { requestHeaders } from "../dashboard/src/lib/apiCore";
import * as req from "../dashboard/src/lib/views/requests";

const listAnswer = {
  minds: [
    { slug: "CORIN", name: "Corin", pronouns: "he/him", hue: null, source: "env", base: true, status: "active", created: null, connectors: { count: 0, lastUsedAt: null } },
    { slug: "WREN", name: "Wren", pronouns: "she/her", hue: "amber", source: "registry", base: false, status: "paused", created: "2026-10-20T10:00:00Z", connectors: { count: 2, lastUsedAt: "2026-10-26T15:30:00Z" } },
    { slug: "ORRIN", name: null, pronouns: null, hue: "sky", source: "registry", base: false, status: "unavailable", created: null, connectors: { count: 1 } },
    { name: "no slug" },
  ],
  hues: ["rose", "amber"],
  apps: ["claude-code", "other"],
  registry: "unreadable",
  leftovers: [{ slug: "JEM", startedAt: "2026-10-26T09:00:00Z" }, { startedAt: "no slug" }, "junk"],
};

test("system: the minds list is read, with an unreadable registry and the leftovers it holds", () => {
  const house = normalizeHouseMinds(listAnswer);
  assert.equal(house.minds.length, 3, "a mind with no slug is dropped");
  assert.equal(house.registry, "unreadable");
  assert.deepEqual(house.leftovers, [{ slug: "JEM", startedAt: "2026-10-26T09:00:00Z" }]);
  assert.deepEqual(house.apps, ["claude-code", "other"]);
  assert.equal(house.minds[2].connectors.lastUsedAt, null);
  assert.equal(mindTitle(house.minds[2]), "Orrin", "a mind with no name goes by its short name");
  // A server that sent nothing useful is a house with no minds, and the known apps to offer.
  for (const bad of [null, undefined, 3, "x", {}]) {
    const empty = normalizeHouseMinds(bad);
    assert.deepEqual(empty.minds, []);
    assert.deepEqual(empty.leftovers, []);
    assert.equal(empty.registry, "ok");
    assert.ok(empty.apps.includes("claude-code"));
  }
  assert.equal(normalizeHouseMinds({ registry: "fine" }).registry, "ok");
});

test("system: states, sources and connectors in plain words", () => {
  assert.deepEqual(statusChip("active"), { text: "active", tone: "blue" });
  assert.deepEqual(statusChip("paused"), { text: "paused", tone: "amber" });
  assert.equal(statusChip("deleting").text, "being deleted");
  assert.equal(statusChip("unavailable").tone, "red");
  const [corin, wren, orrin] = normalizeHouseMinds(listAnswer).minds;
  assert.equal(sourceWords(corin), "first mind, in the settings");
  assert.equal(sourceWords(wren), "added here");
  assert.equal(connectorsWords(corin), "keys in the settings");
  assert.equal(connectorsWords(wren), "2 connectors");
  assert.equal(connectorsWords(orrin), "1 connector");
  assert.equal(connectorsWords({ source: "registry", connectors: { count: 0, lastUsedAt: null } }), "none yet");
});

test("system: an unreadable registry is said plainly, and a readable one says nothing", () => {
  assert.match(registryNote("unreadable") ?? "", /last good copy/);
  assert.match(registryNote("unreadable") ?? "", /nothing can be changed/);
  assert.equal(registryNote("ok"), null);
});

test("system: a leftover says what it is, and what cleaning does is said before it is asked", () => {
  const words = leftoverWords({ slug: "JEM", startedAt: "2026-10-26T09:00:00Z" }, () => "6 hours ago");
  assert.match(words, /JEM/);
  assert.match(words, /did not finish/);
  assert.match(words, /started 6 hours ago/);
  assert.match(leftoverWords({ slug: "JEM", startedAt: null }, () => "x"), /start time unknown/);
  assert.match(CLEAN_WORDS, /exactly the database login and the database/);
  assert.match(CLEAN_WORDS, /Nothing else is touched/);
});

test("system: the audit log is read newest first and told in sentences", () => {
  const rows = normalizeAudit({
    entries: [
      { time: "2026-10-26T15:30:00Z", who: "house", action: "switch.set", slug: "WREN", connector: null, outcome: "ok", detail: { switch: "external_dreams", on: true, changed: true } },
      { time: "2026-10-26T15:20:00Z", who: "admin-key", action: "switch.set", slug: "WREN", outcome: "ok", detail: { switch: "links", on: false, changed: false } },
      { time: "2026-10-26T15:10:00Z", who: "house", action: "connector.create", slug: "WREN", connector: "c_1", outcome: "ok", detail: { app: "cursor" } },
      { time: "2026-10-26T15:00:00Z", who: "house", action: "mind.delete", slug: "WREN", outcome: "refused", reason: "not-confirmed" },
      { time: "2026-10-26T14:00:00Z", who: "house", action: "something.new", slug: null, outcome: "failed", reason: "odd-word", detail: { nested: { no: 1 } } },
      { who: "house" },
    ],
  });
  assert.equal(rows.length, 5, "an entry with no action is dropped");
  assert.equal(auditWords(rows[0]), "Set a switch: external dreams on");
  assert.equal(auditWords(rows[1]), "Set a switch: links off (it already was)");
  assert.equal(auditWords(rows[2]), "Made a connector for cursor");
  assert.equal(auditWords(rows[3]), "Deleted a mind");
  assert.equal(auditWords(rows[4]), "something.new", "an action we have no words for is shown as it is");
  assert.deepEqual(rows[4].detail, {}, "only plain facts are kept from the detail");
  assert.equal(reasonWords("not-confirmed"), "the name was not typed");
  assert.equal(reasonWords("odd-word"), "odd-word");
  assert.equal(reasonWords(null), null);
  assert.equal(whoWords("admin-key"), "the admin key");
  assert.equal(whoWords("house"), "someone signed in");
  assert.equal(outcomeTone("ok"), "green");
  assert.equal(outcomeTone("refused"), "amber");
  assert.equal(outcomeTone("failed"), "red");
  assert.equal(outcomeTone("started"), "plain");
  assert.deepEqual(normalizeAudit(null), []);
  assert.deepEqual(auditSlice(rows, 2).rows.length, 2);
  assert.equal(auditSlice(rows, 2).more, 3);
  assert.equal(auditSlice(rows, 99).more, 0);
});

test("system: health", () => {
  assert.deepEqual(normalizeHealth({ status: "ok", service: "teiresias" }), { ok: true, service: "teiresias" });
  assert.deepEqual(normalizeHealth({ status: "degraded" }), { ok: false, service: null });
  assert.deepEqual(normalizeHealth(null), { ok: false, service: null });
});

test("system: a new password must be 12 characters or more, different, and typed twice", () => {
  const twelve = "correct horse"; // 13
  const ok = checkPasswordChange("old password!", twelve, twelve, { next: true, again: true });
  assert.equal(ok.ok, true);
  assert.deepEqual([ok.old, ok.next, ok.again], [null, null, null]);

  const short = checkPasswordChange("old password!", "eleven char", "eleven char", { next: true, again: true });
  assert.equal(short.ok, false);
  assert.match(short.next ?? "", /at least 12 characters \(this is 11\)/);
  assert.equal(checkPasswordChange("a", "x".repeat(MIN_PASSWORD), "x".repeat(MIN_PASSWORD), { next: true, again: true }).ok, true, "twelve is enough");
  assert.equal(checkPasswordChange("a", "x".repeat(MAX_PASSWORD + 1), "x".repeat(MAX_PASSWORD + 1), { next: true, again: true }).ok, false);
  assert.match(checkPasswordChange("a", "x".repeat(MAX_PASSWORD + 1), "", { next: true, again: false }).next ?? "", /at most 512/);

  const same = checkPasswordChange("same password 1", "same password 1", "same password 1", { next: true, again: true });
  assert.equal(same.ok, false);
  assert.match(same.next ?? "", /same as the old/);

  const mismatch = checkPasswordChange("old password!", twelve, twelve + "!", { next: true, again: true });
  assert.equal(mismatch.ok, false);
  assert.match(mismatch.again ?? "", /not the same/);

  assert.equal(checkPasswordChange("", twelve, twelve, { next: true, again: true }).ok, false, "the old password is needed");
  assert.match(checkPasswordChange("", twelve, twelve, { next: true, again: true }).old ?? "", /current password/);
  // Nothing is shouted before anyone has typed.
  const quiet = checkPasswordChange("", "", "", { next: false, again: false });
  assert.deepEqual([quiet.old, quiet.next, quiet.again], [null, null, null]);
  assert.equal(quiet.ok, false);
  // Length is in characters, as the server counts it: twelve emoji are twelve characters.
  assert.equal(checkPasswordChange("a", "🌙".repeat(12), "🌙".repeat(12), { next: true, again: true }).ok, true);
});

// ── The calls ───────────────────────────────────────────────────────────

test("requests: the house's own changes carry X-Teiresias: 1 and go where the routes are", () => {
  const reads = [req.mindsList, req.auditRead(200), req.auditRead(99_999), req.auditRead(0), req.healthRead];
  assert.deepEqual(reads.map((r) => `${r.method} ${r.path}`), [
    "GET /api/admin/minds",
    "GET /api/admin/audit?limit=200",
    "GET /api/admin/audit?limit=1000",
    "GET /api/admin/audit?limit=1",
    "GET /health",
  ]);
  for (const r of reads) assert.equal(requestHeaders(r.method, false)["X-Teiresias"], undefined);

  const changes = [req.leftoverClean("jem"), req.passwordChange("old password!", "new password!!"), req.sessionsEnd];
  assert.deepEqual(changes.map((r) => `${r.method} ${r.path}`), [
    "POST /api/admin/minds/leftovers/JEM/clean",
    "POST /api/session/password",
    "POST /api/session/everywhere",
  ]);
  for (const r of changes) assert.equal(requestHeaders(r.method, r.body !== undefined)["X-Teiresias"], "1", r.path);
  assert.deepEqual(changes[1].body, { oldPassword: "old password!", newPassword: "new password!!" });
});

test("requests: no call is exempt from signing the page out; a wrong old password is told by the server as a 403, not a 401", () => {
  // Every call goes the same way: a 401 is a session that ended. The server keeps 401 for that on the password route and
  // answers a wrong old password 403 with its own sentence (tests/house-signin.test.ts), so no call needs an exemption.
  for (const r of [req.mindsList, req.sessionsEnd, req.leftoverClean("jem"), req.auditRead(10), req.passwordChange("a", "b")]) {
    assert.equal(Object.keys(r).includes("door"), false, r.path);
  }
});

test("system: a change's message is the server's sentence, and an empty answer is not a failure", () => {
  assert.equal(normalizeMessage({ ok: true, message: "Signed out everywhere." }), "Signed out everywhere.");
  assert.equal(normalizeMessage({ message: "  " }), null);
  assert.equal(normalizeMessage({ message: 3 }), null);
  assert.equal(normalizeMessage(undefined), null);
  assert.equal(normalizeMessage(null), null);
});

test("system: the audit list says when it is only the latest", () => {
  assert.equal(AUDIT_LIMIT, 200);
  assert.equal(auditCapNote(199), null);
  assert.match(auditCapNote(200) ?? "", /Showing the latest 200/);
  assert.match(auditCapNote(200) ?? "", /audit log file/);
});
