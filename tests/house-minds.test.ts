// The house's controls over its minds (slice S3): make a mind, give it connectors, set its switches, pause it,
// delete it, and keep one audit line for every change. Everything here runs through the real router and tenant
// choice (fetchWith) with stand-in handlers that say which mind they were reached as. What Postgres is asked to
// do (make a role, a database, drop them) goes to a fake (tests/helpers/fake-provisioner.ts), since PGlite cannot
// make databases; the switches and the landing notice run on a real (PGlite) database.
import assert from "node:assert/strict";
import { readMigrationFiles } from "../src/db/migrate";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rename as fsRename, rm, stat, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, afterEach, before, beforeEach, describe } from "node:test";

import { appHandlers, daemonRoster, fetchWith } from "../src/index";
import { CLIENT_ADDRESS_HEADER, House, sessionKeyOf } from "../src/house/house";
import { JobStore } from "../src/minds/jobs";
import { SESSION_COOKIE } from "../src/house/session";
import { createLocalMindServer } from "../src/local/server";
import { Minds, type MindsOptions } from "../src/minds/minds";
import { deriveSlug, checkNewMind } from "../src/minds/names";
import { PostgresProvisioner, ident, literal, safeName, scramVerifier } from "../src/minds/pg-admin";
import { migrateRegistryMinds } from "../src/minds/startup";
import { MindRegistry, RegistryError } from "../src/minds/registry";
import { handleMindOrient } from "../src/tools/ritual/orient";
import { closeAllPools } from "../src/pool";
import { listTenants } from "../src/tenant";
import type { Env } from "../src/types";
import * as say from "../src/voice/minds";
import { NEEDS_CSRF_HEADER } from "../src/voice/house";
import { FakeProvisioner } from "./helpers/fake-provisioner";
import { parseEnvText } from "../src/install/envfile";
import { tapConnections } from "./helpers/spy-db";
import { dbOf } from "../src/db";
import { startTestDb, type TestDb } from "./helpers/test-db";
import { addDays, HOUSE_TZ, localDay } from "../src/shared/time";

const FAST = { N: 1024, r: 8, p: 1, keylen: 64 };
const PASSWORD = "correct horse battery staple";
const BASE_KEY = "base-key-for-the-minds-tests";
const LARK_KEY = "lark-key-for-the-minds-tests";
const ADMIN_KEY = "admin-key-for-the-minds-tests";
const CSRF = { "X-Teiresias": "1" };

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const asMind = async (_request: Request, env: Env): Promise<Response> => json({ reached: (env.MIND_TENANT_SLUG ?? "CORIN").toUpperCase() });
const handlers = { ...appHandlers, handleApiCompass: asMind, handleApiCue: asMind, handleMCPRequest: asMind, processSubconscious: async () => ({ ran: true }) } as typeof appHandlers;

let t: TestDb;
let dir: string;
let clock: { ms: number };
let house: House;
let fake: FakeProvisioner;
let minds: Minds;
let env: Env;
let released: string[];
let logs: string[];
const realConsole = { log: console.log, error: console.error, warn: console.warn, info: console.info };

before(async () => {
  t = await startTestDb();
});
after(async () => {
  await closeAllPools();
  await t.stop();
});

function makeMinds(extra: Partial<MindsOptions> = {}): Minds {
  const [host, port] = t.server.getServerConn().split(":");
  return new Minds({
    dir,
    host,
    port: Number(port),
    provisioner: fake,
    baseSlug: "CORIN",
    now: () => clock.ms,
    release: async (url) => void released.push(url),
    migrationTotal: () => fake.migrateTotal,
    bucket: () => ({}) as R2Bucket,
    ...extra,
  });
}

function makeEnv(extra: Record<string, unknown> = {}): Env {
  return {
    ...t.env,
    MIND_API_KEY: BASE_KEY,
    ADMIN_KEY,
    TENANT_SLUGS: "LARK",
    POSTGRES_LARK: { connectionString: "postgresql://nobody@127.0.0.1:1/lark" },
    IMAGES_LARK: {},
    LARK_MIND_API_KEY: LARK_KEY,
    HOUSE: house,
    MINDS: minds,
    ...extra,
  } as unknown as Env;
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "minds-"));
  clock = { ms: Date.parse("2026-10-26T12:00:00Z") };
  house = new House({ dir, scrypt: FAST, now: () => clock.ms });
  house.setupCode.issue();
  fake = new FakeProvisioner();
  released = [];
  minds = makeMinds();
  env = makeEnv();
  logs = [];
  for (const name of ["log", "error", "warn", "info"] as const) {
    console[name] = (...args: unknown[]) => void logs.push(args.map(String).join(" "));
  }
  await t.db.exec(`
    TRUNCATE house_notices RESTART IDENTITY;
    DELETE FROM mind_settings WHERE key NOT IN ('derived_must_cite', 'event_gather', 'mood_cloud');
    UPDATE mind_settings SET value = 'false'::jsonb WHERE key IN ('event_gather', 'mood_cloud');
  `);
});

afterEach(async () => {
  await minds.jobs.idle();
  Object.assign(console, realConsole);
  await rm(dir, { recursive: true, force: true });
});

interface Call {
  body?: unknown;
  bearer?: string;
  basic?: string;
  cookie?: string;
  csrf?: boolean;
  env?: Env;
  host?: string;
  headers?: Record<string, string>;
}

