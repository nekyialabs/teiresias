// The first-run guide and Add a mind, as the dashboard holds them (slice S8): the step state and where a reload lands,
// the rules of each step's form, the calls each step makes (as plain data), and the words that must say what is true.
// Pure: no DOM, no React, no fetch. The pages are markup around these.
import assert from "node:assert/strict";
import test from "node:test";

import { decideGate } from "../dashboard/src/lib/gate";
import { HUE_DOT } from "../dashboard/src/lib/hues";
import {
  COST_LINE, SKIPPING_IS_FINE, WHAT_CLOUDFLARE_IS_FOR, checkCloudflareForm, normalizeCloudflareSave, normalizeCloudflareTest, restartWords,
} from "../dashboard/src/lib/setup/cloudflare";
import { CONNECT_APPS, POLL_EVERY_MS, POLL_FOR_MS, appGuide, appReach, connectLabel, isConnectApp, showsEnding, waitState } from "../dashboard/src/lib/setup/connect";
import { CONSENT, allOffNote, consentRows, lede } from "../dashboard/src/lib/setup/consent";
import { ADD_STEPS, addProgress, failureWords, hasLeftover, outcomeOf } from "../dashboard/src/lib/setup/create";
import { logRows, mayContinue, normalizeDatabaseChecks } from "../dashboard/src/lib/setup/database";
import {
  INIT_DEFAULT_NAME, INIT_DEFAULT_PRONOUNS, PRONOUN_CHOICES, browserTimezone, checkMindForm, detailsBody, firstFreeHue, firstMindForm, hueChoices, isTimezone, newMindForm,
} from "../dashboard/src/lib/setup/mind";
import { CODE_CHARS, MAX_PASSWORD, MIN_PASSWORD, checkPasswordForm, cleanCode, groupCode } from "../dashboard/src/lib/setup/password";
import { finishGuide } from "../dashboard/src/lib/setup/finish";
import { Latest } from "../dashboard/src/lib/setup/latest";
import { leaveState, mayLeavePage } from "../dashboard/src/lib/setup/leave";
import * as req from "../dashboard/src/lib/setup/requests";
import {
  JUST_STARTED, STEPS, barsFor, canGoBack, firstMindName, nextStep, normalizeSetupState, openingStep, previousStep, stepLine,
} from "../dashboard/src/lib/setup/state";
import {
  APP_NOTES, SEND_SAYS, chosenSendNote, counterLine, pronounWords, savingDetailsLine, savingReviewLine, savingSwitchLine, sendSays, skippedSendNote, stepFill, upperFirst, verb,
} from "../dashboard/src/lib/setup/words";
import type { SwitchRow } from "../dashboard/src/lib/views/settings";
import { CONNECTOR_APPS } from "../src/minds/names";
import { SWITCHES } from "../src/minds/switches";
import { MIN_PASSWORD_LENGTH, MAX_PASSWORD_LENGTH } from "../src/house/house";
import { DEFAULT_MIND_NAME, DEFAULT_PRONOUNS } from "../src/voice/cli";
import { CODE_LENGTH } from "../src/house/setup-code";

const status = { passwordSet: true, minds: 1, version: "3.1.0" };
const house = { kind: "house" } as const;

// ─── where a reload lands ───────────────────────────────────────────────────

test("seven steps, in order, each named as the design has them", () => {
  assert.deepEqual([...STEPS], ["welcome", "password", "database", "cloudflare", "mind", "consent", "connect"]);
  assert.equal(stepLine("welcome"), "Step 1 of 7 · welcome");
  assert.equal(stepLine("database"), "Step 3 of 7 · database");
  assert.equal(stepLine("cloudflare"), "Step 4 of 7 · Cloudflare (optional)");
  assert.equal(stepLine("mind"), "Step 5 of 7 · your first mind");
  assert.equal(stepLine("consent", "Wren"), "Step 6 of 7 · what Wren may send");
  assert.equal(stepLine("connect"), "Step 7 of 7 · connect your AI");
  assert.deepEqual(barsFor("password"), ["done", "now", "later", "later", "later", "later", "later"]);
  assert.deepEqual(barsFor("connect"), ["done", "done", "done", "done", "done", "done", "now"]);
  assert.equal(nextStep("connect"), null);
  assert.equal(previousStep("welcome"), null);
  assert.equal(nextStep("welcome"), "password");
});

test("a reload lands on the step the server says, and on the welcome before there is a password", () => {
  assert.equal(openingStep(false, null), "welcome");
  assert.equal(openingStep(false, "connect"), "welcome", "no password: nothing after it is reachable, whatever was said");
  assert.equal(openingStep(true, "database"), "database");
  assert.equal(openingStep(true, "cloudflare"), "cloudflare");
  assert.equal(openingStep(true, "mind"), "mind");
  assert.equal(openingStep(true, "consent"), "consent");
  assert.equal(openingStep(true, "connect"), "connect");
  assert.equal(openingStep(true, "done"), "connect", "an app is connected but the guide is not finished: the last page");
  assert.equal(openingStep(true, null), "database");
});

