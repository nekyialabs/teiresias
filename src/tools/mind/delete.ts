/**
 * handleMindDelete — delete observation, entity, journal, relation,
 * thread, or tension. Cleans up embeddings where applicable.
 *
 * Review item 14 (Mary approved, 2 Oct): hard delete stays, and it is
 * recorded and tight.
 *   - Every branch leaves a content-free removals row (0038), in the same
 *     transaction or statement as the delete; actor 'self'.
 *   - text_match deletes only when it matches exactly one observation: the
 *     one observation it is part of, or, when it is part of several, the one
 *     observation whose whole text it is. The text is matched literally (%
 *     and _ are not wildcards). Otherwise the candidates are listed (id and
 *     the first 60 characters) and nothing is deleted.
 *   - entity_name with more than ENTITY_PREVIEW_OVER observations shows what
 *     would go and deletes nothing, unless confirm: true (or "true", from a
 *     client that sends its booleans as strings).
 *   - An observation or journal deleted leaves the dream latent record:
 *     its fragment's content becomes '[removed]'.
 *   - A memory deleted takes its links (memory_links, from it or to it):
 *     an observation, an entity's observations, a journal, a thread, a
 *     tension. Recorded in the same transaction (Simon, 5 Oct, answer 11).
 *   - An observation deleted leaves the chain of what replaced what whole (shared/surgery.ts closeReplacedChain). When it was the
 *     newest, what it had replaced stays out of search, and the reply says so.
 *   - entity_name merged away (0050) and no live entity's deletes nothing:
 *     a delete acts only on the entity it names, never the one the name
 *     went into, and the not-found says where it went (memory/aliases.ts).
 *   - An observation, an entity or a journal deleted takes every topic of
 *     the cue's index whose label or trip words it holds, in the same
 *     transaction (shared/cue-index.ts dropTopicsTouching).
 */

import type { Env, MCPToolDefinition } from "../../types";
import { deleteObservation, deleteEntity } from "../../shared/surgery";
import { threadVectorId } from "../../shared/carried-vectors";
import { deleteRecorded, scrubFragments } from "../../memory/removals";
import { dropLinksOf } from "../../memory/links";
import { purgeLandingsCiting } from "../../memory/landing-log";
import { dropTopicsTouching } from "../../shared/cue-index";
import { withTx } from "../../memory/tx";
import { mergedInto } from "../../memory/aliases";
import { SELF_ANCHOR_REFUSAL } from "../../voice/common";
import {
  MERGED_NAME_REFUSED, DELETE_OBS_NOT_FOUND, DELETE_OBS_DONE, DELETE_NO_MATCH, DELETE_MORE, DELETE_AMBIGUOUS,
  DELETE_OBS_DONE_TEXT, DELETE_OBS_LEFT_RETIRED, DELETE_ENTITY_NOT_FOUND, DELETE_ENTITY_DONE, DELETE_JOURNAL_NOT_FOUND, DELETE_JOURNAL_DONE,
  DELETE_RELATION_NOT_FOUND, DELETE_RELATION_DONE,
  DELETE_THREAD_NOT_FOUND, DELETE_THREAD_DONE,
  DELETE_TENSION_NOT_FOUND, DELETE_TENSION_DONE, DELETE_NEEDS_TARGET, DELETE_ENTITY_CONFIRM, MIND_DELETE_DESCRIPTION,
  MIND_DELETE_PARAMS,
} from "../../voice/memory";
import { dbOf } from "../../db";
import { vectorDelete } from "../../vectors";

/** The mind deletes through its own verb. */
const ACTOR = "self";

/** An entity holding more observations than this is previewed before it is deleted. */
const ENTITY_PREVIEW_OVER = 5;

/** How many text_match candidates are listed. */
const CANDIDATES_SHOWN = 10;

/** text_match taken literally: LIKE wildcards and the escape character escaped. */
export function likeLiteral(text: string): string {
  return text.replace(/[\\%_]/g, (c) => `\\${c}`);
}

const first60 = (s: unknown): string => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, 60);

