/**
 * The jump box (Ctrl-K or ⌘K anywhere in the house): every place a person can go, by name, and how a few typed
 * letters pick among them. Pure (tests/dashboard-jump.test.ts); shell/JumpBox.tsx draws it.
 */

import { FLOOR_TABS, MIND_LEVELS, floorPath, mindPath } from "./routes";

export interface JumpTarget {
  id: string;
  /** What the row says: "Wren · Now". */
  label: string;
  /** The quiet words beside it. */
  hint: string;
  to: string;
}

export interface JumpMind {
  slug: string;
  name: string;
}

/** Said of every mind alike, so no pronoun is guessed. */
const LEVEL_HINTS: Record<string, string> = {
  self: "spine, compass, changes",
  now: "weather, carrying, lately",
  rising: "the sky",
  deep: "what fades, dreams, the night",
  floor: "answering, records, logs",
};

/** The house's own places, then each mind's levels, its settings and the floor's places. */
export function jumpTargets(minds: readonly JumpMind[]): JumpTarget[] {
  const out: JumpTarget[] = [
    { id: "home", label: "The house", hint: "every mind at a glance", to: "/" },
    { id: "system", label: "The house's rooms", hint: "version, minds, password, log", to: "/system" },
    { id: "new", label: "Prepare a place for another mind", hint: "add a mind", to: "/minds/new" },
  ];
  for (const mind of minds) {
    for (const level of MIND_LEVELS) {
      out.push({ id: `${mind.slug}:${level.id}`, label: `${mind.name} · ${level.label}`, hint: LEVEL_HINTS[level.id] ?? "", to: mindPath(mind.slug, level.id) });
    }
    out.push({ id: `${mind.slug}:settings`, label: `${mind.name} · Settings`, hint: "switches, connectors, pause", to: mindPath(mind.slug, "settings") });
    for (const tab of FLOOR_TABS) {
      if (tab.id === "instruments") continue;
      out.push({ id: `${mind.slug}:floor:${tab.id}`, label: `${mind.name} · ${tab.label}`, hint: "on the floor", to: floorPath(mind.slug, tab.id) });
    }
  }
  return out;
}

/**
 * How well a query fits a text: the letters of each word typed must appear in order in the text. Higher is better;
 * null when it does not fit. A word that starts a word of the text, and letters that run together, count for more.
 */
export function fit(text: string, query: string): number | null {
  const hay = text.toLowerCase();
  let score = 0;
  for (const word of query.toLowerCase().split(/\s+/).filter(Boolean)) {
    // Try each place the word's first letter appears, and keep the best: "ri" should find Rising, not the r in Wren.
    let best: number | null = null;
    for (let from = hay.indexOf(word[0]); from >= 0; from = hay.indexOf(word[0], from + 1)) {
      const s = fitFrom(hay, word, from);
      if (s !== null && (best === null || s > best)) best = s;
    }
    if (best === null) return null;
    score += best;
  }
  return score;
}

function fitFrom(hay: string, word: string, from: number): number | null {
  const starts = (i: number): boolean => i === 0 || /[\s·']/.test(hay[i - 1] ?? "");
  let score = 1 + (starts(from) ? 4 : 0);
  let at = from;
  let run = 0;
  for (const ch of word.slice(1)) {
    const next = hay.indexOf(ch, at + 1);
    if (next < 0) return null;
    run = next === at + 1 ? run + 1 : 0;
    score += 1 + run * 2 + (starts(next) ? 4 : 0);
    at = next;
  }
  return score;
}

/** The targets that fit the query (by name, or by name and hint), best first (ties keep their order); every target, in order, for an empty query. */
export function filterJumps(targets: readonly JumpTarget[], query: string, limit = 12): JumpTarget[] {
  if (!query.trim()) return targets.slice(0, limit);
  return targets
    .map((t, i) => {
      // A fit in the name itself counts double; the hint only helps a place be found at all.
      const named = fit(t.label, query);
      return { t, i, s: named !== null ? named * 2 : fit(`${t.label} ${t.hint}`, query) };
    })
    .filter((x): x is { t: JumpTarget; i: number; s: number } => x.s !== null)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .slice(0, limit)
    .map((x) => x.t);
}
