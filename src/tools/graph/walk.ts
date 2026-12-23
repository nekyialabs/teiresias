/**
 * handleMindGraph — graph-shape introspection. Polymorphic by `view`:
 *
 *   - sparse        — entities with ≥4 active observations and ≤1 relation.
 *                     The actionable list for relation work. (default)
 *   - disconnected  — entities with 0 relations. Some are legit standalone,
 *                     others are crying to be tied in.
 *   - hubs          — top-N entities by relation count.
 *   - empty         — entities with 0 active observations (named but unspoken).
 *   - connections   — for a named entity, show its full relation neighborhood.
 *
 * The engine under `graph_look {mode: walk}` (tools/graph/look.ts) (Gate A,
 * Mind Reshape 2) — a straight pass-through, no wrapping logic added.
 *
 * Relations are walked by from_entity_id / to_entity_id (0028), falling back
 * to the names where an id is NULL, and an edge whose other end is no entity
 * says so.
 */

import type { Env } from "../../types";
import { edgeTag, edgesOf } from "../../memory/marks";
import { onFirstLine, viaAlias } from "../../memory/aliases";
import { MERGED_NAME_READ, MERGED_NAME_WENT } from "../../voice/memory";
import {
  GRAPH_NO_ENTITY_MATCHED, GRAPH_VIEW_SPARSE, GRAPH_VIEW_DISCONNECTED, GRAPH_VIEW_HUBS, GRAPH_VIEW_EMPTY,
  GRAPH_UNKNOWN_VIEW, GRAPH_NOTHING_MATCHED, GRAPH_CONNECTIONS_NEEDS_NAME,
} from "../../voice/graph";
import { linkedLines, readLinkedOfEntity, readSideOn, withLinked } from "../../memory/lineage";
import { readMindFlag } from "../../shared/mind-settings";
import { walkLinkView, walkProposed } from "./unlinked";
import { linkViewOf } from "../../memory/unlinked";
import { walkNames } from "./names";
import { dbOf } from "../../db";

interface EntityRow {
  id: number;
  name: string;
  entity_type: string;
  rel_count: number;
  obs_count: number;
  last_obs?: string | null;
  sample?: string | null;
}

function previewObs(s: string | null | undefined, n = 160): string {
  if (!s) return "";
  return s.length > n ? `${s.slice(0, n).trimEnd()}...` : s;
}

/** A relation of e, by id, or by name where the backfill left the id NULL. */
const RELATION_BY_ID = `r.from_entity_id = e.id OR r.to_entity_id = e.id
             OR (r.from_entity_id IS NULL AND r.from_entity = e.name)
             OR (r.to_entity_id IS NULL AND r.to_entity = e.name)`;

export async function handleMindGraph(env: Env, params: Record<string, unknown>): Promise<string> {
  const view = ((params.view as string | undefined) ?? "sparse").toLowerCase();
  const limit = Math.min(Number(params.limit) || 25, 200);

  if (view === "connections") {
    const name = (params.name as string | undefined)?.trim();
    if (!name) return GRAPH_CONNECTIONS_NEEDS_NAME;

    const byName = async (n: string) => (await dbOf(env).one(`SELECT id, name, entity_type FROM entities WHERE name = $1`, [n])) as { id: number; name: string; entity_type: string } | null;

    const ent = await byName(name);
    if (ent) return connectionsOf(env, ent);
    // No live entity has the name: the walk of the one it was merged into, said on the first line.
    const via = await viaAlias(env, name, byName);
    if (!via?.found) return GRAPH_NO_ENTITY_MATCHED(name, via ? MERGED_NAME_WENT(via.merged) : "");
    return onFirstLine(await connectionsOf(env, via.found), MERGED_NAME_READ(via.merged));
  }

  return rankedView(env, view, limit);
}

/** view='connections' for one entity: its relation neighbourhood. */
async function connectionsOf(env: Env, ent: { id: number; name: string; entity_type: string }): Promise<string> {
  const edges = await edgesOf(env, ent.id, ent.name);
  if (!edges.length) return `${ent.name} (${ent.entity_type}) has 0 relations. Disconnected.`;
  let out = `=== GRAPH: ${ent.name} (${ent.entity_type}) — ${edges.length} relations ===\n\n`;
  const byType: Record<string, string[]> = {};
  for (const e of edges) {
    if (!byType[e.relationType]) byType[e.relationType] = [];
    byType[e.relationType].push(`${e.direction === 'out' ? '→' : '←'} ${e.other}${edgeTag(e)}`);
  }
  for (const [type, lines] of Object.entries(byType)) {
    out += `**${type}** (${lines.length})\n`;
    for (const l of lines) out += `  ${l}\n`;
    out += "\n";
  }
  return out;
}

