/** drive_state: read the drive gauge (level, resting point, body-feel, leanings), and with history the why-log. */

import type { Env, MCPToolDefinition } from "../../types";
import { pickBand, renderDriveLine } from "../../daemon/drives";
import { ageText } from "../../voice/common";
import {
  NO_DRIVES, DRIVES_NOT_WALKED_LIST, DRIVES_HEADING, DRIVES_LEANS, DRIVES_NOTE_LINE, DRIVES_OPEN_WANTS,
  DRIVES_NO_OPEN_WANTS, DRIVES_HISTORY_BAD, DRIVES_WHY_HEADING, DRIVES_NO_EVENTS, DRIVE_STATE_DESCRIPTION,
  DRIVE_STATE_PARAMS,
} from "../../voice/drives";
import { readDriveContext, findState, walkedInList, renderEnvLine } from "./context";
import { fmtDelta } from "./format";
import { dbOf } from "../../db";

// ============================================================
// drive_state — the gauge. Pure read.
// ============================================================

export async function handleDriveState(env: Env, params: Record<string, unknown>): Promise<string> {
  const driveFilter = (params.drive as string | undefined)?.trim();
  const historyRaw = params.history;
  const now = new Date();

  const ctx = await readDriveContext(env, now);

  if (ctx.states.length === 0) return NO_DRIVES;

  let states = ctx.states;
  if (driveFilter) {
    const one = findState(ctx, driveFilter);
    if (!one) return DRIVES_NOT_WALKED_LIST(driveFilter, walkedInList(ctx));
    states = [one];
  }

  let out = DRIVES_HEADING;
  for (const s of states) {
    out += renderDriveLine(s.row, s.level, s.effBase) + "\n";
    const bias = pickBand(s.row.action_bias, s.level);
    if (bias && bias.tendencies.length > 0) {
      out += DRIVES_LEANS(bias.tendencies.join(", "));
    }
    if (s.row.regulation_note) {
      out += DRIVES_NOTE_LINE(s.row.regulation_note);
    }
    out += "\n";
  }

  out += renderEnvLine(ctx.envAt, ctx.freshness, now) + "\n";

  // Open quiet wants — appetite that hasn't been met yet.
  const countRow = (await dbOf(env).one(`
    SELECT COUNT(*) AS count FROM inner_entries
    WHERE kind = 'quiet_want' AND satisfied_at IS NULL
  `)) as { count: number | string } | null;
  const openWants = Number(countRow?.count ?? 0);
  if (openWants > 0) {
    const newest = (await dbOf(env).one(`
      SELECT id, body FROM inner_entries
      WHERE kind = 'quiet_want' AND satisfied_at IS NULL
      ORDER BY created_at DESC, id DESC
      LIMIT 1
    `)) as { id: number | string; body: string } | null;
    out += DRIVES_OPEN_WANTS(openWants, newest);
  } else {
    out += DRIVES_NO_OPEN_WANTS;
  }

  // History — the why-log, read on demand (drive_events was write-only
  // until 2026-07-10; the gauge showed WHERE every needle sat and nothing
  // showed WHY it moved). Optional drive filter narrows to events whose
  // deltas touched that drive.
  if (historyRaw !== undefined && historyRaw !== null) {
    if (typeof historyRaw !== "number" || !Number.isFinite(historyRaw) || historyRaw < 1) {
      out += DRIVES_HISTORY_BAD;
      return out;
    }
    const limit = Math.min(50, Math.floor(historyRaw));
    const filterKey = driveFilter ? findState(ctx, driveFilter)?.row.drive : undefined;
    const events = filterKey
      ? await dbOf(env).many(`
          SELECT id, perception, drive_deltas, advisory, created_at
          FROM drive_events
          WHERE jsonb_exists(drive_deltas, $1)
          ORDER BY created_at DESC, id DESC
          LIMIT $2
        `, [filterKey, limit])
      : await dbOf(env).many(`
          SELECT id, perception, drive_deltas, advisory, created_at
          FROM drive_events
          ORDER BY created_at DESC, id DESC
          LIMIT $1
        `, [limit]);
    const rows = events as Array<Record<string, unknown>>;
    out += DRIVES_WHY_HEADING(filterKey ? ` (${filterKey})` : "", rows.length);
    if (rows.length === 0) {
      out += DRIVES_NO_EVENTS;
    }
    for (const r of rows) {
      const at = r.created_at instanceof Date ? r.created_at : new Date(String(r.created_at));
      let deltas: Record<string, number> = {};
      try {
        deltas = typeof r.drive_deltas === "string" ? JSON.parse(r.drive_deltas) : ((r.drive_deltas as Record<string, number>) ?? {});
      } catch { /* render without deltas */ }
      const deltaStr = Object.entries(deltas)
        .map(([k, v]) => `${k} ${fmtDelta(Number(v))}`)
        .join(", ");
      out += `#${r.id} · ${ageText(at, now, "gauge")} · ${String(r.perception ?? "").slice(0, 120)}${deltaStr ? ` · ${deltaStr}` : " · (nothing moved)"}${r.advisory ? ` · ⚑ ${r.advisory}` : ""}\n`;
    }
  }

  return out;
}

export const DRIVE_STATE_TOOL: MCPToolDefinition = {
  name: "drive_state",
  description: DRIVE_STATE_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      drive: { type: "string", description: DRIVE_STATE_PARAMS.drive },
      history: { type: "number", description: DRIVE_STATE_PARAMS.history }
    },
    required: []
  }
};
