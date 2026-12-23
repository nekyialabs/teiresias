/**
 * references/generated/tools.md: the twelve tools every mind is listed (src/tools/shape/, docs/tool-shape.md), each
 * with its actions (what each does, the switch it needs, its fields, its example, and the verb it becomes, found by
 * asking the action's own route), and every verb beneath them, read from the real definitions. The always-on verbs are the registry's
 * (src/mcp/registry.ts); the switched ones are the definitions the surface allows only for a mind with the switch on
 * (src/mcp/surface.ts); what a switch adds to a verb that is always there is found by running the surface's own
 * layers over the registry and comparing.
 */

import ts from "typescript";

import { TOOLS } from "../../src/mcp/registry";
import {
  DRIVE_VERBS, aboutTools, forgettingTools, gistTools, landingTools, lessonTriggerTools, linksTools, reasonsKeptTools,
} from "../../src/mcp/surface";
import { limitInput } from "../../src/mcp/input-limits";
import { threadAreasTools } from "../../src/tools/active/carry";
import { ACTIVE_AMEND_TOOL } from "../../src/tools/active/amend";
import { ACTIVE_AREA_TOOL } from "../../src/tools/active/area";
import { ACTIVE_MERGE_TOOL } from "../../src/tools/active/merge";
import { LESSON_KEEP_TOOL } from "../../src/tools/lesson/keep";
import { LESSON_OUTCOME_TOOL } from "../../src/tools/lesson/outcome";
import { MIND_LINK_TOOL } from "../../src/tools/mind/link";
import { LANDING_ANSWER_TOOL } from "../../src/tools/landing/answer";
import { GROWTH_READ_TOOL } from "../../src/tools/growth/read";
import { SPINE_DIFF_TOOL } from "../../src/tools/spine/diff";
import { ORGAN_GROW_TOOL } from "../../src/tools/organ/grow";
import { SHAPE_TOOLS } from "../../src/tools/shape/index";
import { shapedList } from "../../src/mcp/shape";
import { ALL_FLAGS, availableActions, shapeSpec, shapeSpecs, type Params, type ShapeAction, type ShapeFlags, type ShapeSpec } from "../../src/tools/shape/kit";
import { OLD_ACTION_SAID, OLD_NAME_SAID } from "../../src/voice/shape";
import type { Env, MCPToolDefinition } from "../../src/types";
import { byCodePoint, leadSentences, page, parseSource, posix, table, walkFiles } from "./lib";
import path from "node:path";

type Schema = Record<string, unknown>;

/**
 * The tools that are not in the registry, and what lists them. This is the one
 * hand-kept list in this file: surface.ts holds the same facts as code, but
 * not as data. A tool defined in src/tools that is neither in the registry nor
 * here stops the generator (see `classify`), so a new switched tool cannot be
 * left out.
 */
const SWITCHED: Array<{ switch: string; how: string; tools: MCPToolDefinition[] }> = [
  { switch: "links", how: "mind_settings `links` is true", tools: [MIND_LINK_TOOL] },
  { switch: "landing_question", how: "mind_settings `landing_question` is true", tools: [LANDING_ANSWER_TOOL, GROWTH_READ_TOOL] },
  { switch: "lessons", how: "mind_settings `lessons` is true", tools: [LESSON_KEEP_TOOL, LESSON_OUTCOME_TOOL] },
  { switch: "thread_areas", how: "mind_settings `thread_areas` is true", tools: [ACTIVE_AMEND_TOOL, ACTIVE_MERGE_TOOL, ACTIVE_AREA_TOOL] },
  { switch: "identity_diff", how: "mind_settings `identity_diff` is true", tools: [SPINE_DIFF_TOOL] },
];

/** What every mind is listed (src/mcp/shape.ts), shown with every switch on: a mind is listed only the actions its switches allow. */
const LISTED: MCPToolDefinition[] = shapedList(ALL_FLAGS, [], []);

