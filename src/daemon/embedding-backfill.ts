/**
 * Embedding backfill (hygiene audit 2026-08-03, finding 3).
 *
 * mind_write embeds best-effort: if the embed or upsert fails, the
 * observation row is kept and nothing ever retries, so it is invisible to
 * search, contradiction detection and redolence. Rows inserted by direct SQL
 * never get a vector at all. This pass finds live observations with no
 * embeddings row and embeds them through the same helper mind_write uses.
 *
 * Capped per tick, oldest first. A failed embed is logged and left in place;
 * having no embeddings row is the retry flag, so next tick picks it up again.
 * Each failed try is counted (embed_attempts, 0026; an outage is not), and a
 * row refused PASSED_OVER_AFTER times is tried once a day, so a few rows the
 * embedder always refuses cannot hold every newer row back for good.
 *
 * The same cap then covers, in this order, whatever the observations left:
 *   1. open threads, then live spine rows, then events that are not
 *      archived (0029), then kept lessons (0056, sleep wave; a retired one
 *      holds no vector), with no vector or a vector whose content no longer
 *      matches the row (shared/carried-vectors.ts) — unembedded, these
 *      cannot be found by search at all;
 *   2. vectors flagged `reembed`: an observation's after an entity rename or
 *      merge (shared/observation-vector.ts), and an observation's or a journal's
 *      edited while it could not be embedded (vectorFlagReembed) — still
 *      findable meanwhile under their old vector, so they go last.
 *   3. vectors of another model (embeddings.embedding_model NULL or another
 *      provider's), re-embedded in the mind's own space (its provider's; the
 *      default when no setting is stored) from the text their writer embedded,
 *      oldest id first.
 *   4. last, whatever room the above left (bugs.md 14): journals, then entities
 *      that have no vector (shared/unembedded.ts says which rows should have
 *      one), oldest id first, each built by the helper its writer uses. A failed
 *      embed at the writer kept the row and dropped only the vector; before
 *      this, these kinds were never retried. Images are not embedded: the image
 *      feature is removed until it is rebuilt (27 Nov 2026), its rows kept as they are.
 * Thread/identity/event/lesson vectors whose row stopped qualifying are swept every tick;
 * that costs no embeds, so it sits outside the cap.
 *
 * With mind_settings.external_embedding off for this mind (review item 15,
 * shared/leaves.ts) nothing is embedded: only the sweep runs, and the rows
 * wait. Switched back on, they are embedded here at the usual cap.
 */

import type { Env } from "../types";
import { getEmbedding, getEmbeddingsPartial } from "../shared/mind-helpers";
import { isEmbedOutage } from "../shared/embedding-providers";
import {
  observationVectorId,
  observationVectorItem,
  observationVectorText,
  upsertObservationVector,
  type EmbedFn,
  type ObservationVectorInput,
} from "../shared/observation-vector";
import {
  embedEventRow,
  embedIdentityRow,
  embedThreadRow,
  eventRow,
  sweepCarriedVectors,
  type CarriedEmbedOutcome,
} from "../shared/carried-vectors";
import { readExternal } from "../shared/leaves";
import { journalVectorItem } from "../memory/journals";
import { embedLessonRow } from "../memory/lessons";
import { entityVectorItem, entityVectorText } from "../shared/entity-vector";
import { WAITING_FROM } from "../shared/unembedded";
import { EMBEDDING_BACKFILL_CAP } from "../shared/constants";
import { readEmbeddingProviderName } from "../shared/mind-settings";
import { embeddingProviderFor } from "../shared/mind-helpers";
import { getPool } from "../pool";
import { reembedRows, writtenCount } from "./reembed";
import { dbOf } from "../db";
import { vectorDelete, vectorInsertIfAbsent, vectorRestamp, vectorUpsert } from "../vectors";

// Lives in shared/constants so mind_health can say it without importing this module.
export { EMBEDDING_BACKFILL_CAP };

// One turn per call, per database, in this process: which of journals and
// entities goes first. A kind whose head fails for good (a row the
// embedder always refuses) then cannot take the whole cap from the others
// every tick. A row that fails for good is still tried every time its kind is
// reached, as an observation always was; without a migration there is nowhere
// to count attempts.
const tailTurns = new Map<string, number>();

