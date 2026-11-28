/**
 * What a tool call's answer does not show: a write behind it that did not
 * land while the call itself was answered. Today that is co-surfacing
 * (src/daemon/state.ts recordCoSurfacing): its upsert failed on every
 * surface read from March to October, and the only trace was a server log
 * line nobody read.
 *
 * The MCP dispatch (src/mcp/protocol.ts) runs each handler inside
 * withCallTrace and writes the first trace to tool_log.err with ok true, as
 * it does for a search answered by word matches alone (embed_unavailable):
 * the call was answered, and its row says what was not kept. mind_health
 * reads it back (src/tools/mind/health.ts). A trace is a class, never
 * content (tool_log_err_class_check). Outside a tool call (the daemon, a
 * test calling a handler directly) traceCall does nothing.
 */

import { AsyncLocalStorage } from "node:async_hooks";

const calls = new AsyncLocalStorage<{ trace: string | null }>();

/** Runs one tool handler, and returns its answer with the first trace left during it. */
export async function withCallTrace<T>(fn: () => Promise<T>): Promise<{ value: T; trace: string | null }> {
  const slot: { trace: string | null } = { trace: null };
  const value = await calls.run(slot, fn);
  return { value, trace: slot.trace };
}

/** Leaves a trace on the tool call this runs under, if any; the first one stays. */
export function traceCall(trace: string): void {
  const slot = calls.getStore();
  if (slot && slot.trace === null) slot.trace = trace.slice(0, 128);
}
