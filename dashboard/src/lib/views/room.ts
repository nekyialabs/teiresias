/**
 * The Room, as the dashboard reads it: the shape of `GET .../room` (src/http/screens/room.ts), a reader that
 * tolerates whatever the server leaves out, and the plain words and measures each card is laid out from
 * (the 14-day weather strip, the hour bars of the ledger, a thread's chip, the line under "Beneath").
 * Pure, no DOM and no React: tests/dashboard-room.test.ts holds it.
 */

import { clockTime, dayKey, groupDigits, numberWord, plural, shortDate } from "../format";
import { count, countOrNull, faceOf, flag, list, record, text, textOrNull } from "../normalize";
import type { MindFace, ScreenEnvelope } from "../types";
import { noWordWhy } from "../noWord";

// ── The shape ───────────────────────────────────────────────────────────

export interface RoomWeatherNow {
  word: string | null;
  source: "cloud" | "daemon" | null;
  texture: string | null;
  as_of: string | null;
  stale: boolean;
  from_feelings: number | null;
  running_days: number;
  front: { kind: string; days: number } | null;
  /** Days (YYYY-MM-DD, newest first) the front_coverage floor left out of the front; none with the switch off. */
  frontLeftOut: string[];
  /** The last tick could not read the mood (issue #19); absent from an older server. */
  unavailable?: boolean;
  /** The last reading named no mood: too few feelings (issues #16, #19); absent from an older server. */
  too_few?: boolean;
}

export interface RoomWeatherDay {
  /** The day in the mind's zone, YYYY-MM-DD. */
  day: string;
  /** The feeling word felt most that day; null under three feeling words. */
  word: string | null;
  /** Every feeling word felt that day. */
  readings: number;
  /** How many of them were the day's word; 0 with no word, or from an older server that does not send it. */
  word_count: number;
}

export interface RoomThread {
  id: string;
  kind: string | null;
  /** The priority shown: under thread_areas, a high one untouched three weeks reads as medium, as the mind is told. */
  priority: string | null;
  /** The stored priority and the days untouched, when the shown one decayed from it; null otherwise (or from an older server). */
  stored_priority?: string | null;
  decayed_from_days?: number | null;
  label: string;
  age_days: number | null;
  resurface_at: string | null;
  waiting_on: string | null;
}

export interface RoomFeeling {
  name: string;
  feeling: string;
  intensity: number | null;
  at: string | null;
  feelings: number;
}

export interface RoomDrive {
  name: string;
  /** 0 to 1. */
  level: number;
  feel: string | null;
}

export interface RoomBeneath {
  patterns: number;
  pattern_pairs: Array<{ a: string; b: string; count: number }>;
  offers_waiting: number;
  /** The same offers by kind (proposal_type), adding up to offers_waiting; null from a server before it was sent. */
  offers_by_kind: Record<string, number> | null;
  /** Memories not surfaced in 30+ days, as ritual_tend counts its queue (the wire keeps the older key); null: not read. */
  orphans: number | null;
  risen_from_the_deep: number;
  /** dreaming: a dream can be made (search by meaning is on); model_voice: a model words it, else the plain template. */
  dreams: { dreaming: boolean; model_voice: boolean; last_date: string | null };
}

export interface RoomLately {
  kind: "memory" | "journal";
  id: string;
  at: string | null;
  entity: string | null;
  text: string;
  emotion: string | null;
}

export interface RoomLedger {
  since: string | null;
  calls: number;
  /** 24 buckets, the mind's own hours. */
  by_hour: number[];
  top_tools: Array<{ tool: string; count: number }>;
  last_tick: { at: string; passes: number; passes_failed: number } | null;
  next_tick_expected: string | null;
}

/** GET /api/admin/pride/mind/<slug>/room and GET /api/self/room. */
export interface RoomView extends ScreenEnvelope {
  mind: MindFace & { last_seen: string | null; connected: boolean };
  weather: { now: RoomWeatherNow; days: RoomWeatherDay[] };
  carrying: { open: number; stale: number; threads: RoomThread[] };
  how_they_sit: RoomFeeling[];
  drives: { note: string | null; open_wants: number; gauge: RoomDrive[] } | null;
  beneath: RoomBeneath;
  lately: RoomLately[];
  memories: { total: number; today: number; week: number };
  ledger_today: RoomLedger;
  search_by_meaning: boolean;
}

// ── The reader ──────────────────────────────────────────────────────────

const HOURS = 24;

