/**
 * `when` as the memory layer reads and says it: an ISO time or date turned
 * into parts and instants, the check that a time is not in the future, and
 * the words for a time and its end. Split out of memory/events.ts (Phase 2 D5)
 * so that events.ts and self.ts, which each need it, do not need each other
 * for it.
 */

import type { Env } from "../types";
import { MONTHS } from "../shared/text";
import { clockZone, localDay, mindTimeZone } from "../shared/time";
import { EPISODE_WHEN_UNTIL } from "../voice/episodes";
import {
  HAPPENED_BAD_PRECISION, HAPPENED_ENDS_BEFORE, HAPPENED_FUTURE, HAPPENED_NEEDS_AT, HAPPENED_NOT_REAL, HAPPENED_UNREADABLE,
} from "../voice/memory";
import { dbOf } from "../db";

export type Precision = "minute" | "hour" | "day" | "month" | "year";

export interface WhenPart {
  local: string;           // 'YYYY-MM-DD HH:MM:SS', missing parts filled with the start of the unit
  offset: string | null;   // 'Z' or '+01:00' when the caller wrote one
  precision: Precision;
  hasDay: boolean;
}

const WHEN_FULL = /^(\d{4})(?:-(\d{2})(?:-(\d{2})(?:[T ](\d{2})(?::(\d{2})(?::(\d{2})(?:\.\d+)?)?)?)?)?)?(Z|[+-]\d{2}:?\d{2})?$/;
export const WHEN_TIME = /^(\d{2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:?\d{2})?$/;

export function whenPart(raw: string): WhenPart | null {
  const m = WHEN_FULL.exec(raw);
  if (!m) return null;
  const [, y, mo, d, h, mi, s, offset] = m;
  const precision: Precision = mi !== undefined ? "minute" : h !== undefined ? "hour"
    : d !== undefined ? "day" : mo !== undefined ? "month" : "year";
  return {
    local: `${y}-${mo ?? "01"}-${d ?? "01"} ${h ?? "00"}:${mi ?? "00"}:${s ?? "00"}`,
    offset: offset ?? null,
    precision,
    hasDay: d !== undefined,
  };
}

/**
 * Parse `when`: an ISO time or date ('2026-09-22T15:10', '2026-09-22',
 * '2026-08', '2026'), optionally approximate ('~2026-08'), optionally an
 * interval 'start/end' whose end may be a bare time on the start's day
 * ('2026-09-22T15:10/16:40'). The precision is the start's granularity.
 */
export function parseWhen(raw: string): { start: WhenPart; end: WhenPart | null } | null {
  const [a, b, ...rest] = raw.trim().replace(/^~/, "").split("/");
  if (rest.length) return null;
  const start = whenPart(a.trim());
  if (!start) return null;
  if (b === undefined) return { start, end: null };
  const endRaw = b.trim();
  const t = WHEN_TIME.exec(endRaw);
  if (t) {
    if (!start.hasDay) return null;
    return {
      start,
      end: { local: `${start.local.slice(0, 10)} ${t[1]}:${t[2]}:${t[3] ?? "00"}`, offset: t[4] ?? start.offset, precision: "minute", hasDay: true },
    };
  }
  const end = whenPart(endRaw);
  return end ? { start, end } : null;
}

/**
 * The instant a part names. Postgres does the arithmetic, so a zone's
 * daylight saving is right on either side of the change. With no offset and
 * no tz, a time of day is read in the mind's zone (the date rule's rule 5,
 * round 2 fix 17: "14:30" from a London mind in summer is 14:30 there, where
 * it was read as UTC and kept as 15:30), and a day, a month or a year at
 * midnight UTC, the calendar date it names.
 */
export async function resolvePart(env: Env, part: WhenPart, tz: string | null): Promise<Date> {
  const zone = tz ?? (isCalendarPrecision(part.precision) ? "UTC" : mindTimeZone(env));
  const row = part.offset
    ? await dbOf(env).one(`SELECT ($1::timestamptz) AS at`, [`${part.local}${part.offset}`])
    : await dbOf(env).one(`SELECT ($1::timestamp AT TIME ZONE $2) AS at`, [part.local, zone]);
  const at = row?.at;
  return at instanceof Date ? at : new Date(String(at));
}

/** The precisions that name a calendar date, not a moment: a day, a month, a year, an era. */
export const CALENDAR_PRECISIONS: readonly string[] = ["day", "month", "year", "era"];

export function isCalendarPrecision(precision: string | null | undefined): boolean {
  return precision != null && CALENDAR_PRECISIONS.includes(precision);
}

/**
 * A calendar date kept as one (cross-system audit, 29 Nov 2026: the date rule). A day, a month or a year is a date,
 * not a moment, so it is kept at midnight UTC of the date it names in `tz` (the zone it was given in, or read in), and
 * it reads back as that same date with UTC getters wherever the reader is. Kept at local midnight instead, 2026-09-15
 * given in Europe/London was 2026-09-14 23:00 UTC, and every reader that took the date in UTC said the day before. The
 * affect stream keeps a memory's source_date the same way (affect_origin), and readHappened a relation's.
 */
export function calendarDateOf(at: Date, tz: string | null): Date {
  return new Date(`${localDay(at, tz ?? "UTC")}T00:00:00.000Z`);
}

// A few minutes of grace for clocks that disagree.
const FUTURE_GRACE_MS = 5 * 60 * 1000;

/**
 * A happening, a feeling or a change is in the past. A time after now (a
 * typo'd year) is refused: with mood on felt time it would count as a
 * current, doubly weighted feeling on every tick until the date came round.
 */
export function inTheFuture(at: Date, now = new Date()): boolean {
  return at.getTime() > now.getTime() + FUTURE_GRACE_MS;
}

/** The precisions the CHECK on a happened_precision column takes. */
export const HAPPENED_PRECISIONS = ["minute", "hour", "day", "month", "year", "era"] as const;

/**
 * A row's date as the mind gives it in three fields (a relation's happened_at,
 * happened_until, happened_precision), read the way `when` is: whenPart and
 * resolvePart, a time in the mind's zone unless it carries an offset, a
 * date as the calendar date it names, and not in the
 * future. The precision is the start's granularity unless the mind names one
 * (era, say, for a 1990). Returns the dates, or the sentence that refuses
 * them. Nothing given is all null.
 */
export async function readHappened(
  env: Env,
  given: { at?: unknown; until?: unknown; precision?: unknown },
): Promise<{ at: Date | null; until: Date | null; precision: string | null } | string> {
  const has = (v: unknown) => v !== undefined && v !== null && v !== "";
  if (!has(given.at)) {
    if (has(given.until) || has(given.precision)) return HAPPENED_NEEDS_AT;
    return { at: null, until: null, precision: null };
  }
  const read = async (field: string, v: unknown): Promise<{ date: Date; precision: Precision } | string> => {
    const part = typeof v === "string" ? whenPart(v.trim().replace(/^~/, "")) : null;
    if (!part) return HAPPENED_UNREADABLE(field, String(v));
    try {
      return { date: await resolvePart(env, part, null), precision: part.precision };
    } catch {
      return HAPPENED_NOT_REAL(field, String(v));
    }
  };
  const start = await read("happened_at", given.at);
  if (typeof start === "string") return start;
  if (inTheFuture(start.date)) return HAPPENED_FUTURE(String(given.at));
  let until: Date | null = null;
  if (has(given.until)) {
    const end = await read("happened_until", given.until);
    if (typeof end === "string") return end;
    if (end.date.getTime() < start.date.getTime()) return HAPPENED_ENDS_BEFORE;
    until = end.date;
  }
  let precision: string = start.precision;
  if (has(given.precision)) {
    if (!(HAPPENED_PRECISIONS as readonly unknown[]).includes(given.precision)) return HAPPENED_BAD_PRECISION(String(given.precision));
    precision = given.precision as string;
  }
  return { at: start.date, until, precision };
}

/**
 * The zone a kept time is read back in: the zone it was given in, else, for a calendar date, UTC (it is kept at
 * midnight UTC of the date it names, and no zone moves it), else, for a moment, the mind's (shared/time.ts clockZone).
 */
export function zoneFor(precision: string | null | undefined, tz: string | null): string {
  return tz ?? (isCalendarPrecision(precision) ? "UTC" : clockZone());
}

/** Wall-clock parts of an instant in a zone. */
function wall(d: Date, tz: string): { y: number; mo: number; d: number; hm: string } {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz, year: "numeric", month: "numeric", day: "numeric",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return { y: Number(get("year")), mo: Number(get("month")), d: Number(get("day")), hm: `${get("hour")}:${get("minute")}` };
}

/** '22 Sep 2026 15:10-16:40', 'Sep 2026', '2026', in the zone it was given in (otherwise zoneFor: a date as given, a moment in the mind's zone). */
export function formatWhen(at: Date | null, until: Date | null, precision: Precision | null, given: string | null): string | null {
  if (!at) return null;
  const tz = zoneFor(precision, given);
  const a = wall(at, tz);
  const day = `${a.d} ${MONTHS[a.mo - 1]} ${a.y}`;
  let out = precision === "year" ? `${a.y}` : precision === "month" ? `${MONTHS[a.mo - 1]} ${a.y}`
    : precision === "day" ? day : `${day} ${a.hm}`;
  if (until) {
    const b = wall(until, tz);
    const sameDay = b.y === a.y && b.mo === a.mo && b.d === a.d;
    out += sameDay && (precision === "minute" || precision === "hour") ? `-${b.hm}`
      : EPISODE_WHEN_UNTIL(b.d, MONTHS[b.mo - 1], b.y, precision === "minute" || precision === "hour" ? ` ${b.hm}` : "");
  }
  return out;
}
