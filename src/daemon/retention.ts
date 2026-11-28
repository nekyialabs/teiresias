/**
 * Retention pass — "the mind must forget." (RESHAPE-2 Gate D, RESOLVED 11 Jul 2026.)
 *
 * Six tables were audited for unbounded growth (data-flow-map.md §D). Five get
 * a thinning/pruning policy here; `relational_state` is explicitly exempt —
 * it's the weather archive and stays whole (no code, just this note).
 *
 * Every sub-pass:
 *   - has its OWN inner try/catch — a failure in one never blocks the others.
 *   - is CAPPED per tick (select candidate ids with LIMIT, then one
 *     set-based delete/update of exactly those ids — `WHERE id = ANY(...)`).
 *     Never an unbounded DELETE/UPDATE. The selection is the same as the old
 *     per-id loop's; only the up-to-500 single-row statements (each a statement
 *     of its own) became one.
 *
 * Called from `daemon/stages/forget.ts`, night-gated (retention is a sleep function,
 * same clock as deep-archive/consolidation), own top-level try/catch there.
 */

import type { Env } from "../types";
import { deleteRecorded, RETENTION_ACTOR } from "../memory/removals";
import { RECEIPT_KEEP_HOURS } from "../memory/receipts";
import { dbOf } from "../db";
import { mindTimeZone } from "../shared/time";
import { readMindFlag } from "../shared/mind-settings";
import { withTx } from "../memory/tx";

const CAP = 500;
/** Batches of CAP one night's pass of write receipts takes before it stops (10,000 a night: far past a busy mind's day). */
const RECEIPT_BATCHES = 20;

export interface RetentionSummary {
  mood_log_thinned: number;
  drive_events_deleted: number;
  inner_entries_archived: number;
  co_surfacing_pruned: number;
  observation_versions_pruned: number;
  expired_proposals_pruned: number;
  write_receipts_pruned: number;
  tool_log_trimmed: number;
}

function idsOf(rows: unknown[] | undefined): number[] {
  return ((rows || []) as Array<{ id: number | string }>).map((r) => Number(r.id));
}

/**
 * Apply one statement to the selected ids and return how many were selected,
 * which is what the old per-id loop counted. `sql` must end in
 * `WHERE id = ANY($1::bigint[])` — bigint covers both SERIAL and BIGSERIAL ids.
 * No statement at all when nothing was selected.
 */
async function applyToIds(env: Env, sql: string, ids: number[]): Promise<number> {
  if (!ids.length) return 0;
  await dbOf(env).exec(sql, [ids]);
  return ids.length;
}

/**
 * applyToIds for a DELETE: the same one statement, which also leaves one
 * content-free removals row (0038) for the batch, actor daemon:retention.
 * Review item 14: every delete is recorded.
 */
async function deleteIds(env: Env, table: string, ids: number[]): Promise<number> {
  if (!ids.length) return 0;
  await deleteRecorded(dbOf(env), `DELETE FROM ${table} WHERE id = ANY($1::bigint[])`, [ids], { table, rowId: null, actor: RETENTION_ACTOR });
  return ids.length;
}

/**
 * mood_log (Gate D): keep everything <30d whole. 30–180d: keep the latest
 * row per calendar day. >180d: keep the latest row per ISO-ish week
 * (Postgres DATE_TRUNC('week', ...), Monday-start). Days and weeks are the
 * mind's own (MIND_TIMEZONE, as the rest of the house), not UTC's (audit
 * 27 Nov 2026, finding 8). Two independently
 * capped buckets — bounded total, never a single unbounded sweep.
 */
async function retireMoodLog(env: Env): Promise<number> {
  let thinned = 0;
  const tz = mindTimeZone(env);

  try {
    const midBucket = await dbOf(env).many(`
      SELECT id FROM mood_log
      WHERE logged_at < NOW() - INTERVAL '30 days'
        AND logged_at >= NOW() - INTERVAL '180 days'
        AND id NOT IN (
          SELECT DISTINCT ON (DATE_TRUNC('day', logged_at, $1::text)) id
          FROM mood_log
          WHERE logged_at < NOW() - INTERVAL '30 days'
            AND logged_at >= NOW() - INTERVAL '180 days'
          ORDER BY DATE_TRUNC('day', logged_at, $1::text), logged_at DESC
        )
      LIMIT ${CAP}
    `, [tz]);
    thinned += await deleteIds(env, "mood_log", idsOf(midBucket));
  } catch (e) {
    console.error(`retention: mood_log 30-180d thinning failed: ${e instanceof Error ? e.message : e}`);
  }

  try {
    const oldBucket = await dbOf(env).many(`
      SELECT id FROM mood_log
      WHERE logged_at < NOW() - INTERVAL '180 days'
        AND id NOT IN (
          SELECT DISTINCT ON (DATE_TRUNC('week', logged_at, $1::text)) id
          FROM mood_log
          WHERE logged_at < NOW() - INTERVAL '180 days'
          ORDER BY DATE_TRUNC('week', logged_at, $1::text), logged_at DESC
        )
      LIMIT ${CAP}
    `, [tz]);
    thinned += await deleteIds(env, "mood_log", idsOf(oldBucket));
  } catch (e) {
    console.error(`retention: mood_log >180d thinning failed: ${e instanceof Error ? e.message : e}`);
  }

  return thinned;
}