test("nothing goes back to the password once it is set; before it, back is back", () => {
  assert.equal(canGoBack("welcome", false), false);
  assert.equal(canGoBack("password", false), true);
  assert.equal(canGoBack("database", true), false);
  assert.equal(canGoBack("cloudflare", true), true);
  assert.equal(canGoBack("connect", true), true);
});

test("the server's answer is read tolerantly, and a field that is not there is the cautious one", () => {
  const empty = normalizeSetupState(undefined);
  assert.deepEqual([empty.guide, empty.open, empty.step, empty.finished], [false, false, "database", false]);
  assert.equal(empty.mind.landed, null, "an unknown is not 'has not landed'");
  const state = normalizeSetupState({
    version: "3.1.0", guide: true, open: true, step: "consent",
    cloudflare: { configured: true, skipped: false, canSave: true },
    mind: { slug: "CORIN", name: "Wren", pronouns: "she/her", timezone: "Europe/London", hue: "amber", with: "Ada", detailed: true, landed: false },
    consentReviewed: false, connector: { count: 1, lastUsedAt: "2026-11-01T10:00:00.000Z" }, finished: false,
  });
  assert.deepEqual([state.step, state.mind.name, state.mind.detailed, state.connector.count, state.cloudflare.configured], ["consent", "Wren", true, 1, true]);
  assert.equal(normalizeSetupState({ step: "nonsense" }).step, "database");
  assert.equal(JUST_STARTED.open, true);
  assert.equal(JUST_STARTED.step, "database");
});

test("the first mind is called by its name once it has its details, and 'your first mind' before", () => {
  assert.equal(firstMindName(null), "your first mind");
  assert.equal(firstMindName({ mind: { ...JUST_STARTED.mind, name: "Mind", detailed: false } }), "your first mind");
  assert.equal(firstMindName({ mind: { ...JUST_STARTED.mind, name: "Wren", detailed: true } }), "Wren");
});

// ─── the gate ───────────────────────────────────────────────────────────────

test("the gate: /setup is public before a password; after it, only a signed-in house whose guide is open may stay", () => {
  const decide = (input: Parameters<typeof decideGate>[0]) => decideGate(input);
  assert.deepEqual(decide({ status: { ...status, passwordSet: false }, session: null, pathname: "/setup" }), { action: "allow", shell: "public" });
  // The step just after the password: a house session, guide open.
  assert.deepEqual(decide({ status, session: house, pathname: "/setup", guideOpen: true }), { action: "allow", shell: "public" });
  // Finished, or never had one, or not known: the door is closed, as it was.
  assert.deepEqual(decide({ status, session: house, pathname: "/setup", guideOpen: false }), { action: "redirect", to: "/" });
  assert.deepEqual(decide({ status, session: house, pathname: "/setup" }), { action: "redirect", to: "/" });
  // Not the house: closed whatever the guide.
  assert.deepEqual(decide({ status, session: null, pathname: "/setup", guideOpen: true }), { action: "redirect", to: "/signin" });
  assert.deepEqual(decide({ status, session: { kind: "mind", mind: "wren" }, pathname: "/setup", guideOpen: true }), { action: "redirect", to: "/self" });
});

test("the gate: an unfinished guide takes Home to /setup and holds nothing else back; a mind and a stranger are never sent there", () => {
  const open = { status, guideOpen: true } as const;
  assert.deepEqual(decideGate({ ...open, session: house, pathname: "/" }), { action: "redirect", to: "/setup" });
  for (const address of ["/system", "/minds/new", "/minds/WREN/room", "/minds/WREN/settings", "/system/update"]) {
    assert.deepEqual(decideGate({ ...open, session: house, pathname: address }), { action: "allow", shell: "house" }, address);
  }
  assert.deepEqual(decideGate({ ...open, session: house, pathname: "/" , guideOpen: false }), { action: "allow", shell: "house" }, "finished: Home is Home");
  assert.deepEqual(decideGate({ status, session: house, pathname: "/" }), { action: "allow", shell: "house" }, "not known: nobody is held");
  assert.deepEqual(decideGate({ ...open, session: { kind: "mind", mind: "wren" }, pathname: "/" }), { action: "redirect", to: "/self" });
  assert.deepEqual(decideGate({ ...open, session: null, pathname: "/" }), { action: "redirect", to: "/signin" });
  // Signing in with a guide open goes on to where you were headed, then Home sends you to the guide: one hop, not a loop.
  assert.deepEqual(decideGate({ ...open, session: house, pathname: "/signin?next=%2Fsystem" }), { action: "redirect", to: "/system" });
});

// ─── step 2: the code and the password ──────────────────────────────────────

