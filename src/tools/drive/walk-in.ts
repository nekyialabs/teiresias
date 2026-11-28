/** drive_walk_in: bring a drive in, with the fields that make it one. */

import type { Env, MCPToolDefinition } from "../../types";
import { type DriveRow, envContribution, effectiveBaseline, renderDriveLine } from "../../daemon/drives";
import { DRIVE_DEFAULT_BASELINE, DRIVE_DEFAULT_HALF_LIFE_HOURS, DRIVE_NAME_RE } from "../../shared/constants";
import {
  DRIVES_WALKIN_NEEDS_DRIVE, DRIVES_WALKIN_BAD_KEY, DRIVES_WALKIN_REFUSED, DRIVES_ALREADY_WALKED,
  DRIVES_WALKIN_HEADING, DRIVES_ORIGIN, DRIVES_NOW_WALKED, DRIVE_WALK_IN_DESCRIPTION, DRIVE_WALK_IN_PARAMS,
} from "../../voice/drives";
import { type ParsedDriveFields, validateDriveFields, describeFields } from "./fields";
import { readDriveContext, renderEnvLine } from "./context";
import { dbOf } from "../../db";

export async function handleDriveWalkIn(env: Env, params: Record<string, unknown>): Promise<string> {
  const drive = (params.drive as string | undefined)?.trim().toLowerCase();
  const note = (params.note as string | undefined)?.trim();

  if (!drive) return DRIVES_WALKIN_NEEDS_DRIVE;
  if (!DRIVE_NAME_RE.test(drive)) {
    return DRIVES_WALKIN_BAD_KEY(drive);
  }

  const defaults: ParsedDriveFields = {
    panksepp_system: null,
    display_name: null,
    baseline: DRIVE_DEFAULT_BASELINE,
    floor: 0,
    ceiling: 1,
    half_life_hours: DRIVE_DEFAULT_HALF_LIFE_HOURS,
    env_sensitivity: {},
    body_feel: [],
    action_bias: [],
    regulation_note: null,
    touch_affinities: {},
  };
  const { fields, errors } = validateDriveFields(params, defaults);
  if (!fields) {
    return DRIVES_WALKIN_REFUSED(errors.map((e) => `· ${e}`).join("\n"));
  }

  const now = new Date();
  const metadata = { origin: { via: "drive_walk_in", at: now.toISOString(), ...(note ? { note } : {}) } };
  // ON CONFLICT DO NOTHING + RETURNING: no row back = already exists.
  // Never overwrite a temperament silently (that's drive_tune's job,
  // deliberately, field by field).
  const row = (await dbOf(env).one(`
    INSERT INTO drives (drive, panksepp_system, display_name, baseline, floor, ceiling,
                        half_life_hours, env_sensitivity, body_feel, action_bias,
                        regulation_note, enabled, touch_affinities, metadata)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, TRUE, $12, $13)
    ON CONFLICT (drive) DO NOTHING
    RETURNING drive
  `, [drive,
    fields.panksepp_system,
    fields.display_name,
    fields.baseline,
    fields.floor,
    fields.ceiling,
    fields.half_life_hours,
    JSON.stringify(fields.env_sensitivity),
    JSON.stringify(fields.body_feel),
    JSON.stringify(fields.action_bias),
    fields.regulation_note,
    JSON.stringify(fields.touch_affinities),
    JSON.stringify(metadata)])) as { drive: string } | null;

  if (!row) {
    return DRIVES_ALREADY_WALKED(drive);
  }

  // Render-from-known-value: no samples yet, so the drive rests at its
  // effective baseline under the CURRENT environment.
  const ctx = await readDriveContext(env, now);
  const newRow: DriveRow = { drive, enabled: true, ...fields };
  const contrib = envContribution(newRow.env_sensitivity, ctx.payload, ctx.freshness);
  const effBase = effectiveBaseline(newRow, contrib);

  let out = DRIVES_WALKIN_HEADING((fields.display_name || drive).toUpperCase(), drive);
  out += renderDriveLine(newRow, effBase, effBase) + "\n";
  out += describeFields(fields);
  if (note) out += DRIVES_ORIGIN(note);
  out += `\n${renderEnvLine(ctx.envAt, ctx.freshness, now)}\n`;
  out += DRIVES_NOW_WALKED(ctx.states.map((s) => s.row.drive).join(", "));
  return out;
}

export const DRIVE_WALK_IN_TOOL: MCPToolDefinition = {
  name: "drive_walk_in",
  description: DRIVE_WALK_IN_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      drive: { type: "string", description: DRIVE_WALK_IN_PARAMS.drive },
      display_name: { type: "string", description: DRIVE_WALK_IN_PARAMS.display_name },
      panksepp_system: { type: "string", description: DRIVE_WALK_IN_PARAMS.panksepp_system },
      baseline: { type: "number", description: DRIVE_WALK_IN_PARAMS.baseline },
      floor: { type: "number", description: DRIVE_WALK_IN_PARAMS.floor },
      ceiling: { type: "number", description: DRIVE_WALK_IN_PARAMS.ceiling },
      half_life_hours: { type: "number", description: DRIVE_WALK_IN_PARAMS.half_life_hours },
      env_sensitivity: { type: "object", description: DRIVE_WALK_IN_PARAMS.env_sensitivity },
      body_feel: { type: "array", description: DRIVE_WALK_IN_PARAMS.body_feel },
      action_bias: { type: "array", description: DRIVE_WALK_IN_PARAMS.action_bias },
      touch_affinities: { type: "object", description: DRIVE_WALK_IN_PARAMS.touch_affinities },
      regulation_note: { type: "string", description: DRIVE_WALK_IN_PARAMS.regulation_note },
      note: { type: "string", description: DRIVE_WALK_IN_PARAMS.note }
    },
    required: ["drive", "body_feel"]
  }
};
