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
 *
 * The same slot carries a refusal (Simon, 23 Dec 2026: "a refusal wants a
 * marker that is not its wording"). A handler that kept nothing returns its
 * sentence through refused() (it said no) or notKept() (the write did not
 * land), and the dispatch logs the call by that mark, whatever the sentence
 * says. remember reads it too: without it, "There is no value #9." was
 * logged as a success and answered under "remember: kept as ...".
 * Every verb remember calls marks its refusals; the verbs that do not yet
 * are still known by their words (src/mcp/protocol.ts isRefusal).
 */

import { AsyncLocalStorage } from "node:async_hooks";

/** Why a call kept nothing: it was refused, or its write did not land. */
export type Unkept = "refused" | "not_kept";

interface Slot {
  trace: string | null;
  /** The sentence the handler said it with, and which of the two it was. */
  unkept: { why: Unkept; text: string } | null;
}

const calls = new AsyncLocalStorage<Slot>();

/**
 * Runs one tool handler, and returns its answer with the first trace left during it and, when the answer is a
 * sentence marked refused or not kept, which. The mark counts only when the answer opens with that sentence: a
 * refusal a handler met on the way, and answered past, is not the call's own.
 */
export async function withCallTrace<T>(fn: () => Promise<T>): Promise<{ value: T; trace: string | null; unkept: Unkept | null }> {
  const slot: Slot = { trace: null, unkept: null };
  const value = await calls.run(slot, fn);
  const said = slot.unkept !== null && typeof value === "string" && value.startsWith(slot.unkept.text);
  return { value, trace: slot.trace, unkept: said ? slot.unkept!.why : null };
}

/** Leaves a trace on the tool call this runs under, if any; the first one stays. */
export function traceCall(trace: string): void {
  const slot = calls.getStore();
  if (slot && slot.trace === null) slot.trace = trace.slice(0, 128);
}

function mark(why: Unkept, text: string): string {
  const slot = calls.getStore();
  if (slot) slot.unkept = { why, text };
  return text;
}

/** The sentence, marked as this call's refusal: nothing was written, and the sentence says why. */
export const refused = (text: string): string => mark("refused", text);

/** The sentence, marked as a write that did not land: the call was good, and the house could not keep it. */
export const notKept = (text: string): string => mark("not_kept", text);
