/** active_append: add a line to an open thread. */

import type { Env, MCPToolDefinition } from "../../types";
import { mcpContext } from "../../memory/context";
import { appendToThread } from "../../memory/threads";
import { withAllowRepeat } from "../../memory/receipts";
import {
  THREAD_APPEND_FULL, THREAD_APPEND_LINE_TOO_LONG, THREAD_APPEND_MISSING, THREAD_APPEND_NEEDS, THREAD_APPEND_RESOLVED,
  THREAD_APPENDED, ACTIVE_APPEND_DESCRIPTION, ACTIVE_APPEND_PARAMS,
} from "../../voice/threads";

// active_append's definition, listed in TOOLS after active_carry.
export const ACTIVE_APPEND_TOOL: MCPToolDefinition = withAllowRepeat({
  name: "active_append",
  description: ACTIVE_APPEND_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      thread_id: { type: "string", description: ACTIVE_APPEND_PARAMS.thread_id },
      text: { type: "string", description: ACTIVE_APPEND_PARAMS.text },
    },
    required: ["thread_id", "text"],
  },
});

export async function handleActiveAppend(env: Env, params: Record<string, unknown>): Promise<string> {
  const id = typeof params.thread_id === "string" ? params.thread_id.trim() : "";
  const text = typeof params.text === "string" ? params.text : "";
  if (!id || !text.trim()) return THREAD_APPEND_NEEDS;
  const done = await appendToThread(env, mcpContext(), id, text);
  if (done.ok) return THREAD_APPENDED(id, done.line);
  switch (done.reason) {
    case "missing": return THREAD_APPEND_MISSING(id);
    case "resolved": return THREAD_APPEND_RESOLVED(id);
    case "line_too_long": return THREAD_APPEND_LINE_TOO_LONG(done.length ?? 0);
    case "full": return THREAD_APPEND_FULL(id);
    default: return THREAD_APPEND_NEEDS;
  }
}
