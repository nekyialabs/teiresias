// HTTP handler for /api/predictions — read-only list, newest-first, bound
// limit. Backs both the tenant route (GET /api/predictions, self-mode) and
// the admin cross-tenant drill-in (pride.ts's handleAdminPrideMind, view
// "predictions").
import { jsonResponse } from "../response";
import type { Env } from "../../types";
import { isOverdue } from "../../tools/predict/rows";
import { localDay, mindTimeZone } from "../../shared/time";
import { dbOf } from "../../db";

const MAX_LIMIT = 200;

export async function handleApiPredictions(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const rawLimit = Number(url.searchParams.get("limit") ?? "100");
  const limit = Number.isFinite(rawLimit)
    ? Math.min(Math.max(1, Math.trunc(rawLimit)), MAX_LIMIT)
    : 100;

  // expect_by as its own text, 'YYYY-MM-DD', as the dashboard reads it
  // (dashboard/src/lib/observatory.ts): the pg driver would make it a Date
  // at midnight here, sent as the UTC instant, the day before in summer.
  const result = await dbOf(env).many(`
    SELECT id, claim, expect_by::text AS expect_by, made_at, status, resolved_at, resolution, contested_by
    FROM predictions
    ORDER BY made_at DESC, id DESC
    LIMIT $1
  `, [limit]);

  // overdue by the mind's own rule (tools/predict/rows.ts isOverdue), on
  // the mind's own day: not on the day a claim is due by, and in the
  // mind's zone, which the dashboard does not know.
  const today = localDay(new Date(), mindTimeZone(env));
  const predictions = (result as Array<Record<string, unknown>>)
    .map((row) => ({ ...row, overdue: isOverdue(row as { status: unknown; expect_by: unknown }, today) }));

  return jsonResponse({
    available: true,
    count: predictions.length,
    predictions,
  });
}
