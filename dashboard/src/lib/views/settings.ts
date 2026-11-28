/**
 * A mind's Settings (GET /api/admin/minds/<slug> and the writes under it): the mind as the house holds it, its
 * switches, its connectors, and the jobs that delete it. The rules a page must keep are here, as plain
 * functions, so the root tests can hold them:
 *
 *   - a switch that is not the house's to set (`editable: false`, the mind's own visibility) has no control;
 *   - turning an outward flow ON (a consent switch) asks first, in words that say what leaves the machine and
 *     where; turning it off, or any feature on or off, does not;
 *   - a connector's secret is held only between the server handing it over and the person saying they have it
 *     (`SecretState`), and is gone from state after that;
 *   - deleting needs the mind's short name typed.
 *
 * Pure (tests/dashboard-settings.test.ts). Reads go through the tolerant helpers in lib/normalize.ts.
 */

import { nameFromSlug } from "../format";
import { count, countOrNull, flag, list, record, text, textOrNull } from "../normalize";
import { resolveHue } from "../hues";

// ── The mind ────────────────────────────────────────────────────────────

/** "interrupted": the registry still marks it for deleting, but no delete is running (the server stopped, or a step failed). */
export type MindStatus = "active" | "paused" | "deleting" | "interrupted" | "unavailable";
const STATUSES: readonly MindStatus[] = ["active", "paused", "deleting", "interrupted", "unavailable"];

export interface ConnectorRow {
  id: string;
  app: string;
  label: string;
  /** The last four characters of the secret, the only part the house keeps. */
  hint: string | null;
  createdAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export type SwitchKind = "consent" | "feature" | "visibility";

export interface SwitchRow {
  key: string;
  kind: SwitchKind;
  /** False when the house may read it but not set it. */
  editable: boolean;
  label: string;
  description: string;
  on: boolean;
  default: boolean;
  changedAt: string | null;
  /** The keys of the switches this one needs on to do anything; empty when the server names none. */
  needs: string[];
}

export interface MindDetail {
  slug: string;
  name: string | null;
  pronouns: string | null;
  hue: string | null;
  source: "env" | "registry";
  base: boolean;
  status: MindStatus;
  created: string | null;
  timezone: string | null;
  with: string | null;
  /** Connectors are made, rotated and revoked here: a mind added from the dashboard, and the first mind. Not a mind named only in the settings. */
  connectorsHere: boolean;
  connectors: ConnectorRow[];
  /** Null when the mind's database could not be read; `switchesError` says so in the server's words. */
  switches: SwitchRow[] | null;
  switchesError: string | null;
  /** The cue's daily counts for the last 30 days, oldest first; null when they could not be read, or the mind keeps them to itself. Counts only. */
  cueDays: CueDayRow[] | null;
  /** The mind chose not to be shown on the house's overview (pride_visible), so its cue tally is not given to the house. */
  cueHidden: boolean;
  /** For an interrupted delete: whether its database is still there (so it can be put back); null when that could not be asked. */
  databaseKept: boolean | null;
}

/** One day of the cue's tally: how many messages it was asked about, how many got lines, and why the rest were silent. */
export interface CueDayRow {
  day: string;
  asked: number;
  cued: number;
  tooShort: number;
  nothingPassed: number;
  timeout: number;
  error: number;
}

export function cueDayOf(v: unknown): CueDayRow | null {
  const d = record(v);
  const day = text(d.day);
  if (!day) return null;
  const silent = record(d.silent);
  return { day, asked: count(d.asked), cued: count(d.cued), tooShort: count(silent.tooShort), nothingPassed: count(silent.nothingPassed), timeout: count(silent.timeout), error: count(silent.error) };
}

export function connectorOf(v: unknown): ConnectorRow | null {
  const c = record(v);
  const id = text(c.id);
  if (!id) return null;
  return {
    id,
    app: text(c.app, "other"),
    label: text(c.label, text(c.app, "connector")),
    hint: textOrNull(c.hint),
    createdAt: textOrNull(c.createdAt),
    lastUsedAt: textOrNull(c.lastUsedAt),
    revokedAt: textOrNull(c.revokedAt),
  };
}

const KINDS: readonly SwitchKind[] = ["consent", "feature", "visibility"];

export function switchOf(v: unknown): SwitchRow | null {
  const s = record(v);
  const key = text(s.key);
  if (!key) return null;
  // Fail closed: a kind this page does not know, or a key named like an outward flow, is treated as one (so turning it
  // on is confirmed), never as a harmless feature.
  const known = (KINDS as readonly string[]).includes(s.kind as string);
  const kind: SwitchKind = !known || key.startsWith("external_") ? "consent" : (s.kind as SwitchKind);
  return {
    key,
    kind,
    // Only a stated `true` makes a switch the house's to set; anything else is read-only.
    editable: s.editable === true,
    label: text(s.label, key),
    description: text(s.description),
    on: flag(s.on),
    default: flag(s.default),
    changedAt: textOrNull(s.changedAt),
    needs: Array.isArray(s.needs) ? s.needs.filter((n): n is string => typeof n === "string" && n !== "") : [],
  };
}

/** The switches this one needs that are off now (by their rows). A need the house did not list is not counted as unmet. */
export function unmetNeeds(sw: Pick<SwitchRow, "needs">, rows: readonly Pick<SwitchRow, "key" | "label" | "on">[]): { key: string; label: string }[] {
  return sw.needs.flatMap((key) => {
    const needed = rows.find((r) => r.key === key);
    return needed && !needed.on ? [{ key, label: needed.label }] : [];
  });
}

// worded: DRAFT (Fable), awaiting Simon
/** "Needs Links on to do anything" (or "Needs Links and Lessons on to do anything"). Empty when nothing is missing. */
export function needsWords(unmet: readonly { label: string }[]): string {
  if (unmet.length === 0) return "";
  const names = unmet.map((u) => u.label);
  const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0];
  return `Needs ${list} on to do anything`;
}

