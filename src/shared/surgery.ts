/**
 * Surgery engines — THE complete edit/delete implementations (collision-audit.md D-3,
 * RESHAPE-2-SPEC.md Gate N's "one door per (act, target)" principle).
 *
 * D-3 found three complementary-incomplete cleanup mismatches between the HTTP and
 * MCP surfaces — each side did HALF the correct work:
 *   - Edit: HTTP `PUT /api/observations/:id` skipped `observation_versions` and
 *     re-embedding entirely; MCP `mind_edit` did both.
 *   - Observation delete: HTTP cleaned `observation_sits` but not `embeddings`;
 *     MCP `mind_delete` cleaned `embeddings` but not `observation_sits`.
 *   - Entity delete: HTTP skipped embedding cleanup (entity + its observations);
 *     MCP cleaned embeddings.
 *
 * This file is the convergence point, same shape as `shared/archive-observation.ts`
 * (Gate N #3): one engine per act, both surfaces call it, "edit/delete an X" has
 * exactly one complete implementation regardless of which door triggered it.
 *
 * Schema note verified against migrations/postgres/0001_baseline.sql: `observation_sits`,
 * `observation_versions`, `orphan_observations`, and `co_surfacing` all carry
 * `FOREIGN KEY ... ON DELETE CASCADE` back to `observations(id)` — Postgres already
 * removes those rows the instant the observation row goes. The explicit deletes
 * below are defense-in-depth (harmless no-ops under the current schema; they only
 * matter if a tenant's cascade were ever missing) and are kept for the same reason
 * `archiveObservation` keeps its own belt-and-suspenders queue cleanup. `embeddings`
 * is the one table that is NOT FK-linked (it's a polymorphic string-keyed table —
 * `obs-{entity_id}-{id}` / `entity-{id}` — with no `source_id` foreign key) so its
 * cleanup is the only structurally load-bearing delete here.
 *
 * Ordering discipline: dependents first, the `observations`/`entities` row
 * itself LAST. Since review item 14 every engine here runs in one
 * transaction (withTx) and records its removals (0038, memory/removals.ts)
 * inside it: the delete and its record go together, or neither does.
 *
 * The self anchor (mind_self, 0031, ON DELETE RESTRICT) is checked before the
 * first write: an anchored entity is refused whole, never stripped and then
 * refused at its final DELETE.
 */

import type { Env } from "../types";
import { withTx, type Tx } from "../memory/tx";
import { markEntityObservationsForReembed } from "./observation-vector";
import { MERGED_ENTITIES, MERGED_RELATIONS, deleteRecorded, recordScrubbed, scrubFragments } from "../memory/removals";
import { purgeLandingsCiting } from "../memory/landing-log";
import { dropTopicsTouching } from "./cue-index";
import { dropLinksOf } from "../memory/links";
import { mergeAboutRows } from "../memory/memory-entities";
import { FRAGMENT_REMOVED } from "../voice/dreams";
import { dbOf, type Q } from "../db";

// ---------------------------------------------------------------------------
// editObservation
// ---------------------------------------------------------------------------

// The edit engine moved into the write layer (phase 3 step 4), where the
// version row and the update share a transaction. Re-exported here so both
// surfaces keep calling it by the same name.
export { editObservation } from "../memory/observations";
export type { EditObservationChanges, EditObservationResult } from "../memory/observations";

// ---------------------------------------------------------------------------
// deleteObservation
// ---------------------------------------------------------------------------

export interface DeleteObservationResult {
  found: boolean;
  content?: string;
  entityId?: number;
  /** What it had replaced, when nothing newer stands in its place: still retired (superseded rows are never brought back by a delete). */
  leftRetired?: number[];
}

async function exec(tx: Tx, sql: string, ...binds: unknown[]): Promise<void> {
  await tx.exec(sql, binds);
}

/**
 * deleteObservation — THE one delete engine for observations (collision-audit.md D-3).
 * Union of both prior partial implementations: HTTP's `observation_sits` cleanup
 * + MCP's `embeddings` cleanup, plus the two neither side did explicitly
 * (`observation_versions`, `orphan_observations` — see file header re: these
 * being FK-cascaded already, kept here as defense-in-depth). `observations` row
 * deleted LAST.
 *
 * Review item 14 (removals ledger, 0038): one transaction. Its vectors go by
 * source_id as well as by the id it has now (a merge leaves an old-id
 * vector until the backfill re-embeds it), its words leave every dream's
 * latent record ('[removed]'), its links go (memory/links.ts dropLinksOf),
 * and the delete is recorded with `actor`.
 */