test("the code is typed the way the server reads it: case, spaces and dashes do not matter, and it is shown in groups of four", () => {
  assert.equal(cleanCode(" k7qm-2xva 9bdt "), "K7QM2XVA9BDT");
  assert.equal(groupCode("k7qm2xva9bdt"), "K7QM-2XVA-9BDT");
  assert.equal(groupCode("k7qm2x"), "K7QM-2X");
  assert.equal(groupCode("k7qm2xva9bdtEXTRA"), "K7QM-2XVA-9BDT", "no more than the code");
  assert.equal(groupCode(""), "");
  assert.equal(CODE_CHARS, CODE_LENGTH, "the page and the server agree how long a code is");
});

test("the password rules are the server's own", () => {
  assert.equal(MIN_PASSWORD, MIN_PASSWORD_LENGTH);
  assert.equal(MAX_PASSWORD, MAX_PASSWORD_LENGTH);
  const code = "K7QM-2XVA-9BDT";
  const good = "a few words you will remember";
  assert.equal(checkPasswordForm({ code, password: good, again: good }).ready, true);
  assert.equal(checkPasswordForm({ code, password: good, again: good }).good, true);
  assert.equal(checkPasswordForm({ code: "K7QM-2XVA", password: good, again: good }).ready, false, "a short code");
  assert.equal(checkPasswordForm({ code, password: "a".repeat(11), again: "a".repeat(11) }).ready, false);
  assert.match(checkPasswordForm({ code, password: "a".repeat(11), again: "" }).passwordProblem ?? "", /At least 12 characters\. This is 11\./);
  assert.equal(checkPasswordForm({ code, password: "a".repeat(12), again: "a".repeat(12) }).ready, true);
  assert.equal(checkPasswordForm({ code, password: "a".repeat(512), again: "a".repeat(512) }).ready, true);
  assert.equal(checkPasswordForm({ code, password: "a".repeat(513), again: "a".repeat(513) }).ready, false);
  assert.equal(checkPasswordForm({ code, password: good, again: `${good}!` }).ready, false);
  assert.equal(checkPasswordForm({ code, password: good, again: `${good}!` }).againProblem, "The two do not match.");
  // Nothing is a problem before the person has got to it.
  const untouched = checkPasswordForm({ code: "", password: "abc", again: "xyz" }, { password: false, again: false });
  assert.deepEqual([untouched.passwordProblem, untouched.againProblem], [null, null]);
  // A password counts characters as the server does (code points), not UTF-16 units.
  assert.equal(checkPasswordForm({ code, password: "😀".repeat(12), again: "😀".repeat(12) }).ready, true);
});

// ─── step 3: the database ───────────────────────────────────────────────────

test("the database log: a failure blocks, a warning does not, and an answer that does not say it is fine is not", () => {
  const ok = normalizeDatabaseChecks({
    checks: [
      { key: "postgres", label: "Is the database answering?", state: "done", detail: "Postgres 18.6 answered.", tookMs: 4 },
      { key: "migrations", label: "Is the memory laid out?", state: "warn", detail: "1 step is still to come.", tookMs: 12 },
    ],
    ok: true, dataFolder: "C:\\Teiresias", listening: "127.0.0.1:54400",
  });
  assert.equal(mayContinue(ok), true);
  assert.deepEqual(logRows(ok.checks).map((r) => r.state), ["done", "done"]);
  assert.equal(logRows(ok.checks)[0].text, "Postgres 18.6 answered.");
  assert.match(logRows(ok.checks)[1].text, /^Is the memory laid out\? 1 step is still to come\./);
  assert.equal(logRows(ok.checks)[0].took, "4 ms");
  const failed = normalizeDatabaseChecks({ checks: [{ key: "postgres", label: "Is the database answering?", state: "failed", detail: "Run `teiresias doctor`.", tookMs: 5000 }], ok: false });
  assert.equal(mayContinue(failed), false);
  assert.equal(logRows(failed.checks)[0].state, "failed");
  assert.match(logRows(failed.checks)[0].text, /teiresias doctor/);
  assert.equal(mayContinue(normalizeDatabaseChecks({ checks: ok.checks })), false, "no 'ok' in the answer");
  assert.equal(mayContinue(normalizeDatabaseChecks({ checks: [], ok: true })), false, "nothing was checked");
  assert.equal(mayContinue(null), false);
});

// ─── step 4: Cloudflare ─────────────────────────────────────────────────────

