// The first-run guide's server side (slice S8): where it has got to, worked out from the server's own state; the
// database checks; Cloudflare (saved, never answered back, tested with a call that is mocked here); the progress marks;
// and the first mind's connector, which the last step makes. Everything runs through the real router (fetchWith)
// against PGlite; what Postgres is asked to make goes to a fake. Nothing here calls Cloudflare.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, afterEach, before, beforeEach, mock } from "node:test";

import { appHandlers, fetchWith } from "../src/index";
import { CLIENT_ADDRESS_HEADER, House } from "../src/house/house";
import { SESSION_COOKIE } from "../src/house/session";
import { resumeStep, type GuideFacts } from "../src/http/handlers/setup";
import { readSettings } from "../src/install/settings-file";
import { createRestWorkersAi } from "../src/local/workers-ai";
import { Minds } from "../src/minds/minds";
import { closeAllPools } from "../src/pool";
import type { Env } from "../src/types";
import * as say from "../src/voice/setup";
import { FakeProvisioner } from "./helpers/fake-provisioner";
import { startTestDb, type TestDb } from "./helpers/test-db";

const FAST = { N: 1024, r: 8, p: 1, keylen: 64 };
const PASSWORD = "correct horse battery staple";
const BASE_KEY = "base-key-for-the-guide-tests";
const ADMIN_KEY = "admin-key-for-the-guide-tests";
const ACCOUNT = "4f2a9c1e7b3d4f2a9c1e7b3d4f2a9e01";
const TOKEN = "cf_token_that_must_never_be_answered_back_0123456789";
const SETTINGS = "# the house\nMIND_API_KEY=abc\nMIND_NAME=Mind\nMIND_PRONOUNS=they/them\nMIND_TIMEZONE=UTC\nOTHER=1\n";
const DETAILS = { name: "Wren", pronouns: "she/her", timezone: "Europe/London", hue: "amber", with: "Ada" };

let t: TestDb;
let dir: string;
let settings: string;
let house: House;
let minds: Minds;
let env: Env;
let logs: string[];
const realConsole = { log: console.log, error: console.error, warn: console.warn, info: console.info };

before(async () => {
  t = await startTestDb();
});
after(async () => {
  await closeAllPools();
  await t.stop();
});

function build(extra: Record<string, unknown> = {}): Env {
  const [host, port] = t.server.getServerConn().split(":");
  minds = new Minds({ dir, host, port: Number(port), provisioner: new FakeProvisioner(), baseSlug: "SILAS", bucket: () => ({}) as R2Bucket });
  house = new House({ dir, scrypt: FAST });
  const saved = readSettings(settings) ?? {};
  return {
    ...t.env,
    MIND_API_KEY: BASE_KEY,
    ADMIN_KEY,
    HOUSE: house,
    MINDS: minds,
    WORKERS_AI: createRestWorkersAi(null),
    LOCAL_MIND_SETTINGS_FILE: settings,
    // What a start would read from the settings file.
    MIND_NAME: saved.MIND_NAME,
    MIND_PRONOUNS: saved.MIND_PRONOUNS,
    MIND_TIMEZONE: saved.MIND_TIMEZONE,
    ...extra,
  } as unknown as Env;
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "guide-"));
  settings = path.join(dir, "teiresias.env");
  await writeFile(settings, SETTINGS);
  await t.db.exec(`DELETE FROM landings; TRUNCATE house_notices RESTART IDENTITY;`);
  env = build();
  logs = [];
  for (const name of ["log", "error", "warn", "info"] as const) console[name] = (...args: unknown[]) => void logs.push(args.map(String).join(" "));
});

afterEach(async () => {
  mock.restoreAll();
  Object.assign(console, realConsole);
  await minds.jobs.idle();
  await rm(dir, { recursive: true, force: true });
});

interface Call {
  body?: unknown;
  bearer?: string;
  cookie?: string;
  csrf?: boolean;
  env?: Env;
  host?: string;
}

