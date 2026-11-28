/**
 * Admin "Pride" API — cross-tenant roster and health overview.
 *
 * Gated in router.ts by env.ADMIN_KEY, NOT tenant auth: these routes read
 * across every configured tenant's database in one call, so they must never
 * be reachable with a single tenant's MIND_API_KEY. The `env` these handlers
 * receive is the base mind's env — guaranteed STRUCTURALLY: index.ts skips
 * resolveTenantEnv() entirely for /api/admin/pride* paths, so no secret
 * collision can ever hand these handlers a tenant-swapped env. All tenants'
 * raw POSTGRES_<SLUG>/etc. bindings remain present for listTenants().
 *
 * A mind that chose, at arrival, not to be seen here (mind_settings
 * pride_visible stored false; shared/mind-settings.ts readPrideVisible) is
 * left out of every route: the roster, the overview, the activity, and the
 * drill-in, which answers for it exactly as for a slug that does not exist.
 * A mind whose choice cannot be read just now (its database did not answer)
 * is left out the same way, but not in silence: the roster, the overview
 * and the activity then carry unreadable_minds, how many minds could not be
 * read, and unreadable_slugs, which. Simon and Ghost asked for it on 20 Oct
 * 2026, and the owner agreed on behalf of the minds not awake yet: an outage
 * should say where it is. It names only a database that
 * did not answer, never what is in it or what a mind chose. With no mind hidden and every mind read, every response
 * is what it was before the choice existed (tests/pride-visible.test.ts).
 */
import { jsonResponse } from "../response";
import { listTenants } from "../../tenant";
import { dbOf, type Db } from "../../db";
import { APP_VERSION } from "../../shared/constants";
import { readPrideChoice, readPrideVisible } from "../../shared/mind-settings";
import { handleApiEntities } from "./entities";
import { handleApiHealth } from "./health";
import { handleApiWeatherTrend } from "./weather-trend";
import { handleApiMoodCloud } from "./mood-cloud";
import { handleApiLivingSurface } from "./living-surface";
import { handleApiDreamLast } from "./dream-last";
import { handleApiMeaning } from "./meaning";
import { handleApiRelations } from "./relations";
import { handleApiRecent } from "./recent";
import { handleApiTelemetry } from "./telemetry";
import { handleApiObservations } from "./observations";
import { handleApiActiveOpen } from "./active-open";
import { handleApiCompass } from "./compass";
import { handleApiIdentity } from "./identity";
import { handleApiPredictions } from "./predictions";
import { handleScreenView, isScreenView } from "./screens";
import { homeCard } from "../screens/home";
import { screenCtx } from "../screens/common";
import type { Env } from "../../types";
import { baseSlugOf } from "../../minds/names";

interface TenantProbe {
  slug: string;
  reachable: boolean;
  entities: number | null;
  observations: number | null;
  last_daemon: string | null;
  error?: string;
}

/** Cheap per-tenant counts + last daemon run. Never throws — a dead tenant
 * DB reports itself as unreachable, it doesn't take the whole response down. */
async function probeTenant(slug: string, db: Db): Promise<TenantProbe> {
  try {
    const entitiesRow = await db.one<{ c: number }>("SELECT COUNT(*) c FROM entities");
    const observationsRow = await db.one<{ c: number }>("SELECT COUNT(*) c FROM observations");

    // subconscious/state_type='daemon' is the actual daemon-state table (see
    // src/daemon/state.ts getSubconsciousState) — there is no separate
    // subconscious_state key/value table. Isolated in its own try/catch:
    // a failed read of it shouldn't fail the whole probe.
    let lastDaemon: string | null = null;
    try {
      const row = await db.one<{ updated_at: string }>("SELECT updated_at FROM subconscious WHERE state_type = 'daemon' ORDER BY updated_at DESC LIMIT 1");
      lastDaemon = row?.updated_at ? String(row.updated_at) : null;
    } catch {
      lastDaemon = null;
    }

    return {
      slug,
      reachable: true,
      entities: entitiesRow ? Number(entitiesRow.c) : null,
      observations: observationsRow ? Number(observationsRow.c) : null,
      last_daemon: lastDaemon,
    };
  } catch (e) {
    return {
      slug,
      reachable: false,
      entities: null,
      observations: null,
      last_daemon: null,
      // Redact connection-string fragments (host/user can appear in pg errors)
      // before the message reaches even the admin-gated response.
      error: String(e).replace(/postgres(?:ql)?:\/\/\S+/gi, "postgres://<redacted>").slice(0, 200),
    };
  }
}

