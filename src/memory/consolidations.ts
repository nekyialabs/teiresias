/**
 * Gists the mind keeps, by accepting them in ritual_tend (batch F3,
 * forgetting E; docs/forgetting.md, answer 4).
 *
 * The daemon may propose; only the mind keeps. For a mind whose forgetting
 * row says consolidation "propose", daemon/consolidation.ts reads a cluster
 * of memories as one and offers its reading, a gist, in ritual_tend
 * (daemon_proposals, proposal_type 'consolidation', detail {entity_id,
 * members, gist, model}). Nothing is written until the mind accepts; then, in
 * one transaction:
 *
 *   observations          the gist, on the proposal's entity as it is now
 *                         (from_entity_id, which a merge carries to the
 *                         survivor), as heavy as the heaviest of its
 *                         memories. Accepted as offered,
 *                         it is the daemon's reading and says so: known_as
 *                         'derived', written_by 'daemon:consolidation', source
 *                         'consolidated' (Ghost: "the daemon's reading is
 *                         cited, not mine"). Rewritten (accept with content),
 *                         it is the mind's own words: known_as 'inferred',
 *                         written_by 'self:tend', source 'inferred'.
 *   citations             the gist cites each memory it gathers, role
 *                         'summarizes', pass the gist's writer.
 *   consolidation_groups  one row, the gist and its memories, as every gist
 *                         has, and the proposal's model as composed_by (0054)
 *                         when the gist is kept as offered; the mind's own
 *                         words have none. Its trigger (0027) would cite the memories
 *                         again as daemon:consolidation; the citations above
 *                         are written first, so it adds none.
 *   the proposal          accepted, the gist's id kept in its detail
 *                         (accepted_as).
 *
 * The memories stay where they are: nothing is archived or kept, and nothing
 * moves in the deep ledger (the self:tend rule consolidation 0040 allows
 * stays unused). They fade, or do not, by the mind's own numbers, as before
 * (Simon and Ghost, answer 4). Since round 5 the ones ritual_tend showed
 * whole count as touched by link (linked_at; answer 28, on Ghost's
 * condition), which the deep pass reads only for a mind whose row names
 * link. A memory deleted since the offer stops
 * the accept: a gist must not keep what was deleted, by the mind or by
 * anyone else, and the refusal says who as the removals ledger tells it
 * (round 5, review R5A-1).
 *
 * A rejection is ritual_tend's reject, and it is permanent: the daemon
 * never offers the same gathering again. The offer then keeps only its ids:
 * the daemon's words go with the rejection (round 5; Simon, 5 Oct: "Blank
 * the gist text on reject, and when a cited memory is deleted; keep the ids
 * only"), and the delete of a memory it gathered lets them go too, whatever
 * the offer's state (shared/surgery.ts, gistBlanked). A cluster that has gained
 * materially since may be offered, as a new one; one that has only lost
 * memories is the same (daemon/consolidation.ts, sameGathering, for the
 * rule).
 *
 * A kept gist is deleted like any memory (mind_delete, shared/surgery.ts):
 * its group row goes with it, recorded in the removals ledger, and the offer
 * it was kept from keeps its members but not its words.
 *
 * The vector is written after COMMIT, best effort; the embedding backfill
 * picks up a gist whose vector did not land.
 */

import type { Env } from "../types";
import { daemonContext, type WriteContext } from "./context";
import { insertDerived, type Citation } from "./derive";
import { insertObservation } from "./observations";
import { withTx, type Tx } from "./tx";
import { upsertObservationVector } from "../shared/observation-vector";
import { isKeptHome } from "../shared/leaves";
import { readDeletedBy } from "./removals";
import { proposalHeldSql } from "../shared/held-proposals";
import { hasGistProposals } from "../shared/mind-settings";
import {
  GIST_MEMBER_GONE, GIST_ENTITY_GONE, GIST_UNREADABLE, TEND_GIST_ONLY_MIND, TEND_NOT_FOUND,
} from "../voice/tend";
import { FRAGMENT_REMOVED } from "../voice/dreams";
import { dbOf } from "../db";

/** What a consolidation proposal carries (daemon_proposals.detail). */
export interface ConsolidationDetail {
  entity_id: number;
  /** Observation ids, ascending. */
  members: number[];
  /** The daemon's reading, as the model wrote it, trimmed. */
  gist: string;
  /** The text model that wrote it. */
  model: string;
}

/** Why a gist was not kept. Nothing was written. */
export class ConsolidationRefused extends Error {}

/** The detail a consolidation proposal carries, or null when it is not one. */
export function consolidationDetailOf(detail: unknown): ConsolidationDetail | null {
  let d: unknown = detail;
  if (typeof d === "string") {
    try {
      d = JSON.parse(d);
    } catch {
      return null;
    }
  }
  const c = d as Partial<ConsolidationDetail> | null;
  if (!c || typeof c !== "object") return null;
  if (!Number.isInteger(c.entity_id) || !Array.isArray(c.members) || !c.members.length) return null;
  if (!c.members.every((m) => Number.isInteger(m)) || typeof c.gist !== "string" || !c.gist.trim()) return null;
  return { entity_id: c.entity_id as number, members: c.members, gist: c.gist, model: typeof c.model === "string" ? c.model : "" };
}

