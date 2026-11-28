/**
 * The rules of talking to the server, with no fetch and no DOM in them, so the root test suite can hold
 * them to account (tests/dashboard-api-core.test.ts). lib/api.ts is the thin layer that actually calls.
 *
 *  - Every change (anything but GET and HEAD) carries X-Teiresias: 1. The server asks for it on the three
 *    sign-in doors and on every cookie-authenticated change; sending it always is harmless.
 *  - A failure becomes an ApiError holding the server's own sentence when it gave one, and a plain
 *    sentence of ours when it did not. A 429 says how long to wait, from Retry-After.
 *  - Nothing here reads or keeps a secret.
 */

import type { ApiErrorKind } from "./types";

export const CSRF_HEADER = "X-Teiresias";
export const CSRF_VALUE = "1";

/** Whether a method changes something, and so must carry the header a cross-site form cannot add. */
export function isChange(method: string): boolean {
  const m = method.toUpperCase();
  return m !== "GET" && m !== "HEAD" && m !== "OPTIONS";
}

/** The headers a request to the server carries: JSON accepted, the mark on changes, a JSON content type with a body. */
export function requestHeaders(method: string, hasBody: boolean): Record<string, string> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (isChange(method)) headers[CSRF_HEADER] = CSRF_VALUE;
  if (hasBody) headers["Content-Type"] = "application/json";
  return headers;
}

/** A failed call, in the words to show a person. */
export class ApiError extends Error {
  readonly status: number;
  readonly kind: ApiErrorKind;
  /** For a 429: how many seconds to wait. */
  readonly retryAfterSeconds: number | null;
  /** The sentence the server gave, if it gave one (the message may be ours when it did not). */
  readonly serverSentence: string | null;

  constructor(init: { status: number; kind: ApiErrorKind; message: string; retryAfterSeconds?: number | null; serverSentence?: string | null }) {
    super(init.message);
    this.name = "ApiError";
    this.status = init.status;
    this.kind = init.kind;
    this.retryAfterSeconds = init.retryAfterSeconds ?? null;
    this.serverSentence = init.serverSentence ?? null;
  }
}

export function isApiError(value: unknown): value is ApiError {
  return value instanceof ApiError;
}

/** The kind of failure a status stands for. */
export function kindOfStatus(status: number): ApiErrorKind {
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 429) return "rate_limited";
  if (status >= 500) return "server";
  return "other";
}

/** Our words, for when the server gave none (an empty body, a proxy's page, a status with nothing else to say). */
export const PLAIN: Record<ApiErrorKind, string> = {
  unauthorized: "You are not signed in.",
  forbidden: "The house will not allow that.",
  not_found: "That is not here.",
  rate_limited: "Too many tries.",
  server: "Something went wrong on the server. Its log has the cause.",
  network: "Teiresias cannot be reached. Is it running?",
  other: "That did not work.",
};

/** The sentence for a wait. "try again in 1 s" is the shape the sign-in page shows. */
export function waitSentence(seconds: number): string {
  return `Too many tries. Try again in ${seconds} s.`;
}

/**
 * Retry-After is a whole number of seconds or an HTTP date. Anything else, and anything under 1, is a
 * second: never "0", never a number a countdown would trip over. Capped at an hour.
 */
export function parseRetryAfter(value: string | null | undefined, nowMs: number): number | null {
  if (value === null || value === undefined) return null;
  const text = value.trim();
  if (text === "") return null;
  let seconds: number;
  if (/^\d+$/.test(text)) {
    seconds = Number(text);
  } else {
    // An HTTP date has words in it (a day, a month); a stray "-3" is not one.
    if (!/[A-Za-z]/.test(text)) return null;
    const at = Date.parse(text);
    if (!Number.isFinite(at)) return null;
    seconds = Math.ceil((at - nowMs) / 1000);
  }
  return Math.min(3600, Math.max(1, seconds));
}

