/**
 * Which entity does a name mean: the one lookup the observation write, the
 * entity write, the search filter and the thread tagging share. Split out of
 * memory/entities.ts (Phase 2 D5) so that entities.ts and observations.ts, which
 * each need it, do not need each other for it.
 */

import type { Env } from "../types";
import { mergedInto, type MergedName } from "./aliases";
import { dbOf, type Q } from "../db";

// ---------------------------------------------------------------------------
// Which entity does a name mean? One answer (Phase 2 D1, item 8).
//
// The write of an observation, the write of an entity, the filter of a search
// and the tagging of a thread each decided this on their own, with a policy of
// their own. They are one function now and the policy is the caller's option,
// so nothing is picked for it: a live name is tried by the matches the caller
// lists, in order, and the entity a name was merged into (memory/aliases.ts)
// last, when the caller asks.
//
//   "exact"           name = the name, as written.
//   "case"            the same name apart from case (lower(name) = lower(?)); the lowest id when several.
//   "case-and-space"  the same apart from case AND spaces ('nora lusk' for 'Nora  Lusk'), only when exactly one
//                     entity is, and not an exact match (that is "exact"'s). A failed lookup is logged and
//                     steps aside, as it always did: it must not cost a memory.
//   alias             the entity the name was merged away into (0050). Asked only when no live name has it
//                     exactly (aliases.ts says so itself); a failed lookup is logged and means no merge.
// ---------------------------------------------------------------------------

export type LiveMatch = "exact" | "case" | "case-and-space";

export interface ResolveEntityOptions {
  /** The live-name matches to try, in this order. None is allowed: only the alias step. */
  live: readonly LiveMatch[];
  /** After the live names: the entity the name was merged into. */
  alias?: boolean;
}

export interface ResolvedEntity {
  id: number;
  /** The entity's own name, which is the name given when it matched exactly. */
  name: string;
  /** Which step found it. */
  via: LiveMatch | "merged";
  /** The merge, when the name was merged away (via 'merged'); otherwise null. */
  merged: MergedName | null;
}

/** Anything that can run a statement: dbOf(env) or a transaction. */
type EntityDb = Q;

/**
 * The entity ids for names, matched apart from case: one query for all the
 * names (the lowest id of each, as a one-name lookup takes), answered per name
 * in the order asked, with null for a name no entity has. The "case" match,
 * for many names at once.
 */
export async function entitiesByCase(db: EntityDb, names: readonly string[]): Promise<Array<{ id: number; name: string } | null>> {
  if (!names.length) return [];
  const found = (await db.many(`SELECT e.id, e.name FROM unnest($1::text[]) WITH ORDINALITY AS u(name, ord)
     LEFT JOIN LATERAL (SELECT id, name FROM entities WHERE lower(name) = lower(u.name) ORDER BY id LIMIT 1) e ON true
     ORDER BY u.ord`, [[...names]]));
  return names.map((_, i) => {
    const row = found[i];
    return row && row.id !== null && row.id !== undefined ? { id: Number(row.id), name: String(row.name) } : null;
  });
}

/**
 * The one kept entity whose name equals `name` apart from case and spaces
 * ('nora' for 'Nora', 'Nora  Lusk' for 'Nora Lusk'), or null when there is
 * none or more than one. Anything looser ('Nora' for 'Nora Lusk') is only
 * suggested, by nearNames (memory/observations.ts).
 */
export async function sameNameApartFromCase(env: Env, name: string): Promise<{ id: number; name: string } | null> {
  const rows = await dbOf(env).many(`
    SELECT id, name FROM entities
    WHERE name <> $1
      AND lower(regexp_replace(name, '[[:space:]]+', '', 'g')) = lower(regexp_replace($2, '[[:space:]]+', '', 'g'))
    ORDER BY id
    LIMIT 2
  `, [name, name]);
  const found = rows as Array<Record<string, unknown>>;
  return found.length === 1 ? { id: Number(found[0].id), name: String(found[0].name) } : null;
}

/** Which entity a name means, by the policy the caller gives; null when none of its steps finds one. */
export async function resolveEntity(env: Env, name: string, opts: ResolveEntityOptions): Promise<ResolvedEntity | null> {
  for (const step of opts.live) {
    if (step === "exact") {
      const row = await dbOf(env).one(`SELECT id, name FROM entities WHERE name = $1`, [name]);
      if (row) return { id: Number(row.id), name: String(row.name), via: "exact", merged: null };
    } else if (step === "case") {
      const [found] = await entitiesByCase(dbOf(env), [name]);
      if (found) return { ...found, via: "case", merged: null };
    } else {
      const same = await sameNameApartFromCase(env, name).catch((e: unknown) => {
        console.error(`[write] same-name lookup skipped: ${e instanceof Error ? e.message : e}`);
        return null;
      });
      if (same) return { ...same, via: "case-and-space", merged: null };
    }
  }
  if (opts.alias) {
    const merged = await mergedInto(env, name);
    if (merged) return { id: merged.id, name: merged.name, via: "merged", merged };
  }
  return null;
}
