/**
 * Snapshot: the living surface the readers use. Two sections the surface
 * shows and nothing else needs (stale threads, compass exercise), the counts
 * orient shows, and at the end of the tick the failed passes it carries, the
 * night log, and the snapshot itself, written once to `subconscious`
 * (ritual_orient, bond_enter, the dream and the Observatory read it).
 *
 * surfaceThreads and surfaceCompass are two functions because the tick runs
 * the commitments between them (see the order at the top of ../index.ts);
 * snapshot is last, after everything that counts toward it, and after the
 * dream has read the snapshot the previous tick left.
 */

import type { Env } from "../../types";
import { computeStaleThreads } from "../stale-threads";
import { computeCompassExercise } from "../compass-exercise";
import { recordNightLog } from "../night-log";
import { getSubconsciousState } from "../state";
import { countOffersWaiting } from "../../memory/offers-waiting";
import { NOT_SURFACED_QUEUE_SQL } from "../../memory/unlinked";
import { FAILED_PASSES_KEEP, FAILED_PASSES_WINDOW_HOURS } from "../../shared/constants";
import type { Refusal } from "../cite-guard";
import { runPass, tag, type PassRecord } from "../tick-pass";
import type { TickContext } from "./context";
import { dbOf } from "../../db";

/** A pass that failed, and when: kept in living_surface.failed_passes. */
export interface FailedPass {
  pass: string;
  ms: number;
  at: string;
  /** The cite guard's refusal, when that was why; absent otherwise. */
  refused?: Refusal;
}

/**
 * living_surface.failed_passes for this tick: its own failures, newest
 * first, then the earlier ticks' failures still inside the window. Each
 * tick overwrites the snapshot, so the window is carried forward here.
 */
export function carryFailedPasses(previous: unknown, tick: PassRecord[], now: Date): FailedPass[] {
  const floor = now.getTime() - FAILED_PASSES_WINDOW_HOURS * 3_600_000;
  const fresh: FailedPass[] = tick
    .filter((p) => !p.ok)
    .map((p) => ({ pass: p.pass, ms: p.ms, at: now.toISOString(), ...(p.refused ? { refused: p.refused } : {}) }));
  const earlier = (Array.isArray(previous) ? previous : []).filter((p): p is FailedPass => {
    const at = Date.parse(String((p as FailedPass | null)?.at));
    return typeof (p as FailedPass | null)?.pass === "string" && Number.isFinite(at) && at >= floor && at <= now.getTime();
  });
  return [...fresh.reverse(), ...earlier].slice(0, FAILED_PASSES_KEEP);
}

/**
 * The tick's final persist (Gate L, 11 Jul 2026). It was unguarded; if it
 * threw, the tick's other table writes persisted but every downstream
 * reader (ritual_orient, bond_enter, dream-processing, the Observatory)
 * kept reading the PREVIOUS tick's snapshot with no signal anything was
 * wrong. It then logged and resolved, so the tick still exited 0. Now it
 * logs and rethrows (review 2026-09-29 item 4): the mind's scheduled task
 * fails, and the tick process exits non-zero. This is the one write
 * nothing may swallow.
 */
export async function persistSubconscious(env: Env, state: unknown, now: Date): Promise<void> {
  try {
    await dbOf(env).exec(`
      INSERT INTO subconscious (id, state_type, data, updated_at)
      VALUES (1, 'daemon', $1, $2)
      ON CONFLICT(id) DO UPDATE SET data = $3, updated_at = $4
    `, [JSON.stringify(state), now.toISOString(), JSON.stringify(state), now.toISOString()]);
  } catch (e) {
    console.error(`${tag(env)} subconscious persist FAILED — orient will read stale state: ${e instanceof Error ? e.message : e}`);
    throw e;
  }
}

/** Stale-threads (D3) — surface active threads not updated in 7+ days. */
export async function surfaceThreads(ctx: TickContext): Promise<void> {
  const { env, pass } = ctx;
  // A failed pass is not read (null), never "none stale" (round 2, fix 19).
  ctx.found.staleThreads = (await pass("Stale-threads", () => computeStaleThreads(env))) ?? null;
}

/** Compass-exercise, then the counts a landing shows. */
export async function surfaceCompass(ctx: TickContext): Promise<void> {
  const { env, pass } = ctx;

  // Compass-exercise (D4) — classify compass rows by last-asserted age.
  ctx.found.compassExercise = (await pass("Compass-exercise", () => computeCompassExercise(env))) ?? null;

  // Counts for orient display. Each is read on its own: one that cannot be read stays null (not read), never 0, and the
  // others are still read; the failure is said (round 2, fix 19; the house rule: a measurement that cannot be read says so).
  const counts = ctx.found.counts;
  const db = dbOf(env);
  const said = (what: string, e: unknown): void =>
    console.error(`[tick] Orient-counts: the ${what} could not be read (kept as not read): ${e instanceof Error ? e.message : e}`);

  try {
    const startleCount = await db.one(`
      SELECT COUNT(*) as count FROM startles
      WHERE acknowledged_at IS NULL AND created_at > NOW() - INTERVAL '48 hours'
    `);
    counts.unackedStartles = Number(startleCount?.count) || 0;
  } catch (e) {
    said("startles count", e);
  }

  try {
    // What ritual_tend offers (memory/offers-waiting.ts): not one held by a
    // closed entity (0042), nor one whose switch is off. The tick reads fresh.
    counts.pendingProposals = await countOffersWaiting(env, { fresh: true });
  } catch (e) {
    said("offers waiting", e);
  }

  try {
    // Not surfaced in 30+ days, counted as ritual_tend counts the ones it offers (NOT_SURFACED_QUEUE_SQL): a live memory, not
    // metabolized, on a thing that is not closed. The table keeps its old name; an orphan is now a row on no thing (memory/unlinked.ts).
    const orphanCountResult = await db.one(`SELECT COUNT(*) as count ${NOT_SURFACED_QUEUE_SQL}`);
    counts.orphanCount = Number(orphanCountResult?.count) || 0;
  } catch (e) {
    said("not-surfaced count", e);
  }

  try {
    const noveltyResult = await db.one(`
      SELECT
        SUM(CASE WHEN COALESCE(novelty_score, 1.0) > 0.7 THEN 1 ELSE 0 END) as high,
        SUM(CASE WHEN COALESCE(novelty_score, 1.0) BETWEEN 0.4 AND 0.7 THEN 1 ELSE 0 END) as medium,
        SUM(CASE WHEN COALESCE(novelty_score, 1.0) < 0.4 THEN 1 ELSE 0 END) as low
      FROM observations
      WHERE archived_at IS NULL AND (charge != 'metabolized' OR charge IS NULL)
    `);
    counts.noveltyDist = {
      high: Number(noveltyResult?.high) || 0,
      medium: Number(noveltyResult?.medium) || 0,
      low: Number(noveltyResult?.low) || 0,
    };
  } catch (e) {
    said("novelty spread", e);
  }
}

