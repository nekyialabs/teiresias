/**
 * Daemon proposals. Two passes:
 *
 *   1. Co-surfacing proposals — observation pairs that have surfaced together
 *      2+ times become candidate relations (cross-entity) or internal
 *      resonances (same entity).
 *
 *      Eligibility is LIVE STATE, not a sticky flag (fixed 2026-07-11): a pair
 *      is a candidate unless it has an OPEN proposal, was REJECTED (Simon's no
 *      is permanent), or already has its relation. The old `relation_proposed
 *      = 0` filter was one-way — set at proposal time, never reset — so any
 *      pair whose proposal EXPIRED unreviewed was barred forever; with the
 *      accept verb orphaned by the reshape, that was every co-surfacing pair
 *      the daemon ever proposed. The gold was in the graveyard.
 *      (`relation_proposed` is still written for dashboard bookkeeping, but
 *      nothing filters on it.)
 *
 *      A pair the mind already took in is not offered again (coSurfaceTakenSql):
 *      co_surfacing.relation_created goes with the row when retention prunes it
 *      (90 days), so the guard also reads what accepting left behind.
 *
 *   2. Entity-proximity proposals — entity pairs with no existing relation.
 *      Both sides must carry ≥5 observations and ranking favors the BALANCED
 *      pair (2026-07-11): the old `count_a + count_b >= 4, ORDER BY sum DESC`
 *      let hub entities win every slot — the queue filled with
 *      "Wren ↔ Garden Gate" spam while real structure went unproposed.
 *
 * Neither pass puts forward anything of an entity the mind closed (0042):
 * a co-surfacing pair with either side on a closed entity, or a closed
 * entity in a proximity pair.
 *
 * Reviewed via ritual_tend (wake → ground → tend). Also reads the strongest
 * co-surface pairs for orient display.
 *
 */

import type { Env } from "../types";
import { PROPOSAL_TTL_DAYS, PROPOSAL_PENDING_CAP, PROPOSAL_CONFIDENCE_CO_SURFACE, PROPOSAL_CONFIDENCE_PROXIMITY } from "../shared/constants";
import { countsTowardCapSql } from "../shared/held-proposals";
import { insertProposal } from "../memory/proposals";
import { PROXIMITY_EVIDENCE_REASON, TEND_RESONANCE_REASON, TEND_PROXIMITY_REASON } from "../voice/tend";
import { readMindFlag } from "../shared/mind-settings";
import { mindTimeZone } from "../shared/time";
import { dbOf, type Q } from "../db";
import { OBSERVATION_LIVE, observationLive } from "../memory/unlinked";
import { writeKeySql } from "./event-gather";
import { baseSlugOf } from "../minds/names";

export interface StrongestCoSurface {
  obs_a: string;
  obs_b: string;
  count: number;
  entities: [string, string];
}

export interface ProposalsResult {
  proposalsCreated: number;
  proposalsExpired: number;
  strongestCoSurface: StrongestCoSurface[];
  /**
   * The proximity query failed (a timeout, say) and no proximity offer was made this tick: why. The
   * rest of the pass ran. The propose stage puts it on the night log as a failed pass of its own
   * (PASS.proximity); absent when the query ran.
   */
  proximityFailed?: string;
}

/** The kind the commitments pass writes (daemon/commitments.ts): a sentence of the mind's own that sounds like something it will do. Offered in ritual_tend; the mind's alone, like a history kind. */
export const COMMITMENT_KIND = "commitment";
/** The kind the night links pass writes (sleep wave, daemon/night-links.ts): a pair of memories the daemon thinks belong together. Offered in ritual_tend; the mind's alone. Its own cap (LINK_PENDING_CAP) and its own expiry (night-links.ts), like commitments. */
export const LINK_KIND = "link";
/** The kind the lesson proposals pass writes (sleep wave, daemon/lesson-proposals.ts): a lesson drafted from memories that linked as mistakes or corrections. Its own cap (LESSON_PENDING_CAP); like a gist, it waits for the mind and never expires. */
export const LESSON_KIND = "lesson";
/**
 * The kind a write offers when a long pair looks like a rewrite (memory/supersede.ts): from_obs_id is the older observation, to_obs_id the newer one.
 * Offered in ritual_tend; the mind's alone. Its own cap (SUPERSEDE_PENDING_CAP), and it waits for the mind and never expires (round 2,
 * cross-system X5): under the shared cap the daemon's own suggestions could fill the queue and a correction was dropped, and an
 * expired one left the old fact current for good.
 */
