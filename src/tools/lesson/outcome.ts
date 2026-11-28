/** lesson_outcome: record how a lesson fared when it came up. */

import type { Env, MCPToolDefinition } from "../../types";
import { mcpContext } from "../../memory/context";
import { LessonInputError, cleanField, recordOutcome } from "../../memory/lessons";
import { withAllowRepeat } from "../../memory/receipts";
import {
  LESSON_HELPED, LESSON_WRONG, LESSON_RETIRED_REPLY, LESSON_CHILD_KEPT, LESSON_OUTCOME_NEEDS_ID,
  LESSON_OUTCOME_NEEDS_OUTCOME, LESSON_OUTCOME_DESCRIPTION, LESSON_OUTCOME_PARAMS,
} from "../../voice/lessons";

// lesson_outcome's definition.
export const LESSON_OUTCOME_TOOL: MCPToolDefinition = withAllowRepeat({
  name: "lesson_outcome",
  description: LESSON_OUTCOME_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      id: { type: "number", description: LESSON_OUTCOME_PARAMS.id },
      outcome: { type: "string", enum: ["helped", "wrong", "retire"] },
      note: { type: "string", description: LESSON_OUTCOME_PARAMS.note },
      broke: { type: "string", description: LESSON_OUTCOME_PARAMS.broke },
    },
    required: ["id", "outcome"],
  },
});

export async function handleLessonOutcome(env: Env, params: Record<string, unknown>): Promise<string> {
  const id = typeof params.id === "string" && /^\d+$/.test(params.id.trim()) ? Number(params.id) : params.id;
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) return LESSON_OUTCOME_NEEDS_ID;
  const outcome = cleanField(params.outcome);
  if (outcome !== "helped" && outcome !== "wrong" && outcome !== "retire") return LESSON_OUTCOME_NEEDS_OUTCOME(outcome ?? "undefined");
  try {
    const { lesson, child } = await recordOutcome(env, mcpContext({ knownAs: "inferred" }), id, {
      outcome, note: cleanField(params.note) ?? undefined, broke: cleanField(params.broke) ?? undefined,
    });
    const line = outcome === "helped" ? LESSON_HELPED(id, lesson.uses)
      : outcome === "wrong" ? LESSON_WRONG(id, lesson.wrong_count)
      : LESSON_RETIRED_REPLY(id);
    return child ? `${line}\n${LESSON_CHILD_KEPT(child.id)}` : line;
  } catch (e) {
    if (e instanceof LessonInputError) return e.message;
    throw e;
  }
}