export async function deleteObservation(env: Env, observationId: number, actor: string): Promise<DeleteObservationResult> {
  return withTx(env, (tx) => deleteObservationIn(tx, observationId, actor));
}

/** deleteObservation, inside the caller's transaction: several deleted together, all or none (the HTTP bulk door). */
export async function deleteObservationIn(tx: Tx, observationId: number, actor: string): Promise<DeleteObservationResult> {
  // The observations that name it (what it replaced, what replaced it, a memory resolved by it) are changed with it below, so all
  // are locked at once, in id order.
  const named = await tx.many(`
    SELECT id, content, entity_id, supersedes, superseded_by FROM observations
    WHERE $1::int IN (id, supersedes, superseded_by, linked_observation_id)
    ORDER BY id FOR UPDATE
  `, [observationId]);
  const obs = named.find((r) => Number(r.id) === Number(observationId));
  if (!obs) return { found: false };

  await exec(tx, `DELETE FROM observation_sits WHERE observation_id = $1`, observationId);
  await exec(tx, `DELETE FROM observation_versions WHERE observation_id = $1`, observationId);
  await exec(tx, `DELETE FROM orphan_observations WHERE observation_id = $1`, observationId);

  // embeddings — the one table that is NOT FK-linked; this delete is load-bearing.
  await exec(tx,
    `DELETE FROM embeddings WHERE (source_type = 'observation' AND source_id = $1) OR id = $2`,
    observationId, `obs-${obs.entity_id}-${observationId}`);
  await scrubFragments(tx, [{ table: "observations", id: observationId }]);

  // A lesson that cites it, and a prediction that points at it, stop naming it (links round 1, item 9).
  await scrubObservationCitations(tx, [observationId], actor);

  // A gist: its group row (consolidated_observation_id, no ON DELETE) goes
  // first, or the delete is refused (review of F3, finding 2).
  await dropGistGroups(tx, [observationId], null, actor);
  // A gist offered that gathered it keeps its ids, not its words (round 5).
  await blankGistOffers(tx, [observationId]);

  // Its links, from it or to it (memory_links has no foreign key), go
  // with it, recorded by the same actor (Simon, 5 Oct, answer 11).
  await dropLinksOf(tx, "observations", [observationId], actor);

  // A landing that showed it is a copy of it: it goes too (memory/landing-log.ts).
  await purgeLandingsCiting(tx, [{ table: "observations", id: observationId }]);
  // A topic of the cue's index whose label or trip words it holds goes too, until the night makes the map again (cue-index.ts).
  await dropTopicsTouching(tx, [String(obs.content ?? "")]);

  // The three columns of observations that name another one carry no ON DELETE, so they are answered here, or the delete is refused.
  if (named.length > 1) await closeReplacedChain(tx, observationId, obs.supersedes, obs.superseded_by);
  const leftRetired = obs.superseded_by == null
    ? named.filter((r) => r.superseded_by != null && Number(r.superseded_by) === Number(observationId)).map((r) => Number(r.id)) : [];

  // The observation row itself, LAST, with its removals row.
  await deleteRecorded(tx, `DELETE FROM observations WHERE id = $1`, [observationId],
    { table: "observations", rowId: observationId, actor });

  return { found: true, content: String(obs.content), entityId: obs.entity_id as number, ...(leftRetired.length ? { leftRetired } : {}) };
}

/**
 * Before an observation is deleted: the ones that name it name what stood beyond it. What it had replaced now points at what
 * replaced it, and back, so deleting the middle of three leaves the newest standing over the oldest. With nothing newer, what it
 * had replaced stays retired (valid_until), named by no one: a delete never makes an older memory current again
 * (memory/supersede.ts: that is only ever the mind's own choice). A memory resolved by it keeps its resolution and loses the pointer.
 */
async function closeReplacedChain(tx: Tx, id: number, older: unknown, newer: unknown): Promise<void> {
  await tx.exec(`
    UPDATE observations SET
      supersedes = CASE WHEN supersedes = $1::int THEN NULLIF($2::int, id) ELSE supersedes END,
      superseded_by = CASE WHEN superseded_by = $1::int THEN NULLIF($3::int, id) ELSE superseded_by END,
      valid_until = CASE WHEN superseded_by = $1::int THEN COALESCE(valid_until, NOW()) ELSE valid_until END,
      linked_observation_id = NULLIF(linked_observation_id, $1::int)
    WHERE id <> $1::int AND $1::int IN (supersedes, superseded_by, linked_observation_id)
  `, [id, older ?? null, newer ?? null]);
}

