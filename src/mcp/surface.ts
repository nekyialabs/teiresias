/**
 * The tool surface per mind.
 *
 * tools/list and tools/call ask here, per tenant, instead of reading the
 * static registry. TOOLS (registry.ts) is the surface every mind has;
 * a mind's own switches add to it, and a grown organ adds its verbs.
 *
 * MERGED    graph_look {mode: look|walk|survey}, episode_recall {query},
 *           weather_notice {days}, compass_assert (creates when no row has
 *           the content, in any case, and a kind is given) and predict
 *           (called with no claim, lists the open ones) each carry the
 *           modes of what were once verbs of their own; their definitions in
 *           TOOLS say so.
 * ADDED     the sleep wave's five (below), organ_grow, and each live grown
 *           organ's verbs: its own, its close (open_close) and its list, in
 *           that order. A list is the organ's read, made for every grown
 *           organ; where a verb or close of another organ grown before lists
 *           were made has its name, that verb keeps it (listed and answered)
 *           and the list is not listed.
 * DRIVES    drive verbs other than drive_walk_in are hidden, not removed,
 *           where the mind has no drives walked in: still callable.
 *
 * FORGETTING  a mind with its own forgetting row (mind_settings
 *             'forgetting', docs/forgetting.md): mind_archive lists keep,
 *             unkeep, let_go and policy and their reason, and graph_shape
 *             lists close and reopen and theirs (forgetting B and F, 0040 and
 *             0042). Without the row neither is listed, and the definitions
 *             are TOOLS'.
 *
 * SLEEP WAVE  five tools, each listed (and answered) only with its switch,
 *             none in TOOLS (docs/sleep/build-plan.md D15): lesson_keep and
 *             lesson_outcome after predict_resolve, with mind_settings.lessons
 *             on; active_amend, active_merge and active_area after
 *             active_append, with mind_settings.thread_areas on. thread_areas
 *             also gives active_carry its optional parameters
 *             (threadAreasTools). With neither switch every list and every
 *             answer is what it was.
 *
 * LINKS       a mind with the links flag (mind_settings 'links', batch L,
 *             0043): because on each write verb that takes it (BECAUSE_VERBS),
 *             reason beside it where a verb had none, episode_record's
 *             changed.reason, and mind_link after mind_write. Without the flag
 *             none is listed, a because is ignored, and mind_link is an
 *             unknown tool.
 *
 * ABOUT       with the same links flag (memory_entities, 0011): about on each write verb in ABOUT_VERBS, about_add, about_remove and
 *             about_decline on mind_edit, and those three as graph_shape actions (aboutTools). Without the flag none is listed and an
 *             about is ignored, as a because is.
 *
 * REASONS_KEPT  with mind_settings.reasons_kept on (phase 7 n2): spine_amend's
 *             description says a removal is kept as a change in the mind
 *             without a change_reason too, as tools/spine/amend.ts then does. Off,
 *             its definition is TOOLS'.
 *
 * LANDING     with mind_settings.landing_question on (phase 7 n5, 0047):
 *             landing_answer after ritual_orient, and growth_read after
 *             spine_read. Without the flag neither is listed, and each is an
 *             unknown tool, or the grown verb of that name where one was
 *             grown before n5 (resolveTool; knownToolNames keeps both names
 *             from any verb grown from n5 on). With either listed, a grown
 *             verb of the same name is not listed beside it: the name is n5's,
 *             as resolveTool answers. The rest of n5's read side (the lineage
 *             in spine_read and compass_read, "Linked by you" in graph_look
 *             {mode: walk} and episode_recall) is behind the same flag
 *             (memory/lineage.ts readSideOn).
 *
 * MODEL_STAMP with mind_settings.model_stamp on (migration 0005): an optional `model` on each write verb in
 *             MODEL_VERBS (shared/call-stamp.ts). Without it nothing is added and the list is what it was.
 *
 * IDENTITY   with mind_settings.identity_diff on (tools/spine/diff.ts): spine_diff after
 *             spine_read. Without it the tool is not listed and is an unknown tool
 *             (the handler also answers "off" if called some other way).
 *
 * GISTS       a mind whose forgetting row says consolidation "propose"
 *             (round 5, answer 6): ritual_tend's description and its content
 *             parameter say what a gist is and how to answer one (gistTools).
 *             Every other mind is listed exactly what it was; tend answers a
 *             gist for any mind that has one waiting, listed or not.
 *
 * TOOL SHAPE  everything above is the VERBS a mind's switches allow (listTools), and no longer what it is listed.
 *             tools/list sends the twelve tools of the shape, the six pinned with Claude Code's alwaysLoad, and each
 *             grown organ as one tool (toolList; mcp/shape.ts, docs/tool-shape.md). A call of one is turned into the
 *             verbs' calls before it runs (routeToolCall), and each verb is checked against its definition here. A
 *             call by a verb's own name is refused with the call that replaced it (retiredTool).
 *
 * The surface is read once per tenant per 60 s (the flags, the grown organs,
 * whether drives exist) and kept; accepting or retiring an organ forgets it
 * at once in this process. A client that cached tools/list sees a new verb
 * when it lists again.
 */

