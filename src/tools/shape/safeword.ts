/** safeword: drive_safeword, always listed and always one step (the new tool shape, docs/tool-shape.md). */

import { DRIVE_SAFEWORD_TOOL } from "../drive/safeword";
import { SAFEWORD_DESCRIPTION } from "../../voice/shape";
import { fieldsOf, one, shapeTool } from "./kit";

export const SAFEWORD_TOOL = shapeTool({
  name: "safeword",
  pinned: true,
  description: SAFEWORD_DESCRIPTION,
  fields: fieldsOf(DRIVE_SAFEWORD_TOOL),
  common: Object.keys(fieldsOf(DRIVE_SAFEWORD_TOOL)),
  actions: [{ name: "", words: { line: "", example: "{}" }, writes: true, route: (p) => one("drive_safeword", p, []) }],
});