/** Listed for every mind, but not part of the registry's list. */
const ALWAYS_BESIDE_REGISTRY: MCPToolDefinition[] = [ORGAN_GROW_TOOL];

/**
 * The layers the surface puts over the registry for a switch, in the order it applies them. A layer over a tool that is not in the registry
 * (lesson_keep is listed only with `lessons`) names that tool in `over`, and is compared against it instead of the registry.
 */
const LAYERS: Array<{ switch: string; key: string; fn: string; how: string; over?: () => MCPToolDefinition[]; apply: (tools: MCPToolDefinition[]) => MCPToolDefinition[] }> = [
  { switch: "forgetting", key: "forgetting", fn: "forgettingTools", how: "the mind has its own `forgetting` row in mind_settings", apply: (t) => forgettingTools(t, true) },
  { switch: "reasons_kept", key: "reasons_kept", fn: "reasonsKeptTools", how: "mind_settings `reasons_kept` is true", apply: (t) => reasonsKeptTools(t, true) },
  { switch: "links", key: "links", fn: "linksTools", how: "mind_settings `links` is true", apply: (t) => linksTools(t, true) },
  { switch: "links", key: "links", fn: "aboutTools", how: "mind_settings `links` is true (what a memory is about: `about` on the write verbs, about_add and about_remove on mind_edit and graph_shape)", apply: (t) => aboutTools(t, true) },
  { switch: "landing_question", key: "landing_question", fn: "landingTools", how: "mind_settings `landing_question` is true", apply: (t) => landingTools(t, true) },
  { switch: "thread_areas", key: "thread_areas", fn: "threadAreasTools", how: "mind_settings `thread_areas` is true", apply: (t) => threadAreasTools(t, true) },
  { switch: "gists", key: "forgetting", fn: "gistTools", how: "the `forgetting` row says consolidation is \"propose\"", apply: (t) => gistTools(t, true) },
  {
    switch: "lesson_triggers", key: "lesson_triggers", fn: "lessonTriggerTools", over: () => [LESSON_KEEP_TOOL],
    how: "mind_settings `lesson_triggers` is true, and `lessons` is too (a trigger belongs to a kept lesson)", apply: (t) => lessonTriggerTools(t, true),
  },
];

/** The functions that put a switch's layer over the list. tests/skill-fresh.test.ts checks that src/mcp/surface.ts applies no layer this file does not know. */
export const KNOWN_LAYER_FUNCTIONS: readonly string[] = LAYERS.map((layer) => layer.fn);

// ---------------------------------------------------------------------------
// Where each tool lives
// ---------------------------------------------------------------------------

interface Home {
  file: string;
  area: string;
}

/** tool name -> the file in src/tools that defines it (`export const X_TOOL`), found in the source. */
function toolHomes(root: string): Map<string, Home> {
  const homes = new Map<string, Home>();
  const base = path.join(root, "src", "tools");
  for (const absolute of walkFiles(root, base)) {
    if (!absolute.endsWith(".ts")) continue;
    const sf = parseSource(absolute);
    for (const statement of sf.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      for (const decl of statement.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name) || !/_TOOL$/.test(decl.name.text) || !decl.initializer) continue;
        const literal = ts.isCallExpression(decl.initializer) ? decl.initializer.arguments[0] : decl.initializer;
        if (!literal || !ts.isObjectLiteralExpression(literal)) continue;
        for (const prop of literal.properties) {
          if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && prop.name.text === "name" && ts.isStringLiteralLike(prop.initializer)) {
            const rel = posix(root, absolute);
            homes.set(prop.initializer.text, { file: rel, area: rel.split("/")[2] });
          }
        }
      }
    }
  }
  return homes;
}

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

const asSchema = (value: unknown): Schema => (value && typeof value === "object" ? (value as Schema) : {});

