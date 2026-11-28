/**
 * The embedding model the Mind ships with, and the one per-mind setting that
 * names the provider. Plain constants and tags, so src/vectors.ts (which
 * stamps and filters by model) and the providers (shared/embedding-providers.ts)
 * can both read them without importing each other.
 */

/**
 * Cloudflare Workers AI's EmbeddingGemma (768 dims), through the env.WORKERS_AI
 * binding the Mind also uses for dreams and reflection. The id is the one
 * Workers AI is called with, so the stamp is the model run.
 */
export const WORKERS_EMBEDDING_MODEL = "@cf/google/embeddinggemma-300m";

/**
 * EmbeddingGemma 2, the 300m model's successor on Workers AI (also 768 dims; Cloudflare plans to retire the 300m model on
 * 20 Nov 2026). Its own space: a vector of one is never compared with a vector of the other.
 */
export const GEMMA2_EMBEDDING_MODEL = "@cf/google/embeddinggemma-2";

/** The width of every vector: embeddings.embedding is vector(768). A provider of another width does not fit the database (docs/embedders.md). */
export const EMBEDDING_DIMENSIONS = 768;

/** Provider setting: the exact JSON string naming a provider in the registry (shared/embedding-providers.ts); absent means the default. */
export const EMBEDDING_PROVIDER_KEY = "embedding_provider";

/**
 * SQL admitting only the rows of one model's space, for raw queries on
 * embeddings: the stamp equals the model. `parameter` is the bound placeholder
 * ("$4", say). A row with no stamp is of no space and is never compared.
 */
export function modelSpaceSql(column: string, parameter: string): string {
  return `${column} = ${parameter}`;
}

// A vector carries the model that made it. getEmbedding, getQueryEmbedding and
// the image path tag what they return, and every upsert names the tagged
// model (VectorUpsertItem.model), so a stamp is the truth about the vector
// and not a guess made later from a setting that may since have moved. A
// WeakMap, so the numbers stay a plain number[] for every caller.
const modelsOfVectors = new WeakMap<object, string>();

/** Record which model made `vector`; returns it. */
export function tagVector<T extends number[]>(vector: T, model: string): T {
  modelsOfVectors.set(vector, model);
  return vector;
}

/** The model a provider made `vector` with, or undefined for one no provider made. */
export function vectorModel(vector: readonly number[]): string | undefined {
  return modelsOfVectors.get(vector);
}

/**
 * The model to stamp for `vector`. Fails closed: a vector no provider tagged
 * has no known model, and guessing one would stamp it into the wrong space. The tag lives on the array
 * object, so a COPY (slice, spread, map, JSON round trip) loses it and must
 * be re-tagged (tagVector) by whoever copied it. Tests tag their fakes with
 * tests/helpers/tag.ts.
 */
export function modelOfVector(vector: readonly number[]): string {
  const model = modelsOfVectors.get(vector);
  if (model === undefined) throw new Error("vector has no model: it was copied after the provider made it");
  return model;
}

// A search result carries the model of the query vector that made it, the same
// way (a WeakMap on the result object, so its shape and every deepEqual on it
// stay what they were). A caller that compares scores against a bar asks
// resultModel for the space those scores are in; a words-only result has none.
const modelsOfResults = new WeakMap<object, string>();

/** Record which model's query vector produced `result` (a no-op for an untagged vector); returns it. */
export function tagResult<T extends object>(result: T, model: string | undefined): T {
  if (model !== undefined && typeof result === "object" && result !== null) modelsOfResults.set(result, model);
  return result;
}

/** The model whose space `result`'s scores are in; undefined for a result no vector made (words only). */
export function resultModel(result: object): string | undefined {
  return modelsOfResults.get(result);
}
