/**
 * Phase 3 step 9: anchor a mind's self (mind_self, 0031).
 *
 * The anchor is never guessed. 0009 retyped the self-knowledge and
 * self-discovery concepts to entity_type 'self', and 0005d routes every one
 * of them into people.kind 'self', so an older mind can hold several
 * (a mind with several candidates chooses one; a mind with none creates one).
 *
 *   candidates     entities with entity_type 'self', or whose people row is
 *                  kind 'self'. Listed with their observation count, so the
 *                  one choosing can see what each holds.
 *   no choice      anchors only when there is exactly one candidate.
 *                  Otherwise it stops and lists them (none: it says so).
 *   entityId       anchors the entity the mind, or the people who run the house, chose.
 *                  Any entity may be chosen; one that is not a candidate is
 *                  reported as such.
 *   createName     only when there is no candidate at all, and only when
 *                  asked: creates an entity of that name (entity_type
 *                  'self') and anchors it. Refused when candidates exist
 *                  (choose one) or the name is taken (anchor it by id).
 *   an anchor      already there: the same entity is reported and nothing is
 *                  written; a different one is refused unless replace.
 *
 * anchored_by records how: 'anchor-self:only-candidate', 'anchor-self:chosen'
 * (with ' by <who>' when given), or 'anchor-self:created'. Nothing else is
 * touched: no entity is retyped, no index is made on entity_type or
 * people.kind.
 *
 * One transaction on one pooled client. A dry run executes the same
 * statements and rolls back, so what it reports is exactly what apply would
 * do (a created entity's id is then not kept). Undo, per tenant:
 *   DELETE FROM mind_self;
 *   -- and, for an anchor made with createName, if nothing else uses it:
 *   DELETE FROM entities WHERE id = <the created id>;
 * A mind with self_changes should keep its anchor: they are its changes.
 */

import type { PoolClient } from "pg";

import { connectClient, NO_TIMEOUTS } from "../../../src/pool";
import type { Env } from "../../../src/types";

export interface SelfCandidate {
  id: number;
  name: string;
  entityType: string;
  peopleKind: string | null;
  observations: number;
}

export interface AnchorSelfOptions {
  apply: boolean;
  /** Anchor this entity (chosen by the mind, or by the people who run the house). */
  entityId?: number;
  /** No candidate at all: create a self entity with this name and anchor it. */
  createName?: string;
  pronouns?: string;
  /** Who chose, for anchored_by. */
  chosenBy?: string;
  /** Move an existing anchor to another entity. */
  replace?: boolean;
}

export type AnchorSelfStatus =
  | "anchored"      // written (or would be, on a dry run)
  | "already"       // the anchor was already this entity; nothing written
  | "stopped";      // nothing written; message says why and what to choose

export interface AnchorSelfResult {
  applied: boolean;
  status: AnchorSelfStatus;
  candidates: SelfCandidate[];
  anchor: { entityId: number; name: string; created: boolean; wasCandidate: boolean; anchoredBy: string } | null;
  previous: { entityId: number; name: string } | null;
  message: string;
}

/** Why the script cannot run with these options. */
export class AnchorSelfError extends Error {}

export async function anchorSelf(env: Env, opts: AnchorSelfOptions): Promise<AnchorSelfResult> {
  if (opts.entityId !== undefined && opts.createName !== undefined) {
    throw new AnchorSelfError("give either an entity id or a name to create, not both");
  }
  if (opts.entityId !== undefined && !(Number.isInteger(opts.entityId) && opts.entityId > 0)) {
    throw new AnchorSelfError(`'${opts.entityId}' is not an entity id`);
  }
  if (opts.createName !== undefined && !opts.createName.trim()) throw new AnchorSelfError("the name to create is empty");

  const client = await connectClient(env.POSTGRES.connectionString, NO_TIMEOUTS);
  let failure: Error | undefined;
  // A checked-out client has no pool 'error' listener; a dropped connection
  // must not become an uncaught crash.
  const onError = (error: Error) => { failure ??= error; };
  client.on("error", onError);
  try {
    await client.query("BEGIN");
    try {
      const result = await anchor(client, opts);
      await client.query(opts.apply && result.status === "anchored" ? "COMMIT" : "ROLLBACK");
      return { ...result, applied: opts.apply && result.status === "anchored" };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    }
  } finally {
    client.off("error", onError);
    client.release(failure);
  }
}

