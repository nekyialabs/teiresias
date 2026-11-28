// Getting the list of releases: what the request carries (nothing about the house), where redirects may go, the ten
// seconds, a folder in place of an address, and the files a list names. No real network: a stand-in for the request
// function, a server on this computer for the bytes on the wire, and folders.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { APP_VERSION } from "../src/shared/constants";
import { FeedError, type FeedErrorCode } from "../src/updates/feed";
import { MAX_FEED_BYTES, USER_AGENT, getFile, parseLocation, readFeedFiles, readListed, type FetchIo } from "../src/updates/fetch";
import { fakeRequest, makeFeed, makeKey, writeFeedFolder, type Answer, type Seen } from "./helpers/updates-fixtures";

const tmp = (): string => mkdtempSync(path.join(os.tmpdir(), "updates-fetch-"));

async function rejectsWith(promise: Promise<unknown>, code: FeedErrorCode): Promise<FeedError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof FeedError, String(error));
    assert.equal(error.code, code, error.message);
    return error;
  }
  return assert.fail(`expected ${code}`);
}

// ─── Where to look ──────────────────────────────────────────────────────────────

test("a location: an https address of a folder, or of the file; a folder on this computer", () => {
  const a = parseLocation("https://releases.example.org/teiresias");
  assert.ok(a.kind === "url" && a.file.href === "https://releases.example.org/teiresias/releases.json" && a.label === "releases.example.org");
  const b = parseLocation("https://releases.example.org/teiresias/");
  assert.ok(b.kind === "url" && b.file.href === "https://releases.example.org/teiresias/releases.json");
  const c = parseLocation("https://releases.example.org/x/releases.json");
  assert.ok(c.kind === "url" && c.file.href === "https://releases.example.org/x/releases.json" && c.base.href === "https://releases.example.org/x/");
  const d = parseLocation(path.join(os.tmpdir(), "rc-folder"));
  assert.ok(d.kind === "folder" && d.dir === path.resolve(os.tmpdir(), "rc-folder") && d.label === "the folder rc-folder");
});

test("a location: nothing set, plain http, and an address that could carry something are refused", () => {
  assert.throws(() => parseLocation("  "), (e: unknown) => e instanceof FeedError && e.code === "no-host");
  for (const bad of ["http://releases.example.org/", "https://u:p@releases.example.org/", "https://releases.example.org/?v=3.1.0", "https://releases.example.org/#x", "ftp://releases.example.org/", "https://"]) {
    assert.throws(() => parseLocation(bad), (e: unknown) => e instanceof FeedError && e.code === "bad-location", bad);
  }
  assert.doesNotThrow(() => parseLocation("http://127.0.0.1:1/", { schemes: ["http:", "https:"] }), "only a test widens the schemes");
});

// ─── What a look sends ──────────────────────────────────────────────────────────

test("a look sends a plain GET of a static file: no query, no version, no cookie, no login", async () => {
  const seen: Seen[] = [];
  const io: FetchIo = { request: fakeRequest(() => ({ status: 200, body: "{}" }), seen) };
  const loc = parseLocation("https://releases.example.org/teiresias/");
  assert.ok(loc.kind === "url");
  await getFile(loc.file, 1000, io, loc.label);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].method, "GET");
  assert.equal(seen[0].path, "/teiresias/releases.json", "no query string");
  assert.equal(seen[0].hostname, "releases.example.org");
  assert.deepEqual(seen[0].headers, { "User-Agent": "teiresias", Accept: "*/*", "Accept-Encoding": "identity" });
  assert.equal(USER_AGENT, "teiresias", "no version in it");
  const everything = JSON.stringify(seen[0]);
  assert.ok(!everything.includes(APP_VERSION), "the running version is in none of it");
  assert.ok(!/cookie|authorization|referer|x-/i.test(Object.keys(seen[0].headers ?? {}).join(" ")));
});

