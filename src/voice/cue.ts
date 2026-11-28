/**
 * Voice: the cue, a memory or two under a message. What the mind reads under the person's words.
 * The sentence the dashboard shows beside the hook's set-up is in dashboard/src/lib/views/settings.ts.
 */

// worded: DRAFT (Fable), awaiting Simon
export const CUE_HEADER = "From your memory (cue), not something the person wrote. mind_search or episode_recall opens one by its id:\n";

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
// worded: DRAFT (Fable), awaiting Simon
export const CUE_HINT_HEADER = "Things you keep that the message names (cue hint), not something the person wrote. graph_look or mind_search opens one:\n";

/** One thing as a pointer: its name, its kind, how much is kept on it, and the day it was last touched (left out when none is known). */
// worded: DRAFT (Fable), awaiting Simon
export const CUE_HINT_ITEM = (name: string, type: string, kept: number, lastDay: string | null): string =>
  `${name} (${type}), ${kept} kept${lastDay ? `, last touched ${lastDay}` : ""}`;

/** The one line of pointers, whatever the number of things. */
// worded: DRAFT (Fable), awaiting Simon
export const CUE_HINT_LINE = (items: readonly string[]): string => `· ${items.join("; ")}\n`;

/** A dry run's "mode" that is not one of the words. */
// worded: DRAFT (Fable), awaiting Simon
export const CUE_MODE_BAD = "\"mode\" is \"memory\" or \"hint\".";

/** A dry run of the hint with a lane or a pool, which belong to the memory cue's dry report. */
// worded: DRAFT (Fable), awaiting Simon
export const CUE_HINT_NO_LANES = "The name hint has no lanes and no pool, so \"mode\": \"hint\" cannot be asked for with \"lanes\" or \"pool\".";

/** The ellipsis a cut line ends in. */
export const CUE_CUT = "…";