/**
 * After this many failed embeds (not counting an outage) an observation is passed over and tried once a day
 * (migration 0026, the optimisation plan's A5): oldest first, twenty rows the embedder always refused would otherwise
 * take the whole allowance every tick, and no newer row would ever get its vector.
 */
export const PASSED_OVER_AFTER = 3;

/** One more failed try for an observation; said once, when it is passed over. A count that cannot be kept is said, never thrown. */
async function countAttempt(env: Env, observationId: number, error: unknown): Promise<void> {
  try {
    const row = await dbOf(env).one<{ tries: number }>(`
      INSERT INTO embed_attempts (observation_id, tries, last_tried_at, last_error)
      VALUES ($1, 1, NOW(), $2)
      ON CONFLICT (observation_id) DO UPDATE
        SET tries = embed_attempts.tries + 1, last_tried_at = NOW(), last_error = EXCLUDED.last_error
      RETURNING tries
    `, [observationId, String(error instanceof Error ? error.message : error).slice(0, 300)]);
    if (Number(row?.tries) === PASSED_OVER_AFTER) {
      console.log(`Embedding backfill: observation ${observationId} failed ${PASSED_OVER_AFTER} times; passed over, tried once a day from now on`);
    }
  } catch (e) {
    console.log(`Embedding backfill: the failed try of observation ${observationId} not counted: ${e instanceof Error ? e.message : e}`);
  }
}

/** An observation that embedded has no failed tries left to count. */
async function forgetAttempts(env: Env, observationId: number): Promise<void> {
  try {
    await dbOf(env).exec(`DELETE FROM embed_attempts WHERE observation_id = $1`, [observationId]);
  } catch (e) {
    console.log(`Embedding backfill: the tries of observation ${observationId} not cleared: ${e instanceof Error ? e.message : e}`);
  }
}

export interface EmbeddingBackfillResult {
  embedded: number;
  failed: number;
}

