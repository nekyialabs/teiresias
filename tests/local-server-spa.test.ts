import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { existsSync, statSync } from "node:fs";
import { symlink } from "node:fs/promises";

import { parseLocalRuntimeConfig } from "../src/local/config";
import { buildLocalEnv } from "../src/local/env";
import { createLocalMindServer, isBlockedName } from "../src/local/server";

// The dashboard is a single-page app. These hold what the local server promises about serving it:
// a page address gets the app, a file that is not there is a 404, and the server's own paths never fall through.

function testEnv() {
  const config = parseLocalRuntimeConfig({
    LOCAL_MIND_DATA_DIR: "/tmp/mind-spa-test",
    BASE_MIND_SLUG: "SILAS",
    MIND_SILAS_DATABASE: "mind_silas",
    MIND_SILAS_USER: "mind_silas_app",
    MIND_SILAS_PASSWORD: "test-password",
    MIND_API_KEY: "api-key-for-test",
    MCP_CONNECTOR_SECRET: "connector-for-test",
  });
  return buildLocalEnv(config, {});
}

async function withServer(run: (base: string, worker: { calls: string[] }) => Promise<void>): Promise<void> {
  const assetsDir = await mkdtemp(path.join(tmpdir(), "mind-spa-"));
  await mkdir(path.join(assetsDir, "assets"));
  await mkdir(path.join(assetsDir, "fonts"));
  await writeFile(path.join(assetsDir, "index.html"), "<!doctype html><title>app</title>");
  await writeFile(path.join(assetsDir, "assets", "index-abc123.js"), "console.log(1)");
  await writeFile(path.join(assetsDir, "fonts", "Geist-Variable.woff2"), "woff2-bytes");
  await writeFile(path.join(assetsDir, "fonts", "InstrumentSerif-Italic.ttf"), "ttf-bytes");
  const calls: string[] = [];
  const fakeWorker = {
    async fetch(request: Request) {
      calls.push(`${request.method} ${new URL(request.url).pathname}`);
      return new Response(JSON.stringify({ from: "worker" }), { status: 418, headers: { "Content-Type": "application/json" } });
    },
  };
  const server = createLocalMindServer(fakeWorker, testEnv(), { assetsDir });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, { calls });
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    await rm(assetsDir, { recursive: true, force: true });
  }
}

test("every dashboard address gets the app, deep links included", async () => {
  await withServer(async (base, worker) => {
    for (const address of ["/", "/signin", "/setup", "/self", "/system", "/system/update", "/minds/new", "/minds/WREN", "/minds/WREN/room", "/minds/WREN/lab/records", "/minds/wren/settings/"]) {
      const response = await fetch(`${base}${address}`);
      assert.equal(response.status, 200, address);
      assert.equal(await response.text(), "<!doctype html><title>app</title>", address);
      assert.match(response.headers.get("content-type") || "", /text\/html/, address);
      assert.equal(response.headers.get("cache-control"), "no-cache", address);
    }
    assert.deepEqual(worker.calls, [], "none of that reached the worker");
  });
});

test("the page answers with a policy that lets it load from this origin only", async () => {
  await withServer(async (base) => {
    const response = await fetch(`${base}/minds/WREN/room`);
    const csp = response.headers.get("content-security-policy") || "";
    for (const part of ["default-src 'self'", "script-src 'self'", "font-src 'self'", "connect-src 'self'", "frame-ancestors 'none'", "form-action 'self'"]) {
      assert.ok(csp.includes(part), `${part} in ${csp}`);
    }
    assert.ok(!/https?:/.test(csp), "no outside host is named");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  });
});

test("the server's own paths never fall through to the app", async () => {
  await withServer(async (base, worker) => {
    for (const address of ["/api/setup/status", "/api/session", "/api/admin/pride/home", "/api/self/me", "/api/anything-at-all", "/mcp", "/mcp/some-secret", "/health", "/process", "/subconscious", "/.well-known/oauth-authorization-server", "/register"]) {
      const response = await fetch(`${base}${address}`);
      assert.equal(response.status, 418, address);
      assert.deepEqual(await response.json(), { from: "worker" }, address);
    }
    assert.equal(worker.calls.length, 12);
  });
});

test("a built file is served as itself, with the right type and cache", async () => {
  await withServer(async (base) => {
    const script = await fetch(`${base}/assets/index-abc123.js`);
    assert.equal(script.status, 200);
    assert.equal(await script.text(), "console.log(1)");
    assert.match(script.headers.get("content-type") || "", /javascript/);
    assert.match(script.headers.get("cache-control") || "", /immutable/);

    const font = await fetch(`${base}/fonts/Geist-Variable.woff2`);
    assert.equal(font.status, 200);
    assert.equal(font.headers.get("content-type"), "font/woff2");
    const serif = await fetch(`${base}/fonts/InstrumentSerif-Italic.ttf`);
    assert.equal(serif.status, 200);
    assert.equal(serif.headers.get("content-type"), "font/ttf");
    // Not hashed, so not immutable: a font replaced in place is seen within the hour.
    assert.ok(!/immutable/.test(font.headers.get("cache-control") || ""));
  });
});

