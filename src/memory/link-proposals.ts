/**
 * Night link offers in ritual_tend (sleep wave): the glue between the daemon's offers (daemon/night-links.ts,
 * daemon_proposals rows of type link) and the mind's answer.
 *
 *   linkOffersSection   the section "Links the daemon found (N)", between the
 *                       gists and the history in the list; only while the mind
 *                       has night_links on, and one held by a closed entity
 *                       (shared/held-proposals.ts) waits unshown.
 *   acceptLinkProposal  one transaction: the proposal is claimed first, then
 *                       the pair is kept as a confirmed link written by
 *                       daemon:nightlinks, confirmed by the mind (links.ts
 *                       writeNightLink); the label `accepted` is kept beside
 *                       what the rules said. A contradiction needs the mind's
 *                       kind; without it nothing is written and the offer
 *                       stays pending. For the others the mind's kind is
 *                       optional and wins over the daemon's.
 *   rejectLinkProposal  permanent for that pair (the pair is never offered
 *                       again), the label `rejected`. No word of either memory
 *                       is stored in the offer, so there is nothing to blank.
 *
 * And, because the tick and the tend list reach the lesson half of this wave
 * (P5) only through these four signatures, the seam they are called through:
 * lessonGlue, which a test swaps for fakes (setLessonGlueForTests).
 */

import type { Env } from "../types";
import type { WriteContext } from "./context";
import { LinkRefused, kindOf, writeNightLink, writeNightLinkBetween, readWords, LinkKind, TendPairWritten, type Endpoint } from "./links";
import { endKey, offerEndsOf } from "./link-ends";
import { withTx } from "./tx";
import { proposalHeldSql } from "../shared/held-proposals";
import { LINK_KIND } from "../daemon/proposals";
import { labelLinkJudgments } from "../daemon/night-link-labels";
import { runLessonProposals } from "../daemon/lesson-proposals";
import { acceptLessonProposal, lessonOffersSection, rejectLessonProposal } from "./lesson-proposals";
import { LINK_KINDS, LINK_OFFERS_PER_TEND } from "../shared/constants";
import {
  TEND_LINKS_HEADING, TEND_LINKS_INTRO, TEND_LINK_OFFER, TEND_LINK_CONTRA, TEND_LINKS_KIND_NOTE,
  TEND_LINK_RELATION_TYPE, MEMBER, LINK_UNREADABLE, TEND_STILL_PENDING, TEND_LINK_JUDGMENT, TEND_NOT_FOUND,
  TEND_REJECTED, TEND_LINK_TOGETHER, TEND_LINK_PART_OF, TEND_LINK_OFFER_ENDS, TEND_LINK_TOGETHER_NOTE,
  TEND_LINK_KIND_NEEDED, TEND_LINK_ONLY_HIDDEN,
} from "../voice/tend";
import { LINK_KIND_UNKNOWN } from "../voice/links";
import { dbOf } from "../db";

/**
 * What an offer carries in detail: the kind the rules named. Links rounds 4 and 5 add two, for pairs the rules have no meaning for:
 * `together` (the two belong together: the mind says how) and `part_of` (a journal that may be part of an event, from the part to the
 * whole). Those two carry their ends in `detail.ends` (memory/link-ends.ts).
 */
export interface LinkDetail {
  kind: "continues" | "restates" | "resolves" | "contradicts" | "together" | "part_of";
}

export function linkDetailOf(detail: unknown): LinkDetail | null {
  let d: unknown = detail;
  if (typeof d === "string") {
    try { d = JSON.parse(d); } catch { return null; }
  }
  const kind = (d as { kind?: unknown } | null)?.kind;
  return kind === "continues" || kind === "restates" || kind === "resolves" || kind === "contradicts" || kind === "together" || kind === "part_of"
    ? { kind }
    : null;
}

/** The kinds a mind may keep an offer of "together" as: the history kinds, and taught when one end is a lesson. part_of needs a direction, so it is not offered here. */
export function togetherKinds(ends: readonly [Endpoint, Endpoint]): readonly LinkKind[] {
  return ends.some((e) => e.table === "lessons") ? [...LINK_KINDS, "taught"] : LINK_KINDS;
}

/** The kinds a mind may keep a disagreement as. */
export const CONTRA_KINDS = ["overturned", "changed_mind", "resonates"] as const satisfies readonly LinkKind[];

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------

