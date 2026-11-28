/**
 * Run ONE daemon pass (or the whole tick) for ONE mind, now, and say what it
 * did. Every pass is the daemon's own function (scripts/maintenance/lib/run-pass.ts
 * says which); nothing is re-implemented here. The run takes the mind's tick
 * lock, so it waits for nothing and never overlaps a running tick.
 *
 *   npx tsx scripts/maintenance/run-pass.ts --mind WREN --pass redolence
 *   npx tsx scripts/maintenance/run-pass.ts --mind WREN --pass dream --force
 *   npx tsx scripts/maintenance/run-pass.ts --mind WREN --pass dream --force --regenerate
 *   npx tsx scripts/maintenance/run-pass.ts --mind WREN --pass tick
 *
 * Passes: dream, parity, consolidation, reflection, redolence, event-gather,
 * backfill (embeddings), night-links, tick (the whole tick for this mind,
 * without the pulse).
 *
 * dream, parity and event-gather are night-only and refuse by day unless
 * --force. A forced dream still skips a night that already has its dream;
 * add --regenerate to replace it (the old dream row and vector are deleted).
 * A forced parity check still keeps its 20-hour limit. A forced dream also
 * skips the dormancy gate (the run says so when the mind is dormant); an
 * unforced one at night keeps it.
 *
 * redolence does what the tick does: no touch at rise, risers kept in the
 * risen table. consolidation and
 * reflection do nothing on a mind that keeps them home (external_* off).
 *
 * On a server set up by hand, run it as the service account with the service environment:
 *
 *   sudo systemd-run --wait --pipe --collect \
 *     -p User=<service account> -p Group=<its group> \
 *     -p WorkingDirectory=<your checkout> \
 *     -p EnvironmentFile=/etc/teiresias/postgres-tenants.env \
 *     -p EnvironmentFile=/etc/teiresias/runtime.env \
 *     -p Environment=NODE_OPTIONS=--dns-result-order=ipv4first \
 *     /usr/bin/npx tsx scripts/maintenance/run-pass.ts --mind WREN --pass parity --force
 */

import { closeAllPools } from "../../src/pool";
import { parseLocalRuntimeConfig } from "../../src/local/config";
import { buildLocalEnv } from "../../src/local/env";
import { baseSlugOf } from "../../src/minds/names";
import { listTenants } from "../../src/tenant";
import { parseRunPassArgs, runOnePass } from "./lib/run-pass";

async function main(): Promise<void> {
  const args = parseRunPassArgs(process.argv.slice(2));
  const config = parseLocalRuntimeConfig(process.env);
  const base = buildLocalEnv(config, process.env);
  const minds = [
    { slug: baseSlugOf(base), env: base },
    ...listTenants(base).map((t) => ({ slug: t.slug.toUpperCase(), env: t.env })),
  ];
  const mind = minds.find((m) => m.slug === args.mind);
  if (!mind) {
    throw new Error(`run-pass: no mind ${args.mind} on this runtime (configured: ${minds.map((m) => m.slug).join(", ")}). Nothing was run.`);
  }
  for (const line of await runOnePass(mind.env, args)) console.log(line);
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  })
  .finally(() => closeAllPools());
