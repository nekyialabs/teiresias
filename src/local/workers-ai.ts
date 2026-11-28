/**
 * Workers AI over REST — the dream engine's voice without a Worker.
 *
 * The daemon composes the manifest dream with `env.WORKERS_AI.run(model, options)`
 * (gpt-oss-120b, llama-3.3 fallback). On the box there is no Workers AI
 * binding, but the same models are reachable at
 *   POST https://api.cloudflare.com/client/v4/accounts/<id>/ai/run/<model>
 * metered per call; one dream a night sits inside the free daily allowance.
 *
 * Needs CF_ACCOUNT_ID + CF_API_TOKEN (Workers AI: Read) in runtime.env. Absent
 * either, `run` throws exactly as the old stub did, and the night keeps its
 * template dream — floor behaviour, never dreamless.
 */

import type { Env } from "../types";

const API = "https://api.cloudflare.com/client/v4/accounts";
const TIMEOUT_MS = 120_000;

export interface WorkersAiRestConfig {
  accountId: string;
  apiToken: string;
}

export function workersAiRestConfig(source: Record<string, string | undefined>): WorkersAiRestConfig | null {
  const accountId = source.CF_ACCOUNT_ID?.trim();
  const apiToken = source.CF_API_TOKEN?.trim();
  return accountId && apiToken ? { accountId, apiToken } : null;
}

/** Authentication, envelope errors and abort cleanup. */
async function requestWorkersAi(
  config: WorkersAiRestConfig,
  model: string,
  path: string,
  input: unknown,
  timeoutMs: number,
  callerSignal?: AbortSignal,
): Promise<unknown> {
  callerSignal?.throwIfAborted();
  const controller = new AbortController();
  // AbortSignal.any needs Node >= 20.3 (engines say 22).
  const signal = callerSignal ? AbortSignal.any([controller.signal, callerSignal]) : controller.signal;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${API}/${config.accountId}/ai/run${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${config.apiToken}`, "Content-Type": "application/json" },
      body: JSON.stringify(input),
      signal,
    });
    // A gateway error page is not JSON: the status then speaks for it.
    const payload = (await response.json().catch(() => ({}))) as {
      success?: boolean;
      result?: unknown;
      errors?: Array<{ code?: number; message?: string }>;
    };
    if (!response.ok || payload.success === false) {
      const detail = payload.errors?.map((e) => `${e.code ?? ""} ${e.message ?? ""}`.trim()).join("; ") || `HTTP ${response.status}`;
      // The status travels with the error: the embedder's breaker opens on a 5xx, not on a refusal.
      throw Object.assign(new Error(`Workers AI ${model}: ${detail}`), { status: response.status });
    }
    // The binding returns the bare result; the REST envelope wraps it.
    return payload.result;
  } finally {
    clearTimeout(timer);
  }
}

export function createRestWorkersAi(config: WorkersAiRestConfig | null): Env["WORKERS_AI"] {
  return {
    async run(model: string, options: Record<string, unknown>, request?: { signal?: AbortSignal }): Promise<unknown> {
      if (!config) throw new Error("Workers AI is not configured in the local Mind runtime (CF_ACCOUNT_ID / CF_API_TOKEN)");
      // The id is spliced into the URL path beside the bearer token, so "." and "/" are allowed
      // (real ids are @cf/org/name-1.2) but "..", "//" and a lone "." segment are not: no
      // dot-segment may climb out of /ai/run to another account path.
      if (!/^@[a-z0-9-]+\/[A-Za-z0-9._/-]+$/.test(model) || model.includes("..") || model.includes("//") || /\/\.(\/|$)/.test(model)) throw new Error(`Refusing malformed Workers AI model id: ${model}`);
      return requestWorkersAi(config, model, `/${model}`, options, TIMEOUT_MS, request?.signal);
    },
  };
}

