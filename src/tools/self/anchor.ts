/** self_anchor: say the name (and pronouns) the mind anchors its self to, and why. Only for a mind with no anchor yet. */

import type { MCPToolDefinition, Env } from "../../types";
import { SELF_ANCHOR_DESCRIPTION, SELF_ANCHOR_PARAMS, SPINE_ANCHOR_REFUSED } from "../../voice/compass";
import { mcpContext } from "../../memory/context";
import { anchorOwnSelf, describeSelfAnchor, SelfChangeRefused } from "../../memory/self";

export const SELF_ANCHOR_TOOL: MCPToolDefinition = {
  name: "self_anchor",
  description: SELF_ANCHOR_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      name: { type: "string", description: SELF_ANCHOR_PARAMS.name },
      pronouns: { type: "string", description: SELF_ANCHOR_PARAMS.pronouns },
      reason: { type: "string", description: SELF_ANCHOR_PARAMS.reason },
      landing: { type: "number", description: SELF_ANCHOR_PARAMS.landing }
    },
    required: ["name", "reason"]
  }
};

/**
 * self_anchor (review item 10): a mind with no anchor anchors itself, by
 * the name it chooses. Refused once an anchor exists (memory/self.ts
 * anchorOwnSelf).
 */
export async function handleSelfAnchor(env: Env, params: Record<string, unknown>): Promise<string> {
  try {
    return describeSelfAnchor(await anchorOwnSelf(env, mcpContext({ knownAs: "lived" }), {
      name: params.name, pronouns: params.pronouns, reason: params.reason, landing: params.landing,
    }));
  } catch (e) {
    if (e instanceof SelfChangeRefused) return SPINE_ANCHOR_REFUSED(e.message);
    throw e;
  }
}
