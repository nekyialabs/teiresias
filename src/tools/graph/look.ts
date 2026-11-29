/**
 * Network region — the entity graph. What I know and how it's wired together.
 * The 9th region (Gate A, RESHAPE-2-SPEC.md, approved 11 Jul 2026).
 *
 * Facade over the four legacy entity-graph handlers — look up, walk, survey,
 * shape. Same pattern as tools/drive/*.ts: parse params, defer to the
 * engine, render from what's known. Verbs:
 *
 *   - graph_look    — read one entity (absorbs mind_read_entity). Adds Gate F
 *                     affect surfacing (entities.affect_valence/arousal/n —
 *                     computed every tick, rendered nowhere until now) AND
 *                     enforces the Gate N #2 person rule: person/peer_ai/self
 *                     entities get graph skeleton ONLY (name, type, relation
 *                     edges, observation count) + a pointer to bond_enter.
 *                     Bonds owns the felt read of people — graph_look never
 *                     renders observation content, relational warmth, or the
 *                     affect line for a person-shaped entity.
 *                     Also the walk (mode walk: traverse relations, absorbs
 *                     mind_graph) and the survey (mode survey: list/filter
 *                     entities, absorbs mind_list_entities), both pass-through.
 *   - graph_shape   — entity surgery: set_salience/edit/merge/archive_old
 *                     (absorbs mind_entity). Pass-through.
 *
 * C-2 (collision-audit.md) word-collision note, restated here so it isn't
 * only in a tool description: graph_shape's `archive_old` action sets
 * entities.salience = 'archive' (a salience TIER, entity-level). This is a
 * DIFFERENT mechanism from observations.archived_at (the observation-level
 * timestamp Surgery's mind_archive owns). Same English word, two unrelated
 * columns on two different tables — don't conflate them when reasoning about
 * recoverability; archive_old is not "the same archive" as mind_archive.
 *
 * Graph by id: relations are walked by from_entity_id / to_entity_id (0028),
 * falling back to the names where the backfill left an id NULL, so no edge
 * is lost and a rename no longer breaks one; an edge whose other end is no
 * entity says "(by name only)". graph_look also marks a told or derived
 * observation. The survey lists entities and walks no edge, and graph_shape
 * writes.
 *
 * Phase 7 n5, only for a mind with landing_question on: the walk with view
 * connections ends with one line for each link between the entity's
 * memories and any other that the mind made, or accepted in ritual_tend,
 * and each gist of them it accepted there, said as what it did
 * (memory/lineage.ts): never a link only proposed, or a shadow row.
 * With none, or without the flag, the walk is as it was.
 *
 * A name merged away (0050) that no live entity has is the entity it went
 * into, for graph_look and graph_walk connections alike, and the first line
 * of the reply says so (memory/aliases.ts; Ghost, 5 Oct). graph_shape
 * follows it too, except to rename (tools/graph/shape.ts).
 *
 * Ageing (phase 7 n6; Simon 1, Ghost 2): graph_look lists a belief the mind
 * overturned in full, where it was. For an armed mind, when the memories it
 * lists include one quiet where memories come unprompted, one line after
 * them names its overturn and the link (memory/ageing.ts quietFoundLine).
 * A person is listed by count only, so nothing
 * is added there; for any other mind nothing is added.
 */

import type { Env, MCPToolDefinition } from "../../types";
import { handleMindReadEntity } from "./read-entity";
import { SOMATIC_MIN_MEMORIES, somaticPhrase } from "../../daemon/somatic";
import { edgeTag, edgesOf } from "../../memory/marks";
import { aliasesOf, onFirstLine, viaAlias, MergedName } from "../../memory/aliases";
import { ageingKey, quietFoundLine, readAgeingLens } from "../../memory/ageing";
import { MERGED_NAME_READ, MERGED_NAME_WENT } from "../../voice/memory";
import {
  ALIASES_LINE, GRAPH_FELT_CHARGE, GRAPH_SKELETON_HEADING, GRAPH_PERSON_NOTE, GRAPH_LOOK_NEEDS_NAME, GRAPH_ENTITY_NOT_FOUND,
  GRAPH_LOOK_DESCRIPTION, GRAPH_LOOK_PARAMS,
} from "../../voice/graph";
import { aboutThisBlock } from "../../memory/memory-entities";
import { handleGraphWalk } from "./walk";
import { handleGraphSurvey } from "./survey";
import { OBSERVATION_LIVE } from "../../memory/unlinked";
import { dbOf } from "../../db";

/** entity_type values that route to Bonds instead of a full graph_look render (Gate N #2). */
export const PERSON_ENTITY_TYPES = ["person", "peer_ai", "self"];

interface EntityAffectRow {
  id: number;
  name: string;
  entity_type: string;
  affect_valence: number | null;
  affect_arousal: number | null;
  affect_n: number | null;
}

/** "felt charge: warm-leaning (v +0.40, a 0.30, n=12)" — or null under the floor of SOMATIC_MIN_MEMORIES (n is memories, item 12). */
function feltChargeLine(valence: number | null, arousal: number | null, n: number | null): string | null {
  if (!n || n < SOMATIC_MIN_MEMORIES) return null;
  const phrase = somaticPhrase(valence, arousal);
  if (!phrase) return null;
  const lean = phrase.replace(/^sits /, "").replace(/ in me$/, "");
  const v = valence ?? 0;
  const vStr = `${v >= 0 ? "+" : ""}${v.toFixed(2)}`;
  const aStr = (arousal ?? 0).toFixed(2);
  return GRAPH_FELT_CHARGE(lean, vStr, aStr, n);
}