async function anchor(client: PoolClient, opts: AnchorSelfOptions): Promise<Omit<AnchorSelfResult, "applied">> {
  const candidates = (await client.query<{ id: number; name: string; entity_type: string; people_kind: string | null; observations: string }>(`
    SELECT e.id, e.name, e.entity_type, p.kind AS people_kind,
           (SELECT count(*) FROM observations o WHERE o.entity_id = e.id) AS observations
    FROM entities e LEFT JOIN people p ON p.id = e.id
    WHERE e.entity_type = 'self' OR p.kind = 'self'
    ORDER BY e.id`)).rows.map((r) => ({
    id: Number(r.id), name: r.name, entityType: r.entity_type, peopleKind: r.people_kind, observations: Number(r.observations),
  }));

  // FOR UPDATE holds an anchor that exists. On an empty mind_self it locks
  // nothing, so a first anchor is written ON CONFLICT DO NOTHING below: of
  // two runs at once, the second finds the first's anchor and stops.
  const current = (await client.query<{ entity_id: number; name: string }>(`
    SELECT m.entity_id, e.name FROM mind_self m JOIN entities e ON e.id = m.entity_id FOR UPDATE OF m`)).rows[0];
  const previous = current ? { entityId: Number(current.entity_id), name: current.name } : null;

  const stop = (message: string): Omit<AnchorSelfResult, "applied"> =>
    ({ status: "stopped", candidates, anchor: null, previous, message });
  const list = candidates.map((c) => `#${c.id} ${JSON.stringify(c.name)}`).join(", ");

  // Which entity, and how it was chosen.
  let target: { entityId: number; name: string; created: boolean; anchoredBy: string };
  if (opts.entityId !== undefined) {
    const found = (await client.query<{ id: number; name: string }>(`SELECT id, name FROM entities WHERE id = $1`, [opts.entityId])).rows[0];
    if (!found) return stop(`there is no entity #${opts.entityId}`);
    target = {
      entityId: Number(found.id), name: found.name, created: false,
      anchoredBy: `anchor-self:chosen${opts.chosenBy?.trim() ? ` by ${opts.chosenBy.trim()}` : ""}`,
    };
  } else if (opts.createName !== undefined) {
    const name = opts.createName.trim();
    if (candidates.length) {
      return stop(`this mind already has ${candidates.length} self candidate${candidates.length === 1 ? "" : "s"} (${list}); choose one with --entity-id instead of creating another`);
    }
    const taken = (await client.query<{ id: number; entity_type: string }>(`SELECT id, entity_type FROM entities WHERE name = $1`, [name])).rows[0];
    if (taken) {
      return stop(`an entity named ${JSON.stringify(name)} already exists (#${taken.id}, ${taken.entity_type}); anchor it with --entity-id ${taken.id} if it is the self`);
    }
    const made = (await client.query<{ id: number }>(
      `INSERT INTO entities (name, entity_type) VALUES ($1, 'self') RETURNING id`, [name])).rows[0];
    target = { entityId: Number(made.id), name, created: true, anchoredBy: "anchor-self:created" };
  } else if (candidates.length === 1) {
    target = { entityId: candidates[0].id, name: candidates[0].name, created: false, anchoredBy: "anchor-self:only-candidate" };
  } else if (candidates.length === 0) {
    if (previous) return { status: "already", candidates, anchor: null, previous, message: `already anchored to #${previous.entityId} ${JSON.stringify(previous.name)}` };
    return stop("this mind has no self entity (no entity_type 'self', no people.kind 'self'). Nothing is created on its own: pass --create-name NAME to create one, or --entity-id to anchor an entity the mind chooses");
  } else {
    if (previous) return { status: "already", candidates, anchor: null, previous, message: `already anchored to #${previous.entityId} ${JSON.stringify(previous.name)}` };
    return stop(`this mind has ${candidates.length} self candidates: ${list}. The mind, or the people who run the house, choose; then run again with --entity-id`);
  }

  // A created self is a candidate from the moment it exists.
  const wasCandidate = target.created || candidates.some((c) => c.id === target.entityId);
  const anchorOut = { ...target, wasCandidate };

  if (previous?.entityId === target.entityId) {
    return { status: "already", candidates, anchor: anchorOut, previous, message: `already anchored to #${previous.entityId} ${JSON.stringify(previous.name)}` };
  }
  if (previous && !opts.replace) {
    return stop(`already anchored to #${previous.entityId} ${JSON.stringify(previous.name)}; pass --replace to move the anchor to #${target.entityId} ${JSON.stringify(target.name)}`);
  }

  // Moving the anchor keeps the pronouns unless new ones are given.
  const written = await client.query(`
    INSERT INTO mind_self (entity_id, pronouns, anchored_by) VALUES ($1, $2, $3)
    ON CONFLICT (singleton) DO ${previous ? `UPDATE
      SET entity_id = EXCLUDED.entity_id, pronouns = COALESCE(EXCLUDED.pronouns, mind_self.pronouns),
          anchored_by = EXCLUDED.anchored_by, anchored_at = NOW()` : "NOTHING"}`,
    [target.entityId, opts.pronouns?.trim() || null, target.anchoredBy]);
  if (!written.rowCount) {
    return stop("another run anchored this mind while this one was deciding; run again to see the anchor it wrote");
  }

  return {
    status: "anchored", candidates, anchor: anchorOut, previous,
    message: `${previous ? `moved the anchor from #${previous.entityId} ${JSON.stringify(previous.name)} to` : "anchored to"} #${target.entityId} ${JSON.stringify(target.name)}${target.created ? " (created)" : ""}${wasCandidate ? "" : " (not one of the self candidates)"}`,
  };
}
