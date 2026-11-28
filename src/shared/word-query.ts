/**
 * Turning a question into a word query for the word lane of search (vectors.ts, vectorLexical).
 *
 * A question is not a phrase. "what did Nora say about the greenhouse" has nine words and a memory about the
 * greenhouse has two of them, so a lane that needs every word finds nothing. The "any" mode of the lane:
 *
 *   - quoted phrases stay phrases (a quoted run is one unit, matched as adjacent words, never taken apart);
 *   - every other word that is not a function word is a unit of its own, and a memory matches if it holds any unit;
 *   - the rest of the ranking (more units, rarer units, the words side by side) is done in SQL from the weights
 *     this module makes (see unitWeights).
 *
 * Pure: no database, no clock. The tokens are letters and digits in any script; the index is built with the
 * 'simple' configuration (migrations 0001: no stemming, no stopwords), so the query does not stem either.
 *
 * Stopwords: a short house list of English function words and question words, not Postgres' `english` list.
 * That list is a snowball list (it holds "can", "will", "just", "now", "very", which are content in a note about a
 * kiln); and the index is 'simple', so a language the list does not know passes through unfiltered. That is
 * deliberate: a word that is everywhere in a mind (a function word of another language, or the mind's own name)
 * is held back by its weight and by the document-frequency cap in prepareWords, not by a list.
 */

/** English function words and question words. A question made only of these finds nothing. */
export const WORD_LANE_STOPWORDS: ReadonlySet<string> = new Set((
  "a an the and or but nor so yet if then else than that this these those there here "
  + "i me my mine myself we us our ours you your yours he him his she her hers it its they them their theirs "
  + "what which who whom whose when where why how whether while "
  + "is am are was were be been being do does did doing done have has had having "
  + "of in on at by for from to into onto up down out off over under with without about above below between through "
  + "as is not no yes any some such each every all both either neither more most other another "
  + "can could would should shall will may might must "
  + "very too also just only ever again once now still "
  + "s t d ll m re ve"
).split(/\s+/).filter(Boolean));

/**
 * The most words (and phrases) one question may carry into a query: the heaviest of them are kept. The query that
 * runs has at most this many units that match, plus one more that only scores (the whole question as a phrase).
 */
export const MAX_WORD_UNITS = 12;

/**
 * The most distinct words and phrases read from one question before anything is counted or sent: the first ones
 * in the order written. A pasted page cannot make the word-count statement or the query carry thousands of terms.
 */
export const MAX_QUERY_TOKENS = 32;

/**
 * When every word of a question is an everyday one (held by DF_CAP rows or more) there is nothing to anchor it on,
 * and an OR of everyday words matches most of the mind. So at most this many are used, and a row must hold all of
 * them (an AND): the question stays a narrowing one however long it is.
 */
export const MAX_COMMON_ONLY = 3;

/** The longest unquoted question that is also tried as one phrase (an exact sentence earns a bonus). */
export const MAX_WHOLE_PHRASE_TOKENS = 16;

/** A unit of the query: one word, or one quoted phrase. */
export interface WordUnit {
  /** The text handed to websearch_to_tsquery: a bare word, or `"two or more words"`. */
  text: string;
  /** The words in it, lower-cased. One for a bare word. */
  words: string[];
  phrase: boolean;
}

export interface WordQuery {
  units: WordUnit[];
  /** Every token of the unquoted part, stopwords included, in order (for the whole-question phrase). */
  tokens: string[];
  /** The question as one phrase, when it is short, unquoted and has at least three tokens; else null. */
  whole: string | null;
}

// A word is letters and digits with the marks that belong to them (vowel signs, viramas, tashkeel: \p{M}), and the
// joiners (ZWNJ U+200C, ZWJ U+200D) that sit inside words of some scripts. Without the marks "नमस्ते" is cut in
// two. A run of joiners alone is not a word (tokensOf drops it).
const TOKEN = /[\p{L}\p{M}\p{N}‌‍]+/gu;
const HAS_LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

function tokensOf(text: string): string[] {
  return (text.toLowerCase().match(TOKEN) ?? []).filter((token) => HAS_LETTER_OR_DIGIT.test(token));
}

/**
 * Read a question. Quoted runs ("like this") become phrase units; what is left is split into words and the
 * function words dropped. A question with no unit left (empty, punctuation, only function words) has `units: []`.
 * Duplicates are folded. Negation (-word) is not honoured here: parentheses are not available in the search
 * syntax, so a negation would bind to the wrong side of an OR, and "-word" is read as the word.
 */
