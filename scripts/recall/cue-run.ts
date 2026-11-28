/**
 * The cue, measured on the real path.
 *
 * gate-eval.ts measures the gate on the fused candidates a set of the grid made (the gate alone, with the knobs of that
 * set). This runs what the endpoint runs: `cueFor` (src/shared/cue.ts), the function the route calls, not the HTTP and not a
 * copy of it. Every question of a life is sent as a message with a session of its own, with the `cue` switch on and the
 * house's numbers (src/shared/cue-defaults.ts), and what comes back is scored the same way (gate-eval.ts summarizeGate).
 *
 * Two sides, because the cue has two ways to work (docs/cue.md):
 *   embedding   external_embedding on: the meaning lane and the word lane, the question sent to the embedder.
 *   words-only  external_embedding off: the word lane alone, no embedder call (the report counts them to show it).
 *
 * Failures are counted, not hidden: a cue that timed out or errored answers empty, which looks like silence, so the report
 * says how many of the silences were not the gate's choice. With the stand-in embedder the cosines run lower than a real
 * model's, so the strict bars are expected to be quieter here than with the real one; the owner runs the real embedder.
 */

import { dbOf } from "../../src/db";
import { cueFor, type CueOutcome } from "../../src/shared/cue";
import { runCueHubs } from "../../src/daemon/cue-hubs";
import { runCuePassages } from "../../src/daemon/cue-passages";
import {
  CUE_BUDGET_MS, CUE_FLOOR, CUE_GATE_HOUSE, CUE_HUB_LAMBDA, CUE_RARE_NEEDS_UNCOMMON, CUE_WORDS_ONLY_SHARED_RARE, type CueJournalsMode,
} from "../../src/shared/cue-defaults";
import { forgetAllSeen } from "../../src/shared/cue-seen";
import type { Env } from "../../src/types";
import type { Embedder } from "./embed";
import { numericParameters, summarizeGate, type GateRecord, type GateSummary } from "./gate-eval";
import type { Life } from "./life";
import { QUERY_KINDS } from "./life";
import type { Loaded } from "./load";
import { percentile } from "./metrics";

export type CueMode = "embedding" | "words-only";

export interface CueSide {
  mode: CueMode;
  overall: GateSummary;
  byKind: Record<string, GateSummary>;
  /** Cues that were empty because the call timed out or failed (or the switch was off), not because the gate was quiet. Should be 0. */
  notTheGate: number;
  /** The lines shown, by the role of the memory they were (primary, filler, journal, generic, routine ...). */
  linesByRole: Record<string, number>;
  /** Questions embedded during the run: 0 for words-only. */
  queryEmbedTexts: number;
  p50ms: number | null;
  p95ms: number | null;
}

/** One setting of the cast (src/shared/cue-cast.ts) the cue is run under, to see what each change does alone and together. */
export interface CastVariant {
  name: string;
  /** Commonness weighing (the hubs the night pass computed). */
  hub: boolean;
  /** cue_journals. */
  journals: CueJournalsMode;
  /** A lambda other than the house's (a sweep). */
  lambda?: number;
  /** A shared word must be uncommon in English too (CUE_RARE_NEEDS_UNCOMMON). Left out: the house's. */
  rareUncommon?: boolean;
  /** The gate reads the weighed cosine against its bars. Left out: it does. */
  gateWeighed?: boolean;
  /** The weighed cosine may only lower what the bars read. Left out: the house's. */
  gateLowersOnly?: boolean;
  /** true: a row is scored by the better of its own cosine and its best passage's. false: by its own cosine alone (the cue before passages). Left out: the house default (CUE_PASSAGES_ON, off). */
  passages?: boolean;
}

/** What the plain `recall:cue` run, and the cast's settings, may switch back to how the cue was before the two changes of the rare-word pass. */
export interface CueSwitches {
  rareUncommon?: boolean;
  gateWeighed?: boolean;
}

