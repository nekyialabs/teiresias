/**
 * Observations through the write layer: insert with provenance, contradiction
 * detection, auto-supersede (short facts only; a long pair is offered to the
 * mind instead: memory/supersede.ts), and the edit engine.
 *
 * Moved out of tools/mind/write.ts (mind_write type='observation') and
 * shared/surgery.ts (editObservation) in phase 3 step 4. Every legacy column
 * is written exactly as before; the provenance columns (0027) are written
 * beside them from the WriteContext.
 *
 * Shape of one observation write:
 *   1. before BEGIN   embed the text and look for contradictions (a network
 *                     call, never held inside a transaction)
 *   2. withTx         the row, and the supersede pair for every near-duplicate
 *                     it replaces when both are short: the pair is now atomic,
 *                     so the old "superseded_by set but supersedes missing"
 *                     desync cannot happen. A long pair at the bar is offered
 *                     to the mind in the same transaction, and retires nothing
 *   3. after COMMIT   archive revive, startle, vector: each best-effort, none can
 *                     undo or fail the row
 */

import { buildVectorUpsert, vectorUpsert } from "../vectors";
import type { Env } from "../types";
import { getEmbedding, getEmbeddingsOrNullWhy, queryVectors } from "../shared/mind-helpers";
import { isKeptHome } from "../shared/leaves";
import { observationVectorItem, observationVectorText } from "../shared/observation-vector";
import { cleanFeelingText } from "../shared/text";
import { keptBefore } from "./vocabulary";
import { CARRIED_SOURCE_TYPES } from "../shared/carried-vectors";
import { thresholdsForVector } from "../shared/thresholds";
import { checkStartle } from "../daemon/somatic";
import { reviveArchivedEntity, logReviveFailure } from "../shared/entity-revive";
import { provenanceColumns, stampSql, type KnownAs, type WriteContext } from "./context";
import { withTx, type Tx } from "./tx";
import { charLength, proposeSupersede, readAutoSupersede, retiresOnItsOwn, supersede, supersedeBar, type AutoSupersede } from "./supersede";
import type { MergedName } from "./aliases";
import { resolveEntity } from "./entity-resolve";
import { noteKeptObservations, releaseReceipt, takeReceipt } from "./receipts";
import { dbOf, param } from "../db";

/** The legacy columns of one observation, as mind_write passes them. */
export interface ObservationFields {
  salience?: unknown;
  emotion?: string;
  weight?: unknown;
  certainty?: unknown;
  source?: unknown;
  context: string;
}

/**
 * INSERT one observation inside a transaction and return its id. Defaults are
 * mind_write's: active / medium / believed / conversation. validFromNow sets
 * valid_from (the observation path does, the entity path never did).
 * opts.columns are further columns the caller sets
 * (an event's facets: event_id, happened_*, told_by_*); their names are the
 * caller's own constants, never input.
 */
export async function insertObservation(
  tx: Tx,
  ctx: WriteContext,
  entityId: number,
  content: string,
  fields: ObservationFields,
  opts: { validFromNow?: boolean; columns?: Record<string, unknown> } = {}
): Promise<number> {
  const source = fields.source || "conversation";
  // A consolidation gist is derived whoever writes it (0027 CHECK).
  const knownAs: KnownAs = source === "consolidated" ? "derived" : ctx.knownAs;
  const extra = Object.keys(opts.columns ?? {});
  // A column the caller sets itself (a facet's told_by_note) wins over ctx's.
  const all = provenanceColumns(ctx, knownAs);
  const keep = all.columns.map((c) => !extra.includes(c));
  const prov = { columns: all.columns.filter((_, i) => keep[i]), values: all.values.filter((_, i) => keep[i]) };
  const columns = ["entity_id", "content", "salience", "emotion", "weight", "certainty", "source", "context", ...prov.columns, ...extra];
  const placeholders = columns.map((_, i) => `$${i + 1}`);
  if (opts.validFromNow) {
    columns.push("valid_from");
    placeholders.push("NOW()");
  }
  const inserted = await tx.one<{ id: number }>(
    `INSERT INTO observations (${columns.join(", ")}) VALUES (${placeholders.join(", ")}) RETURNING id`,
    [
      entityId, content, fields.salience || "active", cleanFeelingText(fields.emotion),
      fields.weight || "medium", fields.certainty || "believed", source, fields.context,
      ...prov.values, ...extra.map((c) => opts.columns![c]),
    ],
  );
  return Number(inserted?.id ?? 0);
}