async function call(method: string, route: string, options: Call = {}) {
  const headers: Record<string, string> = { [CLIENT_ADDRESS_HEADER]: "10.0.0.1" };
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  if (options.bearer) headers.Authorization = `Bearer ${options.bearer}`;
  if (options.cookie) headers.Cookie = `${SESSION_COOKIE}=${options.cookie}`;
  if (options.csrf) headers["X-Teiresias"] = "1";
  const response = await fetchWith(
    new Request(`http://${options.host ?? "localhost"}${route}`, { method, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) }),
    options.env ?? env,
    appHandlers,
  );
  const text = await response.text();
  let body: any = null;
  try {
    body = JSON.parse(text);
  } catch {
    /* not json */
  }
  const token = response.headers.get("set-cookie")?.match(new RegExp(`${SESSION_COOKIE}=([^;]*)`))?.[1] || undefined;
  return { status: response.status, body, text, token };
}

const admin = (method: string, route: string, body?: unknown, extra: Call = {}) => call(method, route, { bearer: ADMIN_KEY, body, ...extra });

/** The house is claimed the way the dashboard does it: with the code the terminal shows. */
async function claimHouse(): Promise<string> {
  const { code } = house.setupCode.issue();
  const made = await call("POST", "/api/setup/password", { body: { password: PASSWORD, code }, csrf: true });
  assert.equal(made.status, 201, made.text);
  return made.token!;
}

// ─── the step is a function of the server's state ───────────────────────────

test("the step to resume at: database until Cloudflare is settled, then the mind, the switches, the connector, and done", () => {
  const none: GuideFacts = { cloudflareConfigured: false, cloudflareSkipped: false, detailed: false, consentReviewed: false, connectors: 0, finished: false };
  assert.equal(resumeStep(none), "database");
  assert.equal(resumeStep({ ...none, cloudflareSkipped: true }), "mind");
  assert.equal(resumeStep({ ...none, cloudflareConfigured: true }), "mind");
  assert.equal(resumeStep({ ...none, cloudflareSkipped: true, detailed: true }), "consent");
  assert.equal(resumeStep({ ...none, detailed: true }), "consent", "a mind with its details is past Cloudflare whichever way it went");
  assert.equal(resumeStep({ ...none, detailed: true, consentReviewed: true }), "connect");
  assert.equal(resumeStep({ ...none, detailed: true, consentReviewed: true, connectors: 1 }), "done");
  assert.equal(resumeStep({ ...none, finished: true }), "done", "leaving the rest for later ends the guide");
});

test("the guide is who may see it: the admin key and a house session, no one else", async () => {
  const cookie = await claimHouse();
  const routes: Array<[string, string, unknown?]> = [
    ["GET", "/api/admin/setup"], ["GET", "/api/admin/setup/database"], ["PUT", "/api/admin/setup/cloudflare", { accountId: ACCOUNT, apiToken: TOKEN }],
    ["POST", "/api/admin/setup/cloudflare/test", {}], ["POST", "/api/admin/setup/progress", { mark: "finished" }],
  ];
  for (const [method, route, body] of routes) {
    for (const who of [{}, { bearer: BASE_KEY }, { bearer: "wrong" }]) {
      const r = await call(method, route, { ...who, body });
      assert.equal(r.status, 401, `${method} ${route}`);
    }
    // A change by cookie must carry the dashboard's header.
    if (method !== "GET") assert.equal((await call(method, route, { cookie, body })).status, 403, `${method} ${route} without the header`);
  }
  assert.equal((await call("GET", "/api/admin/setup", { cookie })).status, 200);
  assert.equal((await admin("GET", "/api/admin/setup")).status, 200);
  assert.equal((await admin("GET", "/api/admin/setup/nowhere")).status, 404);
  assert.equal((await admin("DELETE", "/api/admin/setup")).status, 405);
  assert.equal((await admin("POST", "/api/admin/setup/database")).status, 405);
  const bare = build({ MINDS: undefined });
  assert.deepEqual([(await admin("GET", "/api/admin/setup", undefined, { env: bare })).status], [503]);
});