/** The server's `{ error }` sentence from a response body, or null. Anything that is not JSON with a string `error` is not a sentence. */
export function sentenceOf(bodyText: string): { sentence: string | null; retryAfterSeconds: number | null } {
  if (!bodyText) return { sentence: null, retryAfterSeconds: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return { sentence: null, retryAfterSeconds: null };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return { sentence: null, retryAfterSeconds: null };
  const record = parsed as Record<string, unknown>;
  const sentence = typeof record.error === "string" && record.error.trim() !== "" ? record.error.trim() : null;
  const retry = typeof record.retry_after_seconds === "number" && Number.isFinite(record.retry_after_seconds) ? record.retry_after_seconds : null;
  return { sentence, retryAfterSeconds: retry === null ? null : Math.min(3600, Math.max(1, Math.ceil(retry))) };
}

/**
 * A failed response, told. `retryAfterHeader` is the raw Retry-After value. The server's sentence is shown
 * when there is one (it is written to be read), except on a 429, where the dashboard says how long to wait
 * in one fixed shape from Retry-After (or, failing that, the body's retry_after_seconds).
 */
export function interpretFailure(status: number, bodyText: string, retryAfterHeader: string | null, nowMs: number): ApiError {
  const kind = kindOfStatus(status);
  const { sentence, retryAfterSeconds: fromBody } = sentenceOf(bodyText);
  if (kind === "rate_limited") {
    const seconds = parseRetryAfter(retryAfterHeader, nowMs) ?? fromBody ?? 60;
    return new ApiError({ status, kind, message: waitSentence(seconds), retryAfterSeconds: seconds, serverSentence: sentence });
  }
  return new ApiError({ status, kind, message: sentence ?? PLAIN[kind], serverSentence: sentence });
}

/** The server could not be reached at all (fetch itself failed). */
export function networkFailure(): ApiError {
  return new ApiError({ status: 0, kind: "network", message: PLAIN.network });
}

/** How long one call may take before it is given up as the server not answering. */
export const REQUEST_TIMEOUT_MS = 30_000;

export interface Deadline {
  /** Pass this to fetch. It aborts when the caller's signal does, or when the time is up. */
  signal: AbortSignal;
  /** True when it was the time that ran out (and not the caller). */
  timedOut: () => boolean;
  /** Stop the clock and let go of the caller's signal. */
  done: () => void;
}

/** The caller's signal joined with a timeout: a small combiner that does not need AbortSignal.any. */
export function withDeadline(caller: AbortSignal | undefined, ms: number = REQUEST_TIMEOUT_MS): Deadline {
  const controller = new AbortController();
  let late = false;
  const onCaller = (): void => controller.abort();
  if (caller?.aborted) controller.abort();
  else caller?.addEventListener("abort", onCaller, { once: true });
  const timer = setTimeout(() => {
    late = true;
    controller.abort();
  }, ms);
  return {
    signal: controller.signal,
    timedOut: () => late && !caller?.aborted,
    done: () => {
      clearTimeout(timer);
      caller?.removeEventListener("abort", onCaller);
    },
  };
}

/** A 2xx whose body is not the JSON the dashboard expected (most often a dev proxy with nothing behind it). */
export function unreadableAnswer(status: number): ApiError {
  return new ApiError({
    status,
    kind: "server",
    message: "The server's answer was not something the dashboard could read. Is it the Teiresias server on the other end?",
  });
}

/** Whether a failure means "go and sign in" (the session is gone), as opposed to a refusal at the sign-in door itself. */
export function meansSignedOut(error: unknown, atSignInDoor: boolean): boolean {
  return isApiError(error) && error.kind === "unauthorized" && !atSignInDoor;
}

/** The path of a mind's view for the house: the slug is upper case on the wire, whatever the address bar says. */
export function adminViewPath(slug: string, view: string, query?: Record<string, string | number | undefined>): string {
  const base = `/api/admin/pride/mind/${encodeURIComponent(slug.toUpperCase())}/${encodeURIComponent(view)}`;
  return base + queryString(query);
}

/** The path of a view a mind reads of itself. */
export function selfViewPath(view: string, query?: Record<string, string | number | undefined>): string {
  return `/api/self/${encodeURIComponent(view)}${queryString(query)}`;
}

export function queryString(query?: Record<string, string | number | undefined>): string {
  if (!query) return "";
  const parts: string[] = [];
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === "") continue;
    parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
  }
  return parts.length ? `?${parts.join("&")}` : "";
}