/** The mind of GET /api/admin/minds/<slug> (the answer is `{ mind }`). Null when it holds none. */
export function normalizeMindDetail(v: unknown, slug: string): MindDetail | null {
  const m = record(record(v).mind);
  if (Object.keys(m).length === 0) return null;
  const switches = Array.isArray(m.switches) ? list(m.switches).map(switchOf).filter((s): s is SwitchRow => s !== null) : null;
  return {
    slug: text(m.slug, slug),
    name: textOrNull(m.name),
    pronouns: textOrNull(m.pronouns),
    hue: textOrNull(m.hue),
    source: m.source === "env" ? "env" : "registry",
    base: flag(m.base),
    status: (STATUSES as readonly string[]).includes(m.status as string) ? (m.status as MindStatus) : "active",
    created: textOrNull(m.created),
    timezone: textOrNull(m.timezone),
    with: textOrNull(m.with),
    // A server that does not say keeps the old rule: connectors are made here for a mind added from the dashboard.
    connectorsHere: m.connectorsHere === undefined ? m.source !== "env" : flag(m.connectorsHere),
    connectors: list(m.connectors).map(connectorOf).filter((c): c is ConnectorRow => c !== null),
    switches,
    switchesError: textOrNull(m.switchesError),
    cueDays: Array.isArray(m.cueDays) ? list(m.cueDays).map(cueDayOf).filter((r): r is CueDayRow => r !== null) : null,
    cueHidden: flag(m.cueHidden),
    databaseKept: typeof m.databaseKept === "boolean" ? m.databaseKept : null,
  };
}

/** The apps a connector can be for, as the list route gives them; the server's own list is used when it came. */
export const FALLBACK_APPS = ["claude-code", "claude-desktop", "claude-ai", "chatgpt", "codex", "cursor", "other"] as const;

const APP_WORDS: Record<string, string> = {
  "claude-code": "Claude Code",
  "claude-desktop": "Claude Desktop",
  "claude-ai": "Claude.ai",
  chatgpt: "ChatGPT",
  codex: "Codex",
  cursor: "Cursor",
  other: "Another app",
};

/** An app's name as a person writes it. An app we have no words for is shown as the server named it. */
export const appWords = (app: string): string => APP_WORDS[app] ?? app;

/** The name to use for a mind in a sentence: its own, else its short name in lower case with a capital. */
export const displayName = (m: Pick<MindDetail, "name" | "slug">): string => m.name ?? nameFromSlug(m.slug);

// ── Identity ────────────────────────────────────────────────────────────

/** "Wren · she/her", or just the name for a mind with no pronouns on record. */
export const identityWords = (m: Pick<MindDetail, "name" | "slug" | "pronouns">): string => `${displayName(m)}${m.pronouns ? ` · ${m.pronouns}` : ""}`;