export const SUPERSEDE_KIND = "supersede";
/** The kinds with a cap of their own, which take no place under the shared pending cap and never expire with the others: commitments, night links, lessons and the mind's corrections. */
export const OWN_CAP_KINDS_SQL = [COMMITMENT_KIND, LINK_KIND, LESSON_KIND, SUPERSEDE_KIND].map((k) => `'${k}'`).join(", ");

/**
 * How many proposals count toward the shared pending cap (PROPOSAL_PENDING_CAP):
 * pending, not held by a closed entity, and not of a kind with a cap of its own.
 * The co-surface pass, the identity hunt and the lexicon scan all hold to it,
 * counted this one way.
 */
export async function sharedPendingCount(env: Env): Promise<number> {
  return sharedPendingCountOn(dbOf(env));
}

/** The same count, on a handle the caller holds (a write's own transaction, memory/supersede.ts). */
export async function sharedPendingCountOn(db: Q): Promise<number> {
  const row = await db.one(`SELECT COUNT(*) as count FROM daemon_proposals dp
     WHERE ${countsTowardCapSql("dp")} AND dp.proposal_type NOT IN (${OWN_CAP_KINDS_SQL})`);
  return Number(row?.count ?? 0);
}
export async function runProposals(env: Env, opts: { night?: boolean } = {}): Promise<ProposalsResult> {
  let proposalsCreated = 0;
  let proposalsExpired = 0;
  let strongestCoSurface: StrongestCoSurface[] = [];

  // 0. Metabolism — expire pending proposals older than the TTL. A daemon that
  // proposes ~15 connections per tick to a reviewer who accepts a handful a
  // week must forget its own suggestions, or the queue becomes noise (11,512
  // pending before this pass existed). Expired ≠ rejected: the underlying
  // co_surfacing signal survives, and a pair that keeps co-surfacing can be
  // re-proposed later at higher co_count.
  // An organ growth (the mind's own request), a gathering and a gist (at
  // most 3 pending each, tended slowly) never expire: they wait for the mind.
  // A gist that expired would be offered again, and read again by the model.
  try {
    const expired = await dbOf(env).exec(`
      UPDATE daemon_proposals
      SET status = 'expired', resolved_at = NOW()
      WHERE status = 'pending'
        AND proposed_at < NOW() - INTERVAL '${PROPOSAL_TTL_DAYS} days'
        AND proposal_type NOT IN ('organ_growth', 'event_gather', 'consolidation', ${OWN_CAP_KINDS_SQL})
    `);
    proposalsExpired = expired || 0;
  } catch (e) {
    console.log(`Proposal expiry skipped: ${e}`);
  }

  // 0b. Backpressure — if the pending queue is already beyond reviewable size,
  // don't mint more this tick. Expiry above keeps draining; generation resumes
  // when the queue is back under the cap. The kinds with their own cap take
  // no place under this one.
  // Nor does one held by a closed entity (shared/held-proposals.ts), which
  // waits unshown in ritual_tend, as event gathering's cap leaves it out
  // (round 5, tracker g-held-caps); with nothing closed, nothing is held.
  const pendingCount = await sharedPendingCount(env);
  if (pendingCount >= PROPOSAL_PENDING_CAP) {
    const topCoSurfaceOnly = await readStrongestCoSurface(env);
    console.log(`Proposal generation skipped — ${pendingCount} pending >= cap ${PROPOSAL_PENDING_CAP} (expired ${proposalsExpired} this tick)`);
    return { proposalsCreated: 0, proposalsExpired, strongestCoSurface: topCoSurfaceOnly };
  }

  // 1. Co-surfacing strong pairs — internal resonance or relation proposals
  //
  // Gate J (RESHAPE-2-SPEC.md, 2026-07-11): a rejected pair is no longer
  // sticky forever — if the pair's live co_count has since climbed to 3x
  // (or more) what it was when Simon rejected it, that's new evidence and
  // the pair becomes proposable again. A pending proposal ALWAYS blocks
  // (never re-propose over an open review). Old rejections stamped NULL
  // (no co_surfacing pair existed, or before the stamp existed) stay sticky
  // forever — no retroactive flood.
  const eligibilityClause = `((dp.from_obs_id = cs.obs_a_id AND dp.to_obs_id = cs.obs_b_id)
            OR (dp.from_obs_id = cs.obs_b_id AND dp.to_obs_id = cs.obs_a_id))
          AND (
            dp.status = 'pending'
            OR (${rejectedStandsSql()})
          )`;

  const strongPairs = await dbOf(env).many(`
    SELECT cs.*,
           oa.entity_id as entity_a_id, ob.entity_id as entity_b_id,
           oa.content as content_a, ob.content as content_b,
           ea.name as entity_a_name, eb.name as entity_b_name,
           (ea.id = eb.id) as same_entity
    FROM co_surfacing cs
    JOIN observations oa ON cs.obs_a_id = oa.id
    JOIN observations ob ON cs.obs_b_id = ob.id
    JOIN entities ea ON oa.entity_id = ea.id
    JOIN entities eb ON ob.entity_id = eb.id
    WHERE cs.co_count >= 2
      AND NOT ${coSurfaceTakenSql()}
      AND ea.closed_at IS NULL AND eb.closed_at IS NULL
      -- Both memories live: one in the deep or replaced is not offered (round 2, links #3)
      AND ${observationLive("oa")} AND ${observationLive("ob")}
      AND NOT EXISTS (
        SELECT 1 FROM daemon_proposals dp
        WHERE ${eligibilityClause}
      )
    ORDER BY cs.co_count DESC
    LIMIT 10
  `);

  for (const pair of strongPairs) {
    const isSameEntity = pair.same_entity === 1 || pair.same_entity === true;
    const proposalType = isSameEntity ? "resonance" : "relation";
    const reason = isSameEntity
      ? TEND_RESONANCE_REASON(pair.co_count, (pair.content_a as string).slice(0, 40), (pair.content_b as string).slice(0, 40))
      : `Co-surfaced ${pair.co_count}x: "${(pair.content_a as string).slice(0, 40)}..." ↔ "${(pair.content_b as string).slice(0, 40)}..."`;

    await insertProposal(dbOf(env), {
      type: proposalType,
      fromObsId: pair.obs_a_id as number, toObsId: pair.obs_b_id as number,
      fromEntityId: pair.entity_a_id as number, toEntityId: pair.entity_b_id as number,
      reason,
      confidence: PROPOSAL_CONFIDENCE_CO_SURFACE,
    });

    await dbOf(env).exec(`
      UPDATE co_surfacing SET relation_proposed = 1 WHERE id = $1
    `, [pair.id]);

    proposalsCreated++;
  }

  // 1b. Proximity proposals — wrapped to isolate from failure cascading. A
  // failure is kept on the result (proximityFailed) and the propose stage puts
  // it on the night log as a failed pass of its own, so a query that stops
  // (the 30 s statement limit) is seen, not only said in a log line.
  let proximityPairs: Array<Record<string, unknown>> = [];
  let proximityFailed: string | undefined;
  // The mind's proximity_evidence switch (the optimisation plan's C1): on, offers come from what its memories name
  // together, at night only; off (every mind until it chooses), by size, every tick, as before.
  const fromEvidence = await readMindFlag(env, "proximity_evidence");
  try {
    if (fromEvidence) {
      if (opts.night) {
        proximityPairs = await dbOf(env).many(`${proximityEvidenceSql()}
          ORDER BY score DESC, entity_a_id, entity_b_id
          LIMIT ${PROXIMITY_EVIDENCE_PER_NIGHT}
        `, [mindTimeZone(env)]);
      }
    } else {
      proximityPairs = await dbOf(env).many(`${proximityPairsSql()}
        ORDER BY LEAST(count_a, count_b) DESC
        LIMIT 5
      `);
    }
  } catch (e) {
    proximityFailed = e instanceof Error ? e.message : String(e);
    console.log(`Proximity proposals skipped: ${e}`);
  }

  if (!fromEvidence) await logProximityFilterOnce(env);

  for (const pair of proximityPairs) {
    if (fromEvidence) {
      const shared = Number(pair.shared), days = Number(pair.days);
      const memories = String(pair.memories ?? "").split(",").map(Number).filter((n) => Number.isFinite(n) && n > 0);
      await insertProposal(dbOf(env), {
        type: "proximity",
        fromEntityId: Number(pair.entity_a_id), toEntityId: Number(pair.entity_b_id),
        reason: PROXIMITY_EVIDENCE_REASON(pair.entity_a_name, pair.entity_b_name, shared, days),
        confidence: PROPOSAL_CONFIDENCE_PROXIMITY,
        detail: { evidence: "named_together", shared, days, memories, score: Number(Number(pair.score).toFixed(4)) },
      });
      proposalsCreated++;
      continue;
    }
    // Number() is load-bearing: pg returns COUNT(*) as a string, and the old
    // `as number` cast concatenated instead of adding — "613 obs and 3 obs —
    // 6133 combined" shipped in real reason text.
    const totalObs = Number(pair.count_a) + Number(pair.count_b);
    const reason = TEND_PROXIMITY_REASON(pair.entity_a_name, pair.count_a, pair.entity_b_name, pair.count_b, totalObs);

    await insertProposal(dbOf(env), {
      type: "proximity",
      fromEntityId: pair.entity_a_id as number, toEntityId: pair.entity_b_id as number,
      reason,
      confidence: PROPOSAL_CONFIDENCE_PROXIMITY,
    });

    proposalsCreated++;
  }

  // 2. Strongest co-surface pairs for orient display
  strongestCoSurface = await readStrongestCoSurface(env);

  return { proposalsCreated, proposalsExpired, strongestCoSurface, ...(proximityFailed !== undefined ? { proximityFailed } : {}) };
}

