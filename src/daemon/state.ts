/**
 * Daemon state — reads from and writes to the `subconscious` table, plus
 * the tracking surfaces that say "this observation was seen / accessed."
 *
 * Will become the Dreams region's persistence layer post-reshape. Everything
 * here is the metabolism, not the felt verbs.
 */

import type { Env } from "../types";
import { NOVELTY_FLOORS } from "../shared/constants";
import type { HotEntity, RecurringPattern, ContextCluster } from "./warmth";
import type { GraphAnalysis } from "./graph";
import type { StrongestCoSurface } from "./proposals";
import type { BondWarmth } from "./bond-warmth";
import type { StaleThreadSnapshot } from "./stale-threads";
import type { CompassExerciseSnapshot } from "./compass-exercise";
import type { RisenMemory } from "./redolence";
import type { AffectModulation } from "./affect";
import type { DrivesGauge } from "./drives";
import type { Refusal } from "./cite-guard";
import { errClass } from "../shared/err-class";
import { traceCall } from "../shared/call-trace";
import { dbOf, marks } from "../db";

/**
 * Shape of the `subconscious` blob as assembled by `daemon/stages/snapshot.ts`
 * (snapshot, the `state` object). This is the shared contract —
 * keep it in lockstep with that assembly. Fields added after the original
 * blob (2026-07-02 limbic layer onward) are optional because persisted
 * blobs from earlier ticks may lack them, and individual passes can skip.
 */
export interface SubconsciousState {
  /** updated_at of the stored snapshot (set on read, not persisted). */
  as_of?: string | null;
  processed_at?: string;
  /** True when this tick could not read the mood (the affect stream failed): `mood` is then absent, not stale. */
  mood_unavailable?: boolean;
  /** The tick could not read its observation window (or the relations): what is built from it is absent, not stale. */
  observations_unavailable?: boolean;
  relations_unavailable?: boolean;
  hot_entities?: HotEntity[];
  recurring_patterns?: RecurringPattern[];
  mood?: {
    /**
     * Null when the reading names no mood (under three signals, confidence "insufficient"; issue #16). A snapshot
     * written before then holds "insufficient data" here until the next tick: read it through moodWord (daemon/mood.ts).
     */
    dominant: string | null;
    confidence: string;
    /** Legacy field from pre-limbic blobs; the daemon no longer writes it. */
    undercurrent?: string;
    valence?: number | null;
    arousal?: number | null;
    texture?: string | null;
    coverage?: number | null;
  };
  /** Read by nothing yet (round 2, daemon L4). */
  context_clusters?: ContextCluster[];
  central_nodes?: GraphAnalysis["centralNodes"];
  relation_patterns?: GraphAnalysis["relationPatterns"];
  /** Read by nothing yet (daemon L4). Biggest first by the whole cluster; each lists at most 8 of its things. */
  relation_clusters?: GraphAnalysis["relationClusters"];
  /** Read by nothing yet (daemon L4). */
  graph_stats?: {
    total_relations: number;
    unique_relation_types: number;
    connected_entities: number;
  };
  living_surface?: {
    // Null: the tick could not read the count, not "none" (round 2, fix 19). A snapshot from before then holds 0 there.
    pending_proposals: number | null;
    orphan_count: number | null;
    /** Read by nothing yet (daemon L4). Live memories not metabolized, by novelty band; before round 2 it counted the deep too. */
    novelty_distribution: { high: number; medium: number; low: number } | null;
    strongest_co_surface: StrongestCoSurface[];
    bond_warmth?: BondWarmth[];
    identity_hunt_proposed?: number;
    stale_threads?: StaleThreadSnapshot | null;
    compass_exercise?: CompassExerciseSnapshot | null;
    risen_from_the_deep?: RisenMemory[];
    weather_front?: { kind: "heavy" | "bright"; days: number; avg_valence: number } | null;
    /** Days (YYYY-MM-DD, newest first) the front_coverage floor left out of the front; [] with the switch off; null if not read. */
    weather_front_left_out?: string[] | null;
    modulation?: AffectModulation;
    /** Read by nothing yet (daemon L4): startles of the last 48 hours not acknowledged. */
    unacked_startles?: number | null;
    /**
     * Drive gauge (DRIVE-LAYER-SPEC §1.3). Absent when the pass didn't run
     * (failed); `{ drives: [], note: 'no drives walked in yet' }` when
     * unseeded — honest, not absent.
     */
    drives?: DrivesGauge;
    /**
     * Passes that failed in the last 24h (daemon/tick-pass.ts runPass), newest
     * first. Absent in snapshots from before review item 4. refused is the
     * cite guard's refusal when that was why (daemon/cite-guard.ts); absent
     * on any other failure, and on entries kept before it was recorded.
     */
    failed_passes?: Array<{ pass: string; ms: number; at: string; refused?: Refusal }>;
  };
}

export async function getSubconsciousState(env: Env): Promise<SubconsciousState | null> {
  try {
    const result = await dbOf(env).one("SELECT data, updated_at FROM subconscious WHERE state_type = 'daemon' ORDER BY updated_at DESC LIMIT 1");
    if (result?.data) {
      const state = JSON.parse(result.data as string) as SubconsciousState;
      // When the daemon last wrote this. Readers must say how old it is:
      // with the machine dark, this row is the last tick, not now.
      const ts = result.updated_at as unknown;
      state.as_of = ts instanceof Date ? ts.toISOString() : ts ? String(ts) : null;
      return state;
    }
  } catch {
    // Subconscious not available
  }
  return null;
}

