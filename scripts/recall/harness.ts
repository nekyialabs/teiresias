/**
 * The harness: make a life, load it into a throwaway database, ask it every question under every parameter set, and
 * count. Everything that is a number is computed by metrics.ts and gate-eval.ts from plain lists; this file is the
 * wiring (and the only part that needs a database).
 *
 * One run is deterministic in everything but the clock: the life is, the stand-in vectors are, the database is a
 * fresh one. Latency is wall time and varies; every other number is the same on a re-run with the same seed, the
 * same commit and the same embedder (the stand-in).
 */

import { execFileSync } from "node:child_process";

import { generateGrowth, generateLife, QUERY_KINDS, type Life, type LifeMemory, type LifeQuery, type LifeSize } from "./life";
import { startPglite, startRealPostgres, type Backend, type BackendKind } from "./backend";
import { makeEmbedder, type EmbedCounts, type EmbedderKind } from "./embed";
import { evaluateGate, numericParameters, summarizeGate, type GateSummary } from "./gate-eval";
import { loadLife, loadMemories, type Loaded } from "./load";
import { summarizeByKind, summarize, recallAtK, type Outcome, type Summary } from "./metrics";
import { DEFAULT_GRID, fusedKey, searchKey, type ParamSet } from "./params";
import {
  matchKeyIndex, rankedKeys, runFused, runMindSearch, withScoring, type FusedRun, type SearchRun,
} from "./search-run";
import { CUE_GATE_DEFAULTS } from "../../src/shared/cue-gate";
import { runCue, type CueResult } from "./cue-run";

export interface DriftOptions {
  sessions: number;
  /** New memories written in each session. */
  perSession: number;
  /** The final recall@3 may fall to this share of the first before it counts as a collapse. */
  tolerance: number;
}

export const DEFAULT_DRIFT: DriftOptions = { sessions: 8, perSession: 40, tolerance: 0.85 };

export interface HarnessOptions {
  seed: number;
  size: LifeSize;
  backend: BackendKind;
  pgBin?: string;
  embedder: EmbedderKind;
  grid?: readonly ParamSet[];
  drift?: DriftOptions | false;
  /** Also run the real cue path (src/shared/cue.ts cueFor) on every question, with the embedder on and with it off. */
  cue?: boolean;
  /**
   * The cast experiment (implies cue): the life also holds generic rows and routine journals (life.ts addGenerics), the night
   * pass makes the hubs, and the cue is run before and after each change to its cast, and with both together.
   */
  cast?: boolean;
  /** The life also holds the everyday-words rows and questions (life.ts addEveryday), after everything else. Implies cue. */
  everyday?: boolean;
  /**
   * The rare-word pass (implies cue and everyday, and holds generics as cast does): the night pass makes the hubs, and the cue is run
   * as it was, with each of its two changes alone, and with both (cue-run.ts RARE_VARIANTS).
   */
  rare?: boolean;
  /**
   * The passages experiment (implies cue): the life also holds long journals, one sentence of each answering a question (life.ts addLong), the
   * night pass makes their passages, and the cue is run with passages off ("before") and on ("after"). Combined with `rare`, the rare-word
   * variants run after the passages were made.
   */
  long?: boolean;
  /** For the plain cue run: put the cue back to how it was before one of the two changes (the "before" of a before-and-after). */
  cueSwitches?: { rareUncommon?: boolean; gateWeighed?: boolean };
  /** For a sweep of the cast experiment: the neighbours a hub is taken over, and lambda, instead of the house's. */
  hubK?: number;
  hubLambda?: number;
  log?: (line: string) => void;
}

export interface CloseConnected {
  /** Questions with an answer: how many had a Closest block, and how often its first line answered. */
  closestBlock: number | null;
  closestTop1: number | null;
  closestAny: number | null;
  /** Questions where an answer was shown and had linked partners not shown: how often Connected brought one. */
  connectedN: number;
  connectedRate: number | null;
}

export interface SetResult {
  name: string;
  description: string;
  params: ParamSet;
  /** The whole mind_search call. */
  search: { byKind: Record<string, Summary>; extras: CloseConnected; queryEmbedTexts: number };
  /** The fused candidates the search starts from. */
  fused: { byKind: Record<string, Summary>; queryEmbedTexts: number };
  /** The cue gate on those candidates. */
  gate: { overall: GateSummary; byKind: Record<string, GateSummary>; parameters: Record<string, number> };
}

