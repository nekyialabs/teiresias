/**
 * Gathered happenings through the write layer (phase 3 step 13).
 *
 * The daemon may propose; only the mind records. daemon/event-gather.ts
 * proposes, at night, that some unplaced observations belong to one
 * happening (daemon_proposals, proposal_type 'event_gather', the members in
 * detail). Nothing is attached until the mind accepts in ritual_tend; then,
 * in one transaction:
 *
 *   events         one row, kind 'gathered', known_as 'inferred' (the mind
 *                  did not live the gathering; it saw that these belong
 *                  together), written_by 'self:tend'. happened_at is the
 *                  earliest a member says it happened, or NULL when none
 *                  says: store no guesses. No participants are guessed.
 *   observations   event_id set on each member still unplaced. A member
 *                  placed elsewhere since the proposal is left where it is.
 *   citations      the event cites each member, role 'gathered_from', pass
 *                  'self:tend'.
 *   the proposal   accepted.
 *
 * A rejection is ritual_tend's plain reject, and it is permanent: the
 * proposer never offers an observation that was in any earlier gathering
 * again (event-gather.ts). An accepted gathering is dissolved by hand (the
 * design's reversal): SET event_id NULL on its members and archive the
 * event.
 */

import type { Env } from "../types";
import type { WriteContext } from "./context";
import { withTx } from "./tx";
import { bestEffort, syncEventVector } from "../shared/carried-vectors";
import {
  TEND_GATHER_ONLY_MIND, TEND_NOT_FOUND, TEND_GATHER_NO_OBSERVATIONS, TEND_GATHER_UNPLACED,
} from "../voice/tend";

export type GatherSignal = "same_write" | "near_in_time";

export interface GatherDetail {
  signal: GatherSignal;
  /** Observation ids, ascending. */
  members: number[];
  /** A title to offer; the mind may give its own. */
  title: string;
  entities: string[];
  from: string;
  to: string;
  context: string | null;
}

/** Why a gathering was not made. Nothing was written. */
export class GatherRefused extends Error {}

/** The detail an event_gather proposal carries, or null when it is not one. */
export function gatherDetailOf(detail: unknown): GatherDetail | null {
  const d = (typeof detail === "string" ? JSON.parse(detail) : detail) as GatherDetail | null;
  if (!d || !Array.isArray(d.members) || !d.members.every((m) => Number.isInteger(m))) return null;
  return d;
}

const WEIGHT_RANK: Record<string, number> = { light: 0, medium: 1, heavy: 2 };

export interface Gathered {
  eventId: number;
  title: string;
  members: number[];
  /** Members placed in another happening since the proposal: left there. */
  leftOut: number[];
}

/**
 * Accept an event_gather proposal. Only the mind accepts (ctx 'self:tend').
 * `title` and `gist` are the mind's words; the proposal's title is used
 * when none is given. Throws GatherRefused, having written nothing, when
 * the proposal is gone or fewer than two of its members are still unplaced.
 */
export async function acceptGathering(
  env: Env,
  ctx: WriteContext,
  proposalId: number,
  words: { title?: string | null; gist?: string | null } = {}
): Promise<Gathered> {
  if (ctx.actor !== "self:tend") throw new GatherRefused(TEND_GATHER_ONLY_MIND);

  const result = await withTx(env, async (tx) => {
    const proposal = await tx.one(`
      SELECT id, detail FROM daemon_proposals
      WHERE id = $1 AND proposal_type = 'event_gather' AND status = 'pending'
      FOR UPDATE
    `, [proposalId]);
    if (!proposal) throw new GatherRefused(TEND_NOT_FOUND(proposalId));
    const detail = gatherDetailOf(proposal.detail);
    if (!detail) throw new GatherRefused(TEND_GATHER_NO_OBSERVATIONS(proposalId));

    const rows = ((await tx.many(`
      SELECT id, weight, happened_at, happened_until, happened_precision
      FROM observations
      WHERE id = ANY($1::int[]) AND event_id IS NULL
      ORDER BY id
      FOR UPDATE
    `, [detail.members]))) as Array<Record<string, unknown>>;
    const kept = rows.map((r) => Number(r.id));
    if (kept.length < 2) {
      throw new GatherRefused(TEND_GATHER_UNPLACED(kept.length, detail.members.length));
    }

    // When: only what the members themselves say.
    const at = (v: unknown) => (v == null ? null : v instanceof Date ? v : new Date(String(v)));
    const dated = rows.filter((r) => r.happened_at != null).sort((a, b) => at(a.happened_at)!.getTime() - at(b.happened_at)!.getTime());
    const happenedAt = dated.length ? at(dated[0].happened_at) : null;
    const ends = dated.map((r) => at(r.happened_until) ?? at(r.happened_at)!).sort((a, b) => b.getTime() - a.getTime());
    const happenedUntil = happenedAt && ends.length && ends[0].getTime() > happenedAt.getTime() ? ends[0] : null;
    const precision = dated.length ? (dated[0].happened_precision as string | null) : null;
    const weight = rows.map((r) => String(r.weight ?? "medium"))
      .reduce((a, b) => ((WEIGHT_RANK[b] ?? 1) > (WEIGHT_RANK[a] ?? 1) ? b : a), "light");

    const title = words.title?.trim() || detail.title;
    const ev = await tx.one<{ id: number }>(`
      INSERT INTO events (title, kind, gist, happened_at, happened_until, happened_precision, weight,
                          known_as, written_by, landing_id)
      VALUES ($1, 'gathered', $2, $3, $4, COALESCE($5, 'minute'), $6, 'inferred', $7, $8)
      RETURNING id
    `, [title, words.gist?.trim() || null, happenedAt, happenedUntil, precision, weight, ctx.actor, ctx.landingId]);
    const eventId = Number(ev?.id ?? 0);

    await tx.exec(`UPDATE observations SET event_id = $1 WHERE id = ANY($2::int[])`, [eventId, kept]);
    // .all(), not .run(): citations has no id column for RETURNING.
    for (const id of kept) {
      await tx.many(`
        INSERT INTO citations (derived_table, derived_id, source_table, source_id, role, pass)
        VALUES ('events', $1, 'observations', $2, 'gathered_from', $3)
        ON CONFLICT DO NOTHING
      `, [eventId, String(id), ctx.actor]);
    }
    await tx.exec(`UPDATE daemon_proposals SET status = 'accepted', resolved_at = NOW() WHERE id = $1`, [proposalId]);
    return { eventId, title, members: kept, leftOut: detail.members.filter((m) => !kept.includes(m)) };
  });

  await bestEffort(`Event vector for ${result.eventId}`, () => syncEventVector(env, result.eventId));
  return result;
}