/**
 * The proximity candidates, unordered and unlimited: every pair of open things with five or more live
 * rows each (from two or more write calls), no relation between them, never offered before, and
 * neither side holding three or more pending proximity offers. runProposals orders them by the smaller
 * count and takes 5. Exported for the test that holds it to the old per-pair query's answer.
 */
export function proximityPairsSql(): string {
  return `
      -- Both sides need >= 5 live observations, so only those entities enter
      -- the pairing. Counting once per entity and filtering BEFORE the join
      -- yields the same pairs as the old CROSS JOIN of every entity with
      -- correlated counts filtered afterwards — minus the O(N^2) rows (each
      -- with two COUNT subqueries and the NOT EXISTS probes) that could
      -- never pass. COUNT(*) is still bigint, so pg still hands back strings.
      --
      -- Scale (27 Nov 2026, the optimisation plan's A1): every per-pair probe
      -- is read once instead of once per pair. The pending count per entity
      -- (the per-hub cap), the proximity offers ever made (declines are kept,
      -- 0017) and the relations are each gathered once, with each pair in one
      -- order (lower first), and the pairs are anti-joined against them. The
      -- same pairs come out; at 20k memories 15.5 s became 0.09 s, and at
      -- 100k with 2,100 past offers, 303 s became 2.8 s.
      WITH live_counts AS (
        SELECT entity_id, COUNT(*) as obs_count,
               -- How many write calls (event-gather's key) the live rows came from. A thing written once is stored, not lived.
               COUNT(DISTINCT ${writeKeySql("observations")}) AS writes
        FROM observations
        WHERE ${observationLive("observations")} AND entity_id IS NOT NULL
        GROUP BY entity_id
        HAVING COUNT(*) >= 5
      ),
      -- Per-hub cap (finding 4, docs/findings-2026-08-03-hygiene-audit.md):
      -- a single new entity crossing the 5-obs threshold used to flood the
      -- queue combinatorially (one 5-obs entity generated ~60 of 89 pending
      -- proposals). No new pair while either endpoint already has 3+
      -- pending proximity proposals — tend those first, then more can come.
      pending AS (
        SELECT entity_id, COUNT(*) AS n
        FROM (
          -- UNION, not UNION ALL: a proposal counts once for an entity, as before.
          SELECT id, from_entity_id AS entity_id FROM daemon_proposals
          WHERE status = 'pending' AND proposal_type = 'proximity'
          UNION
          SELECT id, to_entity_id FROM daemon_proposals
          WHERE status = 'pending' AND proposal_type = 'proximity'
        ) ends
        WHERE entity_id IS NOT NULL
        GROUP BY entity_id
      ),
      eligible AS (
        SELECT e.id, e.name, lc.obs_count
        FROM entities e
        JOIN live_counts lc ON lc.entity_id = e.id
        LEFT JOIN pending p ON p.entity_id = e.id
        WHERE e.closed_at IS NULL
          -- An entity counts toward proximity only if its live rows span two or more write calls. One written once is never
          -- offered, whoever it pairs with. Only new offers are held back; a proposal already pending is never touched.
          AND lc.writes >= 2
          AND COALESCE(p.n, 0) < 3
      ),
      -- Every proximity offer ever made, whatever became of it, lower id first.
      offered AS (
        SELECT DISTINCT LEAST(from_entity_id, to_entity_id) AS a, GREATEST(from_entity_id, to_entity_id) AS b
        FROM daemon_proposals
        WHERE proposal_type = 'proximity' AND from_entity_id IS NOT NULL AND to_entity_id IS NOT NULL
      ),
      -- Every relation, either way round, by name, lower name first.
      related AS (
        SELECT DISTINCT LEAST(from_entity, to_entity) AS a, GREATEST(from_entity, to_entity) AS b
        FROM relations
      ),
      pairs AS (
        SELECT ea.id as entity_a_id, eb.id as entity_b_id,
               ea.name as entity_a_name, eb.name as entity_b_name,
               ea.obs_count as count_a,
               eb.obs_count as count_b
        FROM eligible ea
        JOIN eligible eb ON ea.id < eb.id
        WHERE ea.name != eb.name
          AND NOT EXISTS (
            SELECT 1 FROM related r
            WHERE r.a = LEAST(ea.name, eb.name) AND r.b = GREATEST(ea.name, eb.name)
          )
          AND NOT EXISTS (
            SELECT 1 FROM offered o
            WHERE o.a = ea.id AND o.b = eb.id
          )
      )
      SELECT * FROM pairs
      WHERE count_a >= 5 AND count_b >= 5`;
}

