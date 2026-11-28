/**
 * mind_write type='entity' through the write layer: upsert the entity, embed
 * it, and add its observations. Moved out of tools/mind/write.ts in phase 3
 * step 4. The entity row itself carries no provenance (entities is the graph,
 * not a memory); its observations do.
 *
 * This path has never done contradiction detection or set valid_from, and
 * its observation vectors carry entity_name in their metadata: all kept.
 */

import { modelOfVector } from "../shared/embedding-models";
import type { Env } from "../types";
import { getEmbedding, getEmbeddingsOrNullWhy } from "../shared/mind-helpers";
import { isKeptHome } from "../shared/leaves";
import { upsertEntityVector } from "../shared/entity-vector";
import { markEntityObservationsForReembed } from "../shared/observation-vector";
import { bestEffort } from "../shared/carried-vectors";
import { stampSql, type WriteContext } from "./context";
import { afterObservationCommitted, insertObservation, type ObservationFields } from "./observations";
import { withTx } from "./tx";
import { keptBefore } from "./vocabulary";
import type { MergedName } from "./aliases";
import { resolveEntity } from "./entity-resolve";
import { noteKeptObservations, receiptedWrite, takeReceipt } from "./receipts";
import { dbOf, type Q, param } from "../db";
import { vectorUpsert } from "../vectors";

export interface WriteEntityResult {
  entityId: number | null;
  observationIds: number[];
  vectorizationFailures: number;
  /** True when the vectors are missing because this mind keeps its embeddings home (external_embedding off), not because of an outage. */
  keptHome?: true;
  /** True when an entity written with no observations has no vector because the embedder failed (an outage; not kept home). */
  entityVectorFailed?: true;
  /**
   * When the name was merged away into another entity (0050) and no live
   * entity has it: that name and the entity the write went to, kept as it
   * is (review R5B-1). Null otherwise.
   */
  merged: MergedName | null;
}

