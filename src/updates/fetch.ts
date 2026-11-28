/**
 * Getting the list of releases: from an https:// address or from a folder on this computer.
 *
 * What looking sends is nothing about the house. It is a plain GET of a static file: no query string, no version in the
 * address or the headers, `User-Agent: teiresias` with no number, no cookies, no login, no body. Redirects are followed
 * a few times and only to https. The whole thing is given ten seconds. The comparison with the running version is done
 * afterwards, here, from what came back (tests/updates-fetch.test.ts holds the request to this).
 *
 * A folder is read straight from disk: `releases.json` and `releases.json.sig` in it. The owner's release candidate goes
 * to a server as a copied folder, so a folder is a real way to carry a list as well as a way to test one.
 */
import { readFile, realpath, stat } from "node:fs/promises";
import { request as httpsRequest, type RequestOptions } from "node:https";
import type { IncomingMessage } from "node:http";
import path from "node:path";

import { FeedError } from "./feed";

export const LOOK_TIMEOUT_MS = 10_000;
export const MAX_REDIRECTS = 3;
export const MAX_FEED_BYTES = 1_000_000;
export const MAX_SIGNATURE_BYTES = 4_096;
export const MAX_SURFACE_BYTES = 5_000_000;

/** The one thing sent: who is asking, as plainly as can be. */
export const USER_AGENT = "teiresias";

export interface FetchIo {
  /** https.request, or a test's stand-in for it. */
  request?: (options: RequestOptions, callback: (response: IncomingMessage) => void) => ReturnType<typeof httpsRequest>;
  /** The schemes an address may have. Only a test widens it, to reach a server on this computer. */
  schemes?: readonly string[];
  timeoutMs?: number;
  maxRedirects?: number;
}

export type Location =
  | { kind: "url"; /** The folder part, ending in a slash. */ base: URL; file: URL; label: string }
  | { kind: "folder"; dir: string; label: string };

const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//;

/** Where a text points: an https:// address (of a folder or of a releases.json) or a folder on this computer. */
export function parseLocation(text: string, io: FetchIo = {}): Location {
  const given = text.trim();
  if (given === "") throw new FeedError("no-host", "No release host is set for this build.");
  if (!SCHEME.test(given)) {
    const dir = path.resolve(given);
    return { kind: "folder", dir, label: `the folder ${path.basename(dir) || dir}` };
  }
  let url: URL;
  try {
    url = new URL(given);
  } catch {
    throw new FeedError("bad-location", "The release address is not an address.");
  }
  const schemes = io.schemes ?? ["https:"];
  if (!schemes.includes(url.protocol)) throw new FeedError("bad-location", "The release address has to start with https://. Nothing was looked up.");
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") {
    throw new FeedError("bad-location", "The release address can't carry a login, a query or a fragment: looking sends nothing but the request for the file.");
  }
  let file: URL;
  let base: URL;
  if (url.pathname.endsWith(".json")) {
    file = url;
    base = new URL("./", url);
  } else {
    base = new URL(url.pathname.endsWith("/") ? url.href : `${url.href}/`);
    file = new URL("releases.json", base);
  }
  return { kind: "url", base, file, label: url.hostname };
}

// ─── One GET ────────────────────────────────────────────────────────────────────

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

function wordsForNetworkError(code: string | undefined): string {
  switch (code) {
    case "ENOTFOUND":
    case "EAI_AGAIN":
      return "its name could not be found";
    case "ECONNREFUSED":
      return "the connection was refused";
    case "ECONNRESET":
    case "EPIPE":
      return "the connection was cut";
    case "EHOSTUNREACH":
    case "ENETUNREACH":
      return "the network could not reach it";
    default:
      return /CERT|SELF_SIGNED|TLS|SSL|ALTNAME/i.test(code ?? "") ? "its certificate was not accepted" : "the connection failed";
  }
}

/** One request, no redirect followed: the status, the Location header and the body (up to `max` bytes). */
function once(url: URL, max: number, io: FetchIo, deadline: number, label: string): Promise<{ status: number; location: string | null; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const left = deadline - Date.now();
    if (left <= 0) return reject(new FeedError("timeout", `${label} didn't answer (timed out after ${Math.round((io.timeoutMs ?? LOOK_TIMEOUT_MS) / 1000)} s).`));
    const request = io.request ?? httpsRequest;
    let finished = false;
    let timer: NodeJS.Timeout | undefined;
    const end = (fn: () => void): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      fn();
    };
    const req = request(
      {
        method: "GET",
        protocol: url.protocol,
        hostname: url.hostname.replace(/^\[|\]$/g, ""),
        port: url.port || undefined,
        path: `${url.pathname}${url.search}`,
        // Everything that is sent, and nothing else. No cookie jar, no login, no version.
        headers: { "User-Agent": USER_AGENT, Accept: "*/*", "Accept-Encoding": "identity" },
        agent: false,
      },
      (response) => {
        const status = response.statusCode ?? 0;
        const location = typeof response.headers.location === "string" ? response.headers.location : null;
        if (REDIRECTS.has(status)) {
          response.resume();
          return end(() => resolve({ status, location, body: Buffer.alloc(0) }));
        }
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > max) {
            req.destroy();
            return end(() => reject(new FeedError("too-big", `${label} sent more than a list of releases should be, so it was not used.`)));
          }
          chunks.push(chunk);
        });
        response.on("end", () => end(() => resolve({ status, location, body: Buffer.concat(chunks) })));
        response.on("error", (error: NodeJS.ErrnoException) => end(() => reject(new FeedError("unreachable", `${label} didn't answer (${wordsForNetworkError(error.code)}).`))));
      },
    );
    timer = setTimeout(() => {
      req.destroy();
      end(() => reject(new FeedError("timeout", `${label} didn't answer (timed out after ${Math.round((io.timeoutMs ?? LOOK_TIMEOUT_MS) / 1000)} s).`)));
    }, left);
    req.on("error", (error: NodeJS.ErrnoException) => end(() => reject(new FeedError("unreachable", `${label} didn't answer (${wordsForNetworkError(error.code)}).`))));
    req.end();
  });
}