test("Cloudflare: the form is checked as the server checks it; the test and the save are one call each", () => {
  const account = "4f2a9c1e7b3d4f2a9c1e7b3d4f2a9e01";
  const token = "cf_token_0123456789_abcdefghij";
  assert.equal(checkCloudflareForm({ accountId: account, apiToken: token }).ready, true);
  assert.equal(checkCloudflareForm({ accountId: ` ${account} `, apiToken: ` ${token} ` }).ready, true, "pasted spaces are trimmed");
  assert.equal(checkCloudflareForm({ accountId: "4f2a9c1e", apiToken: token }).ready, false);
  assert.match(checkCloudflareForm({ accountId: "4f2a9c1e", apiToken: token }).accountProblem ?? "", /32 letters and digits/);
  assert.equal(checkCloudflareForm({ accountId: account, apiToken: "has a space in it 0123456789" }).ready, false);
  assert.deepEqual([checkCloudflareForm({ accountId: "", apiToken: "" }).accountProblem, checkCloudflareForm({ accountId: "", apiToken: "" }).tokenProblem], [null, null], "nothing typed is not an error");

  assert.deepEqual(req.cloudflareSave(` ${account} `, ` ${token} `), { method: "PUT", path: "/api/admin/setup/cloudflare", body: { accountId: account, apiToken: token } });
  assert.deepEqual(req.cloudflareTest({ accountId: account, apiToken: token }), { method: "POST", path: "/api/admin/setup/cloudflare/test", body: { accountId: account, apiToken: token } });
  assert.deepEqual(req.cloudflareTest(), { method: "POST", path: "/api/admin/setup/cloudflare/test", body: {} }, "nothing typed: the saved one is tested");

  assert.deepEqual(normalizeCloudflareTest({ ok: true, ms: 231, message: "It works." }), { ok: true, ms: 231, message: "It works." });
  assert.equal(normalizeCloudflareTest({}).ok, false);
  assert.deepEqual(normalizeCloudflareSave({ saved: true, restartNeeded: false, message: "Saved." }), { saved: true, restartNeeded: false, message: "Saved." });
  assert.equal(normalizeCloudflareSave({}).saved, false);
});

