import {
  authorizeAdmin,
  authorizeMindRead,
  createUnauthorizedMcpResponse,
  isAuthorizedConnectorBearer,
  isAuthorizedConnectorPath,
  isAuthorizedRequest,
  type AuthVerdict
} from "./auth";
import { handleHouseApi, isHouseApiPath } from "./handlers/session";
import { handleMindsAdmin, isMindsAdminPath } from "./handlers/minds";
import { handleSetupAdmin, isSetupAdminPath } from "./handlers/setup";
import { handleUpdatesAdmin, isUpdatesAdminPath } from "./handlers/updates";
import { MIND_SESSION_READ_ONLY, NEEDS_CSRF_HEADER } from "../voice/house";
import { MIND_PAUSED_REFUSAL } from "../voice/minds";
import { createApiPreflightResponse, withSecurityHeaders } from "./response";
import { handleSelfView } from "./handlers/screens";
import {
  handleAdminPrideActivity,
  handleAdminPrideHome,
  handleAdminPrideMind,
  handleAdminPrideOverview,
  handleAdminPrideTenants
} from "./handlers/pride";
import type { Env } from "../types";
import { integerParameter, ParameterError } from "../shared/parameters";
import { errClass, stackFrames } from "../shared/err-class";
import { TOOL_EMBED_BUDGET_MS, withEmbedBudget } from "../shared/embed-budget";
import { ReceiptHit } from "../memory/receipts";
import { receiptedApiRequest } from "./receipts";
import { dbOf } from "../db";

/**
 * The `/api/*` surface is two-tier (pruned Gate H, Mind Reshape 2 Wave 4):
 *
 * 1. Dashboard-consumed — routes the Observatory actually fetches:
 *    /telemetry, /bonds(/:name), /compass, /episodes/recent,
 *    /active/open, /weather(/trend|/cloud), /dreams/proposals, /dreams/living-surface,
 *    /spine, plus /active/threads' non-list verbs (GET-by-id, POST, PUT, DELETE).
 * 2. Ops/manual surface — no dashboard consumer, kept deliberately as hands
 *    when MCP is down, curl/external workflows, or future Observatory drill-ins.
 *    Marked inline below with "ops/manual surface, documented — Gate H".
 *
 * Routes with neither dashboard nor manual justification were deleted in
 * Gate H: /health-scores, /stats, /heat (superseded by /telemetry),
 * /dreams/surface (superseded by /dreams/living-surface), /dreams/patterns,
 * /ritual/orient|ground (MCP calls the handler functions directly, never HTTP),
 * /episodes/journals, /active/tensions (MCP's active_tense already owns full
 * tension CRUD; this HTTP copy had zero consumers), and /active/threads' bare
 * GET-list (superseded by /active/open — its other verbs survive, see above).
 */
