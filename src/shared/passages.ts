/**
 * Passages: a long memory cut into the pieces the cue weighs it by (docs/cue.md, "Passages").
 *
 * A journal of nine hundred characters is embedded as one vector, and that vector is the average of everything in it. When
 * one sentence of it answers the person's message, the average is far from the message and the whole row sits under the
 * cue's bars. The cue therefore also reads the best of the row's passages. The idea is mnemos's (Apache-2.0): a memory is
 * scored by the cosine of its best passage, a passage being the first ~700 characters or a window of whole sentences of at
 * most ~300; this is a new implementation.
 *
 * This file is only the cutting, a pure function of the text. Which rows get passages, embedding them and keeping them is the
 * night pass (daemon/cue-passages.ts); reading them is the cue (shared/cue.ts).
 *
 *   - A text of at most CUE_PASSAGES.minChars characters has none: its own vector is already about one thing.
 *   - One head passage: the first ~CUE_PASSAGES.headChars characters, ended at the end of a sentence (or a word). It is left out
 *     when it would be the whole text, or the same as the first window.
 *   - Windows: runs of whole sentences, packed from the start until the next sentence would take the window past
 *     CUE_PASSAGES.windowChars. They do not overlap and together cover the text (up to the scan limit).
 *   - A sentence longer than a window is cut at word boundaries; a single word or run with no break longer than a window (a URL, a
 *     line of unspaced script) is cut by code points, never inside a surrogate pair.
 *   - Sentence and word boundaries are the platform's (Intl.Segmenter, UAX #29): full stops, ?, !, the ideographic full stop and
 *     question mark, the Arabic question mark, a line break and a blank line end a sentence, in any script; scripts written without
 *     spaces (Chinese, Japanese, Thai) get word boundaries from the same place. No language is assumed, and nothing is added to the
 *     repository. An abbreviation ("Dr. Smith") may end a unit early; the packing joins it to the next, so it costs nothing.
 *   - Markdown is not parsed. Each heading, list item and paragraph ends at its line break, so it is a unit of its own, and a unit
 *     with no letter or digit in it (a rule `---`, a fence, an empty bullet) is left out. Offsets are into the text as given,
 *     markers and all; the text that is embedded for a passage is the slice with its white space collapsed (passageText).
 *   - At most CUE_PASSAGES.maxPerRow passages, and only the first CUE_PASSAGES.maxScanChars UTF-16 code units (a JavaScript string's
 *     length, so an astral character counts two) are read: a very long journal
 *     is covered from its start, which bounds what one row can cost.
 *
 * Offsets are UTF-16 code unit indexes (a JavaScript string's), start inclusive and end exclusive, with no white space at either
 * end. `text.slice(start, end)` is the passage.
 */

import { createHash } from "node:crypto";

import { CUE_PASSAGES } from "./cue-defaults";

/** Bump when the cutting changes in a way that moves passages for the same text and sizes: every row's passages are then rebuilt over the following nights. */
export const PASSAGE_SPLITTER_VERSION = 1;

/** A short stamp of how passages are cut (the sizes and the splitter's version): kept on each row's passages; a row whose stamp differs is rebuilt. */
export function passageSizesVersion(sizes: PassageSizes = CUE_PASSAGES): string {
  const parts = [sizes.minChars, sizes.headChars, sizes.windowChars, sizes.maxPerRow, sizes.maxScanChars, PASSAGE_SPLITTER_VERSION];
  return createHash("sha1").update(parts.join("|")).digest("hex").slice(0, 12);
}

export interface Passage {
  /** 0, 1, 2 ... in the order made: the head first (when there is one), then the windows from the start of the text. */
  ordinal: number;
  start: number;
  end: number;
  /** "head": the first ~700 characters. "window": whole sentences, at most ~300 characters. */
  kind: "head" | "window";
}

export interface PassageSizes {
  minChars: number;
  headChars: number;
  windowChars: number;
  maxPerRow: number;
  maxScanChars: number;
}

interface Span { start: number; end: number }

const HAS_CONTENT = /[\p{L}\p{N}]/u;
const IS_SPACE = /\s/;

let sentenceSegmenter: Intl.Segmenter | null = null;
let wordSegmenter: Intl.Segmenter | null = null;
// "en" is only the locale tailoring; UAX #29 sentence and word rules do not depend on the script of the text.
const sentences = (): Intl.Segmenter => (sentenceSegmenter ??= new Intl.Segmenter("en", { granularity: "sentence" }));
const words = (): Intl.Segmenter => (wordSegmenter ??= new Intl.Segmenter("en", { granularity: "word" }));

/** The number of characters (code points) in a text: what the night pass's SQL `char_length` counts. */
export function charCount(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    n++;
    const c = text.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
      const d = text.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) i++;
    }
  }
  return n;
}

