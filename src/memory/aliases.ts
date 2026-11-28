/**
 * A name merged away (0050, entity_aliases), read where the mind writes by
 * name. A merge is the mind saying two names are one (tracker
 * g-merge-alias), so a write to the old spelling goes to the entity it was
 * merged into, as a feeling written to it does (person_entity_id), and the
 * reply says so (review R5B-1: one mind_write to "Nora Hale" after the merge
 * made the entity again, the name then went to it, and the v2 bonds split
 * again with nothing said).
 *
 * The writes that read it: mind_write observation (after the exact name and
 * a kept name apart from case or spaces, memory/observations.ts), entity
 * (memory/entities.ts) and relation (memory/relations.ts, a name no entity
 * has), episode_record (memory/events.ts: who, where and what a facet is
 * about; a feeling toward someone is linked by person_entity_id itself and
 * only said back), and weather_log, which only says it back, since its
 * feelings already go where person_entity_id finds.
 *
 * Found the way person_entity_id finds it, after every live step: never for
 * a name a live entity has exactly, and only where person_entity_id lands
 * on the entity the alias points at, so a write by name and a feeling by
 * name never part. An entity made later under an old name some other way
 * (POST /api/entities, a rename) keeps that name: the alias never takes it.
 *
 * The lookups by name read it too (Ghost, 5 Oct: graph_look "Nora Hale"
 * said the entity was not found, after the alias was kept): graph_look,
 * graph_walk connections, graph_shape set_salience, edit (no new name),
 * close and reopen, bond_enter (after the exact name, before the prefix
 * guess), episode_recall person and place, mind_search entity, and GET
 * /api/bonds/:name. Each asks only after its own live lookup found
 * nothing, so a name a live entity has always wins and a mind with no
 * alias reads exactly what it did; each reply says where the name went
 * (MERGED_NAME_READ; a store, being a write, MERGED_NAME_ATTACHED).
 * weather_log already found the person through person_entity_id; its read
 * now names that entity the same way. A rename or a delete by that name is
 * refused instead, naming where it went (MERGED_NAME_REFUSED): it acts only
 * on the entity it names. GET /api/relations?entity= filters edges by the
 * names they carry and has nowhere in its bare array to say so: as before.
 */

import type { Env } from "../types";
import { withTx, type Tx } from "./tx";
import { deleteRecorded } from "./removals";
import { type Q, dbOf } from "../db";

export interface MergedName {
  /** The name as the mind wrote it. */
  written: string;
  /** The name merged away, as it was kept (written, or it apart from case and spaces). */
  alias: string;
  /** The entity it was merged into. */
  id: number;
  name: string;
  /** Added by hand (graph_shape alias_add), not kept by a merge: made_by ends in ':alias'. */
  byHand?: boolean;
}

/** What a hand-added alias's made_by ends with: `self:alias`. A merge keeps the bare actor. */
const HAND_ALIAS = ":alias";

/** Another name added by hand: `self` for the mind. */
export const handMadeBy = (actor: string): string => (/^[a-z][a-z0-9_.:-]{0,72}$/.test(actor) ? actor : "unknown") + HAND_ALIAS;

/** `out` with `said` at the end of its first line, the line that names what was read. */
export function onFirstLine(out: string, said: string): string {
  const at = out.indexOf("\n");
  return at < 0 ? `${out}${said}` : `${out.slice(0, at)}${said}${out.slice(at)}`;
}

// The exact alias first, then one apart from case and spaces (0050 steps 4
// and 5), only where person_entity_id lands on its survivor.
const MERGED_SQL = `
  SELECT e.id, e.name, a.name AS alias, a.made_by
  FROM entity_aliases a
  JOIN entities e ON e.id = a.entity_id
  WHERE e.id = person_entity_id($1)
    AND NOT EXISTS (SELECT 1 FROM entities x WHERE x.name = $2)
    AND (a.name = $3
         OR lower(regexp_replace(a.name, '[[:space:]]+', '', 'g')) = lower(regexp_replace($4, '[[:space:]]+', '', 'g')))
  ORDER BY (a.name = $5) DESC, a.name
  LIMIT 1
`;

async function lookup(db: Q, name: string): Promise<MergedName | null> {
  const row = await db.one(MERGED_SQL, [name, name, name, name, name]);
  return row
    ? { written: name, alias: String(row.alias), id: Number(row.id), name: String(row.name), byHand: String(row.made_by).endsWith(HAND_ALIAS) }
    : null;
}

/**
 * The entity `name` was merged into, or null: outside a transaction. A
 * failed lookup only means the name is written as it always was.
 */
