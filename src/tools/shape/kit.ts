/**
 * The kit the new tool shape is built from (house common ground, 18 Dec 2026; docs/tool-shape.md).
 *
 * Each of the twelve tools is a spec: what it is for, its fields, and its actions. An action says which fields it
 * takes, which switch it needs (so a mind is listed only the actions it can use), and how a call becomes a call of
 * an old verb: `route` turns (tool, action, arguments) into the old verb and its arguments. The old verb then runs
 * exactly as it does when called by its own name (mcp/protocol.ts): its parameter check, its write receipt, the model
 * stamp and tool_log all see the old verb, so nothing the house reads by a tool's name changes.
 *
 * Fields a tool does not list still pass through to the old verb (`pass`), so a mind that knows an old field (where,
 * who, charge ...) can still give it.
 */

import type { Env, MCPToolDefinition, MCPToolHandler } from "../../types";
import { SHAPE_ACTION_LINE, SHAPE_ACTIONS_HEADING, type ActionWords } from "../../voice/shape";

/** The switches that change what a mind is listed (mcp/surface.ts reads them). */
export interface ShapeFlags {
  links: boolean;
  lessons: boolean;
  lessonTriggers: boolean;
  threadAreas: boolean;
  forgetting: boolean;
  landingQuestion: boolean;
  identityDiff: boolean;
  modelStamp: boolean;
}

/** Every switch on: what the generated pages and surface.json show. */
export const ALL_FLAGS: ShapeFlags = {
  links: true, lessons: true, lessonTriggers: true, threadAreas: true, forgetting: true,
  landingQuestion: true, identityDiff: true, modelStamp: true,
};

export type Params = Record<string, unknown>;

/** One call of an old verb. `handler`, when given, runs in place of the verb's own (a read or write the verbs lack). */
export interface ShapeCall {
  verb: string;
  params: Params;
  handler?: MCPToolHandler;
}

/**
 * What a call of the shape becomes: the old verbs to call, in order, and how their replies are said; or a refusal,
 * said as it is (nothing was written). `say` gets the replies in order; left out, they are joined by a blank line.
 */
export type Routed =
  | { calls: ShapeCall[]; say?: (replies: string[], env: Env) => string | Promise<string> }
  | { refusal: string };

export interface ShapeAction {
  /** The word in the selector. "" is the call with no selector given. */
  name: string;
  words: ActionWords;
  writes: boolean;
  /** The fields this action takes (listed for the mind only when the action is). */
  fields?: readonly string[];
  /** The switch this action needs; left out, it is always listed. */
  needs?: (f: ShapeFlags) => boolean;
  route(p: Params, f: ShapeFlags, env: Env): Routed | Promise<Routed>;
}

export interface ShapeSpec {
  name: string;
  /** Always loaded (Claude Code's alwaysLoad); the rest are found by search. */
  pinned: boolean;
  description: string;
  /** The field that chooses the action; none for a tool of one action. */
  selector?: "action" | "view" | "as";
  /** The selector must be given (true for action). */
  selectorRequired?: boolean;
  /** The selector's own words, in the schema. */
  selectorDescription?: string;
  /** Every field the tool can list, in the order they are listed. */
  fields: Record<string, Record<string, unknown>>;
  /** Fields listed only with a switch, whatever action takes them. */
  fieldNeeds?: Record<string, (f: ShapeFlags) => boolean>;
  /** Fields every action takes. */
  common?: readonly string[];
  actions: readonly ShapeAction[];
  /** Which action a call is, when the selector is not a plain word (remember's as). Returns the action's name or a refusal. */
  choose?: (p: Params, available: readonly ShapeAction[]) => string | { refusal: string };
}

const SPECS = new Map<string, ShapeSpec>();

/** The spec of a tool of the shape, by name. */
export function shapeSpec(name: string): ShapeSpec | undefined {
  return SPECS.get(name);
}

/** Every tool of the shape, in the order they are listed. */
export function shapeSpecs(): ShapeSpec[] {
  return [...SPECS.values()];
}

/** The actions this mind can use. */
export function availableActions(spec: ShapeSpec, flags: ShapeFlags): ShapeAction[] {
  return spec.actions.filter((a) => !a.needs || a.needs(flags));
}