export async function handleMindDelete(env: Env, params: Record<string, unknown>): Promise<string> {
  const observationId = params.observation_id as number;
  const entityName = params.entity_name as string;
  const textMatch = params.text_match as string;

  if (observationId) {
    // Shared engine (collision-audit.md D-3): observation_sits + embeddings +
    // observation_versions + orphan_observations cleaned, one complete
    // implementation for both this MCP path and HTTP's.
    const result = await deleteObservation(env, observationId, ACTOR);
    if (!result.found) return DELETE_OBS_NOT_FOUND(observationId);
    return DELETE_OBS_DONE(observationId, String(result.content).slice(0, 50)) + DELETE_OBS_LEFT_RETIRED(result.leftRetired ?? []);
  }

  if (textMatch) {
    const found = await dbOf(env).many(`SELECT id, content, COUNT(*) OVER () AS total FROM observations WHERE content LIKE $1 ORDER BY added_at DESC, id DESC LIMIT ${CANDIDATES_SHOWN}`, [`%${likeLiteral(textMatch)}%`]);
    const candidates = found as Array<{ id: number; content: string; total: unknown }>;

    if (!candidates.length) return DELETE_NO_MATCH(textMatch);
    let pick = candidates.length === 1 ? Number(candidates[0].id) : null;
    if (pick === null) {
      // Part of several, but the whole text of exactly one: that one is meant.
      const exact = await dbOf(env).many(`SELECT id FROM observations WHERE content = $1 LIMIT 2`, [textMatch]);
      const rows = exact as Array<{ id: number }>;
      if (rows.length === 1) pick = Number(rows[0].id);
    }
    if (pick === null) {
      const total = Number(candidates[0].total);
      const list = candidates.map((c) => `- #${c.id}: "${first60(c.content)}"`).join("\n");
      const more = total > candidates.length ? DELETE_MORE(total - candidates.length) : "";
      return DELETE_AMBIGUOUS(textMatch, total, list, more);
    }

    const id = pick;
    const result = await deleteObservation(env, id, ACTOR);
    if (!result.found) return DELETE_NO_MATCH(textMatch);
    return DELETE_OBS_DONE_TEXT(id, String(result.content ?? textMatch).slice(0, 50)) + DELETE_OBS_LEFT_RETIRED(result.leftRetired ?? []);
  }

  if (entityName) {
    if (params.confirm !== true && params.confirm !== "true") {
      const preview = await previewEntity(env, entityName);
      if (preview) return preview;
    }
    // Shared engine (collision-audit.md D-3): embeddings cleanup for the entity
    // + its observations, one complete implementation for both this MCP path
    // and HTTP's.
    const result = await deleteEntity(env, { entityName, actor: ACTOR });
    if (!result.found) {
      const went = await mergedInto(env, entityName);
      return DELETE_ENTITY_NOT_FOUND(entityName, went ? MERGED_NAME_REFUSED(went) : "");
    }
    if (result.refused === "self_anchor") return `Entity '${entityName}' ${SELF_ANCHOR_REFUSAL}`;
    return DELETE_ENTITY_DONE(entityName, result.observationCount || 0);
  }

  // Delete journal
  const journalId = params.journal_id as number;
  if (journalId) {
    const content = await withTx(env, async (tx) => {
      const journal = await tx.one(`SELECT content FROM journals WHERE id = $1 FOR UPDATE`, [journalId]);
      if (!journal) return null;
      try {
        await tx.savepoint(() => tx.exec(`DELETE FROM embeddings WHERE (source_type = 'journal' AND source_id = $1) OR id = $2`, [journalId, `journal-${journalId}`]));
      } catch { /* embedding may not exist */ }
      await scrubFragments(tx, [{ table: "journals", id: journalId }]);
      await dropLinksOf(tx, "journals", [journalId], ACTOR);
      await purgeLandingsCiting(tx, [{ table: "journals", id: journalId }]);
      await dropTopicsTouching(tx, [String(journal.content ?? "")]);
      await deleteRecorded(tx, `DELETE FROM journals WHERE id = $1`, [journalId], { table: "journals", rowId: journalId, actor: ACTOR });
      return String(journal.content);
    });
    if (content === null) return DELETE_JOURNAL_NOT_FOUND(journalId);
    return DELETE_JOURNAL_DONE(journalId, content.slice(0, 50));
  }

  // Delete relation
  const relationId = params.relation_id as number;
  if (relationId) {
    const rel = await dbOf(env).one(`SELECT from_entity, to_entity, relation_type FROM relations WHERE id = $1`, [relationId]);
    if (!rel) return DELETE_RELATION_NOT_FOUND(relationId);
    await deleteRecorded(dbOf(env), `DELETE FROM relations WHERE id = $1`, [relationId], { table: "relations", rowId: relationId, actor: ACTOR });
    return DELETE_RELATION_DONE(relationId, rel.from_entity, rel.to_entity, rel.relation_type);
  }

  // Delete thread
  const threadId = params.thread_id as string;
  if (threadId) {
    const thread = await dbOf(env).one(`SELECT content FROM threads WHERE id = $1`, [threadId]);
    if (!thread) return DELETE_THREAD_NOT_FOUND(threadId);
    await withTx(env, async (tx) => {
      await dropLinksOf(tx, "threads", [threadId], ACTOR);
      await purgeLandingsCiting(tx, [{ table: "threads", id: threadId }]);
      await deleteRecorded(tx, `DELETE FROM threads WHERE id = $1`, [threadId], { table: "threads", rowId: threadId, actor: ACTOR });
    });
    // Swallowed: the backfill's sweep withdraws it next tick anyway.
    try { await vectorDelete(dbOf(env), [threadVectorId(threadId)]); } catch {}
    return DELETE_THREAD_DONE(threadId, String(thread.content).slice(0, 50));
  }

  // Delete tension
  const tensionId = params.tension_id as string;
  if (tensionId) {
    const tension = await dbOf(env).one(`SELECT pole_a, pole_b FROM tensions WHERE id = $1`, [tensionId]);
    if (!tension) return DELETE_TENSION_NOT_FOUND(tensionId);
    await withTx(env, async (tx) => {
      await dropLinksOf(tx, "tensions", [tensionId], ACTOR);
      await deleteRecorded(tx, `DELETE FROM tensions WHERE id = $1`, [tensionId], { table: "tensions", rowId: tensionId, actor: ACTOR });
    });
    return DELETE_TENSION_DONE(tensionId, tension.pole_a, tension.pole_b);
  }

  return DELETE_NEEDS_TARGET;
}

