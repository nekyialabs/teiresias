/**
 * house_notices (0002): what the house changed in a mind's settings, kept until the mind is told.
 *
 * The house (the dashboard's switches, src/minds/switches.ts) writes a notice in the same transaction as the
 * change. The mind's next landing (ritual_orient) reads what is waiting, says it, and only then marks it shown
 * (in landOrient, with everything else a landing writes), so a landing whose text cannot be drawn tells nothing
 * and the next one tells it. Nothing here is the mind's memory: a kind, a subject, two booleans and two times.
 *
 * One notice waits per (kind, subject). A second change before the mind lands updates it; a change back to what
 * the mind last knew removes it, because there is nothing to tell. A notice read at a landing is marked shown
 * only if it is still the revision that was read, so a change made while the landing was being drawn is not
 * marked away unseen.
 */
import { dbOf, type Q } from "../db";
import { errClass } from "../shared/err-class";
import { formatClock } from "../shared/time";
import type { Env } from "../types";
import { HOUSE_NOTICE_HEADING, HOUSE_NOTICE_TAIL, houseNoticeLine } from "../voice/minds";

export interface HouseNotice {
  id: number;
  revision: number;
  kind: string;
  subject: string;
  wasOn: boolean;
  isOn: boolean;
  at: Date;
}

/** Note a change, inside the transaction that made it. */
export async function recordNotice(tx: Q, kind: string, subject: string, wasOn: boolean, isOn: boolean): Promise<void> {
  const pending = await tx.one<{ id: number; was_on: boolean }>(
    `SELECT id, was_on FROM house_notices WHERE kind = $1 AND subject = $2 AND shown_at IS NULL FOR UPDATE`,
    [kind, subject],
  );
  if (!pending) {
    await tx.exec(`INSERT INTO house_notices (kind, subject, was_on, is_on) VALUES ($1, $2, $3, $4)`, [kind, subject, wasOn, isOn]);
    return;
  }
  // Back to what the mind last knew: nothing to tell.
  if (pending.was_on === isOn) {
    await tx.exec(`DELETE FROM house_notices WHERE id = $1`, [pending.id]);
    return;
  }
  await tx.exec(`UPDATE house_notices SET is_on = $2, revision = revision + 1, created_at = NOW() WHERE id = $1`, [pending.id, isOn]);
}

/** What waits to be told, oldest first. Never throws: a landing does not fail for want of this. */
export async function readPendingNotices(env: Env): Promise<HouseNotice[]> {
  try {
    const rows = await dbOf(env).many<{
      id: number | string; revision: number; kind: string; subject: string; was_on: boolean; is_on: boolean; created_at: Date | string;
    }>(`SELECT id, revision, kind, subject, was_on, is_on, created_at FROM house_notices WHERE shown_at IS NULL ORDER BY created_at, id LIMIT 50`);
    return rows.map((r) => ({
      id: Number(r.id), revision: r.revision, kind: r.kind, subject: r.subject, wasOn: r.was_on, isOn: r.is_on, at: new Date(r.created_at),
    }));
  } catch (e) {
    console.error(`[house_notices] not read (${errClass(e)})`);
    return [];
  }
}

/** Mark what this landing said as shown. Never throws. */
export async function markNoticesShown(env: Env, notices: readonly HouseNotice[], landingId: number | null): Promise<void> {
  for (const n of notices) {
    try {
      await dbOf(env).exec(
        `UPDATE house_notices SET shown_at = NOW(), landing_id = $3 WHERE id = $1 AND revision = $2 AND shown_at IS NULL`,
        [n.id, n.revision, landingId],
      );
    } catch (e) {
      console.error(`[house_notices] not marked shown (${errClass(e)})`);
    }
  }
}

/** The block a landing shows for these notices; "" when there are none. */
export function renderHouseNotices(notices: readonly HouseNotice[], now: Date): string {
  if (!notices.length) return "";
  let out = HOUSE_NOTICE_HEADING;
  for (const n of notices) out += houseNoticeLine(n.subject, n.isOn, formatClock(n.at, now), n.kind);
  return `${out}${HOUSE_NOTICE_TAIL}`;
}
