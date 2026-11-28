/**
 * Lesson offers in ritual_tend (sleep wave).
 *
 * The daemon drafts, the mind keeps (daemon/lesson-proposals.ts). A lesson
 * offer is a daemon_proposals row of type 'lesson' (detail {members, text,
 * goal, task_kind, failure_mode, broke, model}); nothing is a lesson until
 * the mind accepts it here:
 *
 *   as offered   a lesson of the daemon's reading: known_as derived,
 *                written_by daemon:lessons, confirmed_by self:tend, source
 *                tend, resting on the memories it read (the cite rule of
 *                0056: a derived lesson cites at least one).
 *   with content the mind's own words: known_as inferred, written_by
 *                self:tend, the same memories as evidence.
 *
 * An accept is one transaction: the proposal is claimed first (so two accepts
 * at once keep one lesson, the second waits on the row and finds it taken),
 * the lesson row is written, and the proposal is stamped with it. Nothing
 * is kept without the whole; if any step fails or refuses, the claim goes
 * back with the rollback and the proposal is pending still (the commitments
 * way, tools/ritual/tend.ts). The lesson's vector is written after
 * COMMIT, best-effort, as keepLesson does. A reject is permanent and keeps
 * only ids: the drafted words go with it (the gist rule, memory/consolidations.ts). The
 * memories stay where they are, whichever the answer; they are not shown
 * whole here, so accepting does not touch them by link.
 *
 * P2's tend code calls these three for a proposal of type lesson, and
 * returns what they return as the reply. An accept that keeps nothing says
 * so and ends with "Proposal #N is still pending."; one that keeps a lesson
 * ends with the lesson line alone.
 */

import type { Env } from "../types";
import { LESSON_TEXT_MAX } from "../shared/constants";
import { proposalHeldSql } from "../shared/held-proposals";
import type { WriteContext } from "./context";
import { embedKeptLesson, keepLesson as realKeepLesson, lessonDetailOf, offerCue, LessonEvidence } from "./lessons";
import { withTx } from "./tx";
import {
  TEND_LESSONS_HEADING, TEND_LESSONS_INTRO, TEND_LESSON_OFFER, LESSON_KEPT_OWN, LESSON_REJECTED, LESSON_UNREADABLE,
  LESSON_MEMBER_GONE, LESSON_ONLY_MIND, LESSON_TOO_LONG_OWN, LESSON_ONLY_MIND_REJECTS, TEND_LESSON_NOT_FOUND,
  TEND_STILL_PENDING, TEND_NOT_FOUND,
} from "../voice/tend";
import { LESSON_KEPT } from "../voice/lessons";
import { FRAGMENT_REMOVED } from "../voice/dreams";
import { dbOf } from "../db";

/** The writer of a lesson kept as the daemon's reading. */
export const LESSON_DAEMON_WRITER = "daemon:lessons";

let keep: typeof realKeepLesson = realKeepLesson;
/** Swap the lesson writer for a test; returns the way back. */
export function setLessonKeeperForTests(fn: typeof realKeepLesson): () => void {
  const was = keep;
  keep = fn;
  return () => { keep = was; };
}

function idOf(proposal: Record<string, unknown>): number {
  return Number(proposal.id);
}

/** The section "Lessons the daemon drafted (N)" for ritual_tend; count 0 and empty text when none. */
export async function lessonOffersSection(env: Env): Promise<{ count: number; text: string }> {
  const rows = ((await dbOf(env).many(`
    SELECT dp.id, dp.reason, dp.detail FROM daemon_proposals dp
    WHERE dp.proposal_type = 'lesson' AND dp.status = 'pending' AND NOT ${proposalHeldSql("dp")}
    ORDER BY dp.proposed_at, dp.id
  `))) as Array<Record<string, unknown>>;
  if (!rows.length) return { count: 0, text: "" };
  let text = TEND_LESSONS_HEADING(rows.length) + TEND_LESSONS_INTRO;
  for (const p of rows) {
    const d = lessonDetailOf(p.detail);
    // Blanked or unreadable: there is no line to offer; it waits only to be rejected.
    if (!d || d.text.trim() === FRAGMENT_REMOVED || !d.text.trim()) { text += `**#${p.id}** ${p.reason}\n\n`; continue; }
    text += TEND_LESSON_OFFER(p.id, d.members, d.text.replace(/\s+/g, " ").trim(), offerCue(d)) + "\n";
  }
  return { count: rows.length, text };
}

/** A refusal inside the accept transaction: the text to reply, and the rollback that puts the claim back. */
class AcceptRefused extends Error {}

