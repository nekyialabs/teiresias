/**
 * handleMindReadEntity — read a single entity with observations and relations.
 * Tracks access.
 *
 * The engine under the `graph_look` verb (tools/graph/look.ts) (Gate A, Mind
 * Reshape 2). graph_look wraps this with the Gate N #2 person rule and
 * Gate F affect-line surfacing — this file has no knowledge of either.
 *
 * collision-audit.md E-3 used to flag a hidden write here (access_count and
 * last_accessed_at on every listed observation). Since 4 Oct a listing records
 * no read (Simon: listing is not reading), so this is side-effect free.
 *
 * Relations are walked by id (0028), by name where the id is NULL, and a
 * told or derived observation is marked.
 */

import type { Env } from "../../types";
import { badge, edgeTag, edgesOf, readMarks } from "../../memory/marks";
import { aliasesOf } from "../../memory/aliases";
import { ALIASES_LINE, GRAPH_READ_NOT_FOUND } from "../../voice/graph";
import { SEARCH_TAG_ARCHIVED } from "../../voice/memory";
import { OBSERVATION_CURRENT } from "../../memory/unlinked";
import { dbOf } from "../../db";

export async function handleMindReadEntity(
  env: Env,
  params: Record<string, unknown>,
  // rendered (ageing, phase 7 n6): given, it gets the id of each observation
  // the text lists; the text is the same with it or without.
  opts: { rendered?: number[] } = {},
): Promise<string> {
  const name = params.name as string;
  const context = params.context as string;

  // Find the entity (globally unique by name now)
  const entity = await dbOf(env).one(`SELECT id, name, entity_type, primary_context, salience, created_at FROM entities WHERE name = $1`, [name]) as any;

  if (!entity) {
    return GRAPH_READ_NOT_FOUND(name);
  }

  // Get observations, optionally filtered by context. Every one still true (round 2, reads M3): until then any end
  // date at all hid a memory, even one next month. One in the deep is listed with its tag.
  let observations;
  if (context) {
    observations = await dbOf(env).many(`SELECT o.id, o.content, o.salience, o.emotion, o.weight, o.context, o.added_at, o.archived_at FROM observations o WHERE o.entity_id = $1 AND o.context = $2 AND ${OBSERVATION_CURRENT} ORDER BY o.added_at DESC`, [entity.id, context]);
  } else {
    observations = await dbOf(env).many(`SELECT o.id, o.content, o.salience, o.emotion, o.weight, o.context, o.added_at, o.archived_at FROM observations o WHERE o.entity_id = $1 AND ${OBSERVATION_CURRENT} ORDER BY o.added_at DESC`, [entity.id]);
  }

  // Listing is not reading (Simon, 4 Oct): every observation of the entity
  // is listed here, so none is recorded as read. Reading counts as touch for
  // forgetting (daemon/archive.ts, orphans.ts), and one look at a person used to
  // hold all their memories from the deep. A read is a search hit shown, a
  // recall, a sit, an edit, or a read by id.
  const readObsIds = observations.map((o: any) => o.id as number).filter(Boolean);
  opts.rendered?.push(...readObsIds.map(Number));
  const obsMarks = await readMarks(env, "observations", readObsIds);

  // Build output
  let output = `## ${entity.name}\n`;
  output += `**Type:** ${entity.entity_type} | **Context:** ${entity.primary_context}\n`;
  // Other names kept for it (merged away, or added by hand); none, no line.
  const aliases = await aliasesOf(env, Number(entity.id));
  if (aliases.length) output += `${ALIASES_LINE(aliases)}\n`;
  output += `\n`;

  output += `### Observations (${observations?.length || 0})\n`;
  if (observations?.length) {
    for (const obs of observations) {
      const emotion = obs.emotion ? ` [${obs.emotion}]` : '';
      const mark = badge(obsMarks.get(String(obs.id)));
      const deep = obs.archived_at != null ? SEARCH_TAG_ARCHIVED : '';
      output += `- ${obs.content}${emotion}${deep}${mark}\n`;
    }
  } else {
    output += '_No observations_\n';
  }

  output += `\n### Relations\n`;
  const edges = await edgesOf(env, Number(entity.id), String(entity.name));
  const outgoing = edges.filter((e) => e.direction === 'out');
  const incoming = edges.filter((e) => e.direction === 'in');
  if (!edges.length) output += '_No relations_\n';
  if (outgoing.length) {
    output += '**Outgoing:**\n';
    for (const e of outgoing) output += `- --[${e.relationType}]--> ${e.other}${edgeTag(e)}\n`;
  }
  if (incoming.length) {
    output += '**Incoming:**\n';
    for (const e of incoming) output += `- <--[${e.relationType}]-- ${e.other}${edgeTag(e)}\n`;
  }
  return output;
}