/** GET a static file: follows a few redirects, each only to https; a status other than 200 is a FeedError. */
export async function getFile(start: URL, max: number, io: FetchIo, label: string): Promise<Buffer> {
  const deadline = Date.now() + (io.timeoutMs ?? LOOK_TIMEOUT_MS);
  const schemes = io.schemes ?? ["https:"];
  let url = start;
  for (let hop = 0; ; hop += 1) {
    const answer = await once(url, max, io, deadline, label);
    if (REDIRECTS.has(answer.status)) {
      if (hop >= (io.maxRedirects ?? MAX_REDIRECTS)) throw new FeedError("redirect", `${label} sent the request on too many times, so it was dropped.`);
      let next: URL;
      try {
        next = new URL(answer.location ?? "", url);
      } catch {
        throw new FeedError("redirect", `${label} sent the request on to something that is not an address.`);
      }
      if (!schemes.includes(next.protocol)) throw new FeedError("redirect", `${label} sent the request on to an address that isn't https, so it was dropped.`);
      url = next;
      continue;
    }
    if (answer.status !== 200) throw new FeedError("http-status", `${label} answered ${answer.status} for the list of releases.`);
    return answer.body;
  }
}

/** Like getFile, but a 404 is null: the file is not there. */
async function getFileOrNothing(start: URL, max: number, io: FetchIo, label: string): Promise<Buffer | null> {
  try {
    return await getFile(start, max, io, label);
  } catch (error) {
    if (error instanceof FeedError && error.code === "http-status" && / 404 /.test(error.message)) return null;
    throw error;
  }
}

// ─── The list and what it lists ─────────────────────────────────────────────────

export interface FeedFiles {
  bytes: Buffer;
  /** The text of releases.json.sig. */
  signature: string;
}

const UNSIGNED = (label: string): FeedError =>
  new FeedError("unsigned", `The list of releases from ${label} came without a signature, so it was not used. A list that isn't signed proves nothing.`);

/** Whether `file` (already resolved through links) is inside `dir` (resolved too). A name that merely starts with ".." is a name, not a way up. */
export async function isInside(dir: string, file: string): Promise<boolean> {
  try {
    const rel = path.relative(await realpath(dir), file);
    return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
  } catch {
    return false;
  }
}

async function readFolderFile(file: string, max: number): Promise<Buffer | null> {
  try {
    const info = await stat(file);
    if (!info.isFile()) return null;
    if (info.size > max) throw new FeedError("too-big", `${path.basename(file)} is larger than a list of releases should be, so it was not used.`);
    return await readFile(file);
  } catch (error) {
    if (error instanceof FeedError) throw error;
    return null;
  }
}

/** releases.json and releases.json.sig from where `loc` points. */
export async function readFeedFiles(loc: Location, io: FetchIo = {}): Promise<FeedFiles> {
  if (loc.kind === "folder") {
    const bytes = await readFolderFile(path.join(loc.dir, "releases.json"), MAX_FEED_BYTES);
    if (!bytes) throw new FeedError("folder-unreadable", `There is no releases.json to read in ${loc.label}.`);
    const sig = await readFolderFile(path.join(loc.dir, "releases.json.sig"), MAX_SIGNATURE_BYTES);
    if (!sig) throw UNSIGNED(loc.label);
    return { bytes, signature: sig.toString("utf8") };
  }
  const bytes = await getFile(loc.file, MAX_FEED_BYTES, io, loc.label);
  const sig = await getFileOrNothing(new URL(`${loc.file.href}.sig`), MAX_SIGNATURE_BYTES, io, loc.label);
  if (!sig) throw UNSIGNED(loc.label);
  return { bytes, signature: sig.toString("utf8") };
}

/**
 * A file the list names (a release's surface.json): an https:// address, or a path relative to the list. Whatever it
 * is, the caller checks it against the sha256 the signed list gives; this only fetches.
 */
export async function readListed(loc: Location, address: string, max: number, io: FetchIo = {}): Promise<Buffer> {
  if (SCHEME.test(address)) {
    const url = new URL(address);
    if (url.protocol !== "https:" && !(io.schemes ?? []).includes(url.protocol)) throw new FeedError("surface-unreadable", "An address in the list isn't https, so it was not fetched.");
    return getFile(url, max, io, url.hostname);
  }
  if (loc.kind === "folder") {
    const file = path.resolve(loc.dir, ...address.split("/"));
    // Where the file really is (links followed) must be inside the folder: a link in it that leads out is not a file of the list.
    let real: string;
    try {
      real = await realpath(file);
    } catch {
      throw new FeedError("surface-missing", `${address} is not in ${loc.label}.`);
    }
    if (!(await isInside(loc.dir, real))) throw new FeedError("surface-unreadable", "An address in the list points outside its folder, so it was not read.");
    const bytes = await readFolderFile(real, max);
    if (!bytes) throw new FeedError("surface-missing", `${address} is not in ${loc.label}.`);
    return bytes;
  }
  return getFile(new URL(address, loc.base), max, io, loc.label);
}
