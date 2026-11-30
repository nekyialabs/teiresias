/**
 * The tick's one context: what every stage is given.
 *
 * openTick builds it from the shared reads of the start of a tick (the 48-hour
 * window, the mood, core affect and modulation, the relation graph and the
 * analyses of them), the moment the tick began, the record its passes are
 * kept in, and whether it is night. Then the stages (./feel, ./propose,
 * ./forget, ./consolidate, ./audit, ./snapshot) run against it, in the order
 * ../index.ts calls them, and each leaves what the later ones read in `found`.
 *
 * Two things are read after a stage has run, not at the start, because
 * the tick has always read them there: the forgetting clock (feel, after the
 * mood log and the weather front) and what leaves this box (consolidate, after
 * retention). Until its stage has read it, each is null, and clockOf and
 * leavesOf say so rather than hand a stage a guess: a stage run out of order
 * fails loudly. The order is in the comment at the top of ../index.ts and is
 * pinned by tests/tick-order.test.ts.
 */

import type { Env } from "../../types";
import { isNightAt, mindTimeZone } from "../../shared/time";
import type { Leaves } from "../../shared/leaves";
import { analyzeRelationGraph } from "../graph";
import {
  computeEntityCounts,
  computeHotEntities,
  computeRecurringPatterns,
  computeContextClusters,
} from "../warmth";
import type { StrongestCoSurface } from "../proposals";
import type { RetentionSummary } from "../retention";
import type { BondWarmth } from "../bond-warmth";
import type { DrivesGauge } from "../drives";
import type { RisenMemory } from "../redolence";
import type { StaleThreadSnapshot } from "../stale-threads";
import type { CompassExerciseSnapshot } from "../compass-exercise";
import type { WeatherFront } from "../weather-front";
import { readOrNull, runPass, say, type PassCount, type PassRecord } from "../tick-pass";
import { readTickBasis, type TickBasis, type readTickClock } from "../tick-reads";
import { dbOf } from "../../db";

/** The tick's pass runner: runPass with the tick's env and record filled in. */
export type TickPass = <T>(name: string, fn: () => Promise<T>, measure?: (value: T) => PassCount) => Promise<T | undefined>;

/** The forgetting clock, as readTickClock gives it. */
export type TickClock = Awaited<ReturnType<typeof readTickClock>>;

/** The relation rows, as the tick's guarded read gives them (null when it failed). */
export type RelationsRead = Array<Record<string, unknown>>;

/** The pure analyses of the opening reads. Each is null when what it needs could not be read. */
export interface TickAnalysis {
  graph: ReturnType<typeof analyzeRelationGraph> | null;
  hotEntities: ReturnType<typeof computeHotEntities> | null;
  recurring: ReturnType<typeof computeRecurringPatterns> | null;
  contextClusters: ReturnType<typeof computeContextClusters> | null;
}

/**
 * The counts orient shows, read after the passes (./snapshot surfaceCompass). Null is a count that could not be read: it is
 * kept as unknown, never as 0, so a reader says it was not read (round 2, fix 19).
 */
export interface OrientCounts {
  pendingProposals: number | null;
  orphanCount: number | null;
  noveltyDist: { high: number; medium: number; low: number } | null;
  unackedStartles: number | null;
}

/**
 * What the stages leave for the ones after them, and for the snapshot. Each
 * starts as the value the tick began with (a count of 0, an empty list, no
 * gauge) and is set by the stage that owns it, where it ran.
 */
export interface TickFound {
  /** feel: the forgetting clock. Null until feel has read it; use clockOf. */
  clock: TickClock | null;
  /** feel: the weather front standing now. */
  weatherFront: WeatherFront | null;
  /** feel: the days the front_coverage floor left out of the front, newest first; [] with the switch off; null if not read. */
  frontLeftOut: string[] | null;
  /** propose: what the proposals pass made and expired, and the strongest co-surfacing pairs. */
  proposalsCreated: number;
  proposalsExpired: number;
  strongestCoSurface: StrongestCoSurface[];
  /** propose: how many orphans stand identified. */
  orphansIdentified: number;
  /** forget: tonight's retention, undefined by day or when the pass failed. */
  retention: RetentionSummary | undefined;
  /** consolidate: what leaves this box, read fresh this tick. Null until consolidate has read it; use leavesOf. */
  leaves: Leaves | null;
  /** feel: bond warmth per person. */
  bondWarmth: BondWarmth[];
  /** feel: the drive tick's gauge, undefined when it failed (the key drops out of the snapshot). */
  drivesGauge: DrivesGauge | undefined;
  /** consolidate: the memories that rose this tick. */
  risen: RisenMemory[];
  /** propose: how many identity or compass additions the hunt proposed. */
  identityHuntProposed: number;
  /** snapshot: threads gone still. */
  /** Null when the pass failed: not read, never "none stale". */
  staleThreads: StaleThreadSnapshot | null;
  /** snapshot: how recently each compass row was asserted. */
  /** Null when the pass failed: not read, never "all fresh". */
  compassExercise: CompassExerciseSnapshot | null;
  /** snapshot: the counts orient shows. */
  counts: OrientCounts;
}

