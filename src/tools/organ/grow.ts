/**
 * Region facade: Organs (phase 3 step 11).
 *
 *   organ_grow         propose a grown organ into ritual_tend, or retire one
 *   <organ>_<verb>     a grown organ's verb: one organ_entries row, or with
 *                      list: true its newest entries
 *   <organ>_close      an open_close organ's close: an open entry gets its
 *                      outcome
 *   <organ>_list       every grown organ's read: its entries newest first,
 *                      each with its id and date, by filter (open, closed or
 *                      all; open_close only) and limit. Writes nothing.
 *                      Made, like close: not one of the organ's 3 verbs.
 *
 * The rules are src/memory/organs.ts's. What tools/call answers to is
 * src/mcp/surface.ts's, which hands these handlers the names every tool
 * already has (for collisions) and a way to forget its cached surface once
 * an organ is retired.
 */

import type { Env, MCPToolDefinition } from "../../types";
import { checkOrganIsFree, grownToolNames, proposeOrganGrowth, readOrganSpec, retireOrgan } from "../../memory/organs";
import { withAllowRepeat } from "../../memory/receipts";
import { ARCHETYPES, FIELD_TYPES } from "../../shared/constants";
import {
  ORGAN_GROW_DESCRIPTION, ORGAN_GROW_PARAMS, ORGAN_NO_LIVE, ORGAN_RETIRED, ORGAN_NOT_PROPOSED, ORGAN_PROPOSED,
  ORGAN_WAITS, ORGAN_ONCE_GROWN,
} from "../../voice/organs";
import { text } from "./grown";
import { dbOf } from "../../db";

export const ORGAN_GROW_TOOL: MCPToolDefinition = withAllowRepeat({
  name: "organ_grow",
  description: ORGAN_GROW_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      name: { type: "string", description: ORGAN_GROW_PARAMS.name },
      archetype: { type: "string", enum: [...ARCHETYPES], description: ORGAN_GROW_PARAMS.archetype },
      purpose: { type: "string", description: ORGAN_GROW_PARAMS.purpose },
      verbs: {
        type: "array",
        description: ORGAN_GROW_PARAMS.verbs,
        items: {
          type: "object",
          properties: {
            verb: { type: "string", description: ORGAN_GROW_PARAMS.verbs_item_verb },
            description: { type: "string", description: ORGAN_GROW_PARAMS.verbs_item_description },
            fields: {
              type: "array",
              description: ORGAN_GROW_PARAMS.verbs_item_fields,
              items: {
                type: "object",
                properties: {
                  name: { type: "string" },
                  type: { type: "string", enum: [...FIELD_TYPES] },
                  enum: { type: "array", items: { type: "string" }, description: ORGAN_GROW_PARAMS.verbs_item_fields_item_enum },
                  required: { type: "boolean" },
                  description: { type: "string" },
                },
                required: ["name", "type"],
              },
            },
          },
          required: ["verb", "description"],
        },
      },
      feeds: {
        type: "object",
        description: ORGAN_GROW_PARAMS.feeds,
        properties: { search: { type: "boolean" }, orient: { type: "boolean" } },
      },
      why: { type: "string", description: ORGAN_GROW_PARAMS.why },
      retire: { type: "string", description: ORGAN_GROW_PARAMS.retire },
      reason: { type: "string", description: ORGAN_GROW_PARAMS.reason },
    },
    required: [],
  },
});

/** organ_grow. `toolNames` answers every name tools/call knows; `forget` drops the cached surface. */
export async function handleOrganGrow(
  env: Env,
  params: Record<string, unknown>,
  toolNames: () => Promise<ReadonlySet<string>>,
  forget: () => void
): Promise<string> {
  const retire = text(params.retire);
  if (retire) {
    const done = await retireOrgan(env, retire.toLowerCase(), text(params.reason));
    if (!done) return ORGAN_NO_LIVE(retire);
    forget();
    const kept = await dbOf(env).one(`SELECT COUNT(*) AS n FROM organ_entries WHERE organ = $1`, [retire.toLowerCase()]);
    return ORGAN_RETIRED(retire.toLowerCase(), Number(kept?.n ?? 0));
  }

  const { spec, problems } = readOrganSpec(params);
  if (!spec) return ORGAN_NOT_PROPOSED(problems.map((p) => `· ${p}`).join("\n"));
  const taken = await checkOrganIsFree(env, spec, await toolNames());
  if (taken.length) return ORGAN_NOT_PROPOSED(taken.map((p) => `· ${p}`).join("\n"));
  const id = await proposeOrganGrowth(env, spec, text(params.why));
  return [
    ORGAN_PROPOSED(spec.name, spec.archetype, id),
    ORGAN_WAITS(id),
    ORGAN_ONCE_GROWN(spec.name, grownToolNames(spec).map((t) => t.slice(spec.name.length + 1)).join(", ")),
  ].join("\n");
}