export async function runEmbeddingBackfill(
  env: Env,
  // `turn` picks which of journals and entities goes first (turn % 2); absent, it advances each call.
  opts: { cap?: number; embed?: EmbedFn; turn?: number } = {}
): Promise<EmbeddingBackfillResult> {
  const embed = opts.embed ?? getEmbedding;
  const cap = opts.cap ?? EMBEDDING_BACKFILL_CAP;
  const sweep = async () => {
    const swept = await sweepCarriedVectors(env);
    if (swept.threads || swept.identity || swept.events) {
      console.log(`Embedding backfill: withdrew ${swept.threads} thread, ${swept.identity} identity and ${swept.events} event vectors no longer carried`);
    }
    if (swept.lessons) console.log(`Embedding backfill: withdrew ${swept.lessons} lesson vectors no longer carried`);
  };
  if (!(await readExternal(env, "external_embedding"))) {
    await sweep();
    return { embedded: 0, failed: 0 };
  }
  // Matched on source_type/source_id, not the vector id: an entity merge
  // changes entity_id, and a vector under the old obs-{entity}-{id} id still
  // covers the row (surgery.ts cleans by the same pair).
  const rows = await dbOf(env).many(`
    SELECT o.id, o.entity_id, e.name AS entity_name, o.content, o.context,
           o.weight, o.certainty, o.source, o.added_at
    FROM observations o
    JOIN entities e ON e.id = o.entity_id
    LEFT JOIN embed_attempts ea ON ea.observation_id = o.id
    WHERE o.archived_at IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM embeddings em
        WHERE em.source_type = 'observation' AND em.source_id = o.id
      )
      -- A row the embedder refused PASSED_OVER_AFTER times is tried once a day (0026), so it cannot hold the rows behind it back.
      AND NOT (COALESCE(ea.tries, 0) >= ${PASSED_OVER_AFTER} AND ea.last_tried_at > NOW() - INTERVAL '1 day')
    ORDER BY o.added_at ASC, o.id ASC
    LIMIT $1
  `, [cap]);

  const result: EmbeddingBackfillResult = { embedded: 0, failed: 0 };
  // The first time Workers AI does not answer (a timeout, a server error, or the shared breaker already
  // open), nothing more is tried this tick: every row after it would wait out its own deadline, and an
  // outage could outlast the tick's 20 minutes. The rows wait; having no vector is the retry flag.
  let halted = false;
  const stopOnOutage = (e: unknown): void => {
    if (halted || !isEmbedOutage(e)) return;
    halted = true;
    console.log("Embedding backfill: Workers AI is not answering; the rest waits for the next tick");
  };
  for (const row of rows as Array<Record<string, unknown>>) {
    if (halted) break;
    const addedAt = row.added_at instanceof Date
      ? row.added_at.toISOString()
      : String(row.added_at ?? new Date().toISOString());
    try {
      await upsertObservationVector(env, {
        entityId: Number(row.entity_id),
        observationId: Number(row.id),
        entityName: String(row.entity_name),
        content: String(row.content),
        // Same defaults mind_write applies when a param is missing.
        context: (row.context as string) || "default",
        weight: (row.weight as string) || "medium",
        certainty: (row.certainty as string) || "believed",
        source: (row.source as string) || "conversation",
        addedAt,
      }, embed);
      // The embed can take seconds. If the row was deleted, archived or edited
      // meanwhile, our vector is orphaned or stale: remove it. A live row with
      // no vector is simply picked up again next tick, with its current text.
      const now = await dbOf(env).one(`SELECT content FROM observations WHERE id = $1 AND archived_at IS NULL`, [row.id]);
      if (!now || String(now.content) !== String(row.content)) {
        await vectorDelete(dbOf(env), [observationVectorId(Number(row.entity_id), Number(row.id))]);
        console.log(`Embedding backfill: observation ${row.id} changed during embed; vector withdrawn, will retry`);
        continue;
      }
      result.embedded++;
      await forgetAttempts(env, Number(row.id));
    } catch (e) {
      result.failed++; stopOnOutage(e);
      console.log(`Embedding backfill: observation ${row.id} failed, will retry next tick: ${e instanceof Error ? e.message : e}`);
      // An outage is the embedder's, not the row's: it is not counted against the row.
      if (!isEmbedOutage(e)) await countAttempt(env, Number(row.id), e);
    }
  }

  // Everything below is additive: with no threads, no spine rows and no
  // renames, the pass above is the whole tick, exactly as before.
  let remaining = cap - (rows?.length ?? 0);
  const tally = (outcome: CarriedEmbedOutcome) => { if (outcome === "written") result.embedded++; };

  await sweep();

  if (remaining > 0 && !halted) {
    const threads = await dbOf(env).many(`
      SELECT t.id, t.thread_type, t.content, t.context, t.priority
      FROM threads t
      WHERE t.status = 'active'
        AND NOT EXISTS (
          SELECT 1 FROM embeddings em WHERE em.id = 'thread-' || t.id AND em.content = t.content
        )
      ORDER BY t.created_at ASC, t.id ASC
      LIMIT $1
    `, [remaining]);
    for (const row of threads as Array<Record<string, unknown>>) {
      if (halted) break;
      remaining--;
      try {
        tally(await embedThreadRow(env, {
          id: String(row.id), thread_type: row.thread_type as string | null,
          content: String(row.content), context: row.context as string | null,
          priority: row.priority as string | null,
        }, embed));
      } catch (e) {
        result.failed++; stopOnOutage(e);
        console.log(`Embedding backfill: thread ${row.id} failed, will retry next tick: ${e instanceof Error ? e.message : e}`);
      }
    }
  }

  if (remaining > 0 && !halted) {
    const spine = await dbOf(env).many(`
      SELECT i.id, i.section, i.content, i.weight
      FROM identity i
      WHERE i.archived_at IS NULL
        AND i.section NOT LIKE 'core.values.%'
        AND NOT EXISTS (
          SELECT 1 FROM embeddings em
          WHERE em.source_type = 'identity' AND em.source_id = i.id AND em.content = i.content
        )
      ORDER BY i.id ASC
      LIMIT $1
    `, [remaining]);
    for (const row of spine as Array<Record<string, unknown>>) {
      if (halted) break;
      remaining--;
      try {
        tally(await embedIdentityRow(env, {
          id: Number(row.id), section: String(row.section), content: String(row.content),
          weight: row.weight == null ? null : Number(row.weight),
        }, embed));
      } catch (e) {
        result.failed++; stopOnOutage(e);
        console.log(`Embedding backfill: identity ${row.id} failed, will retry next tick: ${e instanceof Error ? e.message : e}`);
      }
    }
  }

  if (remaining > 0 && !halted) {
    const events = await dbOf(env).many(`
      SELECT ev.id, ev.title, ev.gist, ev.kind, ev.known_as, ev.happened_at
      FROM events ev
      WHERE ev.archived_at IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM embeddings em
          WHERE em.source_type = 'event' AND em.source_id = ev.id
            AND em.content = ev.title || COALESCE(chr(10) || NULLIF(ev.gist, ''), '')
        )
      ORDER BY ev.id ASC
      LIMIT $1
    `, [remaining]);
    for (const row of events as Array<Record<string, unknown>>) {
      if (halted) break;
      remaining--;
      try {
        tally(await embedEventRow(env, eventRow(row), embed));
      } catch (e) {
        result.failed++; stopOnOutage(e);
        console.log(`Embedding backfill: event ${row.id} failed, will retry next tick: ${e instanceof Error ? e.message : e}`);
      }
    }
  }

  if (remaining > 0 && !halted) {
    // Kept lessons with no vector, or whose vector no longer says their cue. A mind with no lessons costs this one statement.
    const lessons = await dbOf(env).many(`
      SELECT l.id, l.cue_text
      FROM lessons l
      WHERE l.status = 'kept'
        AND NOT EXISTS (
          SELECT 1 FROM embeddings em
          WHERE em.source_type = 'lesson' AND em.source_id = l.id AND em.content = l.cue_text
        )
      ORDER BY l.id ASC
      LIMIT $1
    `, [remaining]);
    for (const row of lessons as Array<Record<string, unknown>>) {
      if (halted) break;
      remaining--;
      try {
        tally(await embedLessonRow(env, { id: Number(row.id), cue_text: String(row.cue_text) }, embed));
      } catch (e) {
        result.failed++; stopOnOutage(e);
        console.log(`Embedding backfill: lesson ${row.id} failed, will retry next tick: ${e instanceof Error ? e.message : e}`);
      }
    }
  }

  // What is left of the cap for the steps that follow, each spending from it.
  let tailRoom = remaining;

  if (tailRoom > 0 && !halted) {
    const renamed = await dbOf(env).many(`
      SELECT em.id AS vector_id, o.id, o.entity_id, e.name AS entity_name, o.content, o.context,
             o.weight, o.certainty, o.source, o.added_at
      FROM embeddings em
      JOIN observations o ON em.source_type = 'observation' AND o.id = em.source_id
      JOIN entities e ON e.id = o.entity_id
      WHERE em.metadata->>'reembed' = 'true'
      ORDER BY o.id ASC
      LIMIT $1
    `, [tailRoom]);
    tailRoom -= renamed?.length ?? 0;
    for (const row of renamed as Array<Record<string, unknown>>) {
      if (halted) break;
      try {
        if (await reembedRenamed(env, row, embed)) result.embedded++;
      } catch (e) {
        result.failed++; stopOnOutage(e);
        console.log(`Embedding backfill: re-embed of observation ${row.id} failed, will retry next tick: ${e instanceof Error ? e.message : e}`);
      }
    }
  }

  if (tailRoom > 0 && !halted) {
    const edited = await dbOf(env).many(`
      SELECT j.id, j.content, j.entry_date, j.emotion, j.journal_type, j.created_at
      FROM embeddings em
      JOIN journals j ON em.source_type = 'journal' AND j.id = em.source_id
      WHERE em.metadata->>'reembed' = 'true'
      ORDER BY j.id ASC
      LIMIT $1
    `, [tailRoom]);
    for (const row of edited) {
      if (halted) break;
      tailRoom--;
      try {
        tally(await embedJournalRow(env, row, embed, "replace"));
      } catch (e) {
        result.failed++; stopOnOutage(e);
        console.log(`Embedding backfill: re-embed of journal ${row.id} failed, will retry next tick: ${e instanceof Error ? e.message : e}`);
      }
    }
  }

  if (tailRoom > 0 && !halted) {
    // Whatever the mind's provider is (the default when no row is stored), vectors
    // of any other model are of no use to it: they are moved into its space. A mind
    // whose setting cannot be read now (or is invalid) waits for the next tick.
    let providerRead = true;
    try {
      await readEmbeddingProviderName(env);
    } catch (e) {
      providerRead = false;
      console.log(`Embedding backfill: embedding_provider not read, no re-embed this tick: ${e instanceof Error ? e.message : e}`);
    }
    if (providerRead) {
      const target = (await embeddingProviderFor(env)).model;
      try {
        const moved = await reembedRows(getPool(env.POSTGRES.connectionString), {
          targetModel: target,
          limit: tailRoom,
          batchSize: 16,
          // One provider call per batch (the provider chunks inside it), not one call per text. A batch the
          // provider refuses is tried text by text, and a text that still fails waits alone for the next tick;
          // an outage throws, and the rest waits. An injected embedder (tests) is asked text by text.
          embed: (texts) => (opts.embed ? Promise.all(texts.map((text) => embed(env, text))) : getEmbeddingsPartial(env, texts)),
          restamp: (items) => vectorRestamp(dbOf(env), items),
        });
        result.embedded += writtenCount(moved);
        result.failed += moved.failed ?? 0;
        tailRoom -= writtenCount(moved);
      } catch (e) {
        result.failed++; stopOnOutage(e);
        console.log(`Embedding backfill: re-embed to ${target} failed, will retry next tick: ${e instanceof Error ? e.message : e}`);
      }
    }
  }

  // The last kinds, each given what is left of the cap, in a rotating order.
  const steps: Array<() => Promise<void>> = [
    async () => {
      if (tailRoom <= 0 || halted) return;
      const journals = await dbOf(env).many(`
        SELECT j.id, j.content, j.entry_date, j.emotion, j.journal_type, j.created_at
        ${WAITING_FROM.journals}
        ORDER BY j.id ASC
        LIMIT $1
      `, [tailRoom]);
      for (const row of journals) {
        if (halted) break;
        tailRoom--;
        try {
          tally(await embedJournalRow(env, row, embed));
        } catch (e) {
          result.failed++; stopOnOutage(e);
          console.log(`Embedding backfill: journal ${row.id} failed, will retry next tick: ${e instanceof Error ? e.message : e}`);
        }
      }
    },
    async () => {
      if (tailRoom <= 0 || halted) return;
      const entities = await dbOf(env).many(`
        SELECT e.id, e.name, e.entity_type, e.primary_context
        ${WAITING_FROM.entities}
        ORDER BY e.id ASC
        LIMIT $1
      `, [tailRoom]);
      for (const row of entities) {
        if (halted) break;
        tailRoom--;
        try {
          tally(await embedEntityRow(env, row, embed));
        } catch (e) {
          result.failed++; stopOnOutage(e);
          console.log(`Embedding backfill: entity ${row.id} failed, will retry next tick: ${e instanceof Error ? e.message : e}`);
        }
      }
    },
  ];
  const key = env.POSTGRES.connectionString;
  const turn = opts.turn ?? tailTurns.get(key) ?? 0;
  if (opts.turn === undefined) tailTurns.set(key, turn + 1);
  const first = ((turn % steps.length) + steps.length) % steps.length;
  for (const step of [...steps.slice(first), ...steps.slice(0, first)]) await step();

  return result;
}

