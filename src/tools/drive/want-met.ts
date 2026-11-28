/** want_met: close a quiet want; the body settles. */

import type { Env, MCPToolDefinition } from "../../types";
import { mcpContext } from "../../memory/context";
import { becauseOf, linkBecause, type Endpoint } from "../../memory/links";
import {
  DRIVES_EVENT_PAREN, DRIVES_MET_NEEDS_ID, DRIVES_NO_WANT, DRIVES_ALREADY_MET, DRIVES_MET_NOT_FOUND,
  DRIVES_MET_PERCEPTION, DRIVES_MET_DONE, DRIVES_MET_NO_DRIVES, WANT_MET_DESCRIPTION, WANT_MET_PARAMS,
} from "../../voice/drives";
import { clamp } from "./format";
import { readDriveContext } from "./context";
import { applyNudges, renderNudgeLines } from "./nudges";
import { dbOf } from "../../db";

// ============================================================
// want_met — a want satisfied. SEEKING settles, CARE/PLAY brighten.
// ============================================================

/**
 * want_met, with its because (batch L): the memories the want was met by or
 * rests on, for a mind with the links flag, checked before anything is
 * written and linked from the want once it is met, with the note as reason.
 */
export async function handleWantMet(env: Env, params: Record<string, unknown>): Promise<string> {
  const because = await becauseOf(env, params, "want_met", params.note);
  if (typeof because === "string") return because;
  const reply = await meetWant(env, params);
  if (!because) return reply;
  const from: Endpoint[] = reply.startsWith("Want met") ? [{ table: "inner_entries", id: String(params.id) }] : [];
  return reply + await linkBecause(env, mcpContext(), from, because);
}

async function meetWant(env: Env, params: Record<string, unknown>): Promise<string> {
  const id = params.id as number | undefined;
  const note = (params.note as string | undefined)?.trim();

  if (typeof id !== "number" || !Number.isFinite(id)) return DRIVES_MET_NEEDS_ID;

  const now = new Date();
  // Read the want first — charge drives the nudges, body drives the echo.
  const want = (await dbOf(env).one(`
    SELECT id, body, charge, satisfied_at FROM inner_entries
    WHERE id = $1 AND kind = 'quiet_want'
  `, [id])) as
    | { id: number | string; body: string; charge: number | string | null; satisfied_at: unknown }
    | null;
  if (!want) return DRIVES_NO_WANT(id);
  if (want.satisfied_at) return DRIVES_ALREADY_MET(id, want.body);

  // Guard the update by the rows it changed — a concurrent met wins the race.
  const updated = note
    ? await dbOf(env).exec(`
        UPDATE inner_entries
        SET satisfied_at = NOW(),
            metadata = COALESCE(metadata, '{}'::jsonb) || $1::jsonb
        WHERE id = $2 AND kind = 'quiet_want' AND satisfied_at IS NULL
      `, [JSON.stringify({ met_note: note }), id])
    : await dbOf(env).exec(`
        UPDATE inner_entries
        SET satisfied_at = NOW()
        WHERE id = $1 AND kind = 'quiet_want' AND satisfied_at IS NULL
      `, [id]);
  if (updated === 0) {
    return DRIVES_MET_NOT_FOUND(id);
  }

  const charge = clamp(Number(want.charge ?? 0.4), 0, 1);
  const ctx = await readDriveContext(env, now);
  const { moved, skipped, warnings, eventId } = await applyNudges(
    env,
    ctx,
    [
      { drive: "seeking", intensity: charge * 0.3, direction: "down" },
      { drive: "care", intensity: charge * 0.2, direction: "up" },
      { drive: "play", intensity: charge * 0.2, direction: "up" },
    ],
    DRIVES_MET_PERCEPTION(want.body, note ? ` — ${note}` : ""),
    "want"
  );

  let out = DRIVES_MET_DONE(id, want.body, note);
  if (moved.length > 0) {
    out += "\n" + renderNudgeLines(moved);
    if (eventId !== null) out += DRIVES_EVENT_PAREN(eventId);
  }
  if (skipped.length === 3) out += DRIVES_MET_NO_DRIVES;
  if (warnings.length) out += `\n⚠ ${warnings.join("; ")}`;
  return out;
}

export const WANT_MET_TOOL: MCPToolDefinition = {
  name: "want_met",
  description: WANT_MET_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      id: { type: "number", description: WANT_MET_PARAMS.id },
      note: { type: "string", description: WANT_MET_PARAMS.note }
    },
    required: ["id"]
  }
};
