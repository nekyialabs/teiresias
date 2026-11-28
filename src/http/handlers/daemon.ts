/**
 * Daemon-facing HTTP handlers — manual triggers for the cron-scheduled
 * `processSubconscious` and `processDream`.
 */

import type { Env } from "../../types";
import { jsonResponse } from "../response";
import { processSubconscious } from "../../daemon";
import { processDream } from "../../daemon/dream-processing";
import { dbOf } from "../../db";

export async function handleApiProcess(env: Env): Promise<Response> {
  // processSubconscious takes the mind's tick lock; if the daemon (or another
  // manual trigger) is mid-tick, say so rather than claim a run that didn't happen.
  const { ran } = await processSubconscious(env);
  return jsonResponse({ status: ran ? "processed" : "skipped", timestamp: new Date().toISOString() });
}

/**
 * Manual dream trigger. Honest about what happened (Hale finding, 2026-07-11):
 * the old handler returned "the most recent dream ever" with status:ok even
 * when the date-gate meant nothing was generated. Now the outcome is explicit,
 * and ?regen=1 deliberately re-dreams tonight (deletes today's row + vector).
 */
export async function handleApiDream(request: Request, env: Env): Promise<Response> {
  try {
    const regen = new URL(request.url).searchParams.get("regen") === "1";
    const outcome = await processDream(env, true, undefined, regen);
    if (!outcome.generated) {
      return jsonResponse({ status: "not-generated", reason: outcome.reason });
    }
    const dream = await dbOf(env).one('SELECT id, dream_date, content, emotional_seed, recurring_dream_id, recurrence_count, composed_by FROM dreams WHERE id = $1', [outcome.dreamId]);
    return jsonResponse({ status: "generated", regenerated: regen, dream });
  } catch (e) {
    // The cause is in the server log, not in the answer: it can carry SQL or a model's reply.
    console.error(`[api] dream failed: ${e instanceof Error ? e.message : String(e)}`);
    return jsonResponse({ status: "error", error: "The dream could not be made; the cause is in the server log." }, 500);
  }
}