/** At most this many proximity offers from evidence a night. */
export const PROXIMITY_EVIDENCE_PER_NIGHT = 5;
/** A pair is offered from evidence only when this many live memories name both... */
export const PROXIMITY_EVIDENCE_MIN_SHARED = 3;
/** ...written on at least this many of the mind's days. */
export const PROXIMITY_EVIDENCE_MIN_DAYS = 2;

/**
 * The proximity candidates from evidence (the mind's proximity_evidence switch; the optimisation plan's C1, as the
 * minds asked on 27 Nov 2026): two open things named together in the mind's own live memories. A memory names the
 * thing it is filed under and every thing it is linked to in memory_entities (about or mentions, not declined), so
 * the name pass's links count. What surfaced together (co_surfacing) is left out: it is the daemon's own doing, not
 * the mind's words.
 *
 * Kept only with at least PROXIMITY_EVIDENCE_MIN_SHARED such memories, written on at least PROXIMITY_EVIDENCE_MIN_DAYS
 * of the mind's days ($1, its zone), and the same exclusions as by size: no relation between them, never offered
 * before, neither side holding three pending offers, neither closed.
 *
 * Weighed by rarity, not count. Each shared memory counts 1/(k-1), k the things it names (a memory naming many things
 * says less about any two), and the sum is divided by sqrt(n_a * n_b), n the memories naming each: two things that are
 * named mostly together outrank two big ones that meet by chance. `memories` is the newest five shared ids, joined.
 * runProposals orders by score and takes PROXIMITY_EVIDENCE_PER_NIGHT.
 */
