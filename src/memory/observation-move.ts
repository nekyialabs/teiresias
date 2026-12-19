/**
 * Moving an observation to another thing (links round 1, item 7; mind_edit move_to).
 *
 * An observation is filed on one thing, and a mind finds some of its observations on the wrong one (Ghost's, often). Its words, its
 * weight and its feeling do not change; where it is filed does. What this does, and what it leaves alone:
 *
 *   history      a row in observation_versions (0012) with the words as they were and the thing it sat on (moved_from_entity_id,
 *                moved_from_name, moved_by). That table is the edit history mind_edit already keeps; no parallel log. Retention
 *                never prunes such a row.
 *   vector       an observation's vector embeds "{thing name}: {content}", so the vector is flagged `reembed` with the new name in
 *                its metadata, exactly as a rename of the thing does (shared/observation-vector.ts markEntityObservationsForReembed):
 *                search shows the new name at once and the nightly backfill makes the new vector at its per-tick cap (and moves it to
 *                its new id, obs-{thing}-{id}). The old vector stays findable until then. An observation with no vector yet has
 *                nothing to flag.
 *   unchanged    the observation's id, its memory_links (they name the observation, not the thing), its memory_entities rows
 *                (they are about it, not about where it sits), orphan_observations, observation_sits, co_surfacing.
 *   the target   an archived thing is brought back, as any write onto it does
 *                (shared/entity-revive.ts). Not afterObservationCommitted: that also fires the startle fast path for a heavy
 *                negative feeling, which a move must not do a second time.
 *   the source   may have no live observations left. Nothing is done to it,
 *                and the reply says so.
 *   consolidation  a gist (an observation a consolidation kept beside the memories it gathers) stays with them and is not moved. A
 *                member of a group may move: the group keeps its ids, and the gist stays where it was written.
 *
 * Refused, with the reason: an observation that is not there, one superseded (history: move its successor), one in the deep archive
 * (rescue it first), a gist; a target that is closed (its story is over: reopen it first), the same thing, a name that is no thing
 * (offered as about offers it: nothing is made unless `new` is given), an id that is no thing.
 */

import type { Env } from "../types";
import { stampSql, type WriteContext } from "./context";
import { upsertEntityVector } from "../shared/entity-vector";
import { withTx } from "./tx";
import { resolveAbout } from "./memory-entities";
import { ENTITY_TYPES } from "./vocabulary";
import { reviveArchivedEntity, logReviveFailure } from "../shared/entity-revive";
import {
  MOVE_NO_OBSERVATION, MOVE_SUPERSEDED, MOVE_ARCHIVED, MOVE_IS_GIST, MOVE_CLOSED, MOVE_NO_ENTITY, MOVE_OFFER,
  MOVE_SAME, MOVE_DONE, MOVE_REEMBED, MOVE_REEMBED_NONE, MOVE_SOURCE_EMPTY, MOVE_CHANGED,
} from "../voice/about";
import { dbOf } from "../db";

/** Where an observation is to go: a thing by its id, or by its name (aliases work; `new` makes it if there is none). */
export type MoveTarget =
  | { kind: "id"; id: number }
  | { kind: "name"; name: string; newType: string | null; /** a name that is only digits is an id when no thing has that name */ idFallback: number | null };

/** MCP clients sometimes send an object as a JSON string. */
function structured(v: unknown): unknown {
  if (typeof v !== "string") return v;
  const s = v.trim();
  if (!s.startsWith("{")) return v;
  try { return JSON.parse(s); } catch { return v; }
}

const idOf = (v: unknown): number | null => {
  const n = typeof v === "string" && /^#?\d{1,10}$/.test(v.trim()) ? Number(v.trim().replace(/^#/, "")) : v;
  return typeof n === "number" && Number.isSafeInteger(n) && n > 0 && n <= 2147483647 ? n : null;
};