function typeText(s: Schema): string {
  if (Array.isArray(s.enum)) return (s.enum as unknown[]).map((v) => JSON.stringify(v)).join(" | ");
  const kinds = Array.isArray(s.type) ? (s.type as string[]) : s.type ? [String(s.type)] : [];
  const one = (kind: string): string => {
    if (kind === "array") {
      const items = asSchema(s.items);
      const inner = Object.keys(items).length ? typeText(items).replace(/ · max \d+ chars/, "") : "any";
      return `array<${inner}>${typeof s.maxItems === "number" ? ` · max ${s.maxItems} items` : ""}`;
    }
    if (kind === "string") return `string${typeof s.maxLength === "number" ? ` · max ${s.maxLength} chars` : ""}`;
    if (kind === "number" || kind === "integer") {
      const bounds = [typeof s.minimum === "number" ? `min ${s.minimum}` : "", typeof s.maximum === "number" ? `max ${s.maximum}` : ""].filter(Boolean);
      return `${kind}${bounds.length ? ` · ${bounds.join(", ")}` : ""}`;
    }
    return kind;
  };
  if (kinds.length) return kinds.map(one).join(" | ");
  if (Array.isArray(s.oneOf) || Array.isArray(s.anyOf)) return "one of several shapes";
  return "any";
}

interface Field {
  path: string;
  type: string;
  required: boolean;
  description: string;
}

/** The fields of an input schema, nested ones as `parent.child` and `parent[].child`. */
function fieldsOf(schema: Schema, prefix = "", parentRequired = true): Field[] {
  const props = asSchema(schema.properties);
  const required = new Set(Array.isArray(schema.required) ? (schema.required as string[]) : []);
  const out: Field[] = [];
  for (const name of Object.keys(props)) {
    const s = asSchema(props[name]);
    const here = `${prefix}${name}`;
    out.push({ path: here, type: typeText(s), required: parentRequired && required.has(name), description: typeof s.description === "string" ? s.description : "" });
    if (s.properties) out.push(...fieldsOf(s, `${here}.`, parentRequired && required.has(name)));
    const items = asSchema(s.items);
    if (items.properties) out.push(...fieldsOf(items, `${here}[].`, parentRequired && required.has(name)));
  }
  return out;
}

const tableOfFields = (fields: Field[]): string =>
  fields.length
    ? table(["Field", "Type", "Required", "Description"], fields.map((f) => [`\`${f.path}\``, f.type, f.required ? "yes" : "no", f.description]))
    : "_No input fields._";

// ---------------------------------------------------------------------------
// What a switch changes in a tool that is always there
// ---------------------------------------------------------------------------

interface Change {
  switch: string;
  tool: string;
  what: string[];
}

function changesBy(layer: (typeof LAYERS)[number], base: MCPToolDefinition[]): Change[] {
  const from = layer.over ? layer.over() : base;
  const after = layer.apply(from);
  const out: Change[] = [];
  const before = new Map(from.map((t) => [t.name, t]));
  for (const tool of after) {
    const was = before.get(tool.name);
    // A tool the layer lists on its own is in the switched-tools table above.
    if (!was) continue;
    if (was === tool) continue;
    const what: string[] = [];
    const wasFields = new Map(fieldsOf(was.inputSchema).map((f) => [f.path, f]));
    const added = new Set<string>();
    for (const f of fieldsOf(tool.inputSchema)) {
      const old = wasFields.get(f.path);
      // The parts of a whole field that is new are part of it.
      if (!old && [...added].some((a) => f.path.startsWith(`${a}.`) || f.path.startsWith(`${a}[].`))) continue;
      if (!old) added.add(f.path);
      if (!old) what.push(`adds \`${f.path}\` (${f.type})`);
      else if (old.type !== f.type) what.push(`\`${f.path}\` now takes ${f.type} (was ${old.type})`);
      else if (old.description !== f.description) what.push(`\`${f.path}\` description changes`);
    }
    if (was.description !== tool.description) what.push("the description changes");
    if (what.length) out.push({ switch: layer.switch, tool: tool.name, what });
  }
  return out;
}

