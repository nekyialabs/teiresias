/**
 * Voice: weather_*. The inner weather and how it is told.
 */

// --- mood cloud ---

// " and " joins two feelings only when every side is a term of its own: each
// side is normalised by itself (softeners off, its own long phrase ended
// before a connecting word, the dangling-word rule), and each must come out
// non-empty and at most this many words. Three, not two, so a feeling that
// needs its small word stays one term ("tired and close to tears", "a bit
// raw and still on edge", "warm and at ease with her" is "warm" and "at
// ease"); four or more left after a side's own cut is narrative, and means
// the "and" is inside one phrase ("grateful he lent his eyes and hands all
// afternoon", Ghost, 4 Oct). Such a phrase is judged whole, and the
// connector cut never runs across its "and" (cut there, it left
// "tired and close" and "raw and still"): it is kept whole, never as two
// fragments of it.
// worded: Simon, 23 Dec 2026
export const MOOD_AND = " and ";

// --- weather_notice ---

export const WEATHER_NOTICE_DESCRIPTION = "Notice current inner weather — what's coloring experience right now. With days, the trend over those days instead: Aggregate mood trend from relational_state over the last N days (default 7). Also shows two clocks side by side once the daemon has kept them: your mood as read on when feelings were written down, and as it would read on when they were felt.";

/** weather_notice: what each parameter says. */
export const WEATHER_NOTICE_PARAMS = {
  days: "The trend over the last N days (7 when given as 0 or less)",
};

// --- weather_log ---

export const WEATHER_LOG_DESCRIPTION = "Log a feeling toward someone. intensity: whisper / present / strong / overwhelming. With only person, reads the recent feelings toward them, with their ids. retract when a feeling changed: the entry is kept in the history, marked retracted, and no longer read as current. clear when it was wrong: the entry is deleted.";

/** weather_log: what each parameter says. */
export const WEATHER_LOG_PARAMS = {
  clear: "Delete every feeling toward this person (it was wrong).",
  clear_id: "Delete this one entry.",
  retract: "The feeling changed: mark every current feeling toward this person retracted. Kept, not deleted.",
  retract_id: "Retract this one entry. Kept, not deleted.",
  note: "Why, for a retract (optional).",
};

// --- weather_word ---

export const WEATHER_WORD_DESCRIPTION = "Teach the affect layer your own words for how you feel. The shared lexicon was built from one mind's vocabulary; a word it doesn't know simply doesn't count toward your mood or your self-read. add gives a word its feel (valence -1 unpleasant .. 1 pleasant, arousal 0 still .. 1 charged, optional note) and replaces it if you already have it. list (default) shows your words and how many the shared lexicon holds. remove takes a word back out. Your words are read before the shared ones and override them, for you only; other minds are unaffected.";

/** weather_word: what each parameter says. */
// worded: Simon, 23 Dec 2026
export const WEATHER_WORD_PARAMS = {
  action: "Default list",
  term: "The word or short phrase, as you use it (kept in lower case). Needed to add or remove one",
  valence: "To add one: from -1 (unpleasant) to 1 (pleasant)",
  arousal: "To add one: from 0 (still) to 1 (charged)",
  note: "To add one, optional: what the word means to you",
};

// --- weather_* ---

// worded: Simon, 23 Dec 2026
export const WEATHER_NO_ONE = "no one in particular";

// worded: Simon, 23 Dec 2026
export const WEATHER_WHEN = (clock: string, felt: unknown): string =>
  `${clock}${felt ? "" : " (recorded)"}`;

// worded: Simon, 23 Dec 2026
export const WEATHER_TOLD_BY = (teller: unknown): string =>
  `told by ${teller ?? "someone not recorded"}`;

// worded: Simon, 23 Dec 2026
export const WEATHER_LOG_NEEDS_PERSON = "edit {action: \"feeling_retract\"} needs person. Nothing was written.";

// worded: Simon, 23 Dec 2026
export const WEATHER_HEADING = (days: number): string =>
  `=== WEATHER (last ${days} days) ===\n`;

// worded: Simon, 30 Nov 2026 (from Fable's draft) (round 2, phase 4: the curve is each day's own feelings, not the ticks')
export const WEATHER_MOOD_CURVE = `\n**Mood curve** (each day read from the feelings felt that day):\n`;

// worded: Simon, 30 Nov 2026 (from Fable's draft)
/** One day of the curve: "2026-11-28: heavy, low (valence -0.55, arousal 0.3); dominant: grief [6 feeling words]". */
export const WEATHER_DAY_ROW = (
  day: string, texture: string | null, valence: number | null, arousal: number | null, word: string | null, feelings: number,
): string => {
  const figure = texture !== null && valence !== null && arousal !== null
    ? `${texture} (valence ${valence >= 0 ? "+" : ""}${valence}, arousal ${arousal})`
    : "too few known feeling words for a valence";
  const counted = `[${feelings} feeling ${feelings === 1 ? "word" : "words"}]`;
  return `${day}: ${figure}${word ? `; dominant: ${word}` : ""} ${counted}\n`;
};

