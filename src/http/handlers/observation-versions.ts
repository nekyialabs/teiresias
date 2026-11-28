// HTTP handler for /api/observations/:id/versions — extracted from src/index.ts.
import { jsonResponse } from "../response";
import type { Env } from "../../types";
import { dbOf } from "../../db";

export async function handleApiObservationVersions(request: Request, env: Env, obsId: number): Promise<Response> {
  // GET /api/observations/:id/versions - get version history
  if (request.method === "GET") {
    const versions = await dbOf(env).many(`
      SELECT * FROM observation_versions
      WHERE observation_id = $1
      ORDER BY version_num DESC
    `, [obsId]);

    return jsonResponse(versions);
  }

  return jsonResponse({ error: "Method not allowed" }, 405);
}
