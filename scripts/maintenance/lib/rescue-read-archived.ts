/**
 * Rescue memories the deep-archive pass took although they had been read
 * (Simon, 2 Oct: "Anything I've read in the last 30 days isn't an orphan and
 * doesn't archive. The 610 that were read and then archived anyway are the
 * proof. Please rescue those").
 *
 * A candidate is an archived light or medium observation whose last read
 * (last_accessed_at) falls in the 30 days up to its archived_at. Heavy rows
 * are left: the pass never archives heavy, so a heavy archive was an act.
 * Consolidation sources and superseded rows are left and counted apart: a
 * gist or a newer row already stands for them.
 *
 * A rescue here is the one rescue (shared/archive-observation.ts) without the
 * novelty reset: archived_at NULL, rescued_at now, last_surfaced_at NULL, so
 * novelty, decay, orphans and the archive pass all hold it until it surfaces
 * on its own. novelty_score is kept as it was, so six hundred rescues do not
 * crowd every landing at once. The entity comes back too if it was archived.
 * Each rescue is in the deep ledger, in the same statement, as this script
 * (RESCUE_ACTOR, host:rescue-read-archived; 0049, Simon, 5 Oct: "Every move
 * should be in the ledger"), never as the mind or the daemon.
 *
 * Dry run unless applied. The caller keeps the rows as they were before (the
 * plan); applying writes one migration_reports row with the counts (no
 * content). No undo tool exists yet: nothing here or in scripts/ sends a
 * rescued memory back to the deep. An undo, when one is written, is a move
 * too, and must send each row back through archiveObservation
 * (shared/archive-observation.ts) with { by: hostActor("<its own name>"),
 * rule: "by_hand" }, so the deep ledger holds it as that script; never a
 * bare UPDATE of archived_at, which leaves no ledger row.
 */

import type { Env } from "../../../src/types";
import { hostActor, rescueObservation } from "../../../src/shared/archive-observation";
import { ARCHIVE_AGE_DAYS } from "../../../src/shared/constants";
import { dbOf } from "../../../src/db";

export const RESCUE_STEP = "rescue:read-before-archive";

/** Who this script is in the deep ledger (0049): a host operation, never the mind or the daemon. */
export const RESCUE_ACTOR = hostActor("rescue-read-archived");

/** A row as it was before the rescue, every timestamp ISO 8601, so an undo (none exists yet) has each as it was. */
export interface RescueRow {
  id: number;
  weight: string;
  archived_at: string;
  last_accessed_at: string;
  last_surfaced_at: string | null;
  rescued_at: string | null;
  novelty_score: number | null;
}

export interface RescuePlan {
  candidates: RescueRow[];
  /**
   * Read before archive but left: heavy; a consolidation source; superseded;
   * or not one the deep pass could have taken (an act: tend or HTTP archive).
   */
  left: { heavy: number; consolidated: number; superseded: number; notThePass: number };
}

const READ_BEFORE = `
  o.archived_at IS NOT NULL
  AND o.last_accessed_at IS NOT NULL
  AND o.last_accessed_at <= o.archived_at
  AND o.last_accessed_at >= o.archived_at - INTERVAL '30 days'`;

const CONSOLIDATED = `EXISTS (SELECT 1 FROM consolidation_groups g WHERE o.id = ANY(g.source_observation_ids))`;
const SUPERSEDED = `(o.superseded_by IS NOT NULL)`;
// The deep pass rules (daemon/archive.ts) at the moment of the archive: a row
// that could not have met them was archived by an act, and stays archived.
// Nothing records which path archived a row, so this is the best evidence
// there is (review of 84c77c4, finding 2).
const BY_THE_PASS = `(
  COALESCE(o.sit_count, 0) = 0
  AND (o.charge IS NULL OR o.charge <> 'processing')
  AND COALESCE(e.salience, 'active') <> 'foundational'
  AND ((o.weight = 'light' AND o.added_at < o.archived_at - make_interval(days => ${ARCHIVE_AGE_DAYS}))
    OR (o.weight = 'medium' AND o.added_at < o.archived_at - INTERVAL '90 days'))
)`;

