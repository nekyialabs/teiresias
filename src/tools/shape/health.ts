/** health: mind_health (the new tool shape, docs/tool-shape.md). */

import { HEALTH_DESCRIPTION } from "../../voice/shape";
import { one, shapeTool } from "./kit";

export const HEALTH_TOOL = shapeTool({
  name: "health",
  pinned: false,
  description: HEALTH_DESCRIPTION,
  fields: {},
  actions: [{ name: "", words: { line: "", example: "{}" }, writes: false, route: (p) => one("mind_health", p, []) }],
});