/** move_to as a target, or null when it is none of: a name, an id (a number or #12), {name, new} or {id}. */
export function parseMoveTarget(raw: unknown): MoveTarget | null {
  const v = structured(raw);
  if (typeof v === "number") {
    const id = idOf(v);
    return id === null ? null : { kind: "id", id };
  }
  if (typeof v === "string") {
    const s = v.trim();
    if (!s) return null;
    if (/^#\d+$/.test(s)) {
      const id = idOf(s);
      return id === null ? null : { kind: "id", id };
    }
    return { kind: "name", name: s, newType: null, idFallback: /^\d+$/.test(s) ? idOf(s) : null };
  }
  if (v && typeof v === "object" && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    if (o.id !== undefined && o.id !== null && o.id !== "") {
      const id = idOf(o.id);
      return id === null ? null : { kind: "id", id };
    }
    const name = typeof o.name === "string" ? o.name.trim() : "";
    if (!name) return null;
    let newType: string | null = null;
    if (o.new !== undefined && o.new !== null && o.new !== "") {
      if (typeof o.new !== "string" || !(ENTITY_TYPES as readonly string[]).includes(o.new.trim())) return null;
      newType = o.new.trim();
    }
    return { kind: "name", name, newType, idFallback: null };
  }
  return null;
}

