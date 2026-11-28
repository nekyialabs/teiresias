/**
 * The daemon's text voice on Cloudflare Workers AI (Phase 6 b2, Ghost).
 *
 * Reflection and consolidation used to call Google Gemini
 * (gemini-2.5-flash-lite). They now ask the same voices as the dream
 * (gpt-oss-120b, then llama-3.3-70b), through env.WORKERS_AI.run, which the local
 * server fills with the REST client in src/local/workers-ai.ts (Workers AI is
 * called over REST; there is no Worker binding). GENERATION is on
 * Cloudflare Workers AI; the text they write is embedded like any new row,
 * under external_embedding, by the mind's own provider (Workers AI for every
 * mind since 11 Oct 2026; shared/mind-helpers.ts getEmbedding).
 *
 * The answer goes through the dream's extractModelText(), so a harmony
 * transcript (gpt-oss's analysis channel) is never stored as the reading,
 * and through the dream's degenerate-text check (degenerateTextReason), so a
 * runaway '!' is never stored as one either: a rejected answer is a failed
 * call, and the next voice is asked. Each call has a deadline (TEXT_TIMEOUT_MS).
 *
 * No silent fallback to Gemini: if both voices fail or say nothing usable,
 * this throws, and the pass writes nothing that tick. A missing reflection
 * is honest; a quiet second outside party is not.
 */

import type { Env } from "../types";
import { GENERATION_TIMEOUT_MS, withTimeout } from "../shared/with-timeout";
import { DREAM_MODEL_FALLBACK, DREAM_MODEL_PRIMARY, MODEL_MAX_TOKENS, degenerateTextReason, extractModelText } from "./dream-compose";
import type { GenerateText } from "./consolidation";

/** The voices, in order. Shared with the dream on purpose: one list to read in leaves.ts. */
export const TEXT_MODELS: readonly string[] = [DREAM_MODEL_PRIMARY, DREAM_MODEL_FALLBACK];

/**
 * Short and steady: a reading, not a dream. The answer is short, but the budget
 * is the dream's (MODEL_MAX_TOKENS): gpt-oss's reasoning counts against it, and
 * at 1024 the primary could spend it all thinking and always fall to llama.
 */
const TEXT_OPTIONS = { max_tokens: MODEL_MAX_TOKENS, temperature: 0.3 } as const;

/**
 * How long one voice has to answer before the next is tried: the cap the
 * Gemini call had (src/shared/with-timeout.ts, GENERATION_TIMEOUT_MS). The box's REST
 * stand-in would wait 120 s per call (src/local/workers-ai.ts), and a tick
 * asks up to a handful of times. A call that runs over is a failed call; its abort signal is passed to the
 * local REST stand-in so the request ends before the next voice is tried.
 */
export const TEXT_TIMEOUT_MS = GENERATION_TIMEOUT_MS;

export interface TextAnswer {
  text: string;
  /** The model that gave it. */
  model: string;
}

/**
 * Ask each voice in turn; the first usable answer wins, with the model that
 * gave it. A call that throws or runs over `timeoutMs`, text that is no text
 * once cleaned, and text that is degenerate (degenerateTextReason: a runaway
 * "!", a few symbols, a fragment) are all failed calls: the next voice. Throws
 * (naming every failure, never quoting a word of the text) when none gives
 * usable text.
 */
export async function workersAiText(
  env: Env,
  prompt: string,
  { timeoutMs = TEXT_TIMEOUT_MS }: { timeoutMs?: number } = {},
): Promise<TextAnswer> {
  const failures: string[] = [];
  for (const model of TEXT_MODELS) {
    const controller = new AbortController();
    try {
      const result = (await withTimeout(
        // The signal is honoured: the REST client in src/local/workers-ai.ts cancels its request when it aborts.
        env.WORKERS_AI.run(model, { messages: [{ role: "user", content: prompt }], ...TEXT_OPTIONS }, { signal: controller.signal }),
        timeoutMs,
        `Workers AI ${model}`,
        controller,
      )) as Record<string, unknown>;
      const text = extractModelText(result);
      if (!text) {
        failures.push(`${model}: no usable text`);
        continue;
      }
      const degenerate = degenerateTextReason(text);
      if (degenerate) {
        // The reason and the length, never the text.
        console.error(`[text-model] ${model} returned degenerate text (${degenerate}; ${text.length} chars) — trying next voice`);
        failures.push(`${model}: degenerate text (${degenerate}; ${text.length} chars)`);
        continue;
      }
      return { text, model };
    } catch (e) {
      failures.push(`${model}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  throw new Error(`Workers AI text: no voice answered (${failures.join("; ")})`);
}

/** The GenerateText the daemon's text passes use by default. */
export const workersAiGenerate: GenerateText = (env, prompt) => workersAiText(env, prompt);
