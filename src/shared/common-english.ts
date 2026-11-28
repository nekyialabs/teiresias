/**
 * The list of common English words the cue uses to decide that a shared word is not rare (docs/cue.md, "Rare words").
 *
 * A word held by few of a mind's memories is "rare" for the cue's gate (cue-gate.ts). But a mind's memories are often written
 * in a reporting voice, and an everyday word of what a person says (hey, help, different) can be rare in them. A word on this
 * list does not count as rare, unless it is a number or a name (cue-gate.ts, nameIn).
 *
 * The list is a plain text file, src/shared/data/common-english.txt: one lower-case word per line; blank lines and lines
 * starting with # are ignored. It is read once, as a Set. Words are matched on the cue's own token form (cue-gate.ts
 * contentWords: lower-cased, no stemming), so the file lists each inflection it means. The file in the repository is SCOWL's
 * (Kevin Atkinson; 2020.12.07, size levels 10 and 20); its header carries the source and SCOWL's copyright and permission notice,
 * which must stay with it (the build writes them beside the bundle, dist/THIRD-PARTY-SCOWL.txt, and the release archive ships
 * that). A different list replaces the file with no change here.
 *
 * Where it is read from: from the file next to this one when the program runs from the source (tests, `npm run local:start`),
 * and from the copy the build bakes into dist/cli.mjs (scripts/build-server.mjs defines __COMMON_ENGLISH__), so an installed
 * program needs no data file beside it. If neither can be read the failure is said once in the log (by class only) and the
 * list is empty, which means the rule does nothing: the cue is then as it was before the rule.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { errClass } from "./err-class";

/** Set by the build (scripts/build-server.mjs) to the text of the file; undefined when running from the source. */
declare const __COMMON_ENGLISH__: string | undefined;

/** A token in one form: lower case, curly apostrophes (U+2019, U+2018, U+02BC) as the plain one. */
export const plainToken = (word: string): string => word.toLowerCase().replace(/[’‘ʼ]/g, "'");

/** The same without accents ("café" is "cafe"). */
export const unaccented = (word: string): string => word.normalize("NFD").replace(/\p{M}+/gu, "").normalize("NFC");

/**
 * The words of a list file: one per line, trimmed and lower-cased with plain apostrophes; blank lines and # lines left out. A
 * word with accents is kept as written and also without them, so "cafe" and "café" both match whichever the list holds.
 */
export function parseWordList(text: string): Set<string> {
  const words = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const word = plainToken(line.trim());
    if (!word || word.startsWith("#")) continue;
    words.add(word);
    words.add(unaccented(word));
  }
  return words;
}

/**
 * Whether a cue token is a common English word by this list: the token itself, with plain apostrophes and without accents; a
 * possessive when its base is ("mum's" by "mum"); a hyphenated token when every part is ("day-to-day", "self-help"). Digits are
 * not the list's business (cue-gate.ts keeps a token with a digit as rare). With `hyphenParts` false a hyphenated token is common
 * only when the list holds it whole: the name scanner asks so, since a thing a mind named "bramble-clock" is a name, not English.
 */
export function isCommonWord(token: string, list: ReadonlySet<string>, hyphenParts = true): boolean {
  const word = plainToken(token);
  const flat = unaccented(word);
  if (list.has(word) || list.has(flat)) return true;
  if (flat.endsWith("'s") && flat.length > 2 && isCommonWord(flat.slice(0, -2), list, hyphenParts)) return true;
  if (!hyphenParts) return false;
  const parts = flat.split("-").filter(Boolean);
  return parts.length > 1 && parts.every((part) => isCommonWord(part, list));
}

let kept: ReadonlySet<string> | null = null;

/** The common English words, read once. Empty (and said once) when the list cannot be read. */
export function commonEnglish(): ReadonlySet<string> {
  if (kept) return kept;
  try {
    const text = typeof __COMMON_ENGLISH__ === "string"
      ? __COMMON_ENGLISH__
      : readFileSync(path.join(__dirname, "data", "common-english.txt"), "utf8");
    kept = parseWordList(text);
  } catch (e) {
    console.error(`[cue] common English words not read (${errClass(e)}); a shared word is not held back for being common`);
    kept = new Set();
  }
  return kept;
}
