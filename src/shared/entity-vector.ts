/**
 * An entity's own vector (entity-{id}) after an edit. graph_shape's edit
 * always re-vectorized; HTTP PUT /api/entities/:id never did, so a rename
 * there left the old name in the entity vector. Both call this now. The
 * daemon's embedding backfill builds the same vector for an entity that has
 * none (entityVectorText / entityVectorItem), so a backfilled row is the one
 * an edit would have written.
 */

import { modelOfVector } from "./embedding-models";
import type { Env } from "../types";
import { getEmbedding } from "./mind-helpers";
import type { EmbedFn } from "./observation-vector";
import { dbOf } from "../db";
import { vectorUpsert } from "../vectors";

export interface EntityVectorInput {
  id: number;
  name: string;
  entity_type: string;
  primary_context: string;
}

/** What an entity's vector embeds. */
export function entityVectorText(entity: Pick<EntityVectorInput, "name" | "entity_type" | "primary_context">): string {
  return `${entity.name} is a ${entity.entity_type}. Primary context: ${entity.primary_context}`;
}

/** The upsert item for an already-computed embedding. */
export function entityVectorItem(entity: EntityVectorInput, embedding: number[], updatedAt: string = new Date().toISOString()) {
  return {
    id: `entity-${entity.id}`,
    values: embedding,
    model: modelOfVector(embedding),
    metadata: {
      source: "entity",
      name: entity.name,
      entity_type: entity.entity_type,
      context: entity.primary_context,
      updated_at: updatedAt
    }
  };
}

export async function upsertEntityVector(
  env: Env,
  entity: EntityVectorInput,
  embed: EmbedFn = getEmbedding
): Promise<void> {
  const entityEmbedding = await embed(env, entityVectorText(entity));
  await vectorUpsert(dbOf(env), [entityVectorItem(entity, entityEmbedding)]);
}
