import { configuredBaseSlug } from "../minds/names";

export interface LocalMindConfig {
  slug: string;
  databaseUrl: string;
  apiKey: string;
  connectorSecret?: string;
  storageDir: string;
}

export interface LocalRuntimeConfig {
  host: string;
  port: number;
  dataDir: string;
  /** Whether a proxy in front of this server is trusted to say who is calling and whether it was https (LOCAL_MIND_TRUST_PROXY). */
  trustProxy: boolean;
  /** The base mind's slug (BASE_MIND_SLUG, which the settings must name): the first of `minds`, the one the server answers as when nobody is named. */
  baseSlug: string;
  minds: LocalMindConfig[];
}

export type Environment = Record<string, string | undefined>;

function requireValue(source: Environment, key: string): string {
  const value = source[key]?.trim();
  if (!value) throw new Error(`Missing required local Mind setting: ${key}`);
  return value;
}

function parsePort(value: string | undefined, fallback: number, label: string): number {
  if (!value) return fallback;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${label} must be an integer between 1 and 65535`);
  }
  return port;
}

/** Where the minds' databases are: LOCAL_POSTGRES_HOST and LOCAL_POSTGRES_PORT, with the defaults the connection strings use. */
export function postgresEndpoint(source: Environment): { host: string; port: number } {
  return {
    host: source.LOCAL_POSTGRES_HOST?.trim() || "127.0.0.1",
    port: parsePort(source.LOCAL_POSTGRES_PORT, 5432, "LOCAL_POSTGRES_PORT"),
  };
}

function parseTenantSlugs(raw: string | undefined, baseSlug: string): string[] {
  if (!raw?.trim()) return [];
  return Array.from(
    new Set(
      raw
        .split(",")
        .map((slug) => slug.trim().toUpperCase())
        .filter((slug) => slug && slug !== baseSlug),
    ),
  );
}

function databaseUrlFor(source: Environment, slug: string): string {
  const { host, port } = postgresEndpoint(source);
  const database = requireValue(source, `MIND_${slug}_DATABASE`);
  const username = requireValue(source, `MIND_${slug}_USER`);
  const password = requireValue(source, `MIND_${slug}_PASSWORD`);
  const url = new URL(`postgresql://${host}:${port}`);
  url.username = username;
  url.password = password;
  url.pathname = `/${database}`;
  return url.toString();
}

function mindConfigFor(source: Environment, slug: string, dataDir: string, baseSlug: string): LocalMindConfig {
  // The base mind's keys are the unprefixed MIND_API_KEY and MCP_CONNECTOR_SECRET; its database login is MIND_<BASE>_*.
  const isBase = slug === baseSlug;
  return {
    slug,
    databaseUrl: databaseUrlFor(source, slug),
    apiKey: requireValue(source, isBase ? "MIND_API_KEY" : `${slug}_MIND_API_KEY`),
    connectorSecret: source[isBase ? "MCP_CONNECTOR_SECRET" : `${slug}_MCP_CONNECTOR_SECRET`]?.trim() || undefined,
    storageDir: `${dataDir}/images/${slug.toLowerCase()}`,
  };
}

function assertUniqueCredentials(minds: LocalMindConfig[], source: Environment): void {
  const owners = new Map<string, string>();
  const register = (value: string | undefined, owner: string): void => {
    if (!value) return;
    const existing = owners.get(value);
    if (existing) {
      throw new Error(`Duplicate authorization credential configured for ${existing} and ${owner}`);
    }
    owners.set(value, owner);
  };

  for (const mind of minds) {
    register(mind.apiKey, `${mind.slug} Mind API`);
    register(mind.connectorSecret, `${mind.slug} MCP connector`);
  }
  register(source.ADMIN_KEY?.trim() || undefined, "ADMIN_KEY");
}

/** Where a server started by hand keeps the house's files when LOCAL_MIND_DATA_DIR does not say (an installed home sets its own folder). */
export const DEFAULT_DATA_DIR = "/var/lib/teiresias";

export function parseLocalRuntimeConfig(source: Environment): LocalRuntimeConfig {
  const dataDir = source.LOCAL_MIND_DATA_DIR?.trim() || DEFAULT_DATA_DIR;
  const baseSlug = configuredBaseSlug(source);
  const slugs = [baseSlug, ...parseTenantSlugs(source.TENANT_SLUGS, baseSlug)];
  const minds = slugs.map((slug) => mindConfigFor(source, slug, dataDir, baseSlug));
  assertUniqueCredentials(minds, source);
  return {
    baseSlug,
    host: source.LOCAL_MIND_HOST?.trim() || "127.0.0.1",
    port: parsePort(source.LOCAL_MIND_PORT, 8797, "LOCAL_MIND_PORT"),
    dataDir,
    trustProxy: /^(1|true|yes)$/i.test(source.LOCAL_MIND_TRUST_PROXY?.trim() ?? ""),
    minds,
  };
}