test("a house set up before the guide has no guide: it is not open, and nothing can be marked", async () => {
  const state = await admin("GET", "/api/admin/setup");
  assert.deepEqual([state.body.guide, state.body.open], [false, false]);
  for (const mark of ["cloudflare-skipped", "consent-reviewed", "finished"]) {
    const r = await admin("POST", "/api/admin/setup/progress", { mark });
    assert.deepEqual([r.status, r.body.error], [409, say.NO_GUIDE]);
  }
  assert.equal(house.progress.read(), null, "marking invents no guide");
});

test("the guide is resumed from the server's state alone: a new process over the same home lands on the same step, at every step", async () => {
  const cookie = await claimHouse();
  const stepNow = async (fresh: boolean) => {
    // A fresh House and Minds over the same files, as a restarted server (or another browser) would have.
    const other = fresh ? build() : env;
    return (await call("GET", "/api/admin/setup", { cookie, env: other })).body;
  };

  let s = await stepNow(true);
  assert.deepEqual([s.guide, s.open, s.step], [true, true, "database"], "password set, nothing else");

  assert.equal((await call("POST", "/api/admin/setup/progress", { cookie, csrf: true, body: { mark: "cloudflare-skipped" } })).body.step, "mind");
  s = await stepNow(true);
  assert.deepEqual([s.step, s.cloudflare.skipped, s.mind.detailed], ["mind", true, false]);

  const details = await call("PUT", "/api/admin/minds/SILAS/details", { cookie, csrf: true, body: DETAILS });
  assert.equal(details.status, 200, details.text);
  s = await stepNow(true);
  assert.deepEqual([s.step, s.mind.name, s.mind.pronouns, s.mind.timezone, s.mind.hue, s.mind.with, s.mind.detailed], ["consent", "Wren", "she/her", "Europe/London", "amber", "Ada", true]);

  // The switches are looked at; leaving every one off writes nothing, so the guide notes it.
  assert.equal((await call("POST", "/api/admin/setup/progress", { cookie, csrf: true, body: { mark: "consent-reviewed" } })).body.step, "connect");
  assert.equal((await stepNow(true)).step, "connect");

  const connector = await call("POST", "/api/admin/minds/SILAS/connectors", { cookie, csrf: true, body: { app: "claude-desktop" } });
  assert.equal(connector.status, 201, connector.text);
  s = await stepNow(true);
  assert.deepEqual([s.step, s.connector.count, s.connector.lastUsedAt], ["done", 1, null]);
  assert.equal(s.open, true, "an app is connected but the person has not finished: the page stays reachable");

  const done = await call("POST", "/api/admin/setup/progress", { cookie, csrf: true, body: { mark: "finished" } });
  assert.deepEqual([done.body.open, done.body.finished, done.body.step], [false, true, "done"]);
  assert.equal((await stepNow(true)).open, false);
});

test("leaving the rest for later ends the guide at any step; a mark that is not one is refused", async () => {
  const cookie = await claimHouse();
  const bad = await call("POST", "/api/admin/setup/progress", { cookie, csrf: true, body: { mark: "everything" } });
  assert.deepEqual([bad.status, bad.body.error], [400, say.BAD_MARK]);
  assert.equal((await call("POST", "/api/admin/setup/progress", { cookie, csrf: true, body: {} })).status, 400);
  const out = await call("POST", "/api/admin/setup/progress", { cookie, csrf: true, body: { mark: "finished" } });
  assert.deepEqual([out.body.open, out.body.step], [false, "done"]);
  assert.equal(house.progress.isOpen(), false);
});

