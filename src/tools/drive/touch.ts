/** drive_touch: a kind of interaction touches several drives, each through its own touch_affinities. */

import type { Env, MCPToolDefinition } from "../../types";
import { CANONICAL_TOUCH_KINDS, availableTouchKinds, applyTouch } from "../../daemon/drives";
import {
  NO_DRIVES, DRIVES_TOUCH_BAD_INTENSITY, DRIVES_TOUCH_PERCEPTION, DRIVES_NO_RESPONDING_KIND,
  DRIVES_TOUCH_NONE_RESPOND, DRIVES_EVENT_LOGGED_ANYWAY, DRIVES_NO_RESPONDING, DRIVES_TOUCH_FELT_NOTHING,
  DRIVES_EVENT_PAREN, DRIVES_TOUCH_HEADING, DRIVES_EVENT_PAREN_BARE, DRIVE_TOUCH_DESCRIPTION, DRIVE_TOUCH_PARAMS,
} from "../../voice/drives";
import { clamp, fmt, fmtDelta } from "./format";
import { readDriveContext } from "./context";
import { insertEvent, insertSamples } from "./nudges";

// ============================================================
// drive_touch — mapped interaction deltas.
// ============================================================

export async function handleDriveTouch(env: Env, params: Record<string, unknown>): Promise<string> {
  const kind = (params.kind as string | undefined)?.trim();
  const what = (params.what as string | undefined)?.trim();
  const intensityRaw = (params.intensity as number | undefined) ?? 0.6;

  if (!kind) {
    return `drive {action: "touch"} needs \`kind\`. Canonical kinds: ${CANONICAL_TOUCH_KINDS.join(", ")} — live kinds are whatever the walked-in drives' touch_affinities respond to.`;
  }
  if (typeof intensityRaw !== "number" || !Number.isFinite(intensityRaw)) {
    return DRIVES_TOUCH_BAD_INTENSITY;
  }
  const intensity = clamp(intensityRaw, 0, 1);
  const perception = DRIVES_TOUCH_PERCEPTION(kind, what ? ` — ${what}` : "");

  const now = new Date();
  const ctx = await readDriveContext(env, now);
  if (ctx.states.length === 0) return NO_DRIVES;

  // Kinds are DATA (drives.touch_affinities, migration 0012) — the live
  // vocabulary is whatever the walked-in temperament responds to.
  const kinds = availableTouchKinds(ctx.states.map((s) => s.row));
  if (!kinds.includes(kind)) {
    // Unresponsive kind: still log the event (the interaction was real),
    // then teach the live kinds list.
    const ev = await insertEvent(env, perception, {}, undefined, DRIVES_NO_RESPONDING_KIND(kind));
    let out = kinds.length
      ? DRIVES_TOUCH_NONE_RESPOND(kind, kinds.join(", "))
      : `No walked-in drive has touch_affinities yet — touch moves nothing until they're tuned in (drive {action: "tune"}). Canonical kinds: ${CANONICAL_TOUCH_KINDS.join(", ")}.`;
    out += ev.id !== null ? DRIVES_EVENT_LOGGED_ANYWAY(ev.id) : `\n⚠ ${ev.warning}`;
    return out;
  }

  // Engine applies each drive's own affinity delta × intensity on the
  // decayed levels.
  const results = applyTouch(
    kind,
    intensity,
    ctx.states.map((s) => ({ row: s.row, level: s.level }))
  );

  if (results.length === 0) {
    // Defensive — kinds came from the same rows, so this shouldn't happen.
    const ev = await insertEvent(env, perception, {}, undefined, DRIVES_NO_RESPONDING);
    let out = DRIVES_TOUCH_FELT_NOTHING(kind);
    out += ev.id !== null ? DRIVES_EVENT_PAREN(ev.id) : ` ⚠ ${ev.warning}`;
    return out;
  }

  const warnings: string[] = [];
  const sampleWarn = await insertSamples(
    env,
    results.map((r) => ({
      drive: r.drive,
      level: r.level,
      content: { applied: r.applied, recorded: r.recorded, perception },
    })),
    "touch"
  );
  if (sampleWarn) warnings.push(sampleWarn);

  const deltas: Record<string, number> = {};
  for (const r of results) deltas[r.drive] = r.recorded;
  const ev = await insertEvent(env, perception, deltas, { kind, intensity });
  if (ev.warning) warnings.push(ev.warning);

  const byDrive = new Map(ctx.states.map((s) => [s.row.drive, s]));
  let out = DRIVES_TOUCH_HEADING(kind, what ? ` (${what})` : "", fmt(intensity));
  for (const r of results) {
    const s = byDrive.get(r.drive)!;
    const before = s.level;
    out += `${(s.row.display_name || r.drive).toUpperCase()}: ${fmt(before)} → ${fmt(r.level)} (applied ${fmtDelta(r.applied)}, body accepted ${fmtDelta(r.recorded)})\n`;
  }
  if (ev.id !== null) out += DRIVES_EVENT_PAREN_BARE(ev.id);
  if (warnings.length) out += `\n⚠ ${warnings.join("; ")}`;
  return out;
}

export const DRIVE_TOUCH_TOOL: MCPToolDefinition = {
  name: "drive_touch",
  description: DRIVE_TOUCH_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      kind: { type: "string", description: DRIVE_TOUCH_PARAMS.kind },
      what: { type: "string", description: DRIVE_TOUCH_PARAMS.what },
      intensity: { type: "number", description: DRIVE_TOUCH_PARAMS.intensity }
    },
    required: ["kind"]
  }
};
