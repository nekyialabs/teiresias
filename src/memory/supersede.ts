/**
 * Supersede: one observation retired in favour of a newer one (observations.valid_until + superseded_by on the old
 * row, supersedes on the new one), and who decides.
 *
 * A write finds the older observations on the same entity that are about as similar as the model's auto-supersede
 * bar (shared/thresholds.ts autoSupersede, or the mind's own number below). What happens to such a pair:
 *
 *   both at most AUTO_SUPERSEDE_MAX_CHARS   the older one is retired in the write's own transaction. Short facts
 *                                           ("lives in X", then "moved to Y") replace each other.
 *   either one longer                       nothing is retired. The pair is offered to the mind as a "possible
 *                                           supersede" (a daemon_proposals row of kind supersede, from = the older
 *                                           observation, to = the newer), under a cap of its own, to accept
 *                                           (retire the older one) or reject (keep both) in ritual_tend. A rejection
 *                                           is kept as a row, so the pair is never offered again. For long memories
 *                                           written in one voice, similarity measures topic and style, not
 *                                           replacement: before this, one mind lost a third of its memories to it,
 *                                           and search then hid them (mind_search skips superseded rows).
 *
 * The mind's own setting, `auto_supersede` in mind_settings (a JSON value, set by hand like cue_journals):
 *   no row     the model's bar, short facts only (what a mind gets without choosing)
 *   0.9        that number, above 0 up to 1, in place of the model's bar, short facts only
 *   "off"      nothing is retired on its own: every pair at or above the model's bar is offered instead
 *   anything else cannot be read and is treated as "off" (consent first: a bar nobody could read does not retire anything),
 *   and mind_health says so. A read that fails is the same, and is logged.
 *   INSERT INTO mind_settings (key, value) VALUES ('auto_supersede', '"off"')
 *   ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW();
 *
 * The mind alone accepts or rejects an offer (tools/ritual/tend.ts MIND_ONLY_KINDS); an HTTP caller is refused.
 * Nothing here un-retires anything: the rows an earlier version retired are restored only by the mind's own choice.
 */

import type { Env } from "../types";
import type { WriteContext } from "./context";
import { withTx, type Tx } from "./tx";
import { insertProposal } from "./proposals";
import { dbOf } from "../db";
import { readMindSettingJson } from "../shared/mind-settings";
import { errClass } from "../shared/err-class";
import { countsTowardCapSql, proposalHeldSql } from "../shared/held-proposals";
import { AUTO_SUPERSEDE_MAX_CHARS, SUPERSEDE_PENDING_CAP, SUPERSEDE_OFFERS_SHOWN, SUPERSEDE_OFFER_CHARS } from "../shared/constants";
import { SUPERSEDE_KIND } from "../daemon/proposals";
import { formatDay } from "../shared/time";
import { squashSpaces } from "../shared/text";
import {
  SUPERSEDE_REASON, TEND_SUPERSEDES_HEADING, TEND_SUPERSEDES_INTRO, TEND_SUPERSEDE_OFFER, TEND_SUPERSEDE_UNREADABLE,
  TEND_SUPERSEDE_RETIRED, TEND_SUPERSEDE_MOOT, TEND_SUPERSEDE_NEWER_GONE, TEND_NOT_FOUND, TEND_REJECTED, TEND_STILL_PENDING,
} from "../voice/tend";

export const AUTO_SUPERSEDE_KEY = "auto_supersede";

/** What a mind chose about auto-supersede. */
export type AutoSupersede =
  | { mode: "default" }
  | { mode: "bar"; bar: number }
  | { mode: "off" }
  | { mode: "unreadable" };

/** A stored value read as a choice: null (no row) is the default; a number above 0 up to 1 is a bar; "off" is off; anything else is unreadable. */
export function parseAutoSupersede(raw: unknown): AutoSupersede {
  if (raw === null || raw === undefined) return { mode: "default" };
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0 && raw <= 1) return { mode: "bar", bar: raw };
  if (typeof raw === "string" && raw.trim().toLowerCase() === "off") return { mode: "off" };
  return { mode: "unreadable" };
}

/** What this mind chose, read fresh. Never throws: a read that fails is "unreadable", which retires nothing on its own. */
export async function readAutoSupersede(env: Env): Promise<AutoSupersede> {
  try {
    return parseAutoSupersede(await readMindSettingJson<unknown>(env, AUTO_SUPERSEDE_KEY));
  } catch (e) {
    console.error(`[mind_write] auto_supersede not read (${errClass(e)}); nothing is retired on its own for this write`);
    return { mode: "unreadable" };
  }
}

/** The similarity a pair must reach to be retired or offered: the mind's own number, else the embedding model's bar. */
export function supersedeBar(choice: AutoSupersede, modelBar: number): number {
  return choice.mode === "bar" ? choice.bar : modelBar;
}

