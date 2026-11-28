/**
 * The cue gate: whether a memory is likely useful enough to put under a
 * user's message. A pure function. It reads no database and calls no model, so
 * the cue can import it and the recall harness (scripts/recall) can measure it
 * on seeded lives without a server.
 *
 * A memory line is allowed only when ALL of these hold:
 *
 *   1. the message has at least `minContentWords` content words (a short
 *      message is not a question to remember against);
 *   2. the memory is in the top `topRank` of the fused recall (the order
 *      searchHybrid returns: vector and word lanes fused by reciprocal rank);
 *   3. EITHER its own cosine to the message is at least `cosineStrong`,
 *      OR it is at least `cosineWeak` and shares a rare word with the message
 *      (a content word the message and the memory both hold, which appears in
 *      at most `rareShare` of the mind's memories).
 *
 * At most `maxLines` lines are returned, in fused order.
 *
 * Every number is a starting point, not a result: the harness exists to move
 * them (docs/recall-harness.md). The defaults are the ones the design named.
 *
 * Two choices the design did not spell out, both visible in the parameters:
 *   - `rareMinDocs` (1): a mind of 40 memories has 0.8 memories in 2%, which
 *     would make no word rare at all. A word is rare when it is in at most
 *     max(rareShare of the memories, rareMinDocs) of them, so a word found in
 *     exactly one memory is always rare, however small the mind.
 *   - A candidate with no cosine of its own (a pure word match whose vector is
 *     of another model) cannot pass either cosine rule. Whether a rare word
 *     alone should be enough is one of the things to try (the doc says so).
 *
 * What a "content word" is lives here too (contentWords), so the harness and
 * the cue agree on it.
 *
 * Two refinements, both visible in the parameters and both off in CUE_GATE_DEFAULTS (the house turns them on, cue-defaults.ts):
 *   - `rareNeedsUncommon`: a word must be rare in the mind's memories AND not a common English word to count as rare.
 *   - a candidate's `adjusted` cosine (weighed by how generic the memory is), when it has one, is what the bars are compared
 *     with; the verdict's reason says which number decided.
 */

import { commonEnglish, isCommonWord } from "./common-english";

export interface CueGateParams {
  /** A candidate must be within this rank of the fused recall (1 is the best). */
  topRank: number;
  /** Cosine at or above which a candidate passes by itself. */
  cosineStrong: number;
  /** Cosine at or above which a candidate passes if it also shares a rare word with the message. */
  cosineWeak: number;
  /** A word is rare when it is in at most this share of the mind's memories... */
  rareShare: number;
  /** ...or in at most this many of them, whichever is larger. */
  rareMinDocs: number;
  /** A message with fewer content words than this is never cued. */
  minContentWords: number;
  /** At most this many lines. */
  maxLines: number;
  /**
   * A candidate with no cosine of its own (a word match) passes if it shares at least this many rare words with the
   * message, or holds a phrase the message quotes. 0 (the default) means such a candidate never passes.
   */
  wordMatchSharedRare?: number;
  /**
   * A shared word counts as rare only if it is also not a common English word (common-english.ts): rare in the mind's memories
   * AND uncommon in English. A token with a digit, or one written with a capital in the middle of a sentence of the memory (a
   * name), still counts even if it is on the list. Left out or false: a word is rare by the mind's memories alone (as before).
   */
  rareNeedsUncommon?: boolean;
  /** The common words for that rule, instead of the list the program reads (tests, the harness). */
  commonWords?: ReadonlySet<string>;
  /**
   * The weighed cosine (`adjusted`) can only lower the number the bars read, never raise it: a generic memory is held back, a
   * specific one is not lifted over a bar it did not reach by its own cosine. Left out or false: the bars read the weighed number
   * whichever way it moved.
   */
  weighedLowersOnly?: boolean;
}

