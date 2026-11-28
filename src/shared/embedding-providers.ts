/**
 * Embedding providers. One interface for the places a mind's text can be
 * turned into a vector, and one registry of the providers there are:
 *
 *   workers Cloudflare Workers AI's EmbeddingGemma (@cf/google/embeddinggemma-300m,
 *           768 dims) through the env.WORKERS_AI binding the Mind also uses for dreams:
 *             env.WORKERS_AI.run(model, { text: string[] }) -> { shape, data: number[][] }
 *           it has no server to add the model's task prompts, so this file does
 *           (see workersPrompt). A mind whose setting says "workers" stays on it; Cloudflare retires the model on 20 Nov 2026.
 *   workers-gemma-2 Workers AI's EmbeddingGemma 2 (@cf/google/embeddinggemma-2, 768 dims), the same binding, breaker, budget,
 *           batching and prompts, a different request and answer:
 *             env.WORKERS_AI.run(model, { input: string[] }) -> { data: [{ embedding: number[] }] }
 *           The default: a mind with no embedding_provider setting uses it.
 *
 * Which one a mind uses is chosen per call by shared/mind-helpers.ts
 * (embeddingProviderFor), from its embedding_provider setting; this file only
 * knows how to ask. A failure is thrown, so the callers' fallbacks
 * (lexical-only search, the backfill retrying later) apply.
 *
 * To add your own, see docs/embedders.md (unsupported): implement
 * EmbeddingProvider and add it to EMBEDDING_PROVIDERS.
 */

import type { Env } from "../types";
import { EMBEDDING_DIMENSIONS, GEMMA2_EMBEDDING_MODEL, WORKERS_EMBEDDING_MODEL, tagVector } from "./embedding-models";
import { withTimeout } from "./with-timeout";
import { EmbedBudgetExhausted, embedBudgetLeftMs } from "./embed-budget";

/** What a text is for: stored and found later, or the question asked of what is stored. */
export type EmbeddingTask = "document" | "query";

export interface EmbeddingProvider {
  /** The model id its vectors are stamped with (embeddings.embedding_model). */
  model: string;
  /** One vector per text, in order, EMBEDDING_DIMENSIONS wide. Throws on any failure; never returns fewer vectors than texts. */
  embed(env: Env, texts: string[], task: EmbeddingTask): Promise<number[][]>;
}

/** The name an embedding_provider setting gives a provider (a key of EMBEDDING_PROVIDERS). */
export type EmbeddingProviderName = string;

/** The provider a mind uses when it has no embedding_provider setting. */
export const DEFAULT_EMBEDDING_PROVIDER = "workers-gemma-2";

/** The model id a provider's vectors are stamped with (embeddings.embedding_model). */
export function embeddingModelOf(name: EmbeddingProviderName): string {
  const provider = EMBEDDING_PROVIDERS[name];
  if (!provider) throw new Error(`no embedding provider named "${name}": add it to EMBEDDING_PROVIDERS`);
  return provider.model;
}

/** Texts in order, at most `maxItems` and `maxChars` to a batch; a text over the budget goes alone. */
export function chunkByBudget(texts: readonly string[], maxItems: number, maxChars: number): string[][] {
  const out: string[][] = [];
  let cur: string[] = [];
  let chars = 0;
  for (const t of texts) {
    if (cur.length && (cur.length >= maxItems || chars + t.length > maxChars)) { out.push(cur); cur = []; chars = 0; }
    cur.push(t); chars += t.length;
  }
  if (cur.length) out.push(cur);
  return out;
}

// --- The breaker ---

/**
 * After Workers AI times out or answers with a server error, embedding calls
 * in this process fail at once for this long, instead of each one waiting out
 * its own deadline (15-30 s a call; the tick has 20 minutes in all). A call
 * after the window is let through, and a failure re-opens it. One breaker per
 * process, for the Workers provider: it is the outage of one service.
 */
export const EMBED_BREAKER_OPEN_MS = 60_000;

const EMBED_OUTAGE = Symbol.for("teiresias.embed-outage");
let breakerOpenUntil = 0;

/** Thrown, without a request being sent, while the breaker is open. */
export class EmbedBreakerOpen extends Error {
  constructor(readonly retryInMs: number) {
    // DRAFT (Fable): for Simon
    super(`Embedding is paused for about ${Math.max(1, Math.ceil(retryInMs / 1000))} s after Workers AI failed to answer; nothing was sent. The daemon's backfill will add the vector once it is back.`);
    this.name = "EmbedBreakerOpen";
    (this as unknown as Record<symbol, boolean>)[EMBED_OUTAGE] = true;
  }
}

/** True while embedding calls are failing fast (the breaker is open). */
export function embedBreakerOpen(now: number = Date.now()): boolean {
  return now < breakerOpenUntil;
}

