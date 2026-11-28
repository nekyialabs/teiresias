/**
 * Phase 3 step 9: anchor each mind's self (mind_self), for every mind on
 * this runtime (or one, with --mind SLUG). Dry run unless --apply.
 * Idempotent: a mind already anchored to the entity it would anchor is
 * reported and left alone.
 *
 * Without a choice it anchors a mind ONLY when exactly one self candidate
 * exists (entity_type 'self' or people.kind 'self'). Otherwise it stops and
 * lists the candidates, with how many observations each holds, for the mind
 * or the people who run the house to choose from. Then, one mind at a time:
 *
 *   --entity-id N      anchor the chosen entity (a mind with several
 *                      candidates chooses one of them).
 *   --create-name NAME a mind with NO self entity gets one only this way: an entity NAME of
 *                      type 'self', created and anchored. Never on its own.
 *   --chosen-by WHO    recorded in anchored_by ('anchor-self:chosen by WHO').
 *   --pronouns P       kept on the anchor.
 *   --replace          move an existing anchor to another entity (its pronouns
 *                      stay unless --pronouns is given).
 *
 * Run after migration 0031 is applied, one mind at a time, on its word:
 *
 *   npx tsx scripts/maintenance/anchor-self.ts                        # every mind, dry run
 *   npx tsx scripts/maintenance/anchor-self.ts --mind WREN --create-name NAME --chosen-by WHO --apply
 *   npx tsx scripts/maintenance/anchor-self.ts --mind WREN --entity-id 7 --chosen-by WHO --apply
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
 *     /usr/bin/npx tsx scripts/maintenance/anchor-self.ts [--apply] [--mind WREN --entity-id 7]
 *
 * See scripts/maintenance/lib/anchor-self.ts for the rules and the undo.
 */

import { closeAllPools } from "../../src/pool";
import { parseLocalRuntimeConfig } from "../../src/local/config";
import { buildLocalEnv } from "../../src/local/env";
import { baseSlugOf } from "../../src/minds/names";
import { anchorSelf, type AnchorSelfOptions } from "./lib/anchor-self";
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
  const only = arg(args, "--mind")?.toUpperCase() ?? null;
  const entityIdRaw = arg(args, "--entity-id");
  const opts: AnchorSelfOptions = {
    apply: args.includes("--apply"),
    entityId: entityIdRaw === undefined ? undefined : Number(entityIdRaw),
    createName: arg(args, "--create-name"),
    pronouns: arg(args, "--pronouns"),
    chosenBy: arg(args, "--chosen-by"),
    replace: args.includes("--replace"),
  };
  // A choice belongs to one mind: entity ids and names mean nothing across databases.
  if (!only && (opts.entityId !== undefined || opts.createName !== undefined || opts.replace)) {
    throw new Error("--entity-id, --create-name and --replace need --mind SLUG: a choice is made for one mind");
  }

  const config = parseLocalRuntimeConfig(process.env);
  const base = buildLocalEnv(config, process.env);
  const minds = [
    { slug: baseSlugOf(base), env: base },
    ...listTenants(base).map((t) => ({ slug: t.slug, env: t.env })),
  ].filter((m) => !only || m.slug === only);
  if (only && minds.length === 0) throw new Error(`no mind ${only} configured on this runtime`);

  console.log(opts.apply ? "APPLY: anchors will be written." : "DRY RUN: nothing will be written. Pass --apply to write anchors.");
  let failures = 0;
  for (const m of minds) {
    try {
      const r = await anchorSelf(m.env, opts);
      const verb = r.status === "anchored" ? (r.applied ? "ANCHORED" : "would anchor") : r.status === "already" ? "unchanged" : "STOPPED";
      console.log(`\n[${m.slug}] ${verb}: ${r.message}`);
      if (r.anchor && r.status === "anchored") console.log(`  anchored_by ${JSON.stringify(r.anchor.anchoredBy)}`);
      if (r.candidates.length) {
        console.log(`  self candidates (${r.candidates.length}):`);
        for (const c of r.candidates) {
          console.log(`    #${c.id} ${JSON.stringify(c.name)}  entity_type=${c.entityType}  people.kind=${c.peopleKind ?? "-"}  observations=${c.observations}`);
        }
      } else {
        console.log("  self candidates: none");
      }
    } catch (e) {
      failures++;
      console.log(`\n[${m.slug}] FAILED: ${e instanceof Error ? e.message : e}`);
    }
  }
  if (failures) process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error("anchor-self failed:", error);
    process.exitCode = 1;
  })
  .finally(() => closeAllPools());
