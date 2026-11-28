/**
 * handleMindEntity — entity admin actions: set_salience, edit, merge, archive_old.
 * Re-vectorizes after edits.
 *
 * The engine under the `graph_shape` verb (Gate A, Mind
 * Reshape 2). C-2 (collision-audit.md): `archive_old` sets entities.salience
 * = 'archive' — an entity-level salience TIER, NOT the same mechanism as
 * observations.archived_at (the observation-level timestamp Surgery's
 * mind_archive owns). Same word, two unrelated columns/tables.
 *
 * Forgetting F (0042): `close` and `reopen`. A closed entity is a story that
 * is over: its memories stay where they are and are still found by search,
 * recall and bond_enter, but none of them rises from the deep, joins the
 * orphan queue, or is put forward in ritual_tend. Listed only to a mind with
 * its own forgetting row (mcp/surface.ts, forgettingTools), answered for any
 * mind that calls them. Its memories are held from the deep as a
 * foundational entity's are (daemon/archive.ts; Simon, 5 Oct: "Closing is
 * 'don't bring it to me', not 'let it fade'. Letting it fade is let_go's
 * job."), until it is reopened.
 *
 * entity_name merged away (0050) and no live entity's: set_salience, edit
 * without a new_name, close and reopen act on the entity it went into and
 * say so; a rename is refused with where the name went, as mind_delete's
 * delete is (memory/aliases.ts; Ghost, 5 Oct). merge takes ids only.
 *
 * alias_add / alias_remove: another name for an entity by hand, kept in the
 * same entity_aliases rows a merge keeps (memory/aliases.ts addAlias), so it
 * is read and written by exactly as a merged-away name is.
 *
 * about_add / about_remove / about_decline (memory_entities, 0011; links switch): what a memory of any kind is about, for the
 * kinds mind_edit does not edit (lessons, predictions, wants, events ...); t and id name the memory, names the things.
 */

import type { Env, MCPToolDefinition } from "../../types";
import { upsertEntityVector } from "../../shared/entity-vector";
import { markEntityObservationsForReembed } from "../../shared/observation-vector";
import { bestEffort } from "../../shared/carried-vectors";
import { mergeEntities } from "../../shared/surgery";
import { hasForgettingKey, readMindFlag } from "../../shared/mind-settings";
import { aboutEdit, aboutTableOf, memoryLabel, memoryOf } from "../../memory/memory-entities";
import { ABOUT_TABLES } from "../../shared/constants";
import { ABOUT_BAD_ID, ABOUT_BAD_ROLE, ABOUT_BAD_TABLE, ABOUT_NO_MEMORY } from "../../voice/about";
import { addAlias, aliasOwner, mergedInto, removeAlias, viaAlias, MergedName } from "../../memory/aliases";
import { readRelation, setRelationDate } from "../../memory/relations";
import { HAPPENED_PRECISIONS, readHappened } from "../../memory/when";
import { whenOf } from "../../memory/marks";
import { CLOSE_REASON_MAX } from "../../shared/constants";
import { MERGED_NAME_READ, MERGED_NAME_REFUSED } from "../../voice/memory";
import { CLOSE_NEEDS_REASON, CLOSED, NOT_CLOSED, REOPENED, UNKNOWN_ENTITY_ACTION_FORGETTING } from "../../voice/archive";
import {
  ENTITY_NOT_FOUND_MERGED, ENTITY_NOT_FOUND, ENTITY_BAD_SALIENCE, ENTITY_SALIENCE_SET, ENTITY_NO_CHANGES,
  ENTITY_UPDATED, ENTITY_RENAME_TAKEN, ENTITY_ARCHIVE_BAD_DAYS, ENTITY_SELF_NO_ARCHIVE, ENTITY_MERGE_NEEDS_IDS, ENTITY_MERGE_SAME, ENTITY_MERGE_SOURCE_MISSING, ENTITY_MERGE_TARGET_MISSING,
  ENTITY_SELF_ANCHOR, ENTITY_MERGED, ENTITY_OF_TYPE, ENTITY_ARCHIVED_OLD, ENTITY_UNKNOWN_ACTION,
  MERGE_RELATIONS_DROPPED, GRAPH_SHAPE_DESCRIPTION, GRAPH_SHAPE_PARAMS,
  ALIAS_ADD_NEEDS, ALIAS_REMOVE_NEEDS, ALIAS_ADDED, ALIAS_ALREADY, ALIAS_IS_A_NAME, ALIAS_TAKEN, ALIAS_REMOVED, ALIAS_NOT_KEPT,
  RELATION_DATE_NEEDS, RELATION_NOT_FOUND, RELATION_NOT_OF, RELATION_DATED,
} from "../../voice/graph";
import { dbOf, param } from "../../db";