/** For each mind_settings key, the tools it lists or changes: the switched tools, and the tools a layer changes. */
export function toolsBySwitch(): Map<string, string[]> {
  const out = new Map<string, Set<string>>();
  const add = (key: string, tool: string): void => {
    const set = out.get(key) ?? new Set<string>();
    set.add(tool);
    out.set(key, set);
  };
  for (const group of SWITCHED) for (const tool of group.tools) add(group.switch, tool.name);
  for (const layer of LAYERS) for (const change of changesBy(layer, TOOLS)) add(layer.key, change.tool);
  return new Map([...out].map(([key, set]) => [key, [...set]]));
}

// ---------------------------------------------------------------------------
// The twelve: each action, the switch it needs and the verb it becomes
// ---------------------------------------------------------------------------

/** Each switch a listing depends on (tools/shape/kit.ts ShapeFlags), as the mind_settings key that sets it (mcp/surface.ts reads them). */
const FLAG_KEYS: Record<keyof ShapeFlags, string> = {
  links: "links", lessons: "lessons", lessonTriggers: "lesson_triggers", threadAreas: "thread_areas", forgetting: "forgetting",
  landingQuestion: "landing_question", identityDiff: "identity_diff", modelStamp: "model_stamp",
};

/** The switches without which something is not listed, found by turning each off in turn. */
function switchesNeeded(listed: (flags: ShapeFlags) => boolean): string[] {
  return (Object.keys(FLAG_KEYS) as Array<keyof ShapeFlags>).filter((flag) => !listed({ ...ALL_FLAGS, [flag]: false })).map((flag) => FLAG_KEYS[flag]);
}

const asSwitches = (keys: string[]): string => keys.map((k) => (k === "forgetting" ? "a `forgetting` row (or `fade_question`)" : `\`${k}\``)).join(" and ");

/**
 * The verbs an action can become: its example, routed, whole and without each of its fields, and each of those with
 * each field it could also take. A route only turns arguments into a call, so nothing is read or written here.
 */
function verbsOf(spec: ShapeSpec, action: ShapeAction): string[] {
  const example = JSON.parse(action.words.example) as Params;
  const without = (key: string): Params => Object.fromEntries(Object.entries(example).filter(([k]) => k !== key));
  const bases = [example, ...Object.keys(example).filter((key) => key !== spec.selector).map(without)];
  const probes = bases.flatMap((base) => [base, ...(action.fields ?? []).filter((f) => !(f in base)).map((f) => ({ ...base, [f]: f === "id" ? 1 : "x" }))]);
  const verbs = new Set<string>();
  for (const probe of probes) {
    const routed = action.route(probe, ALL_FLAGS, {} as Env);
    if (routed instanceof Promise) throw new Error(`tools: ${spec.name} ${action.name} finds its call by waiting on something, which this page can't read`);
    if ("calls" in routed) for (const call of routed.calls) verbs.add(call.verb);
  }
  if (!verbs.size) throw new Error(`tools: ${spec.name} ${action.name}: no call was found for its example ${action.words.example}`);
  return [...verbs];
}

