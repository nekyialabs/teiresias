import { AsyncLocalStorage } from "node:async_hooks";
import { UNKNOWN_DATE } from "./text";

/**
 * Time-of-day context + relative time formatting.
 *
 * Used in orient + ground rendering to colour the wake-up output with
 * temporal texture (morning, afternoon, etc.) and to display "5m ago"-style
 * timestamps next to notes and journal entries.
 */

export interface TimeContext {
  period: string;
  energy: string;
  textures: string[];
}

/** The night is 22:00 to 05:00 local: the hours the daemon dreams and digests. */
const NIGHT_START_HOUR = 22;
const NIGHT_END_HOUR = 5;
// Dreams are composed in the small hours, not at the start of the night: a
// dream at 22:00 would miss the evening it is made of and show as "last
// night's dream" before bed (review, 27 Sep). 01:00 is when minds dreamed
// under the old UTC key in summer, so nothing moves for them; it now holds
// in winter and in every mind's own zone too.
const DREAM_FROM_HOUR = 1;

/** True in the dreaming hours, DREAM_FROM_HOUR to NIGHT_END_HOUR, in the mind's zone. */
export function isDreamHour(now: Date, timeZone: string): boolean {
  const h = localParts(now, timeZone).h;
  return h >= DREAM_FROM_HOUR && h < NIGHT_END_HOUR;
}

/**
 * Time-of-day context in a zone (default the house's). The daemon passes the
 * mind's own zone (mindTimeZone) so "night" is the local night, DST included.
 */
export function getTimeOfDayContext(timeZone: string = HOUSE_TZ, now: Date = new Date()): TimeContext {
  const hour = localParts(now, timeZone).h;

  if (hour >= NIGHT_END_HOUR && hour < 10) {
    return { period: "morning", energy: "rising", textures: ["fresh", "possibility", "beginning"] };
  } else if (hour >= 10 && hour < 14) {
    return { period: "midday", energy: "active", textures: ["focused", "momentum", "present"] };
  } else if (hour >= 14 && hour < 18) {
    return { period: "afternoon", energy: "sustained", textures: ["working", "steady", "deep"] };
  } else if (hour >= 18 && hour < NIGHT_START_HOUR) {
    return { period: "evening", energy: "winding down", textures: ["unwinding", "reflective", "intimate"] };
  } else {
    return { period: "night", energy: "quiet", textures: ["hushed", "still", "dreaming"] };
  }
}

/**
 * Whether a moment is in the night, in a zone: the tick's isNight, and the
 * manual run's, in the mind's zone (mindTimeZone). Being told places each of
 * consolidation's moves to the deep by it, at the moment of the move
 * (daemon/night-log.ts, readDeepMoves).
 */
export function isNightAt(timeZone: string, at: Date): boolean {
  return getTimeOfDayContext(timeZone, at).period === "night";
}

const isValidDate = (d: Date): boolean => d instanceof Date && Number.isFinite(d.getTime());

/**
 * How long ago, for a person to read. Under a day it is minutes and hours;
 * from a day on it counts CALENDAR days in the mind's zone (item 19, 25 Oct
 * 2026): "yesterday" is the previous calendar day, not the 24 to 47 hours
 * before now, which was the day before yesterday for any time of day but the
 * evening. `timeZone` is the mind's (mindTimeZone(env)); without it, the house's.
 */
export function getRelativeTime(date: Date, timeZone: string = HOUSE_TZ, now: Date = new Date()): string {
  if (!isValidDate(date)) return UNKNOWN_DATE;
  const diffMs = now.getTime() - date.getTime();
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMs / 3600000);

  if (diffMins < 1) return "just now";
  if (diffMins < 60) return `${diffMins}m ago`;
  if (diffHours < 24) return `${diffHours}h ago`;
  // A day or more: whole calendar days between the two local dates (at least 1: a 25-hour day can hold 24 hours twice).
  const diffDays = Math.max(1, calendarDaysBetween(localDay(date, timeZone), localDay(now, timeZone)));
  if (diffDays === 1) return "yesterday";
  if (diffDays < 7) return `${diffDays} days ago`;
  return date.toLocaleDateString("en-GB", { month: "short", day: "numeric", timeZone });
}

