// HTTP handler for /api/entities — extracted from src/index.ts.
import { jsonResponse } from "../response";
import { deleteEntity, mergeEntities } from "../../shared/surgery";
import type { Env } from "../../types";
import { createEntity, updateEntity } from "../../memory/entities";
import { httpContext } from "../../memory/context";
import { integerParameter, objectBody, stringFields } from "../../shared/parameters";
import { SELF_ANCHOR_REFUSAL } from "../../voice/common";
import { dbOf, param } from "../../db";

export async function handleApiEntities(request: Request, env: Env, pathParts: string[]): Promise<Response> {
  const method = request.method;
  const entityId = pathParts[2] && !(method === "POST" && pathParts[2] === "merge") ? integerParameter(pathParts[2], "entity id") : null;

  // GET /api/entities - list all
  if (method === "GET" && !entityId) {
    const typeFilter = new URL(request.url).searchParams.get("type");
    const contextFilter = new URL(request.url).searchParams.get("context");

    let query = `SELECT e.*, COUNT(o.id) as observation_count
                 FROM entities e LEFT JOIN observations o ON e.id = o.entity_id`;
    const conditions: string[] = [];
    const bindings: unknown[] = [];

    if (typeFilter) conditions.push(`e.entity_type = ${param(bindings, typeFilter)}`);
    if (contextFilter) conditions.push(`o.context = ${param(bindings, contextFilter)}`);

    if (conditions.length) query += " WHERE " + conditions.join(" AND ");
    query += " GROUP BY e.id ORDER BY e.name";

    const results = await dbOf(env).many(query, bindings);
    return jsonResponse(results);
  }

  // GET /api/entities/:id - get one with observations
  if (method === "GET" && entityId) {
    const entity = await dbOf(env).one("SELECT id, name, entity_type, primary_context, salience, created_at, updated_at FROM entities WHERE id = $1", [entityId]);
    if (!entity) return jsonResponse({ error: "Not found" }, 404);

    const observations = await dbOf(env).many(`SELECT id, entity_id, content, salience, emotion, weight, certainty, source, context, charge, sit_count, added_at, archived_at FROM observations WHERE entity_id = $1 ORDER BY added_at DESC`, [entityId]);

    const entityName = entity.name as string;
    const relations = await dbOf(env).many(`SELECT id, from_entity, to_entity, relation_type, from_context, to_context, store_in, created_at FROM relations WHERE from_entity = $1 OR to_entity = $2`, [entityName, entityName]);

    return jsonResponse({ ...entity, observations: observations, relations: relations });
  }

  // POST /api/entities/merge - merge two entities
  // Must precede the generic create below, which matches every POST (this
  // route was unreachable, so "merge" requests created nothing and merged
  // nothing). Same engine as graph_shape's merge.
  if (method === "POST" && pathParts[2] === "merge") {
    const body = await objectBody(request);
    if (body.merge_from_id !== undefined && body.merge_from_id !== null) integerParameter(body.merge_from_id as number, "merge_from_id");
    if (body.merge_into_id !== undefined && body.merge_into_id !== null) integerParameter(body.merge_into_id as number, "merge_into_id");
    const r = await mergeEntities(env, body.merge_from_id as number, body.merge_into_id as number, httpContext(request).actor);
    switch (r.status) {
      case "missing_ids": return jsonResponse({ error: "merge_from_id and merge_into_id required" }, 400);
      case "same_entity": return jsonResponse({ error: "merge_from_id and merge_into_id are the same entity; nothing to merge" }, 400);
      case "from_not_found": return jsonResponse({ error: "Source entity not found" }, 404);
      case "into_not_found": return jsonResponse({ error: "Target entity not found" }, 404);
      case "self_anchor": return jsonResponse({ error: `'${r.fromName}' ${SELF_ANCHOR_REFUSAL}` }, 409);
    }
    return jsonResponse({
      success: true,
      merged_from: r.fromName,
      merged_into: r.intoName,
      observations_moved: r.observationsMoved,
      relations_between_dropped: r.relationsBetween,
      relations_duplicate_dropped: r.relationsDuplicate,
    });
  }

  // POST /api/entities - create
  if (method === "POST") {
    const body = await objectBody(request);
    stringFields(body, ["name", "entity_type", "context"], ["name"], ["entity_type", "context"]);
    const id = await createEntity(env, { name: body.name, entityType: body.entity_type, context: body.context });
    return jsonResponse({ id, ...body }, 201);
  }

  // PUT /api/entities/:id - update (handles partial updates)
  if (method === "PUT" && entityId) {
    const body = await objectBody(request);
    stringFields(body, ["name", "entity_type", "context", "salience"], [], ["context", "salience"]);
    const found = await updateEntity(env, entityId, {
      name: body.name, entityType: body.entity_type, context: body.context, salience: body.salience,
    });
    if (found === "name_taken") return jsonResponse({ error: "That name is already another entity's. Nothing changed." }, 409);
    if (!found) return jsonResponse({ error: "Not found" }, 404);
    return jsonResponse({ id: entityId, ...body });
  }

  // DELETE /api/entities/:id - delete
  // Shared engine (collision-audit.md D-3): embeddings cleanup for the entity +
  // its observations, same complete flow mind_delete uses. Response shape
  // unchanged.
  if (method === "DELETE" && entityId) {
    const r = await deleteEntity(env, { entityId, actor: httpContext(request).actor });
    if (r.refused === "self_anchor") return jsonResponse({ error: `'${r.entityName}' ${SELF_ANCHOR_REFUSAL}` }, 409);
    return jsonResponse({ deleted: true });
  }

  return jsonResponse({ error: "Method not allowed" }, 405);
}
