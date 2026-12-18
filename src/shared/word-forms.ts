/**
 * Words as the Meaning picture's labels and the cue's index take them, in one place so the two can never drift apart: the Meaning
 * picture's themes (daemon/meaning-labels.ts), the index's topics and trip words (daemon/cue-index.ts) and the hint's match of a message
 * against them (shared/cue-index.ts) all read words through here.
 */

/** A word token: letters and digits, with inner apostrophes and hyphens kept. Global: use it with matchAll or match, never test or exec. */
export const WORD_TOKEN = /[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu;

/** What a theme or a topic with no distinctive word is called. The index leaves such a topic out. */
export const NO_LABEL = "mixed memories";

/** One token as a word: lower case, a curly apostrophe made plain, the apostrophes and hyphens at either end dropped, and a possessive dropped. */
export function plainWord(token: string): string {
  return token.toLowerCase().replace(/’/g, "'").replace(/^['-]+|['-]+$/g, "").replace(/'s$/, "");
}

/** True when one word is the other with a plural ending: kettle and kettles, box and boxes. */
export function sameStem(a: string, b: string): boolean {
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return long === `${short}s` || long === `${short}es`;
}

/** Every form a word is matched in: itself, with a plural ending, and without one (for a word long enough to have one), so sameStem holds between a word and any of its forms. */
export function stemForms(word: string): string[] {
  const forms = [word, `${word}s`, `${word}es`];
  if (word.length > 3 && word.endsWith("s")) forms.push(word.slice(0, -1));
  if (word.length > 4 && word.endsWith("es")) forms.push(word.slice(0, -2));
  return forms;
}