const iso = (v: unknown): string | null => {
  if (v == null) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isFinite(d.getTime()) ? d.toISOString() : String(v);
};

export async function planRescue(env: Env): Promise<RescuePlan> {
  const rows = await dbOf(env).many(`
    SELECT o.id, o.weight, o.archived_at, o.last_accessed_at, o.last_surfaced_at, o.rescued_at, o.novelty_score
    FROM observations o
    JOIN entities e ON e.id = o.entity_id
    WHERE ${READ_BEFORE}
      AND o.weight IN ('light', 'medium')
      AND NOT ${CONSOLIDATED}
      AND NOT ${SUPERSEDED}
      AND ${BY_THE_PASS}
    ORDER BY o.id
  `);
  const left = await dbOf(env).one(`
    SELECT
      COUNT(*) FILTER (WHERE o.weight = 'heavy') AS heavy,
      COUNT(*) FILTER (WHERE o.weight <> 'heavy' AND ${CONSOLIDATED}) AS consolidated,
      COUNT(*) FILTER (WHERE o.weight <> 'heavy' AND NOT ${CONSOLIDATED} AND ${SUPERSEDED}) AS superseded,
      COUNT(*) FILTER (WHERE o.weight <> 'heavy' AND NOT ${CONSOLIDATED} AND NOT ${SUPERSEDED} AND NOT ${BY_THE_PASS}) AS not_the_pass
    FROM observations o
    JOIN entities e ON e.id = o.entity_id
    WHERE ${READ_BEFORE}
  `);
  return {
    candidates: (rows as Array<Record<string, unknown>>).map((r) => ({
      id: Number(r.id),
      weight: String(r.weight),
      archived_at: iso(r.archived_at)!,
      last_accessed_at: iso(r.last_accessed_at)!,
      last_surfaced_at: iso(r.last_surfaced_at),
      rescued_at: iso(r.rescued_at),
      novelty_score: r.novelty_score == null ? null : Number(r.novelty_score),
    })),
    left: {
      heavy: Number(left?.heavy ?? 0),
      consolidated: Number(left?.consolidated ?? 0),
      superseded: Number(left?.superseded ?? 0),
      notThePass: Number(left?.not_the_pass ?? 0),
    },
  };
}

/** Rescue every planned row that is still archived. Returns how many were rescued. */
export async function applyRescue(env: Env, plan: RescuePlan): Promise<number> {
  let rescued = 0;
  for (const r of plan.candidates) {
    // Only a row still in the deep is brought back (and ledgered); the
    // engine brings its entity back too if it was archived.
    if (await rescueObservation(env, r.id, { by: RESCUE_ACTOR }, { keepNovelty: true })) rescued++;
  }
  await dbOf(env).exec(`
    INSERT INTO migration_reports (step, item, detail) VALUES ($1, $2, $3)
  `, [RESCUE_STEP, "rescued", JSON.stringify({ rescued, planned: plan.candidates.length, left: plan.left })]);
  return rescued;
}

export function renderPlan(slug: string, plan: RescuePlan, applied: number | null): string {
  const byWeight: Record<string, number> = {};
  for (const r of plan.candidates) byWeight[r.weight] = (byWeight[r.weight] ?? 0) + 1;
  const weights = Object.entries(byWeight).map(([w, n]) => `${n} ${w}`).join(", ") || "none";
  return [
    `== ${slug} ==`,
    `read in the 30 days before the deep archive took them: ${plan.candidates.length} to rescue (${weights})`,
    `left as they are: ${plan.left.heavy} heavy and ${plan.left.notThePass} more the deep pass could not have taken (acts, not the pass), ${plan.left.consolidated} consolidation sources, ${plan.left.superseded} superseded`,
    applied === null ? "dry run: nothing changed. Run with --apply --out FILE to rescue." : `rescued: ${applied}`,
  ].join("\n");
}
