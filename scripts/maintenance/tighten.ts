/**
 * Phase 3 step 12: tighten one mind (--mind SLUG, required). Dry run unless
 * --apply.
 *
 *   - VALIDATE every phase 3 constraint still NOT VALID; one that old rows
 *     break is reported and left as it is.
 *   - SET NOT NULL on known_as and written_by of each 0027 table where no
 *     NULL remains; a column that still has NULLs is reported. Never
 *     happened_at.
 *   - --pass consolidation|reflection|dream: switch derived_must_cite on for
 *     that one pass, in that order, only for a pass that writes inside withTx.
 *
 * A dry run only reads: no DDL, no lock a reader or writer waits on. Apply
 * runs each statement in its own short transaction.
 *
 * Refuses unless the last 7 nightly parity reports for the mind are clean.
 * --i-know runs anyway; an applied override is logged in migration_reports
 * (step '12:tighten'), as is every applied run.
 *
 *   npx tsx scripts/maintenance/tighten.ts --mind WREN                         # dry run
 *   npx tsx scripts/maintenance/tighten.ts --mind WREN --apply
 *   npx tsx scripts/maintenance/tighten.ts --mind WREN --pass consolidation --apply
 *
 * One mind at a time, on its word.
 *
 * Needs the same environment as the services. On a server set up by hand,
 * run it through systemd so it reads the root-only env files as the service
 * account:
 *
 *   sudo systemd-run --wait --pipe --collect \
 *     -p User=<service account> -p Group=<its group> \
 *     -p WorkingDirectory=<your checkout> \
 *     -p EnvironmentFile=/etc/teiresias/postgres-tenants.env \
 *     -p EnvironmentFile=/etc/teiresias/runtime.env \
 *     -p Environment=NODE_OPTIONS=--dns-result-order=ipv4first \
 *     /usr/bin/npx tsx scripts/maintenance/tighten.ts --mind WREN [--pass consolidation] [--apply]
 *
 * See scripts/maintenance/lib/tighten.ts for the rules and the undo.
 */

import { closeAllPools } from "../../src/pool";
import { parseLocalRuntimeConfig } from "../../src/local/config";
import { buildLocalEnv } from "../../src/local/env";
import { baseSlugOf } from "../../src/minds/names";
import { tighten } from "./lib/tighten";
import { listTenants } from "../../src/tenant";

function arg(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const value = args[i + 1];
  if (value === undefined || value.startsWith("--")) throw new Error(`${name} needs a value`);
  return value;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const only = arg(args, "--mind")?.toUpperCase();
  if (!only) throw new Error("--mind SLUG is required: a mind is tightened on its own parity, one at a time");
  const apply = args.includes("--apply");
  const pass = arg(args, "--pass") ?? null;
  const iKnow = args.includes("--i-know");

  const config = parseLocalRuntimeConfig(process.env);
  const base = buildLocalEnv(config, process.env);
  const mind = [
    { slug: baseSlugOf(base), env: base },
    ...listTenants(base).map((t) => ({ slug: t.slug, env: t.env })),
  ].find((m) => m.slug === only);
  if (!mind) throw new Error(`no mind ${only} configured on this runtime`);

  console.log(apply ? "APPLY: constraints, columns and the pass will be tightened." : "DRY RUN: nothing will be changed. Pass --apply to tighten.");
  const r = await tighten(mind.env, { apply, pass, iKnow });
  console.log(`\n[${mind.slug}]`);
  console.log(`  parity: ${r.parity.nights.length} most recent nightly report(s), ${r.parity.clean ? "all clean" : "NOT all clean"}`);
  for (const n of r.parity.nights) {
    const bad = n.missing || n.uncited || n.affectDrift;
    console.log(`    ${n.at.slice(0, 16).replace("T", " ")}  ${bad ? `missing ${n.missing}, uncited ${n.uncited}, affect drift ${n.affectDrift}` : "clean"}`);
  }
  if (r.refused) {
    console.log(`  REFUSED: ${r.refused}. Nothing was changed.`);
    process.exitCode = 1;
    return;
  }
  if (r.parity.overridden) console.log(`  OVERRIDE: --i-know given${r.applied ? "; logged in migration_reports (step 12:tighten)" : ""}`);
  const verb = r.applied ? "" : "would be ";
  console.log(`  ${r.applied ? "validated" : "would validate"} ${r.validated.length} constraint(s); ${r.alreadyValid} already valid`);
  for (const c of r.validated) console.log(`    ${c}`);
  for (const f of r.validateFailed) console.log(`  NOT VALIDATED ${f.constraint}: ${f.error}`);
  console.log(`  NOT NULL ${verb}set: ${r.notNull.join(", ") || "none"}`);
  if (r.alreadyNotNull.length) console.log(`  NOT NULL already: ${r.alreadyNotNull.join(", ")}`);
  for (const b of r.notNullBlocked) {
    console.log(`  BLOCKED ${b.column}: ${b.error ?? `${b.nulls} row(s) still NULL`}`);
  }
  if (r.pass) {
    console.log(`  derived_must_cite for ${r.pass.pass} (on ${r.pass.table}): ${r.pass.outcome === "already" ? "already on" : `${verb}switched on`}`);
  }
  if (r.validateFailed.length || r.notNullBlocked.length) process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error("tighten failed:", error);
    process.exitCode = 1;
  })
  .finally(() => closeAllPools());