import type { Env, MCPToolDefinition, MCPToolHandler } from "../types";
import { TOOLS, mcpToolHandlers } from "./registry";
import { limitInput } from "./input-limits";
import { receiptedToolCall } from "../memory/receipts";
import { hasGistProposals, readLessonTriggersOn, readMindFlag, readTellsOfForgetting } from "../shared/mind-settings";
import { Memo } from "../shared/memo";
import { readGrownOrgans, GrownOrgan } from "../memory/organs";
import { ACTIVE_AMEND_TOOL } from "../tools/active/amend";
import { ACTIVE_AREA_TOOL } from "../tools/active/area";
import { ACTIVE_MERGE_TOOL } from "../tools/active/merge";
import { threadAreasTools } from "../tools/active/carry";
import { LESSON_KEEP_TOOL } from "../tools/lesson/keep";
import { LESSON_OUTCOME_TOOL } from "../tools/lesson/outcome";
import { grownToolDefinitions, handleGrownClose, handleGrownList, handleGrownVerb } from "../tools/organ/grown";
import { handleOrganGrow, ORGAN_GROW_TOOL } from "../tools/organ/grow";
import { handleMindProposals, RITUAL_TEND_TOOL } from "../tools/ritual/tend";
import { MIND_LINK_TOOL } from "../tools/mind/link";
import { LANDING_ANSWER_TOOL } from "../tools/landing/answer";
import { GROWTH_READ_TOOL } from "../tools/growth/read";
import { SPINE_DIFF_TOOL } from "../tools/spine/diff";
import { ABOUT_ROLES, ABOUT_TABLES, ALL_LINK_KINDS, LINK_TABLES, UNLINKED_KINDS } from "../shared/constants";
import { ENTITY_TYPES } from "../memory/vocabulary";
import { ABOUT_EDIT_PARAMS, ABOUT_PARAM, ABOUT_PARAM_FREE_TEXT, ABOUT_SHAPE_PARAMS, MOVE_TO_PARAM, RITUAL_TEND_ABOUT_ID } from "../voice/about";
import { GRAPH_UNLINKED_PARAMS } from "../voice/graph";
import { TEND_GISTS_DESCRIPTION, TEND_GISTS_CONTENT } from "../voice/tend";
import { listToolName } from "../shared/text";
import { MODEL_VERBS } from "../shared/call-stamp";
import { MODEL_STAMP_PARAM } from "../voice/memory";
import {
  BECAUSE_DESCRIPTION_ACCEPTED, BECAUSE_KEPT_DESPITE, BECAUSE_REASON_DESCRIPTION, CHANGED_REASON_DESCRIPTION,
} from "../voice/links";
import { SPINE_AMEND_ONLY_IN_SPINE, SPINE_AMEND_REASONS_KEPT } from "../voice/compass";
import { ARCHIVE_ACTIONS_DESCRIPTION, ARCHIVE_OBSERVATION_PARAM, ARCHIVE_REASON_PARAM } from "../voice/archive";
import { GRAPH_CLOSE_DESCRIPTION, GRAPH_CLOSE_REASON_PARAM } from "../voice/graph";
import { LESSON_TRIGGER_KNOWN_MAX, LESSON_TRIGGER_KNOWN_VALUE_MAX, LESSON_TRIGGER_PATTERN_MAX } from "../shared/lesson-trigger-limits";
import { LESSON_TRIGGER_PARAMS } from "../voice/lesson-triggers";
import { dbOf } from "../db";
import { organSpecs, sayInShape, shapedList, specFor } from "./shape";
import { routeShape, type Routed, type ShapeFlags } from "../tools/shape/kit";
import { SHAPE_TOOL_NAMES } from "../tools/shape/index";
import { OLD_NAME_SAID, SHAPE_INSTRUCTIONS, TOOL_RETIRED } from "../voice/shape";

const SURFACE_CACHE_MS = 60 * 1000;

/**
 * Hidden where the mind has no drives. drive_walk_in stays: it is how the first one comes in. quietly_want, want_met
 * and small_joy stay too (audit 27 Nov 2026, regions' tools finding 7): a want or a joy is an entry in the mind's own
 * ledger first, kept and shown with no drive walked in (the gauge's open wants), and the nudge says when there is no
 * drive to move. They used to be hidden with the gauge verbs, so a mind with no drives never saw them.
 */
export const DRIVE_VERBS = [
  "drive_state", "drive_perceive", "drive_touch", "drive_tune", "drive_safeword", "drive_pulse",
] as const;

interface Surface {
  /** The mind has its own forgetting row. */
  forgetting: boolean;
  /** The mind has switched links on (mind_settings links, batch L). */
  links: boolean;
  /** mind_settings.reasons_kept (n2). */
  reasonsKept: boolean;
  /** mind_settings.landing_question (n5). */
  landingQuestion: boolean;
  /** mind_settings.model_stamp: the write verbs list an optional `model` (shared/call-stamp.ts MODEL_VERBS). */
  modelStamp: boolean;
  /** mind_settings.lessons: lesson_keep and lesson_outcome are listed and answered. */
  lessons: boolean;
  /** mind_settings.lesson_triggers with lessons on: lesson_keep lists `trigger` and `id` (lessonTriggerTools). */
  lessonTriggers: boolean;
  /** mind_settings.thread_areas: active_amend, active_merge and active_area are listed and answered ; active_carry gains its parameters. */
  threadAreas: boolean;
  /** mind_settings.identity_diff: spine_diff is listed and answered (right after spine_read). */
  identityDiff: boolean;
  /** The forgetting row has gists proposed ("consolidation": "propose"; round 5). */
  gists: boolean;
  hasDrives: boolean;
  grown: GrownOrgan[];
}

