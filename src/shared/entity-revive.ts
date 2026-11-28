/**
 * reviveArchivedEntity — the way back out of an archived thing.
 *
 * A thing set to salience 'archive' (by graph_shape archive_old or set_salience, or, before it was removed on
 * 27 Nov 2026, by the night's husk demotion, archived_by 'daemon:husk') is left out of what orient's orphan
 * picker and the rest of the living surface look at. Writing a new memory on it, or rescuing one of its memories
 * from the deep, means it is in use again: it goes back to 'active'.
 *
 * Until audit 6 (27 Nov 2026) only the husk pass's demotions came back, and a hand archive stayed archived
 * whatever was written to it. With archive_old reading "old" from the row's updated_at, which a write never
 * moved, that archived the things a mind used most and kept them there. A mind that wants a thing archived
 * while it still writes to it sets it again, on purpose.
 *
 * updated_at is stamped. These throw. Callers run them AFTER their write has landed, inside
 * try/catch + logReviveFailure: a failed revive must never fail (or, via a client retry, duplicate) the
 * write it follows.
 */

import type { Env } from "../types";
import { dbOf } from "../db";

/** Who the removed husk pass was in archived_by (a column of the baseline schema). Kept so older rows still read. */
export const HUSK_ARCHIVED_BY = "daemon:husk";

export async function reviveArchivedEntity(env: Env, entityId: number | string): Promise<void> {
  const r = await dbOf(env).exec(`UPDATE entities SET salience = 'active', archived_by = NULL, updated_at = NOW()
     WHERE id = $1 AND salience = 'archive'`, [entityId]);
  if (r) console.log(`Entity #${entityId} back from archive (gained a live observation)`);
}

export async function reviveEntityOfObservation(env: Env, observationId: number | string): Promise<void> {
  const r = await dbOf(env).exec(`UPDATE entities SET salience = 'active', archived_by = NULL, updated_at = NOW()
     WHERE salience = 'archive'
       AND id = (SELECT entity_id FROM observations WHERE id = $1 AND archived_at IS NULL)`, [observationId]);
  if (r) console.log(`Entity of observation #${observationId} back from archive (observation rescued)`);
}

export function logReviveFailure(where: string, e: unknown): void {
  console.error(`[${where}] archive revive failed (the write itself succeeded): ${e instanceof Error ? e.message : e}`);
}
