/**
 * The words and measures of a mind's Now (level 2 of the descent): one sentence about the weather, then four margin-labelled
 * sections (Weather, Carrying, Toward, Lately) and the line at the foot that leads down to Rising. The data is the Room view
 * (`GET .../room`, read by lib/views/room.ts); this file only says it. The same page serves the house (a person looking at a
 * mind, in the third person) and a mind looking at itself (the first), and `Who` is the one thing that tells them apart.
 *
 * Pure: no DOM, no React (tests/dashboard-now.test.ts).
 */

import { numberWord, plural, possessiveOf } from "../format";
import { noWordHeadline, noWordSentence } from "../noWord";
import {
  calendarDate, dayLabel, frontLeftOutSentence, frontSentence, latelyMeta, latelyTime, sourceSentence,
  levelPercent, type RoomBeneath, type RoomFeeling, type RoomLately, type RoomThread, type RoomView, type RoomWeatherDay, type RoomWeatherNow,
} from "./room";

/** Who is speaking of whom: a person of a mind (third person) or a mind of itself (first). */
export interface Who {
  you: boolean;
  name: string;
  pronouns: string | null;
}

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** "she", "he", "they" from "she/her"; null when the pronouns are not known (the page then says the name). */
export function subjectOf(pronouns: string | null | undefined): string | null {
  if (!pronouns) return null;
  const first = pronouns.toLowerCase().split(/[\/\s,]+/).filter(Boolean)[0];
  return first && ["she", "he", "they", "it"].includes(first) ? first : null;
}

/** "she" or the mind's name, for a sentence about the mind; "you" in the first person. */
export function she(who: Who): string {
  return who.you ? "you" : subjectOf(who.pronouns) ?? who.name;
}

/** "her", "him", "them" after a word like "for"; the name when the pronouns are not known; "you" in the first person. */
export function her2(who: Who): string {
  if (who.you) return "you";
  const s = subjectOf(who.pronouns);
  return s === "she" ? "her" : s === "he" ? "him" : s === "they" ? "them" : s === "it" ? "it" : who.name;
}

/** "her" or "Wren's", for a thing the mind has; "your" in the first person. */
export function her(who: Who): string {
  return who.you ? "your" : possessiveOf(who.pronouns) ?? `${who.name}'s`;
}

/** The line under "The floor", at the foot of a mind's deep: whether the mind answers, and what it was handed at its last landing. */
export function floorLine(who: Who): string {
  const s = she(who);
  return s === "they" || s === "you"
    ? `Are ${s} answering, and what were ${s} handed when ${s} landed.`
    : `Is ${s} answering, and what was ${s} handed when ${s} landed.`;
}

// ── The first sentence ──────────────────────────────────────────────────

export interface NowSentence {
  /** What comes before the word. */
  lead: string;
  /** The weather word, set apart (it is the one thing in the sentence that is the mind's). Null when there is none. */
  word: string | null;
  /** What comes after. */
  tail: string;
}

// worded: DRAFT (Fable), awaiting Simon
/** "Wren is *worried*, a day now." / "You are *worried*, three days now." / "Wren has no weather yet." */
export function nowSentence(who: Who, now: RoomWeatherNow): NowSentence {
  // A failed read is said, never "no weather yet", which reads as nothing felt (issue #19).
  if (!now.word) return { lead: noWordHeadline(now, who.you, who.name) ?? (who.you ? "You have no weather yet." : `${who.name} has no weather yet.`), word: null, tail: "" };
  const lead = who.you ? "You are " : `${who.name} is `;
  const days = now.running_days;
  const tail = days >= 1 ? `, ${days === 1 ? "a day" : `${numberWord(days)} days`} now.` : ".";
  return { lead, word: now.word, tail };
}

/** The plain text of the sentence, for the tab title and for a test. */
export function nowSentenceText(s: NowSentence): string {
  return `${s.lead}${s.word ?? ""}${s.tail}`;
}

// ── Weather ─────────────────────────────────────────────────────────────