/** One of the twelve: what it is for, its actions, and its fields. */
function shapeSection(spec: ShapeSpec, def: MCPToolDefinition, home: Home): string {
  const parts = [`### \`${spec.name}\``, `${spec.description}\n\n${spec.pinned ? "Always loaded (pinned)" : "Found by search"}. Source: \`${home.file}\`.`];
  if (spec.selector) {
    const rows: string[][] = [];
    for (const action of spec.actions) {
      const needs = switchesNeeded((flags) => availableActions(spec, flags).includes(action));
      const shown = action.name || (spec.selector === "as" ? "(left out: the house sorts)" : "(left out)");
      rows.push([
        action.name ? `\`${action.name}\`` : shown,
        action.writes ? "writes" : "reads",
        asSwitches(needs),
        action.name || spec.selector !== "as" ? action.words.line : "a `when` makes a happening, a `name` a fact about that thing, neither a journal entry.",
        (action.fields ?? []).map((f) => `\`${f}\``).join(", "),
        `\`${action.words.example}\``,
        verbsOf(spec, action).map((v) => `\`${v}\``).join(", "),
      ]);
    }
    parts.push(table([`\`${spec.selector}\``, "Does", "Needs switch", "What it does", "Fields", "Example", "Verb beneath"], rows));
  } else {
    const verbs = verbsOf(spec, spec.actions[0]);
    parts.push(`One act, no chooser. ${verbs.length > 1 ? "Verbs" : "Verb"} beneath: ${verbs.map((v) => `\`${v}\``).join(", ")}.`);
  }
  // The chooser's words are in the table above.
  const fields = fieldsOf(asSchema(def.inputSchema)).filter((f) => f.path !== spec.selector);
  if (fields.length) {
    const top = (f: Field): string => f.path.split(/[.[]/)[0];
    const need = (f: Field): string => asSwitches(switchesNeeded((flags) => !spec.fieldNeeds?.[top(f)] || spec.fieldNeeds[top(f)](flags)));
    parts.push(table(["Field", "Type", "Needs switch", "Description"], fields.map((f) => [`\`${f.path}\``, f.type, need(f), f.description])));
  } else {
    parts.push("_No input fields._");
  }
  return parts.join("\n\n");
}

/** For each mind_settings key, the calls of the twelve that are listed only with it on, as a mind writes them. */
export function shapeCallsBySwitch(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const add = (keys: string[], said: string): void => { for (const key of keys) out.set(key, [...(out.get(key) ?? []), said]); };
  for (const spec of shapeSpecs()) {
    for (const action of spec.actions) add(switchesNeeded((flags) => availableActions(spec, flags).includes(action)), `\`${spec.name} {${spec.selector}: "${action.name}"}\``);
    for (const [field, needs] of Object.entries(spec.fieldNeeds ?? {})) add(switchesNeeded(needs), `the field \`${field}\` on \`${spec.name}\``);
  }
  // readTellsOfForgetting (src/shared/mind-settings.ts): a mind that is asked about fading has the calls a mind with its own row has.
  out.set("fade_question", [...(out.get("forgetting") ?? [])]);
  return out;
}

/** Each verb's own name, and its actions where it had some, with the call that replaced it (the words its refusal gives). */
function oldNamesTable(verbs: string[]): string {
  const missing = verbs.filter((v) => !Object.hasOwn(OLD_NAME_SAID, v));
  if (missing.length) throw new Error(`tools: ${missing.join(", ")} has no new call in OLD_NAME_SAID (src/voice/shape.ts), so its refusal would name none`);
  const rows: string[][] = [];
  for (const verb of verbs.slice().sort(byCodePoint)) {
    rows.push([`\`${verb}\``, `\`${OLD_NAME_SAID[verb]}\``]);
    for (const [action, said] of Object.entries(OLD_ACTION_SAID[verb] ?? {})) rows.push([`\`${verb}\` with \`${action}\``, `\`${said}\``]);
  }
  return table(["Old name", "Call now"], rows);
}

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------

interface Row {
  def: MCPToolDefinition;
  home: Home;
  gate: string;
}

/** Stops the generator when a tool is defined in src/tools but nothing here knows how it is listed. */
function classify(homes: Map<string, Home>, listed: Set<string>): void {
  const unknown = [...homes.keys()].filter((name) => !listed.has(name)).sort(byCodePoint);
  if (unknown.length) {
    throw new Error(
      `tools: ${unknown.join(", ")} defined in src/tools but neither in the registry (src/mcp/registry.ts) nor in SWITCHED in scripts/skill/tools.ts. ` +
        "Add it to the registry, or say which switch lists it.",
    );
  }
  const homeless = [...listed].filter((name) => !homes.has(name)).sort(byCodePoint);
  if (homeless.length) throw new Error(`tools: ${homeless.join(", ")} listed but no \`export const X_TOOL\` with that name was found in src/tools.`);
}

