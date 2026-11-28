/** active_amend (thread_areas): change a thread's title, area, priority, who it waits on, and when it comes back. */

import type { Env, MCPToolDefinition } from "../../types";
import { mcpContext } from "../../memory/context";
import { amendThread } from "../../memory/threads";
import { THREAD_AMENDED, ACTIVE_AMEND_DESCRIPTION, ACTIVE_AMEND_PARAMS } from "../../voice/threads";

// ---------------------------------------------------------------------------
// Thread areas (sleep wave, 0058; docs/sleep/build-plan.md D12, D13, D15 and P4).
//
// Nothing lists or calls these while thread_areas is off (the default).
// ---------------------------------------------------------------------------

const AREA_PRIORITIES = ["low", "medium", "high", "urgent", "critical"];

// active_amend's definition. Listed (mcp/surface.ts, after
// active_append) only for a mind with thread_areas on; not in TOOLS.
export const ACTIVE_AMEND_TOOL: MCPToolDefinition = {
  name: "active_amend",
  description: ACTIVE_AMEND_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      thread_id: { type: "string", description: ACTIVE_AMEND_PARAMS.thread_id },
      title: { type: "string", description: ACTIVE_AMEND_PARAMS.title },
      content: { type: "string", description: ACTIVE_AMEND_PARAMS.content },
      priority: { type: "string", enum: AREA_PRIORITIES },
      area: { type: "string", description: ACTIVE_AMEND_PARAMS.area },
      waiting_on: { type: "string", description: ACTIVE_AMEND_PARAMS.waiting_on },
      waiting_until: { type: "string", description: ACTIVE_AMEND_PARAMS.waiting_until },
      resurface_at: { type: "string", description: ACTIVE_AMEND_PARAMS.resurface_at },
      people: { type: "array", items: { type: "string" }, description: ACTIVE_AMEND_PARAMS.people },
      note: { type: "string", description: ACTIVE_AMEND_PARAMS.note },
    },
    required: ["thread_id"],
  },
};

export const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

export async function handleActiveAmend(env: Env, params: Record<string, unknown>): Promise<string> {
  const id = text(params.thread_id);
  const done = await amendThread(env, mcpContext(), id, {
    title: params.title, content: params.content, priority: params.priority, area: params.area, waiting_on: params.waiting_on,
    waiting_until: params.waiting_until, resurface_at: params.resurface_at, people: params.people, note: params.note,
  });
  return done.ok ? THREAD_AMENDED(id) : done.message;
}
