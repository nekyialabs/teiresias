/**
 * "Offers waiting": one definition, read by orient (through the tick's
 * snapshot), ritual_tend, the Room and the Me page (audit 3 finding 8,
 * audit 4; fix plan PR 8).
 *
 * An offer is waiting when it counts toward a cap (pending, not held by a
 * closed entity: countsTowardCapSql) and ritual_tend would show it. Night
 * links, drafted lessons and commitments are shown only while the mind's
 * switch for them is on, so with the switch off they are not waiting: they
 * are kept, unshown and uncounted, and come back if it is switched on again.
 * Before, orient and the dashboard counted them while tend showed them
 * nowhere, and the Room and Me counted held offers too.
 *
 * They fill no pending cap either. The shared cap (daemon/proposals.ts
 * sharedPendingCount) leaves out these kinds, which keep caps of their own,
 * and those passes run only while their switch is on.
 */

import type { Env } from "../types";
import { dbOf } from "../db";
import { countsTowardCapSql } from "../shared/held-proposals";
import { readMindFlag } from "../shared/mind-settings";
import { COMMITMENT_KIND, LESSON_KIND, LINK_KIND } from "../daemon/proposals";
import { readNightLinksMode } from "../daemon/night-links";
import { readCommitmentMode } from "../daemon/commitments";

/** The offer kinds tend shows only behind a switch, and the switch is not on. A failed read is off (hidden), as tend reads it. */
export async function hiddenOfferKinds(env: Env, opts: { fresh?: boolean } = {}): Promise<string[]> {
  const [links, commitments, lessons] = await Promise.all([
    readNightLinksMode(env, opts),
    readCommitmentMode(env, opts),
    readMindFlag(env, "lesson_proposals").catch(() => false),
  ]);
  const hidden: string[] = [];
  if (links !== "on") hidden.push(LINK_KIND);
  if (commitments !== "on") hidden.push(COMMITMENT_KIND);
  if (!lessons) hidden.push(LESSON_KIND);
  return hidden;
}

/** The predicate for proposal `dp`: it counts toward a cap and its kind is not hidden. The kinds are constants, never input. */
export function offerWaitingSql(dp: string, hidden: readonly string[]): string {
  const kinds = hidden.filter((k) => /^[a-z_]+$/.test(k));
  return kinds.length
    ? `${countsTowardCapSql(dp)} AND ${dp}.proposal_type NOT IN (${kinds.map((k) => `'${k}'`).join(", ")})`
    : countsTowardCapSql(dp);
}

/**
 * The offers waiting, by kind (proposal_type): the same offers countOffersWaiting counts, so the counts add up to it. The Rising page
 * says what waits by these (round 2, dashboard finding 6): before, it called every one "two memories that look alike".
 */
export async function countOffersWaitingByKind(env: Env, opts: { fresh?: boolean } = {}): Promise<Record<string, number>> {
  const hidden = await hiddenOfferKinds(env, opts);
  const rows = await dbOf(env).many<{ kind: unknown; n: unknown }>(
    `SELECT dp.proposal_type AS kind, COUNT(*) AS n FROM daemon_proposals dp WHERE ${offerWaitingSql("dp", hidden)} GROUP BY dp.proposal_type ORDER BY dp.proposal_type`,
  );
  const out: Record<string, number> = {};
  for (const r of rows) out[String(r.kind)] = Number(r.n ?? 0);
  return out;
}

/** How many offers are waiting for the mind in ritual_tend. */
export async function countOffersWaiting(env: Env, opts: { fresh?: boolean } = {}): Promise<number> {
  const hidden = await hiddenOfferKinds(env, opts);
  const row = await dbOf(env).one<{ n: unknown }>(
    `SELECT COUNT(*) AS n FROM daemon_proposals dp WHERE ${offerWaitingSql("dp", hidden)}`,
  );
  return Number(row?.n ?? 0);
}