export interface DriftPoint {
  session: number;
  memories: number;
  recall1: number | null;
  recall3: number | null;
  mrr: number | null;
  /** Of three of this session's own new memories asked for by name, the share found in the top 3. */
  freshRecall3: number | null;
}

export interface DriftResult {
  options: DriftOptions;
  points: DriftPoint[];
  /** The early question set that was asked each time (kinds with an answer, no temporal). */
  questions: number;
  collapsed: boolean;
  /** Final recall@3 over the first, or null if the first was 0. */
  retained: number | null;
}

export interface HarnessResult {
  meta: {
    seed: number;
    size: LifeSize;
    commit: string;
    dirty: boolean;
    node: string;
    platform: string;
    backend: string;
    embedder: EmbedderKind;
    caveat: string;
    /** Document embedding done to load the life. */
    load: EmbedCounts;
    life: {
      memories: number; observations: number; journals: number; entities: number; links: number; threads: number;
      superseded: number; archived: number; expired: number; twins: number; days: number;
      queries: number; queriesByKind: Record<string, number>; dropped: string[];
    };
    notReached: string[];
  };
  sets: SetResult[];
  /** The cue as the endpoint runs it (cue-run.ts), when asked for. */
  cue?: CueResult;
  drift?: DriftResult;
}

export const NOT_REACHED = [
  "Entities, happenings, images, open threads and spine lines are in the text mind_search returns but are not scored: a life has no happenings or images, and entity and thread vectors are present as company only.",
  "The lesson line (a life has no lessons) and the date, how-known and entity filters are not exercised.",
  "Search has no lexical-only path (every query makes one embedding call), so 'embedding calls avoided' cannot be measured yet; the report counts calls made.",
  "Mood tinting is not exercised (a life has no mood state); the composite runs without it.",
];

function gitInfo(): { commit: string; dirty: boolean } {
  try {
    const commit = execFileSync("git", ["rev-parse", "--short=12", "HEAD"], { encoding: "utf8", windowsHide: true }).trim();
    const dirty = execFileSync("git", ["status", "--porcelain"], { encoding: "utf8", windowsHide: true }).trim().length > 0;
    return { commit, dirty };
  } catch {
    return { commit: "unknown", dirty: false };
  }
}

const rate = (num: number, den: number): number | null => (den ? num / den : null);

function describeLife(life: Life): HarnessResult["meta"]["life"] {
  const byKind: Record<string, number> = {};
  for (const k of QUERY_KINDS) byKind[k] = life.queries.filter((q) => q.kind === k).length;
  return {
    memories: life.memories.length,
    observations: life.memories.filter((m) => m.kind === "observation").length,
    journals: life.memories.filter((m) => m.kind === "journal").length,
    entities: life.entities.length, links: life.links.length, threads: life.threads.length,
    superseded: life.memories.filter((m) => m.supersededBy).length,
    archived: life.memories.filter((m) => m.archived).length,
    expired: life.memories.filter((m) => m.expired).length,
    twins: life.memories.filter((m) => m.role === "twin").length,
    days: life.days, queries: life.queries.length, queriesByKind: byKind, dropped: life.dropped,
  };
}

function toOutcome(q: LifeQuery, ranked: string[], ms: number): Outcome {
  return { id: q.id, kind: q.kind, ranked, relevant: q.relevant, wrong: q.wrong, ms };
}

function extrasOf(runs: readonly SearchRun[]): CloseConnected {
  const answerable = runs.filter((r) => r.query.relevant.length > 0);
  const withBlock = answerable.filter((r) => r.parsed.closest.length > 0);
  const closestTop1 = withBlock.filter((r) => r.query.relevant.includes(r.parsed.closest[0])).length;
  const closestAny = withBlock.filter((r) => r.parsed.closest.some((k) => r.query.relevant.includes(k))).length;
  // Connected: an answer was shown, and it has partners that were not shown too.
  const eligible = answerable.filter((r) => {
    if (!r.parsed.memories.some((k) => r.query.relevant.includes(k))) return false;
    return r.query.partners.some((k) => !r.parsed.memories.includes(k));
  });
  const brought = eligible.filter((r) => r.query.partners.some((k) => !r.parsed.memories.includes(k) && r.parsed.connected.includes(k))).length;
  return {
    closestBlock: rate(withBlock.length, answerable.length),
    closestTop1: rate(closestTop1, withBlock.length),
    closestAny: rate(closestAny, withBlock.length),
    connectedN: eligible.length,
    connectedRate: rate(brought, eligible.length),
  };
}

