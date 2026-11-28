import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { isChange, requestHeaders } from "../dashboard/src/lib/apiCore";
import {
  LOST_TOUCH_WORDS, MAKE_WHILE_SECRET, cueHookSnippet, cueIsOn, cueTallyWords, showsCueHook, showsCueTally, POLL_GIVE_UP, afterSwitchWords, appWords, carriesWords, changedWords, deleteMatches, deletePlan, dismissSecret, groupSwitches, hasControl, hintWords, hueShown, identityWords,
  envKeysWords, interruptedPlan, CUE_TALLY_HIDDEN, keepPolling, labelProblem, liveConnectors, noSecret, normalizeJob, normalizeMindDetail, normalizeSwitchChange, pausePlan, planSwitch, readOnlyWords, revealSecret,
  pollDelay, revokeWords, revokedCount, rotateWords, secretOf, snippetOf, stepsDone, needsWords, switchOf, unmetNeeds, type SecretState, type SwitchRow,
} from "../dashboard/src/lib/views/settings";
import { newGate, runOnce } from "../dashboard/src/lib/views/flight";
import * as req from "../dashboard/src/lib/views/requests";

const sw = (over: Partial<SwitchRow> & { key: string }): SwitchRow => ({
  kind: "feature", editable: true, label: over.key, description: "", on: false, default: false, changedAt: null, needs: [], ...over,
});

const detailAnswer = {
  mind: {
    slug: "WREN", name: "Wren", pronouns: "she/her", hue: "amber", source: "registry", base: false, status: "active", created: "2026-10-20T10:00:00Z",
    timezone: "Europe/London", with: "Ada",
    connectors: [
      { id: "c_1", app: "claude-desktop", label: "Claude Desktop", hint: "3f9a", createdAt: "2026-10-26T09:00:00Z", lastUsedAt: "2026-10-26T15:30:00Z", revokedAt: null },
      { id: "c_2", app: "chatgpt", label: "ChatGPT", hint: "a71c", createdAt: "2026-10-01T09:00:00Z", lastUsedAt: null, revokedAt: "2026-10-05T09:00:00Z" },
      { app: "other" },
    ],
    switches: [
      { key: "external_embedding", kind: "consent", editable: true, label: "Embeddings", description: "Sends the words of each memory written to Cloudflare Workers AI so search can work by meaning.", on: false, default: false, changedAt: null },
      { key: "links", kind: "feature", editable: true, label: "Links", description: "Lets the mind link memories.", on: true, default: false, changedAt: "2026-10-25T10:00:00Z" },
      { key: "pride_visible", kind: "visibility", editable: false, label: "Shown to the house", description: "Whether the admin overview may show the mind.", on: true, default: true, changedAt: null },
      { kind: "feature" },
    ],
  },
};

test("settings: the mind and its switches and connectors are read as the server gave them", () => {
  const d = normalizeMindDetail(detailAnswer, "WREN")!;
  assert.equal(d.name, "Wren");
  assert.equal(d.connectors.length, 2, "a connector with no id is dropped");
  assert.equal(d.switches!.length, 3, "a switch with no key is dropped");
  assert.equal(d.status, "active");
  assert.equal(normalizeMindDetail({}, "WREN"), null);
  assert.equal(normalizeMindDetail(null, "WREN"), null);
  assert.equal(normalizeMindDetail({ mind: { slug: "WREN", status: "melting" } }, "WREN")!.status, "active");
  // A mind whose database could not be reached has no switches, and says so in the server's words.
  const down = normalizeMindDetail({ mind: { slug: "WREN", switches: null, switchesError: "That mind's database could not be reached." } }, "WREN")!;
  assert.equal(down.switches, null);
  assert.equal(down.switchesError, "That mind's database could not be reached.");
  assert.equal(groupSwitches(d.switches!).consent.length, 1);
  assert.equal(groupSwitches(d.switches!).features.length, 1);
  assert.equal(groupSwitches(d.switches!).visibility.length, 1);
  assert.equal(liveConnectors(d.connectors).length, 1);
  assert.equal(revokedCount(d.connectors), 1);
  assert.equal(identityWords(d), "Wren · she/her");
  assert.equal(identityWords({ name: null, slug: "ORRIN", pronouns: null }), "Orrin");
  assert.equal(hueShown(d).chosen, true);
  assert.equal(hueShown({ hue: null, slug: "WREN" }).chosen, false);
  assert.equal(appWords("claude-code"), "Claude Code");
  assert.equal(appWords("brand-new-app"), "brand-new-app");
});

