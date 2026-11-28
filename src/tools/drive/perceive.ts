/** drive_perceive: a perception moves a needle up or down on the decayed level, with a why-event. */

import type { Env, MCPToolDefinition } from "../../types";
import { renderDriveLine } from "../../daemon/drives";
import {
  DRIVES_PERCEIVE_NEEDS_PERCEPTION, DRIVES_PERCEIVE_BAD_DIRECTION, DRIVES_PERCEIVE_BAD_INTENSITY,
  DRIVES_NOT_WALKED_NOTHING_WRITTEN, DRIVES_LOGGED, DRIVE_PERCEIVE_DESCRIPTION, DRIVE_PERCEIVE_PARAMS,
} from "../../voice/drives";
import { readDriveContext, findState, walkedInList } from "./context";
import { applyNudges, renderNudgeLines } from "./nudges";

// ============================================================
// drive_perceive — a perception moves a needle.
// ============================================================

export async function handleDrivePerceive(env: Env, params: Record<string, unknown>): Promise<string> {
  const perception = (params.perception as string | undefined)?.trim();
  const drive = ((params.drive as string | undefined) ?? "seeking").trim();
  const intensityRaw = (params.intensity as number | undefined) ?? 0.3;
  const direction = ((params.direction as string | undefined) ?? "up").trim();
  const appraisal = params.appraisal as Record<string, unknown> | undefined;

  if (!perception) return DRIVES_PERCEIVE_NEEDS_PERCEPTION;
  if (direction !== "up" && direction !== "down") {
    return DRIVES_PERCEIVE_BAD_DIRECTION(direction);
  }
  if (typeof intensityRaw !== "number" || !Number.isFinite(intensityRaw)) {
    return DRIVES_PERCEIVE_BAD_INTENSITY;
  }

  const now = new Date();
  const ctx = await readDriveContext(env, now);
  const state = findState(ctx, drive);
  if (!state) {
    // Honest miss — no write of any kind.
    return DRIVES_NOT_WALKED_NOTHING_WRITTEN(drive, walkedInList(ctx));
  }

  const { moved, warnings, eventId } = await applyNudges(
    env,
    ctx,
    [{ drive, intensity: intensityRaw, direction }],
    perception,
    "perceive",
    appraisal
  );

  const m = moved[0];
  let out = renderNudgeLines(moved) + "\n";
  out += renderDriveLine(state.row, m.level, state.effBase) + "\n";
  out += DRIVES_LOGGED(perception, eventId);
  if (warnings.length) out += `\n⚠ ${warnings.join("; ")}`;
  return out;
}

export const DRIVE_PERCEIVE_TOOL: MCPToolDefinition = {
  name: "drive_perceive",
  description: DRIVE_PERCEIVE_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      perception: { type: "string", description: DRIVE_PERCEIVE_PARAMS.perception },
      drive: { type: "string", description: DRIVE_PERCEIVE_PARAMS.drive },
      intensity: { type: "number", description: DRIVE_PERCEIVE_PARAMS.intensity },
      direction: { type: "string", enum: ["up", "down"], description: DRIVE_PERCEIVE_PARAMS.direction },
      appraisal: { type: "object", description: DRIVE_PERCEIVE_PARAMS.appraisal }
    },
    required: ["perception"]
  }
};
