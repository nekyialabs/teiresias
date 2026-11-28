/** How a drive verb moves the levels: the level and event ledger writes, applying a set of nudges, and rendering them. */

import type { Env } from "../../types";
import { receiptedWrite } from "../../memory/receipts";
import { DRIVES_LEVEL_LINE } from "../../voice/drives";
import { type DriveContext, findState } from "./context";
import { clamp, fmt, fmtDelta } from "./format";
import { dbOf, tuples } from "../../db";

/**
 * Persist post-nudge levels as ledger rows. One multi-row INSERT; the rows it
 * changed are the truth about what was written.
 * Returns a warning string when the write came up short, null when clean.
 */
export async function insertSamples(
  env: Env,
  rows: Array<{ drive: string; level: number; content: Record<string, unknown> }>,
  source: string
): Promise<string | null> {
  if (rows.length === 0) return null;
  const binds: unknown[] = [];
  for (const r of rows) {
    binds.push(`drive:${r.drive}`, r.level, JSON.stringify(r.content), source);
  }
  // With a write receipt in play (memory/receipts.ts) the rows go in on a transaction that takes it first:
  // a retried drive_perceive or drive_touch does not move the needle twice.
  const changed = await receiptedWrite(env, (db) => db.exec(`
    INSERT INTO drive_states (state_type, level, content, source)
    VALUES ${tuples(rows.length, 4)}
  `, binds));
  if (changed !== rows.length) {
    console.error(`[drives] sample insert wrote ${changed}/${rows.length} rows (source=${source})`);
    return `only ${changed}/${rows.length} level rows persisted`;
  }
  return null;
}

/**
 * The why-log. Written AFTER samples (see file header for the ordering
 * argument). Failure is caught, de-swallowed to console.error, and returned
 * as a warning so the echo stays honest — except missing-schema, which
 * rethrows to the verb's outer guard.
 */
export async function insertEvent(
  env: Env,
  perception: string,
  deltas: Record<string, number>,
  appraisal?: Record<string, unknown>,
  advisory?: string
): Promise<{ id: number | null; warning: string | null }> {
  try {
    const row = (await dbOf(env).one(`
      INSERT INTO drive_events (perception, appraisal, drive_deltas, advisory)
      VALUES ($1, $2, $3, $4)
      RETURNING id
    `, [perception,
      JSON.stringify(appraisal ?? {}),
      JSON.stringify(deltas),
      advisory ?? null])) as { id: number | string } | null;
    if (!row) {
      return { id: null, warning: "event log insert returned no row — the logbook did NOT record why" };
    }
    return { id: Number(row.id), warning: null };
  } catch (e) {
    console.error(`[drives] event log insert failed: ${e instanceof Error ? e.message : e}`);
    return { id: null, warning: `event log failed: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** One nudge: what we tried, what the body accepted, where the needle sits now. */
interface NudgeResult {
  drive: string;
  display: string;
  before: number;
  applied: number;
  recorded: number;
  level: number;
}

/**
 * Shared nudge path — drive_perceive, quietly_want, want_met, and small_joy
 * all move needles through here (spec §1.4: the want→SEEKING nudge follows
 * the perceive shape). Drives not walked in are skipped silently and listed
 * back to the caller. Applied = signed intensity on the DECAYED level;
 * recorded = post-clamp actual.
 */
export async function applyNudges(
  env: Env,
  ctx: DriveContext,
  nudges: Array<{ drive: string; intensity: number; direction: "up" | "down" }>,
  perception: string,
  source: string,
  appraisal?: Record<string, unknown>
): Promise<{ moved: NudgeResult[]; skipped: string[]; warnings: string[]; eventId: number | null }> {
  const moved: NudgeResult[] = [];
  const skipped: string[] = [];
  for (const n of nudges) {
    const state = findState(ctx, n.drive);
    if (!state) {
      skipped.push(n.drive);
      continue;
    }
    const applied = clamp(n.intensity, 0, 1) * (n.direction === "down" ? -1 : 1);
    const next = clamp(state.level + applied, state.row.floor, state.row.ceiling);
    moved.push({
      drive: state.row.drive,
      display: state.row.display_name || state.row.drive,
      before: state.level,
      applied,
      recorded: next - state.level,
      level: next,
    });
  }

  const warnings: string[] = [];
  let eventId: number | null = null;
  if (moved.length > 0) {
    // Stored levels stay full-precision (rounding the anchor freezes decay).
    const sampleWarn = await insertSamples(
      env,
      moved.map((m) => ({
        drive: m.drive,
        level: m.level,
        content: { applied: m.applied, recorded: m.recorded, perception },
      })),
      source
    );
    if (sampleWarn) warnings.push(sampleWarn);

    const deltas: Record<string, number> = {};
    for (const m of moved) deltas[m.drive] = m.recorded;
    const ev = await insertEvent(env, perception, deltas, appraisal);
    if (ev.warning) warnings.push(ev.warning);
    eventId = ev.id;
  }
  return { moved, skipped, warnings, eventId };
}

export function renderNudgeLines(moved: NudgeResult[]): string {
  return moved
    .map(
      (m) =>
        DRIVES_LEVEL_LINE(m.display.toUpperCase(), fmt(m.before), fmt(m.level), fmtDelta(m.applied), fmtDelta(m.recorded))
    )
    .join("\n");
}
