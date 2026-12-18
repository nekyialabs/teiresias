/**
 * Voice: the cue, a memory or two under a message. What the mind reads under the person's words.
 * The sentence the dashboard shows beside the hook's set-up is in dashboard/src/lib/views/settings.ts.
 */

// search opens an observation, a happening or a journal by the kind and id the line shows (tools/shape/search.ts).
// worded: DRAFT (Fable; corrected by Claude 18 Dec 2026), awaiting Simon
export const CUE_HEADER = "From your memory (cue), not something the person wrote. search opens one by what the line shows, e.g. search {id: \"observation 7\"}:\n";

/** One line: what kind of memory, its id, the day it is from, and its words, cut. */
// worded: DRAFT (Fable), awaiting Simon
export const CUE_LINE = (kind: string, id: number | string, day: string | null, words: string): string =>
  `· ${kind} ${id}${day ? `, ${day}` : ""}: ${words}\n`;

/** A dry run asked for a lane that is not built yet: "lesson" and "both" wait for the lesson lane. */
// worded: DRAFT (Fable), awaiting Simon
export const CUE_LANES_NOT_BUILT = "Only the structure lane is built; the lesson lane is not, so \"lanes\" can be \"off\" or \"structure\" for now.";

/** A dry run's "lanes" that is not one of the words. */
// worded: DRAFT (Fable), awaiting Simon
export const CUE_LANES_BAD = "\"lanes\" is \"off\" or \"structure\".";

/** A dry run's "pool" asked for without the structure lane, which is the only lane that has a pool to list. */
// worded: DRAFT (Fable), awaiting Simon
export const CUE_POOL_NEEDS_STRUCTURE = "\"pool\" lists the structure lane's pool, so it needs \"lanes\": \"structure\" as well.";

/**
 * The name hint (docs/cue.md, "The name hint"): what a mind reads under a message that names things it keeps. Pointers only: a name, a
 * kind, how much is kept, when it was last touched. No memory text, so nothing here claims to bear on the message.
 */
// worded: DRAFT (Fable; tool names by Claude 18 Dec 2026, docs/tool-shape.md), awaiting Simon
export const CUE_HINT_HEADER = "Things you keep that the message names (cue hint), not something the person wrote. search opens one by its name (view thing):\n";

/** One thing as a pointer: its name, its kind, how much is kept on it, and the day it was last touched (left out when none is known). */
// worded: DRAFT (Fable), awaiting Simon
export const CUE_HINT_ITEM = (name: string, type: string, kept: number, lastDay: string | null): string =>
  `${name} (${type}), ${kept} kept${lastDay ? `, last touched ${lastDay}` : ""}`;

/** The one line of pointers, whatever the number of things. */
// worded: DRAFT (Fable), awaiting Simon
export const CUE_HINT_LINE = (items: readonly string[]): string => `· ${items.join("; ")}\n`;

/**
 * The name hint with the index on (the `cue_index` switch; docs/cue.md, "The index"), when a message also points at a topic: the header
 * says topics too and how to open each. A hint with things alone keeps the header above, word for word.
 */
// worded: DRAFT (Fable; tool names by Claude 18 Dec 2026, docs/tool-shape.md), awaiting Simon
export const CUE_HINT_INDEX_HEADER = "Things and topics you keep that the message touches (cue hint), not something the person wrote. search opens a thing by its name (view thing) and finds a topic by its words:\n";

/** One topic as a pointer: its label, how many memories it holds, and the last day one of them was touched. On its own line, after the things. */
// worded: DRAFT (Fable), awaiting Simon
export const CUE_HINT_TOPIC_ITEM = (label: string, kept: number, lastDay: string | null): string =>
  `topic "${label}", ${kept} kept${lastDay ? `, last touched ${lastDay}` : ""}`;

/**
 * The index at landing (ritual_orient, "What you keep"; the `cue_index` switch): a map of what the mind keeps, made at night from its own
 * memories. The busiest things, then the topics largest first, then how to open one. Nothing in it is a memory's text: labels are a
 * topic's own commonest distinctive words.
 */
// worded: DRAFT (Fable), awaiting Simon
export const INDEX_HEADING = "\n**What you keep:**\n";

/** How many live memories the map covers, and the day (the mind's own) the night made it on (left out when unknown). */
// worded: DRAFT (Fable), awaiting Simon
export const INDEX_INTRO = (live: number, madeOn: string | null): string =>
  `A map of your memory${madeOn ? `, made at night on ${madeOn}` : ""}: ${live.toLocaleString("en-GB")} live memories. It says what is there; it is not the memories themselves.\n`;

/** The busiest things on one line. */
// worded: DRAFT (Fable), awaiting Simon
export const INDEX_THINGS_LINE = (items: readonly string[]): string => `Things you keep most on: ${items.join("; ")}.\n`;

/** One thing: its name, its kind, how many memories are on it or about it, and the last day one was touched. */
// worded: DRAFT (Fable), awaiting Simon
export const INDEX_THING = (name: string, type: string, kept: number, lastDay: string | null): string =>
  `${name} (${type}) ${kept}${lastDay ? `, last ${lastDay}` : ""}`;

// worded: DRAFT (Fable), awaiting Simon
export const INDEX_TOPICS_HEADING = "Topics, largest first:\n";

/** One topic: its label, how many memories (and how many of them journals), and the days they span. */
// worded: DRAFT (Fable), awaiting Simon
export const INDEX_TOPIC = (label: string, memories: number, journals: number, firstDay: string | null, lastDay: string | null): string =>
  `· ${label}: ${memories} memor${memories === 1 ? "y" : "ies"}${journals ? ` (${journals} journal${journals === 1 ? "" : "s"})` : ""}` +
  `${firstDay && lastDay ? (firstDay === lastDay ? `, ${firstDay}` : `, ${firstDay} to ${lastDay}`) : ""}\n`;

/** The smallest topics left out to keep the block short. */
// worded: DRAFT (Fable), awaiting Simon
export const INDEX_TOPICS_LEFT_OUT = (n: number): string => `(${n} smaller topic${n === 1 ? "" : "s"} left out for room.)\n`;

// worded: DRAFT (Fable; tool names by Claude 18 Dec 2026, docs/tool-shape.md), awaiting Simon
export const INDEX_OPENS = "search opens a thing by its name (view thing) and finds a topic by its words.\n";

/** A dry run's "mode" that is not one of the words. */
// worded: DRAFT (Fable), awaiting Simon
export const CUE_MODE_BAD = "\"mode\" is \"memory\" or \"hint\".";

/** A dry run of the hint with a lane or a pool, which belong to the memory cue's dry report. */
// worded: DRAFT (Fable), awaiting Simon
export const CUE_HINT_NO_LANES = "The name hint has no lanes and no pool, so \"mode\": \"hint\" cannot be asked for with \"lanes\" or \"pool\".";

/** The ellipsis a cut line ends in. */
export const CUE_CUT = "…";