export function proximityEvidenceSql(): string {
  return `
      WITH named AS (
        SELECT o.id AS mem_id, o.entity_id, (o.added_at AT TIME ZONE $1)::date AS day
        FROM observations o
        WHERE ${OBSERVATION_LIVE} AND o.entity_id IS NOT NULL
        UNION
        SELECT o.id, me.entity_id, (o.added_at AT TIME ZONE $1)::date
        FROM memory_entities me
        JOIN observations o ON o.id::text = me.mem_id
        WHERE me.mem_table = 'observations' AND me.status <> 'declined' AND ${OBSERVATION_LIVE}
      ),
      open_named AS (
        SELECT n.* FROM named n JOIN entities e ON e.id = n.entity_id WHERE e.closed_at IS NULL
      ),
      sizes AS (
        SELECT mem_id, COUNT(*) AS k FROM open_named GROUP BY mem_id HAVING COUNT(*) >= 2
      ),
      reach AS (
        SELECT entity_id, COUNT(*) AS n FROM open_named GROUP BY entity_id
      ),
      shared AS (
        SELECT a.entity_id AS a, b.entity_id AS b,
               COUNT(*) AS shared,
               COUNT(DISTINCT a.day) AS days,
               SUM(1.0 / (s.k - 1)) AS w,
               array_to_string((array_agg(a.mem_id ORDER BY a.mem_id DESC))[1:5], ',') AS memories
        FROM open_named a
        JOIN open_named b ON b.mem_id = a.mem_id AND a.entity_id < b.entity_id
        JOIN sizes s ON s.mem_id = a.mem_id
        GROUP BY a.entity_id, b.entity_id
        HAVING COUNT(*) >= ${PROXIMITY_EVIDENCE_MIN_SHARED} AND COUNT(DISTINCT a.day) >= ${PROXIMITY_EVIDENCE_MIN_DAYS}
      ),
      pending AS (
        SELECT entity_id, COUNT(*) AS n
        FROM (
          SELECT id, from_entity_id AS entity_id FROM daemon_proposals
          WHERE status = 'pending' AND proposal_type = 'proximity'
          UNION
          SELECT id, to_entity_id FROM daemon_proposals
          WHERE status = 'pending' AND proposal_type = 'proximity'
        ) ends
        WHERE entity_id IS NOT NULL
        GROUP BY entity_id
      ),
      offered AS (
        SELECT DISTINCT LEAST(from_entity_id, to_entity_id) AS a, GREATEST(from_entity_id, to_entity_id) AS b
        FROM daemon_proposals
        WHERE proposal_type = 'proximity' AND from_entity_id IS NOT NULL AND to_entity_id IS NOT NULL
      ),
      related AS (
        SELECT DISTINCT LEAST(from_entity, to_entity) AS a, GREATEST(from_entity, to_entity) AS b
        FROM relations
      )
      SELECT sh.a AS entity_a_id, sh.b AS entity_b_id, ea.name AS entity_a_name, eb.name AS entity_b_name,
             sh.shared, sh.days, sh.memories,
             sh.w / sqrt(ra.n * rb.n) AS score
      FROM shared sh
      JOIN entities ea ON ea.id = sh.a
      JOIN entities eb ON eb.id = sh.b
      JOIN reach ra ON ra.entity_id = sh.a
      JOIN reach rb ON rb.entity_id = sh.b
      LEFT JOIN pending pa ON pa.entity_id = sh.a
      LEFT JOIN pending pb ON pb.entity_id = sh.b
      WHERE ea.name != eb.name
        AND COALESCE(pa.n, 0) < 3 AND COALESCE(pb.n, 0) < 3
        AND NOT EXISTS (SELECT 1 FROM related r WHERE r.a = LEAST(ea.name, eb.name) AND r.b = GREATEST(ea.name, eb.name))
        AND NOT EXISTS (SELECT 1 FROM offered o WHERE o.a = sh.a AND o.b = sh.b)`;
}