/** The quoted phrases of a message ("like this"), lowercased, of at least two content words. */
export function quotedPhrases(message: string): string[] {
  const found = [...message.matchAll(/["“”]([^"“”]{3,200})["“”]/g)].map((m) => m[1].toLowerCase().replace(/\s+/g, " ").trim());
  return found.filter((p) => contentWords(p).length >= 2);
}

export const CUE_GATE_DEFAULTS: Readonly<CueGateParams> = Object.freeze({
  topRank: 10,
  cosineStrong: 0.40,
  cosineWeak: 0.25,
  rareShare: 0.02,
  rareMinDocs: 1,
  minContentWords: 4,
  maxLines: 3,
});

/** One memory from the fused recall, as the gate needs it. */
export interface CueCandidate {
  /** Anything that names it (the vector id); returned untouched. */
  id: string;
  /** 1-based place in the fused recall. */
  rank: number;
  /** Its own cosine to the message, or null when it has none (a word match with no comparable vector). */
  cosine: number | null;
  /** The memory's words (its content). */
  text: string;
  /**
   * Its cosine weighed by how generic the memory is (cue-cast.ts: cosine - lambda * (hub - median)), or null/left out when
   * the mind has no hubs or the candidate has no cosine. When it is a number that differs from `cosine`, the gate compares it
   * with the bars instead of the raw cosine; the floor (cue.ts) stays on the raw one.
   */
  adjusted?: number | null;
}

/** What the mind's memories hold, for the rare-word test. */
export interface CueCorpus {
  /** How many memories hold each content word (a word counts once per memory). */
  docFreq: ReadonlyMap<string, number>;
  /** How many memories there are. */
  total: number;
}

export type CueReason = "cued" | "too-short" | "nothing-passed";

export interface CueDecision {
  /** The lines to show, best first; empty when the gate is silent. */
  lines: CueCandidate[];
  reason: CueReason;
  /** The message's content words (so a caller can say why it was short). */
  contentWordCount: number;
}

const STOPWORDS = new Set((
  "a about after again all also am an and any are as at be because been before being but by can could did do does doing down for from " +
  "had has have having he her here hers him his how i if in into is it its just me more most my no nor not now of off on once only or " +
  "other our ours out over own same she should so some such than that the their theirs them then there these they this those through " +
  "to too under until up us very was we were what when where which while who whom why will with would you your yours remember tell " +
  "told know think thing things yes okay"
).split(/\s+/));

/** The lowercase words of a text worth comparing: letters and digits, at least three characters, not a stopword. Order kept, repeats kept. */
export function contentWords(text: string): string[] {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) ?? [];
  return words.filter((w) => w.length >= 3 && !STOPWORDS.has(w));
}

/** The corpus for the rare-word test, from the text of each memory. */
export function corpusOf(memoryTexts: readonly string[]): CueCorpus {
  const docFreq = new Map<string, number>();
  for (const text of memoryTexts) {
    for (const w of new Set(contentWords(text))) docFreq.set(w, (docFreq.get(w) ?? 0) + 1);
  }
  return { docFreq, total: memoryTexts.length };
}

/** Whether `word` is rare in this corpus: held by some memory, but by few. A word no memory holds is not rare, it is absent. */
export function isRareWord(word: string, corpus: CueCorpus, p: Pick<CueGateParams, "rareShare" | "rareMinDocs"> = CUE_GATE_DEFAULTS): boolean {
  const df = corpus.docFreq.get(word) ?? 0;
  return df > 0 && df <= Math.max(p.rareShare * corpus.total, p.rareMinDocs);
}

const TOKEN = /[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu;
/** The characters after which a capital is a sentence start, not a name: a sentence end, a colon, a quote or bracket opening, a list marker. */
const STARTERS = /[.!?…:;"“‘'(\[{>*•#-]$/u;
function startsSentence(before: string): boolean {
  const trimmed = before.trimEnd();
  if (!trimmed) return true;
  if (before.slice(trimmed.length).includes("\n")) return true;
  return STARTERS.test(trimmed);
}

/** The sentence of `text` that holds the character at `at`, within its line: from after the sentence end before it to the one after. */
function sentenceAround(text: string, at: number): string {
  const lineStart = text.lastIndexOf("\n", at - 1) + 1;
  const nl = text.indexOf("\n", at);
  const line = text.slice(lineStart, nl === -1 ? text.length : nl);
  let from = 0;
  for (const end of line.matchAll(/[.!?…]+\s+/g)) {
    const next = end.index + end[0].length;
    if (next > at - lineStart) return line.slice(from, end.index + 1);
    from = next;
  }
  return line.slice(from);
}

/** A sentence is in title case when it has at least three content words and more than half of them start with a capital. */
function titleCased(sentence: string): boolean {
  const content = (sentence.match(TOKEN) ?? []).filter((t) => t.length >= 3 && !/^\p{N}+$/u.test(t) && !STOPWORDS.has(t.toLowerCase()));
  if (content.length < 3) return false;
  return content.filter((t) => t[0] !== t[0].toLowerCase()).length / content.length > 0.5;
}

/**
 * Whether `word` (lower-case) is written as a name in `text`: a capital in the middle of a sentence. Conservative on purpose, so
 * that an everyday word is not let back in by a capital that only layout explains. A capital counts only when
 *   - the first letter is a capital and the rest is not all capitals ("Mira", not "HELP");
 *   - the token does not follow the start of the text, a sentence end, a colon, a quote or bracket opening, a list marker or a
 *     line break ("Help me" at the start of a sentence is not a name; "told Help", and "Ask Help, then" after a comma, are);
 *   - it is not in a Markdown heading (a line starting with #), nor in a title-cased sentence ("Things to Help With Daily Life",
 *     "Help Desk / Different Plans": more than half of the content words start with a capital);
 *   - it is not capitalised everywhere it appears while one of those places starts a line: a common word that opens lines is
 *     capitalised by layout (the caller only asks about words on the common-English list).
 * A period always counts as a sentence end, so "Dr. Hope" and "e.g. Help" are not names. That fails safe: the word then stays
 * held back as an everyday word, which is the cue's quieter side.
 */
export function nameIn(word: string, text: string): boolean {
  const hits = [...text.matchAll(TOKEN)].filter((m) => m[0].toLowerCase() === word);
  const capitalised = (t: string): boolean => t[0] !== t[0].toLowerCase();
  const startsLine = (at: number): boolean => text.slice(text.lastIndexOf("\n", at - 1) + 1, at).trim() === "";
  if (hits.length > 0 && hits.every((m) => capitalised(m[0])) && hits.some((m) => startsLine(m.index))) return false;
  for (const m of hits) {
    const rest = m[0].slice(1);
    if (!capitalised(m[0])) continue;
    if (rest.length > 0 && rest === rest.toUpperCase() && rest !== rest.toLowerCase()) continue; // all capitals
    if (startsSentence(text.slice(0, m.index))) continue;
    const lineStart = text.lastIndexOf("\n", m.index - 1) + 1;
    if (text.slice(lineStart).trimStart().startsWith("#")) continue;
    if (titleCased(sentenceAround(text, m.index))) continue;
    return true;
  }
  return false;
}

/** Whether a token holds a digit (a number, a year, an id). */
const hasDigit = (word: string): boolean => /\p{N}/u.test(word);

/**
 * The rare content words a message and a memory text share. With `rareNeedsUncommon`, a word on the common-English list is not
 * one, unless it holds a digit or the memory writes it as a name (nameIn).
 */
export function sharedRareWords(
  message: string, memoryText: string, corpus: CueCorpus,
  p?: Pick<CueGateParams, "rareShare" | "rareMinDocs"> & Pick<Partial<CueGateParams>, "rareNeedsUncommon" | "commonWords">,
): string[] {
  const inMemory = new Set(contentWords(memoryText));
  const common = p?.rareNeedsUncommon ? (p.commonWords ?? commonEnglish()) : null;
  return [...new Set(contentWords(message))].filter((w) =>
    inMemory.has(w) && isRareWord(w, corpus, p) && (!common || !isCommonWord(w, common) || hasDigit(w) || nameIn(w, memoryText)));
}

/**
 * The number the gate compares with its bars: the candidate's weighed cosine when it has one that differs from the raw cosine
 * (and, with `weighedLowersOnly`, is lower), else the raw cosine; `weighed` says which. Null for a candidate with no cosine.
 */
export function barScore(c: CueCandidate, p: Pick<CueGateParams, "weighedLowersOnly">): { score: number; weighed: boolean } | null {
  if (c.cosine === null || !Number.isFinite(c.cosine)) return null;
  const weighed = typeof c.adjusted === "number" && Number.isFinite(c.adjusted) && c.adjusted !== c.cosine
    && !(p.weighedLowersOnly && c.adjusted > c.cosine);
  return { score: weighed ? c.adjusted as number : c.cosine, weighed };
}

/** Why the gate did what it did with one candidate (a dry run shows it; the live cue only uses `verdict`). */
export type CueVerdictReason =
  | "too-short"           // the message has too few content words: no candidate is looked at
  | "outside-window"      // not within the top `topRank` of the fused recall
  | "cosine-strong"       // its own cosine is at least the strong bar
  | "cosine-weak-rare"    // at least the weak bar, and it shares a rare word with the message
  | "adjusted-strong"     // its weighed cosine (adjusted) is at least the strong bar (the raw cosine may differ)
  | "adjusted-weak-rare"  // its weighed cosine is at least the weak bar, and it shares a rare word with the message
  | "below-bars"          // its cosine is under the strong bar, and under the weak bar or sharing no rare word
  | "below-bars-adjusted" // the same, by its weighed cosine, which differs from the raw one
  | "word-match-rare"     // a word match (no cosine) sharing enough rare words
  | "word-match-phrase"   // a word match holding a phrase the message quotes
  | "word-match-weak"     // a word match that does not share enough rare words (or word matches are not allowed)
  | "beyond-max-lines";   // it would pass, but the lines allowed were already taken by better-ranked ones

export interface CueVerdict {
  candidate: CueCandidate;
  /** "line" when the gate lets it through. */
  verdict: "line" | "silent";
  reason: CueVerdictReason;
  /** The rare words the message and the memory share (empty when not asked, or none). */
  sharedRare: string[];
}

/**
 * The gate's judgement of every candidate, best rank first, with the reason. cueGate is this, keeping the candidates it
 * lets through, so the two cannot disagree. `candidates` carry their ranks and may come in any order.
 */
export function judgeCue(
  message: string,
  candidates: readonly CueCandidate[],
  corpus: CueCorpus,
  overrides: Partial<CueGateParams> = {},
): CueVerdict[] {
  const p: CueGateParams = { ...CUE_GATE_DEFAULTS, ...overrides };
  const short = contentWords(message).length < p.minContentWords;
  const quoted = quotedPhrases(message);
  let taken = 0;
  return [...candidates].sort((a, b) => a.rank - b.rank).map((c): CueVerdict => {
    const silent = (reason: CueVerdictReason, sharedRare: string[] = []): CueVerdict => ({ candidate: c, verdict: "silent", reason, sharedRare });
    if (short) return silent("too-short");
    if (!(c.rank >= 1 && c.rank <= p.topRank)) return silent("outside-window");
    const shared = sharedRareWords(message, c.text, corpus, p);
    let pass: CueVerdictReason | null;
    if (c.cosine === null || !Number.isFinite(c.cosine)) {
      // A word match: only by a strong one, and only if the caller allowed it.
      const need = p.wordMatchSharedRare ?? 0;
      const text = c.text.toLowerCase().replace(/\s+/g, " ");
      pass = need <= 0 ? null : shared.length >= need ? "word-match-rare" : quoted.some((q) => text.includes(q)) ? "word-match-phrase" : null;
      if (pass === null) return silent("word-match-weak", shared);
    } else {
      // The number the bars are read against: the weighed cosine when the candidate has one that differs, else the raw one.
      const { score, weighed } = barScore(c, p) as { score: number; weighed: boolean };
      if (score >= p.cosineStrong) pass = weighed ? "adjusted-strong" : "cosine-strong";
      else if (score >= p.cosineWeak && shared.length > 0) pass = weighed ? "adjusted-weak-rare" : "cosine-weak-rare";
      else return silent(weighed ? "below-bars-adjusted" : "below-bars", shared);
    }
    if (taken >= Math.max(0, p.maxLines)) return silent("beyond-max-lines", shared);
    taken++;
    return { candidate: c, verdict: "line", reason: pass, sharedRare: shared };
  });
}

/**
 * Decide the cue for one message. `candidates` are the fused recall in any
 * order (they carry their ranks). `overrides` replaces defaults one by one.
 */
export function cueGate(
  message: string,
  candidates: readonly CueCandidate[],
  corpus: CueCorpus,
  overrides: Partial<CueGateParams> = {},
): CueDecision {
  const p: CueGateParams = { ...CUE_GATE_DEFAULTS, ...overrides };
  const contentWordCount = contentWords(message).length;
  if (contentWordCount < p.minContentWords) return { lines: [], reason: "too-short", contentWordCount };
  const lines = judgeCue(message, candidates, corpus, overrides).filter((v) => v.verdict === "line").map((v) => v.candidate);
  return { lines, reason: lines.length ? "cued" : "nothing-passed", contentWordCount };
}
