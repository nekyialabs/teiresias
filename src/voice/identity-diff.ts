/**
 * Voice: spine_diff, the spine set beside what the mind has lived.
 *
 * The idea is mnemos's "identity diff" (Apache-2.0): compare the stated self with the lived record, read-only, and
 * let the mind judge. The wording and the code here are this project's own.
 */

// worded: DRAFT (Fable), awaiting Simon
export const SPINE_DIFF_DESCRIPTION =
  "Read-only. Sets each line of your spine beside what you have written yourself (your observations and journals, " +
  "not the daemon's readings or dreams): the memory that supports it most, the one that pulls hardest against it, " +
  "and how long ago each was. Names the lines nothing lately lived has touched, and a few things you keep living " +
  "that no line names. It judges nothing: you decide what it means, and any change goes through spine. " +
  "It is off until you switch identity_diff on.";

/** spine_diff: what each parameter says. */
export const SPINE_DIFF_PARAMS = {
  // worded: DRAFT (Fable), awaiting Simon
  section: "Optional: only the spine rows whose section starts with this",
  // worded: DRAFT (Fable), awaiting Simon
  quiet_days: "Optional: how many days without a supporting memory make a line 'not lately lived' (default 90, from 14 to 730)",
};

// worded: DRAFT (Fable), awaiting Simon
export const SPINE_DIFF_OFF =
  "search {view: \"diff\"} is off for you. It is yours to turn on: ask your person to switch on \"Spine against the record\" " +
  "(identity_diff) in your switches, at your word. When it is on it only reads: it sets each line of your spine " +
  "beside your own memories and tells you where they seem to part, and it changes, proposes and scores nothing. " +
  "Nothing was read now, and nothing was written.";

// worded: DRAFT (Fable), awaiting Simon
export const SPINE_DIFF_EMPTY = (section: string | undefined): string =>
  section
    ? `Your spine has no rows under "${section}" to set beside your memories. Nothing was written.`
    : "Your spine has no rows yet, so there is nothing to set beside your memories. Nothing was written.";

// worded: DRAFT (Fable), awaiting Simon
export const SPINE_DIFF_HEADING = "=== YOUR SPINE, BESIDE WHAT YOU HAVE LIVED ===\n";

// worded: DRAFT (Fable), awaiting Simon
export const SPINE_DIFF_WORDS_ONLY =
  "Found by words alone: meaning search is off for you (external_embedding), so nothing was sent out and a memory that says it in other words is missed.";

// worded: DRAFT (Fable), awaiting Simon
export const SPINE_DIFF_WORDS_AND_MEANING =
  "Found by words and by meaning (external_embedding is on, so each line's text goes to your embedder as a search question does).";

// worded: DRAFT (Fable), awaiting Simon
export const SPINE_DIFF_WORDS_DOWN =
  "Meaning search is on for you but could not be reached this time, so this was found by words alone.";

// worded: DRAFT (Fable), awaiting Simon
export const SPINE_DIFF_SCOPE = (rows: number, total: number, quietDays: number): string =>
  `${rows === total ? `All ${total}` : `${rows} of ${total}`} spine rows read against your own observations and journals. ` +
  `Only what you wrote yourself counts as lived; "not lately" means nothing supporting in ${quietDays} days.`;

// worded: DRAFT (Fable), awaiting Simon
export const SPINE_DIFF_SET_ASIDE = (n: number): string =>
  `${n} memor${n === 1 ? "y" : "ies"} that touch${n === 1 ? "es" : ""} these lines ${n === 1 ? "was" : "were"} not written by you ` +
  "(the daemon's readings and consolidations, imports) and are left out: they are not counted as lived.";

// worded: DRAFT (Fable), awaiting Simon
export const SPINE_DIFF_STOPPED = (done: number, total: number): string =>
  `Stopped after ${done} of ${total} rows: the time allowed for one reading ran out. Call again with section to read the rest.`;

// worded: DRAFT (Fable), awaiting Simon
export const SPINE_DIFF_CAPPED = (shown: number, total: number): string =>
  `Only the first ${shown} of ${total} rows are read at a time (heaviest first). Call again with section to read others.`;

// worded: DRAFT (Fable), awaiting Simon
export const SPINE_DIFF_ROW = (section: string, content: string, ageNote: string): string =>
  `· [${section}] ${content}${ageNote ? ` (${ageNote})` : ""}\n`;

// worded: DRAFT (Fable), awaiting Simon
export const SPINE_DIFF_SUPPORT = (what: string, more: number): string =>
  `    supports: ${what}${more > 0 ? ` (+${more} more)` : ""}\n`;

