/**
 * Reasons never lost, in orient (phase 7 n2; docs/phase7/plan.md N2), behind
 * mind_settings.reasons_kept, off for every mind. With it on, a landing is
 * shown:
 *
 *   Due to check   open predictions whose expect_by has passed, at most
 *                  DUE_SHOWN, oldest date first, each shown once: the same
 *                  statement that picks them stamps due_shown_at (0046), so
 *                  two landings at once never show one twice.
 *                  When DUE_SHOWN were taken, how many more are due and not
 *                  shown yet is said too, "+N more waiting" (Simon, 5 Oct,
 *                  answer 26): the landings after this one show them.
 *                  Nothing resolves a claim but the mind (predict_resolve).
 *
 * The self-change ledger since the last landing is in Since you last landed
 * (orient-reads.ts readChangedSince).
 *
 * Off, nothing here is read and nothing is stamped. Read once per landing in
 * gatherOrient with its other side effects, and never costs the landing.
 */

import type { Env } from "../../types";
import { formatCalendarDay, localDay, mindTimeZone } from "../../shared/time";
import { readMindFlag } from "../../shared/mind-settings";
import { DUE_LINE, DUE_ITEM, DUE_MORE } from "../../voice/orient";
import { oneLine } from "../../shared/text";
import { dbOf } from "../../db";

/** At most this many due claims a landing. */
export const DUE_SHOWN = 3;
/** About this many characters of a due claim. */
const DUE_CHARS = 100;



export interface DueClaim {
  id: number;
  claim: string;
  /** 'YYYY-MM-DD' */
  expectBy: string;
}

export interface OrientReasons {
  due: DueClaim[];
  /** How many more are due and not shown yet, beyond `due`; 0 when fewer than DUE_SHOWN were taken. */
  dueMore: number;
}

/**
 * The open claims due before `today` (the mind's own day) that no landing
 * has shown, at most DUE_SHOWN, oldest date first, stamped shown by the
 * same statement. SKIP LOCKED: a claim another landing is stamping is left
 * to it.
 */
export async function takeDuePredictions(env: Env, today: string): Promise<DueClaim[]> {
  const found = ((await dbOf(env).many(`
    WITH due AS (
      SELECT id FROM predictions
      WHERE status = 'open' AND expect_by IS NOT NULL AND expect_by < $1::date AND due_shown_at IS NULL
      ORDER BY expect_by ASC, id ASC
      LIMIT ${DUE_SHOWN}
      FOR UPDATE SKIP LOCKED
    )
    UPDATE predictions p SET due_shown_at = NOW() FROM due WHERE p.id = due.id
    RETURNING p.id, p.claim, p.expect_by::text AS expect_by
  `, [today]))) as Array<Record<string, unknown>>;
  return found
    .map((r) => ({ id: Number(r.id), claim: String(r.claim), expectBy: String(r.expect_by) }))
    .sort((a, b) => (a.expectBy < b.expectBy ? -1 : a.expectBy > b.expectBy ? 1 : a.id - b.id));
}

/**
 * The same claims, read and not stamped: what a landing's text would say,
 * for a landing that has not happened yet (orient draws its text before it
 * commits anything).
 */
export async function peekDuePredictions(env: Env, today: string): Promise<DueClaim[]> {
  const found = ((await dbOf(env).many(`
    SELECT id, claim, expect_by::text AS expect_by FROM predictions
    WHERE status = 'open' AND expect_by IS NOT NULL AND expect_by < $1::date AND due_shown_at IS NULL
    ORDER BY expect_by ASC, id ASC
    LIMIT ${DUE_SHOWN}
  `, [today]))) as Array<Record<string, unknown>>;
  return found.map((r) => ({ id: Number(r.id), claim: String(r.claim), expectBy: String(r.expect_by) }));
}

/**
 * The open claims due before `today` that no landing has shown yet: read
 * after takeDuePredictions has stamped its own, so they are not among them.
 * A claim another landing is stamping at the same moment may be counted
 * here and shown there.
 */
export async function countDueWaiting(env: Env, today: string): Promise<number> {
  const row = await dbOf(env).one(`
    SELECT COUNT(*) AS n FROM predictions
    WHERE status = 'open' AND expect_by IS NOT NULL AND expect_by < $1::date AND due_shown_at IS NULL
  `, [today]);
  return Number(row?.n ?? 0);
}

/**
 * This landing's reasons, or null with the flag off. With `peek` the claims
 * are read and not stamped shown. A failed read is logged and read as nothing. How many more are waiting is read only when
 * DUE_SHOWN were taken: fewer means none was left (or another landing has
 * them).
 */
export async function readOrientReasons(
  env: Env,
  opts: { now?: Date; peek?: boolean } = {},
): Promise<OrientReasons | null> {
  if (!(await readMindFlag(env, "reasons_kept"))) return null;
  const now = opts.now ?? new Date();
  const today = localDay(now, mindTimeZone(env));
  const due = await (opts.peek ? peekDuePredictions : takeDuePredictions)(env, today).catch((e) => {
    console.error(`orient due predictions not read: ${e instanceof Error ? e.message : e}`);
    return [] as DueClaim[];
  });
  const dueMore = due.length >= DUE_SHOWN
    ? await countDueWaiting(env, today).catch((e) => {
        console.error(`orient due predictions waiting not counted: ${e instanceof Error ? e.message : e}`);
        return 0;
      }).then((n) => (opts.peek ? Math.max(0, n - due.length) : n))
    : 0;
  return { due, dueMore };
}

/** '1 Oct' from '2026-10-01'; '1 Oct 2025' in another year than `now`'s (in the house day). predict lists by the same. */
export function dueDay(ymd: string, now: Date): string {
  return formatCalendarDay(ymd, now);
}

/** "**Due to check:** ...", or null when nothing is due; `more` waiting beyond them is said after them. */
export function dueLine(due: DueClaim[], now = new Date(), more = 0): string | null {
  if (!due.length) return null;
  const items = due.map((p) => DUE_ITEM(p.id, oneLine(p.claim, DUE_CHARS), dueDay(p.expectBy, now))).join(", ");
  return DUE_LINE(`${items}${more > 0 ? DUE_MORE(more) : ""}`, due.length);
}

/**
 * The block orient prints after Conditions (and after Since you last
 * landed): the due claims, followed by a blank line. "" with the flag off or
 * nothing to say.
 */
export function renderOrientReasons(r: OrientReasons | null, now = new Date()): string {
  if (!r) return "";
  const line = dueLine(r.due, now, r.dueMore);
  return line === null ? "" : `${line}\n\n`;
}