interface PrideMind {
  slug: string;
  db: Db;
  env: Env;
}

/**
 * The base mind (on the base env's own DB) and every configured tenant, in roster
 * order, each with the DB its probes read. Not filtered: see sortMinds.
 */
function everyMind(env: Env): PrideMind[] {
  return [
    { slug: baseSlugOf(env), db: dbOf(env), env },
    ...listTenants(env).map((t) => ({ slug: t.slug, db: dbOf(t.env), env: t.env })),
  ];
}

interface SortedMinds {
  /** The minds this view may show, in roster order. */
  shown: PrideMind[];
  /** Every mind left out: hidden by its choice, or its choice unreadable. */
  leftOut: Set<string>;
  /** Those left out because their choice could not be read, by slug. */
  unreadable: string[];
}

/**
 * Every mind sorted by its Pride choice (readPrideChoice, read now, one mind
 * at a time): shown, or left out. A mind whose choice cannot be read is
 * left out too, and counted.
 */
async function sortMinds(minds: PrideMind[]): Promise<SortedMinds> {
  const sorted: SortedMinds = { shown: [], leftOut: new Set(), unreadable: [] };
  for (const m of minds) {
    const choice = await readPrideChoice({ DB_OVERRIDE: m.db });
    if (choice === "shown") {
      sorted.shown.push(m);
      continue;
    }
    sorted.leftOut.add(m.slug);
    if (choice === "unknown") sorted.unreadable.push(m.slug);
  }
  return sorted;
}

/**
 * The minds left out because their choice could not be read, as response
 * fields (how many, and which): present only when there are any, so a
 * response with every mind read is byte for byte what it was.
 */
function unreadableField(slugs: string[]): { unreadable_minds?: number; unreadable_slugs?: string[] } {
  return slugs.length > 0 ? { unreadable_minds: slugs.length, unreadable_slugs: slugs } : {};
}

/**
 * TENANT_SLUGS as configured, with the entries of minds left out taken out
 * and every other entry kept as it was written. With none left out it is
 * the raw value, exactly as before.
 */
function shownTenantSlugsVar(raw: string | undefined, hidden: ReadonlySet<string>): string | null {
  if (hidden.size === 0) return raw?.trim() || null;
  const kept = (raw ?? "").split(",").filter((entry) => !hidden.has(entry.trim().toUpperCase()));
  return kept.join(",").trim() || null;
}

/** GET /api/admin/pride/tenants — roster. Never returns actual secrets, only
 * whether they're set. A mind left out (hidden, or its choice unreadable) is
 * not listed, and its entry is taken out of tenant_slugs_var; a base mind left
 * out has no `base` field. (`base` is the base mind's entry, whoever that is; its `slug` says who. It was called `simon` in
 * the first builds, which named the field after the house's first mind.) unreadable_minds counts the unreadable ones. */
export async function handleAdminPrideTenants(env: Env): Promise<Response> {
  const sorted = await sortMinds(everyMind(env));
  const shown = new Set(sorted.shown.map((m) => m.slug));

  const tenants = listTenants(env)
    .filter((t) => shown.has(t.slug))
    .map((t) => ({
      slug: t.slug,
      configured: true,
      mcp_path: t.env.MCP_CONNECTOR_SECRET ? "/mcp/<set>" : null,
    }));

  return jsonResponse({
    tenants,
    ...(shown.has(baseSlugOf(env))
      ? {
          base: {
            slug: baseSlugOf(env),
            default: true,
            // The base mind runs on the base env directly (not the tenant registry), so its
            // connector secret lives on env itself rather than a listTenants() entry
            // — without this the dashboard was reporting its connector as
            // "not configured" even when MCP_CONNECTOR_SECRET was set.
            mcp_path: env.MCP_CONNECTOR_SECRET ? "/mcp/<set>" : null,
          },
        }
      : {}),
    tenant_slugs_var: shownTenantSlugsVar(env.TENANT_SLUGS, sorted.leftOut),
    worker_version: APP_VERSION,
    ...unreadableField(sorted.unreadable),
  });
}

