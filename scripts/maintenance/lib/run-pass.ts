/**
 * One daemon pass (or the whole tick) for one mind, on demand. The logic
 * behind scripts/maintenance/run-pass.ts.
 *
 * Every pass is the daemon's own function from src/daemon, given what the
 * tick would give it (readTickBasis: the mood, core affect and modulation of
 * this moment). Nothing here re-does a pass's work. Each run takes the
 * mind's tick lock, so it never overlaps a running tick.
 *
 * Night-only passes (dream, parity, event-gather, night-links) refuse by day
 * unless --force. Forced, dream still keeps "already dreamed tonight" unless
 * --regenerate is given too; parity still keeps its own 20-hour limit;
 * consolidation runs night-full instead of day-light.
 *
 * What the tick reads around a pass is read here too:
 *   - redolence: a riser is not touched as surfaced at rise, and goes to the
 *     risen table, as the tick does (review item 13).
 *   - dream: the dormancy gate applies, unless --force (which, as for the
 *     daemon, skips it; the run says so when the mind is dormant).
 *   - consolidation and reflection do not run on a mind that keeps that
 *     flow home (mind_settings.external_consolidation / _reflection off).
 */

import type { Env } from "../../../src/types";
import { isNightAt, mindTimeZone } from "../../../src/shared/time";
import { backfillLine, processSubconscious, readTickBasis, type TickBasis } from "../../../src/daemon/index";
import { withDaemonLock } from "../../../src/daemon/lock";
import { processDream } from "../../../src/daemon/dream-processing";
import { parityTotals, runParityCheck } from "../../../src/daemon/parity";
import { consolidateRelatedObservations } from "../../../src/daemon/consolidation";
import { generateSessionReflection } from "../../../src/daemon/reflection";
import { runRedolence } from "../../../src/daemon/redolence";
import { runEventGather } from "../../../src/daemon/event-gather";
import { runEmbeddingBackfill } from "../../../src/daemon/embedding-backfill";
import { readDormancy } from "../../../src/daemon/dormancy";
import { keepRisen } from "../../../src/daemon/risen";
import { readExternal } from "../../../src/shared/leaves";
import { readNightLinksMode, runNightLinks } from "../../../src/daemon/night-links";

export const PASS_NAMES = [
  "dream",
  "parity",
  "consolidation",
  "reflection",
  "redolence",
  "event-gather",
  "backfill",
  "night-links",
  "tick",
] as const;
export type PassName = (typeof PASS_NAMES)[number];

/** Passes the tick runs only at night. */
export const NIGHT_ONLY: ReadonlySet<PassName> = new Set<PassName>(["dream", "parity", "event-gather", "night-links"]);

export interface RunPassArgs {
  mind: string;
  pass: PassName;
  force: boolean;
  regenerate: boolean;
}

export const USAGE =
  `usage: run-pass --mind <SLUG> --pass <${PASS_NAMES.join("|")}> [--force] [--regenerate]`;

/** Parse argv (without node and the script). Throws a one-line refusal with the usage on anything wrong. */
export function parseRunPassArgs(argv: string[]): RunPassArgs {
  let mind: string | undefined;
  let pass: string | undefined;
  let force = false;
  let regenerate = false;
  const refuse = (what: string): never => {
    throw new Error(`run-pass: ${what}. ${USAGE}. Nothing was run.`);
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--force") force = true;
    else if (a === "--regenerate") regenerate = true;
    else if (a === "--mind" || a === "--pass") {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) refuse(`${a} needs a value`);
      i++;
      if (a === "--mind") {
        if (mind !== undefined) refuse("--mind given twice");
        mind = value.toUpperCase();
      } else {
        if (pass !== undefined) refuse("--pass given twice");
        pass = value.toLowerCase();
      }
    } else refuse(`unknown argument ${JSON.stringify(a)}`);
  }
  if (!mind) refuse("--mind is required (one mind per run)");
  if (!pass) refuse("--pass is required");
  if (!(PASS_NAMES as readonly string[]).includes(pass!)) refuse(`no pass called ${JSON.stringify(pass)}`);
  if (regenerate && pass !== "dream") refuse("--regenerate is for --pass dream only");
  return { mind: mind!, pass: pass as PassName, force, regenerate };
}

/**
 * The daemon functions a run calls, injectable so tests can see which one
 * was called and with what. The defaults are the daemon's own.
 */
export interface PassDeps {
  lock: (env: Env, work: () => Promise<void>) => Promise<{ ran: boolean }>;
  isNight: (env: Env) => boolean;
  basis: (env: Env, now: Date) => Promise<TickBasis>;
  tick: (env: Env) => Promise<{ ran: boolean }>;
  dream: typeof processDream;
  parity: typeof runParityCheck;
  consolidation: typeof consolidateRelatedObservations;
  reflection: typeof generateSessionReflection;
  redolence: typeof runRedolence;
  eventGather: typeof runEventGather;
  backfill: typeof runEmbeddingBackfill;
  dormancy: typeof readDormancy;
  keepRisen: typeof keepRisen;
  external: typeof readExternal;
  /** Sleep wave: the mind's night_links mode, and the pass (the daemon's own, as the tick calls it). Left out, the daemon's. */
  nightLinksMode?: (env: Env) => Promise<Awaited<ReturnType<typeof readNightLinksMode>>>;
  nightLinks?: typeof runNightLinks;
}

