/**
 * Relations through the write layer. Moved out of tools/mind/write.ts
 * (mind_write type='relation') in phase 3 step 4.
 *
 * The name columns are still what the row is written with; 0028's sync
 * trigger fills from_entity_id / to_entity_id from them on the way in. The
 * existence check and the insert share one transaction, with the two
 * entities locked FOR SHARE, so an entity deleted between them can no longer
 * leave an edge to nothing.
 *
 * A name no entity has that was merged away into one (0050) is that entity
 * (memory/aliases.ts; review R5B-1): the edge is written with its name, and
 * the result says which names went where. Only where the names are checked
 * (mind_write); POST /api/relations writes the names it is given.
 */

import type { Env } from "../types";
import { provenanceColumns, type WriteContext } from "./context";
import { deleteRecorded } from "./removals";
import { withTx } from "./tx";
import { takeReceipt } from "./receipts";
import { distinctMerged, mergedIntoTx, type MergedName } from "./aliases";
import { dbOf, type Q, marks } from "../db";

export interface RelationInput {
  from: string;
  to: string;
  type: string;
  fromContext?: unknown;
  toContext?: unknown;
  storeIn?: unknown;
  /** When it held (memory/when.ts readHappened). Left out, the columns are not written. */
  happenedAt?: Date | null;
  happenedUntil?: Date | null;
  happenedPrecision?: string | null;
}

export type WriteRelationResult =
  /** from and to: the names the edge was written with; merged: the names
   *  written that were merged away, and where they went (empty for none). */
  | { status: "created"; id: number; from: string; to: string; merged: MergedName[] }
  /** relations key entities by name; an unchecked insert quietly mints an
   *  edge to nothing (hygiene audit #9). These names match no entity. */
  | { status: "missing"; absent: string[] };

/**
 * The one INSERT INTO relations, on a transaction's handle: the edge with the
 * writer's provenance. A context left out is 'default'. Resolves to the new
 * row's id. mind_write and the tend accept of a relation proposal both write
 * through it.
 */
export async function insertRelation(tx: Q, ctx: WriteContext, row: RelationInput): Promise<number> {
  const prov = provenanceColumns(ctx);
  const columns = ["from_entity", "to_entity", "relation_type", "from_context", "to_context", "store_in", ...prov.columns];
  const values: unknown[] = [
    row.from, row.to, row.type,
    row.fromContext || "default", row.toContext || "default", row.storeIn || "default",
    ...prov.values,
  ];
  if (row.happenedAt) {
    columns.push("happened_at", "happened_until", "happened_precision");
    values.push(row.happenedAt, row.happenedUntil ?? null, row.happenedPrecision ?? "day");
  }
  const inserted = await tx.one<{ id: number }>(
    `INSERT INTO relations (${columns.join(", ")}) VALUES (${marks(columns.length)}) RETURNING id`,
    values,
  );
  return Number(inserted?.id ?? 0);
}

/**
 * opts.checkEntities (default true) refuses an edge whose names match no
 * entity. POST /api/relations never checked and passes false, so its
 * behaviour is unchanged; an edge to a name no entity has yet is linked by
 * 0028's attach step if that entity arrives later.
 */
export async function writeRelation(
  env: Env,
  ctx: WriteContext,
  input: RelationInput,
  opts: { checkEntities?: boolean } = {}
): Promise<WriteRelationResult> {
  return withTx(env, async (tx) => {
    let from = input.from;
    let to = input.to;
    let merged: MergedName[] = [];
    if (opts.checkEntities ?? true) {
      const lockNames = async (names: string[]) => {
        const found = await tx.many(`SELECT name FROM entities WHERE name IN ($1, $2) FOR SHARE`, [names[0], names[1]]);
        const known = new Set(found.map((r) => r.name as string));
        return [...new Set(names)].filter((n) => !known.has(n));
      };
      let absent = await lockNames([from, to]);
      if (absent.length) {
        // A name merged away is the entity it went into; the rest stay missing.
        // One after another: each lookup is a savepoint on this one client.
        const found: Array<MergedName | null> = [];
        for (const n of absent) found.push(await mergedIntoTx(tx, n));
        merged = distinctMerged(found);
        const into = (n: string) => merged.find((m) => m.written === n)?.name ?? n;
        if (merged.length) {
          from = into(from);
          to = into(to);
          absent = (await lockNames([from, to])).map((n) => merged.find((m) => m.name === n)?.written ?? n);
        }
      }
      if (absent.length) return { status: "missing", absent };
    }

    // The call's write receipt, once the edge is going to be written (memory/receipts.ts).
    await takeReceipt(tx);
    const id = await insertRelation(tx, ctx, { from, to, type: input.type, fromContext: input.fromContext, toContext: input.toContext, storeIn: input.storeIn,
      happenedAt: input.happenedAt, happenedUntil: input.happenedUntil, happenedPrecision: input.happenedPrecision });
    return { status: "created", id, from, to, merged };
  });
}

/** A relation by id, with its date as stored; null when there is none. */
export async function readRelation(env: Env, relationId: number) {
  const r = await dbOf(env).one(
    `SELECT id, from_entity, to_entity, from_entity_id, to_entity_id, relation_type, happened_at, happened_until, happened_precision
     FROM relations WHERE id = $1`, [relationId]);
  return r as {
    id: number; from_entity: string; to_entity: string; from_entity_id: number | null; to_entity_id: number | null;
    relation_type: string; happened_at: Date | null; happened_until: Date | null; happened_precision: string | null;
  } | null;
}

/** graph_shape relation_date: set (or, with nulls, clear) the date of an existing relation. */
export async function setRelationDate(env: Env, relationId: number, date: { at: Date | null; until: Date | null; precision: string | null }): Promise<void> {
  await dbOf(env).exec(
    `UPDATE relations SET happened_at = $1, happened_until = $2, happened_precision = $3 WHERE id = $4`,
    [date.at, date.until, date.precision, relationId]);
}

/** PUT /api/relations/:id: change the relation's type. Provenance is how the edge was known, left as it is. */
export async function updateRelationType(env: Env, relationId: number, relationType: unknown): Promise<void> {
  await dbOf(env).exec("UPDATE relations SET relation_type = $1 WHERE id = $2", [relationType, relationId]);
}

/** DELETE /api/relations/:id, recorded in the removals ledger (0038) by `actor`. */
export async function deleteRelation(env: Env, relationId: number, actor: string): Promise<void> {
  await deleteRecorded(dbOf(env), "DELETE FROM relations WHERE id = $1", [relationId], { table: "relations", rowId: relationId, actor });
}
