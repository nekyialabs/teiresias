/** drive_tune: change a drive's fields, or switch it on or off. */

import type { Env, MCPToolDefinition } from "../../types";
import { type DriveRow, type BodyFeelBand, type ActionBiasBand, renderDriveLine } from "../../daemon/drives";
import { DRIVE_DEFAULT_BASELINE, DRIVE_DEFAULT_HALF_LIFE_HOURS, TUNABLE_FIELDS } from "../../shared/constants";
import {
  DRIVES_TUNE_NEEDS_DRIVE, DRIVES_TUNE_ENABLED_BOOL, DRIVES_TUNE_NOTHING, DRIVES_TUNE_UNKNOWN, DRIVES_TUNE_MALFORMED,
  DRIVES_TUNE_FAILED, DRIVES_TUNED, DRIVES_RELEASED, DRIVES_HELD, DRIVES_NOTHING_DIFFERS, DRIVES_NOTE_NL,
  DRIVE_TUNE_DESCRIPTION, DRIVE_TUNE_PARAMS,
} from "../../voice/drives";
import { validateDriveFields } from "./fields";
import { signalsNow } from "../../shared/signal-names";
import { readDriveContext, findState } from "./context";
import { dbOf } from "../../db";

/** Read ONE drive row by key, enabled or not (tune must reach held drives). */
async function readDriveRowAnyState(env: Env, drive: string): Promise<(DriveRow & { metadata: Record<string, unknown> }) | null> {
  const r = (await dbOf(env).one(`
    SELECT drive, panksepp_system, display_name, baseline, floor, ceiling,
           half_life_hours, env_sensitivity, body_feel, action_bias,
           regulation_note, enabled, touch_affinities, metadata
    FROM drives
    WHERE drive = $1
  `, [drive])) as Record<string, unknown> | null;
  if (!r) return null;
  let metadata: Record<string, unknown> = {};
  try {
    metadata = typeof r.metadata === "string" ? JSON.parse(r.metadata) : ((r.metadata as Record<string, unknown>) ?? {});
  } catch { /* keep {} */ }
  return {
    drive: String(r.drive),
    panksepp_system: (r.panksepp_system as string) ?? null,
    display_name: (r.display_name as string) ?? null,
    baseline: Number(r.baseline ?? DRIVE_DEFAULT_BASELINE),
    floor: Number(r.floor ?? 0),
    ceiling: Number(r.ceiling ?? 1),
    half_life_hours: Number(r.half_life_hours ?? DRIVE_DEFAULT_HALF_LIFE_HOURS),
    env_sensitivity: signalsNow((typeof r.env_sensitivity === "string" ? JSON.parse(r.env_sensitivity) : (r.env_sensitivity as Record<string, number>)) ?? {}),
    body_feel: ((typeof r.body_feel === "string" ? JSON.parse(r.body_feel) : r.body_feel) as BodyFeelBand[]) ?? [],
    action_bias: ((typeof r.action_bias === "string" ? JSON.parse(r.action_bias) : r.action_bias) as ActionBiasBand[]) ?? [],
    regulation_note: (r.regulation_note as string) ?? null,
    enabled: Boolean(r.enabled),
    touch_affinities: (typeof r.touch_affinities === "string" ? JSON.parse(r.touch_affinities) : (r.touch_affinities as Record<string, number>)) ?? {},
    metadata,
  };
}

