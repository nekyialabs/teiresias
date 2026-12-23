/**
 * What the Home page says about each mind and about the house, worked out from /api/admin/pride/home.
 * Pure (tests/dashboard-home.test.ts): the page only lays these out.
 */

import { ago, clockTime, groupDigits, nameFromSlug, numberWord, plural, runningDays } from "./format";
import type { HomeCard, HomeCardOk, HomeResponse } from "./types";
import { whenLabel } from "./views/units";
import { noWordWhy } from "./noWord";

export function isReadable(card: HomeCard): card is HomeCardOk {
  return card.available === true;
}

export function readableCards(home: HomeResponse): HomeCardOk[] {
  return (home.minds ?? []).filter(isReadable);
}

/** How many things want a look on this card; 0 for a mind that could not be read (the card says so itself). */
export function attentionCount(card: HomeCard): number {
  return isReadable(card) ? (card.attention ?? []).length : 0;
}

/** The chip on a card: connected (a call in the last ten minutes), last seen, or not yet seen. Days are the mind's calendar days. */
export function presenceOf(card: HomeCardOk, nowMs: number): { connected: boolean; text: string } {
  if (card.connected) return { connected: true, text: `connected · ${ago(card.last_seen, nowMs, card.mind.timezone)}` };
  if (!card.last_seen) return { connected: false, text: "not seen yet" };
  return { connected: false, text: `last seen ${ago(card.last_seen, nowMs, card.mind.timezone)}` };
}

/** Whether the server said this mind's daemon is late (no tick for two ticks' time: LATE_TICKS, src/http/screens/home.ts). */
const isLate = (card: HomeCardOk): boolean => (card.attention ?? []).some((a) => a.kind === "tick_late");

/**
 * Whether the server said this mind's daemon has never run although its first tick is well past due (tick_never,
 * src/http/screens/home.ts). A mind made a few minutes ago has no tick either, and that is only a tick still to come.
 */
const neverRan = (card: HomeCardOk): boolean => (card.attention ?? []).some((a) => a.kind === "tick_never");

/** The second line under the weather word: "three days running · from 11 feelings". */
export function weatherNote(card: HomeCardOk): string {
  const w = card.weather;
  if (!w?.word) {
    // A failed read or too few feelings is said, as mind_health says it, not as "no reading yet" (issue #19).
    const why = w ? noWordWhy(w) : null;
    return why ? `${why[0].toUpperCase()}${why.slice(1)}` : "No reading yet";
  }
  const parts: string[] = [];
  const run = runningDays(w.running_days);
  if (run) parts.push(run);
  if (w.from_feelings !== null && w.from_feelings !== undefined) parts.push(`from ${plural(w.from_feelings, "feeling", "feelings")}`);
  if (w.stale) parts.push("an older reading");
  return parts.join(" · ");
}

/** "last tick today 15:30 · 0 failed" (the day said, in the mind's zone), or "no tick yet" before the daemon has run. */
export function tickNote(card: HomeCardOk, nowMs: number = Date.now()): string {
  const t = card.last_tick;
  if (!t) return "no tick yet";
  return `last tick ${whenLabel(t.at, nowMs, card.mind.timezone)} · ${t.passes_failed} failed`;
}

/** The line under a card's name: pronouns and zone, the parts that are known. */
export function identityLine(card: HomeCardOk): string {
  return [card.mind.pronouns, card.mind.timezone].filter(Boolean).join(" · ");
}

export interface HouseSummary {
  minds: number;
  connectedNow: number;
  memories: number;
  memoriesToday: number;
  lastTick: string | null;
  failedPasses: number;
  /** Names of the minds whose last tick had a failed pass. */
  failedIn: string[];
  /** Names of the minds whose daemon the server says is late. */
  lateIn: string[];
  /** Readable minds with a tick on record, and the names of those with none (round 2, fix 19; dashboard #10). */
  ticked: number;
  neverTickedIn: string[];
  attention: number;
  /** Minds on the list that could not be read just now. */
  unavailable: number;
}

