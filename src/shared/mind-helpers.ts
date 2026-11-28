/**
 * Cross-cutting helpers used by many MCP tool handlers:
 *  - `getEmbedding` — embed a document with the mind's embedding provider
 *    (Workers AI EmbeddingGemma 2 unless its mind_settings name another registered one; see embeddingProviderFor)
 *  - `getQueryEmbedding` — the same for a query, through a small LRU cache (search only)
 *  - `searchVectors` — embed a query then hit the vector index
 *  - `searchHybrid` — vector + full-text search, fused (mind_search, /api/search)
 */

import type { Env } from "../types";
import { mindSlugOf } from "../minds/names";
import { type VectorMatch, type VectorQueryFilter, type VectorQueryOptions, vectorLexical, vectorSearch } from "../vectors";
import { KeptHome, isKeptHome, readExternal } from "./leaves";
import { QUERY_EMBEDDING_CACHE_SIZE } from "./constants";
import { fuseRankings } from "./hybrid-search";
import { tagResult, tagVector, vectorModel } from "./embedding-models";
import { DEFAULT_EMBEDDING_PROVIDER, EMBEDDING_PROVIDERS, isEmbedOutage, workersProvider, type EmbeddingProvider, type EmbeddingProviderName } from "./embedding-providers";
import { EmbedBudgetExhausted } from "./embed-budget";
import { readEmbeddingProviderName } from "./mind-settings";
import { MEANING_SEARCH_DOWN, MEANING_SEARCH_KEPT_HOME } from "../voice/common";
import { dbOf } from "../db";

export type { EmbeddingProvider, EmbeddingTask } from "./embedding-providers";

type Embedder = (env: Env, text: string) => Promise<number[]>;

/**
 * The provider this mind embeds with: the one its embedding_provider names in
 * the registry (EMBEDDING_PROVIDERS), Workers AI when it has none. An unknown
 * stored value refuses embedding (InvalidEmbeddingProvider).
 * Kept for 60 s per mind (readEmbeddingProviderName); any other failure to read
 * it is thrown, so the caller's embed fails rather than the mind quietly
 * changing space.
 */
export async function embeddingProviderFor(env: Env): Promise<EmbeddingProvider> {
  return EMBEDDING_PROVIDERS[await readEmbeddingProviderName(env)];
}

/**
 * Swap the embedder (tests only - no test may reach the embedding API).
 * The fake embeds one text; it is wrapped as the Workers provider (the model
 * and the registry entry a mind set to "workers" uses) AND as the default
 * provider (a mind with no setting; see setEmbeddingProvidersForTests), stamping the 300m model: the fixtures
 * of the suite are vectors of that space, and a test of the gemma-2 provider or of a
 * mind's move swaps its own providers in with setEmbeddingProvidersForTests.
 * It answers for every mind. Returns a function that restores the real one and
 * empties the query cache.
 */
export function setEmbedderForTests(fake: Embedder): () => void {
  const provider: EmbeddingProvider = { model: workersProvider.model, embed: (env, texts) => Promise.all(texts.map((text) => fake(env, text))) };
  return setEmbeddingProvidersForTests({ workers: provider });
}

/**
 * Swap, or add, providers in the registry (tests only). Returns the restore function, which also empties the query cache.
 * A fake given for "workers" and none for the default also stands in for the default (a mind with no setting), as it did when
 * "workers" WAS the default: the suite's fixtures are vectors of the 300m space. A test that wants the real default, or a fake
 * of its own, names DEFAULT_EMBEDDING_PROVIDER ("workers-gemma-2") itself.
 */
export function setEmbeddingProvidersForTests(fakes: Partial<Record<EmbeddingProviderName, EmbeddingProvider>>): () => void {
  const was = { ...EMBEDDING_PROVIDERS };
  Object.assign(EMBEDDING_PROVIDERS, fakes.workers && !(DEFAULT_EMBEDDING_PROVIDER in fakes) ? { ...fakes, [DEFAULT_EMBEDDING_PROVIDER]: fakes.workers } : fakes);
  queryEmbeddingCache.clear();
  pendingQueryEmbeddings.clear();
  return () => {
    for (const name of Object.keys(EMBEDDING_PROVIDERS)) delete EMBEDDING_PROVIDERS[name];
    Object.assign(EMBEDDING_PROVIDERS, was);
    queryEmbeddingCache.clear();
    pendingQueryEmbeddings.clear();
  };
}

// An embedding failure is marked, not wrapped: the error a caller sees is the
// same object as before, and isEmbedFailure() can tell it apart from a
// database error further down (tool_log's err class 'embed_unavailable').
const EMBED_FAILURE = Symbol.for("teiresias.embed-unavailable");

