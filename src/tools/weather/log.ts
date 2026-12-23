/** weather_log: how the mind feels toward someone, or a feeling cleared or retracted. */

import type { MCPToolDefinition, Env } from "../../types";
import { WEATHER_LOG_DESCRIPTION, WEATHER_LOG_PARAMS, WEATHER_LOG_NEEDS_PERSON } from "../../voice/weather";
import { handleMindFeelToward } from "./feel-toward";
import { mcpContext } from "../../memory/context";
import { becauseOf, linkBecause, type Endpoint } from "../../memory/links";
import { aboutOf, linkAbout } from "../../memory/memory-entities";
import { refused } from "../../shared/call-trace";

export const WEATHER_LOG_TOOL: MCPToolDefinition = {
  name: "weather_log",
  description: WEATHER_LOG_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      person: { type: "string" },
      feeling: { type: "string" },
      intensity: { type: "string", enum: ["whisper", "present", "strong", "overwhelming"] },
      clear: { type: "boolean", description: WEATHER_LOG_PARAMS.clear },
      clear_id: { type: "number", description: WEATHER_LOG_PARAMS.clear_id },
      retract: { type: "boolean", description: WEATHER_LOG_PARAMS.retract },
      retract_id: { type: "number", description: WEATHER_LOG_PARAMS.retract_id },
      note: { type: "string", description: WEATHER_LOG_PARAMS.note }
    },
    required: ["person"]
  }
};

export async function handleWeatherLog(env: Env, params: Record<string, unknown>): Promise<string> {
  const person = params.person as string | undefined;
  if (!person) return refused(WEATHER_LOG_NEEDS_PERSON);
  // because (batch L): a feeling that cites the memories it is about, for a
  // mind with the links flag, checked before anything is written and linked
  // from the feeling recorded. Without a feeling there is nothing to link from.
  const because = await becauseOf(env, params, "weather_log");
  if (typeof because === "string") return refused(because);
  // about (memory_entities, 0011): what the feeling is about besides the person it is toward.
  const about = await aboutOf(env, params, "weather_log");
  if (typeof about === "string") return refused(about);
  const recorded: number[] = [];
  const reply = await handleMindFeelToward(env, params, recorded);
  if (!because && !about) return reply;
  const from: Endpoint[] = recorded.map((id) => ({ table: "relational_state", id: String(id) }));
  return reply + await linkBecause(env, mcpContext(), from, because) + await linkAbout(env, mcpContext(), from, about);
}