const cache = new Memo<Surface>(SURFACE_CACHE_MS);

/** Forget this tenant's surface (an organ grew or retired). */
export function forgetSurface(env: Env): void {
  cache.delete(env.POSTGRES.connectionString ?? "");
}

/** Forget every tenant's surface (tests that flip a switch). */
export function resetToolSurfaceForTests(): void {
  cache.clear();
}

async function hasDrives(env: Env): Promise<boolean> {
  try {
    const row = await dbOf(env).one(`SELECT EXISTS (SELECT 1 FROM drives) AS present`);
    return row?.present === true;
  } catch {
    return false;
  }
}

async function surfaceOf(env: Env): Promise<Surface> {
  const key = env.POSTGRES.connectionString ?? "";
  const known = cache.get(key);
  if (known) return known;
  const forgetting = await readTellsOfForgetting(env);
  const links = await readMindFlag(env, "links");
  const reasonsKept = await readMindFlag(env, "reasons_kept");
  const landingQuestion = await readMindFlag(env, "landing_question");
  const modelStamp = await readMindFlag(env, "model_stamp");
  const lessons = await readMindFlag(env, "lessons");
  const lessonTriggers = await readLessonTriggersOn(env);
  const threadAreas = await readMindFlag(env, "thread_areas");
  const identityDiff = await readMindFlag(env, "identity_diff");
  const gists = await hasGistProposals(env);
  const surface: Surface = {
    forgetting,
    links,
    reasonsKept,
    landingQuestion,
    modelStamp,
    lessons,
    lessonTriggers,
    threadAreas,
    identityDiff,
    gists,
    hasDrives: await hasDrives(env),
    grown: await readGrownOrgans(env).catch((e) => {
      console.error(`[surface] grown organs not read: ${e instanceof Error ? e.message : e}`);
      return [];
    }),
  };
  cache.set(key, surface);
  return surface;
}

// ---------------------------------------------------------------------------
// Helpers for the layers below
// ---------------------------------------------------------------------------

const base = (name: string, tools: MCPToolDefinition[] = TOOLS): MCPToolDefinition => {
  const def = tools.find((t) => t.name === name);
  if (!def) throw new Error(`surface: no registered tool ${name}`);
  return def;
};
const props = (name: string, tools: MCPToolDefinition[] = TOOLS) =>
  (base(name, tools).inputSchema as { properties: Record<string, unknown> }).properties;

// ---------------------------------------------------------------------------
// The forgetting verbs (a mind with its own forgetting row)
// ---------------------------------------------------------------------------

const forgettingCache = new WeakMap<MCPToolDefinition[], MCPToolDefinition[]>();

/** One definition with its action enum extended and parameters added, from `tools`. */
function withActions(tools: MCPToolDefinition[], name: string, actions: string[], description: string, extra: Record<string, unknown>): MCPToolDefinition {
  const def = base(name, tools);
  const p = props(name, tools);
  const action = p.action as { enum: string[] };
  return {
    ...def,
    description: `${def.description} ${description}`,
    inputSchema: { ...def.inputSchema, properties: { ...p, action: { ...action, enum: [...action.enum, ...actions] }, ...extra } },
  };
}

/**
 * `tools` with the forgetting verbs listed, in the same order, when `on`;
 * `tools` itself when not. Built once per registry. The handlers answer
 * these actions for every mind (tools/mind/archive.ts, entity.ts); only
 * the listing waits on the row.
 */
export function forgettingTools(tools: MCPToolDefinition[], on: boolean): MCPToolDefinition[] {
  if (!on) return tools;
  const known = forgettingCache.get(tools);
  if (known) return known;
  const patched: Record<string, MCPToolDefinition> = {
    mind_archive: withActions(tools, "mind_archive", ["keep", "unkeep", "let_go", "policy"],
      ARCHIVE_ACTIONS_DESCRIPTION,
      {
        observation_id: {
          type: "number",
          description: ARCHIVE_OBSERVATION_PARAM,
        },
        reason: {
          type: "string",
          description: ARCHIVE_REASON_PARAM,
        },
      }),
    graph_shape: withActions(tools, "graph_shape", ["close", "reopen"],
      GRAPH_CLOSE_DESCRIPTION,
      {
        reason: { type: "string", description: GRAPH_CLOSE_REASON_PARAM },
      }),
  };
  const out = tools.map((t) => patched[t.name] ?? t);
  forgettingCache.set(tools, out);
  return out;
}

// ---------------------------------------------------------------------------
// Links (a mind with the links flag, batch L)
// ---------------------------------------------------------------------------

