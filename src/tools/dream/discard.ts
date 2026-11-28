/** dream_discard: the redirect stub; discarding a proposal or an orphan is ritual_tend's. */

import type { MCPToolDefinition, Env } from "../../types";
import {
  DREAM_DISCARD_DESCRIPTION, DREAM_REJECT_MOVED, DREAM_ARCHIVE_MOVED, DREAM_DISCARD_NEEDS,
} from "../../voice/dreams";

export const DREAM_DISCARD_TOOL: MCPToolDefinition = {
  name: "dream_discard",
  description: DREAM_DISCARD_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      proposal_id: { type: "number" },
      observation_id: { type: "number" }
    },
    required: []
  }
};

export async function handleDreamDiscard(_env: Env, params: Record<string, unknown>): Promise<string> {
  const proposalId = params.proposal_id as number | undefined;
  const observationId = params.observation_id as number | undefined;

  if (proposalId) {
    return DREAM_REJECT_MOVED;
  }
  if (observationId) {
    return DREAM_ARCHIVE_MOVED(observationId);
  }
  return DREAM_DISCARD_NEEDS;
}
