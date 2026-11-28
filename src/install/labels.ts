/**
 * What a mind is called in a sentence a person reads. The short name (slug) is a machine identifier: it is in
 * database names, environment keys and folders, and is not shown. A sentence says the mind's own name (the base
 * mind's MIND_NAME from the settings, another settings mind's <SLUG>_MIND_NAME, a mind added from the dashboard its
 * name), "the first mind" for the base mind when it has only the default name, and the slug only if there is
 * nothing else to say.
 */
import { MindRegistry } from "../minds/registry";
import { baseSlugOf } from "../minds/names";
import type { EnvEntries } from "./envfile";
import * as say from "../voice/cli";

export interface MindLabels {
  of(slug: string): string;
}

export function mindLabels(entries: EnvEntries, registryMinds: ReadonlyArray<{ slug: string; name: string }> = []): MindLabels {
  const named = new Map<string, string>();
  for (const mind of registryMinds) if (mind.name.trim()) named.set(mind.slug, mind.name.trim());
  return {
    of(slug: string): string {
      if (slug === baseSlugOf(entries)) {
        const name = entries.MIND_NAME?.trim();
        return name && name !== say.DEFAULT_MIND_NAME ? name : say.FIRST_MIND;
      }
      const own = entries[`${slug}_MIND_NAME`]?.trim() || named.get(slug);
      return own || slug;
    },
  };
}

/** The minds added from the dashboard, from the registry in `dir`; none if it cannot be read (labels must never be what fails a command). */
export function registryNames(dir: string): Array<{ slug: string; name: string }> {
  try {
    return new MindRegistry(dir).load().minds.map((m) => ({ slug: m.slug, name: m.name }));
  } catch {
    return [];
  }
}
