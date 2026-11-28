/**
 * Looking for updates and taking one, as the System page, the rail and the Update page hold them. The server
 * (GET /api/admin/updates, src/updates/view.ts) works out the status; this reads the answers tolerantly and says, in the
 * words of the Updates design, what each card and each step shows. Pure, with the clock and the zone passed in
 * (tests/dashboard-updates.test.ts); the pages are markup around it.
 *
 * "Update to X..." goes to the Update page. The page starts an update only from its own button (POST
 * /api/admin/updates/start), and follows the progress file the updater writes, since the server it is talking to is the one
 * that is replaced part-way: what it shows as done is only what an answer said was done.
 */

import { count, flag, list, record, text, textOrNull } from "../normalize";

export type UpdateStatus = "updating" | "put-back" | "waiting" | "skipped" | "couldnt-look" | "no-host" | "looking-off" | "never-looked" | "ahead" | "up-to-date";
const STATUSES: readonly UpdateStatus[] = ["updating", "put-back", "waiting", "skipped", "couldnt-look", "no-host", "looking-off", "never-looked", "ahead", "up-to-date"];

/** What the card says when the file the house keeps about updates could not be read (it was kept aside, and looking was turned off). */
export const STATE_PROBLEM = "Couldn't read what the house remembered about updates; looking is off until you turn it on.";

export interface UpdateRelease {
  version: string;
  date: string;
  kind: "patch" | "minor" | "major";
  notes: string[];
  notesUrl: string;
  forForks: { summary: string; items: string[] };
  migrations: { count: number; summary: string };
}

export interface UpdatesView {
  version: string;
  install: "release" | "source";
  platform: string;
  status: UpdateStatus;
  /** The server is looking now (another tab, or the daily look). */
  looking: boolean;
  switch: { on: boolean; since: string | null };
  feed: { set: boolean; label: string | null; byHand: boolean };
  lastLook: { at: string; outcome: string; reason: { code: string; text: string } | null } | null;
  nextLookAt: string | null;
  release: UpdateRelease | null;
  current: { version: string; notesUrl: string } | null;
  canUpdate: boolean;
  skipped: Array<{ version: string; at: string }>;
  inProgress: { version: string; startedAt: string } | null;
  putBack: { version: string; at: string; note: string | null; failed: boolean; backup: string | null } | null;
  stateProblem: boolean;
}

const KINDS = ["patch", "minor", "major"] as const;

function releaseOf(v: unknown): UpdateRelease | null {
  const r = record(v);
  const version = text(r.version);
  if (!version) return null;
  const forks = record(r.forForks);
  const migrations = record(r.migrations);
  return {
    version,
    date: text(r.date),
    kind: (KINDS as readonly string[]).includes(r.kind as string) ? (r.kind as UpdateRelease["kind"]) : "minor",
    notes: list(r.notes).filter((n): n is string => typeof n === "string" && n !== ""),
    notesUrl: text(r.notesUrl),
    forForks: { summary: text(forks.summary), items: list(forks.items).filter((n): n is string => typeof n === "string" && n !== "") },
    migrations: { count: count(migrations.count), summary: text(migrations.summary) },
  };
}