function markEmbedFailure(e: unknown): unknown {
  const error = e instanceof Error ? e : new Error(String(e));
  (error as unknown as Record<symbol, boolean>)[EMBED_FAILURE] = true;
  return error;
}

/** True when this error came from the embedder (getEmbedding / getQueryEmbedding). */
export function isEmbedFailure(e: unknown): boolean {
  return typeof e === "object" && e !== null && (e as Record<symbol, unknown>)[EMBED_FAILURE] === true;
}

/**
 * Review item 15: with mind_settings.external_embedding off for this mind,
 * nothing is sent out to be embedded. Read fresh per call; throws KeptHome,
 * marked as an embed failure, so callers degrade as they do with the embedder down.
 */
async function keepHomeUnlessAllowed(env: Env, what: string): Promise<void> {
  if (!(await readExternal(env, "external_embedding"))) throw markEmbedFailure(new KeptHome(what));
}

/** Embed a document (a thing to be stored and found) with this mind's provider. */
export async function getEmbedding(env: Env, text: string): Promise<number[]> {
  await keepHomeUnlessAllowed(env, "embedding");
  try {
    const provider = await embeddingProviderFor(env);
    // The vector carries the model that made it, to the upsert that stamps it.
    return tagVector((await provider.embed(env, [text], "document"))[0], provider.model);
  } catch (e) {
    throw markEmbedFailure(e);
  }
}

/**
 * Embed several documents with this mind's provider in ONE provider call (the
 * provider batches inside it), each vector tagged with the model that made it.
 * The same gate and failure marking as getEmbedding. For the re-embed, which
 * would otherwise send each text as a call of its own.
 */
export async function getEmbeddings(env: Env, texts: string[]): Promise<number[][]> {
  await keepHomeUnlessAllowed(env, "embedding");
  try {
    const provider = await embeddingProviderFor(env);
    const vectors = await provider.embed(env, texts, "document");
    return vectors.map((v) => tagVector(v, provider.model));
  } catch (e) {
    throw markEmbedFailure(e);
  }
}

/**
 * True for an embed failure that retrying text by text cannot help: this mind
 * keeps its embeddings home, Workers AI is down (the shared breaker is open or
 * has just opened), or the tool call has spent its embedding budget.
 */
export function embedRetryHopeless(e: unknown): boolean {
  return isKeptHome(e) || isEmbedOutage(e) || e instanceof EmbedBudgetExhausted;
}

/**
 * Embed several documents in ONE provider call, for a caller that can do without
 * a vector (a write that has already committed its row, or a contradiction check
 * that may be skipped). One slot per text: its vector, or null when it could not
 * be had. Never throws.
 *
 * If the batch fails for a reason that is not an outage (the provider refused or
 * misread one of the texts), each text is tried alone, so one bad text does not
 * cost the others their vectors. When the batch failed because Workers AI is
 * down, this mind keeps its embeddings home, or the call's embedding budget is
 * spent, nothing more is tried: the slots are null at once, and the daemon's
 * backfill adds the vectors later. Same privacy gate as getEmbeddings.
 */
export async function getEmbeddingsOrNull(env: Env, texts: string[]): Promise<Array<number[] | null>> {
  return (await getEmbeddingsOrNullWhy(env, texts)).vectors;
}

/**
 * getEmbeddingsOrNull, and the cause when nothing was embedded: keptHome is true when the slots are null
 * because this mind keeps its embeddings home (external_embedding off), which is its own switch working,
 * not an outage. A writer's reply says which (voice/common.ts KEPT_HOME_NO_VECTOR).
 */
export async function getEmbeddingsOrNullWhy(env: Env, texts: string[]): Promise<{ vectors: Array<number[] | null>; keptHome: boolean }> {
  try {
    return { vectors: await getEmbeddingsPartial(env, texts), keptHome: false };
  } catch (e) {
    return { vectors: texts.map(() => null), keptHome: isKeptHome(e) };
  }
}

/**
 * Several documents in one provider call, and when that call fails for a reason that is not an outage (a server
 * error on one text, a refusal) each text on its own, once: a slot is null for a text that still fails, which
 * is that row's failure and no one else's. Throws when nothing more can be tried (the embedder is down, this
 * mind keeps its embeddings home, the call's budget is spent), so a caller that must stop on an outage can.
 */
