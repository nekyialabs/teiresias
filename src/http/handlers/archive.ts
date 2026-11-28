// HTTP handler for /api/archive — extracted from src/index.ts.
import { jsonResponse } from "../response";
import { getQueryEmbedding, queryVectors } from "../../shared/mind-helpers";
import { isKeptHome } from "../../shared/leaves";
import { rescueByHand } from "../../shared/archive-observation";
import { httpActor } from "../../memory/context";
import type { Env } from "../../types";
import { MEANING_LOOKUP_KEPT_HOME } from "../../voice/common";
import { dbOf, marks } from "../../db";

export async function handleApiArchive(request: Request, env: Env, pathParts: string[]): Promise<Response> {
  const id = pathParts[2] ? parseInt(pathParts[2]) : null;
  const action = pathParts[3]; // rescue or search

  // GET /api/archive - list archived observations
  if (request.method === "GET" && !id && action !== "search") {
    const url = new URL(request.url);
    const limit = parseInt(url.searchParams.get("limit") || "50");
    const offset = parseInt(url.searchParams.get("offset") || "0");

    const results = await dbOf(env).many(`
      SELECT o.*, e.name as entity_name, e.entity_type
      FROM observations o
      JOIN entities e ON o.entity_id = e.id
      WHERE o.archived_at IS NOT NULL
      ORDER BY o.archived_at DESC
      LIMIT $1 OFFSET $2
    `, [limit, offset]);

    const countResult = await dbOf(env).one(`SELECT COUNT(*) as total FROM observations WHERE archived_at IS NOT NULL`);

    return jsonResponse({
      observations: results,
      total: countResult?.total || 0,
      limit,
      offset
    });
  }

  // GET /api/archive/search?q=... - semantic search in archive
  if (request.method === "GET" && action === "search") {
    const query = new URL(request.url).searchParams.get("q");
    if (!query) return jsonResponse({ error: "Query required" }, 400);

    // Archived-only inside the vector search: filtering a global top 30
    // afterwards returned nothing whenever active memories were closer.
    let embedding: number[];
    try {
      embedding = await getQueryEmbedding(env, query);
    } catch (e) {
      // external_embedding off (review item 15): the query stays home.
      if (isKeptHome(e)) return jsonResponse({ error: MEANING_LOOKUP_KEPT_HOME, kept_home: true }, 409);
      throw e;
    }
    const vectorResults = await queryVectors(env, embedding, {
      topK: 30,
      returnMetadata: "all",
      filter: { archivedObservationsOnly: true }
    });

    // Filter to only archived observations
    const obsIds: number[] = [];
    for (const match of vectorResults.matches || []) {
      if (match.id.startsWith("obs-")) {
        const parts = match.id.split("-");
        if (parts.length >= 3) {
          obsIds.push(parseInt(parts[2]));
        }
      }
    }

    if (obsIds.length === 0) return jsonResponse([]);

    const results = await dbOf(env).many(`
      SELECT o.*, e.name as entity_name, e.entity_type
      FROM observations o
      JOIN entities e ON o.entity_id = e.id
      WHERE o.id IN (${marks(obsIds.length)}) AND o.archived_at IS NOT NULL
      ORDER BY o.archived_at DESC
    `, obsIds);

    return jsonResponse(results);
  }

  // POST /api/archive/:id/rescue - un-archive observation
  // Delegates to the shared rescue engine (collision-audit.md C-1) — was a
  // standalone inline UPDATE with a different novelty_score than the MCP
  // door; now both doors converge on one semantic. A memory in the deep is
  // brought back, and the move is in the deep ledger as the caller
  // (http:<X-Mind-Actor>, 0049; Simon, 5 Oct: "Every move should be in the
  // ledger"), never as the mind. A live memory gets what this door always
  // gave the dashboard: its novelty reset and the rescue hold, with no
  // ledger row, because nothing moved. 404 only for an id with no memory.
  if (request.method === "POST" && id && action === "rescue") {
    if ((await rescueByHand(env, id, httpActor(request))) === "gone") {
      return jsonResponse({ error: `Observation #${id} not found` }, 404);
    }

    return jsonResponse({ success: true });
  }

  return jsonResponse({ error: "Unknown archive endpoint" }, 404);
}