/** The write verbs that take because, each listed with it under the links flag. */
export const BECAUSE_VERBS = [
  "mind_write", "episode_record", "spine_amend", "compass_assert", "compass_calibrate",
  "compass_refuse", "compass_hold", "active_tense", "active_resolve", "want_met", "weather_log",
] as const;

// because, on every verb that takes it (voice/links), then BECAUSE_KEPT_DESPITE.
export const BECAUSE_DESCRIPTION = BECAUSE_DESCRIPTION_ACCEPTED + BECAUSE_KEPT_DESPITE;

const BECAUSE_PARAM = {
  type: "array",
  description: BECAUSE_DESCRIPTION,
  items: {
    type: "object",
    properties: {
      t: { type: "string", enum: [...LINK_TABLES] },
      id: { type: "number" },
      kind: { type: "string", enum: [...ALL_LINK_KINDS] },
    },
    required: ["t", "id"],
  },
};

const linksCache = new WeakMap<MCPToolDefinition[], MCPToolDefinition[]>();

/**
 * `tools` with because on each write verb that takes it (and reason where a
 * verb had none, and episode_record's changed.reason), and mind_link right
 * after mind_write, when `on`; `tools` itself when not. Built once per
 * registry. Unlike the forgetting verbs, these answer only where they are
 * listed: a because is ignored, and mind_link is not a tool, for a mind
 * without the flag (memory/links.ts becauseOf, resolveTool), so the flag
 * alone switches the whole of links on.
 */
export function linksTools(tools: MCPToolDefinition[], on: boolean): MCPToolDefinition[] {
  if (!on) return tools;
  const known = linksCache.get(tools);
  if (known) return known;
  const patched: Record<string, MCPToolDefinition> = {};
  for (const name of BECAUSE_VERBS) {
    const p = props(name, tools);
    const extra: Record<string, unknown> = { because: BECAUSE_PARAM };
    if (!p.reason) extra.reason = { type: "string", description: BECAUSE_REASON_DESCRIPTION };
    if (name === "episode_record") {
      const changed = p.changed as { properties: Record<string, unknown> };
      extra.changed = { ...changed, properties: { ...changed.properties, reason: { type: "string", description: CHANGED_REASON_DESCRIPTION } } };
    }
    const def = base(name, tools);
    patched[name] = { ...def, inputSchema: { ...def.inputSchema, properties: { ...p, ...extra } } };
  }
  const out: MCPToolDefinition[] = [];
  for (const t of tools) {
    out.push(patched[t.name] ?? t);
    if (t.name === "mind_write") out.push(MIND_LINK_TOOL);
  }
  linksCache.set(tools, out);
  return out;
}

// ---------------------------------------------------------------------------
// About (a mind with the links flag, memory_entities 0011)
// ---------------------------------------------------------------------------

/** The write verbs that take about, each listed with it under the links flag (as because is). */
export const ABOUT_VERBS = [
  "mind_write", "lesson_keep", "predict", "quietly_want", "small_joy", "weather_log", "episode_record", "spine_amend",
  // Links round 1: the two that make a thread (active_carry) and a tension (active_tense add).
  "active_carry", "active_tense",
] as const;

const ABOUT_ITEM_PROPERTIES = {
  name: { type: "string" },
  weight: { type: "number", minimum: 0, maximum: 1 },
  new: { type: "string", enum: [...ENTITY_TYPES] },
};

/** A list of names, each a name or {name, weight?, new?}. */
const aboutList = (description: string) => ({
  type: "array",
  description,
  items: { type: ["string", "object"], properties: ABOUT_ITEM_PROPERTIES, required: ["name"] },
});

/**
 * `tools` with `about` on each write verb that takes it, about_add / about_remove / about_decline on mind_edit, and the same three as
 * actions of graph_shape (with t, id, names and role), when `on` (the links flag); `tools` itself when not, so a mind without the
 * flag is listed exactly what it was. Applied to the list as served (listTools), since lesson_keep is not in the registry. Like
 * because, about answers only where it is listed: without the flag it is ignored (memory/memory-entities.ts aboutOf). quietly_want
 * and small_joy had a free-text `about`: it stays, and may also be a list.
 */
