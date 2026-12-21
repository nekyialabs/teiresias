/** spine: change who you are, by a deliberate call: spine_amend's add and remove, and self_anchor (the new tool shape, docs/tool-shape.md). */

import { SPINE_AMEND_TOOL } from "../spine/amend";
import { SELF_ANCHOR_TOOL } from "../self/anchor";
import { MODEL_STAMP_PARAM } from "../../voice/memory";
import { SPINE_ACTIONS, SPINE_DESCRIPTION } from "../../voice/shape";
import { fieldOf, one, shapeTool, type ShapeAction } from "./kit";

const act = (name: string, fields: readonly string[], route: ShapeAction["route"]): ShapeAction =>
  ({ name, words: SPINE_ACTIONS[name], writes: true, fields, route });

export const SPINE_TOOL = shapeTool({
  name: "spine",
  pinned: false,
  description: SPINE_DESCRIPTION,
  selector: "action",
  selectorRequired: true,
  fields: {
    section: fieldOf(SPINE_AMEND_TOOL, "section"),
    content: fieldOf(SPINE_AMEND_TOOL, "content"),
    weight: fieldOf(SPINE_AMEND_TOOL, "weight"),
    connections: fieldOf(SPINE_AMEND_TOOL, "connections"),
    id: fieldOf(SPINE_AMEND_TOOL, "id"),
    change_reason: fieldOf(SPINE_AMEND_TOOL, "change_reason"),
    name: fieldOf(SELF_ANCHOR_TOOL, "name"),
    pronouns: fieldOf(SELF_ANCHOR_TOOL, "pronouns"),
    reason: fieldOf(SELF_ANCHOR_TOOL, "reason"),
    model: { type: "string", description: MODEL_STAMP_PARAM },
  },
  fieldNeeds: { model: (f) => f.modelStamp },
  common: ["model"],
  actions: [
    act("add", ["section", "content", "weight", "connections", "change_reason"], (p) => one("spine_amend", p, [], { action: "add" })),
    act("remove", ["id", "section", "content", "reason", "change_reason"], (p) => one("spine_amend", p, [], { action: "remove" })),
    act("anchor", ["name", "pronouns", "reason"], (p) => one("self_anchor", p, ["action"])),
  ],
});
