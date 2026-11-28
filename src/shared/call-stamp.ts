/**
 * Which model a call's writes are stamped with (the model_stamp switch, off by default; migration 0005).
 *
 * The idea, re-implemented here, is mnemos's (Apache-2.0): a mind that runs on different models across sessions
 * wants to see which of its own lines were written under a model other than the one it is on now.
 *
 * The MCP dispatch (src/mcp/protocol.ts) resolves a stamp once per tools/call, when the mind has the switch on,
 * and runs the tool inside withCallStamp, so every writer that stamps (memory/context.ts stampColumns) and every
 * reader that tags (mind_search, ritual_orient) reads the same answer without being given the request. With the
 * switch off, or outside a tool call (the daemon, a test calling a handler directly), callStamp() is null and
 * nothing is stamped or tagged: today's behaviour.
 *
 * Where the model comes from, in this order, and never from anywhere else:
 *   1. an explicit `model` argument on the write (listed on the write verbs only with the switch on), or, on
 *      ritual_orient, the `model` it already takes;
 *   2. the model the mind named at its last ritual_orient in the same MCP session. A session is the
 *      Mcp-Session-Id header the server minted at `initialize` (only for a mind with the switch on) and the
 *      client sends back on every later request. The landing row keeps it (landings.session_id), so this is one
 *      indexed read and survives a restart;
 *   3. otherwise null: unsigned. A client's name (claude-code ...) says nothing about the model and is never read.
 *
 * A stamp is only ever the mind's own: the writers stamp the actors 'self' and 'self:<verb>', not a daemon pass,
 * the HTTP door, an import or a legacy row.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import type { Env } from "../types";
import { dbOf } from "../db";
import { landingModel } from "../memory/landings";
import { readMindFlag } from "./mind-settings";

/** The header MCP's streamable HTTP transport carries a session in. */
export const SESSION_HEADER = "Mcp-Session-Id";

/** What a session id may look like (the server mints a UUID; anything else a client sends is ignored). */
const SESSION_ID = /^[A-Za-z0-9._~-]{8,64}$/;

/** The write verbs that take an optional `model`, each listed with it only under the switch. */
export const MODEL_VERBS = [
  "mind_write", "episode_record", "spine_amend", "active_tense", "active_carry", "active_append", "active_context",
  "compass_assert", "predict", "ritual_tend", "lesson_keep",
] as const;

export interface CallStamp {
  /** The model the call's writes are stamped with, or null: unsigned. */
  model: string | null;
  /** The MCP session the call came in on, or null when the client sent none. */
  session: string | null;
  /** Where the model came from: the call's own argument, the session's last orient, or nowhere. */
  source: "argument" | "orient" | null;
}

const stamps = new AsyncLocalStorage<CallStamp>();

/** Runs one tool call under `stamp`. */
export function withCallStamp<T>(stamp: CallStamp | null, fn: () => Promise<T>): Promise<T> {
  return stamp ? stamps.run(stamp, fn) : fn();
}

/** The stamp of the tool call this runs under, or null (switch off, or not in a tool call). */
export function callStamp(): CallStamp | null {
  return stamps.getStore() ?? null;
}

/** The session a request says it is in, or null when it sent none or sent something that is not an id. */
export function sessionFromRequest(request: Request): string | null {
  const raw = request.headers.get(SESSION_HEADER)?.trim();
  return raw && SESSION_ID.test(raw) ? raw : null;
}

/** A new session id for an `initialize` (a UUID). */
export function mintSessionId(): string {
  return crypto.randomUUID();
}

/** Whether this mind has the model_stamp switch on, read now. A failed read is off. */
export function modelStampOn(env: Env): Promise<boolean> {
  return readMindFlag(env, "model_stamp");
}

/**
 * One model name as the stamp compares it: spaces collapsed, then trimmed, then lower-cased. The SQL in
 * memory/written-model.ts does the same in the same order (regexp_replace, btrim, lower).
 */
export function normalModel(s: string | null | undefined): string {
  return (s ?? "").replace(/\s+/g, " ").trim().toLowerCase();
}

/** The same name in another case or spacing is the same model. */
export function sameModel(a: string | null | undefined, b: string | null | undefined): boolean {
  return normalModel(a) === normalModel(b);
}

/** The model the mind named at the latest landing in `session`, or null (none named, or no such session). */
export async function sessionModel(env: Env, session: string): Promise<string | null> {
  const row = await dbOf(env).one<{ model: string | null }>(
    `SELECT model FROM landings WHERE session_id = $1 ORDER BY id DESC LIMIT 1`, [session]);
  return row?.model ?? null;
}

/**
 * The stamp for one tool call, or null when the mind has the switch off. Costs one read of the switch when off,
 * and, when on, at most one indexed read of the session's last landing. A failed read gives an unsigned stamp,
 * not a guess.
 */
export async function resolveCallStamp(
  env: Env, request: Request, tool: string, params: Record<string, unknown>,
): Promise<CallStamp | null> {
  if (!(await modelStampOn(env))) return null;
  const session = sessionFromRequest(request);
  if ((MODEL_VERBS as readonly string[]).includes(tool) || tool === "ritual_orient") {
    const named = landingModel(params.model);
    if (named) return { model: named, session, source: "argument" };
  }
  if (session) {
    try {
      const model = await sessionModel(env, session);
      if (model) return { model, session, source: "orient" };
    } catch (e) {
      console.error(`[model stamp] the session's model was not read (unsigned): ${e instanceof Error ? e.message : e}`);
    }
  }
  return { model: null, session, source: null };
}