/**
 * Whether an offer's words were let go (round 5; Simon, 5 Oct: "Blank the
 * gist text on reject, and when a cited memory is deleted; keep the ids
 * only"): its gist is FRAGMENT_REMOVED, set by the reject in ritual_tend
 * (tools/ritual/tend.ts) or by the delete of a memory it gathered
 * (shared/surgery.ts). Its ids are kept, so it still guards against the
 * same gathering being offered again; it has no line to show or to keep.
 */
export function gistBlanked(d: ConsolidationDetail): boolean {
  return d.gist.trim() === FRAGMENT_REMOVED;
}

/**
 * How many gists wait in ritual_tend, counted as tend lists them: pending,
 * not held by a closed entity (shared/held-proposals.ts). Only for a mind
 * whose forgetting row has gists proposed (hasGistProposals, round 5); 0 for
 * any other, which reads nothing more. Never costs a landing: a failed read
 * is 0, and nothing is said.
 */
export async function readGistsWaiting(env: Env): Promise<number> {
  try {
    if (!(await hasGistProposals(env))) return 0;
    const r = await dbOf(env).one(`
      SELECT COUNT(*) AS n FROM daemon_proposals dp
      WHERE dp.status = 'pending' AND dp.proposal_type = 'consolidation' AND NOT ${proposalHeldSql("dp")}
    `);
    return Number(r?.n ?? 0);
  } catch (e) {
    console.error(`gists waiting not read: ${e instanceof Error ? e.message : e}`);
    return 0;
  }
}

const WEIGHT_RANK: Record<string, number> = { light: 0, medium: 1, heavy: 2 };

export interface KeptGist {
  observationId: number;
  members: number[];
  /** True when the mind gave its own words. */
  rewritten: boolean;
  /** The members stamped as touched by link (linked_at), ascending: those ritual_tend shows whole. */
  touched: number[];
}

/**
 * The group row of a gist: the gist and the memories it gathers, as every
 * gist has one (the house way in daemon/consolidation.ts, and an accept
 * here). composed_by (0054) is the model that wrote the gist, or null.
 */
export async function insertConsolidationGroup(tx: Tx, group: {
  summary: string;
  entityId: number;
  /** Observation ids; source_observation_ids is a Postgres int[], marshalled from the array. */
  members: number[];
  observationId: number;
  composedBy: string | null;
}): Promise<void> {
  await tx.exec(`
    INSERT INTO consolidation_groups (summary, entity_id, source_observation_ids, consolidated_observation_id, composed_by)
    VALUES ($1, $2, $3, $4, $5)
  `, [group.summary, group.entityId, group.members, group.observationId, group.composedBy]);
}

/**
 * Accept a consolidation proposal. Only the mind accepts (ctx 'self:tend').
 * `content` is the mind's own words for the gist; left out or blank, the
 * daemon's reading is kept as offered. Throws ConsolidationRefused, having
 * written nothing, when the proposal is gone or no longer pending, or a
 * memory or the entity it gathers is gone.
 *
 * Touch by link (round 5, answer 28; Simon: "Accepting a gist marks the
 * memories it cites as touched by link, consistent with 10"; Ghost's
 * condition, 5 Oct: only because ritual_tend shows the cited originals
 * verbatim, in their own words, when it offers the gist). In the same
 * transaction, linked_at is stamped on exactly the members tend shows whole
 * (tools/ritual/tend.ts TEND_GIST_MEMBER): each one live, not in the
 * deep, of a gist not held by a closed entity, which tend does not list at
 * all. A member in the deep since the offer is named there, not shown, and
 * not stamped; a deleted one stops the accept. Both ways of accepting
 * stamp, as the daemon's reading and in the mind's own words: either way
 * the mind keeps a gist that cites them. As with every touch by link, the
 * deep pass reads it only for a mind whose forgetting row names link.
 */