test("the state names the first mind and what it is, and never a key, a secret, a hash or the settings file's name", async () => {
  await claimHouse();
  await admin("POST", "/api/admin/minds/SILAS/connectors", { app: "cursor" });
  const state = await admin("GET", "/api/admin/setup");
  for (const secret of [BASE_KEY, ADMIN_KEY, PASSWORD, settings]) assert.equal(state.text.includes(secret), false);
  assert.deepEqual(Object.keys(state.body).sort(), ["cloudflare", "connector", "consentReviewed", "finished", "guide", "mind", "open", "step", "version"]);
  assert.equal(state.body.mind.slug, "SILAS");
  assert.equal(state.body.mind.landed, false);
  await t.db.exec(`INSERT INTO landings (model) VALUES ('test')`);
  assert.equal((await admin("GET", "/api/admin/setup")).body.mind.landed, true);
});

// ─── step 3: the database ───────────────────────────────────────────────────

test("the database checks: Postgres answers, pgvector is on, the layout is current, the house's files read", async () => {
  const r = await admin("GET", "/api/admin/setup/database");
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body.checks.map((c: any) => [c.key, c.state]), [["postgres", "done"], ["pgvector", "done"], ["migrations", "done"], ["records", "done"]]);
  assert.equal(r.body.ok, true);
  for (const c of r.body.checks) assert.ok(c.label && c.detail && Number.isFinite(c.tookMs), JSON.stringify(c));
  assert.match(r.body.checks[0].detail, /^Postgres \d+/);
  assert.match(r.body.checks[1].detail, /^pgvector \d/);
  assert.equal(r.body.listening, t.server.getServerConn());
  assert.equal(r.body.dataFolder, dir);
});

test("a database that does not answer says what to run; a layout step still to come is a warning, not a failure; a database newer than this version fails", async () => {
  const down = build({ DB_OVERRIDE: undefined, POSTGRES: { connectionString: "postgresql://nobody:nothing@127.0.0.1:1/nope" } });
  const failed = await admin("GET", "/api/admin/setup/database", undefined, { env: down });
  assert.equal(failed.status, 200);
  assert.equal(failed.body.ok, false);
  assert.deepEqual(failed.body.checks.map((c: any) => c.state), ["failed", "failed", "failed", "done"]);
  assert.match(failed.body.checks[0].detail, /teiresias doctor/);
  assert.equal(failed.text.includes("nothing@"), false, "no connection string in an answer");

  const last = (await t.db.query<{ version: string }>(`SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1`)).rows[0];
  const row = (await t.db.query<Record<string, unknown>>(`SELECT * FROM schema_migrations WHERE version = $1`, [last.version])).rows[0];
  try {
    await t.db.exec(`DELETE FROM schema_migrations WHERE version = '${last.version}'`);
    const waiting = await admin("GET", "/api/admin/setup/database");
    assert.deepEqual([waiting.body.checks[2].state, waiting.body.ok], ["warn", true]);
    assert.match(waiting.body.checks[2].detail, /teiresias start/);
    await t.db.exec(`INSERT INTO schema_migrations (version, checksum) VALUES ('9999', 'x')`);
    const ahead = await admin("GET", "/api/admin/setup/database");
    assert.deepEqual([ahead.body.checks[2].state, ahead.body.ok], ["failed", false]);
  } finally {
    await t.db.exec(`DELETE FROM schema_migrations WHERE version = '9999'`);
    const columns = Object.keys(row);
    await t.db.query(`INSERT INTO schema_migrations (${columns.join(", ")}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(", ")})`, Object.values(row));
  }
});

test("a damaged house file is a failed check with what to do, not an error", async () => {
  await writeFile(path.join(dir, "minds.json"), "{ not json");
  const r = await admin("GET", "/api/admin/setup/database");
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.checks[3].state, r.body.ok], ["failed", false]);
  assert.match(r.body.checks[3].detail, /backup/);
});

// ─── step 4: Cloudflare ─────────────────────────────────────────────────────

/** Stands in for fetch: answers like Cloudflare, and notes what it was asked. */
function fakeCloudflare(answer: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const seen: Array<{ url: string; authorization: string | null; body: string }> = [];
  mock.method(globalThis, "fetch", async (input: unknown, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    seen.push({ url: String(input), authorization: headers.get("authorization"), body: String(init.body ?? "") });
    return answer(String(input), init);
  });
  return seen;
}
const cloudflareOk = () => new Response(JSON.stringify({ success: true, result: { shape: [1, 768], data: [[0.1]] } }), { status: 200 });
const cloudflareRefuses = (status: number) => new Response(JSON.stringify({ success: false, errors: [{ code: 10000, message: "denied" }] }), { status });

