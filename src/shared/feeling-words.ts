/**
 * Feeling words, cut into pieces: ONE tokeniser (Phase 2 D1, item 3).
 *
 * An emotion string ("moved, warm, witnessed") is read by the lexicon lookup,
 * the mood tally, the mood cloud, the self-read, the search mood tint, the
 * somatic markers, the lexicon proposal scan and the dream seeds. Each used to
 * cut it up its own way; they now cut it here. This module only cuts: it
 * knows commas, spaces, edge punctuation, apostrophes and where a clause
 * ends. What a piece MEANS (a softener, a connector, a negator, the compound
 * fallback of "quiet pride") is a separate step, kept in the reader that
 * judges it: daemon/affect.ts, daemon/mood-cloud.ts, shared/negation.ts,
 * memory/self-read.ts.
 */

// ---------------------------------------------------------------------------
// Tokens: an emotion string into its words
// ---------------------------------------------------------------------------

/** The raw comma-separated tokens of an emotion string, untrimmed, empties kept. */
export function commaTokens(raw: string): string[] {
  return raw.split(",");
}

/** A token as written: trimmed and lower case. How a weather feeling votes, and how counts are keyed by default. */
export function writtenKey(token: string): string {
  return token.trim().toLowerCase();
}

const EMOJI = /[\p{Extended_Pictographic}\p{Emoji_Modifier}\u{200D}\u{FE0E}\u{FE0F}\u{20E3}]/gu;

/**
 * The word a stored token votes as. cleanFeelingText (shared/text.ts) used to
 * keep only ASCII after NFKD; since review 2026-09-29 item 12b it stores a
 * feeling as written. So that the mood orient shows does not move for words
 * it always counted, a token votes as the old cleaning would have stored it
 * ('tender 🌙' as 'tender', 'café' as 'cafe'), and a token that would have
 * been stored as nothing votes as written without its emoji ('思念',
 * 'тоска'). An emoji alone still casts no vote, as before.
 */
export function tallyKey(token: string): string {
  // The apostrophe stays (curly ones made plain): "didn't feel safe" must not
  // become "didnt feel safe", which would read as safe (bug 26 review). A
  // dominant token with an apostrophe now keeps it.
  const asBefore = token.normalize("NFKD").replace(/[‘’ʼ]/g, "'").replace(/[^a-zA-Z0-9\s,.\-']/g, "").trim().toLowerCase();
  if (asBefore) return asBefore;
  return token.replace(EMOJI, "").normalize("NFC").trim().toLowerCase();
}

/** An emotion string's tokens, each turned into its key (as written unless told otherwise), the empty ones dropped. */
export function emotionKeys(raw: string, key: (token: string) => string = writtenKey): string[] {
  const out: string[] = [];
  for (const token of commaTokens(raw)) {
    const k = key(token);
    if (k) out.push(k);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Words: a phrase into its words
// ---------------------------------------------------------------------------

/** A trimmed phrase cut on whitespace. */
export function spaceWords(trimmed: string): string[] {
  return trimmed.split(/\s+/);
}

const APOSTROPHES = /[‘’ʼ]/g;
/** The plain apostrophe in place of the curly ones. */
export const plainApostrophes = (s: string): string => s.replace(APOSTROPHES, "'");

/** A phrase split into words the way the lexicon splits it (on whitespace), curly apostrophes made plain. */
export function wordsOf(text: string): string[] {
  return spaceWords(plainApostrophes(text).trim()).filter(Boolean);
}

/** A word without the punctuation round its edges (letters, digits and the apostrophe stay). */
export const trimEdges = (w: string): string => w.replace(/^[^\p{L}\p{N}']+|[^\p{L}\p{N}']+$/gu, "");

// ---------------------------------------------------------------------------
// Clauses: where one thought ends and the next begins
//
// Two readers need this and they differ on purpose, so both ways are here,
// side by side, with the difference stated:
//  - the self-read cuts a whole TEXT into phrases up front (splitClauses);
//  - the negation rule walks back through one phrase's WORDS and asks of each
//    whether it closes a clause (endsClause).
// Both end a clause at "and" and "but". They differ in the marks: the
// self-read cuts at , . ; : ! ? ( ) and a newline, and at a spaced hyphen or
// em dash; the negation rule ends at a word that ENDS in , ; : . ! ? ) or ],
// and at a lone hyphen, en dash or em dash. Neither was changed to match the
// other: the self-read's phrases and the negation window are calibrated apart.
// ---------------------------------------------------------------------------

// The joiners the self-read cuts at below are these same two words.
const CLAUSE_JOINERS = ["but", "and"] as const;

const SELF_READ_CUT = /[,.;:!?\n()]+|\s+-\s+|\s+—\s+|\band\b|\bbut\b/;

/** A text cut into phrases at the marks and joiners the self-read cuts at; not trimmed, empties kept. */
export function splitClauses(text: string): string[] {
  return text.split(SELF_READ_CUT);
}

const NEGATION_CLAUSE_WORDS: ReadonlySet<string> = new Set([...CLAUSE_JOINERS, "-", "–", "—"]);
const CLAUSE_END_AFTER = /[,;:.!?)\]]$/;

/** Whether a word closes the clause it stands in (the negation rule's test): a joiner, a lone dash, or a closing mark. */
export function endsClause(word: string): boolean {
  return NEGATION_CLAUSE_WORDS.has(word.toLowerCase()) || CLAUSE_END_AFTER.test(word);
}
