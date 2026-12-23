// HTTP handler for /api/identity — extracted from src/index.ts.
import { jsonResponse } from "../response";
import { objectBody, ParameterError, toolParameterProblem } from "../../shared/parameters";
import type { Env } from "../../types";
import { httpContext } from "../../memory/context";
import { archiveIdentitySection, insertIdentity, updateIdentitySection } from "../../memory/identity";
import { dbOf } from "../../db";

export async function handleApiIdentity(request: Request, env: Env, pathParts: string[]): Promise<Response> {
  const method = request.method;
  const section = pathParts[2] ? decodeURIComponent(pathParts[2]) : null;

  // GET /api/identity - list all sections
  if (method === "GET" && !section) {
    const results = await dbOf(env).many("SELECT id, section, content, weight, connections, timestamp FROM identity WHERE archived_at IS NULL ORDER BY section");

    // Build tree structure from dot-notation sections
    const tree: Record<string, unknown[]> = {};
    for (const row of results) {
      const r = row as { section: string; [k: string]: unknown };
      const parts = r.section.split('.');
      const root = parts[0];
      if (!tree[root]) tree[root] = [];
      tree[root].push(row);
    }

    return jsonResponse({ entries: results, tree });
  }

  // GET /api/identity/:section - get specific section
  if (method === "GET" && section) {
    // Support wildcards like 'core.*'
    const query = section.includes('*')
      ? `SELECT * FROM identity WHERE section LIKE $1 AND archived_at IS NULL ORDER BY weight DESC`
      : `SELECT * FROM identity WHERE section = $1 AND archived_at IS NULL`;
    const binding = section.includes('*') ? section.replace('*', '%') : section;
    const results = await dbOf(env).many(query, [binding]);
    return jsonResponse(results);
  }

  // POST /api/identity - create new section (through the write layer)
  if (method === "POST") {
    const body = await objectBody(request);
    weightInRange(body.weight);
    const id = await insertIdentity(env, httpContext(request), {
      section: body.section, content: body.content, weight: body.weight, connections: body.connections,
    });
    return jsonResponse({ id, ...body }, 201);
  }

  // PUT /api/identity/:section - update section
  if (method === "PUT" && section) {
    const body = await objectBody(request);
    weightInRange(body.weight);
    await updateIdentitySection(env, section, { content: body.content, weight: body.weight, connections: body.connections });
    return jsonResponse({ section, ...body });
  }

  // DELETE /api/identity/:section — SOFT archive (Gate B + Hale Wave 2 gate).
  // Was a raw hard DELETE — the exact second-door landmine collision-audit.md
  // Part 0 warned about, coexisting with spine_amend{remove}'s soft archive on
  // the same table. Identity rows are identity: they fade, they don't vanish.
  if (method === "DELETE" && section) {
    const rows = await archiveIdentitySection(env, section);
    return jsonResponse({ archived: true, rows });
  }

  return jsonResponse({ error: "Method not allowed" }, 405);
}

/** A spine weight is 0 to 1, as spine_amend's schema says (round 2, fix 20; writes #6). Not sent is kept as it is. */
function weightInRange(weight: unknown): void {
  if (weight === undefined || weight === null) return;
  const problem = toolParameterProblem({ type: "number", minimum: 0, maximum: 1 }, weight, "weight");
  if (problem) throw new ParameterError(problem);
}