export async function writeEntity(
  env: Env,
  ctx: WriteContext,
  input: { name: string; entityType: string; contents: string[]; fields: ObservationFields }
): Promise<WriteEntityResult> {
  const { entityType, contents, fields } = input;
  const context = fields.context;
  // A name merged away is the entity it went into (memory/aliases.ts): the
  // write goes there, its type and context left as they are, as on any
  // entity already kept. A name a live entity has stays that entity.
  const merged = (await resolveEntity(env, input.name, { live: [], alias: true }))?.merged ?? null;
  const name = merged ? merged.name : input.name;

  // Upsert-returning (compass.ts idiom): the DO UPDATE no-op makes RETURNING fire
  // on conflict too, so we get the id in one statement — no read-after-write gap,
  // no concurrent-create race. entities.name is UNIQUE (the baseline).
  // With observations, the upsert runs inside the first one's transaction, so
  // a write the database refuses leaves no new entity behind (the backstop's
  // "Nothing was written." is then true: review 2026-09-29, fidelity lens).
  // A new entity carries the model and session with model_stamp on; one that already exists keeps what it has (the DO UPDATE leaves them alone).
  const stamp = stampSql(ctx.actor, 4);
  const upsert = (db: Q) => db.one(`INSERT INTO entities (name, entity_type, primary_context${stamp.columns}) VALUES ($1, $2, $3${stamp.marks})
     ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name
     RETURNING id, entity_type, primary_context`, [name, entityType, context, ...stamp.values]);

  let entity: Record<string, unknown> | null = contents.length ? null : await upsert(dbOf(env));
  if (!contents.length && !entity) return { entityId: null, observationIds: [], vectorizationFailures: 0, merged };

  const observationIds: number[] = [];
  let vectorizationFailures = 0;
  // The observations' vectors in one embed call, not one each (none can fail the write: a text
  // that could not be embedded is left to the daemon's backfill).
  const { vectors: embeddings, keptHome } = await getEmbeddingsOrNullWhy(env, contents.map((obs) => `${name}: ${obs}`));
  // The entity's own vector: whether its embed was kept home, for the reply when there are no observations.
  let entityKeptHome = false;
  let entityVectorFailed = false;
  for (const [index, obs] of contents.entries()) {
    const known = entity;
    let id: number;
    try {
      const written = await withTx(env, async (tx) => {
        // The call's write receipt, first in the transaction, and the ids kept so far noted on it (memory/receipts.ts).
        await takeReceipt(tx);
        const row = known ?? await upsert(tx);
        const kept = await insertObservation(tx, ctx, row!.id as number, obs, fields);
        await noteKeptObservations(tx, [...observationIds, kept]);
        return { row: row!, id: kept };
      });
      entity = written.row;
      id = written.id;
    } catch (e) {
      throw keptBefore(e, observationIds);
    }
    observationIds.push(id);
    if (observationIds.length === 1) await embedEntity(env, name, entity, entityType, context);
    const entityId = entity.id as number;

    // An archived thing comes back once the first row has landed; startle.
    await afterObservationCommitted(env, entityId, id, obs, fields, observationIds.length === 1);

    const obsId = `obs-${entityId}-${id}`;
    try {
      const embedding = embeddings[index];
      if (!embedding) throw new Error("no embedding (the embedder could not be reached; the backfill will add it)");
      await vectorUpsert(dbOf(env), [{
        id: obsId,
        values: embedding,
        model: modelOfVector(embedding),
        metadata: {
          source: "observation", entity_name: name, entity: name, content: obs, context,
          weight: (fields.weight as string) || "medium", certainty: (fields.certainty as string) || "believed",
          observation_source: (fields.source as string) || "conversation", added_at: new Date().toISOString()
        }
      }]);
    } catch (e) {
      vectorizationFailures++;
      if (!keptHome) console.log(`Failed to vectorize observation ${obsId}: ${e}`);
    }
  }
  if (!contents.length) {
    const fate = await embedEntity(env, name, entity!, entityType, context);
    entityKeptHome = fate === "kept_home";
    entityVectorFailed = fate === "failed";
  }

  const keptHomeAll = contents.length ? keptHome && vectorizationFailures > 0 : entityKeptHome;
  return { entityId: entity!.id as number, observationIds, vectorizationFailures, ...(keptHomeAll ? { keptHome: true as const } : {}), ...(entityVectorFailed ? { entityVectorFailed: true as const } : {}), merged };
}

/**
 * The entity's vector. The vector describes the row as it is. On an
 * existing entity the upsert keeps its type and context, so the text is
 * built from what came back, not from this call: a write that left
 * entity_type out used to re-embed a person as a concept in context default
 * (review 2026-09-29 item 12c). Best-effort, as it always was. Says whether the
 * vector was kept home by the mind's own switch.
 */
async function embedEntity(
  env: Env, name: string, entity: Record<string, unknown>, entityType: string, context: unknown
): Promise<"ok" | "kept_home" | "failed"> {
  const storedType = (entity.entity_type as string | null) || entityType;
  const storedContext = (entity.primary_context as string | null) || context;
  try {
    const entityText = `${name} is a ${storedType}. Context: ${storedContext}`;
    const entityEmbedding = await getEmbedding(env, entityText);
    await vectorUpsert(dbOf(env), [{
      id: `entity-${entity.id as number}`,
      values: entityEmbedding,
      model: modelOfVector(entityEmbedding),
      metadata: { source: "entity", name, entity_type: storedType, context: storedContext, created_at: new Date().toISOString() }
    }]);
    return "ok";
  } catch (e) {
    if (isKeptHome(e)) return "kept_home";
    console.log(`Failed to vectorize entity ${name}: ${e}`);
    return "failed";
  }
}

// ---------------------------------------------------------------------------
// The HTTP entity doors (/api/entities), moved here in phase 3 step 4.
// entities is the graph, not a memory: no provenance columns, so no actor
// is recorded for these.
// ---------------------------------------------------------------------------

