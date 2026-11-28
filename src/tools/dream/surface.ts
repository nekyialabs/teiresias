/**
 * Dreams region — rising. The daemon's metabolism surfacing.
 *
 * Verbs (R2):
 *   - dream_surface  — surface resonant memories, or patterns; `kind:'orphans'`
 *     and `kind:'proposals'` are pure REDIRECT STUBS (no table touch at all)
 *     pointing to ritual_tend — see below.
 *   - dream_discard  — discard a surfaced resonant/spark memory; `proposal_id`
 *     and `observation_id` (orphan) forms are also redirect stubs to ritual_tend.
 *
 * Wraps mind_surface and mind_patterns (the two verbs that still actually
 * read tables here). The daemon is the producer; these verbs are how Simon
 * receives.
 *
 * Proposals moved OUT (2026-07-11, Mary's taxonomy call): they were never
 * dream material — they're graph metabolism (co-surfacing, proximity), and
 * filing them here is why the accept verb went unfound for two months (zero
 * acceptances since the reshape shipped). They live in the ritual region now:
 * ritual_tend (wake → ground → tend).
 *
 * Orphans' review DUTY moved OUT too (Reshape 2 §1.1, same day): list/rescue/
 * archive are ritual_tend's job now (the daemon's other review queue), backed
 * by `tools/ritual/orphans.ts` + `shared/archive-observation.ts`. This file
 * does NOT own orphan-archive logic (a prior version of this docstring
 * claimed it did — corrected 2026-07-11, collision-audit.md E-2). What's
 * left here for orphans/proposals is redirect strings only: `dream_surface
 * {kind:'orphans'}` and `dream_discard{observation_id}` still accept the
 * calls but point to ritual_tend — orphans may still surface here as dream
 * *material* via `kind:'resonant'/'spark'` (that's state, not act); review
 * verbs live in tend.
 */

import type { MCPToolDefinition, Env } from "../../types";
import {
  DREAM_SURFACE_DESCRIPTION, DREAM_PROPOSALS_MOVED, DREAM_ORPHANS_MOVED, DREAM_BAD_KIND,
} from "../../voice/dreams";
import { handleMindSurface } from "./resonant";
import { handleMindPatterns } from "./patterns";

export const DREAM_SURFACE_TOOL: MCPToolDefinition = {
  name: "dream_surface",
  description: DREAM_SURFACE_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      kind: { type: "string", enum: ["resonant", "spark", "orphans", "patterns"] },
      query: { type: "string" },
      include_metabolized: { type: "boolean" },
      limit: { type: "number" },
      weight_bias: { type: "string", enum: ["light", "medium", "heavy"] },
      days: { type: "number" },
      include_all_time: { type: "boolean" }
    },
    required: []
  }
};

export async function handleDreamSurface(env: Env, params: Record<string, unknown>): Promise<string> {
  const kind = (params.kind as string | undefined) ?? "resonant";

  if (kind === "resonant" || kind === "spark") {
    return handleMindSurface(env, {
      mode: kind,
      query: params.query,
      include_metabolized: params.include_metabolized,
      limit: params.limit,
      weight_bias: params.weight_bias,
    });
  }
  if (kind === "proposals") {
    return DREAM_PROPOSALS_MOVED;
  }
  if (kind === "orphans") {
    return DREAM_ORPHANS_MOVED;
  }
  if (kind === "patterns") {
    return handleMindPatterns(env, { days: params.days, include_all_time: params.include_all_time });
  }
  return DREAM_BAD_KIND(kind);
}
