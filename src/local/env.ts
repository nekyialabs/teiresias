import type { Env, PostgresBinding } from "../types";
import { postgresEndpoint, type Environment, type LocalMindConfig, type LocalRuntimeConfig } from "./config";
import { House } from "../house/house";
import { Minds } from "../minds/minds";
import { PostgresProvisioner, type PgAdminOptions } from "../minds/pg-admin";
import { createFileStore } from "./file-store";
import { createRestWorkersAi, workersAiRestConfig } from "./workers-ai";
import { Updates, type UpdatesOptions } from "../updates/updates";
import { makeStarter, type StarterOptions } from "../updates/starter";
import type { Layout } from "../install/paths";

function postgresFor(mind: LocalMindConfig): PostgresBinding {
  return { connectionString: mind.databaseUrl };
}

function copyOptional(source: Environment, target: Record<string, unknown>, key: string): void {
  const value = source[key]?.trim();
  if (value) target[key] = value;
}

export interface LocalEnvOptions {
  /** Tests only: stands in for the keys, the network, the clock and the kind of install of the update look. */
  updates?: Partial<UpdatesOptions>;
  /** How pg_dump is given the login's password when a mind is deleted with a backup (see PgAdminOptions.passfile). Unset: in its environment, as the house has always done it. */
  passfile?: PgAdminOptions["passfile"];
  /** The folder the app runs from (src/cli/app-root.ts): it tells an installed release from a checkout, which looks for updates but is updated with git. Unset: a checkout. */
  appRoot?: string | null;
  /**
   * The installed home this server serves, so the Update page can start an update (src/updates/starter.ts). Only the installed app
   * (src/install/runtime.ts) gives it; a server run any other way (a VPS, a test) cannot start one, and says so.
   */
  update?: { layout: Layout; starter?: Partial<StarterOptions> };
}

/**
 * The house's own minds (src/minds/). The Postgres login that makes and drops databases comes from the settings
 * only (LOCAL_POSTGRES_ADMIN_USER and LOCAL_POSTGRES_ADMIN_PASSWORD) and lives in the provisioner, nowhere else:
 * not in the env bag, not in a response, not in a log. Without it the server still serves and manages the minds
 * that exist, and says plainly that it cannot make or delete one.
 */
export function buildMinds(config: LocalRuntimeConfig, source: Environment, options: LocalEnvOptions = {}): Minds {
  const { host, port } = postgresEndpoint(source);
  const user = source.LOCAL_POSTGRES_ADMIN_USER?.trim();
  const password = source.LOCAL_POSTGRES_ADMIN_PASSWORD;
  const provisioner = user && password
    ? new PostgresProvisioner({ host, port, user, password, binDir: source.LOCAL_POSTGRES_BIN_DIR?.trim() || undefined, passfile: options.passfile })
    : null;
  return new Minds({ dir: config.dataDir, host, port, provisioner, baseSlug: config.baseSlug });
}

/**
 * Looking for updates (src/updates/). The house's release address comes from TEIRESIAS_RELEASES (the process's environment, then the
 * settings file), else the host built into the program. Building it reads and writes nothing; only a look does.
 */
export function buildUpdates(config: LocalRuntimeConfig, source: Environment, house: House, options: LocalEnvOptions = {}): Updates {
  return new Updates({
    dir: config.dataDir,
    appRoot: options.appRoot ?? null,
    settingsFile: source.LOCAL_MIND_SETTINGS_FILE?.trim() || undefined,
    env: process.env,
    // A house still being set up (no password yet, or the first-run guide not finished) makes no look on its own.
    inSetup: () => {
      try {
        if (!house.store.passwordSet()) return true;
        const progress = house.progress.read();
        return progress !== null && progress.finishedAt === null;
      } catch {
        return false;
      }
    },
    ...options.updates,
  });
}

export function buildLocalEnv(config: LocalRuntimeConfig, source: Environment, options: LocalEnvOptions = {}): Env {
  const baseSlug = config.baseSlug;
  const base = config.minds.find(({ slug }) => slug === baseSlug);
  if (!base) throw new Error(`Local Mind configuration does not include the base mind ${baseSlug}`);

  const bag: Record<string, unknown> = {
    POSTGRES: postgresFor(base),
    IMAGES: createFileStore(base.storageDir),
    WORKERS_AI: createRestWorkersAi(workersAiRestConfig(source)),
    MIND_API_KEY: base.apiKey,
    MCP_CONNECTOR_SECRET: base.connectorSecret,
    // The base mind's slug, on the base env and (through the spread in tenant.ts) on every mind's: what tells the base mind from the others.
    BASE_MIND_SLUG: baseSlug,
    MIND_TENANT_SLUG: baseSlug,
    TENANT_SLUGS: config.minds
      .filter(({ slug }) => slug !== baseSlug)
      .map(({ slug }) => slug)
      .join(","),
  };

  for (const mind of config.minds) {
    if (mind.slug === baseSlug) continue;
    bag[`POSTGRES_${mind.slug}`] = postgresFor(mind);
    bag[`IMAGES_${mind.slug}`] = createFileStore(mind.storageDir);
    bag[`${mind.slug}_MIND_API_KEY`] = mind.apiKey;
    if (mind.connectorSecret) {
      bag[`${mind.slug}_MCP_CONNECTOR_SECRET`] = mind.connectorSecret;
    }
    copyOptional(source, bag, `${mind.slug}_MIND_NAME`);
    copyOptional(source, bag, `${mind.slug}_MIND_PRONOUNS`);
    copyOptional(source, bag, `${mind.slug}_MIND_TIMEZONE`);
    copyOptional(source, bag, `${mind.slug}_DREAM_PROVENANCE_NOTE`);
  }

  for (const key of [
    "MIND_NAME",
    "MIND_PRONOUNS",
    "MIND_TIMEZONE",
    "DREAM_PROVENANCE_NOTE",
    "WEATHER_LOCATION",
    "WEATHER_UNITS",
    "DASHBOARD_ALLOWED_ORIGIN",
    "ADMIN_KEY",
    "MCP_BASIC_CLIENT_ID",
    "LOCAL_MIND_ALLOWED_HOSTS",
    "LOCAL_MIND_SETTINGS_FILE",
  ]) {
    copyOptional(source, bag, key);
  }
  // LAYA_URL, LAYA_KEY_FILE and LAYA_MODEL are no longer read (Laya is not part of Teiresias): a settings file that still has them
  // starts as before, the lines are ignored. So is WEATHER_API_KEY (the weather comes from Open-Meteo now, which needs no key),
  // and so is INTERNAL_KEY (the X-Internal-Key bypass is gone).

  const house = new House({ dir: config.dataDir });
  bag.HOUSE = house;
  bag.MINDS = buildMinds(config, source, options);
  // Looking for updates: the full object for the house's own routes and its daily look, and the one read a mind's landing may have.
  const updates = buildUpdates(config, source, house, options);
  if (options.update && options.appRoot) {
    updates.setStarter(makeStarter(updates, { layout: options.update.layout, installDir: options.appRoot, env: process.env, ...options.update.starter }));
  }
  bag.UPDATES = updates;
  bag.UPDATE_NOTICE = updates.notice();

  return bag as unknown as Env;
}