test("settings: a switch that needs another says so while the other is off, and nothing is enforced", () => {
  const links = sw({ key: "links", label: "Links", on: false });
  const names = sw({ key: "link_names", label: "Link by name", on: true, needs: ["links"] });
  assert.deepEqual(unmetNeeds(names, [links, names]), [{ key: "links", label: "Links" }]);
  assert.equal(needsWords(unmetNeeds(names, [links, names])), "Needs Links on to do anything");
  assert.deepEqual(unmetNeeds(names, [{ ...links, on: true }, names]), [], "met: nothing said");
  assert.deepEqual(unmetNeeds(names, [names]), [], "a need the list does not hold is not said");
  assert.equal(needsWords([]), "");
  assert.equal(needsWords([{ label: "A" }, { label: "B" }, { label: "C" }]), "Needs A, B and C on to do anything");
  assert.equal(planSwitch(names, true, "Wren").action, "go", "turning it on is still allowed");
  assert.deepEqual(switchOf({ key: "x", kind: "feature", editable: true, needs: ["links", 3, ""] })!.needs, ["links"]);
  assert.deepEqual(switchOf({ key: "x", kind: "feature", editable: true })!.needs, [], "a server that sends none: none");
});

test("settings: a switch the house may not set has no control and says why in plain words", () => {
  const visible = sw({ key: "pride_visible", kind: "visibility", editable: false, on: true });
  assert.equal(hasControl(visible), false);
  const plan = planSwitch(visible, false, "Wren");
  assert.equal(plan.action, "none");
  assert.match((plan as { why: string }).why, /Wren's own choice/);
  assert.match(readOnlyWords(visible, "Wren"), /no switch for it/);
  // A switch the server did not say was editable is read only: only a stated true gives a control.
  const unstated = normalizeMindDetail({ mind: { slug: "A", switches: [{ key: "links", kind: "feature", label: "Links", on: true }] } }, "A")!.switches![0];
  assert.equal(unstated.editable, false);
  assert.equal(hasControl(unstated), false);
});

test("settings: turning an outward flow ON is confirmed, and says what leaves and where; nothing else is", () => {
  const embedding = sw({ key: "external_embedding", kind: "consent", label: "Embeddings", description: "Sends the words of each memory written to Cloudflare Workers AI so search can work by meaning." });
  const on = planSwitch(embedding, true, "Wren");
  assert.equal(on.action, "confirm");
  const confirm = on as { title: string; body: string; confirmLabel: string };
  assert.equal(confirm.title, "Turn on Embeddings?");
  assert.match(confirm.body, /off this computer/, "that it leaves the machine");
  assert.match(confirm.body, /Wren/);
  assert.match(confirm.body, /Cloudflare Workers AI/, "where it goes");
  assert.match(confirm.body, /words of each memory/, "what goes");
  assert.equal(confirm.confirmLabel, "Turn on Embeddings");
  // With no sentence from the server, the confirmation still says that words leave the machine.
  assert.match((planSwitch(sw({ key: "external_dreams", kind: "consent", label: "Dreams" }), true, "Wren") as { body: string }).body, /outside service/);

  // Turning it off, or any feature either way, goes straight through.
  assert.equal(planSwitch({ ...embedding, on: true }, false, "Wren").action, "go");
  assert.equal(planSwitch(sw({ key: "links", on: false }), true, "Wren").action, "go");
  assert.equal(planSwitch(sw({ key: "links", on: true }), false, "Wren").action, "go");
  // Each of the four outward flows is confirmed.
  for (const key of ["external_embedding", "external_reflection", "external_consolidation", "external_dreams"]) {
    assert.equal(planSwitch(sw({ key, kind: "consent" }), true, "Wren").action, "confirm", key);
  }
});

test("settings: after a change, the mind will be told at its next landing", () => {
  assert.equal(afterSwitchWords({ label: "Links", on: true }, true, "Wren"), "Links is now on. Wren will be told at the next landing.");
  assert.equal(afterSwitchWords({ label: "Links", on: false }, true, "Wren"), "Links is now off. Wren will be told at the next landing.");
  assert.equal(afterSwitchWords({ label: "Links", on: true }, false, "Wren"), "Links was already on. Nothing changed, and Wren is told nothing.");
  assert.deepEqual(normalizeSwitchChange({ switch: { key: "links", on: true, editable: true, kind: "feature" }, changed: true }).changed, true);
  assert.equal(normalizeSwitchChange({}).switch, null);
  const ago = (iso: string | null): string => (iso ? "2 days ago" : "never");
  assert.equal(changedWords({ changedAt: "x", on: true }, ago), "On · last set 2 days ago");
  assert.equal(changedWords({ changedAt: null, on: false }, ago), "Off (the default)");
});

test("settings: a connector's secret is shown once and then gone", () => {
  const made = {
    connector: { id: "c_1", app: "claude-code", label: "claude-code", hint: "wxyz", createdAt: "2026-10-26T09:00:00Z", lastUsedAt: null, revokedAt: null },
    secret: "S3CR3T-value-0123456789",
    connection: { url: "http://localhost:8797/mcp", carries: "header", snippet: "claude mcp add mind-wren http://localhost:8797/mcp S3CR3T-value-0123456789", snippetKind: "command", where: "Run this in a terminal." },
    note: "This is the only time the secret is shown.",
  };
  assert.deepEqual(noSecret, { phase: "none" });
  assert.equal(secretOf(noSecret), null);

  const shown = revealSecret(made, "created")!;
  assert.equal(shown.phase, "shown");
  assert.equal(secretOf(shown), "S3CR3T-value-0123456789");
  assert.match(snippetOf(shown) ?? "", /claude mcp add/);
  assert.match(carriesWords((shown as Extract<SecretState, { phase: "shown" }>).connection), /header/);

  // Once the person has it, the state holds no secret at all: not in the secret, not in the snippet, nowhere.
  const gone = dismissSecret(shown);
  assert.equal(gone.phase, "gone");
  assert.equal(secretOf(gone), null);
  assert.equal(snippetOf(gone), null);
  assert.ok(!JSON.stringify(gone).includes("S3CR3T"));
  assert.deepEqual(gone, { phase: "gone", how: "created", connectorId: "c_1" });
  // Nothing in the page's hands can bring it back: dismissing again does nothing, and "none" stays none.
  assert.deepEqual(dismissSecret(gone), gone);
  assert.deepEqual(dismissSecret(noSecret), noSecret);

  // A rotation shows a new secret in place of whatever was on show; the old one is not kept alongside.
  const rotated = revealSecret({ ...made, secret: "N3W-secret-9876543210", connection: { ...made.connection, snippet: "claude mcp add mind-wren http://localhost:8797/mcp N3W-secret-9876543210" }, note: "The old one has stopped working." }, "rotated")!;
  assert.equal(secretOf(rotated), "N3W-secret-9876543210");
  assert.ok(!JSON.stringify(rotated).includes("S3CR3T"));
  assert.equal((rotated as { how: string }).how, "rotated");

  // An answer with no secret in it shows no card.
  assert.equal(revealSecret({ connector: made.connector }, "created"), null);
  assert.equal(revealSecret({ connector: made.connector, secret: "" }, "created"), null);
  assert.equal(revealSecret({ secret: "abc" }, "created"), null);
  assert.equal(revealSecret(null, "rotated"), null);
  // A connection the server did not describe leaves the secret alone to be shown.
  assert.equal(secretOf(revealSecret({ connector: made.connector, secret: "abc" }, "created")!), "abc");
  assert.equal(snippetOf(revealSecret({ connector: made.connector, secret: "abc" }, "created")!), null);

  assert.equal(hintWords("3f9a"), "••••3f9a");
  assert.equal(hintWords(null), "••••");
  assert.equal(carriesWords(null), "");
  assert.match(carriesWords({ url: "", carries: "address", snippet: "", snippetKind: "steps", where: "" }), /address/);
});

test("settings: a label is held to the server's length", () => {
  assert.equal(labelProblem(""), null);
  assert.equal(labelProblem("x".repeat(60)), null);
  assert.match(labelProblem("x".repeat(61)) ?? "", /at most 60/);
  assert.equal(labelProblem("  " + "x".repeat(60) + "  "), null, "spaces at the ends do not count");
});

test("settings: deleting needs the short name typed, and what can be deleted or paused is plain", () => {
  assert.equal(deleteMatches("WREN", "WREN"), true);
  assert.equal(deleteMatches("wren", "WREN"), true, "case does not matter");
  assert.equal(deleteMatches("  Wren ", "WREN"), true);
  assert.equal(deleteMatches("", "WREN"), false);
  assert.equal(deleteMatches("WRE", "WREN"), false);
  assert.equal(deleteMatches("WRENN", "WREN"), false);
  assert.equal(deleteMatches("Wren Smith", "WREN"), false);
  assert.equal(deleteMatches("   ", "   "), false, "nothing typed never matches");

  assert.deepEqual(deletePlan({ base: false, source: "registry", status: "active" }), { can: true, why: null });
  assert.equal(deletePlan({ base: true, source: "env", status: "active" }).can, false);
  assert.equal(deletePlan({ base: false, source: "env", status: "active" }).can, false);
  assert.match(deletePlan({ base: false, source: "env", status: "active" }).why ?? "", /settings/);
  assert.equal(deletePlan({ base: false, source: "registry", status: "deleting" }).can, false);

  assert.equal(pausePlan({ base: false, status: "active" }).can, "pause");
  assert.equal(pausePlan({ base: false, status: "paused" }).can, "resume");
  assert.equal(pausePlan({ base: false, status: "unavailable" }).can, "pause");
  assert.equal(pausePlan({ base: true, status: "active" }).can, null);
  assert.equal(pausePlan({ base: false, status: "deleting" }).can, null);
});

test("settings: a delete job's steps are read, and polling stops when it is over", () => {
  const job = normalizeJob({
    slug: "WREN",
    job: {
      id: "j_1", kind: "delete", slug: "WREN", status: "running", startedAt: "2026-10-26T10:00:00Z", finishedAt: null, error: null,
      steps: [
        { key: "lock", label: "Refusing its connectors from now on", status: "done", durationMs: 4, detail: null, rollback: false },
        { key: "backup", label: "Writing a backup", status: "running", durationMs: null, detail: null, rollback: false },
        { key: "dropDatabase", label: "Dropping the database", status: "waiting", durationMs: null, detail: null, rollback: false },
        { key: "images", label: "Putting away its images", status: "skipped", durationMs: 0, detail: "Skipped, as you asked.", rollback: false },
        { key: "x", label: "Strange", status: "levitating" },
        { key: "nolabel" },
      ],
    },
  })!;
  assert.equal(job.id, "j_1");
  assert.equal(job.steps.length, 5, "a step with no label is dropped");
  assert.equal(job.steps[4].status, "waiting", "a status we do not know reads as waiting");
  assert.deepEqual(stepsDone(job), { done: 2, total: 5 });
  assert.equal(keepPolling(job), true);
  assert.equal(keepPolling({ ...job, status: "done" }), false);
  assert.equal(keepPolling({ ...job, status: "failed" }), false);
  assert.equal(keepPolling(null), true);
  assert.equal(normalizeJob({}), null);
  assert.equal(normalizeJob({ job: { kind: "delete" } }), null);
});

// ── The calls: what is sent, to where ───────────────────────────────────

test("requests: every change carries X-Teiresias: 1 and goes where the server's routes are", () => {
  const changes = [
    req.switchSet("wren", "external_dreams", true),
    req.connectorMake("wren", "claude-code", "  my terminal "),
    req.connectorMake("wren", "chatgpt", "   "),
    req.connectorRotate("wren", "c_1"),
    req.connectorRevoke("wren", "c_1"),
    req.mindPause("wren"),
    req.mindResume("wren"),
    req.mindDelete("wren"),
  ];
  assert.deepEqual(changes.map((r) => `${r.method} ${r.path}`), [
    "PUT /api/admin/minds/WREN/switches/external_dreams",
    "POST /api/admin/minds/WREN/connectors",
    "POST /api/admin/minds/WREN/connectors",
    "POST /api/admin/minds/WREN/connectors/c_1/rotate",
    "DELETE /api/admin/minds/WREN/connectors/c_1",
    "POST /api/admin/minds/WREN/pause",
    "POST /api/admin/minds/WREN/resume",
    "DELETE /api/admin/minds/WREN",
  ]);
  for (const r of changes) {
    assert.equal(isChange(r.method), true, r.path);
    assert.equal(requestHeaders(r.method, r.body !== undefined)["X-Teiresias"], "1", r.path);
  }
  assert.deepEqual(changes[0].body, { on: true });
  assert.deepEqual(changes[1].body, { app: "claude-code", label: "my terminal" });
  assert.deepEqual(changes[2].body, { app: "chatgpt" }, "a blank label is not sent");
  assert.equal(isChange(req.mindRead("wren").method), false);
  assert.equal(requestHeaders("GET", false)["X-Teiresias"], undefined);
});

test("requests: deleting sends the short name, exactly; nothing else about the mind goes in a path unencoded", () => {
  assert.deepEqual(req.mindDelete("wren").body, { confirm: "WREN" });
  assert.equal(req.mindDelete("Wren").path, "/api/admin/minds/WREN");
  assert.equal(req.jobRead("j_1").path, "/api/admin/minds/jobs/j_1");
  assert.equal(req.switchSet("wren", "a/b?c", false).path, "/api/admin/minds/WREN/switches/a%2Fb%3Fc");
  assert.equal(req.connectorRevoke("wren", "../x").path, "/api/admin/minds/WREN/connectors/..%2Fx");
  assert.equal(req.slugPath("wr/en"), "WR%2FEN");
});

// ── Fail closed, the words that must be said, the single-flight gate ────

test("settings: a switch of a kind this page does not know is confirmed like an outward flow", () => {
  const unknownKind = normalizeMindDetail({ mind: { slug: "A", switches: [{ key: "new_thing", kind: "teleport", editable: true, label: "New thing", description: "", on: false }] } }, "A")!.switches![0];
  assert.equal(unknownKind.kind, "consent", "an unknown kind is read as the cautious one");
  assert.equal(planSwitch(unknownKind, true, "Wren").action, "confirm");
  assert.equal(planSwitch(unknownKind, false, "Wren").action, "go", "turning it off still goes straight through");
  // A key named like an outward flow is one, whatever kind the server wrote beside it.
  const named = normalizeMindDetail({ mind: { slug: "A", switches: [{ key: "external_future_flow", kind: "feature", editable: true, label: "Future", on: false }] } }, "A")!.switches![0];
  assert.equal(named.kind, "consent");
  assert.equal(planSwitch(named, true, "Wren").action, "confirm");
  // A kind that is missing is no kind we know.
  assert.equal(normalizeMindDetail({ mind: { slug: "A", switches: [{ key: "x", editable: true }] } }, "A")!.switches![0].kind, "consent");
  // The known features and the visibility are as before.
  assert.equal(normalizeMindDetail({ mind: { slug: "A", switches: [{ key: "links", kind: "feature", editable: true }] } }, "A")!.switches![0].kind, "feature");
  assert.equal(normalizeMindDetail({ mind: { slug: "A", switches: [{ key: "pride_visible", kind: "visibility", editable: false }] } }, "A")!.switches![0].kind, "visibility");
  // With no sentence from the server, the confirmation says the words may leave the machine.
  const body = (planSwitch(unknownKind, true, "Wren") as { body: string }).body;
  assert.match(body, /may send words from Wren's memories off this computer to an outside service/);
});

test("settings: rotating and revoking say what else ends, and that the old secret stops at once", () => {
  const rotate = rotateWords("Wren", false);
  assert.match(rotate, /old one stops working at once/);
  assert.match(rotate, /Wren's own browser sign-ins/);
  assert.ok(!/will be gone/.test(rotate), "nothing is said about an unsaved secret when there is none");
  assert.match(rotateWords("Wren", true), /The secret shown now will be gone/);
  const revoke = revokeWords("Claude Code", "Wren");
  assert.match(revoke, /stops working at once and cannot be brought back/);
  assert.match(revoke, /Wren's own browser sign-ins/);
  assert.match(MAKE_WHILE_SECRET, /secret shown now will be gone/);
  assert.match(envKeysWords("Silas"), /environment file/);
  assert.match(envKeysWords("Silas"), /changed there, not here/);
});

test("settings: a poll that cannot reach the server backs off, and gives up with a plain sentence", () => {
  assert.deepEqual([0, 1, 2, 3, 4, 20].map(pollDelay), [1000, 2000, 5000, 10_000, 10_000, 10_000]);
  assert.equal(pollDelay(-3), 1000);
  assert.equal(pollDelay(Number.NaN), 1000);
  // About a minute of trying: the waits before the give-up add up to more than 60 seconds and less than two minutes.
  let total = 0;
  for (let failures = 0; failures < POLL_GIVE_UP; failures += 1) total += pollDelay(failures);
  assert.ok(total >= 60_000 && total <= 120_000, `${total} ms`);
  assert.match(LOST_TOUCH_WORDS, /lost touch with the server/);
  assert.match(LOST_TOUCH_WORDS, /delete itself carries on/);
});

test("flight: one change at a time, and an empty answer is a success", async () => {
  const gate = newGate();
  let started = 0;
  let release!: () => void;
  const slow = (): Promise<string> => new Promise((resolve) => { started += 1; release = () => resolve("done"); });
  const first = runOnce(gate, slow);
  const second = await runOnce(gate, async () => { started += 100; return "never"; });
  assert.deepEqual(second, { ok: false }, "a second change while one is in flight is not sent");
  assert.equal(started, 1);
  release();
  assert.deepEqual(await first, { ok: true, value: "done" });
  assert.equal(gate.held, false, "the gate opens again when the change ends");

  // An empty body (the server answered with nothing) is a success with no value.
  assert.deepEqual(await runOnce(gate, async () => undefined), { ok: true, value: undefined });

  // A failure is told to the page, and does not leave the gate shut.
  const seen: unknown[] = [];
  const boom = new Error("the server's sentence");
  assert.deepEqual(await runOnce(gate, async () => { throw boom; }, { onError: (e) => seen.push(e) }), { ok: false });
  assert.deepEqual(seen, [boom]);
  assert.equal(gate.held, false);
  assert.deepEqual(await runOnce(gate, async () => 7), { ok: true, value: 7 });

  // The hooks run in order around the change.
  const log: string[] = [];
  await runOnce(gate, async () => { log.push("work"); }, { onStart: () => log.push("start"), onEnd: () => log.push("end") });
  assert.deepEqual(log, ["start", "work", "end"]);
});

test("every confirmation is drawn in the shared Confirm, which moves focus in and closes on Escape", () => {
  const read = (file: string): string => readFileSync(path.join("dashboard", "src", file), "utf8");
  for (const file of ["pages/settings/Switches.tsx", "pages/settings/Connectors.tsx", "pages/settings/Careful.tsx", "pages/system/SigningIn.tsx", "pages/system/Leftovers.tsx"]) {
    const code = read(file);
    assert.match(code, /<Confirm\b/, `${file} asks in a Confirm`);
    assert.ok(!/className="confirm"/.test(code.replace(/<form className="confirm"[^>]*aria-label="Make a connector"/, "")), `${file} does not draw a confirmation by hand`);
  }
  const confirm = read("kit/Confirm.tsx");
  assert.match(confirm, /\.focus\(\)/, "focus moves into the question");
  assert.match(confirm, /"Escape"/, "Escape closes it");
  assert.match(confirm, /opener/, "focus goes back to what opened it");
  assert.match(confirm, /aria-label/, "the question is named");
  assert.match(read("kit/index.ts"), /Confirm/);
});

test("the cue hook's set-up shows only with Cue on and a Claude Code connector, and never holds a secret", () => {
  const connector = (app: string, over: object = {}) => ({ id: `c_${app}`, app, label: app, hint: "1234", createdAt: null, lastUsedAt: null, revokedAt: null, ...over });
  const on = [sw({ key: "cue", on: true })];
  const off = [sw({ key: "cue", on: false })];
  assert.equal(cueIsOn(on), true);
  assert.equal(cueIsOn(off), false);
  assert.equal(cueIsOn(null), false);
  assert.equal(cueIsOn([sw({ key: "links", on: true })]), false, "only the cue switch counts");
  assert.equal(showsCueHook(on, [connector("claude-code")]), true);
  assert.equal(showsCueHook(off, [connector("claude-code")]), false, "switch off: nothing shown");
  assert.equal(showsCueHook(on, [connector("chatgpt")]), false, "no Claude Code connector: nothing to hook");
  assert.equal(showsCueHook(on, [connector("claude-code", { revokedAt: "2026-10-05T09:00:00Z" })]), false, "a revoked one is not a way in");

  const { json, steps } = cueHookSnippet("http://localhost:8787");
  const parsed = JSON.parse(json) as { hooks: Record<string, Array<{ matcher?: string; hooks: Array<{ type: string; command: string; timeout: number }> }>> };
  const cue = parsed.hooks.UserPromptSubmit[0].hooks[0];
  assert.equal(cue.type, "command");
  assert.match(cue.command, /^node ".*hooks\/cue\.mjs" http:\/\/localhost:8787 --secret-file "<your secret file>"$/);
  assert.equal(cue.timeout, 2);
  assert.equal(parsed.hooks.SessionStart[0].matcher, "compact");
  assert.match(parsed.hooks.SessionStart[0].hooks[0].command, /--compact$/);
  assert.ok(!/--secret(?!-file)\b/.test(json), "the secret is not an argument");
  assert.equal(steps.length, 3);
  assert.match(steps[0], /not a command/);
});

test("the cue's daily tally: read tolerantly, summed over the 30 days in one line, shown while the switch is on or days are kept", () => {
  const read = normalizeMindDetail({ mind: { slug: "A", cueDays: [
    { day: "2026-11-07", asked: 10, cued: 3, silent: { tooShort: 4, nothingPassed: 3, timeout: 0, error: 0 } },
    { day: "2026-11-08", asked: 32, cued: 8, silent: { tooShort: 16, nothingPassed: 8, timeout: 0, error: 0 } },
    { asked: 99 },
  ] } }, "A")!;
  assert.equal(read.cueDays!.length, 2, "a row with no day is left out");
  assert.equal(cueTallyWords(read.cueDays!), "Last 30 days: asked 42, gave lines 11, silent 31 (too short 20, nothing fit 11).");
  assert.equal(cueTallyWords([]), "Not asked yet in the last 30 days.");
  assert.equal(normalizeMindDetail({ mind: { slug: "A" } }, "A")!.cueDays, null, "an answer without the field is unread, not zero");
  assert.equal(normalizeMindDetail({ mind: { slug: "A", cueDays: "x" } }, "A")!.cueDays, null);
  assert.equal(cueTallyWords([{ day: "d", asked: 4, cued: 1, tooShort: 0, nothingPassed: 0, timeout: 2, error: 1 }]), "Last 30 days: asked 4, gave lines 1, silent 3 (timed out 2, failed 1).");

  const on = [sw({ key: "cue", on: true })];
  const off = [sw({ key: "cue", on: false })];
  assert.ok(showsCueTally(on, []));
  assert.ok(!showsCueTally(off, []));
  assert.ok(!showsCueTally(null, null));
  assert.ok(showsCueTally(off, read.cueDays), "days kept from when it was on are still shown");
});

test("Laya is not part of the page: an older server's answer that still carries a Laya tally is read without it", () => {
  const read = normalizeMindDetail({ mind: { slug: "A", layaDays: [{ day: "2026-11-08", purpose: "scribe", calls: 5 }] } }, "A")!;
  assert.ok(!("layaDays" in read), "the tally is not kept on the detail");
  assert.ok(Array.isArray(read.cueDays) || read.cueDays === null, "the cue's tally is still read as before");
});

test("an interrupted delete: the page offers finishing it, and putting the mind back only while its database may be there", () => {
  const m = (databaseKept: boolean | null) => ({ base: false, source: "registry" as const, status: "interrupted" as const, databaseKept });
  assert.equal(pausePlan(m(true)).can, null);
  assert.deepEqual(deletePlan(m(true)), { can: true, why: null }, "finishing is a delete");
  assert.equal(interruptedPlan(m(true), "Ari")!.restore, true);
  assert.equal(interruptedPlan(m(false), "Ari")!.restore, false);
  assert.match(interruptedPlan(m(false), "Ari")!.words, /cannot be put back/);
  assert.equal(interruptedPlan(m(null), "Ari")!.restore, true, "unknown: offered, and the server checks");
  assert.equal(interruptedPlan({ status: "deleting", databaseKept: null }, "Ari"), null);
  assert.equal(deletePlan({ base: false, source: "registry", status: "deleting" }).can, false, "a running delete is still not offered again");
  const read = normalizeMindDetail({ mind: { slug: "A", status: "interrupted", databaseKept: false, cueHidden: true } }, "A")!;
  assert.deepEqual([read.status, read.databaseKept, read.cueHidden], ["interrupted", false, true]);
  const old = normalizeMindDetail({ mind: { slug: "A" } }, "A")!;
  assert.deepEqual([old.databaseKept, old.cueHidden], [null, false], "an older server's answer");
  assert.match(CUE_TALLY_HIDDEN("Ari"), /^Ari chose not to be shown/);
  assert.deepEqual(req.mindRestore("ARI"), { method: "POST", path: "/api/admin/minds/ARI/restore" });
});