/**
 * The same, before a whole entity's observations go: only one that was moved to another entity (memory/observation-move.ts) can
 * still name one of them. It loses the pointer, and stays retired if it was.
 */
async function dropPointersFromOutside(tx: Tx, entityId: number, observationIds: number[]): Promise<void> {
  if (!observationIds.length) return;
  await tx.exec(`
    UPDATE observations SET
      supersedes = CASE WHEN supersedes = ANY($2::int[]) THEN NULL ELSE supersedes END,
      superseded_by = CASE WHEN superseded_by = ANY($2::int[]) THEN NULL ELSE superseded_by END,
      valid_until = CASE WHEN superseded_by = ANY($2::int[]) THEN COALESCE(valid_until, NOW()) ELSE valid_until END,
      linked_observation_id = CASE WHEN linked_observation_id = ANY($2::int[]) THEN NULL ELSE linked_observation_id END
    WHERE entity_id <> $1
      AND (supersedes = ANY($2::int[]) OR superseded_by = ANY($2::int[]) OR linked_observation_id = ANY($2::int[]))
  `, [entityId, observationIds]);
}

/**
 * Before a gist, or an entity, is deleted: its consolidation group rows go
 * (review of F3, finding 2). Both of consolidation_groups' foreign keys,
 * consolidated_observation_id and entity_id (0002), have no ON DELETE, so
 * until now a gist could not be deleted at all, not even one the mind kept
 * in its own words in ritual_tend. The group row holds the gist's words as
 * its summary, which bond_enter shows, so it goes rather than being left
 * pointing at nothing; each is recorded in the removals ledger, by the same
 * actor as the delete. The offer a kept gist came from (accepted_as) keeps
 * its members, so the daemon does not offer the same gathering again, but
 * its words become FRAGMENT_REMOVED, as a dream fragment does.
 *
 * `gistIds` are the observations being deleted; `entityId`, when an entity
 * is, also takes every group on it.
 */
async function dropGistGroups(tx: Tx, gistIds: number[], entityId: number | null, actor: string): Promise<void> {
  if (!gistIds.length && entityId === null) return;
  const groups = ((await tx.many(`
    SELECT id FROM consolidation_groups
    WHERE consolidated_observation_id = ANY($1::int[]) OR entity_id = $2
    ORDER BY id
  `, [gistIds, entityId]))).map((r) => Number((r as { id: unknown }).id));
  for (const group of groups) {
    await deleteRecorded(tx, `DELETE FROM consolidation_groups WHERE id = $1`, [group],
      { table: "consolidation_groups", rowId: group, actor });
  }
  if (gistIds.length) {
    await exec(tx, `
      UPDATE daemon_proposals SET detail = jsonb_set(detail, '{gist}', to_jsonb($1::text))
      WHERE proposal_type = 'consolidation' AND jsonb_typeof(detail) = 'object'
        AND detail ->> 'accepted_as' = ANY($2::text[])
    `, FRAGMENT_REMOVED, gistIds.map(String));
  }
}

/**
 * Before memories are deleted: every gist offered that gathered one of them
 * keeps its ids and loses its words (round 5; Simon, 5 Oct: "Blank the gist
 * text on reject, and when a cited memory is deleted; keep the ids only").
 * The daemon's reading of what the mind chose to delete is not kept, in
 * whatever state the offer is (waiting, rejected, accepted or expired); its
 * members stay, so the same gathering is not offered again, and a waiting
 * one can still only be rejected (memory/consolidations.ts). The words
 * become FRAGMENT_REMOVED, as a deleted kept gist's offer's do above. A gist
 * kept from it is a memory of its own, and stays as it is.
 */
async function blankGistOffers(tx: Tx, observationIds: number[]): Promise<void> {
  if (!observationIds.length) return;
  await exec(tx, `
    UPDATE daemon_proposals SET detail = jsonb_set(detail, '{gist}', to_jsonb($1::text))
    WHERE proposal_type = 'consolidation' AND jsonb_typeof(detail) = 'object'
      AND jsonb_typeof(detail -> 'members') = 'array'
      AND (detail ->> 'gist') IS DISTINCT FROM $2
      AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(detail -> 'members') AS gathered(id)
                  WHERE gathered.id = ANY($3::text[]))
  `, FRAGMENT_REMOVED, FRAGMENT_REMOVED, observationIds.map(String));
}