async function call(method: string, route: string, options: Call = {}) {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  if (options.bearer) headers.Authorization = `Bearer ${options.bearer}`;
  if (options.basic) headers.Authorization = `Basic ${Buffer.from(`teiresias:${options.basic}`).toString("base64")}`;
  if (options.cookie) headers.Cookie = `${SESSION_COOKIE}=${options.cookie}`;
  if (options.csrf) headers["X-Teiresias"] = "1";
  headers[CLIENT_ADDRESS_HEADER] = "10.0.0.1";
  const request = new Request(`http://${options.host ?? "localhost"}${route}`, {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const response = await fetchWith(request, options.env ?? env, handlers);
  const text = await response.text();
  let body: any = null;
  try {
    body = JSON.parse(text);
  } catch {
    /* not json */
  }
  const setCookie = response.headers.get("set-cookie");
  const token = setCookie?.match(new RegExp(`${SESSION_COOKIE}=([^;]*)`))?.[1] || undefined;
  return { status: response.status, body, text, token, headers: response.headers };
}

/** A call with the admin key. */
const admin = (method: string, route: string, body?: unknown) => call(method, route, { bearer: ADMIN_KEY, body });

const NEW_MIND = { name: "Jem", pronouns: "they/them", timezone: "Europe/London", hue: "teal", with: "Wren" };

/** Make a mind through the API and wait for the job. */
async function makeMind(extra: Record<string, unknown> = {}) {
  const made = await admin("POST", "/api/admin/minds", { ...NEW_MIND, ...extra });
  assert.equal(made.status, 202, made.text);
  await minds.jobs.idle();
  const job = (await admin("GET", `/api/admin/minds/jobs/${made.body.job.id}`)).body.job;
  return { made, job, slug: made.body.slug as string };
}

async function addConnector(slug: string, app = "claude-code", label?: string) {
  const r = await admin("POST", `/api/admin/minds/${slug}/connectors`, { app, ...(label ? { label } : {}) });
  assert.equal(r.status, 201, r.text);
  return { id: r.body.connector.id as string, secret: r.body.secret as string, body: r.body };
}

const storedFile = async () => JSON.parse(await readFile(path.join(dir, "minds.json"), "utf8"));
const auditLines = async () =>
  (await readFile(path.join(dir, "audit.log"), "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l));

// ─── names ──────────────────────────────────────────────────────────────────

test("a mind's short name comes from its name: letters and digits, accents off, upper case", () => {
  assert.equal(deriveSlug("Jem"), "JEM");
  assert.equal(deriveSlug("Zoë Lin-2"), "ZOELIN2");
  assert.equal(deriveSlug("日本語"), "");
  const ok = checkNewMind(NEW_MIND, "CORIN");
  assert.ok(ok.ok && ok.value.slug === "JEM" && ok.value.with === "Wren");
});

test("the fields of a new mind are checked, and what is kept back stays kept back", () => {
  const bad = (patch: Record<string, unknown>) => {
    const r = checkNewMind({ ...NEW_MIND, ...patch }, "CORIN");
    assert.ok(!r.ok, JSON.stringify(patch));
    return (r as { error: string }).error;
  };
  assert.equal(bad({ name: "" }), say.NAME_REQUIRED);
  assert.equal(bad({ name: "x".repeat(61) }), say.NAME_REQUIRED);
  assert.equal(bad({ name: "Two\nlines" }), say.NAME_REQUIRED);
  assert.equal(bad({ pronouns: "" }), say.PRONOUNS_REQUIRED);
  assert.equal(bad({ timezone: "Mars/Olympus" }), say.TIMEZONE_INVALID);
  assert.equal(bad({ timezone: undefined }), say.TIMEZONE_INVALID);
  assert.match(bad({ hue: "puce" }), /must be one of: rose, amber/);
  assert.equal(bad({ with: "x".repeat(201) }), say.WITH_INVALID);
  assert.equal(bad({ name: "?!" }), say.SLUG_NOT_DERIVABLE);
  assert.equal(bad({ name: "A" }), say.SLUG_NOT_DERIVABLE);
  assert.equal(bad({ name: "A".repeat(25) }), say.SLUG_NOT_DERIVABLE);
  assert.equal(bad({ name: "7 Seas" }), say.SLUG_NOT_DERIVABLE, "a letter first");
  for (const reserved of ["Corin", "Admin", "Jobs", "House", "Mcp"]) assert.equal(bad({ name: reserved }), say.SLUG_RESERVED(reserved.toUpperCase()));
  // The body may choose the short name itself; the same rules hold.
  const chosen = checkNewMind({ ...NEW_MIND, name: "日本語", slug: "nihon" }, "CORIN");
  assert.ok(chosen.ok && chosen.value.slug === "NIHON");
  assert.equal(bad({ slug: "a_b" }), say.SLUG_INVALID);
  assert.equal(bad({ slug: "ADMIN" }), say.SLUG_RESERVED("ADMIN"));
  // "with" is optional.
  const bare = checkNewMind({ ...NEW_MIND, with: undefined }, "CORIN");
  assert.ok(bare.ok && bare.value.with === null);
});

// ─── making a mind ──────────────────────────────────────────────────────────

test("making a mind is a job with steps; it ends with the mind in the registry and nothing secret in any answer", async () => {
  const { made, job, slug } = await makeMind();
  assert.equal(slug, "JEM");
  assert.equal(made.headers.get("location"), `/api/admin/minds/jobs/${made.body.job.id}`);
  assert.equal(job.status, "done");
  assert.deepEqual(job.steps.map((s: any) => [s.key, s.status]), [
    ["role", "done"], ["database", "done"], ["pgvector", "done"], ["door", "done"], ["migrations", "done"], ["settings", "done"], ["register", "done"],
  ]);
  assert.equal(job.steps.find((s: any) => s.key === "migrations").detail, "1 of 1");
  for (const step of job.steps) {
    assert.ok(step.startedAt && step.finishedAt && step.durationMs >= 0 && step.label, step.key);
  }
  assert.deepEqual(fake.calls, ["createRole", "createDatabase", "addVector", "closeDoor", "migrate", "seedSettings"]);
  assert.deepEqual([...fake.roles], ["mind_jem_app"]);
  assert.deepEqual([...fake.databases], ["mind_jem"]);

  const stored = (await storedFile()).minds[0];
  assert.equal(stored.slug, "JEM");
  assert.equal(stored.status, "active");
  assert.equal(stored.hue, "teal");
  assert.equal(stored.database.password, fake.lastPassword, "the file keeps the login the server needs");
  assert.ok(fake.lastPassword.length >= 40);

  // No answer anywhere carries the database password or the signing key.
  const answers = [made.text, (await admin("GET", "/api/admin/minds")).text, (await admin("GET", "/api/admin/minds/jem")).text, (await admin("GET", "/api/admin/audit")).text];
  for (const text of answers) {
    assert.ok(!text.includes(fake.lastPassword), "no password in an answer");
    assert.ok(!text.includes(stored.signingKey), "no signing key in an answer");
    assert.ok(!text.includes("mind_jem_app"), "no login name in an answer");
  }
  assert.ok(!logs.join("\n").includes(fake.lastPassword), "no password in the server log");
  const lines = await auditLines();
  assert.deepEqual(lines.map((l) => [l.action, l.outcome]), [["mind.create", "started"], ["mind.create", "ok"]]);
  assert.ok(!(await readFile(path.join(dir, "audit.log"), "utf8")).includes(fake.lastPassword));
  assert.deepEqual((await readdir(dir)).filter((f) => f.endsWith(".tmp")), [], "no temp file is left behind");
  if (process.platform !== "win32") assert.equal((await stat(path.join(dir, "minds.json"))).mode & 0o777, 0o600);
});

test("a mind just made is served at once, with no restart: it lists, it has its own env, and the daemon would tick it", async () => {
  await makeMind();
  const list = await admin("GET", "/api/admin/minds");
  assert.deepEqual(list.body.minds.map((m: any) => [m.slug, m.source, m.status]), [["CORIN", "env", "active"], ["LARK", "env", "active"], ["JEM", "registry", "active"]]);
  const jem = list.body.minds.find((m: any) => m.slug === "JEM");
  assert.deepEqual([jem.name, jem.pronouns, jem.hue, jem.connectors.count, jem.connectors.lastUsedAt], ["Jem", "they/them", "teal", 0, null]);
  assert.ok(jem.created);
  assert.deepEqual(daemonRoster(env).map((m) => m.slug), ["corin", "lark", "jem"]);
  const entry = listTenants(env).find((x) => x.slug === "JEM")!;
  assert.equal(entry.env.MIND_NAME, "Jem");
  assert.equal(entry.env.MIND_TIMEZONE, "Europe/London");
  assert.match(entry.env.POSTGRES.connectionString, /\/mind_jem$/);
});

test("a step that fails rolls back what the attempt made, and says plainly which step", async () => {
  fake.failAt = "migrate";
  fake.failureText = "relation exploded";
  const { job } = await makeMind();
  assert.equal(job.status, "failed");
  assert.deepEqual(job.steps.map((s: any) => [s.key, s.status]), [
    ["role", "done"], ["database", "done"], ["pgvector", "done"], ["door", "done"], ["migrations", "failed"], ["settings", "skipped"], ["register", "skipped"],
    ["rollbackDatabase", "done"], ["rollbackRole", "done"],
  ]);
  assert.ok(job.steps.filter((s: any) => s.rollback).length === 2);
  assert.match(job.error, /^Applying migrations failed: relation exploded\. Everything this attempt had made was taken away again\.$/);
  assert.equal(fake.roles.size, 0);
  assert.equal(fake.databases.size, 0);
  assert.equal(minds.list().length, 0, "nothing in the registry");
  assert.deepEqual(released.length, 1, "its pooled connections were let go before the drop");
  assert.deepEqual((await auditLines()).map((l) => [l.outcome, l.reason]), [["started", undefined], ["failed", "migrations"]]);
  // The slug is free again.
  fake.failAt = null;
  const again = await makeMind();
  assert.equal(again.job.status, "done");
});

test("a failure is scrubbed of the new login's password, in the job and in the log", async () => {
  class Leaky extends FakeProvisioner {
    async addVector(): Promise<void> {
      throw new Error(`could not connect with password ${this.lastPassword}`);
    }
  }
  const leaky = new Leaky();
  minds = makeMinds({ provisioner: leaky });
  env = makeEnv();
  const r = await admin("POST", "/api/admin/minds", NEW_MIND);
  await minds.jobs.idle();
  const text = JSON.stringify((await admin("GET", `/api/admin/minds/jobs/${r.body.job.id}`)).body);
  assert.ok(leaky.lastPassword.length > 20);
  assert.ok(!text.includes(leaky.lastPassword), "not in the job");
  assert.ok(text.includes("<secret>"), text);
  assert.ok(!logs.join("\n").includes(leaky.lastPassword), "not in the server log");
  assert.ok(!(await readFile(path.join(dir, "audit.log"), "utf8")).includes(leaky.lastPassword));
});

test("a role or database that was already there is never dropped by a rollback", async () => {
  fake.roles.add("mind_jem_app");
  const { job } = await makeMind();
  assert.equal(job.status, "failed");
  assert.match(job.error, /^Creating the role failed: role "mind_jem_app" already exists/);
  assert.ok(fake.roles.has("mind_jem_app"), "someone else's role is left alone");
  assert.ok(!job.steps.some((s: any) => s.rollback), "there was nothing of ours to take back");
  fake.roles.clear();
  fake.databases.add("mind_jem");
  const second = await makeMind();
  assert.equal(second.job.status, "failed");
  assert.ok(fake.databases.has("mind_jem"), "a database that was there is left alone");
  assert.ok(!fake.roles.has("mind_jem_app"), "the role this attempt made is taken away");
});

test("when taking it back also fails, the job says what is left and where", async () => {
  fake.failAt = "migrate";
  fake.alsoFail.add("dropDatabase");
  const { job } = await makeMind();
  assert.equal(job.status, "failed");
  assert.match(job.error, /Cleaning up did not finish/);
  assert.match(job.error, /drop the database mind_jem and the role mind_jem_app by hand/);
  assert.equal(job.steps.find((s: any) => s.key === "rollbackDatabase").status, "failed");
  assert.equal(minds.list().length, 0);
});

test("making a mind is refused plainly: no Postgres login, a short name in the settings, a duplicate, one in progress, bad fields", async () => {
  const none = new Minds({ dir, host: "127.0.0.1", port: 1, provisioner: null, baseSlug: "CORIN", now: () => clock.ms });
  env = makeEnv({ MINDS: none });
  let r = await admin("POST", "/api/admin/minds", NEW_MIND);
  assert.deepEqual([r.status, r.body.error], [503, say.NEEDS_POSTGRES_ADMIN]);
  minds = makeMinds();
  env = makeEnv();

  r = await admin("POST", "/api/admin/minds", { ...NEW_MIND, name: "Lark" });
  assert.deepEqual([r.status, r.body.error], [409, say.SLUG_TAKEN_BY_SETTINGS("LARK")]);
  r = await admin("POST", "/api/admin/minds", { ...NEW_MIND, name: "Corin" });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, say.SLUG_RESERVED("CORIN"));
  r = await admin("POST", "/api/admin/minds", { ...NEW_MIND, hue: "puce" });
  assert.equal(r.status, 400);
  r = await call("POST", "/api/admin/minds", { bearer: ADMIN_KEY });
  assert.deepEqual([r.status, r.body.error], [400, say.NAME_REQUIRED], "no body at all");

  let release!: () => void;
  fake.gate = new Promise<void>((resolve) => (release = resolve));
  const first = await admin("POST", "/api/admin/minds", NEW_MIND);
  assert.equal(first.status, 202);
  const running = (await admin("GET", `/api/admin/minds/jobs/${first.body.job.id}`)).body.job;
  assert.equal(running.status, "running");
  assert.equal(running.steps[0].status, "running", "the dashboard can see where it is");
  r = await admin("POST", "/api/admin/minds", NEW_MIND);
  assert.deepEqual([r.status, r.body.error], [409, say.SLUG_BEING_MADE("JEM")]);
  release();
  await minds.jobs.idle();
  r = await admin("POST", "/api/admin/minds", NEW_MIND);
  assert.deepEqual([r.status, r.body.error], [409, say.SLUG_TAKEN("JEM")]);
  const refusals = (await auditLines()).filter((l) => l.outcome === "refused").map((l) => l.reason);
  assert.deepEqual(refusals, ["no-postgres-admin", "slug-in-settings", "bad-fields", "bad-fields", "bad-fields", "slug-being-made", "slug-taken"]);
});

test("an unknown job is a plain 404", async () => {
  const r = await admin("GET", "/api/admin/minds/jobs/j_nothing");
  assert.deepEqual([r.status, r.body.error], [404, say.NO_SUCH_JOB]);
});

// ─── connectors ─────────────────────────────────────────────────────────────

test("a connector's secret is shown once, with the connection for its app, and only its hint after", async () => {
  await makeMind();
  const apps = ["claude-code", "claude-desktop", "claude-ai", "chatgpt", "codex", "cursor", "other"];
  const seen: string[] = [];
  for (const app of apps) {
    const r = await admin("POST", "/api/admin/minds/jem/connectors", { app, label: `my ${app}` });
    assert.equal(r.status, 201, r.text);
    const { secret, connector, connection } = r.body;
    seen.push(secret);
    assert.equal(secret.length, 43, "32 bytes, base64url");
    assert.match(secret, /^[A-Za-z0-9_-]+$/);
    assert.deepEqual([connector.app, connector.label, connector.hint, connector.lastUsedAt, connector.revokedAt], [app, `my ${app}`, secret.slice(-4), null, null]);
    assert.ok(!("hash" in connector) && !("secret" in connector));
    assert.ok(connection.snippet.includes(secret), `${app}: the ready connection holds the secret`);
    assert.ok(connection.url.startsWith("http://localhost/mcp"), connection.url);
    assert.ok(connection.where);
    assert.equal(connection.carries, app === "claude-code" || app === "codex" || app === "cursor" || app === "other" ? "header" : "address");
  }
  assert.equal(new Set(seen).size, apps.length);
  // After that, only the hint.
  const detail = await admin("GET", "/api/admin/minds/JEM");
  assert.equal(detail.body.mind.connectors.length, apps.length);
  for (const secret of seen) {
    assert.ok(!detail.text.includes(secret));
    assert.ok(!(await readFile(path.join(dir, "minds.json"), "utf8")).includes(secret), "the file keeps no secret");
    assert.ok(!(await readFile(path.join(dir, "audit.log"), "utf8")).includes(secret), "the log keeps no secret");
  }
  const file = await storedFile();
  assert.equal(file.minds[0].connectors[0].hash, createHash("sha256").update(seen[0]).digest("hex"));
  assert.deepEqual(detail.body.mind.connectors.map((c: any) => Object.keys(c).sort()), apps.map(() => ["app", "createdAt", "hint", "id", "label", "lastUsedAt", "revokedAt"]));
  assert.equal((await admin("GET", "/api/admin/minds")).body.minds[2].connectors.count, apps.length);
});

test("a connector reaches its own mind in every channel, and never another", async () => {
  await makeMind();
  await makeMind({ name: "Wren" });
  const jem = await addConnector("JEM");
  const wren = await addConnector("WREN", "codex");
  const reached = async (r: Promise<{ body: any; status: number }>) => (await r).body?.reached;

  assert.equal(await reached(call("GET", "/api/compass", { bearer: jem.secret })), "JEM");
  assert.equal(await reached(call("GET", "/api/compass", { basic: jem.secret })), "JEM");
  assert.equal(await reached(call("POST", `/mcp/${jem.secret}`, { body: {} })), "JEM");
  assert.equal(await reached(call("POST", "/mcp", { bearer: jem.secret, body: {} })), "JEM");
  assert.equal(await reached(call("GET", "/api/compass", { bearer: wren.secret })), "WREN");
  assert.equal(await reached(call("POST", `/mcp/${wren.secret}`, { body: {} })), "WREN");
  // The other mind's secret does not open this one's, and a secret that is nobody's opens nothing.
  assert.equal((await call("GET", "/api/compass", { bearer: "x".repeat(43) })).status, 401);
  assert.notEqual(await reached(call("POST", `/mcp/${"x".repeat(43)}`, { body: {} })), "JEM");
  // The minds named in the settings run as they did.
  assert.equal(await reached(call("GET", "/api/compass", { bearer: LARK_KEY })), "LARK");
  assert.equal(await reached(call("GET", "/api/compass", { bearer: BASE_KEY })), "CORIN");
  // A connector is not a key to the house.
  assert.equal((await call("GET", "/api/admin/minds", { bearer: jem.secret })).status, 401);
  assert.equal((await call("GET", "/api/admin/pride/tenants", { bearer: jem.secret })).status, 401);
});

test("rotating a connector stops the old secret at once and shows the new one once", async () => {
  await makeMind();
  const c = await addConnector("JEM");
  assert.equal((await call("GET", "/api/compass", { bearer: c.secret })).status, 200);
  const rotated = await admin("POST", `/api/admin/minds/JEM/connectors/${c.id}/rotate`);
  assert.equal(rotated.status, 200, rotated.text);
  assert.notEqual(rotated.body.secret, c.secret);
  assert.equal(rotated.body.connector.id, c.id);
  assert.equal(rotated.body.connector.hint, rotated.body.secret.slice(-4));
  assert.equal(rotated.body.connector.lastUsedAt, null);
  assert.ok(rotated.body.connection.snippet.includes(rotated.body.secret));
  assert.equal((await call("GET", "/api/compass", { bearer: c.secret })).status, 401, "the old secret is dead");
  assert.equal((await call("POST", `/mcp/${c.secret}`, { body: {} })).body?.reached, undefined);
  assert.equal((await call("GET", "/api/compass", { bearer: rotated.body.secret })).body.reached, "JEM");
  assert.ok(!(await admin("GET", "/api/admin/minds/JEM")).text.includes(rotated.body.secret));
  assert.equal((await admin("POST", "/api/admin/minds/JEM/connectors/c_nothing/rotate")).status, 404);
});

test("revoking a connector stops it at once; the others go on; a revoked one cannot be rotated", async () => {
  await makeMind();
  const a = await addConnector("JEM", "claude-code");
  const b = await addConnector("JEM", "cursor");
  const revoked = await admin("DELETE", `/api/admin/minds/JEM/connectors/${a.id}`);
  assert.equal(revoked.status, 200);
  assert.ok(revoked.body.connector.revokedAt);
  assert.equal((await call("GET", "/api/compass", { bearer: a.secret })).status, 401);
  assert.equal((await call("GET", "/api/compass", { bearer: b.secret })).status, 200);
  assert.equal((await admin("GET", "/api/admin/minds")).body.minds[2].connectors.count, 1);
  assert.equal((await admin("DELETE", `/api/admin/minds/JEM/connectors/${a.id}`)).status, 200, "revoking twice is the same answer");
  const again = await admin("POST", `/api/admin/minds/JEM/connectors/${a.id}/rotate`);
  assert.deepEqual([again.status, again.body.error], [409, say.CONNECTOR_REVOKED]);
  assert.equal((await storedFile()).minds[0].connectors[0].hash, "", "a revoked connector keeps no hash");
  assert.equal((await admin("DELETE", "/api/admin/minds/JEM/connectors/c_nothing")).status, 404);
});

test("a connector's last-used time moves when it is used, at most once a minute", async () => {
  await makeMind();
  const c = await addConnector("JEM");
  const lastUsed = async () => (await storedFile()).minds[0].connectors[0].lastUsedAt;
  assert.equal(await lastUsed(), null);
  assert.equal((await call("GET", "/api/compass", { bearer: c.secret })).status, 200);
  const first = await lastUsed();
  assert.equal(first, new Date(clock.ms).toISOString());
  clock.ms += 30_000;
  await call("GET", "/api/compass", { bearer: c.secret });
  assert.equal(await lastUsed(), first, "within a minute: not written again");
  clock.ms += 31_000;
  await call("GET", "/api/compass", { bearer: c.secret });
  assert.equal(await lastUsed(), new Date(clock.ms).toISOString());
  assert.equal((await admin("GET", "/api/admin/minds")).body.minds[2].connectors.lastUsedAt, await lastUsed());
  // A failed write of the time never fails the request.
  clock.ms += 120_000;
  const realMutate = minds.registry.mutate.bind(minds.registry);
  minds.registry.mutate = () => {
    throw new Error("disk full");
  };
  assert.equal((await call("GET", "/api/compass", { bearer: c.secret })).status, 200);
  minds.registry.mutate = realMutate;
  assert.notEqual(await lastUsed(), new Date(clock.ms).toISOString(), "the time was not written, and nobody was told");
});

test("connectors belong to minds added here and to the first mind: a mind the settings name beside it keeps its keys there", async () => {
  await makeMind();
  for (const [method, route] of [["POST", "/api/admin/minds/LARK/connectors"], ["POST", "/api/admin/minds/LARK/connectors/c_x/rotate"], ["DELETE", "/api/admin/minds/LARK/connectors/c_x"]]) {
    const r = await admin(method, route, { app: "cursor" });
    assert.deepEqual([r.status, r.body.error], [409, say.ENV_MIND_KEYS_ARE_IN_SETTINGS], route);
  }
  const bad = await admin("POST", "/api/admin/minds/JEM/connectors", { app: "fax" });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /^The app must be one of: claude-code, claude-desktop/);
  assert.equal((await admin("POST", "/api/admin/minds/JEM/connectors", { app: "cursor", label: "a\nb" })).status, 400);
  assert.equal((await admin("POST", "/api/admin/minds/NOBODY/connectors", { app: "cursor" })).status, 404);
  // The first mind has connectors too, but none of this id.
  assert.deepEqual((await admin("POST", "/api/admin/minds/CORIN/connectors/c_x/rotate")).body.error, say.NO_SUCH_CONNECTOR);
  // Their own keys go on working.
  assert.equal((await call("GET", "/api/compass", { bearer: LARK_KEY })).body.reached, "LARK");
});

// ─── pause ──────────────────────────────────────────────────────────────────

test("a paused mind's connectors are refused with a plain 403, its tick is skipped, its data is untouched; resuming brings it back", async () => {
  await makeMind();
  const c = await addConnector("JEM");
  assert.equal((await call("GET", "/api/compass", { bearer: c.secret })).status, 200);

  const paused = await admin("POST", "/api/admin/minds/JEM/pause");
  assert.equal(paused.status, 200);
  assert.equal(paused.body.mind.status, "paused");
  for (const r of [
    await call("GET", "/api/compass", { bearer: c.secret }),
    await call("POST", `/mcp/${c.secret}`, { body: {} }),
    await call("POST", "/mcp", { bearer: c.secret, body: {} }),
    await call("POST", "/api/observations", { basic: c.secret, body: {} }),
  ]) {
    assert.equal(r.status, 403);
    assert.ok(r.text.includes(say.MIND_PAUSED_REFUSAL), r.text);
  }
  assert.equal((await call("POST", `/mcp/${c.secret}`, { body: {} })).body.error.message, say.MIND_PAUSED_REFUSAL, "an MCP client is answered in JSON-RPC");
  assert.deepEqual(daemonRoster(env).map((m) => m.slug), ["corin", "lark"], "its tick is skipped");
  assert.equal(listTenants(env).find((x) => x.slug === "JEM")!.paused, true);
  assert.equal(minds.find("JEM")!.connectors.length, 1, "its connectors are kept");
  assert.ok(fake.databases.has("mind_jem") && !fake.calls.includes("dropDatabase"), "its data is untouched");
  // Someone with no secret learns nothing from the pause.
  assert.equal((await call("GET", "/api/compass", { bearer: "y".repeat(43) })).body?.error, "Unauthorized");

  const resumed = await admin("POST", "/api/admin/minds/JEM/resume");
  assert.equal(resumed.body.mind.status, "active");
  assert.equal((await call("GET", "/api/compass", { bearer: c.secret })).body.reached, "JEM");
  assert.deepEqual(daemonRoster(env).map((m) => m.slug), ["corin", "lark", "jem"]);
});

test("a mind named in the settings can be paused from here too; the base mind cannot", async () => {
  assert.equal((await call("GET", "/api/compass", { bearer: LARK_KEY })).status, 200);
  const paused = await admin("POST", "/api/admin/minds/LARK/pause");
  assert.equal(paused.status, 200);
  assert.equal(paused.body.mind.status, "paused");
  assert.equal(paused.body.mind.source, "env");
  const refused = await call("GET", "/api/compass", { bearer: LARK_KEY });
  assert.equal(refused.status, 403);
  assert.equal(refused.body.error, say.MIND_PAUSED_REFUSAL);
  assert.deepEqual(daemonRoster(env).map((m) => m.slug), ["corin"]);
  assert.equal((await storedFile()).pausedEnv.LARK, new Date(clock.ms).toISOString());
  // The base mind is what the server answers as when nobody is named.
  const base = await admin("POST", "/api/admin/minds/CORIN/pause");
  assert.deepEqual([base.status, base.body.error], [409, say.BASE_MIND_CANNOT_BE_PAUSED]);
  assert.equal((await call("GET", "/api/compass", { bearer: BASE_KEY })).body.reached, "CORIN");
  await admin("POST", "/api/admin/minds/LARK/resume");
  assert.equal((await call("GET", "/api/compass", { bearer: LARK_KEY })).body.reached, "LARK");
  assert.deepEqual((await storedFile()).pausedEnv, {});
});

// ─── the door for a mind added here ─────────────────────────────────────────

test("a mind added here can sign in at the mind door with a connector; revoking or pausing ends that session", async () => {
  await makeMind();
  const c = await addConnector("JEM");
  const door = (key: string) => call("POST", "/api/session/mind", { body: { mind: "jem", key }, csrf: true });
  assert.equal((await door("nope")).status, 401);
  const signedIn = await door(c.secret);
  assert.equal(signedIn.status, 200, signedIn.text);
  assert.deepEqual(signedIn.body, { kind: "mind", mind: "jem" });
  const cookie = signedIn.token!;
  assert.equal((await call("GET", "/api/compass", { cookie })).body.reached, "JEM", "a session reads its own mind");
  assert.equal((await call("GET", "/api/admin/minds", { cookie })).status, 401, "a mind's session never reaches the house's controls");
  assert.equal((await call("POST", "/api/admin/minds", { cookie, csrf: true, body: NEW_MIND })).status, 401);
  // Another mind's connector does not open this door for this mind.
  await makeMind({ name: "Wren" });
  const wren = await addConnector("WREN");
  assert.equal((await door(wren.secret)).status, 401);
  // Revoking ends the session.
  await admin("DELETE", `/api/admin/minds/JEM/connectors/${c.id}`);
  assert.equal((await call("GET", "/api/compass", { cookie })).status, 401);
  assert.equal((await door(c.secret)).status, 401);
  // Pausing ends a session, and the door says why only to someone who holds a key.
  const c2 = await addConnector("JEM");
  const cookie2 = (await door(c2.secret)).token!;
  assert.equal((await call("GET", "/api/compass", { cookie: cookie2 })).status, 200);
  await admin("POST", "/api/admin/minds/JEM/pause");
  assert.equal((await call("GET", "/api/compass", { cookie: cookie2 })).status, 401);
  const door403 = await door(c2.secret);
  assert.deepEqual([door403.status, door403.body.error], [403, say.MIND_PAUSED_REFUSAL]);
  assert.deepEqual([(await door("nope")).status], [401]);
});

// ─── switches, and the mind told ────────────────────────────────────────────

test("a mind's switches are read as they stand: the four outward flows off, dormancy on, the rest off", async () => {
  await makeMind();
  const detail = (await admin("GET", "/api/admin/minds/JEM")).body.mind;
  const byKey = Object.fromEntries(detail.switches.map((s: any) => [s.key, s]));
  for (const key of ["external_embedding", "external_reflection", "external_consolidation", "external_dreams"]) {
    assert.deepEqual([byKey[key].kind, byKey[key].on, byKey[key].default], ["consent", false, false], key);
  }
  assert.deepEqual([byKey.dormancy.kind, byKey.dormancy.on, byKey.dormancy.default], ["feature", true, true]);
  assert.deepEqual([byKey.pride_visible.kind, byKey.pride_visible.on, byKey.pride_visible.editable], ["visibility", true, false]);
  for (const s of detail.switches.filter((x: any) => x.key !== "pride_visible")) assert.equal(s.editable, true, s.key);
  assert.equal(byKey.lessons.on, false);
  assert.deepEqual([byKey.fade_question.kind, byKey.fade_question.on, byKey.fade_question.default, byKey.fade_question.editable], ["feature", false, false, true]);
  for (const s of detail.switches) assert.ok(s.label && s.description, s.key);
  assert.deepEqual([byKey.identity_diff.kind, byKey.identity_diff.on, byKey.identity_diff.default, byKey.identity_diff.label], ["feature", false, false, "Spine against the record"]);
  assert.deepEqual([byKey.cue.kind, byKey.cue.on, byKey.cue.default, byKey.cue.editable], ["feature", false, false, true], "the cue is a feature, off until the house turns it on");
  assert.equal(byKey.laya, undefined, "Laya is not a switch: it was unplugged");
  assert.ok(!detail.switches.some((s: any) => /laya/i.test(`${s.key} ${s.label} ${s.description}`)), "no switch names Laya");
  assert.deepEqual([byKey.link_names.kind, byKey.link_names.on, byKey.link_names.default, byKey.link_names.editable, byKey.link_names.label], ["feature", false, false, true, "Link by name"], "link_names (links round 2) is a feature, off until the house turns it on");
  assert.equal(detail.switches.length, 33, "25 with laya, which was unplugged (12 Nov 2026); lesson_triggers is the 24th; the regions audit added three, link_fade was unlisted, and tool_log_trim and proximity_evidence added (27 Nov 2026); search_seen and front_coverage (29 Nov 2026); cue_index (1 Dec 2026); tool_shape and tool_shape_only (18 Dec 2026)");
  assert.deepEqual([byKey.cue_index.kind, byKey.cue_index.on, byKey.cue_index.default, byKey.cue_index.editable, byKey.cue_index.label], ["feature", false, false, true, "Index"], "the cue's index is a feature, off until the house turns it on");
  assert.deepEqual([byKey.link_names.needs, byKey.lesson_proposals.needs, byKey.fade_question.needs, byKey.links.needs], [["links"], ["external_consolidation", "lessons"], ["lessons"], []], "the settings view says which switches need which; nothing is enforced");
});

test("a mind's detail carries no Laya tally", async () => {
  await makeMind();
  const detail = (await admin("GET", "/api/admin/minds/JEM")).body.mind;
  assert.equal("layaDays" in detail, false);
});

test("a mind's detail carries the cue's last 30 days of counts, and nothing else about the cue", async () => {
  await makeMind();
  const first = (await admin("GET", "/api/admin/minds/JEM")).body.mind;
  assert.deepEqual(first.cueDays, [], "no day yet: an empty list, not missing");
  // The cue counts by the mind's own day (Europe/London), not the database's UTC current_date: in the first hour of a
  // summer night they differ, and the 29th day back fell out of the 30 (#24).
  const day = (back: number): string => addDays(localDay(new Date(), HOUSE_TZ), -back);
  try {
    await t.db.query(
      `INSERT INTO cue_days (day, cued, silent_short, silent_nothing, silent_timeout, silent_error) VALUES ($1::date, 3, 5, 2, 1, 0), ($2::date, 1, 0, 0, 0, 0), ($3::date, 9, 9, 9, 9, 9)`,
      [day(0), day(29), day(31)],
    );
    const detail = (await admin("GET", "/api/admin/minds/JEM")).body.mind;
    assert.equal(detail.cueDays.length, 2, "the 32nd day back is not in the last 30");
    const [older, newer] = detail.cueDays;
    assert.deepEqual(older, { day: older.day, asked: 1, cued: 1, silent: { tooShort: 0, nothingPassed: 0, timeout: 0, error: 0 } });
    assert.deepEqual(newer, { day: newer.day, asked: 11, cued: 3, silent: { tooShort: 5, nothingPassed: 2, timeout: 1, error: 0 } });
    for (const d of detail.cueDays) assert.deepEqual(Object.keys(d).sort(), ["asked", "cued", "day", "silent"], "only counts and the day");
    assert.match(older.day, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(day(0) >= older.day);
  } finally {
    await t.db.exec(`DELETE FROM cue_days`);
  }
});

test("setting a switch writes the mind's own setting, tells the mind once at its next landing, and not again", async () => {
  await makeMind();
  const mindEnv = listTenants(env).find((x) => x.slug === "JEM")!.env;
  const set = await admin("PUT", "/api/admin/minds/JEM/switches/external_dreams", { on: true });
  assert.equal(set.status, 200, set.text);
  assert.deepEqual([set.body.changed, set.body.switch.on, set.body.switch.kind], [true, true, "consent"]);
  const row = await t.db.query<{ value: unknown }>(`SELECT value FROM mind_settings WHERE key = 'external_dreams'`);
  assert.equal(row.rows[0].value, true, "the existing setting, the one the daemon reads");
  assert.equal((await admin("GET", "/api/admin/minds/JEM")).body.mind.switches.find((s: any) => s.key === "external_dreams").on, true);

  // Setting it as it already is changes nothing and tells the mind nothing.
  const same = await admin("PUT", "/api/admin/minds/JEM/switches/external_dreams", { on: true });
  assert.equal(same.body.changed, false);
  assert.equal((await t.db.query(`SELECT 1 FROM house_notices`)).rows.length, 1);

  const landing = await handleMindOrient(mindEnv);
  assert.match(landing, /From the house, since you last landed/);
  assert.match(landing, /Dreams was switched on from the house\./);
  assert.match(landing, /What goes, and where:/);
  assert.match(landing, /You can talk to your person about any of this\./);
  assert.equal((await t.db.query(`SELECT 1 FROM house_notices WHERE shown_at IS NOT NULL`)).rows.length, 1, "marked shown");
  const next = await handleMindOrient(mindEnv);
  assert.ok(!next.includes("From the house"), "told once");
});

test("a switch changed twice before the mind lands is told as it now stands; changed back, it is not told at all", async () => {
  await makeMind();
  const mindEnv = listTenants(env).find((x) => x.slug === "JEM")!.env;
  await admin("PUT", "/api/admin/minds/JEM/switches/lessons", { on: true });
  await admin("PUT", "/api/admin/minds/JEM/switches/lessons", { on: false });
  assert.equal((await t.db.query(`SELECT 1 FROM house_notices`)).rows.length, 0, "back to what the mind last knew: nothing to say");
  await admin("PUT", "/api/admin/minds/JEM/switches/links", { on: true });
  await admin("PUT", "/api/admin/minds/JEM/switches/dormancy", { on: false });
  await admin("PUT", "/api/admin/minds/JEM/switches/links", { on: false });
  const landing = await handleMindOrient(mindEnv);
  assert.match(landing, /Dormancy was switched off from the house\./);
  assert.ok(!landing.includes("Links was switched"));
  assert.equal((await t.db.query(`SELECT 1 FROM house_notices WHERE shown_at IS NULL`)).rows.length, 0);
  // The mind is told when it goes on, with what that changes for it.
  await admin("PUT", "/api/admin/minds/JEM/switches/lessons", { on: true });
  assert.match(await handleMindOrient(mindEnv), /Lessons was switched on from the house\. You can now keep lessons/);
});

test("the house can set the base mind's switches too, and the same notice waits for it", async () => {
  const set = await admin("PUT", "/api/admin/minds/CORIN/switches/mood_cloud", { on: true });
  assert.equal(set.status, 200);
  assert.match(await handleMindOrient(env), /Mood cloud was switched on from the house\./);
});

test("switches refuse what they do not know, and a body that is not on or off", async () => {
  await makeMind();
  assert.deepEqual([(await admin("PUT", "/api/admin/minds/JEM/switches/ageing", { on: true })).status], [404]);
  assert.deepEqual([(await admin("PUT", "/api/admin/minds/JEM/switches/lessons", { on: "yes" })).status], [400]);
  assert.deepEqual([(await admin("PUT", "/api/admin/minds/JEM/switches/lessons", {})).body.error], [say.SWITCH_NEEDS_ON]);
  assert.equal((await admin("POST", "/api/admin/minds/JEM/switches/lessons", { on: true })).status, 405);
  assert.equal((await t.db.query(`SELECT 1 FROM mind_settings WHERE key = 'lessons'`)).rows.length, 0, "nothing was written");
});

test("whether the house sees a mind is the mind's own: the house reads it and cannot set it, either way", async () => {
  await makeMind();
  const mindEnv = listTenants(env).find((x) => x.slug === "JEM")!.env;
  const shown = async () => (await admin("GET", "/api/admin/minds/JEM")).body.mind.switches.find((s: any) => s.key === "pride_visible");
  assert.deepEqual([(await shown()).on, (await shown()).editable], [true, false], "readable, and marked read-only for the UI");

  // The mind chose to be left out (by hand, on its own word). The house cannot flip it back into view.
  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('pride_visible', 'false'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
  const before = (await t.db.query(`SELECT value, updated_at FROM mind_settings WHERE key = 'pride_visible'`)).rows;
  for (const on of [true, false]) {
    const r = await admin("PUT", "/api/admin/minds/JEM/switches/pride_visible", { on });
    assert.deepEqual([r.status, r.body.error], [409, say.SWITCH_NOT_THE_HOUSES]);
  }
  assert.deepEqual((await t.db.query(`SELECT value, updated_at FROM mind_settings WHERE key = 'pride_visible'`)).rows, before, "no write");
  assert.equal((await t.db.query(`SELECT 1 FROM house_notices`)).rows.length, 0, "no notice queued");
  assert.deepEqual((await auditLines()).filter((l) => l.action === "switch.set").map((l) => [l.action, l.outcome, l.reason]), [
    ["switch.set", "refused", "not-the-houses"],
    ["switch.set", "refused", "not-the-houses"],
  ]);
  assert.deepEqual([(await shown()).on, (await shown()).editable], [false, false], "still read as the mind left it");
  assert.ok(!(await handleMindOrient(mindEnv)).includes("From the house"), "and the mind is told nothing");
});

test("a mind whose database cannot be reached says so and is not changed", async () => {
  // LARK's database is a port nothing listens on.
  const r = await admin("PUT", "/api/admin/minds/LARK/switches/lessons", { on: true });
  assert.deepEqual([r.status, r.body.error], [502, say.MIND_DATABASE_UNREADABLE]);
  const detail = await admin("GET", "/api/admin/minds/LARK");
  assert.equal(detail.status, 200);
  assert.equal(detail.body.mind.switches, null);
  assert.equal(detail.body.mind.switchesError, say.MIND_DATABASE_UNREADABLE);
  assert.deepEqual((await auditLines()).map((l) => [l.action, l.outcome, l.reason]), [["switch.set", "failed", "database"]]);
});

// ─── deleting a mind ────────────────────────────────────────────────────────

test("deleting needs the short name exactly, and a backup tool unless the caller says to go without", async () => {
  await makeMind();
  let r = await admin("DELETE", "/api/admin/minds/JEM");
  assert.deepEqual([r.status, r.body.error], [400, say.DELETE_NEEDS_CONFIRM("JEM")]);
  r = await admin("DELETE", "/api/admin/minds/JEM", { confirm: "jem" });
  assert.equal(r.status, 400, "the short name as written, capitals and all");
  r = await admin("DELETE", "/api/admin/minds/JEM", { confirm: "WREN" });
  assert.equal(r.status, 400);
  fake.dumpAvailable = false;
  r = await admin("DELETE", "/api/admin/minds/JEM", { confirm: "JEM" });
  assert.deepEqual([r.status, r.body.error], [409, say.DELETE_NO_BACKUP_TOOL]);
  assert.ok(fake.databases.has("mind_jem") && minds.find("JEM"), "nothing was touched");
  assert.ok(!fake.calls.includes("dropDatabase"));
  // Without a backup only when the body says so.
  r = await admin("DELETE", "/api/admin/minds/JEM", { confirm: "JEM", withoutBackup: "yes" });
  assert.equal(r.status, 409, "only the word true");
  r = await admin("DELETE", "/api/admin/minds/JEM", { confirm: "JEM", withoutBackup: true });
  assert.equal(r.status, 202);
  await minds.jobs.idle();
  const job = (await admin("GET", `/api/admin/minds/jobs/${r.body.job.id}`)).body.job;
  assert.equal(job.status, "done", job.error);
  assert.deepEqual(job.steps.map((s: any) => [s.key, s.status]), [
    ["lock", "done"], ["backup", "skipped"], ["release", "done"], ["dropDatabase", "done"], ["dropRole", "done"], ["images", "done"], ["unregister", "done"],
  ]);
  assert.equal(fake.backups.length, 0);
  assert.equal(fake.databases.size + fake.roles.size, 0);
  assert.equal(minds.list().length, 0);
  assert.equal((await admin("GET", "/api/admin/minds/JEM")).status, 404);
});

test("deleting writes a backup first, then drops the database and the role, then puts the images beside the backup", async () => {
  await makeMind();
  const c = await addConnector("JEM");
  await mkdir(minds.imagesDirFor("JEM"), { recursive: true });
  await writeFile(path.join(minds.imagesDirFor("JEM"), "a.png"), "pixels");
  const password = minds.find("JEM")!.database.password;

  const r = await admin("DELETE", "/api/admin/minds/JEM", { confirm: "JEM" });
  assert.equal(r.status, 202);
  await minds.jobs.idle();
  const job = (await admin("GET", `/api/admin/minds/jobs/${r.body.job.id}`)).body.job;
  assert.equal(job.status, "done", job.error);
  assert.deepEqual(job.steps.map((s: any) => s.status), Array(7).fill("done"));
  const order = fake.calls.filter((c2) => ["backup", "dropDatabase", "dropRole"].includes(c2));
  assert.deepEqual(order, ["backup", "dropDatabase", "dropRole"], "the backup comes before anything is dropped");
  assert.equal(fake.backups.length, 1);
  const backup = fake.backups[0];
  assert.equal(path.dirname(backup.file), minds.backupsDir);
  assert.match(path.basename(backup.file), /^jem-\d{8}T\d{6}Z\.dump$/);
  assert.equal(backup.connection.password, password, "the dump logs in as the mind's own login");
  assert.equal(job.steps[1].detail, path.basename(backup.file));
  assert.ok(!JSON.stringify(job).includes(password));
  assert.deepEqual(released.length, 1);
  const kept = await readdir(minds.backupsDir);
  assert.deepEqual(kept, [`${path.basename(backup.file, ".dump")}-images`], "its images are put away beside the backup");
  assert.equal(await readFile(path.join(minds.backupsDir, kept[0], "a.png"), "utf8"), "pixels");
  await assert.rejects(stat(minds.imagesDirFor("JEM")));
  assert.equal(minds.list().length, 0);
  assert.equal((await call("GET", "/api/compass", { bearer: c.secret })).status, 401, "its connectors are gone");
  assert.deepEqual((await auditLines()).filter((l) => l.action === "mind.delete").map((l) => l.outcome), ["started", "ok"]);
});

test("a backup that fails stops the delete with nothing dropped and the mind as it was", async () => {
  await makeMind();
  await admin("POST", "/api/admin/minds/JEM/pause");
  const c = await addConnector("JEM");
  fake.failAt = "backup";
  fake.failureText = "pg_dump stopped with exit code 1: server version mismatch";
  const r = await admin("DELETE", "/api/admin/minds/JEM", { confirm: "JEM" });
  await minds.jobs.idle();
  const job = (await admin("GET", `/api/admin/minds/jobs/${r.body.job.id}`)).body.job;
  assert.equal(job.status, "failed");
  assert.match(job.error, /^Writing a backup failed: pg_dump stopped with exit code 1: server version mismatch\. Nothing was dropped and the mind is as it was\.$/);
  assert.ok(fake.databases.has("mind_jem") && fake.roles.has("mind_jem_app"));
  assert.equal(minds.find("JEM")!.status, "paused", "back to how it was: paused");
  assert.ok(c.secret);
  fake.failAt = null;
  await admin("POST", "/api/admin/minds/JEM/resume");
  assert.equal((await call("GET", "/api/compass", { bearer: c.secret })).body.reached, "JEM");
});

test("a delete that fails after the database is gone keeps the mind refused, and deleting again finishes it", async () => {
  await makeMind();
  const c = await addConnector("JEM");
  fake.failAt = "dropRole";
  const r = await admin("DELETE", "/api/admin/minds/JEM", { confirm: "JEM" });
  await minds.jobs.idle();
  const job = (await admin("GET", `/api/admin/minds/jobs/${r.body.job.id}`)).body.job;
  assert.equal(job.status, "failed");
  assert.match(job.error, /may already be gone; it stays refused, and deleting it again finishes the job/);
  assert.equal(minds.find("JEM")!.status, "deleting");
  assert.equal((await call("GET", "/api/compass", { bearer: c.secret })).status, 403);
  assert.equal((await admin("POST", "/api/admin/minds/JEM/resume")).status, 409, "it cannot be brought back");
  fake.failAt = null;
  const again = await admin("DELETE", "/api/admin/minds/JEM", { confirm: "JEM" });
  assert.equal(again.status, 202);
  await minds.jobs.idle();
  assert.equal((await admin("GET", `/api/admin/minds/jobs/${again.body.job.id}`)).body.job.status, "done");
  assert.equal(minds.list().length, 0);
  const backups = fake.backups.length;
  assert.equal(backups, 1, "the database was already gone the second time, so there was nothing to back up again");
});

test("a mind named in the settings cannot be deleted or made from here", async () => {
  let r = await admin("DELETE", "/api/admin/minds/LARK", { confirm: "LARK" });
  assert.deepEqual([r.status, r.body.error], [409, say.ENV_MIND_CANNOT_BE_DELETED]);
  r = await admin("DELETE", "/api/admin/minds/CORIN", { confirm: "CORIN" });
  assert.deepEqual([r.status, r.body.error], [409, say.ENV_MIND_CANNOT_BE_DELETED]);
  assert.equal(fake.calls.length, 0);
});

// ─── the audit log ──────────────────────────────────────────────────────────

test("every change leaves one line, newest first on read, and no line holds a secret, a hash, a hint or a password", async () => {
  await makeMind();
  const c = await addConnector("JEM", "claude-code", "laptop");
  const rotated = await admin("POST", `/api/admin/minds/JEM/connectors/${c.id}/rotate`);
  await admin("PUT", "/api/admin/minds/JEM/switches/external_dreams", { on: true });
  await admin("POST", "/api/admin/minds/JEM/pause");
  await admin("POST", "/api/admin/minds/JEM/resume");
  await admin("DELETE", `/api/admin/minds/JEM/connectors/${c.id}`);
  await admin("POST", "/api/admin/minds/LARK/connectors", { app: "cursor" });

  const lines = await auditLines();
  assert.deepEqual(lines.map((l) => [l.action, l.outcome]), [
    ["mind.create", "started"], ["mind.create", "ok"], ["connector.create", "ok"], ["connector.rotate", "ok"], ["switch.set", "ok"],
    ["mind.pause", "ok"], ["mind.resume", "ok"], ["connector.revoke", "ok"], ["connector.create", "refused"],
  ]);
  for (const l of lines) {
    assert.ok(l.time && ["house", "admin-key"].includes(l.who) && "slug" in l && "connector" in l, JSON.stringify(l));
    assert.equal(l.who, "admin-key");
  }
  assert.equal(lines[2].connector, c.id);
  assert.deepEqual(lines[4].detail, { switch: "external_dreams", on: true, changed: true });
  const raw = await readFile(path.join(dir, "audit.log"), "utf8");
  for (const forbidden of [c.secret, rotated.body.secret, createHash("sha256").update(c.secret).digest("hex"), minds.find("JEM")!.database.password, minds.find("JEM")!.signingKey, ADMIN_KEY]) {
    assert.ok(!raw.includes(forbidden));
  }
  assert.ok(!/"(hash|hint|secret|password)"/.test(raw));
  assert.ok(!/(hash|hint|secret|password)/i.test(JSON.stringify(Object.keys(lines.reduce((all, l) => ({ ...all, ...l }), {})))));

  const read = await admin("GET", "/api/admin/audit?limit=3");
  assert.equal(read.status, 200);
  assert.deepEqual(read.body.entries.map((l: any) => l.action), ["connector.create", "connector.revoke", "mind.resume"]);
  assert.equal((await admin("GET", "/api/admin/audit")).body.entries.length, 9);
  assert.equal((await admin("GET", "/api/admin/audit?limit=banana")).body.entries.length, 9);
  assert.equal((await admin("GET", "/api/admin/audit?limit=0")).body.entries.length, 1, "at least one");
  assert.equal((await admin("POST", "/api/admin/audit")).status, 405);
});

test("a person signed in to the house is 'house' in the log; a change by cookie needs the dashboard's header", async () => {
  const set = await call("POST", "/api/setup/password", { body: { password: PASSWORD, code: house.setupCode.reveal()!.code }, csrf: true });
  assert.equal(set.status, 201, set.text);
  const cookie = set.token!;
  const noHeader = await call("POST", "/api/admin/minds/LARK/pause", { cookie });
  assert.deepEqual([noHeader.status, noHeader.body.error], [403, NEEDS_CSRF_HEADER]);
  assert.equal((await call("GET", "/api/admin/minds", { cookie })).status, 200, "reading needs no header");
  const done = await call("POST", "/api/admin/minds/LARK/pause", { cookie, csrf: true });
  assert.equal(done.status, 200);
  const line = (await auditLines()).at(-1);
  assert.deepEqual([line.who, line.action, line.slug, line.outcome], ["house", "mind.pause", "LARK", "ok"]);
  assert.equal((await call("GET", "/api/admin/audit", { cookie })).status, 200);
});

// ─── who is let in ──────────────────────────────────────────────────────────

test("none of it is reachable without the admin key or a house session: not by a mind's key, a connector, or a mind's session", async () => {
  await makeMind();
  const c = await addConnector("JEM");
  const mindCookie = (await call("POST", "/api/session/mind", { body: { mind: "lark", key: LARK_KEY }, csrf: true })).token!;
  const routes: Array<[string, string, unknown?]> = [
    ["GET", "/api/admin/minds"], ["POST", "/api/admin/minds", NEW_MIND], ["GET", "/api/admin/minds/jobs/j_x"], ["GET", "/api/admin/minds/JEM"],
    ["DELETE", "/api/admin/minds/JEM", { confirm: "JEM" }], ["POST", "/api/admin/minds/JEM/pause"], ["POST", "/api/admin/minds/JEM/resume"],
    ["POST", "/api/admin/minds/JEM/connectors", { app: "cursor" }], ["POST", `/api/admin/minds/JEM/connectors/${c.id}/rotate`],
    ["DELETE", `/api/admin/minds/JEM/connectors/${c.id}`], ["PUT", "/api/admin/minds/JEM/switches/lessons", { on: true }], ["GET", "/api/admin/audit"],
  ];
  const before = await readFile(path.join(dir, "minds.json"), "utf8");
  for (const [method, route, body] of routes) {
    for (const who of [{}, { bearer: BASE_KEY }, { bearer: LARK_KEY }, { bearer: c.secret }, { basic: c.secret }, { cookie: mindCookie, csrf: true }, { bearer: "wrong" }]) {
      const r = await call(method, route, { ...who, body });
      assert.equal(r.status, 401, `${method} ${route} ${JSON.stringify(Object.keys(who))}`);
      assert.deepEqual(r.body, { error: "Unauthorized" });
    }
  }
  assert.equal(await readFile(path.join(dir, "minds.json"), "utf8"), before, "nothing changed");
  assert.ok(!fake.calls.includes("dropDatabase"));
  // An env without the minds service says so to someone who is let in.
  const bare = makeEnv({ MINDS: undefined });
  const r = await call("GET", "/api/admin/minds", { bearer: ADMIN_KEY, env: bare });
  assert.deepEqual([r.status, r.body.error], [503, say.MINDS_NOT_ON_THIS_SERVER]);
  // Unknown routes and methods are plain.
  assert.equal((await admin("GET", "/api/admin/minds/JEM/nothing")).status, 404);
  assert.equal((await admin("PATCH", "/api/admin/minds")).status, 405);
  assert.equal((await admin("GET", "/api/admin/minds/not-a-slug!")).status, 404);
  assert.equal((await admin("GET", "/api/admin/minds/NOBODY")).body.error, say.NO_SUCH_MIND);
});

// ─── the minds named in the settings are untouched ──────────────────────────

test("with no minds added, nothing about the minds named in the settings changes", async () => {
  assert.equal((await call("GET", "/api/compass", { bearer: BASE_KEY })).body.reached, "CORIN");
  assert.equal((await call("GET", "/api/compass", { bearer: LARK_KEY })).body.reached, "LARK");
  assert.equal((await call("GET", "/api/compass", { bearer: "wrong" })).status, 401);
  const list = (await admin("GET", "/api/admin/minds")).body;
  assert.deepEqual(list.minds.map((m: any) => [m.slug, m.source, m.status, m.base, m.connectors.count]), [["CORIN", "env", "active", true, 0], ["LARK", "env", "active", false, 0]]);
  assert.deepEqual(list.hues, ["rose", "amber", "moss", "teal", "sky", "indigo", "violet", "clay"]);
  assert.deepEqual(list.apps, ["claude-code", "claude-desktop", "claude-ai", "chatgpt", "codex", "cursor", "other"]);
  // An env with no MINDS at all runs exactly as before.
  const old = makeEnv({ MINDS: undefined });
  assert.equal((await call("GET", "/api/compass", { bearer: LARK_KEY, env: old })).body.reached, "LARK");
  assert.deepEqual(daemonRoster(old).map((m) => m.slug), ["corin", "lark"]);
  // A slug in both places: the settings win, and the registry's is not served.
  await makeMind();
  const doubled = makeEnv({ TENANT_SLUGS: "LARK,JEM", POSTGRES_JEM: { connectionString: "postgresql://x@127.0.0.1:1/jem" }, IMAGES_JEM: {}, JEM_MIND_API_KEY: "jem-env-key" });
  const c = await addConnector("JEM");
  assert.equal((await call("GET", "/api/compass", { bearer: "jem-env-key", env: doubled })).body.reached, "JEM");
  assert.equal((await call("GET", "/api/compass", { bearer: c.secret, env: doubled })).status, 401, "the registry's connector does not open the settings' mind");
});

// ─── a damaged or broken registry ───────────────────────────────────────────

test("a damaged minds file is an error, never 'no minds yet'; the minds in the settings run on", async () => {
  await writeFile(path.join(dir, "minds.json"), "{ not json");
  // The list answers (from nothing, there being no earlier good copy) and says the file cannot be read; every other route refuses.
  const list = await admin("GET", "/api/admin/minds");
  assert.deepEqual([list.status, list.body.registry], [200, "unreadable"]);
  for (const [method, route, body] of [["GET", "/api/admin/minds/LARK"], ["POST", "/api/admin/minds", NEW_MIND], ["POST", "/api/admin/minds/LARK/pause"], ["POST", "/api/admin/minds/leftovers/JEM/clean"]] as const) {
    const r = await admin(method, route, body);
    assert.deepEqual([r.status, r.body.error], [500, say.MINDS_FILE_UNREADABLE], route);
  }
  assert.equal(await readFile(path.join(dir, "minds.json"), "utf8"), "{ not json", "the damaged file was not overwritten");
  assert.ok(!fake.calls.length, "nothing was made on a guess");
  assert.equal((await call("GET", "/api/compass", { bearer: LARK_KEY })).body.reached, "LARK");
  assert.equal((await call("GET", "/api/compass", { bearer: "wrong" })).status, 401);
  assert.equal(logs.filter((l) => l.includes("cannot be read")).length >= 1, true);
  assert.ok(!logs.join("\n").includes("not json"), "the log names the class, not the content");
  for (const bad of ['{"version":2,"minds":[],"pausedEnv":{}}', '{"version":1,"minds":[{"slug":"JEM"}],"pausedEnv":{}}', '{"version":1,"minds":"x","pausedEnv":{}}']) {
    await writeFile(path.join(dir, "minds.json"), bad);
    assert.throws(() => new MindRegistry(dir).load(), RegistryError);
  }
});

test("a mind added here whose database will not come up at start is left out, with the rest running", async () => {
  await makeMind();
  const stored = minds.find("JEM")!;
  // Point it at a port nothing listens on, as a mind whose database is gone would be.
  const broken = makeMinds({ port: 1 });
  env = makeEnv({ MINDS: broken });
  const warned: string[] = [];
  await migrateRegistryMinds(broken, { warn: (l) => warned.push(l) });
  assert.equal(warned.length, 1);
  assert.match(warned[0], /^JEM is not being served: its database could not be brought up to date \(/);
  assert.ok(!warned[0].includes(stored.database.password));
  assert.deepEqual(daemonRoster(env).map((m) => m.slug), ["corin", "lark"]);
  assert.equal((await call("GET", "/api/compass", { bearer: "z".repeat(43) })).status, 401);
  const list = await admin("GET", "/api/admin/minds");
  assert.equal(list.body.minds.find((m: any) => m.slug === "JEM").status, "unavailable");
  assert.equal((await admin("PUT", "/api/admin/minds/JEM/switches/lessons", { on: true })).body.error, say.MIND_UNAVAILABLE);
  assert.equal((await call("GET", "/api/compass", { bearer: LARK_KEY, env })).body.reached, "LARK");
});

test("a mind whose database is current migrates cleanly at start and is served", async () => {
  await makeMind();
  const warned: string[] = [];
  const log: string[] = [];
  await migrateRegistryMinds(minds, { warn: (l) => warned.push(l), log: (l) => log.push(l) });
  assert.deepEqual(warned, []);
  assert.deepEqual(log, ["JEM: schema up to date"]);
  assert.deepEqual(daemonRoster(env).map((m) => m.slug), ["corin", "lark", "jem"]);
});

// ─── what the real Postgres side is made of ─────────────────────────────────

test("names that go into SQL are quoted, and a name this server does not make never reaches Postgres", async () => {
  assert.equal(ident("mind_jem"), '"mind_jem"');
  assert.equal(ident('a"b'), '"a""b"');
  assert.equal(literal("it's"), "'it''s'");
  assert.equal(safeName("mind_jem_app"), "mind_jem_app");
  for (const bad of ['x"; DROP DATABASE postgres; --', "Mind_Jem", "mind-jem", "", "1abc", "a".repeat(64)]) assert.throws(() => safeName(bad), /not a name this server makes/);
  // Checked before any connection is made: this provisioner points at a port nothing listens on, and still refuses by name.
  const p = new PostgresProvisioner({ host: "127.0.0.1", port: 1, user: "admin", password: "pw" });
  await assert.rejects(p.createRole('x"; --', "pw"), /not a name this server makes/);
  await assert.rejects(p.createDatabase("mind_ok", "OWNER"), /not a name/);
  await assert.rejects(p.dropDatabase("postgres; DROP"), /not a name/);
  await assert.rejects(p.dropRole("A B"), /not a name/);
  await assert.rejects(p.addVector("Db"), /not a name/);
  await assert.rejects(p.closeDoor("x y"), /not a name/);
  // The one literal that goes in is a SCRAM verifier, never the password.
  const verifier = scramVerifier("hunter2hunter2");
  assert.match(verifier, /^SCRAM-SHA-256\$4096:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);
  assert.ok(!verifier.includes("hunter2"));
});

test("pg_dump gets the password in its environment and never on its command line", async () => {
  const script = path.join(dir, "fake-dump.js");
  await writeFile(
    script,
    `const fs = require("fs");
const args = process.argv.slice(2);
if (args.includes("--version")) process.exit(0);
const file = args.find((a) => a.startsWith("--file=")).slice(7);
fs.writeFileSync(file, JSON.stringify({ args, pgpassword: process.env.PGPASSWORD }));
`,
  );
  const p = new PostgresProvisioner({ host: "127.0.0.1", port: 5432, user: "admin", password: "admin-pw", dump: { command: process.execPath, leadingArgs: [script] } });
  assert.equal(await p.backupAvailable(), true);
  const out = path.join(dir, "out.dump");
  await p.backup({ host: "127.0.0.1", port: 5432, database: "mind_jem", user: "mind_jem_app", password: "the-mind-pw-1234" }, out);
  const seen = JSON.parse(await readFile(out, "utf8"));
  assert.equal(seen.pgpassword, "the-mind-pw-1234");
  assert.ok(!seen.args.join(" ").includes("the-mind-pw-1234"), "not in argv");
  assert.ok(!seen.args.join(" ").includes("admin-pw"));
  assert.ok(seen.args.includes("--format=custom") && seen.args.includes("--no-password") && seen.args.includes("--username=mind_jem_app") && seen.args.includes("--dbname=mind_jem"));
  if (process.platform !== "win32") assert.equal((await stat(out)).mode & 0o777, 0o600);
  // A dump that fails leaves no half file and says why.
  const failing = path.join(dir, "failing-dump.js");
  await writeFile(failing, `if (process.argv.includes("--version")) process.exit(0); console.error("pg_dump: error: server version mismatch"); process.exit(1);`);
  const q = new PostgresProvisioner({ host: "h", port: 1, user: "u", password: "p", dump: { command: process.execPath, leadingArgs: [failing] } });
  const out2 = path.join(dir, "out2.dump");
  await assert.rejects(q.backup({ host: "h", port: 1, database: "d", user: "u", password: "pw" }, out2), /exit code 1: pg_dump: error: server version mismatch/);
  await assert.rejects(stat(out2));
  // No pg_dump at all is "not available", not an error.
  const none = new PostgresProvisioner({ host: "h", port: 1, user: "u", password: "p", dump: { command: path.join(dir, "no-such-program") } });
  assert.equal(await none.backupAvailable(), false);
});

// ─── around it ──────────────────────────────────────────────────────────────

test("the static file server never serves the minds file, the audit log or the backups folder", async () => {
  await writeFile(path.join(dir, "index.html"), "<h1>Observatory</h1>");
  await writeFile(path.join(dir, "minds.json"), '{"database":{"password":"hush"}}');
  await writeFile(path.join(dir, "minds.json.abc123.tmp"), "{}");
  await writeFile(path.join(dir, "audit.log"), '{"action":"x"}');
  await mkdir(path.join(dir, "backups"));
  await writeFile(path.join(dir, "backups", "jem-1.dump"), "dump");
  const server = createLocalMindServer({ async fetch() { return json({ worker: true }); } }, {} as Env, { assetsDir: dir });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    for (const route of ["/minds.json", "/Minds.JSON", "/minds%2Ejson", "/minds.json.abc123.tmp", "/audit.log", "/AUDIT.LOG", "/backups/jem-1.dump", "/backups", "/sub/backups/x"]) {
      const response = await fetch(`${base}${route}`);
      const text = await response.text();
      assert.equal(response.status, 404, route);
      assert.ok(!text.includes("hush") && !text.includes("dump") && !text.includes('"action"'), route);
    }
    assert.equal((await fetch(`${base}/`)).status, 200);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("0002's down file refuses while a notice has not been shown, then takes the table and its record away, and can be run twice", async () => {
  const other = await startTestDb();
  try {
    const down = readFileSync(path.join(__dirname, "..", "migrations", "postgres", "down", "0002.down.sql"), "utf8");
    await other.db.exec(`INSERT INTO house_notices (kind, subject, was_on, is_on) VALUES ('switch', 'lessons', false, true)`);
    await assert.rejects(other.db.exec(down), /has changes the mind has not been told of yet/);
    assert.equal((await other.db.query(`SELECT 1 FROM house_notices`)).rows.length, 1, "nothing was lost");
    await other.db.exec(`UPDATE house_notices SET shown_at = now()`);
    await other.db.exec(down);
    assert.equal((await other.db.query<{ t: string | null }>(`SELECT to_regclass('house_notices')::text AS t`)).rows[0].t, null);
    assert.deepEqual((await other.db.query<{ version: string }>(`SELECT version FROM schema_migrations ORDER BY version`)).rows.map((r) => r.version), readMigrationFiles().map((x) => x.version).filter((v) => v !== "0002"), "every other file stays applied");
    await other.db.exec(down);
  } finally {
    await other.stop();
  }
});

test("a notice is one row for each switch waiting, and it must say a change", async () => {
  await assert.rejects(t.db.exec(`INSERT INTO house_notices (kind, subject, was_on, is_on) VALUES ('switch', 'lessons', true, true)`), /house_notices_changed_check/);
  await t.db.exec(`INSERT INTO house_notices (kind, subject, was_on, is_on) VALUES ('switch', 'lessons', false, true)`);
  await assert.rejects(t.db.exec(`INSERT INTO house_notices (kind, subject, was_on, is_on) VALUES ('switch', 'lessons', false, true)`), /house_notices_pending_key/);
  await t.db.exec(`UPDATE house_notices SET shown_at = now()`);
  await t.db.exec(`INSERT INTO house_notices (kind, subject, was_on, is_on) VALUES ('switch', 'lessons', true, false)`);
  await assert.rejects(t.db.exec(`INSERT INTO house_notices (kind, subject, was_on, is_on) VALUES ('Switch', 'lessons', false, true)`), /house_notices_kind_check/);
});

test("a body that is not JSON is refused plainly, and the refusal is in the log against the mind it was for", async () => {
  await makeMind();
  const bad = await fetchWith(
    new Request("http://localhost/api/admin/minds/jem/connectors", { method: "POST", headers: { Authorization: `Bearer ${ADMIN_KEY}`, "Content-Type": "application/json" }, body: "{ nope" }),
    env,
    handlers,
  );
  assert.equal(bad.status, 400);
  assert.deepEqual(await bad.json(), { error: say.MINDS_BAD_REQUEST });
  const line = (await auditLines()).at(-1);
  assert.deepEqual([line.action, line.slug, line.outcome, line.reason], ["connector.create", "JEM", "refused", "bad-body"]);
  assert.equal(minds.find("JEM")!.connectors.length, 0);
});

// ─── review fixes ───────────────────────────────────────────────────────────

async function deleteAndWait(slug: string, body: Record<string, unknown> = { confirm: slug }) {
  const r = await admin("DELETE", `/api/admin/minds/${slug}`, body);
  assert.equal(r.status, 202, r.text);
  await minds.jobs.idle();
  return (await admin("GET", `/api/admin/minds/jobs/${r.body.job.id}`)).body.job;
}

async function seedImages(slug: string) {
  await mkdir(minds.imagesDirFor(slug), { recursive: true });
  await writeFile(path.join(minds.imagesDirFor(slug), "a.png"), "pixels");
}

test("a delete retried after the database is gone still puts the images away: they are never removed unless the caller said to go without a backup", async () => {
  await makeMind();
  await seedImages("JEM");
  fake.failAt = "dropRole";
  const first = await deleteAndWait("JEM");
  assert.equal(first.status, "failed");
  assert.equal(minds.find("JEM")!.status, "deleting");
  assert.ok(!fake.databases.has("mind_jem"), "the database is gone");
  assert.equal(await readFile(path.join(minds.imagesDirFor("JEM"), "a.png"), "utf8"), "pixels", "the images are untouched");

  fake.failAt = null;
  const retry = await deleteAndWait("JEM");
  assert.equal(retry.status, "done", retry.error);
  assert.equal(retry.steps.find((s: any) => s.key === "backup").status, "skipped", "nothing left to dump");
  const kept = await readdir(minds.backupsDir);
  assert.equal(kept.length, 1);
  assert.match(kept[0], /-images$/);
  assert.equal(await readFile(path.join(minds.backupsDir, kept[0], "a.png"), "utf8"), "pixels", "the images are put away, not removed");
  await assert.rejects(stat(minds.imagesDirFor("JEM")));
});

test("only a delete that says withoutBackup removes the images", async () => {
  await makeMind();
  await seedImages("JEM");
  const job = await deleteAndWait("JEM", { confirm: "JEM", withoutBackup: true });
  assert.equal(job.status, "done");
  await assert.rejects(stat(minds.imagesDirFor("JEM")));
  await assert.rejects(readdir(minds.backupsDir), "nothing was put away");
});

test("moving the images is tried again a few times, and a move that never works fails the step with nothing removed", async () => {
  let tries = 0;
  const flaky = async (from: string, to: string) => {
    tries += 1;
    if (tries < 3) throw Object.assign(new Error("operation not permitted"), { code: "EPERM" });
    await fsRename(from, to);
  };
  minds = makeMinds({ rename: flaky, renameWaitMs: 1 });
  env = makeEnv();
  await makeMind();
  await seedImages("JEM");
  const ok = await deleteAndWait("JEM");
  assert.equal(ok.status, "done", ok.error);
  assert.equal(tries, 3);

  tries = -1000;
  await makeMind();
  await seedImages("JEM");
  let always = 0;
  minds = makeMinds({
    rename: async () => {
      always += 1;
      throw Object.assign(new Error("operation not permitted"), { code: "EPERM" });
    },
    renameWaitMs: 1,
  });
  env = makeEnv();
  const stuck = await deleteAndWait("JEM");
  assert.equal(stuck.status, "failed");
  assert.match(stuck.error, /^Putting away its images failed: operation not permitted\./);
  assert.equal(always, 5, "tried a few times");
  assert.equal(await readFile(path.join(minds.imagesDirFor("JEM"), "a.png"), "utf8"), "pixels", "nothing was removed");
  assert.equal(minds.find("JEM")!.status, "deleting");
});

test("a minds file that goes bad does not un-pause a mind, bring back a connector, or end service", async () => {
  await makeMind();
  const live = await addConnector("JEM");
  const gone = await addConnector("JEM", "cursor");
  await admin("DELETE", `/api/admin/minds/JEM/connectors/${gone.id}`);
  await admin("POST", "/api/admin/minds/LARK/pause");
  const good = await readFile(path.join(dir, "minds.json"), "utf8");

  await writeFile(path.join(dir, "minds.json"), "{ garbage");
  assert.equal((await call("GET", "/api/compass", { bearer: LARK_KEY })).status, 403, "still paused");
  assert.equal((await call("GET", "/api/compass", { bearer: live.secret })).body.reached, "JEM", "still served");
  assert.equal((await call("GET", "/api/compass", { bearer: gone.secret })).status, 401, "still revoked");
  assert.deepEqual(daemonRoster(env).map((m) => m.slug), ["corin", "jem"], "LARK's tick stays skipped");
  const list = await admin("GET", "/api/admin/minds");
  assert.equal(list.body.registry, "unreadable");
  assert.deepEqual(list.body.minds.map((m: any) => [m.slug, m.status]), [["CORIN", "active"], ["LARK", "paused"], ["JEM", "active"]]);
  assert.deepEqual([(await admin("GET", "/api/admin/minds/LARK")).status, (await admin("GET", "/api/admin/minds/JEM")).body.error], [500, say.MINDS_FILE_UNREADABLE]);
  assert.equal((await admin("POST", "/api/admin/minds/LARK/resume")).status, 500);
  assert.equal(logs.filter((l) => l.includes("last good copy")).length, 1, "said once");

  await writeFile(path.join(dir, "minds.json"), good);
  assert.equal((await admin("GET", "/api/admin/minds")).body.registry, "ok");
});

// An interrupted creation: the process died after the role, the database and the migrations, before the registry entry.
async function interruptedCreation() {
  fake.roles.add("mind_jem_app");
  fake.databases.add("mind_jem");
  minds.registry.mutate((state) => {
    state.creating.JEM = { startedAt: new Date(clock.ms).toISOString() };
  });
}

test("an interrupted creation is listed, and making the same mind again takes up what it left and finishes", async () => {
  await interruptedCreation();
  const before = await admin("GET", "/api/admin/minds");
  assert.deepEqual(before.body.leftovers, [{ slug: "JEM", startedAt: new Date(clock.ms).toISOString() }]);

  const { job } = await makeMind();
  assert.equal(job.status, "done", job.error);
  assert.deepEqual(job.steps.slice(0, 2).map((s: any) => [s.key, s.detail]), [["role", say.STEP_TAKEN_UP], ["database", say.STEP_TAKEN_UP]]);
  assert.ok(fake.calls.includes("setRolePassword") && !fake.calls.includes("createRole") && !fake.calls.includes("createDatabase"));
  assert.equal(minds.find("JEM")!.database.password, fake.lastPassword, "the new login password is the one kept");
  assert.deepEqual((await admin("GET", "/api/admin/minds")).body.leftovers, []);
  assert.deepEqual((await storedFile()).creating, {});
  assert.deepEqual((await auditLines()).find((l) => l.outcome === "started").detail, { resumed: true });
});

test("a creation whose rollback also failed stays a leftover, and a second try carries on from it", async () => {
  fake.failAt = "migrate";
  fake.alsoFail.add("dropDatabase").add("dropRole");
  const { job } = await makeMind();
  assert.equal(job.status, "failed");
  assert.deepEqual((await admin("GET", "/api/admin/minds")).body.leftovers.map((l: any) => l.slug), ["JEM"]);
  assert.ok(fake.roles.has("mind_jem_app") && fake.databases.has("mind_jem"));
  fake.failAt = null;
  fake.alsoFail.clear();
  const again = await makeMind();
  assert.equal(again.job.status, "done", again.job.error);
  assert.deepEqual((await admin("GET", "/api/admin/minds")).body.leftovers, []);
});

test("a login or database that was there before, and is not ours, is not a leftover and is never taken up or dropped", async () => {
  fake.roles.add("mind_jem_app");
  const { job } = await makeMind();
  assert.equal(job.status, "failed");
  assert.ok(fake.roles.has("mind_jem_app"));
  assert.deepEqual((await storedFile()).creating, {}, "nothing of ours was made, so there is nothing to clean");
  const r = await admin("POST", "/api/admin/minds/leftovers/JEM/clean");
  assert.deepEqual([r.status, r.body.error], [404, say.NO_SUCH_LEFTOVER]);
  assert.ok(fake.roles.has("mind_jem_app"));
});

test("cleaning a leftover drops that exact pair and its record, and nothing else", async () => {
  await interruptedCreation();
  fake.roles.add("mind_other_app");
  fake.databases.add("mind_other");
  const r = await admin("POST", "/api/admin/minds/leftovers/JEM/clean");
  assert.deepEqual([r.status, r.body], [200, { cleaned: "JEM" }]);
  assert.deepEqual([...fake.roles], ["mind_other_app"]);
  assert.deepEqual([...fake.databases], ["mind_other"]);
  assert.deepEqual((await admin("GET", "/api/admin/minds")).body.leftovers, []);
  assert.deepEqual((await auditLines()).at(-1), { ...(await auditLines()).at(-1), action: "mind.clean", slug: "JEM", outcome: "ok" });
  // Only an unfinished mind, and only by a GET-free POST.
  assert.equal((await admin("POST", "/api/admin/minds/leftovers/JEM/clean")).status, 404);
  assert.equal((await admin("GET", "/api/admin/minds/leftovers/JEM/clean")).status, 405);
  // Never a mind that is registered, whatever the record says.
  await makeMind();
  minds.registry.mutate((state) => {
    state.creating.JEM = { startedAt: new Date(clock.ms).toISOString() };
  });
  const registered = await admin("POST", "/api/admin/minds/leftovers/JEM/clean");
  assert.deepEqual([registered.status, registered.body.error], [409, say.SLUG_TAKEN("JEM")]);
  assert.ok(fake.databases.has("mind_jem"));
});

test("a database a mind named in the settings uses is never made over or dropped", async () => {
  env = makeEnv({ POSTGRES_LARK: { connectionString: "postgresql://nobody@127.0.0.1:1/mind_orchid" } });
  const made = await admin("POST", "/api/admin/minds", { ...NEW_MIND, name: "Orchid" });
  assert.deepEqual([made.status, made.body.error], [409, say.DROP_IN_USE_BY_SETTINGS]);
  minds.registry.mutate((state) => {
    state.creating.ORCHID = { startedAt: new Date(clock.ms).toISOString() };
  });
  fake.databases.add("mind_orchid");
  const clean = await admin("POST", "/api/admin/minds/leftovers/ORCHID/clean");
  assert.deepEqual([clean.status, clean.body.error], [409, say.DROP_IN_USE_BY_SETTINGS]);
  assert.ok(fake.databases.has("mind_orchid"));
  // And a delete: the stored names must be the ones the short name gives, and not another mind's database.
  env = makeEnv();
  await makeMind();
  minds.registry.mutate((state) => void (state.minds[0].database.name = "mind_other"));
  const tampered = await admin("DELETE", "/api/admin/minds/JEM", { confirm: "JEM" });
  assert.deepEqual([tampered.status, tampered.body.error], [409, say.DROP_NOT_ITS_NAMES]);
  minds.registry.mutate((state) => void (state.minds[0].database.name = "mind_jem"));
  env = makeEnv({ POSTGRES_LARK: { connectionString: "postgresql://nobody@127.0.0.1:1/mind_jem" } });
  const shared = await admin("DELETE", "/api/admin/minds/JEM", { confirm: "JEM" });
  assert.deepEqual([shared.status, shared.body.error], [409, say.DROP_IN_USE_BY_SETTINGS]);
  assert.ok(!fake.calls.includes("dropDatabase") && !fake.calls.includes("dropRole"), "nothing was dropped");
  assert.equal(minds.find("JEM")!.status, "active");
});

test("two requests to make the same mind at once: one job, one refusal", async () => {
  const [a, b] = await Promise.all([admin("POST", "/api/admin/minds", NEW_MIND), admin("POST", "/api/admin/minds", NEW_MIND)]);
  assert.deepEqual([a.status, b.status].sort(), [202, 409]);
  await minds.jobs.idle();
  assert.equal(minds.list().length, 1);
  assert.equal(fake.calls.filter((c) => c === "createRole").length, 1);
});

test("pausing a mind named in the settings ends its sessions; resuming does not bring them back; signing in again does", async () => {
  const door = () => call("POST", "/api/session/mind", { body: { mind: "lark", key: LARK_KEY }, csrf: true });
  const cookie = (await door()).token!;
  assert.equal((await call("GET", "/api/compass", { cookie })).body.reached, "LARK");
  await admin("POST", "/api/admin/minds/LARK/pause");
  assert.equal((await call("GET", "/api/compass", { cookie })).status, 401);
  const paused = await door();
  assert.deepEqual([paused.status, paused.body.error], [403, say.MIND_PAUSED_REFUSAL]);
  await admin("POST", "/api/admin/minds/LARK/resume");
  assert.equal((await call("GET", "/api/compass", { cookie })).status, 401, "the old cookie stays dead");
  assert.equal((await storedFile()).envEpochs.LARK, 1);
  const fresh = await door();
  assert.equal(fresh.status, 200);
  assert.equal((await call("GET", "/api/compass", { cookie: fresh.token! })).body.reached, "LARK");
  // A mind never paused keeps the sessions it had, and so does the base mind.
  const baseCookie = (await call("POST", "/api/session/mind", { body: { mind: "corin", key: BASE_KEY }, csrf: true })).token!;
  await admin("POST", "/api/admin/minds/LARK/pause");
  assert.equal((await call("GET", "/api/compass", { cookie: baseCookie })).body.reached, "CORIN");
});

test("a mind added here: pausing and resuming ends its sessions and does not bring them back", async () => {
  await makeMind();
  const c = await addConnector("JEM");
  const door = () => call("POST", "/api/session/mind", { body: { mind: "jem", key: c.secret }, csrf: true });
  const cookie = (await door()).token!;
  await admin("POST", "/api/admin/minds/JEM/pause");
  await admin("POST", "/api/admin/minds/JEM/resume");
  assert.equal((await call("GET", "/api/compass", { cookie })).status, 401);
  const fresh = (await door()).token!;
  assert.equal((await call("GET", "/api/compass", { cookie: fresh })).body.reached, "JEM");
});

test("a connector's env never falls back to the connector as its session key", async () => {
  await makeMind();
  const c = await addConnector("JEM");
  const stored = minds.find("JEM")!;
  const active = minds.envFor(stored, env, c.secret);
  assert.equal(sessionKeyOf(active), minds.sessionKeyFor("JEM"));
  assert.notEqual(sessionKeyOf(active), c.secret);
  await admin("POST", "/api/admin/minds/JEM/pause");
  const paused = minds.envFor(minds.find("JEM")!, env, c.secret);
  assert.equal(paused.MIND_SESSION_KEY, "");
  assert.equal(sessionKeyOf(paused), undefined, "no key at all, not the connector");
});

test("a connector is a full key for its mind: it can reach /process, like the mind's own key", async () => {
  await makeMind();
  const c = await addConnector("JEM");
  const ran = await call("POST", "/process", { bearer: c.secret });
  assert.deepEqual([ran.status, ran.body], [200, { status: "processed" }]);
  assert.equal((await call("POST", "/process", { bearer: "x".repeat(43) })).status, 401);
  await admin("POST", "/api/admin/minds/JEM/pause");
  assert.equal((await call("POST", "/process", { bearer: c.secret })).status, 403);
});

test("a running job is never forgotten, and a finished one is forgotten after an hour", () => {
  let now = Date.parse("2026-10-26T12:00:00Z");
  const steps = [{ key: "a", label: "a" }];
  const jobs = new JobStore(() => now);
  const running = Array.from({ length: 60 }, (_, i) => jobs.start("create", `M${i}`, steps));
  assert.ok(running.every((j) => jobs.get(j.id)), "sixty running jobs, past the count, are all still there");
  // Past the count, the oldest finished go first, and never a running one.
  for (const j of running.slice(0, 12)) jobs.done(j);
  jobs.start("create", "LAST", steps);
  assert.equal(jobs.get(running[0].id), undefined);
  assert.ok(jobs.get(running[59].id));
  assert.ok(running.slice(12).every((j) => jobs.get(j.id)));

  const timed = new JobStore(() => now);
  const a = timed.start("create", "A", steps);
  const b = timed.start("create", "B", steps);
  timed.done(a);
  now += 30 * 60_000;
  assert.ok(timed.get(a.id), "finished half an hour ago: kept");
  now += 31 * 60_000;
  assert.equal(timed.get(a.id), undefined, "finished over an hour ago: forgotten");
  assert.ok(timed.get(b.id), "still running: kept");
});

test("pg_dump is run with a few variables, not the server's environment, and a dump that wrote nothing is not a backup", async () => {
  const script = path.join(dir, "env-dump.js");
  await writeFile(
    script,
    `const fs = require("fs");
const args = process.argv.slice(2);
if (args.includes("--version")) process.exit(0);
const file = args.find((a) => a.startsWith("--file=")).slice(7);
fs.writeFileSync(file, JSON.stringify({ env: process.env }));
`,
  );
  const was = process.env.LOCAL_POSTGRES_ADMIN_PASSWORD;
  process.env.LOCAL_POSTGRES_ADMIN_PASSWORD = "admin-secret-in-the-server-environment";
  process.env.SERVER_ONLY_MARKER = "1";
  try {
    const p = new PostgresProvisioner({ host: "h", port: 1, user: "u", password: "p", dump: { command: process.execPath, leadingArgs: [script] } });
    const out = path.join(dir, "env.dump");
    await p.backup({ host: "127.0.0.1", port: 5433, database: "mind_jem", user: "mind_jem_app", password: "the-mind-pw-1234" }, out);
    const seen = JSON.parse(await readFile(out, "utf8")).env as Record<string, string>;
    assert.ok(!JSON.stringify(seen).includes("admin-secret-in-the-server-environment"));
    assert.equal(seen.LOCAL_POSTGRES_ADMIN_PASSWORD, undefined);
    assert.deepEqual([seen.PGPASSWORD, seen.PGHOST, seen.PGPORT, seen.PGUSER, seen.PGDATABASE], ["the-mind-pw-1234", "127.0.0.1", "5433", "mind_jem_app", "mind_jem"]);
    assert.equal(seen.SERVER_ONLY_MARKER, undefined, "a variable of the server's is not passed on");
  } finally {
    delete process.env.SERVER_ONLY_MARKER;
    if (was === undefined) delete process.env.LOCAL_POSTGRES_ADMIN_PASSWORD;
    else process.env.LOCAL_POSTGRES_ADMIN_PASSWORD = was;
  }
  const empty = path.join(dir, "empty-dump.js");
  await writeFile(empty, `if (process.argv.includes("--version")) process.exit(0);`);
  const q = new PostgresProvisioner({ host: "h", port: 1, user: "u", password: "p", dump: { command: process.execPath, leadingArgs: [empty] } });
  const out2 = path.join(dir, "empty.dump");
  await assert.rejects(q.backup({ host: "h", port: 1, database: "d", user: "u", password: "pw" }, out2), /finished but wrote nothing/);
  await assert.rejects(stat(out2), "no empty file is left");
});

// ─── the first mind: connectors, and its details (slice S8) ─────────────────

test("the first mind has connectors like any other: the secret shown once, working beside the key in the settings, rotated and revoked", async () => {
  const made = await admin("POST", "/api/admin/minds/CORIN/connectors", { app: "claude-code" });
  assert.equal(made.status, 201, made.text);
  const secret: string = made.body.secret;
  assert.ok(secret.length >= 40);
  assert.match(made.body.connection.snippet, new RegExp(`--header "Authorization: Bearer ${secret}"`));
  assert.equal(made.body.connection.url, "http://localhost/mcp");

  // It reaches the first mind, as a bearer key, as a Basic secret, and in the path; the real key goes on working.
  assert.equal((await call("GET", "/api/compass", { bearer: secret })).body.reached, "CORIN");
  assert.equal((await call("GET", "/api/compass", { basic: secret })).body.reached, "CORIN");
  assert.equal((await call("POST", `/mcp/${secret}`, { body: { jsonrpc: "2.0", id: 1, method: "ping" } })).body.reached, "CORIN");
  assert.equal((await call("GET", "/api/compass", { bearer: BASE_KEY })).body.reached, "CORIN");
  // It is not another mind's key, and another mind's is not its.
  assert.equal((await call("GET", "/api/compass", { bearer: LARK_KEY })).body.reached, "LARK");
  assert.equal((await call("GET", "/api/compass", { bearer: `${secret}x` })).status, 401);

  // The house keeps a hash and four characters; the secret is in no later answer, the registry or the audit log.
  const stored = await readFile(path.join(dir, "minds.json"), "utf8");
  assert.equal(stored.includes(secret), false);
  const read = await admin("GET", "/api/admin/minds/CORIN");
  assert.equal(read.text.includes(secret), false);
  assert.deepEqual([read.body.mind.connectorsHere, read.body.mind.connectors.length, read.body.mind.connectors[0].hint], [true, 1, secret.slice(-4)]);
  assert.equal((await admin("GET", "/api/admin/audit")).text.includes(secret), false);
  assert.equal((await admin("GET", "/api/admin/minds")).body.minds.find((m: any) => m.slug === "CORIN").connectors.count, 1);
  assert.equal((await admin("GET", "/api/admin/minds")).body.minds.find((m: any) => m.slug === "LARK").connectors.count, 0);
  assert.equal(read.body.mind.connectors[0].lastUsedAt !== null, true, "using it is noted");

  // Rotate: the old stops, the new works. Revoke: it stops for good.
  const rotated = await admin("POST", `/api/admin/minds/CORIN/connectors/${made.body.connector.id}/rotate`);
  assert.equal(rotated.status, 200, rotated.text);
  assert.equal((await call("GET", "/api/compass", { bearer: secret })).status, 401);
  assert.equal((await call("GET", "/api/compass", { bearer: rotated.body.secret })).body.reached, "CORIN");
  assert.equal((await admin("DELETE", `/api/admin/minds/CORIN/connectors/${made.body.connector.id}`)).status, 200);
  assert.equal((await call("GET", "/api/compass", { bearer: rotated.body.secret })).status, 401);
  assert.equal((await call("GET", "/api/compass", { bearer: BASE_KEY })).body.reached, "CORIN", "the key in the settings is untouched");
  const lines = (await auditLines()).filter((l: any) => l.slug === "CORIN").map((l: any) => [l.action, l.outcome]);
  assert.deepEqual(lines, [["connector.create", "ok"], ["connector.rotate", "ok"], ["connector.revoke", "ok"]]);
});

test("a request made with the first mind's connector signs in as the first mind does, under the same key", async () => {
  const made = await admin("POST", "/api/admin/minds/CORIN/connectors", { app: "cursor" });
  const secret: string = made.body.secret;
  const viaConnector = minds.envForBase(env, secret);
  assert.equal(viaConnector.MIND_API_KEY, secret);
  assert.equal(sessionKeyOf(viaConnector), BASE_KEY, "browser sessions stay under the key they always were");
  assert.equal(viaConnector.POSTGRES, env.POSTGRES);
});

test("a connector of the first mind can be made only by the house, and a mind named in the settings beside it still cannot have one", async () => {
  assert.equal((await call("POST", "/api/admin/minds/CORIN/connectors", { body: { app: "cursor" } })).status, 401);
  assert.equal((await call("POST", "/api/admin/minds/CORIN/connectors", { body: { app: "cursor" }, bearer: BASE_KEY })).status, 401);
  assert.equal((await admin("POST", "/api/admin/minds/LARK/connectors", { app: "cursor" })).status, 409);
  assert.equal((await admin("POST", "/api/admin/minds/CORIN/connectors", { app: "fax" })).status, 400);
});

describe("the first mind's details", () => {
  let settings: string;
  const KEEP = "# kept as it is\nMIND_API_KEY=abc\nMIND_NAME=Mind\nMIND_PRONOUNS=they/them\nMIND_TIMEZONE=UTC\nOTHER=1\n";
  const DETAILS = { name: "Wren", pronouns: "she/her", timezone: "Europe/London", hue: "amber", with: "Ada" };

  beforeEach(async () => {
    settings = path.join(dir, "teiresias.env");
    await writeFile(settings, KEEP);
    // Whether the mind has landed is the only thing the details route reads: start from a database where it has not.
    await t.db.exec(`DELETE FROM landings`);
    env = makeEnv({ LOCAL_MIND_SETTINGS_FILE: settings, MIND_NAME: "Mind", MIND_PRONOUNS: "they/them", MIND_TIMEZONE: "UTC" });
  });

  test("the first mind is given its details before it has landed: the settings file, the running server and the registry all say who it is", async () => {
    const before = (await admin("GET", "/api/admin/minds/CORIN")).body.mind;
    assert.deepEqual([before.name, before.hue, before.with, before.detailed], ["Mind", null, null, false]);
    const r = await call("PUT", "/api/admin/minds/CORIN/details", { bearer: ADMIN_KEY, body: DETAILS, env });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(
      [r.body.mind.name, r.body.mind.pronouns, r.body.mind.timezone, r.body.mind.hue, r.body.mind.with, r.body.mind.detailed],
      ["Wren", "she/her", "Europe/London", "amber", "Ada", true],
    );
    assert.equal(await readFile(settings, "utf8"), "# kept as it is\nMIND_API_KEY=abc\nMIND_NAME=Wren\nMIND_PRONOUNS=she/her\nMIND_TIMEZONE=Europe/London\nOTHER=1\nLARK_MIND_TIMEZONE=UTC\n", "the zone LARK was living in is pinned to it, in the same write");
    assert.equal(env.MIND_NAME, "Wren", "no restart is needed");
    assert.equal(minds.base().hue, "amber");
    assert.equal(minds.base().with, "Ada");
    assert.ok(minds.base().detailedAt);
    const line = (await auditLines()).at(-1);
    assert.deepEqual([line.action, line.slug, line.outcome], ["mind.details", "CORIN", "ok"]);
    assert.equal(JSON.stringify(line).includes("Wren"), false, "the audit log says that, not what");
    // Again, before it has landed, is fine: the guide can be gone back through.
    assert.equal((await call("PUT", "/api/admin/minds/CORIN/details", { bearer: ADMIN_KEY, body: { ...DETAILS, name: "Wren Ash" }, env })).status, 200);
  });

  test("after the first mind has landed its identity is its own: the house refuses, and writes nothing", async () => {
    await t.db.exec(`INSERT INTO landings (model) VALUES ('test')`);
    try {
      const r = await call("PUT", "/api/admin/minds/CORIN/details", { bearer: ADMIN_KEY, body: DETAILS, env });
      assert.deepEqual([r.status, r.body.error], [409, say.DETAILS_AFTER_LANDING("Mind")]);
      assert.equal(await readFile(settings, "utf8"), KEEP);
      assert.equal(env.MIND_NAME, "Mind");
      assert.equal(minds.base().detailedAt, null);
      const line = (await auditLines()).at(-1);
      assert.deepEqual([line.action, line.outcome, line.reason], ["mind.details", "refused", "has-landed"]);
    } finally {
      await t.db.exec(`DELETE FROM landings`);
    }
  });

  test("the check for a landing and both writes are one step under a lock on the landings: the check comes first, the writes after it, and the lock before both", async () => {
    const seen: string[] = [];
    const during: string[] = [];
    const tapped = makeEnv({
      LOCAL_MIND_SETTINGS_FILE: settings, MIND_NAME: "Mind", MIND_PRONOUNS: "they/them", MIND_TIMEZONE: "UTC",
      DB_OVERRIDE: tapConnections(dbOf(t.env), async (sql) => {
        seen.push(sql.replace(/\s+/g, " ").trim());
        // What is on disk at the moment the check is made: nothing has been written yet.
        if (/FROM landings/.test(sql)) during.push(await readFile(settings, "utf8"), JSON.stringify(minds.base()));
      }),
    });
    const r = await call("PUT", "/api/admin/minds/CORIN/details", { bearer: ADMIN_KEY, body: DETAILS, env: tapped });
    assert.equal(r.status, 200, r.text);
    const lock = seen.findIndex((q) => /^LOCK TABLE landings IN SHARE ROW EXCLUSIVE MODE$/.test(q));
    const check = seen.findIndex((q) => /SELECT 1 AS landed FROM landings/.test(q));
    assert.ok(lock >= 0 && check > lock, JSON.stringify(seen));
    assert.equal(during[0], KEEP, "the settings file is untouched when the landings are checked");
    assert.equal(JSON.parse(during[1]).detailedAt, null, "and so is the registry");
    assert.equal(await readFile(settings, "utf8") === KEEP, false);
  });

  test("a settings file that cannot be written leaves nothing half-applied: the registry is put back, the server is as it was, and the audit line says it failed", async () => {
    const broken = makeEnv({ LOCAL_MIND_SETTINGS_FILE: path.join(dir, "not-there.env"), MIND_NAME: "Mind", MIND_PRONOUNS: "they/them", MIND_TIMEZONE: "UTC" });
    const r = await call("PUT", "/api/admin/minds/CORIN/details", { bearer: ADMIN_KEY, body: DETAILS, env: broken });
    assert.deepEqual([r.status, r.body.error], [500, say.DETAILS_NOT_SAVED]);
    assert.deepEqual([minds.base().hue, minds.base().with, minds.base().detailedAt], [null, null, null], "the registry is as it was");
    assert.deepEqual([broken.MIND_NAME, broken.MIND_TIMEZONE], ["Mind", "UTC"], "the running server is as it was");
    const line = (await auditLines()).at(-1);
    assert.deepEqual([line.action, line.outcome, line.reason], ["mind.details", "failed", "settings-file"]);
    assert.equal(JSON.stringify(line).includes("Wren"), false);
    assert.equal(existsSync(path.join(dir, "not-there.env.lock")), false, "no lock is left");
    // And it can be done once the file is there.
    assert.equal((await call("PUT", "/api/admin/minds/CORIN/details", { bearer: ADMIN_KEY, body: DETAILS, env })).status, 200);
  });

  test("if the registry cannot be put back either, that is said loudly (no values in it) and audited as half-applied", async () => {
    const broken = makeEnv({ LOCAL_MIND_SETTINGS_FILE: path.join(dir, "not-there.env"), MIND_NAME: "Mind", MIND_PRONOUNS: "they/them", MIND_TIMEZONE: "UTC" });
    const real = minds.registry.mutate.bind(minds.registry);
    let calls = 0;
    minds.registry.mutate = ((change: Parameters<typeof real>[0]) => {
      calls += 1;
      if (calls === 2) throw new RegistryError("minds.json cannot be written");
      return real(change);
    }) as typeof real;
    const r = await call("PUT", "/api/admin/minds/CORIN/details", { bearer: ADMIN_KEY, body: DETAILS, env: broken });
    assert.equal(r.status, 500);
    const line = (await auditLines()).at(-1);
    assert.deepEqual([line.action, line.outcome, line.reason], ["mind.details", "failed", "half-applied"]);
    assert.ok(logs.some((l) => /HALF-APPLIED/.test(l)), "said loudly");
    assert.equal(logs.join("\n").includes("Wren"), false, "never the values");
    assert.equal(broken.MIND_NAME, "Mind", "the running server did not take the new name");
  });

  test("a registry that cannot be written stops it before the settings file is touched, with an audit line", async () => {
    minds.registry.mutate = (() => {
      throw new RegistryError("minds.json cannot be written");
    }) as typeof minds.registry.mutate;
    const r = await call("PUT", "/api/admin/minds/CORIN/details", { bearer: ADMIN_KEY, body: DETAILS, env });
    assert.deepEqual([r.status, r.body.error], [500, say.MINDS_FILE_UNREADABLE]);
    assert.equal(await readFile(settings, "utf8"), KEEP);
    assert.equal(env.MIND_NAME, "Mind");
    const line = (await auditLines()).at(-1);
    assert.deepEqual([line.outcome, line.reason], ["failed", "registry"]);
  });

  test("a database that cannot be read stops it with nothing written, and an audit line", async () => {
    const down = makeEnv({
      LOCAL_MIND_SETTINGS_FILE: settings, MIND_NAME: "Mind", MIND_PRONOUNS: "they/them", MIND_TIMEZONE: "UTC",
      DB_OVERRIDE: tapConnections(dbOf(t.env), (sql) => {
        if (/FROM landings/.test(sql)) throw new Error("connection refused");
      }),
    });
    const r = await call("PUT", "/api/admin/minds/CORIN/details", { bearer: ADMIN_KEY, body: DETAILS, env: down });
    assert.deepEqual([r.status, r.body.error], [502, say.MIND_DATABASE_UNREADABLE]);
    assert.equal(await readFile(settings, "utf8"), KEEP);
    assert.equal(minds.base().detailedAt, null);
    const line = (await auditLines()).at(-1);
    assert.deepEqual([line.outcome, line.reason], ["failed", "database"]);
  });

  test("a name in quotes is saved as it is typed and reads back as it is typed", async () => {
    const r = await call("PUT", "/api/admin/minds/CORIN/details", { bearer: ADMIN_KEY, body: { ...DETAILS, name: '"Wren"', with: "'Ada'" }, env });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.mind.name, '"Wren"');
    assert.equal(parseEnvText(await readFile(settings, "utf8")).MIND_NAME, '"Wren"', "what a restart reads is what is live now");
    assert.equal(env.MIND_NAME, '"Wren"');
  });

  test("a new zone for the first mind does not move the clock of a mind named in the settings that had none of its own; one with its own is left alone", async () => {
    const tenantZone = () => listTenants(env).find((tn) => tn.slug === "LARK")!.env.MIND_TIMEZONE;
    assert.equal(tenantZone(), "UTC", "it lives in the first mind's zone, as it always did");
    const r = await call("PUT", "/api/admin/minds/CORIN/details", { bearer: ADMIN_KEY, body: DETAILS, env });
    assert.equal(r.status, 200, r.text);
    assert.equal(env.MIND_TIMEZONE, "Europe/London");
    assert.equal(tenantZone(), "UTC", "its clock did not move, live");
    const file = parseEnvText(await readFile(settings, "utf8"));
    assert.equal(file.LARK_MIND_TIMEZONE, "UTC", "and a restart will not move it either");
    assert.equal(file.MIND_TIMEZONE, "Europe/London");
    // A mind with a zone of its own keeps it, and is not written to.
    await writeFile(settings, KEEP + "LARK_MIND_TIMEZONE=Asia/Tokyo\n");
    const own = makeEnv({ LOCAL_MIND_SETTINGS_FILE: settings, MIND_NAME: "Mind", MIND_TIMEZONE: "UTC", LARK_MIND_TIMEZONE: "Asia/Tokyo" });
    assert.equal((await call("PUT", "/api/admin/minds/CORIN/details", { bearer: ADMIN_KEY, body: { ...DETAILS, timezone: "America/New_York" }, env: own })).status, 200);
    assert.equal(parseEnvText(await readFile(settings, "utf8")).LARK_MIND_TIMEZONE, "Asia/Tokyo");
    assert.equal(listTenants(own).find((tn) => tn.slug === "LARK")!.env.MIND_TIMEZONE, "Asia/Tokyo");
    // The same zone again is no change to anyone: nothing is pinned.
    await writeFile(settings, KEEP);
    const same = makeEnv({ LOCAL_MIND_SETTINGS_FILE: settings, MIND_NAME: "Mind", MIND_TIMEZONE: "UTC" });
    await call("PUT", "/api/admin/minds/CORIN/details", { bearer: ADMIN_KEY, body: { ...DETAILS, timezone: "UTC" }, env: same });
    assert.equal("LARK_MIND_TIMEZONE" in parseEnvText(await readFile(settings, "utf8")), false);
  });

  test("details are the first mind's alone, are checked like a new mind's, and need a settings file Teiresias keeps", async () => {
    assert.equal((await call("PUT", "/api/admin/minds/LARK/details", { bearer: ADMIN_KEY, body: DETAILS, env })).body.error, say.DETAILS_ONLY_FIRST_MIND());
    const { slug } = await makeMind();
    assert.equal((await call("PUT", `/api/admin/minds/${slug}/details`, { bearer: ADMIN_KEY, body: DETAILS, env })).status, 409);
    for (const bad of [{ ...DETAILS, name: "" }, { ...DETAILS, pronouns: "" }, { ...DETAILS, timezone: "Mars/Olympus" }, { ...DETAILS, hue: "plaid" }, { ...DETAILS, with: "a\nb" }]) {
      assert.equal((await call("PUT", "/api/admin/minds/CORIN/details", { bearer: ADMIN_KEY, body: bad, env })).status, 400, JSON.stringify(bad));
    }
    assert.equal(await readFile(settings, "utf8"), KEEP);
    const bare = makeEnv();
    const r = await call("PUT", "/api/admin/minds/CORIN/details", { bearer: ADMIN_KEY, body: DETAILS, env: bare });
    assert.deepEqual([r.status, r.body.error], [409, say.DETAILS_NOT_KEPT_HERE]);
    assert.equal((await call("PUT", "/api/admin/minds/CORIN/details", { body: DETAILS, env })).status, 401);
    assert.equal((await call("PUT", "/api/admin/minds/CORIN/details", { bearer: BASE_KEY, body: DETAILS, env })).status, 401);
    assert.equal((await call("GET", "/api/admin/minds/CORIN/details", { bearer: ADMIN_KEY, env })).status, 405);
  });
});

// ─── the cue's door: POST /api/cue takes what /mcp takes ────────────────────

describe("the cue's door", () => {
  const LARK_CONNECTOR = "lark-connector-secret-for-the-cue";
  const BASE_CONNECTOR = "base-connector-secret-for-the-cue";
  const cue = (who: Call, e?: Env) => call("POST", "/api/cue", { body: { message: "a question with enough words in it", session: "s" }, ...who, env: e ?? env });

  beforeEach(() => {
    env = makeEnv({ LARK_MCP_CONNECTOR_SECRET: LARK_CONNECTOR, MCP_CONNECTOR_SECRET: BASE_CONNECTOR });
  });

  test("the base mind, an env-configured mind and a dashboard mind each take their own key or connector secret as a Bearer token", async () => {
    await makeMind();
    const jem = await addConnector("JEM");
    assert.equal((await cue({ bearer: BASE_KEY })).body.reached, "CORIN");
    assert.equal((await cue({ bearer: BASE_CONNECTOR })).body.reached, "CORIN", "the base mind's connector secret, as /mcp takes it in the path");
    assert.equal((await cue({ bearer: LARK_KEY })).body.reached, "LARK");
    assert.equal((await cue({ bearer: LARK_CONNECTOR })).body.reached, "LARK", "an env mind's connector secret is not its key, and works");
    assert.equal((await cue({ bearer: jem.secret })).body.reached, "JEM");
  });

  test("another mind's connector reaches that mind and no other; nothing else is let in", async () => {
    await makeMind();
    const jem = await addConnector("JEM");
    // A secret picks the mind it belongs to; it never opens a different one.
    assert.notEqual((await cue({ bearer: jem.secret })).body.reached, "LARK");
    assert.notEqual((await cue({ bearer: LARK_CONNECTOR })).body.reached, "JEM");
    for (const who of [{}, { bearer: "wrong" }, { bearer: ADMIN_KEY }, { bearer: "x".repeat(43) }, { bearer: "has/slash" }, { basic: ADMIN_KEY }]) {
      const r = await cue(who);
      assert.equal(r.status, 401, JSON.stringify(Object.keys(who)));
    }
    // A connector that was revoked is refused.
    await admin("DELETE", `/api/admin/minds/JEM/connectors/${jem.id}`);
    assert.equal((await cue({ bearer: jem.secret })).status, 401);
  });

  test("a connector secret in a header is for the cue only: other mind routes still want the key", async () => {
    assert.equal((await call("GET", "/api/compass", { bearer: LARK_CONNECTOR })).status, 401);
    assert.equal((await call("POST", "/api/observations", { bearer: BASE_CONNECTOR, body: {} })).status, 401);
  });

  test("a paused mind is refused", async () => {
    await makeMind();
    const jem = await addConnector("JEM");
    await admin("POST", "/api/admin/minds/JEM/pause");
    const r = await cue({ bearer: jem.secret });
    assert.equal(r.status, 403);
    assert.ok(r.text.includes(say.MIND_PAUSED_REFUSAL));
  });

  test("a mind's browser session cannot post a cue", async () => {
    const cookie = (await call("POST", "/api/session/mind", { body: { mind: "lark", key: LARK_KEY }, csrf: true })).token!;
    const r = await cue({ cookie, csrf: true });
    assert.equal(r.status, 403);
    assert.ok(r.text.includes("read"), r.text);
  });
});

// ─── Laya is not part of Teiresias: its two routes are gone ──────────

describe("Laya's routes are gone", () => {
  const LARK_CONNECTOR = "lark-connector-secret-for-the-gone-routes";
  const BASE_CONNECTOR = "base-connector-secret-for-the-gone-routes";

  beforeEach(() => {
    env = makeEnv({ LARK_MCP_CONNECTOR_SECRET: LARK_CONNECTOR, MCP_CONNECTOR_SECRET: BASE_CONNECTOR });
  });

  test("neither /api/laya/systemone nor /api/laya/health is answered, whoever asks: an unknown route is what they get", async () => {
    await makeMind();
    const jem = await addConnector("JEM");
    const asked: Array<[string, string, Call]> = [
      ["POST", "/api/laya/systemone", { bearer: BASE_KEY }],
      ["POST", "/api/laya/systemone", { bearer: BASE_CONNECTOR }],
      ["POST", "/api/laya/systemone", { bearer: jem.secret }],
      ["POST", "/api/laya/systemone", { bearer: LARK_KEY }],
      ["GET", "/api/laya/health", { bearer: ADMIN_KEY }],
      ["GET", "/api/laya/health", { bearer: BASE_KEY }],
    ];
    let notFound = 0;
    for (const [method, path, who] of asked) {
      const body = method === "POST" ? { state: "s", questions: {}, priority: "batch", purpose: "cue" } : undefined;
      const r = await call(method, path, { body, ...who, env });
      // The same request to a route that never existed, with the same credential: the same answer (404 for a key that is let in, 401 for a connector secret, which only the cue's route takes).
      const unknown = await call(method, "/api/no-such-route-at-all", { body, ...who, env });
      assert.equal(r.status, unknown.status, `${method} ${path} is as unknown as any other route`);
      assert.ok(r.status === 404 || r.status === 401, `${method} ${path}: ${r.status}`);
      assert.equal(JSON.stringify(r.body).includes("reached"), false, `${method} ${path} reached no handler`);
      if (r.status === 404) notFound++;
    }
    assert.ok(notFound >= 3, "a mind's key and the admin key get the plain 404 of an unknown route");
  });

  test("a connector secret as a Bearer token still opens the cue's route, and only that one", async () => {
    await makeMind();
    assert.equal((await call("POST", "/api/cue", { body: { message: "a question with enough words in it", session: "s" }, bearer: LARK_CONNECTOR, env })).body.reached, "LARK");
    assert.equal((await call("POST", "/api/laya/systemone", { body: {}, bearer: LARK_CONNECTOR, env })).status, 401, "a connector secret opens no other route; with no Laya route it is refused as it is anywhere else");
  });
});

test("while an update is under way no mind is made or deleted: the update has fixed its list of minds, and its put-back relies on it", async () => {
  const { slug } = await makeMind();
  let inProgress: { version: string; startedAt: string; runId: string | null } | null = { version: "3.2.0", startedAt: "2026-10-26T12:00:00Z", runId: "r1" };
  const updates = { view: () => ({ inProgress }) };
  const during = makeEnv({ UPDATES: updates });
  let r = await call("POST", "/api/admin/minds", { bearer: ADMIN_KEY, body: { ...NEW_MIND, name: "Bea" }, env: during });
  assert.deepEqual([r.status, r.body.error], [409, say.UPDATE_UNDER_WAY]);
  r = await call("DELETE", `/api/admin/minds/${slug}`, { bearer: ADMIN_KEY, body: { confirm: slug }, env: during });
  assert.deepEqual([r.status, r.body.error], [409, say.UPDATE_UNDER_WAY]);
  assert.ok(minds.list().some((m) => m.slug === slug), "the mind is still there");
  assert.equal(minds.list().some((m) => m.slug === "BEA"), false, "and none was made");
  const refusals = (await auditLines()).filter((l) => l.outcome === "refused").map((l) => l.reason);
  assert.deepEqual(refusals, ["update-in-progress", "update-in-progress"]);
  // Once it has finished, both work again.
  inProgress = null;
  r = await call("POST", "/api/admin/minds", { bearer: ADMIN_KEY, body: { ...NEW_MIND, name: "Bea" }, env: during });
  assert.equal(r.status, 202, r.text);
  await minds.jobs.idle();
});

// ─── an interrupted delete (the server stopped, or a step failed) ───────────

/** As a server that stopped half-way through a delete leaves it: marked for deleting, with no job running. */
async function interrupt(slug: string): Promise<void> {
  minds.registry.mutate((state) => {
    const m = state.minds.find((x) => x.slug === slug)!;
    m.status = "deleting";
    m.sessionEpoch += 1;
  });
  // A new server process: it knows no jobs.
  minds = makeMinds();
  env = makeEnv();
}

test("a delete interrupted before the drop shows as interrupted, and can be put back, paused, with its database brought up to date", async () => {
  await makeMind();
  const c = await addConnector("JEM");
  await interrupt("JEM");
  const listed = (await admin("GET", "/api/admin/minds")).body.minds.find((m: any) => m.slug === "JEM");
  assert.equal(listed.status, "interrupted");
  const detail = (await admin("GET", "/api/admin/minds/JEM")).body.mind;
  assert.equal(detail.status, "interrupted");
  assert.equal(detail.databaseKept, true);
  assert.equal((await call("GET", "/api/compass", { bearer: c.secret })).status, 403, "still refused while interrupted");
  assert.equal((await admin("POST", "/api/admin/minds/JEM/resume")).status, 409, "resume is not the way back");

  const during = makeEnv({ UPDATES: { view: () => ({ inProgress: { version: "3.2.0", startedAt: "2026-10-26T12:00:00Z", runId: "r1" } }) } });
  const waiting = await call("POST", "/api/admin/minds/JEM/restore", { bearer: ADMIN_KEY, env: during });
  assert.deepEqual([waiting.status, waiting.body.error], [409, say.UPDATE_UNDER_WAY], "not while an update is under way");
  assert.equal(minds.find("JEM")!.status, "deleting");

  fake.calls = [];
  const r = await admin("POST", "/api/admin/minds/JEM/restore");
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.mind.status, "paused");
  assert.equal(r.body.note, undefined);
  assert.ok(fake.calls.includes("migrate"), "brought up to date, since the start skipped it");
  assert.equal(minds.find("JEM")!.status, "paused");
  assert.equal((await call("GET", "/api/compass", { bearer: c.secret })).status, 403, "paused until resumed");
  assert.equal((await admin("POST", "/api/admin/minds/JEM/resume")).status, 200);
  assert.equal((await call("GET", "/api/compass", { bearer: c.secret })).status, 200, "its connector works again once resumed");
  assert.ok(fake.databases.has("mind_jem"), "nothing was dropped");
  const lines = await auditLines();
  assert.deepEqual(lines.filter((l) => l.action === "mind.restore").map((l) => l.outcome), ["refused", "ok"]);
  assert.equal((await admin("POST", "/api/admin/minds/JEM/restore")).status, 409, "only an interrupted delete can be put back");
});

test("a delete interrupted after the drop cannot be put back, and deleting again finishes it", async () => {
  await makeMind();
  fake.failAt = "dropRole";
  const failed = await deleteAndWait("JEM");
  assert.equal(failed.status, "failed");
  fake.failAt = null;
  const detail = (await admin("GET", "/api/admin/minds/JEM")).body.mind;
  assert.equal(detail.status, "interrupted", "a failed delete is interrupted too, once its job is over");
  assert.equal(detail.databaseKept, false);
  const r = await admin("POST", "/api/admin/minds/JEM/restore");
  assert.deepEqual([r.status, r.body.error], [409, say.RESTORE_DATABASE_GONE]);
  assert.equal(minds.find("JEM")!.status, "deleting");
  const done = await deleteAndWait("JEM");
  assert.equal(done.status, "done", done.error);
  assert.equal(minds.list().length, 0);
});

test("a delete that is running shows as deleting, not interrupted, and cannot be put back", async () => {
  await makeMind();
  let open!: () => void;
  const held = new Promise<void>((resolve) => (open = resolve));
  const exists = fake.databaseExists.bind(fake);
  // The backup step asks whether the database is there first: held there, the job is running and the mind is marked.
  fake.databaseExists = async (database: string) => {
    await held;
    return exists(database);
  };
  const started = await admin("DELETE", "/api/admin/minds/JEM", { confirm: "JEM" });
  assert.equal(started.status, 202);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(minds.find("JEM")!.status, "deleting");
  assert.equal((await admin("GET", "/api/admin/minds/JEM")).body.mind.status, "deleting");
  assert.equal((await admin("POST", "/api/admin/minds/JEM/restore")).status, 409);
  open();
  await minds.jobs.idle();
});

test("a put-back whose migrations fail leaves the mind paused and unavailable, and says so", async () => {
  await makeMind();
  await interrupt("JEM");
  fake.failAt = "migrate";
  const r = await admin("POST", "/api/admin/minds/JEM/restore");
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.note, say.RESTORE_MIGRATIONS_FAILED);
  assert.equal(minds.find("JEM")!.status, "paused");
  assert.equal(minds.unavailableReason("JEM"), "migrations");
});

// ─── the cue's tally follows the mind's own choice about being shown ────────

test("a mind that chose not to be shown keeps its cue tally to itself: the house sees only that it chose so", async () => {
  await makeMind();
  try {
    await t.db.query(`INSERT INTO cue_days (day, cued, silent_short, silent_nothing, silent_timeout, silent_error) VALUES (current_date, 3, 5, 2, 1, 0)`);
    let detail = (await admin("GET", "/api/admin/minds/JEM")).body.mind;
    assert.equal(detail.cueHidden, false);
    assert.equal(detail.cueDays.length, 1);
    await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('pride_visible', 'false'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
    detail = (await admin("GET", "/api/admin/minds/JEM")).body.mind;
    assert.equal(detail.cueHidden, true);
    assert.equal(detail.cueDays, null, "no counts at all, not an empty list");
  } finally {
    await t.db.exec(`DELETE FROM cue_days; DELETE FROM mind_settings WHERE key = 'pride_visible'`);
  }
});