/** Close the breaker (tests; the real one closes by itself after EMBED_BREAKER_OPEN_MS). */
export function resetEmbedBreakerForTests(): void {
  breakerOpenUntil = 0;
}

/** True when this error says Workers AI is down: its timeout or a connection that could not be made (which opened the breaker), or the breaker being open. */
export function isEmbedOutage(e: unknown): boolean {
  return typeof e === "object" && e !== null && (e as Record<symbol, unknown>)[EMBED_OUTAGE] === true;
}

const NETWORK_CODES = new Set(["ECONNRESET", "ECONNREFUSED", "ENOTFOUND", "ETIMEDOUT", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET"]);

/**
 * A timeout, or a connection that could not be made: Workers AI is not answering. A server error (5xx), a
 * refusal (4xx) and a bad answer are not: they answer, and one text that always draws a 5xx must not stop the
 * texts behind it (the backfill orders by age), so the callers that can (getEmbeddingsPartial) try each text of a
 * failed batch on its own, and a text that still fails is that row's failure alone.
 */
function looksLikeOutage(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  if (/timed out after \d+ms/.test(e.message)) return true;
  const code = (e.cause as { code?: unknown } | undefined)?.code ?? (e as { code?: unknown }).code;
  return typeof code === "string" && NETWORK_CODES.has(code);
}

function openBreaker(e: unknown): void {
  breakerOpenUntil = Date.now() + EMBED_BREAKER_OPEN_MS;
  if (typeof e === "object" && e !== null) (e as Record<symbol, boolean>)[EMBED_OUTAGE] = true;
  console.error(`[embeddings] Workers AI did not answer (${e instanceof Error ? e.message : e}); embedding calls fail fast for ${EMBED_BREAKER_OPEN_MS / 1000} s`);
}

// --- Workers AI (EmbeddingGemma) ---

/**
 * Texts to one env.WORKERS_AI.run call. Workers AI takes up to 100 texts to a text
 * embedding request; we send 50, half, so a request stays well inside the
 * limit however the platform counts it, and one slow batch holds the Mind's
 * live queries (which share the binding) for a few seconds at most. Chosen,
 * not measured: Workers AI was not reached from a test or from this change.
 */
export const WORKERS_EMBED_MAX_BATCH = 50;
/**
 * Characters to one call, counted on the prompted text (the task prompt is
 * part of what is sent): 24,000, about 6,000 tokens at ~4 characters a token,
 * three times EmbeddingGemma's 2,048-token window for one text, so a batch is
 * a few full-length texts or many short ones and the request body stays small.
 * No single text is over the budget in practice: each is cut to WORKERS_EMBED_MAX_TEXT_CHARS first.
 */
export const WORKERS_EMBED_MAX_BATCH_CHARS = 24000;
/**
 * Characters of ONE prompted text sent to Workers AI. EmbeddingGemma's window is
 * 2,048 tokens (~8,000 characters at ~4 a token); a longer text is cut here, by
 * us, so a huge row (a journal of 100k characters) neither bloats the request
 * nor leaves the cut to the platform. The prompt is at the front, so it
 * survives. Only the end of a text is lost, which the model would have dropped.
 */
export const WORKERS_EMBED_MAX_TEXT_CHARS = 8000;

let truncationLogged = false;
/** Let the next truncation log again (tests). */
export function resetWorkersTruncationLogForTests(): void {
  truncationLogged = false;
}

/** `prompted` cut to WORKERS_EMBED_MAX_TEXT_CHARS (not through the middle of a surrogate pair); logs once per process, length only. */
export function capWorkersText(prompted: string): string {
  if (prompted.length <= WORKERS_EMBED_MAX_TEXT_CHARS) return prompted;
  if (!truncationLogged) {
    truncationLogged = true;
    console.log(`[embeddings] Workers AI text of ${prompted.length} characters cut to ${WORKERS_EMBED_MAX_TEXT_CHARS} (logged once per process)`);
  }
  const lastKept = prompted.charCodeAt(WORKERS_EMBED_MAX_TEXT_CHARS - 1);
  const end = lastKept >= 0xd800 && lastKept <= 0xdbff ? WORKERS_EMBED_MAX_TEXT_CHARS - 1 : WORKERS_EMBED_MAX_TEXT_CHARS;
  return prompted.slice(0, end);
}

/**
 * Deadlines: a small request has 15 s, a batch of
 * more than 16 texts 30 s, and 0.5 ms a character beyond that (a text is cut to 8,000 characters first, so 4 s of it at most). Workers AI is a hosted GPU, but the call cannot be aborted (the binding takes no
 * signal), so the deadline is what keeps a hung call from holding a tick.
 */
export const WORKERS_EMBED_TIMEOUT_MS = 15000;
export const WORKERS_EMBED_BATCH_TIMEOUT_MS = 30000;
const WORKERS_EMBED_PER_CHAR_MS = 0.5;
/** The deadline for one env.WORKERS_AI.run of these (already prompted) texts. */
export function workersEmbedDeadlineMs(batch: readonly string[]): number {
  const chars = batch.reduce((n, t) => n + t.length, 0);
  const floor = batch.length <= 16 ? WORKERS_EMBED_TIMEOUT_MS : WORKERS_EMBED_BATCH_TIMEOUT_MS;
  return Math.max(floor, Math.ceil(chars * WORKERS_EMBED_PER_CHAR_MS));
}

/**
 * EmbeddingGemma's task prompts. The model was trained with them and scores
 * worse without: a query is asked as a search, a document is stored as a
 * titled text (we have no title, so "none", the model card's own form).
 */
export function workersPrompt(text: string, task: EmbeddingTask): string {
  return task === "query" ? `task: search result | query: ${text}` : `title: none | text: ${text}`;
}

/**
 * Check one env.WORKERS_AI.run answer for `count` texts and return its vectors, each
 * L2-normalised and tagged with the Workers model. Throws on anything else
 * (not {data: number[][]}, the wrong count, a vector not 768 wide or holding
 * a non-number, a zero vector).
 *
 * Normalised whatever the model sent: cosine search and every bar assume unit
 * length, EmbeddingGemma's own pipeline ends in a normalise step so the answer
 * is expected to be unit already, and dividing a unit vector by its length
 * changes it by rounding only. The tag is set on the array that is RETURNED
 * (a tag lives on the array object, so the copy normalising makes is tagged
 * after it is made, never before).
 */
export function checkWorkersAnswer(answer: unknown, count: number): number[][] {
  const data = (answer as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) throw new Error("Workers AI embedder answered without data");
  if (data.length !== count) throw new Error(`Workers AI embedder answered ${data.length} vectors for ${count} texts`);
  return checkVectors(data, WORKERS_EMBEDDING_MODEL);
}

/**
 * Check one env.WORKERS_AI.run answer of EmbeddingGemma 2 for `count` texts: { data: [{ embedding: number[] }, ...] },
 * one object to a text, in order. The same strictness as checkWorkersAnswer, and the bare-array shape of the 300m model
 * ({ data: number[][] }) is refused: an answer in the wrong shape is a failure, not a guess. Normalised and tagged with the gemma-2 model.
 */
export function checkGemma2Answer(answer: unknown, count: number): number[][] {
  const data = (answer as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) throw new Error("Workers AI embedder answered without data");
  if (data.length !== count) throw new Error(`Workers AI embedder answered ${data.length} vectors for ${count} texts`);
  const vectors = data.map((item, i) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) throw new Error(`Workers AI embedder vector ${i} is not an object with an embedding`);
    const { embedding, index } = item as { embedding?: unknown; index?: unknown };
    if (index !== undefined && index !== i) throw new Error(`Workers AI embedder vector ${i} came back out of order`);
    return embedding;
  });
  return checkVectors(vectors, GEMMA2_EMBEDDING_MODEL);
}