/** The cue as it was before the cast, each change alone, and the two together (what a mind gets by default is "combined"). */
export const CAST_VARIANTS: readonly CastVariant[] = [
  { name: "before", hub: false, journals: "all" },
  { name: "journals capped", hub: false, journals: "capped" },
  { name: "hub", hub: true, journals: "all" },
  { name: "combined", hub: true, journals: "capped" },
];

/**
 * The rare-word pass (docs/cue.md, "Rare words" and "The gate reads the weighed cosine"), each change alone and together, under
 * the house's cast (commonness weighed, journals capped). "before" is the cue as it was: a word is rare by the mind's memories
 * alone, and the bars are read against the raw cosine.
 */
export const RARE_VARIANTS: readonly CastVariant[] = [
  { name: "before", hub: true, journals: "capped", rareUncommon: false, gateWeighed: false },
  { name: "rare uncommon", hub: true, journals: "capped", rareUncommon: true, gateWeighed: false },
  // The weighed cosine may only lower what the bars read (CUE_WEIGHED_LOWERS_ONLY, the house's): a generic row is held back, a
  // specific one is not lifted. "Both ways" is the first version, where it could also lift a row over a bar.
  { name: "gate weighed (lowers only)", hub: true, journals: "capped", rareUncommon: false, gateWeighed: true, gateLowersOnly: true },
  { name: "gate weighed (both ways)", hub: true, journals: "capped", rareUncommon: false, gateWeighed: true, gateLowersOnly: false },
  { name: "combined (lowers only)", hub: true, journals: "capped", rareUncommon: true, gateWeighed: true, gateLowersOnly: true },
  { name: "combined (both ways)", hub: true, journals: "capped", rareUncommon: true, gateWeighed: true, gateLowersOnly: false },
];

/**
 * Passages (docs/cue.md, "Passages"), under the house's cast: "before" scores a row by its own cosine alone, "after" by the better of
 * that and its best passage's, with the passages the night pass made (run once, the real one, before the variants).
 */
export const PASSAGE_VARIANTS: readonly CastVariant[] = [
  { name: "before (rows only)", hub: true, journals: "capped", passages: false },
  { name: "after (passages)", hub: true, journals: "capped", passages: true },
];

export interface CastResult extends CastVariant {
  sides: CueSide[];
}

export interface CueResult {
  parameters: Record<string, number>;
  /** The cue as the house runs it (the mind's own settings, no overrides). */
  sides: CueSide[];
  /** Only for a life made with generics (--cast): the variants above, each with both sides, and the night pass that made the hubs. */
  cast?: { variants: CastResult[]; hubs: { computed: number; median: number | null; ms: number; byRole: Record<string, { n: number; mean: number }> }; lambda: number };
  /** Only for a life made with generics and everyday rows (--rare): the RARE_VARIANTS, each with both sides, after the night pass. */
  rare?: { variants: CastResult[] };
  /** Only for a life made with long journals (--long): the PASSAGE_VARIANTS, each with both sides, and the night pass that made the passages. */
  passages?: {
    variants: CastResult[];
    night: { rows: number; passages: number; skipped: number; stoppedBy: string; ms: number; documentTexts: number; documentCalls: number };
    /** The long rows and their passages, as made: how many rows of the life are long, and the mean number of passages each has. */
    longRows: number;
    meanPassagesPerLongRow: number | null;
  };
  /** What the house's two changes were set to for the sides above (a run that asked for the cue as it was says so). */
  switches: Required<CueSwitches>;
}