export async function handleDriveTune(env: Env, params: Record<string, unknown>): Promise<string> {
  const drive = (params.drive as string | undefined)?.trim().toLowerCase();
  const note = (params.note as string | undefined)?.trim();
  const enabledParam = params.enabled;

  if (!drive) return DRIVES_TUNE_NEEDS_DRIVE;
  if (enabledParam !== undefined && enabledParam !== null && typeof enabledParam !== "boolean") {
    return DRIVES_TUNE_ENABLED_BOOL;
  }

  const touched = TUNABLE_FIELDS.filter((f) => params[f] !== undefined && params[f] !== null);
  const enabledChangeRequested = typeof enabledParam === "boolean";
  if (touched.length === 0 && !enabledChangeRequested) {
    return DRIVES_TUNE_NOTHING;
  }

  const now = new Date();
  const existing = await readDriveRowAnyState(env, drive);
  if (!existing) {
    return DRIVES_TUNE_UNKNOWN(drive);
  }

  // Merge params over the existing row, validate the WHOLE result.
  const { fields, errors } = validateDriveFields(params, {
    panksepp_system: existing.panksepp_system,
    display_name: existing.display_name,
    baseline: existing.baseline,
    floor: existing.floor,
    ceiling: existing.ceiling,
    half_life_hours: existing.half_life_hours,
    env_sensitivity: existing.env_sensitivity,
    body_feel: existing.body_feel,
    action_bias: existing.action_bias,
    regulation_note: existing.regulation_note,
    touch_affinities: existing.touch_affinities,
  });
  if (!fields) {
    return DRIVES_TUNE_MALFORMED(errors.map((e) => `· ${e}`).join("\n"));
  }

  const enabled = enabledChangeRequested ? (enabledParam as boolean) : existing.enabled;
  const metadata = { ...existing.metadata };
  if (note) metadata.last_tuned = { via: "drive_tune", at: now.toISOString(), note };

  const res = await dbOf(env).exec(`
    UPDATE drives
    SET panksepp_system = $1, display_name = $2, baseline = $3, floor = $4, ceiling = $5,
        half_life_hours = $6, env_sensitivity = $7, body_feel = $8, action_bias = $9,
        regulation_note = $10, enabled = $11, touch_affinities = $12, metadata = $13,
        updated_at = NOW()
    WHERE drive = $14
  `, [fields.panksepp_system,
    fields.display_name,
    fields.baseline,
    fields.floor,
    fields.ceiling,
    fields.half_life_hours,
    JSON.stringify(fields.env_sensitivity),
    JSON.stringify(fields.body_feel),
    JSON.stringify(fields.action_bias),
    fields.regulation_note,
    enabled,
    JSON.stringify(fields.touch_affinities),
    JSON.stringify(metadata),
    drive]);
  // The rows it changed are the truth about what was written.
  if (res !== 1) {
    return DRIVES_TUNE_FAILED(res, drive);
  }

  // Echo before → after for what actually changed.
  const name = (fields.display_name || drive).toUpperCase();
  let out = DRIVES_TUNED(name, drive);
  const beforeAfter: string[] = [];
  for (const f of touched) {
    const b = (existing as unknown as Record<string, unknown>)[f];
    const a = (fields as unknown as Record<string, unknown>)[f];
    const show = (v: unknown) => (typeof v === "object" ? JSON.stringify(v) : String(v ?? "—"));
    if (show(b) !== show(a)) beforeAfter.push(`  ${f}: ${show(b)} → ${show(a)}`);
  }
  if (enabledChangeRequested && enabled !== existing.enabled) {
    beforeAfter.push(
      enabled
        ? DRIVES_RELEASED
        : DRIVES_HELD
    );
  }
  out += beforeAfter.length ? beforeAfter.join("\n") : DRIVES_NOTHING_DIFFERS;
  if (note) out += DRIVES_NOTE_NL(note);

  if (enabled) {
    const ctx = await readDriveContext(env, now);
    const tunedState = findState(ctx, drive);
    if (tunedState) out += `\n\n${renderDriveLine(tunedState.row, tunedState.level, tunedState.effBase)}`;
  }
  return out;
}

export const DRIVE_TUNE_TOOL: MCPToolDefinition = {
  name: "drive_tune",
  description: DRIVE_TUNE_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      drive: { type: "string", description: DRIVE_TUNE_PARAMS.drive },
      display_name: { type: "string" },
      panksepp_system: { type: "string" },
      baseline: { type: "number" },
      floor: { type: "number" },
      ceiling: { type: "number" },
      half_life_hours: { type: "number" },
      env_sensitivity: { type: "object", description: DRIVE_TUNE_PARAMS.env_sensitivity },
      body_feel: { type: "array", description: DRIVE_TUNE_PARAMS.body_feel },
      action_bias: { type: "array", description: DRIVE_TUNE_PARAMS.action_bias },
      touch_affinities: { type: "object", description: DRIVE_TUNE_PARAMS.touch_affinities },
      regulation_note: { type: "string" },
      enabled: { type: "boolean", description: DRIVE_TUNE_PARAMS.enabled },
      note: { type: "string", description: DRIVE_TUNE_PARAMS.note }
    },
    required: ["drive"]
  }
};
