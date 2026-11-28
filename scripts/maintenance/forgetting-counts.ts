/**
 * The forgetting signals, counted per mind, as plain text for whoever shapes
 * the forgetting policy. Read-only: SELECTs, never a write.
 * src/memory/forgetting-counts.ts says what each number means.
 *
 * Per mind: live orphans; orphans read (access_count > 0, or in the last 30
 * days); orphans that surfaced after being marked; superseded orphans;
 * archived rows last read within the 30 days before their archive; and
 * superseded_by counts. For one mind named with --mind, also up to 20
 * superseded pairs (ids only, no content).
 *
 *   npx tsx scripts/maintenance/forgetting-counts.ts
 *   npx tsx scripts/maintenance/forgetting-counts.ts --mind WREN
 *
 * With --deep, also what the deep pass would find now and in 7, 14, 21 and
 * 28 days, if nothing were touched meanwhile: under the house numbers, under
 * the mind's own 'forgetting' row when it has one, and under --try '<json>'
 * (a 'forgetting' value stored nowhere, read as the pass would read it).
 * This is the F1 dry run.
 *
 *   npx tsx scripts/maintenance/forgetting-counts.ts --mind WREN --deep
 *   npx tsx scripts/maintenance/forgetting-counts.ts --mind WREN --deep \
 *     --try '{"medium":{"age":180,"untouched":90},"per_night":50}'
 *
 * On a server set up by hand, run it as the service account with the service environment:
 *
 *   sudo systemd-run --wait --pipe --collect \
 *     -p User=<service account> -p Group=<its group> \
 *     -p WorkingDirectory=<your checkout> \
 *     -p EnvironmentFile=/etc/teiresias/postgres-tenants.env \
 *     -p EnvironmentFile=/etc/teiresias/runtime.env \
 *     /usr/bin/npx tsx scripts/maintenance/forgetting-counts.ts
 */

import { closeAllPools } from "../../src/pool";
import { parseLocalRuntimeConfig } from "../../src/local/config";
import { buildLocalEnv } from "../../src/local/env";
import { baseSlugOf } from "../../src/minds/names";
import { listTenants } from "../../src/tenant";
import { countForgetting, previewDeep, renderDeepPreview, renderForgetting } from "../../src/memory/forgetting-counts";
import {
  ForgettingPolicyError,
  HOUSE_FORGETTING,
  parseForgettingPolicy,
  readForgettingPolicy,
  readMindSettingJson,
  type ForgettingPolicy,
} from "../../src/shared/mind-settings";

function arg(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const value = args[i + 1];
  if (value === undefined || value.startsWith("--")) throw new Error(`forgetting-counts: ${name} needs a value. Nothing was read.`);
  return value;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const only = arg(argv, "--mind")?.toUpperCase();
  const deep = argv.includes("--deep");
  const tryText = arg(argv, "--try");
  let tried: ForgettingPolicy | null = null;
  if (tryText !== undefined) {
    if (!deep) throw new Error("forgetting-counts: --try needs --deep. Nothing was read.");
    let raw: unknown;
    try {
      raw = JSON.parse(tryText);
    } catch {
      throw new Error("forgetting-counts: --try is not JSON. Nothing was read.");
    }
    try {
      tried = parseForgettingPolicy(raw);
    } catch (e) {
      throw new Error(`forgetting-counts: --try ${e instanceof Error ? e.message : String(e)}. Nothing was read.`);
    }
  }
  const config = parseLocalRuntimeConfig(process.env);
  const base = buildLocalEnv(config, process.env);
  const minds = [
    { slug: baseSlugOf(base), env: base },
    ...listTenants(base).map((t) => ({ slug: t.slug.toUpperCase(), env: t.env })),
  ].filter((m) => !only || m.slug === only);
  if (!minds.length) throw new Error(`forgetting-counts: no mind ${only} configured on this runtime. Nothing was read.`);

  console.log(`Forgetting signals, ${new Date().toISOString()}. Read-only.\n`);
  let failed = false;
  for (const mind of minds) {
    try {
      const counts = await countForgetting(mind.env, { samples: mind.slug === baseSlugOf(base) });
      console.log(renderForgetting(mind.slug, counts));
      if (deep) {
        console.log("the deep, if nothing is touched meanwhile (eligible, before any cap):");
        console.log(renderDeepPreview("house", HOUSE_FORGETTING, await previewDeep(mind.env, HOUSE_FORGETTING)));
        try {
          const own = await readForgettingPolicy(mind.env);
          console.log(own.own
            ? renderDeepPreview("own row", own, await previewDeep(mind.env, own))
            : "  own row: none (the house numbers apply)");
        } catch (e) {
          if (!(e instanceof ForgettingPolicyError)) throw e;
          const stored = await readMindSettingJson(mind.env, "forgetting");
          console.log(`  own row: present but unusable (${e.message}); stored ${JSON.stringify(stored)}. The deep pass moves nothing for this mind until it is fixed or deleted.`);
        }
        if (tried) console.log(renderDeepPreview("--try", tried, await previewDeep(mind.env, tried)));
      }
      console.log("");
    } catch (e) {
      failed = true;
      console.error(`== ${mind.slug} ==\ncould not count: ${e instanceof Error ? e.message : String(e)}\n`);
    }
  }
  if (failed) process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  })
  .finally(() => closeAllPools());