const isoOf = (v: unknown): string =>
  v instanceof Date ? v.toISOString() : v == null ? new Date().toISOString() : String(v);

/**
 * Embed one journal that has no vector, as its writer would have: the entry
 * itself, with journalVectorItem's metadata (a reflection as the reflection
 * pass writes it; added_at is the row's own created_at, as for observations).
 * Embed first, re-read the row, then write only where no vector is there yet
 * (vectorInsertIfAbsent): an edit made meanwhile writes its own vector,
 * and that one, being the newer, is never replaced with the old text's.
 * "replace" is for a journal whose vector is flagged `reembed`: the new one
 * takes its place, and carries no flag.
 */
async function embedJournalRow(env: Env, row: Record<string, unknown>, embed: EmbedFn, mode: "insert" | "replace" = "insert"): Promise<CarriedEmbedOutcome> {
  const entry = String(row.content);
  const values = await embed(env, entry);
  const now = await dbOf(env).one(`SELECT content FROM journals WHERE id = $1`, [row.id]);
  if (!now || String(now.content) !== entry) return "changed";
  const item = journalVectorItem({
    id: Number(row.id), entry, entryDate: String(row.entry_date ?? ""), emotion: (row.emotion as string | null) ?? undefined,
    journalType: row.journal_type as string | null, addedAt: isoOf(row.created_at),
  }, values);
  if (mode === "replace") {
    await vectorUpsert(dbOf(env), [item]);
    return "written";
  }
  return (await vectorInsertIfAbsent(dbOf(env), [item])) ? "written" : "changed";
}