/** Graph skeleton only, for person-shaped entities. Points to bond_enter for the felt read. */
async function renderPersonSkeleton(env: Env, entity: EntityAffectRow): Promise<string> {
  const obsCountRow = (await dbOf(env).one(`
    SELECT COUNT(*) AS n FROM observations o
    WHERE (o.person_id = $1 OR o.node_id = $1 OR o.entity_id = $1) AND ${OBSERVATION_LIVE}
  `, [entity.id])) as { n: string | number } | null;
  const obsCount = Number(obsCountRow?.n ?? 0);

  const relRows = (await edgesOf(env, entity.id, entity.name)).map((e) => ({
    relation_type: e.relationType, other: `${e.other}${edgeTag(e)}`, direction: e.direction,
  }));

  let out = GRAPH_SKELETON_HEADING(entity.name, entity.entity_type);
  const aliases = await aliasesOf(env, entity.id);
  if (aliases.length) out += `${ALIASES_LINE(aliases)}\n`;
  out += `Observations: ${obsCount}\n`;
  out += `Relations (${relRows.length}):\n`;
  if (!relRows.length) {
    out += "_none_\n";
  } else {
    for (const r of relRows) {
      const dir = r.direction === "out" ? "→" : "←";
      out += `  ${dir} [${r.relation_type}] ${r.other}\n`;
    }
  }
  out += GRAPH_PERSON_NOTE(entity.name);
  return out;
}

export async function handleGraphLook(env: Env, params: Record<string, unknown>): Promise<string> {
  // The observations the text lists, for ageing below.
  const rendered: number[] = [];
  const out = await graphLook(env, params, rendered);
  // Ageing (phase 7 n6; Simon 1, Ghost 2): a belief the mind overturned is
  // listed in full, where it was; for an armed mind one line after names its
  // overturn (memory/ageing.ts quietFoundLine).
  // For any other mind, a person (no memory listed), or none quiet: as it was.
  if (!rendered.length) return out;
  const line = quietFoundLine(await readAgeingLens(env, { weights: false }), rendered.map((id) => ageingKey("observations", id)));
  return line ? `${out.trimEnd()}\n\n${line}\n` : out;
}

async function graphLook(env: Env, params: Record<string, unknown>, rendered: number[]): Promise<string> {
  const name = params.name as string | undefined;
  if (!name) return GRAPH_LOOK_NEEDS_NAME;

  const byName = async (n: string) => (await dbOf(env).one(`SELECT id, name, entity_type, affect_valence, affect_arousal, affect_n FROM entities WHERE name = $1`, [n])) as EntityAffectRow | null;

  let entity = await byName(name);
  // No live entity has the name: the one it was merged into, said on the first line.
  let merged: MergedName | null = null;
  if (!entity) {
    const via = await viaAlias(env, name, byName);
    if (!via?.found) return GRAPH_ENTITY_NOT_FOUND(name, via ? MERGED_NAME_WENT(via.merged) : "");
    entity = via.found;
    merged = via.merged;
  }
  const said = (out: string) => (merged ? onFirstLine(out, MERGED_NAME_READ(merged)) : out);

  if (PERSON_ENTITY_TYPES.includes(entity.entity_type)) {
    return said(await renderPersonSkeleton(env, entity));
  }

  const base = await handleMindReadEntity(env, merged ? { ...params, name: entity.name } : params, { rendered });
  const charge = feltChargeLine(entity.affect_valence, entity.affect_arousal, entity.affect_n);
  // What is about it, of every kind (memory_entities, 0011): nothing at all when no memory is.
  const about = await aboutThisBlock(env, entity.id);
  const text = about ? `${base.trimEnd()}\n\n${about}` : base;
  return said(charge ? `${text}\n${charge}\n` : text);
}

export const GRAPH_LOOK_TOOL: MCPToolDefinition = {
  name: "graph_look",
  description: GRAPH_LOOK_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      mode: { type: "string", enum: ["look", "walk", "survey"], description: GRAPH_LOOK_PARAMS.mode },
      name: { type: "string", description: GRAPH_LOOK_PARAMS.name },
      context: { type: "string", description: GRAPH_LOOK_PARAMS.context },
      view: {
        type: "string",
        enum: ["sparse", "disconnected", "hubs", "empty", "connections"],
        description: GRAPH_LOOK_PARAMS.view
      },
      entity_type: { type: "string", description: GRAPH_LOOK_PARAMS.entity_type },
      limit: { type: "number", description: GRAPH_LOOK_PARAMS.limit }
    },
    required: []
  }
};

export async function graphLookVerb(env: Env, params: Record<string, unknown>): Promise<string> {
  const mode = (params.mode as string | undefined) ?? "look";
  if (mode === "walk") return handleGraphWalk(env, params);
  if (mode === "survey") return handleGraphSurvey(env, params);
  if (mode !== "look") return `graph_look: mode must be look, walk or survey (not '${mode}').`;
  return handleGraphLook(env, params);
}