test("a Cloudflare account is saved into the settings file, and the token is answered back nowhere", async () => {
  const saved = await admin("PUT", "/api/admin/setup/cloudflare", { accountId: ACCOUNT, apiToken: TOKEN });
  assert.equal(saved.status, 200, saved.text);
  assert.deepEqual([saved.body.saved, saved.body.restartNeeded], [true, false]);
  assert.equal(
    await readFile(settings, "utf8"),
    `${SETTINGS}CF_ACCOUNT_ID=${ACCOUNT}\nCF_API_TOKEN=${TOKEN}\n`,
    "only the two lines were added; the rest of the file is as it was",
  );
  const seenWhere = [saved.text, (await admin("GET", "/api/admin/setup")).text, (await admin("GET", "/api/admin/audit")).text, (await admin("GET", "/api/admin/minds/SILAS")).text, logs.join("\n")];
  for (const text of seenWhere) {
    assert.equal(text.includes(TOKEN), false);
    assert.equal(text.includes(ACCOUNT), false);
  }
  const state = (await admin("GET", "/api/admin/setup")).body;
  assert.deepEqual([state.cloudflare.configured, state.cloudflare.canSave], [true, true]);
  const audit = (await admin("GET", "/api/admin/audit")).body.entries[0];
  assert.deepEqual([audit.action, audit.outcome], ["setup.cloudflare", "ok"]);
});

