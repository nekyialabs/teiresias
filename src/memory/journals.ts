/**
 * Journals through the write layer: mind_write type='journal' (and
 * episode_record's journal form, which forwards to it) and mind_edit's
 * journal branch. Moved out of tools/mind/write.ts and edit.ts in phase 3
 * step 4. Legacy columns as before, provenance beside them; the vector is
 * written after the row has committed.
 */

import { modelOfVector } from "../shared/embedding-models";
import type { Env } from "../types";
import { getEmbedding } from "../shared/mind-helpers";
import { isKeptHome } from "../shared/leaves";
import { cleanFeelingText } from "../shared/text";
import { localDay, mindTimeZone } from "../shared/time";
import { provenanceColumns, type WriteContext } from "./context";
import { withTx, type Tx } from "./tx";
import { takeReceipt } from "./receipts";
import { dbOf, marks } from "../db";
import { vectorDelete, vectorFlagReembed, vectorUpsert } from "../vectors";

export interface WriteJournalResult {
  id: number;
  entryDate: string;
  vectorized: boolean;
  /** True when the entry has no vector because this mind keeps its embeddings home (external_embedding off), not because of a failure. */
  keptHome?: true;
}

export interface JournalInput {
  entry: string;
  tags: unknown;
  emotion?: string;
}

/**
 * Today's entry_date: the mind's own day (round 2, fix 17; writes #7). It was the UTC day, so a journal written at
 * 00:30 on 2 July in London was dated 1 July. Rows written before keep the date they were given.
 */
export function journalEntryDate(env: { MIND_TIMEZONE?: string }, now: Date = new Date()): string {
  return localDay(now, mindTimeZone(env));
}

/**
 * INSERT one journal row inside a transaction and return its id. columns
 * are further columns the caller sets (an event's telling: event_id,
 * happened_*); their names are the caller's own constants, never input.
 */
export async function insertJournal(
  tx: Tx,
  ctx: WriteContext,
  input: JournalInput,
  entryDate: string,
  columns: Record<string, unknown> = {}
): Promise<number> {
  const extra = Object.keys(columns);
  // A column the caller sets itself wins over ctx's.
  const all = provenanceColumns(ctx);
  const keep = all.columns.map((c) => !extra.includes(c));
  const prov = { columns: all.columns.filter((_, i) => keep[i]), values: all.values.filter((_, i) => keep[i]) };
  const names = ["entry_date", "content", "tags", "emotion", ...prov.columns, ...extra];
  const inserted = await tx.one<{ id: number }>(
    `INSERT INTO journals (${names.join(", ")}) VALUES (${marks(names.length)}) RETURNING id`,
    [
      entryDate, input.entry, JSON.stringify(input.tags || []), cleanFeelingText(input.emotion),
      ...prov.values, ...extra.map((c) => columns[c]),
    ],
  );
  return Number(inserted?.id ?? 0);
}

export interface JournalVectorInput {
  id: number;
  entry: string;
  entryDate: string;
  emotion?: string | null;
  /** 'reflection' for the daemon's own reading of the mind; anything else is an entry. */
  journalType?: string | null;
  addedAt: string;
}

/**
 * The upsert item (journal-{id}) for an already-computed embedding of the
 * entry. The one place a journal's vector is described for the writers that
 * embed a new journal (mind_write, an event's telling, an import, the
 * daemon's reflection) and for the daemon's embedding backfill. A
 * reflection carries its journal_type, as the reflection pass has always
 * written it, and no added_at or emotion.
 */
export function journalVectorItem(j: JournalVectorInput, embedding: number[]) {
  if (j.journalType === "reflection") {
    return {
      id: `journal-${j.id}`, values: embedding, model: modelOfVector(embedding),
      metadata: { source: "journal", title: j.entryDate, content: j.entry, journal_type: "reflection" } as Record<string, string>,
    };
  }
  const journalMetadata: Record<string, string> = {
    source: "journal", title: j.entryDate, content: j.entry, added_at: j.addedAt
  };
  if (j.emotion) journalMetadata.emotion = cleanFeelingText(j.emotion) || j.emotion;
  return { id: `journal-${j.id}`, values: embedding, model: modelOfVector(embedding), metadata: journalMetadata };
}

/** What became of a journal's vector: written, kept home by the mind's own switch, or failed. */
export type JournalVectorFate = "vectorized" | "kept_home" | "failed";

