/**
 * The removals ledger (0038, review of 29 Sep item 14, Mary approved).
 *
 * Hard delete stays. Every delete path records, in the same statement or
 * the same transaction as the delete, one content-free row: the table, the
 * row id (NULL for a batch), who removed it and how many rows went. Never a
 * word of what was removed.
 *
 *   deleteRecorded   one DELETE and its removals row as ONE statement (a
 *                    data-modifying WITH), so a path that autocommits each
 *                    statement on dbOf(env) is still atomic.
 *   scrubFragments   a deleted row's words leave the dream latent record
 *                    (dreams.fragments): each fragment that pointed at it
 *                    keeps its id and score, and its content becomes
 *                    FRAGMENT_REMOVED.
 *   readRemovedSince removals since a time, by actor (orient v2's delta).
 *                    The retention pass, and the links and merged names
 *                    that went with what was deleted, are in the ledger,
 *                    not in the count.
 *   readDeletedBy    who deleted some rows, as the mind is told it (a gist
 *                    offer whose memory was deleted, round 5).
 */

import type { Env } from "../types";
import { parseFragmentId } from "./dreams";
import type { Tx } from "./tx";
import { REMOVED_WHO } from "../voice/orient";
import { FRAGMENT_REMOVED } from "../voice/dreams";
import { dbOf, type Q } from "../db";

/** What a statement runs on: dbOf(env), or a transaction. */
export type Db = Q;

/** Who removed what. rowId is null for a batch. */
export interface RemovalOf {
  table: string;
  rowId: string | number | null;
  actor: string;
}

/** The actor of a daemon pass that prunes by policy: kept in the ledger, left out of the delta. */
export const RETENTION_ACTOR = "daemon:retention";

const ROW_ID = /^[A-Za-z0-9_.:-]{1,80}$/;
const ACTOR = /^[a-z][a-z0-9_.:-]{0,79}$/;

const isTx = (db: Db): db is Tx => typeof (db as Partial<Tx>).savepoint === "function";

/**
 * Run `sql` (a plain DELETE, no RETURNING; its placeholders $1..$n are `binds`) and record what it
 * removed, in one statement. Returns how many rows it deleted. No removals row when it deleted nothing.
 */
export async function deleteRecorded(db: Db, sql: string, binds: unknown[], r: RemovalOf): Promise<number> {
  const at = binds.length;
  const recorded = `
    WITH gone AS (${sql} RETURNING 1),
    kept AS (
      INSERT INTO removals (table_name, row_id, actor, n_rows)
      SELECT $${at + 1}, $${at + 2}, $${at + 3}, COUNT(*) FROM gone HAVING COUNT(*) > 0
      RETURNING 1
    )
    SELECT COUNT(*) AS n FROM gone`;
  // The ledger holds slugs only (0038 checks): an id of another shape is
  // kept as a batch (NULL), an actor of another shape as unknown.
  const id = r.rowId == null ? null : String(r.rowId);
  const rowId = id !== null && ROW_ID.test(id) ? id : null;
  const actor = typeof r.actor === "string" && ACTOR.test(r.actor) ? r.actor : "unknown";
  const row = await db.one(recorded, [...binds, r.table, rowId, actor]);
  return Number(row?.n ?? 0);
}

/**
 * Record a change that took something out of a row without deleting the row (a citation scrubbed from a lesson's evidence, a
 * prediction's evidence pointer cleared): the same content-free ledger row a delete leaves (table, row id, who, how many), written in
 * the caller's transaction beside the change. `n` is how many things went out of that one row. Nothing is recorded for n < 1.
 */
export async function recordScrubbed(db: Db, r: RemovalOf, n: number): Promise<void> {
  if (!(n > 0)) return;
  const id = r.rowId == null ? null : String(r.rowId);
  const rowId = id !== null && ROW_ID.test(id) ? id : null;
  const actor = typeof r.actor === "string" && ACTOR.test(r.actor) ? r.actor : "unknown";
  await db.exec(`INSERT INTO removals (table_name, row_id, actor, n_rows) VALUES ($1, $2, $3, $4)`, [r.table, rowId, actor, Math.trunc(n)]);
}

/** A row whose fragments leave the latent record: its table and id. */
export interface FragmentTarget {
  table: "observations" | "journals" | "images" | "entities" | "events";
  id: number;
}

// The LIKE that finds a dream which may hold the row's fragment; the parse
// below decides. Ids are numbers, so nothing in them is a wildcard.
function fragmentPattern(t: FragmentTarget): string {
  switch (t.table) {
    case "observations": return `%"obs-%-${t.id}"%`;
    case "journals": return `%"journal-${t.id}"%`;
    case "images": return `%"img-${t.id}"%`;
    case "entities": return `%"entity-${t.id}"%`;
    case "events": return `%"event-${t.id}"%`;
  }
}

/**
 * Replace the content of every dream fragment that points at one of the
 * targets with FRAGMENT_REMOVED, in the caller's transaction. Returns how
 * many dreams changed. A latent record that is not JSON is left alone
 * (readers already skip it). The manifest (dreams.content) is untouched.
 */