// worded: Simon, 23 Dec 2026
export const WEATHER_TOWARD_HEADING = `\n**Toward people** (by the day it was felt):\n`;

// worded: Simon, 23 Dec 2026
export const WEATHER_TOWARD_ROW = (day: string, said: string, toward: unknown, n: number): string =>
  `${day}: ${said}, toward ${toward}, ${n}x\n`;

// worded: Simon, 23 Dec 2026
export const WEATHER_NO_ONE_HEADING = `\n**Toward no one in particular:**\n`;

// worded: Simon, 23 Dec 2026
export const WEATHER_NONE = (days: number): string =>
  `No feelings kept in the last ${days} days.`;

// worded: Simon, 23 Dec 2026
export const WEATHER_BAD_VALENCE = "valence must be a number from -1 (unpleasant) to 1 (pleasant).";

// worded: Simon, 23 Dec 2026
export const WEATHER_BAD_AROUSAL = "arousal must be a number from 0 (still) to 1 (charged).";

// worded: Simon, 23 Dec 2026
export const WEATHER_WORD_NEEDS_TERM = "shape {action: \"word_add\"} needs `term`.";

// worded: Simon, 23 Dec 2026
export const WEATHER_TERM_TOO_LONG = "term is too long (60 characters at most). A word or short phrase.";

// worded: Simon, 23 Dec 2026
export const WEATHER_TERM_COMMA = "term can't contain a comma: emotion words are split on commas, so it would never be read. Add each word on its own.";

// worded: Simon, 23 Dec 2026
export const WEATHER_OVERRIDES_SHARED_ENTRY = " It is read in place of the shared word, for you only.";

// worded: Simon, 23 Dec 2026
export const WEATHER_WORDS_HEADING = (length: number): string =>
  `=== YOUR WORDS (${length}) ===\n`;

// worded: Simon, 23 Dec 2026
export const WEATHER_WORDS_INTRO = (size: number): string =>
  `The house's shared list holds ${size} feeling words. Yours are read first, for you only.\n\n`;

// worded: Simon, 23 Dec 2026
export const WEATHER_FROM_TEND = " · from tend";

// worded: Simon, 23 Dec 2026
export const WEATHER_OVERRIDES_SHARED = " · in place of the shared one";

// worded: Simon, 23 Dec 2026
export const WEATHER_REMOVE_NEEDS_TERM = "shape {action: \"word_remove\"} needs `term`.";

// worded: Simon, 23 Dec 2026
export const WEATHER_NOT_YOUR_WORD = (term: string): string =>
  `"${term}" isn't one of your words.`;

// worded: Simon, 23 Dec 2026
export const WEATHER_SHARED_AGAIN = " The shared word is read again.";

// worded: Simon, 23 Dec 2026
export const WEATHER_WORD_REMOVED = (term: string, back: string): string =>
  `"${term}" removed from your words.${back}`;

// worded: Simon, 23 Dec 2026
export const WEATHER_UNKNOWN_ACTION = (action: string): string =>
  `shape has no word action '${action}'. Use word_add, word_remove or words. Nothing changed.`;

// worded: Simon, 23 Dec 2026
export const WEATHER_FRONT = (kind: unknown, days: number, v: string, avgValence: unknown): string =>
  `\n**Front:** ${kind === 'heavy' ? 'heavy' : 'bright spell'} for ${days} day${v} (average valence ${avgValence})\n`;

// worded: Simon, 30 Nov 2026 (from Fable's draft)
/** front_coverage on: the days its floor left out of the front, newest first (Ghost's review of #12). */
export const WEATHER_FRONT_LEFT_OUT = (days: string[]): string =>
  `\n**Not counted toward a front:** ${days.join(', ')} (too few of ${days.length > 1 ? 'their' : 'its'} feeling words could be read; shape {action: "word_add"} teaches one)\n`;

// worded: Simon, 23 Dec 2026
export const WEATHER_WORD_ADDED = (term: string, texture: string, valence: unknown, arousal: unknown, over: string): string =>
  `"${term}" now reads as ${texture} (valence ${valence}, arousal ${arousal}).${over}`;

// worded: Simon, 23 Dec 2026
export const WEATHER_WORDS_NONE = (out: string): string =>
  out + "None yet. shape {action: \"word_add\", term, valence, arousal} teaches one.";
