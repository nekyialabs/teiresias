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

export const BOND_NEEDS_NAME = "search {view: \"person\"} needs a name.";

export const BOND_BAD_DEPTH = (depth: string): string =>
  `search {view: "person"} depth must be one of: glance, sit, soak (got '${depth}').`;

export const BOND_NOT_MATCHED = (name: string, v: string): string =>
  `No bond matched '${name}'. (search {view: "person"} reads from the people table; check spelling or use search {view: "thing"} to inspect names.)` +
      (v);

export const BOND_HEADING = (name: string): string =>
  `=== BOND: ${name} ===\n\n`;

export const BOND_GLANCE_TAIL = `\n(glance depth — call with depth='sit' for the room)`;

export const BOND_RECENT_SHIFTS = "Recent shifts:\n";

export const BOND_CONSOLIDATIONS = `**Consolidations:**\n`;

// --- weather_log ---

export const FEEL_NEEDS_PERSON = "Error: 'person' parameter is required";

export const FEEL_CLEARED = (n: number, who: string): string =>
  `Cleared ${n} relational state entries for ${who}`;

export const FEEL_DELETED = (clearId: number, who: string): string =>
  `Deleted relational state entry #${clearId} for ${who}`;

export const FEEL_NO_ENTRY = (clearId: number, who: string): string =>
  `No relational state entry #${clearId} for ${who}. Nothing was deleted.`;

export const FEEL_NOTHING_RETRACTED = "Nothing retracted.";

export const FEEL_NOTHING_CHANGED = "Nothing changed.";

export const FEEL_NO_CURRENT = (who: string, unchanged: string): string =>
  `No current feeling toward ${who} to retract. ${unchanged}`;

export const FEEL_NONE_RECORDED = (read: string): string =>
  `No relational state recorded for ${read}`;

export const FEEL_HEADING = (read: string): string =>
  `## Relational State: ${read}\n\n`;

export const FEEL_RECORDED = (feeling: string, validIntensity: string, who: string): string =>
  `Relational state recorded: feeling ${feeling} (${validIntensity}) toward ${who}`;

// --- bond_enter ---

export const BOND_WARMTH_GLANCE = (warmthState: string, lastSeenStr: string): string =>
  `Warmth: ${warmthState}${lastSeenStr !== "never" ? ` (last seen ${lastSeenStr})` : ""}\n`;

export const BOND_FEELING_STREAM_GLANCE = (feeling: string, ownership: string): string =>
  `Feeling toward: ${feeling}${ownership}\n`;

export const BOND_FEELING_CURRENT_GLANCE = (feeling: unknown, intensity: unknown): string =>
  `Feeling toward: ${feeling} (${intensity})\n`;

export const BOND_TOGETHER = (total: number, latest: string): string =>
  `Together: ${total} ${total === 1 ? "happening" : "happenings"}, latest ${latest}\n`;

export const BOND_LAST_SEEN = (lastSeenStr: string): string =>
  ` — last seen ${lastSeenStr}`;

export const BOND_FEELING_STREAM = (feeling: string, ownership: string): string =>
  `**Feeling toward:** ${feeling}${ownership}\n`;

export const BOND_TOLD_BY = (teller: string | null): string =>
  ` (told by ${teller ?? "someone not recorded"})`;

export const BOND_FEELING_CURRENT = (feeling: unknown, intensity: unknown): string =>
  `**Feeling toward:** ${feeling} (${intensity})\n`;

export const BOND_HAPPENINGS_HEADING = (count: string | number): string =>
  `**Happenings together (${count}):**\n`;

export const BOND_RECENT = (n: number): string =>
  `**Recent (${n} ${n === 1 ? "observation" : "observations"}):**\n`;

export const BOND_MORE_OBS = (more: number): string =>
  `· ...(${more} more in last window)\n`;

export const BOND_CARRYING = (n: number): string =>
  `**Carrying (${n} open ${n === 1 ? "thread" : "threads"}):**\n`;

export const BOND_LAST_RESOLVED = (words: string): string =>
  `**Last resolved:** ${words}`;

export const BOND_RELATED = (list: string): string =>
  `**Related to:** ${list}`;

// worded: Simon, 26 Oct 2026
export const BOND_SOMATIC_DETAIL = (somatic: string, sign: string, valence: unknown, arousal: unknown, n: unknown): string =>
  `${somatic} (valence ${sign}${valence}, arousal ${arousal}, from ${n} memories)`;
