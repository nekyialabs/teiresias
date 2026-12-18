/**
 * The new tool shape's size budget (house, 18 Dec 2026: "lean, with a written size budget measured before merge").
 * Measures what tools/list sends a mind on the shape with every switch on, which is the most it can ever be:
 *
 *   npm run shape:size              print each tool's size and the totals; fail if over budget
 *
 * The budget, and why (docs/tool-shape.md, "Size budget"):
 *   - the pinned tools (sent every turn, outside Claude Code's tool search) together at most PINNED_BUDGET characters
 *     of JSON, descriptions and schemas both;
 *   - every description at most 4,096 characters, where Claude Code cuts a pinned tool's description;
 *   - the server's instructions at most 4,096 characters, where Claude Code cuts them too.
 * No database and no mind are needed: the twelve are the same words for every mind, only fewer actions without a switch.
 */
import { SHAPE_INSTRUCTIONS } from "../../src/voice/shape";
import { shapedList } from "../../src/mcp/shape";
import { ALL_FLAGS } from "../../src/tools/shape/kit";

export const PINNED_BUDGET = 26_000;
export const DESCRIPTION_CAP = 4_096;
export const INSTRUCTIONS_CAP = 4_096;

const tools = shapedList("new", ALL_FLAGS, [], []);
const size = (x: unknown) => JSON.stringify(x).length;
const over: string[] = [];

console.log("tool        pinned  description  whole");
for (const t of tools) {
  const pinned = t._meta ? "yes" : "";
  console.log(`${t.name.padEnd(12)}${pinned.padEnd(8)}${String(t.description.length).padStart(11)}  ${String(size(t)).padStart(5)}`);
  if (t.description.length > DESCRIPTION_CAP) over.push(`${t.name}: description ${t.description.length} > ${DESCRIPTION_CAP}`);
}
const pinnedTotal = tools.filter((t) => t._meta).reduce((n, t) => n + size(t), 0);
const allTotal = tools.reduce((n, t) => n + size(t), 0);
const both = SHAPE_INSTRUCTIONS(true).length;
const only = SHAPE_INSTRUCTIONS(false).length;
console.log(`\npinned, every turn: ${pinnedTotal} of ${PINNED_BUDGET}`);
console.log(`all twelve: ${allTotal}`);
console.log(`instructions: ${both} with the old tools listed, ${only} without (cap ${INSTRUCTIONS_CAP})`);
if (pinnedTotal > PINNED_BUDGET) over.push(`pinned ${pinnedTotal} > ${PINNED_BUDGET}`);
if (Math.max(both, only) > INSTRUCTIONS_CAP) over.push(`instructions ${Math.max(both, only)} > ${INSTRUCTIONS_CAP}`);
if (over.length) {
  console.error(`\nover budget:\n  ${over.join("\n  ")}`);
  process.exit(1);
}
console.log("\nwithin budget");
