/**
 * The fixture's embedder: a deterministic stand-in that places a memory by its
 * theme, so a 2-D projection of the vectors shows the world's five themes as
 * clusters. No network, no randomness: a text always gets the same vector.
 *
 *   - a text of a known memory ("Entity: words", as the write path embeds it)
 *     sits in its entity's theme; any other text (a journal, a thread, an
 *     event) is placed by the theme words it contains, or by nothing;
 *   - two memories of the same entity that nearly restate each other (the
 *     world's `echoes`) are placed almost on top of each other, which is what
 *     lets the real write path supersede the older one;
 *   - a memory marked `unembedded` is refused, every time: the embedder
 *     "always draws an error" for that text, so the row is kept and its vector
 *     never arrives, however many times the daemon's backfill tries.
 *
 * It is installed through the registry seam the tests use
 * (setEmbedderForTests / setEmbeddingProvidersForTests). With mode
 * "configured" nothing is faked: the mind's own provider answers, and only the
 * refusals are added on top of it.
 */

import { createHash } from "node:crypto";

import { EMBEDDING_PROVIDERS, workersProvider, type EmbeddingProvider } from "../../src/shared/embedding-providers";
import { setEmbeddingProvidersForTests } from "../../src/shared/mind-helpers";
import { observationVectorText } from "../../src/shared/observation-vector";
import type { ThemeId, World } from "./world";

const DIMENSIONS = 768;

function hashUnit(seed: string): number[] {
  const out: number[] = [];
  let block = Buffer.alloc(0);
  for (let i = 0; out.length < DIMENSIONS; i++) {
    if (block.length === 0) block = createHash("sha256").update(`${i}:${seed}`).digest();
    out.push(block[0] / 255 - 0.5);
    block = block.subarray(1);
  }
  const norm = Math.hypot(...out);
  return out.map((v) => v / norm);
}

function blend(parts: Array<[number, number[]]>): number[] {
  const v = new Array<number>(DIMENSIONS).fill(0);
  for (const [weight, unit] of parts) for (let i = 0; i < DIMENSIONS; i++) v[i] += weight * unit[i];
  const norm = Math.hypot(...v);
  return v.map((x) => x / norm);
}

/** A theme's own words: the names of its entities (without a leading "the"), and the world's extra words. */
function themeWords(world: World): Array<[ThemeId, string[]]> {
  const themes = [...new Set(world.entities.map((e) => e.theme))];
  return themes.map((theme) => {
    const names = world.entities.filter((e) => e.theme === theme).map((e) => e.name.toLowerCase().replace(/^the /, ""));
    return [theme, [...names, ...(world.themeWords[theme] ?? [])]];
  });
}

export interface Fixture {
  /** The vector of a text; deterministic. */
  vector(text: string): number[];
  /** The theme a text is placed in, if any. */
  themeOf(text: string): ThemeId | null;
  /** True when the embedder refuses this text, every time. */
  refuses(text: string): boolean;
}

export function fixtureFor(world: World): Fixture {
  const entityTheme = new Map(world.entities.map((e) => [e.name, e.theme]));
  const keywords = themeWords(world);
  const refused = new Set<string>();
  const echoGroup = new Map<string, string>();
  const byKey = new Map(world.memories.filter((x) => x.key).map((x) => [x.key!, x]));
  for (const memory of world.memories) {
    const text = observationVectorText({ entityName: memory.entity, content: memory.text });
    if (memory.unembedded) refused.add(text);
    if (memory.echoes) {
      const earlier = byKey.get(memory.echoes);
      if (earlier) echoGroup.set(observationVectorText({ entityName: earlier.entity, content: earlier.text }), memory.echoes);
      echoGroup.set(text, memory.echoes);
    }
  }
  // An edited memory is embedded again under its new words, in the same theme.
  const names = [...entityTheme.keys()].sort((a, b) => b.length - a.length);
  const themeVectors = new Map<ThemeId, number[]>();
  const themeVector = (theme: ThemeId): number[] => {
    let v = themeVectors.get(theme);
    if (!v) themeVectors.set(theme, (v = hashUnit(`theme:${theme}`)));
    return v;
  };

  const themeOf = (text: string): ThemeId | null => {
    for (const name of names) if (text.startsWith(`${name}: `)) return entityTheme.get(name)!;
    const lower = text.toLowerCase();
    let best: ThemeId | null = null;
    let bestScore = 0;
    for (const [theme, words] of keywords) {
      const score = words.filter((w) => lower.includes(w)).length;
      if (score > bestScore) { best = theme; bestScore = score; }
    }
    return best;
  };

  const cache = new Map<string, number[]>();
  return {
    themeOf,
    refuses: (text) => refused.has(text),
    vector(text) {
      const known = cache.get(text);
      if (known) return known;
      const own = hashUnit(`text:${text.toLowerCase().replace(/\s+/g, " ").trim()}`);
      const theme = themeOf(text);
      const group = echoGroup.get(text);
      let v: number[];
      if (group) v = blend([[0.95, hashUnit(`echo:${group}`)], [0.2, own], [0.15, theme ? themeVector(theme) : own]]);
      else if (theme) v = blend([[0.7, themeVector(theme)], [0.714, own]]);
      else v = own;
      cache.set(text, v);
      return v;
    },
  };
}

/** The error the embedder gives for a refused text (it carries no text, and is not an outage). */
function refusal(): Error {
  return new Error("the demo embedder will not embed this text (the fixture keeps it unembedded, on purpose)");
}

/**
 * Put the fixture's embedder in the provider registry. "fake": the theme
 * embedder answers for the Workers provider (the one a mind with no setting
 * uses). "configured": the provider that is registered stays, and only the
 * refused texts are taken out. Returns the function that puts the registry
 * back.
 */
export function installFixtureEmbedder(world: World, mode: "fake" | "configured"): () => void {
  const fixture = fixtureFor(world);
  const real: EmbeddingProvider = EMBEDDING_PROVIDERS.workers ?? workersProvider;
  const provider: EmbeddingProvider = {
    model: real.model,
    async embed(env, texts, task) {
      if (texts.some((t) => fixture.refuses(t))) throw refusal();
      return mode === "fake" ? texts.map((t) => fixture.vector(t)) : real.embed(env, texts, task);
    },
  };
  return setEmbeddingProvidersForTests({ workers: provider });
}
