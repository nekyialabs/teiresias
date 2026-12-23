/**
 * shape: the rare surgery on things and words (the new tool shape, docs/tool-shape.md; house 18 Dec 2026, Q3):
 * graph_shape's merge, aliases, salience, the old sweep, relation dates, close and reopen; graph_names' lists; and the
 * mind's own feeling words (weather_word). Renaming a thing and what a memory is about are edit's.
 */

import { GRAPH_SHAPE_TOOL } from "../graph/shape";
import { GRAPH_NAMES_TOOL } from "../graph/name-lists";
import { WEATHER_WORD_TOOL } from "../weather/word";
import { GRAPH_CLOSE_REASON_PARAM } from "../../voice/graph";
import { SHAPE_TOOL_ACTIONS, SHAPE_TOOL_DESCRIPTION } from "../../voice/shape";
import { fieldOf, fieldsOf, one, shapeTool, type ShapeAction } from "./kit";

const act = (name: string, writes: boolean, verb: string, sub: string, fields: readonly string[], needs?: ShapeAction["needs"]): ShapeAction =>
  ({ name, words: SHAPE_TOOL_ACTIONS[name], writes, fields, route: (p) => one(verb, p, [], { action: sub }), ...(needs ? { needs } : {}) });

export const SHAPE_TOOL = shapeTool({
  name: "shape",
  pinned: false,
  description: SHAPE_TOOL_DESCRIPTION,
  selector: "action",
  selectorRequired: true,
  fields: {
    ...fieldsOf(GRAPH_SHAPE_TOOL, ["action", "new_name", "new_type", "new_context"]),
    reason: { type: "string", description: GRAPH_CLOSE_REASON_PARAM },
    name: fieldOf(GRAPH_NAMES_TOOL, "name"),
    thing_id: fieldOf(GRAPH_NAMES_TOOL, "thing_id"),
    case: fieldOf(GRAPH_NAMES_TOOL, "case"),
    ...fieldsOf(WEATHER_WORD_TOOL, ["action"]),
  },
  actions: [
    act("merge", true, "graph_shape", "merge", ["merge_from_id", "merge_into_id"]),
    act("alias_add", true, "graph_shape", "alias_add", ["entity_id", "entity_name", "alias"]),
    act("alias_remove", true, "graph_shape", "alias_remove", ["entity_id", "entity_name", "alias"]),
    act("salience", true, "graph_shape", "set_salience", ["entity_id", "entity_name", "salience"]),
    act("archive_old", true, "graph_shape", "archive_old", ["older_than_days", "entity_type_filter"]),
    act("relation_date", true, "graph_shape", "relation_date", ["relation_id", "happened_at", "happened_until", "happened_precision"]),
    act("close", true, "graph_shape", "close", ["entity_id", "entity_name", "reason"], (f) => f.forgetting),
    act("reopen", true, "graph_shape", "reopen", ["entity_id", "entity_name", "reason"], (f) => f.forgetting),
    act("names", false, "graph_names", "list", []),
    act("name_allow", true, "graph_names", "allow", ["name", "case"]),
    act("name_unallow", true, "graph_names", "unallow", ["name"]),
    act("always_here", true, "graph_names", "always_here", ["name", "thing_id"]),
    act("not_always_here", true, "graph_names", "not_always_here", ["name", "thing_id"]),
    act("words", false, "weather_word", "list", []),
    act("word_add", true, "weather_word", "add", ["term", "valence", "arousal", "note"]),
    act("word_remove", true, "weather_word", "remove", ["term"]),
  ],
});
