/** compass_hold: mark a compass row as held in a decision in progress; writes a provenance edge. */

import type { Env, MCPToolDefinition } from "../../types";
import {
  COMPASS_HOLD_NEEDS_ID, COMPASS_NO_ROW, COMPASS_HOLDING_NOTE, COMPASS_HELD_NOTE, COMPASS_HOLD_NOT_PERSISTED,
  COMPASS_HOLD_DONE, COMPASS_HOLD_FAILED, COMPASS_HOLD_DESCRIPTION, COMPASS_HOLD_PARAMS,
} from "../../voice/compass";
import { compassAct, insertActEdge } from "./act";
import { notKept, refused } from "../../shared/call-trace";

export async function handleCompassHold(env: Env, params: Record<string, unknown>): Promise<string> {
  const compassId = params.compass_id as number | undefined;
  const note = (params.note as string | undefined)?.trim();

  if (!compassId) return refused(COMPASS_HOLD_NEEDS_ID);

  return compassAct(env, params, "compass_hold", async ({ db, attempt }) => {
    const row = (await db.one(`SELECT id, content FROM compass WHERE id = $1`, [compassId])) as
      | { id: number; content: string }
      | null;

    if (!row) return { reply: refused(COMPASS_NO_ROW(compassId)), change: null };
    // A hold is the value in use (audit 27 Nov 2026, regions' tools finding 6): it counts for the compass-exercise
    // pass (daemon/compass-exercise.ts) as an assertion and a refusal do, without being counted as an assertion.
    await db.exec(`UPDATE compass SET last_asserted_at = NOW() WHERE id = $1`, [row.id]);
    const change = { kind: "chose" as const, what: COMPASS_HOLDING_NOTE(row.content), organ: "compass", compassId: Number(row.id) };

    // Persist the hold as a compass_provenance row, strength 0.5 — the
    // docstring's promise. Same synthetic-source scheme as compass_refuse
    // (source_type='thread', source_id = epoch-seconds or the next free
    // number past it, prefix marks the kind).
    try {
      const inserted = await insertActEdge(db, attempt, Number(row.id), note ? COMPASS_HELD_NOTE(note) : "held", 0.5, "held");

      if (!inserted) {
        return { reply: notKept(COMPASS_HOLD_NOT_PERSISTED(row.content)), change };
      }
      return { reply: COMPASS_HOLD_DONE(row.content, note, inserted.id), change };
    } catch (e) {
      return { reply: notKept(COMPASS_HOLD_FAILED(row.content, e instanceof Error ? e.message : String(e))), change };
    }
  });
}

export const COMPASS_HOLD_TOOL: MCPToolDefinition = {
  name: "compass_hold",
  description: COMPASS_HOLD_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      compass_id: { type: "number" },
      note: { type: "string", description: COMPASS_HOLD_PARAMS.note },
      change_reason: { type: "string", description: COMPASS_HOLD_PARAMS.change_reason }
    },
    required: ["compass_id"]
  }
};
