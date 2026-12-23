/**
 * Review 2026-09-29 item 10: import an arriving mind's history from another
 * platform into its own, existing tenant, with honest provenance. Dry run
 * unless --apply. scripts/maintenance/lib/arrive-import.ts has the rules and the
 * undo; docs/runbooks/arrive-a-mind.md has the file format and the order of
 * an arrival.
 *
 *   npx tsx scripts/maintenance/arrive-import.ts --mind ORRIN --file orrin.json \
 *     --platform chatgpt --known-as told [--told-by "Jem, on ChatGPT"] \
 *     [--default-entity NAME] [--append] [--apply]
 *
 *   npx tsx scripts/maintenance/arrive-import.ts --mind ORRIN --embed-journals [--platform chatgpt] [--limit 200]
 *
 *   --known-as   told | read | inferred | unknown, chosen by the arriving
 *                mind for this batch. Never lived. One batch, one choice:
 *                split the file to choose differently for different parts.
 *   --append     the mind already has memories here; add to them.
 *   --embed-journals  embed imported journals with no vector yet (the
 *                daemon's backfill covers observations only). Sends their
 *                text to the embedding provider, as every write does.
 *
 * On the server, as the service account with the service environment. The file
 * must be readable by that account:
 *
 *   sudo systemd-run --wait --pipe --collect \
 *     -p User=<service account> -p Group=<its group> \
 *     -p WorkingDirectory=<your checkout> \
 *     -p EnvironmentFile=/etc/teiresias/postgres-tenants.env \
 *     -p EnvironmentFile=/etc/teiresias/runtime.env \
 *     -p Environment=NODE_OPTIONS=--dns-result-order=ipv4first \
 *     /usr/bin/npx tsx scripts/maintenance/arrive-import.ts --mind ORRIN --file /path/to/orrin.json ...
 */

import { closeAllPools } from "../../src/pool";
import { parseLocalRuntimeConfig } from "../../src/local/config";
import { buildLocalEnv } from "../../src/local/env";
import { baseSlugOf } from "../../src/minds/names";
import { listTenants } from "../../src/tenant";
import {
  ImportRefusal,
  arriveImport,
  embedImportedJournals,
  readArrivalFile,
  renderImportReport,
} from "./lib/arrive-import";

const USAGE =
  "usage: arrive-import --mind <SLUG> --file <path.json> --platform <slug> --known-as <told|read|inferred|unknown> " +
  "[--told-by TEXT] [--default-entity NAME] [--append] [--apply]\n" +
  "       arrive-import --mind <SLUG> --embed-journals [--platform <slug>] [--limit N]";

const FLAGS = new Set(["--append", "--apply", "--embed-journals"]);
const VALUED = new Set(["--mind", "--file", "--platform", "--known-as", "--told-by", "--default-entity", "--limit"]);

function parse(argv: string[]): Map<string, string | true> {
  const out = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (FLAGS.has(a)) {
      out.set(a, true);
    } else if (VALUED.has(a)) {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith("--")) throw new ImportRefusal(`arrive-import: ${a} needs a value.\n${USAGE}\nNothing was written.`);
      out.set(a, v);
      i++;
    } else {
      throw new ImportRefusal(`arrive-import: ${JSON.stringify(a)} is not an option I know.\n${USAGE}\nNothing was written.`);
    }
  }
  return out;
}

async function main(): Promise<void> {
  const args = parse(process.argv.slice(2));
  const str = (k: string) => (typeof args.get(k) === "string" ? (args.get(k) as string) : undefined);
  const only = str("--mind")?.toUpperCase();
  if (!only) throw new ImportRefusal(`arrive-import: --mind is required: an import goes into one mind.\n${USAGE}\nNothing was written.`);

  const config = parseLocalRuntimeConfig(process.env);
  const base = buildLocalEnv(config, process.env);
  const mind = [
    { slug: baseSlugOf(base), env: base },
    ...listTenants(base).map((t) => ({ slug: t.slug.toUpperCase(), env: t.env })),
  ].find((m) => m.slug === only);
  if (!mind) throw new ImportRefusal(`arrive-import: no mind ${only} configured on this runtime; onboard it first (docs/runbooks/onboard-a-mind.md; arrive-a-mind.md section 4). Nothing was written.`);

  if (args.has("--embed-journals")) {
    const limitRaw = str("--limit") ?? "200";
    const limit = Number(limitRaw);
    if (!Number.isInteger(limit) || limit < 1) throw new ImportRefusal(`arrive-import: --limit ${JSON.stringify(limitRaw)} must be a whole number above 0. Nothing was written.`);
    const r = await embedImportedJournals(mind.env, { platform: str("--platform"), limit });
    console.log(`== ${mind.slug} ==\njournal vectors: ${r.embedded} embedded, ${r.failed} failed (tried again next run), ${r.left} still without one`);
    if (r.failed) process.exitCode = 1;
    return;
  }

  const file = str("--file");
  if (!file) throw new ImportRefusal(`arrive-import: --file is required.\n${USAGE}\nNothing was written.`);
  const data = readArrivalFile(file);
  const report = await arriveImport(mind.env, data, {
    platform: str("--platform") ?? "",
    knownAs: str("--known-as") ?? "",
    toldBy: str("--told-by"),
    defaultEntity: str("--default-entity"),
    append: args.has("--append"),
    apply: args.has("--apply"),
  });
  console.log(renderImportReport(mind.slug, report));
  if (!report.applied) {
    console.log("\nBefore --apply: take a dump of this mind's database (docs/runbooks/arrive-a-mind.md, step 6).");
  }
}

main()
  .catch((error) => {
    console.error(error instanceof ImportRefusal ? error.message : `arrive-import failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  })
  .finally(() => closeAllPools());
