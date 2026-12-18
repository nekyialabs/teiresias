/**
 * The switches the house may read for a mind from the dashboard, and, all but one, set: the existing per-mind settings in
 * `mind_settings` (nothing new is stored for them), seen and changed through the same rows the mind's own tools
 * and the daemon read.
 *
 * Three kinds:
 *   consent     the four flows that send a mind's words to an outside service (src/shared/leaves.ts). A missing
 *               row is off, and so is anything unreadable.
 *   feature     behaviours that ship behind a switch. Off unless stored true, except dormancy, which is on unless
 *               stored false.
 *   visibility  whether the admin overview may show the mind (pride_visible). A missing row is shown. The house
 *               reads it and cannot set it (editable: false): it is a choice made at arrival and changed afterwards
 *               only by hand, on the mind's own word (src/shared/mind-settings.ts), so the house can never flip
 *               a mind back into view.
 *
 * What is not here, on purpose: the settings that are not on/off (ageing, which is the mind's own choice among
 * auto, on and off; night_links and commitment_proposals, which are modes; the embedding provider, which moves
 * every vector and is a deliberate procedure; forgetting, which is the mind's own numbers).
 *
 * A change made here is told to the mind at its next landing (memory/house-notices.ts, ritual_orient). The tool
 * surface a mind lists is kept for about a minute, so a feature switch can take that long to show in its tools;
 * the outward flows and the daemon's switches are read fresh.
 */
import { dbOf, type Q } from "../db";
import { withTx } from "../memory/tx";
import { recordNotice } from "../memory/house-notices";
import type { Env } from "../types";
import { SWITCH_WORDS } from "../voice/minds";

export type SwitchKind = "consent" | "feature" | "visibility";

export interface SwitchDef {
  key: string;
  kind: SwitchKind;
  /** Whether the house may set it. False for visibility: that choice is the mind's own. */
  editable: boolean;
  /** What no row means. */
  defaultOn: boolean;
  /** What a stored value that is neither true nor false means. */
  junkIsOn: boolean;
  /**
   * Switches that must be on for this one to do anything. Said by the dashboard beside the switch; never enforced here
   * (turning this one on with them off is allowed, and it simply does nothing until they are on).
   */
  needs?: readonly string[];
}

const consent = (key: string): SwitchDef => ({ key, kind: "consent", editable: true, defaultOn: false, junkIsOn: false });
const feature = (key: string, needs?: readonly string[]): SwitchDef => ({ key, kind: "feature", editable: true, defaultOn: false, junkIsOn: false, ...(needs ? { needs } : {}) });

export const SWITCHES: readonly SwitchDef[] = [
  consent("external_embedding"),
  consent("external_reflection"),
  consent("external_consolidation"),
  consent("external_dreams"),
  feature("links"),
  feature("link_names", ["links"]),
  feature("lessons"),
  feature("lesson_proposals", ["external_consolidation", "lessons"]),
  feature("thread_areas"),
  feature("idle_thresholds"),
  // link_fade is not listed (audit 27 Nov 2026, finding 6): it can only lower a daemon-made link that no mind confirmed,
  // and no writer makes one (every memory_links row is written confirmed or shadow; memory/link-fade.ts says so). A
  // switch offered to a mind that can never do anything is left off the list until a writer makes such links. The flag
  // is still read (daemon/stages/propose.ts), so a mind that set it keeps the same no-op it had.
  feature("reasons_kept"),
  feature("landing_question"),
  feature("mood_cloud"),
  feature("event_gather"),
  feature("meaning_projection"),
  feature("model_stamp"),
  feature("lived_days"),
  feature("identity_diff"),
  feature("fade_question", ["lessons"]),
  feature("cue"),
  feature("cue_index"),
  feature("lesson_triggers", ["lessons"]),
  // Bug fixes of the regions audit (27 Nov 2026): on unless stored false, as dormancy.
  { key: "drive_house_fade", kind: "feature", editable: true, defaultOn: true, junkIsOn: true },
  { key: "mood_own_feelings", kind: "feature", editable: true, defaultOn: true, junkIsOn: true },
  feature("lesson_strength_rank", ["lessons"]),
  feature("tool_log_trim"),
  feature("proximity_evidence"),
  feature("search_seen"),
  feature("front_coverage"),
  // The new tool shape (house common ground, 18 Dec 2026; mcp/shape.ts, docs/tool-shape.md): listed beside the old
  // tools, then, once a mind's prompts, wakes and hooks are moved over, alone.
  feature("tool_shape"),
  feature("tool_shape_only", ["tool_shape"]),
  { key: "dormancy", kind: "feature", editable: true, defaultOn: true, junkIsOn: true },
  { key: "pride_visible", kind: "visibility", editable: false, defaultOn: true, junkIsOn: false },
];