/** GET /api/admin/updates (and what look, the switch, skip and unskip answer). Null when the answer is not one: the page then says it could not read it. */
export function normalizeUpdates(v: unknown): UpdatesView | null {
  const r = record(v);
  const status = r.status as UpdateStatus;
  const version = text(r.version);
  if (!version || !STATUSES.includes(status)) return null;
  const sw = record(r.switch);
  const feed = record(r.feed);
  const last = record(r.lastLook);
  const reason = record(last.reason);
  const current = record(r.current);
  const put = record(r.putBack);
  const prog = record(r.inProgress);
  return {
    version,
    install: r.install === "source" ? "source" : "release",
    platform: text(r.platform),
    status,
    looking: flag(r.looking),
    switch: { on: sw.on !== false, since: textOrNull(sw.since) },
    feed: { set: feed.set !== false, label: textOrNull(feed.label), byHand: flag(feed.byHand) },
    lastLook: textOrNull(last.at) ? { at: text(last.at), outcome: text(last.outcome), reason: textOrNull(reason.text) ? { code: text(reason.code), text: text(reason.text) } : null } : null,
    nextLookAt: textOrNull(r.nextLookAt),
    release: releaseOf(r.release),
    current: textOrNull(current.version) && textOrNull(current.notesUrl) ? { version: text(current.version), notesUrl: text(current.notesUrl) } : null,
    canUpdate: flag(r.canUpdate),
    skipped: list(r.skipped).map((s) => record(s)).filter((s) => textOrNull(s.version) && textOrNull(s.at)).map((s) => ({ version: text(s.version), at: text(s.at) })),
    inProgress: textOrNull(prog.version) ? { version: text(prog.version), startedAt: text(prog.startedAt) } : null,
    putBack: textOrNull(put.version) && textOrNull(put.at) ? { version: text(put.version), at: text(put.at), note: textOrNull(put.note), failed: flag(put.failed), backup: textOrNull(put.backup) } : null,
    stateProblem: r.stateProblem === "unreadable",
  };
}

// ── Times, in words ─────────────────────────────────────────────────────

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

interface Parts {
  y: number;
  m: number;
  d: number;
  hh: number;
  mm: number;
}

