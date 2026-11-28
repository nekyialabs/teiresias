import { WORKERS_EMBEDDING_MODEL, tagVector } from "../../src/shared/embedding-models";

/**
 * A model that is not the shipped one: a stand-in for "another space" in tests
 * of same-space refusal and re-embedding. Pair it with a fake provider
 * registered under OTHER_EMBEDDING_PROVIDER (setEmbeddingProvidersForTests).
 */
export const OTHER_EMBEDDING_MODEL = "test-other-embedder";
export const OTHER_EMBEDDING_PROVIDER = "other";

/**
 * Tag a fake vector with the model that "made" it, as a provider does for a
 * real one (modelOfVector throws for an untagged array). The Workers model by
 * default, the model of every vector a test is handed by setEmbedderForTests.
 */
export function tagForTests<T extends number[]>(vector: T, model: string = WORKERS_EMBEDDING_MODEL): T {
  return tagVector(vector, model);
}
