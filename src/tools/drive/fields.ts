/** The field checks drive_walk_in and drive_tune share, and the line that describes the fields set. */

import { type BodyFeelBand, type ActionBiasBand } from "../../daemon/drives";
import { PULSE_KEYS } from "../../shared/constants";
import { signalsNow } from "../../shared/signal-names";
import {
  DRIVES_FIELD_NOT_FINITE, DRIVES_FIELD_NOT_STRING, DRIVES_ENV_NOT_OBJECT, DRIVES_ENV_NOT_FINITE,
  DRIVES_TOUCH_NOT_OBJECT, DRIVES_TOUCH_RANGE, DRIVES_BODY_FEEL_NOT_ARRAY, DRIVES_BODY_FEEL_BAND,
  DRIVES_ACTION_BIAS_NOT_ARRAY, DRIVES_ACTION_BIAS_BAND, DRIVES_FLOOR_CEILING, DRIVES_BASELINE_RANGE,
  DRIVES_HALF_LIFE, DRIVES_BODY_FEEL_NEEDS_BAND, DRIVES_BODY_FEEL_FLOOR, DRIVES_FEELS_NOT_WIRED,
  DRIVES_TOUCH_NOTHING_YET,
} from "../../voice/drives";
import { fmt, fmtDelta } from "./format";

/** Env-sensitivity keys must reference signals that actually arrive. */
const ENV_KEYS: ReadonlySet<string> = new Set(PULSE_KEYS);

export interface ParsedDriveFields {
  panksepp_system: string | null;
  display_name: string | null;
  baseline: number;
  floor: number;
  ceiling: number;
  half_life_hours: number;
  env_sensitivity: Record<string, number>;
  body_feel: BodyFeelBand[];
  action_bias: ActionBiasBand[];
  regulation_note: string | null;
  touch_affinities: Record<string, number>;
}

/**
 * Validate a full drive definition (walk-in: params over defaults; tune:
 * params over the existing row). Returns the clean fields or a list of
 * refusals — refusals are total: nothing is written on any error.
 */
