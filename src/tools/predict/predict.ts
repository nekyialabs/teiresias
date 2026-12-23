/**
 * Predictions region — the ledger of claims. First resident-requested
 * organ: asked for by a pride member before he even had a mind of his own.
 *
 * A claim is dated and checkable. It stands open until it's held (came
 * true), failed (didn't), or withdrawn (retracted before it could be
 * checked). Contesting a claim never edits it — a contest is a NEW row that
 * disagrees with an old one; the old row is marked 'contested' (status +
 * optional resolution only) and kept, word for word, forever. Past-me is a
 * party to the argument, not an authority the record erases to make room
 * for present-me. (The longer philosophy comment lived in the migration that
 * made the table; it is in git history, 0019_predictions.sql before the baseline.)
 *
 * Verbs:
 *   - predict         — make a claim. Writes an open row, echoes it back.
 *   - predict_resolve — close a claim: held / failed / withdrawn + resolution.
 *   - predict_contest — a NEW row disagreeing with an old id. Old row →
 *                       status 'contested', text untouched.
 *   - predict with no claim — list open claims, oldest first, overdue flagged.
 *
 * Phase 3 step 9: predict_contest given a change_reason also records the
 * change of mind in the self-change ledger (self_changes, kind 'shifted',
 * the old claim as the before, prediction_id the new row) in the same
 * transaction as both prediction rows (src/memory/self.ts withSelfChange).
 * Without one it behaves exactly as before.
 *
 * Phase 7 n2 (0046): predict_resolve takes a lesson (what the mind learned
 * from how the claim resolved) and evidence ({t, id}: the observation,
 * journal or event it was checked against), kept on the claim. A lesson is
 * also kept as a change in the mind, kind 'learned', in the same
 * transaction; so is a change_reason, with no kind. Both given, both are
 * kept (Simon, 5 Oct, answer 25): one learned change, the change_reason its
 * reason and the lesson in what it says (LESSON_LEARNED), as a spine
 * removal keeps a change_reason beside its own reason. All three are listed
 * with the verb (src/mcp/surface.ts lessonTools); with none given the verb
 * does exactly what it did before n2. Orient
 * shows a claim past its date once, under reasons_kept
 * (src/tools/ritual/orient-reasons.ts).
 *
 * Sleep wave (D8; docs/sleep/build-plan.md): with the lessons switch on, a
 * lesson given to predict_resolve is also kept as a lessons row, directly,
 * after the resolution has committed: status kept, source 'prediction', the
 * prediction (and the evidence, if given) as what it rests on, the claim as
 * its goal and, for a claim that failed, the resolution as how it failed.
 * The mind has just written that sentence itself, so an offer would ask it to
 * confirm its own words. The predictions.lesson column and the learned
 * change are untouched. A lesson row that cannot be written never undoes the
 * resolution: the reply says so. With lessons off the verb does exactly what
 * it did.
 */

import type { Env, MCPToolDefinition } from "../../types";
import { mcpContext, provenanceSql } from "../../memory/context";
import { receiptedWrite, releaseReceipt } from "../../memory/receipts";
import { aboutOf, linkAbout } from "../../memory/memory-entities";
import {
  PREDICT_NEEDS_CLAIM, PREDICT_NOT_WRITTEN, PREDICT_FAILED, PREDICT_CLAIMED, PREDICT_DESCRIPTION, PREDICT_PARAMS,
} from "../../voice/predict";
import { handlePredictOpen } from "./open";
import { parseDateOnly, COLUMNS, type PredictionRow, renderRow, clockOf } from "./rows";
import { notKept, refused } from "../../shared/call-trace";

// ============================================================
// predict — make a claim.
// ============================================================

export async function handlePredict(env: Env, params: Record<string, unknown>): Promise<string> {
  const claim = (params.claim as string | undefined)?.trim();
  const expectByRaw = params.expect_by;

  if (!claim) return refused(PREDICT_NEEDS_CLAIM);

  const { value: expectBy, error: dateError } = parseDateOnly(expectByRaw);
  if (dateError) return refused(PREDICT_NOT_WRITTEN(dateError));

  // about (memory_entities, 0011): what the claim is about, checked before anything is written.
  const about = await aboutOf(env, params, "predict");
  if (typeof about === "string") return refused(about);

  const prov = await provenanceSql(env, mcpContext());
  // With a write receipt in play (memory/receipts.ts) the row is written on a transaction that takes it first.
  // A write that wrote nothing hands its receipt back, so the call made again is not swallowed.
  const row = (await receiptedWrite(env, async (db) => {
    const inserted = await db.one(`
      INSERT INTO predictions (claim, expect_by${prov.columns})
      VALUES ($1, $2${prov.marks(3)})
      RETURNING ${COLUMNS}
    `, [claim, expectBy, ...prov.values]);
    if (!inserted) await releaseReceipt(db);
    return inserted;
  })) as PredictionRow | null;

  if (!row) return notKept(PREDICT_FAILED);

  return PREDICT_CLAIMED(renderRow(row, clockOf(env))) + await linkAbout(env, mcpContext(), [{ table: "predictions", id: String(row.id) }], about);
}

export const PREDICT_TOOL: MCPToolDefinition = {
  name: "predict",
  description: PREDICT_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      claim: { type: "string", description: PREDICT_PARAMS.claim },
      expect_by: { type: "string", description: PREDICT_PARAMS.expect_by },
      limit: { type: "number", description: PREDICT_PARAMS.limit }
    },
    required: []
  }
};

// Called with no claim, lists the open predictions instead.
export async function predictVerb(env: Env, params: Record<string, unknown>): Promise<string> {
  const claim = typeof params.claim === "string" ? params.claim.trim() : "";
  if (!claim) {
    // A date with no claim to belong to is a mistake, not a request to list.
    if (params.expect_by !== undefined && params.expect_by !== null && params.expect_by !== "") {
      return refused("remember: expect_by is the date a claim should resolve by, and there is no claim here. Give the claim, or leave expect_by out to list the open predictions. Nothing was written.");
    }
    return handlePredictOpen(env, { limit: params.limit });
  }
  return handlePredict(env, params);
}
