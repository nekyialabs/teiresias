/**
 * Look back (fix plan, 27 Nov 2026; Fable: "look back, not just forward"). Before this change the night's
 * consolidation, for a mind without "consolidation":"propose", sent the memories it gathered into a gist to the
 * deep, heavy ones too (audit 5, finding 1). This reads, for one mind, the heavy memories that went that way and
 * are still in the deep, so the mind can see them and choose what to bring back with mind_archive rescue.
 *
 * A memory counts when it is heavy, archived, and either its newest ledger row is a to_deep by rule consolidation,
 * or it has no ledger row at all and is a source of a gist (consolidation archived before the deep ledger existed).
 * A memory the mind rescued, or let go by its own act, has a newer ledger row, so it is not listed. Nothing here
 * writes: reading the list changes nothing.
 */
import { dbOf } from "../db";
import type { Env } from "../types";

export interface PutAwayRow {
  id: number;
  content: string;
  entity: string;
  archivedAt: Date | null;
  gistId: number | null;
  gist: string | null;
}

/** The SQL condition, on an observation aliased `o`, for "heavy, put away by consolidation, still in the deep". */
export const PUT_AWAY_SQL = `
  o.weight = 'heavy' AND o.archived_at IS NOT NULL
  AND (
    (SELECT dm.move = 'to_deep' AND dm.rule = 'consolidation'
       FROM deep_moves dm WHERE dm.observation_id = o.id ORDER BY dm.at DESC, dm.id DESC LIMIT 1)
    OR (NOT EXISTS (SELECT 1 FROM deep_moves dm WHERE dm.observation_id = o.id)
        AND EXISTS (SELECT 1 FROM consolidation_groups cg WHERE o.id = ANY(cg.source_observation_ids)))
  )`;

export async function readPutAway(env: Env, limit: number): Promise<{ rows: PutAwayRow[]; total: number }> {
  const db = dbOf(env);
  const total = await db.one<{ n: number }>(`SELECT COUNT(*)::int AS n FROM observations o WHERE ${PUT_AWAY_SQL}`);
  const rows = await db.many<{
    id: number; content: string; entity: string | null; archived_at: Date | string | null; gist_id: number | null; gist: string | null;
  }>(`
    SELECT o.id, o.content, e.name AS entity, o.archived_at, g.gist_id, gist.content AS gist
    FROM observations o
    LEFT JOIN entities e ON e.id = o.entity_id
    LEFT JOIN LATERAL (
      SELECT cg.consolidated_observation_id AS gist_id FROM consolidation_groups cg
      WHERE o.id = ANY(cg.source_observation_ids) ORDER BY cg.created_at DESC NULLS LAST, cg.id DESC LIMIT 1
    ) g ON true
    LEFT JOIN observations gist ON gist.id = g.gist_id
    WHERE ${PUT_AWAY_SQL}
    ORDER BY o.archived_at DESC, o.id DESC
    LIMIT $1`, [limit]);
  return {
    total: Number(total?.n ?? 0),
    rows: rows.map((r) => ({
      id: Number(r.id), content: String(r.content), entity: r.entity ?? "?",
      archivedAt: r.archived_at ? new Date(r.archived_at) : null,
      gistId: r.gist_id === null ? null : Number(r.gist_id), gist: r.gist,
    })),
  };
}
