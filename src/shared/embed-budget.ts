/**
 * An overall time budget for the embedding work of ONE tool call.
 *
 * Each embedding request has its own deadline (15-30 s, embedding-providers.ts),
 * and a tool call can make several in a row (a contradiction check, a vector, a
 * per-text fallback). Under a slowdown that adds up to longer than a client
 * will wait. The MCP dispatch (mcp/protocol.ts) opens a budget around each
 * tool handler; every embedding request inside it takes its deadline from what
 * is left, and once nothing is left the next one fails at once with
 * EmbedBudgetExhausted, which callers already treat as "embedding failed - the
 * backfill will retry". Outside a tool call (the daemon, a test calling a
 * handler directly) there is no budget and nothing changes.
 */

import { AsyncLocalStorage } from "node:async_hooks";

/** Milliseconds of embedding work one tool call may spend in all. */
export const TOOL_EMBED_BUDGET_MS = 25_000;

const budgets = new AsyncLocalStorage<{ endsAt: number }>();

/** Thrown, without a request being sent, when the tool call has spent its embedding budget. */
export class EmbedBudgetExhausted extends Error {
  constructor() {
    // DRAFT (Fable): for Simon
    super("This call has used up its time for embedding, so it was not tried again; the daemon's backfill will add the vector.");
    this.name = "EmbedBudgetExhausted";
  }
}

/** Run `fn` with `ms` of embedding time to spend (a tool call). Nested calls keep the earlier end. */
export function withEmbedBudget<T>(ms: number, fn: () => Promise<T>): Promise<T> {
  const outer = budgets.getStore();
  const endsAt = Math.min(Date.now() + ms, outer?.endsAt ?? Infinity);
  return budgets.run({ endsAt }, fn);
}

/** Milliseconds left of this call's budget, or null when there is none. */
export function embedBudgetLeftMs(): number | null {
  const slot = budgets.getStore();
  return slot ? slot.endsAt - Date.now() : null;
}
