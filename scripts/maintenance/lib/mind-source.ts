/**
 * The minds a maintenance program works on: from an installed home (`--home <folder>`, the way `teiresias backup` reads it:
 * src/install/home-minds.ts), or, with no --home, from the service's own environment as these scripts always did. The bundled
 * programs (npm run bundle:maintenance) are run with --home; from a checkout either works.
 */
import { closeAllPools } from "../../../src/pool";
import { parseLocalRuntimeConfig } from "../../../src/local/config";
import { buildLocalEnv } from "../../../src/local/env";
import { baseSlugOf } from "../../../src/minds/names";
import { listTenants } from "../../../src/tenant";
import { homeContext, withHomeMinds, type HomeMind } from "../../../src/install/home-minds";

export async function withScriptMinds<T>(
  options: { home?: string; installed?: boolean; scriptPath: string; purpose: string },
  work: (minds: HomeMind[]) => Promise<T>,
): Promise<T> {
  // --installed: the house installed at the default place for this user, found as `teiresias` itself finds it (src/install/paths.ts:
  // on Linux the XDG data and config folders, which --home cannot name together); --home: a home moved to one folder (TEIRESIAS_HOME).
  if (options.home !== undefined || options.installed) {
    const ctx = await homeContext(process.env, options.home, options.scriptPath, (line) => console.error(line));
    return withHomeMinds(ctx, options.purpose, work);
  }
  const config = parseLocalRuntimeConfig(process.env);
  const base = buildLocalEnv(config, process.env);
  const minds: HomeMind[] = [
    { slug: baseSlugOf(base), label: baseSlugOf(base), env: base },
    ...listTenants(base).map((t) => ({ slug: t.slug.toUpperCase(), label: t.slug.toUpperCase(), env: t.env })),
  ];
  try {
    return await work(minds);
  } finally {
    await closeAllPools();
  }
}
