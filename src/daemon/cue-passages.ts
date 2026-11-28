/**
 * Passages for the cue: the pieces of long memories (docs/cue.md, "Passages"; migration 0010; the cutting is shared/passages.ts).
 *
 * A journal of nine hundred characters is one vector, the average of everything in it; when a single sentence of it answers the
 * person's message, the whole row can sit under the cue's bars. This pass cuts each long row into its passages (the first ~700
 * characters, and windows of whole sentences of at most ~300), embeds them, and keeps them in `embedding_passages`. The cue
 * (shared/cue.ts) scores a row by the better of its own cosine and its best passage's. Nothing is made on the write path.
 *
 * Which rows: an observation or journal longer than CUE_PASSAGES.minChars characters that has a vector of the mind's current
 * embedding model, and is the mind's own live memory (the cue's own test, shared/cue.ts liveRows: not superseded, archived,
 * expired, a reflection, or written by the daemon). Rows that stop qualifying (archived, superseded, edited short) lose their
 * passages at the start of the run.
 *
 * Consent: the passages are the mind's own text sent to its embedding provider, so they are made only for a mind whose
 * `external_embedding` switch is on (read fresh here, and again by every embed call, which refuses when it is off). With it off
 * this embeds nothing and says so. The stage runs it only for a mind whose `cue` switch is on as well. No message, query,
 * session or cue is read or kept.
 *
 * Bounded, and resumable:
 *   - at most CUE_PASSAGE_ROWS_PER_NIGHT rows per mind per local night (passage_run.night, night_rows), however many ticks the
 *     night has, and at most CUE_PASSAGE_TICK_MS of one tick; what is left waits for the next tick or the next night. Only rows that
 *     are actually sent to the embedder count against the cap: a row with nothing to embed costs nothing and is not counted.
 *     "Night" is the night's date as a dream's is (time.ts nightDateFor: from 22:00 it is the next date), as hub_run's is: a night that crosses midnight is one key and one budget.
 *   - CUE_PASSAGE_BATCH rows at a time, their texts in one call to the embedder (the provider chunks inside it), as the embedding
 *     backfill batches;
 *   - first the rows with no passages, then the stale ones: rows whose text changed since (text_hash), whose passages are of a
 *     model other than the row's vector's, or were cut with other sizes (sizes_version, passageSizesVersion). There is no cursor to
 *     lose: a killed pass loses at most the batch in flight. A row is written whole (all its passages or none) in one transaction,
 *     and only if its text and its vector's model are still what the passages were made from.
 *   - a row that can never get passages (no letter or digit in it, or the embedder refuses a text of it) is recorded in
 *     passage_checked with the hash of its text and the sizes' version, so it stops reading as "missing" until its text or the sizes
 *     change (a refused one is tried again after REFUSED_RETRY_DAYS). Without the mark such rows would be picked at every tick and
 *     starve the real ones.
 *   - cost of looking: the scan that compares every long row's text with its passages' hash (md5 over the text) runs once per run,
 *     only when no row is missing, and when a run finds nothing waiting the pass is not run again until the date changes
 *     (passage_run.idle_night). A row written or edited after that waits for the next date. The "missing" query takes no md5 of rows
 *     it does not return.
 *   - a row whose text the embedder refuses is left and the rest go on; the embedder being down, the call's embedding budget being
 *     spent, or the switch being turned off stops the run (the rest waits), each with its own stoppedBy.
 * A row whose vector is of another model than the mind's current provider waits: the embedding backfill moves it into the
 * current space first, and then it gets passages. A passage of another model is never compared (the cue asks for the message's
 * model and the row's), so a model change cannot make the cue read the wrong space.
 */

import { dbOf, type Conn } from "../db";
import type { Env } from "../types";
import { CUE_PASSAGE_BATCH, CUE_PASSAGE_ROWS_PER_NIGHT, CUE_PASSAGE_TICK_MS, CUE_PASSAGES } from "../shared/cue-defaults";
import { EmbedBudgetExhausted } from "../shared/embed-budget";
import { isKeptHome, readExternal } from "../shared/leaves";
import { embedRetryHopeless, embeddingProviderFor, getEmbeddingsPartial } from "../shared/mind-helpers";
import { modelOfVector } from "../shared/embedding-models";
import { passageSizesVersion, passageText, splitPassages, type Passage, type PassageSizes } from "../shared/passages";
import { nightDateFor, mindTimeZone } from "../shared/time";
import { toSql } from "../vectors";

/** A row the embedder refused is tried again after this many days (a refused text may be a passing fault). */
export const REFUSED_RETRY_DAYS = 7;

export interface CuePassagesOptions {
  perNight?: number;
  batch?: number;
  tickMs?: number;
  /** The sizes to cut with (tests). */
  sizes?: PassageSizes;
}