/** A committed journal's vector, and what became of it. Best-effort. */
export async function vectorizeJournalFate(
  env: Env, id: number, entry: string, entryDate: string, emotion?: string,
  /** The entry's vector, when the caller embedded it already (with other texts, in one call). */
  embedded?: number[]
): Promise<JournalVectorFate> {
  const journalId = `journal-${id}`;
  try {
    const embedding = embedded ?? await getEmbedding(env, entry);
    await vectorUpsert(dbOf(env), [journalVectorItem({ id, entry, entryDate, emotion, addedAt: new Date().toISOString() }, embedding)]);
    return "vectorized";
  } catch (e) {
    // Kept home is the mind's own switch, not a failure: nothing to say in the log.
    if (isKeptHome(e)) return "kept_home";
    console.log(`Failed to vectorize journal ${journalId}: ${e}`);
    return "failed";
  }
}

/** A committed journal's vector. Best-effort: returns whether it was written. */
export async function vectorizeJournal(
  env: Env, id: number, entry: string, entryDate: string, emotion?: string,
  embedded?: number[]
): Promise<boolean> {
  return (await vectorizeJournalFate(env, id, entry, entryDate, emotion, embedded)) === "vectorized";
}

export async function writeJournal(
  env: Env,
  ctx: WriteContext,
  input: JournalInput
): Promise<WriteJournalResult> {
  const entryDate = journalEntryDate(env);
  // The call's write receipt, first in the transaction (memory/receipts.ts): a retry of this call is not written twice.
  const id = await withTx(env, async (tx) => { await takeReceipt(tx); return insertJournal(tx, ctx, input, entryDate); });
  const fate = await vectorizeJournalFate(env, id, input.entry, entryDate, input.emotion);
  return { id, entryDate, vectorized: fate === "vectorized", ...(fate === "kept_home" ? { keptHome: true as const } : {}) };
}

export type EditJournalResult =
  | { found: false }
  | { found: true; oldContent: string; reembedded: boolean; keptHome?: true };

/**
 * Replace a journal's content (and emotion, when given; otherwise the old
 * one is kept), then re-embed. An edit changes what the entry says, not how
 * it was known: provenance is left alone.
 */
export async function editJournal(
  env: Env,
  journalId: number,
  changes: { content?: string; emotion?: string }
): Promise<EditJournalResult> {
  const journal = await withTx(env, async (tx) => {
    const row = await tx.one(`SELECT id, content, entry_date, emotion FROM journals WHERE id = $1 FOR UPDATE`, [journalId]);
    if (!row) return null;
    await tx.exec(`UPDATE journals SET content = $1, emotion = $2 WHERE id = $3`,
      [changes.content ?? row.content, cleanFeelingText(changes.emotion) || row.emotion || null, journalId]);
    return row;
  });
  if (!journal) return { found: false };
  // Only the feeling changed (audit 6, 27 Nov 2026: it used to be refused): the words, and so the vector, are as they were.
  if (changes.content === undefined) return { found: true, oldContent: String(journal.content), reembedded: false };

  // Re-embed (best-effort — but report honestly)
  let reembedded = false;
  let keptHome = false;
  try {
    const embedding = await getEmbedding(env, changes.content);
    await vectorUpsert(dbOf(env), [{
      id: `journal-${journalId}`,
      values: embedding,
      model: modelOfVector(embedding),
      metadata: { source: "journal", title: String(journal.entry_date || ""), content: changes.content, emotion: String(cleanFeelingText(changes.emotion) || journal.emotion || "") }
    }]);
    reembedded = true;
  } catch (e) {
    // Kept home is the mind's own switch, not a failure: nothing to say in the log.
    if (isKeptHome(e)) {
      keptHome = true;
      // The stale vector is withdrawn, which makes the entry a journal with no vector, and the backfill embeds those once
      // the switch is on (shared/unembedded.ts). Until then it is found by its words.
      await vectorDelete(dbOf(env), [`journal-${journalId}`])
        .catch((deleteError: unknown) => console.error(`Journal #${journalId} stale vector not withdrawn: ${deleteError instanceof Error ? deleteError.message : deleteError}`));
    }
    else {
      console.error(`Journal re-embed failed (journal #${journalId}):`, e);
      // The vector made before still says the old words: the backfill re-embeds it once the embedder is back.
      await vectorFlagReembed(dbOf(env), "journal", journalId);
    }
  }

  return { found: true, oldContent: String(journal.content), reembedded, ...(keptHome ? { keptHome: true as const } : {}) };
}
