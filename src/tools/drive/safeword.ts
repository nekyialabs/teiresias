/** drive_safeword: damp a drive (or all) to its floor, audited. Saying it again always works. */

import type { Env, MCPToolDefinition } from "../../types";
import { dampedLevel } from "../../daemon/drives";
import {
  NO_DRIVES, DRIVES_NOT_WALKED_NOTHING_DAMPED, DRIVES_SAFEWORD_PERCEPTION, DRIVES_SAFEWORD_NOTE,
  DRIVES_SAFEWORD_HEADING, DRIVES_SAFEWORD_TAIL, DRIVES_EVENT_PAREN_NL, DRIVE_SAFEWORD_DESCRIPTION,
  DRIVE_SAFEWORD_PARAMS,
} from "../../voice/drives";
import { readDriveContext, findState, walkedInList } from "./context";
import { insertSamples, insertEvent } from "./nudges";
import { fmt } from "./format";

// ============================================================
// drive_safeword — damp to floor, audited. Damp, NOT lock.
// ============================================================

export async function handleDriveSafeword(env: Env, params: Record<string, unknown>): Promise<string> {
  const driveFilter = (params.drive as string | undefined)?.trim();
  const phrase = ((params.phrase as string | undefined) ?? "Stop").trim() || "Stop";

  const now = new Date();
  const ctx = await readDriveContext(env, now);
  if (ctx.states.length === 0) return NO_DRIVES;

  let targets = ctx.states;
  if (driveFilter) {
    const one = findState(ctx, driveFilter);
    if (!one) return DRIVES_NOT_WALKED_NOTHING_DAMPED(driveFilter, walkedInList(ctx));
    targets = [one];
  }

  const perception = DRIVES_SAFEWORD_PERCEPTION(phrase);
  const damped = targets.map((s) => {
    const floor = dampedLevel(s.row);
    return { state: s, floor, recorded: floor - s.level };
  });

  const warnings: string[] = [];
  const sampleWarn = await insertSamples(
    env,
    damped.map((d) => ({
      drive: d.state.row.drive,
      level: d.floor,
      content: { applied: d.recorded, recorded: d.recorded, perception },
    })),
    "safeword"
  );
  if (sampleWarn) warnings.push(sampleWarn);

  const deltas: Record<string, number> = {};
  for (const d of damped) deltas[d.state.row.drive] = d.recorded;
  const ev = await insertEvent(env, perception, deltas, undefined, DRIVES_SAFEWORD_NOTE);
  if (ev.warning) warnings.push(ev.warning);

  let out = DRIVES_SAFEWORD_HEADING(phrase);
  for (const d of damped) {
    out += `${(d.state.row.display_name || d.state.row.drive).toUpperCase()}: ${fmt(d.state.level)} → floor ${fmt(d.floor)}\n`;
  }
  out += DRIVES_SAFEWORD_TAIL;
  if (ev.id !== null) out += DRIVES_EVENT_PAREN_NL(ev.id);
  if (warnings.length) out += `\n⚠ ${warnings.join("; ")}`;
  return out;
}

export const DRIVE_SAFEWORD_TOOL: MCPToolDefinition = {
  name: "drive_safeword",
  description: DRIVE_SAFEWORD_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      drive: { type: "string", description: DRIVE_SAFEWORD_PARAMS.drive },
      phrase: { type: "string", description: DRIVE_SAFEWORD_PARAMS.phrase }
    },
    required: []
  }
};
