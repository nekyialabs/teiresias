/**
 * Which client program made a tool call, when it said.
 *
 * The MCP dispatch (src/mcp/protocol.ts) reads it from the request and runs the
 * tool inside withCallClient, so tool_log can name the program that called and the
 * landing log (memory/landing-log.ts) can say who was handed a landing, without
 * every handler being given the request. Outside a tool call (the daemon, a test
 * calling a handler directly) callClient() is null.
 *
 * A client is a name and nothing else: the X-Mind-Client header if the program sets
 * one, otherwise the first product name of its User-Agent ("claude-code/2.1.0 (...)"
 * is "claude-code"). Never an address, a key, a version, or anything the call carried.
 * What does not look like a short name is not kept.
 */

import { AsyncLocalStorage } from "node:async_hooks";

/** What tool_log.client and landing_log.client accept (their CHECK constraints say the same). */
export const CLIENT_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._:/()+-]{0,63}$/;

const calls = new AsyncLocalStorage<{ client: string | null }>();

/** Runs one tool call as made by `client` (null when it did not say). */
export function withCallClient<T>(client: string | null, fn: () => Promise<T>): Promise<T> {
  return calls.run({ client }, fn);
}

/** The client of the tool call this runs under, or null. */
export function callClient(): string | null {
  return calls.getStore()?.client ?? null;
}

/** A name as it would be kept, or null when it is not one. */
function cleaned(raw: string | null | undefined): string | null {
  const name = (raw ?? "").trim().replace(/\s+/g, " ").slice(0, 64);
  return CLIENT_NAME.test(name) ? name : null;
}

/** The client a request says it is: its X-Mind-Client header, else the product name in its User-Agent, else null. */
export function clientFromRequest(request: Request): string | null {
  const named = cleaned(request.headers.get("X-Mind-Client"));
  if (named) return named;
  const agent = request.headers.get("User-Agent")?.trim();
  if (!agent) return null;
  return cleaned(agent.split(/[\s/]/)[0]);
}
