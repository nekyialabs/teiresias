/**
 * The default embedder of the recall harness: a deterministic stand-in that needs no network and no model.
 *
 * A text becomes a 768-wide unit vector by feature hashing: each content word (and, for longer words, its first four
 * letters at half weight, a crude stem) adds to one signed coordinate, and the result is length-normalised. Two
 * texts that share words are near each other; two that share none are nearly orthogonal.
 *
 * What it measures, and what it cannot:
 *   - It exercises everything the real embedder is wired through: the provider registry, the document and query
 *     paths, the model stamp, the vector index, the fusion with the word lane, the composite, Closest and the
 *     thresholds. A break in any of that shows.
 *   - It is a word-overlap measure. A paraphrase that shares no word with its answer scores about 0 here, so a
 *     paraphrase result from this embedder says "no overlap, as designed", NOT how the real model does. Cosines run
 *     lower than the real model's too (a text sharing one word in twelve scores about 0.1, where EmbeddingGemma
 *     scores unrelated texts near 0.2 to 0.3), so the cue gate's cosine bars mean something different here.
 *   The report says all this in its header whenever this embedder ran. Reuse of the tests' own fakes was looked at
 *   and did not fit: they place every text on one or two axes, which has no overlap structure to measure.
 */

import { contentWords } from "../../src/shared/cue-gate";
import { EMBEDDING_DIMENSIONS } from "../../src/shared/embedding-models";
import { hashString } from "./rng";

export const STANDIN_DIMENSIONS = EMBEDDING_DIMENSIONS;

/** The stand-in vector for a text. Pure: the same text gives the same vector. */
export function standinVector(text: string): number[] {
  const v = new Array<number>(STANDIN_DIMENSIONS).fill(0);
  const add = (feature: string, weight: number): void => {
    const h = hashString(feature);
    const index = h % STANDIN_DIMENSIONS;
    const sign = hashString(`s:${feature}`) & 1 ? 1 : -1;
    v[index] += sign * weight;
  };
  for (const w of contentWords(text)) {
    add(w, 1);
    if (w.length >= 5) add(`~${w.slice(0, 4)}`, 0.5);
  }
  let sum = 0;
  for (const x of v) sum += x * x;
  if (sum === 0) {
    // A text with no content words (only stopwords): a fixed direction, so it is still a valid unit vector.
    v[0] = 1;
    return v;
  }
  const length = Math.sqrt(sum);
  return v.map((x) => x / length);
}

export const cosineOf = (a: readonly number[], b: readonly number[]): number => {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
};