/** The tool as this mind is listed it: only the actions it can use, and only their fields. */
export function shapeDefinition(spec: ShapeSpec, flags: ShapeFlags): MCPToolDefinition {
  const actions = availableActions(spec, flags);
  const wanted = new Set<string>([...(spec.common ?? []), ...actions.flatMap((a) => a.fields ?? [])]);
  const properties: Record<string, unknown> = {};
  if (spec.selector) {
    const names = actions.map((a) => a.name).filter((n) => n !== "");
    properties[spec.selector] = spec.selector === "as"
      ? { type: "string", description: spec.selectorDescription }
      : { type: "string", enum: names, ...(spec.selectorDescription ? { description: spec.selectorDescription } : {}) };
  }
  for (const [name, schema] of Object.entries(spec.fields)) {
    if (!wanted.has(name)) continue;
    const need = spec.fieldNeeds?.[name];
    if (need && !need(flags)) continue;
    properties[name] = schema;
  }
  let description = spec.description;
  if (spec.selector && actions.length) {
    description += SHAPE_ACTIONS_HEADING(spec.selector);
    for (const a of actions) description += SHAPE_ACTION_LINE(a.name, a.writes, a.words.line, spec.name, a.words.example);
  }
  return {
    name: spec.name,
    description,
    inputSchema: { type: "object", properties, required: spec.selector && spec.selectorRequired ? [spec.selector] : [] },
  };
}

/**
 * A tool of the shape: registered for the router and the listing, and returned as its definition with every switch
 * on (what references/generated/tools.md and surface.json show). Each file in src/tools/shape exports one, as
 * `export const <NAME>_TOOL = shapeTool({ name: "...", ... })`.
 */
export function shapeTool(spec: ShapeSpec): MCPToolDefinition {
  if (SPECS.has(spec.name)) throw new Error(`shape: ${spec.name} is defined twice`);
  for (const a of spec.actions) for (const f of a.fields ?? []) {
    if (!Object.hasOwn(spec.fields, f)) throw new Error(`shape: ${spec.name} ${a.name || "(none)"} takes ${f}, which it does not define`);
  }
  SPECS.set(spec.name, spec);
  return shapeDefinition(spec, ALL_FLAGS);
}

/** The refusal of a selector this mind has no action for: the actions it has, said. */
function noSuchAction(spec: ShapeSpec, given: unknown, actions: readonly ShapeAction[]): string {
  const names = actions.map((a) => a.name || "(none)").join(", ");
  const what = given === undefined || given === "" ? `say which ${spec.selector}` : `${spec.selector} ${JSON.stringify(given)} is not one of yours`;
  return `${spec.name}: ${what}: ${names}. Nothing was written.`;
}

/** A call of a tool of the shape, as old verbs. */
export async function routeShape(spec: ShapeSpec, params: Params, flags: ShapeFlags, env: Env): Promise<Routed> {
  const actions = availableActions(spec, flags);
  let chosen: string;
  if (spec.choose) {
    const c = spec.choose(params, actions);
    if (typeof c !== "string") return c;
    chosen = c;
  } else if (spec.selector) {
    const v = params[spec.selector];
    chosen = v === undefined || v === null ? "" : String(v);
  } else {
    chosen = "";
  }
  const action = actions.find((a) => a.name === chosen);
  if (!action) return { refusal: noSuchAction(spec, params[spec.selector ?? ""], actions) };
  return action.route(params, flags, env);
}

/**
 * The arguments for the old verb: the call's own, less the shape's fields in `drop`, with `set` laid over (a value of
 * undefined takes a field out). What the shape does not list passes through untouched.
 */
export function pass(p: Params, drop: readonly string[], set: Params = {}): Params {
  const out: Params = {};
  for (const [k, v] of Object.entries(p)) if (!drop.includes(k)) out[k] = v;
  for (const [k, v] of Object.entries(set)) {
    if (v === undefined) delete out[k];
    else out[k] = v;
  }
  return out;
}

/** One old verb, called with the call's arguments less the selector, and `set` over them. */
export const one = (verb: string, p: Params, drop: readonly string[], set: Params = {}): Routed => ({ calls: [{ verb, params: pass(p, drop, set) }] });

/** The schema a field has in an old verb's definition, with `over` laid on it: one field said one way across the house. */
export function fieldOf(def: MCPToolDefinition, field: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  const props = (def.inputSchema as { properties?: Record<string, Record<string, unknown>> }).properties ?? {};
  const schema = props[field];
  if (!schema) throw new Error(`shape: ${def.name} has no field ${field}`);
  return { ...schema, ...over };
}

/** Every field of an old verb's definition but the ones in `except`, as they are. */
export function fieldsOf(def: MCPToolDefinition, except: readonly string[] = []): Record<string, Record<string, unknown>> {
  const props = (def.inputSchema as { properties?: Record<string, Record<string, unknown>> }).properties ?? {};
  return Object.fromEntries(Object.entries(props).filter(([k]) => !except.includes(k)));
}

/** A trimmed string, or null. */
export const words = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
