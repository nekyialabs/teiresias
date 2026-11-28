// HTTP handler for /api/context — extracted from src/index.ts.
import { jsonResponse } from "../response";
import { objectBody } from "../../shared/parameters";
import type { Env } from "../../types";
import { httpContext } from "../../memory/context";
import { createContextEntry, deleteContextEntry, updateContextEntry } from "../../memory/context-entries";
import { dbOf, param } from "../../db";

export async function handleApiContext(request: Request, env: Env, pathParts: string[]): Promise<Response> {
  const method = request.method;
  const contextId = pathParts[2] || null;
  const url = new URL(request.url);
  const scopeFilter = url.searchParams.get("scope");

  // GET /api/context - list all or filter by scope
  if (method === "GET" && !contextId) {
    let query = "SELECT * FROM context_entries";
    const bindings: unknown[] = [];

    if (scopeFilter) {
      query += ` WHERE scope = ${param(bindings, scopeFilter)}`;
    }
    query += " ORDER BY updated_at DESC";

    const results = await dbOf(env).many(query, bindings);
    return jsonResponse(results);
  }

  // GET /api/context/:id - get one
  if (method === "GET" && contextId) {
    const entry = await dbOf(env).one("SELECT * FROM context_entries WHERE id = $1", [contextId]);
    return entry ? jsonResponse(entry) : jsonResponse({ error: "Not found" }, 404);
  }

  // POST /api/context - create
  if (method === "POST") {
    const body = await objectBody(request);
    // Through the write layer: provenance from X-Mind-Actor.
    const id = await createContextEntry(env, httpContext(request), {
      id: body.id, scope: body.scope, content: body.content, links: body.links,
    });
    return jsonResponse({ id, ...body }, 201);
  }

  // PUT /api/context/:id - update
  if (method === "PUT" && contextId) {
    const body = await objectBody(request);
    await updateContextEntry(env, contextId, body.content);
    return jsonResponse({ id: contextId, ...body });
  }

  // DELETE /api/context/:id - delete
  if (method === "DELETE" && contextId) {
    await deleteContextEntry(env, contextId, httpContext(request).actor);
    return jsonResponse({ deleted: true });
  }

  return jsonResponse({ error: "Method not allowed" }, 405);
}