export function aboutTools(tools: MCPToolDefinition[], on: boolean): MCPToolDefinition[] {
  if (!on) return tools;
  return tools.map((t) => {
    const p = (t.inputSchema as { properties: Record<string, unknown> }).properties;
    if (t.name === "mind_edit") {
      return { ...t, inputSchema: { ...t.inputSchema, properties: { ...p,
        about_add: aboutList(ABOUT_EDIT_PARAMS.add),
        about_remove: aboutList(ABOUT_EDIT_PARAMS.remove),
        about_decline: aboutList(ABOUT_EDIT_PARAMS.decline),
        // Links round 1: an observation moved to the thing it belongs to (a name, an id, or {name, new}).
        move_to: { type: ["string", "number", "object"], description: MOVE_TO_PARAM, properties: { name: { type: "string" }, id: { type: "number" }, new: { type: "string", enum: [...ENTITY_TYPES] } } },
      } } };
    }
    // Links round 1: what is unlinked and what is offered, as views of the walk.
    if (t.name === "graph_look") {
      const view = p.view as { enum: string[] };
      return { ...t, inputSchema: { ...t.inputSchema, properties: { ...p,
        view: { ...view, enum: [...view.enum, "orphans", "unwoven", "unlinked", "proposed", "names"], description: GRAPH_UNLINKED_PARAMS.view },
        kind: { type: "string", enum: ["all", ...UNLINKED_KINDS], description: GRAPH_UNLINKED_PARAMS.kind },
        order: { type: "string", enum: ["newest", "oldest"], description: GRAPH_UNLINKED_PARAMS.order },
        limit: { ...(p.limit as object), description: GRAPH_UNLINKED_PARAMS.limit },
        offset: { type: "number", description: GRAPH_UNLINKED_PARAMS.offset },
      } } };
    }
    // Links round 1: the mind answers an about offer in ritual_tend.
    if (t.name === "ritual_tend") {
      const action = p.action as { enum: string[] };
      return { ...t, inputSchema: { ...t.inputSchema, properties: { ...p,
        action: { ...action, enum: [...action.enum, "about_accept", "about_decline"] },
        about_id: { type: "number", description: RITUAL_TEND_ABOUT_ID },
      } } };
    }
    if (t.name === "graph_shape") {
      const action = p.action as { enum: string[] };
      return { ...t, inputSchema: { ...t.inputSchema, properties: { ...p,
        action: { ...action, enum: [...action.enum, "about_add", "about_remove", "about_decline"] },
        t: { type: "string", enum: [...ABOUT_TABLES], description: ABOUT_SHAPE_PARAMS.t },
        id: { type: ["number", "string"], description: ABOUT_SHAPE_PARAMS.id },
        names: aboutList(ABOUT_SHAPE_PARAMS.names),
        role: { type: "string", enum: [...ABOUT_ROLES], description: ABOUT_SHAPE_PARAMS.role },
      } } };
    }
    if (!(ABOUT_VERBS as readonly string[]).includes(t.name)) return t;
    const free = t.name === "quietly_want" || t.name === "small_joy";
    const list = aboutList(free ? ABOUT_PARAM + ABOUT_PARAM_FREE_TEXT : ABOUT_PARAM);
    const about = free ? { ...list, type: ["array", "string"] } : list;
    return { ...t, inputSchema: { ...t.inputSchema, properties: { ...p, about } } };
  });
}

const reasonsKeptCache = new WeakMap<MCPToolDefinition[], MCPToolDefinition[]>();

/**
 * `tools` with spine_amend's description saying where a removal's reason
 * goes, in the same order, when `on` (reasons_kept: a removal always keeps
 * its reason in the self-change ledger, tools/spine/amend.ts); `tools` itself
 * when not, so a mind without the flag is listed exactly what it was.
 * Built once per registry.
 */
export function reasonsKeptTools(tools: MCPToolDefinition[], on: boolean): MCPToolDefinition[] {
  if (!on) return tools;
  const known = reasonsKeptCache.get(tools);
  if (known) return known;
  const def = base("spine_amend", tools);
  if (!def.description.includes(SPINE_AMEND_ONLY_IN_SPINE)) {
    throw new Error("surface: spine_amend no longer says where an amendment without a change_reason is kept");
  }
  const patched: MCPToolDefinition = { ...def, description: def.description.replace(SPINE_AMEND_ONLY_IN_SPINE, SPINE_AMEND_REASONS_KEPT) };
  const out = tools.map((t) => (t.name === "spine_amend" ? patched : t));
  reasonsKeptCache.set(tools, out);
  return out;
}

// ---------------------------------------------------------------------------
// landing_answer and growth_read (phase 7 n5)
// ---------------------------------------------------------------------------

const landingCache = new WeakMap<MCPToolDefinition[], MCPToolDefinition[]>();

/**
 * `tools` with landing_answer right after ritual_orient and growth_read right
 * after spine_read when `on` (landing_question); `tools` itself when not.
 * Built once per registry. Like mind_link, each answers only where it is
 * listed (resolveTool), so the flag alone switches them on.
 */
export function landingTools(tools: MCPToolDefinition[], on: boolean): MCPToolDefinition[] {
  if (!on) return tools;
  const known = landingCache.get(tools);
  if (known) return known;
  const out: MCPToolDefinition[] = [];
  for (const t of tools) {
    out.push(t);
    if (t.name === "ritual_orient") out.push(LANDING_ANSWER_TOOL);
    if (t.name === "spine_read") out.push(GROWTH_READ_TOOL);
  }
  landingCache.set(tools, out);
  return out;
}

/**
 * `tools` with an optional `model` on each write verb that takes one (MODEL_VERBS), in the same order, when `on`
 * (model_stamp); `tools` itself when not, so a mind without the switch is listed exactly what it was. Applied to the
 * list as served (listTools), since lesson_keep is not in the registry. The server reads `model` from the call
 * (shared/call-stamp.ts), not the handler; a verb already listing a `model` of its own is left alone.
 */