export interface WeatherBar {
  day: string;
  /** 8 to 100: a percent of the tallest day's feeling words (a day with no word is a sliver). */
  height: number;
  tone: "today" | "past" | "none";
  label: string;
  /** Under the bar: the weekday's first letter, or "now" for today (short enough for a phone's narrow bar). */
  tick: string;
  /** The readout when the bar is chosen: "Tue 17 Nov · worried · 4 of 9 feeling words". */
  detail: string;
}

// worded: Simon, 30 Nov 2026 (from Fable's draft)
/** What the bars mean, said once beside them. */
export const WEATHER_KEY = "Each bar is a day; its height is how many feeling words were felt that day. Choose one to see its word.";

// worded: Simon, 30 Nov 2026 (from Fable's draft)
/**
 * How many of the day's feeling words the word was (round 2, dashboard #13: it used to give the day's every reading
 * beside the winning word). From an older server, which sends no word count, nothing is said rather than a wrong count.
 */
function dayCount(d: RoomWeatherDay): string | null {
  const words = (n: number) => `${n} feeling ${n === 1 ? "word" : "words"}`;
  if (d.word === null) return d.readings > 0 ? `${words(d.readings)}, too few to read` : null;
  if (d.word_count <= 0) return null;
  return `${d.word_count} of ${words(d.readings)}`;
}

/** One bar for each of the days the server sent (oldest first); the last is today and is the brightest. Taller means more feeling words that day. */
export function weatherBars(days: RoomWeatherDay[]): WeatherBar[] {
  const most = Math.max(0, ...days.map((d) => d.readings));
  return days.map((d, i) => {
    const today = i === days.length - 1;
    const none = d.word === null;
    const height = none || most === 0 ? 8 : Math.max(16, Math.round((d.readings / most) * 100));
    return {
      day: d.day,
      height,
      tone: today ? "today" : none ? "none" : "past",
      label: `${today ? "today, " : ""}${dayLabel(d.day)}: ${d.word ?? "no reading"}`,
      tick: today ? "now" : dayLabel(d.day).slice(0, 1),
      detail: [today ? `Today, ${dayLabel(d.day)}` : dayLabel(d.day), d.word ?? "no reading", dayCount(d)]
        .filter((x): x is string => x !== null).join(" · "),
    };
  });
}

// worded: DRAFT (Fable), awaiting Simon
/** What the drawing says to a screen reader: every day, oldest first, with its word, and how to read the bars. */
export function weatherDescription(days: RoomWeatherDay[]): string {
  if (days.length === 0) return "No weather has been read in the last days.";
  const each = weatherBars(days).map((b) => b.label).join("; ");
  return `Weather over the last ${days.length === 1 ? "day" : `${numberWord(days.length)} days`}, oldest first. ${each}. Taller bars are days with more feeling words; today is the brightest.`;
}

// worded: DRAFT (Fable), awaiting Simon
/** The sentences under the bars: where the word came from, a standing front, and its texture. */
export function weatherNote(who: Who, now: RoomWeatherNow): string {
  if (!now.word) return noWordSentence(now, who.you) ?? (who.you ? "Nothing has read your mood yet." : "Nothing has read the mood yet.");
  const parts: string[] = [];
  if (now.source === "daemon") {
    const feelings = now.from_feelings === null ? "" : ` from ${plural(now.from_feelings, "feeling", "feelings")}`;
    parts.push(who.you ? `The night read your mood${feelings}. It is not a word you chose.` : `The night read ${her(who)} mood${feelings}; it is not a word ${she(who)} chose.`);
  } else {
    const said = sourceSentence(now, who.name, who.you);
    if (said) parts.push(said);
  }
  const front = frontSentence(now);
  if (front) parts.push(front);
  const leftOut = frontLeftOutSentence(now);
  if (leftOut) parts.push(leftOut);
  if (now.texture) parts.push(`The texture of it: ${now.texture}.`);
  if (now.stale) parts.push("This is an older reading.");
  return parts.join(" ");
}