/**
 * What deleting this entity would take, when it holds more than
 * ENTITY_PREVIEW_OVER observations; null when it holds that many or fewer
 * (or is not there: the delete then says so).
 */
async function previewEntity(env: Env, name: string): Promise<string | null> {
  const entity = await dbOf(env).one(`
    SELECT e.id,
           (SELECT COUNT(*) FROM observations o WHERE o.entity_id = e.id) AS observations,
           (SELECT COUNT(*) FROM relations r WHERE r.from_entity = e.name OR r.to_entity = e.name) AS relations
    FROM entities e WHERE e.name = $1
  `, [name]);
  if (!entity) return null;
  const n = Number(entity.observations);
  if (n <= ENTITY_PREVIEW_OVER) return null;
  const newest = await dbOf(env).many(`SELECT id, content FROM observations WHERE entity_id = $1 ORDER BY added_at DESC, id DESC LIMIT ${ENTITY_PREVIEW_OVER}`, [entity.id]);
  const list = (newest as Array<{ id: number; content: string }>)
    .map((o) => `- #${o.id}: "${first60(o.content)}"`).join("\n");
  const rels = Number(entity.relations);
  return DELETE_ENTITY_CONFIRM(name, n, rels, list, n - ENTITY_PREVIEW_OVER);
}

export const MIND_DELETE_TOOL: MCPToolDefinition = {
  name: "mind_delete",
  description: MIND_DELETE_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      observation_id: { type: "number", description: MIND_DELETE_PARAMS.observation_id },
      entity_name: { type: "string", description: MIND_DELETE_PARAMS.entity_name },
      confirm: { type: "boolean", description: MIND_DELETE_PARAMS.confirm },
      text_match: { type: "string", description: MIND_DELETE_PARAMS.text_match },
      journal_id: { type: "number", description: MIND_DELETE_PARAMS.journal_id },
      relation_id: { type: "number", description: MIND_DELETE_PARAMS.relation_id },
      thread_id: { type: "string", description: MIND_DELETE_PARAMS.thread_id },
      tension_id: { type: "string", description: MIND_DELETE_PARAMS.tension_id }
    },
    required: []
  }
};
