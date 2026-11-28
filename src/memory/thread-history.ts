/**
 * Thread versions (0058, thread_versions): the history of amend, as
 * observation_versions is for a memory. Before a thread is changed (active_amend,
 * a filing into an area, active_merge folding into it, an HTTP update while
 * thread_areas is on) the title, words, priority and area it had are written
 * here, numbered from 1 per thread, with who changed it and why. Nothing here
 * is read or written while thread_areas is off.
 *
 * Call it inside the transaction that makes the change, so the earlier version
 * and the change land together or not at all.
 */

import type { Env } from "../types";
import type { ThreadDb } from "../shared/thread-entities";
import { dbOf } from "../db";

export interface ThreadVersion {
  version_num: number;
  title: string | null;
  content: string;
  priority: string | null;
  area_id: number | null;
  edited_at: Date | string;
  edited_by: string;
  note: string | null;
}

/**
 * Write the thread's present state as its next version. Returns the number, or
 * null when there is no such thread. The row is locked first, so two changes
 * at once get two numbers, not a collision.
 */
export async function snapshotThreadVersion(db: ThreadDb, threadId: string, editedBy: string, note?: string | null): Promise<number | null> {
  const row = await db.one(`SELECT title, content, priority, area_id FROM threads WHERE id = $1 FOR UPDATE`, [threadId]);
  if (!row) return null;
  const last = await db.one(`SELECT COALESCE(MAX(version_num), 0) AS n FROM thread_versions WHERE thread_id = $1`, [threadId]);
  const next = Number(last?.n ?? 0) + 1;
  await db.exec(`INSERT INTO thread_versions (thread_id, version_num, title, content, priority, area_id, edited_by, note)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, [threadId, next, row.title ?? null, row.content, row.priority ?? null, row.area_id ?? null, editedBy, note?.trim() ? note.trim() : null]);
  return next;
}

/** A thread's earlier versions, oldest first. */
export async function readThreadVersions(env: Env, threadId: string): Promise<ThreadVersion[]> {
  const rows = await dbOf(env).many(`SELECT version_num, title, content, priority, area_id, edited_at, edited_by, note
     FROM thread_versions WHERE thread_id = $1 ORDER BY version_num`, [threadId]);
  return rows as unknown as ThreadVersion[];
}