export function readWordQuery(question: string): WordQuery {
  const units: WordUnit[] = [];
  const seen = new Set<string>();
  const push = (unit: WordUnit): void => {
    if (seen.has(unit.text) || units.length >= MAX_QUERY_TOKENS) return;
    seen.add(unit.text);
    units.push(unit);
  };

  let rest = "";
  let last = 0;
  let quoted = false;
  for (const m of question.matchAll(/"([^"]*)"/g)) {
    quoted = true;
    rest += `${question.slice(last, m.index)} `;
    last = (m.index ?? 0) + m[0].length;
    const words = tokensOf(m[1]!);
    // The stopword rule holds inside quotes too: a quoted run of function words only ("the", "of the") is dropped;
    // a run with a content word stays a phrase, function words and all ("the glass door" must be found as written).
    if (!words.some((word) => !WORD_LANE_STOPWORDS.has(word))) continue;
    if (words.length === 1) push({ text: words[0]!, words, phrase: false });
    else push({ text: `"${words.join(" ")}"`, words, phrase: true });
  }
  rest += question.slice(last);

  const tokens = tokensOf(rest);
  for (const token of tokens) {
    if (WORD_LANE_STOPWORDS.has(token)) continue;
    push({ text: token, words: [token], phrase: false });
  }
  const whole = !quoted && tokens.length >= 3 && tokens.length <= MAX_WHOLE_PHRASE_TOKENS ? `"${tokens.join(" ")}"` : null;
  return { units, tokens, whole };
}

/** What the lane knows about each word of the question: how many rows hold it, capped (see DF_CAP). */
export type DocumentFrequencies = ReadonlyMap<string, number>;

/** df is counted up to this many rows, so a word held by half a large mind costs a bounded count. */
export const DF_CAP = 2000;

/**
 * The weight of one word: ln(1 + (DF_CAP + 1) / df). A word held by one row weighs about 7.6, by a hundred about
 * 3.1, by DF_CAP or more about 0.69. A word no row holds weighs the same as one held by a single row.
 */
export function wordWeight(df: number): number {
  return Math.log(1 + (DF_CAP + 1) / Math.max(1, Math.min(df, DF_CAP)));
}

/** What prepareWords decides: the units that go into the query, each with its weight in the score. */
export interface WeightedUnit {
  text: string;
  weight: number;
  /** True for the units that make a row a match (everything but the whole-question phrase). */
  matches: boolean;
  /** True when the question had nothing but everyday words: the row must then hold every one of them (see MAX_COMMON_ONLY). */
  required?: boolean;
}

/**
 * Choose which units to keep and weigh them. `frequencies` has an entry for each word the lane counted: 0 means no
 * row holds it; a word with no entry is taken as held by one row.
 *
 *   - A phrase weighs the sum of its words, times 1.5 (adjacency counts for more than the same words apart).
 *   - A word no row holds (df 0: a typo, a name not yet written) weighs what a rare word weighs (df 1), never
 *     more, and is the first to go when the cap bites: it must not take a slot from a word that can match.
 *   - A bare word held by DF_CAP rows or more is left out when the question has an anchor (a phrase, or a word that
 *     some row holds but fewer than DF_CAP do): it adds almost nothing to the order and is what makes an OR query wide.
 *   - With no anchor (only everyday words, and perhaps words nobody holds) at most MAX_COMMON_ONLY of the everyday
 *     words are kept and a row must hold all of them.
 *   - At most MAX_WORD_UNITS units are kept, the heaviest first.
 *   - The whole question as one phrase is scored, not required. It is every token of the question as written, the
 *     function words too, so a row earns it only if it holds those dropped words in that order as well; it then
 *     earns the sum of the kept weights again.
 */
export function weighUnits(query: WordQuery, frequencies: DocumentFrequencies): WeightedUnit[] {
  const df = (word: string): number => frequencies.get(word) ?? 1;
  let units = query.units.map((u) => {
    const first = u.words[0]!;
    const nobody = !u.phrase && df(first) === 0;
    return {
      unit: u,
      nobody,
      weight: u.words.reduce((sum, w) => sum + wordWeight(df(w)), 0) * (u.phrase ? 1.5 : 1),
      common: !u.phrase && df(first) >= DF_CAP,
      // Something to anchor the question on: a phrase (it always holds a content word, see readWordQuery), or a
      // word at least one row holds. A word nobody holds must not make the common words go and leave nothing.
      anchors: u.phrase || (df(first) > 0 && df(first) < DF_CAP),
    };
  });
  units.sort((a, b) => Number(a.nobody) - Number(b.nobody) || b.weight - a.weight || a.unit.text.localeCompare(b.unit.text));
  const anchored = units.some((u) => u.anchors);
  if (anchored) {
    units = units.filter((u) => !u.common);
  } else {
    let common = 0;
    units = units.filter((u) => !u.common || ++common <= MAX_COMMON_ONLY);
  }
  units = units.slice(0, MAX_WORD_UNITS);
  const kept: WeightedUnit[] = units.map((u) => ({
    text: u.unit.text, weight: u.weight, matches: true, ...(!anchored && u.common ? { required: true } : {}),
  }));
  if (query.whole && kept.length > 0) {
    kept.push({ text: query.whole, weight: kept.reduce((sum, u) => sum + u.weight, 0), matches: false });
  }
  return kept;
}

/**
 * The text for the match, in websearch_to_tsquery's syntax. Units are joined by OR; the everyday words of a
 * question with no anchor are joined by AND (a space), and AND binds tighter than OR, so `a b or c` is (a and b)
 * or c. Empty when nothing matches.
 */
export function anyQueryText(units: readonly WeightedUnit[]): string {
  const matching = units.filter((u) => u.matches);
  const all = matching.filter((u) => u.required).map((u) => u.text).join(" ");
  const any = matching.filter((u) => !u.required).map((u) => u.text);
  return [...(all ? [all] : []), ...any].join(" or ");
}