/** The vectors of an answer, checked one by one (width, numbers, length), normalised and tagged with `model`. */
function checkVectors(data: readonly unknown[], model: string): number[][] {
  return data.map((v, i) => {
    if (!Array.isArray(v) || v.length !== EMBEDDING_DIMENSIONS) {
      throw new Error(`Workers AI embedder vector ${i} has ${Array.isArray(v) ? v.length : "no"} dimensions, not ${EMBEDDING_DIMENSIONS}`);
    }
    let sum = 0;
    for (const x of v) {
      if (typeof x !== "number" || !Number.isFinite(x)) throw new Error(`Workers AI embedder vector ${i} holds a value that is not a number`);
      sum += x * x;
    }
    const length = Math.sqrt(sum);
    if (!(length > 0) || !Number.isFinite(length)) throw new Error(`Workers AI embedder vector ${i} has no length`);
    return tagVector((v as number[]).map((x) => x / length), model);
  });
}

/**
 * A Workers AI embedding provider: what differs between the models is the request's shape and the answer's, so those
 * are the arguments; the breaker, the budget, the batching, the deadlines, the cut and the prompts are shared.
 */
function workersEmbeddingProvider(model: string, requestOf: (batch: string[]) => Record<string, unknown>, check: (answer: unknown, count: number) => number[][]): EmbeddingProvider {
  return {
  model,
  async embed(env, texts, task) {
    if (!env.WORKERS_AI || typeof env.WORKERS_AI.run !== "function") throw new Error("Workers AI is not available here (no AI binding; on the box CF_ACCOUNT_ID and CF_API_TOKEN)");
    const now = Date.now();
    if (embedBreakerOpen(now)) throw new EmbedBreakerOpen(breakerOpenUntil - now);
    const vectors: number[][] = [];
    const prompted = texts.map((text) => capWorkersText(workersPrompt(text, task)));
    for (const batch of chunkByBudget(prompted, WORKERS_EMBED_MAX_BATCH, WORKERS_EMBED_MAX_BATCH_CHARS)) {
      // A tool call has an overall embedding budget (embed-budget.ts): the request's deadline is the smaller of its
      // own and what is left of the budget. A timeout on its own deadline is an outage. One the budget cut short
      // is too, unless it left the request less than a small request's deadline (WORKERS_EMBED_TIMEOUT_MS): that
      // says the call was short of time, not that Workers AI is down. (A batch of more than 16 has 30 s of its own,
      // and the budget 25: it is the budget that ends it, after at least the 15 s of a small request.)
      const own = workersEmbedDeadlineMs(batch);
      const left = embedBudgetLeftMs();
      if (left !== null && left <= 0) throw new EmbedBudgetExhausted();
      const granted = left === null ? own : Math.min(own, left);
      const shortOfTime = granted < Math.min(own, WORKERS_EMBED_TIMEOUT_MS);
      const controller = new AbortController();
      try {
        const answer = await withTimeout(
          // The signal is honoured: the REST client in src/local/workers-ai.ts cancels its request when it aborts.
          env.WORKERS_AI.run(model, requestOf(batch), { signal: controller.signal }),
          granted,
          "Workers AI getEmbedding",
          controller,
        );
        vectors.push(...check(answer, batch.length));
      } catch (e) {
        if (looksLikeOutage(e) && !shortOfTime) openBreaker(e);
        throw e;
      }
    }
    return vectors;
  },
  };
}

