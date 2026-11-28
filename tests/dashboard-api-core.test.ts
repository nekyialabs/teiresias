import assert from "node:assert/strict";
import test from "node:test";

import {
  ApiError,
  CSRF_HEADER,
  adminViewPath,
  interpretFailure,
  isChange,
  kindOfStatus,
  meansSignedOut,
  networkFailure,
  parseRetryAfter,
  queryString,
  requestHeaders,
  selfViewPath,
  sentenceOf,
  unreadableAnswer,
  withDeadline,
} from "../dashboard/src/lib/apiCore";
import { call, isApiError } from "../dashboard/src/lib/api";
import { isChunkLoadFailure } from "../dashboard/src/lib/chunk";

const NOW = Date.parse("2026-10-26T12:00:00Z");

test("a change carries X-Teiresias: 1; a read does not", () => {
  for (const method of ["POST", "PUT", "PATCH", "DELETE", "post", "delete"]) {
    assert.equal(isChange(method), true, method);
    assert.equal(requestHeaders(method, false)[CSRF_HEADER], "1", method);
  }
  for (const method of ["GET", "HEAD", "OPTIONS", "get"]) {
    assert.equal(isChange(method), false, method);
    assert.equal(requestHeaders(method, false)[CSRF_HEADER], undefined, method);
  }
  assert.equal(CSRF_HEADER, "X-Teiresias");
});

test("a body is JSON and says so; no body, no content type", () => {
  assert.equal(requestHeaders("POST", true)["Content-Type"], "application/json");
  assert.equal(requestHeaders("POST", false)["Content-Type"], undefined);
  assert.equal(requestHeaders("GET", false).Accept, "application/json");
});

test("no header ever carries a credential: the cookie is the browser's, not ours", () => {
  for (const method of ["GET", "POST", "DELETE"]) {
    const names = Object.keys(requestHeaders(method, true)).map((n) => n.toLowerCase());
    assert.ok(!names.includes("authorization"));
    assert.ok(!names.includes("cookie"));
  }
});

test("the server's own sentence is shown when it gave one", () => {
  const wrong = interpretFailure(401, JSON.stringify({ error: "That is not the house password." }), null, NOW);
  assert.equal(wrong.kind, "unauthorized");
  assert.equal(wrong.status, 401);
  assert.equal(wrong.message, "That is not the house password.");
  assert.equal(wrong.serverSentence, "That is not the house password.");

  const forbidden = interpretFailure(403, JSON.stringify({ error: "Only someone signed in to the house can do that." }), null, NOW);
  assert.equal(forbidden.kind, "forbidden");
  assert.equal(forbidden.message, "Only someone signed in to the house can do that.");
});

test("403, 404, 500 and the rest fall back to a plain sentence when there is no server sentence", () => {
  assert.equal(interpretFailure(401, "", null, NOW).message, "You are not signed in.");
  assert.equal(interpretFailure(403, "", null, NOW).message, "The house will not allow that.");
  assert.equal(interpretFailure(404, "<html>Cannot GET</html>", null, NOW).message, "That is not here.");
  assert.equal(interpretFailure(404, "<html>Cannot GET</html>", null, NOW).kind, "not_found");
  assert.equal(interpretFailure(500, "boom", null, NOW).message, "Something went wrong on the server. Its log has the cause.");
  assert.equal(interpretFailure(502, "", null, NOW).kind, "server");
  assert.equal(interpretFailure(409, "{}", null, NOW).kind, "other");
  assert.equal(interpretFailure(409, "{}", null, NOW).message, "That did not work.");
});

test("a 500 shows the server's fixed sentence, not a stack", () => {
  const sentence = "That view could not be read just now; the cause is in the server log.";
  assert.equal(interpretFailure(500, JSON.stringify({ error: sentence }), null, NOW).message, sentence);
});

test("a 429 says how long to wait, from Retry-After", () => {
  const body = JSON.stringify({ error: "Too many tries. Wait 41 seconds and try again.", retry_after_seconds: 41 });
  const error = interpretFailure(429, body, "41", NOW);
  assert.equal(error.kind, "rate_limited");
  assert.equal(error.retryAfterSeconds, 41);
  assert.equal(error.message, "Too many tries. Try again in 41 s.");
  assert.equal(error.serverSentence, "Too many tries. Wait 41 seconds and try again.");
});

test("a 429 with no header takes the body's wait, then a minute", () => {
  assert.equal(interpretFailure(429, JSON.stringify({ retry_after_seconds: 7 }), null, NOW).retryAfterSeconds, 7);
  assert.equal(interpretFailure(429, "", null, NOW).retryAfterSeconds, 60);
  assert.equal(interpretFailure(429, "", null, NOW).message, "Too many tries. Try again in 60 s.");
  // The header wins over the body.
  assert.equal(interpretFailure(429, JSON.stringify({ retry_after_seconds: 7 }), "12", NOW).retryAfterSeconds, 12);
});

test("Retry-After: whole seconds or a date, never below 1, never above an hour", () => {
  assert.equal(parseRetryAfter("30", NOW), 30);
  assert.equal(parseRetryAfter(" 5 ", NOW), 5);
  assert.equal(parseRetryAfter("0", NOW), 1);
  assert.equal(parseRetryAfter("999999", NOW), 3600);
  assert.equal(parseRetryAfter("Mon, 26 Oct 2026 12:00:45 GMT", NOW), 45);
  assert.equal(parseRetryAfter("Mon, 26 Oct 2026 11:00:00 GMT", NOW), 1);
  assert.equal(parseRetryAfter("soon", NOW), null);
  assert.equal(parseRetryAfter("", NOW), null);
  assert.equal(parseRetryAfter(null, NOW), null);
  assert.equal(parseRetryAfter("-3", NOW), null);
});