/** Length in characters (code points), as Postgres char_length counts them, so a check run in the database agrees. */
export function charLength(text: string): number {
  let n = 0;
  for (const _ of text) n++;
  return n;
}

/** Whether a pair that reached the bar is retired on its own: both are short, and the mind has not switched it off. */
export function retiresOnItsOwn(choice: AutoSupersede, newContent: string, oldContent: string): boolean {
  if (choice.mode === "off" || choice.mode === "unreadable") return false;
  return charLength(newContent) <= AUTO_SUPERSEDE_MAX_CHARS && charLength(oldContent) <= AUTO_SUPERSEDE_MAX_CHARS;
}

/**
 * Retire `oldId` in favour of `newId`: valid_until + superseded_by on the old
 * row, then the supersedes back-pointer on the new one. Both or neither
 * (a savepoint inside the caller's transaction). Returns whether it applied;
 * false when the old row was already retired by a concurrent path, or when
 * the update failed (logged).
 */
export async function supersede(tx: Tx, oldId: number, newId: number): Promise<boolean> {
  try {
    return await tx.savepoint(async () => {
      const oldRes = await tx.exec(`
        UPDATE observations SET valid_until = NOW(), superseded_by = $1 WHERE id = $2 AND valid_until IS NULL
      `, [newId, oldId]);
      // The rows it changed say whether the old one was still current.
      if ((oldRes ?? 0) === 0) return false;
      await tx.exec(`UPDATE observations SET supersedes = $1 WHERE id = $2`, [oldId, newId]);
      return true;
    });
  } catch (e) {
    console.error(`[mind_write] supersede update failed for obs ${oldId} -> ${newId} (both halves rolled back): ${e}`);
    return false;
  }
}

// ---------------------------------------------------------------------------
// The offer
// ---------------------------------------------------------------------------

export interface SupersedeOffer {
  oldId: number;
  newId: number;
  entityId: number;
  similarity: number;
  oldLength: number;
  newLength: number;
}

/** What an offer keeps in detail: the figures it was made on, never the words. */
export interface SupersedeDetail {
  similarity: number;
  old_length: number;
  new_length: number;
}

/**
 * Offer a pair to the mind, inside the write's own transaction. False when it was not offered: the queue is at
 * its cap (both stay as they are), or the pair has an offer already, answered or not (a rejection is never
 * asked again), or the insert failed (logged; the write goes on, as the savepoint keeps its transaction alive).
 */
export async function proposeSupersede(tx: Tx, offer: SupersedeOffer): Promise<boolean> {
  try {
    return await tx.savepoint(async () => {
      const before = await tx.one(
        `SELECT 1 AS found FROM daemon_proposals WHERE proposal_type = $1 AND from_obs_id = $2 AND to_obs_id = $3 LIMIT 1`,
        [SUPERSEDE_KIND, offer.oldId, offer.newId],
      );
      if (before) return false;
      // A cap of its own (round 2, X5): the daemon's suggestions under the shared cap never crowd out the mind's corrections.
      const row = await tx.one(
        `SELECT COUNT(*) AS n FROM daemon_proposals dp WHERE ${countsTowardCapSql("dp")} AND dp.proposal_type = $1`, [SUPERSEDE_KIND]);
      const pending = Number(row?.n ?? 0);
      if (pending >= SUPERSEDE_PENDING_CAP) {
        console.log(`[mind_write] supersede offer for obs ${offer.oldId} -> ${offer.newId} not recorded: ${pending} corrections pending >= cap ${SUPERSEDE_PENDING_CAP}; both left in place`);
        return false;
      }
      const detail: SupersedeDetail = { similarity: offer.similarity, old_length: offer.oldLength, new_length: offer.newLength };
      await insertProposal(tx, {
        type: SUPERSEDE_KIND,
        reason: SUPERSEDE_REASON(offer.newId, offer.newLength, offer.oldId, offer.oldLength),
        fromObsId: offer.oldId, toObsId: offer.newId, fromEntityId: offer.entityId, toEntityId: offer.entityId,
        confidence: offer.similarity, detail,
      });
      return true;
    });
  } catch (e) {
    console.error(`[mind_write] could not record supersede offer for obs ${offer.oldId} -> ${offer.newId}: ${e instanceof Error ? e.message : e}`);
    return false;
  }
}

// ---------------------------------------------------------------------------
// ritual_tend: the list, accept and reject
// ---------------------------------------------------------------------------

/** The words of a memory to show: one line, cut at SUPERSEDE_OFFER_CHARS. */
function shown(content: string): string {
  const one = squashSpaces(content);
  const chars = Array.from(one);
  return chars.length > SUPERSEDE_OFFER_CHARS ? `${chars.slice(0, SUPERSEDE_OFFER_CHARS).join("")}...` : one;
}

const dayOf = (v: unknown): string => (v instanceof Date ? formatDay(v) : v == null ? "an unknown day" : formatDay(new Date(String(v))));