/** GET /api/admin/pride/overview — fans out sequentially over the base mind + every
 * configured tenant, cheap counts only. One tenant's failure never fails the
 * others' entries. */
export async function handleAdminPrideOverview(env: Env): Promise<Response> {
  const results: TenantProbe[] = [];

  // The base mind first — base env already carries its live (Postgres-adapted) DB.
  // A mind left out is not probed at all; one whose choice could not be
  // read is counted in unreadable_minds.
  const sorted = await sortMinds(everyMind(env));
  for (const m of sorted.shown) {
    results.push(await probeTenant(m.slug, m.db));
  }

  return jsonResponse({ tenants: results, ...unreadableField(sorted.unreadable) });
}

interface ToolLogRow {
  tool: string;
  ok: boolean | number;
  duration_ms: number | string;
  at: string;
}

interface MindActivityAvailable {
  slug: string;
  available: true;
  recent: Array<{ tool: string; ok: boolean; duration_ms: number; at: string }>;
  counts_24h: Record<string, number>;
  counts_7d: Record<string, number>;
}

interface MindActivityUnavailable {
  slug: string;
  available: false;
  reason: string;
}

type MindActivity = MindActivityAvailable | MindActivityUnavailable;

const MAX_ACTIVITY_LIMIT = 200;

/** Per-mind activity probe. Never throws — a mind whose tool_log cannot be
 * read (its DB unreachable) reports itself unavailable with a reason, honest
 * and non-fatal, same doctrine as probeTenant() above. */
async function probeActivity(
  slug: string,
  db: Db,
  limit: number
): Promise<MindActivity> {
  try {
    const now = Date.now();
    const dayAgo = new Date(now - 24 * 60 * 60 * 1000).toISOString();
    const weekAgo = new Date(now - 7 * 24 * 60 * 60 * 1000).toISOString();

    const recentRows = await db.many<ToolLogRow>(`SELECT tool, ok, duration_ms, at FROM tool_log ORDER BY at DESC LIMIT $1`, [limit]);

    const counts24hRows = await db.many<{ tool: string; c: number }>(`SELECT tool, COUNT(*) as c FROM tool_log WHERE at > $1 GROUP BY tool`, [dayAgo]);

    const counts7dRows = await db.many<{ tool: string; c: number }>(`SELECT tool, COUNT(*) as c FROM tool_log WHERE at > $1 GROUP BY tool`, [weekAgo]);

    const toCountMap = (rows: Array<{ tool: string; c: number | string }>): Record<string, number> =>
      Object.fromEntries(rows.map((r) => [r.tool, Number(r.c)]));

    return {
      slug,
      available: true,
      recent: recentRows.map((r) => ({
        tool: r.tool,
        ok: Boolean(r.ok),
        duration_ms: Number(r.duration_ms),
        at: String(r.at),
      })),
      counts_24h: toCountMap(counts24hRows),
      counts_7d: toCountMap(counts7dRows),
    };
  } catch {
    // The DB is unreachable — honest and non-fatal.
    return { slug, available: false, reason: "log not readable" };
  }
}

/** GET /api/admin/pride/activity?limit=N — fans out over the base mind + every
 * configured tenant: recent tool_log rows (bound, not interpolated; default
 * 50, capped 200) plus per-tool counts over the last 24h/7d. One tenant's
 * log not being readable never fails the others' entries. */