/** The Workers AI provider, EmbeddingGemma 300m. The binding is env.WORKERS_AI, so tests pass a fake env and never reach Cloudflare. */
export const workersProvider: EmbeddingProvider = workersEmbeddingProvider(WORKERS_EMBEDDING_MODEL, (batch) => ({ text: batch }), checkWorkersAnswer);

/** The Workers AI provider for EmbeddingGemma 2: the request is { input: batch }, the answer { data: [{ embedding }] }. No `dimensions` is sent: the default is 768, the width of the database. */
export const workersGemma2Provider: EmbeddingProvider = workersEmbeddingProvider(GEMMA2_EMBEDDING_MODEL, (batch) => ({ input: batch }), checkGemma2Answer);

/**
 * Every provider a mind can be set to, by name (mind_settings embedding_provider).
 * `workers-gemma-2` is the default (a mind with no setting); `workers` is the 300m model, for a mind that has not moved.
 */
export const EMBEDDING_PROVIDERS: Record<EmbeddingProviderName, EmbeddingProvider> = { workers: workersProvider, "workers-gemma-2": workersGemma2Provider };

/**
 * Providers whose model the service has retired or will retire: the day it stops answering (YYYY-MM-DD, UTC) and the provider a mind
 * moves to (`teiresias embedder move`, docs/embedders.md "Switching"). A mind is never moved on its own: these only say so, on the Home
 * card, in mind_health, in `teiresias embedder status` and in `teiresias doctor`.
 */
export const RETIRING_EMBEDDING_PROVIDERS: Readonly<Record<EmbeddingProviderName, { model: string; retiresOn: string; moveTo: EmbeddingProviderName }>> = {
  workers: { model: WORKERS_EMBEDDING_MODEL, retiresOn: "2026-11-20", moveTo: DEFAULT_EMBEDDING_PROVIDER },
};

export interface EmbeddingRetirement {
  provider: EmbeddingProviderName;
  model: string;
  retiresOn: string;
  moveTo: EmbeddingProviderName;
  /** True on and after retiresOn: the model no longer answers, so new vectors and search by meaning fail. */
  retired: boolean;
}

/** The retirement of the provider a mind is set to, or null for one that is not retiring (or an unknown name). */
export function retirementOf(name: unknown, now: Date = new Date()): EmbeddingRetirement | null {
  if (typeof name !== "string" || !Object.hasOwn(RETIRING_EMBEDDING_PROVIDERS, name)) return null;
  const r = RETIRING_EMBEDDING_PROVIDERS[name];
  return { provider: name, ...r, retired: now.getTime() >= Date.parse(`${r.retiresOn}T00:00:00Z`) };
}

/** "20 Nov 2026" for a YYYY-MM-DD day. */
export function retirementDay(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}