/** Accept a lesson offer as offered, or (params.content) in the mind's own words. Returns the reply text. */
export async function acceptLessonProposal(
  env: Env,
  ctx: WriteContext,
  proposal: Record<string, unknown>,
  params: Record<string, unknown>,
): Promise<string> {
  const proposalId = idOf(proposal);
  if (!Number.isSafeInteger(proposalId)) return TEND_LESSON_NOT_FOUND;
  if (ctx.actor !== "self:tend") return TEND_STILL_PENDING(LESSON_ONLY_MIND, proposalId);
  const own = typeof params.content === "string" && params.content.trim() ? params.content.trim() : null;
  if (own && own.length > LESSON_TEXT_MAX) return TEND_STILL_PENDING(LESSON_TOO_LONG_OWN, proposalId);

  try {
    const done = await withTx(env, async (tx) => {
      // Claimed first, in the transaction: a second accept waits on the row, then finds it taken.
      const claimed = await tx.one(`
        UPDATE daemon_proposals SET status = 'accepted', resolved_at = NOW()
        WHERE id = $1 AND proposal_type = 'lesson' AND status = 'pending'
        RETURNING detail
      `, [proposalId]);
      if (!claimed) return null;

      const d = lessonDetailOf(claimed.detail);
      if (!d || (!own && (!d.text.trim() || d.text.trim() === FRAGMENT_REMOVED))) {
        throw new AcceptRefused(TEND_STILL_PENDING(LESSON_UNREADABLE(proposalId), proposalId));
      }
      // A lesson must not rest on what was deleted.
      const present = new Set((((await tx.many(`SELECT id FROM observations WHERE id = ANY($1::int[])`, [d.members]))) as Array<Record<string, unknown>>).map((r) => Number(r.id)));
      const gone = d.members.filter((m) => !present.has(m));
      if (gone.length) throw new AcceptRefused(TEND_STILL_PENDING(LESSON_MEMBER_GONE(gone), proposalId));

      const evidence: LessonEvidence[] = d.members.map((id) => ({ t: "observations", id }));
      const kept = await keep(env, ctx, {
        text: own ?? d.text.trim(),
        goal: d.goal, taskKind: d.task_kind, failureMode: d.failure_mode, broke: d.broke,
        evidence, source: "tend",
        knownAs: own ? "inferred" : "derived",
        writtenBy: own ? "self:tend" : LESSON_DAEMON_WRITER,
        confirmedBy: "self:tend",
      }, undefined, tx);
      await tx.exec(`
        UPDATE daemon_proposals SET detail = detail || jsonb_build_object('accepted_as', $1::int) WHERE id = $2
      `, [kept.id, proposalId]);
      return kept;
    });
    if (!done) return TEND_NOT_FOUND(proposalId);
    // After COMMIT, best effort: a lesson is kept without its vector when this fails, and the backfill makes it up.
    if (done.row) await embedKeptLesson(env, done.row).catch(() => false);
    return own ? LESSON_KEPT_OWN(done.id) : LESSON_KEPT(done.id);
  } catch (e) {
    // Nothing was kept, and the claim went back with the rollback: the proposal waits to be answered again.
    if (e instanceof AcceptRefused) return e.message;
    throw e;
  }
}

/** Reject a lesson offer for good: the proposed text is blanked, ids kept. Returns the reply text. */
export async function rejectLessonProposal(
  env: Env,
  ctx: WriteContext,
  proposal: Record<string, unknown>,
): Promise<string> {
  const proposalId = idOf(proposal);
  if (!Number.isSafeInteger(proposalId)) return TEND_LESSON_NOT_FOUND;
  if (ctx.actor !== "self:tend") return LESSON_ONLY_MIND_REJECTS(proposalId);
  // The daemon's words go with the rejection, in the same statement (the gist rule): the lesson and its cue fields; the ids stay.
  const rejected = await dbOf(env).exec(`
    UPDATE daemon_proposals
    SET status = 'rejected', resolved_at = NOW(),
        detail = CASE WHEN jsonb_typeof(detail) = 'object'
                      THEN detail || jsonb_build_object('text', $1::text, 'goal', NULL::text, 'task_kind', NULL::text, 'failure_mode', NULL::text, 'broke', NULL::text)
                      ELSE detail END
    WHERE id = $2 AND proposal_type = 'lesson' AND status = 'pending'
  `, [FRAGMENT_REMOVED, proposalId]);
  if (rejected === 0) return TEND_NOT_FOUND(proposalId);
  return LESSON_REJECTED(proposalId);
}