function nowOf(v: unknown): RoomWeatherNow {
  const w = record(v);
  const front = record(w.front);
  return {
    word: textOrNull(w.word),
    source: w.source === "cloud" || w.source === "daemon" ? w.source : null,
    texture: textOrNull(w.texture),
    as_of: textOrNull(w.as_of),
    stale: flag(w.stale),
    from_feelings: countOrNull(w.from_feelings),
    running_days: count(w.running_days),
    front: textOrNull(front.kind) ? { kind: front.kind as string, days: count(front.days) } : null,
    frontLeftOut: list(w.front_left_out).filter((d): d is string => typeof d === "string"),
    unavailable: flag(w.unavailable),
    too_few: flag(w.too_few),
  };
}

/** The hours of a day, exactly 24 of them: a short list is padded with nothing, a long one is cut. */
export function hoursOf(v: unknown): number[] {
  const given = list(v).map((n) => Math.max(0, count(n)));
  return Array.from({ length: HOURS }, (_, h) => given[h] ?? 0);
}

/** GET .../room, with every field there. */
export function normalizeRoom(v: unknown): RoomView {
  const r = record(v);
  const slug = text(r.slug, text(record(r.mind).slug, "MIND"));
  const mind = record(r.mind);
  const weather = record(r.weather);
  const carrying = record(r.carrying);
  const beneath = record(r.beneath);
  const dreams = record(beneath.dreams);
  const memories = record(r.memories);
  const ledger = record(r.ledger_today);
  const tick = record(ledger.last_tick);
  const drives = r.drives && typeof r.drives === "object" ? record(r.drives) : null;
  return {
    view: "room",
    slug,
    generated_at: text(r.generated_at, new Date(0).toISOString()),
    mind: { ...faceOf(mind, slug), last_seen: textOrNull(mind.last_seen), connected: flag(mind.connected) },
    weather: {
      now: nowOf(weather.now),
      days: list(weather.days).map(record).filter((d) => typeof d.day === "string").map((d) => ({ day: d.day as string, word: textOrNull(d.word), readings: count(d.readings), word_count: count(d.word_count) })),
    },
    carrying: {
      open: count(carrying.open),
      stale: count(carrying.stale),
      threads: list(carrying.threads).map(record).filter((t) => t.id !== undefined && t.id !== null).map((t): RoomThread => ({
        id: String(t.id),
        kind: textOrNull(t.kind),
        priority: textOrNull(t.priority),
        stored_priority: textOrNull(t.stored_priority),
        decayed_from_days: countOrNull(t.decayed_from_days),
        label: text(t.label, "(untitled thread)"),
        age_days: countOrNull(t.age_days),
        resurface_at: textOrNull(t.resurface_at),
        waiting_on: textOrNull(t.waiting_on),
      })),
    },
    how_they_sit: list(r.how_they_sit).map(record).filter((f) => typeof f.name === "string" && f.name !== "").map((f): RoomFeeling => ({
      name: f.name as string,
      feeling: text(f.feeling, "unnamed"),
      intensity: countOrNull(f.intensity),
      at: textOrNull(f.at),
      feelings: count(f.feelings),
    })),
    drives: drives
      ? {
          note: textOrNull(drives.note),
          open_wants: count(drives.open_wants),
          gauge: list(drives.gauge).map(record).filter((d) => typeof d.name === "string" && d.name !== "").map((d): RoomDrive => ({
            name: d.name as string,
            level: Math.min(1, Math.max(0, count(d.level))),
            feel: textOrNull(d.feel),
          })),
        }
      : null,
    beneath: {
      patterns: count(beneath.patterns),
      pattern_pairs: list(beneath.pattern_pairs).map(record).filter((p) => typeof p.a === "string" || typeof p.b === "string").map((p) => ({ a: text(p.a), b: text(p.b), count: count(p.count) })),
      offers_waiting: count(beneath.offers_waiting),
      offers_by_kind: beneath.offers_by_kind === undefined || beneath.offers_by_kind === null ? null
        : Object.fromEntries(Object.entries(record(beneath.offers_by_kind)).map(([k, v]) => [k, count(v)] as const).filter(([, v]) => v > 0)),
      orphans: countOrNull(beneath.orphans),
      risen_from_the_deep: count(beneath.risen_from_the_deep),
      // A server before `dreaming` was sent: read the old way (the voice stood for both).
      dreams: {
        dreaming: dreams.dreaming === undefined ? flag(dreams.model_voice) : flag(dreams.dreaming),
        model_voice: flag(dreams.model_voice), last_date: textOrNull(dreams.last_date),
      },
    },
    lately: list(r.lately).map(record).filter((l) => typeof l.text === "string" && l.text !== "").map((l): RoomLately => ({
      kind: l.kind === "journal" ? "journal" : "memory",
      id: String(l.id ?? ""),
      at: textOrNull(l.at),
      entity: textOrNull(l.entity),
      text: l.text as string,
      emotion: textOrNull(l.emotion),
    })),
    memories: { total: count(memories.total), today: count(memories.today), week: count(memories.week) },
    ledger_today: {
      since: textOrNull(ledger.since),
      calls: count(ledger.calls),
      by_hour: hoursOf(ledger.by_hour),
      top_tools: list(ledger.top_tools).map(record).filter((t) => typeof t.tool === "string").map((t) => ({ tool: t.tool as string, count: count(t.count) })),
      last_tick: textOrNull(tick.at) ? { at: tick.at as string, passes: count(tick.passes), passes_failed: count(tick.passes_failed) } : null,
      next_tick_expected: textOrNull(ledger.next_tick_expected),
    },
    search_by_meaning: flag(r.search_by_meaning),
  };
}