export async function acceptConsolidation(
  env: Env,
  ctx: WriteContext,
  proposalId: number,
  words: { content?: string | null } = {}
): Promise<KeptGist> {
  if (ctx.actor !== "self:tend") throw new ConsolidationRefused(TEND_GIST_ONLY_MIND);
  const own = typeof words.content === "string" && words.content.trim() ? words.content.trim() : null;

  const kept = await withTx(env, async (tx) => {
    const proposal = await tx.one(`
      SELECT id, detail, from_entity_id FROM daemon_proposals
      WHERE id = $1 AND proposal_type = 'consolidation' AND status = 'pending'
      FOR UPDATE
    `, [proposalId]);
    if (!proposal) throw new ConsolidationRefused(TEND_NOT_FOUND(proposalId));
    const detail = consolidationDetailOf(proposal.detail);
    if (!detail) throw new ConsolidationRefused(GIST_UNREADABLE(proposalId));
    // The entity as it is now (review of F3, finding 3): a merge carries
    // from_entity_id to the survivor (surgery.ts, repointEntityProposals),
    // with the memories, and leaves detail.entity_id as it was offered.
    // detail.entity_id is read only for a proposal with no from_entity_id.
    const entityId = proposal.from_entity_id != null ? Number(proposal.from_entity_id) : detail.entity_id;

    // FOR SHARE: none of them is deleted while the gist that cites it lands.
    const rows = ((await tx.many(`
      SELECT id, weight FROM observations WHERE id = ANY($1::int[]) ORDER BY id FOR SHARE
    `, [detail.members]))) as Array<Record<string, unknown>>;
    const present = new Set(rows.map((r) => Number(r.id)));
    const gone = detail.members.filter((m) => !present.has(m));
    if (gone.length) throw new ConsolidationRefused(GIST_MEMBER_GONE(gone, await readDeletedBy(tx, "observations", gone)));

    const entity = await tx.one(`SELECT name FROM entities WHERE id = $1 FOR SHARE`, [entityId]);
    if (!entity) throw new ConsolidationRefused(GIST_ENTITY_GONE);
    // An offer whose words were let go has no reading to keep as offered
    // (round 5). Only the delete of a member lets them go while it waits,
    // and that is refused above; this holds for any other way.
    if (!own && gistBlanked(detail)) throw new ConsolidationRefused(GIST_UNREADABLE(proposalId));

    const weight = rows.map((r) => String(r.weight ?? "medium"))
      .reduce((a, b) => ((WEIGHT_RANK[b] ?? 1) > (WEIGHT_RANK[a] ?? 1) ? b : a), "light");
    const cites: Citation[] = detail.members.map((sourceId) => ({ sourceTable: "observations", sourceId, role: "summarizes" }));
    const content = own ?? detail.gist.trim();
    const source = own ? "inferred" : "consolidated";

    let id: number;
    if (own) {
      // The mind's own words: inferred (it drew these together), written in
      // tend, citing the same memories as the mind.
      id = await insertObservation(tx, { ...ctx, knownAs: "inferred" }, entityId, content, {
        salience: "active", weight, certainty: "believed", source, context: "default",
      }, { validFromNow: true });
      // .all(), not .run(): citations has no id column for RETURNING.
      for (const c of cites) {
        await tx.many(`
          INSERT INTO citations (derived_table, derived_id, source_table, source_id, role, pass)
          VALUES ('observations', $1, $2, $3, $4, $5)
          ON CONFLICT DO NOTHING
        `, [id, c.sourceTable, String(c.sourceId), c.role, ctx.actor]);
      }
    } else {
      // The daemon's reading, kept as offered: written exactly as a gist the
      // daemon writes, derived and citing, never as the mind.
      id = await insertDerived(tx, daemonContext("consolidation"), "observations", {
        entity_id: entityId,
        content,
        salience: "active",
        weight,
        certainty: "believed",
        source,
        context: "default",
        valid_from: new Date(),
      }, cites);
    }

    // The model that wrote it is the offer's, when the gist is kept as offered; the mind's own words have none.
    await insertConsolidationGroup(tx, {
      summary: content, entityId, members: detail.members, observationId: id,
      composedBy: own ? null : detail.model || null,
    });
    await tx.exec(`
      UPDATE daemon_proposals
      SET status = 'accepted', resolved_at = NOW(), detail = detail || jsonb_build_object('accepted_as', $1::int)
      WHERE id = $2
    `, [id, proposalId]);

    // Touch by link, only on the members ritual_tend shows whole (see above).
    let touched: number[] = [];
    const held = await tx.one(`SELECT ${proposalHeldSql("dp")} AS held FROM daemon_proposals dp WHERE dp.id = $1`, [proposalId]);
    if (held?.held !== true) {
      touched = (((await tx.many(`
        UPDATE observations SET linked_at = NOW() WHERE id = ANY($1::int[]) AND archived_at IS NULL RETURNING id
      `, [detail.members]))) as Array<Record<string, unknown>>).map((r) => Number(r.id)).sort((a, b) => a - b);
    }
    return { observationId: id, members: detail.members, rewritten: own !== null, touched, entityId,
             entityName: String(entity.name), content, weight, source };
  });

  // After COMMIT, best effort: with external_embedding off nothing leaves,
  // and any other failure is the backfill's to retry.
  try {
    await upsertObservationVector(env, {
      entityId: kept.entityId, observationId: kept.observationId, entityName: kept.entityName, content: kept.content,
      context: "default", weight: kept.weight, certainty: "believed", source: kept.source, addedAt: new Date().toISOString(),
    });
  } catch (e) {
    if (!isKeptHome(e)) console.log(`Gist #${kept.observationId} not embedded, the daemon backfill will retry: ${e instanceof Error ? e.message : e}`);
  }
  return { observationId: kept.observationId, members: kept.members, rewritten: kept.rewritten, touched: kept.touched };
}
