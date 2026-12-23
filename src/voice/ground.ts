import { dMon } from "../shared/text";

/**
 * Voice: ritual_ground. The second call on wake.
 */

// --- ritual_ground ---

// worded: Simon, 5 Oct 2026
export const GROUND_HELD_LINE = (n: number, days: number, max: number): string =>
  `(+ ${n} more held, opened ${days}+ days ago or past ${max} → search {view: "threads"})`;

// worded: Simon, 11 Oct 2026
export const GROUND_GROUP_HEADING = (type: string, n: number): string => `**${type}** (${n})`;

// worded: Simon, 11 Oct 2026
export const GROUND_GROUP_MORE = (k: number): string => `  (+ ${k} more → search {view: "threads"})`;

// worded: Simon, 20 Oct 2026
export const GROUND_UNFILED_HEADING = (n: number): string => `**Unfiled** (${n})`;

// worded: Simon, 20 Oct 2026
export const GROUND_RESOLVED_WEEK = (k: number): string => `  resolved this week: ${k}`;

// worded: Simon, 20 Oct 2026
export const GROUND_RESURFACE_MARK = "↺ due";

// --- ritual_ground ---

export const RITUAL_GROUND_DESCRIPTION = "Second call on wake — active threads, recent work, recent journals. What you're carrying.";

// worded: Simon, 23 Dec 2026
export const GROUND_WAITING = (who: string, until: string): string =>
  `  waiting on ${who}${until ? `, until ${dMon(until)}` : ""}\n`;

// worded: Simon, 23 Dec 2026
export const GROUND_HEADING = "=== GROUNDING ===\n\n";

// worded: Simon, 23 Dec 2026
export const GROUND_HOLDING_HEADING = "**What you're holding:**\n";

// worded: Simon, 23 Dec 2026
export const GROUND_NO_THREADS = "No active threads.\n";

// worded: Simon, 23 Dec 2026
export const GROUND_COMPLETED_HEADING = "\n**Recently completed:**\n";

// worded: Simon, 23 Dec 2026
export const GROUND_HAPPENING_HEADING = "\n**What's been happening:**\n";

// worded: Simon, 23 Dec 2026
export const GROUND_MORE_HAPPENINGS = (more: number): string =>
  `(${more} more happenings in the last 48h → search {view: "happenings"})\n`;

// worded: Simon, 23 Dec 2026
export const GROUND_WATCH_FOR = (names: string): string =>
  `\n**Watch for:** ${names}\n`;

// worded: Simon, 23 Dec 2026
export const GROUND_TEXTURE_HEADING = "\n**Texture:** ";

// worded: Simon, 23 Dec 2026
export const GROUND_MILESTONES_HEADING = "\n**Milestones:** ";

// worded: Simon, 23 Dec 2026
export const GROUND_PINNED = (name: string, pinned: string, level: string): string =>
  `${name} pinned at ${pinned} (${level})`;

// worded: Simon, 23 Dec 2026
export const GROUND_WANT_OPEN = (hours: number, charge: number, preview: string): string =>
  `quiet want open ${hours >= 48 ? `${Math.floor(hours / 24)} days` : `${hours}h`}, still charged (${charge}): "${preview}"`;

// worded: Simon, 23 Dec 2026
export const GROUND_BODY_INTERRUPT = (interrupts: string): string =>
  `\n**Body interrupt:** ${interrupts}\n`;

// The one line a landing ends on: land is orient and ground in one reply, and each used to end on a line of its own
// ("Land here first.", then "Ground here."). Simon, 23 Dec 2026: drop both, end on one, he will word it.
// worded: DRAFT (Claude), awaiting Simon
export const LAND_CLOSE = "\n**You have landed.**\n";