/** The same for an entity: upsertEntityVector's words and metadata (what an edit writes). */
async function embedEntityRow(env: Env, row: Record<string, unknown>, embed: EmbedFn): Promise<CarriedEmbedOutcome> {
  const entity = {
    id: Number(row.id), name: String(row.name), entity_type: String(row.entity_type),
    primary_context: String(row.primary_context ?? "default"),
  };
  const values = await embed(env, entityVectorText(entity));
  const now = await dbOf(env).one(`SELECT name, entity_type, primary_context FROM entities WHERE id = $1`, [entity.id]);
  if (!now || String(now.name) !== entity.name || String(now.entity_type) !== entity.entity_type
      || String(now.primary_context ?? "default") !== entity.primary_context) {
    return "changed";
  }
  return (await vectorInsertIfAbsent(dbOf(env), [entityVectorItem(entity, values)])) ? "written" : "changed";
}

/**
 * Re-embed one observation flagged after a rename/merge. Embed first, then
 * re-check the row, then write: the old vector keeps serving search until
 * the new one lands, so there is nothing to withdraw if the row moved on —
 * the flag stays and next tick tries again with the row's current state.
 * A merge also changed the vector id (obs-{entity}-{id}), so the old id is
 * removed once the new one is written.
 */
async function reembedRenamed(env: Env, row: Record<string, unknown>, embed: EmbedFn): Promise<boolean> {
  const obs: ObservationVectorInput = {
    entityId: Number(row.entity_id),
    observationId: Number(row.id),
    entityName: String(row.entity_name),
    content: String(row.content),
    // Same defaults as the pass above and mind_write.
    context: (row.context as string) || "default",
    weight: (row.weight as string) || "medium",
    certainty: (row.certainty as string) || "believed",
    source: (row.source as string) || "conversation",
    addedAt: row.added_at instanceof Date
      ? row.added_at.toISOString()
      : String(row.added_at ?? new Date().toISOString()),
  };
  const values = await embed(env, observationVectorText(obs));
  const now = await dbOf(env).one(`
    SELECT o.content, o.entity_id, e.name AS entity_name
    FROM observations o JOIN entities e ON e.id = o.entity_id
    WHERE o.id = $1
  `, [obs.observationId]);
  if (!now || String(now.content) !== obs.content || Number(now.entity_id) !== obs.entityId
      || String(now.entity_name) !== obs.entityName) {
    console.log(`Embedding backfill: observation ${obs.observationId} changed during re-embed; will retry`);
    return false;
  }
  const item = observationVectorItem(obs, values);
  await vectorUpsert(dbOf(env), [item]);
  if (String(row.vector_id) !== item.id) await vectorDelete(dbOf(env), [String(row.vector_id)]);
  return true;
}