export async function getEmbeddingsPartial(env: Env, texts: string[]): Promise<Array<number[] | null>> {
  if (texts.length === 0) return [];
  try {
    return await getEmbeddings(env, texts);
  } catch (e) {
    if (embedRetryHopeless(e)) throw e;
    if (texts.length === 1) return [null];
    const out: Array<number[] | null> = [];
    for (const text of texts) {
      try {
        out.push(await getEmbedding(env, text));
      } catch (single) {
        if (embedRetryHopeless(single)) throw single;
        out.push(null);
      }
    }
    return out;
  }
}

/**
 * An embed function that answers from vectors already made (a batch, by exact text) and embeds
 * anything else as usual. For the writers that embed their texts together first and then hand
 * each row's own sync helper (syncEventVector...) the vector it would otherwise fetch again.
 */
export function embedFromKnown(known: ReadonlyMap<string, number[]>, embed: Embedder = getEmbedding): Embedder {
  return (env, text) => {
    const vector = known.get(text);
    return vector ? Promise.resolve(vector) : embed(env, text);
  };
}

// Search queries repeat (the same question asked again, the daemon walking
// the same cues), and an embedding is a network round-trip. A small LRU in
// process memory — a Map iterates in insertion order, so the first key is
// the least recently used. Keyed on the mind (its connection string, as the
// other per-mind caches are), the provider's model and the exact text, so a
// model change, or a mind moved between providers, never serves a vector from
// the other space, and one mind cannot tell, from a shared in-flight call or a
// hit, that another is embedding the same string. Only for query embeddings:
// what gets stored is always embedded fresh.
const queryEmbeddingCache = new Map<string, number[]>();
// Concurrent readers of the same query share one provider call. Failed calls
// are removed, so the next reader retries rather than keeping an outage.
const pendingQueryEmbeddings = new Map<string, Promise<number[]>>();

export async function getQueryEmbedding(env: Env, text: string): Promise<number[]> {
  await keepHomeUnlessAllowed(env, "query embedding");
  let provider: EmbeddingProvider;
  try {
    provider = await embeddingProviderFor(env);
  } catch (e) {
    throw markEmbedFailure(e);
  }
  // A bare fake env has no connection string and shares the "" mind.
  const key = `${env.POSTGRES?.connectionString ?? ""}\u0000${provider.model}\u0000${text}`;
  const hit = queryEmbeddingCache.get(key);
  if (hit) {
    queryEmbeddingCache.delete(key);
    queryEmbeddingCache.set(key, hit);
    return hit;
  }
  const pending = pendingQueryEmbeddings.get(key);
  if (pending) return pending;
  const request = Promise.resolve().then(() => provider.embed(env, [text], "query"))
    .then((vectors) => tagVector(vectors[0], provider.model))
    .catch((e: unknown) => { throw markEmbedFailure(e); });
  pendingQueryEmbeddings.set(key, request);
  try {
    const vector = await request;
    // A test/provider reset must not let an older in-flight call refill it.
    if (pendingQueryEmbeddings.get(key) === request) {
      queryEmbeddingCache.set(key, vector);
      if (queryEmbeddingCache.size > QUERY_EMBEDDING_CACHE_SIZE) {
        queryEmbeddingCache.delete(queryEmbeddingCache.keys().next().value!);
      }
    }
    return vector;
  } finally {
    if (pendingQueryEmbeddings.get(key) === request) pendingQueryEmbeddings.delete(key);
  }
}

/**
 * Take a query's embedding out of the cache: its vector if it was there, else undefined, and the entry (and any call in flight under
 * it) is gone either way, in one synchronous step, so the text is not held as a key while the caller goes on to read the database.
 * It never calls the provider and never reads the consent switch to do so. For a caller that has just searched with this text (the
 * cue, which weighs a memory's passages with the vector the search used) and must not cost the embedder a second call. A search that
 * kept the text home or found the embedder down left nothing, so this is undefined then. If two callers share a text (two cues with
 * the same message at once), the first to take it gets the vector and the second gets undefined; that caller must do without.
 */
export async function takeQueryEmbedding(env: Env, text: string): Promise<number[] | undefined> {
  try {
    const provider = await embeddingProviderFor(env);
    const key = `${env.POSTGRES?.connectionString ?? ""}\u0000${provider.model}\u0000${text}`;
    const hit = queryEmbeddingCache.get(key);
    queryEmbeddingCache.delete(key);
    pendingQueryEmbeddings.delete(key);
    return hit;
  } catch {
    return undefined;
  }
}

/**
 * Take a query's embedding out of the cache (and out of the in-flight calls), so the text is not held in memory beyond the call that
 * wanted it. For a caller whose text is the person's own message (the cue). Never throws; if the provider cannot be read there is
 * no key to know, and nothing was cached under one.
 */