/** drive_events (Gate D): a why-ledger, not an archive. Cap at 90d. */
async function retireDriveEvents(env: Env): Promise<number> {
  let deleted = 0;
  try {
    const rows = await dbOf(env).many(`
      SELECT id FROM drive_events
      WHERE created_at < NOW() - INTERVAL '90 days'
      ORDER BY created_at ASC
      LIMIT ${CAP}
    `);
    deleted += await deleteIds(env, "drive_events", idsOf(rows));
  } catch (e) {
    console.error(`retention: drive_events prune failed: ${e instanceof Error ? e.message : e}`);
  }
  return deleted;
}

/**
 * inner_entries (Gate D): archive satisfied quiet-wants older than 90d.
 * small_joy rows never get satisfied_at, so they're never touched here.
 */
async function archiveInnerEntries(env: Env): Promise<number> {
  let archived = 0;
  try {
    const rows = await dbOf(env).many(`
      SELECT id FROM inner_entries
      WHERE satisfied_at IS NOT NULL
        AND satisfied_at < NOW() - INTERVAL '90 days'
        AND archived_at IS NULL
      LIMIT ${CAP}
    `);
    archived += await applyToIds(env, `UPDATE inner_entries SET archived_at = NOW() WHERE id = ANY($1::bigint[])`, idsOf(rows));
  } catch (e) {
    console.error(`retention: inner_entries archive failed: ${e instanceof Error ? e.message : e}`);
  }
  return archived;
}

/**
 * co_surfacing (Gate D): once a pair's relation was created, the relation IS
 * the memory — the tracking row's job is done. Prune resolved pairs >90d.
 */
async function pruneCoSurfacing(env: Env): Promise<number> {
  let deleted = 0;
  try {
    const rows = await dbOf(env).many(`
      SELECT id FROM co_surfacing
      WHERE relation_created = 1
        AND last_co_surfaced < NOW() - INTERVAL '90 days'
      LIMIT ${CAP}
    `);
    deleted += await deleteIds(env, "co_surfacing", idsOf(rows));
  } catch (e) {
    console.error(`retention: co_surfacing prune failed: ${e instanceof Error ? e.message : e}`);
  }
  return deleted;
}

/**
 * observation_versions (Gate D): edit history, not geology. Keep the newest
 * 20 versions per observation, prune the rest, except the rows a move wrote
 * (0012: where the observation sat).
 */
async function pruneObservationVersions(env: Env): Promise<number> {
  let deleted = 0;
  try {
    const rows = await dbOf(env).many(`
      SELECT id FROM (
        SELECT id, ROW_NUMBER() OVER (
          PARTITION BY observation_id ORDER BY version_num DESC
        ) AS rn, moved_by
        FROM observation_versions
      ) ranked
      -- A row a move wrote (0012) says where the observation sat: that history is not pruned.
      WHERE rn > 20 AND moved_by IS NULL
      LIMIT ${CAP}
    `);
    deleted += await deleteIds(env, "observation_versions", idsOf(rows));
  } catch (e) {
    console.error(`retention: observation_versions prune failed: ${e instanceof Error ? e.message : e}`);
  }
  return deleted;
}

/**
 * daemon_proposals (finding 1 + purge lesson, docs/findings-2026-08-03-
 * hygiene-audit.md): expired rows are the PAIR-DEDUP GUARD — the proximity
 * generator's NOT EXISTS checks all prior proposals, so deleting an expired
 * row makes its pair proposable again (the 2026-08-03 manual purge of 11.5k
 * proved this the hard way). Keep expired rows 90 days as guard, delete only
 * the ancient ones so the table stays bounded. accepted/rejected are
 * decisions — never touched here.
 */
async function pruneExpiredProposals(env: Env): Promise<number> {
  let deleted = 0;
  try {
    const rows = await dbOf(env).many(`
      SELECT id FROM daemon_proposals
      WHERE status = 'expired'
        AND resolved_at < NOW() - INTERVAL '90 days'
      LIMIT ${CAP}
    `);
    deleted += await deleteIds(env, "daemon_proposals", idsOf(rows));
  } catch (e) {
    console.error(`retention: expired proposals prune failed: ${e instanceof Error ? e.message : e}`);
  }
  return deleted;
}

