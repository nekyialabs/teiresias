/** predict_contest: disagree with a past claim without erasing it: a new prediction row is written and the old one is marked contested. */

import type { Env, MCPToolDefinition } from "../../types";
import { mcpContext, provenanceSql } from "../../memory/context";
import { withSelfChange } from "../../memory/self";
import { formatCalendarDay } from "../../shared/time";
import {
  EXPECT_BY, PREDICT_NOT_WRITTEN, PREDICT_CONTEST_NEEDS_ID, PREDICT_CONTEST_NEEDS_CLAIM, PREDICT_CONTEST_NONE,
  PREDICT_CONTEST_FAILED, PREDICT_CONTESTED_BY, PREDICT_MOVED, PREDICT_WAS_NOT_OPEN, PREDICT_CONTESTED,
  PREDICT_DISAGREES, PREDICT_CONTEST_DESCRIPTION, PREDICT_CONTEST_PARAMS,
} from "../../voice/predict";
import { parseDateOnly, COLUMNS, type PredictionRow } from "./rows";
import { notKept, refused } from "../../shared/call-trace";

// ============================================================
// predict_contest — a NEW claim disagreeing with an old one.
// ============================================================

export async function handlePredictContest(env: Env, params: Record<string, unknown>): Promise<string> {
  const oldId = params.id as number | undefined;
  const claim = (params.claim as string | undefined)?.trim();
  const expectByRaw = params.expect_by;

  if (typeof oldId !== "number" || !Number.isFinite(oldId)) {
    return refused(PREDICT_CONTEST_NEEDS_ID);
  }
  if (!claim) return refused(PREDICT_CONTEST_NEEDS_CLAIM);

  const { value: expectBy, error: dateError } = parseDateOnly(expectByRaw);
  if (dateError) return refused(PREDICT_NOT_WRITTEN(dateError));

  const prov = await provenanceSql(env, mcpContext());
  // A change of mind the mind gives a reason for is its own: lived.
  return await withSelfChange(env, mcpContext({ knownAs: "lived" }), params.change_reason, async ({ db }) => {
    const old = (await db.one(`
      SELECT ${COLUMNS}
      FROM predictions WHERE id = $1
    `, [oldId])) as PredictionRow | null;
    if (!old) return { reply: refused(PREDICT_CONTEST_NONE(oldId)), change: null };

    // The new row FIRST — it's the real content of this act. The old row's
    // status flip is bookkeeping that follows, same "write the thing that
    // happened, then log why" ordering drives.ts uses for samples-then-event.
    const created = await db.one<PredictionRow>(`
      INSERT INTO predictions (claim, expect_by, contested_by${prov.columns})
      VALUES ($1, $2, $3${prov.marks(4)})
      RETURNING ${COLUMNS}
    `, [claim, expectBy, oldId, ...prov.values]);
    if (!created) return { reply: notKept(PREDICT_CONTEST_FAILED), change: null };

    // Old row's TEXT is never touched — only status (+ an optional pointer
    // note in resolution, since resolution is otherwise unused on a merely-
    // contested row).
    let warning: string | null = null;
    if (old.status === "open") {
      const res = await db.exec(`
        UPDATE predictions
        SET status = 'contested', resolution = $1
        WHERE id = $2 AND status = 'open'
      `, [PREDICT_CONTESTED_BY(Number(created.id)), oldId]);
      if (res !== 1) {
        warning = PREDICT_MOVED(oldId, Number(created.id));
      }
    } else {
      warning = PREDICT_WAS_NOT_OPEN(oldId, old.status);
    }

    let out = PREDICT_CONTESTED(Number(created.id), claim, expectBy ? EXPECT_BY(formatCalendarDay(expectBy)) : "");
    out += PREDICT_DISAGREES(oldId, old.claim, old.status, warning);
    if (warning) out += `\n⚠ ${warning}`;
    return {
      reply: out,
      change: { kind: "shifted", what: `now: ${claim}`, before: old.claim, organ: "predictions", predictionId: Number(created.id) },
    };
  });
}

export const PREDICT_CONTEST_TOOL: MCPToolDefinition = {
  name: "predict_contest",
  description: PREDICT_CONTEST_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      id: { type: "number", description: PREDICT_CONTEST_PARAMS.id },
      claim: { type: "string", description: PREDICT_CONTEST_PARAMS.claim },
      expect_by: { type: "string", description: PREDICT_CONTEST_PARAMS.expect_by },
      change_reason: { type: "string", description: PREDICT_CONTEST_PARAMS.change_reason }
    },
    required: ["id", "claim"]
  }
};
