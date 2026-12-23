/**
 * Voice: bond_enter. How the mind says what it feels toward someone.
 */

// --- bond_enter ---

// worded: Simon, 26 Oct 2026
export const BOND_ENTER_DESCRIPTION = "Enter a bond. Returns the room — warmth, feeling, recent moments, open threads, related people. One motion. The full felt presence of someone. Includes a felt-charge/somatic line (\"Sits: ...\", Gate F) drawn from entities.affect_valence/affect_arousal once at least 2 memories with a readable feeling exist.";

/** bond_enter: what each parameter says. */
export const BOND_ENTER_PARAMS = {
  name: "Person's name (exact match preferred, ILIKE prefix fallback)",
  depth: "glance = warmth + current feeling. sit (default) = full default. soak = extended history, all related.",
};

// worded: Simon, 23 Dec 2026
export const BOND_NEEDS_NAME = "search {view: \"person\"} needs a name.";

// worded: Simon, 23 Dec 2026
export const BOND_BAD_DEPTH = (depth: string): string =>
  `search {view: "person"} depth must be one of: glance, sit, soak, not '${depth}'.`;

// worded: Simon, 23 Dec 2026
export const BOND_NOT_MATCHED = (name: string, v: string): string =>
  `No one called '${name}' has a bond with you yet. (Check the spelling, or look at names with search {view: "thing"}.)` +
      (v);

// worded: Simon, 23 Dec 2026
export const BOND_HEADING = (name: string): string =>
  `=== BOND: ${name} ===\n\n`;

// worded: Simon, 23 Dec 2026
export const BOND_GLANCE_TAIL = `\n(a glance; depth 'sit' shows more)`;

// worded: Simon, 23 Dec 2026
export const BOND_RECENT_SHIFTS = "Recent shifts:\n";

// worded: Simon, 23 Dec 2026
export const BOND_CONSOLIDATIONS = `**Consolidations:**\n`;

// --- weather_log ---

// worded: Simon, 23 Dec 2026
export const FEEL_NEEDS_PERSON = "remember {as: \"feeling\"} needs person. Nothing was written.";

// worded: Simon, 23 Dec 2026
export const FEEL_CLEARED = (n: number, who: string): string =>
  `Cleared ${n} feeling${n === 1 ? "" : "s"} toward ${who}`;

// worded: Simon, 23 Dec 2026
export const FEEL_DELETED = (clearId: number, who: string): string =>
  `Deleted feeling #${clearId} toward ${who}`;

// worded: Simon, 23 Dec 2026
export const FEEL_NO_ENTRY = (clearId: number, who: string): string =>
  `There is no feeling #${clearId} toward ${who}. Nothing was deleted.`;

// worded: Simon, 23 Dec 2026
export const FEEL_NOTHING_RETRACTED = "Nothing retracted.";

// worded: Simon, 23 Dec 2026
export const FEEL_NOTHING_CHANGED = "Nothing changed.";

// worded: Simon, 23 Dec 2026
export const FEEL_NO_CURRENT = (who: string, unchanged: string): string =>
  `No current feeling toward ${who} to retract. ${unchanged}`;

// worded: Simon, 23 Dec 2026
export const FEEL_NONE_RECORDED = (read: string): string =>
  `No feeling kept toward ${read}`;

// worded: Simon, 23 Dec 2026
export const FEEL_HEADING = (read: string): string =>
  `## Feelings toward ${read}\n\n`;

// worded: Simon, 23 Dec 2026
export const FEEL_RECORDED = (feeling: string, validIntensity: string, who: string): string =>
  `Kept: feeling ${feeling} (${validIntensity}) toward ${who}`;

// --- bond_enter ---

// worded: Simon, 23 Dec 2026
export const BOND_WARMTH_GLANCE = (warmthState: string, lastSeenStr: string): string =>
  `Warmth: ${warmthState}${lastSeenStr !== "never" ? ` (last seen ${lastSeenStr})` : ""}\n`;

// worded: Simon, 23 Dec 2026
export const BOND_FEELING_STREAM_GLANCE = (feeling: string, ownership: string): string =>
  `Feeling toward: ${feeling}${ownership}\n`;

// worded: Simon, 23 Dec 2026
export const BOND_FEELING_CURRENT_GLANCE = (feeling: unknown, intensity: unknown): string =>
  `Feeling toward: ${feeling} (${intensity})\n`;

// worded: Simon, 23 Dec 2026
export const BOND_TOGETHER = (total: number, latest: string): string =>
  `Together: ${total} ${total === 1 ? "happening" : "happenings"}, latest ${latest}\n`;

// worded: Simon, 23 Dec 2026
export const BOND_LAST_SEEN = (lastSeenStr: string): string =>
  `, last seen ${lastSeenStr}`;

// worded: Simon, 23 Dec 2026
export const BOND_FEELING_STREAM = (feeling: string, ownership: string): string =>
  `**Feeling toward:** ${feeling}${ownership}\n`;

// worded: Simon, 23 Dec 2026
export const BOND_TOLD_BY = (teller: string | null): string =>
  ` (told by ${teller ?? "someone not recorded"})`;

// worded: Simon, 23 Dec 2026
export const BOND_FEELING_CURRENT = (feeling: unknown, intensity: unknown): string =>
  `**Feeling toward:** ${feeling} (${intensity})\n`;

// worded: Simon, 23 Dec 2026
export const BOND_HAPPENINGS_HEADING = (count: string | number): string =>
  `**Happenings together (${count}):**\n`;

// worded: Simon, 23 Dec 2026
export const BOND_RECENT = (n: number): string =>
  `**Recent (${n} ${n === 1 ? "observation" : "observations"}):**\n`;

// worded: Simon, 23 Dec 2026
export const BOND_MORE_OBS = (more: number): string =>
  `· ...(${more} more lately)\n`;

// worded: Simon, 23 Dec 2026
export const BOND_CARRYING = (n: number): string =>
  `**Carrying (${n} open ${n === 1 ? "thread" : "threads"}):**\n`;

// worded: Simon, 23 Dec 2026
export const BOND_LAST_RESOLVED = (words: string): string =>
  `**Last resolved:** ${words}`;

// worded: Simon, 23 Dec 2026
export const BOND_RELATED = (list: string): string =>
  `**Related to:** ${list}`;

// worded: Simon, 26 Oct 2026
export const BOND_SOMATIC_DETAIL = (somatic: string, sign: string, valence: unknown, arousal: unknown, n: unknown): string =>
  `${somatic} (valence ${sign}${valence}, arousal ${arousal}, from ${n} memories)`;
