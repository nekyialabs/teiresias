/**
 * The floor, as one plain page (pages/MindFloor.tsx): the words and decisions that can be tested without a screen.
 *
 *   - Is the mind answering? What the house can tell from its card and its last calls (`answeringOf`), and, when she is
 *     not, the plain story and the steps (`storyOf`). Only what the views hold: the house does not keep why a connector
 *     was turned away at the door, so the story says what it saw and that it cannot tell the cause.
 *   - Which section an address names (`anchorOf`), and how the sections share one query string without dropping each
 *     other's (`mergeParams`).
 *   - The Records table's rows (`recordRows`) and the Landing's heading (`landingHeading`).
 *
 * Pure (tests/dashboard-floor.test.ts). The wording is marked for review the way the rest of the dashboard's is.
 */

import { clockTime, groupDigits, plural, possessiveOf } from "../format";
import type { HomeCardOk } from "../types";
import type { LabCounts } from "./lab";
import type { CallRow, CallsPage } from "./logs";
import { whenLabel } from "./units";

// ── Who is speaking of whom ─────────────────────────────────────────────

const SUBJECT: Record<string, string> = { her: "she", his: "he", their: "they", its: "it" };

/** "she" and "her" from "she/her"; both null when the pronouns are not known, and the page says the mind's name or "the". */
export function wordsFor(pronouns: string | null | undefined): { sub: string | null; poss: string | null } {
  const poss = possessiveOf(pronouns);
  return { sub: poss ? SUBJECT[poss] ?? null : null, poss };
}

// ── The sections, and the address that names them ───────────────────────

export type FloorAnchor = "answering" | "landing" | "records" | "database" | "logs";

/** The floor's own contents, in page order: the row of links held at the top of the page. worded: DRAFT (Fable), awaiting Simon */
export const FLOOR_NAV: ReadonlyArray<{ id: FloorAnchor; label: string }> = [
  { id: "answering", label: "Answering" },
  { id: "landing", label: "Landing" },
  { id: "records", label: "Records" },
  { id: "database", label: "Database" },
  { id: "logs", label: "Logs" },
];

/** Where the database browser is, said above its rows: the database, the table's group, and the table. */
export function dbWhere(group: string | null | undefined, label: string): string[] {
  return ["Database", ...(group ? [group] : []), label];
}

/** The query keys the Database keeps in the address; a `#records` that carries one of them means the browser, not the counts. */
export const RECORDS_KEYS = ["table", "page", "size", "sort", "dir", "state", "q"] as const;
export const LANDING_KEYS = ["tool", "id", "preview"] as const;
export const LOGS_KEYS = ["filter", "calls_page", "ticks_page"] as const;

/**
 * The section an address scrolls to: `#landing`, `#records` (the counts; the browser when the address asks for a table),
 * `#database`, `#logs`. No fragment, and the old name `#instruments`, stay at the top.
 */