/**
 * Before observations are deleted, in the delete's transaction: nothing may keep naming them. A lesson's evidence is a list of
 * {t, id}; the ones that are these observations leave it, and a prediction whose evidence is one of them has its evidence cleared.
 * Each change is recorded in the removals ledger (`lessons_evidence`, `predictions_evidence`: the lesson or prediction, how many
 * citations went, who deleted), which the delta of "Since you last landed" does not count (memory/removals.ts WENT_WITH).
 *
 * One door for every observation delete: deleteObservationIn and deleteEntity call it, and they are the only deletes of observations
 * there are (mind_delete and the HTTP doors go through them). A derived lesson (written by a pass) must keep one citation (0001's
 * lessons_cited_check), so one whose every citation is going is left as it is, and said in the log; the mind's own lessons are
 * emptied freely, since they stand on its words.
 */
export async function scrubObservationCitations(tx: Tx, observationIds: number[], actor: string): Promise<{ lessons: number; predictions: number }> {
  const out = { lessons: 0, predictions: 0 };
  if (!observationIds.length) return out;
  const keys = [...new Set(observationIds.map(String))];
  const cited = await tx.many<{ id: number | string; known_as: string; evidence: unknown }>(`
    SELECT id, known_as, evidence FROM lessons
    WHERE jsonb_typeof(evidence) = 'array'
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(evidence) AS e(item) WHERE e.item ->> 't' = 'observations' AND e.item ->> 'id' = ANY($1::text[]))
    ORDER BY id
    FOR UPDATE
  `, [keys]);
  for (const lesson of cited) {
    const list = Array.isArray(lesson.evidence) ? lesson.evidence as Array<Record<string, unknown>> : JSON.parse(String(lesson.evidence)) as Array<Record<string, unknown>>;
    const kept = list.filter((item) => !(item && item.t === "observations" && keys.includes(String(item.id))));
    const went = list.length - kept.length;
    if (!went) continue;
    if (!kept.length && lesson.known_as === "derived") {
      console.error(`[surgery] lesson #${lesson.id} is derived and cites only memories being deleted: its evidence is left (lessons_cited_check)`);
      continue;
    }
    await tx.exec(`UPDATE lessons SET evidence = $1::jsonb, updated_at = NOW() WHERE id = $2`, [JSON.stringify(kept), lesson.id]);
    await recordScrubbed(tx, { table: "lessons_evidence", rowId: lesson.id, actor }, went);
    out.lessons++;
  }
  const pointed = await tx.many<{ id: number | string }>(`
    UPDATE predictions SET evidence_table = NULL, evidence_id = NULL
    WHERE evidence_table = 'observations' AND evidence_id = ANY($1::bigint[])
    RETURNING id
  `, [keys]);
  for (const p of pointed) {
    await recordScrubbed(tx, { table: "predictions_evidence", rowId: p.id, actor }, 1);
    out.predictions++;
  }
  return out;
}

/**
 * Before an entity is deleted: the memory_entities rows that name it (what memories were about it) are deleted by hand and
 * recorded, one ledger row for each row (its id as row_id). The foreign key (ON DELETE CASCADE) would take them without a word.
 * They are a link, not a memory: the ledger's delta of removed memories leaves them out (memory/removals.ts WENT_WITH). Returns how many went.
 */
async function dropAboutOfEntity(tx: Tx, entityId: number, actor: string): Promise<number> {
  const found = (await tx.many<{ id: number | string }>(`SELECT id FROM memory_entities WHERE entity_id = $1 ORDER BY id FOR UPDATE`, [entityId]))
    .map((r) => Number(r.id));
  let gone = 0;
  for (const rowId of found) {
    gone += await deleteRecorded(tx, `DELETE FROM memory_entities WHERE id = $1`, [rowId], { table: "memory_entities", rowId, actor });
  }
  return gone;
}

// ---------------------------------------------------------------------------
// deleteEntity
// ---------------------------------------------------------------------------

export interface DeleteEntityParams {
  entityId?: number;
  entityName?: string;
  /** Who deletes, for the removals ledger: self, http:<actor>. */
  actor: string;
}

export interface DeleteEntityResult {
  found: boolean;
  entityId?: number;
  entityName?: string;
  observationCount?: number;
  /** Set when nothing was deleted because the entity is the mind's self anchor (0031). */
  refused?: "self_anchor";
}

/**
 * Whether this entity is the mind's self anchor (mind_self, 0031). The
 * anchor is ON DELETE RESTRICT, and deleteEntity and mergeEntities only hit
 * that at their last statement, after the entity's rows are gone or moved,
 * so they ask first and change nothing.
 */
export async function isSelfAnchor(env: Env, entityId: number): Promise<boolean> {
  const row = await dbOf(env).one(`SELECT 1 AS anchored FROM mind_self WHERE entity_id = $1`, [entityId]);
  return Boolean(row);
}