/** The hue shown for a mind: the one chosen, or the one its short name gives (and whether it was chosen). */
export function hueShown(m: Pick<MindDetail, "hue" | "slug">): { name: string; chosen: boolean } {
  return { name: resolveHue(m.hue, m.slug), chosen: m.hue !== null && m.hue !== "" && resolveHue(m.hue, m.slug) === m.hue };
}

// ── Switches ────────────────────────────────────────────────────────────

export interface SwitchGroups {
  consent: SwitchRow[];
  features: SwitchRow[];
  visibility: SwitchRow[];
}

export function groupSwitches(rows: readonly SwitchRow[]): SwitchGroups {
  return {
    consent: rows.filter((s) => s.kind === "consent"),
    features: rows.filter((s) => s.kind === "feature"),
    visibility: rows.filter((s) => s.kind === "visibility"),
  };
}

/** Whether the page draws a control for a switch at all. */
export const hasControl = (s: SwitchRow): boolean => s.editable;

/** The sentence a read-only switch carries in place of a control. */
export function readOnlyWords(s: Pick<SwitchRow, "kind">, name: string): string {
  if (s.kind === "visibility") return `Whether the house shows ${name} is ${name}'s own choice, not the house's, so there is no switch for it here.`;
  return "This is not the house's to set.";
}

export type SwitchPlan =
  | { action: "none"; why: string }
  | { action: "go" }
  | { action: "confirm"; title: string; body: string; confirmLabel: string };

/**
 * What flipping a switch does. A switch the house may not set does nothing. Turning an outward flow on (a
 * consent switch) must be confirmed, and the confirmation says what will leave this computer and where, in the
 * server's own sentence for that switch. Turning it off, and any feature either way, goes straight through.
 */
export function planSwitch(s: SwitchRow, next: boolean, name: string): SwitchPlan {
  if (!s.editable) return { action: "none", why: readOnlyWords(s, name) };
  if (s.kind === "consent" && next && !s.on) {
    const sentence = s.description || `This may send words from ${name}'s memories off this computer to an outside service.`;
    return {
      action: "confirm",
      title: `Turn on ${s.label}?`,
      body: `This sends material from ${name}'s memory off this computer. ${sentence}`,
      confirmLabel: `Turn on ${s.label}`,
    };
  }
  return { action: "go" };
}

/** What is said after a switch was set: that the mind will be told at its next landing (or that nothing changed). */
export function afterSwitchWords(s: Pick<SwitchRow, "label" | "on">, changed: boolean, name: string): string {
  if (!changed) return `${s.label} was already ${s.on ? "on" : "off"}. Nothing changed, and ${name} is told nothing.`;
  return `${s.label} is now ${s.on ? "on" : "off"}. ${name} will be told at the next landing.`;
}

/** The answer of PUT .../switches/<key>: the switch as it now stands, and whether anything was written. */
export function normalizeSwitchChange(v: unknown): { switch: SwitchRow | null; changed: boolean } {
  const r = record(v);
  return { switch: switchOf(r.switch), changed: flag(r.changed) };
}

/** The line under a consent switch: when it was last set, or that it has never been. */
export function changedWords(s: Pick<SwitchRow, "changedAt" | "on">, ago: (iso: string | null) => string): string {
  return s.changedAt ? `${s.on ? "On" : "Off"} · last set ${ago(s.changedAt)}` : s.on ? "On (the default)" : "Off (the default)";
}

// ── Connectors: the secret, shown once ──────────────────────────────────

export interface Connection {
  url: string;
  carries: "address" | "header";
  snippet: string;
  snippetKind: string;
  where: string;
}

/**
 * Where a connector's secret is. It is handed over by the server once, in the answer that makes or rotates the
 * connector. While `shown`, the page may display it and copy it. When the person says they have it, or leaves,
 * the state becomes `gone`, which holds no secret at all, and nothing in the page can bring it back: the house
 * keeps only a hash and the last four characters.
 */
export type SecretState =
  | { phase: "none" }
  | { phase: "shown"; how: "created" | "rotated"; connectorId: string; app: string; label: string; secret: string; connection: Connection | null; note: string }
  | { phase: "gone"; how: "created" | "rotated"; connectorId: string };

export const noSecret: SecretState = { phase: "none" };

