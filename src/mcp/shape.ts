/**
 * The tools a mind is listed (house common ground, 18 Dec 2026; Mary, 18 Dec: the whole system moves to them;
 * docs/tool-shape.md): the twelve of the shape, the six pinned ones with Claude Code's alwaysLoad, and each grown organ
 * as one tool. The verbs beneath them (mcp/registry.ts, the switched ones, grown verbs) are no longer listed, and a
 * call by a verb's own name is refused with the call that replaced it (mcp/surface.ts retiredTool). The map goes out as
 * the server's instructions at initialize. The house's own sentences name the new calls (Mary, 19 Dec 2026); a reply
 * is sent as it was written, so a memory reads word for word as the mind kept it.
 *
 * A call of a tool of the shape becomes a call of a verb before anything else runs (mcp/protocol.ts): the verb's
 * parameter check, write receipt, model stamp and tool_log all see the verb, as they did when minds called it.
 */

import type { GrownOrgan } from "../memory/organs";
import type { MCPToolDefinition } from "../types";
import { listToolName } from "../shared/text";
import { shapeDefinition, shapeSpec, shapeSpecs, type ShapeFlags, type ShapeSpec } from "../tools/shape/kit";
import { SHAPE_TOOL_NAMES } from "../tools/shape/index";
import { organToolSpec } from "../tools/shape/organ";
import { limitInput } from "./input-limits";
import { ORGAN_ACTION_SAID } from "../voice/shape";

/** Claude Code loads a tool with this up front, outside its tool search (per tool; Claude Code 2.1.285 and later). */
export const ALWAYS_LOAD_META = { "anthropic/alwaysLoad": true } as const;

/**
 * The organs listed as one tool each: every grown organ whose name is free (not a tool of the shape, not a verb's
 * name) and whose verbs answer by their own names. Any other keeps its verbs listed as they were.
 */
export function organSpecs(grown: readonly GrownOrgan[], verbs: readonly MCPToolDefinition[]): ShapeSpec[] {
  const listed = new Set(verbs.map((t) => t.name));
  const out: ShapeSpec[] = [];
  for (const organ of grown) {
    if (SHAPE_TOOL_NAMES.has(organ.name) || listed.has(organ.name)) continue;
    const spec = organToolSpec(organ, (name) => listed.has(name));
    if (spec) out.push(spec);
  }
  return out;
}

/** The old names an organ listed as one tool no longer needs listed. */
function organVerbNames(specs: readonly ShapeSpec[], grown: readonly GrownOrgan[]): Set<string> {
  const names = new Set<string>();
  for (const spec of specs) {
    const organ = grown.find((o) => o.name === spec.name);
    if (!organ) continue;
    for (const v of organ.verbs) names.add(`${organ.name}_${v.verb}`);
    if (organ.archetype === "open_close") names.add(`${organ.name}_close`);
    names.add(listToolName(organ.name));
  }
  return names;
}

const listed = (spec: ShapeSpec, flags: ShapeFlags): MCPToolDefinition => {
  const def = limitInput(shapeDefinition(spec, flags));
  return spec.pinned ? { ...def, _meta: ALWAYS_LOAD_META } : def;
};

/** What tools/list shows a mind: the twelve, its organs as one tool each, and the verbs of an organ that could not be one tool. */
export function shapedList(flags: ShapeFlags, grown: readonly GrownOrgan[], verbs: MCPToolDefinition[]): MCPToolDefinition[] {
  const organs = organSpecs(grown, verbs);
  const tools = [...shapeSpecs().map((s) => listed(s, flags)), ...organs.map((s) => listed(s, flags))];
  const asOne = organVerbNames(organs, grown);
  const keptOrganVerbs = verbs.filter((t) => grown.some((o) => t.name.startsWith(`${o.name}_`)) && !asOne.has(t.name));
  return [...tools, ...keptOrganVerbs];
}

/** The spec a call names: one of the twelve, or one of the mind's organs as one tool. */
export function specFor(name: string, grown: readonly GrownOrgan[], verbs: MCPToolDefinition[]): ShapeSpec | undefined {
  return shapeSpec(name) ?? organSpecs(grown, verbs).find((s) => s.name === name);
}

/**
 * The new call a grown organ's old verb name is (its one tool, with that action), for the refusal of a call by the old
 * name (mcp/surface.ts retiredTool); null when no organ listed as one tool has a verb of that name.
 */
export function organVerbSaid(name: string, organs: readonly GrownOrgan[]): string | null {
  for (const organ of organs) {
    const verbs = [...organ.verbs.map((v) => v.verb), ...(organ.archetype === "open_close" ? ["close"] : []), "list"];
    for (const verb of verbs) {
      if (name === (verb === "list" ? listToolName(organ.name) : `${organ.name}_${verb}`)) return ORGAN_ACTION_SAID(organ.name, verb);
    }
  }
  return null;
}
