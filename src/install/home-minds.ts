/**
 * An installed home's minds, as envs to do work with: what `teiresias embedder` and the bundled maintenance programs
 * (dist/maintenance/*.mjs, made by `npm run bundle:maintenance`) need to reach each mind's database and Workers AI from a house
 * that has no repository and no tsx, only the program and its home.
 *
 * It reads the home the way `teiresias backup` does and the server does: the settings file, the install state, the Postgres
 * the home owns (started for the duration when no Mind is running, used as it is when one is: src/install/target.ts), and the
 * same env the server is built from (src/local/env.ts), so a mind's database, its Cloudflare account (CF_ACCOUNT_ID and
 * CF_API_TOKEN in the settings file) and the minds added from the dashboard are found exactly as the server finds them.
 * Nothing secret is printed or taken from the command line: the secrets stay in the settings file.
 */
import { existsSync } from "node:fs";
import { dirname } from "node:path";

import { findAppRoot, migrationsDirOf } from "../cli/app-root";
import { buildLocalEnv } from "../local/env";
import { baseSlugOf } from "../minds/names";
import { closeAllPools } from "../pool";
import { listTenants } from "../tenant";
import type { Env } from "../types";
import { loadHouseConfig, runtimeConfig, runtimeSettings } from "./house-config";
import { mindLabels, registryNames } from "./labels";
import { findBundle, resolveLayout, type Environment } from "./paths";
import { PostgresError, openBundle, type PgBundle } from "./postgres";
import { requireState, withPostgres, type InstallContext } from "./target";

/** Open the Postgres bundle if there is one. A bundle that is there but wrong is said, not skipped. */
export async function loadBundle(env: Environment, appRoot: string | null): Promise<{ bundle: PgBundle | null; problem: string | null }> {
  const found = findBundle(env, appRoot, existsSync);
  if (!found) return { bundle: null, problem: null };
  try {
    return { bundle: await openBundle(found.binDir), problem: null };
  } catch (error) {
    return { bundle: null, problem: error instanceof Error ? error.message : "the Postgres folder cannot be used" };
  }
}

/** One mind of the home: its short name, what it is called to a person, and the env its work is done with. */
export interface HomeMind {
  slug: string;
  label: string;
  env: Env;
}

/** Something that hands `work` the home's minds. The real one is withHomeMinds; the tests of the commands pass their own. */
export type WithMinds = <T>(purpose: string, work: (minds: HomeMind[]) => Promise<T>) => Promise<T>;

/**
 * Run `work` with every mind of the home, the base mind first. The connections are closed after, whatever happens.
 * Throws NotSetUpError / ConfigError / PostgresError as the other database commands do (the caller says them).
 */
export async function withHomeMinds<T>(ctx: InstallContext, purpose: string, work: (minds: HomeMind[]) => Promise<T>): Promise<T> {
  const entries = loadHouseConfig(ctx.layout);
  return withPostgres(ctx, purpose, async (target) => {
    // The port is the one Postgres is on now (a Mind's, or the one started for this), not what install.json last said.
    const state = { ...requireState(ctx.layout), pgPort: target.port };
    const settings = runtimeSettings({ layout: ctx.layout, state, entries, adminPassword: null, pgBinDir: null, assetsDir: null });
    const config = runtimeConfig(settings);
    const base = buildLocalEnv(config, settings);
    const labels = mindLabels(entries, registryNames(ctx.layout.dataDir));
    const baseSlug = baseSlugOf(entries);
    const minds: HomeMind[] = [
      { slug: baseSlug, label: labels.of(baseSlug), env: base },
      ...listTenants(base).map((t) => ({ slug: t.slug, label: labels.of(t.slug), env: t.env })),
    ];
    try {
      return await work(minds);
    } finally {
      await closeAllPools();
    }
  }, { entries });
}

/**
 * The context a program that is not the `teiresias` command (a bundled maintenance program) needs to find a home: the same
 * steps main() in src/cli/index.ts takes. `scriptPath` is where the program is running from, so the app's own files (the
 * Postgres bundle beside it, migrations/postgres) are found by walking up from it.
 */
export async function homeContext(env: Environment, home: string | undefined, scriptPath: string, log: (line: string) => void): Promise<InstallContext> {
  const layout = resolveLayout(home ? { ...env, TEIRESIAS_HOME: home } : env);
  const appRoot = findAppRoot(dirname(scriptPath));
  if (appRoot && !process.env.TEIRESIAS_MIGRATIONS_DIR) process.env.TEIRESIAS_MIGRATIONS_DIR = migrationsDirOf(appRoot);
  const { bundle, problem } = await loadBundle(env, appRoot);
  if (problem) throw new PostgresError(problem);
  return { layout, bundle, appRoot, log };
}
