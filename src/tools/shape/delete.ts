/** delete: mind_delete, its own tool because it can't be undone (the new tool shape, docs/tool-shape.md). */

import { MIND_DELETE_TOOL } from "../mind/delete";
import { DELETE_DESCRIPTION } from "../../voice/shape";
import { fieldsOf, one, shapeTool } from "./kit";

export const DELETE_TOOL = shapeTool({
  name: "delete",
  pinned: false,
  description: DELETE_DESCRIPTION,
  fields: fieldsOf(MIND_DELETE_TOOL),
  common: Object.keys(fieldsOf(MIND_DELETE_TOOL)),
  actions: [{ name: "", words: { line: "", example: "{}" }, writes: true, route: (p) => one("mind_delete", p, []) }],
});