/** POST /api/entities: a plain insert (a taken name fails, as it always has). */
export async function createEntity(
  env: Env,
  input: { name: unknown; entityType?: unknown; context?: unknown }
): Promise<number> {
  // With a write receipt in play (receipts.ts) the row is written on a transaction that takes it first: a retried POST is met with the first answer.
  const inserted = await receiptedWrite(env, (db) => db.one<{ id: number }>("INSERT INTO entities (name, entity_type, primary_context) VALUES ($1, $2, $3) RETURNING id", [input.name, input.entityType || "concept", input.context || "default"]));
  return Number(inserted?.id ?? 0);
}

export interface EntityChanges {
  name?: unknown;
  entityType?: unknown;
  context?: unknown;
  salience?: unknown;
}

/**
 * PUT /api/entities/:id: a partial update in one transaction; the relations
 * follow a rename by the entities_propagate_rename trigger. Vectors are
 * refreshed after COMMIT. Returns false when the entity does not exist, and
 * "name_taken" (nothing written) when the new name is another entity's.
 */
export async function updateEntity(env: Env, entityId: number, changes: EntityChanges): Promise<boolean | "name_taken"> {
  const updates: string[] = [];
  const values: unknown[] = [];
  if (changes.name !== undefined) updates.push(`name = ${param(values, changes.name)}`);
  if (changes.entityType !== undefined) updates.push(`entity_type = ${param(values, changes.entityType)}`);
  if (changes.context !== undefined) updates.push(`primary_context = ${param(values, changes.context)}`);
  if (changes.salience !== undefined) updates.push(`salience = ${param(values, changes.salience)}`);

  let taken = false;
  const current = await withTx(env, async (tx) => {
    const row = await tx.one("SELECT id, name, entity_type, primary_context FROM entities WHERE id = $1 FOR UPDATE", [entityId]);
    if (!row || updates.length === 0) return row;
    // A name another entity has is refused before anything is written.
    if (changes.name !== undefined && changes.name !== row.name && await tx.one("SELECT 1 AS taken FROM entities WHERE name = $1 AND id <> $2", [changes.name, entityId])) {
      taken = true;
      return row;
    }

    const sets = [...updates, "updated_at = NOW()"];
    if (changes.salience !== undefined) {
      // A hand choice of salience clears the old husk pass's archived_by marker (0025).
      await tx.exec(`UPDATE entities SET ${sets.join(", ")}, archived_by = NULL WHERE id = $${values.length + 1}`, [...values, entityId]);
    } else {
      await tx.exec(`UPDATE entities SET ${sets.join(", ")} WHERE id = $${values.length + 1}`, [...values, entityId]);
    }

    // Relations follow a rename by the entities_propagate_rename trigger, in the same statement.
    return row;
  }).catch((e) => {
    // A rename racing another onto the same name meets the unique key: the same refusal.
    if (changes.name !== undefined && (e as { code?: string })?.code === "23505") return "taken" as const;
    throw e;
  });

  if (current === "taken" || taken) return "name_taken";
  if (!current) return false;
  if (updates.length === 0) return true;

  if (changes.name && changes.name !== current.name) {
    // Observation vectors embed "{old name}: {content}": relabel them now,
    // re-embed at the daemon backfill's per-tick cap (as graph_shape edit).
    await bestEffort(`Observation re-embed for renamed entity ${entityId}`,
      () => markEntityObservationsForReembed(env, entityId, String(changes.name)));
  }
  // A rename or retype must not leave the old words in entity-{id}. Same
  // helper as graph_shape edit.
  if (changes.name !== undefined || changes.entityType !== undefined || changes.context !== undefined) {
    await bestEffort(`Entity vector for ${entityId}`, () => upsertEntityVector(env, {
      id: entityId,
      name: String(changes.name ?? current.name),
      entity_type: String(changes.entityType ?? current.entity_type),
      primary_context: String(changes.context ?? current.primary_context),
    }));
  }
  return true;
}