function partsOf(ms: number, timeZone?: string): Parts {
  const f = new Intl.DateTimeFormat("en-GB", { timeZone, year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const get = (type: string): number => Number(f.formatToParts(ms).find((p) => p.type === type)?.value ?? 0);
  return { y: get("year"), m: get("month"), d: get("day"), hh: get("hour"), mm: get("minute") };
}

const dayNumber = (p: Parts): number => Math.floor(Date.UTC(p.y, p.m - 1, p.d) / 86_400_000);
const clock = (p: Parts): string => `${String(p.hh).padStart(2, "0")}:${String(p.mm).padStart(2, "0")}`;
const dateWord = (p: Parts): string => `${p.d} ${MONTHS[p.m - 1]}`;

/** "today at 09:12", "yesterday at 09:12", "2 Nov at 09:12". */
export function whenWords(iso: string, nowMs: number, timeZone?: string): string {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return "";
  const then = partsOf(at, timeZone);
  const ago = dayNumber(partsOf(nowMs, timeZone)) - dayNumber(then);
  const day = ago === 0 ? "today" : ago === 1 ? "yesterday" : dateWord(then);
  return `${day} at ${clock(then)}`;
}

/** "2 Nov" (in the zone given). */
export function dayWords(iso: string, timeZone?: string): string {
  const at = Date.parse(iso);
  return Number.isFinite(at) ? dateWord(partsOf(at, timeZone)) : "";
}

/** "tomorrow morning", "later today", "on 4 Nov", "soon" (it is due). Empty when nothing is scheduled. */
export function nextWords(iso: string | null, nowMs: number, timeZone?: string): string {
  if (!iso) return "";
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return "";
  if (at <= nowMs) return "soon";
  const then = partsOf(at, timeZone);
  const ahead = dayNumber(then) - dayNumber(partsOf(nowMs, timeZone));
  if (ahead <= 0) return "later today";
  const part = then.hh < 12 ? "morning" : then.hh < 18 ? "afternoon" : "evening";
  if (ahead === 1) return `tomorrow ${part}`;
  return `on ${dateWord(then)}`;
}

/** "released 1 Nov · a minor update". */
export function releasedWords(r: Pick<UpdateRelease, "date" | "kind">, timeZone?: string): string {
  const day = r.date ? dayWords(`${r.date}T12:00:00Z`, timeZone ?? "UTC") : "";
  return `${day ? `released ${day} · ` : ""}a ${r.kind} update`;
}

// ── What each part says ─────────────────────────────────────────────────

const databaseChange = (n: number): string => `${n} database ${n === 1 ? "change" : "changes"}`;

/** The "Your minds" row: who is paused for about a minute and what each gets. `names` are the minds' names; empty before they are known. */
export function mindsWords(names: readonly string[], changes: number): string {
  if (names.length === 0) return changes === 0 ? "Your minds are paused for about a minute. Their databases stay as they are." : `Your minds are paused for about a minute. Each gets ${databaseChange(changes)}.`;
  if (names.length === 1) {
    return changes === 0 ? `${names[0]} is paused for about a minute. The database stays as it is.` : `${names[0]} is paused for about a minute and gets ${databaseChange(changes)}.`;
  }
  const who = `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return changes === 0 ? `${who} are paused for about a minute. Their databases stay as they are.` : `${who} are paused for about a minute. Each gets ${databaseChange(changes)}.`;
}

/** "on since 2 Nov" / "off since 2 Nov"; "on by default" when it has never been changed. */
export function switchChipWords(sw: UpdatesView["switch"], timeZone?: string): string {
  if (!sw.since) return sw.on ? "on by default" : "off";
  return `${sw.on ? "on" : "off"} since ${dayWords(sw.since, timeZone)}`;
}

/** Where the list is looked for, in a few words: the host, or "the release host" when it is not named. */
export const hostWords = (feed: UpdatesView["feed"]): string => feed.label ?? "the release host";

export type ChipTone = "plain" | "blue" | "amber" | "red";

export type CardAction = "check" | "try-again" | "show-again" | "what-happened";

/** One card's face, in the words of the design. The waiting card is drawn from `view.release` by the page; this gives its chip and its small line. */
export interface CardFace {
  chip: { text: string; tone: ChipTone; star?: boolean };
  /** Beside the version number ("the newest there is"). */
  beside: string | null;
  /** The sentence(s) under it. */
  lines: string[];
  actions: CardAction[];
  /** The card spans the page (the waiting one). */
  wide: boolean;
  /** The border is amber (the put-back one). */
  amber: boolean;
  /** The page shows the spinner and the card is busy. */
  busy: boolean;
}

export interface FaceContext {
  nowMs: number;
  timeZone?: string;
  /** This page is looking now (it asked), or the server says it is. */
  looking: boolean;
}

export function faceOf(view: UpdatesView, ctx: FaceContext): CardFace {
  const { nowMs, timeZone } = ctx;
  const base: CardFace = { chip: { text: "", tone: "plain" }, beside: null, lines: [], actions: [], wide: false, amber: false, busy: false };
  const last = view.lastLook;
  const looked = last ? `Looked ${whenWords(last.at, nowMs, timeZone)}.` : "";
  const source = view.install === "source" ? ["This runs from source, so it is updated with git, not from here."] : [];

  if (ctx.looking && view.status !== "updating") {
    return { ...base, chip: { text: "looking", tone: "blue" }, lines: [`Asking ${hostWords(view.feed)} for the newest version…`], busy: true };
  }
  switch (view.status) {
    case "updating":
      return { ...base, chip: { text: "updating", tone: "blue" }, lines: [`An update to ${view.inProgress?.version ?? "a newer version"} is running. Nothing else here can be changed until it is done.`], busy: true };
    case "put-back": {
      const p = view.putBack;
      return {
        ...base,
        chip: { text: "put back", tone: "amber" },
        amber: true,
        lines: p?.failed
          ? [`The update to ${p.version} didn't take, and putting ${view.version} back did not work either. Nothing was deleted.`]
          : [`The update to ${p?.version ?? "a newer version"} ${p ? whenWords(p.at, nowMs, timeZone).replace(/^today /, "") : ""} didn't take, so ${view.version} is back and nothing was lost.`],
        actions: ["what-happened"],
      };
    }
    case "waiting":
      return {
        ...base,
        chip: { text: "update waiting", tone: "amber", star: true },
        wide: true,
        lines: [
          ...(last?.outcome === "couldnt-look" && last.reason ? [`The last look, ${whenWords(last.at, nowMs, timeZone)}, didn't work: ${last.reason.text}`] : []),
          ...source,
        ],
      };
    case "skipped": {
      const release = view.release;
      const skip = view.skipped.find((s) => s.version === release?.version);
      return {
        ...base,
        chip: { text: `skipped ${release?.version ?? ""}`.trim(), tone: "plain" },
        lines: [`You skipped ${release?.version ?? "that version"}${skip ? ` on ${dayWords(skip.at, timeZone)}` : ""}. You'll hear about the next one.`, ...source],
        actions: ["show-again"],
      };
    }
    case "couldnt-look": {
      const reason = last?.reason?.text ?? "The look did not work.";
      const tail = view.switch.on ? "Nothing is wrong with the house; it tries again tomorrow." : "Nothing is wrong with the house.";
      return { ...base, chip: { text: "couldn't look", tone: "red" }, lines: [`${reason} ${tail}`, ...(last ? [`Tried ${whenWords(last.at, nowMs, timeZone)}.`] : [])], actions: ["try-again"] };
    }
    case "no-host":
      return {
        ...base,
        // worded: DRAFT (Fable), awaiting Simon
        chip: { text: "not switched on", tone: "plain" },
        lines: [
          "Updates are not switched on for this build: no release host or signing key is set in it, so it never looks and nothing can be taken from here. Upgrade by hand with the installer of a newer version, which backs the house up first.",
          "To look at a list of releases you have, set TEIRESIAS_RELEASES to its address or to a folder.",
        ],
      };
    case "looking-off":
      return {
        ...base,
        chip: { text: "looking is off", tone: "plain" },
        lines: [view.stateProblem ? STATE_PROBLEM : "Teiresias doesn't look for updates on its own. You can still look now.", ...(looked ? [looked] : [])],
        actions: ["check"],
      };
    case "ahead":
      return {
        ...base,
        chip: { text: "ahead", tone: "plain" },
        beside: "newer than anything listed",
        lines: [[`You run ${view.version}, which is newer than anything the list of releases names.`, looked].filter(Boolean).join(" ")],
        actions: ["check"],
      };
    case "never-looked":
      return { ...base, chip: { text: "not looked yet", tone: "plain" }, lines: ["It looks about once a day, and has not yet. You can look now."], actions: ["check"] };
    case "up-to-date": {
      const next = nextWords(view.nextLookAt, nowMs, timeZone);
      return {
        ...base,
        chip: { text: "up to date", tone: "plain" },
        beside: "the newest there is",
        lines: [[looked, view.switch.on && next ? `Next look ${next}.` : ""].filter(Boolean).join(" ")],
        actions: ["check"],
      };
    }
  }
}

