/**
 * Active region — holding. What's animating right now.
 *
 * Verbs (R2):
 *   - active_open     — list open threads (default) or by status
 *   - active_carry    — add a thread
 *   - active_tense    — list/add/sit/resolve tensions
 *   - active_resolve  — resolve a thread or observation
 *   - active_context  — (Gate C, Mind Reshape 2) the third duration of carry.
 *                        Context = short-lived carry (this session, this
 *                        constraint); threads = long-lived carry; tensions =
 *                        contradictions carried. mind_context is retired from
 *                        the MCP surface as of this gate — this wraps the
 *                        same engine (handleMindContext) under Active.
 *
 * Wraps mind_thread, mind_tension, mind_resolve, mind_context. Stale-thread
 * metadata is surfaced from subconscious.living_surface.stale_threads (D3
 * daemon).
 *
 * Batch L: active_tense (add, sit, resolve) and active_resolve take because
 * (the memories the act rests on, for a mind with the links flag), kept as
 * links from the tension, thread or observation, and checked before
 * anything is written. Without because each is exactly what it was.
 */

import type { Env, MCPToolDefinition } from "../../types";
import { handleMindThread } from "./thread";
import { getSubconsciousState } from "../../daemon/state";
import { ACTIVE_STALE_SIGNAL, ACTIVE_OPEN_DESCRIPTION, ACTIVE_OPEN_PARAMS } from "../../voice/threads";

export async function handleActiveOpen(env: Env, params: Record<string, unknown>): Promise<string> {
  const status = (params.status as string | undefined) ?? "active";
  const listOutput = await handleMindThread(env, { action: "list", status, verbose: params.verbose });

  // Append stale-thread warning if D3 produced signal
  const subconscious = await getSubconsciousState(env);
  const stale = (
    (subconscious as unknown as Record<string, unknown>)?.living_surface as Record<string, unknown> | undefined
  )?.stale_threads as { cooling: number; stale: number; graveyard: number } | undefined;
  if (stale && (stale.cooling || stale.stale || stale.graveyard)) {
    return ACTIVE_STALE_SIGNAL(listOutput, stale.cooling, stale.stale, stale.graveyard);
  }
  return listOutput;
}

export const ACTIVE_OPEN_TOOL: MCPToolDefinition = {
  name: "active_open",
  description: ACTIVE_OPEN_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      status: { type: "string", enum: ["active", "resolved", "all"] },
      verbose: { type: "boolean", description: ACTIVE_OPEN_PARAMS.verbose }
    },
    required: []
  }
};