export function anchorOf(hash: string, params: { has(name: string): boolean }): FloorAnchor | null {
  const name = hash.replace(/^#/, "").toLowerCase();
  switch (name) {
    case "landing": return "landing";
    case "logs": return "logs";
    case "database": return "database";
    case "answering": return "answering";
    case "records": return RECORDS_KEYS.some((key) => params.has(key)) ? "database" : "records";
    default: return null;
  }
}

/**
 * The address's query after one section changes its own keys. The sections are on one page now, so a table chosen in the
 * Database must not wipe the landing a person picked or the filter on the logs: only `owned` keys are replaced.
 */
export function mergeParams(current: URLSearchParams, owned: readonly string[], next: Record<string, string> | URLSearchParams): URLSearchParams {
  const out = new URLSearchParams(current);
  for (const key of owned) out.delete(key);
  for (const [key, value] of new URLSearchParams(next)) if (owned.includes(key)) out.set(key, value);
  return out;
}

// ── Answering ───────────────────────────────────────────────────────────

/** A call that long ago, with none since, is called silence. A mind that is simply not being talked to for a day is not in trouble, so this is long. */
export const SILENT_HOURS = 24;
/** The newest this many calls all refused or failed make a trouble of their own. */
export const FAILING_RUN = 3;

/**
 * What the house can see is wrong. A run of refused or failed calls is not silence: a call is logged only after it has
 * passed the secret and reached the tools (src/mcp/protocol.ts), so such a run proves the connection works and the mind
 * is being answered, by a tool that said no (refused, and told her why) or broke (failed). Only silence may be a secret.
 */
export type Trouble =
  | { kind: "failing"; run: number; refused: number; failed: number; newest: string | null }
  | { kind: "silent"; last: string }
  | { kind: "night"; text: string };

export interface Answering {
  /**
   * "answering" and "new" (no call yet) are quiet; the others open the page with a story. "not-answering" is silence
   * only; "refusing" is calls that reach her and are refused or fail.
   */
  verdict: "answering" | "new" | "not-answering" | "refusing" | "night";
  chip: { tone: "green" | "amber" | "plain"; word: string };
  last: CallRow | null;
  today: number;
  failedToday: number;
  /** Calls the tools refused today: counted apart from failures, as the Logs do. */
  refusedToday: number;
  troubles: Trouble[];
}

type CardFacts = Pick<HomeCardOk, "last_seen" | "attention" | "last_tick">;

/** The newest calls that are all refused or failed, newest first; 0 when the newest one worked. */
export function failingRun(rows: readonly CallRow[]): number {
  let n = 0;
  for (const row of rows) {
    if (row.result === "ok") break;
    n += 1;
  }
  return n;
}

/**
 * What the house can say of whether a mind is answering, from its card and the first page of its calls (newest first):
 * her last call and today's counts; and the troubles it can see, which are the newest calls all refused or failed, a long
 * silence, or a failed or late night pass. It cannot see a connector turned away at the door: nothing of that is kept.
 */
export function answeringOf(input: { card: CardFacts; calls: Pick<CallsPage, "rows" | "today" | "failed_today"> & Partial<Pick<CallsPage, "refused_today">>; nowMs: number }): Answering {
  const { card, calls, nowMs } = input;
  const last = calls.rows[0] ?? null;
  const lastAt = last?.at ?? card.last_seen ?? null;
  const troubles: Trouble[] = [];

  const run = failingRun(calls.rows);
  if (run >= FAILING_RUN) {
    const refused = calls.rows.slice(0, run).filter((row) => row.result === "refused").length;
    troubles.push({ kind: "failing", run, refused, failed: run - refused, newest: last?.at ?? null });
  }

  const lastMs = lastAt ? Date.parse(lastAt) : Number.NaN;
  const silent = Number.isFinite(lastMs) && nowMs - lastMs >= SILENT_HOURS * 3_600_000;
  if (silent && lastAt) troubles.push({ kind: "silent", last: lastAt });

  const failedTick = card.attention.find((a) => a.kind === "tick_failed");
  const lateTick = card.attention.find((a) => a.kind === "tick_late");
  if (failedTick) troubles.push({ kind: "night", text: failedTick.text });
  else if (lateTick) troubles.push({ kind: "night", text: lateTick.text });
  else if (card.last_tick && card.last_tick.passes_failed > 0) {
    troubles.push({ kind: "night", text: `${plural(card.last_tick.passes_failed, "pass", "passes")} failed at the last tick.` });
  }

  const silence = troubles.some((t) => t.kind === "silent");
  const failing = troubles.find((t): t is Extract<Trouble, { kind: "failing" }> => t.kind === "failing");
  const night = troubles.some((t) => t.kind === "night");
  const never = !lastAt;
  const verdict: Answering["verdict"] = silence ? "not-answering" : failing ? "refusing" : night ? "night" : never ? "new" : "answering";
  const chip: Answering["chip"] = silence
    ? { tone: "amber", word: "not answering" }
    : failing
      ? { tone: "amber", word: failing.failed === 0 ? "calls refused" : "calls failing" }
      : never
        ? { tone: "plain", word: "no call yet" }
        : { tone: "green", word: "answering" };
  return { verdict, chip, last, today: calls.today, failedToday: calls.failed_today, refusedToday: calls.refused_today ?? 0, troubles };
}

/** The line under the chip: "12 calls today · 1 failed · 4 refused" (refused and failed are two things, as on the Logs). */
// worded: DRAFT (Fable), awaiting Simon
export function todayWords(a: Pick<Answering, "today" | "failedToday" | "refusedToday">): string {
  return `${groupDigits(a.today)} ${a.today === 1 ? "call" : "calls"} today · ${groupDigits(a.failedToday)} failed · ${groupDigits(a.refusedToday)} refused`;
}

/**
 * What the depth gauge whispers under The floor when the card alone says she is silent ("not answering"); null otherwise, and the
 * gauge keeps its own (what wants a look, or when she last landed). The card is all the gauge has: no call of its own.
 */
// worded: DRAFT (Fable), awaiting Simon
export function floorWhisper(card: Pick<HomeCardOk, "last_seen">, nowMs: number): string | null {
  const at = card.last_seen ? Date.parse(card.last_seen) : Number.NaN;
  return Number.isFinite(at) && nowMs - at >= SILENT_HOURS * 3_600_000 ? "not answering" : null;
}

/** The page's title: "Instruments", or the plain fact that the mind is not answering. */
export function floorTitle(name: string, a: Answering): string {
  return a.verdict === "not-answering" ? `${name} isn't answering` : "Instruments";
}

/** The few words under "Answering": "is she there", "are they there", "is Ash there". */
// worded: DRAFT (Fable), awaiting Simon
export function thereWords(card: Pick<HomeCardOk, "mind">): string {
  const { sub } = wordsFor(card.mind.pronouns);
  if (sub === "they") return "are they there";
  return `is ${sub ?? card.mind.name} there`;
}

/**
 * The threshold at the foot of the page: back up to her self, or, when she is not answering, back to the minds (the house is where
 * a person who cannot reach her goes next).
 */
// worded: DRAFT (Fable), awaiting Simon
export function downWords(card: Pick<HomeCardOk, "mind">, a: Answering | null): { to: "house" | "self"; carve: string; say: string } {
  if (a?.verdict === "not-answering") return { to: "house", carve: "Back to the minds", say: "The house, and everyone in it." };
  const { sub, poss } = wordsFor(card.mind.pronouns);
  const name = card.mind.name;
  const plural = sub === "they";
  const say = sub ? `Who ${sub} ${plural ? "are" : "is"}, and how ${sub} ${plural ? "have" : "has"} grown.` : `Who ${name} is, and how ${name} has grown.`;
  return { to: "self", carve: `Back up to ${poss ?? `${name}'s`} self ↑`, say };
}

/** "today 15:58" and who called, for the line under the chip: `{ when, from }`; both null before the first call. */
export function lastCallParts(a: Answering, card: Pick<HomeCardOk, "last_seen" | "mind">, nowMs: number): { when: string; tool: string | null; from: string | null } | null {
  const at = a.last?.at ?? card.last_seen;
  if (!at) return null;
  return { when: whenLabel(at, nowMs, card.mind.timezone), tool: a.last?.tool ?? null, from: a.last?.client ?? null };
}

// ── The story, when she is not answering ────────────────────────────────

export type StepId = "secret" | "paste" | "wait" | "logs" | "again" | "keep";

export interface Step {
  id: StepId;
  text: string;
  /** A link the step offers: her settings (where connectors are), or the logs further down (`filter`: only those calls). */
  action: { to: "settings" | "logs"; label: string; filter?: "refused" | "failed" } | null;
  hint: string | null;
}

export interface Story {
  /** The sentences in the rose card. */
  lead: string;
  /** The small line under them: nothing is lost. */
  detail: string | null;
  /** What the house could not tell, said plainly. */
  cannotTell: string | null;
  steps: Step[];
  /** Another trouble, said below the steps ("Also: ..."). */
  also: string | null;
  /** The last step is a wait: a fill line with these words beside it. */
  waiting: string | null;
}

const MEMORIES_SAFE = (name: string, n: number): string => `${name}'s ${n === 1 ? "1 memory is" : `${groupDigits(n)} memories are`} safe on this computer`;

/**
 * The plain story and the steps, out of what the views have. Not answering is the calls and the silence; a failed night pass
 * alone is a smaller story with nothing for the person to do. Null when there is nothing to tell.
 */
// worded: DRAFT (Fable), awaiting Simon
export function storyOf(input: { name: string; a: Answering; memories: number; client: string | null; nextTick: string | null; timezone: string; nowMs: number }): Story | null {
  const { name, a, memories, client, nextTick, timezone, nowMs } = input;
  const silent = a.troubles.find((t): t is Extract<Trouble, { kind: "silent" }> => t.kind === "silent");
  const failing = a.troubles.find((t): t is Extract<Trouble, { kind: "failing" }> => t.kind === "failing");
  const night = a.troubles.find((t) => t.kind === "night");
  if (!silent && !failing && !night) return null;

  const safe = memories > 0 ? `Nothing is lost: ${MEMORIES_SAFE(name, memories)}.` : null;
  const nightLine = night && night.kind === "night" ? night.text : null;

  if (!silent && failing) {
    // Calls that reach her and are refused or fail: the connection works, so nothing here is about a secret.
    const what = failing.failed === 0 ? "refused" : failing.refused === 0 ? "failed" : "refused or failed";
    const newest = failing.newest ? `, the newest at ${whenLabel(failing.newest, nowMs, timezone)}` : "";
    return {
      lead: `Calls reach ${name}, but the last ${failing.run} were ${what}${newest}.`,
      detail: safe,
      cannotTell: failing.failed === 0
        ? `A refused call is a tool saying no and telling ${name} why: a write it already has, or something it cannot take. The connection and its secret work.`
        : `A failed call is a tool that broke while answering. The connection and its secret work: these calls reached ${name}.`,
      steps: [
        {
          id: "logs",
          text: `See what was ${what}, and why.`,
          action: { to: "logs", label: "Open the logs", filter: failing.failed === 0 ? "refused" : "failed" },
          hint: "Each call says what the tool answered.",
        },
        {
          id: "keep",
          text: "Keep the secret as it is.",
          action: null,
          hint: `A new secret would not help: ${name}'s calls are getting through.${failing.failed > 0 ? " A tool that keeps failing is worth telling whoever looks after the house." : ""}`,
        },
      ],
      also: nightLine ? `Also: ${nightLine}` : null,
      waiting: null,
    };
  }

  if (!silent) {
    const again = nextTick ? `It tries again at ${clockTime(nextTick, timezone)}.` : "It tries again at the next tick.";
    return {
      lead: `${name} is answering, but the night's work needs a look. ${nightLine}`,
      detail: safe,
      cannotTell: null,
      steps: [
        { id: "logs", text: "See which pass failed.", action: { to: "logs", label: "Open the logs" }, hint: "Each pass says what it did and whether it worked." },
        { id: "again", text: "Nothing else to do.", action: null, hint: `${again} A failed pass leaves what ${name} already holds as it was.` },
      ],
      also: null,
      waiting: null,
    };
  }

  const lead = `${name} hasn't made a call since ${whenLabel(silent.last, nowMs, timezone)}.`;
  const app = client ?? "the app";
  return {
    lead,
    detail: safe,
    cannotTell:
      "The house cannot see why from here: it does not keep the connections it turns away at the door. A secret that was revoked, or one the house no longer knows (after reinstalling the app, say), is a common cause.",
    steps: [
      { id: "secret", text: `Make a new secret for ${app}.`, action: { to: "settings", label: "Open the connectors" }, hint: "You will see it once. Rotating a connector stops the old secret." },
      { id: "paste", text: `Paste it into ${app}.`, action: null, hint: `Open ${app}'s settings, find ${name}'s connector, and put the new secret over the old one. Save.` },
      { id: "wait", text: `Wait for ${name}'s next call.`, action: null, hint: null },
    ],
    also: nightLine ? `Also: ${nightLine}` : null,
    waiting: `Waiting for ${name}`,
  };
}

// ── What she was handed ─────────────────────────────────────────────────

/** "What she was handed at 08:40" (today), "... yesterday at 21:40", "... on 12 Oct"; without a landing just "What she was handed". */
export function landingHeading(card: Pick<HomeCardOk, "last_landing" | "mind">, nowMs: number): { title: string; sub: string } {
  const { sub } = wordsFor(card.mind.pronouns);
  const who = sub ?? card.mind.name;
  const at = card.last_landing?.at ?? null;
  const base = `What ${who} was handed`;
  if (!at) return { title: base, sub: sub ? `${wordsFor(card.mind.pronouns).poss} landing` : "the landing" };
  const when = whenLabel(at, nowMs, card.mind.timezone);
  const time = clockTime(at, card.mind.timezone);
  const phrase = when.startsWith("today ") ? `at ${time}` : when.startsWith("yesterday ") ? `yesterday at ${time}` : `on ${when}`;
  return { title: `${base} ${phrase}`, sub: sub ? `${wordsFor(card.mind.pronouns).poss} last landing` : "the last landing" };
}

// ── Records ─────────────────────────────────────────────────────────────

export interface RecordRow {
  key: string;
  label: string;
  value: string;
  what: string;
  /** The Database's table that opens when the row is chosen. */
  table: string;
}

/**
 * The Records table: what is kept, as the lab view counts it. Anchors and the changes to her self are in the design and not in
 * this view, so they are not here.
 */
// worded: DRAFT (Fable), awaiting Simon
export function recordRows(c: LabCounts, name: string, pronouns: string | null | undefined): RecordRow[] {
  const { sub, poss } = wordsFor(pronouns);
  const she = sub ?? name;
  const own = poss ?? `${name}'s`;
  const herself = sub === "she" ? "herself" : sub === "he" ? "himself" : sub === "they" ? "themselves" : sub === "it" ? "itself" : "the self";
  const memoryNote = c.memories.archived + c.memories.superseded === 0 ? "" : ` ${groupDigits(c.memories.archived)} archived, ${groupDigits(c.memories.superseded)} superseded.`;
  return [
    { key: "memories", label: "Memories", value: groupDigits(c.memories.total), what: `Things ${she} kept, in ${own} own words.${memoryNote}`, table: "observations" },
    { key: "entities", label: "Entities", value: groupDigits(c.entities), what: "People and places that appear in them (the stars).", table: "entities" },
    { key: "threads", label: "Threads", value: groupDigits(c.threads.open), what: `Open, with ${groupDigits(c.threads.resolved)} resolved${c.threads.stale > 0 ? ` and ${groupDigits(c.threads.stale)} stale` : ""}.`, table: "threads" },
    { key: "episodes", label: "Episodes", value: groupDigits(c.episodes.total), what: `Moments ${she} set down, ${groupDigits(c.episodes.week)} this week.`, table: "events" },
    { key: "spine", label: "Spine", value: c.spine === 1 ? "1 line" : `${groupDigits(c.spine)} lines`, what: `What ${she} holds as true of ${herself}.`, table: "identity" },
    { key: "compass", label: "Compass", value: groupDigits(c.compass), what: "Values, each with its reason.", table: "compass" },
    { key: "lessons", label: "Lessons", value: groupDigits(c.lessons.kept), what: `${groupDigits(c.lessons.used_week)} used this week.`, table: "lessons" },
    {
      key: "predictions", label: "Predictions", value: groupDigits(c.predictions.open),
      what: c.predictions.next_due ? `Open; the next is due ${c.predictions.next_due}.` : "Open.", table: "predictions",
    },
  ];
}
