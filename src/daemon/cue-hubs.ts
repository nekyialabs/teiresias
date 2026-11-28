/**
 * Commonness for the cue: how generic each memory is (docs/cue.md, "Commonness"; migration 0009).
 *
 * A memory that sits close to very many others (a list of repositories, a usage-policy note, a routine check-in) is near
 * almost any message, and in the cue's candidate list it crowds out the memory that is actually about the message. Its
 * "hub" is its mean cosine to its CUE_HUB_K nearest neighbours among the mind's own observations and journals, taken from
 * the stored vectors. The cue (shared/cue-cast.ts) ranks by  cosine - lambda * (hub - median hub),  so a generic row sits
 * below a specific one of the same cosine.
 *
 * It is a property of the memories alone: it reads only `embeddings` and writes only `embedding_hubs` and `hub_run`. No
 * message, query, session or cue is read or kept. Nothing is embedded and nothing leaves the box.
 *
 * Bounded, and resumable:
 *   - one nearest-neighbour search per row, on the HNSW index (the same index mind_search uses), a batch of CUE_HUB_BATCH
 *     rows a statement;
 *   - at most CUE_HUB_PER_NIGHT rows per mind per local night (hub_run.night, night_rows), however many ticks the night has,
 *     and at most CUE_HUB_TICK_MS of one tick; what is left waits for the next tick or the next night;
 *   - first the rows that have no hub (a new mind, a new memory), then, once none are missing, the ones computed longest
 *     ago, those older than CUE_HUB_REFRESH_DAYS (the mind has grown since). The queue is "what is missing, then what is
 *     oldest", so there is no cursor to lose: a killed pass loses at most the batch in flight.
 *   - neighbours are of the same embedding model only (vectors of another model are in another space). A memory with no
 *     neighbour of its own model is recorded as checked (a null hub, 0 neighbours, the time), so it is not picked again every
 *     tick; it comes round again with the stale ones, by the time it was checked.
 *   - a memory whose vector is deleted while a batch is written does not stop the batch: the batch is written again one memory
 *     at a time and the one that went is skipped.
 * The median over the table is kept in hub_run for the cue to read in one lookup; it is taken again whenever a run computed
 * something, so while a large mind is still being worked through it is the median of what is done so far.
 *
 * Only for a mind whose `cue` switch is on (the stage asks): a mind with the cue off has no hubs and no pass. No consent
 * switch of its own: it reads stored vectors and keeps a number for each memory.
 */

import { dbOf, type Conn } from "../db";
import type { Env } from "../types";
import { CUE_HUB_BATCH, CUE_HUB_K, CUE_HUB_PER_NIGHT, CUE_HUB_REFRESH_DAYS, CUE_HUB_TICK_MS } from "../shared/cue-defaults";
import { nightDateFor, mindTimeZone } from "../shared/time";

export interface CueHubsOptions {
  perNight?: number;
  batch?: number;
  tickMs?: number;
  k?: number;
  refreshDays?: number;
}

export interface CueHubsResult {
  /** Hubs computed or refreshed by this run. */
  computed: number;
  /** Why it stopped. */
  stoppedBy: "done" | "nightly-cap" | "tick-time";
  /** Hubs computed so far tonight (this run included). */
  tonight: number;
  /** The median hub afterwards, or null when there are none. */
  median: number | null;
  ms: number;
}

/**
 * The hub of these embeddings, written. Returns how many were written. A memory with no neighbour of its own model is written
 * too, with a null hub and 0 neighbours: checked, not missing. A memory whose vector is deleted between the batch's read and its
 * write fails the batch's foreign key (23503); the batch is then written one memory at a time and the one that went is skipped.
 */
async function writeHubs(env: Env, ids: readonly string[], k: number): Promise<number> {
  try {
    return await writeBatch(env, ids, k);
  } catch (e) {
    if ((e as { code?: string } | null)?.code !== "23503" || ids.length < 2) {
      if ((e as { code?: string } | null)?.code === "23503") return 0;
      throw e;
    }
  }
  let written = 0;
  for (const id of ids) {
    try {
      written += await writeBatch(env, [id], k);
    } catch (e) {
      if ((e as { code?: string } | null)?.code !== "23503") throw e;
    }
  }
  return written;
}

