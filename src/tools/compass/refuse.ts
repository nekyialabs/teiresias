/** compass_refuse: record a refusal grounded in a compass row. */

import type { Env, MCPToolDefinition } from "../../types";
import {
  COMPASS_REFUSE_NEEDS_ID, COMPASS_REFUSE_NEEDS_REASON, COMPASS_NO_ROW_NOTHING_RECORDED, COMPASS_REFUSED_HOLDING,
  COMPASS_REFUSAL_REASON, COMPASS_REFUSAL_NOT_PERSISTED, COMPASS_REFUSAL_RECORDED, COMPASS_REFUSAL_FAILED,
  COMPASS_REFUSE_DESCRIPTION, COMPASS_REFUSE_PARAMS,
} from "../../voice/compass";
import { compassAct, insertActEdge } from "./act";
import { notKept, refused } from "../../shared/call-trace";

export async function handleCompassRefuse(env: Env, params: Record<string, unknown>): Promise<string> {
  const compassId = params.compass_id as number | undefined;
  const reason = (params.reason as string | undefined)?.trim();

  if (!compassId) return refused(COMPASS_REFUSE_NEEDS_ID);
  if (!reason) return refused(COMPASS_REFUSE_NEEDS_REASON);

  return compassAct(env, params, "compass_refuse", async ({ db, recording, attempt }) => {
    // Touch last_asserted_at — a refusal is a use. The rows it changed are the truth here;
    // 0 changes = no such compass row.
    const touched = await db.exec(`
      UPDATE compass
      SET asserted_count = asserted_count + 1, last_asserted_at = NOW()
      WHERE id = $1
    `, [compassId]);

    if (touched === 0) {
      return { reply: refused(COMPASS_NO_ROW_NOTHING_RECORDED(compassId)), change: null };
    }
    const held = recording
      ? ((await db.one(`SELECT content FROM compass WHERE id = $1`, [compassId])) as { content: string } | null)
      : null;
    const change = {
      kind: "chose" as const, what: COMPASS_REFUSED_HOLDING(held?.content ?? `compass #${compassId}`),
      organ: "compass", compassId,
    };

    // Persist the refusal as a compass_provenance row, strength 1.0 — the
    // docstring's "lived assertion." There's no refusal table, so the edge is
    // tagged source_type='thread' with source_id = epoch-seconds: a constant
    // source_id would collapse every refuse/hold against this compass onto one
    // row via UNIQUE (compass_id, source_type, source_id); epoch-seconds keeps
    // each act its own row, and an act in a second already taken takes the
    // next free number (insertActEdge, r17). Nothing joins provenance to real
    // thread rows — consumers only COUNT these edges — and the reason prefix
    // marks the kind.
    try {
      const inserted = await insertActEdge(db, attempt, compassId, COMPASS_REFUSAL_REASON(reason), 1.0, "refused");

      if (!inserted) {
        return { reply: notKept(COMPASS_REFUSAL_NOT_PERSISTED(compassId)), change };
      }
      return { reply: COMPASS_REFUSAL_RECORDED(compassId, inserted.id, reason.slice(0, 200)), change };
    } catch (e) {
      return {
        reply: notKept(COMPASS_REFUSAL_FAILED(compassId, e instanceof Error ? e.message : String(e))),
        change,
      };
    }
  });
}

export const COMPASS_REFUSE_TOOL: MCPToolDefinition = {
  name: "compass_refuse",
  description: COMPASS_REFUSE_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      compass_id: { type: "number" },
      reason: { type: "string", description: COMPASS_REFUSE_PARAMS.reason },
      change_reason: { type: "string", description: COMPASS_REFUSE_PARAMS.change_reason }
    },
    required: ["compass_id", "reason"]
  }
};