export async function runHarness(opts: HarnessOptions): Promise<HarnessResult> {
  const log = opts.log ?? (() => undefined);
  const grid = opts.grid ?? DEFAULT_GRID;
  const life = generateLife(opts.seed, opts.size, { generics: !!(opts.cast || opts.rare), everyday: !!(opts.everyday || opts.rare), long: !!opts.long });
  log(`life: ${life.memories.length} memories, ${life.queries.length} questions (seed ${opts.seed}, ${opts.size})`);

  const embedder = makeEmbedder(opts.embedder);
  let backend: Backend | null = null;
  let uninstall: (() => void) | null = null;
  try {
    if (opts.backend === "pg") {
      const bin = opts.pgBin ?? process.env.TEIRESIAS_PG_BIN;
      if (!bin) throw new Error("--db pg needs a Postgres bundle: set TEIRESIAS_PG_BIN or pass --pg-bin <folder with postgres, initdb, pg_ctl>.");
      log(`starting a temp Postgres from ${bin}`);
      backend = await startRealPostgres(bin);
    } else {
      backend = await startPglite();
    }
    const env = backend.env;
    uninstall = embedder.install(env);
    log(`database: ${backend.description}`);

    const started = performance.now();
    const loaded: Loaded = await loadLife(env, life);
    const load = embedder.counts();
    log(`loaded in ${((performance.now() - started) / 1000).toFixed(1)} s (${load.documentTexts} texts embedded)`);

    const byMatchKey = matchKeyIndex(life.memories);
    const keyOf = (vectorId: string): string | undefined => loaded.keyOfVectorId.get(vectorId);
    const queries = life.queries;
    const queryTexts = (): number => embedder.counts().queryTexts;

    // One throwaway search so the first timed one does not carry the cost of warming the pool and the plans.
    embedder.reset();
    await runMindSearch(env, queries[0], byMatchKey, queryTexts);

    // Each distinct setting is run once, however many named sets share it.
    const searchRuns = new Map<string, { runs: SearchRun[]; embeds: number }>();
    const fusedRuns = new Map<string, { runs: Map<string, FusedRun>; embeds: number }>();
    for (const set of grid) {
      const sk = searchKey(set);
      if (!searchRuns.has(sk)) {
        embedder.reset();
        const runs: SearchRun[] = [];
        await withScoring(set.scoring, async () => {
          for (const q of queries) runs.push(await runMindSearch(env, q, byMatchKey, queryTexts));
        });
        searchRuns.set(sk, { runs, embeds: embedder.counts().queryTexts });
        log(`mind_search under ${sk}: ${runs.length} questions`);
      }
      const fk = fusedKey(set);
      if (!fusedRuns.has(fk)) {
        embedder.reset();
        const runs = new Map<string, FusedRun>();
        for (const q of queries) runs.set(q.id, await runFused(env, q.text, keyOf, set, queryTexts));
        fusedRuns.set(fk, { runs, embeds: embedder.counts().queryTexts });
        log(`fused candidates under ${fk}: ${runs.size} questions`);
      }
    }

    const sets: SetResult[] = grid.map((set) => {
      const s = searchRuns.get(searchKey(set))!;
      const f = fusedRuns.get(fusedKey(set))!;
      const searchOutcomes = s.runs.map((r) => toOutcome(r.query, r.parsed.memories, r.ms));
      const fusedOutcomes = queries.map((q) => toOutcome(q, rankedKeys(f.runs.get(q.id)!), f.runs.get(q.id)!.ms));
      const records = evaluateGate(queries, new Map([...f.runs].map(([id, r]) => [id, r.candidates])), life.memories, set.gate);
      const byKindGate: Record<string, GateSummary> = {};
      for (const kind of QUERY_KINDS) {
        const group = records.filter((r) => r.kind === kind);
        if (group.length) byKindGate[kind] = summarizeGate(group);
      }
      return {
        name: set.name, description: set.description, params: set,
        search: { byKind: summarizeByKind(searchOutcomes, QUERY_KINDS), extras: extrasOf(s.runs), queryEmbedTexts: s.embeds },
        fused: { byKind: summarizeByKind(fusedOutcomes, QUERY_KINDS), queryEmbedTexts: f.embeds },
        gate: { overall: summarizeGate(records), byKind: byKindGate, parameters: numericParameters({ ...CUE_GATE_DEFAULTS, ...(set.gate ?? {}) }) },
      };
    });

    let cue: CueResult | undefined;
    if (opts.cue || opts.cast || opts.rare || opts.everyday || opts.long) {
      log(`cue: the real path on ${queries.length} questions, embedder on and off${opts.cast ? ", and the cast variants" : ""}${opts.rare ? ", and the rare-word variants" : ""}${opts.long ? ", and the passages before and after" : ""}`);
      const baseFused = fusedRuns.get(fusedKey(grid[0]))!.runs;
      const topByQuery = new Map(queries.map((q) => [q.id, baseFused.get(q.id)!.candidates.flatMap((c) => (c.key ? [c.key] : []))]));
      cue = await runCue(env, life, loaded, embedder, topByQuery, { cast: !!opts.cast, rare: !!opts.rare, long: !!opts.long, ...(opts.cueSwitches ? { switches: opts.cueSwitches } : {}), ...(opts.hubK ? { hubK: opts.hubK } : {}), ...(opts.hubLambda !== undefined ? { lambda: opts.hubLambda } : {}) });
    }

    let drift: DriftResult | undefined;
    if (opts.drift) {
      log(`drift: ${opts.drift.sessions} sessions of ${opts.drift.perSession} writes`);
      drift = await runDrift(env, life, loaded, embedder, opts.drift, log);
    }

    const git = gitInfo();
    return {
      meta: {
        seed: opts.seed, size: opts.size, commit: git.commit, dirty: git.dirty, node: process.version, platform: process.platform,
        backend: backend.description, embedder: opts.embedder, caveat: embedder.caveat, load, life: describeLife(life), notReached: NOT_REACHED,
      },
      sets,
      ...(cue ? { cue } : {}),
      ...(drift ? { drift } : {}),
    };
  } finally {
    uninstall?.();
    await backend?.stop();
  }
}

