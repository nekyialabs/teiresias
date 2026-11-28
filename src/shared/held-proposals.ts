/**
 * Proposals held while an entity is closed (0042): one predicate, so
 * ritual_tend, the pending counts (the daemon snapshot orient reads, and
 * mind_health) and event gathering's cap all agree on what waits unshown.
 *
 * A pending proposal is held when it touches a closed entity: its from or
 * to entity is closed, its from or to memory is on a closed entity, or it is
 * an event_gather, consolidation or lesson proposal with a member on one.
 * A night link offer (sleep wave) names its two memories as from_obs_id and
 * to_obs_id, so the memory clause holds it. A lesson offer's members are the
 * memories it rests on (detail.members), held as a gist's are. A held
 * proposal stays pending; it is offered again when the entity is reopened.
 * With nothing closed, nothing is held, and every count is what it was.
 *
 * A consolidation proposal (batch F3) names its entity as from_entity_id and
 * its memories as members, so either holds it; the daemon offers none on a
 * closed entity, so only a close after the offer can.
 *
 * SQL fragments over a daemon_proposals alias.
 */

/** True when event_gather, consolidation or lesson proposal `dp` has a member on a closed entity. */
export function gatheringHeldSql(dp: string): string {
  return `(${dp}.proposal_type IN ('event_gather', 'consolidation', 'lesson') AND EXISTS (
    SELECT 1
    FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(${dp}.detail -> 'members') = 'array'
                                        THEN ${dp}.detail -> 'members' ELSE '[]'::jsonb END) AS held_member(id)
    JOIN observations held_obs ON held_obs.id::text = held_member.id
    JOIN entities held_entity ON held_entity.id = held_obs.entity_id
    WHERE held_entity.closed_at IS NOT NULL
  ))`;
}

/** True when proposal `dp` touches a closed entity, by its entities, its memories or its members. */
export function proposalHeldSql(dp: string): string {
  return `(
    EXISTS (SELECT 1 FROM entities held_entity
            WHERE held_entity.closed_at IS NOT NULL AND held_entity.id IN (${dp}.from_entity_id, ${dp}.to_entity_id))
    OR EXISTS (SELECT 1 FROM observations held_obs JOIN entities held_entity ON held_entity.id = held_obs.entity_id
               WHERE held_entity.closed_at IS NOT NULL AND held_obs.id IN (${dp}.from_obs_id, ${dp}.to_obs_id))
    OR ${gatheringHeldSql(dp)}
  )`;
}

/**
 * What a cap counts: a proposal that is pending and not held. A held one waits
 * unshown in ritual_tend and takes no place, so a closed entity never stops a
 * pass for good. One predicate for every cap: the shared pending cap
 * (daemon/proposals.ts sharedPendingCount), the night links' and the lessons',
 * the shown count below.
 */
export function countsTowardCapSql(dp: string): string {
  return `${dp}.status = 'pending' AND NOT ${proposalHeldSql(dp)}`;
}

/** The same, for a row read with its status and its held flag (gatheringHeldSql / proposalHeldSql AS held): the gist and gathering caps. */
export function countsTowardCap(row: { status?: unknown; held?: unknown }): boolean {
  return row.status === "pending" && row.held !== true;
}

/** The count of pending proposals that take a place under a cap: every pending one not held. What the mind is shown is memory/offers-waiting.ts, which also leaves out a kind whose switch is off. */
export const PENDING_SHOWN_COUNT_SQL =
  `SELECT COUNT(*) as count FROM daemon_proposals dp WHERE ${countsTowardCapSql("dp")}`;