export async function scrubFragments(tx: Tx, targets: FragmentTarget[]): Promise<number> {
  if (!targets.length) return 0;
  const wanted = new Set(targets.map((t) => `${t.table}:${t.id}`));
  const found = await tx.many(`SELECT id, fragments FROM dreams WHERE fragments LIKE ANY($1::text[])`, [targets.map(fragmentPattern)]);
  let changed = 0;
  for (const row of found as Array<{ id: number; fragments: string | null }>) {
    let fragments: unknown;
    try {
      fragments = JSON.parse(String(row.fragments ?? "[]"));
    } catch {
      continue;
    }
    if (!Array.isArray(fragments)) continue;
    let hit = false;
    const scrubbed = fragments.map((f) => {
      const target = f && typeof f.id === "string" ? parseFragmentId(f.id) : null;
      if (!target || !wanted.has(`${target.table}:${target.id}`) || f.content === FRAGMENT_REMOVED) return f;
      hit = true;
      return { ...f, content: FRAGMENT_REMOVED };
    });
    if (!hit) continue;
    await tx.exec(`UPDATE dreams SET fragments = $1 WHERE id = $2`, [JSON.stringify(scrubbed), row.id]);
    changed++;
  }
  return changed;
}

/**
 * Who deleted some rows, as the mind is told it: the mind itself, with its
 * own verbs; someone else, named as REMOVED_WHO names them; or null, when
 * the ledger cannot tell.
 */
export type DeletedBy = { self: true } | { self: false; who: string } | null;

/** The mind's own verbs: self, and self:<verb> (self:tend). Nothing the daemon or a key holder does is written so. */
const isSelf = (actor: string): boolean => actor === "self" || actor.startsWith("self:");

/**
 * Who deleted these rows of `table`, from the removals ledger: the record
 * written by id for each, in the same transaction as its delete (round 5,
 * review R5A-1: a gist offer whose memory was deleted is told by whom, never
 * credited to the mind when a person deleted it through the API).
 *
 * { self: true } only when the mind deleted every one; { self: false, who }
 * only when it deleted none of them and every one was recorded, `who` naming
 * each actor once, in id order, joined with " and ". Otherwise null, and the
 * caller says it neutrally: a row with no record of its own (an entity
 * deleted whole records its memories as a batch, with no ids; a raw delete
 * records nothing), an actor the ledger kept as unknown, the mind and someone
 * else between them, or a ledger that cannot be read.
 * Inside a transaction the read runs in a savepoint, so a failure leaves the
 * transaction usable.
 */
export async function readDeletedBy(db: Db, table: string, ids: number[]): Promise<DeletedBy> {
  if (!ids.length) return null;
  const go = () => db.many(`
    SELECT DISTINCT ON (row_id) row_id, actor FROM removals
    WHERE table_name = $1 AND row_id = ANY($2::text[])
    ORDER BY row_id, at DESC, id DESC
  `, [table, ids.map(String)]);
  let found: Array<{ row_id: unknown; actor: unknown }>;
  try {
    const r = isTx(db) ? await db.savepoint(go) : await go();
    found = r as Array<{ row_id: unknown; actor: unknown }>;
  } catch (e) {
    console.error(`removals not read: ${e instanceof Error ? e.message : e}`);
    return null;
  }
  const actorOf = new Map(found.map((r) => [String(r.row_id), String(r.actor)]));
  const actors = [...ids].sort((a, b) => a - b).map((id) => actorOf.get(String(id)));
  if (actors.some((a) => a === undefined || a === "unknown")) return null;
  const told = actors as string[];
  if (told.every(isSelf)) return { self: true };
  if (told.some(isSelf)) return null;
  return { self: false, who: [...new Set(told.map(REMOVED_WHO))].join(" and ") };
}

/**
 * What went with something removed: the links of a deleted memory
 * (links.ts dropLinksOf), the names merged into a deleted entity
 * (0050, shared/surgery.ts), the about rows of a deleted memory or entity
 * (memory_entities, 0011: dropAboutOf and surgery.ts dropAboutOfEntity; they
 * were counted as removed memories until links round 1), and the citations of a deleted observation
 * taken out of lessons' evidence and predictions' evidence pointers
 * (surgery.ts scrubObservationCitations). In the ledger, never in the delta's count,
 * which counts what was removed and not what went with it. A link is not a
 * memory, and the daemon's shadow rows go with a memory too, which a count
 * the mind reads must never show.
 *
 * Round 2, fix 20 (writes #5): a deleted gist's consolidation_groups row went
 * with it, and so do a merge's rows: the entity row merged away and the
 * relation copies it tidied are kept under their own names (MERGED_ENTITIES,
 * MERGED_RELATIONS), since two names becoming one removes nothing the mind wrote.
 */
export const MERGED_ENTITIES = "merged_entities";
export const MERGED_RELATIONS = "merged_relations";
const WENT_WITH = [
  "memory_links", "entity_aliases", "memory_entities", "lessons_evidence", "predictions_evidence",
  "consolidation_groups", MERGED_ENTITIES, MERGED_RELATIONS,
];

/** Removals since `since`, by actor, most first. Retention, and what went with what was removed, are left out. */
export async function readRemovedSince(env: Env, since: Date): Promise<Array<{ actor: string; count: number }>> {
  const r = await dbOf(env).many(`
    SELECT actor, SUM(n_rows) AS n FROM removals
    WHERE at > $1 AND actor <> $2 AND table_name <> ALL($3::text[])
    GROUP BY actor
    ORDER BY SUM(n_rows) DESC, actor
  `, [since.toISOString(), RETENTION_ACTOR, WENT_WITH]);
  return (r as Array<{ actor: string; n: unknown }>).map((x) => ({ actor: String(x.actor), count: Number(x.n) }));
}