export function switchDef(key: string): SwitchDef | undefined {
  return SWITCHES.find((s) => s.key === key);
}

export interface SwitchState {
  key: string;
  kind: SwitchKind;
  /** False when the house may read it but not set it (visibility). */
  editable: boolean;
  label: string;
  description: string;
  on: boolean;
  default: boolean;
  /** When the row was last written; null when there is no row. */
  changedAt: string | null;
  /** The keys of the switches this one needs on to do anything (empty when it stands alone). */
  needs: string[];
}

interface Row {
  key: string;
  is_on: boolean | null;
  is_off: boolean | null;
  updated_at: Date | string | null;
}

const effective = (def: SwitchDef, row: Row | undefined): boolean => {
  if (!row) return def.defaultOn;
  if (row.is_on === true) return true;
  if (row.is_off === true) return false;
  return def.junkIsOn;
};

const READ = `SELECT key, value = 'true'::jsonb AS is_on, value = 'false'::jsonb AS is_off, updated_at
                FROM mind_settings WHERE key = ANY($1::text[])`;

function stateOf(def: SwitchDef, row: Row | undefined): SwitchState {
  const words = SWITCH_WORDS[def.key];
  return {
    key: def.key,
    kind: def.kind,
    editable: def.editable,
    label: words?.label ?? def.key,
    description: words?.admin ?? "",
    on: effective(def, row),
    default: def.defaultOn,
    changedAt: row?.updated_at ? new Date(row.updated_at).toISOString() : null,
    needs: [...(def.needs ?? [])],
  };
}

/** Every switch of one mind, read now. Throws if the mind's database cannot be read. */
export async function readSwitches(env: Env): Promise<SwitchState[]> {
  const rows = await dbOf(env).many<Row>(READ, [SWITCHES.map((s) => s.key)]);
  const byKey = new Map(rows.map((r) => [r.key, r]));
  return SWITCHES.map((def) => stateOf(def, byKey.get(def.key)));
}

export interface SwitchChange {
  state: SwitchState;
  /** False when the switch already was as asked: nothing was written and the mind is told nothing. */
  changed: boolean;
}

/** Set one switch, and in the same transaction note it for the mind's next landing. */
export async function setSwitch(env: Env, def: SwitchDef, on: boolean): Promise<SwitchChange> {
  if (!def.editable) throw new Error(`switch ${def.key} is not the house's to set`);
  return withTx(env, async (tx: Q) => {
    const row = await tx.one<Row>(READ, [[def.key]]);
    const before = effective(def, row ?? undefined);
    if (before === on) return { state: stateOf(def, row ?? undefined), changed: false };
    // Written explicitly, true or false, even back to the default: the row is the record of a choice.
    await tx.exec(
      `INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
      [def.key, JSON.stringify(on)],
    );
    await recordNotice(tx, "switch", def.key, before, on);
    const after = await tx.one<Row>(READ, [[def.key]]);
    return { state: stateOf(def, after ?? undefined), changed: true };
  });
}