/**
 * write_receipts: a receipt is there for the ten minutes in which a
 * retry can arrive; it is kept a day, then it goes. Deleted CAP at a time
 * (oldest first, up to RECEIPT_BATCHES batches), so a busy day's receipts are
 * all cleared in one night and no statement is unbounded. A plain DELETE, not
 * deleteIds: a receipt is machinery, not a memory, and the removals ledger
 * (0038) records what was removed from the mind.
 */
async function pruneWriteReceipts(env: Env): Promise<number> {
  let deleted = 0;
  try {
    for (let batch = 0; batch < RECEIPT_BATCHES; batch++) {
      const rows = await dbOf(env).many(`
        SELECT id FROM write_receipts
        WHERE created_at < NOW() - make_interval(hours => $1)
        ORDER BY created_at ASC
        LIMIT ${CAP}
      `, [RECEIPT_KEEP_HOURS]);
      const ids = idsOf(rows);
      deleted += await applyToIds(env, `DELETE FROM write_receipts WHERE id = ANY($1::bigint[])`, ids);
      if (ids.length < CAP) break;
    }
  } catch (e) {
    console.error(`retention: write_receipts prune failed: ${e instanceof Error ? e.message : e}`);
  }
  return deleted;
}

/** How long tool_log keeps its rows with tool_log_trim on. Every reader of tool_log looks back a week at most; dormancy and lived days read tool_hours. */
export const TOOL_LOG_KEEP_DAYS = 90;
/** Rows a batch of the trim deletes, and batches a night (100,000 rows: a first night after years of use is a few nights). */
const TRIM_BATCH = 5000;
const TRIM_BATCHES = 20;

/**
 * tool_log (audit 27 Nov 2026, forgetting finding 10 and tool_log finding 5), with the mind's tool_log_trim switch on:
 * rows older than TOOL_LOG_KEEP_DAYS go, oldest first, a batch at a time. The hours of tool use they recorded stay in
 * tool_hours (migration 0025), which is what dormancy and the lived-day clock read, so no forgetting age changes: the
 * delete says it is the trim (teiresias.tool_log_trim, for its own transaction) and the triggers leave the hours as they
 * were. A row is deleted only when its hour in tool_hours already spans it, so a row the table somehow lacks stays.
 * What goes is the detail: each call's tool, result and client, which the logs screen and the "last called" of a client
 * no longer used show. A plain DELETE, as write_receipts: a log of calls is machinery, not a memory. Off: nothing goes.
 */
async function trimToolLog(env: Env): Promise<number> {
  if (!(await readMindFlag(env, "tool_log_trim"))) return 0;
  let deleted = 0;
  try {
    for (let batch = 0; batch < TRIM_BATCHES; batch++) {
      const n = await withTx(env, async (tx) => {
        await tx.one(`SELECT set_config('teiresias.tool_log_trim', 'on', true)`);
        const rows = await tx.many(`
          DELETE FROM tool_log t
           WHERE t.id IN (SELECT id FROM tool_log
                           WHERE at < date_trunc('hour', NOW() - make_interval(days => $1), 'UTC')
                           ORDER BY at ASC LIMIT ${TRIM_BATCH})
             AND EXISTS (SELECT 1 FROM tool_hours h WHERE h.hour = date_trunc('hour', t.at, 'UTC') AND h.first_at <= t.at AND h.last_at >= t.at)
          RETURNING t.id`, [TOOL_LOG_KEEP_DAYS]);
        return rows.length;
      });
      deleted += n;
      if (n < TRIM_BATCH) break;
    }
  } catch (e) {
    console.error(`retention: tool_log trim failed: ${e instanceof Error ? e.message : e}`);
  }
  return deleted;
}

/**
 * `relational_state` — NO action (Gate D: kept whole, it's the weather
 * archive and `weather_trend` reads it; a 2y-horizon review is banked for
 * later, not this reshape).
 */
export async function runRetention(env: Env): Promise<RetentionSummary> {
  return {
    mood_log_thinned: await retireMoodLog(env),
    drive_events_deleted: await retireDriveEvents(env),
    inner_entries_archived: await archiveInnerEntries(env),
    co_surfacing_pruned: await pruneCoSurfacing(env),
    observation_versions_pruned: await pruneObservationVersions(env),
    expired_proposals_pruned: await pruneExpiredProposals(env),
    write_receipts_pruned: await pruneWriteReceipts(env),
    tool_log_trimmed: await trimToolLog(env),
  };
}