test("a file that is not there is a 404, never the app in its place", async () => {
  await withServer(async (base, worker) => {
    for (const address of ["/assets/missing.js", "/assets/index-zzz.css", "/fonts/InstrumentSerif-Roman.ttf", "/favicon.ico", "/minds/WREN/room.js"]) {
      const response = await fetch(`${base}${address}`);
      assert.equal(response.status, 404, address);
      assert.ok(!(await response.text()).includes("<title>app</title>"), address);
    }
    assert.deepEqual(worker.calls, []);
  });
});

test("only reads are answered by the app; a POST to a page address goes to the worker", async () => {
  await withServer(async (base, worker) => {
    const response = await fetch(`${base}/signin`, { method: "POST", body: "{}" });
    assert.equal(response.status, 418);
    assert.deepEqual(worker.calls, ["POST /signin"]);
  });
});

test("files the house keeps, and dot-named files, are never served", async () => {
  await withServer(async (base) => {
    for (const address of ["/house.json", "/minds.json", "/audit.log", "/backups/x.dump", "/.env", "/fonts/.hidden"]) {
      const response = await fetch(`${base}${address}`);
      assert.equal(response.status, 404, address);
    }
  });
});

// ── What the house keeps, when the assets folder is pointed at the data folder ─────────────────────────────

async function withKeepingServer(run: (base: string, dir: string) => Promise<void>): Promise<void> {
  const assetsDir = await mkdtemp(path.join(tmpdir(), "mind-keeps-"));
  await writeFile(path.join(assetsDir, "index.html"), "<title>app</title>");
  await writeFile(path.join(assetsDir, "house.json"), '{"secret":"scrypt-hash"}');
  await writeFile(path.join(assetsDir, "minds.json"), '{"minds":[]}');
  await writeFile(path.join(assetsDir, "audit.log"), "line");
  await mkdir(path.join(assetsDir, "backups"));
  await writeFile(path.join(assetsDir, "backups", "x.dump"), "dump");
  const worker = { async fetch() { return new Response("worker", { status: 418 }); } };
  const server = createLocalMindServer(worker, testEnv(), { assetsDir });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, assetsDir);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    await rm(assetsDir, { recursive: true, force: true });
  }
}

test("names the static server never serves", () => {
  for (const name of ["house.json", "HOUSE.JSON", "house.json.tmp-123", "minds.json", "audit.log", "audit.log.1", "backups", "setup-code.json", "setup-code.json.0a1b.tmp", "setup.json", "images", ".env", ".git", "HOUSE~1.JSO", "BACKUP~1", "a~b.js"]) {
    assert.equal(isBlockedName(name), true, name);
  }
  for (const name of ["index.html", "index-abc123.js", "Geist-Variable.woff2", "house.js", "backups.js", "setup", "images.js", "WREN"]) {
    assert.equal(isBlockedName(name), false, name);
  }
});

test("what the house keeps is never a static file, by its name or by a short alias", async (t) => {
  await withKeepingServer(async (base, dir) => {
    // On a Windows volume with short names, HOUSE~1.JSO really is house.json; the old guard served it.
    const aliasReal = process.platform === "win32" && existsSync(path.join(dir, "HOUSE~1.JSO")) && statSync(path.join(dir, "HOUSE~1.JSO")).isFile();
    for (const address of ["/house.json", "/HOUSE.JSON", "/minds.json", "/audit.log", "/backups", "/backups/x.dump", "/%68ouse.json", "/HOUSE~1.JSO", "/MINDS~1.JSO", "/BACKUP~1/x.dump", "/AUDIT~1.LOG"]) {
      const response = await fetch(`${base}${address}`);
      assert.equal(response.status, 404, address);
      assert.ok(!(await response.text()).includes("scrypt-hash"), address);
    }
    t.diagnostic(aliasReal ? "this volume has 8.3 names: HOUSE~1.JSO reaches house.json, and was refused" : "no 8.3 alias on this volume; the alias route is held by the name rule alone");
  });
});

test("a link that leads to what the house keeps, or out of the folder, is judged by where it ends up", async (t) => {
  await withKeepingServer(async (base, dir) => {
    try {
      // Junctions need no privilege on Windows (and are plain symlinks elsewhere).
      await symlink(path.join(dir, "backups"), path.join(dir, "docs"), "junction");
      await symlink(tmpdir(), path.join(dir, "outside"), "junction");
    } catch {
      t.skip("this account cannot make links here");
      return;
    }
    const link = await fetch(`${base}/docs/x.dump`);
    assert.equal(link.status, 404);
    assert.ok(!(await link.text()).includes("dump"));
    assert.equal((await fetch(`${base}/outside/anything.txt`)).status, 404);
  });
});