/**
 * The work every new observation gets once its row has committed: bring an
 * archived thing back (once per batch; the caller tracks that), and the
 * startle fast-path, so heavy-negative emotion lands a flag orient sees on
 * the very next wake without waiting for the daemon tick. Neither may fail
 * the write.
 */
export async function afterObservationCommitted(
  env: Env,
  entityId: number,
  observationId: number,
  content: string,
  fields: ObservationFields,
  revive: boolean
): Promise<void> {
  if (revive) {
    try { await reviveArchivedEntity(env, entityId); } catch (e) { logReviveFailure("mind_write", e); }
  }
  await checkStartle(env, observationId, content, fields.emotion, fields.weight as string);
}

// Detect contradictions with existing observations for the same entity.
// `embedding` is the vector of `${entityName}: ${newContent}`, made once by the caller (it is also the
// vector the row is stored with); null when it could not be had, and then the check is skipped, not waited on.
// `choice` is what the mind chose about auto-supersede (memory/supersede.ts): its own bar, if it set one, replaces the
// model's for both decisions below. `supersedable` means "at the bar": whether it is retired or only offered is
// decided by the caller, from the lengths.
async function detectContradictions(
  env: Env, entityName: string, embedding: number[] | null, choice: AutoSupersede
): Promise<Array<{ id: number; content: string; similarity: number; supersedable: boolean }>> {
  if (!embedding) return [];
  try {
    // A DOCUMENT embedding, on purpose, not a query: this compares a new row with
    // stored rows (document to document), as the bars for this check were calibrated
    // (260 supersede pairs, thresholds.ts); a query prompt would put it in another space.
    // Threads and spine rows are never contradiction candidates; keep them
    // from using up the top 10.
    const vectorResults = await queryVectors(env, embedding, {
      topK: 10, returnMetadata: "all", filter: { excludeSourceTypes: CARRIED_SOURCE_TYPES },
    });

    // The bars of the space this text was embedded in, for both decisions below.
    const th = thresholdsForVector(embedding);
    const bar = supersedeBar(choice, th.autoSupersede);
    // A bar of the mind's own below the contradiction floor must still see the pairs it names. With none of its own the floor is the model's, as it was.
    const floor = choice.mode === "bar" ? Math.min(th.contradictionSimilarity, bar) : th.contradictionSimilarity;
    const near: Array<{ obsId: number; score: number }> = [];
    for (const match of vectorResults.matches || []) {
      if (match.score < floor) continue;
      const meta = match.metadata as Record<string, string>;
      // Must be same entity
      if (meta?.entity !== entityName && meta?.entity_name !== entityName) continue;
      if (!match.id.startsWith('obs-')) continue;

      const parts = match.id.split('-');
      const obsId = parseInt(parts[parts.length - 1]);
      if (isNaN(obsId)) continue;
      near.push({ obsId, score: match.score });
    }
    if (near.length === 0) return [];

    // Must be active (not already superseded or expired): one read for all of them.
    const rows = await dbOf(env).many(`SELECT id, content FROM observations WHERE id = ANY($1::int[]) AND archived_at IS NULL AND superseded_by IS NULL AND valid_until IS NULL`, [near.map((n) => n.obsId)]);
    const active = new Map<number, string>();
    for (const row of rows as Array<Record<string, unknown>>) active.set(Number(row.id), String(row.content));

    const candidates: Array<{ id: number; content: string; similarity: number; supersedable: boolean }> = [];
    for (const { obsId, score } of near) {
      const content = active.get(obsId);
      if (content !== undefined) candidates.push({ id: obsId, content, similarity: score, supersedable: score >= bar });
    }
    return candidates.slice(0, 5);
  } catch {
    return []; // Don't block writes if contradiction detection fails
  }
}

