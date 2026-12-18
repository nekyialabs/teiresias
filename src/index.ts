/**
 * Teiresias server entry point.
 *
 * Persistent memory infrastructure for AI minds. This file is
 * bootstrap only: the fetch handler dispatches to the HTTP router or the MCP
 * protocol handler; the scheduled handler kicks the daemon. Everything else
 * lives in tools, memory, daemon, http, mcp, shared, voice.
 */

import { routeRequest } from "./http/router";
import { handleMcpProtocolRequest } from "./mcp/protocol";
import { resolveTenantEnv, listTenants } from "./tenant";
import { isHouseApiPath } from "./http/handlers/session";
import { APP_VERSION } from "./shared/constants";
import { TOOLS, mcpToolHandlers } from "./mcp/registry";
import { definitionToday, isShapedTool, resolveTool, retiredTool, routeToolCall, sayToMind, toolInstructions, toolList } from "./mcp/surface";
import { processSubconscious } from "./daemon";
import { scheduledTask } from "./local/scheduled";
import { handleApiEntities } from "./http/handlers/entities";
import { handleApiObservations } from "./http/handlers/observations";
import { handleApiThreads } from "./http/handlers/threads";
import { handleApiSearch } from "./http/handlers/search";
import { handleApiIdentity } from "./http/handlers/identity";
import { handleApiRelations } from "./http/handlers/relations";
import { handleApiContext } from "./http/handlers/context";
import { handleApiBulkObservations } from "./http/handlers/bulk-observations";
import { handleApiHealth } from "./http/handlers/health";
import { handleApiRecent } from "./http/handlers/recent";
import { handleApiInnerWeather } from "./http/handlers/inner-weather";
import { handleApiProposals } from "./http/handlers/proposals";
import { handleApiOrphans } from "./http/handlers/orphans";
import { handleApiArchive } from "./http/handlers/archive";
import { handleApiObservationVersions } from "./http/handlers/observation-versions";
import { handleApiProcess, handleApiDream } from "./http/handlers/daemon";
import { handleApiCompass } from "./http/handlers/compass";
import { handleApiBonds } from "./http/handlers/bonds";
import { handleApiActiveOpen } from "./http/handlers/active-open";
import { handleApiWeatherTrend } from "./http/handlers/weather-trend";
import { handleApiMoodCloud } from "./http/handlers/mood-cloud";
import { handleApiLivingSurface } from "./http/handlers/living-surface";
import { handleApiDreamLast } from "./http/handlers/dream-last";
import { handleApiTelemetry } from "./http/handlers/telemetry";
import { handleApiDrivesEnv } from "./http/handlers/drives-env";
import { handleApiPredictions } from "./http/handlers/predictions";
import { handleApiCue } from "./http/handlers/cue";
import { handleApiLessonTriggers } from "./http/handlers/lesson-triggers";
import type { Env } from "./types";
import { baseSlugOf } from "./minds/names";
import { withMindClock } from "./shared/time";

async function handleMCPRequest(request: Request, env: Env): Promise<Response> {
  return handleMcpProtocolRequest(request, env, {
    serverName: "mind-cloud",
    serverVersion: APP_VERSION,
    tools: TOOLS,
    toolHandlers: mcpToolHandlers,
    surface: {
      // A mind is listed the twelve tools of the shape and its organs (docs/tool-shape.md); the verbs run beneath them.
      list: toolList,
      resolve: resolveTool,
      shape: { shaped: isShapedTool, route: routeToolCall, definition: definitionToday, instructions: toolInstructions, say: sayToMind, retired: retiredTool },
    },
  });
}

export const appHandlers = {
  processSubconscious,
  handleApiEntities,
  handleApiObservations,
  handleApiThreads,
  handleApiSearch,
  handleApiIdentity,
  handleApiRelations,
  handleApiContext,
  handleApiBulkObservations,
  handleApiProcess,
  handleApiDream,
  handleApiHealth,
  handleApiRecent,
  handleApiInnerWeather,
  handleApiProposals,
  handleApiOrphans,
  handleApiArchive,
  handleApiObservationVersions,
  handleApiCompass,
  handleApiBonds,
  handleApiActiveOpen,
  handleApiWeatherTrend,
  handleApiMoodCloud,
  handleApiLivingSurface,
  handleApiDreamLast,
  handleApiTelemetry,
  handleApiDrivesEnv,
  handleApiPredictions,
  handleApiCue,
  handleApiLessonTriggers,
  handleMCPRequest,
};

/** The fetch handler with its handlers as an argument, so a test can stand in for the ones that need a database. */
export async function fetchWith(request: Request, env: Env, handlers: typeof appHandlers = appHandlers): Promise<Response> {
  // Admin pride routes read ACROSS tenants and must always receive the base
  // env — enforced structurally here by skipping tenant resolution entirely,
  // not by the unenforceable convention that ADMIN_KEY differs from every
  // tenant secret. (A reused secret must never let an admin call silently
  // probe the wrong tenant's database under the wrong label.)
  const pathname = new URL(request.url).pathname;
  const isAdminPath = pathname.startsWith("/api/admin/");
  // Otherwise: pick whose mind this request is for (Simon by default), THEN
  // open that tenant's database. Simon's requests pass through unchanged.
  // The house door (sign-in, setup) likewise stays on the base env: it is for the house, not for one mind,
  // and a key in a header must not pick a mind for it.
  const isHousePath = isHouseApiPath(pathname);
  const tenantEnv = isAdminPath || isHousePath ? env : forMinds(resolveTenantEnv(request, env));
  // Every day and time a request's answer says is in its mind's zone (round 2, fix 17; shared/time.ts withMindClock).
  return withMindClock(tenantEnv, () => routeRequest(request, tenantEnv, handlers));
}

/**
 * The minds a daemon tick runs for: the base mind (always present) and every configured tenant, the ones in the
 * settings and the ones added from the dashboard, each with its own env (its own database: dbOf(env) draws from
 * that pool). A paused mind is skipped: its tick does not run, and its memory is left as it is.
 */
export function daemonRoster(env: Env): Array<{ slug: string; env: Env }> {
  return [
    { slug: baseSlugOf(env).toLowerCase(), env: forMinds(env) },
    ...listTenants(env).filter((t) => !t.paused).map((t) => ({ slug: t.slug.toLowerCase(), env: forMinds(t.env) })),
  ];
}

/**
 * The env a mind's own work gets. The house's way of looking for updates (env.UPDATES: look, skip, the switch) is for the house's
 * routes and its daily look; a request for a mind and a mind's tick never see it, only the one read a landing needs (env.UPDATE_NOTICE).
 */
export function forMinds(env: Env): Env {
  return env.UPDATES ? { ...env, UPDATES: undefined } : env;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return fetchWith(request, env);
  },

  async scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    const minds = daemonRoster(env);

    // Each mind's subconscious runs on its own data, isolated so one tenant's
    // daemon failure can never abort the other's.
    for (const m of minds) {
      ctx.waitUntil(
        scheduledTask(`daemon[${m.slug}]`, processSubconscious(m.env))
      );
    }
  },
};