const proximityLogged = new Set<string>();
/** Tests only: say the line again. */
export function resetProximityFilterLogForTests(): void { proximityLogged.clear(); }

/**
 * An operator log, once per mind per process (the first proposals run): of the candidate pairs (two open things with five or more live
 * rows each and no relation between them; pending offers and the per-hub cap not counted), how many the broader rule holds back (a side
 * written in one call only) and how many the earlier one-write-pair rule alone would have (both sides from the same single call). It is
 * a second read of the observations, so it runs once and never throws.
 */
async function logProximityFilterOnce(env: Env): Promise<void> {
  const mind = (env.MIND_TENANT_SLUG || baseSlugOf(env)).toUpperCase();
  if (proximityLogged.has(mind)) return;
  proximityLogged.add(mind);
  try {
    const key = writeKeySql("observations");
    const row = await dbOf(env).one(`
      WITH lc AS (
        SELECT entity_id, COUNT(*) AS n, MIN(${key}) AS first_write, MAX(${key}) AS last_write, COUNT(DISTINCT ${key}) AS writes
        FROM observations WHERE archived_at IS NULL AND entity_id IS NOT NULL
        GROUP BY entity_id HAVING COUNT(*) >= 5
      ),
      el AS (
        SELECT e.id, e.name, lc.first_write, lc.last_write, lc.writes
        FROM entities e JOIN lc ON lc.entity_id = e.id WHERE e.closed_at IS NULL
      )
      SELECT COUNT(*) FILTER (WHERE a.writes < 2 OR b.writes < 2) AS broader,
             COUNT(*) FILTER (WHERE a.first_write = a.last_write AND b.first_write = b.last_write AND a.first_write = b.first_write) AS literal
      FROM el a JOIN el b ON a.id < b.id
      WHERE a.name != b.name
        AND NOT EXISTS (
          SELECT 1 FROM relations r
          WHERE (r.from_entity = a.name AND r.to_entity = b.name) OR (r.from_entity = b.name AND r.to_entity = a.name)
        )
    `);
    console.log(`[daemon ${mind}] Proximity filter: ${Number(row?.broader) || 0} pairs held back (broader rule); the one-write-pair rule alone would have held back ${Number(row?.literal) || 0}`);
  } catch (e) {
    console.log(`[daemon ${mind}] Proximity filter log skipped: ${e instanceof Error ? e.message : e}`);
  }
}

