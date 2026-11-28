/**
 * handleMindResolve — mark an observation metabolized with a resolution
 * note, optionally linked to the observation that resolved it.
 *
 * Resolution is the natural endpoint of a charge: surfaced, sat with,
 * and now folded back in.
 *
 * Served as active_resolve (below), one of the Active region's lifecycle verbs.
 */

import type { Env, MCPToolDefinition } from "../../types";
import {
  RESOLVE_NEEDS_TARGET, RESOLVE_NOT_FOUND, RESOLVE_DONE, RESOLVE_LINKED, ACTIVE_RESOLVE_DESCRIPTION,
} from "../../voice/threads";
import { handleMindThread } from "./thread";
import { mcpContext } from "../../memory/context";
import { becauseOf, linkBecause, Endpoint } from "../../memory/links";
import { dbOf } from "../../db";

export async function handleMindResolve(env: Env, params: Record<string, unknown>): Promise<string> {
  const observationId = params.observation_id as number;
  const textMatch = params.text_match as string;
  const resolutionNote = params.resolution_note as string;
  const linkedObservationId = params.linked_observation_id as number;

  // Find the observation with entity info
  let obs;
  if (observationId) {
    obs = await dbOf(env).one(`SELECT o.id, o.content, o.weight, o.charge, o.sit_count, e.name as entity_name
       FROM observations o
       JOIN entities e ON o.entity_id = e.id
       WHERE o.id = $1`, [observationId]);
  } else if (textMatch) {
    obs = await dbOf(env).one(`SELECT o.id, o.content, o.weight, o.charge, o.sit_count, e.name as entity_name
       FROM observations o
       JOIN entities e ON o.entity_id = e.id
       WHERE o.content LIKE $1 ORDER BY o.added_at DESC LIMIT 1`, [`%${textMatch}%`]);
  } else {
    return RESOLVE_NEEDS_TARGET;
  }

  if (!obs) {
    return RESOLVE_NOT_FOUND;
  }

  // Update the observation to metabolized
  await dbOf(env).exec(`UPDATE observations SET charge = 'metabolized', resolution_note = $1, resolved_at = NOW(), linked_observation_id = $2 WHERE id = $3`, [resolutionNote, linkedObservationId || null, obs.id]);

  const contentPreview = String(obs.content).slice(0, 80);
  let output = RESOLVE_DONE(obs.id, obs.entity_name, obs.weight, contentPreview, resolutionNote);

  if (linkedObservationId) {
    const linked = await dbOf(env).one(`SELECT o.content, e.name as entity_name FROM observations o JOIN entities e ON o.entity_id = e.id WHERE o.id = $1`, [linkedObservationId]);
    if (linked) {
      output += RESOLVE_LINKED(linkedObservationId, linked.entity_name, String(linked.content).slice(0, 60));
    }
  }

  return output;
}

export async function handleActiveResolve(env: Env, params: Record<string, unknown>): Promise<string> {
  // because (batch L): checked before anything is written; linked from the
  // thread or the observation resolved, with the resolution note as reason.
  const because = await becauseOf(env, params, "active_resolve", params.resolution_note ?? params.resolution);
  if (typeof because === "string") return because;
  // Thread-resolve and observation-resolve share the same MCP shape via resolution_note + thread_id/observation_id
  if (params.thread_id) {
    const reply = await handleMindThread(env, {
      action: "resolve",
      thread_id: params.thread_id,
      resolution: params.resolution_note ?? params.resolution,
    });
    if (!because) return reply;
    const from: Endpoint[] = reply.startsWith("Thread resolved:") ? [{ table: "threads", id: String(params.thread_id) }] : [];
    return reply + await linkBecause(env, mcpContext(), from, because);
  }
  const reply = await handleMindResolve(env, params);
  if (!because) return reply;
  const resolved = /^Resolved observation #(\d+)/.exec(reply);
  return reply + await linkBecause(env, mcpContext(), resolved ? [{ table: "observations", id: resolved[1] }] : [], because);
}

export const ACTIVE_RESOLVE_TOOL: MCPToolDefinition = {
  name: "active_resolve",
  description: ACTIVE_RESOLVE_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      thread_id: { type: "string" },
      observation_id: { type: "number" },
      text_match: { type: "string" },
      resolution_note: { type: "string" },
      linked_observation_id: { type: "number" }
    },
    required: ["resolution_note"]
  }
};
