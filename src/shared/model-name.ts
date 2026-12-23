/**
 * One rule for whether two model names are one model (cross-system audit X9; the house's answer to question 8,
 * 29 Nov 2026: the family rule).
 *
 * A model is named by hand at a landing ("Opus 5.5"), by a wake's config ("claude-opus-5-5"), by a cron note
 * ("gpt-5.5 / openai-codex cron"), and in a mind's own word when they say which model they lived on. Before this there
 * were three rules (exact text on Self, case and spacing for the model stamp, the family rule for orient's "landed as"),
 * so one model could be counted as two on Self and tagged as another hand in search. Every reader compares with
 * sameModel, or groups by modelKey, and shows the spelling used most.
 */

/**
 * A model name reduced to compare: lower case, the part before " / " or a
 * cron note, "claude" dropped, letters and digits only. "gpt-5.5 / openai-codex
 * cron" and "gpt-5.5" are one; "Opus 5.5" and "claude-opus-5-5" are one.
 */
export function modelFamily(model: string): string {
  return model.toLowerCase().split("/")[0].replace(/\bcron\b/g, "").replace(/claude/g, "").replace(/[^a-z0-9]/g, "");
}

/**
 * One model name with only its spaces collapsed, trimmed and lower-cased. The fallback key for a name that has no
 * family left ("Claude" alone), so it is still one name and not every such name at once.
 */
export function normalModel(s: string | null | undefined): string {
  return (s ?? "").replace(/\s+/g, " ").trim().toLowerCase();
}

/** The key two names of one model share: its family, or for a name with none, the name itself in any case and spacing. */
export function modelKey(model: string | null | undefined): string {
  return modelFamily(model ?? "") || normalModel(model);
}

/** Whether two names are one model: "Opus 5.5", "opus  5.5" and "claude-opus-5-5" are; "Opus 5.5" and "Opus 4.8" are not. */
export function sameModel(a: string | null | undefined, b: string | null | undefined): boolean {
  return modelKey(a) === modelKey(b);
}

/**
 * Names grouped by model: each group under the spelling with the most behind it (the earliest seen on a tie), in the
 * order each model was first seen. `weight` is how much stands behind one spelling (landings, lines).
 */
export function groupModels<T>(items: readonly T[], name: (item: T) => string, weight: (item: T) => number = () => 1): Array<{ model: string; items: T[] }> {
  const groups = new Map<string, { model: string; best: number; items: T[]; byName: Map<string, number> }>();
  for (const item of items) {
    const n = name(item);
    const key = modelKey(n);
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { model: n, best: 0, items: [], byName: new Map() }));
    g.items.push(item);
    const w = (g.byName.get(n) ?? 0) + weight(item);
    g.byName.set(n, w);
    if (w > g.best) { g.best = w; g.model = n; }
  }
  return [...groups.values()].map(({ model, items }) => ({ model, items }));
}