/** What set_salience takes: the handler's list and the schema's enum are this one array. */
const SALIENCES = ["foundational", "active", "background", "archive"];

export async function handleMindEntity(env: Env, params: Record<string, unknown>): Promise<string> {
  const action = params.action as string;
  const entityId = params.entity_id as number;
  const entityName = params.entity_name as string;

  // A name merged away (0050) that no live entity has: the entity it went
  // into (`merged`), whose name the reply says beside it; or, for a rename,
  // which acts only on the entity it names, never followed (`went`), and
  // the not-found says where it went (memory/aliases.ts; Ghost, 5 Oct).
  let merged: MergedName | null = null;
  let went: MergedName | null = null;
  const named = (name: string) => (merged ? `${name}${MERGED_NAME_READ(merged)}` : name);
  const notFound = () => (went ? ENTITY_NOT_FOUND_MERGED(MERGED_NAME_REFUSED(went)) : ENTITY_NOT_FOUND);

  // Helper to find entity (globally unique by name now)
  async function findEntity(follow = true): Promise<{ id: number; name: string; entity_type: string; primary_context: string; salience: string } | null> {
    if (entityId) {
      return await dbOf(env).one(`SELECT id, name, entity_type, primary_context, salience FROM entities WHERE id = $1`, [entityId]) as any;
    } else if (entityName) {
      const byName = async (n: string) => await dbOf(env).one(`SELECT id, name, entity_type, primary_context, salience FROM entities WHERE name = $1`, [n]) as any;
      const found = await byName(entityName);
      if (found) return found;
      if (!follow) {
        went = await mergedInto(env, entityName);
        return null;
      }
      const via = await viaAlias(env, entityName, byName);
      if (via?.found) merged = via.merged;
      return via?.found ?? null;
    }
    return null;
  }

  // about_add / about_remove / about_decline (memory_entities, 0011): what any kind of memory is about, for a mind with links on.
  // Not an entity act: t and id name the memory, names the things.
  if ((action === "about_add" || action === "about_remove" || action === "about_decline") && (await readMindFlag(env, "links"))) {
    const kind = aboutTableOf(params.t);
    if (!kind) return ABOUT_BAD_TABLE(ABOUT_TABLES);
    const mem = memoryOf(kind, params.id);
    // A number past what the table can hold is a memory that is not there; anything else is not an id.
    if (!mem) return /^#?\d+$/.test(String(params.id ?? "").trim()) ? ABOUT_NO_MEMORY(memoryLabel({ table: kind, id: String(params.id).trim().replace(/^#/, "") })) : ABOUT_BAD_ID(kind);
    const role = params.role === undefined || params.role === null || params.role === "" ? "about" : params.role;
    if (role !== "about" && role !== "mentions") return ABOUT_BAD_ROLE;
    return aboutEdit(env, action === "about_add" ? "add" : action === "about_remove" ? "remove" : "decline", mem, params.names, "names", role);
  }

  switch (action) {
    case "set_salience": {
      const salience = params.salience as string;
      if (!salience || !SALIENCES.includes(salience)) {
        return ENTITY_BAD_SALIENCE;
      }

      const entity = await findEntity();
      if (!entity) return ENTITY_NOT_FOUND;
      // The anchored self is never archived, by hand either (archive_old leaves it too).
      if (salience === "archive" && await dbOf(env).one(`SELECT 1 AS self FROM mind_self WHERE entity_id = $1`, [entity.id])) {
        return ENTITY_SELF_NO_ARCHIVE(entity.name);
      }

      // A hand choice of salience owns the row from now on: clear the old
      // husk pass's archived_by marker (in the baseline schema). A later write still brings an
      // archived thing back (shared/entity-revive.ts).
      await dbOf(env).exec(`UPDATE entities SET salience = $1, archived_by = NULL, updated_at = NOW() WHERE id = $2`, [salience, entity.id]);

      return ENTITY_SALIENCE_SET(named(entity.name), salience, entity.salience || 'active');
    }

    case "edit": {
      const newName = params.new_name as string;
      // A rename by a name merged away is refused: it would rename the entity it went into.
      const entity = await findEntity(!newName);
      if (!entity) return notFound();

      const newType = params.new_type as string;
      const newContext = params.new_context as string;

      const updates: string[] = [];
      const values: unknown[] = [];
      const changes: string[] = [];

      if (newName && newName !== entity.name) {
        // A name another entity has is refused before anything is written (names are unique).
        const taken = await dbOf(env).one<{ id: number }>(`SELECT id FROM entities WHERE name = $1 AND id <> $2`, [newName, entity.id]);
        if (taken) return ENTITY_RENAME_TAKEN(newName, Number(taken.id));
        updates.push(`name = ${param(values, newName)}`);
        changes.push(`name: ${entity.name} → ${newName}`);
        // Relations (and relational_state) follow the name by the entities_propagate_rename trigger, in the same statement.
      }
      if (newType && newType !== entity.entity_type) {
        updates.push(`entity_type = ${param(values, newType)}`);
        changes.push(`type: ${entity.entity_type} → ${newType}`);
      }
      if (newContext && newContext !== entity.primary_context) {
        updates.push(`primary_context = ${param(values, newContext)}`);
        changes.push(`primary_context: ${entity.primary_context} → ${newContext}`);
      }

      if (updates.length === 0) {
        return ENTITY_NO_CHANGES;
      }

      updates.push("updated_at = NOW()");

      // One statement: the row and the trigger's relation renames land together or not at all.
      // Another rename onto the same name racing this one meets the unique key (23505) and is refused alike.
      try {
        await dbOf(env).exec(`UPDATE entities SET ${updates.join(", ")} WHERE id = ${param(values, entity.id)}`, values);
      } catch (e) {
        if (newName && (e as { code?: string })?.code === "23505") {
          const other = await dbOf(env).one<{ id: number }>(`SELECT id FROM entities WHERE name = $1`, [newName]);
          return ENTITY_RENAME_TAKEN(newName, Number(other?.id ?? 0));
        }
        throw e;
      }

      // Re-vectorize the entity with updated info
      const finalName = newName || entity.name;
      try {
        await upsertEntityVector(env, {
          id: entity.id,
          name: finalName,
          entity_type: newType || entity.entity_type,
          primary_context: newContext || entity.primary_context,
        });
      } catch (e) {
        console.log(`Failed to re-vectorize entity ${entity.id}: ${e}`);
      }

      // Its observations' vectors embed "{old name}: {content}": relabel them
      // now and let the daemon backfill re-embed them at its per-tick cap.
      if (finalName !== entity.name) {
        await bestEffort(`Observation re-embed for renamed entity ${entity.id}`,
          () => markEntityObservationsForReembed(env, entity.id, finalName));
      }

      return ENTITY_UPDATED(named(String(entity.id)), changes.join("\n"));
    }

    case "merge": {
      const mergeFromId = params.merge_from_id as number;
      const mergeIntoId = params.merge_into_id as number;

      // Shared engine (also behind HTTP POST /api/entities/merge).
      const r = await mergeEntities(env, mergeFromId, mergeIntoId, "self");
      switch (r.status) {
        case "missing_ids": return ENTITY_MERGE_NEEDS_IDS;
        case "same_entity": return ENTITY_MERGE_SAME;
        case "from_not_found": return ENTITY_MERGE_SOURCE_MISSING(mergeFromId);
        case "into_not_found": return ENTITY_MERGE_TARGET_MISSING(mergeIntoId);
        case "self_anchor": return ENTITY_SELF_ANCHOR(r.fromName, mergeFromId);
      }
      return ENTITY_MERGED(r.fromName, mergeFromId, r.intoName, mergeIntoId, r.observationsMoved, MERGE_RELATIONS_DROPPED(r.intoName, r.relationsBetween, r.relationsDuplicate));
    }

    case "alias_add": {
      const alias = typeof params.alias === "string" ? params.alias.trim() : "";
      if (!alias || (!entityId && !entityName)) return ALIAS_ADD_NEEDS;
      const entity = await findEntity();
      if (!entity) return ENTITY_NOT_FOUND;
      const r = await addAlias(env, entity, alias, "self");
      switch (r.status) {
        case "is_name": return ALIAS_IS_A_NAME(alias, r.owner);
        case "taken": return ALIAS_TAKEN(alias, r.owner);
        case "same": return ALIAS_ALREADY(alias, entity.name);
      }
      return ALIAS_ADDED(alias, entity.name);
    }

    case "alias_remove": {
      const alias = typeof params.alias === "string" ? params.alias.trim() : "";
      if (!alias) return ALIAS_REMOVE_NEEDS;
      // With an entity named, the alias must be its own; without, whichever entity has it.
      const entity = entityId || entityName ? await findEntity() : null;
      if (entityId || entityName) {
        if (!entity) return ENTITY_NOT_FOUND;
      }
      const owner = await aliasOwner(env, alias);
      if (!owner || (entity && owner.id !== entity.id)) return ALIAS_NOT_KEPT(alias, entity?.name ?? null);
      await removeAlias(env, alias, "self");
      return ALIAS_REMOVED(alias, owner.name);
    }

    case "relation_date": {
      const relationId = Number(params.relation_id);
      if (!Number.isInteger(relationId) || relationId < 1) return RELATION_DATE_NEEDS;
      const rel = await readRelation(env, relationId);
      if (!rel) return RELATION_NOT_FOUND(relationId);
      // With an entity named, the relation must be one of its own.
      if (entityId || entityName) {
        const entity = await findEntity();
        if (!entity) return ENTITY_NOT_FOUND;
        const its = rel.from_entity_id === entity.id || rel.to_entity_id === entity.id
          || rel.from_entity === entity.name || rel.to_entity === entity.name;
        if (!its) return RELATION_NOT_OF(relationId, entity.name);
      }
      // A field not given stays; null (or "") clears it; clearing happened_at clears the whole date.
      const given = (k: string) => params[k] !== undefined;
      const cleared = (k: string) => params[k] === null || params[k] === "";
      if (!given("happened_at") && !given("happened_until") && !given("happened_precision")) return ENTITY_NO_CHANGES;
      const iso = (d: Date | null) => (d ? d.toISOString() : null);
      const clearAll = given("happened_at") && cleared("happened_at");
      const atNew = given("happened_at") && !cleared("happened_at");
      const at = clearAll ? null : atNew ? params.happened_at : iso(rel.happened_at);
      const until = clearAll ? null : given("happened_until") ? (cleared("happened_until") ? null : params.happened_until) : iso(rel.happened_until);
      // A new start with no precision named is read at its own; otherwise the stored one stays unless named.
      const precision = clearAll ? null : given("happened_precision") ? (cleared("happened_precision") ? null : params.happened_precision) : atNew ? null : rel.happened_precision;
      const date = await readHappened(env, { at, until, precision });
      if (typeof date === "string") return date;
      await setRelationDate(env, relationId, date);
      const edge = `${rel.from_entity} --[${rel.relation_type}]--> ${rel.to_entity}`;
      return RELATION_DATED(relationId, edge, date.at ? whenOf(date.at, date.until, date.precision, null, null) : "");
    }

    case "archive_old": {
      // Left out it is 30; given, it must be a whole number of at least 1 (0, a fraction, a negative or text would archive nearly everything).
      const olderThanDays = params.older_than_days === undefined || params.older_than_days === null ? 30 : params.older_than_days;
      if (typeof olderThanDays !== "number" || !Number.isInteger(olderThanDays) || olderThanDays < 1) return ENTITY_ARCHIVE_BAD_DAYS;
      const typeFilter = params.entity_type_filter as string;

      const cutoff = new Date(Date.now() - olderThanDays * 24 * 60 * 60 * 1000).toISOString();

      // Hand archive: archived_by NULL (baseline schema). A new memory written on the thing brings it back
      // (shared/entity-revive.ts).
      // The anchored self (mind_self) is never archived, whatever its age.
      // Old means nothing has happened on it for that long: not the row's own updated_at, which a write of a
      // memory never moves (audit 6, 27 Nov: a thing written to this morning was archived as "old"). The last
      // thing that happened is the latest of: the row changed, a memory written, touched, sat with or linked on
      // it, a relation to or from it, a memory said to be about it. No salience (NULL) counts as active.
      let where = `WHERE COALESCE(salience, 'active') NOT IN ('foundational', 'archive')
                   AND GREATEST(updated_at, created_at) < $1
                   AND NOT EXISTS (SELECT 1 FROM observations o WHERE o.entity_id = entities.id
                     AND GREATEST(o.added_at, o.touched_at, o.last_sat_at, o.linked_at) >= $1)
                   AND NOT EXISTS (SELECT 1 FROM relations r WHERE (r.from_entity_id = entities.id OR r.to_entity_id = entities.id
                     OR r.from_entity = entities.name OR r.to_entity = entities.name) AND r.created_at >= $1)
                   AND NOT EXISTS (SELECT 1 FROM memory_entities me WHERE me.entity_id = entities.id AND me.created_at >= $1)
                   AND NOT EXISTS (SELECT 1 FROM mind_self ms WHERE ms.entity_id = entities.id)`;
      const bindings: unknown[] = [cutoff];

      if (typeFilter) {
        where += ` AND entity_type = ${param(bindings, typeFilter)}`;
      }

      const archived = await dbOf(env).exec(
        `UPDATE entities SET salience = 'archive', archived_by = NULL, updated_at = NOW() ${where}`,
        bindings,
      );

      const typeDesc = typeFilter ? ENTITY_OF_TYPE(typeFilter) : "";
      return ENTITY_ARCHIVED_OLD(archived, typeDesc, olderThanDays);
    }

    case "close": {
      const reason = typeof params.reason === "string" ? params.reason.trim() : "";
      if (!reason || reason.length > CLOSE_REASON_MAX) return CLOSE_NEEDS_REASON;
      const entity = await findEntity();
      if (!entity) return ENTITY_NOT_FOUND;
      // Closing again keeps the day it was first closed and takes the new reason.
      await dbOf(env).exec(`UPDATE entities SET closed_at = COALESCE(closed_at, NOW()), closed_reason = $1 WHERE id = $2`, [reason, entity.id]);
      return CLOSED(named(entity.name), reason);
    }

    case "reopen": {
      const entity = await findEntity();
      if (!entity) return ENTITY_NOT_FOUND;
      const r = await dbOf(env).exec(`UPDATE entities SET closed_at = NULL, closed_reason = NULL WHERE id = $1 AND closed_at IS NOT NULL`, [entity.id]);
      return r > 0 ? REOPENED(named(entity.name)) : NOT_CLOSED(named(entity.name));
    }

    default:
      if (await hasForgettingKey(env)) return UNKNOWN_ENTITY_ACTION_FORGETTING(action);
      return ENTITY_UNKNOWN_ACTION(action);
  }
}

