/**
 * thread_entities helper — populate the join table on thread writes.
 *
 * Mirrors the substring-match logic the bond_enter handler used to do at
 * read time. Run once at write time so reads are indexed lookups.
 *
 * Links round 2: for a mind with `links` AND `link_names` on, the words are read by the name scanner (memory/name-scan.ts), the one the
 * night's name pass uses, so a thread gets every thing it names (a place, a project, not only a person), by a name or an alias, on word
 * boundaries ("Noraville" is not "Nora"), and skipping the names the scanner skips (too short, a common English word, shared by two
 * things, the mind's own self). The table it writes is the same (thread_entities, role 'mentioned') and so are its callers. For any other
 * mind (links off, or link_names off) it is byte for byte what it was: the people of the `people` table, a name of 3 characters or
 * more, found anywhere in the words.
 */

import type { Env } from "../types";
import { entitiesByCase } from "../memory/entity-resolve";
import { buildNameScanner } from "../memory/name-scan";
import { loadScanThings } from "../memory/name-links";
import { readNamePassOn } from "./mind-settings";
import { dbOf, type Q, marks } from "../db";

export async function populateThreadEntities(
  env: Env,
  threadId: string,
  content: string,
  context?: string | null
): Promise<void> {
  const search = `${content || ""}\n${context || ""}`.toLowerCase();
  if (!search.trim()) return;

  if (await readNamePassOn(env)) {
    const { things, allow } = await loadScanThings(dbOf(env));
    const found = buildNameScanner(things, { allow }).scan(`${content || ""}\n${context || ""}`);
    for (const hit of found.things) {
      await dbOf(env).exec(`INSERT INTO thread_entities (thread_id, entity_id, role)
         VALUES ($1, $2, 'mentioned')
         ON CONFLICT (thread_id, entity_id, role) DO NOTHING`, [threadId, hit.id]);
    }
    return;
  }

  const peopleResult = await dbOf(env).many(`SELECT id, name FROM people WHERE length(name) >= 3`);
  const people = peopleResult as Array<{ id: number; name: string }>;

  for (const p of people) {
    if (!search.includes(p.name.toLowerCase())) continue;
    await dbOf(env).exec(`INSERT INTO thread_entities (thread_id, entity_id, role)
       VALUES ($1, $2, 'mentioned')
       ON CONFLICT (thread_id, entity_id, role) DO NOTHING`, [threadId, p.id]);
  }
}

// ---------------------------------------------------------------------------
// Explicit people tags (sleep wave, thread_areas).
//
// A thread's people are tags, not areas: thread_entities rows with the role
// 'tagged', beside the 'mentioned' rows populateThreadEntities finds in the
// words. A tag is the mind's own word and is never removed by a re-scan.
// ---------------------------------------------------------------------------

/** The thread_entities role of an explicit people tag. */
const THREAD_TAG_ROLE = "tagged";

/** Anything that can run a statement: dbOf(env) or a Tx. */
export type ThreadDb = Q;

export interface ResolvedPeople {
  ids: number[];
  /** Names that match no entity, as written. */
  unknown: string[];
}

/** Entity ids for names, matched apart from case and surrounding space. Names no entity has are returned, not created. */
export async function resolveEntityNames(db: ThreadDb, names: string[]): Promise<ResolvedPeople> {
  const ids: number[] = [];
  const unknown: string[] = [];
  const wanted = names.map((raw) => raw.trim()).filter(Boolean);
  if (!wanted.length) return { ids, unknown };
  // The "case" match of memory/entity-resolve.ts, for all the names in one query.
  const found = await entitiesByCase(db, wanted);
  wanted.forEach((name, i) => {
    const entity = found[i];
    if (!entity) {
      unknown.push(name);
      return;
    }
    if (!ids.includes(entity.id)) ids.push(entity.id);
  });
  return { ids, unknown };
}

/** Make `entityIds` the thread's tagged people: the rest of its 'tagged' rows go, the named ones stay or arrive. 'mentioned' rows are left alone. */
export async function setThreadTags(db: ThreadDb, threadId: string, entityIds: number[]): Promise<void> {
  await db.exec(`DELETE FROM thread_entities WHERE thread_id = $1 AND role = '${THREAD_TAG_ROLE}' AND NOT (entity_id = ANY($2::int[]))`, [threadId, `{${entityIds.join(",")}}`]);
  await addThreadTags(db, threadId, entityIds);
}

/** Add tags, keeping those already there. */
export async function addThreadTags(db: ThreadDb, threadId: string, entityIds: number[]): Promise<void> {
  if (!entityIds.length) return;
  await db.exec(`INSERT INTO thread_entities (thread_id, entity_id, role) SELECT $1, id, '${THREAD_TAG_ROLE}' FROM unnest($2::int[]) AS id
     ON CONFLICT (thread_id, entity_id, role) DO NOTHING`, [threadId, entityIds]);
}

/** The names a thread is tagged with, by thread id. */
export async function readThreadTagNames(db: ThreadDb, threadIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (!threadIds.length) return out;
  const rows = await db.many(
    `SELECT te.thread_id, e.name FROM thread_entities te JOIN entities e ON e.id = te.entity_id
     WHERE te.role = '${THREAD_TAG_ROLE}' AND te.thread_id IN (${marks(threadIds.length)}) ORDER BY e.name`,
    threadIds,
  );
  for (const r of rows) {
    const id = String(r.thread_id);
    if (!out.has(id)) out.set(id, []);
    out.get(id)!.push(String(r.name));
  }
  return out;
}
