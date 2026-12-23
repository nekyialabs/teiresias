/** compass_calibrate: adjust a compass row's weight or content. */

import type { Env, MCPToolDefinition } from "../../types";
import {
  COMPASS_CALIBRATE_NEEDS_ID, COMPASS_CALIBRATE_NEEDS_CHANGE, COMPASS_CALIBRATE_NO_ROW, COMPASS_CALIBRATED, COMPASS_NOW_READS,
  COMPASS_WEIGHT_CHANGE, COMPASS_SHIFTED, COMPASS_WAS, COMPASS_CALIBRATE_DESCRIPTION, COMPASS_CALIBRATE_PARAMS,
} from "../../voice/compass";
import { selfCtx, compassAct } from "./act";
import { param } from "../../db";

export async function handleCompassCalibrate(env: Env, params: Record<string, unknown>): Promise<string> {
  const compassId = params.compass_id as number | undefined;
  const newWeight = params.new_weight as number | undefined;
  const newContent = params.new_content as string | undefined;

  if (!compassId) return COMPASS_CALIBRATE_NEEDS_ID;
  if (newWeight === undefined && !newContent) return COMPASS_CALIBRATE_NEEDS_CHANGE;

  const ctx = selfCtx();
  // $1 is the compass id and $2 the actor (calibrateStatement); the new values follow, numbered as they are bound.
  const binds: unknown[] = [compassId, ctx.actor];
  const sets: string[] = [];
  if (newWeight !== undefined) sets.push(`weight = ${param(binds, newWeight)}`);
  if (newContent) sets.push(`content = ${param(binds, newContent)}`);

  // compassAct (batch L): withSelfChange with this verb's because, linked
  // from the compass row its change names.
  return compassAct(env, params, "compass_calibrate", async ({ db }) => {
    // The row as it stood, kept in compass_history by the statement that
    // changes it, with a change_reason or without one (n2): a calibrate
    // never loses the old words or the old weight.
    type Was = { content: string; weight: number | null } | null;
    const was = await db.one<NonNullable<Was>>(calibrateStatement(sets), binds);

    // No such row: nothing changed, so nothing is kept, and the reply says so.
    if (!was) return { reply: COMPASS_CALIBRATE_NO_ROW(compassId), change: null };
    const reply = COMPASS_CALIBRATED(compassId);
    const now: string[] = [];
    if (newContent) now.push(COMPASS_NOW_READS(newContent));
    if (newWeight !== undefined) now.push(COMPASS_WEIGHT_CHANGE(Number(was.weight).toFixed(2), Number(newWeight).toFixed(2)));
    return {
      reply,
      change: {
        kind: "shifted", what: COMPASS_SHIFTED(compassId, now.join(", ")), organ: "compass", compassId,
        // The whole bearing before, weight too, so a weight-only shift has a before as well.
        before: was.weight == null ? was.content : COMPASS_WAS(was.content, Number(was.weight).toFixed(2)),
      },
    };
  });
}

/**
 * One statement: lock the row, keep it as it stood in compass_history
 * (written_by the caller), and change it. Binds: the compass id ($1), the
 * actor ($2), then the new values, which `sets` numbers from $3. Returns the row as it
 * stood, or no row when there is no such compass row (nothing is kept or
 * changed then). FOR UPDATE: a calibrate racing this one waits, so each
 * history row holds the row as its own change found it.
 */
export function calibrateStatement(sets: string[]): string {
  return `
    WITH was AS (
      SELECT id, content, weight FROM compass WHERE id = $1 FOR UPDATE
    ), kept AS (
      INSERT INTO compass_history (compass_id, content, weight, written_by)
      SELECT id, content, weight, $2 FROM was
    ), changed AS (
      UPDATE compass c SET ${sets.join(", ")} FROM was WHERE c.id = was.id
      RETURNING c.id
    )
    SELECT was.content, was.weight FROM was JOIN changed ON changed.id = was.id
  `;
}

export const COMPASS_CALIBRATE_TOOL: MCPToolDefinition = {
  name: "compass_calibrate",
  description: COMPASS_CALIBRATE_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      compass_id: { type: "number" },
      new_weight: { type: "number", minimum: 0, maximum: 1, description: COMPASS_CALIBRATE_PARAMS.new_weight },
      new_content: { type: "string" },
      change_reason: { type: "string", description: COMPASS_CALIBRATE_PARAMS.change_reason }
    },
    required: ["compass_id"]
  }
};