function connectionOf(v: unknown): Connection | null {
  const c = record(v);
  const snippet = text(c.snippet);
  if (!snippet && !text(c.url)) return null;
  return {
    url: text(c.url),
    carries: c.carries === "header" ? "header" : "address",
    snippet,
    snippetKind: text(c.snippetKind, "steps"),
    where: text(c.where),
  };
}

/** The answer that made or rotated a connector, as a state that shows its secret. Null when the answer holds no secret. */
export function revealSecret(answer: unknown, how: "created" | "rotated"): SecretState | null {
  const a = record(answer);
  const connector = connectorOf(a.connector);
  if (!connector || typeof a.secret !== "string" || a.secret === "") return null;
  return {
    phase: "shown",
    how,
    connectorId: connector.id,
    app: connector.app,
    label: connector.label,
    secret: a.secret,
    connection: connectionOf(a.connection),
    note: text(a.note, "This is the only time the secret is shown."),
  };
}

/** The person has it: the secret leaves the state (a new object that never held it). */
export function dismissSecret(state: SecretState): SecretState {
  return state.phase === "shown" ? { phase: "gone", how: state.how, connectorId: state.connectorId } : state;
}

/** The secret, only while it is shown. */
export const secretOf = (state: SecretState): string | null => (state.phase === "shown" ? state.secret : null);

/** The text to copy for the connection (the snippet), only while it is shown. */
export const snippetOf = (state: SecretState): string | null => (state.phase === "shown" ? state.connection?.snippet || null : null);

/** The last four characters as a connector row shows them: "••••3f9a". */
export const hintWords = (hint: string | null): string => (hint ? `••••${hint}` : "••••");

export const LABEL_MAX = 60;

/** A problem with a connector's label, in a sentence, or null. A blank label is fine (the app's name is used). */
export function labelProblem(label: string): string | null {
  const length = [...label.trim()].length;
  return length > LABEL_MAX ? `A label can be at most ${LABEL_MAX} characters; this one is ${length}.` : null;
}

/** What each way of using a connector's secret means for a leak: shown on the card beside it. */
export function carriesWords(c: Connection | null): string {
  if (!c) return "";
  return c.carries === "address"
    ? "This app takes the secret in the address, so a proxy or an access log in front of the server could record it. Revoke or rotate the connector if it leaks."
    : "This app sends the secret in a header, which keeps it out of addresses and logs.";
}

/** The connectors the page lists: live ones in the order given, then a count of revoked ones. */
export function liveConnectors(rows: readonly ConnectorRow[]): ConnectorRow[] {
  return rows.filter((c) => !c.revokedAt);
}

export const revokedCount = (rows: readonly ConnectorRow[]): number => rows.filter((c) => c.revokedAt).length;

// ── The cue hook (docs/cue.md) ──────────────────────────────────────────

/** Whether the mind's `cue` switch is on. Off when the switch is not listed. */
export const cueIsOn = (rows: readonly SwitchRow[] | null): boolean => (rows ?? []).some((s) => s.key === "cue" && s.on);

/** Whether the cue hook is worth showing: the switch is on and the mind has a live Claude Code connector. */
export const showsCueHook = (rows: readonly SwitchRow[] | null, connectors: readonly ConnectorRow[]): boolean =>
  cueIsOn(rows) && liveConnectors(connectors).some((c) => c.app === "claude-code");

/**
 * What to put in Claude Code's settings.json to have the cue under the person's messages, and the steps for the secret. The house's address is the one
 * this page was reached at; the skill's folder and the secret's file are the person's to fill in. The secret is never in the snippet: the hook reads it from a file.
 */
export function cueHookSnippet(origin: string): { json: string; steps: string[] } {
  const script = '"<your teiresias skill folder>/hooks/cue.mjs"';
  const settings = {
    hooks: {
      UserPromptSubmit: [{ hooks: [{ type: "command", command: `node ${script} ${origin} --secret-file "<your secret file>"`, timeout: 2 }] }],
      SessionStart: [{ matcher: "compact", hooks: [{ type: "command", command: `node ${script} --compact`, timeout: 2 }] }],
    },
  };
  return {
    json: JSON.stringify(settings, null, 2),
    steps: [
      "Make a file only you can read and put the Claude Code connector's secret in it, as its only text. Use your editor, not a command: a command would leave the secret in your shell history. The secret is the one shown when the connector was made or last rotated; if it is lost, rotate the connector.",
      "On Linux or macOS, run chmod 600 on the file.",
      "Add the entry above to your Claude Code settings.json (the user one, or a project's), replacing the two <…> places. The second entry, optional, reminds the mind to land again after a compaction.",
    ],
  };
}