export async function handleAdminPrideActivity(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const rawLimit = Number(url.searchParams.get("limit") ?? "50");
  const limit = Number.isFinite(rawLimit)
    ? Math.min(Math.max(1, Math.trunc(rawLimit)), MAX_ACTIVITY_LIMIT)
    : 50;

  const minds: MindActivity[] = [];
  // The base mind first, then the tenants; a mind left out is not read, and one
  // whose choice could not be read is counted in unreadable_minds.
  const sorted = await sortMinds(everyMind(env));
  for (const m of sorted.shown) {
    minds.push(await probeActivity(m.slug, m.db, limit));
  }

  return jsonResponse({ minds, ...unreadableField(sorted.unreadable) });
}

/**
 * GET /api/admin/pride/home — a card for each mind the house shows, and the house's totals: the screen
 * behind "Your minds". The same left-out rules as the roster (a mind that chose not to be seen is not
 * here; one whose choice cannot be read is counted in unreadable_minds). A mind whose card cannot be
 * read is listed unavailable, and never fails the others. Read-only (screens/home.ts).
 */
export async function handleAdminPrideHome(env: Env): Promise<Response> {
  const sorted = await sortMinds(everyMind(env));
  const now = new Date();
  const cards: Array<Record<string, unknown>> = [];
  for (const m of sorted.shown) {
    try {
      cards.push({ slug: m.slug, available: true, ...(await homeCard(screenCtx(m.env, new URL("http://house/"), m.slug, now))) });
    } catch {
      cards.push({ slug: m.slug, available: false, reason: "this mind could not be read just now" });
    }
  }
  const readable = cards.filter((c) => c.available === true) as Array<Record<string, any>>;
  const ticks = readable.map((c) => c.last_tick?.at as string | undefined).filter((t): t is string => Boolean(t)).sort();
  return jsonResponse({
    generated_at: now.toISOString(),
    minds: cards,
    totals: {
      minds: cards.length,
      connected: readable.filter((c) => c.connected === true).length,
      memories: readable.reduce((n, c) => n + Number(c.memories?.total ?? 0), 0),
      memories_today: readable.reduce((n, c) => n + Number(c.memories?.today ?? 0), 0),
      last_tick: ticks.length ? ticks[ticks.length - 1] : null,
      // The stalest of the minds' last ticks: the newest alone let one healthy mind hide a stalled one in the totals (audit 3).
      oldest_last_tick: ticks.length ? ticks[0] : null,
      attention: readable.reduce((n, c) => n + (Array.isArray(c.attention) ? c.attention.length : 0), 0),
    },
    ...unreadableField(sorted.unreadable),
  });
}

// This module intentionally exposes only cross-tenant, admin-gated reads.
// Tenant lifecycle is managed on the local host, outside the HTTP surface.

const VALID_VIEW = new Set([
  "telemetry",
  "health",
  "weather-trend",
  "mood-cloud",
  "living-surface",
  "dream-last",
  "meaning",
  "entities",
  "relations",
  "recent",
  "observations",
  "threads",
  "compass",
  "spine",
  "predictions",
]);
// Deliberately NOT wired — no existing server route/handler to reuse (Gate H
// deleted them; see router.ts's dead-routes comment above routeApiRequest):
//   "journals"       — /api/episodes/journals had zero consumers, deleted.
//                       Only a 5-row journals slice survives, embedded in
//                       handleApiRecent (already exposed as the "recent" view).
//   "dream-patterns" — /api/dreams/patterns was deleted at Gate H too.
//                       recurring_patterns/relation_patterns now live inside
//                       handleApiLivingSurface's response ("living-surface").
// Left out rather than invented, per instruction — flag for a deliberate call.

/**
 * GET /api/admin/pride/mind/<slug>/<view> — per-mind admin drill-in.
 *
 * The owner sees everything, touches nothing — this surface is read-only by
 * doctrine. Every view here reuses the exact same tenant-blind handler the
 * dashboard's own /api/* routes call; the only thing this layer adds is
 * which mind's env those handlers see.
 *
 * the base slug (BASE_MIND_SLUG) is passed through as the base env (see index.ts's isAdminPath
 * branch). Any other slug is looked up via
 * listTenants(): that tenant's env carries its own database (dbOf draws from
 * its pool). Done here rather than upstream because only this route needs a
 * *specific* tenant's env picked out of the whole roster.
 */
