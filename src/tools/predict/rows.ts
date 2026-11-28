/** What the prediction verbs share: the row, the date and overdue readers, and the line a prediction is shown as. */

import type { Env } from "../../types";
import { dateOnly, formatCalendarDay, localDay, mindTimeZone } from "../../shared/time";
import {
  EXPECT_BY, PREDICT_EXPECT_BY_STRING, PREDICT_EXPECT_BY_BAD, PREDICT_CONTESTS, PREDICT_RESOLUTION_NOTE,
} from "../../voice/predict";

export interface PredictionRow {
  id: number | string;
  claim: string;
  expect_by: string | null;
  made_at: string;
  status: string;
  resolved_at: string | null;
  resolution: string | null;
  contested_by: number | string | null;
}

export function parseDateOnly(raw: unknown): { value: string | null; error: string | null } {
  if (raw === undefined || raw === null || raw === "") return { value: null, error: null };
  if (typeof raw !== "string") return { value: null, error: PREDICT_EXPECT_BY_STRING };
  // Postgres `date` parses ISO strings fine; a light shape check catches
  // obvious typos before they hit the DB as a cryptic cast error.
  if (!/^\d{4}-\d{2}-\d{2}/.test(raw.trim())) {
    return { value: null, error: PREDICT_EXPECT_BY_BAD(raw) };
  }
  return { value: raw.trim().slice(0, 10), error: null };
}

/**
 * The columns every read of a claim takes. expect_by is a DATE, read as
 * its own text ('YYYY-MM-DD'): the pg driver would hand it back as a Date
 * at midnight in this process's zone, which printed as a JS date string
 * and was never overdue (tools_v2 report, 5 Oct, point 11).
 */
export const COLUMNS = "id, claim, expect_by::text AS expect_by, made_at, status, resolved_at, resolution, contested_by";

/** When a listing is read: the moment, and the mind's own day then ('YYYY-MM-DD'). */
interface Clock {
  now: Date;
  today: string;
}

export function clockOf(env: Env, now: Date = new Date()): Clock {
  return { now, today: localDay(now, mindTimeZone(env)) };
}

/**
 * Open, and its day has passed in the mind's own day: expect_by is before
 * today, as orient's Due to check reads it (tools/ritual/orient-reasons.ts).
 * A claim is not overdue on the day it is due by. /api/predictions sends
 * it for each row, so the dashboard flags by this rule and no other.
 */
export function isOverdue(row: { status: unknown; expect_by: unknown }, today: string): boolean {
  if (row.status !== "open") return false;
  const by = dateOnly(row.expect_by);
  return by !== null && by < today;
}

export function renderRow(row: PredictionRow, clock: Clock): string {
  const id = Number(row.id);
  const overdue = isOverdue(row, clock.today);
  let line = `#${id} · ${row.status}${overdue ? " ⚑ OVERDUE" : ""} · "${row.claim}"`;
  const by = dateOnly(row.expect_by);
  if (by) line += EXPECT_BY(formatCalendarDay(by, clock.now));
  if (row.contested_by !== null && row.contested_by !== undefined) {
    line += PREDICT_CONTESTS(Number(row.contested_by));
  }
  if (row.resolution) line += PREDICT_RESOLUTION_NOTE(row.resolution);
  return line;
}
