/**
 * Negation in feeling words (bug 26, 25 Oct 2026). One rule, used wherever a
 * feeling phrase is turned into votes.
 *
 * The affect lexicon can only say what a word IS. "not afraid" read as
 * afraid, "not safe" as safe: the mood, the startle check, Rising's painful
 * gate and the search mood term all took the word and missed the "not".
 * The self-read had its own rule (it dropped any negated phrase); this is
 * that rule, moved here so there is only one.
 *
 * The rule: a feeling word is NEGATED when a negator (not, no, never,
 * nothing, none, without, hardly, barely, less, cannot, or any word ending
 * in n't: don't, isn't, wasn't, can't) stands within NEGATION_WINDOW words
 * before it, in the same clause. A comma, semicolon, colon, full stop, "?",
 * "!", a closing bracket, a dash with spaces, the word "but" or a standalone
 * "and" ends a clause, so "not afraid, just tired" leaves "tired" alone, and
 * so do "not only tender but fierce" for "fierce" and "not afraid and safe"
 * for "safe" (the self-read cuts its phrases at "and" too, so the two agree).
 * A spaced dash right after a negator ("not - afraid") also ends the clause;
 * left as it is, an odd way to write it.
 *
 * What a negated word does: NOTHING. It does not vote. It is not flipped:
 * "not afraid" is not "calm", and "not safe" is not "afraid"; the lexicon
 * does not know what the mind felt instead, only what it said it did not.
 * Where the scope is unclear (double negation, "no longer", "less afraid")
 * the word is dropped, never inverted. The curly apostrophes (U+2018,
 * U+2019) count as the plain one, and so do the contractions with the
 * apostrophe dropped (dont, didnt, cant ...), which are negators too: the
 * mood tally once stored them that way, and older rows still have them.
 *
 * English only, as the shared lexicon is. A mind's own taught phrase is
 * matched whole before this rule is asked (daemon/affect.ts).
 *
 * This is the rule for feeling VOTES. daemon/link-decider.ts keeps its own
 * NEGATION_CUE for a different job (spotting two memories that contradict
 * each other); that one is deliberately not this one.
 *
 * "unafraid" and "fearless" are words, not negations of a word: no negator
 * stands in front of them, so the rule leaves them alone.
 */

import { endsClause, plainApostrophes, trimEdges, wordsOf } from "./feeling-words";

/** How many words back a negator reaches. */
const NEGATION_WINDOW = 4;

const NEGATOR_WORDS = [
  "not", "no", "never", "nothing", "none", "without", "hardly", "barely", "less", "cannot",
  "nor", "neither", "nobody", "nowhere", "lacking",
  // n't with the apostrophe dropped
  "dont", "didnt", "doesnt", "isnt", "wasnt", "arent", "werent", "cant", "couldnt", "wont", "wouldnt",
  "shouldnt", "hasnt", "havent", "hadnt", "aint",
];
const NEGATOR_SET = new Set(NEGATOR_WORDS);

// Anywhere in a phrase, as the self-read always tested its phrases (it
// splits a text into phrases first, so a whole phrase is its clause).
const NEGATOR_ANYWHERE = new RegExp(`\\b(?:${NEGATOR_WORDS.join("|")})\\b|n't\\b`);

const edgeless = (w: string) => trimEdges(w).toLowerCase();

function isNegatorWord(raw: string): boolean {
  const w = edgeless(raw);
  return NEGATOR_SET.has(w) || (w.length > 3 && w.endsWith("n't"));
}

/** Whether words[index] is negated: a negator within NEGATION_WINDOW words before it, in its clause. */
export function isNegatedAt(words: string[], index: number): boolean {
  for (let j = index - 1; j >= 0 && index - j <= NEGATION_WINDOW; j--) {
    const w = words[j];
    // A word that closes its clause ends the search: what follows is a new
    // one. "not," (an answer, "No, I am afraid") closes it too.
    if (endsClause(w)) return false;
    if (isNegatorWord(w)) return true;
  }
  return false;
}

/** Whether any word of the text is negated (a lone "no" or "not" is not: nothing follows it). */
export function hasNegatedWord(text: string): boolean {
  const words = wordsOf(text);
  return words.some((_, i) => isNegatedAt(words, i));
}

/**
 * Whether a negator stands anywhere in the phrase. The self-read's test: it
 * sets whole phrases aside (it has already cut the text at punctuation,
 * "and" and "but"), so it needs no window.
 */
export function hasNegator(phrase: string): boolean {
  return NEGATOR_ANYWHERE.test(plainApostrophes(phrase.toLowerCase()));
}
