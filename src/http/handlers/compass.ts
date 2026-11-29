// HTTP handler for /api/compass — list compass rows with freshness bucket
// derived in SQL: the D4 daemon's own bucketing (a row with no stamp is 'never').
import { jsonResponse } from "../response";
import type { Env } from "../../types";
import { dbOf } from "../../db";
import { COMPASS_FRESHNESS_SQL } from "../../daemon/compass-exercise";

export async function handleApiCompass(_request: Request, env: Env): Promise<Response> {
  const rowsResult = await dbOf(env).many(`
    SELECT
      id, kind, content, weight, asserted_count, last_asserted_at,
      source_identity_id, created_at,
      ${COMPASS_FRESHNESS_SQL} AS freshness
    FROM compass
    ORDER BY kind, weight DESC, last_asserted_at DESC NULLS LAST
  `);
  const rows = rowsResult as Array<Record<string, unknown>>;

  return jsonResponse({
    count: rows.length,
    rows,
  });
}