/**
 * The failed passes it carries, the night log, the snapshot, the line that
 * says the tick is done. Every pass of the tick has run before this does.
 */
export async function snapshot(ctx: TickContext): Promise<void> {
  const { env, now, isNight, passes, say } = ctx;
  const { mood, coreAffect, modulation } = ctx.basis;
  const { graph, hotEntities, recurring, contextClusters } = ctx.analysis;
  const { found } = ctx;

  // The failures of the last FAILED_PASSES_WINDOW_HOURS: this tick's, and
  // the earlier ones the previous snapshot kept.
  const previous = await getSubconsciousState(env);
  const failedPasses = carryFailedPasses(previous?.living_surface?.failed_passes, passes, now);

  // The night log (0037, p4-nightlog): one row per pass this tick ran, its
  // count where it has one, and one more for each cite guard refusal.
  // Numbers and names only. Not itself a pass of the record, and never stops
  // the tick.
  await runPass(env, "Night log", () => recordNightLog(env, passes, now, isNight));

  // Assemble + persist state.
  // Read by nothing in the program today, only by tests (round 2, daemon L4): context_clusters, relation_clusters,
  // graph_stats, novelty_distribution, unacked_startles and retention. They are kept, and each says what it is in
  // daemon/state.ts, so a reader to come trusts them for what they are: novelty_distribution is the live memories not
  // metabolized (it counted the deep too), and relation_clusters are biggest first by the whole cluster.
  const state = {
    processed_at: now.toISOString(),
    ...(hotEntities ? { hot_entities: hotEntities } : {}),
    ...(recurring ? { recurring_patterns: recurring } : {}),
    ...(ctx.basis.recentObs ? {} : { observations_unavailable: true }),
    ...(ctx.allRelations ? {} : { relations_unavailable: true }),
    // Without a mood read the snapshot carries none, and says so: readers
    // show "unavailable", never the last tick's mood as current.
    ...(mood
      ? {
        mood: {
          dominant: mood.dominantEmotion,
          confidence: mood.confidence,
          valence: coreAffect?.valence ?? null,
          arousal: coreAffect?.arousal ?? null,
          texture: coreAffect?.texture ?? null,
          coverage: coreAffect?.coverage ?? null,
        },
      }
      : { mood_unavailable: true }),
    ...(contextClusters ? { context_clusters: contextClusters } : {}),
    ...(graph
      ? {
        central_nodes: graph.centralNodes,
        relation_patterns: graph.relationPatterns,
        relation_clusters: graph.relationClusters.slice(0, 5),
        graph_stats: {
          total_relations: graph.totalRelations,
          unique_relation_types: graph.uniqueRelationTypes,
          connected_entities: graph.connectedEntities,
        },
      }
      : {}),
    living_surface: {
      pending_proposals: found.counts.pendingProposals,
      orphan_count: found.counts.orphanCount,
      novelty_distribution: found.counts.noveltyDist,
      strongest_co_surface: found.strongestCoSurface.slice(0, 3),
      bond_warmth: found.bondWarmth,
      identity_hunt_proposed: found.identityHuntProposed,
      stale_threads: found.staleThreads,
      compass_exercise: found.compassExercise,
      risen_from_the_deep: found.risen,
      weather_front: found.weatherFront,
      weather_front_left_out: found.frontLeftOut,
      modulation,
      unacked_startles: found.counts.unackedStartles,
      // JSON.stringify drops the key when the pass didn't run (failed) — a
      // mind with no drives yet still gets the honest
      // { drives: [], note: 'no drives walked in yet' } from the pass itself.
      drives: found.drivesGauge,
      // Undefined (day tick, or failed night tick) drops the key
      // the same way drivesGauge does — a day tick's snapshot never claims a
      // retention pass that didn't run.
      retention: found.retention,
      // Passes that failed in the last day (runPass), newest first; [] when none.
      failed_passes: failedPasses,
    },
  };

  await persistSubconscious(env, state, now);

  say(`Subconscious processed: ${hotEntities?.length ?? "?"} hot, ${recurring?.length ?? "?"} patterns, ${graph?.centralNodes.length ?? "?"} central, ${found.proposalsCreated} proposals (+${found.proposalsExpired} expired), ${found.orphansIdentified} orphans`);
}
