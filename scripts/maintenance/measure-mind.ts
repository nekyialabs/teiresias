/**
 * Measure one mind as it really is (the optimisation plan's Phase B, 27 Nov 2026). READ-ONLY: everything runs in one
 * READ ONLY transaction that is rolled back, nothing is sent anywhere (no embedder, no model), and no memory's words are
 * printed. What it measures: ./lib/measure-mind.ts.
 *
 *   npx tsx scripts/maintenance/measure-mind.ts --mind SIMON                     # from a checkout, the service's environment
 *   node dist/maintenance/measure-mind.mjs --installed --mind SIMON             # the house installed for this user
 *   node dist/maintenance/measure-mind.mjs --home <folder> --mind SIMON > simon.md
 *
 *   --mind SLUG   the mind to read (required)
 *   --sample N    how many of its memories to use as questions for the search accuracy check (default 50)
 *   --names       print the names of things in the proximity sections (ids otherwise)
 *
 * Best run once the house has been up and used for a week or so: the index counts (B3) are since Postgres's statistics
 * began, and the night's times are the last 7 days.
 */

import { realpathSync } from "node:fs";

import { getPool } from "../../src/pool";
import { embeddingProviderFor } from "../../src/shared/mind-helpers";
import { mindTimeZone } from "../../src/shared/time";
import { measureMind } from "./lib/measure-mind";
import { withScriptMinds } from "./lib/mind-source";

const USAGE = "usage: measure-mind --mind SLUG [--sample N] [--names] [--installed | --home DIR]";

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
  const sampleText = value(argv, "--sample");
  const sample = sampleText === undefined ? 50 : Number(sampleText);
  if (!Number.isInteger(sample) || sample < 1 || sample > 1000) throw new Error(`--sample must be a whole number from 1 to 1000. ${USAGE}`);
  const home = value(argv, "--home");

  await withScriptMinds({ home, installed: argv.includes("--installed"), scriptPath: process.argv[1] ? realpathSync(process.argv[1]) : process.cwd(), purpose: "measure" }, async (minds) => {
    const mind = minds.find((m) => m.slug === slug);
    if (!mind) throw new Error(`no mind ${slug} is in this house (${minds.map((m) => m.slug).join(", ")}). Nothing was read.`);
    const model = (await embeddingProviderFor(mind.env)).model;
    const client = await getPool(mind.env.POSTGRES.connectionString).connect();
    try {
      console.log(await measureMind(client, slug, { timeZone: mindTimeZone(mind.env), model, sample, names: argv.includes("--names") }));
    } finally {
      client.release();
    }
  });
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message.split("\n")[0].slice(0, 300) : String(error));
  process.exitCode = 1;
});
