/**
 * Why a mind has no weather word, said the way mind_health and the landing say it (issues #16 and #19). The last tick
 * could not read the mood (`unavailable`), or its reading had too few feelings to name one (`too_few`). Neither is "no
 * reading yet", which is left for a mind the daemon has not read at all. An older server sends neither flag, and the
 * words are what they were. Pure: tests/mood-unavailable-said.test.ts holds it.
 */

/** What the words are read from: the weather of a screen, from any of its views. */
export interface NoWordState {
  word: string | null;
  unavailable?: boolean;
  too_few?: boolean;
}

// worded: DRAFT (Fable), awaiting Simon (issue #19)
/** The few words in the word's own place when there is none: "not read", "none named" or "no reading yet". */
export function noWordShort(w: NoWordState): string {
  if (w.unavailable) return "not read";
  if (w.too_few) return "none named";
  return "no reading yet";
}

// worded: DRAFT (Fable), awaiting Simon (issue #19)
/** Why there is no word, lower case, for a line or a foot; null when there is a word or nothing more to say. */
export function noWordWhy(w: NoWordState): string | null {
  if (w.word) return null;
  if (w.unavailable) return "the last tick could not read it";
  if (w.too_few) return "too few feelings in the last two days to name one";
  return null;
}

// worded: DRAFT (Fable), awaiting Simon (issue #19)
/**
 * The Now page's first sentence when the last tick could not read the mood: "The last tick could not read Wren's
 * weather." Null otherwise (the page says "Wren has no weather yet", true both before any reading and when a reading
 * named none).
 */
export function noWordHeadline(w: NoWordState, you: boolean, name: string): string | null {
  if (w.word || !w.unavailable) return null;
  return you ? "The last tick could not read your weather." : `The last tick could not read ${name}'s weather.`;
}

// worded: DRAFT (Fable), awaiting Simon (issue #19)
/**
 * The sentence under the Now page's bars, in the mind's own person or the house's: null when there is a word, or when
 * the daemon has simply not read the mood yet (the page says that in its own words).
 */
export function noWordSentence(w: NoWordState, you: boolean): string | null {
  if (w.word) return null;
  if (w.unavailable) return "No older reading is shown in its place; the next tick will read it again.";
  if (w.too_few) return you ? "Too few of your feelings in the last two days to name a mood." : "Too few feelings in the last two days to name a mood.";
  return null;
}

// worded: DRAFT (Fable), awaiting Simon (issue #19)
/** The line on a mind's own Self, without its full stop: what the house reads of their weather, or why it has no word. */
export function selfWeatherLead(w: NoWordState): string {
  if (w.word) return `The house reads your weather as ${w.word}`;
  if (w.unavailable) return "The last tick could not read your weather";
  if (w.too_few) return "The house has too few of your feelings from the last two days to name your weather";
  return "The house has no reading of your weather yet";
}