export const DAEMON_PASSES: PassDeps = {
  lock: (env, work) => withDaemonLock(env, work),
  isNight: (env) => isNightAt(mindTimeZone(env), new Date()),
  basis: readTickBasis,
  tick: processSubconscious,
  dream: processDream,
  parity: runParityCheck,
  consolidation: consolidateRelatedObservations,
  reflection: generateSessionReflection,
  redolence: runRedolence,
  eventGather: runEventGather,
  backfill: runEmbeddingBackfill,
  dormancy: readDormancy,
  keepRisen,
  external: readExternal,
};

/**
 * Run one pass for one mind. Resolves to the lines to print, saying what
 * was done (or why nothing was). A pass that throws rejects: the script
 * exits non-zero with the reason.
 */
export async function runOnePass(
  env: Env,
  args: RunPassArgs,
  deps: PassDeps = DAEMON_PASSES,
  now: Date = new Date()
): Promise<string[]> {
  const who = `[run-pass ${args.mind} ${args.pass}]`;
  const out: string[] = [];
  const say = (line: string) => out.push(`${who} ${line}`);

  if (args.pass === "tick") {
    const { ran } = await deps.tick(env);
    say(ran ? "whole tick ran (see the [daemon] lines above for each pass)" : "another tick holds this mind's lock; nothing was run");
    return out;
  }

  const night = deps.isNight(env);
  if (NIGHT_ONLY.has(args.pass) && !night && !args.force) {
    say("night-only pass and it is day for this mind; add --force to run it now. Nothing was run.");
    return out;
  }

  const { ran } = await deps.lock(env, async () => {
    switch (args.pass) {
      case "dream": {
        const b = await deps.basis(env, now);
        const dormancy = await deps.dormancy(env, now);
        if (args.force && dormancy.enabled && dormancy.dormant) {
          say("this mind is dormant, and --force skips the dormancy gate (a dormant mind dreams only on something new)");
        }
        const r = await deps.dream(env, args.force, { min: b.modulation.dreamZoneMin, max: b.modulation.dreamZoneMax }, args.regenerate, now, dormancy);
        say(r.generated ? `dreamed: dream #${r.dreamId} (${r.reason})` : `no dream: ${r.reason}`);
        break;
      }
      case "parity": {
        const r = await deps.parity(env, now);
        if (!r) say("parity skipped: a check ran less than 20 hours ago, or this mind has no migration_reports yet");
        else {
          const t = parityTotals(r);
          say(`parity stored: ${t.missing} new rows without written_by, ${t.uncited} derived rows without citations, ${t.affectDrift} affect rows out of step`);
        }
        break;
      }
      case "consolidation": {
        if (!(await deps.external(env, "external_consolidation"))) {
          say("this mind keeps consolidation home (mind_settings.external_consolidation off); nothing was run");
          break;
        }
        const b = await deps.basis(env, now);
        const full = night || args.force;
        const cap = full ? b.modulation.consolidationMaxEntities : 1;
        const n = await deps.consolidation(env, cap);
        say(`consolidated ${n} observation group${n === 1 ? "" : "s"} (${full ? "night-full" : "day-light"}, up to ${cap} entit${cap === 1 ? "y" : "ies"})`);
        break;
      }
      case "reflection": {
        if (!(await deps.external(env, "external_reflection"))) {
          say("this mind keeps reflection home (mind_settings.external_reflection off); nothing was run");
          break;
        }
        await deps.reflection(env);
        say("session reflection pass ran");
        break;
      }
      case "redolence": {
        const b = await deps.basis(env, now);
        // As the tick: a riser is touched when a landing shows it.
        const risen = await deps.redolence(env, b.modulation.redolenceShift, { touch: false });
        const ids = risen.map((r) => `${r.source_type === "image" ? "image" : "obs"} ${r.observation_id}`);
        const kept = risen.length ? await deps.keepRisen(env, risen, now) : 0;
        say(`${risen.length} memor${risen.length === 1 ? "y" : "ies"} rose${ids.length ? `: ${ids.join(", ")}` : ""}; ${kept} kept in the risen table for the next landing (touched as surfaced when shown; the tick's snapshot is left to the tick)`);
        break;
      }
      case "event-gather": {
        const r = await deps.eventGather(env);
        say(r.skipped ? `event gathering skipped (${r.skipped})` : `event gathering: +${r.proposed} proposals for ritual_tend`);
        break;
      }
      case "backfill": {
        const r = await deps.backfill(env);
        say(backfillLine(r) ?? "embedding backfill: nothing to embed");
        break;
      }
      case "night-links": {
        // As the tick: only for a mind that chose it (mind_settings night_links, shadow or on), in its own mode.
        const mode = await (deps.nightLinksMode ?? ((e) => readNightLinksMode(e, { fresh: true })))(env);
        if (mode === "off") {
          say("this mind has night_links off (mind_settings night_links); nothing was run");
          break;
        }
        const r = await (deps.nightLinks ?? runNightLinks)(env, now, mode);
        say(`night links (${mode}): ${r.weighed} pair${r.weighed === 1 ? "" : "s"} weighed from ${r.candidates} candidate${r.candidates === 1 ? "" : "s"}${mode === "on" ? `, ${r.offered} offered in ritual_tend` : ", nothing offered (shadow)"}${r.expired ? `, ${r.expired} expired` : ""}${r.stopped ? ` (stopped at a cap: ${r.stopped})` : ""}`);
        break;
      }
    }
  });
  if (!ran) say("another tick holds this mind's lock; nothing was run");
  return out;
}
