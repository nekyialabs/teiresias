/**
 * Calibrate a new embedder against the old one on ONE mind's own memories. READ-ONLY: it writes nothing to the database, and
 * prints NUMBERS ONLY (no row text, no query text, no vector). See scripts/maintenance/lib/calibrate-embedder.ts for the
 * method and docs/embedders.md ("Calibrating").
 *
 *   npx tsx scripts/maintenance/calibrate-embedder.ts --mind WREN                  # from a checkout, the service's environment
 *   npx tsx scripts/maintenance/calibrate-embedder.ts --mind WREN --seed 7
 *   node dist/maintenance/calibrate-embedder.mjs --home <folder> --mind WREN       # an installed house (npm run bundle:maintenance)
 *
 *   --mind SLUG   the mind to read (required)
 *   --seed N      which 200 rows are the queries (default 1; the same seed picks the same rows)
 *   --keep-self   leave a query's own row among the documents (by default it is left out: it would be a perfect match in both spaces)
 *   --installed   the house installed at the default place for this user, found as `teiresias` finds it (on Linux the XDG data and config folders)
 *   --home DIR    an installed home, read as `teiresias backup` reads it (its settings file for the database and Workers AI; secrets are never printed)
 *
 * It asks Workers AI to embed every row's text with EmbeddingGemma 2 (and 200 queries with both models), so it is held to the mind's
 * external_embedding switch: off, it refuses. Needs CF_ACCOUNT_ID and CF_API_TOKEN (Workers AI: Read). Model calls go through the
 * providers, so the breaker and the budgets hold.
 */

import { realpathSync } from "node:fs";

import { EMBEDDING_PROVIDERS } from "../../src/shared/embedding-providers";
import { GEMMA2_EMBEDDING_MODEL, WORKERS_EMBEDDING_MODEL } from "../../src/shared/embedding-models";
import { readExternal } from "../../src/shared/leaves";
import type { Db } from "../../src/shared/rebuild-text";
import { getPool } from "../../src/pool";
import { calibrate, formatReport } from "./lib/calibrate-embedder";
import { withScriptMinds } from "./lib/mind-source";

const USAGE = "usage: calibrate-embedder --mind SLUG [--seed N] [--keep-self] [--installed | --home DIR]";

function value(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  if (v === undefined || v.startsWith("--")) throw new Error(`${name} needs a value. ${USAGE}`);
  return v;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const slug = value(argv, "--mind")?.toUpperCase();
  if (!slug) throw new Error(`no --mind. ${USAGE}`);
  const seedText = value(argv, "--seed");
  const seed = seedText === undefined ? 1 : Number(seedText);
  if (!Number.isInteger(seed) || seed < 0) throw new Error(`--seed must be a whole number. ${USAGE}`);
  const home = value(argv, "--home");

  await withScriptMinds({ home, installed: argv.includes("--installed"), scriptPath: process.argv[1] ? realpathSync(process.argv[1]) : process.cwd(), purpose: "calibrate" }, async (minds) => {
    const mind = minds.find((m) => m.slug === slug);
    if (!mind) throw new Error(`no mind ${slug} is in this house (${minds.map((m) => m.slug).join(", ")}). Nothing was read.`);
    if (!(await readExternal(mind.env, "external_embedding"))) {
      throw new Error(`${slug}'s external_embedding switch is off, so its words may not be sent to Workers AI. Nothing was read.`);
    }
    const db = getPool(mind.env.POSTGRES.connectionString) as unknown as Db;
    const providers = { [WORKERS_EMBEDDING_MODEL]: EMBEDDING_PROVIDERS.workers, [GEMMA2_EMBEDDING_MODEL]: EMBEDDING_PROVIDERS["workers-gemma-2"] };
    const { report, proposals } = await calibrate(mind.env, db, {
      embed: (model, texts, task) => providers[model].embed(mind.env, texts, task),
      progress: (line) => console.error(line),
    }, { seed, keepSelf: argv.includes("--keep-self") });
    console.log(`== ${slug} (seed ${seed}) ==`);
    for (const line of formatReport(report, proposals)) console.log(line);
  });
}

main().catch((error) => {
  // The message of an error from the model or the database may carry anything: only its first line, cut short, and never a request.
  console.error(error instanceof Error ? error.message.split("\n")[0].slice(0, 300) : String(error));
  process.exitCode = 1;
});
