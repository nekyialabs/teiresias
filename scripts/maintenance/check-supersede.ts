/**
 * A read-only check of the observations a mind has retired as replaced ("superseded"): which ones, by ids, both lengths,
 * dates and a word overlap. Never a memory's words. Read docs/supersede-check.md before changing anything: every repair is
 * the mind's own decision, and this program changes nothing (one READ ONLY transaction, one SELECT, then ROLLBACK).
 * src/memory/supersede-check.ts says what each figure is.
 *
 *   npx tsx scripts/maintenance/check-supersede.ts                     # every mind on this runtime
 *   npx tsx scripts/maintenance/check-supersede.ts --mind WREN
 *   npx tsx scripts/maintenance/check-supersede.ts --mind WREN --json  # every pair, as JSON
 *   npx tsx scripts/maintenance/check-supersede.ts --mind WREN --installed   # or --home DIR, an installed house
 *
 * On a server set up by hand, run it as the service account with the service environment (see scripts/maintenance/forgetting-counts.ts
 * for the systemd-run line). Exit code 0 when every mind was read, 1 when one could not be.
 */

import { realpathSync } from "node:fs";
import { checkSupersede, renderSupersedeReport, type SupersedeReport } from "../../src/memory/supersede-check";
import { withScriptMinds } from "./lib/mind-source";

const USAGE = "usage: npx tsx scripts/maintenance/check-supersede.ts [--mind SLUG] [--json] [--installed | --home DIR]";

function value(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  if (v === undefined || v.startsWith("--")) throw new Error(`${name} needs a value. Nothing was read. ${USAGE}`);
  return v;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const only = value(argv, "--mind")?.toUpperCase();
  const json = argv.includes("--json");
  const home = value(argv, "--home");

  await withScriptMinds({ home, installed: argv.includes("--installed"), scriptPath: process.argv[1] ? realpathSync(process.argv[1]) : process.cwd(), purpose: "check-supersede" }, async (minds) => {
    const chosen = minds.filter((m) => !only || m.slug === only);
    if (!chosen.length) throw new Error(`no mind ${only} is configured on this runtime. Nothing was read.`);
    const done: Array<{ mind: string; report: SupersedeReport }> = [];
    let failed = false;
    if (!json) console.log(`Supersede check, ${new Date().toISOString()}. Read-only; nothing was changed.\n`);
    for (const mind of chosen) {
      try {
        const report = await checkSupersede(mind.env);
        done.push({ mind: mind.slug, report });
        if (!json) console.log(`${renderSupersedeReport(mind.slug, report)}\n`);
      } catch (e) {
        failed = true;
        console.error(`== ${mind.slug} ==\ncould not read: ${e instanceof Error ? e.message : String(e)}\n`);
      }
    }
    if (json) console.log(JSON.stringify({ read_only: true, minds: done.map((d) => ({ mind: d.mind, ...d.report })) }, null, 2));
    if (failed) process.exitCode = 1;
  });
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
