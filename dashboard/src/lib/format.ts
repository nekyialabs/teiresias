/**
 * Plain words for numbers, times and pronouns ("4 min ago", "three days running", "her"). Pure and deterministic (a clock and a zone are
 * passed in), so tests/dashboard-format.test.ts can hold them.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "just now", "4 min ago", "3 hours ago", "yesterday", "2 days ago", then a date. A time in the future is "just now". */
export function ago(iso: string | null | undefined, nowMs: number): string {
  if (!iso) return "never";
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return "never";
  const age = nowMs - at;
  if (age < MINUTE) return "just now";
  if (age < HOUR) return `${Math.floor(age / MINUTE)} min ago`;
  if (age < DAY) {
    const h = Math.floor(age / HOUR);
    return `${h} hour${h === 1 ? "" : "s"} ago`;
  }
  if (age < 2 * DAY) return "yesterday";
  if (age < 14 * DAY) return `${Math.floor(age / DAY)} days ago`;
  return shortDate(iso);
}

/** "26 Oct" (in UTC, so the same everywhere). */
export function shortDate(iso: string | null | undefined): string {
  const at = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(at)) return "";
  const d = new Date(at);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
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
