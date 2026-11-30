/**
 * The Lab's first tab, "Instruments" (GET /api/admin/pride/mind/<slug>/lab): the instrument lines with their
 * state, the counts that become the bento, and the last tick's work. Read through the tolerant helpers; the
 * Lab reads and never judges (there is no red: the states are ok, watch and unknown).
 *
 * Pure (tests/dashboard-lab.test.ts).
 */

import { groupDigits, shortDate } from "../format";
import { calendarDate } from "./room";
import { count, countOrNull, flag, list, record, text, textOrNull } from "../normalize";
import { normalizeTick, type Tick } from "./ticks";

export type InstrumentState = "ok" | "watch" | "unknown";

export interface InstrumentLine {
  key: string;
  label: string;
  state: InstrumentState;
  detail: string;
}

export interface WeatherDay {
  day: string;
  /** The feeling word felt most that day; null under three feeling words. */
  word: string | null;
  /** Every feeling word felt that day. */
  readings: number;
  /** How many of them were the day's word; 0 with no word, or from an older server. */
  word_count: number;
  valence: number | null;
}

export interface LabCounts {
  entities: number;
  memories: { total: number; live: number; archived: number; superseded: number };
  threads: { open: number; resolved: number; stale: number };
  episodes: { total: number; week: number };
  spine: number;
  compass: number;
  lessons: { kept: number; used_week: number };
  /** next_due: the next expect_by still to come; overdue, and the oldest of them, apart (absent from an older server: 0, null). */
  predictions: { open: number; next_due: string | null; overdue: number; overdue_since: string | null };
  weather: { days: WeatherDay[]; now: string | null; fronts: number; running_days: number };
  dreams: { dreaming: boolean; model_voice: boolean; total: number; last_date: string | null };
  drives: { count: number; highest: { name: string; level: number } | null };
}

export interface LabView {
  generated_at: string;
  status: string;
  instruments: InstrumentLine[];
  counts: LabCounts;
  last_tick: Tick | null;
  next_tick_expected: string | null;
  tick_every_minutes: number;
  unembedded_note: string | null;
}

const STATES: readonly InstrumentState[] = ["ok", "watch", "unknown"];

function instrumentOf(v: unknown): InstrumentLine | null {
  const i = record(v);
  const key = text(i.key);
  if (!key) return null;
  return {
    key,
    label: text(i.label, key),
    state: (STATES as readonly string[]).includes(i.state as string) ? (i.state as InstrumentState) : "unknown",
    detail: text(i.detail),
  };
}

function dayOf(v: unknown): WeatherDay | null {
  const d = record(v);
  const day = text(d.day);
  return day ? { day, word: textOrNull(d.word), readings: count(d.readings), word_count: count(d.word_count), valence: countOrNull(d.valence) } : null;
}

export function normalizeCounts(v: unknown): LabCounts {
  const c = record(v);
  const mem = record(c.memories);
  const thr = record(c.threads);
  const epi = record(c.episodes);
  const les = record(c.lessons);
  const pre = record(c.predictions);
  const wea = record(c.weather);
  const dre = record(c.dreams);
  const dri = record(c.drives);
  const high = record(dri.highest);
  return {
    entities: count(c.entities),
    memories: { total: count(mem.total), live: count(mem.live), archived: count(mem.archived), superseded: count(mem.superseded) },
    threads: { open: count(thr.open), resolved: count(thr.resolved), stale: count(thr.stale) },
    episodes: { total: count(epi.total), week: count(epi.week) },
    spine: count(c.spine),
    compass: count(c.compass),
    lessons: { kept: count(les.kept), used_week: count(les.used_week) },
    predictions: { open: count(pre.open), next_due: textOrNull(pre.next_due), overdue: count(pre.overdue), overdue_since: textOrNull(pre.overdue_since) },
    weather: {
      days: list(wea.days).map(dayOf).filter((d): d is WeatherDay => d !== null),
      now: textOrNull(wea.now),
      fronts: count(wea.fronts),
      running_days: count(wea.running_days),
    },
    dreams: { dreaming: flag(dre.dreaming), model_voice: flag(dre.model_voice), total: count(dre.total), last_date: textOrNull(dre.last_date) },
    drives: { count: count(dri.count), highest: textOrNull(high.name) ? { name: high.name as string, level: count(high.level) } : null },
  };
}

/** GET .../lab, with every field there. */
export function normalizeLab(v: unknown): LabView {
  const l = record(v);
  return {
    generated_at: text(l.generated_at, new Date(0).toISOString()),
    status: text(l.status),
    instruments: list(l.instruments).map(instrumentOf).filter((i): i is InstrumentLine => i !== null),
    counts: normalizeCounts(l.counts),
    last_tick: normalizeTick(l.last_tick),
    next_tick_expected: textOrNull(l.next_tick_expected),
    tick_every_minutes: count(l.tick_every_minutes, 30),
    unembedded_note: textOrNull(l.unembedded_note),
  };
}

/** The CSS colour of an instrument's dot: a token, never a literal. */
export function stateColour(state: InstrumentState): string {
  return state === "ok" ? "var(--green)" : state === "watch" ? "var(--amber)" : "var(--text-3)";
}

/** The word beside the dot, for a screen reader (colour alone says nothing). */
export function stateWord(state: InstrumentState): string {
  return state === "ok" ? "all well" : state === "watch" ? "worth a look" : "not read";
}

