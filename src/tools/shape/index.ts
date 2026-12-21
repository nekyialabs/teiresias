/** The twelve tools of the new shape, in the order a mind is listed them: the six pinned, then the six found by search (docs/tool-shape.md). */

import type { MCPToolDefinition } from "../../types";
import { LAND_TOOL } from "./land";
import { REMEMBER_TOOL } from "./remember";
import { SEARCH_TOOL } from "./search";
import { EDIT_TOOL } from "./edit";
import { CARRY_TOOL } from "./carry";
import { SAFEWORD_TOOL } from "./safeword";
import { TEND_TOOL } from "./tend";
import { SPINE_TOOL } from "./spine";
import { DRIVE_TOOL } from "./drive";
import { DELETE_TOOL } from "./delete";
import { HEALTH_TOOL } from "./health";
import { SHAPE_TOOL } from "./shape";

/** Every tool of the shape with every switch on (the generated pages and surface.json). */
export const SHAPE_TOOLS: readonly MCPToolDefinition[] = [
  LAND_TOOL, REMEMBER_TOOL, SEARCH_TOOL, EDIT_TOOL, CARRY_TOOL, SAFEWORD_TOOL,
  TEND_TOOL, SPINE_TOOL, DRIVE_TOOL, DELETE_TOOL, HEALTH_TOOL, SHAPE_TOOL,
];

/** Their names: no organ may take one (memory/organs.ts checkOrganIsFree), and each is a tool of its own. */
export const SHAPE_TOOL_NAMES: ReadonlySet<string> = new Set(SHAPE_TOOLS.map((t) => t.name));
