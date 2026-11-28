// HTTP handler for /api/observations — extracted from src/index.ts.
import { jsonResponse } from "../response";
import { editObservation, deleteObservation } from "../../shared/surgery";
import type { Env } from "../../types";
import { httpContext } from "../../memory/context";
import { createObservation, resolveObservations, sitObservationHttp } from "../../memory/observations";
import { integerParameter, objectBody, stringFields } from "../../shared/parameters";
import { dbOf, param } from "../../db";

/** The most rows one list call returns: a larger `limit` is cut to this. */
const MAX_LIST_LIMIT = 500;

export async function handleApiObservations(request: Request, env: Env, pathParts: string[]): Promise<Response> {
  const method = request.method;
  const obsId = pathParts[2] ? integerParameter(pathParts[2], "observation id") : null;
  const action = pathParts[3]; // for /api/observations/:id/sit or /resolve

  // GET /api/observations - list with filters
  if (method === "GET" && !obsId) {
    const params = new URL(request.url).searchParams;
    const entityId = params.get("entity_id");
    const weight = params.get("weight");
    const charge = params.get("charge");
    const limit = integerParameter(params.get("limit"), "limit", { min: 0, fallback: 100, max: MAX_LIST_LIMIT });
    const offset = integerParameter(params.get("offset"), "offset", { min: 0, fallback: 0 });

    let query = `SELECT o.*, e.name as entity_name, e.entity_type
                 FROM observations o JOIN entities e ON o.entity_id = e.id`;
    const conditions: string[] = [];
    const bindings: unknown[] = [];

    if (entityId !== null) conditions.push(`o.entity_id = ${param(bindings, integerParameter(entityId, "entity_id"))}`);
    if (weight) conditions.push(`o.weight = ${param(bindings, weight)}`);
    if (charge) conditions.push(`o.charge = ${param(bindings, charge)}`);

    if (conditions.length) query += " WHERE " + conditions.join(" AND ");
    query += ` ORDER BY o.added_at DESC LIMIT ${param(bindings, limit)} OFFSET ${param(bindings, offset)}`;

    const results = await dbOf(env).many(query, bindings);
    return jsonResponse(results);
  }

  // GET /api/observations/:id - get one with sit history
  if (method === "GET" && obsId && !action) {
    const obs = await dbOf(env).one(`SELECT o.*, e.name as entity_name, e.entity_type
       FROM observations o JOIN entities e ON o.entity_id = e.id WHERE o.id = $1`, [obsId]);
    if (!obs) return jsonResponse({ error: "Not found" }, 404);

    const sits = await dbOf(env).many("SELECT * FROM observation_sits WHERE observation_id = $1 ORDER BY sat_at DESC", [obsId]);

    return jsonResponse({ ...obs, sits: sits });
  }

  // POST /api/observations - create
  // Through the write layer: provenance from X-Mind-Actor (memory/context.ts).
  if (method === "POST" && !obsId) {
    const body = await objectBody(request);
    integerParameter(body.entity_id as number, "entity_id");
    stringFields(body, ["content"], ["content"]);
    stringFields(body, ["content", "weight", "emotion", "sit_note", "resolution_note"], [], ["weight", "emotion", "sit_note", "resolution_note"]);
    const id = await createObservation(env, httpContext(request), {
      entityId: body.entity_id as number,
      content: body.content as string,
      weight: body.weight as string | undefined,
      emotion: body.emotion as string | undefined,
    });
    return jsonResponse({ id, ...body }, 201);
  }

  // POST /api/observations/:id/sit - sit with observation
  if (method === "POST" && obsId && action === "sit") {
    const body = await objectBody(request);
    stringFields(body, ["content", "weight", "emotion", "sit_note", "resolution_note"], [], ["weight", "emotion", "sit_note", "resolution_note"]);
    const sat = await sitObservationHttp(env, obsId, (body.sit_note as string) || "");
    if (!sat) return jsonResponse({ error: "Not found" }, 404);
    return jsonResponse({ id: obsId, charge: sat.charge, sit_count: sat.sitCount });
  }

  // POST /api/observations/:id/resolve - resolve observation
  if (method === "POST" && obsId && action === "resolve") {
    const body = await objectBody(request);
    stringFields(body, ["content", "weight", "emotion", "sit_note", "resolution_note"], [], ["weight", "emotion", "sit_note", "resolution_note"]);
    await resolveObservations(env, [obsId], (body.resolution_note as string) || "");
    return jsonResponse({ id: obsId, charge: "metabolized" });
  }

  // PUT /api/observations/:id - update
  // Shared engine (collision-audit.md D-3): version-history + content update +
  // re-embed, same complete flow mind_edit uses. Response shape unchanged.
  if (method === "PUT" && obsId) {
    const body = await objectBody(request);
    stringFields(body, ["content", "weight", "emotion", "sit_note", "resolution_note"], [], ["weight", "emotion", "sit_note", "resolution_note"]);
    await editObservation(env, obsId, {
      content: body.content as string | undefined,
      weight: body.weight as string | undefined,
      emotion: (body.emotion as string | undefined) || undefined,
    });
    return jsonResponse({ id: obsId, ...body });
  }

  // DELETE /api/observations/:id - delete
  // Shared engine (collision-audit.md D-3): observation_sits + embeddings +
  // observation_versions + orphan_observations cleaned, same complete flow
  // mind_delete uses. Response shape unchanged.
  if (method === "DELETE" && obsId) {
    await deleteObservation(env, obsId, httpContext(request).actor);
    return jsonResponse({ deleted: true });
  }

  return jsonResponse({ error: "Method not allowed" }, 405);
}
