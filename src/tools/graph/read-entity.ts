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

  // Get observations, optionally filtered by context
  let observations;
  if (context) {
    observations = await dbOf(env).many(`SELECT id, content, salience, emotion, weight, context, added_at FROM observations WHERE entity_id = $1 AND context = $2 AND (valid_until IS NULL AND superseded_by IS NULL) ORDER BY added_at DESC`, [entity.id, context]);
  } else {
    observations = await dbOf(env).many(`SELECT id, content, salience, emotion, weight, context, added_at FROM observations WHERE entity_id = $1 AND (valid_until IS NULL AND superseded_by IS NULL) ORDER BY added_at DESC`, [entity.id]);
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
      output += `- ${obs.content}${emotion}${mark}\n`;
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