/**
 * deleteEntity — THE one delete engine for entities (collision-audit.md D-3).
 * Lifted from tools/mind/delete.ts's entity branch (already the more-complete
 * side — it clean embeddings for the entity AND its observations), which the
 * HTTP `DELETE /api/entities/:id` path skipped entirely. Callers may resolve by
 * either id or name; relations are keyed by entity name (no FK), so the name is
 * always looked up before the relation cleanup regardless of which was given.
 *
 * Review item 14: one transaction, the observations' words out of the
 * dream latent record, and a removals row each for the observations, the
 * relations and the entity.
 */
export async function deleteEntity(env: Env, params: DeleteEntityParams): Promise<DeleteEntityResult> {
  let entityId = params.entityId;
  let entityName = params.entityName;

  if (entityName && !entityId) {
    const entity = await dbOf(env).one(`SELECT id FROM entities WHERE name = $1`, [entityName]);
    if (!entity) return { found: false };
    entityId = entity.id as number;
  } else if (entityId && !entityName) {
    const entity = await dbOf(env).one(`SELECT name FROM entities WHERE id = $1`, [entityId]);
    if (!entity) return { found: false };
    entityName = entity.name as string;
  }

  if (!entityId || !entityName) return { found: false };

  // Before any write: the self anchor refuses the final delete (RESTRICT),
  // and by then the observations would already be gone.
  if (await isSelfAnchor(env, entityId)) return { found: true, entityId, entityName, refused: "self_anchor" };

  const id = entityId;
  const name = entityName;
  const observationCount = await withTx(env, async (tx) => {
    // Lock the observation rows first, in id order, before any embeddings row is touched:
    // the late-edit re-embed (memory/observations.ts) locks an observation and then upserts
    // its embeddings row, so deleting the embeddings first would be the reverse order and a
    // deadlock. An edit holding a row finishes before this delete goes on.
    const obsRows = (await tx.many(`SELECT id, content FROM observations WHERE entity_id = $1 ORDER BY id FOR UPDATE`, [id])) as Array<{ id: unknown; content: unknown }>;
    const obsIds = obsRows.map((r) => Number(r.id));

    // Clean up all embeddings for this entity's observations + the entity itself
    // (the piece HTTP's DELETE /api/entities/:id skipped — D-3).
    await exec(tx,
      `DELETE FROM embeddings WHERE source_type = 'observation' AND source_id IN (SELECT id FROM observations WHERE entity_id = $1)`, id);
    await exec(tx, `DELETE FROM embeddings WHERE id = $1`, `entity-${id}`);
    await scrubFragments(tx, [
      ...obsIds.map((o) => ({ table: "observations" as const, id: o })),
      { table: "entities", id },
    ]);

    // Lessons that cite its observations, and predictions that point at them, stop naming them (links round 1, item 9).
    await scrubObservationCitations(tx, obsIds, params.actor);

    // Its gists' group rows, and any group on the entity (both foreign keys
    // carry no ON DELETE), before what they point at (review of F3, finding 2).
    await dropGistGroups(tx, obsIds, id, params.actor);
    // Gists offered that gathered any of its memories keep their ids, not
    // their words (round 5); those offered on this entity go below anyway.
    await blankGistOffers(tx, obsIds);

    // The landings that showed any of its memories are copies of them: they go too (memory/landing-log.ts).
    await purgeLandingsCiting(tx, obsIds.map((o) => ({ table: "observations" as const, id: o })));
    // So does every topic of the cue's index whose words its memories or its name hold (cue-index.ts); its row of the busiest things
    // goes with the thing (ON DELETE CASCADE).
    await dropTopicsTouching(tx, obsRows.map((r) => String(r.content ?? "")), [name]);

    // The links of its observations go with them, recorded (answer 11).
    await dropLinksOf(tx, "observations", obsIds, params.actor);

    // An observation moved to another entity can still name one of these; the foreign key would refuse the delete.
    await dropPointersFromOutside(tx, id, obsIds);

    // Delete observations first (FK CASCADE also carries observation_sits/
    // observation_versions/orphan_observations/co_surfacing for each of them).
    const n = await deleteRecorded(tx, `DELETE FROM observations WHERE entity_id = $1`, [id],
      { table: "observations", rowId: null, actor: params.actor });

    // Delete relations (keyed by name, no FK)
    await deleteRecorded(tx, `DELETE FROM relations WHERE from_entity = $1 OR to_entity = $2`, [name, name],
      { table: "relations", rowId: null, actor: params.actor });

    // daemon_proposals.from/to_entity_id carry no FK. Obs-linked proposals went
    // with the observations above (from/to_obs_id cascade); entity-only ones
    // (proximity) would otherwise point at a dead id forever (hygiene audit #9).
    await exec(tx, `DELETE FROM daemon_proposals WHERE from_entity_id = $1 OR to_entity_id = $2`, id, id);

    // The names merged into it (0050), recorded.
    await dropMergedNames(tx, id, params.actor);

    // What memories were about it (memory_entities, 0011): the foreign key would take these rows with the entity, silently. Recorded
    // first, in the same shape the memories' own deletes record theirs (links round 1, item 9).
    await dropAboutOfEntity(tx, id, params.actor);

    // Delete entity — LAST
    await deleteRecorded(tx, `DELETE FROM entities WHERE id = $1`, [id], { table: "entities", rowId: id, actor: params.actor });
    return n;
  });

  return { found: true, entityId, entityName, observationCount };
}