/** Move one observation. Returns what the mind is told; nothing is written for a refusal. */
export async function moveObservation(
  env: Env, ctx: WriteContext, observationId: number, target: MoveTarget,
  /** A test seam: run after the checks and before the observation is locked, where another writer can get in. */
  opts: { beforeLock?: () => Promise<void> } = {},
): Promise<string> {
  const db = dbOf(env);
  const obs = await db.one<{ entity_id: number; source: string | null; archived_at: Date | null; superseded_by: number | null; entity_name: string }>(`
    SELECT o.entity_id, o.source, o.archived_at, o.superseded_by, e.name AS entity_name
    FROM observations o JOIN entities e ON e.id = o.entity_id WHERE o.id = $1
  `, [observationId]);
  if (!obs) return MOVE_NO_OBSERVATION(observationId);
  if (obs.superseded_by != null) return MOVE_SUPERSEDED(observationId, obs.superseded_by);
  if (obs.archived_at != null) return MOVE_ARCHIVED(observationId);
  const gist = obs.source === "consolidated"
    || (await db.one(`SELECT 1 AS g FROM consolidation_groups WHERE consolidated_observation_id = $1`, [observationId]));
  if (gist) return MOVE_IS_GIST(observationId, obs.entity_name);

  // Which thing: by id, or by name as writes by name find one (exact, apart from case, apart from case and spaces, an alias or a merged-away name).
  let entity: { id: number; name: string } | null = null;
  let via: string | null = null;
  let made = false;
  let creating: { name: string; type: string } | null = null;
  const byId = async (id: number) => db.one<{ id: number; name: string }>(`SELECT id, name FROM entities WHERE id = $1`, [id]);
  if (target.kind === "id") {
    entity = await byId(target.id);
    if (!entity) return MOVE_NO_ENTITY(String(target.id));
  } else {
    const [found] = await resolveAbout(env, ctx, [{ name: target.name, weight: null, newType: null }], false);
    entity = found.entity;
    via = found.via;
    if (!entity && target.idFallback !== null) entity = await byId(target.idFallback);
    if (!entity) {
      // Not a thing yet: made only when the mind says what it is (about's rule); otherwise offered, and nothing is written.
      if (!target.newType) return MOVE_OFFER(target.name);
      // Made inside the move's own transaction, after the observation is locked and read again (below): a move that is refused
      // there leaves no stray thing behind.
      creating = { name: target.name, type: target.newType };
    }
  }

  if (entity) {
    if (entity.id === obs.entity_id) return MOVE_SAME(observationId, entity.name);
    const closed = await db.one<{ closed_at: Date | null; closed_reason: string | null }>(`SELECT closed_at, closed_reason FROM entities WHERE id = $1`, [entity.id]);
    if (closed?.closed_at) return MOVE_CLOSED(entity.name, closed.closed_reason);
  }

  const known = entity;
  if (opts.beforeLock) await opts.beforeLock();
  const done = await withTx<{ closed: string } | { flagged: number; target: { id: number; name: string } } | null>(env, async (tx) => {
    // Locked, and read again: another edit, a supersede or a move got there first, and then nothing is written.
    const now = await tx.one<{ entity_id: number; content: string; weight: string | null; emotion: string | null; archived_at: Date | null; superseded_by: number | null }>(`
      SELECT entity_id, content, weight, emotion, archived_at, superseded_by FROM observations WHERE id = $1 FOR UPDATE
    `, [observationId]);
    if (!now || now.entity_id !== obs.entity_id || now.archived_at != null || now.superseded_by != null) return null;
    let target2 = known;
    if (!target2 && creating) {
      // The entity row only (the people/nodes mirror is a trigger; its vector is made after the commit, or by the backfill).
      const stamp = stampSql(ctx.actor, 4);
      const row = await tx.one<{ id: number; name: string; made: boolean }>(`
        INSERT INTO entities (name, entity_type, primary_context${stamp.columns}) VALUES ($1, $2, $3${stamp.marks})
        ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name
        RETURNING id, name, (xmax = 0) AS made
      `, [creating.name, creating.type, "default", ...stamp.values]);
      target2 = { id: Number(row!.id), name: row!.name };
      made = row!.made === true;
      if (target2.id === obs.entity_id) return null;
    }
    if (!target2) return null;
    // The target's closing is read again here, under a share lock: a close that landed since the check above (or on a thing
    // the ON CONFLICT path found) still stops the move, and a close waits for this transaction.
    const closedNow = await tx.one<{ closed_at: Date | null; closed_reason: string | null }>(`SELECT closed_at, closed_reason FROM entities WHERE id = $1 FOR SHARE`, [target2.id]);
    if (closedNow?.closed_at) return { closed: MOVE_CLOSED(target2.name, closedNow.closed_reason) };
    const v = await tx.one<{ n: number | string }>(`SELECT COALESCE(MAX(version_num), 0) AS n FROM observation_versions WHERE observation_id = $1`, [observationId]);
    await tx.exec(`
      INSERT INTO observation_versions (observation_id, version_num, content, weight, emotion, moved_from_entity_id, moved_from_name, moved_by)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    `, [observationId, Number(v?.n ?? 0) + 1, now.content, now.weight, now.emotion, obs.entity_id, obs.entity_name, ctx.actor]);
    // The mind's own act is a touch (0041), as its edit of the words is.
    await tx.exec(`UPDATE observations SET entity_id = $1, updated_at = NOW(), touched_at = NOW() WHERE id = $2`, [target2.id, observationId]);
    // Its vector embeds "{thing}: {content}": relabel it now and let the backfill make the new one (shared/observation-vector.ts).
    const flagged = Number(await tx.exec(`
      UPDATE embeddings
      SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('entity', $1::text, 'reembed', true)
      WHERE source_type = 'observation' AND source_id = $2
    `, [target2.name, observationId]));
    return { flagged, target: target2 };
  });
  if (done === null) return MOVE_CHANGED(observationId);
  if ("closed" in done) return done.closed;
  const { flagged, target: target2 } = done;

  // After the commit, the move itself must not fail for these: an archived thing comes back, a new thing gets its vector (or the backfill does),
  // and the source may be left empty.
  try { await reviveArchivedEntity(env, target2.id); } catch (e) { logReviveFailure("edit {action: \"fix\"} move_to", e); }
  if (made) {
    try { await upsertEntityVector(env, { id: target2.id, name: target2.name, entity_type: creating!.type, primary_context: "default" }); } catch { /* kept home, or the embedder is away: the backfill makes it */ }
  }
  let tail = flagged > 0 ? MOVE_REEMBED : MOVE_REEMBED_NONE;
  const left = await db.one(`SELECT 1 AS live FROM observations WHERE entity_id = $1 AND archived_at IS NULL AND superseded_by IS NULL LIMIT 1`, [obs.entity_id]).catch(() => ({ live: 1 }));
  if (!left) tail += MOVE_SOURCE_EMPTY(obs.entity_name);
  return MOVE_DONE(observationId, obs.entity_name, target2.name, via, made, tail);
}
