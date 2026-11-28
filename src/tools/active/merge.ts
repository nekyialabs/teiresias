/** active_merge (thread_areas): fold one thread into another. */

import type { Env, MCPToolDefinition } from "../../types";
import { mcpContext } from "../../memory/context";
import { mergeThreads } from "../../memory/threads";
import { THREAD_MERGED, ACTIVE_MERGE_DESCRIPTION, ACTIVE_MERGE_PARAMS } from "../../voice/threads";
import { text } from "./amend";

// active_merge's definition.
export const ACTIVE_MERGE_TOOL: MCPToolDefinition = {
  name: "active_merge",
  description: ACTIVE_MERGE_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      from_id: { type: "string", description: ACTIVE_MERGE_PARAMS.from_id },
      into_id: { type: "string", description: ACTIVE_MERGE_PARAMS.into_id },
      note: { type: "string", description: ACTIVE_MERGE_PARAMS.note },
    },
    required: ["from_id", "into_id"],
  },
};

export async function handleActiveMerge(env: Env, params: Record<string, unknown>): Promise<string> {
  const from = text(params.from_id);
  const into = text(params.into_id);
  const done = await mergeThreads(env, mcpContext(), from, into, typeof params.note === "string" ? params.note : null);
  return done.ok ? THREAD_MERGED(from, into) : done.message;
}
