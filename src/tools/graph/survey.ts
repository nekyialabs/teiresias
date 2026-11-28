/**
 * handleMindListEntities — list entities, optionally filtered by type or
 * by observation context.
 *
 * A flat directory of who/what the mind tracks. Cheap, read-only. Each line
 * carries the entity's id (#12), which merge and alias_add take.
 *
 * The engine under the `graph_survey` mode of `graph_look` (tools/graph/look.ts) (Gate A, Mind
 * Reshape 2). Stays here as the implementation; the MCP surface is the
 * region facade, not this file directly.
 */

import type { Env } from "../../types";
import { SURVEY_TOTAL, GRAPH_SURVEY_NONE, GRAPH_SURVEY_HEADING, GRAPH_SURVEY_NONE_AT_ALL } from "../../voice/graph";
import { dbOf, param } from "../../db";

/** How many match, counted only when the limit was reached: fewer shown is all of them. */
async function totalOf(env: Env, shown: number, limit: unknown, sql: string, bindings: unknown[]): Promise<number> {
  if (shown < Number(limit)) return shown;
  const row = await dbOf(env).one(sql, bindings);
  return Math.max(shown, Number(row?.n ?? shown));
}

export async function handleMindListEntities(env: Env, params: Record<string, unknown>): Promise<string> {
  const entityType = params.entity_type as string;
  const context = params.context as string;
  const limit = (params.limit as number) || 50;

  // If context is specified, find entities that have observations in that context
  if (context) {
    const asked = entityType ? [context, entityType, limit] : [context, limit];
    const results = await dbOf(env).many(`
      SELECT DISTINCT e.id, e.name, e.entity_type, e.primary_context, e.created_at
      FROM entities e
      JOIN observations o ON o.entity_id = e.id
      WHERE o.context = $1
      ${entityType ? 'AND e.entity_type = $2' : ''}
      ORDER BY e.created_at DESC
      LIMIT $${asked.length}
    `, asked);

    if (!results.length) {
      return GRAPH_SURVEY_NONE(context);
    }

    let output = GRAPH_SURVEY_HEADING(context);
    for (const e of results as any[]) {
      output += '- **' + e.name + '** #' + e.id + ' [' + e.entity_type + ']\n';
    }
    const total = await totalOf(env, results.length, limit, `
      SELECT COUNT(DISTINCT e.id) AS n
      FROM entities e
      JOIN observations o ON o.entity_id = e.id
      WHERE o.context = $1
      ${entityType ? 'AND e.entity_type = $2' : ''}
    `, entityType ? [context, entityType] : [context]);
    output += '\n' + SURVEY_TOTAL(results.length, total);
    return output;
  }

  // Otherwise list all entities
  let query = 'SELECT id, name, entity_type, primary_context, created_at FROM entities';
  const conditions: string[] = [];
  const bindings: unknown[] = [];

  if (entityType) {
    conditions.push(`entity_type = ${param(bindings, entityType)}`);
  }

  const where = conditions.length > 0 ? ' WHERE ' + conditions.join(' AND ') : '';
  const filters = [...bindings];
  query += where;
  query += ` ORDER BY created_at DESC LIMIT ${param(bindings, limit)}`;

  const results = await dbOf(env).many(query, bindings);

  if (!results.length) {
    return GRAPH_SURVEY_NONE_AT_ALL;
  }

  let output = '## Entities\n\n';
  for (const e of results as any[]) {
    output += '- **' + e.name + '** #' + e.id + ' [' + e.entity_type + '] primary: ' + e.primary_context + '\n';
  }
  const total = await totalOf(env, results.length, limit, 'SELECT COUNT(*) AS n FROM entities' + where, filters);
  output += '\n' + SURVEY_TOTAL(results.length, total);
  return output;
}

export async function handleGraphSurvey(env: Env, params: Record<string, unknown>): Promise<string> {
  return handleMindListEntities(env, params);
}
