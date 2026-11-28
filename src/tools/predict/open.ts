/** The list of open predictions: what predict says when it is called with no claim. */

import type { Env } from "../../types";
import { PREDICT_NONE_OPEN, PREDICT_OPEN_HEADING } from "../../voice/predict";
import { COLUMNS, type PredictionRow, clockOf, isOverdue, renderRow } from "./rows";
import { dbOf } from "../../db";

// ============================================================
// predict with no claim — list open claims, oldest first, overdue flagged.
// ============================================================

export async function handlePredictOpen(env: Env, params: Record<string, unknown>): Promise<string> {
  const limitRaw = params.limit as number | undefined;
  const limit = typeof limitRaw === "number" && Number.isFinite(limitRaw) && limitRaw > 0
    ? Math.min(100, Math.floor(limitRaw))
    : 50;

  const result = await dbOf(env).many(`
    SELECT ${COLUMNS}
    FROM predictions
    WHERE status = 'open'
    ORDER BY made_at ASC, id ASC
    LIMIT $1
  `, [limit]);
  const rows = result as unknown as PredictionRow[];

  if (rows.length === 0) return PREDICT_NONE_OPEN;

  const clock = clockOf(env);
  const overdueCount = rows.filter((r) => isOverdue(r, clock.today)).length;
  let out = PREDICT_OPEN_HEADING(rows.length, overdueCount);
  for (const row of rows) out += renderRow(row, clock) + "\n";
  return out.trimEnd();
}