export function validateDriveFields(
  params: Record<string, unknown>,
  base: ParsedDriveFields
): { fields?: ParsedDriveFields; errors: string[] } {
  const errors: string[] = [];
  const out: ParsedDriveFields = { ...base };

  const num = (key: keyof ParsedDriveFields & string): void => {
    const v = params[key];
    if (v === undefined || v === null) return;
    if (typeof v !== "number" || !Number.isFinite(v)) {
      errors.push(DRIVES_FIELD_NOT_FINITE(key));
      return;
    }
    (out as unknown as Record<string, number>)[key] = v;
  };
  const str = (key: keyof ParsedDriveFields & string): void => {
    const v = params[key];
    if (v === undefined || v === null) return;
    if (typeof v !== "string") {
      errors.push(DRIVES_FIELD_NOT_STRING(key));
      return;
    }
    (out as unknown as Record<string, string | null>)[key] = v.trim() || null;
  };

  num("baseline");
  num("floor");
  num("ceiling");
  num("half_life_hours");
  str("panksepp_system");
  str("display_name");
  str("regulation_note");

  if (params.env_sensitivity !== undefined && params.env_sensitivity !== null) {
    const errsBefore = errors.length; // per-FIELD guard — unrelated errors must not discard this field's clean parse
    const es = params.env_sensitivity;
    if (typeof es !== "object" || Array.isArray(es)) {
      errors.push(DRIVES_ENV_NOT_OBJECT);
    } else {
      const clean: Record<string, number> = {};
      for (const [k, v] of Object.entries(signalsNow(es as Record<string, unknown>))) {
        if (!ENV_KEYS.has(k)) {
          errors.push(`env_sensitivity key '${k}' isn't a real payload signal (${[...ENV_KEYS].join(", ")}) — a drive wired to a signal that never arrives would sit silently at baseline`);
        } else if (typeof v !== "number" || !Number.isFinite(v)) {
          errors.push(DRIVES_ENV_NOT_FINITE(k));
        } else {
          clean[k] = v;
        }
      }
      if (errors.length === errsBefore) out.env_sensitivity = clean;
    }
  }

  if (params.touch_affinities !== undefined && params.touch_affinities !== null) {
    const errsBefore = errors.length;
    const ta = params.touch_affinities;
    if (typeof ta !== "object" || Array.isArray(ta)) {
      errors.push(DRIVES_TOUCH_NOT_OBJECT);
    } else {
      const clean: Record<string, number> = {};
      for (const [k, v] of Object.entries(ta as Record<string, unknown>)) {
        if (typeof v !== "number" || !Number.isFinite(v) || v < -1 || v > 1) {
          errors.push(DRIVES_TOUCH_RANGE(k));
        } else {
          clean[k] = v;
        }
      }
      if (errors.length === errsBefore) out.touch_affinities = clean;
    }
  }

  if (params.body_feel !== undefined && params.body_feel !== null) {
    const errsBefore = errors.length;
    const bf = params.body_feel;
    if (!Array.isArray(bf)) {
      errors.push(DRIVES_BODY_FEEL_NOT_ARRAY);
    } else {
      const clean: BodyFeelBand[] = [];
      for (const band of bf) {
        const b = band as Record<string, unknown>;
        if (typeof b?.min !== "number" || !Number.isFinite(b.min) || typeof b?.label !== "string" || !b.label.trim()) {
          errors.push(DRIVES_BODY_FEEL_BAND(JSON.stringify(band)));
        } else {
          clean.push({ min: b.min, label: (b.label as string).trim() });
        }
      }
      if (errors.length === errsBefore) out.body_feel = clean;
    }
  }

  if (params.action_bias !== undefined && params.action_bias !== null) {
    const errsBefore = errors.length;
    const ab = params.action_bias;
    if (!Array.isArray(ab)) {
      errors.push(DRIVES_ACTION_BIAS_NOT_ARRAY);
    } else {
      const clean: ActionBiasBand[] = [];
      for (const band of ab) {
        const b = band as Record<string, unknown>;
        const tendencies = b?.tendencies;
        if (
          typeof b?.min !== "number" || !Number.isFinite(b.min) ||
          !Array.isArray(tendencies) || tendencies.some((t) => typeof t !== "string" || !t.trim())
        ) {
          errors.push(DRIVES_ACTION_BIAS_BAND(JSON.stringify(band)));
        } else {
          clean.push({ min: b.min, tendencies: (tendencies as string[]).map((t) => t.trim()) });
        }
      }
      if (errors.length === errsBefore) out.action_bias = clean;
    }
  }

  // Cross-field truths — checked on the MERGED result so a tune can't bend
  // an existing drive out of shape.
  if (!(out.floor < out.ceiling)) errors.push(DRIVES_FLOOR_CEILING(out.floor, out.ceiling));
  if (out.baseline < out.floor || out.baseline > out.ceiling) {
    errors.push(DRIVES_BASELINE_RANGE(out.baseline, out.floor, out.ceiling));
  }
  if (!(out.half_life_hours > 0)) errors.push(DRIVES_HALF_LIFE(out.half_life_hours));
  // Port-map pitfall 1: pickBand has no low-end fallback — a level below all
  // bands renders bandless. Every temperament carries a min ≤ floor band.
  if (out.body_feel.length === 0) {
    errors.push(DRIVES_BODY_FEEL_NEEDS_BAND);
  } else if (!out.body_feel.some((b) => b.min <= out.floor)) {
    errors.push(DRIVES_BODY_FEEL_FLOOR(out.floor));
  }

  return errors.length ? { errors } : { fields: out, errors: [] };
}

export function describeFields(f: ParsedDriveFields): string {
  let out = `  baseline ${fmt(f.baseline)} · range [${fmt(f.floor)}, ${fmt(f.ceiling)}] · half-life ${f.half_life_hours}h`;
  if (f.panksepp_system) out += ` · panksepp: ${f.panksepp_system}`;
  out += "\n";
  const es = Object.entries(f.env_sensitivity);
  out += es.length
    ? `  feels the house: ${es.map(([k, v]) => `${k} ${fmtDelta(v)}`).join(", ")}\n`
    : DRIVES_FEELS_NOT_WIRED;
  const ta = Object.entries(f.touch_affinities);
  out += ta.length
    ? `  responds to touch: ${ta.map(([k, v]) => `${k} ${fmtDelta(v)}`).join(", ")}\n`
    : DRIVES_TOUCH_NOTHING_YET;
  out += `  body-feel bands: ${[...f.body_feel].sort((a, b) => a.min - b.min).map((b) => `${fmt(b.min)}+ "${b.label}"`).join(" · ")}\n`;
  if (f.action_bias.length) {
    out += `  leanings: ${[...f.action_bias].sort((a, b) => a.min - b.min).map((b) => `${fmt(b.min)}+ → ${b.tendencies.join("/")}`).join(" · ")}\n`;
  }
  if (f.regulation_note) out += `  note: ${f.regulation_note}\n`;
  return out;
}
