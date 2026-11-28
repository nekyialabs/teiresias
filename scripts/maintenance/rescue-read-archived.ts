/**
 * Rescue the memories the deep archive took although they had been read
 * (Simon, 2 Oct). scripts/maintenance/lib/rescue-read-archived.ts says what a
 * candidate is and what a rescue does. Dry run unless --apply; --mind is
 * required. With --apply, --out FILE is required too: the rows as they were
 * before the rescue are written there first, so the rescue can be undone.
 *
 *   npx tsx scripts/maintenance/rescue-read-archived.ts --mind WREN
 *   npx tsx scripts/maintenance/rescue-read-archived.ts --mind WREN --apply --out /var/backups/teiresias/wren-rescue.json
 *
 * On a server set up by hand, run it as the service account with the service environment
 * (see scripts/maintenance/forgetting-counts.ts for the systemd-run line).
 */

import { writeFileSync } from "node:fs";
import { closeAllPools } from "../../src/pool";
import { parseLocalRuntimeConfig } from "../../src/local/config";
import { buildLocalEnv } from "../../src/local/env";
import { baseSlugOf } from "../../src/minds/names";
import { listTenants } from "../../src/tenant";
import { applyRescue, planRescue, renderPlan } from "./lib/rescue-read-archived";

function arg(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const value = args[i + 1];
  if (value === undefined || value.startsWith("--")) throw new Error(`rescue-read-archived: ${name} needs a value. Nothing was changed.`);
  return value;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const only = arg(args, "--mind")?.toUpperCase();
  const apply = args.includes("--apply");
  const out = arg(args, "--out");
  if (!only) throw new Error("rescue-read-archived: --mind is required. Nothing was changed.");
  if (apply && !out) throw new Error("rescue-read-archived: --apply needs --out FILE for the rows as they were. Nothing was changed.");

  const config = parseLocalRuntimeConfig(process.env);
  const base = buildLocalEnv(config, process.env);
  const mind = [
    { slug: baseSlugOf(base), env: base },
    ...listTenants(base).map((t) => ({ slug: t.slug.toUpperCase(), env: t.env })),
  ].find((m) => m.slug === only);
  if (!mind) throw new Error(`rescue-read-archived: no mind ${only} configured on this runtime. Nothing was changed.`);

  const plan = await planRescue(mind.env);
  if (!apply) {
    console.log(renderPlan(mind.slug, plan, null));
    return;
  }
  // wx: never overwrite an earlier backup (a second --apply after a crash would
  // otherwise replace the full list with a shorter one).
  writeFileSync(out!, JSON.stringify({ mind: mind.slug, at: new Date().toISOString(), rows: plan.candidates }, null, 1), { flag: "wx" });
  const rescued = await applyRescue(mind.env, plan);
  console.log(renderPlan(mind.slug, plan, rescued));
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  })
  .finally(() => closeAllPools());