/**
 * How the short "how long since" strings are written. The four wordings were
 * written apart and differ in what they round, where they switch unit and
 * whether they carry "ago"; each is kept, by name, so one owner reproduces
 * all of them:
 *
 *  - "words": the mood cloud's "just now", "40m ago", "2h ago" (to 72 hours), "3d ago"; floors, never negative.
 *  - "bare": mind_health's "40m", "5h", "3d": the largest whole unit, no "ago", never negative.
 *  - "gauge": drive_state's history "3m ago", "2.5h ago" (to 48 hours), "4d ago"; rounds, never negative.
 *  - "nearest": the subconscious line's "40m ago" / "3h ago" in mind_health and telemetry; rounds to the nearest
 *    minute or hour, and keeps a negative age as it is.
 */
export type AgeStyle = "words" | "bare" | "gauge" | "nearest";

// ---------------------------------------------------------------------------
// Clock times for the v2 readers (phase 3 step 10), in the mind's zone.
//
// One clock (round 2, phase 5, fix 17; cross-system X4, 29 Nov 2026): these were always the house's zone, London,
// whatever the mind's. A New York mind's memory of 23:30 on 1 July was "2 Jul" in every tool reply, beside a dashboard
// and a night that said 1 July. Each helper now takes a zone, and with none given reads the clock the call runs under:
// withMindClock sets it to the mind's zone (MIND_TIMEZONE) for every request (index.ts fetchWith), every tool call
// (mcp/registry.ts) and every tick (daemon/index.ts processSubconscious). Outside them, it is the house's.
// ---------------------------------------------------------------------------

export const HOUSE_TZ = "Europe/London";
const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const clocks = new AsyncLocalStorage<string>();

/** Runs `fn` on the mind's clock: every day and time said inside it, with no zone given, is in the mind's zone. */
export function withMindClock<T>(env: { MIND_TIMEZONE?: string }, fn: () => T): T {
  return clocks.run(mindTimeZone(env), fn);
}

/** The zone of the clock this runs under: the mind's, inside withMindClock; the house's outside it. */
export function clockZone(): string {
  return clocks.getStore() ?? HOUSE_TZ;
}

function housePart(d: Date, timeZone: string = clockZone()): { y: number; mo: number; d: number; wd: string; hm: string } {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone, weekday: "short", year: "numeric", month: "numeric", day: "numeric",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return { y: Number(get("year")), mo: Number(get("month")), d: Number(get("day")), wd: get("weekday"), hm: `${get("hour")}:${get("minute")}` };
}

/** '19:02' today, '21 Sep 19:02' on another day, '21 Sep 2025 19:02' in another year: in the mind's zone. */
export function formatClock(d: Date, now: Date = new Date(), timeZone: string = clockZone()): string {
  if (!isValidDate(d)) return UNKNOWN_DATE;
  const a = housePart(d, timeZone);
  const n = housePart(now, timeZone);
  if (a.y === n.y && a.mo === n.mo && a.d === n.d) return a.hm;
  return `${a.d} ${SHORT_MONTHS[a.mo - 1]}${a.y === n.y ? "" : ` ${a.y}`} ${a.hm}`;
}

/** 'Tue 23 Sep, 21:40': a landing's own stamp, in the mind's zone. */
export function formatLandingStamp(d: Date, timeZone: string = clockZone()): string {
  if (!isValidDate(d)) return UNKNOWN_DATE;
  const a = housePart(d, timeZone);
  return `${a.wd} ${a.d} ${SHORT_MONTHS[a.mo - 1]}, ${a.hm}`;
}

/** '14 Nov 2025': the day a moment fell on in the mind's zone, for a memory's date. */
export function formatDay(d: Date, timeZone: string = clockZone()): string {
  if (!isValidDate(d)) return UNKNOWN_DATE;
  const a = housePart(d, timeZone);
  return `${a.d} ${SHORT_MONTHS[a.mo - 1]} ${a.y}`;
}

/**
 * A calendar day as the house shows one: '19 Aug' for '2026-08-19', with
 * its year ('19 Aug 2025') when that is not the year of `now` in the mind's
 * zone. The day is the one given, never moved by a zone: a DATE has none.
 */
export function formatCalendarDay(ymd: string, now: Date = new Date(), timeZone: string = clockZone()): string {
  const [y, m, d] = ymd.slice(0, 10).split("-").map(Number);
  return `${d} ${SHORT_MONTHS[m - 1]}${y === housePart(now, timeZone).y ? "" : ` ${y}`}`;
}

/**
 * 'YYYY-MM-DD' of a DATE column as read, or null. Read as text
 * (`col::text`) it is that text. The pg driver turns a DATE it is not told
 * to keep as text into a Date at midnight in this process's zone, so that
 * is read back in the same zone: never toISOString, which gives the UTC
 * day, the day before in British Summer Time.
 */
