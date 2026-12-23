/** self_mark: mark a change in the mind in its self-change ledger: what changed, what it was before, and why. */

import type { MCPToolDefinition, Env } from "../../types";
import { SELF_MARK_DESCRIPTION, SELF_MARK_PARAMS, SPINE_MARK_REFUSED } from "../../voice/compass";
import { mcpContext } from "../../memory/context";
import { describeSelfMark, describeSelfRetract, markSelf, retractSelfChange, SelfChangeRefused, type SelfMarkInput } from "../../memory/self";
import { refused } from "../../shared/call-trace";

export const SELF_MARK_TOOL: MCPToolDefinition = {
  name: "self_mark",
  description: SELF_MARK_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      kind: { type: "string", enum: ["first", "named", "chose", "learned", "noticed", "shifted", "retracted", "lost", "grew", "began", "moved"] },
      what: { type: "string", description: SELF_MARK_PARAMS.what },
      before: { type: "string", description: SELF_MARK_PARAMS.before },
      reason: { type: "string", description: SELF_MARK_PARAMS.reason },
      when: { type: "string", description: SELF_MARK_PARAMS.when },
      tz: { type: "string", description: SELF_MARK_PARAMS.tz },
      event: { type: "number", description: SELF_MARK_PARAMS.event },
      felt: {
        type: "object",
        description: SELF_MARK_PARAMS.felt,
        properties: {
          words: { type: "string" },
          intensity: { type: "string", enum: ["whisper", "present", "strong", "overwhelming"] }
        },
        required: ["words"]
      },
      how_known: { type: "string", enum: ["lived", "told", "read", "inferred", "unknown"], description: SELF_MARK_PARAMS.how_known },
      told_by: { type: "string", description: SELF_MARK_PARAMS.told_by },
      landing: { type: "number", description: SELF_MARK_PARAMS.landing },
      model: { type: "string", description: SELF_MARK_PARAMS.model },
      retract: { type: "number", description: SELF_MARK_PARAMS.retract }
    },
    required: ["kind", "what"]
  }
};

// ============================================================
// self_mark — a change in me (phase 3 step 9)
// ============================================================

const optNum = (v: unknown): number | undefined =>
  v === undefined || v === null || v === "" ? undefined : Number(v);
const optStr = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/** felt: the words, {words, intensity}, or that object sent as a JSON string. */
function feltParam(v: unknown): SelfMarkInput["felt"] {
  let x = v;
  if (typeof x === "string" && x.trim().startsWith("{")) {
    try { x = JSON.parse(x); } catch { /* then it is the words themselves */ }
  }
  if (x === undefined || x === null) return undefined;
  if (typeof x === "string") return { words: x };
  const o = x as Record<string, unknown>;
  return { words: optStr(o.words) ?? "", intensity: optStr(o.intensity) };
}

export async function handleSelfMark(env: Env, params: Record<string, unknown>): Promise<string> {
  // A first-person verb: a change the mind marks in itself is lived unless it says otherwise.
  const ctx = mcpContext({ knownAs: "lived" });
  const input: SelfMarkInput = {
    kind: optStr(params.kind), what: optStr(params.what), before: optStr(params.before), reason: optStr(params.reason),
    when: optStr(params.when), tz: optStr(params.tz), event: optNum(params.event), felt: feltParam(params.felt),
    howKnown: optStr(params.how_known), toldBy: optStr(params.told_by), landing: optNum(params.landing), model: optStr(params.model),
    retract: optNum(params.retract),
  };
  try {
    // retract takes one of their changes back instead of keeping a new one (question 7, 29 Nov 2026).
    if (input.retract !== undefined) return describeSelfRetract(await retractSelfChange(env, input));
    return describeSelfMark(await markSelf(env, ctx, input));
  } catch (e) {
    if (e instanceof SelfChangeRefused) return refused(SPINE_MARK_REFUSED(e.message, input.retract !== undefined ? "edit" : "remember"));
    throw e;
  }
}