export async function forgetQueryEmbedding(env: Env, text: string): Promise<void> {
  try {
    const provider = await embeddingProviderFor(env);
    const key = `${env.POSTGRES?.connectionString ?? ""}\u0000${provider.model}\u0000${text}`;
    queryEmbeddingCache.delete(key);
    pendingQueryEmbeddings.delete(key);
  } catch {
    /* nothing was cached */
  }
}

/**
 * Embed several QUERIES in one provider call and leave them in the query cache, so the
 * getQueryEmbedding / searchVectors calls that follow find them there instead of each making a
 * call. For a caller that will walk a known set of texts (the daemon's redolence cues). Only the
 * texts not already cached are sent. Best-effort: a failure leaves the cache as it was and returns
 * false, and the walk then asks for each text itself, as it always did (and fails fast if the
 * embedder is down: the shared breaker). The same privacy gate as getQueryEmbedding.
 */
export async function primeQueryEmbeddings(env: Env, texts: string[]): Promise<boolean> {
  try {
    await keepHomeUnlessAllowed(env, "query embedding");
    const provider = await embeddingProviderFor(env);
    const prefix = `${env.POSTGRES?.connectionString ?? ""}\u0000${provider.model}\u0000`;
    const missing = [...new Set(texts)].filter((text) => !queryEmbeddingCache.has(prefix + text));
    if (missing.length === 0) return true;
    const vectors = await provider.embed(env, missing, "query");
    missing.forEach((text, i) => {
      queryEmbeddingCache.set(prefix + text, tagVector(vectors[i], provider.model));
      if (queryEmbeddingCache.size > QUERY_EMBEDDING_CACHE_SIZE) queryEmbeddingCache.delete(queryEmbeddingCache.keys().next().value!);
    });
    return true;
  } catch {
    return false;
  }
}

/** A words-only result: wordsOnly, and keptHome when it was this mind's choice, not an outage. */
export interface WordsOnlyMark {
  wordsOnly?: true;
  keptHome?: true;
}

/** The one line above a words-only result: kept home, or meaning-search down. */
export function wordsOnlyLine(r: WordsOnlyMark): string {
  return r.keptHome ? MEANING_SEARCH_KEPT_HOME : MEANING_SEARCH_DOWN;
}

/**
 * Every vector query of a mind's memory goes through here. A mind
 * is searched only against rows stamped with its provider's model
 * (embeddings.embedding_model, 0055), so its query is never measured against a
 * vector of another space.
 */
export async function queryVectors(env: Env, embedding: number[], options: VectorQueryOptions) {
  // A failed read of the provider (a blip) is an embed failure too, as in prepareSearch: the
  // callers degrade around it, and it is not a raw database error.
  let ownModel: string | undefined;
  try {
    ownModel = vectorModel(embedding) ?? await ownModelOf(env);
  } catch (e) {
    throw markEmbedFailure(e);
  }
  return queryVectorsWith(env, embedding, options, ownModel);
}

function queryVectorsWith(env: Env, embedding: number[], options: VectorQueryOptions, ownModel: string | undefined) {
  const opts = { ...options, filter: withoutImages(options.filter) };
  return vectorSearch(dbOf(env), embedding, ownModel === undefined ? opts : { ...opts, embeddingModel: ownModel });
}

/**
 * Images are not searched (27 Nov 2026): the image feature is removed until it is rebuilt properly, and the rows
 * and vectors already stored are kept as they are, for that rebuild to bring back. Every vector and word query of a
 * mind's memory leaves them out here, so no reader (search, surfacing, rising, recall) can show one.
 */
export function withoutImages(filter: VectorQueryFilter | undefined): VectorQueryFilter {
  const excluded = filter?.excludeSourceTypes ?? [];
  return { ...(filter ?? {}), excludeSourceTypes: excluded.includes("image") ? excluded : [...excluded, "image"] };
}

/** Every provider searches only its own vector space. */
async function ownModelOf(env: Env): Promise<string> {
  const provider = await embeddingProviderFor(env);
  return provider.model;
}

/**
 * What a search needs before it queries: the query's vector, and the model to
 * filter by. Both are embed-side reads, so a failure of
 * either is an embed failure and the search degrades to words only.
 */
async function prepareSearch(env: Env, query: string): Promise<{ embedding: number[]; ownModel: string | undefined }> {
  const embedding = await getQueryEmbedding(env, query);
  try {
    return { embedding, ownModel: vectorModel(embedding) ?? await ownModelOf(env) };
  } catch (e) {
    throw markEmbedFailure(e);
  }
}