export interface AddObservationsResult {
  entityId: number;
  ids: number[];
  vectorizationFailures: number;
  /** True when the failures are all this mind's own switch (external_embedding off), not an outage. */
  keptHome?: true;
  superseded: number;
  /** Older long observations offered to the mind as a possible supersede, not retired (memory/supersede.ts). */
  proposed: number;
  /**
   * When the name was new: the names already kept that it nearly matches
   * (see nearNames), for the reply to ask "did you mean". Empty otherwise.
   */
  nearNames: string[];
  /**
   * When the name was new but matched exactly one kept name apart from case
   * and spaces, that kept name: the write went there (Simon, 2 Oct, decision
   * 2). Null otherwise.
   */
  attachedTo: string | null;
  /**
   * When the name was new to every live entity but was merged away into
   * one (0050): that name and the entity, where the write went (review
   * R5B-1). Null otherwise.
   */
  merged: MergedName | null;
}

/**
 * Names already kept that a new name nearly matches: the same letters when
 * case and spaces are ignored ('nora lusk' for 'Nora Lusk'), or, for a
 * one-word name, the first word of a longer one ('nora' for 'Nora Lusk').
 * Only suggested, never attached (review 2026-09-29 item 12d: whether to
 * attach is Simon's to decide). At most three.
 */
export async function nearNames(env: Env, name: string): Promise<string[]> {
  const oneWord = /\s/.test(name.trim()) ? null : name.trim();
  const rows = await dbOf(env).many(`
    SELECT name FROM entities
    WHERE name <> $1
      AND (lower(regexp_replace(name, '[[:space:]]+', '', 'g')) = lower(regexp_replace($2, '[[:space:]]+', '', 'g'))
           OR lower(split_part(name, ' ', 1)) = lower($3))
    ORDER BY name
    LIMIT 3
  `, [name, name, oneWord]);
  return (rows as Array<Record<string, unknown>>).map((r) => String(r.name));
}

/**
 * mind_write type='observation': add observations to the named entity (or
 * the one kept apart from case and spaces, or the one a name merged away
 * went into: memory/aliases.ts), creating it as a concept if there is none
 * of these. Each observation is its own
 * transaction (row + supersede pairs), so contradiction detection for the
 * next one sees this one's vector, as it always has. A new entity is created
 * inside the first observation's transaction, so a write that fails leaves
 * no empty entity behind (review 2026-09-29 item 3).
 */
