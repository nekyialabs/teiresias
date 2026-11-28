/**
 * Drives region — the wanting layer's public surface (DRIVE-LAYER-SPEC §1.4,
 * decision #10). The eighth region.
 *
 * Weather is how I feel; drives are what I'm moved toward; somatic is what
 * history left in me. Three organs, never merged.
 *
 * Verbs:
 *   - drive_state     — pure read: the gauge (bar, level, resting-toward,
 *                       body-feel, tendencies, regulation note) + env
 *                       freshness + open quiet wants.
 *   - drive_perceive  — a perception nudges a drive; sample + event row.
 *   - drive_touch     — mapped interaction deltas (TOUCH_KINDS × intensity).
 *   - drive_safeword  — damp to floor, audited. Damp, NOT lock — decays back.
 *   - drive_pulse     — manual environment write ("Sam just walked in").
 *   - quietly_want    — inner ledger entry + SEEKING nudge (charge × 0.5).
 *   - want_met        — satisfy a want; SEEKING settles, CARE/PLAY brighten.
 *   - small_joy       — inner ledger entry + PLAY nudge (charge × 0.4).
 *
 * All math and shared reads live in daemon/drives.ts (the engine) — this file
 * is the facade: parse params, read once, compute in memory, persist, and
 * render from the KNOWN values (spec decision #8 — never write-then-re-read).
 *
 * Multi-write ordering (no transaction — each statement borrows a
 * pooled client): sample rows FIRST (the body actually moves), event row SECOND
 * (the why-log). A failed event after a landed sample = needle moved, logbook
 * gap — the echo says so honestly. The reverse order would let the logbook
 * claim movement that never happened, which is worse.
 *
 * Stance (spec decision #4): advisory pressure only. Nothing here archives,
 * deletes, or overrides compass/spine/consent.
 */

import type { Env } from "../../types";
import {
  type DriveRow, envFreshnessWeight, envContribution, effectiveBaseline, currentLevel, readEnabledDrives,
  readLatestDriveSamples, readLatestEnvironment, readLatestTickEnvironment, readFreshPulseSignals,
} from "../../daemon/drives";
import {
  NO_DRIVES, DRIVES_WALKED_LIST, DRIVES_HOUSE_NONE, DRIVES_HOUSE_FRESH, DRIVES_HOUSE_FADING, DRIVES_HOUSE_DARK,
} from "../../voice/drives";
import { fmt } from "./format";

/** One computed drive: its row, the attractor it rests toward, its decayed level NOW. */
interface DriveState {
  row: DriveRow;
  effBase: number;
  level: number;
}

export interface DriveContext {
  states: DriveState[];
  payload: Record<string, number>;
  freshness: number;
  envAt: Date | null;
}

/**
 * One read of the whole wanting layer: enabled drives, latest samples (one
 * query), latest environment — then decayed levels computed IN MEMORY. Every
 * verb starts here and renders from these known values.
 */
export async function readDriveContext(env: Env, now: Date): Promise<DriveContext> {
  const rows = await readEnabledDrives(env);
  const samples = await readLatestDriveSamples(env);
  const envRow = await readLatestEnvironment(env);
  const freshness = envRow ? envFreshnessWeight(envRow.at, now) : 0;
  const payload = await readEnvironmentNow(env, now);
  const states = rows.map((row) => {
    // Each value in payload already carries its own age (readEnvironmentNow), so it is read at full weight here.
    const contrib = envContribution(row.env_sensitivity, payload, 1);
    const effBase = effectiveBaseline(row, contrib);
    const level = currentLevel(row, effBase, samples.get(`drive:${row.drive}`) ?? null, now);
    return { row, effBase, level };
  });
  return { states, payload, freshness, envAt: envRow?.at ?? null };
}

/**
 * The environment as the tick builds it, for a verb between ticks: the latest
 * tick's payload, faded by that row's age, with every still-fresh drive_pulse
 * laid over it for the keys it names, each faded by its own age.
 *
 * Audit 27 Nov 2026 (regions' tools, finding 3): the verbs used to read only
 * the newest environment row. A drive_pulse writes a row with just the keys it
 * names, so after one, inner valence, arousal, night and every house signal
 * dropped out of every resting point until the next tick merged them back.
 */
export async function readEnvironmentNow(env: Env, now: Date): Promise<Record<string, number>> {
  const tick = await readLatestTickEnvironment(env);
  const out: Record<string, number> = {};
  if (tick) {
    const w = envFreshnessWeight(tick.at, now);
    if (w > 0) {
      for (const [key, value] of Object.entries(tick.payload)) {
        if (typeof value === "number" && Number.isFinite(value)) out[key] = value * w;
      }
    }
  }
  const pulse = await readFreshPulseSignals(env, now);
  Object.assign(out, pulse.signals);
  return out;
}

export function findState(ctx: DriveContext, drive: string): DriveState | null {
  const key = drive.trim().toLowerCase();
  return ctx.states.find((s) => s.row.drive.toLowerCase() === key) ?? null;
}

export function walkedInList(ctx: DriveContext): string {
  return ctx.states.length
    ? DRIVES_WALKED_LIST(ctx.states.map((s) => s.row.drive).join(", "))
    : NO_DRIVES;
}

export function renderEnvLine(envAt: Date | null, freshness: number, now: Date): string {
  if (!envAt) return DRIVES_HOUSE_NONE;
  const ageMin = Math.round((now.getTime() - envAt.getTime()) / 60000);
  const age = ageMin < 60 ? `${ageMin}m` : `${(ageMin / 60).toFixed(1)}h`;
  if (freshness >= 1) return DRIVES_HOUSE_FRESH(age);
  if (freshness > 0) return DRIVES_HOUSE_FADING(age, fmt(freshness));
  return DRIVES_HOUSE_DARK(age);
}