/**
 * The pairs of one surface read, each once, smaller id first: [a, b] with
 * a < b. An id shown twice, or a pair named twice, is one pair.
 */
export function coSurfacingPairs(obsIds: number[]): Array<[number, number]> {
  const ids = [...new Set(obsIds.map(Number))].filter(Number.isFinite).sort((x, y) => x - y);
  const pairs: Array<[number, number]> = [];
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) pairs.push([ids[i], ids[j]]);
  }
  return pairs;
}

/** tool_log.err of a call whose co-surfacing was not counted: this, then the error's class. */
export const CO_SURFACING_TRACE = "co_surfacing:";

/**
 * Every pair of one surface read in one statement. The count it adds to is
 * the row's own, co_surfacing.co_count. Left bare (co_count + 1), Postgres
 * cannot tell the row's co_count from EXCLUDED's and refuses the whole
 * statement (42702, column reference is ambiguous) before it looks at a
 * row, so not even a new pair is written. SQLite took the bare name, so the
 * upsert worked on D1 and failed on every read from the move to Postgres
 * (2.0.0, 22 Mar 2026) until this. A pair whose memory is gone by the time
 * it is written is left out, so it cannot fail the others.
 */
export const CO_SURFACING_UPSERT = `
  INSERT INTO co_surfacing (obs_a_id, obs_b_id, co_count, last_co_surfaced)
  SELECT p.a, p.b, 1, NOW()
  FROM unnest($1::int[], $2::int[]) AS p(a, b)
  WHERE EXISTS (SELECT 1 FROM observations o WHERE o.id = p.a)
    AND EXISTS (SELECT 1 FROM observations o WHERE o.id = p.b)
  ON CONFLICT (obs_a_id, obs_b_id) DO UPDATE SET
    co_count = co_surfacing.co_count + 1,
    last_co_surfaced = NOW()
`;

/**
 * Record co-surfacing pairs — when multiple observations surface together,
 * we strengthen the implicit link between them. Daemon uses this signal to
 * propose new relations.
 *
 * Never throws: the read that surfaced them is answered either way. A
 * failure is loud: one server log line naming the mind, how many pairs
 * went uncounted and the error's class (never its words), and the tool
 * call that surfaced them is logged with the trace co_surfacing:<class>
 * (shared/call-trace.ts), which mind_health shows for a day.
 */
export async function recordCoSurfacing(env: Env, obsIds: number[]): Promise<void> {
  const pairs = coSurfacingPairs(obsIds);
  if (pairs.length === 0) return;
  try {
    await dbOf(env).exec(CO_SURFACING_UPSERT, [pairs.map(([a]) => a), pairs.map(([, b]) => b)]);
  } catch (e) {
    // Sole input to relation proposals and consolidation clustering: a
    // failure here starves both, and one logged per pair went unread from
    // March to October. Once per read, and where the mind can see it.
    const cls = errClass(e);
    console.error(`[co-surfacing] ${env.MIND_TENANT_SLUG ?? "?"}: ${pairs.length} pair${pairs.length === 1 ? "" : "s"} not counted (${cls})`);
    traceCall(`${CO_SURFACING_TRACE}${cls}`);
  }
}

/**
 * Update surface tracking — marks when things surface, decays novelty.
 * Critical: uses `GREATEST` (Postgres) not `MAX(a,b)` (SQLite). See C1 fix
 * notes in MIND_RESHAPE_PLAN.md — this was silently broken for 50 days.
 */
export async function updateSurfaceTracking(env: Env, obsIds: number[]): Promise<void> {
  if (obsIds.length > 0) {
    try {
      const changed = await dbOf(env).exec(`
        UPDATE observations
        SET last_surfaced_at = NOW(),
            surface_count = COALESCE(surface_count, 0) + 1,
            novelty_score = GREATEST(
              CASE weight WHEN 'heavy' THEN ${NOVELTY_FLOORS.heavy} WHEN 'medium' THEN ${NOVELTY_FLOORS.medium} ELSE ${NOVELTY_FLOORS.light} END,
              COALESCE(novelty_score, 1.0) - 0.1
            )
        WHERE id IN (${marks(obsIds.length)})
      `, obsIds);
      // The rows it changed are the truth about what was touched.
      if (changed !== obsIds.length) {
        console.error(`updateSurfaceTracking: observations update touched ${changed}/${obsIds.length} rows (ids: ${obsIds.join(",")})`);
      }
    } catch (e) {
      // This exact UPDATE was silently broken for 50 days once (GREATEST vs
      // MAX). The mind must never go static silently — log loudly, don't
      // kill the tick.
      console.error(`updateSurfaceTracking: observations update failed (${obsIds.length} ids): ${e instanceof Error ? e.message : e}`);
    }
  }
}

/**
 * Record access tracking — separate from surfacing. Surfaces are autonomous
 * rotation; accesses are intentional: opening a memory by id and sitting with
 * it. Being shown in a list (search, thread back) is not an access (Simon,
 * 25 Oct 2026).
 */
export async function recordAccessTracking(env: Env, obsIds: number[]): Promise<void> {
  if (obsIds.length > 0) {
    try {
      await dbOf(env).exec(`
        UPDATE observations
        SET access_count = COALESCE(access_count, 0) + 1,
            last_accessed_at = NOW()
        WHERE id IN (${marks(obsIds.length)})
      `, obsIds);
    } catch (e) {
      // Feeds the forgetting engine — silent failure here means memories
      // decay as "unaccessed" while being read daily. Log loudly.
      console.error(`recordAccessTracking: observations update failed (${obsIds.length} ids): ${e instanceof Error ? e.message : e}`);
    }
  }
}