export function modelStampTools(tools: MCPToolDefinition[], on: boolean): MCPToolDefinition[] {
  if (!on) return tools;
  return tools.map((t) => {
    if (!(MODEL_VERBS as readonly string[]).includes(t.name)) return t;
    const p = (t.inputSchema as { properties: Record<string, unknown> }).properties;
    if (p.model) return t;
    return { ...t, inputSchema: { ...t.inputSchema, properties: { ...p, model: { type: "string", description: MODEL_STAMP_PARAM } } } };
  });
}

const patternProperty = (description: string) => ({ type: "string", maxLength: LESSON_TRIGGER_PATTERN_MAX, description });

/**
 * `tools` with lesson_keep's `trigger` (an object, or the word "remove" or the object as JSON text) and `id` (the lesson whose trigger it
 * is, when no text is given), in the same order, when `on` (lesson_triggers with lessons on); `tools` itself when not, so a mind without
 * the switch is listed exactly what it was. Applied to the list as served (listTools), since lesson_keep is not in the registry. With the
 * switch off a `trigger` in a call is not listed and is not read: the handler says so rather than keep nothing quietly.
 */
export function lessonTriggerTools(tools: MCPToolDefinition[], on: boolean): MCPToolDefinition[] {
  if (!on) return tools;
  return tools.map((t) => {
    if (t.name !== LESSON_KEEP_TOOL.name) return t;
    const p = (t.inputSchema as { properties: Record<string, unknown> }).properties;
    const pair = (what: string) => ({
      type: "object", description: what,
      properties: { tool: patternProperty("A regular expression on the tool's name"), input: patternProperty("A regular expression on the JSON text of the call's input") },
      required: ["tool", "input"],
    });
    return { ...t, inputSchema: { ...t.inputSchema, properties: { ...p,
      id: { type: "number", description: LESSON_TRIGGER_PARAMS.id },
      trigger: {
        type: ["object", "string"], description: LESSON_TRIGGER_PARAMS.trigger,
        properties: {
          tool: patternProperty("A regular expression on the tool's name, e.g. ^(Edit|Write)$"),
          input: patternProperty("A regular expression on the JSON text of the call's input"),
          action: { type: "string", enum: ["remind", "stop"], description: "remind (default): hold the call once. stop: hold it every time" },
          unless_earlier: pair("Do not fire if a call matching both was made earlier in the same turn"),
          unless_known: {
            type: "object", description: "Fire only when a text input caught in `group` is not one of `values`",
            properties: { group: { type: "number", minimum: 1, maximum: 9 }, values: { type: "array", maxItems: LESSON_TRIGGER_KNOWN_MAX, items: { type: "string", maxLength: LESSON_TRIGGER_KNOWN_VALUE_MAX } } },
            required: ["group", "values"],
          },
        },
      },
    } } };
  });
}

const gistsCache = new WeakMap<MCPToolDefinition[], MCPToolDefinition[]>();

/**
 * `tools` with ritual_tend's description and its content parameter saying
 * what a gist is and how to answer one, in the same order, when `on` (the
 * forgetting row has gists proposed, shared/mind-settings.ts
 * hasGistProposals); `tools` itself when not, so every other mind is listed
 * exactly what it was. Applied last, to the list as served (listTools).
 * Only the listing changes: tend answers a gist for every mind that has one waiting.
 */
export function gistTools(tools: MCPToolDefinition[], on: boolean): MCPToolDefinition[] {
  if (!on) return tools;
  const known = gistsCache.get(tools);
  if (known) return known;
  const out = tools.map((t) => {
    if (t.name !== "ritual_tend") return t;
    const p = (t.inputSchema as { properties: Record<string, { description?: string }> }).properties;
    return {
      ...t,
      description: `${t.description} ${TEND_GISTS_DESCRIPTION}`,
      inputSchema: {
        ...t.inputSchema,
        properties: { ...p, content: { ...p.content, description: `${p.content.description}. ${TEND_GISTS_CONTENT}` } },
      },
    };
  });
  gistsCache.set(tools, out);
  return out;
}

// ---------------------------------------------------------------------------
// tools/list and tools/call
// ---------------------------------------------------------------------------

/**
 * The verbs this mind's switches allow, with the fields they allow: what a call of the shape becomes, and what each
 * verb's own parameter check reads. Not what tools/list sends: that is toolList.
 */
