/**
 * Event gathering (phase 3 step 13), behind mind_settings.event_gather,
 * default false. Night only (daemon/stages/propose.ts gates it with the other night
 * passes).
 *
 * Old shards: observations written before the mind had events, or since
 * without one, sit unplaced. This pass proposes gathering some of them into
 * one happening. It only proposes: nothing is attached until the mind
 * accepts in ritual_tend (src/memory/gatherings.ts). Simon, 26 Sep: "Yes to
 * night proposals, at most 3 pending. I'll tend them slowly."
 *
 * Signals, strongest first (design.json step 13):
 *   same_write    rows one mind_write call wrote: the same added_at to the
 *                 second, the same context.
 *   near_in_time  heavy or medium rows about the same entity, each within
 *                 20 minutes of the one before.
 *
 * Unplaced means: no event_id, not archived (resting originals stay
 * resting), and not a daemon's row (a consolidation gist is derived, never
 * part of a happening). A group is 2 to 12 rows; a larger one is an import,
 * not a happening. Within a signal the oldest group comes first. Nothing on
 * an entity the mind closed (0042) is offered, though a same-call group is
 * still sized with its closed rows (an import stays an import); a gathering
 * proposed before the close waits unshown in ritual_tend until the entity
 * is reopened (tools/ritual/tend.ts).
 *
 * At most GATHER_PENDING_CAP (3) event_gather proposals pend at once, not
 * counting one held by a closed entity (shared/held-proposals.ts); the
 * other proposal kinds do not count against it, nor it against theirs. A
 * rejection is permanent: no observation that was in any earlier gathering
 * proposal, whatever became of it, is offered again. Pending and accepted
 * ones are skipped the same way, so a row is never in two proposals.
 *
 * The daemon writes only the proposal (daemon_proposals, detail holding the
 * members); it never writes an event.
 */

import type { Env } from "../types";
import { readMindFlag } from "../shared/mind-settings";
import { formatClock, formatDay, mindTimeZone } from "../shared/time";
import { gatherDetailOf, type GatherDetail, type GatherSignal } from "../memory/gatherings";
import { countsTowardCap, gatheringHeldSql } from "../shared/held-proposals";
import { insertProposal } from "../memory/proposals";
import { LINK_ABOUT_MIN_WEIGHT } from "../shared/constants";
import { dbOf } from "../db";

export const GATHER_PENDING_CAP = 3;
const GATHER_NEAR_MINUTES = 20;
const GATHER_MIN = 2;
const GATHER_MAX = 12;

export interface GatherResult {
  proposed: number;
  /** Why nothing was looked for: 'off' or 'full'. */
  skipped?: "off" | "full";
}

interface Obs {
  id: number;
  entityId: number;
  entity: string;
  addedAt: Date;
  context: string | null;
  weight: string;
}

interface Candidate {
  signal: GatherSignal;
  members: Obs[];
}

// The rows a gathering may take.
const UNPLACED = `
  o.event_id IS NULL
  AND o.archived_at IS NULL
  AND o.known_as IS DISTINCT FROM 'derived'
  AND COALESCE(o.source, '') <> 'consolidated'`;

/**
 * SQL (alias `a` of observations): which write call a row came from. One mind_write call is one second and one context, the key
 * sameWriteGroups groups by. Daemon/proposals.ts uses the same key to tell rows stored together from rows lived apart.
 */
export function writeKeySql(a: string): string {
  return `(COALESCE(date_trunc('second', ${a}.added_at)::text, '') || '|' || COALESCE(${a}.context, ''))`;
}

function obsOf(r: Record<string, unknown>): Obs {
  return {
    id: Number(r.id), entityId: Number(r.entity_id), entity: String(r.entity_name),
    addedAt: r.added_at instanceof Date ? r.added_at : new Date(String(r.added_at)),
    context: (r.context as string | null) ?? null, weight: String(r.weight ?? "medium"),
  };
}

/**
 * Rows one mind_write call wrote: same second, same context. The call is
 * sized over every unplaced row it wrote, closed or not, so closing an
 * entity never turns an import into a happening. Nothing on an entity the
 * mind closed (0042) is offered, and a call left with fewer than
 * GATHER_MIN rows once those are out is not offered at all.
 */
