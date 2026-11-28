/**
 * The house's configuration, made at init: the secrets and names the server's settings (src/local/config.ts) ask
 * for, written to teiresias.env in the config folder (0600) and nowhere else. Nothing here is printed.
 *
 * What the file does not hold, because the app works it out each time it starts: the folder, the host and the two
 * ports (install.json), the Postgres superuser's login (its pwfile) and where the dashboard and the Postgres bundle
 * are. Things a person may add by hand, such as CF_ACCOUNT_ID and CF_API_TOKEN for Workers AI, are read from the
 * same file.
 *
 * Bring-your-own Postgres is TEIRESIAS_POSTGRES=external in the file, with LOCAL_POSTGRES_HOST, _PORT, _ADMIN_USER
 * and _ADMIN_PASSWORD beside it; then the app starts no Postgres of its own.
 */
import { existsSync, readFileSync } from "node:fs";

import { parseLocalRuntimeConfig, type Environment, type LocalRuntimeConfig } from "../local/config";
import { databaseNamesFor } from "../minds/names";
import { parseEnvText, newSecret, renderEnvText, type EnvEntries } from "./envfile";
import type { Layout } from "./paths";
import { PG_SUPERUSER } from "./postgres";
import type { InstallState } from "./state";
import * as say from "../voice/cli";

export const EXTERNAL_MODE = "external";

export interface ExternalPostgres {
  host: string;
  port: number;
  user: string;
  password: string;
}

export interface NewConfigOptions {
  /** The first mind's slug, which `init` makes from its name (chooseBaseSlug) and writes as BASE_MIND_SLUG. */
  baseSlug: string;
  mindName: string;
  pronouns: string;
  timezone: string;
  external?: ExternalPostgres;
}

/** The IANA name of this machine's zone, or UTC if it cannot be told. */
export function systemTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export function isTimezone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** A fresh configuration for the base mind: BASE_MIND_SLUG, and the login, keys and details that go with that slug. */
export function generateHouseConfig(options: NewConfigOptions, secret: () => string = newSecret): EnvEntries {
  const baseSlug = options.baseSlug;
  const { database, role } = databaseNamesFor(baseSlug);
  const entries: EnvEntries = {};
  if (options.external) {
    entries.TEIRESIAS_POSTGRES = EXTERNAL_MODE;
    entries.LOCAL_POSTGRES_HOST = options.external.host;
    entries.LOCAL_POSTGRES_PORT = String(options.external.port);
    entries.LOCAL_POSTGRES_ADMIN_USER = options.external.user;
    entries.LOCAL_POSTGRES_ADMIN_PASSWORD = options.external.password;
  }
  entries.BASE_MIND_SLUG = baseSlug;
  Object.assign(entries, {
    [`MIND_${baseSlug}_DATABASE`]: database,
    [`MIND_${baseSlug}_USER`]: role,
    [`MIND_${baseSlug}_PASSWORD`]: secret(),
    MIND_API_KEY: secret(),
    MCP_CONNECTOR_SECRET: secret(),
    ADMIN_KEY: secret(),
    TENANT_SLUGS: "",
    MIND_NAME: options.mindName,
    MIND_PRONOUNS: options.pronouns,
    MIND_TIMEZONE: options.timezone,
  });
  return entries;
}

export const renderHouseConfig = (entries: EnvEntries): string => renderEnvText(entries, say.CONFIG_FILE_HEADER);

export class ConfigError extends Error {}

export function loadHouseConfig(layout: Layout): EnvEntries {
  if (!existsSync(layout.configFile)) throw new ConfigError(say.CONFIG_MISSING);
  return parseEnvText(readFileSync(layout.configFile, "utf8"));
}

export const isExternal = (entries: EnvEntries): boolean => entries.TEIRESIAS_POSTGRES === EXTERNAL_MODE;

/**
 * The settings bag the server is started from. The file's values first, then what the app knows each time it
 * starts, which wins: the folder, the loopback host, the two ports, and (when the app owns Postgres) the superuser.
 * The process's own environment is not mixed in, so a stray variable cannot change which house is served.
 */
export function runtimeSettings(args: {
  layout: Layout;
  state: InstallState;
  entries: EnvEntries;
  adminPassword: string | null;
  pgBinDir: string | null;
  assetsDir: string | null;
}): Environment {
  const { layout, state, entries } = args;
  const source: Environment = { ...entries };
  source.LOCAL_MIND_DATA_DIR = layout.dataDir;
  source.LOCAL_MIND_SETTINGS_FILE = layout.configFile;
  source.LOCAL_MIND_HOST = "127.0.0.1";
  source.LOCAL_MIND_PORT = String(state.serverPort);
  if (!isExternal(entries)) {
    source.LOCAL_POSTGRES_HOST = "127.0.0.1";
    source.LOCAL_POSTGRES_PORT = String(state.pgPort);
    source.LOCAL_POSTGRES_ADMIN_USER = PG_SUPERUSER;
    if (args.adminPassword) source.LOCAL_POSTGRES_ADMIN_PASSWORD = args.adminPassword;
  }
  // A house that answers to other names is reached through a proxy on this computer (tailscale serve, a reverse
  // proxy), which says whether the call was https: believe it, unless the settings say otherwise. The server only
  // believes a proxy that is itself on this computer (src/local/server.ts).
  if (source.LOCAL_MIND_TRUST_PROXY === undefined && (source.LOCAL_MIND_ALLOWED_HOSTS ?? "").split(",").some((name) => name.trim() !== "")) {
    source.LOCAL_MIND_TRUST_PROXY = "1";
  }
  if (args.pgBinDir) source.LOCAL_POSTGRES_BIN_DIR = args.pgBinDir;
  if (args.assetsDir) source.LOCAL_MIND_ASSETS_DIR = args.assetsDir;
  return source;
}

/** The server's parsed settings for this home. */
export function runtimeConfig(settings: Environment): LocalRuntimeConfig {
  return parseLocalRuntimeConfig(settings);
}

/** What it takes to log in to one mind's database, taken out of its connection string. */
export interface MindLogin {
  slug: string;
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
}

export function loginsOf(config: LocalRuntimeConfig): MindLogin[] {
  return config.minds.map((mind) => {
    const url = new URL(mind.databaseUrl);
    return {
      slug: mind.slug,
      host: url.hostname,
      port: Number(url.port),
      database: decodeURIComponent(url.pathname.slice(1)),
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
    };
  });
}