// ── The weather card ────────────────────────────────────────────────────

export type StripTone = "same" | "other" | "none";

export interface StripCell {
  day: string;
  tone: StripTone;
  /** For a screen reader and a tooltip: "Sat 25 Oct: easy" or "Sun 26 Oct: no reading". */
  label: string;
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** "Sat 25 Oct" from a YYYY-MM-DD day (a calendar date, so no zone is involved). */
export function dayLabel(day: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return day;
  const at = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (!Number.isFinite(at.getTime())) return day;
  return `${DAYS[at.getUTCDay()]} ${shortDate(at.toISOString())}`;
}

/**
 * One cell for each of the days (the server sends 14, oldest first): the colour says whether that day's
 * word is the one the mind is in now ("same"), another word ("other"), or that no reading was made ("none").
 */
export function weatherStrip(days: RoomWeatherDay[], nowWord: string | null): StripCell[] {
  return days.map((d) => {
    const tone: StripTone = d.word === null ? "none" : nowWord !== null && sameWord(d.word, nowWord) ? "same" : "other";
    return { day: d.day, tone, label: `${dayLabel(d.day)}: ${d.word ?? "no reading"}` };
  });
}

/** The daemon's daily word ("easy") is the same weather as a cloud's first word ("easy, unhurried"). */
function sameWord(day: string, now: string): boolean {
  const d = day.trim().toLowerCase();
  return now.toLowerCase().split(",").map((w) => w.trim()).includes(d) || d === now.trim().toLowerCase();
}

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** "Three days running.", or null when there is no run to speak of. */
export function runningSentence(days: number): string | null {
  if (!Number.isFinite(days) || days < 1) return null;
  return `${capital(numberWord(days))} ${days === 1 ? "day" : "days"} running.`;
}

/** Where the word comes from, in a sentence. Null when there is no word. */
export function sourceSentence(now: RoomWeatherNow, name: string, you = false): string | null {
  if (!now.word) return null;
  if (now.source === "cloud") return you ? "Your own words, weighted by how often you have used them lately." : `${name}'s own words, weighted by how often ${name} has used them lately.`;
  if (now.source === "daemon") return "The night's reading of the mood, not a word chosen by the mind.";
  return null;
}

/** "a front: dry, 3 days", from a standing weather front. */
export function frontSentence(now: RoomWeatherNow): string | null {
  if (!now.front) return null;
  return `A standing front: ${now.front.kind.replace(/_/g, " ")}, ${plural(now.front.days, "day", "days")}.`;
}

// worded: Simon, 30 Nov 2026 (from Fable's draft)
/**
 * With the front_coverage switch on, the recent days its floor left out of the front, so "no front" is not read as
 * "no weather" (Ghost's review of #12). Null when none were left out.
 */
export function frontLeftOutSentence(now: RoomWeatherNow): string | null {
  const n = now.frontLeftOut.length;
  if (!n) return null;
  return `${n === 1 ? "One recent day" : `${numberWord(n)[0].toUpperCase()}${numberWord(n).slice(1)} recent days`} not counted toward a front: too few of ${n === 1 ? "its" : "their"} feeling words could be read.`;
}

/** The mono line at the foot of the weather card: "from 11 feelings · read 15:30 · an older reading". */
export function weatherFoot(now: RoomWeatherNow, tz: string): string {
  // No word: a failed read or too few feelings is said, as mind_health says it (issue #19).
  if (!now.word) return noWordWhy(now) ?? "no reading yet";
  const parts: string[] = [];
  if (now.from_feelings !== null) parts.push(`from ${plural(now.from_feelings, "feeling", "feelings")}`);
  if (now.as_of) parts.push(`read ${clockTime(now.as_of, tz)}`);
  if (now.stale) parts.push("an older reading");
  return parts.join(" · ") || "a reading";
}

// ── Carrying ────────────────────────────────────────────────────────────

export type ChipToneName = "plain" | "blue" | "amber" | "red";

/** The chip before a thread: its urgency when it has one worth saying, otherwise what kind of thread it is. */
export function threadChip(t: RoomThread): { text: string; tone: ChipToneName } {
  const p = (t.priority ?? "").toLowerCase();
  if (p === "critical" || p === "urgent") return { text: p, tone: "red" };
  if (p === "high") return { text: "high", tone: "amber" };
  return { text: t.kind ?? t.priority ?? "thread", tone: "plain" };
}

/** "open 3 days · set high, untouched 24 days · back 28 Oct · waiting on Ada", the parts that are known. tz: the mind's zone, for the day it comes back. */
export function threadMeta(t: RoomThread, tz?: string): string {
  const parts: string[] = [];
  if (t.age_days !== null) parts.push(t.age_days < 1 ? "opened today" : `open ${plural(t.age_days, "day", "days")}`);
  if (t.stored_priority && t.decayed_from_days != null) parts.push(`set ${t.stored_priority}, untouched ${plural(t.decayed_from_days, "day", "days")}`);
  if (t.resurface_at) parts.push(`back ${shortDate(t.resurface_at, tz)}`);
  if (t.waiting_on) parts.push(`waiting on ${t.waiting_on}`);
  return parts.join(" · ");
}

/** "Carrying · 2 open", with the stale ones named when there are any. */
export function carryingTitle(c: RoomView["carrying"]): string {
  const base = `Carrying · ${groupDigits(c.open)} open`;
  return c.stale > 0 ? `${base} · ${groupDigits(c.stale)} untouched` : base;
}

// ── How they sit, beneath, lately ───────────────────────────────────────

/** "from 2 feelings", the line under a person in "How they sit". */
export function feelingsNote(f: RoomFeeling): string {
  return `from ${plural(f.feelings, "feeling", "feelings")}`;
}

/** A drive's level as a whole percent, for a bar. */
export function levelPercent(level: number): number {
  return Math.round(Math.min(1, Math.max(0, level)) * 100);
}

/** What the "Beneath" card says in the mind's voice: the strongest returning pattern, or that nothing is rising. */
export function beneathVoice(b: RoomBeneath): string {
  const pair = b.pattern_pairs.find((p) => p.a || p.b);
  if (pair) return pair.a && pair.b ? `${pair.a}, and ${pair.b}.` : `${pair.a || pair.b}.`;
  return "Nothing is rising just now.";
}

/** "25 Oct" from a date the server wrote as YYYY-MM-DD or as a full ISO time; the value itself when it is neither. */
export function calendarDate(value: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(value);
  return (m && shortDate(`${m[1]}T00:00:00Z`)) || value;
}

/** "1 pattern returning · 2 offers waiting · last dream 26 Nov (plain template)", the parts that are worth saying. */
export function beneathLine(b: RoomBeneath): string {
  const parts: string[] = [];
  if (b.patterns > 0) parts.push(`${plural(b.patterns, "pattern", "patterns")} returning`);
  if (b.offers_waiting > 0) parts.push(`${plural(b.offers_waiting, "offer", "offers")} waiting`);
  if (b.risen_from_the_deep > 0) parts.push(`${b.risen_from_the_deep} risen from the deep`);
  // worded: Simon, 30 Nov 2026 (from Fable's draft). A count the tick could not read says so, never 0 (round 2, fix 19).
  if (b.orphans === null) parts.push("not surfaced in a month: not read");
  else if (b.orphans > 0) parts.push(`${plural(b.orphans, "memory", "memories")} not surfaced in a month`);
  if (!b.dreams.dreaming) parts.push("no dreams (search by meaning is off)");
  else {
    const voice = b.dreams.model_voice ? "" : " (plain template)";
    parts.push(b.dreams.last_date ? `last dream ${calendarDate(b.dreams.last_date)}${voice}` : `no dream yet${voice}`);
  }
  return parts.join(" · ");
}

/** The time column of "Lately": "15:24" for today, "25 Oct" for another day. */
export function latelyTime(at: string | null, nowMs: number, tz: string): string {
  if (!at) return "";
  const ms = Date.parse(at);
  if (!Number.isFinite(ms)) return "";
  return dayKey(ms, tz) === dayKey(nowMs, tz) ? clockTime(at, tz) : shortDate(at, tz);
}

/** The faint tail of a "Lately" row: "Ada · warm", "journal". */
export function latelyMeta(l: RoomLately): string {
  if (l.kind === "journal") return ["journal", l.emotion].filter(Boolean).join(" · ");
  return [l.entity, l.emotion].filter(Boolean).join(" · ");
}

// ── The ledger ──────────────────────────────────────────────────────────

export interface HourBar {
  hour: number;
  count: number;
  /** 4 to 100, a percent of the busiest hour (an empty hour is a sliver, so the row reads as a row). */
  height: number;
  /** One of the busiest hours: drawn in the action blue. */
  hot: boolean;
}

/** The 24 bars. An hour is "hot" when it holds at least 40% of the busiest hour's calls. */
export function hourBars(byHour: number[]): HourBar[] {
  const hours = hoursOf(byHour);
  const max = Math.max(0, ...hours);
  return hours.map((count, hour) => ({
    hour,
    count,
    height: max === 0 ? 4 : Math.max(4, Math.round((count / max) * 100)),
    hot: max > 0 && count >= max * 0.4,
  }));
}

const hh = (h: number): string => `${String(h % 24).padStart(2, "0")}:00`;

/** "Tool calls per hour today: most between 14:00 and 16:00", from the busiest pair of hours; or that there were none. */
export function ledgerLabel(byHour: number[]): string {
  const hours = hoursOf(byHour);
  const total = hours.reduce((a, b) => a + b, 0);
  if (total === 0) return "Tool calls per hour today: none yet";
  let best = 0;
  let bestSum = -1;
  for (let h = 0; h < HOURS; h += 1) {
    const sum = hours[h] + (hours[h + 1] ?? 0);
    if (sum > bestSum) { bestSum = sum; best = h; }
  }
  // A pair whose second hour is empty is really one hour: say that hour's end.
  const span = (hours[best + 1] ?? 0) === 0 ? 1 : 2;
  return `Tool calls per hour today: most between ${hh(best)} and ${hh(best + span)}`;
}

/** "mind_write 19 · mind_search 3 · active_carry 2". */
export function topToolsLine(tools: RoomLedger["top_tools"]): string {
  return tools.map((t) => `${t.tool} ${groupDigits(t.count)}`).join(" · ");
}

/** "last tick 15:30 · 0 failed of 21", or that there has been none. */
export function tickLine(l: RoomLedger, tz: string): { text: string; bad: boolean } {
  if (!l.last_tick) return { text: "no tick yet", bad: false };
  const t = l.last_tick;
  return { text: `last tick ${clockTime(t.at, tz)} · ${t.passes_failed} failed of ${t.passes}`, bad: t.passes_failed > 0 };
}

// ── Nothing at all ──────────────────────────────────────────────────────

/** A mind with no memory, no weather, no thread and no call yet: the page says so once and does not draw seven empty cards. */
export function isRoomEmpty(r: RoomView): boolean {
  return (
    r.memories.total === 0 &&
    r.weather.now.word === null &&
    r.carrying.open === 0 &&
    r.how_they_sit.length === 0 &&
    r.lately.length === 0 &&
    r.ledger_today.calls === 0
  );
}

// ── The little sky on the Room ──────────────────────────────────────────

export interface TeaserStar { x: number; y: number; r: number; group: number; delay: number }
export interface TeaserLine { a: number; b: number }

/**
 * A small constellation for the card that opens the Sky: the same one every time for the same name, so the
 * card is steady. It is not a picture of this mind's actual stars (those are the Sky's to show). Percent coordinates.
 */
export function constellation(seed: number, stars = 9): { stars: TeaserStar[]; lines: TeaserLine[] } {
  let s = (seed >>> 0) % 2147483647 || 1;
  const rnd = (): number => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
  const out: TeaserStar[] = [];
  const lines: TeaserLine[] = [];
  for (let i = 0; i < stars; i += 1) {
    const star: TeaserStar = { x: 12 + rnd() * 76, y: 14 + rnd() * 62, r: i === 0 ? 7 : 3 + rnd() * 2.5, group: Math.floor(rnd() * 4), delay: rnd() * 4 };
    out.push(star);
    if (i === 0) continue;
    let best = 0;
    let bestD = Infinity;
    for (let j = 0; j < i; j += 1) {
      const d = (out[j].x - star.x) ** 2 + (out[j].y - star.y) ** 2;
      if (d < bestD) { bestD = d; best = j; }
    }
    lines.push({ a: best, b: i });
  }
  return { stars: out, lines };
}
