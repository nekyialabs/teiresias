/**
 * Rows that should have a vector and have none (bugs.md 14).
 *
 * A failed embed keeps the row and drops only its vector, so a missing vector
 * IS the retry flag. This is where "should have one, has none" is written down
 * once, for two readers: the daemon's embedding backfill (daemon/embedding-backfill.ts)
 * selects these rows to embed them, and mind_health counts them to say how many
 * are waiting. Observations, journals and entities; threads, spine
 * lines and events are judged by their content as well (shared/carried-vectors.ts)
 * and dreams by their own flag (dream-processing's sweep), so they are not here.
 *
 * What each writer does not embed is left out:
 *   - observations: archived ones (the backfill has always skipped them);
 *   - journals: every journal is embedded, reflections and an event's telling
 *     included; none can be archived. One with no words is not;
 *   - entities: every entity is embedded by the writer that makes its vector,
 *     whatever its salience; nothing withdraws an entity's vector but deleting
 *     or merging the entity;
 *   - images: none (the image feature is removed until it is rebuilt, 27 Nov 2026;
 *     their rows and vectors are kept as they are).
 * A vector is matched by its id (journal-N, entity-N), the id the
 * writer gives it, which is the embeddings primary key; observations by
 * source_type and source_id, because a merge changes the id (see the backfill).
 */

import type { Env } from "../types";
import { WAITING_KINDS } from "./constants";
import { dbOf } from "../db";

export type WaitingKind = "observations" | "journals" | "entities";

/**
 * "Should have a vector", per writer, as bare conditions on the aliases the
 * FROM fragments below use (o / j / i). Shared with the word search's
 * projection of unembedded rows (unembedded-lexical.ts), so a row the backfill
 * would not embed is not shown by words either, and the two cannot drift.
 */
const EMBEDDABLE_JOURNAL = `btrim(j.content) <> ''`;
/** The backfill's rule. Word search deliberately widens it; see unembedded-lexical.ts. */
const EMBEDDABLE_OBSERVATION = `o.archived_at IS NULL`;
/** The dream sweep's rule (dream-processing's sweepUnvectorizedDreams): the flag is the retry mark. */
export const DREAM_UNVECTORIZED = `vectorized_at IS NULL`;
/**
 * Carried rows that hold a vector (carried-vectors.ts syncs and sweeps use
 * these too): open threads, live spine rows outside compass territory,
 * unarchived events. Aliases t / i / ev.
 */
export const LIVE_THREAD = `t.status = 'active'`;
export const LIVE_IDENTITY = `i.archived_at IS NULL AND i.section NOT LIKE 'core.values.%'`;
export const LIVE_EVENT = `ev.archived_at IS NULL`;

/**
 * The ids of one kind that embedding_waiting (0059) lists, as an IN test for a
 * source's id column. The table is kept by triggers on the source tables and
 * on embeddings: every row with no vector is in it, so word search can start
 * from those few rows instead of anti-joining every observation and journal
 * against embeddings on each search (bugs.md 18). It is a list of candidates,
 * never the answer: callers keep their NOT EXISTS against embeddings, so a
 * stale entry (a row that has a vector after all) shows nothing. Thread ids
 * are text; every other kind's are numbers.
 */
export function listedAmong(kind: string, idColumn: string): string {
  // A key that is not digits (none is, by construction) matches nothing rather than failing the search.
  const key = kind === "thread" ? "w.source_key" : "CASE WHEN w.source_key ~ '^[0-9]{1,18}$' THEN w.source_key::bigint END";
  return `${idColumn} IN (SELECT ${key} FROM embedding_waiting w WHERE w.source_type = '${kind}')`;
}

/**
 * FROM ... WHERE ... for each kind, aliased o / j / e. Add a select list and ORDER BY / LIMIT.
 * `listed` starts the journals from embedding_waiting (see
 * listedAmong), for the word search; the backfill and the health count read
 * every row, as they always did.
 */
export function waitingFromFor(kind: WaitingKind, listed: boolean): string {
  switch (kind) {
    case "observations":
      return `
    FROM observations o
    WHERE ${EMBEDDABLE_OBSERVATION}
      AND NOT EXISTS (SELECT 1 FROM embeddings em WHERE em.source_type = 'observation' AND em.source_id = o.id)`;
    case "journals":
      return `
    FROM journals j
    WHERE ${EMBEDDABLE_JOURNAL}${listed ? `\n      AND ${listedAmong("journal", "j.id")}` : ""}
      AND NOT EXISTS (SELECT 1 FROM embeddings em WHERE em.id = 'journal-' || j.id)`;
    case "entities":
      return `
    FROM entities e
    WHERE NOT EXISTS (SELECT 1 FROM embeddings em WHERE em.id = 'entity-' || e.id)`;
  }
}

export const WAITING_FROM: Record<WaitingKind, string> = {
  observations: waitingFromFor("observations", false),
  journals: waitingFromFor("journals", false),
  entities: waitingFromFor("entities", false),
};

/**
 * How many rows of each kind are waiting for a vector; only kinds with any
 * are present. Cheap: one anti-join per kind on the embeddings keys (its
 * primary key, and (source_type, source_id)). Never throws: a kind that cannot
 * be read is left out.
 */
export async function countWaitingVectors(env: Env): Promise<Partial<Record<WaitingKind, number>>> {
  const waiting: Partial<Record<WaitingKind, number>> = {};
  for (const kind of WAITING_KINDS) {
    try {
      const row = await dbOf(env).one<{ n: number }>(`SELECT count(*)::int AS n ${WAITING_FROM[kind]}`);
      const n = Number(row?.n ?? 0);
      if (n > 0) waiting[kind] = n;
    } catch (e) {
      console.error(`Waiting-for-a-vector count of ${kind} not read: ${e instanceof Error ? e.message : e}`);
    }
  }
  return waiting;
}

/** The kinds a mind would call its memories: what it wrote and would search for. An entity's own vector is not one. */
export const MEMORY_KINDS: readonly WaitingKind[] = ["observations", "journals"];

/**
 * How many memories (MEMORY_KINDS) are waiting for a vector. The common case, nothing waiting, costs one query on the
 * embedding_waiting list (a superset of the rows with no vector, kept by triggers); only when it lists any is the exact
 * count made, with the same rules as the backfill. Never throws: a count that cannot be read is 0.
 */
export async function countWaitingMemories(env: Env): Promise<number> {
  try {
    const listed = await dbOf(env).one<{ any: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM embedding_waiting WHERE source_type IN ('observation', 'journal')) AS any`,
    );
    if (listed?.any !== true) return 0;
  } catch (e) {
    console.error(`Waiting-for-a-vector list not read: ${e instanceof Error ? e.message : e}`);
    return 0;
  }
  let total = 0;
  for (const kind of MEMORY_KINDS) {
    try {
      const row = await dbOf(env).one<{ n: number }>(`SELECT count(*)::int AS n ${WAITING_FROM[kind]}`);
      total += Number(row?.n ?? 0);
    } catch (e) {
      console.error(`Waiting-for-a-vector count of ${kind} not read: ${e instanceof Error ? e.message : e}`);
    }
  }
  return total;
}