async function sameWriteGroups(env: Env): Promise<Candidate[]> {
  const rows = await dbOf(env).many(`
    SELECT o.id, o.entity_id, e.name AS entity_name, o.added_at, o.context, o.weight,
           date_trunc('second', o.added_at) AS at_second
    FROM observations o JOIN entities e ON e.id = o.entity_id
    WHERE ${UNPLACED}
      AND e.closed_at IS NULL
      AND (date_trunc('second', o.added_at), COALESCE(o.context, '')) IN (
        SELECT date_trunc('second', o.added_at), COALESCE(o.context, '')
        FROM observations o
        WHERE ${UNPLACED}
        GROUP BY 1, 2
        HAVING COUNT(*) BETWEEN ${GATHER_MIN} AND ${GATHER_MAX}
      )
    ORDER BY at_second, COALESCE(o.context, ''), o.id
  `);
  const groups = new Map<string, Obs[]>();
  for (const r of rows as Array<Record<string, unknown>>) {
    const second = r.at_second instanceof Date ? r.at_second.toISOString() : String(r.at_second);
    const key = `${second}|${r.context ?? ""}`;
    groups.set(key, [...(groups.get(key) ?? []), obsOf(r)]);
  }
  return [...groups.values()]
    .filter((members) => members.length >= GATHER_MIN)
    .map((members) => ({ signal: "same_write" as const, members }));
}

/** Heavy and medium rows about one open entity, each within 20 minutes of the last. */
async function nearInTimeGroups(env: Env): Promise<Candidate[]> {
  const rows = await dbOf(env).many(`
    SELECT o.id, o.entity_id, e.name AS entity_name, o.added_at, o.context, o.weight
    FROM observations o JOIN entities e ON e.id = o.entity_id
    WHERE ${UNPLACED} AND o.weight IN ('heavy', 'medium')
      AND e.closed_at IS NULL
    ORDER BY o.entity_id, o.added_at, o.id
  `);
  const chains: Obs[][] = [];
  let chain: Obs[] = [];
  const close = () => {
    // Rows all of one second are the same_write signal, not this one.
    const span = chain.length ? chain[chain.length - 1].addedAt.getTime() - chain[0].addedAt.getTime() : 0;
    if (chain.length >= GATHER_MIN && chain.length <= GATHER_MAX && span >= 1000) chains.push(chain);
    chain = [];
  };
  for (const r of rows as Array<Record<string, unknown>>) {
    const o = obsOf(r);
    const last = chain[chain.length - 1];
    if (last && (last.entityId !== o.entityId || o.addedAt.getTime() - last.addedAt.getTime() > GATHER_NEAR_MINUTES * 60000)) close();
    chain.push(o);
  }
  close();
  return chains.map((members) => ({ signal: "near_in_time" as const, members }));
}

/** The offer's reason and title, its days and times in the mind's zone (round 2, fix 17; daemon L5), not the house's. */
function describe(c: Candidate, tz: string): { reason: string; detail: GatherDetail; confidence: number } {
  const ms = c.members;
  const from = ms[0].addedAt;
  const to = ms[ms.length - 1].addedAt;
  const entities = [...new Set(ms.map((m) => m.entity))];
  const about = entities.length > 3 ? `${entities.slice(0, 3).join(", ")} and ${entities.length - 3} more` : entities.join(", ");
  const when = `${formatDay(from, tz)} ${formatClock(from, from, tz)}`;
  const reason = c.signal === "same_write"
    ? `${ms.length} observations written in one call, ${when}${ms[0].context ? ` (context ${ms[0].context})` : ""}, about ${about}.`
    : `${ms.length} ${[...new Set(ms.map((m) => m.weight))].sort().join(" and ")} observations about ${about}, each within ${GATHER_NEAR_MINUTES} minutes of the last, ${when} to ${formatClock(to, from, tz)}.`;
  return {
    reason,
    confidence: c.signal === "same_write" ? 0.8 : 0.6,
    detail: {
      signal: c.signal,
      members: ms.map((m) => m.id).sort((a, b) => a - b),
      title: `${entities.slice(0, 2).join(" and ")}, ${formatDay(from, tz)}`,
      entities,
      from: from.toISOString(),
      to: to.toISOString(),
      context: ms[0].context,
    },
  };
}

/** An event and a journal written the same day that share some of the event's things: the journal may be part of the event. */
export interface PartOfCandidate {
  eventId: number;
  journalId: number;
  /** How many of the event's things the journal is also about. */
  shared: number;
  /** How many things the event has (the mind's own self not counted). */
  ofThings: number;
}

/**
 * Links rounds 4 and 5: journals that may be part of an event, for the night links to offer as `part_of` (round 3 added the kind).
 * Reads only. A journal is a candidate for an event when it was written the same local day as the event, is not already placed in
 * an event (journals.event_id) and is not the daemon's reading, and is ABOUT at least one of the event's things: its people and place,
 * what the event is about, and the things of the observations gathered into it. "About" is about_close's rule on both sides (round 2,
 * links finding 6): an `about` row of at least LINK_ABOUT_MIN_WEIGHT, not declined. A mention (the name pass's, weight 0.2) never
 * counts, so a journal that only names one of the event's people is not offered as part of it. The mind's
 * own self thing is in nearly every row and never counts, nor does a thing the mind closed. Only events of the last
 * `windowDays` are read; the best-shared pairs come first, then the newest event. No model, nothing written.
 */
