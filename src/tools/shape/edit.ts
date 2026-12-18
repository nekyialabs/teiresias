/**
 * edit: change what is kept (the new tool shape, docs/tool-shape.md). The everyday changes; the rare surgery on
 * things is shape, and deleting for good is delete. Each action is one old verb.
 */

import { MIND_LINK_TOOL } from "../mind/link";
import { PREDICT_RESOLVE_TOOL } from "../predict/resolve";
import { ENTITY_TYPES } from "../../memory/vocabulary";
import { EDIT_ACTIONS, EDIT_DESCRIPTION, EDIT_PARAMS } from "../../voice/shape";
import { fieldOf, one, shapeTool, type ShapeAction } from "./kit";

const OWN = ["action", "names", "id", "resolution", "retract_id"] as const;

const act = (name: string, fields: readonly string[], route: ShapeAction["route"], needs?: ShapeAction["needs"]): ShapeAction =>
  ({ name, words: EDIT_ACTIONS[name], writes: true, fields, route, ...(needs ? { needs } : {}) });

const links = (f: { links: boolean }) => f.links;
const forgetting = (f: { forgetting: boolean }) => f.forgetting;

/** about_add, about_remove, about_decline: on an observation or a journal (mind_edit), or on any memory by t and id (graph_shape). */
const about = (name: "about_add" | "about_remove" | "about_decline"): ShapeAction =>
  act(name, ["observation_id", "journal_id", "names"], (p) => p.t !== undefined
    ? one("graph_shape", p, ["action"], { action: name })
    : one("mind_edit", p, OWN, { [name]: p.names }), links);

const ACTIONS: ShapeAction[] = [
  act("fix", ["observation_id", "journal_id", "text_match", "new_content", "new_weight", "new_emotion"], (p) => one("mind_edit", p, OWN)),
  act("move", ["observation_id", "move_to"], (p) => one("mind_edit", p, OWN), links),
  about("about_add"),
  about("about_remove"),
  about("about_decline"),
  act("link", ["from", "to", "kind", "reason"], (p) => one("mind_link", p, OWN, { action: "link" }), links),
  act("link_confirm", ["link_id"], (p) => one("mind_link", p, OWN, { action: "confirm" }), links),
  act("link_decline", ["link_id", "reason"], (p) => one("mind_link", p, OWN, { action: "decline" }), links),
  act("link_retract", ["link_id", "reason"], (p) => one("mind_link", p, OWN, { action: "retract" }), links),
  act("relate", ["from_entity", "to_entity", "relation_type"], (p) => one("mind_write", p, OWN, { type: "relation" })),
  act("rename", ["entity_name", "new_name", "new_type"], (p) => one("graph_shape", p, OWN, { action: "edit" })),
  act("want_met", ["id", "note"], (p) => one("want_met", p, ["action"])),
  act("claim_resolved", ["id", "status", "resolution", "change_reason"], (p) => one("predict_resolve", p, ["action"], { resolution: p.resolution })),
  act("lesson_outcome", ["id", "outcome", "note"], (p) => one("lesson_outcome", p, ["action"]), (f) => f.lessons),
  act("lesson_trigger", ["id", "trigger"], (p) => one("lesson_keep", p, ["action"]), (f) => f.lessons && f.lessonTriggers),
  act("keep", ["observation_id", "reason"], (p) => one("mind_archive", p, OWN, { action: "keep" }), forgetting),
  act("unkeep", ["observation_id", "reason"], (p) => one("mind_archive", p, OWN, { action: "unkeep" }), forgetting),
  act("let_go", ["observation_id", "reason"], (p) => one("mind_archive", p, OWN, { action: "let_go" }), forgetting),
  act("bring_back", ["observation_id"], (p) => one("mind_archive", p, OWN, { action: "rescue" })),
  act("value", ["id", "new_weight", "new_content", "change_reason"], (p) => one("compass_calibrate", p, OWN, { compass_id: p.id })),
  act("change_retract", ["id", "note"], (p) => one("self_mark", p, [...OWN, "note"], { retract: p.id, kind: "retracted", what: p.note })),
  act("feeling_retract", ["person", "retract_id", "note"], (p) => one("weather_log", p, OWN, p.retract_id !== undefined ? { retract_id: p.retract_id } : { retract: true })),
];

export const EDIT_TOOL = shapeTool({
  name: "edit",
  pinned: true,
  description: EDIT_DESCRIPTION,
  selector: "action",
  selectorRequired: true,
  selectorDescription: EDIT_PARAMS.action,
  fields: {
    observation_id: { type: "number", description: EDIT_PARAMS.observation_id },
    journal_id: { type: "number", description: EDIT_PARAMS.journal_id },
    text_match: { type: "string", description: EDIT_PARAMS.text_match },
    new_content: { type: "string", description: EDIT_PARAMS.new_content },
    new_weight: { type: ["string", "number"], description: EDIT_PARAMS.new_weight },
    new_emotion: { type: "string", description: EDIT_PARAMS.new_emotion },
    move_to: { type: ["string", "number", "object"], description: EDIT_PARAMS.move_to, properties: { name: { type: "string" }, id: { type: "number" }, new: { type: "string", enum: [...ENTITY_TYPES] } } },
    names: { type: "array", items: { type: "string" }, description: EDIT_PARAMS.names },
    from: fieldOf(MIND_LINK_TOOL, "from", { description: EDIT_PARAMS.from }),
    to: fieldOf(MIND_LINK_TOOL, "to", { description: EDIT_PARAMS.to }),
    kind: fieldOf(MIND_LINK_TOOL, "kind", { description: EDIT_PARAMS.kind }),
    link_id: { type: "number", description: EDIT_PARAMS.link_id },
    reason: { type: "string", description: EDIT_PARAMS.reason },
    id: { type: "number", description: EDIT_PARAMS.id },
    status: fieldOf(PREDICT_RESOLVE_TOOL, "status", { description: EDIT_PARAMS.status }),
    resolution: { type: "string", description: EDIT_PARAMS.resolution },
    outcome: { type: "string", enum: ["helped", "wrong", "retire"], description: EDIT_PARAMS.outcome },
    note: { type: "string", description: EDIT_PARAMS.note },
    trigger: { type: ["object", "string"], description: EDIT_PARAMS.trigger },
    person: { type: "string", description: EDIT_PARAMS.person },
    retract_id: { type: "number", description: EDIT_PARAMS.retract_id },
    from_entity: { type: "string", description: EDIT_PARAMS.from_entity },
    to_entity: { type: "string", description: EDIT_PARAMS.to_entity },
    relation_type: { type: "string", description: EDIT_PARAMS.relation_type },
    entity_name: { type: "string", description: EDIT_PARAMS.entity_name },
    new_name: { type: "string", description: EDIT_PARAMS.new_name },
    new_type: { type: "string", description: EDIT_PARAMS.new_type },
    change_reason: { type: "string", description: EDIT_PARAMS.change_reason },
  },
  actions: ACTIONS,
});
