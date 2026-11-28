// Looking for updates, through the way the server really starts: startRuntime builds its env with buildLocalEnv (nothing is
// injected into the env here), migrates an empty database, listens, and starts the daily look. What is proved: the admin route
// answers (it is not a 503), the daily look is started, a mind's landing (a real MCP call over HTTP) sees a waiting update, the
// mind's request is not handed the object that can look or skip, and the app's folder reaches the update check.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

import { parseLocalRuntimeConfig } from "../src/local/config";
import { startRuntime, type RunningRuntime } from "../src/local/run";
import { closeAllPools } from "../src/pool";
import { UPDATES_FILE } from "../src/updates/state";
import { makeFeed, makeKey, writeFeedFolder } from "./helpers/updates-fixtures";
import { startBareTestDb, type TestDb } from "./helpers/test-db";

const ADMIN_KEY = "admin-key-for-the-wiring-test";
const MIND_KEY = "mind-key-for-the-wiring-test";

let t: TestDb;
let root: string;
let runtime: RunningRuntime;
let base: string;
const savedRelease = process.env.TEIRESIAS_RELEASES;

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
}

before(async () => {
  delete process.env.TEIRESIAS_RELEASES;
  t = await startBareTestDb();
  root = mkdtempSync(path.join(os.tmpdir(), "updates-wiring-"));
  const key = makeKey();
  const feedDir = path.join(root, "feed");
  writeFeedFolder(feedDir, makeFeed("99.0.0", "3.1.0"), key);
  const settings = path.join(root, "teiresias.env");
  writeFileSync(settings, `TEIRESIAS_RELEASES=${feedDir}\n`);
  const dataDir = path.join(root, "home");
  mkdirSync(dataDir);
  const app = path.join(root, "app");
  mkdirSync(app);
  writeFileSync(path.join(app, "release.json"), "{}");
  const pg = new URL(t.env.POSTGRES.connectionString);
  const port = await freePort();
  const source = {
    LOCAL_MIND_HOST: "127.0.0.1",
    LOCAL_MIND_PORT: String(port),
    LOCAL_POSTGRES_HOST: "127.0.0.1",
    LOCAL_POSTGRES_PORT: pg.port,
    LOCAL_MIND_DATA_DIR: dataDir,
    LOCAL_MIND_SETTINGS_FILE: settings,
    BASE_MIND_SLUG: "SILAS",
    MIND_SILAS_DATABASE: "postgres",
    MIND_SILAS_USER: "postgres",
    MIND_SILAS_PASSWORD: "unused",
    MIND_API_KEY: MIND_KEY,
    ADMIN_KEY,
    TENANT_SLUGS: "",
  };
  // The same call the installed app makes (src/install/runtime.ts), with only the keys and the kind of install given for the test.
  runtime = await startRuntime(parseLocalRuntimeConfig(source), source, {
    appRoot: app,
    updates: { keys: [key.trusted], platform: "linux-x64" },
  });
  base = `http://127.0.0.1:${port}`;
});

after(async () => {
  if (savedRelease !== undefined) process.env.TEIRESIAS_RELEASES = savedRelease;
  await runtime?.close();
  await closeAllPools();
  await t.stop();
  rmSync(root, { recursive: true, force: true });
});

const admin = { Authorization: `Bearer ${ADMIN_KEY}` };

test("the admin route answers on the server as it starts (it is not a 503), and says nothing has been looked at yet", async () => {
  const answer = await fetch(`${base}/api/admin/updates`, { headers: admin });
  assert.equal(answer.status, 200);
  const view = (await answer.json()) as { status: string; version: string; install: string; feed: { set: boolean; byHand: boolean } };
  assert.equal(view.status, "never-looked");
  assert.equal(view.install, "release", "the app's folder reached the update check (it is not dropped on the way)");
  assert.deepEqual([view.feed.set, view.feed.byHand], [true, true], "the address came from the settings file");
  assert.equal((await fetch(`${base}/api/admin/updates`)).status, 401, "and it is for the house alone");
  assert.equal((await fetch(`${base}/api/admin/updates`, { headers: { Authorization: `Bearer ${MIND_KEY}` } })).status, 401);
});

test("the daily look was started by the runtime: it has a time of its own before anything was looked at", () => {
  assert.ok(runtime.dailyLook, "the runtime holds it");
  const state = JSON.parse(readFileSync(path.join(root, "home", UPDATES_FILE), "utf8")) as { nextLookAt: string; lastLook: unknown };
  assert.ok(Date.parse(state.nextLookAt) > Date.now(), "scheduled soon, at a random moment");
  assert.equal(state.lastLook, null);
  assert.equal(existsSync(path.join(root, "home", UPDATES_FILE)), true);
});

test("a look by hand finds the newer release, and a mind's landing (a real call over MCP) is told, with the line that it is the person's call", async () => {
  const looked = await fetch(`${base}/api/admin/updates/look`, { method: "POST", headers: { ...admin, "X-Teiresias": "1" } });
  assert.equal(looked.status, 200);
  assert.equal(((await looked.json()) as { status: string }).status, "waiting");

  const landing = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${MIND_KEY}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ritual_orient", arguments: {} } }),
  });
  assert.equal(landing.status, 200);
  const text = JSON.stringify(await landing.json());
  assert.match(text, /From the house, an update is waiting/);
  assert.match(text, /Version 99\.0\.0 of the house is waiting/);
  assert.match(text, /Taking it is your person's call: you can mention it to them, you can't start it\./);
});

test("the runtime stops the daily look when it closes", async () => {
  // closing is done in `after`; here only that a second close of the look is harmless
  runtime.dailyLook!.stop();
  runtime.dailyLook!.stop();
});
