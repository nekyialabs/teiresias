/**
 * Re-embed the vectors of a mind that has switched embedder. A vector of another
 * model is of another space (embeddings.embedding_model, 0055; NULL is of no
 * space), and a mind searches only rows of its own. Nothing re-embeds an old
 * row by itself, because the backfill judges a row by its content alone, so
 * this does:
 *
 *   - the daemon's backfill (daemon/embedding-backfill.ts) calls reembedRows
 *     each tick for a mind whose embedding_provider is stored, under its cap;
 *   - scripts/maintenance/reembed-mind.ts calls it for a whole mind, dry-run first.
 *
 * Each row is re-embedded from the text its writer embedded (shared/rebuild-text.ts)
 * as a document, and only its vector and stamp are replaced (vectorRestamp);
 * content and metadata are left alone. A row edited meanwhile is left as it is
 * and found again next time. Resumable by nature: what is already of the target
 * model is not selected.
 */

import type { VectorRestampItem } from "../vectors";
import { vectorModel } from "../shared/embedding-models";
import { WORKERS_EMBED_MAX_BATCH } from "../shared/embedding-providers";
import { loadExtras, rebuildText, type Db, type ShadowRow } from "../shared/rebuild-text";

export interface ReembedCandidates {
  /** Rows not of the target model, by source_type. */
  bySource: Record<string, number>;
  total: number;
}

/** What a run would do: every row whose model is not `targetModel`, counted. Writes nothing, embeds nothing. */
export async function countForeign(db: Db, targetModel: string): Promise<ReembedCandidates> {
  const rows = (await db.query(
    `SELECT source_type, count(*)::int AS n FROM embeddings WHERE embedding_model IS DISTINCT FROM $1 GROUP BY source_type ORDER BY source_type`,
    [targetModel])).rows;
  const bySource = Object.fromEntries(rows.map((r) => [String(r.source_type), Number(r.n)]));
  return { bySource, total: rows.reduce((n, r) => n + Number(r.n), 0) };
}

export interface ReembedOptions {
  targetModel: string;
  /** At most this many rows written this run (the daemon's cap); unlimited if absent. */
  limit?: number;
  /** Rows to a call, at most WORKERS_EMBED_MAX_BATCH. */
  batchSize?: number;
  /** One vector per text, as documents; null for a text that could not be embedded (its row is left for next time). */
  embed: (texts: string[]) => Promise<Array<number[] | null>>;
  restamp: (items: VectorRestampItem[]) => Promise<number>;
  onProgress?: (done: ReembedResult) => void;
}

export interface ReembedResult {
  /** Rows given a vector of the target model, by source_type. */
  written: Record<string, number>;
  /** Rows with no text to embed (left as they are). */
  noText: number;
  /** Rows that changed under the embed, and were left for next time. */
  changed: number;
  /** Rows whose text the embedder would not take, and were left for next time. */
  failed?: number;
}

export const writtenCount = (r: ReembedResult): number => Object.values(r.written).reduce((n, x) => n + x, 0);

/** Re-embed rows not of `targetModel`, in id order, batch by batch. Throws if the embedder does. */
export async function reembedRows(db: Db, options: ReembedOptions): Promise<ReembedResult> {
  const batchSize = Math.max(1, Math.min(options.batchSize ?? WORKERS_EMBED_MAX_BATCH, WORKERS_EMBED_MAX_BATCH));
  const result: ReembedResult = { written: {}, noText: 0, changed: 0 };
  let after = "";
  for (;;) {
    const room = options.limit === undefined ? batchSize : Math.min(batchSize, options.limit - writtenCount(result));
    if (room <= 0) break;
    // Keyset on id, so a row with no text, or one that changed, is not asked for again this run.
    const rows: Array<ShadowRow & { embedding_model: string | null }> = (await db.query(
      `SELECT id, source_type, source_id, content, metadata, embedding_model FROM embeddings
       WHERE embedding_model IS DISTINCT FROM $1 AND id > $2 ORDER BY id LIMIT $3`,
      [options.targetModel, after, room])).rows;
    if (!rows.length) break;
    after = rows[rows.length - 1].id;
    const extras = await loadExtras(db, rows);
    const todo: Array<{ row: (typeof rows)[number]; text: string }> = [];
    for (const row of rows) {
      const text = rebuildText(row, extras.get(row.id));
      if (text.trim()) todo.push({ row, text }); else result.noText++;
    }
    if (todo.length) {
      const vectors = await options.embed(todo.map((t) => t.text));
      if (vectors.length !== todo.length) throw new Error(`the embedder answered ${vectors.length} vectors for ${todo.length} texts`);
      // A text the embedder would not take costs its own row, not the batch: the rest are written, and it is
      // asked for again next time (and is not at the head of the queue for ever: the keyset moves past it).
      const taken = todo.map((t, i) => ({ t, vector: vectors[i] })).filter((x): x is { t: (typeof todo)[number]; vector: number[] } => x.vector !== null);
      if (taken.length < todo.length) result.failed = (result.failed ?? 0) + (todo.length - taken.length);
      const items: VectorRestampItem[] = taken.map(({ t, vector }) => ({
        id: t.row.id,
        values: vector,
        // A vector a provider tagged keeps its own model; an untagged one is the target's.
        model: vectorModel(vector) ?? options.targetModel,
        was: { content: t.row.content, model: t.row.embedding_model },
      }));
      const wrote = await options.restamp(items);
      // restamp reports a count, not which: when some were left, attribute by a re-read of what is now stamped.
      if (wrote === items.length) {
        for (const { t } of taken) result.written[t.row.source_type] = (result.written[t.row.source_type] ?? 0) + 1;
      } else {
        const now = (await db.query(`SELECT id FROM embeddings WHERE id = ANY($1::text[]) AND embedding_model IS NOT DISTINCT FROM $2`, [items.map((i) => i.id), options.targetModel])).rows;
        const done = new Set(now.map((r) => String(r.id)));
        for (const { t: { row } } of taken) {
          if (done.has(row.id)) result.written[row.source_type] = (result.written[row.source_type] ?? 0) + 1;
          else result.changed++;
        }
      }
    }
    options.onProgress?.(result);
  }
  return result;
}
