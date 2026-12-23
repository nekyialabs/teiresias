/** land: ritual_orient and ritual_ground in one call (the new tool shape, docs/tool-shape.md). */

import { RITUAL_ORIENT_TOOL } from "../ritual/orient";
import { LAND_DESCRIPTION, LAND_JOIN, LAND_PARAMS } from "../../voice/shape";
import { fieldOf, pass, shapeTool } from "./kit";

export const LAND_TOOL = shapeTool({
  name: "land",
  pinned: true,
  description: LAND_DESCRIPTION,
  fields: {
    model: fieldOf(RITUAL_ORIENT_TOOL, "model", { description: LAND_PARAMS.model }),
    self_read: fieldOf(RITUAL_ORIENT_TOOL, "self_read", { description: LAND_PARAMS.self_read }),
  },
  common: ["model", "self_read"],
  actions: [{
    name: "",
    words: { line: "", example: "{}" },
    writes: false,
    // Both write their landing_log rows (migration 0003 lets only these two names in), as two calls always have.
    route: (p) => ({
      calls: [{ verb: "ritual_orient", params: pass(p, []) }, { verb: "ritual_ground", params: {} }],
      say: (replies) => replies.join(LAND_JOIN),
    }),
  }],
});
