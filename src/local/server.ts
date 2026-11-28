import { realpath as realpathCallback } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { promisify } from "node:util";
import { Readable } from "node:stream";

import type { Env } from "../types";
import { CLIENT_ADDRESS_HEADER } from "../house/house";
import { errClass, stackFrames } from "../shared/err-class";

export interface WorkerModule {
  fetch(request: Request, env: Env): Promise<Response>;
}

export interface LocalMindServerOptions {
  assetsDir?: string;
  /**
   * Believe the proxy in front of this server about who is calling (the last address in X-Forwarded-For) and
   * whether the call was https (X-Forwarded-Proto). Off by default: then the caller is the socket, and a
   * client's own forwarding headers are ignored. Even when on, only a proxy on this same computer (a loopback
   * connection) is believed; a connection from any other address is treated as if the option were off.
   */
  trustProxy?: boolean;
  /**
   * More for /health to say (the in-process scheduler's state). Merged into the router's answer, which stays the
   * same otherwise. /health is public, so this holds no secret and names no mind.
   */
  healthExtra?: () => Record<string, unknown>;
}

const WORKER_PATHS = [
  "/api",
  "/mcp",
  "/health",
  "/process",
  "/subconscious",
  "/.well-known",
  "/register",
];

const CONTENT_TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

/**
 * The dashboard is a single-page app, so a page address ("/minds/WREN/room") is not a file and gets
 * index.html. What it must never do is stand in for a file: a missing script, stylesheet or font answers
 * 404, not an HTML page the browser would try to run. A file name is a last segment with an extension.
 */
const looksLikeFile = (pathname: string): boolean => /\.[A-Za-z0-9]{1,8}$/.test(pathname.split("/").pop() || "");

/**
 * What the page may load: this origin only. No script, style, font or image from anywhere else, no frame
 * around it, no form that posts elsewhere. There is no 'unsafe-inline': the page has no inline <style> or <script>,
 * and React sets a style prop through the CSSOM (element.style), which a policy without it allows.
 */
const PAGE_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

/**
 * A name the static server never serves, whatever directory the assets are pointed at: what the house keeps
 * (house.json, minds.json, setup-code.json, setup.json, audit.log and their temp files, the backups and images
 * folders), anything dot-named (.env and
 * the like), and anything with a "~" (on Windows "HOUSE~1.JSO" is another name for house.json, and a name
 * with a tilde is never one of the dashboard's own files).
 */
export function isBlockedName(segment: string): boolean {
  return (
    segment.startsWith(".") ||
    segment.includes("~") ||
    /^(house|minds|setup-code|setup)\.json/i.test(segment) ||
    /^audit\.log/i.test(segment) ||
    /^(backups|images)$/i.test(segment)
  );
}

/** The path as the file system itself names it (long names, links followed): fs.realpath.native, which the promises API does not offer. */
const realpathNative = promisify(realpathCallback.native);

// The body is read whole before a route checks who is calling, so the cap is the smallest that fits the route.
// Past 1 MB only the MCP endpoint takes a body: its tools may carry up to 200,000 characters of telling
// (mcp/input-limits.ts) or 100 observations of 20,000.
// Every other route (the HTTP API, sign-in, admin, setup) takes small JSON.
const MAX_MCP_REQUEST_BYTES = 16 * 1024 * 1024;
const MAX_GENERAL_REQUEST_BYTES = 1024 * 1024;

class PayloadTooLargeError extends Error {}

function requestHeaders(source: IncomingHttpHeaders): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(source)) {
    if (Array.isArray(value)) {
      for (const item of value) headers.append(name, item);
    } else if (value !== undefined) {
      headers.set(name, value);
    }
  }
  return headers;
}

function bodyLimitFor(request: IncomingMessage): number {
  const rawPathname = new URL(request.url || "/", "http://127.0.0.1").pathname;
  const pathname = rawPathname.replace(/\/+$/, "") || "/";
  if (pathname === "/mcp" || pathname.startsWith("/mcp/")) return MAX_MCP_REQUEST_BYTES;
  return MAX_GENERAL_REQUEST_BYTES;
}