// ---------------------------------------------------------------------------
// daemon_proposals entity references (hygiene audit 2026-08-03, #9)
// ---------------------------------------------------------------------------

/**
 * Repoint proposals from a merged-away entity onto the survivor. There is no
 * uniqueness constraint on daemon_proposals, but proximity proposals are one
 * per entity pair by convention (the generator's NOT EXISTS), so before the
 * repoint we drop the source's proximity rows that would duplicate a pair the
 * survivor already has — the survivor's row (and any rejection on it) stands.
 * Proximity rows between the two merged entities become self-pairs and go too.
 */
export async function repointEntityProposals(db: Q, fromId: number, intoId: number): Promise<void> {
  await db.exec(`
    DELETE FROM daemon_proposals src
    WHERE src.proposal_type = 'proximity'
      AND (src.from_entity_id = $1 OR src.to_entity_id = $2)
      AND EXISTS (
        SELECT 1 FROM daemon_proposals keep
        WHERE keep.proposal_type = 'proximity'
          AND keep.id <> src.id
          AND (keep.from_entity_id = $3 OR keep.to_entity_id = $4)
          AND (CASE WHEN keep.from_entity_id = $5 THEN keep.to_entity_id ELSE keep.from_entity_id END)
            = (CASE WHEN src.from_entity_id = $6 THEN src.to_entity_id ELSE src.from_entity_id END)
      )
  `, [fromId, fromId, intoId, intoId, intoId, fromId]);
  await db.exec(`UPDATE daemon_proposals SET from_entity_id = $1 WHERE from_entity_id = $2`, [intoId, fromId]);
  await db.exec(`UPDATE daemon_proposals SET to_entity_id = $1 WHERE to_entity_id = $2`, [intoId, fromId]);
  await db.exec(`DELETE FROM daemon_proposals WHERE proposal_type = 'proximity' AND from_entity_id = $1 AND to_entity_id = $2`, [intoId, intoId]);
}

// ---------------------------------------------------------------------------
// mergeEntities
// ---------------------------------------------------------------------------

export type MergeEntitiesResult =
  | { status: "missing_ids" }
  | { status: "same_entity" }
  | { status: "from_not_found" }
  | { status: "into_not_found" }
  | { status: "self_anchor"; fromName: string }
  | { status: "merged"; fromName: string; intoName: string; observationsMoved: number; relationsBetween: number; relationsDuplicate: number };

// Links whose uniqueness includes the entity: the source's row is dropped
// where the survivor already has the same one, before the repoint. Any other
// unique clash rolls the whole merge back.
const ENTITY_LINK_DEDUPE: Record<string, string | ((tx: Tx, fromId: number, intoId: number) => Promise<void>)> = {
  // A memory linked to both keeps one row: the higher weight, the stronger role (about beats mentions), the better status (0011).
  memory_entities: mergeAboutRows,
  event_participants: `
    DELETE FROM event_participants src
    WHERE src.entity_id = $1 AND EXISTS (
      SELECT 1 FROM event_participants keep
      WHERE keep.entity_id = $2 AND keep.event_id = src.event_id AND keep.role = src.role)`,
  thread_entities: `
    DELETE FROM thread_entities src
    WHERE src.entity_id = $1 AND EXISTS (
      SELECT 1 FROM thread_entities keep
      WHERE keep.entity_id = $2 AND keep.thread_id = src.thread_id AND keep.role = src.role)`,
};