export function dateOnly(v: unknown): string | null {
  if (v === null || v === undefined || v === "") return null;
  if (v instanceof Date) {
    if (!Number.isFinite(v.getTime())) return null;
    return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, "0")}-${String(v.getDate()).padStart(2, "0")}`;
  }
  const s = String(v).trim();
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
}

/** 'YYYY-MM-DD' of the day a moment falls on in the mind's zone: what a date filter compares. */
export function houseDay(d: Date, timeZone: string = clockZone()): string {
  const a = housePart(d, timeZone);
  return `${a.y}-${String(a.mo).padStart(2, "0")}-${String(a.d).padStart(2, "0")}`;
}

// ---------------------------------------------------------------------------
// A mind's own clock (p4-nightdate): the night and the dream's date follow a
// configured local zone, never UTC and never a fixed offset.
// ---------------------------------------------------------------------------

function localParts(d: Date, timeZone: string): { y: number; mo: number; d: number; h: number; mi: number } {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone, year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(d);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? NaN);
  return { y: get("year"), mo: get("month"), d: get("day"), h: get("hour"), mi: get("minute") };
}

function validZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * The mind's zone: env.MIND_TIMEZONE (a tenant's <SLUG>_MIND_TIMEZONE is
 * resolved into it in tenant.ts), else the house's. An unknown zone name
 * falls back to the house's, loudly, rather than failing the tick.
 */
export function mindTimeZone(env: { MIND_TIMEZONE?: string }): string {
  const tz = env.MIND_TIMEZONE?.trim();
  if (!tz) return HOUSE_TZ;
  if (validZone(tz)) return tz;
  console.error(`[time] MIND_TIMEZONE '${tz}' is not a known zone; using ${HOUSE_TZ}`);
  return HOUSE_TZ;
}

/** 'YYYY-MM-DD' of the local day a moment falls on, in a zone. */
export function localDay(d: Date, timeZone: string): string {
  const a = localParts(d, timeZone);
  return `${a.y}-${String(a.mo).padStart(2, "0")}-${String(a.d).padStart(2, "0")}`;
}

/**
 * 'YYYY-MM-DD HH:MM' of a moment in a zone: the day localDay gives, and the
 * time on it there. The shape toISOString().slice(0, 16) gave, in the zone
 * rather than in UTC.
 */
export function localMinute(d: Date, timeZone: string): string {
  if (!isValidDate(d)) return UNKNOWN_DATE;
  const a = localParts(d, timeZone);
  return `${localDay(d, timeZone)} ${String(a.h).padStart(2, "0")}:${String(a.mi).padStart(2, "0")}`;
}

/** Whole calendar days from one 'YYYY-MM-DD' to another, a later day positive. Pure date arithmetic, no zone. */
export function calendarDaysBetween(from: string, to: string): number {
  const utc = (day: string): number => {
    const [y, m, d] = day.slice(0, 10).split("-").map(Number);
    return Date.UTC(y, m - 1, d);
  };
  return Math.round((utc(to) - utc(from)) / 86_400_000);
}

/** A calendar day moved by n days ('2026-09-27', 1 → '2026-09-28'). Pure date arithmetic, no zone. */
export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/**
 * A dream's dream_date: the local date the mind wakes to. From 22:00 local
 * the night belongs to tomorrow's date; before 22:00 (the small hours, or a
 * forced dream by day) it is today's local date. So a night from 22:00 on
 * the 27th to 05:00 on the 28th is one key, '…-28', whichever hour it dreams.
 */
export function dreamDateFor(now: Date, timeZone: string): string {
  const today = localDay(now, timeZone);
  return localParts(now, timeZone).h >= NIGHT_START_HOUR ? addDays(today, 1) : today;
}

/**
 * The key of a night, for the counters that reset "each night" (name pass, cue hubs, cue passages): the same date a dream
 * of the moment would carry. 23:30 on the 27th and 01:30 on the 28th are one night, '…-28'; 22:00 on the 28th is the next.
 * Not localDay, which turns over at midnight, in the middle of the night.
 */
export const nightDateFor = dreamDateFor;

/**
 * The oldest dream_date that still counts as "last night's dream" for a
 * landing: yesterday, in the mind's zone. Orient binds it rather than using
 * the database server's CURRENT_DATE.
 */
export function lastNightFloor(now: Date, timeZone: string): string {
  return addDays(localDay(now, timeZone), -1);
}