/** The ranked views: sparse, disconnected, hubs and empty. */
async function rankedView(env: Env, view: string, limit: number): Promise<string> {
  // The shared CTE per-entity rel + active-obs counts (plus sample for ranked views)
  const baseSelect = `
    WITH entity_stats AS (
      SELECT e.id, e.name, e.entity_type,
        (SELECT COUNT(*) FROM relations r WHERE ${RELATION_BY_ID}) AS rel_count,
        (SELECT COUNT(*) FROM observations o
           WHERE (o.person_id = e.id OR o.node_id = e.id OR o.entity_id = e.id)
             AND o.archived_at IS NULL) AS obs_count,
        (SELECT MAX(o.added_at) FROM observations o
           WHERE (o.person_id = e.id OR o.node_id = e.id OR o.entity_id = e.id)
             AND o.archived_at IS NULL) AS last_obs,
        (SELECT o.content FROM observations o
           WHERE (o.person_id = e.id OR o.node_id = e.id OR o.entity_id = e.id)
             AND o.archived_at IS NULL
           ORDER BY o.added_at DESC
           LIMIT 1) AS sample
      FROM entities e
    )
    SELECT id, name, entity_type, rel_count, obs_count, last_obs::text AS last_obs, sample FROM entity_stats
  `;

  let whereClause = "";
  let orderClause = "";
  let title = "";
  let description = "";

  switch (view) {
    case "sparse":
      whereClause = "WHERE obs_count >= 4 AND rel_count <= 1";
      orderClause = "ORDER BY obs_count DESC, rel_count ASC";
      title = "SPARSE-RIPE";
      description = GRAPH_VIEW_SPARSE;
      break;
    case "disconnected":
      whereClause = "WHERE rel_count = 0";
      orderClause = "ORDER BY obs_count DESC, name ASC";
      title = "DISCONNECTED";
      description = GRAPH_VIEW_DISCONNECTED;
      break;
    case "hubs":
      whereClause = "WHERE rel_count >= 5";
      orderClause = "ORDER BY rel_count DESC";
      title = "HUBS";
      description = GRAPH_VIEW_HUBS;
      break;
    case "empty":
      whereClause = "WHERE obs_count = 0";
      orderClause = "ORDER BY rel_count DESC, name ASC";
      title = "EMPTY";
      description = GRAPH_VIEW_EMPTY;
      break;
    default:
      return GRAPH_UNKNOWN_VIEW(view);
  }

  const result = await dbOf(env).many(`${baseSelect} ${whereClause} ${orderClause} LIMIT $1`, [limit]);
  const rows = result.map((r) => ({
    id: r.id as number,
    name: r.name as string,
    entity_type: r.entity_type as string,
    rel_count: Number(r.rel_count),
    obs_count: Number(r.obs_count),
    last_obs: (r.last_obs as string | null) ?? null,
    sample: (r.sample as string | null) ?? null,
  })) as EntityRow[];

  if (!rows.length) {
    return GRAPH_NOTHING_MATCHED(title, description);
  }

  let out = `=== GRAPH: ${title} (${rows.length}) ===\n\n${description}\n\n`;
  for (const r of rows) {
    out += `**${r.name}** (${r.entity_type}) — obs:${r.obs_count} / rel:${r.rel_count}\n`;
    if (r.sample) out += `  ${previewObs(r.sample)}\n`;
    out += "\n";
  }
  return out;
}

export async function handleGraphWalk(env: Env, params: Record<string, unknown>): Promise<string> {
  // Links round 1: orphans, unwoven and proposed are views of a mind with the links switch; for any other the walk has no such view, as
  // before. "unlinked" is the older name for orphans (the one number was split in two on 25 Nov 2026).
  const asked = ((params.view as string | undefined) ?? "sparse").toLowerCase();
  if ((asked === "orphans" || asked === "unwoven" || asked === "unlinked" || asked === "proposed" || asked === "names") && (await readMindFlag(env, "links"))) {
    // Links round 2: names is the dry run of the night's name pass. It works whether or not link_names is on, and writes nothing.
    if (asked === "names") return walkNames(env, params);
    const view = linkViewOf(asked);
    return view ? walkLinkView(env, params, view) : walkProposed(env, params);
  }
  // Phase 7 n5: the walk of one entity, then the links the mind made
  // itself among its memories; nothing more with none, or without
  // landing_question.
  return withLinked(await handleMindGraph(env, params), await linkedOfWalk(env, params));
}

/**
 * For view connections of an entity there is, for a mind with
 * landing_question on: the lines of its memories' links. Any other view,
 * or without the flag: none.
 */
async function linkedOfWalk(env: Env, params: Record<string, unknown>): Promise<string[]> {
  if (((params.view as string | undefined) ?? "sparse").toLowerCase() !== "connections") return [];
  const name = (params.name as string | undefined)?.trim();
  if (!name) return [];
  if (!(await readSideOn(env))) return [];
  const byName = (n: string) => dbOf(env).one(`SELECT id FROM entities WHERE name = $1`, [n]);
  // A name merged away: the links of the entity it went into, whose walk is shown (handleMindGraph).
  const ent = (await byName(name)) ?? (await viaAlias(env, name, byName))?.found;
  return ent ? linkedLines(await readLinkedOfEntity(env, Number(ent.id))) : [];
}