/** The totals row. Uses the server's totals where it gave them and the cards for the rest (which minds failed). */
export function summarise(home: HomeResponse): HouseSummary {
  const ok = readableCards(home);
  // The server's totals when it gave them; worked out from the cards when it did not.
  const t = home.totals ?? {
    minds: (home.minds ?? []).length,
    connected: ok.filter((c) => c.connected).length,
    memories: ok.reduce((n, c) => n + (c.memories?.total ?? 0), 0),
    memories_today: ok.reduce((n, c) => n + (c.memories?.today ?? 0), 0),
    last_tick: null,
    oldest_last_tick: null,
    attention: ok.reduce((n, c) => n + (c.attention ?? []).length, 0),
  };
  const failed = ok.filter((c) => (c.last_tick?.passes_failed ?? 0) > 0);
  return {
    minds: t.minds,
    connectedNow: t.connected,
    memories: t.memories,
    memoriesToday: t.memories_today,
    // The stalest mind's last tick, so one healthy mind cannot hide a stalled one in the totals.
    lastTick: t.oldest_last_tick ?? t.last_tick,
    failedPasses: failed.reduce((n, c) => n + (c.last_tick?.passes_failed ?? 0), 0),
    failedIn: failed.map((c) => c.mind.name),
    lateIn: ok.filter(isLate).map((c) => c.mind.name),
    ticked: ok.filter((c) => c.last_tick).length,
    neverTickedIn: ok.filter((c) => !c.last_tick).map((c) => c.mind.name),
    attention: t.attention,
    unavailable: (home.minds ?? []).length - ok.length,
  };
}

/** "1 connected now", "none connected now". */
export function connectedNote(s: HouseSummary): string {
  return s.connectedNow === 0 ? "none connected now" : `${groupDigits(s.connectedNow)} connected now`;
}

/** "+27 today", "none today". */
export function todayNote(s: HouseSummary): string {
  return s.memoriesToday === 0 ? "none added today" : `+${groupDigits(s.memoriesToday)} today`;
}

/** Under the last-tick number: which minds had a pass fail, or that all was well. */
export function failureNote(s: HouseSummary): { text: string; bad: boolean } {
  if (s.failedPasses > 0) return { text: `${plural(s.failedPasses, "pass", "passes")} failed (${s.failedIn.join(", ")})`, bad: true };
  return { text: s.lastTick ? "every pass finished" : "no tick yet", bad: false };
}

/** Under the attention number. */
export function attentionNote(s: HouseSummary): string {
  return s.attention === 0 ? "all quiet" : `${s.attention === 1 ? "thing wants" : "things want"} a look`;
}

// ── How the house is: the one plain line at the top of Home, and the words on each mind's card ──

/** A mind that wants you: a card with something to look at, or one the house could not read. */
export function needsYou(card: HomeCard): boolean {
  return isReadable(card) ? (card.attention ?? []).length > 0 : true;
}

/**
 * A new mind: read, nothing on its card, and no tick, landing or call on record yet (round 2, fix 19; dashboard #16). It
 * is not "well": it has not begun.
 */
export function isNew(card: HomeCard): boolean {
  return isReadable(card) && !needsYou(card) && !card.last_tick && !card.last_landing?.at && !card.last_seen;
}

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

function nameOf(card: HomeCard): string {
  return isReadable(card) ? card.mind.name : nameFromSlug(card.slug);
}

/** "Orrin", "Orrin and Ada", "Orrin, Ada and Sam"; with more than three it counts instead of naming. */
function namesOf(cards: HomeCard[]): string {
  const names = cards.map(nameOf);
  if (names.length > 3) return `${cap(numberWord(names.length))} minds`;
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

// worded: DRAFT (Fable), awaiting Simon
/**
 * The house's one line: "One mind is well. Orrin needs you." It says how many are well and who wants a look (a mind with
 * something on its card, or one the house could not read). Nothing for a house with no minds but a plain sentence.
 */
export function houseLine(home: HomeResponse): string {
  const cards = home.minds ?? [];
  if (cards.length === 0) return "No mind lives here yet.";
  const need = cards.filter(needsYou);
  const fresh = cards.filter(isNew);
  const well = cards.length - need.length - fresh.length;
  const isNewSaid = fresh.length ? `${namesOf(fresh)} ${fresh.length === 1 ? "is" : "are"} new.` : "";
  const ask = need.length ? `${namesOf(need)} ${need.length === 1 ? "needs" : "need"} you.` : "";
  const wellSaid = well === 0 ? ""
    : need.length === 0 && fresh.length === 0 ? (cards.length === 1 ? `${nameOf(cards[0])} is well.` : "Every mind is well.")
    : `${cap(numberWord(well))} ${well === 1 ? "mind is" : "minds are"} well.`;
  return [wellSaid, isNewSaid, ask].filter(Boolean).join(" ");
}

/** "The house · Tuesday 17 Nov · 16:02", in the zone given (the machine's own when none). */
export function houseKicker(nowMs: number, timeZone?: string): string {
  const day = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "short", timeZone }).format(nowMs);
  return `The house · ${day.replace(",", "")} · ${clockTime(new Date(nowMs).toISOString(), timeZone)}`;
}

/** The right action on a mind's card: its Self, or, when it wants you, what happened. */
export function cardAction(card: HomeCardOk): { label: string; to: "self" | "floor"; urgent: boolean } {
  return needsYou(card) ? { label: "See what happened", to: "floor", urgent: true } : { label: `Go to ${card.mind.name}`, to: "self", urgent: false };
}