export interface CuePassagesResult {
  /** Rows whose passages this run wrote. */
  rows: number;
  /** Passages written. */
  passages: number;
  /** Rows tried and left (the row changed meanwhile): they come round again. */
  skipped: number;
  /** Rows marked as checked with no passages (nothing in them to embed, or the embedder refused them). */
  checked: number;
  /** Rows whose passages were removed because the row stopped qualifying. */
  swept: number;
  /** Why it stopped. "kept-home": external_embedding is off, nothing was embedded. "budget": the call's embedding budget was spent. */
  stoppedBy: "done" | "nightly-cap" | "tick-time" | "kept-home" | "embedder-down" | "budget";
  /** True when an earlier run on this date had found nothing waiting, and this run did no work. */
  idle: boolean;
  /** Rows sent to the embedder so far tonight (this run included). */
  tonight: number;
  ms: number;
}

/** A row that should have passages: its vector id, text, the md5 of the text, and the model its vector is of. */
interface Candidate { id: string; text: string; hash: string; model: string | null }

/**
 * The rows that qualify, as a table expression (parameter $1 is the minimum length). The same live-memory test as the cue's
 * (shared/cue.ts liveRows), over the rows that have a vector.
 */
const ELIGIBLE = `
  SELECT e.id, e.embedding_model AS model, o.content AS text
    FROM embeddings e
    JOIN observations o ON e.source_type = 'observation' AND o.id = e.source_id
   WHERE o.archived_at IS NULL AND o.superseded_by IS NULL AND (o.valid_until IS NULL OR o.valid_until > now())
     AND o.source IS DISTINCT FROM 'consolidated' AND o.known_as IS DISTINCT FROM 'derived'
     AND COALESCE(o.written_by, '') NOT LIKE 'daemon:%' AND char_length(o.content) > $1
  UNION ALL
  SELECT e.id, e.embedding_model AS model, j.content AS text
    FROM embeddings e
    JOIN journals j ON e.source_type = 'journal' AND j.id = e.source_id
   WHERE j.journal_type IS DISTINCT FROM 'reflection' AND j.known_as IS DISTINCT FROM 'derived'
     AND COALESCE(j.written_by, '') NOT LIKE 'daemon:%' AND char_length(j.content) > $1`;

/** Passages (and marks) of rows that no longer qualify (archived, superseded, edited short) are removed. Returns how many rows lost passages. */
async function sweep(env: Env, minChars: number): Promise<number> {
  const db = dbOf(env);
  const gone = await db.many<{ embedding_id: string }>(
    `WITH eligible AS (${ELIGIBLE})
     DELETE FROM embedding_passages p
      WHERE NOT EXISTS (SELECT 1 FROM eligible x WHERE x.id = p.embedding_id)
      RETURNING p.embedding_id`,
    [minChars],
  );
  await db.exec(
    `WITH eligible AS (${ELIGIBLE})
     DELETE FROM passage_checked c WHERE NOT EXISTS (SELECT 1 FROM eligible x WHERE x.id = c.embedding_id)`,
    [minChars],
  );
  return new Set(gone.map((r) => r.embedding_id)).size;
}

/**
 * Up to `limit` rows with no passages and no valid mark, in id order, leaving out `tried`. No row's text is hashed unless it has a mark
 * to compare with or is returned. `model` is the mind's current embedding model: a row whose own vector is of another waits.
 */
async function missing(env: Env, model: string, minChars: number, version: string, tried: readonly string[], limit: number): Promise<Candidate[]> {
  const rows = await dbOf(env).many<{ id: string; text: string; hash: string; model: string | null }>(
    `WITH eligible AS (${ELIGIBLE})
     SELECT x.id, x.text, md5(x.text) AS hash, x.model
       FROM eligible x
      WHERE x.model = $2 AND x.id <> ALL($3::text[])
        AND NOT EXISTS (SELECT 1 FROM embedding_passages p WHERE p.embedding_id = x.id)
        AND NOT EXISTS (SELECT 1 FROM passage_checked c
                         WHERE c.embedding_id = x.id AND c.sizes_version = $4
                           AND (c.outcome = 'empty' OR c.checked_at > now() - make_interval(days => ${REFUSED_RETRY_DAYS}))
                           AND c.text_hash = md5(x.text))
      ORDER BY x.id
      LIMIT $5`,
    [minChars, model, [...tried], version, limit],
  );
  return rows.map((r) => ({ id: r.id, text: r.text, hash: r.hash, model: r.model }));
}

/**
 * Up to `limit` rows whose passages are stale: the text changed since, the passages are of another model than the row's vector, or
 * they were cut with other sizes. This is the one scan that hashes every long row's text; it is run once per run, and only when no row
 * is missing.
 */