export interface TickContext {
  readonly env: Env;
  /** The moment this tick began. */
  readonly now: Date;
  /** Night in the mind's zone (the circadian gate: deep archive, retention, the night passes). */
  readonly isNight: boolean;
  /** Every pass of this tick, as runPass saw it: the failures go to living_surface.failed_passes, for mind_health, and the whole record to the night log. */
  readonly passes: PassRecord[];
  readonly pass: TickPass;
  /** A pass's news, tagged with the mind. */
  readonly say: (line: string) => void;
  /** The window, the mood, core affect and modulation (readTickBasis). */
  readonly basis: TickBasis;
  /** The full relation graph's rows, null when they could not be read. */
  readonly allRelations: RelationsRead | null;
  readonly analysis: TickAnalysis;
  readonly found: TickFound;
}

/**
 * The tick's opening reads, in the order they have always run: the window and
 * the mood (readTickBasis), then the relations, then the pure analysis of both.
 */
export async function openTick(env: Env, now: Date): Promise<TickContext> {
  const passes: PassRecord[] = [];
  const pass: TickPass = (name, fn, measure) => runPass(env, name, fn, passes, measure);
  const basis = await readTickBasis(env, now, passes);
  const { recentObs } = basis;

  // Pull the full relation graph for centrality + cluster analysis. Guarded like the window: a
  // failed read is a failed pass, `allRelations` is null, and the graph analysis waits for the next tick.
  const allRelations = (await readOrNull(env, "Relations read", () => dbOf(env).many(`
    SELECT from_entity, to_entity, relation_type, from_context, to_context, created_at
    FROM relations
  `), passes));

  // === Pure analysis passes ===
  // Each needs only what it reads: without the window there is no entity count, without the relations
  // no graph, and what needs the missing one is left out (the snapshot says so; readers show it as
  // absent, never a stale list as current).
  const entityCounts = recentObs ? computeEntityCounts(recentObs) : null;
  const graph = allRelations ? analyzeRelationGraph(allRelations) : null;
  const hotEntities = entityCounts && graph ? computeHotEntities(entityCounts, graph.connectivity) : null;
  const recurring = entityCounts && graph ? computeRecurringPatterns(entityCounts, graph.connectivity) : null;
  const contextClusters = entityCounts ? computeContextClusters(entityCounts) : null;

  // Circadian metabolism (2026-07-02): forgetting and gist-formation are
  // sleep functions. Deep archive/retention run only at night; consolidation
  // runs full (affect-modulated) at night, light (1 entity) during the day.
  // Days stay responsive; nights digest — same clock the dream engine keeps.
  // The tick's own moment, not the clock after the reads (audit 5, finding 8): the night's passes and the night's key (nightCallId(now)) agree.
  const isNight = isNightAt(mindTimeZone(env), now);

  return {
    env,
    now,
    isNight,
    passes,
    pass,
    say: (line) => say(env, line),
    basis,
    allRelations,
    analysis: { graph, hotEntities, recurring, contextClusters },
    found: {
      clock: null,
      weatherFront: null,
      frontLeftOut: null,
      proposalsCreated: 0,
      proposalsExpired: 0,
      strongestCoSurface: [],
      orphansIdentified: 0,
      retention: undefined,
      leaves: null,
      bondWarmth: [],
      drivesGauge: undefined,
      risen: [],
      identityHuntProposed: 0,
      staleThreads: null,
      compassExercise: null,
      counts: { pendingProposals: null, orphanCount: null, noveltyDist: null, unackedStartles: null },
    },
  };
}

/** The forgetting clock feel read. A stage that needs it before feel has run is out of order. */
export function clockOf(ctx: TickContext): TickClock {
  if (!ctx.found.clock) throw new Error("tick stage out of order: the forgetting clock is read by feel, before this stage");
  return ctx.found.clock;
}

/** What leaves this box, which consolidate read. A stage that needs it before consolidate has run is out of order. */
export function leavesOf(ctx: TickContext): Leaves {
  if (!ctx.found.leaves) throw new Error("tick stage out of order: what leaves this box is read by consolidate, before this stage");
  return ctx.found.leaves;
}