/** The rail's chip: the version that waits, while one does and it is not skipped; nothing otherwise. */
export function railChipVersion(view: UpdatesView | null): string | null {
  return view && view.status === "waiting" && view.release ? view.release.version : null;
}


/** The hint under the daily switch. */
export function switchHint(feed: UpdatesView["feed"]): string {
  return `It fetches the list of releases from ${hostWords(feed)} and compares it here. Nothing is sent: not your minds, not how many there are, not even which version you run.`;
}

/** Whether a notes address can be shown as a link (an https address; a path beside a folder cannot). */
export const isLink = (url: string): boolean => /^https:\/\/\S+$/.test(url);

// ── Taking it: what is in the way, and the steps ────────────────────────

export interface ReadyView {
  ok: boolean;
  /** Each reason the update cannot be started now, as a plain sentence that ends by saying nothing was changed. */
  refusals: Array<{ code: string; text: string }>;
}

export function normalizeReady(v: unknown): ReadyView {
  const r = record(v);
  const refusals = list(r.refusals).map((x) => record(x)).filter((x) => textOrNull(x.text)).map((x) => ({ code: text(x.code), text: text(x.text) }));
  return { ok: r.ok === true && refusals.length === 0, refusals };
}

export type StepState = "pending" | "running" | "done" | "failed";

export interface StepView {
  id: string;
  kind: "forward" | "back";
  doing: string;
  done: string;
  failed: string;
  detail: string | null;
  state: StepState;
  ms: number | null;
}

export type Outcome = "updated" | "failed" | "put-back" | "put-back-failed";