export async function listTools(env: Env): Promise<MCPToolDefinition[]> {
  const s = await surfaceOf(env);
  let registry = forgettingTools(TOOLS, s.forgetting);
  registry = reasonsKeptTools(registry, s.reasonsKept); // n2: where a removal's reason goes
  // L after the n2 layers (N2's builder): because on each write verb, and mind_link
  registry = linksTools(registry, s.links);
  // n5: landing_answer and growth_read (see LANDING above)
  registry = landingTools(registry, s.landingQuestion);
  // Sleep wave: active_carry lists title, area, waiting_on, waiting_until, resurface_at and people, for a mind with thread_areas on.
  registry = threadAreasTools(registry, s.threadAreas);
  // Round 5: ritual_tend says what a gist is, for a mind with gists proposed.
  const hidden = new Set<string>(s.hasDrives ? [] : DRIVE_VERBS);
  const tools: MCPToolDefinition[] = [];
  for (const t of registry) {
    if (hidden.has(t.name)) continue;
    tools.push(t);
    // organ_grow sits with the attention verbs, after mind_health.
    if (t.name === "mind_health") tools.push(ORGAN_GROW_TOOL);
    // The sleep wave's, each only with its own switch: the lesson pair after predict_resolve, the thread three after active_append.
    if (t.name === "predict_resolve" && s.lessons) tools.push(LESSON_KEEP_TOOL, LESSON_OUTCOME_TOOL);
    // The identity diff, with its own switch, right after spine_read.
    if (t.name === "spine_read" && s.identityDiff) tools.push(SPINE_DIFF_TOOL);
    if (t.name === "active_append" && s.threadAreas) tools.push(ACTIVE_AMEND_TOOL, ACTIVE_MERGE_TOOL, ACTIVE_AREA_TOOL);
  }
  // An n5 name that is listed is n5's, as resolveTool answers it: a verb
  // grown under it before n5 is not listed beside it, so no name is listed
  // twice. With neither listed, every grown verb is, as before.
  const n5Names = new Set<string>(s.landingQuestion ? [LANDING_ANSWER_TOOL.name, GROWTH_READ_TOOL.name] : []);
  const grown = s.grown.map((organ) => ({ organ, defs: grownToolDefinitions(organ).filter((t) => !n5Names.has(t.name)) }));
  // A grown verb or close keeps its name over a list (resolveTool answers
  // it), and no name is listed twice.
  const verbNames = new Set(grown.flatMap(({ organ, defs }) => defs.map((t) => t.name).filter((n) => n !== listToolName(organ.name))));
  const listed = new Set(tools.map((t) => t.name));
  for (const { organ, defs } of grown) {
    for (const t of defs) {
      if (t.name === listToolName(organ.name) && (verbNames.has(t.name) || listed.has(t.name))) continue;
      tools.push(t);
      listed.add(t.name);
    }
  }
  // The tools the registry does not hold (the sleep wave, grown verbs) get their ceilings here; the registry's have them already.
  return modelStampTools(gistTools(aboutTools(lessonTriggerTools(tools, s.lessonTriggers), s.links), s.gists), s.modelStamp).map(limitInput);
}

/** What tools/list shows this mind: the twelve tools of the shape and its organs, each as one tool (mcp/shape.ts). */
export async function toolList(env: Env): Promise<MCPToolDefinition[]> {
  const s = await surfaceOf(env);
  return shapedList(shapeFlagsOf(s), s.grown, await listTools(env));
}

/** The switches the new shape lists by. */
function shapeFlagsOf(s: Surface): ShapeFlags {
  return {
    links: s.links, lessons: s.lessons, lessonTriggers: s.lessonTriggers, threadAreas: s.threadAreas, forgetting: s.forgetting,
    landingQuestion: s.landingQuestion, identityDiff: s.identityDiff, modelStamp: s.modelStamp,
  };
}

/**
 * A call of a tool of the shape, as the verbs it is (mcp/shape.ts), or null when `name` is not one of this mind's.
 * The arguments have already passed the shape's own check.
 */
export async function routeToolCall(env: Env, name: string, args: Record<string, unknown>): Promise<Routed | null> {
  const s = await surfaceOf(env);
  const spec = specFor(name, s.grown, await listTools(env));
  if (!spec) return null;
  return routeShape(spec, args, shapeFlagsOf(s), env);
}

/** Whether `name` is a tool of the shape for this mind: one of the twelve, or one of its organs as one tool. */
export async function isShapedTool(env: Env, name: string): Promise<boolean> {
  const s = await surfaceOf(env);
  return specFor(name, s.grown, await listTools(env)) !== undefined;
}

/** A verb's definition as this mind's switches shape it: what its parameter check reads when a call of the shape becomes it. */
export async function definitionToday(env: Env, name: string): Promise<MCPToolDefinition | undefined> {
  return (await listTools(env)).find((t) => t.name === name);
}

/** The server's instructions at initialize: the map of the tools (voice/shape.ts). */
export async function toolInstructions(_env: Env): Promise<string | null> {
  return SHAPE_INSTRUCTIONS;
}

/** The organs this mind is listed as one tool each: their verbs are said as the organ's tool. */
async function organsAsOne(env: Env, s: Surface): Promise<GrownOrgan[]> {
  const names = new Set(organSpecs(s.grown, await listTools(env)).map((spec) => spec.name));
  return s.grown.filter((o) => names.has(o.name));
}

/** A reply as this mind reads it: the verbs it names become the new calls (mcp/shape.ts sayInShape). */
export async function sayToMind(env: Env, text: string): Promise<string> {
  const s = await surfaceOf(env);
  return sayInShape(text, await organsAsOne(env, s));
}

/**
 * A call by a name this mind is not listed, that a verb or a grown verb answers to: refused, with the call that
 * replaced it, so a prompt or a script that still names it learns the new one. Null for a listed name and for a name
 * nothing answers (the unknown tool it always was).
 */
export async function retiredTool(env: Env, name: string): Promise<string | null> {
  if ((await toolList(env)).some((t) => t.name === name)) return null;
  if (!(await resolveTool(env, name))) return null;
  const s = await surfaceOf(env);
  const said = OLD_NAME_SAID[name] ?? sayInShape(name, await organsAsOne(env, s));
  return TOOL_RETIRED(name, said === name ? null : said);
}

