/**
 * Where a row's knowing came from (told_by_* columns). Split out of
 * memory/events.ts (Phase 2 D5) so that events.ts and self.ts, which each need
 * it, do not need each other for it.
 */

import { type Tx } from "./tx";

/** A teller: an entity when one carries the exact name, otherwise a note. Never created. */
export async function teller(tx: Tx, name: string | null): Promise<{ entityId: number | null; note: string | null }> {
  if (!name) return { entityId: null, note: null };
  const found = await tx.one(`SELECT id FROM entities WHERE name = $1`, [name]);
  return found ? { entityId: Number(found.id), note: null } : { entityId: null, note: name };
}

/**
 * Where a row's knowing came from, for its told_by_* columns. told: the
 * teller (an entity by exact name, else a note). read: what was read, kept
 * verbatim as the note and never matched to an entity: a title or a URL is
 * a text, not someone who told, and an entity's name can change or the
 * entity go (told_by_entity_id is ON DELETE SET NULL). Anything else: none.
 */
export async function sourceOf(tx: Tx, knownAs: string, name: string | null): Promise<{ entityId: number | null; note: string | null }> {
  if (knownAs === "told") return teller(tx, name);
  if (knownAs === "read") return { entityId: null, note: name };
  return { entityId: null, note: null };
}