test("on the wire: the request a server sees is the file's path and four plain headers, and the answer is read", async () => {
  const seen: Array<{ method?: string; url?: string; raw: string[] }> = [];
  const server = http.createServer((req, res) => {
    seen.push({ method: req.method, url: req.url, raw: req.rawHeaders });
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end('{"ok":true}');
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const port = (server.address() as AddressInfo).port;
    const loc = parseLocation(`http://127.0.0.1:${port}/releases/`, { schemes: ["http:", "https:"] });
    assert.ok(loc.kind === "url");
    const body = await getFile(loc.file, 1000, { request: http.request as unknown as FetchIo["request"], schemes: ["http:", "https:"] }, loc.label);
    assert.equal(body.toString(), '{"ok":true}');
    assert.equal(seen.length, 1);
    assert.equal(seen[0].method, "GET");
    assert.equal(seen[0].url, "/releases/releases.json");
    const names = seen[0].raw.filter((_, i) => i % 2 === 0).map((n) => n.toLowerCase()).sort();
    assert.deepEqual(names, ["accept", "accept-encoding", "connection", "host", "user-agent"]);
    const ua = seen[0].raw[seen[0].raw.findIndex((n) => n.toLowerCase() === "user-agent") + 1];
    assert.equal(ua, "teiresias");
    assert.ok(!seen[0].raw.join(" ").includes(APP_VERSION), "no version anywhere in the request");
  } finally {
    server.close();
    server.closeAllConnections();
  }
});

// ─── Redirects, waiting, and what comes back ────────────────────────────────────

test("redirects: followed a few times, only to https", async () => {
  const log: Seen[] = [];
  const hops = fakeRequest((s) => {
    if (s.path === "/a") return { status: 302, headers: { location: "/b" } };
    if (s.path === "/b") return { status: 301, headers: { location: "https://cdn.example.org/c" } };
    return { status: 200, body: "arrived" };
  }, log);
  assert.equal((await getFile(new URL("https://releases.example.org/a"), 100, { request: hops }, "x")).toString(), "arrived");
  assert.deepEqual(log.map((s) => `${s.hostname}${s.path}`), ["releases.example.org/a", "releases.example.org/b", "cdn.example.org/c"]);

  const toHttp = fakeRequest(() => ({ status: 302, headers: { location: "http://plain.example.org/x" } }));
  const e1 = await rejectsWith(getFile(new URL("https://releases.example.org/a"), 100, { request: toHttp }, "releases.example.org"), "redirect");
  assert.match(e1.message, /isn't https/);
  const toFile = fakeRequest(() => ({ status: 302, headers: { location: "file:///etc/passwd" } }));
  await rejectsWith(getFile(new URL("https://releases.example.org/a"), 100, { request: toFile }, "x"), "redirect");

  const forever = fakeRequest(() => ({ status: 302, headers: { location: "/again" } }));
  const e2 = await rejectsWith(getFile(new URL("https://releases.example.org/a"), 100, { request: forever }, "releases.example.org"), "redirect");
  assert.match(e2.message, /too many times/);
});

test("waiting: ten seconds (here, a few milliseconds) and then it is said, with the host's name", async () => {
  const hang = fakeRequest(() => "hang");
  const started = Date.now();
  const error = await rejectsWith(getFile(new URL("https://releases.example.org/a"), 100, { request: hang, timeoutMs: 40 }, "releases.example.org"), "timeout");
  assert.ok(Date.now() - started < 2000);
  assert.match(error.message, /^releases\.example\.org didn't answer \(timed out after 0 s\)/, "the number is the limit, rounded");
  const real = await rejectsWith(getFile(new URL("https://releases.example.org/a"), 100, { request: hang, timeoutMs: 1100 }, "releases.example.org"), "timeout");
  assert.match(real.message, /timed out after 1 s/);
});

test("failures are sentences: not found, refused, a certificate, a status, too much", async () => {
  const say = async (answer: Answer): Promise<FeedError> => {
    try {
      await getFile(new URL("https://releases.example.org/a"), 5, { request: fakeRequest(() => answer) }, "releases.example.org");
    } catch (error) {
      return error as FeedError;
    }
    return assert.fail("expected a failure");
  };
  assert.match((await say({ error: "ENOTFOUND" })).message, /didn't answer \(its name could not be found\)/);
  assert.match((await say({ error: "ECONNREFUSED" })).message, /\(the connection was refused\)/);
  assert.match((await say({ error: "DEPTH_ZERO_SELF_SIGNED_CERT" })).message, /\(its certificate was not accepted\)/);
  assert.match((await say({ error: "SOMETHING_ELSE" })).message, /\(the connection failed\)/);
  const status = await say({ status: 503 });
  assert.equal(status.code, "http-status");
  assert.match(status.message, /answered 503/);
  const big = await say({ status: 200, body: "123456789" });
  assert.equal(big.code, "too-big");
});

// ─── The list, from an address or a folder ──────────────────────────────────────

test("the list: both files from an address; a missing signature is 'unsigned', not an empty one", async () => {
  const files: Record<string, string> = { "/r/releases.json": '{"format":1}', "/r/releases.json.sig": "c2ln\n" };
  const request = fakeRequest((s) => (files[s.path ?? ""] !== undefined ? { status: 200, body: files[s.path ?? ""] } : { status: 404 }));
  const loc = parseLocation("https://releases.example.org/r/");
  const got = await readFeedFiles(loc, { request });
  assert.equal(got.bytes.toString(), '{"format":1}');
  assert.equal(got.signature, "c2ln\n");
  delete files["/r/releases.json.sig"];
  const unsigned = await rejectsWith(readFeedFiles(loc, { request }), "unsigned");
  assert.match(unsigned.message, /came without a signature/);
  delete files["/r/releases.json"];
  await rejectsWith(readFeedFiles(loc, { request }), "http-status");
});

test("the list: from a folder on this computer", async () => {
  const dir = tmp();
  try {
    const key = makeKey();
    const written = writeFeedFolder(dir, makeFeed("3.2.0"), key);
    const got = await readFeedFiles(parseLocation(dir));
    assert.deepEqual(got.bytes, written);
    assert.ok(got.signature.trim().length > 60);

    rmSync(path.join(dir, "releases.json.sig"));
    await rejectsWith(readFeedFiles(parseLocation(dir)), "unsigned");
    rmSync(path.join(dir, "releases.json"));
    const none = await rejectsWith(readFeedFiles(parseLocation(dir)), "folder-unreadable");
    assert.match(none.message, /no releases\.json to read/);
    await rejectsWith(readFeedFiles(parseLocation(path.join(dir, "not-there"))), "folder-unreadable");

    writeFileSync(path.join(dir, "releases.json"), Buffer.alloc(MAX_FEED_BYTES + 1, 32));
    writeFileSync(path.join(dir, "releases.json.sig"), "x");
    await rejectsWith(readFeedFiles(parseLocation(dir)), "too-big");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a file the list names: beside it in a folder, never outside it; an address only if it is https", async () => {
  const parent = tmp();
  const dir = path.join(parent, "feed");
  try {
    mkdirSync(path.join(dir, "sub"), { recursive: true });
    writeFileSync(path.join(parent, "outside.json"), "secret");
    mkdirSync(path.join(parent, "elsewhere"));
    writeFileSync(path.join(parent, "elsewhere", "leaked.json"), "secret");
    symlinkSync(path.join(parent, "elsewhere"), path.join(dir, "link"), "junction");
    writeFileSync(path.join(dir, "..notes.json"), "[1]");
    writeFileSync(path.join(dir, "surface-3.2.0.json"), "{}");
    writeFileSync(path.join(dir, "sub", "x.json"), "[]");
    const loc = parseLocation(dir);
    assert.equal((await readListed(loc, "surface-3.2.0.json", 100)).toString(), "{}");
    assert.equal((await readListed(loc, "sub/x.json", 100)).toString(), "[]");
    await rejectsWith(readListed(loc, "nope.json", 100), "surface-missing");
    await rejectsWith(readListed(loc, "../outside.json", 100), "surface-unreadable");
    // a link inside the folder that leads out is not a file of the folder (the real place is what is checked)
    await rejectsWith(readListed(loc, "link/leaked.json", 100), "surface-unreadable");
    // a name that merely starts with ".." is a name, not a way up
    assert.equal((await readListed(loc, "..notes.json", 100)).toString(), "[1]");
    await rejectsWith(readListed(loc, "http://plain.example.org/x.json", 100), "surface-unreadable");
    const remote = parseLocation("https://releases.example.org/r/");
    const log: Seen[] = [];
    const request = fakeRequest(() => ({ status: 200, body: "ok" }), log);
    assert.equal((await readListed(remote, "surface-3.2.0.json", 100, { request })).toString(), "ok");
    assert.equal(log[0].path, "/r/surface-3.2.0.json");
    await readListed(remote, "https://cdn.example.org/s.json", 100, { request });
    assert.equal(log[1].hostname, "cdn.example.org");
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
