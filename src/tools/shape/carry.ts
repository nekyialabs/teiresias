/**
 * carry: threads, tensions and the session note (the new tool shape, docs/tool-shape.md). Each action is one old verb;
 * the sub-actions of active_area, active_tense and active_context are actions of their own here (area_*, tension_*,
 * note_*), so one `action` says everything.
 */

import { ACTIVE_CARRY_TOOL } from "../active/carry";
import { CARRY_ACTIONS, CARRY_DESCRIPTION, CARRY_PARAMS } from "../../voice/shape";
import { ABOUT_PARAM } from "../../voice/about";
import { MODEL_STAMP_PARAM } from "../../voice/memory";
import { ENTITY_TYPES } from "../../memory/vocabulary";
import { fieldOf, one, shapeTool, type ShapeAction } from "./kit";

const OWN = ["action", "into_id", "resolution", "name", "new_name"] as const;

const act = (name: string, writes: boolean, fields: readonly string[], route: ShapeAction["route"], needs?: ShapeAction["needs"]): ShapeAction =>
  ({ name, words: CARRY_ACTIONS[name], writes, fields, route, ...(needs ? { needs } : {}) });

const areas = (f: { threadAreas: boolean }) => f.threadAreas;

/** active_area's five, each with its own name and the area's name in name. */
const area = (name: string, sub: string, fields: readonly string[], writes = true): ShapeAction =>
  act(name, writes, fields, (p) => one("active_area", p, ["action"], { action: sub }), areas);

/** active_tense's five. */
const tension = (name: string, sub: string, fields: readonly string[], writes = true): ShapeAction =>
  act(name, writes, fields, (p) => one("active_tense", p, OWN, { action: sub, resolution: p.resolution }));

/** active_context's four: the session note. */
const note = (name: string, sub: string, fields: readonly string[], writes = true): ShapeAction =>
  act(name, writes, fields, (p) => one("active_context", p, OWN, { action: sub }));

const ACTIONS: ShapeAction[] = [
  act("open", true, ["content", "title", "thread_type", "priority", "area", "waiting_on", "waiting_until", "resurface_at", "people"],
    (p) => one("active_carry", p, OWN)),
  act("add", true, ["thread_id", "text"], (p) => one("active_append", p, OWN)),
  act("amend", true, ["thread_id", "title", "content", "priority", "area", "waiting_on", "waiting_until", "resurface_at", "people", "note"],
    (p) => one("active_amend", p, OWN), areas),
  act("merge", true, ["thread_id", "into_id", "note"], (p) => one("active_merge", p, OWN, { from_id: p.thread_id, into_id: p.into_id, thread_id: undefined }), areas),
  act("resolve", true, ["thread_id", "resolution"], (p) => one("active_resolve", p, OWN, { resolution_note: p.resolution })),
  area("area_list", "list", [], false),
  area("area_create", "create", ["name", "parent"]),
  area("area_rename", "rename", ["name", "new_name"]),
  area("area_nest", "nest", ["name", "parent"]),
  area("area_file", "file", ["thread_id", "name"]),
  tension("tension_list", "list", [], false),
  tension("tension_add", "add", ["pole_a", "pole_b"]),
  tension("tension_sit", "sit", ["tension_id"]),
  tension("tension_resolve", "resolve", ["tension_id", "resolution"]),
  tension("tension_delete", "delete", ["tension_id"]),
  note("note_read", "read", ["scope"], false),
  note("note_set", "set", ["scope", "content"]),
  note("note_update", "update", ["id", "content"]),
  note("note_clear", "clear", ["id", "scope"]),
];

export const CARRY_TOOL = shapeTool({
  name: "carry",
  pinned: true,
  description: CARRY_DESCRIPTION,
  selector: "action",
  selectorRequired: true,
  selectorDescription: CARRY_PARAMS.action,
  fields: {
    content: { type: "string", description: CARRY_PARAMS.content },
    thread_id: { type: "string", description: CARRY_PARAMS.thread_id },
    text: { type: "string", description: CARRY_PARAMS.text },
    title: { type: "string", description: CARRY_PARAMS.title },
    thread_type: fieldOf(ACTIVE_CARRY_TOOL, "thread_type", { description: CARRY_PARAMS.thread_type }),
    priority: fieldOf(ACTIVE_CARRY_TOOL, "priority", { description: CARRY_PARAMS.priority }),
    area: { type: "string", description: CARRY_PARAMS.area },
    waiting_on: { type: "string", description: CARRY_PARAMS.waiting_on },
    waiting_until: { type: "string", description: CARRY_PARAMS.waiting_until },
    resurface_at: { type: "string", description: CARRY_PARAMS.resurface_at },
    people: { type: "array", items: { type: "string" }, description: CARRY_PARAMS.people },
    note: { type: "string", description: CARRY_PARAMS.note },
    into_id: { type: "string", description: CARRY_PARAMS.into_id },
    resolution: { type: "string", description: CARRY_PARAMS.resolution },
    name: { type: "string", description: CARRY_PARAMS.name },
    new_name: { type: "string", description: CARRY_PARAMS.new_name },
    parent: { type: "string", description: CARRY_PARAMS.parent },
    pole_a: { type: "string", description: CARRY_PARAMS.pole_a },
    pole_b: { type: "string", description: CARRY_PARAMS.pole_b },
    tension_id: { type: "string", description: CARRY_PARAMS.tension_id },
    scope: { type: "string", description: CARRY_PARAMS.scope },
    id: { type: "string", description: CARRY_PARAMS.id },
    about: { type: "array", items: { type: ["string", "object"], properties: { name: { type: "string" }, weight: { type: "number", minimum: 0, maximum: 1 }, new: { type: "string", enum: [...ENTITY_TYPES] } }, required: ["name"] }, description: ABOUT_PARAM },
    model: { type: "string", description: MODEL_STAMP_PARAM },
  },
  // title, area, the waits and people are thread_areas' (tools/active/carry.ts threadAreasTools), on open as on amend.
  fieldNeeds: {
    title: (f) => f.threadAreas, area: (f) => f.threadAreas, waiting_on: (f) => f.threadAreas, waiting_until: (f) => f.threadAreas,
    resurface_at: (f) => f.threadAreas, people: (f) => f.threadAreas, about: (f) => f.links, model: (f) => f.modelStamp,
  },
  common: ["about", "model"],
  actions: ACTIONS,
});