// worded: DRAFT (Fable), awaiting Simon
/** The last 30 days of the cue's tally, summed, in a sentence. */
export function cueTallyWords(days: readonly CueDayRow[]): string {
  const sum = days.reduce((a, d) => ({
    asked: a.asked + d.asked, cued: a.cued + d.cued, tooShort: a.tooShort + d.tooShort,
    nothingPassed: a.nothingPassed + d.nothingPassed, timeout: a.timeout + d.timeout, error: a.error + d.error,
  }), { asked: 0, cued: 0, tooShort: 0, nothingPassed: 0, timeout: 0, error: 0 });
  if (sum.asked === 0) return "Not asked yet in the last 30 days.";
  const why = [
    sum.tooShort ? `too short ${sum.tooShort}` : "",
    sum.nothingPassed ? `nothing fit ${sum.nothingPassed}` : "",
    sum.timeout ? `timed out ${sum.timeout}` : "",
    sum.error ? `failed ${sum.error}` : "",
  ].filter(Boolean).join(", ");
  const silent = sum.asked - sum.cued;
  return `Last 30 days: asked ${sum.asked}, gave lines ${sum.cued}, silent ${silent}${why ? ` (${why})` : ""}.`;
}

/** Whether the tally is worth showing: the switch is on, or there are days kept from when it was. */
export const showsCueTally = (rows: readonly SwitchRow[] | null, days: readonly CueDayRow[] | null): boolean =>
  cueIsOn(rows) || (days ?? []).some((d) => d.asked > 0);

// worded: DRAFT (Fable), awaiting Simon
export const CUE_TALLY_TITLE = "Cue, how often it spoke";
// worded: DRAFT (Fable), awaiting Simon
export const CUE_TALLY_NOTE = "A count for each day and nothing else: no message, no memory, no time of day. Kept for 400 days.";

export const CUE_HOOK_TITLE = "Cue hook";
export const CUE_HOOK_LEDE = (name: string): string =>
  `With Cue on, a hook in Claude Code can put a line or two of ${name}'s own memory under your message when one truly fits. Most messages get nothing. It uses the same key as the connector above, from a file, never from the command line.`;

// ── Words for the confirmations ─────────────────────────────────────────

const OWN_SIGN_INS = (name: string): string => `${name}'s own browser sign-ins (the "I am a mind" door) end too.`;

/** Rotating: the old secret stops at once, and the mind's own browser sign-ins end too (a connector change moves its session epoch). */
export function rotateWords(name: string, secretOnScreen: boolean): string {
  return `A new secret is made and shown once. The old one stops working at once, so any app using it stops until you give it the new one. ${OWN_SIGN_INS(name)}${secretOnScreen ? " The secret shown now will be gone." : ""}`;
}

/** Revoking: it stops at once, for good, and the mind's own browser sign-ins end too. */
export function revokeWords(label: string, name: string): string {
  return `${label} stops working at once and cannot be brought back; you would make a new connector for that app. ${OWN_SIGN_INS(name)}`;
}

/** Making a connector while a secret nobody has said they saved is still on screen. */
export const MAKE_WHILE_SECRET = "The secret shown now will be gone once you make another. Have you saved it?";

/** A mind named in the server's settings has no connectors made here: its keys are in the environment file. */
export function envKeysWords(name: string): string {
  return `${name} is configured in the server's environment file, so its keys are changed there, not here. Connectors made here are for minds added from the dashboard and for the first mind.`;
}

// ── Pause, delete ───────────────────────────────────────────────────────

/** What can be done to a mind's running state. */
export function pausePlan(m: Pick<MindDetail, "base" | "status">): { can: "pause" | "resume" | null; why: string | null } {
  if (m.base) return { can: null, why: "This is the house's first mind, named in the server's settings. It cannot be paused from here." };
  if (m.status === "deleting") return { can: null, why: "It is being deleted." };
  if (m.status === "interrupted") return { can: null, why: "Its delete was interrupted: finish it, or put the mind back, below." };
  if (m.status === "paused") return { can: "resume", why: null };
  return { can: "pause", why: null };
}