export async function addObservations(
  env: Env,
  ctx: WriteContext,
  entityName: string,
  contents: string[],
  fields: ObservationFields
): Promise<AddObservationsResult> {
  // The exact name; else the one kept apart from case and spaces (a failed
  // lookup only means it is treated as new, as before); else the entity a
  // name merged away went into, as a feeling written to it does (0050;
  // review R5B-1), after every live name.
  const found = await resolveEntity(env, entityName, { live: ["exact", "case-and-space"], alias: true });
  const attachedTo: string | null = found?.via === "case-and-space" ? found.name : null;
  const merged: MergedName | null = found?.merged ?? null;
  if (found) entityName = found.name;
  const existing = found ? { id: found.id } : null;
  let entityId: number | null = existing ? (existing.id as number) : null;
  // Only a hint for the reply: a failed lookup must never cost the memory.
  const near = existing ? [] : await nearNames(env, entityName).catch((e: unknown) => {
    console.error(`[write] near-name hint skipped: ${e instanceof Error ? e.message : e}`);
    return [] as string[];
  });

  const ids: number[] = [];
  let superseded = 0;
  let proposed = 0;
  let vectorizationFailures = 0;
  // What the mind chose about auto-supersede, read once for the whole write and never inside a transaction.
  const choice = await readAutoSupersede(env);

  // One embed call for the whole write (the provider batches inside it): each text is both what the
  // contradiction check compares and what the row is stored with, so it is embedded once. A text that
  // could not be embedded has no check (not waited on) and no vector yet (the daemon's backfill adds it).
  const texts = contents.map((content) => observationVectorText({ entityName, content }));
  const { vectors: embeddings, keptHome } = await getEmbeddingsOrNullWhy(env, texts);

  for (const [index, content] of contents.entries()) {
    // Phase 2: Check for contradictions before writing (the embed was done above, outside any transaction)
    const contradictions = await detectContradictions(env, entityName, embeddings[index], choice);

    const known = entityId;
    const { entity, id, supersededHere, proposedHere } = await withTx(env, async (tx) => {
      // The call's write receipt, first in the transaction (memory/receipts.ts): a retry of this call is not written twice.
      await takeReceipt(tx);
      let entity = known;
      if (entity === null) {
        // Upsert-returning (compass.ts idiom): if a concurrent writer created the
        // entity between our SELECT and this INSERT, the DO UPDATE no-op still makes
        // RETURNING yield the existing id. entities.name is UNIQUE (the baseline).
        const stamp = stampSql(ctx.actor, 4);
        const row = await tx.one(`INSERT INTO entities (name, entity_type, primary_context${stamp.columns}) VALUES ($1, $2, $3${stamp.marks})
           ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name
           RETURNING id`, [entityName, "concept", fields.context, ...stamp.values]);
        entity = row!.id as number;
      }
      const newId = await insertObservation(tx, ctx, entity, content, fields, { validFromNow: true });
      let count = 0;
      let offered = 0;
      for (const old of contradictions) {
        if (!old.supersedable) continue;
        if (retiresOnItsOwn(choice, content, old.content)) {
          // Two short facts: the newer replaces the older.
          if (await supersede(tx, old.id, newId)) count++;
        } else if (await proposeSupersede(tx, {
          oldId: old.id, newId, entityId: entity, similarity: old.similarity,
          oldLength: charLength(old.content), newLength: charLength(content),
        })) {
          // A long pair (or a mind that switched it off): similarity is not replacement. The mind decides, in ritual_tend.
          offered++;
        }
      }
      // The ids kept so far go on the receipt in this same transaction: a call that fails or dies part-way says which were kept.
      await noteKeptObservations(tx, [...ids, newId]);
      return { entity, id: newId, supersededHere: count, proposedHere: offered };
    }).catch((e) => { throw keptBefore(e, ids); });
    entityId = entity;
    ids.push(id);
    superseded += supersededHere;
    proposed += proposedHere;

    // See afterObservationCommitted: an archived thing comes back once the first row has landed.
    await afterObservationCommitted(env, entityId, id, content, fields, ids.length === 1);

    // Vectorization is best-effort — if the embedder fails, the observation row is
    // still saved and the daemon's embedding backfill picks it up later.
    try {
      const embedding = embeddings[index];
      if (!embedding) throw new Error("no embedding (the embedder could not be reached; the backfill will add it)");
      await vectorUpsert(dbOf(env), [observationVectorItem({
        entityId, observationId: id, entityName, content, context: fields.context,
        weight: (fields.weight as string) || "medium", certainty: (fields.certainty as string) || "believed",
        source: (fields.source as string) || "conversation", addedAt: new Date().toISOString()
      }, embedding)]);
    } catch (e) {
      vectorizationFailures++;
      if (!keptHome) console.log(`Failed to vectorize observation obs-${entityId}-${id}: ${e}`);
    }
  }

  // contents is never empty (mind_write refuses that), so the entity exists here.
  return { entityId: entityId!, ids, vectorizationFailures, ...(keptHome && vectorizationFailures > 0 ? { keptHome: true as const } : {}), superseded, proposed, nearNames: near, attachedTo, merged };
}

// ---------------------------------------------------------------------------
// editObservation (THE one edit engine, collision-audit.md D-3)
// ---------------------------------------------------------------------------

export interface EditObservationChanges {
  content?: string;
  weight?: string;
  emotion?: string;
}

export interface EditObservationResult {
  found: boolean;
  noUpdates?: boolean;
  oldContent?: string;
  /** The version_num just written to observation_versions for the PRE-edit
   *  content (matches tools/mind/edit.ts's original `versionNum` semantic —
   *  callers building the "(vN)" message add 1, same as before). */
  versionNum?: number;
  contentChanged?: boolean;
  /** Only meaningful when contentChanged is true. */
  reembedded?: boolean;
  /** Only when contentChanged and not reembedded: the cause was this mind's own switch (external_embedding off), not an outage. */
  keptHome?: true;
  entityId?: number;
}

export interface EditObservationOptions {
  /**
   * The mind edited it with its own hand (mind_edit): stamp touched_at
   * (0041), which a mind whose forgetting numbers count edits reads as touch
   * (Ghost, answer 5). The HTTP door never sets it: a dashboard edit is not
   * the mind.
   */
  touch?: boolean;
}

