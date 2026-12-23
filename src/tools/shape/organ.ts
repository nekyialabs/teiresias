/**
 * A grown organ as one tool (the new tool shape, docs/tool-shape.md; the 7 Dec design's F8): the organ's name, with
 * an action for each of its verbs, close for an open_close organ, and list. Each action is the verb the organ has
 * always had (tools/organ/grown.ts), called by its own name.
 */

import type { GrownOrgan } from "../../memory/organs";
import { grownToolDefinitions } from "../organ/grown";
import { listToolName } from "../../shared/text";
import { ORGAN_TOOL_CLOSE, ORGAN_TOOL_DESCRIPTION, ORGAN_TOOL_LIST, ORGAN_TOOL_VERB } from "../../voice/shape";
import { one, type ShapeAction, type ShapeSpec } from "./kit";

/** The organ's one tool, or null when its verbs' names would not reach its own verbs (a name another organ's verb took first). */
export function organToolSpec(organ: GrownOrgan, answers: (name: string) => boolean): ShapeSpec | null {
  const defs = grownToolDefinitions(organ);
  const fields: Record<string, Record<string, unknown>> = {};
  const actions: ShapeAction[] = [];
  for (const def of defs) {
    const props = (def.inputSchema as { properties?: Record<string, Record<string, unknown>> }).properties ?? {};
    for (const [k, v] of Object.entries(props)) if (k !== "allow_repeat" && !(k in fields)) fields[k] = v;
    const action = def.name === listToolName(organ.name) ? "list"
      : def.name === `${organ.name}_close` && organ.archetype === "open_close" ? "close"
      : def.name.slice(organ.name.length + 1);
    if (!answers(def.name)) continue;
    const verb = organ.verbs.find((v) => `${organ.name}_${v.verb}` === def.name);
    const words = action === "list" ? ORGAN_TOOL_LIST : action === "close" && !verb ? ORGAN_TOOL_CLOSE : ORGAN_TOOL_VERB(action, verb?.description ?? "");
    actions.push({
      name: action, words, writes: action !== "list", fields: Object.keys(props).filter((k) => k !== "allow_repeat"),
      route: (p) => one(def.name, p, ["action"]),
    });
  }
  if (!actions.length) return null;
  return { name: organ.name, pinned: false, description: ORGAN_TOOL_DESCRIPTION(organ.name, organ.purpose), selector: "action", selectorRequired: true, fields, actions };
}