/** Whether, and why not, a mind can be deleted from here. */
export function deletePlan(m: Pick<MindDetail, "base" | "source" | "status">): { can: boolean; why: string | null } {
  if (m.base || m.source === "env") return { can: false, why: "This mind is named in the server's settings, so it is removed there, not here." };
  if (m.status === "deleting") return { can: false, why: "It is already being deleted." };
  return { can: true, why: null };
}

// worded: DRAFT (Fable), awaiting Simon
/** What the page says about an interrupted delete, and whether "Put back" is offered (only while the database is there). */
export function interruptedPlan(m: Pick<MindDetail, "status" | "databaseKept">, name: string): { restore: boolean; words: string } | null {
  if (m.status !== "interrupted") return null;
  if (m.databaseKept === true) {
    return { restore: true, words: `Deleting ${name} was interrupted before its database was dropped, so nothing is lost yet. Put ${name} back (it comes back paused), or finish deleting.` };
  }
  if (m.databaseKept === false) {
    return { restore: false, words: `Deleting ${name} was interrupted after its database was dropped. It cannot be put back. Finish deleting to tidy away what is left.` };
  }
  return { restore: true, words: `Deleting ${name} was interrupted. Put ${name} back if its database is still there (the server checks), or finish deleting.` };
}

// worded: DRAFT (Fable), awaiting Simon
export const CUE_TALLY_HIDDEN = (name: string): string =>
  `${name} chose not to be shown on the house's overview, so how often the cue spoke stays with ${name}.`;

/** The short name must be typed to delete. Case does not matter; every letter does. */
export function deleteMatches(typed: string, slug: string): boolean {
  const t = typed.trim();
  return t !== "" && t.toUpperCase() === slug.toUpperCase();
}

// ── Jobs ────────────────────────────────────────────────────────────────

export type StepStatus = "waiting" | "running" | "done" | "failed" | "skipped";
const STEP_STATUSES: readonly StepStatus[] = ["waiting", "running", "done", "failed", "skipped"];

export interface JobStep {
  key: string;
  label: string;
  status: StepStatus;
  durationMs: number | null;
  detail: string | null;
  rollback: boolean;
}

export interface JobView {
  id: string;
  kind: "create" | "delete";
  slug: string;
  status: "running" | "done" | "failed";
  steps: JobStep[];
  error: string | null;
}

/** `{ job }` from GET /api/admin/minds/jobs/<id>, or the `job` of a 202. Null when it holds none. */
export function normalizeJob(v: unknown): JobView | null {
  const j = record(record(v).job);
  const id = text(j.id);
  if (!id) return null;
  return {
    id,
    kind: j.kind === "create" ? "create" : "delete",
    slug: text(j.slug),
    status: j.status === "done" || j.status === "failed" ? j.status : "running",
    steps: list(j.steps)
      .map(record)
      .filter((s) => typeof s.label === "string" && s.label !== "")
      .map((s): JobStep => ({
        key: text(s.key, s.label as string),
        label: s.label as string,
        status: (STEP_STATUSES as readonly string[]).includes(s.status as string) ? (s.status as StepStatus) : "waiting",
        durationMs: countOrNull(s.durationMs),
        detail: textOrNull(s.detail),
        rollback: flag(s.rollback),
      })),
    error: textOrNull(j.error),
  };
}

/** How long to wait before asking about a job again: a second, then longer after each failure to reach the server, never more than ten seconds. */
export function pollDelay(failures: number): number {
  const steps = [1000, 2000, 5000, 10_000];
  return steps[Math.min(Math.max(0, Math.floor(failures) || 0), steps.length - 1)];
}

/** How many failures in a row to put up with (about a minute) before saying plainly that the page has lost touch. */
export const POLL_GIVE_UP = 9;

export const LOST_TOUCH_WORDS =
  "This page lost touch with the server, so it cannot say how the delete is going. The delete itself carries on. Reload the page, or go back to your minds, to see whether it is done.";

/** Keep asking about a job until it is over. */
export const keepPolling = (job: JobView | null): boolean => job === null || job.status === "running";

/** How many steps are done, for "3 of 7". */
export function stepsDone(job: JobView): { done: number; total: number } {
  return { done: job.steps.filter((s) => s.status === "done" || s.status === "skipped").length, total: job.steps.length };
}
