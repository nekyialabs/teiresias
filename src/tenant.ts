/**
 * Tenant resolution — the single seam that makes one runtime serve many minds.
 *
 * The runtime is single-tenant (the base mind, named by BASE_MIND_SLUG) by default. When a tenant's bindings
 * are present, a request that authenticates with *that tenant's* secret is
 * transparently re-pointed at their database + image bucket + key before any
 * handler runs. Everything downstream is identity-blind: it just uses the
 * env it's handed.
 *
 * Isolation is structural, not filtered: each tenant gets a physically separate
 * Postgres database connection and a separate object bucket. The binding names
 * retain their historical Worker-compatible shape, but the canonical runtime
 * supplies local PostgreSQL connections and filesystem buckets. There is
 * no per-row owner column to forget — a missed `WHERE owner = ?` cannot leak one
 * mind into the other because the connection itself is different.
 *
 * Deliberate non-fallbacks: a tenant's R2 and connector secret do NOT fall back
 * to the base mind's. If a tenant's bucket is unbound, their image ops fail safe rather
 * than ever reading or writing the base mind's bucket. Better a clean error than a
 * quiet bleed.
 *
 * Convention: which env vars a tenant needs, by slug (e.g. "BRAM"):
 *   POSTGRES_<SLUG>         — their database connection binding (required)
 *   IMAGES_<SLUG>                — their object bucket binding (required)
 *   <SLUG>_MIND_API_KEY          — their bearer secret (required)
 *   <SLUG>_MCP_CONNECTOR_SECRET  — their /mcp/<secret> path secret (optional)
 * The roster of slugs to look for comes from TENANT_SLUGS (comma-separated,
 * uppercase). Unset or empty means the base mind only.
 *
 * Minds added from the dashboard (src/minds/) are served on top of these, from the registry in the data
 * directory: their secrets are connectors (a hash is kept, never the secret), they are found without a restart,
 * and a slug is never both. A paused mind is still found, and carries MIND_PAUSED so the router can say so.
 */
import type { Env, PostgresBinding } from "./types";
import type { TenantEntry } from "./minds/minds";
import { envSessionKey, sessionKeyOf } from "./house/house";
import { timingSafeEqual } from "./http/auth";
import { baseSlugOf } from "./minds/names";

/** Parse TENANT_SLUGS into a clean, uppercased, deduped-by-trim list. */
export function tenantSlugs(env: Env): string[] {
  const raw = env.TENANT_SLUGS?.trim();
  if (!raw) return [];
  // Deduped: a typo'd "BRAM,BRAM" must never run a tenant's daemon twice
  // in one scheduled tick (memory-writing passes are not idempotent).
  return Array.from(
    new Set(
      raw
        .split(",")
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean)
    )
  );
}

/** The secret a request is presenting, from any supported auth channel. */
function presentedSecret(request: Request, url: URL): string | null {
  const auth = request.headers.get("Authorization");
  if (auth?.startsWith("Bearer ")) return auth.slice(7).trim();
  if (auth?.startsWith("Basic ")) {
    try {
      const decoded = atob(auth.slice(6));
      const sep = decoded.indexOf(":");
      if (sep !== -1) return decoded.slice(sep + 1);
    } catch {
      /* malformed basic auth — no secret */
    }
  }
  // Connector path: /mcp/<secret>
  const m = url.pathname.match(/^\/mcp\/(.+)$/);
  if (m) return m[1];
  return null;
}

/**
 * Build one tenant's env (their DB, bucket, key) from the base env, or null
 * if that tenant is not configured on this deployment. Generalized version
 * of the original ghostEnv() — same strictness, no fallbacks: a tenant is
 * either fully configured (database + API key + object bucket, all three) or
 * not a tenant at all on this deployment.
 */
export function tenantEnvFor(slug: string, env: Env): Env | null {
  const bag = env as unknown as Record<string, unknown>;
  const postgres = bag[`POSTGRES_${slug}`] as PostgresBinding | undefined;
  const apiKey = bag[`${slug}_MIND_API_KEY`] as string | undefined;
  const r2 = bag[`IMAGES_${slug}`] as R2Bucket | undefined;
  const connectorSecret = bag[`${slug}_MCP_CONNECTOR_SECRET`] as string | undefined;

  if (!postgres || !apiKey || !r2) return null;

  return {
    ...env,
    MIND_PAUSED: env.MINDS?.isEnvPaused(slug) ? true : undefined,
    // Once paused from the house, its sessions are made under a key that has moved (house/house.ts envSessionKey).
    MIND_SESSION_KEY: env.MINDS && env.MINDS.envEpoch(slug) > 0 ? envSessionKey(apiKey, env.MINDS.envEpoch(slug)) : undefined,
    POSTGRES: postgres,
    IMAGES: r2, // no fallback — isolation over convenience
    MIND_API_KEY: apiKey,
    MCP_CONNECTOR_SECRET: connectorSecret, // undefined = Bearer-only
    MIND_TENANT_SLUG: slug,
    // A database double (tests, a long scan's session) is the base env's own: a tenant is its
    // POSTGRES, never the base's override.
    DB_OVERRIDE: undefined,
    // Set explicitly (even to undefined) so a tenant never inherits the base
    // mind's name through the spread above.
    MIND_NAME: bag[`${slug}_MIND_NAME`] as string | undefined,
    MIND_PRONOUNS: bag[`${slug}_MIND_PRONOUNS`] as string | undefined,
    DREAM_PROVENANCE_NOTE: bag[`${slug}_DREAM_PROVENANCE_NOTE`] as string | undefined,
    // A zone is the house's clock, not an identity: a tenant's own overrides,
    // otherwise it keeps the base MIND_TIMEZONE (then Europe/London).
    MIND_TIMEZONE: (bag[`${slug}_MIND_TIMEZONE`] as string | undefined) ?? env.MIND_TIMEZONE,
  };
}

