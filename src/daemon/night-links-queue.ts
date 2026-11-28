/**
 * How many link offers the night may make, given how far behind the mind is on them (links rounds 4 and 5). A standing term of the
 * minds: "nothing is piled onto the backlog". The night makes fewer offers, not more, when a mind is behind, and none when its link
 * queue is full.
 *
 * The backlog is the link offers the mind has been offered and not answered (pending, not held by a closed entity: countsTowardCapSql),
 * read as they were before tonight's offers. Its cap is LINK_PENDING_CAP. Until audit 5 (27 Nov 2026) it was every kind of proposal
 * against PROPOSAL_PENDING_CAP (200), which the co-surface pass fills by design: a mind that tended slowly got no night link offers at
 * all once 160 waited, while older and noisier offers held the queue. The allowance falls in a straight line from LINK_OFFER_NIGHTLY
 * with nothing waiting to nothing at the cap, rounded up, so it is LINK_OFFER_NIGHTLY while only a few wait and 0 only when the cap is
 * reached.
 *
 * Nothing here is written. It is read by the observation pass (night-links.ts) and by the memory pairs (night-pairs.ts), which share one
 * allowance and one count of tonight's offers.
 */

import type { Env } from "../types";
import { LINK_OFFER_NIGHTLY, LINK_PENDING_CAP } from "../shared/constants";
import { countsTowardCapSql } from "../shared/held-proposals";
import { LINK_KIND } from "./proposals";
import { dbOf } from "../db";

/** The offers a night may make with `backlog` unanswered link offers waiting before it: LINK_OFFER_NIGHTLY, less in proportion, 0 at LINK_PENDING_CAP. */
export function nightlyOfferLimit(backlog: number): number {
  if (!Number.isFinite(backlog) || backlog <= 0) return LINK_OFFER_NIGHTLY;
  if (backlog >= LINK_PENDING_CAP) return 0;
  return Math.ceil(LINK_OFFER_NIGHTLY * (1 - backlog / LINK_PENDING_CAP));
}

export interface OfferRoom {
  /** Link offers already made tonight (any source). */
  offeredTonight: number;
  /** What tonight may offer in all, by the queue's length: nightlyOfferLimit. */
  limit: number;
  /** Unanswered, unheld link offers now waiting (against LINK_PENDING_CAP). */
  linkPending: number;
  /** The link offers waiting before tonight's. */
  backlog: number;
}

/** Read the room for tonight's offers (mode "on"). `callId` is the night's key (night-links.ts nightCallId). */
export async function readOfferRoom(env: Env, callId: string): Promise<OfferRoom> {
  const db = dbOf(env);
  const offered = await db.one(`SELECT COUNT(*) AS n FROM judgments WHERE pass = 'links' AND call_id = $1 AND rule_did = 'offered'`, [callId]);
  const mine = await db.one(`SELECT COUNT(*) AS n FROM daemon_proposals dp WHERE ${countsTowardCapSql("dp")} AND dp.proposal_type = $1`, [LINK_KIND]);
  const offeredTonight = Number(offered?.n ?? 0);
  const linkPending = Number(mine?.n ?? 0);
  // Tonight's offers are in linkPending already; the allowance is read from the queue as it was before them.
  const backlog = Math.max(0, linkPending - offeredTonight);
  return { offeredTonight, limit: nightlyOfferLimit(backlog), linkPending, backlog };
}

/** Whether another link offer may be made: tonight's allowance and the link queue's own cap both have room. */
export function mayOffer(room: OfferRoom): boolean {
  return room.offeredTonight < room.limit && room.linkPending < LINK_PENDING_CAP;
}
