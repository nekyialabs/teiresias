/**
 * The redolence cursor (item 17, 25 Oct 2026; Simon: "a cue walks once").
 *
 * Redolence reads the observations of the last 40 minutes as its cues, against
 * a tick every 30 minutes, so each memory was a cue for two ticks and could
 * raise a riser twice. The overlap was never intended (the window is only wide
 * enough to cover a late tick). Each fresh memory is now a cue for ONE tick:
 * the ids walked are kept here, and a later tick leaves them out. Reflection
 * needs no cursor of its own: a memory a reflection reflected on is cited
 * ('reflects_on'), and the next reflection leaves cited memories out.
 *
 * The cursor is a row of `subconscious` (id 5, state_type 'redolence_cues'), a list
 * of {id, at}: an id is kept while its memory could still be in the window
 * (CURSOR_KEEP_HOURS) and dropped after. No second chance is given to a cue
 * that was in the window and not walked (more than REDOLENCE_MAX_CUES fresh
 * memories in a tick): it is walked on the next tick if it is still in the
 * window, and not after. If the cursor cannot be read the pass walks what is in
 * the window, as it always did, and says so; if it cannot be kept, the same.
 */

import type { Env } from "../types";
import { dbOf } from "../db";

/** The cursor's row in subconscious (1 is the daemon's snapshot, 4 the commitments cursor). */
const CURSOR_ID = 5;
const STATE_TYPE = "redolence_cues";
/** Hours an id stays in the cursor: well past the window, so a late tick still finds it. */
const CURSOR_KEEP_HOURS = 3;

export interface WalkedCue {
  id: number;
  /** When the memory was added (ISO), so the cursor can drop it once it could no longer be a cue. */
  at: string;
}

let warnedRead = false;
let warnedWrite = false;

/** The cues already walked. An unreadable cursor is an empty one (and logged once). */
export async function readWalkedCues(env: Env): Promise<WalkedCue[]> {
  try {
    const row = await dbOf(env).one(`SELECT data FROM subconscious WHERE id = $1 AND state_type = $2`, [CURSOR_ID, STATE_TYPE]);
    if (!row) return [];
    const parsed = JSON.parse(String(row.data)) as { walked?: unknown };
    if (!Array.isArray(parsed.walked)) return [];
    return parsed.walked
      .filter((w): w is WalkedCue => !!w && typeof (w as WalkedCue).id === "number" && typeof (w as WalkedCue).at === "string");
  } catch (e) {
    if (!warnedRead) {
      warnedRead = true;
      console.error(`[redolence] cue cursor not read; walking what is in the window (logged once): ${e instanceof Error ? e.message : e}`);
    }
    return [];
  }
}

/** Keep the cues walked: the earlier ones still in reach, and these. Never throws. */
export async function keepWalkedCues(env: Env, before: WalkedCue[], walked: WalkedCue[], now: Date = new Date()): Promise<void> {
  const reach = now.getTime() - CURSOR_KEEP_HOURS * 3600e3;
  const byId = new Map<number, WalkedCue>();
  for (const w of [...before, ...walked]) {
    if (new Date(w.at).getTime() >= reach) byId.set(w.id, w);
  }
  try {
    const json = JSON.stringify({ walked: [...byId.values()] });
    await dbOf(env).exec(`
      INSERT INTO subconscious (id, state_type, data, updated_at) VALUES ($1, $2, $3, $4)
      ON CONFLICT(id) DO UPDATE SET data = $5, updated_at = $6
    `, [CURSOR_ID, STATE_TYPE, json, now.toISOString(), json, now.toISOString()]);
  } catch (e) {
    if (!warnedWrite) {
      warnedWrite = true;
      console.error(`[redolence] cue cursor not kept; a cue may be walked twice (logged once): ${e instanceof Error ? e.message : e}`);
    }
  }
}