/**
 * Version-history row + content update in one transaction, then re-embed
 * after COMMIT. Both mind_edit and HTTP PUT /api/observations/:id call this
 * (through shared/surgery.ts). An edit changes what a row says, not how it
 * was known, so provenance columns are left as they are.
 */
export async function editObservation(
  env: Env,
  observationId: number,
  changes: EditObservationChanges,
  options: EditObservationOptions = {}
): Promise<EditObservationResult> {
  const updates: string[] = [];
  const values: unknown[] = [];

  if (changes.content !== undefined) {
    updates.push(`content = ${param(values, changes.content)}`);
  }
  if (changes.weight !== undefined) {
    updates.push(`weight = ${param(values, changes.weight)}`);
  }
  if (changes.emotion !== undefined) {
    // Cleaned as a new observation's feeling is (insertObservation), so an edit cannot keep what a write would not.
    updates.push(`emotion = ${param(values, cleanFeelingText(changes.emotion))}`);
  }

  const edited = await withTx(env, async (tx) => {
    // FOR UPDATE: two edits of one row cannot both read the same max version.
    const obs = await tx.one(`SELECT id, content, entity_id, weight, emotion FROM observations WHERE id = $1 FOR UPDATE`, [observationId]);
    if (!obs) return null;
    if (updates.length === 0) return { obs, versionNum: undefined, versionTracked: false };

    // Preserve previous version before updating
    let versionNum = 1;
    let versionTracked = false;
    try {
      await tx.savepoint(async () => {
        const versionResult = await tx.one(`
          SELECT COALESCE(MAX(version_num), 0) as max_version
          FROM observation_versions
          WHERE observation_id = $1
        `, [obs.id]);
        versionNum = ((versionResult?.max_version as number) || 0) + 1;

        await tx.exec(`
          INSERT INTO observation_versions (observation_id, version_num, content, weight, emotion)
          VALUES ($1, $2, $3, $4, $5)
        `, [obs.id, versionNum, obs.content, obs.weight, obs.emotion]);
      });
      versionTracked = true;
    } catch (e) {
      console.log(`Version tracking skipped: ${e}`);
    }

    await tx.exec(`UPDATE observations SET ${updates.join(", ")} WHERE id = $${values.length + 1}`, [...values, obs.id]);
    if (options.touch) {
      await tx.exec(`UPDATE observations SET touched_at = NOW() WHERE id = $1`, [obs.id]);
    }
    return { obs, versionNum, versionTracked };
  });

  if (!edited) return { found: false };
  const { obs, versionNum } = edited;
  if (updates.length === 0) {
    return { found: true, noUpdates: true, oldContent: String(obs.content), entityId: obs.entity_id as number };
  }

  // Re-embed if content changed (best-effort — but report honestly)
  let reembedded = false;
  let keptHome = false;
  const contentChanged = changes.content !== undefined;
  if (contentChanged) {
    try {
      const entity = await dbOf(env).one(`SELECT e.name FROM entities e JOIN observations o ON o.entity_id = e.id WHERE o.id = $1`, [obs.id]);
      const entityName = entity?.name ? String(entity.name) : "";
      const text = observationVectorText({ entityName, content: changes.content! });
      const embedding = await getEmbedding(env, text);
      // Lock and validate AFTER the network call. The vector write uses this
      // same transaction/client, so another edit cannot slip between the check
      // and upsert, and no extra pooled connection is held waiting on the row.
      reembedded = await withTx(env, async tx => {
        const current = await tx.one(`SELECT o.content, o.entity_id, o.weight, o.context, o.certainty, o.source, o.added_at, e.name
          FROM observations o JOIN entities e ON e.id = o.entity_id WHERE o.id = $1 FOR UPDATE OF o`, [obs.id]);
        if (!current || current.content !== changes.content || current.entity_id !== obs.entity_id || current.name !== entityName) return false;
        const vectorId = `obs-${obs.entity_id}-${obs.id}`;
        const latestVersion = edited.versionTracked ? await tx.one(`SELECT MAX(version_num) AS n
          FROM observation_versions WHERE observation_id = $1`, [obs.id]) : null;
        if (!edited.versionTracked || latestVersion?.n !== versionNum) {
          const stored = await tx.one(`SELECT content, metadata->>'weight' AS weight FROM embeddings WHERE id = $1`, [vectorId]);
          // Keep a newer same-text answer. A metadata-only edit can still use
          // this vector when none for the current text has landed; use its
          // current weight below, never restore the older edit's metadata.
          if (stored && stored.content === current.content) {
            // The kept vector's weight may predate a metadata-only edit that landed
            // since (that edit re-embeds nothing): bring the weight along, vector untouched.
            const weight = String(current.weight || "medium");
            if (stored.weight !== weight) {
              await tx.exec(`UPDATE embeddings SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('weight', $1::text) WHERE id = $2`, [weight, vectorId]);
            }
            return false;
          }
        }
        // Built as every observation's vector is (shared/observation-vector.ts), so an edit keeps its context, certainty,
        // source and date (audit 6, 27 Nov 2026: it used to keep only source, entity, content and weight, and search lost the tag).
        const item = observationVectorItem({
          entityId: Number(obs.entity_id), observationId: Number(obs.id), entityName, content: String(current.content),
          context: String(current.context ?? "default"), weight: String(current.weight || "medium"),
          certainty: String(current.certainty || "believed"), source: String(current.source || "conversation"),
          addedAt: current.added_at instanceof Date ? current.added_at.toISOString() : String(current.added_at ?? new Date().toISOString()),
        }, embedding);
        const { sql, params } = buildVectorUpsert(item);
        return (await tx.exec(sql, params)) === 1;
      });
    } catch (e) {
      // Kept home is the mind's own switch, not a failure: nothing to say in the log.
      if (isKeptHome(e)) {
        keptHome = true;
        // The vector made before still says the old words: flagged, so the backfill re-embeds it once the switch is on.
        await dbOf(env).exec(`UPDATE embeddings SET metadata = COALESCE(metadata, '{}'::jsonb) || '{"reembed": true}'::jsonb WHERE source_type = 'observation' AND source_id = $1`, [obs.id])
          .catch((flagError: unknown) => console.error(`Observation #${obs.id} could not be marked for re-embedding: ${flagError instanceof Error ? flagError.message : flagError}`));
      }
      else console.error(`Re-embed after edit failed (observation #${obs.id}):`, e);
    }
  }

  return {
    found: true,
    noUpdates: false,
    oldContent: String(obs.content),
    versionNum,
    contentChanged,
    reembedded,
    ...(keptHome ? { keptHome: true as const } : {}),
    entityId: obs.entity_id as number,
  };
}

