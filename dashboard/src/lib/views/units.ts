/**
 * Small words for sizes, durations and moments, shared by the Lab, Settings and System pages. Pure: a clock
 * and a zone are passed in, so tests/dashboard-lab.test.ts can hold them.
 */

import { clockTime, groupDigits, shortDate } from "../format";

/** 0 becomes "0 B", 1536 "1.5 KB", 43_000_000 "41 MB". */
export function bytesLabel(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "unknown size";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const shown = unit === 0 || value >= 10 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${groupDigits(shown)} ${units[unit]}`;
}

/** 38 becomes "38 ms", 1900 "1.9 s", 64_000 "1 min 4 s"; nothing known is "none". */
export function msLabel(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return "none";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 10_000) return `${Math.round(ms / 100) / 10} s`;
  if (ms < 60_000) return `${Math.round(ms / 1000)} s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms - minutes * 60_000) / 1000);
  return seconds === 0 ? `${minutes} min` : `${minutes} min ${seconds} s`;
}

const dayKey = (at: number, timeZone?: string): string => {
  try {
    return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone }).format(at);
  } catch {
    return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
  }
};

/**
 * "today 15:24", "yesterday 21:40", "12 Oct" (or "12 Oct 2025" from another year), in the zone given. The day is the
 * zone's day, so "today" is the mind's today and not the machine's.
 */
export function whenLabel(iso: string | null | undefined, nowMs: number, timeZone?: string): string {
  const at = iso ? Date.parse(iso) : Number.NaN;
  if (!Number.isFinite(at)) return "never";
  const day = dayKey(at, timeZone);
  const today = dayKey(nowMs, timeZone);
  if (day === today) return `today ${clockTime(iso, timeZone)}`;
  if (day === dayKey(nowMs - 86_400_000, timeZone)) return `yesterday ${clockTime(iso, timeZone)}`;
  const date = shortDate(iso);
  return day.slice(0, 4) === today.slice(0, 4) ? date : `${date} ${day.slice(0, 4)}`;
}