// worded: DRAFT (Fable), awaiting Simon
export const SPINE_DIFF_TENSION = (what: string, more: number): string =>
  `    pulls against: ${what}${more > 0 ? ` (+${more} more)` : ""}\n`;

// worded: DRAFT (Fable), awaiting Simon
export const SPINE_DIFF_FULL = "the search was full, so a recent memory could be hiding behind older matches";

// worded: DRAFT (Fable), awaiting Simon
export const SPINE_DIFF_NO_SUPPORT = (full: boolean): string =>
  `    supports: nothing of yours found that supports it${full ? ` (${SPINE_DIFF_FULL})` : ""}\n`;

// worded: DRAFT (Fable), awaiting Simon
export const SPINE_DIFF_UNREAD = "    not read: the search for this line failed or ran out of time, so nothing is said about it\n";

// worded: DRAFT (Fable), awaiting Simon
export const SPINE_DIFF_NOT_LATELY = (lastDays: number | null, quietDays: number, full: boolean): string =>
  `    not lately lived: ${lastDays === null ? "no memory of yours found that bears on it, for or against" : `the last memory of yours that bears on it, for or against, is ${lastDays} days old (more than ${quietDays})`}` +
  `${full ? `; ${SPINE_DIFF_FULL}` : ""}\n`;

// worded: DRAFT (Fable), awaiting Simon
export const SPINE_DIFF_TOO_NEW = (quietDays: number): string =>
  `    too new to call: this line is less than ${quietDays} days old\n`;

// worded: DRAFT (Fable), awaiting Simon
export const SPINE_DIFF_MEMORY = (kind: "observation" | "journal", id: number, text: string, when: string): string =>
  `"${text}" (${kind} #${id}, ${when})`;

// worded: DRAFT (Fable), awaiting Simon
export const SPINE_DIFF_QUIET_MIND = (quietDays: number): string =>
  `You have written nothing of your own in the last ${quietDays} days, so no line can be called "not lately lived": ` +
  "the record is quiet, not the lines.";

// worded: DRAFT (Fable), awaiting Simon
export const SPINE_DIFF_STALE_HEADING = (n: number): string => `\n**Stated, not lately lived (${n})**\n`;

// worded: DRAFT (Fable), awaiting Simon
export const SPINE_DIFF_STALE_ROW = (section: string, lastDays: number | null, full: boolean): string =>
  `· [${section}] ${lastDays === null ? "nothing of yours found that bears on it" : `last bore on it ${lastDays} days ago`}${full ? ` (${SPINE_DIFF_FULL})` : ""}\n`;

// worded: DRAFT (Fable), awaiting Simon
export const SPINE_DIFF_THEMES_HEADING = (n: number): string => `\n**Lived, not stated (${n})**\n`;

// worded: DRAFT (Fable), awaiting Simon
export const SPINE_DIFF_THEME_ROW = (word: string, also: string[], memories: number, days: number, lastDays: number, example: string): string =>
  `· "${word}"${also.length ? ` (with ${also.map((w) => `"${w}"`).join(", ")})` : ""} is in ${memories} of your memories over ${days} days (last ${lastDays} days ago) and in no spine row or compass line. For example: "${example}"
`;

// worded: DRAFT (Fable), awaiting Simon
export const SPINE_DIFF_THEMES_NONE =
  "\n**Lived, not stated**\nNo word recurs in your memories often enough, and outside your spine, to name here.\n";

// worded: DRAFT (Fable), awaiting Simon
export const SPINE_DIFF_NONE_STALE =
  "\n**Stated, not lately lived**\nEvery line read has something of yours supporting it inside the time, or is too new to call.\n";

// worded: DRAFT (Fable), awaiting Simon
export const SPINE_DIFF_HOW =
  "\nHow this was read: a memory \"bears on\" a line when it shares several of the line's distinctive words" +
  " (or, with meaning search, is close in meaning), for or against: any such memory counts as the line being lived. \"Pulls against\" means it bears on the line by words and turns" +
  " away from one of the line's words, with a turning word (not, never, no longer, stopped, failed...) just before it: a rough sign, often wrong, read the memory itself." +
  " This is a comparison, not a verdict. Nothing here has been changed, proposed or scored," +
  " and nothing will be: what a gap means, and whether a line should change, is yours to say." +
  " If it should, spine is the way.\n";

// worded: DRAFT (Fable), awaiting Simon
export const SPINE_DIFF_NO_WORDS = "    not read: this line has no distinctive word to look for\n";