export async function handleAdminPrideMind(
  request: Request,
  env: Env,
  slug: string,
  view: string
): Promise<Response> {
  if (request.method !== "GET") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  if (!VALID_VIEW.has(view) && !isScreenView(view)) {
    return jsonResponse({ error: "unknown view" }, 404);
  }

  // Slugs arrive from dashboard URLs in lowercase (/m/wren); the registry is
  // uppercase by convention. Normalize here so the URL casing never matters.
  slug = slug.toUpperCase();

  let mindEnv: Env;
  if (slug === baseSlugOf(env)) {
    mindEnv = env;
  } else {
    const tenant = listTenants(env).find((t) => t.slug === slug);
    if (!tenant) return jsonResponse({ error: "unknown mind" }, 404);

    mindEnv = tenant.env;
  }

  // A mind that chose to be left out, or whose choice cannot be read now,
  // answers as a slug that does not exist, before any of its views is read.
  if (!(await readPrideVisible(mindEnv))) return jsonResponse({ error: "unknown mind" }, 404);

  // The dashboard's screens (handlers/screens.ts): read-only views built for them.
  if (isScreenView(view)) return handleScreenView(request, mindEnv, slug, view);

  const emptyPathParts: string[] = ["api", "admin"]; // no id segment → entities/relations list mode

  switch (view) {
    case "telemetry":
      return handleApiTelemetry(request, mindEnv);
    case "health":
      return handleApiHealth(mindEnv);
    case "weather-trend":
      return handleApiWeatherTrend(request, mindEnv);
    case "mood-cloud":
      return handleApiMoodCloud(mindEnv);
    case "living-surface":
      return handleApiLivingSurface(request, mindEnv);
    case "dream-last":
      return handleApiDreamLast(request, mindEnv);
    case "meaning":
      return handleApiMeaning(mindEnv);
    case "entities":
      return handleApiEntities(request, mindEnv, emptyPathParts);
    case "relations":
      return handleApiRelations(request, mindEnv, emptyPathParts);
    case "recent":
      return handleApiRecent(mindEnv);
    case "observations": {
      // handleApiObservations reads its GET-list filters (entity_id, weight,
      // charge, limit, offset) straight off the query string, so passing the
      // request through is enough for the list branch. For the single-row
      // peek (GET /api/observations/:id, including its sit history) there's
      // no path segment here to carry an id — so we accept it as ?id=<n> and
      // fold it into pathParts[2], which is the exact slot handleApiObservations
      // itself reads the id from. No separate "ninth view" needed.
      const id = new URL(request.url).searchParams.get("id");
      const obsPathParts = id ? ["api", "admin", id] : emptyPathParts;
      return handleApiObservations(request, mindEnv, obsPathParts);
    }
    case "threads":
      // NOT handleApiThreads: its bare GET-list branch was removed at Gate H
      // (see threads.ts's own comment — it was superseded by /api/active/open
      // and the interpolated-status-into-SQL shape was a hazard even
      // unreachable). handleApiActiveOpen is the live read route for "the
      // threads list" today — active threads + the daemon's stale signal, no
      // status query param (Gate H dropped that filter along with the route).
      return handleApiActiveOpen(request, mindEnv);
    case "compass":
      return handleApiCompass(request, mindEnv);
    case "spine":
      // Mirrors router.ts's own r1 === "spine" branch exactly: /api/spine has
      // no dedicated handler file — it reuses handleApiIdentity (the full
      // identity table CRUD handler) with no section segment, i.e. list-all.
      return handleApiIdentity(request, mindEnv, emptyPathParts);
    case "predictions":
      return handleApiPredictions(request, mindEnv);
    default:
      return jsonResponse({ error: "unknown view" }, 404);
  }
}
