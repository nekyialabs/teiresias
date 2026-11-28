// HTTP handlers for the house door: /api/setup/* and /api/session/*.
//
// These routes are answered before any key is asked for (they are how a person gets in without one), and
// without choosing a mind first (index.ts leaves the env as the base env for them). What they keep is in
// src/house/. Nothing they answer carries the password, its hash, the signing secret or a mind's key.
import { jsonResponse } from "../response";
import { timingSafeEqual } from "../auth";
import {
  CLIENT_ADDRESS_HEADER,
  CSRF_HEADER,
  hostAllowed,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  baseMindKey,
  isMindPaused,
  mindSessionKey,
  type House,
  type SessionIdentity,
} from "../../house/house";
import { clearedSessionCookie, sessionCookie } from "../../house/session";
import { HouseStoreError, hashPassword, verifyPassword } from "../../house/store";
import { errClass } from "../../shared/err-class";
import { APP_VERSION } from "../../shared/constants";
import { listTenants } from "../../tenant";
import type { Env } from "../../types";
import * as say from "../../voice/house";
import { MIND_PAUSED_REFUSAL } from "../../voice/minds";

/** Whether a path belongs to the house door; index.ts and the router both ask. */
export function isHouseApiPath(pathname: string): boolean {
  const path = pathname.replace(/\/+$/, "");
  return path === "/api/session" || path.startsWith("/api/session/") || path.startsWith("/api/setup/");
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

function reply(status: number, body: unknown, cookie?: string, extra: Record<string, string> = {}): Response {
  const response = jsonResponse(body, status);
  if (cookie) response.headers.append("Set-Cookie", cookie);
  for (const [name, value] of Object.entries(extra)) response.headers.set(name, value);
  return response;
}

const refuse = (status: number, sentence: string): Response => reply(status, { error: sentence });

/** The `code` a wrong old password carries on POST /api/session/password (status 403). */
export const WRONG_OLD_PASSWORD_CODE = "wrong_password";
/** The `code` a wrong setup code carries on POST /api/setup/password (status 403). */
export const WRONG_SETUP_CODE = "wrong_setup_code";

function tooMany(seconds: number): Response {
  return reply(429, { error: say.SIGN_IN_TOO_MANY(seconds), retry_after_seconds: seconds }, undefined, {
    "Retry-After": String(seconds),
  });
}

async function bodyOf(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = JSON.parse(await request.text());
    return isObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** A cookie-authenticated change must carry the header a cross-site form cannot set. */
export function hasCsrfHeader(request: Request): boolean {
  return request.headers.get(CSRF_HEADER) === "1";
}

function passwordProblem(password: string): Response | null {
  const length = [...password].length;
  if (length < MIN_PASSWORD_LENGTH) return refuse(400, say.PASSWORD_TOO_SHORT(MIN_PASSWORD_LENGTH));
  if (length > MAX_PASSWORD_LENGTH) return refuse(400, say.PASSWORD_TOO_LONG(MAX_PASSWORD_LENGTH));
  return null;
}

export async function handleHouseApi(request: Request, env: Env): Promise<Response> {
  const house = env.HOUSE;
  if (!house) return refuse(503, say.SIGN_IN_NOT_ON_THIS_SERVER);
  try {
    return await route(request, env, house);
  } catch (error) {
    // The class only, never the message: a file error's message carries a path.
    console.error(`[house] ${request.method} failed (${error instanceof HouseStoreError ? "store unreadable" : errClass(error)})`);
    return refuse(500, say.SIGN_IN_STORE_UNREADABLE);
  }
}

/**
 * A password check for one caller: only a few at once (a flood is refused at the door, not queued behind
 * scrypt), and, when `counted`, a try reserved BEFORE the check, so a burst cannot all pass the limit
 * before any of it has been counted. `work` clears the count itself when the check turns out right.
 */
async function checked(house: House, client: string, counted: boolean, work: () => Promise<Response>): Promise<Response> {
  const release = house.gate.acquire(client);
  if (!release) return tooMany(1);
  try {
    if (counted) {
      const wait = house.limiter.attempt(client);
      if (wait) return tooMany(wait);
    }
    return await work();
  } finally {
    release();
  }
}

async function route(request: Request, env: Env, house: House): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "");
  const method = request.method;
  const secure = url.protocol === "https:";
  const client = request.headers.get(CLIENT_ADDRESS_HEADER) || "unknown";
  const who = (): SessionIdentity | null => house.identify(request, (slug) => mindSessionKey(env, slug));
  const notThat = (...allowed: string[]): Response =>
    reply(405, { error: say.METHOD_NOT_ALLOWED }, undefined, { Allow: allowed.join(", ") });

  if (!hostAllowed(request, env)) return refuse(403, say.WRONG_HOST);
  // The doors that start a session or set the password are POSTs a cross-site form could send: ask them for
  // the header such a form cannot add.
  const needsHeader =
    method === "POST" && (path === "/api/setup/password" || path === "/api/session" || path === "/api/session/mind");
  if (needsHeader && !hasCsrfHeader(request)) return refuse(403, say.NEEDS_CSRF_HEADER_AT_DOOR);

  if (path === "/api/setup/status") {
    if (method !== "GET") return notThat("GET");
    const passwordSet = house.store.passwordSet();
    // Whether a setup code is needed, and whether there is one to type. Never the code, and never anything of it.
    return reply(200, {
      passwordSet,
      minds: 1 + listTenants(env).length,
      version: APP_VERSION,
      codeNeeded: !passwordSet,
      codeIssued: !passwordSet && house.setupCode.state() === "ready",
    });
  }

  if (path === "/api/setup/password") {
    if (method !== "POST") return notThat("POST");
    if (house.store.passwordSet()) return refuse(409, say.SETUP_ALREADY_DONE);
    // Only the person at the terminal may claim the house: no code made, no claim, and nothing to guess at.
    if (house.setupCode.state() !== "ready") return refuse(409, say.SETUP_CODE_MISSING);
    // A try is counted before the code is looked at (see `checked`), so a wrong code costs one of the client's tries.
    return checked(house, client, true, async () => {
      const body = await bodyOf(request);
      if (!body || typeof body.password !== "string") return refuse(400, say.SIGN_IN_BAD_REQUEST);
      if (typeof body.code !== "string" || body.code.trim() === "") return refuse(400, say.SETUP_CODE_REQUIRED);
      if (!house.setupCode.check(body.code)) return reply(403, { error: say.SETUP_CODE_WRONG, code: WRONG_SETUP_CODE });
      // The right code: this client has shown it is who it should be, so a slip in the password costs nothing more.
      house.limiter.clear(client);
      const problem = passwordProblem(body.password);
      if (problem) return problem;
      const record = await hashPassword(body.password, house.store.scryptParams, new Date(house.now()));
      // Another setup may have finished while this one was hashing: the write itself says.
      if (!house.store.setPasswordIfNone(record)) return refuse(409, say.SETUP_ALREADY_DONE);
      // The code is used up, and the first-run guide has begun. Each is done on its own: a failure of one never skips the
      // other, and neither is a reason to fail a password that is set.
      try {
        house.setupCode.markUsed(new Date(house.now()));
      } catch (error) {
        // The code must not be left to be read. If it cannot be taken out of the file the file goes; if that fails too it is said loudly.
        console.error(`[house] the setup code could not be marked used (${errClass(error)}); removing its file`);
        try {
          house.setupCode.discard();
        } catch (again) {
          console.error(`[house] THE SETUP CODE FILE COULD NOT BE REMOVED (${errClass(again)}); delete setup-code.json in the home by hand`);
        }
      }
      try {
        house.progress.start(new Date(house.now()));
      } catch (error) {
        console.error(`[house] the first-run guide could not be started (${errClass(error)}); the password is set, and the guide will not open`);
      }
      return reply(201, { kind: "house" }, sessionCookie(house.issueHouse(), secure));
    });
  }

  if (path === "/api/session") {
    if (method === "POST") {
      const record = house.store.passwordRecord();
      if (!record) return refuse(409, say.SIGN_IN_NO_PASSWORD_YET);
      return checked(house, client, true, async () => {
        const body = await bodyOf(request);
        if (!body || typeof body.password !== "string") return refuse(400, say.SIGN_IN_BAD_REQUEST);
        if ([...body.password].length > MAX_PASSWORD_LENGTH) return refuse(400, say.PASSWORD_TOO_LONG(MAX_PASSWORD_LENGTH));
        if (!(await verifyPassword(body.password, record))) return refuse(401, say.SIGN_IN_WRONG_PASSWORD);
        house.limiter.clear(client);
        return reply(200, { kind: "house" }, sessionCookie(house.issueHouse(), secure));
      });
    }
    if (method === "GET") {
      const identity = who();
      if (!identity) return refuse(401, say.NOT_SIGNED_IN);
      return reply(200, identity.kind === "house" ? { kind: "house" } : { kind: "mind", mind: identity.mind.toLowerCase() });
    }
    if (method === "DELETE") {
      if (who() && !hasCsrfHeader(request)) return refuse(403, say.NEEDS_CSRF_HEADER);
      return reply(200, { ok: true, message: say.SIGNED_OUT }, clearedSessionCookie(secure));
    }
    return notThat("POST", "GET", "DELETE");
  }

  if (path === "/api/session/mind") {
    if (method !== "POST") return notThat("POST");
    const wait = house.limiter.attempt(client);
    if (wait) return tooMany(wait);
    const body = await bodyOf(request);
    if (!body || typeof body.mind !== "string" || typeof body.key !== "string") return refuse(400, say.SIGN_IN_BAD_REQUEST);
    const slug = body.mind.trim().toUpperCase();
    const expected = baseMindKey(env, slug);
    // Always compare something, so a mind that is not here takes as long to refuse as one that is.
    const matches = timingSafeEqual(body.key, expected ?? "\0no-such-mind");
    // A mind added from the dashboard is known by its connectors: any live one of that mind opens the door.
    const connector = expected === undefined ? env.MINDS?.matchConnector(body.key) : null;
    const right = (expected !== undefined && matches) || (connector != null && connector.mind.slug === slug);
    if (!right) return refuse(401, say.SIGN_IN_WRONG_MIND_KEY);
    // Right key, and the mind is paused: now it can be said, because the caller proved who they are.
    if (isMindPaused(env, slug)) return refuse(403, MIND_PAUSED_REFUSAL);
    const sessionKey = mindSessionKey(env, slug);
    if (sessionKey === undefined) return refuse(401, say.SIGN_IN_WRONG_MIND_KEY);
    house.limiter.clear(client);
    return reply(200, { kind: "mind", mind: slug.toLowerCase() }, sessionCookie(house.issueMind(slug, sessionKey), secure));
  }

  if (path === "/api/session/everywhere") {
    if (method !== "POST") return notThat("POST");
    const identity = who();
    if (!identity) return refuse(401, say.NOT_SIGNED_IN);
    if (identity.kind !== "house") return refuse(403, say.HOUSE_ONLY);
    if (!hasCsrfHeader(request)) return refuse(403, say.NEEDS_CSRF_HEADER);
    house.store.bumpEpoch();
    return reply(200, { ok: true, message: say.SIGNED_OUT_EVERYWHERE }, clearedSessionCookie(secure));
  }

  if (path === "/api/session/password") {
    if (method !== "POST") return notThat("POST");
    const identity = who();
    if (!identity) return refuse(401, say.NOT_SIGNED_IN);
    if (identity.kind !== "house") return refuse(403, say.HOUSE_ONLY);
    if (!hasCsrfHeader(request)) return refuse(403, say.NEEDS_CSRF_HEADER);
    return checked(house, client, true, async () => {
      const body = await bodyOf(request);
      if (!body || typeof body.oldPassword !== "string" || typeof body.newPassword !== "string") {
        return refuse(400, say.SIGN_IN_BAD_REQUEST);
      }
      if ([...body.oldPassword].length > MAX_PASSWORD_LENGTH) return refuse(400, say.PASSWORD_TOO_LONG(MAX_PASSWORD_LENGTH));
      const record = house.store.passwordRecord();
      // A wrong old password is 403 (with a code), never 401: here 401 only ever means "you are not signed in", so the
      // dashboard can sign out on one and show the sentence inline on the other.
      if (!record || !(await verifyPassword(body.oldPassword, record))) {
        return reply(403, { error: say.SIGN_IN_WRONG_PASSWORD, code: WRONG_OLD_PASSWORD_CODE });
      }
      house.limiter.clear(client);
      const problem = passwordProblem(body.newPassword);
      if (problem) return problem;
      if (body.newPassword === body.oldPassword) return refuse(400, say.PASSWORD_UNCHANGED);
      house.store.replacePassword(await hashPassword(body.newPassword, house.store.scryptParams, new Date(house.now())));
      // They have just shown the old password, so this device stays in: renewed under the new epoch.
      return reply(200, { kind: "house", message: say.PASSWORD_CHANGED }, sessionCookie(house.issueHouse(), secure));
    });
  }

  return refuse(404, say.UNKNOWN_DOOR);
}