/** The section for ritual_tend: count and text, or 0 and "" when none is pending (or held by a closed entity). */
export async function supersedeOffersSection(env: Env): Promise<{ count: number; text: string }> {
  const rows = await dbOf(env).many(`
    SELECT dp.id, dp.reason, dp.confidence, dp.from_obs_id, dp.to_obs_id,
           oa.content AS content_a, oa.added_at AS added_a, ob.content AS content_b, ob.added_at AS added_b
    FROM daemon_proposals dp
    LEFT JOIN observations oa ON oa.id = dp.from_obs_id
    LEFT JOIN observations ob ON ob.id = dp.to_obs_id
    WHERE dp.status = 'pending' AND dp.proposal_type = $1
      AND NOT ${proposalHeldSql("dp")}
    ORDER BY dp.proposed_at ASC, dp.id ASC
    LIMIT ${SUPERSEDE_OFFERS_SHOWN}
  `, [SUPERSEDE_KIND]) as Array<Record<string, unknown>>;
  if (!rows.length) return { count: 0, text: "" };
  let text = TEND_SUPERSEDES_HEADING(rows.length) + TEND_SUPERSEDES_INTRO;
  for (const p of rows) {
    if (p.content_a == null || p.content_b == null) { text += `**#${p.id}** ${TEND_SUPERSEDE_UNREADABLE}\n\n`; continue; }
    const older = String(p.content_a);
    const newer = String(p.content_b);
    text += TEND_SUPERSEDE_OFFER({
      id: p.id, olderId: Number(p.from_obs_id), newerId: Number(p.to_obs_id),
      olderChars: charLength(older), newerChars: charLength(newer),
      olderDay: dayOf(p.added_a), newerDay: dayOf(p.added_b),
      olderWords: shown(older), newerWords: shown(newer), similarity: Number(p.confidence),
    });
  }
  return { count: rows.length, text };
}

/**
 * Accept an offer as the mind (ctx.actor self:tend): the older observation is retired in favour of the newer, as a
 * short pair is on a write. One transaction: the offer is claimed first, and a claim that cannot be kept is undone.
 * Returns the reply. An older one already retired by another path makes the offer moot (it is closed, nothing is
 * written); a newer one that is no longer current leaves it pending, for the mind to reject.
 */
export async function acceptSupersedeProposal(env: Env, _ctx: WriteContext, proposal: Record<string, unknown>): Promise<string> {
  const id = Number(proposal.id);
  const oldId = Number(proposal.from_obs_id);
  const newId = Number(proposal.to_obs_id);
  if (!Number.isInteger(oldId) || !Number.isInteger(newId)) return TEND_STILL_PENDING(TEND_SUPERSEDE_UNREADABLE, id);

  class Refusal extends Error {}
  try {
    return await withTx(env, async (tx) => {
      const claimed = await tx.one(`
        UPDATE daemon_proposals SET status = 'accepted', resolved_at = NOW()
        WHERE id = $1 AND proposal_type = $2 AND status = 'pending'
        RETURNING id
      `, [id, SUPERSEDE_KIND]);
      if (!claimed) return TEND_NOT_FOUND(id);
      const newer = await tx.one(`
        SELECT id FROM observations
        WHERE id = $1 AND archived_at IS NULL AND superseded_by IS NULL AND (valid_until IS NULL OR valid_until > now())
      `, [newId]);
      if (!newer) throw new Refusal(TEND_STILL_PENDING(TEND_SUPERSEDE_NEWER_GONE(id, newId), id));
      if (!(await supersede(tx, oldId, newId))) {
        // The older one is gone or was retired already: nothing to decide any more.
        await tx.exec(`UPDATE daemon_proposals SET status = 'expired', resolved_at = NOW() WHERE id = $1`, [id]);
        return TEND_SUPERSEDE_MOOT(id, oldId);
      }
      await tx.exec(`UPDATE daemon_proposals SET detail = COALESCE(detail, '{}'::jsonb) || jsonb_build_object('retired', true) WHERE id = $1`, [id]);
      return TEND_SUPERSEDE_RETIRED(id, oldId, newId);
    });
  } catch (e) {
    // Nothing was written, and the claim went back with the transaction.
    if (e instanceof Refusal) return e.message;
    throw e;
  }
}

/** Reject an offer for good: both memories stay, and the pair is never offered again. Returns the reply. */
export async function rejectSupersedeProposal(env: Env, proposalId: number): Promise<string> {
  const rejected = await dbOf(env).exec(`
    UPDATE daemon_proposals SET status = 'rejected', resolved_at = NOW()
    WHERE id = $1 AND proposal_type = $2 AND status = 'pending'
  `, [proposalId, SUPERSEDE_KIND]);
  if (rejected === 0) return TEND_NOT_FOUND(proposalId);
  return TEND_REJECTED(proposalId);
}