/**
 * All tenants actually configured on this deployment: those named in TENANT_SLUGS, in that order, then the minds
 * added from the dashboard. Used by the daemon's scheduled loop, the admin Pride API, the sign-in door and
 * request-routing below, so they can never drift apart from what each considers a tenant. `paused` is true for a
 * mind the house has paused (the daemon skips it, its keys are refused); the base mind is never in this list.
 */
export function listTenants(env: Env): TenantEntry[] {
  const tenants: TenantEntry[] = [];
  for (const slug of tenantSlugs(env)) {
    const tenantEnv = tenantEnvFor(slug, env);
    if (tenantEnv) tenants.push({ slug, env: tenantEnv, paused: tenantEnv.MIND_PAUSED === true, source: "env" });
  }
  if (env.MINDS) {
    const taken = new Set(tenants.map((t) => t.slug));
    // A slug in the settings wins: a registry entry with the same slug (added by hand) is not served.
    for (const tenant of env.MINDS.tenants(env)) if (!taken.has(tenant.slug)) tenants.push(tenant);
  }
  return tenants;
}


/**
 * The tenant a mind's session cookie is for, or the base env. A cookie selects a mind only if it verifies
 * for that mind (signature, epoch, expiry, the mind's current key); a request with an Authorization header
 * is judged by that header alone, so a cookie never redirects it. Selecting an env is not authorization:
 * the router asks again (http/auth.ts authorizeMindRead).
 */
function sessionTenantEnv(request: Request, env: Env, tenants: TenantEntry[]): Env {
  if (!env.HOUSE || request.headers.get("Authorization")) return env;
  for (const tenant of tenants) {
    // A paused mind has no session that is good.
    if (tenant.paused) continue;
    const identity = env.HOUSE.identify(request, (slug) => (slug === tenant.slug ? sessionKeyOf(tenant.env) : undefined));
    if (identity?.kind === "mind" && identity.mind === tenant.slug) return tenant.env;
  }
  return env;
}

/**
 * Resolve which mind a request is for. A tenant only when their bindings
 * exist AND the presented secret matches one of their secrets. Everything
 * else — including every unauthenticated/public request — stays the base mind
 * (today's exact behavior); the downstream auth check still rejects bad
 * credentials, now per-tenant.
 */
export function resolveTenantEnv(request: Request, env: Env): Env {
  const tenants = listTenants(env);
  // With no tenants and no registry there is nothing to choose between. (A registry also holds the first mind's own
  // connectors, so its presence is enough to look further.)
  if (tenants.length === 0 && !env.MINDS) return env;

  const url = new URL(request.url);
  const secret = presentedSecret(request, url);
  if (!secret) return sessionTenantEnv(request, env, tenants);

  const bag = env as unknown as Record<string, unknown>;
  for (const tenant of tenants) {
    const tenantSecrets = [
      bag[`${tenant.slug}_MIND_API_KEY`] as string | undefined,
      bag[`${tenant.slug}_MCP_CONNECTOR_SECRET`] as string | undefined,
    ].filter((s): s is string => Boolean(s));

    if (tenantSecrets.some((s) => timingSafeEqual(secret, s))) return tenant.env;
  }

  // A connector of a mind added from the dashboard: its hash is compared, never a stored secret. The env that
  // comes back carries exactly this secret as the mind's key, so the router's own checks pass for it and for
  // no other string.
  const match = env.MINDS?.matchConnector(secret);
  if (match && !env.MINDS!.unavailableReason(match.mind.slug) && !tenants.some((t) => t.source === "env" && t.slug === match.mind.slug)) {
    if (match.mind.status === "active") env.MINDS!.touchConnector(match.mind.slug, match.connector.id);
    return env.MINDS!.envFor(match.mind, env, secret);
  }

  // A connector of the first mind: it answers as the base mind, with exactly this secret as its key.
  const baseConnector = env.MINDS?.matchBaseConnector(secret);
  if (baseConnector) {
    env.MINDS!.touchConnector(baseSlugOf(env), baseConnector.id);
    return env.MINDS!.envForBase(env, secret);
  }

  return env;
}