async function setFlag(env: Env, key: string, on: boolean): Promise<void> {
  await dbOf(env).exec(
    `INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [key, JSON.stringify(on)],
  );
}

async function runSide(
  env: Env, life: Life, loaded: Loaded, embedder: Embedder, mode: CueMode, topByQuery: ReadonlyMap<string, readonly string[]>,
  cast?: CastVariant, switches: CueSwitches = {},
): Promise<CueSide> {
  // The two changes of the rare-word pass: a variant says, else the run's switches, else the house's (left out).
  const rareUncommon = cast?.rareUncommon ?? switches.rareUncommon;
  const gateReadsWeighed = cast?.gateWeighed ?? switches.gateWeighed;
  const overrides = {
    ...(cast ? { hub: cast.hub, journals: cast.journals, ...(cast.lambda !== undefined ? { lambda: cast.lambda } : {}) } : {}),
    ...(rareUncommon !== undefined ? { rareUncommon } : {}),
    ...(gateReadsWeighed !== undefined ? { gateReadsWeighed } : {}),
    ...(cast?.gateLowersOnly !== undefined ? { gateLowersOnly: cast.gateLowersOnly } : {}),
    ...(cast?.passages !== undefined ? { passages: cast.passages } : {}),
  };
  await setFlag(env, "external_embedding", mode === "embedding");
  embedder.reset();
  forgetAllSeen();
  const records: GateRecord[] = [];
  const times: number[] = [];
  let notTheGate = 0;
  try {
    for (const [i, q] of life.queries.entries()) {
      const started = performance.now();
      const answer = await cueFor(env, { message: q.text, session: `harness-${mode}-${i}` }, Object.keys(overrides).length ? { cast: overrides } : {});
      times.push(performance.now() - started);
      const failed: CueOutcome[] = ["timeout", "error", "off"];
      if (failed.includes(answer.reason)) notTheGate++;
      records.push({
        kind: q.kind,
        reason: answer.reason === "cued" || answer.reason === "too-short" ? answer.reason : "nothing-passed",
        lines: answer.lines.map((l) => loaded.keyOfVectorId.get(l.vectorId) ?? l.vectorId),
        relevant: q.relevant,
        top: topByQuery.get(q.id) ?? [],
      });
    }
  } finally {
    await setFlag(env, "external_embedding", true);
  }
  const byKind: Record<string, GateSummary> = {};
  for (const kind of [...QUERY_KINDS, "lived_routine", "everyday_trap", "everyday_answer", "long_fact"]) {
    const group = records.filter((r) => r.kind === kind);
    if (group.length) byKind[kind] = summarizeGate(group);
  }
  const roleOf = new Map(life.memories.map((m) => [m.key, m.role as string]));
  const linesByRole: Record<string, number> = {};
  for (const r of records) for (const k of r.lines) linesByRole[roleOf.get(k) ?? "?"] = (linesByRole[roleOf.get(k) ?? "?"] ?? 0) + 1;
  return {
    mode, overall: summarizeGate(records), byKind, notTheGate, linesByRole, queryEmbedTexts: embedder.counts().queryTexts,
    p50ms: percentile(times, 50), p95ms: percentile(times, 95),
  };
}

/** Both sides, on the life already loaded. `topByQuery`: the keys of each question's fused top ten, for the "missed" measure. */
export async function runCue(
  env: Env, life: Life, loaded: Loaded, embedder: Embedder, topByQuery: ReadonlyMap<string, readonly string[]>,
  options: { cast?: boolean; rare?: boolean; long?: boolean; hubK?: number; lambda?: number; switches?: CueSwitches } = {},
): Promise<CueResult> {
  await setFlag(env, "cue", true);
  try {
    const switches = options.switches ?? {};
    const sides = [
      await runSide(env, life, loaded, embedder, "embedding", topByQuery, undefined, switches),
      await runSide(env, life, loaded, embedder, "words-only", topByQuery, undefined, switches),
    ];
    const result: CueResult = {
      parameters: { ...numericParameters(CUE_GATE_HOUSE), floor: CUE_FLOOR, wordsOnlySharedRare: CUE_WORDS_ONLY_SHARED_RARE, budgetMs: CUE_BUDGET_MS },
      sides,
      switches: { rareUncommon: switches.rareUncommon ?? CUE_RARE_NEEDS_UNCOMMON, gateWeighed: switches.gateWeighed ?? true },
    };
    if (options.cast || options.rare || options.long) {
      // The night pass, the real one, over the whole life (no nightly cap in a test life), then every variant on both sides.
      const hubs = await runCueHubs(env, new Date(), { perNight: 10_000_000, tickMs: 600_000, ...(options.hubK ? { k: options.hubK } : {}) });
      if (options.long) {
        // The passages' night pass, the real one, with the embedder switch on (it is, between sides), and no nightly cap in a test life.
        // The "before" is the same cue with passages off, so it is the cue as it was with the same rows and the same hubs.
        embedder.reset();
        await setFlag(env, "external_embedding", true);
        const night = await runCuePassages(env, new Date(), { perNight: 10_000_000, tickMs: 600_000 });
        const counts = embedder.counts();
        const variants: CastResult[] = [];
        for (const variant of PASSAGE_VARIANTS) {
          variants.push({
            ...variant,
            sides: [
              await runSide(env, life, loaded, embedder, "embedding", topByQuery, variant),
              await runSide(env, life, loaded, embedder, "words-only", topByQuery, variant),
            ],
          });
        }
        const longKeys = life.memories.filter((m) => m.role === "long").map((m) => loaded.rows.get(m.key)?.vectorId ?? "");
        const made = longKeys.length
          ? await dbOf(env).one<{ n: string | number }>(`SELECT count(*) AS n FROM embedding_passages WHERE embedding_id = ANY($1::text[])`, [longKeys])
          : null;
        result.passages = {
          variants,
          night: { rows: night.rows, passages: night.passages, skipped: night.skipped, stoppedBy: night.stoppedBy, ms: night.ms, documentTexts: counts.documentTexts, documentCalls: counts.documentCalls },
          longRows: longKeys.length,
          meanPassagesPerLongRow: longKeys.length ? Number(made?.n ?? 0) / longKeys.length : null,
        };
      }
      if (options.rare) {
        const rare: CastResult[] = [];
        for (const variant of RARE_VARIANTS.map((v) => ({ ...v, ...(options.lambda !== undefined ? { lambda: options.lambda } : {}) }))) {
          rare.push({
            ...variant,
            sides: [
              await runSide(env, life, loaded, embedder, "embedding", topByQuery, variant),
              await runSide(env, life, loaded, embedder, "words-only", topByQuery, variant),
            ],
          });
        }
        result.rare = { variants: rare };
      }
      if (options.cast) {
      const variants: CastResult[] = [];
      for (const variant of CAST_VARIANTS.map((v) => ({ ...v, ...(options.lambda !== undefined ? { lambda: options.lambda } : {}) }))) {
        variants.push({
          ...variant,
          sides: [
            await runSide(env, life, loaded, embedder, "embedding", topByQuery, variant),
            await runSide(env, life, loaded, embedder, "words-only", topByQuery, variant),
          ],
        });
      }
      const roleOf = new Map(life.memories.map((m) => [loaded.rows.get(m.key)?.vectorId ?? "", m.role as string]));
      const sums = new Map<string, { n: number; total: number }>();
      for (const h of await dbOf(env).many<{ embedding_id: string; hub: number }>(`SELECT embedding_id, hub FROM embedding_hubs`)) {
        const role = roleOf.get(h.embedding_id) ?? "?";
        const s = sums.get(role) ?? { n: 0, total: 0 };
        s.n++; s.total += Number(h.hub);
        sums.set(role, s);
      }
      const byRole: Record<string, { n: number; mean: number }> = {};
      for (const [role, s] of sums) byRole[role] = { n: s.n, mean: s.total / s.n };
      result.cast = { variants, hubs: { computed: hubs.computed, median: hubs.median, ms: hubs.ms, byRole }, lambda: options.lambda ?? CUE_HUB_LAMBDA };
      }
    }
    return result;
  } finally {
    await setFlag(env, "cue", false);
    forgetAllSeen();
  }
}