/**
 * Carry every foreign key that points at the source entity to the survivor,
 * so deleting the source cascades nothing away and nulls nothing: who was
 * at an event, a place, a teller, the target of a feeling, a thread tag,
 * an image. Found in the catalog, so a tenant has exactly the links its
 * migrations gave it. The self anchor is never carried: a merge from it is
 * refused before this runs. events.legacy_entity_id is UNIQUE, so it moves
 * only when the survivor has no backfilled event of its own.
 */
async function repointEntityLinks(tx: Tx, fromId: number, intoId: number): Promise<void> {
  const links = (await tx.many(`
    SELECT c.conrelid::regclass::text AS tbl, a.attname AS col
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    WHERE c.contype = 'f' AND c.confrelid = 'entities'::regclass AND array_length(c.conkey, 1) = 1
    ORDER BY 1, 2
  `)) as Array<{ tbl: string; col: string }>;

  for (const { tbl, col } of links) {
    if (tbl === "mind_self") continue;
    const dedupe = ENTITY_LINK_DEDUPE[tbl];
    if (dedupe && col === "entity_id") {
      if (typeof dedupe === "function") await dedupe(tx, fromId, intoId);
      else await tx.exec(dedupe, [fromId, intoId]);
    }
    const column = `"${col.replace(/"/g, '""')}"`;
    const guard = tbl === "events" && col === "legacy_entity_id"
      ? ` AND NOT EXISTS (SELECT 1 FROM events WHERE legacy_entity_id = $3)`
      : "";
    await tx.exec(`UPDATE ${tbl} SET ${column} = $1 WHERE ${column} = $2${guard}`, [intoId, fromId, ...(guard ? [intoId] : [])]);
  }
}

/** A slug, as removals.actor and entity_aliases.made_by hold one (0038, 0050). */
const ACTOR_SLUG = /^[a-z][a-z0-9_.:-]{0,79}$/;

/**
 * The name merged away, kept as an alias of the survivor (0050; tracker
 * g-merge-alias). A merge is the mind's own explicit statement that the two
 * names are one: person_entity_id resolves the alias, so a feeling written
 * later to the old spelling ("Nora Lusk" after it went into "Nora") links to
 * the survivor, and the v2 bonds stay one line. The writes by name go there
 * too, and never make the entity again (memory/aliases.ts; review R5B-1),
 * or the next feeling would link to that instead. A name kept already (merged
 * away before, under another survivor) points at this survivor now. The
 * feelings written to that name that link nowhere are linked now, by the
 * same statement; any other spelling is left as it is. `made_by` is who
 * merged, as the removals ledger names them (`self`, `http:<actor>`,
 * `host:<script>`).
 */
async function keepMergedName(tx: Tx, name: string, intoId: number, actor: string): Promise<void> {
  const madeBy = ACTOR_SLUG.test(actor) ? actor : "unknown";
  await tx.exec(`
    INSERT INTO entity_aliases (name, entity_id, made_by) VALUES ($1, $2, $3)
    ON CONFLICT (name) DO UPDATE SET entity_id = EXCLUDED.entity_id, made_by = EXCLUDED.made_by, made_at = NOW()
  `, [name, intoId, madeBy]);
  await exec(tx, `UPDATE relational_state SET entity_id = $1 WHERE entity_id IS NULL AND person = $2`, intoId, name);
}

/**
 * Before an entity is deleted: the names merged into it go with it, recorded
 * (the foreign key would take them silently; 0050).
 */
async function dropMergedNames(tx: Tx, entityId: number, actor: string): Promise<void> {
  await deleteRecorded(tx, `DELETE FROM entity_aliases WHERE entity_id = $1`, [entityId],
    { table: "entity_aliases", rowId: null, actor });
}

/**
 * mergeEntities — the one merge engine behind graph_shape's `merge` and HTTP
 * `POST /api/entities/merge`. The HTTP copy had drifted (no self-merge guard,
 * which would move nothing and then delete the entity) while sitting
 * unreachable behind the create route. Callers map the status to their own
 * message shape.
 *
 * One transaction: observations, relations, proposals and every entity link
 * move, the source's name is kept as an alias of the survivor (0050), and
 * the source goes, or nothing does. The mind's self anchor cannot be merged
 * away (it can be merged into).
 */
