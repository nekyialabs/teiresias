/**
 * The two embedders the harness can run with, and the count of calls each one is asked for.
 *
 *   standin  (default) a deterministic local stand-in (standin-embedder.ts), swapped in through the provider registry
 *            exactly where the tests' fakes go. No network, so it runs in CI and offline.
 *   workers  The real Workers AI embedder, through the same REST door the house uses (src/local/workers-ai.ts). Only
 *            with --embedder workers, only with CF_ACCOUNT_ID and CF_API_TOKEN in the environment, never when CI is
 *            set, and only ever with synthetic text: the life generator makes nothing else. It sends the made-up
 *            memories and questions of the life to Cloudflare, and costs a little of its allowance.
 *
 * Calls are counted where the provider is asked, so the cache that sits in front of query embeddings
 * (shared/mind-helpers.ts) shows as calls NOT made.
 */

import { setEmbeddingProvidersForTests, type EmbeddingProvider } from "../../src/shared/mind-helpers";
import { workersProvider } from "../../src/shared/embedding-providers";
import { createRestWorkersAi, workersAiRestConfig } from "../../src/local/workers-ai";
import type { Env } from "../../src/types";
import { standinVector } from "./standin-embedder";

export type EmbedderKind = "standin" | "workers";

export interface EmbedCounts {
  /** Provider calls, by task. */
  queryCalls: number;
  documentCalls: number;
  /** Texts sent in those calls. */
  queryTexts: number;
  documentTexts: number;
}

export interface Embedder {
  kind: EmbedderKind;
  /** The sentence the report must carry about what this embedder can show. */
  caveat: string;
  /** Put it in place for the env; returns the function that takes it out. */
  install(env: Env): () => void;
  counts(): EmbedCounts;
  /** Forget the counts and empty the query cache, so the next run is counted from nothing. */
  reset(): void;
}

const zero = (): EmbedCounts => ({ queryCalls: 0, documentCalls: 0, queryTexts: 0, documentTexts: 0 });

export const STANDIN_CAVEAT =
  "Stand-in vectors (hashed words) measure the plumbing and the word lane, not real meaning: a paraphrase that shares no word with its answer is invisible to them by construction, and their cosines run lower than the real model's.";

export function standinEmbedder(): Embedder {
  let counts = zero();
  const provider: EmbeddingProvider = {
    model: workersProvider.model,
    async embed(_env, texts, task) {
      if (task === "query") { counts.queryCalls++; counts.queryTexts += texts.length; }
      else { counts.documentCalls++; counts.documentTexts += texts.length; }
      return texts.map((t) => standinVector(t));
    },
  };
  return {
    kind: "standin",
    caveat: STANDIN_CAVEAT,
    install: () => setEmbeddingProvidersForTests({ workers: provider }),
    counts: () => ({ ...counts }),
    reset() {
      counts = zero();
      // Swapping nothing and restoring leaves the registry as it is and empties the query cache (mind-helpers).
      setEmbeddingProvidersForTests({})();
    },
  };
}

export const WORKERS_CAVEAT =
  "Real Workers AI embeddings of synthetic text. The life is made up, but it is plainly worded and keyed to a few made-up names, so it is easier than a real mind's memories; read the numbers as a comparison between settings, not as a promise.";

/** Refuses unless the flag, the credentials and a non-CI environment are all there. */
export function workersEmbedder(source: Record<string, string | undefined> = process.env): Embedder {
  if (source.CI) throw new Error("The Workers AI embedder is never used in CI (CI is set).");
  const config = workersAiRestConfig(source);
  if (!config) throw new Error("The Workers AI embedder needs CF_ACCOUNT_ID and CF_API_TOKEN in the environment.");
  const rest = createRestWorkersAi(config)!;
  let counts = zero();
  return {
    kind: "workers",
    caveat: WORKERS_CAVEAT,
    install(env) {
      // The real provider is left in place; only the door it uses is wrapped, to count the texts that go through it.
      const counted: Env["WORKERS_AI"] = {
        async run(model: string, options: Record<string, unknown>, request?: { signal?: AbortSignal }) {
          const text = Array.isArray(options.text) ? (options.text as string[]) : [];
          const isQuery = text.length > 0 && text.every((t) => t.startsWith("task: search result | query: "));
          if (isQuery) { counts.queryCalls++; counts.queryTexts += text.length; }
          else { counts.documentCalls++; counts.documentTexts += text.length; }
          return rest.run(model, options, request);
        },
      } as Env["WORKERS_AI"];
      (env as { WORKERS_AI?: Env["WORKERS_AI"] }).WORKERS_AI = counted;
      return () => { delete (env as { WORKERS_AI?: unknown }).WORKERS_AI; };
    },
    counts: () => ({ ...counts }),
    reset() {
      counts = zero();
      setEmbeddingProvidersForTests({})();
    },
  };
}

export function makeEmbedder(kind: EmbedderKind): Embedder {
  return kind === "workers" ? workersEmbedder() : standinEmbedder();
}