async function stale(env: Env, model: string, minChars: number, version: string, limit: number): Promise<Candidate[]> {
  const rows = await dbOf(env).many<{ id: string; text: string; hash: string; model: string | null }>(
    `WITH eligible AS (${ELIGIBLE})
     SELECT x.id, x.text, md5(x.text) AS hash, x.model
       FROM eligible x
      WHERE x.model = $2
        AND EXISTS (SELECT 1 FROM embedding_passages p
                     WHERE p.embedding_id = x.id
                       AND (p.text_hash <> md5(x.text) OR p.embedding_model IS DISTINCT FROM x.model OR p.sizes_version <> $3))
      ORDER BY x.id
      LIMIT $4`,
    [minChars, model, version, limit],
  );
  return rows.map((r) => ({ id: r.id, text: r.text, hash: r.hash, model: r.model }));
}

/**
 * One row's passages, written whole in one transaction: the old ones go, the new ones come. Written only if the row's text is still
 * the one that was cut and its vector is still of the model the passages were embedded with; otherwise nothing is changed and the
 * row is left for the next run. Returns how many passages were written (0: left).
 */
async function writeRow(
  env: Env, row: Candidate, passages: readonly Passage[], vectors: readonly number[][], model: string, minChars: number, version: string,
): Promise<number> {
  return dbOf(env).connection(async (conn: Conn) => {
    try {
      await conn.exec("BEGIN");
      try {
        // The row as it is now. One statement reads the text and the vector's model together.
        const now = await conn.one<{ same: boolean }>(
          `WITH eligible AS (${ELIGIBLE})
           SELECT (md5(x.text) = $2 AND x.model = $3) AS same FROM eligible x WHERE x.id = $4`,
          [minChars, row.hash, model, row.id],
        );
        if (!now?.same) {
          await conn.exec("ROLLBACK");
          return 0;
        }
        await conn.exec(`DELETE FROM embedding_passages WHERE embedding_id = $1`, [row.id]);
        await conn.exec(`DELETE FROM passage_checked WHERE embedding_id = $1`, [row.id]);
        const params: unknown[] = [row.id, model, row.hash, version];
        const values = passages.map((p, i) => {
          params.push(p.ordinal, p.start, p.end, toSql(vectors[i]));
          const at = 5 + i * 4;
          return `($1, $${at}, $${at + 1}, $${at + 2}, $${at + 3}::vector, $2, $3, $4)`;
        });
        await conn.exec(
          `INSERT INTO embedding_passages (embedding_id, ordinal, start_char, end_char, embedding, embedding_model, text_hash, sizes_version) VALUES ${values.join(", ")}`,
          params,
        );
        await conn.exec("COMMIT");
        return passages.length;
      } catch (e) {
        await conn.exec("ROLLBACK").catch(() => {});
        // The row's vector was deleted between the read and the write (its foreign key): the row is gone, nothing to keep.
        if ((e as { code?: string } | null)?.code === "23503") return 0;
        throw e;
      }
    } catch (error) {
      conn.discard(error);
      throw error;
    }
  });
}

/** Record that this row, as it is now, has no passages to make (or the embedder refused them), and drop any it had. Only if its text is still the one that was cut. */
async function markChecked(env: Env, row: Candidate, outcome: "empty" | "refused", minChars: number, version: string): Promise<boolean> {
  const db = dbOf(env);
  const wrote = await db.many<{ embedding_id: string }>(
    `WITH eligible AS (${ELIGIBLE})
     INSERT INTO passage_checked (embedding_id, text_hash, sizes_version, outcome)
     SELECT x.id, $2, $3, $4 FROM eligible x WHERE x.id = $5 AND md5(x.text) = $2
     ON CONFLICT (embedding_id) DO UPDATE
       SET text_hash = EXCLUDED.text_hash, sizes_version = EXCLUDED.sizes_version, outcome = EXCLUDED.outcome, checked_at = now()
     RETURNING embedding_id`,
    [minChars, row.hash, version, outcome, row.id],
  );
  if (!wrote.length) return false;
  await db.exec(`DELETE FROM embedding_passages WHERE embedding_id = $1`, [row.id]);
  return true;
}