async function writeBatch(env: Env, ids: readonly string[], k: number): Promise<number> {
  return dbOf(env).connection(async (conn: Conn) => {
    try {
      const ext = await conn.one<{ extversion?: string }>(`SELECT extversion FROM pg_extension WHERE extname = 'vector'`);
      const [major, minor] = String(ext?.extversion ?? "0.0").split(".").map(Number);
      const iterative = major > 0 || minor >= 8;
      await conn.exec("BEGIN");
      try {
        // As mind_search: the index keeps walking until the filter (kind, model) is satisfied.
        await conn.exec(`SET LOCAL hnsw.ef_search = ${Math.min(1000, Math.max(100, k * 10))}`);
        if (iterative) await conn.exec("SET LOCAL hnsw.iterative_scan = strict_order");
        const written = await conn.many<{ embedding_id: string }>(
          `INSERT INTO embedding_hubs (embedding_id, hub, neighbours, computed_at)
           SELECT e.id, n.mean_cos, n.found, now()
             FROM embeddings e
             CROSS JOIN LATERAL (
               SELECT avg(1 - (x.d))::real AS mean_cos, count(*)::smallint AS found
                 FROM (SELECT t.embedding <=> e.embedding AS d
                         FROM embeddings t
                        WHERE t.source_type IN ('observation', 'journal') AND t.id <> e.id
                          AND t.embedding_model IS NOT DISTINCT FROM e.embedding_model
                        ORDER BY t.embedding <=> e.embedding
                        LIMIT $2) x
             ) n
            WHERE e.id = ANY($1::text[])
           ON CONFLICT (embedding_id) DO UPDATE
             SET hub = EXCLUDED.hub, neighbours = EXCLUDED.neighbours, computed_at = EXCLUDED.computed_at
           RETURNING embedding_id`,
          [[...ids], k],
        );
        await conn.exec("COMMIT");
        return written.length;
      } catch (e) {
        await conn.exec("ROLLBACK").catch(() => {});
        throw e;
      }
    } catch (error) {
      conn.discard(error);
      throw error;
    }
  });
}

/** Up to `limit` embeddings still waiting for a hub, after `after` in id order. */
async function missing(env: Env, after: string, limit: number): Promise<string[]> {
  const rows = await dbOf(env).many<{ id: string }>(
    `SELECT e.id FROM embeddings e
      WHERE e.source_type IN ('observation', 'journal') AND e.id > $1
        AND NOT EXISTS (SELECT 1 FROM embedding_hubs h WHERE h.embedding_id = e.id)
      ORDER BY e.id LIMIT $2`,
    [after, limit],
  );
  return rows.map((r) => r.id);
}

/** Up to `limit` hubs older than the refresh age, the oldest first. */
async function stale(env: Env, refreshDays: number, limit: number): Promise<string[]> {
  const rows = await dbOf(env).many<{ embedding_id: string }>(
    `SELECT embedding_id FROM embedding_hubs WHERE computed_at < now() - make_interval(days => $1::int) ORDER BY computed_at LIMIT $2`,
    [refreshDays, limit],
  );
  return rows.map((r) => r.embedding_id);
}

export async function runCueHubs(env: Env, now: Date = new Date(), options: CueHubsOptions = {}): Promise<CueHubsResult> {
  const started = Date.now();
  const db = dbOf(env);
  const perNight = options.perNight ?? CUE_HUB_PER_NIGHT;
  const batch = options.batch ?? CUE_HUB_BATCH;
  const tickMs = options.tickMs ?? CUE_HUB_TICK_MS;
  const k = options.k ?? CUE_HUB_K;
  const refreshDays = options.refreshDays ?? CUE_HUB_REFRESH_DAYS;

  // The night's progress: a new night (22:00 to 05:00, keyed as a dream is: from 22:00 it is the next date) starts the count again.
  const night = nightDateFor(now, mindTimeZone(env));
  await db.exec(`INSERT INTO hub_run (id) VALUES (1) ON CONFLICT (id) DO NOTHING`);
  await db.exec(`UPDATE hub_run SET night = $1::date, night_rows = 0 WHERE id = 1 AND night IS DISTINCT FROM $1::date`, [night]);
  const row = await db.one<{ night_rows: number }>(`SELECT night_rows FROM hub_run WHERE id = 1`);
  let tonight = Number(row?.night_rows ?? 0);

  let computed = 0;
  let after = "";
  let stoppedBy: CueHubsResult["stoppedBy"] = "done";
  let sawMissing = true;
  for (;;) {
    if (tonight >= perNight) { stoppedBy = "nightly-cap"; break; }
    if (Date.now() - started >= tickMs) { stoppedBy = "tick-time"; break; }
    const room = Math.min(batch, perNight - tonight);
    let ids: string[] = [];
    if (sawMissing) {
      ids = await missing(env, after, room);
      if (ids.length) after = ids[ids.length - 1];
      else sawMissing = false;
    }
    if (!ids.length) ids = await stale(env, refreshDays, room);
    if (!ids.length) break;
    const wrote = await writeHubs(env, ids, k);
    // A row that got no hub (it has no neighbour) is passed over by `after`; a stale row always gets its hub rewritten.
    computed += wrote;
    tonight += ids.length;
    await db.exec(`UPDATE hub_run SET night_rows = $1 WHERE id = 1`, [tonight]);
    if (!sawMissing && wrote === 0) break;
  }

  let median: number | null = null;
  if (computed > 0) {
    const m = await db.one<{ median: number | null; n: string | number }>(
      `SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY hub) AS median, count(hub) AS n FROM embedding_hubs`,
    );
    median = m?.median === null || m?.median === undefined ? null : Number(m.median);
    await db.exec(`UPDATE hub_run SET median = $1, hubs = $2, computed_at = now() WHERE id = 1`, [median, Number(m?.n ?? 0)]);
  } else {
    const m = await db.one<{ median: number | null }>(`SELECT median FROM hub_run WHERE id = 1`);
    median = m?.median === null || m?.median === undefined ? null : Number(m.median);
  }
  return { computed, stoppedBy, tonight, median, ms: Date.now() - started };
}
