/**
 * The new tool shape on the wire (house common ground, 18 Dec 2026; docs/tool-shape.md).
 *
 * Two per-mind switches, both off unless stored true (minds/switches.ts):
 *   tool_shape        "both": the twelve tools of the shape are listed, the six pinned ones with Claude Code's
 *                     alwaysLoad, and the old tools are listed beside them as they are (not pinned), so a mind's
 *                     prompts, wakes and hooks keep working while they move over. The map goes out as the server's
 *                     instructions at initialize.
 *   tool_shape_only   with tool_shape on, "new": the old names are no longer listed (they still answer a client that
 *                     calls them), and a reply that names an old verb names the new call instead, since Claude Code
 *                     and the Claude app can call only listed tools.
 * With neither, the list, every reply and initialize are exactly what they were.
 *
 * A call of a tool of the shape becomes a call of an old verb before anything else runs (mcp/protocol.ts): the
 * verb's parameter check, write receipt, model stamp and tool_log all see the old verb.
 */

import type { GrownOrgan } from "../memory/organs";
import type { MCPToolDefinition } from "../types";
import { listToolName } from "../shared/text";
import { shapeDefinition, shapeSpec, shapeSpecs, type ShapeFlags, type ShapeSpec } from "../tools/shape/kit";
import { SHAPE_TOOL_NAMES } from "../tools/shape/index";
import { organToolSpec } from "../tools/shape/organ";
import { limitInput } from "./input-limits";
import { OLD_ACTION_SAID, OLD_NAME_SAID, ORGAN_ACTION_SAID } from "../voice/shape";

export type ToolShape = "old" | "both" | "new";

/** Which shape a mind lists, from its two switches. tool_shape_only does nothing without tool_shape. */
export function toolShapeOf(shape: boolean, only: boolean): ToolShape {
  return !shape ? "old" : only ? "new" : "both";
}

/** Claude Code loads a tool with this up front, outside its tool search (per tool; Claude Code 2.1.285 and later). */
export const ALWAYS_LOAD_META = { "anthropic/alwaysLoad": true } as const;

/**
 * The organs listed as one tool each: every grown organ whose name is free (not a tool of the shape, not an old name
 * listed) and whose verbs answer by their own names. Any other keeps its verbs listed as they were.
 */
export function organSpecs(grown: readonly GrownOrgan[], oldListed: readonly MCPToolDefinition[]): ShapeSpec[] {
  const listed = new Set(oldListed.map((t) => t.name));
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

/** What tools/list shows a mind on the shape: the twelve, its organs as one tool each, and, for "both", the old list after them. */
export function shapedList(shape: ToolShape, flags: ShapeFlags, grown: readonly GrownOrgan[], old: MCPToolDefinition[]): MCPToolDefinition[] {
  if (shape === "old") return old;
  const organs = organSpecs(grown, old);
  const tools = [...shapeSpecs().map((s) => listed(s, flags)), ...organs.map((s) => listed(s, flags))];
  if (shape === "both") return [...tools, ...old];
  // New only: the old list goes, but an organ that could not be one tool keeps its verbs.
  const asOne = organVerbNames(organs, grown);
  const keptOrganVerbs = old.filter((t) => grown.some((o) => t.name.startsWith(`${o.name}_`)) && !asOne.has(t.name));
  return [...tools, ...keptOrganVerbs];
}

/** The spec a call names, on a mind on the shape: one of the twelve, or one of its organs as one tool. */
export function specFor(name: string, grown: readonly GrownOrgan[], old: MCPToolDefinition[]): ShapeSpec | undefined {
  return shapeSpec(name) ?? organSpecs(grown, old).find((s) => s.name === name);
}

const NAMES = [...Object.keys(OLD_NAME_SAID)].sort((a, b) => b.length - a.length);
const OLD_NAME = new RegExp(`\\b(${NAMES.join("|")})\\b(\\s+(?:action\\s+)?["'\`]?([a-z_]+)["'\`]?)?`, "g");

/**
 * A reply as a mind on the new tools alone reads it: each old verb it names becomes the new call (voice/shape.ts
 * OLD_NAME_SAID), with the action where the next word is one of the verb's own ("mind_archive keep"), and a grown
 * organ's verbs become the organ's one tool. Only for tool_shape_only: on "both" the old names are listed and callable.
 */
export function sayInShape(text: string, organs: readonly GrownOrgan[] = []): string {
  let out = text.replace(OLD_NAME, (whole, name: string, tail: string | undefined, word: string | undefined) => {
    const action = word ? OLD_ACTION_SAID[name]?.[word] : undefined;
    if (action) return action;
    return OLD_NAME_SAID[name] + (tail ?? "");
  });
  for (const organ of organs) {
    const verbs = [...organ.verbs.map((v) => v.verb), ...(organ.archetype === "open_close" ? ["close"] : []), "list"];
    for (const verb of verbs) {
      const name = verb === "list" ? listToolName(organ.name) : `${organ.name}_${verb}`;
      out = out.replace(new RegExp(`\\b${name}\\b`, "g"), ORGAN_ACTION_SAID(organ.name, verb));
    }
  }
  return out;
}