test("only a JSON object with a string error is a sentence", () => {
  assert.equal(sentenceOf('{"error":"  Plain. "}').sentence, "Plain.");
  for (const body of ["", "not json", "[]", "null", '"text"', '{"error":3}', '{"error":""}', '{"message":"x"}']) {
    assert.equal(sentenceOf(body).sentence, null, body);
  }
});

test("unreachable and unreadable answers are told apart", () => {
  const net = networkFailure();
  assert.equal(net.kind, "network");
  assert.equal(net.status, 0);
  assert.match(net.message, /cannot be reached/);
  const odd = unreadableAnswer(200);
  assert.equal(odd.kind, "server");
  assert.ok(odd instanceof ApiError);
});

test("kinds follow the status", () => {
  assert.deepEqual([401, 403, 404, 429, 500, 503, 400, 405, 409].map(kindOfStatus), [
    "unauthorized", "forbidden", "not_found", "rate_limited", "server", "server", "other", "other", "other",
  ]);
});

test("a 401 means signed out, except at the sign-in door itself", () => {
  const gone = interpretFailure(401, "", null, NOW);
  assert.equal(meansSignedOut(gone, false), true);
  assert.equal(meansSignedOut(gone, true), false);
  assert.equal(meansSignedOut(interpretFailure(403, "", null, NOW), false), false);
  assert.equal(meansSignedOut(new Error("x"), false), false);
});

test("view paths: the slug goes up in upper case, the rest is encoded", () => {
  assert.equal(adminViewPath("wren", "room"), "/api/admin/pride/mind/WREN/room");
  assert.equal(adminViewPath("WREN", "records", { table: "observations", page: 2, q: "" }), "/api/admin/pride/mind/WREN/records?table=observations&page=2");
  assert.equal(adminViewPath("a/b", "x y"), "/api/admin/pride/mind/A%2FB/x%20y");
  assert.equal(selfViewPath("me"), "/api/self/me");
  assert.equal(selfViewPath("logs", { filter: "failed", calls_page: 3 }), "/api/self/logs?filter=failed&calls_page=3");
  assert.equal(queryString({}), "");
  assert.equal(queryString({ a: undefined }), "");
  assert.equal(queryString({ q: "a&b=c" }), "?q=a%26b%3Dc");
});

test("a page's code failing to load is told from any other error", () => {
  assert.equal(isChunkLoadFailure(new TypeError("Failed to fetch dynamically imported module: https://x/assets/Sky-1.js")), true);
  assert.equal(isChunkLoadFailure(new Error("error loading dynamically imported module")), true);
  assert.equal(isChunkLoadFailure(new TypeError("Importing a module script failed.")), true);
  assert.equal(isChunkLoadFailure(new Error("Unable to preload CSS for /assets/index-abc.css")), true, "Vite's preload error");
  assert.equal(isChunkLoadFailure(new Error("Cannot read properties of undefined")), false);
  assert.equal(isChunkLoadFailure(null), false);
});

test("call(): a deadline running out is the house not answering; a cancel is not; a longer deadline waits", async () => {
  const realFetch = globalThis.fetch;
  // A server that never answers, and lets go when told to.
  const hang = (_url: unknown, init?: RequestInit): Promise<Response> =>
    new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
  try {
    globalThis.fetch = hang as typeof fetch;
    await assert.rejects(call("GET", "/x", { timeoutMs: 15 }), (e: unknown) => isApiError(e) && e.kind === "network", "timeout becomes networkFailure()");

    const caller = new AbortController();
    const pending = call("GET", "/x", { signal: caller.signal, timeoutMs: 10_000 });
    caller.abort();
    await assert.rejects(pending, (e: unknown) => e instanceof DOMException && e.name === "AbortError", "a deliberate cancel stays an AbortError");

    // A slow answer inside a longer deadline arrives.
    globalThis.fetch = ((_url: unknown, init?: RequestInit) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve(new Response("{\"ok\":true}", { status: 200 })), 60);
        init?.signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(new DOMException("aborted", "AbortError"));
        });
      })) as typeof fetch;
    assert.deepEqual(await call("GET", "/x", { timeoutMs: 5_000 }), { ok: true });
    await assert.rejects(call("GET", "/x", { timeoutMs: 10 }), (e: unknown) => isApiError(e) && e.kind === "network", "the same answer is too slow for a short deadline");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("a deadline: the time running out is told from the caller cancelling", async () => {
  const late = withDeadline(undefined, 10);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(late.signal.aborted, true);
  assert.equal(late.timedOut(), true, "the time was up");
  late.done();

  const caller = new AbortController();
  const cancelled = withDeadline(caller.signal, 10_000);
  caller.abort();
  assert.equal(cancelled.signal.aborted, true, "the caller's cancel reaches the call");
  assert.equal(cancelled.timedOut(), false, "a cancel is not a timeout");
  cancelled.done();

  const already = new AbortController();
  already.abort();
  const born = withDeadline(already.signal, 10_000);
  assert.equal(born.signal.aborted, true);
  assert.equal(born.timedOut(), false);
  born.done();

  const fine = withDeadline(undefined, 10_000);
  assert.equal(fine.signal.aborted, false);
  fine.done();
});