export interface ResultView {
  outcome: Outcome;
  at: string;
  totalMs: number;
  pausedMs: number | null;
  summary: string;
  error: { step: string; text: string } | null;
  backup: string | null;
  /** What became of the program an earlier update kept (it is removed once a later update has taken): removed, being removed, not removed, or none. */
  oldRemoved: boolean | "later" | null;
  /** The folder beside the program that keeps the one this update replaced, until the next update; null when none is kept. */
  kept: string | null;
  /** A put-back after the new version had been running: what it was given to write in those moments is not kept. */
  writesDropped: boolean;
}

export interface ProgressView {
  runId: string;
  from: string;
  to: string;
  startedAt: string;
  mode: string;
  minds: string[];
  steps: StepView[];
  error: { step: string; text: string } | null;
  result: ResultView | null;
}

export interface ProgressAnswer {
  progress: ProgressView | null;
  /** The updater that writes the progress: there, gone (it stopped without saying how it ended), its lock damaged (no telling), or none. */
  updater: "running" | "gone" | "damaged" | "none";
}

const STEP_STATES: readonly StepState[] = ["pending", "running", "done", "failed"];
const OUTCOMES: readonly Outcome[] = ["updated", "failed", "put-back", "put-back-failed"];

function errorOf(v: unknown): { step: string; text: string } | null {
  const e = record(v);
  return textOrNull(e.text) ? { step: text(e.step), text: text(e.text) } : null;
}

export function normalizeProgress(v: unknown): ProgressAnswer {
  const a = record(v);
  const p = record(a.progress);
  const updater = a.updater === "running" || a.updater === "gone" || a.updater === "damaged" ? a.updater : "none";
  if (!textOrNull(p.runId)) return { progress: null, updater };
  const steps: StepView[] = list(p.steps).map((s) => record(s)).filter((s) => textOrNull(s.id) && STEP_STATES.includes(s.state as StepState)).map((s) => ({
    id: text(s.id),
    kind: s.kind === "back" ? ("back" as const) : ("forward" as const),
    doing: text(s.doing),
    done: text(s.done),
    failed: text(s.failed),
    detail: textOrNull(s.detail),
    state: s.state as StepState,
    ms: typeof s.ms === "number" ? s.ms : null,
  }));
  const r = record(p.result);
  const result: ResultView | null = OUTCOMES.includes(r.outcome as Outcome)
    ? {
        outcome: r.outcome as Outcome, at: text(r.at), totalMs: count(r.totalMs), pausedMs: typeof r.pausedMs === "number" ? r.pausedMs : null, summary: text(r.summary),
        error: errorOf(r.error), backup: textOrNull(r.backup), oldRemoved: r.oldRemoved === true || r.oldRemoved === "later" ? r.oldRemoved : r.oldRemoved === false ? false : null,
        kept: textOrNull(r.kept),
        writesDropped: r.writesDropped === true,
      }
    : null;
  return {
    progress: {
      runId: text(p.runId), from: text(p.from), to: text(p.to), startedAt: text(p.startedAt), mode: text(p.mode),
      minds: list(p.minds).filter((m): m is string => typeof m === "string"), steps, error: errorOf(p.error), result,
    },
    updater,
  };
}

/** "9.8 seconds" / "1 min 12 s". */
export function secondsWords(ms: number): string {
  const s = Math.max(0, ms) / 1000;
  if (s < 60) return `${s.toFixed(1)} seconds`;
  const m = Math.floor(s / 60);
  return `${m} min ${Math.round(s - m * 60)} s`;
}

/** "2.1s", "<0.1s", "12s": the time at the right of a step. */
export function stepTime(ms: number | null): string {
  if (ms === null) return "";
  if (ms < 100) return "<0.1s";
  if (ms < 10_000) return `${(Math.round(ms / 100) / 10).toFixed(1)}s`;
  return `${Math.round(ms / 1000)}s`;
}

/** The rows the page draws for a run: while it goes, every step; once it was put back, only those that happened (the ones that never began are left out). */
export function rowsFor(p: ProgressView): StepView[] {
  const putBack = p.result?.outcome === "put-back" || p.result?.outcome === "put-back-failed";
  const failedEarly = p.result?.outcome === "failed";
  if (putBack || failedEarly) return p.steps.filter((s) => s.state !== "pending");
  return p.steps;
}