export async function handleGraphShape(env: Env, params: Record<string, unknown>): Promise<string> {
  return handleMindEntity(env, params);
}

export const GRAPH_SHAPE_TOOL: MCPToolDefinition = {
  name: "graph_shape",
  description: GRAPH_SHAPE_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["set_salience", "edit", "merge", "archive_old", "alias_add", "alias_remove", "relation_date"],
        description: GRAPH_SHAPE_PARAMS.action
      },
      entity_id: { type: "number", description: GRAPH_SHAPE_PARAMS.entity_id },
      entity_name: { type: "string", description: GRAPH_SHAPE_PARAMS.entity_name },
      context: { type: "string", description: GRAPH_SHAPE_PARAMS.context },
      salience: {
        type: "string",
        enum: SALIENCES,
        description: GRAPH_SHAPE_PARAMS.salience
      },
      new_name: { type: "string", description: GRAPH_SHAPE_PARAMS.new_name },
      new_type: { type: "string", description: GRAPH_SHAPE_PARAMS.new_type },
      new_context: { type: "string", description: GRAPH_SHAPE_PARAMS.new_context },
      merge_into_id: { type: "number", description: GRAPH_SHAPE_PARAMS.merge_into_id },
      merge_from_id: { type: "number", description: GRAPH_SHAPE_PARAMS.merge_from_id },
      older_than_days: { type: "number", description: GRAPH_SHAPE_PARAMS.older_than_days },
      entity_type_filter: { type: "string", description: GRAPH_SHAPE_PARAMS.entity_type_filter },
      alias: { type: "string", description: GRAPH_SHAPE_PARAMS.alias },
      relation_id: { type: "number", description: GRAPH_SHAPE_PARAMS.relation_id },
      happened_at: { type: "string", description: GRAPH_SHAPE_PARAMS.happened_at },
      happened_until: { type: "string", description: GRAPH_SHAPE_PARAMS.happened_until },
      happened_precision: { type: "string", enum: [...HAPPENED_PRECISIONS], description: GRAPH_SHAPE_PARAMS.happened_precision }
    },
    required: ["action"]
  }
};