/**
 * At most this many offers are listed at once, strongest first (LINK_OFFERS_PER_TEND, a standing term of the minds: a tend shows a few,
 * never the queue). The rest stay pending and are shown as these are answered.
 */
const LINK_OFFERS_SHOWN = LINK_OFFERS_PER_TEND;

/** The section for ritual_tend: count and text, or 0 and "" when none is pending (or held). */
export async function linkOffersSection(env: Env): Promise<{ count: number; text: string }> {
  const rows = ((await dbOf(env).many(`
    SELECT dp.id, dp.reason, dp.confidence, dp.from_obs_id, dp.to_obs_id, dp.detail, dp.pair_key,
           oa.content AS content_a, ob.content AS content_b,
           COUNT(*) OVER () AS waiting
    FROM daemon_proposals dp
    LEFT JOIN observations oa ON oa.id = dp.from_obs_id
    LEFT JOIN observations ob ON ob.id = dp.to_obs_id
    WHERE dp.status = 'pending' AND dp.proposal_type = $1
      AND NOT ${proposalHeldSql("dp")}
    ORDER BY dp.confidence DESC NULLS LAST, dp.proposed_at ASC, dp.id ASC
    LIMIT ${LINK_OFFERS_SHOWN}
  `, [LINK_KIND]))) as Array<Record<string, unknown>>;
  if (!rows.length) return { count: 0, text: "" };
  const waiting = Number(rows[0].waiting);
  let text = TEND_LINKS_HEADING(rows.length) + TEND_LINKS_INTRO;
  if (waiting > rows.length) text += TEND_LINK_ONLY_HIDDEN(rows.length, waiting);
  let anyKindOffer = false;
  let anyTogether = false;
  for (const p of rows) {
    const d = linkDetailOf(p.detail);
    // An offer of a pair that is not two observations (links rounds 4 and 5): its ends and their words are read by kind.
    if (p.pair_key) {
      const ends = offerEndsOf(p);
      const words = ends && d ? await readWords(env, [...ends]) : new Map<string, string>();
      const wa = ends ? words.get(endKey(ends[0])) : undefined;
      const wb = ends ? words.get(endKey(ends[1])) : undefined;
      if (!ends || !d || wa === undefined || wb === undefined) { text += `**#${p.id}** ${p.reason}\n\n`; continue; }
      const why = String(p.reason ?? "");
      if (d.kind === "part_of") text += TEND_LINK_PART_OF(p.id, ends[0], ends[1], wa, wb, why);
      else if (d.kind === "together") { text += TEND_LINK_TOGETHER(p.id, ends[0], ends[1], wa, wb, why); anyTogether = true; }
      else { text += TEND_LINK_OFFER_ENDS(p.id, ends[0], ends[1], d.kind, wa, wb, why, Number(p.confidence)); anyKindOffer = true; }
      text += "\n";
      continue;
    }
    const a = Number(p.from_obs_id);
    const b = Number(p.to_obs_id);
    if (!d || p.content_a == null || p.content_b == null) { text += `**#${p.id}** ${p.reason}\n\n`; continue; }
    if (d.kind === "contradicts") {
      text += TEND_LINK_CONTRA(p.id, a, b);
      text += MEMBER(a, String(p.content_a)) + MEMBER(b, String(p.content_b));
    } else {
      text += TEND_LINK_OFFER(p.id, a, b, d.kind, String(p.content_a), String(p.content_b), String(p.reason ?? ""), Number(p.confidence));
      anyKindOffer = true;
    }
    text += "\n";
  }
  if (anyKindOffer) text += TEND_LINKS_KIND_NOTE;
  if (anyTogether) text += TEND_LINK_TOGETHER_NOTE;
  return { count: rows.length, text };
}

// ---------------------------------------------------------------------------
// Accept and reject
// ---------------------------------------------------------------------------

export type LinkAccepted = { kept: TendPairWritten; text?: undefined } | { kept?: undefined; text: string };