/**
 * The fill line over the steps: how many are done of how many, and the words beside it ("Moving to the new version, 3 of 5").
 * It only counts what an answer said was done; the step being worked on is named but not counted.
 */
export function fillOf(steps: readonly StepView[]): { done: number; total: number; percent: number; words: string } {
  const total = steps.length;
  const done = steps.filter((s) => s.state === "done").length;
  const at = steps.findIndex((s) => s.state === "running" || s.state === "pending");
  if (total === 0) return { done: 0, total: 0, percent: 0, words: "Checking that nothing is in the way, and starting" };
  const percent = Math.round((done / total) * 100);
  if (at === -1) return { done, total, percent, words: `Done, ${total} of ${total}` };
  return { done, total, percent, words: `${steps[at].doing}, ${at + 1} of ${total}` };
}

/** How long the house may be away before the page says what to do about it (ms). */
export const AWAY_LONG_MS = 120_000;

/** How often the page asks while the house is away: quickly at first, calmly once it has been away a while. */
export const awayPollMs = (awayForMs: number): number => (awayForMs >= AWAY_LONG_MS ? 5000 : 1500);

// worded: DRAFT (Fable), awaiting Simon
/** The calm note for a house that has been away a while, or null before then. */
export function awayLongNote(awayForMs: number): { head: string; steps: string[] } | null {
  if (awayForMs < AWAY_LONG_MS) return null;
  return {
    head: "The house has been away for a few minutes. That is longer than an update usually takes, but it may still be working.",
    steps: [
      'On the computer the house runs on, run "teiresias status" to see whether it is running, and "teiresias doctor" to check the install.',
      "The update's own log is in the updates folder of the house's home, a file named with the time and the two versions. This page asks again every few seconds and will pick up as soon as the house answers.",
    ],
  };
}

// worded: DRAFT (Fable), awaiting Simon
/**
 * What to say when starting an update failed. A refusal (the server answered) is shown as the server said it: "not started,
 * nothing changed" is true then. A failure to be answered at all (no answer, or too slow) is not: the update may have begun, so
 * the page says the house did not answer in time and to look before trying again. Null means "show the error as it is".
 */
export function startNoAnswerWords(error: unknown): string | null {
  const kind = typeof error === "object" && error !== null ? (error as { kind?: unknown }).kind : undefined;
  if (kind !== "network") return null;
  return "The house did not answer in time, so it is not known whether the update started. Look at the house's rooms or the update state here before trying again.";
}

/** Where the Update page is told to report a problem; the owner names the address (docs/updates.md). */
export const REPORT_A_PROBLEM_URL = "https://github.com/nekyialabs/teiresias/issues";

/** What the page says for a result that is not the update having taken. */
export function putBackWords(p: ProgressView, r: ResultView): { head: string[]; body: string } {
  const failedRow = p.steps.find((s) => s.state === "failed");
  if (r.outcome === "put-back-failed") {
    return {
      head: [`It didn't take, and putting ${p.from} back did not work either.`],
      body: r.summary,
    };
  }
  const what = failedRow ? failedRow.failed : "The new version did not come up as it should";
  if (failedRow?.id === "backup") {
    // The backup is taken with the house paused, before anything is changed: if it cannot be made, nothing is updated and the old version starts again.
    return {
      head: [`It didn't take, so the house is back on ${p.from}, as it was.`],
      body: `${what}. Teiresias did not go on without a backup: nothing was updated, and ${p.from} was started again. ${p.minds.length > 1 ? "Every mind" : "The mind"} answers again.`,
    };
  }
  // A new version that had been running may have been given writes; the put-back keeps the minds as they were when the update began.
  const kept = r.writesDropped ? "The minds are as they were when the update began; anything written in the moments the new version was running is not kept." : "Nothing was lost.";
  return {
    head: [`It didn't take, so the house is back on ${p.from}, as it was.`],
    body: `${what}. Teiresias stopped there, put ${p.from} back and restored the backup it made. ${p.minds.length > 1 ? "Every mind" : "The mind"} answers again. ${kept}`,
  };
}