/** The chip at the head of the instruments: "all well" or "2 to look at"; the server's own words, or ours when it gave none. */
export function statusWords(view: LabView): string {
  if (view.status) return view.status;
  const watching = view.instruments.filter((i) => i.state === "watch").length;
  return watching === 0 ? "all well" : `${watching} to look at`;
}

/** How strong a weather day's box is: 0.35 for the coolest reading to 1 for the warmest (valence runs -1 to 1); a day with no reading has none. */
export function dayStrength(day: WeatherDay): number | null {
  if (day.word === null) return null;
  if (day.valence === null) return 0.55;
  const v = Math.max(-1, Math.min(1, day.valence));
  return Math.round((0.35 + 0.65 * ((v + 1) / 2)) * 100) / 100;
}

// worded: Simon, 30 Nov 2026 (from Fable's draft)
/** A weather day for a tooltip and a screen reader: "easy (4 of 9 feeling words)" or "no reading". */
export function dayTitle(day: WeatherDay): string {
  const counted = day.word && day.word_count > 0 ? ` (${day.word_count} of ${day.readings} feeling word${day.readings === 1 ? "" : "s"})` : "";
  return `${day.day}: ${day.word ?? "no reading"}${counted}`;
}

/** The table a count links to in the Database tab. */
export const COUNT_TABLE = {
  entities: "entities",
  memories: "observations",
  threads: "threads",
  episodes: "events",
  spine: "identity",
  compass: "compass",
  lessons: "lessons",
  predictions: "predictions",
} as const;

/** "Last night's work" when the tick ran in the night window, else "The latest tick's work" (the daemon ticks all day). */
export function tickHeading(tick: Tick): string {
  return tick.night ? "Last night's work" : "The latest tick's work";
}

// ── The bento ───────────────────────────────────────────────────────────

export interface CountCard {
  key: string;
  label: string;
  value: string;
  sub: string;
  /** The table in the Database tab that the card opens. */
  table: string;
}

/** The counts that open a table, with the plain line under each. */
export function countCards(c: LabCounts): CountCard[] {
  const n = groupDigits;
  const memoryNote = c.memories.archived + c.memories.superseded === 0 ? "all live" : `${n(c.memories.archived)} archived · ${n(c.memories.superseded)} superseded`;
  return [
    { key: "entities", label: "Entities", value: n(c.entities), sub: "people, places, ideas", table: COUNT_TABLE.entities },
    { key: "memories", label: "Memories", value: n(c.memories.total), sub: memoryNote, table: COUNT_TABLE.memories },
    { key: "threads", label: "Threads", value: n(c.threads.open), sub: `open · ${n(c.threads.resolved)} resolved${c.threads.stale > 0 ? ` · ${n(c.threads.stale)} stale` : ""}`, table: COUNT_TABLE.threads },
    { key: "episodes", label: "Episodes", value: n(c.episodes.total), sub: `${n(c.episodes.week)} in 7 days`, table: COUNT_TABLE.episodes },
    { key: "spine", label: "Spine", value: n(c.spine), sub: "held as true of the self", table: COUNT_TABLE.spine },
    { key: "compass", label: "Compass", value: n(c.compass), sub: "values, with reasons kept", table: COUNT_TABLE.compass },
    { key: "lessons", label: "Lessons", value: n(c.lessons.kept), sub: `${n(c.lessons.used_week)} used in 7 days`, table: COUNT_TABLE.lessons },
    {
      key: "predictions", label: "Predictions", value: n(c.predictions.open),
      sub: ["open", ...predictionDates(c.predictions)].join(" · "),
      table: COUNT_TABLE.predictions,
    },
  ];
}

/**
 * What the open predictions wait on, apart: the overdue ("2 overdue since 3 Nov") and the next still
 * to come ("next due 2 Dec"). An overdue one is never said as "next due". The dates are calendar
 * days, shown as given.
 */
// worded: Simon, 30 Nov 2026 (from Fable's draft)
export function predictionDates(p: LabCounts["predictions"]): string[] {
  const out: string[] = [];
  if (p.overdue > 0) out.push(`${groupDigits(p.overdue)} overdue${p.overdue_since ? ` since ${shortDate(`${p.overdue_since}T00:00:00Z`)}` : ""}`);
  if (p.next_due) out.push(`next due ${shortDate(`${p.next_due}T00:00:00Z`)}`);
  return out;
}

/** The line under the weather boxes: "14 days · now easy, unhurried · 0 fronts". */
export function weatherCaption(w: LabCounts["weather"]): { days: string; fronts: string } {
  return { days: `${w.days.length || 14} days`, fronts: `${w.fronts} front${w.fronts === 1 ? "" : "s"}` };
}

/** What the Dreams card says: on or off, and why when it is off. */
export function dreamsWords(d: LabCounts["dreams"]): { value: string; sub: string } {
  if (!d.dreaming) return { value: "off", sub: "dreams need search by meaning, which is off" };
  const voice = d.model_voice ? "with a model’s voice" : "in a plain template";
  return { value: groupDigits(d.total), sub: d.total === 0 ? `none yet · ${voice}` : `${voice}${d.last_date ? ` · last ${calendarDate(d.last_date)}` : ""}` };
}

/** What the Drives card says. */
export function drivesWords(d: LabCounts["drives"]): { value: string; sub: string } {
  if (d.count === 0) return { value: "0", sub: "none walked in yet" };
  return { value: groupDigits(d.count), sub: d.highest ? `${d.highest.name} highest` : "walked in" };
}
