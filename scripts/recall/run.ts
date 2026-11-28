/**
 * npm run recall:run   one parameter set (the baseline), one life
 * npm run recall:grid  the default grid and the drift test
 *
 *   --seed N            the life's seed (default 20261108)
 *   --size S            tiny | small | medium | large (default medium)
 *   --db D              pglite (default) | pg (a real temp Postgres; TEIRESIAS_PG_BIN or --pg-bin <folder>)
 *   --embedder E        standin (default; local, deterministic) | workers (real Workers AI; needs CF_ACCOUNT_ID and
 *                       CF_API_TOKEN in the environment, refuses when CI is set, sends only synthetic text)
 *   --grid              run every default set (params.ts)
 *   --sets a,b,c        run these named sets (the baseline is always first)
 *   --cue               also run the real cue path (src/shared/cue.ts cueFor) on every question, embedder on and off
 *   --cast              the cast experiment (implies --cue): generic rows and routine journals are added to the life, and the cue
 *                       is run before and after each change to its cast (journals capped, commonness) and with both
 *   --everyday          the life also holds the everyday-words rows and questions (traps and answers; life.ts addEveryday); implies --cue
 *   --rare              the rare-word pass (implies --cue and --everyday, with the cast's generic rows): the cue as it was, with
 *                       "a rare word is also uncommon in English" alone, with "the gate reads the weighed cosine" alone, and with both
 *   --long              the passages experiment (implies --cue): the life also holds long journals (800 to 1,500 characters) in which one
 *                       sentence answers a question; the night pass makes their passages, and the cue is run with passages off and on
 *   --rare-by-memories-only, --gate-raw
 *                       for the plain cue run: put the cue back to how it was before one change (the "before" of a before-and-after)
 *   --hub-k N          with --cast: take each hub over N nearest neighbours (default CUE_HUB_K), for a sweep
 *   --hub-lambda X      with --cast: weigh commonness with lambda X (default CUE_HUB_LAMBDA), for a sweep
 *   --drift             also run the drift test (--sessions N, --per-session N, --tolerance X)
 *   --out DIR           where the JSON and markdown go (default recall-results/, which git ignores)
 *   --list-sets         print the set names and stop
 *
 * Reads and writes nothing outside a temp database and the --out folder. See docs/recall-harness.md.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { closeAllPools } from "../../src/pool";
import { DEFAULT_DRIFT, runHarness, type DriftOptions } from "./harness";
import { SIZES, type LifeSize } from "./life";
import { DEFAULT_GRID, paramSetByName, type ParamSet } from "./params";
import { markdownOf } from "./report";
import type { BackendKind } from "./backend";
import type { EmbedderKind } from "./embed";

function parseArgs(argv: string[]): Map<string, string | true> {
  const out = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) throw new Error(`Unexpected argument "${a}"`);
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) { out.set(key, next); i++; } else out.set(key, true);
  }
  return out;
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  const str = (k: string): string | undefined => { const v = args.get(k); return typeof v === "string" ? v : undefined; };
  const numeric = (k: string, fallback: number): number => {
    const v = str(k);
    if (v === undefined) return fallback;
    const n = Number(v);
    if (!Number.isFinite(n)) throw new Error(`--${k} needs a number, not "${v}"`);
    return n;
  };

  if (args.has("list-sets")) {
    for (const s of DEFAULT_GRID) console.log(`${s.name.padEnd(14)} ${s.description}`);
    return 0;
  }

  const size = (str("size") ?? "medium") as LifeSize;
  if (!(size in SIZES)) throw new Error(`--size is one of ${Object.keys(SIZES).join(", ")}`);
  const backend = (str("db") ?? "pglite") as BackendKind;
  if (backend !== "pglite" && backend !== "pg") throw new Error("--db is pglite or pg");
  const embedder = (str("embedder") ?? "standin") as EmbedderKind;
  if (embedder !== "standin" && embedder !== "workers") throw new Error("--embedder is standin or workers");

  let grid: ParamSet[] = [DEFAULT_GRID[0]];
  if (args.has("grid")) grid = [...DEFAULT_GRID];
  const named = str("sets");
  if (named) grid = [DEFAULT_GRID[0], ...named.split(",").map((n) => n.trim()).filter((n) => n && n !== "baseline").map((n) => paramSetByName(n))];

  const drift: DriftOptions | false = args.has("drift")
    ? { sessions: numeric("sessions", DEFAULT_DRIFT.sessions), perSession: numeric("per-session", DEFAULT_DRIFT.perSession), tolerance: numeric("tolerance", DEFAULT_DRIFT.tolerance) }
    : false;

  const seed = numeric("seed", 20261108);
  const result = await runHarness({
    seed, size, backend, embedder, grid, drift, cue: args.has("cue") || args.has("cast") || args.has("rare") || args.has("everyday") || args.has("long"), cast: args.has("cast"),
    everyday: args.has("everyday"), rare: args.has("rare"), long: args.has("long"),
    // The cue as it was before the rare-word pass, one change at a time (the "before" of a before-and-after on the plain life).
    ...(args.has("rare-by-memories-only") || args.has("gate-raw") ? { cueSwitches: {
      ...(args.has("rare-by-memories-only") ? { rareUncommon: false } : {}), ...(args.has("gate-raw") ? { gateWeighed: false } : {}),
    } } : {}),
    ...(str("hub-k") ? { hubK: numeric("hub-k", 10) } : {}), ...(str("hub-lambda") ? { hubLambda: numeric("hub-lambda", 1) } : {}),
    pgBin: str("pg-bin"),
    log: (line) => console.error(line),
  });

  const out = str("out") ?? "recall-results";
  mkdirSync(out, { recursive: true });
  const stem = path.join(out, `recall-${size}-seed${seed}-${result.meta.commit}-${embedder}`);
  writeFileSync(`${stem}.json`, `${JSON.stringify(result, null, 2)}\n`);
  const markdown = markdownOf(result);
  writeFileSync(`${stem}.md`, markdown);
  console.log(markdown);
  console.error(`wrote ${stem}.json and ${stem}.md`);
  return result.drift?.collapsed ? 2 : 0;
}

main()
  .then(async (code) => {
    await closeAllPools();
    process.exitCode = code;
    // PGlite and the pools can hold the event loop open for a moment; the run is over, so end it.
    setTimeout(() => process.exit(code), 200).unref();
  })
  .catch(async (e) => {
    console.error(e instanceof Error ? e.message : e);
    await closeAllPools().catch(() => undefined);
    process.exit(1);
  });