export async function runCuePassages(env: Env, now: Date = new Date(), options: CuePassagesOptions = {}): Promise<CuePassagesResult> {
  const started = Date.now();
  const sizes = options.sizes ?? CUE_PASSAGES;
  const version = passageSizesVersion(sizes);
  const perNight = options.perNight ?? CUE_PASSAGE_ROWS_PER_NIGHT;
  const batch = Math.max(1, options.batch ?? CUE_PASSAGE_BATCH);
  const tickMs = options.tickMs ?? CUE_PASSAGE_TICK_MS;
  const db = dbOf(env);
  const result: CuePassagesResult = { rows: 0, passages: 0, skipped: 0, checked: 0, swept: 0, stoppedBy: "done", idle: false, tonight: 0, ms: 0 };
  const finish = (): CuePassagesResult => ({ ...result, ms: Date.now() - started });

  // Consent first: with the mind's embedding switch off nothing is read for embedding and the embedder is never reached.
  if (!(await readExternal(env, "external_embedding"))) {
    result.stoppedBy = "kept-home";
    return finish();
  }

  // The night's progress: a new night (22:00 to 05:00, keyed as a dream is: from 22:00 it is the next date) starts the count again. Nothing waiting earlier tonight: nothing to do until the next.
  const night = nightDateFor(now, mindTimeZone(env));
  await db.exec(`INSERT INTO passage_run (id) VALUES (1) ON CONFLICT (id) DO NOTHING`);
  await db.exec(`UPDATE passage_run SET night = $1::date, night_rows = 0 WHERE id = 1 AND night IS DISTINCT FROM $1::date`, [night]);
  const run = await db.one<{ night_rows: number; idle: boolean }>(`SELECT night_rows, (idle_night = $1::date) AS idle FROM passage_run WHERE id = 1`, [night]);
  let tonight = Number(run?.night_rows ?? 0);
  if (run?.idle) {
    result.idle = true;
    result.tonight = tonight;
    return finish();
  }

  result.swept = await sweep(env, sizes.minChars);

  const model = (await embeddingProviderFor(env)).model;
  const tried: string[] = [];
  let queue: Candidate[] | null = null; // the stale rows, found once per run
  let ranOut = false; // true when the loop ended because nothing was waiting
  for (;;) {
    if (tonight >= perNight) { result.stoppedBy = "nightly-cap"; break; }
    if (Date.now() - started >= tickMs) { result.stoppedBy = "tick-time"; break; }
    const room = Math.min(batch, perNight - tonight);
    let rows = await missing(env, model, sizes.minChars, version, tried, room);
    if (!rows.length) {
      if (queue === null) queue = (await stale(env, model, sizes.minChars, version, perNight - tonight)).filter((r) => !tried.includes(r.id));
      rows = queue.splice(0, room);
    }
    if (!rows.length) { ranOut = true; break; }
    tried.push(...rows.map((r) => r.id));

    // Cut each row. A row with nothing to embed is marked and costs nothing; the rest go to the embedder in one call.
    const cut = rows.map((row) => ({ row, passages: splitPassages(row.text, sizes) }));
    const embeddable = cut.filter((c) => c.passages.length > 0);
    for (const c of cut) {
      if (c.passages.length === 0 && (await markChecked(env, c.row, "empty", sizes.minChars, version))) result.checked++;
    }
    if (!embeddable.length) continue;

    tonight += embeddable.length;
    await db.exec(`UPDATE passage_run SET night_rows = $1 WHERE id = 1`, [tonight]);
    const texts = embeddable.flatMap((c) => c.passages.map((p) => passageText(c.row.text, p)));
    let vectors: Array<number[] | null>;
    try {
      vectors = await getEmbeddingsPartial(env, texts);
    } catch (e) {
      if (!embedRetryHopeless(e)) throw e;
      // Kept home (the switch turned off meanwhile), the call's budget spent, or the embedder down: the rest waits for the next tick.
      // The count tonight is not spent on rows that were not embedded.
      tonight -= embeddable.length;
      await db.exec(`UPDATE passage_run SET night_rows = $1 WHERE id = 1`, [tonight]);
      result.stoppedBy = isKeptHome(e) ? "kept-home" : e instanceof EmbedBudgetExhausted ? "budget" : "embedder-down";
      break;
    }

    let at = 0;
    for (const { row, passages } of embeddable) {
      const mine = vectors.slice(at, at + passages.length);
      at += passages.length;
      if (mine.some((v) => v === null)) {
        // The embedder refused a text of this row: marked, so it is not picked again every tick (tried again after a week).
        if (await markChecked(env, row, "refused", sizes.minChars, version)) result.checked++;
        else result.skipped++;
        continue;
      }
      // Each vector carries the model that made it; it is the model stamped on the passage.
      const stamped = mine as number[][];
      const made = modelOfVector(stamped[0]);
      if (made !== model) { result.skipped++; continue; }
      const wrote = await writeRow(env, row, passages, stamped, made, sizes.minChars, version);
      if (wrote > 0) { result.rows++; result.passages += wrote; } else result.skipped++;
    }
  }
  if (ranOut && result.skipped === 0) {
    await db.exec(`UPDATE passage_run SET idle_night = $1::date WHERE id = 1`, [night]);
  }
  result.tonight = tonight;
  return finish();
}