export async function searchVectors(env: Env, query: string, topK: number, filter?: VectorQueryFilter) {
  const embedding = await getQueryEmbedding(env, query);
  // The result remembers the space its scores are in (resultModel), for the bars they are held to.
  return tagResult(await queryVectors(env, embedding, { topK, returnMetadata: "all", ...(filter ? { filter } : {}) }), vectorModel(embedding));
}

/**
 * searchVectors, or, when the query cannot be embedded, the lexical half
 * alone (same filter and topK), marked wordsOnly so the caller can say so.
 * A failure of the vector query itself still throws: only the embedder being
 * down is degraded around. Used by the thread-back readers.
 */
export async function searchVectorsOrWords(env: Env, query: string, topK: number, filter?: VectorQueryFilter): Promise<{ matches: VectorMatch[] } & WordsOnlyMark> {
  let prepared: Awaited<ReturnType<typeof prepareSearch>>;
  try {
    prepared = await prepareSearch(env, query);
  } catch (e) {
    if (!isEmbedFailure(e)) throw e;
    return wordsOnly(env, query, topK, filter, e);
  }
  return tagResult(await queryVectorsWith(env, prepared.embedding, { topK, returnMetadata: "all", ...(filter ? { filter } : {}) }, prepared.ownModel), vectorModel(prepared.embedding));
}

async function wordsOnly(env: Env, query: string, topK: number, filter: VectorQueryFilter | undefined, e: unknown): Promise<{ matches: VectorMatch[] } & WordsOnlyMark> {
  const keptHome = isKeptHome(e);
  // Kept home is the mind's choice, not a failure: nothing to say in the log.
  if (!keptHome) console.error(`[search] ${env.MIND_TENANT_SLUG ?? "?"}: query embedding failed, word matches only this time: ${e instanceof Error ? e.message.slice(0, 200) : "unknown"}`);
  const lexical = await vectorLexical(dbOf(env), query, { topK, mode: "any", filter: withoutImages(filter) });
  // No vector list to fuse with: the lexical order, every score at the floor
  // (0), since there is no cosine to show (see fuseRankings).
  const matches = fuseRankings([], lexical.matches);
  return keptHome ? { matches, wordsOnly: true, keptHome: true } : { matches, wordsOnly: true };
}

/**
 * Vector search and full-text search over the same rows (same filter, topK
 * each), fused into one list (see hybrid-search.ts). An exact name or a rare
 * word is found even when its vector is nowhere near the query's; a query
 * with no lexical hits returns exactly what searchVectors would.
 *
 * When the query cannot be embedded (the embedder is down), the lexical half
 * runs alone and the result carries wordsOnly: true; the caller then shows
 * MEANING_SEARCH_DOWN above what it found (wordsOnlyLine). When this mind
 * keeps its queries home (external_embedding off, review item 15) the same
 * happens with keptHome: true, and the line is MEANING_SEARCH_KEPT_HOME.
 * With the embedder up, the result is exactly what it was, with no wordsOnly key.
 */
export async function searchHybrid(env: Env, query: string, topK: number, filter?: VectorQueryFilter): Promise<{ matches: VectorMatch[] } & WordsOnlyMark> {
  let prepared: Awaited<ReturnType<typeof prepareSearch>>;
  try {
    prepared = await prepareSearch(env, query);
  } catch (e) {
    if (!isEmbedFailure(e)) throw e;
    return wordsOnly(env, query, topK, filter, e);
  }
  const { embedding, ownModel } = prepared;
  // One after the other, not in parallel: the lexical half is a GIN lookup
  // (milliseconds), and sequencing keeps it out of the vector query's
  // transaction on backends that share one session (PGlite in tests).
  const vector = await queryVectorsWith(env, embedding, { topK, returnMetadata: "all", ...(filter ? { filter } : {}) }, ownModel);
  // The lexical half is an addition, never a new way for search to fail: any
  // error there (timeout, dropped connection) degrades to vector-only.
  const lexical = await vectorLexical(dbOf(env), query, { topK, mode: "any", embedding, ...(ownModel === undefined ? {} : { embeddingModel: ownModel }), filter: withoutImages(filter) })
    .catch((e: unknown) => {
      console.error(`[search] lexical half failed, vector-only this time: ${e instanceof Error ? e.message : e}`);
      return { matches: [] };
    });
  return tagResult({ matches: fuseRankings(vector.matches ?? [], lexical.matches) }, vectorModel(embedding));
}