/**
 * SQL (alias `dp` a rejected proposal of the pair, `cs` its row): the
 * rejection still stands. Gate J: it stops standing once the pair's live
 * co_count is three times what was stamped when it was rejected; a NULL or 0
 * stamp stands for good. One rule for the proposal query and for orient.
 */
function rejectedStandsSql(): string {
  return `dp.status = 'rejected' AND NOT (
                  dp.co_count_at_resolution IS NOT NULL
                  AND dp.co_count_at_resolution > 0
                  AND cs.co_count >= 3 * dp.co_count_at_resolution
                )`;
}

/**
 * SQL: "the mind already took this co_surfacing pair in" (alias `cs`).
 * Accepting a co-surfacing proposal (tools/ritual/tend.ts, accept)
 * leaves three things; the first two are about the pair itself, and either
 * means the pair is done:
 *
 *   - the proposal, status 'accepted', from/to either way round. Retention
 *     never touches an accepted proposal (they are decisions), so it outlives
 *     the co_surfacing row retention prunes 90 days after relation_created.
 *   - a confirmed link of any kind between the two memories, either way round
 *     (keepTendPair, the mind's own mind_link, or a night link they accepted).
 *     Until round 2 (links finding 7) only 'resonates' counted, so a pair they
 *     had linked as 'continues' was offered again and accepting it wrote a
 *     second link. A retracted or declined link is not one: the pair can be
 *     linked again. Shadow rows are the daemon measuring itself and never count.
 *   - a relation between the two entities (the mind names its type). It is
 *     NOT read here: it is about the entities, not the pair, and one relation
 *     would hold back every pair across them (the proximity pass, which is
 *     about entities, does read it). Question for Simon, CS-2.
 *
 * co_surfacing.relation_created = 1 is still read where its row is still
 * there. A new row for a pruned pair has it 0, which is what the rest is for.
 */