/** `[start, end)` of text with white space trimmed off both ends, or null when nothing with a letter or digit is left. */
function trimmed(text: string, start: number, end: number): Span | null {
  let s = start;
  let e = end;
  while (s < e && IS_SPACE.test(text[s])) s++;
  while (e > s && IS_SPACE.test(text[e - 1])) e--;
  if (e <= s || !HAS_CONTENT.test(text.slice(s, e))) return null;
  return { start: s, end: e };
}

/** Whether index `i` falls between the two halves of a surrogate pair. */
function insidePair(text: string, i: number): boolean {
  if (i <= 0 || i >= text.length) return false;
  const a = text.charCodeAt(i - 1);
  const b = text.charCodeAt(i);
  return a >= 0xd800 && a <= 0xdbff && b >= 0xdc00 && b <= 0xdfff;
}

/** A span longer than `max`, cut at word boundaries into pieces of at most `max` (a run with no boundary is cut by code points). */
function cutLong(text: string, span: Span, max: number): Span[] {
  const out: Span[] = [];
  let from = span.start;
  let to = span.start;
  const close = (): void => {
    const piece = trimmed(text, from, to);
    if (piece) out.push(piece);
  };
  for (const seg of words().segment(text.slice(span.start, span.end))) {
    const segStart = span.start + seg.index;
    const segEnd = segStart + seg.segment.length;
    if (segEnd - from > max && to > from) {
      close();
      from = segStart;
    }
    to = segEnd;
    // One segment longer than a window on its own: cut it by code points.
    while (to - from > max) {
      let cut = from + max;
      if (insidePair(text, cut)) cut--;
      // Always advance, even with a window of one unit and a surrogate pair at the cut: take the whole pair then.
      if (cut <= from) cut = Math.min(to, from + (insidePair(text, from + 1) ? 2 : 1));
      const piece = trimmed(text, from, cut);
      if (piece) out.push(piece);
      from = cut;
    }
  }
  close();
  return out;
}

/** The text cut into sentence units, none longer than `max`, in order. */
function unitsOf(text: string, max: number): Span[] {
  const out: Span[] = [];
  for (const seg of sentences().segment(text)) {
    const span = trimmed(text, seg.index, seg.index + seg.segment.length);
    if (!span) continue;
    if (span.end - span.start <= max) out.push(span);
    else out.push(...cutLong(text, span, max));
  }
  return out;
}

/**
 * The passages of a text: [] for a text of at most `sizes.minChars` characters, else the head (when it is not the whole text) and
 * the windows. Pure and deterministic: the same text gives the same passages.
 */
export function splitPassages(text: string, sizes: PassageSizes = CUE_PASSAGES): Passage[] {
  if (typeof text !== "string" || charCount(text) <= sizes.minChars) return [];
  let scan = Math.min(text.length, sizes.maxScanChars);
  if (insidePair(text, scan)) scan--;
  const read = text.slice(0, scan);
  const units = unitsOf(read, sizes.windowChars);
  if (!units.length) return [];

  // Windows: whole units packed from the start while the span stays within a window.
  const windows: Span[] = [];
  let open: Span | null = null;
  for (const unit of units) {
    if (open && unit.end - open.start <= sizes.windowChars) open = { start: open.start, end: unit.end };
    else {
      if (open) windows.push(open);
      open = { ...unit };
    }
  }
  if (open) windows.push(open);

  // The head: every unit that ends within headChars of where the text begins.
  const origin = units[0].start;
  let headEnd = -1;
  for (const unit of units) {
    if (unit.end - origin <= sizes.headChars) headEnd = unit.end;
    else break;
  }
  const head: Span | null = headEnd > 0 ? { start: origin, end: headEnd } : null;
  const last = units[units.length - 1];
  const wholeText = head !== null && head.end >= last.end && scan === text.length;
  const sameAsFirstWindow = head !== null && head.start === windows[0].start && head.end === windows[0].end;

  const spans: Array<Span & { kind: Passage["kind"] }> = [];
  if (head && !wholeText && !sameAsFirstWindow) spans.push({ ...head, kind: "head" });
  for (const w of windows) spans.push({ ...w, kind: "window" });
  return spans.slice(0, Math.max(0, sizes.maxPerRow)).map((s, ordinal) => ({ ordinal, start: s.start, end: s.end, kind: s.kind }));
}

/** The words of a passage as they are embedded and shown: its slice of the text, white space collapsed to single spaces. */
export function passageText(text: string, passage: Pick<Passage, "start" | "end">): string {
  return text.slice(passage.start, passage.end).replace(/\s+/g, " ").trim();
}
