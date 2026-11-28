// HTTP handler for /api/relations — extracted from src/index.ts.
import { jsonResponse } from "../response";
import type { Env } from "../../types";
import { httpContext } from "../../memory/context";
import { deleteRelation, updateRelationType, writeRelation } from "../../memory/relations";
import { readHappened } from "../../memory/when";
import { integerParameter, objectBody, ParameterError, stringFields } from "../../shared/parameters";
import { dbOf, param } from "../../db";

export async function handleApiRelations(request: Request, env: Env, pathParts: string[]): Promise<Response> {
  const method = request.method;
  const relationId = pathParts[2] ? integerParameter(pathParts[2], "relation id") : null;

  // GET /api/relations - list all
  // Schema: from_entity (TEXT name), to_entity (TEXT name), relation_type, from_context, to_context, store_in, created_at
  //
  // Paging (added for constellation-completeness — Mason, 2026-08-03): default
  // behavior is unchanged (limit 200, offset 0) for every existing caller that
  // doesn't pass these params. `limit`/`offset` are parsed, clamped, and always
  // bound as query params — never interpolated into the SQL string.
  if (method === "GET" && !relationId) {
    const params = new URL(request.url).searchParams;
    const entityFilter = params.get("entity");
    const typeFilter = params.get("type");

    const DEFAULT_LIMIT = 200;
    const MAX_LIMIT = 500;
    // limit=0 has always meant the default here; non-integers and negatives are refused.
    const limit = params.get("limit") === "0" ? DEFAULT_LIMIT : integerParameter(params.get("limit"), "limit", { fallback: DEFAULT_LIMIT, max: MAX_LIMIT });
    const offset = integerParameter(params.get("offset"), "offset", { fallback: 0, min: 0 });

    let query = `SELECT id, from_entity, to_entity, relation_type, from_context, to_context, store_in, created_at, happened_at, happened_until, happened_precision FROM relations`;
    const conditions: string[] = [];
    const bindings: unknown[] = [];

    if (entityFilter) {
      conditions.push(`(from_entity = ${param(bindings, entityFilter)} OR to_entity = ${param(bindings, entityFilter)})`);
    }
    if (typeFilter) {
      conditions.push(`relation_type = ${param(bindings, typeFilter)}`);
    }

    if (conditions.length) query += " WHERE " + conditions.join(" AND ");
    query += ` ORDER BY created_at DESC LIMIT ${param(bindings, limit)} OFFSET ${param(bindings, offset)}`;

    const results = await dbOf(env).many(query, bindings);
    return jsonResponse(results);
  }

  // GET /api/relations/:id - get one
  if (method === "GET" && relationId) {
    const relation = await dbOf(env).one("SELECT id, from_entity, to_entity, relation_type, from_context, to_context, store_in, created_at, happened_at, happened_until, happened_precision FROM relations WHERE id = $1", [relationId]);
    return relation ? jsonResponse(relation) : jsonResponse({ error: "Not found" }, 404);
  }

  // POST /api/relations - create
  // Through the write layer, unchecked as this route always was (see writeRelation).
  if (method === "POST") {
    const body = await objectBody(request);
    stringFields(body, ["from_entity", "to_entity", "relation_type"], ["from_entity", "to_entity", "relation_type"]);
    stringFields(body, ["from_entity", "to_entity", "relation_type", "from_context", "to_context", "store_in"], [], ["from_context", "to_context", "store_in"]);
    // A date, when given, is read as mind_write reads it; a bad one is a 400.
    const happened = await readHappened(env, { at: body.happened_at, until: body.happened_until, precision: body.happened_precision });
    if (typeof happened === "string") throw new ParameterError(happened);
    const result = await writeRelation(env, httpContext(request), {
      from: body.from_entity as string,
      to: body.to_entity as string,
      type: body.relation_type as string,
      fromContext: body.from_context,
      toContext: body.to_context,
      storeIn: body.store_in,
      happenedAt: happened.at, happenedUntil: happened.until, happenedPrecision: happened.precision,
    }, { checkEntities: false });
    const id = result.status === "created" ? result.id : undefined;
    return jsonResponse({ id, ...body }, 201);
  }

  // PUT /api/relations/:id - update
  if (method === "PUT" && relationId) {
    const body = await objectBody(request);
    stringFields(body, ["from_entity", "to_entity", "relation_type", "from_context", "to_context", "store_in"], [], ["from_context", "to_context", "store_in"]);
    await updateRelationType(env, relationId, body.relation_type);
    return jsonResponse({ id: relationId, ...body });
  }

  // DELETE /api/relations/:id - delete
  if (method === "DELETE" && relationId) {
    await deleteRelation(env, relationId, httpContext(request).actor);
    return jsonResponse({ deleted: true });
  }

  return jsonResponse({ error: "Method not allowed" }, 405);
}