export function coSurfaceTakenSql(): string {
  const parts = [
    `cs.relation_created = 1`,
    `EXISTS (
        SELECT 1 FROM daemon_proposals ap
        WHERE ap.status = 'accepted' AND ap.proposal_type IN ('relation', 'resonance')
          AND ((ap.from_obs_id = cs.obs_a_id AND ap.to_obs_id = cs.obs_b_id)
            OR (ap.from_obs_id = cs.obs_b_id AND ap.to_obs_id = cs.obs_a_id))
      )`,
    `EXISTS (
        SELECT 1 FROM memory_links ml
        WHERE ml.status = 'confirmed' AND ml.shadow = false
          AND ml.from_table = 'observations' AND ml.to_table = 'observations'
          AND ((ml.from_id = cs.obs_a_id::text AND ml.to_id = cs.obs_b_id::text)
            OR (ml.from_id = cs.obs_b_id::text AND ml.to_id = cs.obs_a_id::text))
      )`,
  ];
  return `(${parts.join("\n         OR ")})`;
}

/**
 * Orient's patterns line: the strongest pairs across entities that the mind
 * has not taken in. A pair it accepted (or linked itself) is a pattern it
 * already made into a relation or a link, so it is not "emerging"; without
 * this a pruned pair counted again would show as a new pattern at 1x. A
 * rejected pair is a decision too: it is left out unless Gate J has
 * reopened it (rejectedStandsSql), as the proposal query does. A pending or
 * expired pair still shows (nothing was decided).
 */
async function readStrongestCoSurface(env: Env): Promise<StrongestCoSurface[]> {
  const taken = coSurfaceTakenSql();
  const topCoSurface = await dbOf(env).many(`
    SELECT cs.co_count,
           oa.content as content_a, ob.content as content_b,
           ea.name as entity_a_name, eb.name as entity_b_name
    FROM co_surfacing cs
    JOIN observations oa ON cs.obs_a_id = oa.id
    JOIN observations ob ON cs.obs_b_id = ob.id
    JOIN entities ea ON oa.entity_id = ea.id
    JOIN entities eb ON ob.entity_id = eb.id
    WHERE ea.id != eb.id
      AND NOT ${taken}
      AND ${observationLive("oa")} AND ${observationLive("ob")}
      AND NOT EXISTS (
        SELECT 1 FROM daemon_proposals dp
        WHERE dp.proposal_type IN ('relation', 'resonance')
          AND ((dp.from_obs_id = cs.obs_a_id AND dp.to_obs_id = cs.obs_b_id)
            OR (dp.from_obs_id = cs.obs_b_id AND dp.to_obs_id = cs.obs_a_id))
          AND ${rejectedStandsSql()}
      )
    ORDER BY cs.co_count DESC
    LIMIT 5
  `);

  return topCoSurface.map((r) => ({
    obs_a: (r.content_a as string).slice(0, 50),
    obs_b: (r.content_b as string).slice(0, 50),
    count: r.co_count as number,
    entities: [r.entity_a_name as string, r.entity_b_name as string] as [string, string],
  }));
}