// ── The section labels ──────────────────────────────────────────────────

export interface NowLabels {
  weather: string;
  carrying: string;
  toward: string;
  drives: string;
  lately: string;
}

// worded: DRAFT (Fable), awaiting Simon
export function nowLabels(who: Who): NowLabels {
  if (who.you) {
    return { weather: "the last fourteen days", carrying: "what you have said you will do", toward: "how you feel about people and things", drives: "what moves you, and how strongly", lately: "the newest things you wrote" };
  }
  return {
    weather: "the last 14 days",
    carrying: `what ${she(who)} means to do`,
    toward: `how ${she(who)} feels about people and things`,
    drives: `what moves ${her2(who)}, and how strongly`,
    lately: "the newest things written",
  };
}

// ── Carrying ────────────────────────────────────────────────────────────

export interface CarryItem {
  id: string;
  /** "a", "b" ... */
  letter: string;
  label: string;
  /** "high · 1 day": how pressing, and how long it has been open. Null when neither is known. */
  side: string | null;
  /** The side is worth the eye: high, urgent or critical. */
  hot: boolean;
  /** "set high, untouched 24 days · waiting on Ada · back 28 Oct", the parts that are known. */
  note: string | null;
}

export interface CarryList {
  items: CarryItem[];
  /** "Five more are open, and not shown here." */
  more: string | null;
  /** What is said when there is nothing open. */
  empty: string | null;
}

const LETTERS = "abcdefghijklmnopqrstuvwxyz";

function ageWords(days: number | null): string | null {
  if (days === null) return null;
  return days < 1 ? "today" : plural(days, "day", "days");
}

function carryItem(t: RoomThread, i: number): CarryItem {
  const p = (t.priority ?? "").toLowerCase();
  const hot = p === "critical" || p === "urgent" || p === "high";
  const side = [hot ? p : null, ageWords(t.age_days)].filter((s): s is string => s !== null).join(" · ");
  // Under thread_areas a high thread untouched three weeks reads as medium, as the mind is told; say what it was set to.
  const decayed = t.stored_priority && t.decayed_from_days != null ? `set ${t.stored_priority}, untouched ${plural(t.decayed_from_days, "day", "days")}` : null;
  const note = [decayed, t.waiting_on ? `waiting on ${t.waiting_on}` : null, t.resurface_at ? `back ${calendarDate(t.resurface_at)}` : null].filter((s): s is string => s !== null).join(" · ");
  return { id: t.id, letter: LETTERS[i] ?? String(i + 1), label: t.label, side: side || null, hot, note: note || null };
}

// worded: DRAFT (Fable), awaiting Simon
export function carryList(who: Who, c: RoomView["carrying"]): CarryList {
  const items = c.threads.map(carryItem);
  if (c.open === 0 && items.length === 0) {
    return { items, more: null, empty: who.you ? "You are carrying nothing just now." : `${who.name} is carrying nothing just now.` };
  }
  const rest = Math.max(0, c.open - items.length);
  const parts: string[] = [];
  if (rest > 0) parts.push(`${capital(numberWord(rest))} more ${rest === 1 ? "is" : "are"} open, and not shown here.`);
  if (c.stale > 0) parts.push(`${capital(numberWord(c.stale))} ${c.stale === 1 ? "has" : "have"} gone untouched for a while.`);
  return { items, more: parts.length ? parts.join(" ") : null, empty: null };
}

// worded: DRAFT (Fable), awaiting Simon
/** The line under the first sentence in the own view: "You are carrying two things." */
export function carryingSaid(who: Who, open: number): string {
  const lead = who.you ? "You are carrying" : `${who.name} is carrying`;
  if (open <= 0) return `${lead} nothing just now.`;
  return `${lead} ${open === 1 ? "one thing" : `${numberWord(open)} things`}.`;
}

// ── Toward ──────────────────────────────────────────────────────────────

export interface Toward {
  /** "Ada" and "worried", set as "Ada, worried." */
  pairs: Array<{ name: string; feeling: string }>;
  empty: string | null;
}