async function boundedRequestBody(request: IncomingMessage, limit: number): Promise<Uint8Array> {
  const declared = request.headers["content-length"];
  if (declared !== undefined) {
    const length = Number(declared);
    if (!Number.isSafeInteger(length) || length < 0 || length > limit) {
      throw new PayloadTooLargeError();
    }
  }

  return new Promise<Uint8Array>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      request.pause();
      reject(error);
    };

    request.on("data", (chunk: Buffer | string) => {
      if (settled) return;
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += bytes.byteLength;
      if (total > limit) {
        fail(new PayloadTooLargeError());
        return;
      }
      chunks.push(bytes);
    });
    request.once("end", () => {
      if (settled) return;
      settled = true;
      resolve(Uint8Array.from(Buffer.concat(chunks, total)));
    });
    request.once("aborted", () => fail(new Error("Request aborted")));
    request.once("error", fail);
  });
}

/**
 * The right-most entry of a forwarding header. A proxy on this computer adds the address of whoever connected to it at the
 * right-hand end (tailscale serve sets it; a reverse proxy appends to what it was sent), so everything to the left of that
 * was written by the caller and counts for nothing: a client that sends "X-Forwarded-For: 1.2.3.4" gets no say.
 */
function lastForwarded(value: string | string[] | undefined): string | null {
  const text = Array.isArray(value) ? value.join(",") : value;
  const last = text?.split(",").pop()?.trim();
  return last || null;
}

/** Whether a connection comes from this computer: 127.0.0.0/8, ::1, or either as an IPv4-mapped IPv6 address. */
export function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false;
  const text = address.toLowerCase().replace(/^::ffff:/, "");
  return text === "::1" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(text);
}

export async function toFetchRequest(request: IncomingMessage, trustProxyOption: boolean): Promise<Request> {
  // The proxy that is believed is one on this computer (tailscale serve, a local reverse proxy). A connection from
  // anywhere else cannot vouch for itself, whatever headers it sends.
  const trustProxy = trustProxyOption && isLoopbackAddress(request.socket.remoteAddress);
  const host = request.headers.host || "127.0.0.1";
  const forwardedHttps =
    trustProxy && lastForwarded(request.headers["x-forwarded-proto"])?.toLowerCase() === "https";
  const url = new URL(request.url || "/", `${forwardedHttps ? "https" : "http"}://${host}`);
  const headers = requestHeaders(request.headers);
  // Who is calling is this server's own finding, never a client's say-so (it limits sign-in tries).
  headers.set(
    CLIENT_ADDRESS_HEADER,
    (trustProxy ? lastForwarded(request.headers["x-forwarded-for"]) : null) || request.socket.remoteAddress || "unknown",
  );
  const init: RequestInit = {
    method: request.method || "GET",
    headers,
  };
  if (init.method !== "GET" && init.method !== "HEAD") {
    init.body = await boundedRequestBody(request, bodyLimitFor(request));
  }
  return new Request(url, init);
}

async function sendFetchResponse(response: Response, target: ServerResponse): Promise<void> {
  target.statusCode = response.status;
  target.statusMessage = response.statusText;
  // Set-Cookie is the one header that may repeat: setHeader once per value would keep only the last.
  response.headers.forEach((value, name) => {
    if (name.toLowerCase() !== "set-cookie") target.setHeader(name, value);
  });
  const cookies = (response.headers as Headers & { getSetCookie(): string[] }).getSetCookie();
  if (cookies.length) target.setHeader("Set-Cookie", cookies);
  if (!response.body) {
    target.end();
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const body = Readable.fromWeb(
      response.body as unknown as Parameters<typeof Readable.fromWeb>[0],
    );
    body.once("error", reject);
    target.once("error", reject);
    target.once("finish", resolve);
    body.pipe(target);
  });
}