/**
 * Every name tools/call answers to, hidden ones too: the registry,
 * organ_grow and every grown verb. A new organ's verbs must not take one.
 */
export async function knownToolNames(env: Env): Promise<ReadonlySet<string>> {
  forgetSurface(env);
  const s = await surfaceOf(env);
  const names = new Set<string>(TOOLS.map((t) => t.name));
  names.add(ORGAN_GROW_TOOL.name);
  // The sleep wave's five and spine_diff, whatever this mind's switches: a verb grown now must not wear a name that is coming.
  for (const t of SLEEP_TOOLS) names.add(t.name);
  // Taken whether or not this mind has links on: no grown verb may wear it.
  names.add(MIND_LINK_TOOL.name);
  // The same for n5's, whatever this mind's flags.
  names.add(LANDING_ANSWER_TOOL.name);
  names.add(GROWTH_READ_TOOL.name);
  // The twelve tools of the shape: an organ is listed by its own name, so no organ may take one of theirs.
  for (const name of SHAPE_TOOL_NAMES) names.add(name);
  for (const organ of s.grown) for (const t of grownToolDefinitions(organ)) names.add(t.name);
  return names;
}

/** The switch-gated tools, none in TOOLS: the lesson pair listed with `lessons`, the thread three with `thread_areas`, spine_diff with `identity_diff` (SLEEP_TOOLS holds all six). */
const LESSON_TOOL_NAMES: ReadonlySet<string> = new Set([LESSON_KEEP_TOOL.name, LESSON_OUTCOME_TOOL.name]);
const THREAD_AREA_TOOL_NAMES: ReadonlySet<string> = new Set([ACTIVE_AMEND_TOOL.name, ACTIVE_MERGE_TOOL.name, ACTIVE_AREA_TOOL.name]);
const SLEEP_TOOLS: MCPToolDefinition[] = [LESSON_KEEP_TOOL, LESSON_OUTCOME_TOOL, ACTIVE_AMEND_TOOL, ACTIVE_MERGE_TOOL, ACTIVE_AREA_TOOL, SPINE_DIFF_TOOL];

/** The handler tools/call runs for `name` on this mind, or undefined for an unknown tool. */
export async function resolveTool(env: Env, name: string): Promise<MCPToolHandler | undefined> {
  const s = await surfaceOf(env);
  // mind_link answers only a mind with links on; for any other it is the
  // unknown tool it always was.
  if (name === MIND_LINK_TOOL.name) return s.links ? mcpToolHandlers[name] : undefined;
  // n5's answer only where they are listed, as mind_link. With its flag off
  // the name is not n5's: it falls through to the grown organs, so a verb
  // grown before n5 under that name (1432e04 reserved neither) still
  // answers, and on any other mind it is the unknown tool it was.
  const n5 = name === LANDING_ANSWER_TOOL.name ? s.landingQuestion
    : name === GROWTH_READ_TOOL.name ? s.landingQuestion
    : null;
  if (n5 === true) return mcpToolHandlers[name];
  // The sleep wave's five and spine_diff answer only where they are listed: with their own switch.
  if (LESSON_TOOL_NAMES.has(name)) return s.lessons ? mcpToolHandlers[name] : undefined;
  if (name === SPINE_DIFF_TOOL.name) return s.identityDiff ? mcpToolHandlers[name] : undefined;
  if (THREAD_AREA_TOOL_NAMES.has(name)) return s.threadAreas ? mcpToolHandlers[name] : undefined;
  if (name === ORGAN_GROW_TOOL.name) {
    return (env2, params) => handleOrganGrow(env2, params, () => knownToolNames(env2), () => forgetSurface(env2));
  }
  // ritual_tend is the registry's, with the surface its organ_growth accept needs (tend.ts cannot import it).
  if (name === RITUAL_TEND_TOOL.name) {
    return (env2, params) => handleMindProposals(env2, params, undefined, { knownToolNames, forgetSurface });
  }
  // n5's handlers are in the registry, but answer only with their flag (above).
  // Own keys only: a caller-supplied name like "constructor" is not a tool (it would find Object.prototype's).
  if (n5 === null && Object.hasOwn(mcpToolHandlers, name)) return mcpToolHandlers[name];
  for (const organ of s.grown) {
    if (organ.archetype === "open_close" && name === `${organ.name}_close`) {
      return (env2, params) => handleGrownClose(env2, organ, params);
    }
    const verb = organ.verbs.find((v) => name === `${organ.name}_${v.verb}`);
    // A grown verb writes an entry, so it takes a write receipt whatever its name (memory/receipts.ts); list: true reads.
    if (verb) return (env2, params) => receiptedToolCall(env2, name, params, (env3, rest) => handleGrownVerb(env3, organ, verb, rest), { grown: params.list !== true });
  }
  // After every organ's verbs and close: a name one of them has is theirs.
  const listOf = s.grown.find((organ) => name === listToolName(organ.name));
  if (listOf) return (env2, params) => handleGrownList(env2, listOf, params);
  return undefined;
}