// worded: DRAFT (Fable), awaiting Simon
export function towardOf(who: Who, sit: RoomFeeling[]): Toward {
  const pairs = sit.map((f) => ({ name: f.name, feeling: f.feeling }));
  if (pairs.length > 0) return { pairs, empty: null };
  return { pairs, empty: who.you ? "You have not written down how you feel about anyone yet." : `Nothing is written yet about how ${she(who)} feels about anyone.` };
}

// ── Drives ──────────────────────────────────────────────────────────────

export interface DriveRow {
  name: string;
  /** 0 to 100, for the bar. */
  percent: number;
  /** The mind's own word for how the drive feels at this level; null when it has none for it. */
  feel: string | null;
}

export interface DrivesSaid {
  rows: DriveRow[];
  /** "2 quiet wants are open.", or null when none is. */
  wants: string | null;
  /** Said when the mind has walked in no drive. */
  empty: string | null;
}

/**
 * The drives as the night last read them (`drives` of the room view), or null when there is nothing to show: no gauge at
 * all, or no drive walked in and no quiet want open. A mind with no drives sees no section, as before the redesign.
 */
// worded: DRAFT (Claude), awaiting Simon
export function drivesOf(who: Who, drives: RoomView["drives"]): DrivesSaid | null {
  if (!drives) return null;
  const rows = drives.gauge.map((d) => ({ name: d.name, percent: levelPercent(d.level), feel: d.feel }));
  const wants = drives.open_wants > 0
    ? `${capital(plural(drives.open_wants, "quiet want", "quiet wants"))} ${drives.open_wants === 1 ? "is" : "are"} open.`
    : null;
  if (rows.length === 0 && !wants) return null;
  const empty = rows.length > 0 ? null : who.you ? "You have walked in no drive yet." : "No drive is walked in yet.";
  return { rows, wants, empty };
}

// ── Lately ──────────────────────────────────────────────────────────────

export interface LatelyItem {
  id: string;
  text: string;
  /** "16 Nov", or the hour for something written today. */
  when: string;
  /** "about Ada · warm", "journal · steady". */
  meta: string;
  journal: boolean;
}

export interface LatelyList {
  items: LatelyItem[];
  /** "You hold 162 memories in all." */
  total: string | null;
  empty: string | null;
}

/** The three newest things written, with when and about whom. */
export function latelyOf(who: Who, lately: RoomLately[], memories: number, nowMs: number, tz: string, show = 3): LatelyList {
  const items = lately.slice(0, show).map((l): LatelyItem => ({
    id: `${l.kind}:${l.id}`,
    text: l.text,
    when: latelyTime(l.at, nowMs, tz),
    meta: latelyMeta(l),
    journal: l.kind === "journal",
  }));
  // worded: DRAFT (Fable), awaiting Simon
  const total = memories > 0 ? `${who.you ? "You hold" : `${who.name} holds`} ${plural(memories, "memory", "memories")} in all.` : null;
  return { items, total, empty: items.length === 0 ? (who.you ? "You have written nothing yet." : `${who.name} has written nothing yet.`) : null };
}

// ── The way down ────────────────────────────────────────────────────────

// worded: DRAFT (Fable), awaiting Simon
/** The line under "Rising ↓": how many offers wait, and what came up from the deep; or that nothing is rising. */
export function risingLine(who: Who, b: RoomBeneath): string {
  const parts: string[] = [];
  if (b.offers_waiting > 0) {
    parts.push(`${capital(numberWord(b.offers_waiting))} ${b.offers_waiting === 1 ? "offer waits" : "offers wait"} for ${her2(who)}.`);
  }
  if (b.risen_from_the_deep > 0) parts.push(`${capital(numberWord(b.risen_from_the_deep))} ${b.risen_from_the_deep === 1 ? "has" : "have"} risen from the deep in the last day.`);
  return parts.length ? parts.join(" ") : "Nothing is rising just now.";
}

