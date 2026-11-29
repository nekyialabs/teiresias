/**
 * Bond warmth precompute. Per-person classification of how recently each
 * bond has been touched, written as an array into
 * subconscious.living_surface.bond_warmth.
 *
 * A bond is warmed by what is logged about the person. The "last touched"
 * time is the latest of:
 *   memory   an active (not archived) observation filed on the person
 *   related  an active observation filed on something that is part of, or
 *            about, the person: an entity joined to them by a relation of
 *            the "part of / belongs to / about / involves" kind (either
 *            direction, see below), or a memory the mind linked as ABOUT
 *            them (memory_entities, role about, confirmed)
 *   feeling  a feeling logged toward them (relational_state, weather_log),
 *            unless it was retracted
 * `last_observed_at` carries that latest time; `last_touch_source` names which
 * of the three it came from (memory, then related, then feeling on a tie).
 *
 * Before, only the first counted, so a bond whose memories sit on a
 * relationship thing, or whose only trace was a feeling, read "distant" on a
 * day it was written about.
 *
 * Post-M2: reads from the `people` table. Observations are joined via
 * person_id (auto-populated by the routing trigger from 0005d) with a
 * fallback to entity_id for any obs predating the trigger that somehow
 * never got backfilled.
 *
 * Will be the warmth signal that `bond.enter` reads. Cheap: one SQL pass per
 * tick. Each source is reduced to one latest time per person before they are
 * put together, so the work grows with the rows read, not with their product.
 */

import type { Env } from "../types";
import { dbOf } from "../db";
import { OBSERVATION_OWN } from "../memory/unlinked";

export interface BondWarmth {
  id: number;
  name: string;
  state: 'warm' | 'cooling' | 'cold' | 'distant' | 'untouched';
  days_since: number | null;
  /** Latest touch of any kind (memory, related memory or feeling). */
  last_observed_at: string | null;
  /** Which kind of touch the latest one was. */
  last_touch_source: 'memory' | 'related' | 'feeling' | null;
}

/**
 * Relation types that mean "this entity is part of / about / involves that
 * person". Relation types are free text (the write verbs only suggest
 * 'belongs_to' and 'loves'), so these are the labels that say it, matched
 * case-insensitively with spaces read as underscores. Anything else ('knows',
 * 'loves', 'resonates_with', ...) says the two are connected, not that the
 * entity is about the person, and does not warm a bond.
 */
// entity --[type]--> person: the entity belongs to, is part of, or is about the person.
export const WARMING_RELATIONS_TO_PERSON = [
  'is_part_of', 'part_of', 'belongs_to', 'member_of', 'about', 'involves', 'concerns',
] as const;
// person --[type]--> entity: the same meaning read the other way round.
export const WARMING_RELATIONS_FROM_PERSON = [
  'has_part', 'includes', 'contains', 'owns', 'involved_in', 'subject_of',
] as const;

const WARM_MAX = 1;
const COOLING_MAX = 4;
const COLD_MAX = 14;

function classify(daysSince: number | null): BondWarmth['state'] {
  if (daysSince === null) return 'untouched';
  if (daysSince < WARM_MAX) return 'warm';
  if (daysSince < COOLING_MAX) return 'cooling';
  if (daysSince < COLD_MAX) return 'cold';
  return 'distant';
}

const sqlList = (labels: readonly string[]) => labels.map((l) => `'${l.replace(/'/g, "''")}'`).join(", ");

/** A relation's type as the lists above are matched: lower case, spaces as underscores. */
const TYPE = "replace(lower(btrim(r.relation_type)), ' ', '_')";

// The entities that are part of, or about, each person. Relations join entities by id, with the names a display
// cache kept current by triggers (0028), so the id decides; a name is read only for an end whose id is null.
export const BOND_WARMTH_SQL = `
  WITH related_entities AS (
    SELECT p.id AS person_id, e.id AS entity_id
    FROM people p
    JOIN relations r ON ${TYPE} IN (${sqlList(WARMING_RELATIONS_TO_PERSON)})
      AND (r.to_entity_id = p.id OR (r.to_entity_id IS NULL AND r.to_entity = p.name))
    JOIN entities e ON (r.from_entity_id = e.id OR (r.from_entity_id IS NULL AND r.from_entity = e.name)) AND e.id <> p.id
    UNION
    SELECT p.id, e.id
    FROM people p
    JOIN relations r ON ${TYPE} IN (${sqlList(WARMING_RELATIONS_FROM_PERSON)})
      AND (r.from_entity_id = p.id OR (r.from_entity_id IS NULL AND r.from_entity = p.name))
    JOIN entities e ON (r.to_entity_id = e.id OR (r.to_entity_id IS NULL AND r.to_entity = e.name)) AND e.id <> p.id
  ),
  touches AS (
    SELECT p.id AS person_id, MAX(o.added_at) AS touched_at, 1 AS rank, 'memory' AS source
    FROM people p
    JOIN observations o ON (o.person_id = p.id OR o.entity_id = p.id) AND o.archived_at IS NULL AND ${OBSERVATION_OWN}
    GROUP BY p.id
    UNION ALL
    SELECT re.person_id, MAX(o.added_at), 2, 'related'
    FROM related_entities re
    JOIN observations o ON o.entity_id = re.entity_id AND o.archived_at IS NULL AND ${OBSERVATION_OWN}
    GROUP BY re.person_id
    UNION ALL
    SELECT me.entity_id, MAX(o.added_at), 2, 'related'
    FROM memory_entities me
    JOIN people p ON p.id = me.entity_id
    JOIN observations o ON o.id::text = me.mem_id AND o.archived_at IS NULL AND ${OBSERVATION_OWN}
    WHERE me.mem_table = 'observations' AND me.role = 'about' AND me.status = 'confirmed'
    GROUP BY me.entity_id
    UNION ALL
    SELECT p.id, MAX(rs."timestamp"), 3, 'feeling'
    FROM people p
    JOIN relational_state rs ON rs.retracted_at IS NULL
      AND (rs.entity_id = p.id OR (rs.entity_id IS NULL AND rs.person = p.name))
    GROUP BY p.id
  ),
  latest AS (
    SELECT DISTINCT ON (person_id) person_id, touched_at, source
    FROM touches
    WHERE touched_at IS NOT NULL
    ORDER BY person_id, touched_at DESC, rank
  )
  SELECT
    p.id,
    p.name,
    l.touched_at AS last_observed_at,
    l.source AS last_touch_source,
    CASE
      WHEN l.touched_at IS NULL THEN NULL
      ELSE EXTRACT(EPOCH FROM (NOW() - l.touched_at)) / 86400.0
    END AS days_since
  FROM people p
  LEFT JOIN latest l ON l.person_id = p.id
  ORDER BY days_since ASC NULLS LAST
`;

export async function computeBondWarmth(env: Env): Promise<BondWarmth[]> {
  const rows = await dbOf(env).many(BOND_WARMTH_SQL);

  return rows.map((r: any) => {
    const daysSince = r.days_since !== null && r.days_since !== undefined ? Number(r.days_since) : null;
    const touched = r.last_observed_at;
    return {
      id: r.id as number,
      name: r.name as string,
      state: classify(daysSince),
      days_since: daysSince === null ? null : Math.round(daysSince * 10) / 10,
      last_observed_at: touched == null ? null : touched instanceof Date ? touched.toISOString() : String(touched),
      last_touch_source: (r.last_touch_source ?? null) as BondWarmth['last_touch_source'],
    };
  });
}