async function serveAsset(
  request: IncomingMessage,
  response: ServerResponse,
  assetsDir: string | undefined,
): Promise<boolean> {
  if (!assetsDir || (request.method !== "GET" && request.method !== "HEAD")) return false;
  const url = new URL(request.url || "/", "http://127.0.0.1");
  if (WORKER_PATHS.some((prefix) => url.pathname === prefix || url.pathname.startsWith(`${prefix}/`))) {
    return false;
  }

  const root = path.resolve(assetsDir);
  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    response.statusCode = 400;
    response.end("Bad request");
    return true;
  }
  const candidate = path.resolve(root, `.${pathname}`);
  if (candidate !== root && !candidate.startsWith(`${root}${path.sep}`)) {
    response.statusCode = 400;
    response.end("Bad request");
    return true;
  }

  // What the house keeps (house.json, minds.json, audit.log and their temp files, and the backups folder) and
  // anything dot-named (.env and the like) is never a static file, whatever directory the assets are pointed at.
  // The decoded path is what is looked at.
  const segments = pathname.split(/[\\/]+/).filter(Boolean);
  if (segments.some(isBlockedName)) {
    response.statusCode = 404;
    response.end("Not found");
    return true;
  }

  const indexHtml = path.join(root, "index.html");
  let target = candidate;
  try {
    const info = await stat(target);
    if (info.isDirectory()) {
      const inside = path.join(target, "index.html");
      target = (await stat(inside).then((i) => i.isFile(), () => false)) ? inside : indexHtml;
    } else if (!info.isFile()) {
      target = indexHtml;
    }
  } catch {
    // Not there. A page address gets the app; a file name that is not there is simply not there.
    if (looksLikeFile(pathname)) {
      response.statusCode = 404;
      response.setHeader("Content-Type", "text/plain; charset=utf-8");
      response.end("Not found");
      return true;
    }
    target = indexHtml;
  }

  // What the name really is on disk: a short alias, a symlink or a junction that leads to something the house
  // keeps, or out of the folder, is judged by where it ends up, not by what it was called.
  try {
    const realRoot = await realpathNative(root);
    const inside = path.relative(realRoot, await realpathNative(target));
    if (inside === "" || inside.startsWith("..") || path.isAbsolute(inside) || inside.split(/[\\/]+/).filter(Boolean).some(isBlockedName)) {
      response.statusCode = 404;
      response.setHeader("Content-Type", "text/plain; charset=utf-8");
      response.end("Not found");
      return true;
    }
  } catch {
    return false;
  }

  try {
    const body = await readFile(target);
    const isPage = path.basename(target) === "index.html";
    response.statusCode = 200;
    response.setHeader("Content-Type", CONTENT_TYPES[path.extname(target).toLowerCase()] || "application/octet-stream");
    // Built files under /assets/ carry a hash in their name and never change; the page and the fonts can.
    const hashed = target.startsWith(path.join(root, "assets") + path.sep);
    response.setHeader("Cache-Control", hashed ? "public, max-age=31536000, immutable" : isPage ? "no-cache" : "public, max-age=3600");
    response.setHeader("X-Content-Type-Options", "nosniff");
    if (isPage) {
      response.setHeader("Content-Security-Policy", PAGE_CSP);
      response.setHeader("Referrer-Policy", "no-referrer");
      response.setHeader("X-Frame-Options", "DENY");
    }
    response.end(request.method === "HEAD" ? undefined : body);
    return true;
  } catch {
    return false;
  }
}

export function createLocalMindServer(
  worker: WorkerModule,
  env: Env,
  options: LocalMindServerOptions = {},
) {
  const server = createServer(async (request, response) => {
    try {
      const pathname = new URL(request.url || "/", "http://127.0.0.1").pathname;
      if (pathname === "/r2" || pathname.startsWith("/r2/")) {
        response.statusCode = 410;
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify({ error: "Legacy object-storage route retired" }));
        return;
      }
      if (options.healthExtra && pathname === "/health" && (request.method === "GET" || request.method === "HEAD")) {
        const answered = await worker.fetch(await toFetchRequest(request, options.trustProxy === true), env);
        let body: Record<string, unknown> = {};
        try {
          body = (await answered.clone().json()) as Record<string, unknown>;
        } catch {
          /* not JSON: nothing to add to */
        }
        const headers = new Headers(answered.headers);
        headers.delete("content-length");
        await sendFetchResponse(new Response(JSON.stringify({ ...body, ...options.healthExtra() }), { status: answered.status, headers }), response);
        return;
      }
      if (await serveAsset(request, response, options.assetsDir)) return;
      const workerResponse = await worker.fetch(await toFetchRequest(request, options.trustProxy === true), env);
      await sendFetchResponse(workerResponse, response);
    } catch (error) {
      if (error instanceof PayloadTooLargeError) {
        response.statusCode = 413;
        response.setHeader("Content-Type", "application/json");
        response.setHeader("Connection", "close");
        request.resume();
        response.end(JSON.stringify({ error: "Request body too large" }));
        return;
      }
      // The class and the first frames only: a database or library error's message can carry SQL or a row's text.
      const frames = stackFrames(error);
      console.error(`local Mind request failed (${errClass(error)})${frames ? ` at ${frames}` : ""}`);
      if (!response.headersSent) {
        response.statusCode = 500;
        response.setHeader("Content-Type", "application/json");
      }
      if (!response.writableEnded) {
        response.end(JSON.stringify({ error: "Internal server error" }));
      }
    }
  });
  server.requestTimeout = 120_000;
  server.headersTimeout = 125_000;
  return server;
}
