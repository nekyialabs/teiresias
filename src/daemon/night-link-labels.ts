/**
 * Labels on night link judgments (sleep wave, docs/sleep/build-plan.md D4).
 *
 * Every pair the night links pass offers has a judgments row (pass links,
 * subject_type pair) whose `cited` names the proposal it became ({"proposal":
 * id}). The mind's answer in ritual_tend is the label beside what the rules
 * said: accepted or rejected. A pair has two ends, so the label is matched
 * by the proposal:
 *   - never by the daemon (a label is a later answer of someone else);
 *   - the first label stands;
 *   - best-effort: any failure keeps no label and changes nothing else.
 */

import type { Env } from "../types";
import { dbOf } from "../db";

export async function labelLinkJudgments(
  env: Env,
  proposalId: number,
  label: "accepted" | "rejected",
  by: string,
): Promise<void> {
  if (!by || by.startsWith("daemon")) return;
  try {
    await dbOf(env).exec(`
      UPDATE judgments SET label = $1, labelled_by = $2, labelled_at = NOW()
      WHERE pass = 'links' AND subject_type IN ('pair', 'memory_pair') AND cited ->> 'proposal' = $3::text
        AND label IS NULL AND call_id IS NOT NULL AND question_key IS NOT NULL
    `, [label, by, String(proposalId)]);
  } catch (e) {
    console.error(`[night links] label ${label} for link proposal #${proposalId} not kept: ${e instanceof Error ? e.message : e}`);
  }
}
