/**
 * The one place an observation's vector is built: text, id and metadata.
 * mind_write and the daemon's embedding backfill both call this, so a
 * backfilled row is indistinguishable from one written at creation time.
 */

import { modelOfVector } from "./embedding-models";
import type { Env } from "../types";
import { getEmbedding } from "./mind-helpers";
import { dbOf } from "../db";
import { vectorUpsert } from "../vectors";

export type EmbedFn = (env: Env, text: string) => Promise<number[]>;

export interface ObservationVectorInput {
  entityId: number | string;
  observationId: number | string;
  entityName: string;
  content: string;
  context: string;
  weight: string;
  certainty: string;
  source: string;
  addedAt: string;
}

/** Vector id for an observation — also what surgery.ts deletes by. */
export function observationVectorId(entityId: number | string, observationId: number | string): string {
  return `obs-${entityId}-${observationId}`;
}

/** Embed and upsert. Throws on failure; callers decide whether that is fatal. */
export async function upsertObservationVector(
  env: Env,
  obs: ObservationVectorInput,
  embed: EmbedFn = getEmbedding
): Promise<void> {
  const embedding = await embed(env, observationVectorText(obs));
  await vectorUpsert(dbOf(env), [observationVectorItem(obs, embedding)]);
}

/** What an observation's vector embeds: the entity name leads the content. */
export function observationVectorText(obs: Pick<ObservationVectorInput, "entityName" | "content">): string {
  return `${obs.entityName}: ${obs.content}`;
}

/** The upsert item for an already-computed embedding. */
export function observationVectorItem(obs: ObservationVectorInput, embedding: number[]) {
  return {
    id: observationVectorId(obs.entityId, obs.observationId),
    values: embedding,
    model: modelOfVector(embedding),
    metadata: {
      source: "observation", entity: obs.entityName, content: obs.content, context: obs.context,
      weight: obs.weight, certainty: obs.certainty,
      observation_source: obs.source, added_at: obs.addedAt
    }
  };
}

/**
 * After an entity rename or merge, the entity's observation vectors still
 * embed the old name ("{old}: {content}") and carry it in metadata.entity.
 *
 * One statement: metadata.entity takes the new name at once (search shows
 * the right label immediately) and the vector is flagged `reembed`, which
 * the daemon backfill works through at its per-tick cap. The old vector
 * stays in place until its replacement lands: the content dominates the
 * embedding, so the observation stays findable the whole time, and a rename
 * of a 300-observation entity costs no burst of embeds and no gap in search.
 *
 * Only vectors whose metadata.entity differs from the new name are touched,
 * so on a merge the survivor's own observations are left alone.
 */
export async function markEntityObservationsForReembed(env: Env, entityId: number, newName: string): Promise<number> {
  const r = await dbOf(env).exec(`
    UPDATE embeddings
    SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('entity', $1::text, 'reembed', true)
    WHERE source_type = 'observation'
      AND source_id IN (SELECT id FROM observations WHERE entity_id = $2)
      AND (metadata->>'entity') IS DISTINCT FROM $3::text
  `, [newName, entityId, newName]);
  return Number(r || 0);
}