export async function mergedInto(env: Env, name: string): Promise<MergedName | null> {
  try {
    return await lookup(dbOf(env), name);
  } catch (e) {
    console.error(`[write] merged-name lookup skipped: ${e instanceof Error ? e.message : e}`);
    return null;
  }
}

/**
 * For a lookup by name that found no live entity: the entity the name was
 * merged into, found again by `find` under that entity's own name. Null
 * when the name was merged nowhere, so the lookup says what it always said;
 * `found` is null where the lookup cannot reach that entity.
 */
export async function viaAlias<T>(
  env: Env, name: string, find: (name: string) => Promise<T | null>,
): Promise<{ found: T | null; merged: MergedName } | null> {
  const merged = await mergedInto(env, name);
  return merged ? { found: await find(merged.name), merged } : null;
}

/** mergedInto inside a transaction: a savepoint, so a failed lookup leaves it usable. */
export async function mergedIntoTx(tx: Tx, name: string): Promise<MergedName | null> {
  try {
    return await tx.savepoint(() => lookup(tx, name));
  } catch (e) {
    console.error(`[write] merged-name lookup skipped: ${e instanceof Error ? e.message : e}`);
    return null;
  }
}

/**
 * The other names kept for an entity (0050): merged away, or added by hand
 * (graph_shape alias_add). The two are the same rows and read the same way
 * above. A failed read is no names: the entity is shown as it always was.
 */
export async function aliasesOf(env: Env, entityId: number): Promise<string[]> {
  try {
    return (await dbOf(env).many(`SELECT name FROM entity_aliases WHERE entity_id = $1 ORDER BY name`, [entityId])).map((r) => String(r.name));
  } catch (e) {
    console.error(`[read] aliases skipped: ${e instanceof Error ? e.message : e}`);
    return [];
  }
}

export type AddAliasResult =
  | { status: "added" | "same" }
  /** The alias is, or reads as (apart from case and spaces), this entity's name. */
  | { status: "is_name"; owner: string }
  /** The alias is already another entity's. */
  | { status: "taken"; owner: string };

/**
 * Keep `alias` as another name for the entity (graph_shape alias_add), the
 * way a merge keeps a name (shared/surgery.ts keepMergedName): the same row,
 * made_by the actor. Refused when the name is a live entity's own (exactly,
 * or apart from case and spaces, where person_entity_id would find that
 * entity first and the alias could never be reached) or another entity's
 * alias; the same alias for the same entity is left as it is.
 */
export async function addAlias(env: Env, entity: { id: number; name: string }, alias: string, actor: string): Promise<AddAliasResult> {
  const madeBy = handMadeBy(actor);
  return withTx(env, async (tx) => {
    const own = await tx.one(
      `SELECT name FROM entities
       WHERE name = $1 OR lower(regexp_replace(name, '[[:space:]]+', '', 'g')) = lower(regexp_replace($2, '[[:space:]]+', '', 'g'))
       ORDER BY (name = $3) DESC LIMIT 1`, [alias, alias, alias]);
    if (own) return { status: "is_name", owner: String(own.name) };
    const kept = await tx.one(`SELECT a.entity_id, e.name FROM entity_aliases a JOIN entities e ON e.id = a.entity_id WHERE a.name = $1`, [alias]);
    if (kept) return Number(kept.entity_id) === entity.id ? { status: "same" } : { status: "taken", owner: String(kept.name) };
    await tx.exec(`INSERT INTO entity_aliases (name, entity_id, made_by) VALUES ($1, $2, $3)`, [alias, entity.id, madeBy]);
    return { status: "added" };
  });
}

/** The entity an alias is kept for, or null. */
export async function aliasOwner(env: Env, alias: string): Promise<{ id: number; name: string } | null> {
  const row = await dbOf(env).one(`SELECT e.id, e.name FROM entity_aliases a JOIN entities e ON e.id = a.entity_id WHERE a.name = $1`, [alias]);
  return row ? { id: Number(row.id), name: String(row.name) } : null;
}

/** Drop one alias, recorded in the removals ledger (0038). How many went: 0 or 1. */
export async function removeAlias(env: Env, alias: string, actor: string): Promise<number> {
  return deleteRecorded(dbOf(env), `DELETE FROM entity_aliases WHERE name = $1`, [alias], { table: "entity_aliases", rowId: null, actor });
}

/** Each name once, as first written. */
export function distinctMerged(found: Array<MergedName | null>): MergedName[] {
  const seen = new Set<string>();
  const out: MergedName[] = [];
  for (const m of found) {
    if (!m || seen.has(m.written)) continue;
    seen.add(m.written);
    out.push(m);
  }
  return out;
}
