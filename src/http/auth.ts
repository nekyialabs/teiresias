import type { Env, MCPResponse } from "../types";
import { CSRF_HEADER, envMindSlug, hostAllowed, sessionKeyOf, type SessionIdentity } from "../house/house";

/** The client id the Basic-auth door expects (MCP_BASIC_CLIENT_ID); "teiresias" when unset. */
const DEFAULT_BASIC_AUTH_CLIENT_ID = "teiresias";

export function timingSafeEqual(left: string, right: string): boolean {
  let mismatch = left.length ^ right.length;
  const maxLength = Math.max(left.length, right.length);

  for (let index = 0; index < maxLength; index += 1) {
    const leftCode = index < left.length ? left.charCodeAt(index) : 0;
    const rightCode = index < right.length ? right.charCodeAt(index) : 0;
    mismatch |= leftCode ^ rightCode;
  }

  return mismatch === 0;
}

export function isAuthorizedRequest(request: Request, env: Env): boolean {
  // There is no internal-key bypass: the old X-Internal-Key header (INTERNAL_KEY) is gone, and a settings file that still has the line ignores it.
  const expectedToken = env.MIND_API_KEY?.trim();
  if (!expectedToken) return false;

  const authHeader = request.headers.get("Authorization");
  if (!authHeader) return false;

  if (authHeader.startsWith("Basic ")) {
    try {
      const decoded = atob(authHeader.slice(6));
      const separatorIndex = decoded.indexOf(":");
      if (separatorIndex === -1) return false;

      const clientId = decoded.slice(0, separatorIndex);
      const clientSecret = decoded.slice(separatorIndex + 1);
      return (
        timingSafeEqual(clientId, env.MCP_BASIC_CLIENT_ID?.trim() || DEFAULT_BASIC_AUTH_CLIENT_ID) &&
        timingSafeEqual(clientSecret, expectedToken)
      );
    } catch {
      return false;
    }
  }

  if (authHeader.startsWith("Bearer ")) {
    return timingSafeEqual(authHeader.slice(7).trim(), expectedToken);
  }

  return false;
}

/**
 * Admin "Pride" API gate — a separate secret from any tenant's MIND_API_KEY.
 * Unset ADMIN_KEY fails closed (route unreachable), never falls open.
 */
export function isAuthorizedAdminRequest(request: Request, env: Env): boolean {
  const adminKey = env.ADMIN_KEY?.trim();
  if (!adminKey) return false;

  const authHeader = request.headers.get("Authorization");
  if (!authHeader?.startsWith("Bearer ")) return false;

  return timingSafeEqual(authHeader.slice(7).trim(), adminKey);
}

/**
 * Who the request's cookie says it is (house/session.ts), or null. A request that carries an Authorization
 * header is judged by that header alone: a cookie is never a second chance for a wrong key.
 * The key a mind's session is checked against is the key of the mind this env is for.
 */
export function sessionIdentity(request: Request, env: Env): SessionIdentity | null {
  if (!env.HOUSE || request.headers.get("Authorization") || env.MIND_PAUSED) return null;
  // A cookie is honoured only for a name this server answers to: a rebinding page is not same-origin enough.
  if (!hostAllowed(request, env)) return null;
  const slug = envMindSlug(env);
  return env.HOUSE.identify(request, (candidate) => (candidate === slug ? sessionKeyOf(env) : undefined));
}

const SAFE_METHODS = new Set(["GET", "HEAD"]);

export type AuthVerdict = "ok" | "denied" | "csrf" | "read-only";

/**
 * The admin plane: the admin key as always, or a house session. A change made by cookie must also carry
 * X-Teiresias: 1; a key in a header needs no such mark.
 */
export function authorizeAdmin(request: Request, env: Env): AuthVerdict {
  if (isAuthorizedAdminRequest(request, env)) return "ok";
  if (sessionIdentity(request, env)?.kind !== "house") return "denied";
  if (SAFE_METHODS.has(request.method) || request.headers.get(CSRF_HEADER) === "1") return "ok";
  return "csrf";
}

/**
 * A mind's own routes: its key as always, or its own mind session for reads. A mind's session never writes,
 * and a house session is not a mind's key: the house reaches a mind through the admin plane.
 */
export function authorizeMindRead(request: Request, env: Env): AuthVerdict {
  if (isAuthorizedRequest(request, env)) return "ok";
  const identity = sessionIdentity(request, env);
  if (identity?.kind !== "mind" || identity.mind !== envMindSlug(env)) return "denied";
  return SAFE_METHODS.has(request.method) ? "ok" : "read-only";
}

export function isAuthorizedConnectorPath(url: URL, env: Env): boolean {
  const connectorSecret = env.MCP_CONNECTOR_SECRET?.trim();
  if (!connectorSecret) return false;

  const expectedPath = `/mcp/${connectorSecret}`;
  return timingSafeEqual(url.pathname, expectedPath);
}

/**
 * Whether the request carries, as its Bearer token, the connector secret /mcp accepts in its path for this mind
 * (the same check, isAuthorizedConnectorPath, on the path that secret would make). An env-configured mind has a
 * connector secret that is not its key; a header-only client such as the cue hook sends it this way.
 */
export function isAuthorizedConnectorBearer(request: Request, env: Env): boolean {
  const header = request.headers.get("Authorization");
  if (!header?.startsWith("Bearer ")) return false;
  const secret = header.slice(7).trim();
  if (!secret || !/^[A-Za-z0-9_-]+$/.test(secret)) return false;
  return isAuthorizedConnectorPath(new URL(`http://localhost/mcp/${secret}`), env);
}

export function createUnauthorizedMcpResponse(id: string | number | null = 0): Response {
  const response: MCPResponse = {
    jsonrpc: "2.0",
    id,
    error: { code: -32600, message: "Unauthorized" }
  };

  return new Response(JSON.stringify(response), {
    status: 401,
    headers: { "Content-Type": "application/json" }
  });
}