test("a saved account is in use at once, with no restart: the running server's models are called with it", async () => {
  const seen = fakeCloudflare(() => cloudflareOk());
  await assert.rejects(() => env.WORKERS_AI.run("@cf/google/embeddinggemma-300m", { text: ["x"] }), /not configured/, "before: no account, no call");
  assert.equal(seen.length, 0);
  assert.equal((await admin("PUT", "/api/admin/setup/cloudflare", { accountId: ACCOUNT, apiToken: TOKEN })).status, 200);
  await env.WORKERS_AI.run("@cf/google/embeddinggemma-300m", { text: ["x"] });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/ai/run/@cf/google/embeddinggemma-300m`);
  assert.equal(seen[0].authorization, `Bearer ${TOKEN}`);
});

test("what is typed for Cloudflare is checked, and nothing is written when it is wrong or the settings are not Teiresias's", async () => {
  for (const bad of [{}, { accountId: "short", apiToken: TOKEN }, { accountId: ACCOUNT, apiToken: "has spaces in it which is wrong 0123456789" }, { accountId: ACCOUNT, apiToken: "tiny" }, { accountId: 5, apiToken: TOKEN }]) {
    assert.equal((await admin("PUT", "/api/admin/setup/cloudflare", bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await admin("PUT", "/api/admin/setup/cloudflare", [1])).status, 400);
  assert.equal(await readFile(settings, "utf8"), SETTINGS);
  const bare = build({ LOCAL_MIND_SETTINGS_FILE: undefined });
  const r = await admin("PUT", "/api/admin/setup/cloudflare", { accountId: ACCOUNT, apiToken: TOKEN }, { env: bare });
  assert.deepEqual([r.status, r.body.error], [409, say.CF_NOT_KEPT_HERE]);
  assert.equal((await admin("GET", "/api/admin/setup", undefined, { env: bare })).body.cloudflare.canSave, false);
});

test("the Cloudflare test makes one embedding call with what was typed, and says how it went in plain words", async () => {
  const seen = fakeCloudflare(() => cloudflareOk());
  const ok = await admin("POST", "/api/admin/setup/cloudflare/test", { accountId: ACCOUNT, apiToken: TOKEN });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.body.ok, true);
  assert.ok(Number.isInteger(ok.body.ms));
  assert.match(ok.body.message, /^It works\./);
  assert.equal(seen.length, 1, "one call, not more");
  assert.equal(seen[0].url, `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/ai/run/@cf/google/embeddinggemma-2`);
  assert.equal(seen[0].authorization, `Bearer ${TOKEN}`);
  assert.equal(JSON.parse(seen[0].body).input.length, 1, "a single short sentence");
  assert.equal(await readFile(settings, "utf8"), SETTINGS, "testing saves nothing");

  const results: Array<[Response | Error, string]> = [
    [cloudflareRefuses(403), say.CF_RESULTS.token], [cloudflareRefuses(401), say.CF_RESULTS.token], [cloudflareRefuses(404), say.CF_RESULTS.account],
    [cloudflareRefuses(500), say.CF_RESULTS.other], [new TypeError("fetch failed"), say.CF_RESULTS.unreachable],
  ];
  for (const [answer, words] of results) {
    mock.restoreAll();
    fakeCloudflare(() => { if (answer instanceof Error) throw answer; return answer.clone(); });
    const r = await admin("POST", "/api/admin/setup/cloudflare/test", { accountId: ACCOUNT, apiToken: TOKEN });
    assert.deepEqual([r.status, r.body.ok, r.body.message], [200, false, words]);
    assert.equal(r.text.includes(TOKEN), false);
  }
  assert.equal(logs.join("\n").includes(TOKEN), false, "the token is in no log line");
  assert.equal(logs.join("\n").includes(ACCOUNT), false);
});

test("the Cloudflare test with nothing typed tests what was saved, and says so when nothing was", async () => {
  const none = await admin("POST", "/api/admin/setup/cloudflare/test", {});
  assert.deepEqual([none.status, none.body.error], [400, say.CF_NOTHING_TO_TEST]);
  await admin("PUT", "/api/admin/setup/cloudflare", { accountId: ACCOUNT, apiToken: TOKEN });
  const seen = fakeCloudflare(() => cloudflareOk());
  const saved = await admin("POST", "/api/admin/setup/cloudflare/test", {});
  assert.equal(saved.body.ok, true);
  assert.equal(seen[0].authorization, `Bearer ${TOKEN}`);
  assert.equal((await admin("POST", "/api/admin/setup/cloudflare/test", { accountId: ACCOUNT })).status, 400, "half an account is not tested");
});

// ─── step 7: the first mind's connector, as the guide makes it ──────────────

test("every app the guide offers gets a connection with the house's own address and the secret in the shape that app takes", async () => {
  await claimHouse();
  const seen: Record<string, { url: string; snippet: string; carries: string }> = {};
  for (const app of ["claude-desktop", "claude-code", "claude-ai", "chatgpt", "other"]) {
    const r = await admin("POST", "/api/admin/minds/SILAS/connectors", { app }, { host: "mind.example.ts.net" });
    assert.equal(r.status, 201, r.text);
    seen[app] = r.body.connection;
    const secret: string = r.body.secret;
    assert.ok(r.body.connection.snippet.includes(secret), app);
    assert.ok(r.body.connection.snippet.includes("mind.example.ts.net"), `${app} uses the name the request came to`);
    // Whatever the snippet says to use, it works.
    const url: string = r.body.connection.url;
    const path = new URL(url).pathname;
    const reached = path === "/mcp"
      ? await call("GET", "/api/compass", { bearer: secret })
      : await call("POST", path, { body: { jsonrpc: "2.0", id: 1, method: "ping" } });
    assert.notEqual(reached.status, 401, `${app}'s connection is refused`);
  }
  assert.equal(seen["claude-code"].carries, "header");
  assert.match(seen["claude-code"].snippet, /^claude mcp add --transport http mind http:\/\/mind\.example\.ts\.net\/mcp --header "Authorization: Bearer /);
  assert.equal(seen["claude-desktop"].carries, "address");
  assert.match(seen["claude-desktop"].url, /^http:\/\/mind\.example\.ts\.net\/mcp\/[A-Za-z0-9_-]{43}$/);
});