export async function readEventPartOf(
  env: Env, now: Date, o: { windowDays: number; timeZone: string; selfEntityId: number | null; limit: number },
): Promise<PartOfCandidate[]> {
  const since = new Date(now.getTime() - o.windowDays * 86_400_000).toISOString();
  const rows = await dbOf(env).many(`
    WITH ev AS (
      SELECT e.id, COALESCE(e.happened_at, e.recorded_at) AS at FROM events e
      WHERE e.archived_at IS NULL AND COALESCE(e.happened_at, e.recorded_at) > $1::timestamptz
    ), et AS (
      SELECT ep.event_id AS id, ep.entity_id FROM event_participants ep JOIN ev ON ev.id = ep.event_id
      UNION
      SELECT e.id, e.place_entity_id FROM events e JOIN ev ON ev.id = e.id WHERE e.place_entity_id IS NOT NULL
      UNION
      SELECT me.mem_id::bigint, me.entity_id FROM memory_entities me
      WHERE me.mem_table = 'events' AND me.status IN ('confirmed', 'proposed') AND me.mem_id ~ '^[0-9]+$'
        AND me.role = 'about' AND me.weight >= $4::real
      UNION
      SELECT ob.event_id, ob.entity_id FROM observations ob JOIN ev ON ev.id = ob.event_id
    ), things AS (
      SELECT et.id, et.entity_id FROM et JOIN entities en ON en.id = et.entity_id
      WHERE en.closed_at IS NULL AND ($3::int IS NULL OR et.entity_id <> $3::int)
    ), size AS (
      SELECT id, COUNT(*) AS n FROM things GROUP BY id
    ), jt AS (
      SELECT me.mem_id::bigint AS id, me.entity_id FROM memory_entities me
      WHERE me.mem_table = 'journals' AND me.status IN ('confirmed', 'proposed') AND me.mem_id ~ '^[0-9]+$'
        AND me.role = 'about' AND me.weight >= $4::real
    )
    SELECT ev.id AS event_id, j.id AS journal_id, COUNT(DISTINCT t.entity_id) AS shared, MAX(size.n) AS of_things
    FROM ev
    JOIN things t ON t.id = ev.id
    JOIN size ON size.id = ev.id
    JOIN jt ON jt.entity_id = t.entity_id
    JOIN journals j ON j.id = jt.id AND j.event_id IS NULL AND j.known_as IS DISTINCT FROM 'derived'
                   AND (COALESCE(j.happened_at, j.created_at) AT TIME ZONE $2) ::date = (ev.at AT TIME ZONE $2)::date
    GROUP BY ev.id, j.id, ev.at
    ORDER BY COUNT(DISTINCT t.entity_id)::float / MAX(size.n) DESC, ev.at DESC, j.id DESC
    LIMIT ${Math.max(1, Math.floor(o.limit))}
  `, [since, o.timeZone, o.selfEntityId, LINK_ABOUT_MIN_WEIGHT]);
  return (rows as Array<Record<string, unknown>>).map((r) => ({
    eventId: Number(r.event_id), journalId: Number(r.journal_id), shared: Number(r.shared), ofThings: Number(r.of_things),
  }));
}

/**
 * One pass: propose up to the room left under the cap. Returns how many
 * were proposed. Off or full, it reads nothing more and says why.
 */
export async function runEventGather(env: Env): Promise<GatherResult> {
  if (!(await readMindFlag(env, "event_gather"))) return { proposed: 0, skipped: "off" };

  const offered = ((await dbOf(env).many(`
    SELECT dp.status, dp.detail, ${gatheringHeldSql("dp")} AS held
    FROM daemon_proposals dp WHERE dp.proposal_type = 'event_gather'
  `))) as Array<Record<string, unknown>>;
  // A gathering held by a closed entity waits unshown in ritual_tend, so it
  // does not take a place under the cap: a closed entity never stops
  // gathering for good. Nothing closed, every pending one counts, as before.
  const room = GATHER_PENDING_CAP - offered.filter(countsTowardCap).length;
  if (room <= 0) return { proposed: 0, skipped: "full" };

  // Every row ever offered, whatever became of the offer: a no is permanent.
  const taken = new Set<number>();
  for (const p of offered) for (const id of gatherDetailOf(p.detail)?.members ?? []) taken.add(id);

  const bySignal = [await sameWriteGroups(env), await nearInTimeGroups(env)];
  const tz = mindTimeZone(env);
  let proposed = 0;
  for (const candidates of bySignal) {
    candidates.sort((a, b) => a.members[0].addedAt.getTime() - b.members[0].addedAt.getTime() || a.members[0].id - b.members[0].id);
    for (const c of candidates) {
      if (proposed >= room) return { proposed };
      if (c.members.some((m) => taken.has(m.id))) continue;
      const { reason, detail, confidence } = describe(c, tz);
      await insertProposal(dbOf(env), { type: "event_gather", reason, confidence, detail });
      for (const m of c.members) taken.add(m.id);
      proposed++;
    }
  }
  return { proposed };
}
