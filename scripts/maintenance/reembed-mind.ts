/**
 * Re-embed one mind's vectors into the space of its new embedder (--provider, a name in EMBEDDING_PROVIDERS; Cloudflare
 * Workers AI EmbeddingGemma 2 by default). A mind searches only vectors stamped with its own model (embeddings.embedding_model,
 * 0055); this moves the rest. Dry run by default. See docs/embedders.md. For an installed house, `teiresias embedder move`
 * does the same (it sets the mind's provider first, then runs this logic: src/install/embedder.ts).
 *
 *   npx tsx scripts/maintenance/reembed-mind.ts --mind WREN                  # counts per source type, nothing written
 *   npx tsx scripts/maintenance/reembed-mind.ts --mind WREN --apply          # re-embed, resumable
 *   npx tsx scripts/maintenance/reembed-mind.ts --mind WREN --apply --limit 500
 *   npx tsx scripts/maintenance/reembed-mind.ts --mind WREN --provider workers --apply
 *   node dist/maintenance/reembed-mind.mjs --home <folder> --mind WREN       # an installed house (npm run bundle:maintenance)
 *
 *   --provider NAME   the embedder to move into (default workers-gemma-2). The mind's
 *                     setting must already be this provider.
 *   --home DIR        an installed home, read as `teiresias backup` reads it (its settings file for the database and
 *                     Workers AI; secrets are never printed or taken from the command line)
 *
 * The order of a switch to another embedder:
 *   1. migration 0055 applied on the mind's database;
 *   2. mind_settings embedding_provider flipped to the provider's name (the
 *      mind then embeds new things there, within 60 s per process);
 *   3. this script with --apply (and the same --provider), at once.
 * Between 2 and 3 the mind's vector search sees only the rows already
 * re-embedded (a short recall dip, never a wrong ranking: it compares only
 * its own space), and the daemon's backfill also catches up under its cap.
 * So this refuses unless the setting is already that provider and 0055 is present;
 * there is no flag to get round either. Each row is embedded from the text
 * its writer embedded (src/shared/rebuild-text.ts) as a document; only its
 * vector and stamp change, and a row edited meanwhile is left for the next
 * run. Killed halfway, run it again: rows already of the target model are not
 * selected.
 *
 * Needs the service's database environment, as scripts/maintenance/forgetting-counts.ts
 * does (or --home); CF_ACCOUNT_ID and CF_API_TOKEN (Workers AI: Read).
 */

import { realpathSync } from "node:fs";

import { getPool } from "../../src/pool";
import { DEFAULT_EMBEDDING_PROVIDER, EMBEDDING_PROVIDERS } from "../../src/shared/embedding-providers";
import type { Db } from "../../src/shared/rebuild-text";
import { ReembedRefused, formatMindReembed, reembedMind } from "./lib/reembed-mind";
import { withScriptMinds } from "./lib/mind-source";

const USAGE =
  "usage: npx tsx scripts/maintenance/reembed-mind.ts --mind SLUG [--provider NAME] [--apply] [--limit N] [--installed | --home DIR]";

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
  const providerName = value(argv, "--provider") ?? DEFAULT_EMBEDDING_PROVIDER;
  if (!Object.hasOwn(EMBEDDING_PROVIDERS, providerName)) throw new Error(`--provider must be one of ${Object.keys(EMBEDDING_PROVIDERS).join(", ")}. ${USAGE}`);
  const provider = EMBEDDING_PROVIDERS[providerName];
  const limitText = value(argv, "--limit");
  const limit = limitText === undefined ? undefined : Number(limitText);
  if (limit !== undefined && !(Number.isInteger(limit) && limit > 0)) throw new Error(`--limit must be a positive whole number. ${USAGE}`);
  const home = value(argv, "--home");

  await withScriptMinds({ home, installed: argv.includes("--installed"), scriptPath: process.argv[1] ? realpathSync(process.argv[1]) : process.cwd(), purpose: "reembed" }, async (minds) => {
    const mind = minds.find((m) => m.slug === slug);
    if (!mind) throw new Error(`no mind ${slug} is configured on this runtime. Nothing was read.`);
    const db = getPool(mind.env.POSTGRES.connectionString) as unknown as Db;
    const out = await reembedMind(
      mind.env,
      db,
      (texts) => provider.embed(mind.env, texts, "document"),
      {
        provider: providerName,
        apply: argv.includes("--apply"),
        ...(limit !== undefined ? { limit } : {}),
        onProgress: (done) => console.error(`re-embedded ${Object.values(done.written).reduce((n, x) => n + x, 0)} so far`),
      },
    );
    console.log(`== ${slug} ==\n${formatMindReembed(out)}`);
  });
}

main()
  .catch((error) => {
    console.error(error instanceof ReembedRefused ? `refused: ${error.message}. Nothing was written.` : error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