interface AppRouteHandlers {
  processSubconscious(env: Env): Promise<{ ran: boolean }>;
  handleApiEntities(
    request: Request,
    env: Env,
    pathParts: string[]
  ): Promise<Response>;
  handleApiObservations(
    request: Request,
    env: Env,
    pathParts: string[]
  ): Promise<Response>;
  handleApiThreads(
    request: Request,
    env: Env,
    pathParts: string[]
  ): Promise<Response>;
  handleApiSearch(request: Request, env: Env): Promise<Response>;
  handleApiIdentity(
    request: Request,
    env: Env,
    pathParts: string[]
  ): Promise<Response>;
  handleApiRelations(
    request: Request,
    env: Env,
    pathParts: string[]
  ): Promise<Response>;
  handleApiContext(
    request: Request,
    env: Env,
    pathParts: string[]
  ): Promise<Response>;
  handleApiBulkObservations(request: Request, env: Env): Promise<Response>;
  handleApiProcess(env: Env): Promise<Response>;
  handleApiDream(request: Request, env: Env): Promise<Response>;
  handleApiHealth(env: Env): Promise<Response>;
  handleApiRecent(env: Env): Promise<Response>;
  handleApiInnerWeather(env: Env): Promise<Response>;
  handleApiProposals(
    request: Request,
    env: Env,
    pathParts: string[]
  ): Promise<Response>;
  handleApiOrphans(
    request: Request,
    env: Env,
    pathParts: string[]
  ): Promise<Response>;
  handleApiArchive(
    request: Request,
    env: Env,
    pathParts: string[]
  ): Promise<Response>;
  handleApiObservationVersions(
    request: Request,
    env: Env,
    obsId: number
  ): Promise<Response>;
  // Region-namespaced additions
  handleApiCompass(request: Request, env: Env): Promise<Response>;
  handleApiBonds(
    request: Request,
    env: Env,
    pathParts: string[]
  ): Promise<Response>;
  handleApiActiveOpen(request: Request, env: Env): Promise<Response>;
  handleApiWeatherTrend(request: Request, env: Env): Promise<Response>;
  handleApiMoodCloud(env: Env): Promise<Response>;
  handleApiLivingSurface(request: Request, env: Env): Promise<Response>;
  handleApiDreamLast(request: Request, env: Env): Promise<Response>;
  handleApiTelemetry(request: Request, env: Env): Promise<Response>;
  handleApiDrivesEnv(request: Request, env: Env): Promise<Response>;
  handleApiPredictions(request: Request, env: Env): Promise<Response>;
  handleApiCue(request: Request, env: Env): Promise<Response>;
  handleApiLessonTriggers(request: Request, env: Env): Promise<Response>;
  handleMCPRequest(request: Request, env: Env): Promise<Response>;
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

/** The refusal for a verdict of the auth checks (http/auth.ts), or null when the request may go on. */
function refusalFor(verdict: AuthVerdict, request: Request, env: Env): Response | null {
  if (verdict === "ok") return null;
  const refusal =
    verdict === "csrf" ? jsonResponse({ error: NEEDS_CSRF_HEADER }, 403)
    : verdict === "read-only" ? jsonResponse({ error: MIND_SESSION_READ_ONLY }, 403)
    : jsonResponse({ error: "Unauthorized" }, 401);
  return withSecurityHeaders(refusal, request, env, { api: true });
}

async function routeApiRequest(
  request: Request,
  env: Env,
  handlers: AppRouteHandlers,
  pathParts: string[]
): Promise<Response> {
  // Shifts pathParts to drop the region segment so existing handlers see their
  // original shape. e.g. /api/active/threads/123 → handler sees [api, threads, 123]
  const shifted = (): string[] => [pathParts[0], ...pathParts.slice(2)];

  try {
    const r1 = pathParts[1];
    const r2 = pathParts[2];

    // ─── A mind reads about itself (the dashboard's read API, handlers/screens.ts) ───
    if (r1 === "self") return await handleSelfView(request, env, r2);

    // ─── Cross-cutting (top-level) ───
    // ops/manual surface, documented — Gate H (no dashboard consumer; curl/manual door)
    if (r1 === "search") return await handlers.handleApiSearch(request, env);
    // ops/manual surface, documented — Gate H (dashboard's /health page route is separate)
    if (r1 === "health") return await handlers.handleApiHealth(env);
    if (r1 === "telemetry") return await handlers.handleApiTelemetry(request, env);
    // ops/manual surface, documented — Gate H
    if (r1 === "process" && request.method === "POST") return await handlers.handleApiProcess(env);
    if (r1 === "dream" && request.method === "POST") return await handlers.handleApiDream(request, env);
    // The cue a Claude Code hook puts under the person's message (docs/cue.md). A POST, so a mind's own session cannot reach it.
    if (r1 === "cue" && request.method === "POST") return await handlers.handleApiCue(request, env);
    // The lesson triggers a Claude Code PreToolUse hook matches, and its report that one held a call (docs/cue.md, "Lesson triggers").
    if (r1 === "lesson-triggers") return await handlers.handleApiLessonTriggers(request, env);

    // ─── Raw data accessors (top-level) ───
    // ops/manual surface, documented — Gate H: my hands when MCP is down + future Observatory drill-ins
    if (r1 === "entities") return await handlers.handleApiEntities(request, env, pathParts);

    // ops/manual surface, documented — Gate H
    if (r1 === "observations") {
      if (r2 === "bulk") return await handlers.handleApiBulkObservations(request, env);
      if (pathParts[3] === "versions") {
        return await handlers.handleApiObservationVersions(request, env, integerParameter(r2, "observation id"));
      }
      return await handlers.handleApiObservations(request, env, pathParts);
    }

    // ops/manual surface, documented — Gate H
    if (r1 === "relations") return await handlers.handleApiRelations(request, env, pathParts);
    // ops/manual surface, documented — Gate H
    if (r1 === "context") return await handlers.handleApiContext(request, env, pathParts);
    // ops/manual surface, documented — Gate H
    if (r1 === "archive") return await handlers.handleApiArchive(request, env, pathParts);

    // ─── Spine region ───
    // ops/manual surface, documented — Gate H (identity/spine table CRUD)
    if (r1 === "spine") return await handlers.handleApiIdentity(request, env, shifted());

    // ─── Compass region ───
    if (r1 === "compass") return await handlers.handleApiCompass(request, env);

    // ─── Bonds region ───
    if (r1 === "bonds") return await handlers.handleApiBonds(request, env, pathParts);

    // ─── Episodes region ───
    if (r1 === "episodes") {
      if (r2 === "recent") return await handlers.handleApiRecent(env);
    }

    // ─── Active region ───
    if (r1 === "active") {
      if (r2 === "threads") {
        // Gate H: bare GET-list (no id) is dead — superseded by GET /active/open,
        // the dashboard's canonical thread read. Everything else (GET-by-id,
        // POST create/resolve, PUT, DELETE) still routes here: thread.ts's MCP-side
        // update/delete branches were removed in Wave 1 (§3 cleanup), so this file
        // is now the ONLY door for thread update/delete. Don't delete further.
        if (!(request.method === "GET" && !pathParts[3])) {
          return await handlers.handleApiThreads(request, env, shifted());
        }
      }
      if (r2 === "open") return await handlers.handleApiActiveOpen(request, env);
    }

    // ─── Weather region ───
    if (r1 === "weather") {
      if (!r2) return await handlers.handleApiInnerWeather(env);
      if (r2 === "trend") return await handlers.handleApiWeatherTrend(request, env);
      // The mood cloud's weighted words, for the Observatory to draw (0033).
      if (r2 === "cloud") return await handlers.handleApiMoodCloud(env);
    }

    // ─── Predictions region — the ledger of claims. Read-only HTTP door;
    // writes only exist through the MCP predict_* verbs (predictions.ts). ───
    if (r1 === "predictions") return await handlers.handleApiPredictions(request, env);

    // ─── Drives region (sensorium inbound — spec §Sensorium 1) ───
    // ops/manual surface, documented — Gate H (an outside client posts env payloads here)
    if (r1 === "drives") {
      if (r2 === "env" && request.method === "POST") {
        return await handlers.handleApiDrivesEnv(request, env);
      }
    }

    // ─── Dreams region ───
    if (r1 === "dreams") {
      if (r2 === "living-surface") return await handlers.handleApiLivingSurface(request, env);
      // ops/manual surface, documented — Gate H
      if (r2 === "last") return await handlers.handleApiDreamLast(request, env);
      // ops/manual surface, documented — Gate H
      if (r2 === "proposals") return await handlers.handleApiProposals(request, env, shifted());
      // ops/manual surface, documented — Gate H
      if (r2 === "orphans") return await handlers.handleApiOrphans(request, env, shifted());
    }

    return jsonResponse({ error: "Unknown API endpoint" }, 404);
  } catch (error) {
    // A duplicate of a request already written (memory/receipts.ts): not a failure; the receipt answers it, one level up.
    if (error instanceof ReceiptHit) throw error;
    // A refusal of the request's own shape says what was wrong with it (ParameterError: our words, never the
    // caller's). Anything else is ours to know, not the caller's to be shown: the message of a database or
    // library error can carry SQL, a connection string or another row's text. It goes to the server log.
    if (error instanceof ParameterError) return jsonResponse({ error: error.message }, 400);
    const where = pathParts.slice(0, 3).map((part) => (/^[A-Za-z_-]{1,40}$/.test(part) ? part : ":id")).join("/");
    // The class (SQLSTATE and constraint for a database error) and the first frames, never the message.
    const frames = stackFrames(error);
    console.error(`[api] ${request.method} /${where} failed (${errClass(error)})${frames ? ` at ${frames}` : ""}`);
    // DRAFT (Fable): for Simon
    return jsonResponse({ error: "That did not work, and nothing more can be said from here; the cause is in the server log." }, 500);
  }
}

export async function routeRequest(
  request: Request,
  env: Env,
  handlers: AppRouteHandlers
): Promise<Response> {
  const url = new URL(request.url);

  // OAuth discovery paths must 404 HONESTLY. The SPA's not_found_handling
  // fallback otherwise answers these with index.html (200 + HTML), which the
  // Claude app's connector flow reads as "this server has a sign-in service"
  // — it then attempts OAuth client registration against a React page and
  // fails with "Couldn't register with mind's sign-in service" (observed
  // live, 2026-08-03, first Claude-app adoption attempt). Until the mind
  // grows a real OAuth 2.1 layer, it must not accidentally claim one.
  if (url.pathname.startsWith("/.well-known/oauth") || url.pathname === "/register") {
    return jsonResponse({ error: "OAuth is not implemented on this server" }, 404);
  }

  if (url.pathname === "/health") {
    return withSecurityHeaders(
      jsonResponse({ status: "ok", service: "teiresias" }),
      request,
      env
    );
  }

  // A paused mind (the house has paused it): everything addressed to it is refused, its memory untouched. The env
  // is a paused mind's only when a request carried one of its secrets, so this
  // says nothing to a caller who holds none.
  if (env.MIND_PAUSED) {
    const isMcp = url.pathname === "/mcp" || url.pathname.startsWith("/mcp/");
    const refusal = isMcp
      ? new Response(JSON.stringify({ jsonrpc: "2.0", id: 0, error: { code: -32600, message: MIND_PAUSED_REFUSAL } }), { status: 403, headers: { "Content-Type": "application/json" } })
      : jsonResponse({ error: MIND_PAUSED_REFUSAL }, 403);
    return withSecurityHeaders(refusal, request, env, { api: !isMcp });
  }

  // The house's controls over its minds (make, connect, switch, pause, delete) and their audit log. The admin
  // gate again: the admin key or a signed-in house session, and a cookie change needs X-Teiresias: 1. A mind's
  // key, a connector or a mind's session is not that, and never gets further than the refusal.
  if (isMindsAdminPath(url.pathname)) {
    if (request.method === "OPTIONS") return createApiPreflightResponse(request, env);
    const mindsRefusal = refusalFor(authorizeAdmin(request, env), request, env);
    if (mindsRefusal) return mindsRefusal;
    return withSecurityHeaders(await handleMindsAdmin(request, env), request, env, { api: true });
  }

  // The first-run guide's own routes (where it has got to, the database checks, Cloudflare, its progress): the same admin gate.
  if (isSetupAdminPath(url.pathname)) {
    if (request.method === "OPTIONS") return createApiPreflightResponse(request, env);
    const setupRefusal = refusalFor(authorizeAdmin(request, env), request, env);
    if (setupRefusal) return setupRefusal;
    return withSecurityHeaders(await handleSetupAdmin(request, env), request, env, { api: true });
  }

  // Looking for updates (what the house knows, look now, the daily switch, skip a version): the same admin gate. Looking
  // only: no route anywhere starts an update, and a mind's key, connector or session never gets past this refusal.
  if (isUpdatesAdminPath(url.pathname)) {
    if (request.method === "OPTIONS") return createApiPreflightResponse(request, env);
    const updatesRefusal = refusalFor(authorizeAdmin(request, env), request, env);
    if (updatesRefusal) return updatesRefusal;
    return withSecurityHeaders(await handleUpdatesAdmin(request, env), request, env, { api: true });
  }

  // Admin "Pride" API — gated by env.ADMIN_KEY, a separate secret from any
  // tenant's MIND_API_KEY. Handled before the generic /api/ block below so a
  // tenant's own secret can never reach it, and so it isn't subject to
  // per-tenant routing at all — it reads across every tenant on purpose.
  if (url.pathname.startsWith("/api/admin/pride")) {
    if (request.method === "OPTIONS") {
      return createApiPreflightResponse(request, env);
    }

    const adminRefusal = refusalFor(authorizeAdmin(request, env), request, env);
    if (adminRefusal) return adminRefusal;

    const adminParts = url.pathname.split("/").filter(Boolean); // ["api","admin","pride", ...]
    const sub = adminParts[3];

    if (request.method === "GET" && sub === "tenants") {
      return withSecurityHeaders(await handleAdminPrideTenants(env), request, env, { api: true });
    }
    if (request.method === "GET" && sub === "overview") {
      return withSecurityHeaders(await handleAdminPrideOverview(env), request, env, { api: true });
    }
    if (request.method === "GET" && sub === "home") {
      return withSecurityHeaders(await handleAdminPrideHome(env), request, env, { api: true });
    }
    if (request.method === "GET" && sub === "activity") {
      return withSecurityHeaders(await handleAdminPrideActivity(request, env), request, env, { api: true });
    }
    // /api/admin/pride/mind/<slug>/<view> — per-mind read-only drill-in.
    // adminParts = ["api","admin","pride","mind",slug,view]
    if (sub === "mind" && adminParts[4] && adminParts[5]) {
      return withSecurityHeaders(
        await handleAdminPrideMind(request, env, adminParts[4], adminParts[5]),
        request,
        env,
        { api: true }
      );
    }

    return withSecurityHeaders(
      jsonResponse({ error: "Unknown admin endpoint" }, 404),
      request,
      env,
      { api: true }
    );
  }

  if (url.pathname.startsWith("/api/")) {
    if (request.method === "OPTIONS") {
      return createApiPreflightResponse(request, env);
    }

    // The house door (sign-in, setup): answered before any key is asked for.
    if (isHouseApiPath(url.pathname)) {
      return withSecurityHeaders(await handleHouseApi(request, env), request, env, { api: true });
    }

    // The cue takes whatever /mcp takes as a Bearer token for the mind: its key, or its connector secret. So does the lesson triggers' hook
    // route (docs/cue.md, "Lesson triggers"): its GET and its POST. Every other route still wants the key.
    const byConnector = ((url.pathname === "/api/cue" && request.method === "POST")
      || (url.pathname === "/api/lesson-triggers" && (request.method === "GET" || request.method === "POST")))
      && isAuthorizedConnectorBearer(request, env);
    const apiRefusal = byConnector ? null : refusalFor(authorizeMindRead(request, env), request, env);
    if (apiRefusal) return apiRefusal;

    const pathParts = url.pathname.split("/").filter(Boolean);
    return withSecurityHeaders(
      // A request, like a tool call, has a budget for all its embedding work.
      // ... and, for a route that creates a row, a write receipt, so a retried request is not written twice (http/receipts.ts).
      await withEmbedBudget(TOOL_EMBED_BUDGET_MS, () => receiptedApiRequest(request, env, () => routeApiRequest(request, env, handlers, pathParts))),
      request,
      env,
      { api: true }
    );
  }

  if (url.pathname === "/process" && request.method === "POST") {
    if (!isAuthorizedRequest(request, env)) {
      return withSecurityHeaders(
        jsonResponse({ error: "Unauthorized" }, 401),
        request,
        env,
        { api: true }
      );
    }

    const { ran } = await handlers.processSubconscious(env);
    return withSecurityHeaders(
      jsonResponse({ status: ran ? "processed" : "skipped" }),
      request,
      env,
      { api: true }
    );
  }

  if (url.pathname === "/subconscious") {
    const subconsciousRefusal = refusalFor(authorizeMindRead(request, env), request, env);
    if (subconsciousRefusal) return subconsciousRefusal;

    const result = await dbOf(env).one("SELECT data FROM subconscious WHERE state_type = 'daemon' ORDER BY updated_at DESC LIMIT 1");

    return withSecurityHeaders(
      jsonResponse(result?.data ? JSON.parse(result.data as string) : {}),
      request,
      env,
      { api: true }
    );
  }

  const usesConnectorPath = isAuthorizedConnectorPath(url, env);
  if ((url.pathname === "/mcp" || usesConnectorPath) && request.method === "POST") {
    if (!usesConnectorPath && !isAuthorizedRequest(request, env)) {
      return withSecurityHeaders(
        createUnauthorizedMcpResponse(),
        request,
        env
      );
    }

    return withSecurityHeaders(
      await handlers.handleMCPRequest(request, env),
      request,
      env
    );
  }

  // MCP Streamable HTTP preflight (GET/HEAD): strict clients (e.g. Hermes) check
  // Content-Type before connecting. Answer application/json on the MCP path so it
  // reads as an MCP endpoint, not a web page. (Claude Code ignores this; the real
  // protocol is POST, which already returns application/json.)
  if ((url.pathname === "/mcp" || usesConnectorPath) && (request.method === "GET" || request.method === "HEAD")) {
    return withSecurityHeaders(
      new Response(request.method === "HEAD" ? null : JSON.stringify({ status: "ok", transport: "streamable-http" }), {
        headers: { "Content-Type": "application/json" }
      }),
      request,
      env
    );
  }

  return withSecurityHeaders(
    new Response("Teiresias", {
      headers: { "Content-Type": "text/plain" }
    }),
    request,
    env
  );
}
