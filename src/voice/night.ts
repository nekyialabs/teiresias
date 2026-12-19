import type { ByHandKind } from "../daemon/night-log";

/**
 * Voice: the night log and what the daemon says of its own night.
 */

// --- night log ---

// worded: Simon, 5 Oct 2026
export const LANDED_BEFORE_REFUSAL = (n: number): string => `${n} landed before the refusal`;

// ---------------------------------------------------------------------------
// The mind's line, in "Since you last landed". Each string is one constant,
// so Simon can reword it in one place.
// ---------------------------------------------------------------------------

// worded: Simon, 11 Oct 2026
export const NIGHT_LINE = (nights: number, parts: string): string =>
  nights > 1 ? `The ${nights} nights: ${parts}.` : `The night: ${parts}.`;

// worded: Simon, 11 Oct 2026
export const NIGHT_QUIET = (nights: number): string =>
  nights > 1 ? `The ${nights} nights: quiet.` : "The night: quiet.";

// worded: Simon, 11 Oct 2026
export const NIGHT_CONSOLIDATED = (n: number): string => `${n} ${n === 1 ? "group" : "groups"} of memories gathered into summaries`;

// worded: Simon, 11 Oct 2026
export const NIGHT_REFLECTIONS = (n: number): string => `${n} ${n === 1 ? "reflection" : "reflections"}`;

// worded: Simon, 11 Oct 2026
export const NIGHT_DREAMT = (n: number, id: number | null): string =>
  n === 1 ? `dreamt${id != null ? ` #${id}` : ""}` : `${n} dreams${id != null ? `, the latest #${id}` : ""}`;

// worded: Simon, 11 Oct 2026
export const NIGHT_RISEN = (n: number): string => `${n} risen from the deep`;

// worded: Simon, 11 Oct 2026
export const NIGHT_ARCHIVED = (n: number): string => `${n} went to the deep`;

// worded: Simon, 11 Oct 2026
export const NIGHT_HUSKS = (n: number): string => `${n} empty ${n === 1 ? "name" : "names"} set aside`;

// worded: Simon, 11 Oct 2026
export const NIGHT_PROPOSALS = (n: number): string => `${n} ${n === 1 ? "connection" : "connections"} proposed for tend`;

// worded: Simon, 11 Oct 2026
export const NIGHT_BACKFILL = (n: number): string => `${n} ${n === 1 ? "memory" : "memories"} made findable`;

// worded: Simon, 11 Oct 2026
export const NIGHT_PARITY_OK = "the records all in order";

// worded: Simon, 11 Oct 2026
export const NIGHT_PARITY_LOOK = (n: number): string => `${n} ${n === 1 ? "record" : "records"} to look at (health)`;

// worded: Simon, 11 Oct 2026
export const NIGHT_CITE_REFUSED = (pass: string, n: number, table: string): string =>
  n === 1
    ? `the cite guard refused ${pass} once (a ${table} row that cited nothing)`
    : `the cite guard refused ${pass} ${n} times (${table} rows that cited nothing)`;

// worded: Simon, 11 Oct 2026
export const DEEP_LINE = (n: number, named: string, nights = 1): string =>
  `${nights > 1 ? `Went to the deep in the ${nights} nights` : "Went to the deep last night"}: ${n}. ${named}. ` +
  "edit {action: \"bring_back\"} brings one back.";

// worded: Simon, 5 Oct 2026
export const DEEP_LINE_UNNAMED = (n: number, nights = 1): string =>
  `${nights > 1 ? `Went to the deep in the ${nights} nights` : "Went to the deep last night"}: ${n}.`;

// worded: Simon, 5 Oct 2026
export const DEEP_DAY_LINE = (n: number, named: string): string =>
  `Went to the deep by day, gathered into a gist: ${n}. ${named}. edit {action: "bring_back"} brings one back.`;

// Asked what it taught, before it fades (fade_question, 0006): two lines that tell the night's moves apart, only for a
// mind that had the question. A fade answered with a lesson reads differently from one nobody answered.

// worded: DRAFT (Fable), awaiting Simon
export const DEEP_FADE_TAUGHT_LINE = (n: number, named: Array<{ id: number; lessonId: number | null }>): string =>
  `${n === 1 ? "1 of them went" : `${n} of them went`} after you said what ${n === 1 ? "it" : "they"} taught: ` +
  `${named.map((m) => `#${m.id}${m.lessonId === null ? "" : ` (lesson #${m.lessonId})`}`).join(", ")}${n > named.length ? `, ${n - named.length} more` : ""}. ` +
  `The ${n === 1 ? "lesson stays" : "lessons stay"}.`;

// worded: DRAFT (Fable), awaiting Simon
export const DEEP_FADE_SILENT_LINE = (n: number, ids: number[]): string =>
  `${n === 1 ? "1 of them went" : `${n} of them went`} with no answer, after the days you were given: ` +
  `${ids.map((id) => `#${id}`).join(", ")}${n > ids.length ? `, ${n - ids.length} more` : ""}.`;

// worded: Simon, 5 Oct 2026
export const BY_HAND_LINE = (kind: ByHandKind, n: number): string => `moved by hand (${kind}): ${n}`;
