/**
 * The one place the dashboard calls the server. The rules (headers, errors, waits) are in apiCore.ts, which
 * the root tests hold; this is only fetch around them.
 *
 * The browser holds the session as an httpOnly cookie that this code cannot read, and sends it itself
 * (`credentials: "same-origin"`). There is no key, token or password kept anywhere by the dashboard: not in
 * localStorage, not in sessionStorage, not in a variable that outlives a form.
 */

import {
  ApiError,
  adminViewPath,
  interpretFailure,
  isApiError,
  networkFailure,
  requestHeaders,
  selfViewPath,
  unreadableAnswer,
  withDeadline,
} from "./apiCore";
import { normalizeHome, normalizeMe } from "./normalize";
import { normalizeSelf } from "./views/self";
import type {
  HomeResponse,
  MeaningResponse,
  MeResponse,
  MindHomeResponse,
  MindsListResponse,
  ScreenEnvelope,
  SelfView,
  Session,
  SetupStatus,
} from "./types";

export { ApiError, isApiError };

export interface CallOptions {
  body?: unknown;
  signal?: AbortSignal;
  /** How long this call may take before it is given up as the house not answering (default 30 s, apiCore.REQUEST_TIMEOUT_MS). */
  timeoutMs?: number;
  /**
   * A call at the sign-in door itself: a 401 there means "wrong password", shown as it is, not "your session
   * ended" (which would send you to sign in from the sign-in page).
   */
  door?: boolean;
}

type SignedOutListener = () => void;
const listeners = new Set<SignedOutListener>();

/** Be told when a call finds the session gone (401 away from the sign-in door). Returns the way to stop listening. */
export function onSignedOut(listener: SignedOutListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function call<T>(method: string, path: string, options: CallOptions = {}): Promise<T> {
  const hasBody = options.body !== undefined;
  let response: Response;
  let text: string;
  const deadline = withDeadline(options.signal, options.timeoutMs);
  try {
    response = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: requestHeaders(method, hasBody),
      body: hasBody ? JSON.stringify(options.body) : undefined,
      signal: deadline.signal,
      // The cast is for the root typecheck, which reads this file with the server's types, where `credentials` is not known.
    } as RequestInit);
    // Read inside the try: a connection that drops mid-answer is the server not being reachable, not a crash.
    text = await response.text();
  } catch (error) {
    // A call that took too long is the server not answering. One that was cancelled on purpose is not a failure to report.
    if (deadline.timedOut()) throw networkFailure();
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw networkFailure();
  } finally {
    deadline.done();
  }

  if (!response.ok) {
    const failure = interpretFailure(response.status, text, response.headers.get("Retry-After"), Date.now());
    if (failure.kind === "unauthorized" && !options.door) for (const listener of [...listeners]) listener();
    throw failure;
  }
  if (text === "") return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw unreadableAnswer(response.status);
  }
}

const get = <T>(path: string, signal?: AbortSignal): Promise<T> => call<T>("GET", path, { signal });

// ── The house door ──────────────────────────────────────────────────────

export const getSetupStatus = (signal?: AbortSignal): Promise<SetupStatus> => get("/api/setup/status", signal);

/** The session, or null when there is none (a 401 here is an answer, not a failure). */
export async function getSession(signal?: AbortSignal): Promise<Session | null> {
  try {
    return await call<Session>("GET", "/api/session", { signal, door: true });
  } catch (error) {
    if (isApiError(error) && error.kind === "unauthorized") return null;
    throw error;
  }
}

export const signInHouse = (password: string): Promise<Session> =>
  call("POST", "/api/session", { body: { password }, door: true });

export const signInMind = (mind: string, key: string): Promise<Session> =>
  call("POST", "/api/session/mind", { body: { mind, key }, door: true });

export const signOut = (): Promise<unknown> => call("DELETE", "/api/session", { door: true });

// ── The house's reads ───────────────────────────────────────────────────

export const getHome = async (signal?: AbortSignal): Promise<HomeResponse> => normalizeHome(await get<unknown>("/api/admin/pride/home", signal));

export const getMinds = (signal?: AbortSignal): Promise<MindsListResponse> => get("/api/admin/minds", signal);

/** One of a mind's views, for the house. The views S7 builds each narrow T to their own shape. */
export function getMindView<T extends ScreenEnvelope = ScreenEnvelope>(
  slug: string,
  view: string,
  query?: Record<string, string | number | undefined>,
  signal?: AbortSignal,
): Promise<T> {
  return get<T>(adminViewPath(slug, view, query), signal);
}

export const getMindHome = (slug: string, signal?: AbortSignal): Promise<MindHomeResponse> => getMindView<MindHomeResponse>(slug, "home", undefined, signal);

/** A mind's Self for the house: who they are and how they have grown (the `self` view). */
export const getMindSelf = async (slug: string, signal?: AbortSignal): Promise<SelfView> => normalizeSelf(await getMindView(slug, "self", undefined, signal));

/** The Meaning picture, or null on a 404 (a server that does not have it yet). */
export async function getMeaning(slug: string, signal?: AbortSignal): Promise<MeaningResponse | null> {
  try {
    return await get<MeaningResponse>(adminViewPath(slug, "meaning"), signal);
  } catch (error) {
    if (isApiError(error) && error.kind === "not_found") return null;
    throw error;
  }
}

// ── A mind's own reads ──────────────────────────────────────────────────

export function getSelfView<T extends ScreenEnvelope = ScreenEnvelope>(
  view: string,
  query?: Record<string, string | number | undefined>,
  signal?: AbortSignal,
): Promise<T> {
  return get<T>(selfViewPath(view, query), signal);
}

/** A mind's own Self, read by the mind itself (the same `self` view, from /api/self). */
export const getOwnSelf = async (signal?: AbortSignal): Promise<SelfView> => normalizeSelf(await getSelfView("self", undefined, signal));

export const getSelfMe =async (signal?: AbortSignal): Promise<MeResponse> => normalizeMe(await get<unknown>(selfViewPath("me"), signal));