export function renderTools(root: string): string {
  const homes = toolHomes(root);
  const rows: Row[] = [];
  const seen = new Set<string>();
  const add = (def: MCPToolDefinition, gate: string): void => {
    if (seen.has(def.name)) throw new Error(`tools: ${def.name} is listed twice`);
    seen.add(def.name);
    const home = homes.get(def.name);
    rows.push({ def, home: home ?? { file: "?", area: "?" }, gate });
  };
  for (const def of TOOLS) add(def, "core");
  for (const def of ALWAYS_BESIDE_REGISTRY) add(limitInput(def), "core (outside the registry)");
  for (const group of SWITCHED) for (const def of group.tools) add(limitInput(def), `switch \`${group.switch}\``);
  // The twelve are defined in src/tools too: they are known, and have the first half of the page to themselves.
  for (const def of SHAPE_TOOLS) seen.add(def.name);
  classify(homes, seen);

  const areas = [...new Set(rows.map((r) => r.home.area))].sort(byCodePoint);
  const coreCount = rows.filter((r) => r.gate.startsWith("core")).length;
  const switchedCount = rows.length - coreCount;
  const listedTable = table(
    ["Tool", "Loaded", "Chooser", "What it is for"],
    LISTED.map((def) => {
      const spec = shapeSpec(def.name)!;
      return [`\`${def.name}\``, def._meta ? "always (pinned)" : "found by search", spec.selector ? `\`${spec.selector}\`` : "none", leadSentences(def.description) ?? ""];
    }),
  );
  const listedSections = LISTED.map((def) => shapeSection(shapeSpec(def.name)!, def, homes.get(def.name)!));

  const index = table(
    ["Verb", "Area", "Reached", "What it is for"],
    rows
      .slice()
      .sort((a, b) => byCodePoint(a.def.name, b.def.name))
      .map((r) => [`\`${r.def.name}\``, r.home.area, r.gate, leadSentences(r.def.description) ?? ""]),
  );

  const sections = areas.map((area) => {
    const inArea = rows.filter((r) => r.home.area === area);
    const parts = inArea.map((r) => {
      const purpose = leadSentences(r.def.description) ?? "_No description._";
      return [
        `#### \`${r.def.name}\``,
        `${purpose}\n\nReached: ${r.gate}. Source: \`${r.home.file}\`.`,
        tableOfFields(fieldsOf(asSchema(r.def.inputSchema))),
      ].join("\n\n");
    });
    return [`### ${area}`, ...parts].join("\n\n");
  });

  const registryNames = TOOLS.map((t) => t.name);
  const changes = LAYERS.flatMap((layer) => changesBy(layer, TOOLS));
  // Tools that change in the same way under one switch share a row.
  const grouped = new Map<string, { switch: string; tools: string[]; what: string }>();
  for (const c of changes) {
    const key = `${c.switch}\u0000${c.what.join("; ")}`;
    const group = grouped.get(key) ?? { switch: c.switch, tools: [], what: c.what.join("; ") };
    group.tools.push(c.tool);
    grouped.set(key, group);
  }
  const changeTable = table(
    ["Switch", "Verbs", "What changes"],
    [...grouped.values()].map((g) => [g.switch, g.tools.map((t) => `\`${t}\``).join(", "), g.what]),
  );

  const switchedTable = table(
    ["Switch", "Reached when", "Verbs"],
    SWITCHED.map((g) => [`\`${g.switch}\``, g.how, g.tools.map((t) => `\`${t.name}\``).join(", ")]),
  );

  return page(
    "# Tools",
    [
      `Every mind is listed the same ${SHAPE_TOOLS.length} tools (\`src/tools/shape/\`, \`docs/tool-shape.md\`), and each organ it grew as one tool more. A call of one becomes a call of one or more of the ${rows.length} verbs in the second half of this page: ${coreCount} every mind's tools reach, and ${switchedCount} reached only with a switch on. The verbs are not listed, and a call by a verb's own name is refused with the call that replaced it.`,
      "**If you use Teiresias**, the first half is yours: the tools, their actions, and the old names. What each part of a mind is for, and which call to reach for, is in `references/using-your-tools.md`. **If you change it**, the second half is what the first half calls.",
      `The verbs are the registry in \`src/mcp/registry.ts\` (${registryNames.length}), \`organ_grow\` and the switched ones. Which verbs and fields a mind's switches allow is worked out per call by \`src/mcp/surface.ts\` (\`listTools\`); what it is listed, by \`toolList\`. Descriptions are worded in \`src/voice/\` (the twelve's in \`src/voice/shape.ts\`); \`tests/fixtures/tools-list.json\` pins the verbs' definitions.`,
    ].join("\n\n"),
    "## What every mind is listed",
    listedTable,
    [
      "Each tool is below with every switch on. **Needs switch** names the `mind_settings` key an action or a field waits for: a mind without it is not listed that action or field, and a call of the action is refused with the actions it does have. Every action and field with nothing there is every mind's. `references/generated/settings.md` says what each switch does.",
      "**Verb beneath** is the verb the call becomes. It is the name `tool_log` and the dashboard's Logs keep, so a `remember` shows there as `mind_write` or `episode_record`.",
      "- A write may also carry `allow_repeat: true`. The same write with the same arguments inside ten minutes is taken for a client's retry: it is not written twice, and the first reply is said again. `allow_repeat` says you mean it a second time. It is not in the twelve's own schemas, and it is read all the same (`src/memory/receipts.ts`).\n" +
      "- Any other field a verb beneath takes passes through too, if you name it: the verb's own table in the second half says what it takes.\n" +
      "- Every string and array has a ceiling (`src/mcp/input-limits.ts`), shown as `max N`.",
    ].join("\n\n"),
    ...listedSections,
    "### An organ you grew",
    "Listed as one tool under the organ's own name, with `action` choosing one of its verbs, `list` (the newest entries, the only one that reads), and `close` for an organ of the `open_close` kind. `tend {action: \"grow\"}` asks for one; a mind's organs are its own, so none are on this page (`src/tools/shape/organ.ts`).",
    "## The old names",
    [
      `Before the ${SHAPE_TOOLS.length}, every verb was a tool of its own. Notes and setups written then may still name them. None is listed now, and a call by one writes nothing and is answered with the call in the right-hand column (\`src/voice/shape.ts\`).`,
      oldNamesTable(rows.map((r) => r.def.name)),
    ].join("\n\n"),
    "## The verbs beneath",
    [
      "- **Core:** every mind's tools reach it.",
      "- **Switch:** reached (and answered) only for a mind that has switched it on in `mind_settings`. A missing row means off.",
      `- **Drive verbs** (${DRIVE_VERBS.map((v) => `\`${v}\``).join(", ")}) answer before any drive is walked in, and say there is none: \`drive\` and \`safeword\` list every action from the start, so nothing appears mid-session.`,
      "- **Organs:** `organ_grow` (`tend {action: \"grow\"}`) is always there; the verbs of an organ a mind has grown are made from what the mind asked for, so they are not on this page.",
    ].join("\n"),
    "### Switched verbs",
    switchedTable,
    "### What a switch changes in a verb that is always there",
    changeTable,
    "### All verbs",
    index,
    "## The verbs, by area",
    sections.join("\n\n"),
  );
}

/**
 * Every tool a mind can be listed, once each, in name order: the twelve, with every switch on (the surface a release
 * carries, scripts/release/surface.ts). The verbs beneath them are not called by name over MCP, so they are not in it.
 */
export function allToolDefinitions(): MCPToolDefinition[] {
  return [...LISTED].map(({ _meta, ...def }) => def).sort((a, b) => byCodePoint(a.name, b.name));
}
