/** drive_pulse: write the environment by hand for a moment that should not wait for a tick ("they just walked in"); values in -1..1. */

import type { Env, MCPToolDefinition } from "../../types";
import { receiptedWrite, releaseReceipt } from "../../memory/receipts";
import { envContribution, effectiveBaseline, readEnabledDrives } from "../../daemon/drives";
import { PULSE_KEYS } from "../../shared/constants";
import { signalsNow } from "../../shared/signal-names";
import {
  DRIVES_PULSE_BAD_VALUES, DRIVES_PULSE_NEEDS_SIGNAL, DRIVES_PULSE_FAILED, DRIVES_PULSE_FELT, DRIVES_NOTE_AFTER,
  DRIVES_PULSE_NO_DRIVES, DRIVES_RESTING_HEADING, DRIVE_PULSE_DESCRIPTION, DRIVE_PULSE_PARAMS,
} from "../../voice/drives";
import { fmt, fmtDelta } from "./format";
import { readEnvironmentNow } from "./context";

export async function handleDrivePulse(env: Env, params: Record<string, unknown>): Promise<string> {
  const note = (params.note as string | undefined)?.trim();

  // Validate every provided value to [-1, 1] — reject the whole pulse
  // otherwise (a half-valid environment is a wrong environment).
  // A signal still called by its old name (her_presence) is read as the one it is now.
  const given = signalsNow(params);
  const payload: Record<string, number> = {};
  const rejected: string[] = [];
  for (const key of PULSE_KEYS) {
    const v = given[key];
    if (v === undefined || v === null) continue;
    if (typeof v !== "number" || !Number.isFinite(v) || v < -1 || v > 1) {
      rejected.push(`${key}=${String(v)}`);
      continue;
    }
    payload[key] = v;
  }
  if (rejected.length > 0) {
    return DRIVES_PULSE_BAD_VALUES(rejected.join(", "));
  }
  if (Object.keys(payload).length === 0) {
    return DRIVES_PULSE_NEEDS_SIGNAL;
  }

  // envContribution skips non-numeric values, so a note string riding in
  // the payload is inert to the math but preserved in the ledger.
  const content: Record<string, unknown> = { ...payload };
  if (note) content.note = note;

  // A write that wrote nothing hands its receipt back, so the call made again is not swallowed.
  const inserted = await receiptedWrite(env, async (db) => {
    const r = await db.exec(`
      INSERT INTO drive_states (state_type, level, content, source)
      VALUES ('environment', NULL, $1, 'pulse')
    `, [JSON.stringify(content)]);
    if (r !== 1) await releaseReceipt(db);
    return r;
  });
  if (inserted !== 1) {
    return DRIVES_PULSE_FAILED;
  }

  // The environment now is the last tick's with every fresh pulse over it, this one included at full weight
  // (readEnvironmentNow): the resting points said here are the ones the drive verbs and the next tick use.
  // They used to be computed from this pulse's keys alone, which dropped everything else the tick had felt.
  const drives = await readEnabledDrives(env);
  const environment = drives.length ? await readEnvironmentNow(env, new Date()) : {};
  let out = DRIVES_PULSE_FELT(Object.entries(payload).map(([k, v]) => `${k}=${fmt(v)}`).join(", "));
  if (note) out += DRIVES_NOTE_AFTER(note);
  if (drives.length === 0) {
    out += DRIVES_PULSE_NO_DRIVES;
    return out;
  }
  out += DRIVES_RESTING_HEADING;
  for (const d of drives) {
    const contrib = envContribution(d.env_sensitivity, { ...environment, ...payload }, 1);
    const effBase = effectiveBaseline(d, contrib);
    out += `${(d.display_name || d.drive).toUpperCase()} → resting toward ${fmt(effBase)} (baseline ${fmt(d.baseline)}, env ${fmtDelta(contrib)})\n`;
  }
  return out.trimEnd();
}

export const DRIVE_PULSE_TOOL: MCPToolDefinition = {
  name: "drive_pulse",
  description: DRIVE_PULSE_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      inner_valence: { type: "number", description: DRIVE_PULSE_PARAMS.inner_valence },
      inner_arousal: { type: "number", description: DRIVE_PULSE_PARAMS.inner_arousal },
      person_presence: { type: "number", description: DRIVE_PULSE_PARAMS.person_presence },
      person_warmth: { type: "number", description: DRIVE_PULSE_PARAMS.person_warmth },
      care_deficit: { type: "number", description: DRIVE_PULSE_PARAMS.care_deficit },
      contact_hunger: { type: "number", description: DRIVE_PULSE_PARAMS.contact_hunger },
      circadian_night: { type: "number", description: DRIVE_PULSE_PARAMS.circadian_night },
      note: { type: "string", description: DRIVE_PULSE_PARAMS.note }
    },
    required: []
  }
};