// ---------------------------------------------------------------------------
// The HTTP observation doors (/api/observations, /api/observations/bulk,
// /api/dreams/orphans/:id/surface), moved here in phase 3 step 4
// ---------------------------------------------------------------------------

export interface CreateObservationInput {
  entityId: number;
  content: string;
  weight?: string;
  emotion?: string;
}

/**
 * POST /api/observations: one observation on an entity by id. The legacy
 * columns are what that route always wrote (the rest take their table
 * defaults, which are the values insertObservation spells out); no
 * contradiction check and no startle, as before. Archive revive and the vector
 * run after COMMIT and never fail the create.
 */
export async function createObservation(env: Env, ctx: WriteContext, input: CreateObservationInput): Promise<number> {
  const fields: ObservationFields = { weight: input.weight, emotion: input.emotion, context: "default" };
  // The call's write receipt, first in the transaction (receipts.ts): a retried POST is not written twice.
  const id = await withTx(env, async (tx) => { await takeReceipt(tx); return insertObservation(tx, ctx, input.entityId, input.content, fields); });

  // The row has landed: an archived thing comes back, never failing the create.
  try { await reviveArchivedEntity(env, input.entityId); } catch (e) { logReviveFailure("POST /api/observations", e); }

  // Vectorize — best-effort, like mind_write: the row is already saved, so a
  // An embedder failure must not turn into an error (and a duplicating client
  // retry). The daemon's embedding backfill picks up the missing vector.
  try {
    const entity = await dbOf(env).one("SELECT name FROM entities WHERE id = $1", [input.entityId]);
    if (entity) {
      const embedding = await getEmbedding(env, observationVectorText({ entityName: String(entity.name), content: input.content }));
      // The one shape of an observation's vector (shared/observation-vector.ts); the row's own defaults for what the door does not take.
      await vectorUpsert(dbOf(env), [observationVectorItem({
        entityId: input.entityId, observationId: id, entityName: String(entity.name), content: input.content, context: "default",
        weight: input.weight || "medium", certainty: "believed", source: "conversation", addedAt: new Date().toISOString(),
      }, embedding)]);
    }
  } catch (e) {
    if (!isKeptHome(e)) console.log(`Failed to vectorize observation obs-${input.entityId}-${id}: ${e}`);
  }
  return id;
}