/** The line under the weather word: "answering · landed today 08:40 · 162 memories", or what wants a look, in its own words. */
export function cardLine(card: HomeCardOk, nowMs: number): string {
  if ((card.attention ?? []).length > 0) return card.attention.map((a) => a.text).join(" ");
  const parts: string[] = [card.connected ? "answering" : presenceOf(card, nowMs).text];
  // With its day (round 2, dashboard #8): a landing five days ago was "landed 08:40".
  if (card.last_landing?.at) parts.push(`landed ${whenLabel(card.last_landing.at, nowMs, card.mind.timezone)}`);
  parts.push(plural(card.memories?.total ?? 0, "memory", "memories"));
  return parts.join(" · ");
}

/** The straw card under the minds while an update waits: "Teiresias 1.1.0 is out." and the first thing it says. */
export function updateLine(release: { version: string; notes: readonly string[] } | null): { head: string; rest: string } | null {
  if (!release) return null;
  return { head: `Teiresias ${release.version} is out.`, rest: release.notes[0] ?? "" };
}

// ── The status strip: the few numbers a glance needs, under the words (each with its tone in words too) ──

export type FactTone = "ok" | "bad" | "plain";

export interface Fact {
  label: string;
  value: string;
  /** Said beside the value; for a bad tone it says what is wrong, so colour is never the only sign. */
  note: string | null;
  tone: FactTone;
}

/**
 * A mind's card: last tick, needs a look, memories in 7 days, threads open. The card speaks in one zone, the mind's, as
 * its other lines do; a time is given its day ("today 15:30", "yesterday 21:40", "26 Nov"), and a late tick is not in
 * the "ok" tone (round 2, dashboard #8: a tick three days old read "15:30", ok).
 */
export function cardFacts(card: HomeCardOk, nowMs: number = Date.now()): Fact[] {
  const t = card.last_tick;
  const failed = t?.passes_failed ?? 0;
  const look = (card.attention ?? []).length;
  const late = t !== null && t !== undefined && isLate(card);
  return [
    {
      label: "Last tick",
      value: t ? whenLabel(t.at, nowMs, card.mind.timezone) : "none",
      // No tick is a fault only once the server says it is overdue. Before that it is "no tick yet", plain, also when the
      // mind has already landed: the first call comes minutes after the place is made, the first tick up to half an hour.
      note: !t ? (neverRan(card) ? "never ran" : "no tick yet") : failed > 0 ? `${plural(failed, "pass", "passes")} failed` : late ? "late" : null,
      tone: !t ? (neverRan(card) ? "bad" : "plain") : failed > 0 || late ? "bad" : "ok",
    },
    { label: "Needs a look", value: groupDigits(look), note: look > 0 ? "said above" : null, tone: look > 0 ? "bad" : "ok" },
    { label: "In 7 days", value: groupDigits(card.memories?.week ?? 0), note: null, tone: "plain" },
    { label: "Threads open", value: groupDigits(card.threads_open ?? 0), note: null, tone: "plain" },
  ];
}

/**
 * The house, under the plain line: minds (and how many answer), memories (and today), when every mind had ticked by,
 * needs a look. The tick is given its day in the zone given (the machine's own when none), and a late one is not "ok".
 */
export function houseFacts(s: HouseSummary, nowMs: number = Date.now(), timeZone?: string): Fact[] {
  const fail = failureNote(s);
  const late = !fail.bad && s.lateIn.length > 0;
  // A mind with no tick is not "ticked by" (round 2, fix 19; dashboard #10): the strip says how many did, and who has not.
  const never = s.neverTickedIn;
  const tickLabel = s.minds <= 1 || s.ticked === 0 ? "Last tick" : never.length ? `${s.ticked} of ${s.minds} minds ticked by` : "Every mind ticked by";
  const neverNote = never.length ? `${never.length > 3 ? `${never.length} minds` : never.join(", ")} ${never.length === 1 ? "hasn't" : "haven't"} ticked yet` : null;
  return [
    { label: "Minds", value: groupDigits(s.minds), note: connectedNote(s), tone: "plain" },
    { label: "Memories", value: groupDigits(s.memories), note: todayNote(s), tone: "plain" },
    {
      label: tickLabel,
      value: s.lastTick ? whenLabel(s.lastTick, nowMs, timeZone) : "none",
      note: late ? `late (${s.lateIn.join(", ")})` : fail.bad ? fail.text : neverNote ?? fail.text,
      tone: fail.bad || late ? "bad" : never.length || !s.lastTick ? "plain" : "ok",
    },
    { label: "Needs a look", value: groupDigits(s.attention), note: attentionNote(s), tone: s.attention > 0 ? "bad" : "ok" },
  ];
}
