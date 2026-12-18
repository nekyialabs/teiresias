import type { Db } from "./db";
import type { House } from "./house/house";
import type { Minds } from "./minds/minds";
import type { UpdateNotice } from "./updates/notice";
import type { Updates } from "./updates/updates";

/** What the query layer needs to reach one mind's Postgres database: the connection string its pool is drawn from. */
export interface PostgresBinding {
  connectionString: string;
}

export interface Env {
  /** This mind's database connection; the query layer (db.ts) draws from its pool. */
  POSTGRES: PostgresBinding;
  /** A Db to use in place of the pool of POSTGRES: a long scan's own session (shared/long-scan.ts), or a test's double. Unset in production. */
  DB_OVERRIDE?: Db;
  /** This mind's image storage (a folder on disk behind the R2Bucket shape). */
  IMAGES: R2Bucket;
  /** Workers AI — dream-work composition (one call/night). Structurally typed
   * to avoid pinning @cloudflare/workers-types' Ai interface version. */
  WORKERS_AI: { run(model: string, options: Record<string, unknown>, request?: { signal?: AbortSignal }): Promise<unknown> };
  MIND_API_KEY: string;
  MCP_CONNECTOR_SECRET?: string;
  /** Stable tenant identity. Defaults to the base mind's slug (BASE_MIND_SLUG). */
  MIND_TENANT_SLUG?: string;
  /**
   * The house's base mind: the one the server answers as when nobody is named (BASE_MIND_SLUG in the server's settings,
   * read once by local/config.ts). The settings must name it; there is no default. A mind's env carries the house's, not its own.
   */
  BASE_MIND_SLUG?: string;
  /** Who this mind is, for text that names the mind (the dream-work prompt).
   * Base tenant: MIND_NAME / MIND_PRONOUNS, defaulting to a neutral sleeper / they. Other
   * tenants: <SLUG>_MIND_NAME / <SLUG>_MIND_PRONOUNS, resolved in tenant.ts. */
  MIND_NAME?: string;
  MIND_PRONOUNS?: string;
  /** The mind's local zone (IANA name): when its night falls and which date
   * a dream is keyed by. Base: MIND_TIMEZONE; a tenant's
   * <SLUG>_MIND_TIMEZONE overrides it (tenant.ts). Default Europe/London. */
  MIND_TIMEZONE?: string;
  /** Simon's wording, when he writes it, for telling the dream composer how
   * the night's fragments are known. Base tenant: DREAM_PROVENANCE_NOTE;
   * others: <SLUG>_DREAM_PROVENANCE_NOTE (tenant.ts). Empty by default and
   * not read by the composer yet (daemon/dream-compose.ts). */
  DREAM_PROVENANCE_NOTE?: string;
  /** The place the weather is read for (Open-Meteo, no key): "lat,lon", or a city name it can find. No default: with none set, no weather is asked (src/shared/weather-api.ts). */
  WEATHER_LOCATION?: string;
  /** The degrees the weather is shown in: "celsius" or "fahrenheit" (any case). Unset, or anything else, is fahrenheit (src/shared/weather-api.ts). */
  WEATHER_UNITS?: string;
  DASHBOARD_ALLOWED_ORIGIN?: string;
  /** The client id the Basic-auth door expects (MCP_BASIC_CLIENT_ID). Unset means "teiresias". */
  MCP_BASIC_CLIENT_ID?: string;
  /** The house door: the password, the signing of sessions, the limit on tries (src/house/). Unset means there is no sign-in on this deployment. */
  HOUSE?: House;
  /** Extra host names (comma-separated, name or name:port) the sign-in accepts besides loopback: a tunnel, a LAN name, your proxy's public name. */
  LOCAL_MIND_ALLOWED_HOSTS?: string;
  /** The settings file of an installed Teiresias (teiresias.env), which the first-run guide may change (src/install/settings-file.ts). Unset on a server whose settings are not kept by Teiresias. */
  LOCAL_MIND_SETTINGS_FILE?: string;
  /** The minds added from the dashboard, the audit log and the jobs that make and delete minds (src/minds/). Unset means only the minds the settings name. */
  MINDS?: Minds;
  /** Looking for updates: the house's list of releases, what it found and what the person chose (src/updates/). Unset on a server that has none; nothing here starts an update. */
  UPDATES?: Updates;
  /** What a mind's landing may know about updates: one read, no way to look, skip or start anything. This is all the mind-facing code (src/tools) is given. */
  UPDATE_NOTICE?: UpdateNotice;
  /** Set on the env of a mind the house has paused: the router refuses everything addressed to it (http/router.ts). */
  MIND_PAUSED?: boolean;
  /** The key a mind's browser sessions are made under, for a mind added from the dashboard (which has connectors, not one API key). Unset: the mind's API key is used. */
  MIND_SESSION_KEY?: string;
  // --- Multi-tenant admin ---
  // Comma-separated, uppercase tenant slugs (e.g. "BRAM" or "BRAM,LINNET").
  // Unset → no tenants besides the base mind (see tenant.ts).
  TENANT_SLUGS?: string;
  // Bearer secret for the /api/admin/pride/* roster + overview routes.
  // Unset means those routes are unreachable (fail closed), not open.
  ADMIN_KEY?: string;
  // --- A tenant's own keys (BRAM is the example of the pattern for any slug).
  // All optional: when absent the server serves its base mind alone.
  // When present, a request bearing a tenant's secret is routed to that tenant's separate
  // database + bucket. No shared rows, ever. A tenant is named by its slug
  // (POSTGRES_<SLUG>, IMAGES_<SLUG>, <SLUG>_MIND_API_KEY, <SLUG>_MCP_CONNECTOR_SECRET),
  // resolved dynamically in tenant.ts rather than declared here field-by-field. ---
  GHOST_MIND_API_KEY?: string;
  GHOST_MCP_CONNECTOR_SECRET?: string;
}

export interface MCPRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface MCPResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

export interface MCPToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** Sent as the tool's `_meta`: the six pinned tools of the new shape carry Claude Code's alwaysLoad (mcp/shape.ts). */
  _meta?: Record<string, unknown>;
}

export type MCPToolHandler = (
  env: Env,
  params: Record<string, unknown>
) => Promise<string>;

export type MCPToolHandlerMap = Record<string, MCPToolHandler>;