// ---------------------------------------------------------------------------
// Drift
// ---------------------------------------------------------------------------

/**
 * Many sessions of writes and searches. The early question set is fixed: the life's own questions that have an
 * answer and do not depend on the clock of a moved thing. Each session writes more chatter in the same topics, with
 * the same people and objects (life.ts generateGrowth: new made-up names, no new fact that could change an early
 * answer), then asks the early set again with the real mind_search, and asks for three of the new memories by name.
 * It passes when the last recall@3 is still at least `tolerance` of the first.
 */
async function runDrift(
  env: import("../../src/types").Env, life: Life, loaded: Loaded, embedder: ReturnType<typeof makeEmbedder>,
  options: DriftOptions, log: (line: string) => void,
): Promise<DriftResult> {
  const early = life.queries.filter((q) => q.relevant.length > 0 && q.kind !== "temporal");
  const all: LifeMemory[] = [...life.memories];
  const used = new Set(life.usedWords);
  const points: DriftPoint[] = [];

  const measure = async (session: number, fresh: readonly LifeMemory[]): Promise<void> => {
    embedder.reset();
    const byMatchKey = matchKeyIndex(all);
    const queryTexts = (): number => embedder.counts().queryTexts;
    const outcomes: Outcome[] = [];
    for (const q of early) {
      const r = await runMindSearch(env, q, byMatchKey, queryTexts);
      outcomes.push(toOutcome(q, r.parsed.memories, r.ms));
    }
    const freshHits: number[] = [];
    for (const m of fresh.slice(0, 3)) {
      const q: LifeQuery = { id: `fresh-${m.key}`, kind: "rare_name", text: m.names[0][0].toUpperCase() + m.names[0].slice(1), relevant: [m.key], wrong: [], partners: [] };
      const r = await runMindSearch(env, q, byMatchKey, queryTexts);
      freshHits.push(recallAtK(r.parsed.memories, q.relevant, 3) ?? 0);
    }
    const s = summarize(outcomes);
    points.push({
      session, memories: all.length, recall1: s.recall1, recall3: s.recall3, mrr: s.mrr,
      freshRecall3: freshHits.length ? freshHits.reduce((a, b) => a + b, 0) / freshHits.length : null,
    });
    log(`  session ${session}: ${all.length} memories, recall@3 ${s.recall3?.toFixed(3)}`);
  };

  await measure(0, []);
  for (let session = 1; session <= options.sessions; session++) {
    const grown = generateGrowth(life, session - 1, options.perSession, used);
    await loadMemories(env, grown, loaded);
    all.push(...grown);
    await measure(session, grown);
  }
  const first = points[0].recall3;
  const last = points[points.length - 1].recall3;
  const retained = first && last !== null ? last / first : null;
  return {
    options, points, questions: early.length,
    collapsed: retained !== null && retained < options.tolerance,
    retained,
  };
}
