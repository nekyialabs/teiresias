/**
 * Plain words for numbers, times and pronouns ("4 min ago", "three days running", "her"). Pure and deterministic (a clock and a zone are
 * passed in), so tests/dashboard-format.test.ts can hold them.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * 'YYYY-MM-DD' of the day a moment falls on, in the zone given (the machine's own when none, as clockTime). An unknown
 * zone name falls back to the machine's own.
 */
export function dayKey(ms: number, timeZone?: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone }).format(ms);
  } catch {
    return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(ms);
  }
}

/** Whole calendar days from one 'YYYY-MM-DD' to another (a later day is positive). */
export function calendarDaysBetween(from: string, to: string): number {
  const utc = (key: string) => {
    const [y, m, d] = key.split("-").map(Number);
    return Date.UTC(y, m - 1, d);
  };
  return Math.round((utc(to) - utc(from)) / DAY);
}

/**
 * "just now", "4 min ago", "3 hours ago", then calendar days in the zone given: "yesterday" is the day before today
 * there, not the 24 to 47 hours before now (round 2, X3: the rule the mind's own tools keep, getRelativeTime), "2 days
 * ago", then a date. With no zone, UTC's days. A time in the future is "just now".
 */
export function ago(iso: string | null | undefined, nowMs: number, timeZone?: string): string {
  if (!iso) return "never";
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return "never";
  if (!Number.isFinite(nowMs)) return shortDate(iso, timeZone);
  const age = nowMs - at;
  if (age < MINUTE) return "just now";
  if (age < HOUR) return `${Math.floor(age / MINUTE)} min ago`;
  if (age < DAY) {
    const h = Math.floor(age / HOUR);
    return `${h} hour${h === 1 ? "" : "s"} ago`;
  }
  // A day or more: whole calendar days between the two local dates (at least 1: a 25-hour day can hold 24 hours twice).
  const zone = timeZone ?? "UTC";
  const days = Math.max(1, calendarDaysBetween(dayKey(at, zone), dayKey(nowMs, zone)));
  if (days === 1) return "yesterday";
  if (days < 14) return `${days} days ago`;
  return shortDate(iso, timeZone);
}

/**
 * "26 Oct". A moment (a `*_at` stamp) is given its zone, the mind's, and shows the day it fell on there (round 2,
 * dashboard #7: it was the UTC day, so 00:30 in a London summer showed the day before). A calendar date (a day given
 * with no time, kept at midnight UTC) is given no zone: it is shown as given, the same everywhere.
 */
export function shortDate(iso: string | null | undefined, timeZone?: string): string {
  const at = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(at)) return "";
  const [, m, d] = dayKey(at, timeZone ?? "UTC").split("-").map(Number);
  return `${d} ${MONTHS[m - 1]}`;
}

/** "15:30", 24-hour, in the zone given (the machine's own when none). */
export function clockTime(iso: string | null | undefined, timeZone?: string): string {
  if (!iso) return "none yet";
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return "none yet";
  try {
    return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).format(at);
  } catch {
    // A zone name the browser does not know: the machine's own.
    return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);
  }
}

/** 1284 becomes "1,284". */
export function groupDigits(n: number): string {
  return new Intl.NumberFormat("en-GB").format(n);
}

const WORDS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];

/** A small count in words ("three"), a large one in digits. */
export function numberWord(n: number): string {
  return Number.isInteger(n) && n >= 0 && n < WORDS.length ? WORDS[n] : groupDigits(n);
}

/** "three days running", "one day running"; nothing at all for a run of none. */
export function runningDays(days: number): string | null {
  if (!Number.isFinite(days) || days < 1) return null;
  return `${numberWord(days)} day${days === 1 ? "" : "s"} running`;
}

/** "1 memory", "2 memories". */
export function plural(n: number, one: string, many: string): string {
  return `${groupDigits(n)} ${n === 1 ? one : many}`;
}

const POSSESSIVE: Record<string, string> = { she: "her", he: "his", they: "their", it: "its" };

/**
 * "her" from "she/her", "their" from "they/them", "his" from "he/him". The second part is used when it is
 * a possessive we know, else the first part's. Pronouns we do not know give null, and the page says "the".
 */
export function possessiveOf(pronouns: string | null | undefined): string | null {
  if (!pronouns) return null;
  const parts = pronouns.toLowerCase().split(/[\/\s,]+/).filter(Boolean);
  if (parts.length === 0) return null;
  if (parts.length > 1 && ["her", "his", "their", "its"].includes(parts[1])) return parts[1];
  return POSSESSIVE[parts[0]] ?? null;
}

/** "I", "she", ... is not needed; a mind's name is what the page uses. This is only the title-case of a short name. */
export function nameFromSlug(slug: string): string {
  const lower = slug.toLowerCase();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}