/** How a sit moves the charge: from the charge the observation has and the count of sits it now has. */
export type SitChargeRule = (charge: string, sitCount: number) => string;

/** The HTTP door's: fresh -> active, active -> processing from the third sit; any other charge stays. */
export const httpSitCharge: SitChargeRule = (charge, sitCount) => {
  if (charge === "fresh") return "active";
  if (charge === "active" && sitCount >= 3) return "processing";
  return charge;
};

/** mind_sit's: the first two sits leave it active, the third and after processing, whatever it was. */
export const mindSitCharge: SitChargeRule = (_charge, sitCount) => (sitCount <= 2 ? "active" : "processing");

/**
 * Count a sit, move the charge by `rule`, and keep the note in observation_sits: the one engine of sitting
 * (POST /api/observations/:id/sit and mind_sit). The row is locked while it is read and changed, and the
 * update and the history row share one transaction, so two sits at once are counted as two and a sit is
 * never counted without its note. Returns null when the observation does not exist.
 */
export async function sitObservation(
  env: Env,
  observationId: number,
  note: string,
  rule: SitChargeRule = httpSitCharge
): Promise<{ charge: string; sitCount: number } | null> {
  return withTx(env, async (tx) => {
    // The call's write receipt, first in the transaction (receipts.ts): a retried sit with a note is not counted twice.
    await takeReceipt(tx);
    const obs = await tx.one("SELECT charge, sit_count FROM observations WHERE id = $1 FOR UPDATE", [observationId]);
    if (!obs) { await releaseReceipt(tx); return null; }

    const sitCount = ((obs.sit_count as number) || 0) + 1;
    const charge = rule((obs.charge as string) || "fresh", sitCount);

    await tx.exec("UPDATE observations SET charge = $1, sit_count = $2, last_sat_at = NOW() WHERE id = $3", [charge, sitCount, observationId]);
    await tx.exec("INSERT INTO observation_sits (observation_id, sit_note) VALUES ($1, $2)", [observationId, note]);
    return { charge, sitCount };
  });
}

/** POST /api/observations/:id/sit. */
export function sitObservationHttp(env: Env, observationId: number, note: string): Promise<{ charge: string; sitCount: number } | null> {
  return sitObservation(env, observationId, note, httpSitCharge);
}

/** Metabolize observations (HTTP resolve, single and bulk). A note is written only when given. */
export async function resolveObservations(env: Env, ids: number[], note?: string): Promise<void> {
  await withTx(env, async (tx) => {
    for (const id of ids) {
      if (note === undefined) {
        await tx.exec("UPDATE observations SET charge = 'metabolized', resolved_at = NOW() WHERE id = $1", [id]);
      } else {
        await tx.exec(`UPDATE observations SET charge = 'metabolized', resolution_note = $1, resolved_at = NOW() WHERE id = $2`, [note, id]);
      }
    }
  });
}

/** Set one weight on many observations (HTTP bulk), all or none. */
export async function setObservationWeights(env: Env, ids: number[], weight: unknown): Promise<void> {
  await withTx(env, async (tx) => {
    for (const id of ids) {
      await tx.exec("UPDATE observations SET weight = $1 WHERE id = $2", [weight, id]);
    }
  });
}

/**
 * Surface an orphan: take it off the orphan queue and give it back full
 * novelty so the daemon offers it again. Both or neither.
 */
export async function resurfaceOrphan(env: Env, observationId: number): Promise<void> {
  await withTx(env, async (tx) => {
    await tx.exec(`DELETE FROM orphan_observations WHERE observation_id = $1`, [observationId]);
    await tx.exec(`UPDATE observations SET novelty_score = 1.0, last_surfaced_at = NULL WHERE id = $1`, [observationId]);
  });
}