test("Cloudflare: what it is for, that skipping is fine, an honest placeholder for the cost, and a restart said plainly if one is needed", () => {
  assert.match(WHAT_CLOUDFLARE_IS_FOR, /search by meaning/i);
  assert.match(SKIPPING_IS_FINE, /skip this/i);
  assert.equal(
    COST_LINE,
    "Measured on a house of three minds in November 2026: under 2 US cents per mind per day, mostly the night's dreams and reflections; a small house usually stays inside Cloudflare's free 10,000 neurons a day.",
  );
  assert.doesNotMatch(COST_LINE, /^\[|PLACEHOLDER|measure on the house/i, "a measured sentence, not a placeholder");
  assert.equal(restartWords(false), null);
  assert.match(restartWords(true) ?? "", /Stop Teiresias and start it again/);
});

// ─── step 5 and Add a mind: who ─────────────────────────────────────────────

test("the first mind's form: what init was told is the starting point; what init filled in by default is left for the person", () => {
  // init with no options: the placeholder name and the default pronouns are nobody's choice, so they are not offered back; the zone it has is.
  const before = firstMindForm({ name: "Mind", pronouns: "they/them", timezone: "UTC", hue: null, with: null, detailed: false }, "Europe/London");
  assert.deepEqual([before.name, before.pronouns, before.timezone], ["", "", "UTC"]);
  assert.equal(checkMindForm(before).ready, false);
  // init --name Wren --timezone Europe/Paris: those are prefilled; the pronouns init defaulted are not.
  const named = firstMindForm({ name: "Wren", pronouns: "they", timezone: "Europe/Paris", hue: "sky", with: null, detailed: false }, "Europe/London");
  assert.deepEqual([named.name, named.pronouns, named.timezone, named.hue], ["Wren", "", "Europe/Paris", "sky"]);
  // Pronouns the settings carry that are not init's defaults are shown, and "something else" opens for an unusual one.
  const chosen = firstMindForm({ name: "Wren", pronouns: "she/her", timezone: "Europe/London", hue: null, with: "Ada", detailed: false });
  assert.deepEqual([chosen.pronouns, chosen.customPronouns, chosen.with], ["she/her", false, "Ada"]);
  assert.equal(firstMindForm({ name: "Wren", pronouns: "xe/xem", timezone: null, hue: null, with: null, detailed: false }).customPronouns, true);
  // The browser's zone only when the mind has none.
  assert.equal(firstMindForm({ name: null, pronouns: null, timezone: null, hue: null, with: null, detailed: false }, "Europe/London").timezone, "Europe/London");
  assert.equal(firstMindForm({ name: null, pronouns: null, timezone: "  ", hue: null, with: null, detailed: false }, "Europe/London").timezone, "Europe/London");
  // Once the guide has written the details they are the person's, even if they look like a default.
  assert.equal(firstMindForm({ name: "Mind", pronouns: "they/them", timezone: "UTC", hue: "moss", with: null, detailed: true }).name, "Mind");
  assert.equal(firstMindForm({ name: "Mind", pronouns: "they/them", timezone: "UTC", hue: "moss", with: null, detailed: true }).pronouns, "they/them");
  const after = firstMindForm({ name: "Wren", pronouns: "she/her", timezone: "Europe/London", hue: "moss", with: "Ada", detailed: true });
  assert.deepEqual([after.name, after.with, after.pronouns, after.customPronouns, after.hue], ["Wren", "Ada", "she/her", false, "moss"]);
  assert.equal(firstMindForm({ name: "Wren", pronouns: "xe/xem", timezone: "UTC", hue: "moss", with: null, detailed: true }).customPronouns, true);
  assert.equal(checkMindForm(after).ready, true);
});

test("a form is ready when it has a name, pronouns, a real zone and a colour; the server's limits are the page's", () => {
  const base = { ...newMindForm([], "Europe/London"), name: "Wren", pronouns: "she/her" };
  assert.equal(checkMindForm(base).ready, true);
  assert.equal(checkMindForm({ ...base, name: "  " }).ready, false);
  assert.equal(checkMindForm({ ...base, pronouns: "" }).ready, false);
  assert.match(checkMindForm({ ...base, timezone: "Mars/Olympus" }).timezoneProblem ?? "", /time zone/);
  assert.equal(checkMindForm({ ...base, name: "x".repeat(61) }).ready, false);
  assert.equal(checkMindForm({ ...base, name: "x".repeat(60) }).ready, true);
  assert.equal(checkMindForm({ ...base, name: "a\nb" }).ready, false);
  assert.equal(checkMindForm({ ...base, with: "y".repeat(201) }).ready, false);
  assert.equal(checkMindForm({ ...base, with: "" }).ready, true, "who they are with is optional");
  assert.equal(checkMindForm({ ...base, pronouns: "p".repeat(41) }).ready, false);
  assert.equal(isTimezone("Europe/London"), true);
  assert.equal(isTimezone("UTC"), true);
  assert.equal(isTimezone("../etc"), false);
  assert.equal(isTimezone("Mars/Olympus"), false);
  assert.equal(isTimezone(browserTimezone()), true, "this browser's zone is a zone the server accepts");
});

test("the body sent for a mind: trimmed, the blank 'with' left out, and the same body for the first mind and a new one", () => {
  const form = { ...newMindForm([], "Europe/London"), name: " Wren ", pronouns: "she/her", with: "  ", hue: "amber" as const };
  assert.deepEqual(detailsBody(form), { name: "Wren", pronouns: "she/her", timezone: "Europe/London", hue: "amber" });
  assert.deepEqual(detailsBody({ ...form, with: " Ada " }), { name: "Wren", pronouns: "she/her", timezone: "Europe/London", hue: "amber", with: "Ada" });
  assert.deepEqual(req.detailsSet("corin", detailsBody(form)), { method: "PUT", path: "/api/admin/minds/CORIN/details", body: detailsBody(form) });
  assert.deepEqual(req.mindCreate(detailsBody(form)), { method: "POST", path: "/api/admin/minds", body: detailsBody(form) });
});

test("colours: a new mind starts on one nobody has; the taken ones are marked, not forbidden", () => {
  assert.equal(firstFreeHue([]), "rose");
  assert.equal(firstFreeHue(["rose", "amber"]), "moss");
  assert.equal(firstFreeHue(["rose", "amber", "moss", "teal", "sky", "indigo", "violet", "clay"]), "rose", "all taken: any will do");
  const choices = hueChoices(["amber"]);
  assert.equal(choices.length, 8);
  assert.deepEqual(choices.filter((c) => c.taken).map((c) => c.hue), ["amber"]);
  assert.equal(choices.find((c) => c.hue === "amber")?.colour, HUE_DOT.amber);
  assert.deepEqual(PRONOUN_CHOICES, ["she/her", "he/him", "they/them"]);
});

// ─── step 6: what it may send ───────────────────────────────────────────────

test("the four switches of the consent step are the mind's own outward flows, every one off unless the server says otherwise", () => {
  const outward = SWITCHES.filter((s) => s.kind === "consent").map((s) => s.key).sort();
  assert.deepEqual(CONSENT.map((c) => c.key).sort(), outward, "the page offers exactly the flows the server calls consent switches");
  for (const def of SWITCHES.filter((s) => s.kind === "consent")) assert.equal(def.defaultOn, false, `${def.key} starts off in code`);
  const rows = consentRows(null);
  assert.deepEqual(rows.map((r) => [r.on, r.available]), [[false, false], [false, false], [false, false], [false, false]]);
  const switches: SwitchRow[] = [
    { key: "external_embedding", kind: "consent", editable: true, label: "Search by meaning", description: "", on: true, default: false, changedAt: null, needs: [] },
    { key: "external_dreams", kind: "consent", editable: true, label: "Dreams", description: "", on: false, default: false, changedAt: null, needs: [] },
  ];
  const read = consentRows(switches);
  assert.deepEqual(read.map((r) => [r.key, r.on, r.available]), [
    ["external_embedding", true, true], ["external_reflection", false, false], ["external_consolidation", false, false], ["external_dreams", false, true],
  ]);
});

test("the consent words name the mind, say each starts off, and promise nothing the code does not do", () => {
  assert.match(lede("Wren"), /Each starts off/);
  assert.match(lede("Wren"), /Wren is told what you chose the next time Wren lands/);
  assert.match(allOffNote("Wren"), /Nothing about Wren leaves this computer\./);
  for (const def of CONSENT) {
    assert.match(def.says("Wren"), /Wren/);
    // Reflection's "they" is the memories, not Wren.
    const says = def.says("Wren").replace("memories, they are sent", "memories sent");
    assert.equal(/\b(she|he|they|her|his|their)\b/i.test(says), false, `${def.name} guesses no pronouns`);
  }
});

// ─── step 7: connect ────────────────────────────────────────────────────────

test("the apps offered are connectors the server makes, with the ones that connect first and picked first", () => {
  for (const { app } of CONNECT_APPS) assert.ok((CONNECTOR_APPS as readonly string[]).includes(app), app);
  assert.deepEqual(CONNECT_APPS.map((a) => [a.label, a.reach]), [
    ["Claude Code", "here"], ["ChatGPT", "guide"], ["Another MCP app", "here"], ["Claude Desktop", "not-yet"], ["Claude.ai", "not-yet"],
  ]);
  assert.equal(appReach("codex"), "here", "an app the page does not list runs on the person's computer");
  assert.equal(isConnectApp("claude-code"), true);
  assert.equal(isConnectApp("fax"), false);
  assert.equal(connectLabel("chatgpt"), "ChatGPT");
  assert.equal(connectLabel("whatever"), "whatever");
  assert.ok(POLL_EVERY_MS >= 2000 && POLL_FOR_MS > POLL_EVERY_MS);
});

test("waiting for the first call: none, a connector no app has called with, or one an app has", () => {
  const row = (extra: object) => ({ id: "c_1", app: "claude-code", label: "Claude Code", hint: "abcd", createdAt: "2026-11-01T00:00:00.000Z", lastUsedAt: null, revokedAt: null, ...extra });
  assert.equal(waitState([]), "none");
  assert.equal(waitState([row({})]), "waiting");
  assert.equal(waitState([row({ lastUsedAt: "2026-11-01T10:00:00.000Z" })]), "connected");
  assert.equal(waitState([row({ revokedAt: "2026-11-01T01:00:00.000Z" })]), "none", "a revoked connector is not one to wait for");
  assert.equal(waitState([row({ lastUsedAt: "2026-11-01T10:00:00.000Z", revokedAt: "2026-11-01T11:00:00.000Z" }), row({ id: "c_2" })]), "waiting");
});

// ─── Add a mind ─────────────────────────────────────────────────────────────

test("Add a mind has the design's three steps; the job between the first and the second is part of the first", () => {
  assert.deepEqual(ADD_STEPS.map((s) => s.label), ["Who", "What they may send", "Connect their AI"]);
  assert.deepEqual(addProgress("who").map((s) => s.state), ["now", "later", "later"]);
  assert.deepEqual(addProgress("creating").map((s) => s.state), ["now", "later", "later"]);
  assert.deepEqual(addProgress("send").map((s) => s.state), ["done", "now", "later"]);
  assert.deepEqual(addProgress("connect").map((s) => s.state), ["done", "done", "now"]);
});

test("a failed creation says why in the server's words and offers a clean-up only when the server lists something left", () => {
  const job = (status: "running" | "done" | "failed", error: string | null = null) => ({ id: "j_1", kind: "create" as const, slug: "JUNIPER", status, steps: [{ key: "database", label: "Made the database", status: status === "failed" ? "failed" as const : "done" as const, durationMs: 4, detail: "no space left", rollback: false }], error });
  assert.equal(outcomeOf(null), "running");
  assert.equal(outcomeOf(job("running")), "running");
  assert.equal(outcomeOf(job("done")), "made");
  assert.equal(outcomeOf(job("failed", "x")), "failed");
  assert.equal(failureWords(job("failed", "The database could not be made."), "Juniper"), "Juniper was not made. The database could not be made.");
  assert.match(failureWords(job("failed"), "Juniper"), /no space left/, "the step's own detail when the job gave no sentence");
  assert.equal(hasLeftover([{ slug: "JUNIPER", startedAt: null }], "juniper"), true);
  assert.equal(hasLeftover([{ slug: "OTHER", startedAt: null }], "JUNIPER"), false);
  assert.equal(hasLeftover([], "JUNIPER"), false);
});

// ─── the calls ──────────────────────────────────────────────────────────────

test("what the guide's calls send: the password with its code, marks, details, and the reads", () => {
  assert.deepEqual(req.housePasswordSet("K7QM2XVA9BDT", "a few words you will remember"), { method: "POST", path: "/api/setup/password", body: { code: "K7QM2XVA9BDT", password: "a few words you will remember" } });
  assert.deepEqual(req.progressMark("cloudflare-skipped"), { method: "POST", path: "/api/admin/setup/progress", body: { mark: "cloudflare-skipped" } });
  assert.deepEqual(req.progressMark("consent-reviewed").body, { mark: "consent-reviewed" });
  assert.deepEqual(req.progressMark("finished").body, { mark: "finished" });
  assert.deepEqual(req.setupRead, { method: "GET", path: "/api/admin/setup" });
  assert.deepEqual(req.databaseRead, { method: "GET", path: "/api/admin/setup/database" });
});

// ─── the front desk's words (slice S8b) ───────────────────────────────────

test("pronoun words: the sentences follow what the mind goes by, and what is not known is spoken of as they", () => {
  const she = pronounWords("she/her");
  assert.deepEqual([she.they, she.their, she.them, she.They, she.Their], ["she", "her", "her", "She", "Her"]);
  assert.equal(verb(she, "land", "lands"), "lands");
  const he = pronounWords("He/Him");
  assert.deepEqual([he.they, he.their, he.them], ["he", "his", "him"]);
  const they = pronounWords("they/them");
  assert.deepEqual([they.they, they.their, they.them, they.They], ["they", "their", "them", "They"]);
  assert.equal(verb(they, "land", "lands"), "land");
  for (const unknown of ["", "xe/xem", "something else", null, undefined]) assert.equal(pronounWords(unknown).they, "they", String(unknown));
  assert.equal(pronounWords("it/its").their, "its");
  assert.equal(upperFirst("your first mind"), "Your first mind");
});

test("the counter says how long, then n of 7, as the steps stand", () => {
  assert.equal(counterLine("welcome"), "about five minutes");
  assert.deepEqual(STEPS.slice(1).map(counterLine), ["2 of 7", "3 of 7", "4 of 7", "5 of 7", "6 of 7", "7 of 7"]);
  // The fill line says the same in a width and in words.
  assert.deepEqual(stepFill(2, 7), { now: 3, total: 7, percent: 43, words: "3 of 7" });
  assert.deepEqual(stepFill(0, 3, "Who"), { now: 1, total: 3, percent: 33, words: "Who, 1 of 3" });
  assert.deepEqual(stepFill(9, 3), { now: 3, total: 3, percent: 100, words: "3 of 3" }, "past the end stays at the end");
  assert.equal(stepFill(-1, 0).now, 1, "nothing known never divides by nothing");
});

test("every switch has its sentence, and every app has its note", () => {
  for (const c of CONSENT) assert.ok(SEND_SAYS[c.key], `${c.key} has a sentence`);
  assert.match(sendSays("external_dreams", "Wren"), /^may dream\.$/);
  assert.match(sendSays("something_new", "Wren"), /^Wren may use this\.$/);
  for (const a of CONNECT_APPS) assert.ok(APP_NOTES[a.app], `${a.app} has a note`);
  // An app that cannot connect is said to, with what works today; one with a guide links it.
  for (const a of CONNECT_APPS.filter((x) => x.reach === "not-yet")) assert.match(APP_NOTES[a.app], /cannot connect to a mind yet.*Claude Code/, a.app);
  for (const a of CONNECT_APPS.filter((x) => x.reach === "guide")) assert.ok(appGuide(a.app), a.app);
});

test("the notes under the switches say what is true about Cloudflare, and nothing about it being kept there", () => {
  assert.match(skippedSendNote("Wren"), /skipped Cloudflare/);
  assert.match(skippedSendNote("Wren"), /CF_ACCOUNT_ID and CF_API_TOKEN/);
  assert.match(skippedSendNote("Wren"), /Wren still remembers/);
  assert.match(chosenSendNote("Wren", "her"), /stays on this computer/);
  assert.match(chosenSendNote("Wren", "her"), /at her next landing/);
  for (const line of [savingDetailsLine("Wren"), savingSwitchLine("Reflection"), savingReviewLine("Wren")]) assert.match(line, /…$/);
});

// ─── the risky paths (slice S8b review round) ─────────────────────────────

test("what the page treats as init's defaults is what init writes", () => {
  assert.equal(INIT_DEFAULT_NAME, DEFAULT_MIND_NAME);
  assert.ok(INIT_DEFAULT_PRONOUNS.includes(DEFAULT_PRONOUNS));
});

test("'Name is here.' is never shown while the secret is on the page, and only once an app has called", () => {
  for (const wait of ["none", "waiting", "connected"] as const) {
    assert.equal(showsEnding(wait, true, false), false, `${wait}, secret showing`);
    assert.equal(showsEnding(wait, true, true), false, `${wait}, secret showing, another app`);
  }
  assert.equal(showsEnding("connected", false, false), true);
  assert.equal(showsEnding("waiting", false, false), false, "a connector nobody has called is still waiting");
  assert.equal(showsEnding("none", false, false), false);
  assert.equal(showsEnding("connected", false, true), false, "'Connect another app' goes back to the connectors");
});

test("'Leave the rest for later' and going back are held while a secret is on the page, and offered only after the password", () => {
  for (const step of STEPS) {
    assert.equal(leaveState({ afterPassword: false, step, secretShowing: false }), "hidden", `${step} before a house is signed in`);
    assert.equal(leaveState({ afterPassword: false, step, secretShowing: true }), "hidden");
  }
  for (const step of ["welcome", "password"] as const) assert.equal(leaveState({ afterPassword: true, step, secretShowing: false }), "hidden", step);
  for (const step of ["database", "cloudflare", "mind", "consent", "connect"] as const) {
    assert.equal(leaveState({ afterPassword: true, step, secretShowing: false }), "offered", step);
    assert.equal(leaveState({ afterPassword: true, step, secretShowing: true }), "held", `${step} with the secret showing`);
  }
  assert.equal(mayLeavePage(true), false);
  assert.equal(mayLeavePage(false), true);
});

test("where a reload lands, from what the server says (the whole way from its answer to the step)", () => {
  const server = (over: Record<string, unknown>) => normalizeSetupState({ version: "3.1.0", guide: true, open: true, step: "database", cloudflare: {}, mind: { slug: "CORIN" }, ...over });
  const lands = (passwordSet: boolean, over: Record<string, unknown>) => openingStep(passwordSet, server(over).step);
  assert.equal(lands(false, { step: "connect" }), "welcome", "before the password there is only the welcome, whatever the server says");
  assert.equal(lands(true, { step: "database" }), "database");
  assert.equal(lands(true, { step: "cloudflare" }), "cloudflare");
  assert.equal(lands(true, { step: "mind" }), "mind");
  assert.equal(lands(true, { step: "consent" }), "consent");
  assert.equal(lands(true, { step: "connect" }), "connect");
  assert.equal(lands(true, { step: "done" }), "connect", "an app has called but the person has not said they are done: the last page, which says so");
  assert.equal(lands(true, { step: "something the server has not said before" }), "database", "an unknown step starts at the database, the first that is safe to repeat");
  assert.equal(lands(true, {}), "database");
});

test("the end of the guide: the guide's state and the address change together, so the gate never sees '/setup, over' first", async () => {
  const log: string[] = [];
  let batching = false;
  const deps = {
    finish: async () => {
      log.push("finish");
      return { open: false };
    },
    batch: (change: () => void) => {
      batching = true;
      log.push("batch");
      change();
      batching = false;
    },
    apply: (state: { open: boolean }) => log.push(batching ? `apply:inside:${state.open}` : `apply:outside:${state.open}`),
    navigate: (to: string) => log.push(batching ? `navigate:inside:${to}` : `navigate:outside:${to}`),
  };
  await finishGuide(deps, "/minds/CORIN/room");
  assert.deepEqual(log, ["finish", "batch", "apply:inside:false", "navigate:inside:/minds/CORIN/room"]);

  // A failure to tell the server changes nothing: neither the state nor the address.
  const failed: string[] = [];
  await assert.rejects(() => finishGuide({ ...deps, finish: async () => { throw new Error("no"); }, batch: () => failed.push("batch"), apply: () => failed.push("apply"), navigate: () => failed.push("navigate") }, "/"), /no/);
  assert.deepEqual(failed, []);

  // Why it is one move: with the guide over, the gate sends '/setup' home (the bounce), and lets the room through.
  const input = { status, session: house, guideOpen: false } as const;
  assert.deepEqual(decideGate({ ...input, pathname: "/setup" }), { action: "redirect", to: "/" });
  assert.deepEqual(decideGate({ ...input, pathname: "/minds/CORIN/room" }), { action: "allow", shell: "house" });
  assert.deepEqual(decideGate({ ...input, pathname: "/" }), { action: "allow", shell: "house" }, "and Home is Home from then on");
});

test("an older answer about the guide never replaces a newer one (the last word wins)", () => {
  const latest = new Latest();
  // The page asks where the guide has got to; before it answers, the guide is finished and that answer is taken by hand.
  const ask = latest.begin();
  latest.invalidate();
  assert.equal(latest.isCurrent(ask), false, "the ask that was already out is stale, so it cannot reopen the guide");
  // A later ask is current again.
  const later = latest.begin();
  assert.equal(latest.isCurrent(later), true);
  // Two asks in a row: only the newer counts.
  const newer = latest.begin();
  assert.equal(latest.isCurrent(later), false);
  assert.equal(latest.isCurrent(newer), true);
  // Taking an answer by hand twice, then asking: still current.
  latest.invalidate();
  latest.invalidate();
  assert.equal(latest.isCurrent(latest.begin()), true);
});
