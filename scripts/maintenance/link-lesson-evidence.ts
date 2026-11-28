/**
 * Say each lesson's evidence as `taught` links, one from each memory a lesson cites to the lesson (links round 3).
 * scripts/maintenance/lib/link-lesson-evidence.ts says what it writes; docs/links.md, "A lesson's evidence as links", says why.
 *
 * A dry run unless --apply: it counts exactly what a real run would write and changes nothing. --mind is required. It is safe to run again (a pair
 * already linked is left; a link the mind took back is not written again), and it refuses a mind whose links switch is off. The evidence column of
 * `lessons` is never changed. It prints counts only, never a memory's words.
 *
 *   npx tsx scripts/maintenance/link-lesson-evidence.ts --mind WREN
 *   npx tsx scripts/maintenance/link-lesson-evidence.ts --mind WREN --apply
 *   ... --home DIR | --installed       an installed house (as check-supersede.ts)
 *
 * Exit code 0 when done (or a dry run), 1 when refused, when a link failed, or when the run failed.
 */

import { realpathSync } from "node:fs";
import { backfillLessonEvidence, renderEvidenceBackfill } from "./lib/link-lesson-evidence";
import { withScriptMinds } from "./lib/mind-source";

const USAGE = "usage: npx tsx scripts/maintenance/link-lesson-evidence.ts --mind SLUG [--apply] [--installed | --home DIR]";

function value(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  if (v === undefined || v.startsWith("--")) throw new Error(`${name} needs a value. Nothing was changed. ${USAGE}`);
  return v;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const only = value(argv, "--mind")?.toUpperCase();
  if (!only) throw new Error(`--mind is required. Nothing was changed. ${USAGE}`);
  const apply = argv.includes("--apply");

  await withScriptMinds({ home: value(argv, "--home"), installed: argv.includes("--installed"), scriptPath: process.argv[1] ? realpathSync(process.argv[1]) : process.cwd(), purpose: "link-lesson-evidence" }, async (minds) => {
    const mind = minds.find((m) => m.slug === only);
    if (!mind) throw new Error(`no mind ${only} is configured on this runtime. Nothing was changed.`);
    const result = await backfillLessonEvidence(mind.env, apply);
    console.log(renderEvidenceBackfill(mind.slug, result, apply));
    if (result.refused || result.failed) process.exitCode = 1;
  });
}

if (process.argv[1] && /link-lesson-evidence\.(ts|mjs|js)$/.test(process.argv[1])) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