export async function mergeEntities(env: Env, fromId: number, intoId: number, actor: string): Promise<MergeEntitiesResult> {
  if (!fromId || !intoId) return { status: "missing_ids" };
  if (Number(fromId) === Number(intoId)) return { status: "same_entity" };

  const fromEntity = await dbOf(env).one(`SELECT id, name FROM entities WHERE id = $1`, [fromId]);
  const intoEntity = await dbOf(env).one(`SELECT id, name FROM entities WHERE id = $1`, [intoId]);
  if (!fromEntity) return { status: "from_not_found" };
  if (!intoEntity) return { status: "into_not_found" };

  const fromName = fromEntity.name as string;
  const intoName = intoEntity.name as string;
  if (await isSelfAnchor(env, fromId)) return { status: "self_anchor", fromName };

  const { moved: observationsMoved, relationsBetween, relationsDuplicate } = await withTx(env, async (tx) => {
    // Move observations from source to target
    const obsResult = await tx.exec(`UPDATE observations SET entity_id = $1 WHERE entity_id = $2`, [intoId, fromId]);

    // A relation between the two would join the survivor to itself once moved,
    // so it goes first, recorded (bug 24, Simon's 21 Oct dedupe: vault-search →
    // vault-search, mentions). A self-link either had already is left as it was:
    // a merge drops only what the merge would make.
    const relationsBetween = await deleteRecorded(tx,
      `DELETE FROM relations WHERE (from_entity = $1 AND to_entity = $2) OR (from_entity = $3 AND to_entity = $4)`,
      [fromName, intoName, intoName, fromName], { table: MERGED_RELATIONS, rowId: null, actor });

    // Relations are keyed by entity name (the 0028 trigger follows with the id)
    const movedFrom = (await tx.many(`UPDATE relations SET from_entity = $1 WHERE from_entity = $2 RETURNING id`, [intoName, fromName]));
    const movedTo = (await tx.many(`UPDATE relations SET to_entity = $1 WHERE to_entity = $2 RETURNING id`, [intoName, fromName]));
    const moved = [...movedFrom, ...movedTo].map((r) => Number((r as { id: unknown }).id));

    // Each had the same relation to a third: the survivor now has it twice.
    // The oldest of each stays; the copies go, recorded. Only where a moved row
    // made the copy: a pair the survivor already had twice is not the merge's to
    // tidy. The same relation means the same type in the same store and
    // contexts (a copy kept elsewhere is not a copy); who wrote it is not part.
    const sameRelation = (a: string, b: string) => `${a}.from_entity = ${b}.from_entity AND ${a}.to_entity = ${b}.to_entity
           AND ${a}.relation_type = ${b}.relation_type AND ${a}.store_in IS NOT DISTINCT FROM ${b}.store_in
           AND ${a}.from_context IS NOT DISTINCT FROM ${b}.from_context AND ${a}.to_context IS NOT DISTINCT FROM ${b}.to_context`;
    const relationsDuplicate = moved.length === 0 ? 0 : await deleteRecorded(tx,
      `DELETE FROM relations r WHERE (r.from_entity = $1 OR r.to_entity = $2)
         AND EXISTS (SELECT 1 FROM relations o WHERE ${sameRelation("o", "r")} AND o.id < r.id)
         AND EXISTS (SELECT 1 FROM relations m WHERE m.id = ANY($3::int[]) AND ${sameRelation("m", "r")})`,
      [intoName, intoName, moved], { table: MERGED_RELATIONS, rowId: null, actor });

    // Proposals key entities by id with no FK — carry them to the survivor.
    await repointEntityProposals(tx, fromId, intoId);

    await repointEntityLinks(tx, fromId, intoId);

    // Its name lives on as an alias of the survivor (0050, g-merge-alias).
    await keepMergedName(tx, fromName, intoId, actor);

    // Delete the source entity — LAST, recorded (review item 14): its rows
    // live on in the survivor; the entity row itself is gone.
    await deleteRecorded(tx, `DELETE FROM entities WHERE id = $1`, [fromId], { table: MERGED_ENTITIES, rowId: fromId, actor });
    return { moved: Number(obsResult || 0), relationsBetween, relationsDuplicate };
  });

  // The moved observations' vectors still embed "{fromName}: {content}"
  // under obs-{fromId}-{id}: relabel them and let the daemon backfill
  // re-embed them (which also moves them to obs-{intoId}-{id}). The source's
  // own entity vector would otherwise outlive its row.
  // Vector hygiene must not undo a merge, so failures only log.
  try {
    await markEntityObservationsForReembed(env, intoId, intoName);
    await dbOf(env).exec(`DELETE FROM embeddings WHERE id = $1`, [`entity-${fromId}`]);
  } catch (e) {
    console.log(`Merge ${fromId}→${intoId}: vector relabel failed: ${e instanceof Error ? e.message : e}`);
  }

  return { status: "merged", fromName, intoName, observationsMoved, relationsBetween, relationsDuplicate };
}