/**
 * Accept a night link offer as the mind (ctx.actor self:tend). `params.kind`
 * is needed for a disagreement (one of CONTRA_KINDS); for any other offer it
 * is optional, and the mind's kind (one of LINK_KINDS) wins over the daemon's.
 * `params.relation_type` is for entity relations, so alone it is answered, not
 * taken. `params.content` is the mind's own words for the link (kept as its
 * reason). Returns the link kept, or the reply to give (the offer is then
 * still pending).
 */
export async function acceptLinkProposal(
  env: Env,
  ctx: WriteContext,
  proposal: Record<string, unknown>,
  params: Record<string, unknown>,
): Promise<LinkAccepted> {
  const id = Number(proposal.id);
  const d = linkDetailOf(proposal.detail);
  // An offer of a pair that is not two observations (links rounds 4 and 5) is answered by its own door; two observations are as they were.
  if (proposal.pair_key) return acceptPairOffer(env, ctx, proposal, params);
  const a = Number(proposal.from_obs_id);
  const b = Number(proposal.to_obs_id);
  if (!d || !Number.isInteger(a) || !Number.isInteger(b)) return { text: TEND_STILL_PENDING(LINK_UNREADABLE(id), id) };

  const chosen = typeof params.kind === "string" ? params.kind.trim() : "";
  const relationType = typeof params.relation_type === "string" ? params.relation_type.trim() : "";
  // relation_type is for entity relations; a link offer takes kind. If kind is also given, it decides and relation_type is ignored.
  if (relationType && !chosen) {
    const kinds = d.kind === "contradicts" ? CONTRA_KINDS : LINK_KINDS;
    return { text: TEND_LINK_RELATION_TYPE(id, kinds, d.kind === "contradicts" ? null : d.kind) };
  }

  let kind: LinkKind;
  if (d.kind === "contradicts") {
    if (!(CONTRA_KINDS as readonly string[]).includes(chosen)) {
      // The offer's own sentence says what to pass; nothing is written.
      return { text: TEND_STILL_PENDING(TEND_LINK_CONTRA(id, a, b).trimEnd(), id) };
    }
    kind = chosen as LinkKind;
  } else if (chosen) {
    // The mind's word wins over the daemon's, if it is a kind at all; nothing is written otherwise.
    const k = kindOf(chosen);
    if (typeof k === "string") return { text: TEND_STILL_PENDING(LINK_KIND_UNKNOWN, id) };
    kind = k.kind as LinkKind;
  } else {
    // An offer of two observations names a kind the rules decide (never together or part_of: those carry their ends, and come by acceptPairOffer).
    kind = d.kind as LinkKind;
  }
  const own = typeof params.content === "string" && params.content.trim() ? params.content.trim() : null;
  const why = String(proposal.reason ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  const judgment = TEND_LINK_JUDGMENT(id, why ? `: ${why}` : "");

  try {
    const kept = await withTx(env, async (tx) => {
      const claimed = await tx.one(`
        UPDATE daemon_proposals SET status = 'accepted', resolved_at = NOW()
        WHERE id = $1 AND proposal_type = $2 AND status = 'pending'
        RETURNING id
      `, [id, LINK_KIND]);
      if (!claimed) return null;
      const w = await writeNightLink(tx, ctx, { a, b, kind, judgment, reason: own });
      await tx.exec(`
        UPDATE daemon_proposals SET detail = detail || jsonb_build_object('link_id', $1::bigint, 'kept_as', $2::text) WHERE id = $3
      `, [w.id, kind, id]);
      return w;
    });
    if (!kept) return { text: TEND_NOT_FOUND(id) };
    // The label beside what the rules said (best-effort, never by the daemon).
    await labelLinkJudgments(env, id, "accepted", ctx.actor);
    return { kept };
  } catch (e) {
    // Nothing was written, and the claim went back with the transaction.
    if (e instanceof LinkRefused) return { text: TEND_STILL_PENDING(e.message, id) };
    throw e;
  }
}

/**
 * Accept an offer of a pair of any two memories (pair_key; links rounds 4 and 5). The same transaction as for two observations: the
 * proposal is claimed first, then the link is written by daemon:nightlinks and confirmed by the mind. What differs is the kind:
 *   - `together` (the daemon found two memories that belong together and has no word for how): the mind must say the kind, one of
 *     togetherKinds; without it nothing is written and the offer stays pending;
 *   - `part_of` (a journal, to the event it may be part of): kept as offered, from the part to the whole; the mind's own kind, if it
 *     gives one, wins as it does for any offer;
 *   - continues, restates, resolves: as for two observations.
 */
async function acceptPairOffer(
  env: Env, ctx: WriteContext, proposal: Record<string, unknown>, params: Record<string, unknown>,
): Promise<LinkAccepted> {
  const id = Number(proposal.id);
  const d = linkDetailOf(proposal.detail);
  const ends = offerEndsOf(proposal);
  if (!d || !ends) return { text: TEND_STILL_PENDING(LINK_UNREADABLE(id), id) };
  const chosen = typeof params.kind === "string" ? params.kind.trim() : "";
  const relationType = typeof params.relation_type === "string" ? params.relation_type.trim() : "";
  const allowed: readonly string[] = d.kind === "together" ? togetherKinds(ends) : LINK_KINDS;
  if (relationType && !chosen) return { text: TEND_LINK_RELATION_TYPE(id, allowed, d.kind === "together" || d.kind === "contradicts" ? null : d.kind) };

  let kind: LinkKind;
  if (d.kind === "together" || d.kind === "contradicts") {
    const permitted = d.kind === "together" ? allowed : CONTRA_KINDS;
    if (!(permitted as readonly string[]).includes(chosen)) return { text: TEND_STILL_PENDING(TEND_LINK_KIND_NEEDED(id, permitted), id) };
    kind = chosen as LinkKind;
  } else if (chosen) {
    const k = kindOf(chosen);
    if (typeof k === "string") return { text: TEND_STILL_PENDING(LINK_KIND_UNKNOWN, id) };
    kind = k.kind as LinkKind;
  } else {
    // A kind the rules named (continues, restates, resolves) or part_of, as offered.
    kind = d.kind as LinkKind;
  }
  const own = typeof params.content === "string" && params.content.trim() ? params.content.trim() : null;
  const why = String(proposal.reason ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  const judgment = TEND_LINK_JUDGMENT(id, why ? `: ${why}` : "");

  try {
    const kept = await withTx(env, async (tx) => {
      const claimed = await tx.one(`
        UPDATE daemon_proposals SET status = 'accepted', resolved_at = NOW()
        WHERE id = $1 AND proposal_type = $2 AND status = 'pending'
        RETURNING id
      `, [id, LINK_KIND]);
      if (!claimed) return null;
      const w = await writeNightLinkBetween(tx, ctx, { a: ends[0], b: ends[1], kind, judgment, reason: own });
      await tx.exec(`
        UPDATE daemon_proposals SET detail = detail || jsonb_build_object('link_id', $1::bigint, 'kept_as', $2::text) WHERE id = $3
      `, [w.id, kind, id]);
      return w;
    });
    if (!kept) return { text: TEND_NOT_FOUND(id) };
    await labelLinkJudgments(env, id, "accepted", ctx.actor);
    return { kept };
  } catch (e) {
    if (e instanceof LinkRefused) return { text: TEND_STILL_PENDING(e.message, id) };
    throw e;
  }
}

/** Reject a night link offer for good: the pair is not offered again. Returns the reply. */
export async function rejectLinkProposal(env: Env, ctx: WriteContext, proposalId: number): Promise<string> {
  const rejected = await dbOf(env).exec(`
    UPDATE daemon_proposals SET status = 'rejected', resolved_at = NOW()
    WHERE id = $1 AND proposal_type = $2 AND status = 'pending'
  `, [proposalId, LINK_KIND]);
  if (rejected === 0) return TEND_NOT_FOUND(proposalId);
  await labelLinkJudgments(env, proposalId, "rejected", ctx.actor);
  return TEND_REJECTED(proposalId);
}

// ---------------------------------------------------------------------------
// The lesson half (P5), through one seam
// ---------------------------------------------------------------------------

/** What this package calls of P5's lesson proposals. Real by default; a test swaps them. */
export const lessonGlue = {
  runLessonProposals,
  lessonOffersSection,
  acceptLessonProposal,
  rejectLessonProposal,
};

/** Replace some of the lesson glue with fakes; returns the restore function. */
export function setLessonGlueForTests(fakes: Partial<typeof lessonGlue>): () => void {
  const before = { ...lessonGlue };
  Object.assign(lessonGlue, fakes);
  return () => { Object.assign(lessonGlue, before); };
}
