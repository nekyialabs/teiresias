// The house door: a person signs in with the house password and holds a cookie, not a key.
// Everything here runs against the real router and tenant resolution (fetchWith), with the handlers that
// would need a database replaced by ones that say whose mind they were reached as.
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { afterEach, beforeEach, mock } from "node:test";

import worker, { appHandlers, fetchWith } from "../src/index";
import { CLIENT_ADDRESS_HEADER, House } from "../src/house/house";
import { AttemptLimiter, ConcurrencyGate } from "../src/house/session";
import { SESSION_COOKIE, SESSION_MAX_AGE_SECONDS } from "../src/house/session";
import { HouseStore, HouseStoreError, hashPassword, verifyPassword } from "../src/house/store";
import { parseLocalRuntimeConfig } from "../src/local/config";
import { buildLocalEnv } from "../src/local/env";
import { createLocalMindServer } from "../src/local/server";
import type { Env } from "../src/types";

const FAST = { N: 1024, r: 8, p: 1, keylen: 64 };
const PASSWORD = "correct horse battery staple";
const NEW_PASSWORD = "a different long passphrase";
const CORIN_KEY = "corin-key-for-the-house-tests";
const LINNET_KEY = "linnet-key-for-the-house-tests";
const ADMIN_KEY = "admin-key-for-the-house-tests";
const CSRF = { "X-Teiresias": "1" };

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const asMind = async (_request: Request, env: Env): Promise<Response> =>
  json({ reached: (env.MIND_TENANT_SLUG ?? "CORIN").toUpperCase() });

// Stand-ins for the handlers that would reach a database. They answer with the mind they were reached as.
const handlers = {
  ...appHandlers,
  handleApiCompass: asMind,
  handleApiBonds: async (request: Request, env: Env) => asMind(request, env),
  handleApiEntities: async (request: Request, env: Env) => json({ wrote: request.method, ...((await (await asMind(request, env)).json()) as object) }),
  handleApiProcess: async () => json({ ran: true }),
  handleMCPRequest: async () => json({ mcp: true }),
} as typeof appHandlers;

let dir: string;
let clock: { ms: number };
let house: House;
let env: Env;
let logs: string[];
const realConsole = { log: console.log, error: console.error, warn: console.warn, info: console.info };

function makeEnv(extra: Record<string, unknown> = {}): Env {
  return {
    BASE_MIND_SLUG: "CORIN",
    MIND_API_KEY: CORIN_KEY,
    ADMIN_KEY,
    TENANT_SLUGS: "LINNET",
    POSTGRES_LINNET: {},
    IMAGES_LINNET: {},
    LINNET_MIND_API_KEY: LINNET_KEY,
    HOUSE: house,
    ...extra,
  } as unknown as Env;
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "house-"));
  clock = { ms: Date.parse("2026-10-26T12:00:00Z") };
  house = new House({ dir, scrypt: FAST, now: () => clock.ms });
  // The house has a setup code, as it would after `teiresias init`; the password is not set without it.
  house.setupCode.issue();
  env = makeEnv();
  logs = [];
  for (const name of ["log", "error", "warn", "info"] as const) {
    console[name] = (...args: unknown[]) => void logs.push(args.map(String).join(" "));
  }
});

afterEach(async () => {
  Object.assign(console, realConsole);
  await rm(dir, { recursive: true, force: true });
});

interface Call {
  body?: unknown;
  cookie?: string;
  headers?: Record<string, string>;
  bearer?: string;
  client?: string;
  https?: boolean;
  env?: Env;
  /** The name the request is made to (default localhost). */
  host?: string;
  /** Do not add the X-Teiresias header the three doors that start a session ask for. */
  noCsrf?: boolean;
  /** Leave the setup code out of a setup call (the call adds the house's own code unless the body names one). */
  noCode?: boolean;
}

/** The setup code of the house a call is made to, as the person at the terminal would read it. */
function codeOf(options: Call): string | undefined {
  try {
    return (options.env ?? env).HOUSE?.setupCode.reveal()?.code;
  } catch {
    return undefined;
  }
}

async function call(method: string, route: string, options: Call = {}) {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  if (options.cookie) headers.Cookie = `${SESSION_COOKIE}=${options.cookie}`;
  if (options.bearer) headers.Authorization = `Bearer ${options.bearer}`;
  headers[CLIENT_ADDRESS_HEADER] = options.client ?? "10.0.0.1";
  if (!options.noCsrf && method === "POST" && ["/api/setup/password", "/api/session", "/api/session/mind"].includes(route)) {
    headers["X-Teiresias"] = "1";
  }
  let sent = options.body;
  if (route === "/api/setup/password" && !options.noCode && sent && typeof sent === "object" && !("code" in sent) && codeOf(options)) {
    sent = { ...sent, code: codeOf(options) };
  }
  const request = new Request(`${options.https ? "https" : "http"}://${options.host ?? "localhost"}${route}`, {
    method,
    headers,
    body: sent === undefined ? undefined : JSON.stringify(sent),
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
  return { status: response.status, body, text, setCookie, token, headers: response.headers };
}

async function setUp(): Promise<string> {
  const made = await call("POST", "/api/setup/password", { body: { password: PASSWORD } });
  assert.equal(made.status, 201);
  return made.token as string;
}

async function signIn(client = "10.0.0.1"): Promise<string> {
  const r = await call("POST", "/api/session", { body: { password: PASSWORD }, client });
  assert.equal(r.status, 200);
  assert.ok(r.token);
  return r.token as string;
}

async function mindSignIn(mind: string, key: string): Promise<string> {
  const r = await call("POST", "/api/session/mind", { body: { mind, key } });
  assert.equal(r.status, 200, r.text);
  return r.token as string;
}

// ─── hashing ────────────────────────────────────────────────────────────────

test("a password is hashed with scrypt, a salt of its own, and the parameters stored beside it", async () => {
  const a = await hashPassword(PASSWORD, FAST);
  const b = await hashPassword(PASSWORD, FAST);
  assert.equal(a.algorithm, "scrypt");
  assert.deepEqual({ N: a.N, r: a.r, p: a.p, keylen: a.keylen }, FAST);
  assert.notEqual(a.salt, b.salt);
  assert.notEqual(a.hash, b.hash);
  assert.ok(!JSON.stringify(a).includes(PASSWORD));
  assert.equal(await verifyPassword(PASSWORD, a), true);
  assert.equal(await verifyPassword(PASSWORD + "x", a), false);
  assert.equal(await verifyPassword("", a), false);
});

test("a hash is checked with the parameters stored in it, not the ones now in force", async () => {
  const old = await hashPassword(PASSWORD, { N: 2048, r: 8, p: 1, keylen: 32 });
  assert.equal(await verifyPassword(PASSWORD, old), true);
  assert.equal(await verifyPassword(PASSWORD, { ...old, N: 1024 }), false);
  assert.equal(await verifyPassword(PASSWORD, { ...old, N: 0 }), false);
  assert.equal(await verifyPassword(PASSWORD, { ...old, algorithm: "md5" as never }), false);
});

// ─── the store ──────────────────────────────────────────────────────────────

test("the house store is one file, written whole, with no hash or secret in plain view of a reader of the response", async () => {
  const store = new HouseStore(dir, FAST);
  assert.equal(store.passwordSet(), false);
  assert.equal(store.secretIfAny(), null);
  const secret = store.secret();
  assert.equal(secret.length, 32);
  assert.deepEqual(store.secret(), secret, "the secret is made once and kept");
  assert.equal(store.setPasswordIfNone(await hashPassword(PASSWORD, FAST)), true);
  assert.equal(store.setPasswordIfNone(await hashPassword("another long password", FAST)), false);
  assert.equal(store.bumpEpoch(), 1);
  assert.deepEqual((await readdir(dir)).sort(), ["house.json", "setup-code.json"], "no temp file is left behind");
  const file = JSON.parse(await readFile(path.join(dir, "house.json"), "utf8"));
  assert.equal(file.version, 1);
  assert.equal(file.epoch, 1);
  assert.equal(file.password.algorithm, "scrypt");
  assert.ok(!JSON.stringify(file).includes(PASSWORD));
  if (process.platform !== "win32") assert.equal((await stat(path.join(dir, "house.json"))).mode & 0o777, 0o600);
});

test("a house file that cannot be read is an error, never 'no password yet' (setup must not be open to a damaged house)", async () => {
  await writeFile(path.join(dir, "house.json"), "{ not json");
  assert.throws(() => new HouseStore(dir, FAST).passwordSet(), HouseStoreError);
  const status = await call("GET", "/api/setup/status");
  assert.equal(status.status, 500);
  const setup = await call("POST", "/api/setup/password", { body: { password: PASSWORD } });
  assert.equal(setup.status, 500);
  assert.equal(await readFile(path.join(dir, "house.json"), "utf8"), "{ not json", "the damaged file was not overwritten");
});

// ─── setup ──────────────────────────────────────────────────────────────────

test("setup status says only whether a password is set, how many minds, and the version", async () => {
  const before = await call("GET", "/api/setup/status");
  assert.equal(before.status, 200);
  assert.deepEqual(Object.keys(before.body).sort(), ["codeIssued", "codeNeeded", "minds", "passwordSet", "version"]);
  assert.equal(before.body.passwordSet, false);
  assert.equal(before.body.codeNeeded, true);
  assert.equal(before.body.codeIssued, true);
  assert.equal(before.body.minds, 2);
  assert.match(before.body.version, /^\d+\.\d+\.\d+/);
  await setUp();
  const after = await call("GET", "/api/setup/status");
  assert.deepEqual(after.body, { ...before.body, passwordSet: true, codeNeeded: false, codeIssued: false });
});

test("the house password can be set once, at least 12 characters, and a session comes back with it", async () => {
  const short = await call("POST", "/api/setup/password", { body: { password: "elevenchars" } });
  assert.equal(short.status, 400);
  assert.equal((await call("GET", "/api/setup/status")).body.passwordSet, false);
  const bad = await call("POST", "/api/setup/password", { body: { nope: 1 } });
  assert.equal(bad.status, 400);

  const made = await call("POST", "/api/setup/password", { body: { password: PASSWORD } });
  assert.equal(made.status, 201);
  assert.deepEqual(made.body, { kind: "house" });
  assert.ok(made.token, "setup signs you in");
  assert.deepEqual((await call("GET", "/api/session", { cookie: made.token })).body, { kind: "house" });

  const again = await call("POST", "/api/setup/password", { body: { password: "some other long password" } });
  assert.equal(again.status, 409);
  assert.equal(again.token, undefined);
  // the first password still stands
  assert.equal((await call("POST", "/api/session", { body: { password: PASSWORD } })).status, 200);
});

test("two setups at once make one password", async () => {
  const [a, b] = await Promise.all([
    call("POST", "/api/setup/password", { body: { password: "first long password!" } }),
    call("POST", "/api/setup/password", { body: { password: "second long password" } }),
  ]);
  assert.deepEqual([a.status, b.status].sort(), [201, 409]);
});

test("an env with no house door says so", async () => {
  const bare = makeEnv({ HOUSE: undefined });
  const r = await call("GET", "/api/setup/status", { env: bare });
  assert.equal(r.status, 503);
  assert.equal((await call("POST", "/api/session", { env: bare, body: { password: PASSWORD } })).status, 503);
});

// ─── signing in ─────────────────────────────────────────────────────────────

test("signing in sets the cookie with its flags; https adds Secure", async () => {
  await setUp();
  const plain = await call("POST", "/api/session", { body: { password: PASSWORD } });
  assert.equal(plain.status, 200);
  assert.deepEqual(plain.body, { kind: "house" });
  const flags = plain.setCookie!.split(";").map((s) => s.trim());
  assert.ok(flags[0].startsWith(`${SESSION_COOKIE}=`));
  assert.ok(flags.includes("HttpOnly"));
  assert.ok(flags.includes("SameSite=Strict"));
  assert.ok(flags.includes("Path=/"));
  assert.ok(flags.includes(`Max-Age=${SESSION_MAX_AGE_SECONDS}`));
  assert.equal(SESSION_MAX_AGE_SECONDS, 30 * 24 * 60 * 60);
  assert.ok(!flags.includes("Secure"));
  const secure = await call("POST", "/api/session", { body: { password: PASSWORD }, https: true });
  assert.ok(secure.setCookie!.split(";").map((s) => s.trim()).includes("Secure"));
  assert.ok(!plain.setCookie!.includes(PASSWORD));
});

test("the token is a signed payload of kind, issued, expiry and epoch", async () => {
  await setUp();
  const token = await signIn();
  const [payload, signature] = token.split(".");
  assert.ok(signature);
  const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  assert.equal(claims.kind, "house");
  assert.equal(claims.iat, Math.floor(clock.ms / 1000));
  assert.equal(claims.exp, claims.iat + SESSION_MAX_AGE_SECONDS);
  assert.equal(claims.epoch, 0);
  assert.deepEqual(Object.keys(claims).sort(), ["epoch", "exp", "iat", "kind", "v"]);
  // altering the payload, or the signature, ends it
  const forged = Buffer.from(JSON.stringify({ ...claims, exp: claims.exp + 9999 })).toString("base64url");
  assert.equal((await call("GET", "/api/session", { cookie: `${forged}.${signature}` })).status, 401);
  assert.equal((await call("GET", "/api/session", { cookie: `${payload}.${signature.slice(0, -2)}AA` })).status, 401);
  assert.equal((await call("GET", "/api/session", { cookie: "garbage" })).status, 401);
});

test("a wrong password is 401 and one plain sentence; no password yet is 409", async () => {
  const early = await call("POST", "/api/session", { body: { password: PASSWORD } });
  assert.equal(early.status, 409);
  await setUp();
  const wrong = await call("POST", "/api/session", { body: { password: "not the password" } });
  assert.equal(wrong.status, 401);
  assert.equal(typeof wrong.body.error, "string");
  assert.equal(wrong.setCookie, null);
  assert.equal((await call("POST", "/api/session", { body: {} })).status, 400);
  assert.equal((await call("GET", "/api/session")).status, 401);
});

test("five wrong tries in a minute, then 429 with when to try again; per address; a minute later it opens", async () => {
  await setUp();
  for (let i = 0; i < 5; i += 1) {
    assert.equal((await call("POST", "/api/session", { body: { password: `wrong ${i}` } })).status, 401);
  }
  const blocked = await call("POST", "/api/session", { body: { password: PASSWORD } });
  assert.equal(blocked.status, 429, "even the right password waits");
  assert.equal(blocked.body.retry_after_seconds, 60);
  assert.equal(blocked.headers.get("retry-after"), "60");
  assert.match(blocked.body.error, /60 seconds/);
  assert.equal(blocked.setCookie, null);
  // the mind door shares the count
  assert.equal((await call("POST", "/api/session/mind", { body: { mind: "corin", key: CORIN_KEY } })).status, 429);
  // someone else, elsewhere, is not held back
  assert.equal((await call("POST", "/api/session", { body: { password: PASSWORD }, client: "10.0.0.2" })).status, 200);
  clock.ms += 30_000;
  assert.equal((await call("POST", "/api/session", { body: { password: PASSWORD } })).body.retry_after_seconds, 30);
  clock.ms += 31_000;
  assert.equal((await call("POST", "/api/session", { body: { password: PASSWORD } })).status, 200);
});

test("a good sign-in clears the count of bad tries", async () => {
  await setUp();
  for (let i = 0; i < 4; i += 1) await call("POST", "/api/session", { body: { password: "wrong" } });
  assert.equal((await call("POST", "/api/session", { body: { password: PASSWORD } })).status, 200);
  for (let i = 0; i < 4; i += 1) assert.equal((await call("POST", "/api/session", { body: { password: "wrong" } })).status, 401);
});

// ─── expiry, epoch ──────────────────────────────────────────────────────────

test("a session ends after thirty days", async () => {
  await setUp();
  const token = await signIn();
  clock.ms += (SESSION_MAX_AGE_SECONDS - 60) * 1000;
  assert.equal((await call("GET", "/api/session", { cookie: token })).status, 200);
  clock.ms += 120 * 1000;
  assert.equal((await call("GET", "/api/session", { cookie: token })).status, 401);
});

test("sign out clears the cookie; sign out everywhere ends every session, the caller's too", async () => {
  await setUp();
  const a = await signIn();
  const b = await signIn();
  const out = await call("DELETE", "/api/session", { cookie: a, headers: CSRF });
  assert.equal(out.status, 200);
  assert.match(out.setCookie!, /Max-Age=0/);
  assert.match(out.setCookie!, new RegExp(`^${SESSION_COOKIE}=;`));

  const noHeader = await call("POST", "/api/session/everywhere", { cookie: b });
  assert.equal(noHeader.status, 403, "a cookie change needs the header");
  assert.equal((await call("GET", "/api/session", { cookie: b })).status, 200, "and nothing happened");

  assert.equal((await call("POST", "/api/session/everywhere")).status, 401);
  const everywhere = await call("POST", "/api/session/everywhere", { cookie: b, headers: CSRF });
  assert.equal(everywhere.status, 200);
  assert.match(everywhere.setCookie!, /Max-Age=0/);
  assert.equal((await call("GET", "/api/session", { cookie: a })).status, 401);
  assert.equal((await call("GET", "/api/session", { cookie: b })).status, 401);
  // a fresh sign-in works, under the new epoch
  assert.equal((await call("GET", "/api/session", { cookie: await signIn() })).status, 200);
});

test("changing the password needs the old one, ends every other session, and renews this one", async () => {
  await setUp();
  const a = await signIn();
  const b = await signIn();
  const change = (body: unknown, cookie = a, headers: Record<string, string> = CSRF) =>
    call("POST", "/api/session/password", { cookie, headers, body });

  assert.equal((await change({ oldPassword: PASSWORD, newPassword: NEW_PASSWORD }, a, {})).status, 403, "needs the header");
  assert.equal((await call("POST", "/api/session/password", { body: { oldPassword: PASSWORD, newPassword: NEW_PASSWORD } })).status, 401);
  // A wrong old password is 403 with its own sentence and a stable code; 401 stays for "not signed in" (just above), so a
  // dashboard can sign out on one and show the sentence on the other.
  const wrongOld = await change({ oldPassword: "wrong wrong wrong", newPassword: NEW_PASSWORD });
  assert.equal(wrongOld.status, 403);
  assert.match(String((wrongOld.body as { error?: string } | null)?.error), /not the house password/);
  assert.equal((wrongOld.body as { code?: string } | null)?.code, "wrong_password");
  assert.equal((await call("GET", "/api/session", { cookie: a })).status, 200, "a wrong old password does not end the session");
  assert.equal((await change({ oldPassword: PASSWORD, newPassword: "short" })).status, 400);
  assert.equal((await call("POST", "/api/session", { body: { password: PASSWORD } })).status, 200, "nothing changed yet");

  const done = await change({ oldPassword: PASSWORD, newPassword: NEW_PASSWORD });
  assert.equal(done.status, 200);
  assert.ok(done.token, "this device is renewed");
  assert.equal((await call("GET", "/api/session", { cookie: done.token })).status, 200);
  assert.equal((await call("GET", "/api/session", { cookie: a })).status, 401);
  assert.equal((await call("GET", "/api/session", { cookie: b })).status, 401);
  assert.equal((await call("POST", "/api/session", { body: { password: PASSWORD } })).status, 401);
  assert.equal((await call("POST", "/api/session", { body: { password: NEW_PASSWORD } })).status, 200);
});

// ─── the "I am a mind" door ─────────────────────────────────────────────────

test("a mind signs in with its own key and is that one mind", async () => {
  const token = await mindSignIn("linnet", LINNET_KEY);
  assert.deepEqual((await call("GET", "/api/session", { cookie: token })).body, { kind: "mind", mind: "linnet" });
  const corin = await mindSignIn("CORIN", CORIN_KEY);
  assert.deepEqual((await call("GET", "/api/session", { cookie: corin })).body, { kind: "mind", mind: "corin" });

  // the key is the key of the mind named, and no other; and unknown minds fail the same way
  const crossed = await call("POST", "/api/session/mind", { body: { mind: "linnet", key: CORIN_KEY } });
  const unknown = await call("POST", "/api/session/mind", { body: { mind: "nobody", key: LINNET_KEY } });
  const wrong = await call("POST", "/api/session/mind", { body: { mind: "linnet", key: "nope" } });
  for (const r of [crossed, unknown, wrong]) {
    assert.equal(r.status, 401);
    assert.equal(r.setCookie, null);
  }
  assert.equal(crossed.text, unknown.text);
  assert.equal(crossed.text, wrong.text);
  assert.equal((await call("POST", "/api/session/mind", { body: { mind: "linnet" } })).status, 400);
});

test("a mind session reads its own mind's read routes and only those", async () => {
  const linnet = await mindSignIn("linnet", LINNET_KEY);
  const corin = await mindSignIn("corin", CORIN_KEY);
  assert.deepEqual((await call("GET", "/api/compass", { cookie: linnet })).body, { reached: "LINNET" });
  assert.deepEqual((await call("GET", "/api/bonds", { cookie: corin })).body, { reached: "CORIN" });

  // nothing house-wide
  assert.equal((await call("GET", "/api/admin/pride/nope", { cookie: linnet })).status, 401);
  assert.equal((await call("GET", "/api/admin/pride/tenants", { cookie: corin })).status, 401);
  assert.equal((await call("POST", "/api/session/everywhere", { cookie: linnet, headers: CSRF })).status, 403);
  assert.equal(
    (await call("POST", "/api/session/password", { cookie: linnet, headers: CSRF, body: { oldPassword: "x", newPassword: "y" } })).status,
    403,
  );
  // no writes, with or without the header
  for (const headers of [CSRF, {}]) {
    const write = await call("POST", "/api/entities", { cookie: linnet, headers, body: { name: "x" } });
    assert.equal(write.status, 403);
    assert.equal(write.body.wrote, undefined);
  }
  assert.equal((await call("DELETE", "/api/entities/1", { cookie: linnet, headers: CSRF })).status, 403);
  assert.equal((await call("POST", "/api/process", { cookie: linnet, headers: CSRF })).status, 403);
  // not the mcp door
  assert.equal((await call("POST", "/mcp", { cookie: linnet, headers: CSRF, body: { jsonrpc: "2.0", id: 1, method: "ping" } })).status, 401);
});

test("a mind session cannot be turned into another mind's", async () => {
  await setUp();
  const linnet = await mindSignIn("linnet", LINNET_KEY);
  const [payload, signature] = linnet.split(".");
  const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  const forged = Buffer.from(JSON.stringify({ ...claims, mind: "CORIN" })).toString("base64url");
  assert.equal((await call("GET", "/api/compass", { cookie: `${forged}.${signature}` })).status, 401);
  // a house session is not a mind's key either: the house reaches a mind through the admin plane
  assert.equal((await call("GET", "/api/compass", { cookie: await signIn() })).status, 401);
});

test("a mind session ends when that mind's key changes, and with the epoch", async () => {
  await setUp();
  const linnet = await mindSignIn("linnet", LINNET_KEY);
  assert.equal((await call("GET", "/api/compass", { cookie: linnet })).status, 200);
  const rotated = makeEnv({ LINNET_MIND_API_KEY: "linnet-has-a-new-key" });
  assert.equal((await call("GET", "/api/compass", { cookie: linnet, env: rotated })).status, 401);
  assert.equal((await call("GET", "/api/session", { cookie: linnet, env: rotated })).status, 401);

  const house1 = await signIn();
  await call("POST", "/api/session/everywhere", { cookie: house1, headers: CSRF });
  assert.equal((await call("GET", "/api/compass", { cookie: linnet })).status, 401);
});

// ─── the house on the admin plane; the header for cookie writes ─────────────

test("a house session goes wherever the admin key goes, and a cookie change needs X-Teiresias: 1", async () => {
  await setUp();
  const cookie = await signIn();
  assert.equal((await call("GET", "/api/admin/pride/nope")).status, 401);
  assert.equal((await call("GET", "/api/admin/pride/nope", { cookie })).status, 404, "past the gate");
  // writes by cookie
  assert.equal((await call("POST", "/api/admin/pride/nope", { cookie })).status, 403);
  assert.equal((await call("POST", "/api/admin/pride/nope", { cookie, headers: CSRF })).status, 404);
  assert.equal((await call("POST", "/api/admin/pride/nope", { cookie, headers: { "X-Teiresias": "0" } })).status, 403);
  // the admin key as before, no header asked of it
  assert.equal((await call("POST", "/api/admin/pride/nope", { bearer: ADMIN_KEY })).status, 404);
  assert.equal((await call("GET", "/api/admin/pride/nope", { bearer: "wrong" })).status, 401);
  // a wrong key is not rescued by a cookie in the same request
  assert.equal((await call("GET", "/api/admin/pride/nope", { bearer: "wrong", cookie })).status, 401);
  // and the admin key still fails closed when none is configured; the house session still works
  const noAdmin = makeEnv({ ADMIN_KEY: undefined });
  assert.equal((await call("GET", "/api/admin/pride/nope", { bearer: "anything", env: noAdmin })).status, 401);
  assert.equal((await call("GET", "/api/admin/pride/nope", { cookie, env: noAdmin })).status, 404);
});

test("bearer keys work as they did, with no header asked of them", async () => {
  // a mind's key reads and writes, for either mind
  assert.deepEqual((await call("GET", "/api/compass", { bearer: CORIN_KEY })).body, { reached: "CORIN" });
  assert.deepEqual((await call("GET", "/api/compass", { bearer: LINNET_KEY })).body, { reached: "LINNET" });
  // (PUT, not POST: a POST that creates a row takes a write receipt, which needs a database)
  const write = await call("PUT", "/api/entities/1", { bearer: LINNET_KEY, body: { name: "x" } });
  assert.equal(write.status, 200);
  assert.deepEqual(write.body, { wrote: "PUT", reached: "LINNET" });
  assert.equal((await call("POST", "/api/process", { bearer: CORIN_KEY })).status, 200);
  assert.equal((await call("POST", "/mcp", { bearer: CORIN_KEY, body: { jsonrpc: "2.0", id: 1, method: "ping" } })).status, 200);
  assert.equal((await call("GET", "/api/compass")).status, 401);
  assert.equal((await call("GET", "/api/compass", { bearer: "wrong" })).status, 401);
  // a mind's cookie does not rescue a wrong key
  const linnet = await mindSignIn("linnet", LINNET_KEY);
  assert.equal((await call("GET", "/api/compass", { bearer: "wrong", cookie: linnet })).status, 401);
  // the admin key is not a mind's key
  assert.equal((await call("GET", "/api/compass", { bearer: ADMIN_KEY })).status, 401);
});

test("the Basic-auth client id comes from MCP_BASIC_CLIENT_ID, and is teiresias when unset", async () => {
  const basic = (id: string, e: Env) =>
    call("POST", "/mcp", {
      env: e,
      headers: { Authorization: `Basic ${Buffer.from(`${id}:${CORIN_KEY}`).toString("base64")}` },
      body: { jsonrpc: "2.0", id: 1, method: "ping" },
    });
  assert.equal((await basic("teiresias", env)).status, 200);
  assert.equal((await basic("legacy-mind", env)).status, 401, "the old default is not kept");
  assert.equal((await basic("other-house", env)).status, 401);
  const renamed = makeEnv({ MCP_BASIC_CLIENT_ID: " other-house " });
  assert.equal((await basic("other-house", renamed)).status, 200);
  assert.equal((await basic("teiresias", renamed)).status, 401);
});

// ─── nothing secret is said ─────────────────────────────────────────────────

test("no password, hash, secret or key is in any response or any log line", async () => {
  const outputs: string[] = [];
  const keep = (r: { text: string; headers: Headers }) => {
    outputs.push(r.text);
    r.headers.forEach((value, name) => {
      if (name !== "set-cookie") outputs.push(`${name}: ${value}`);
    });
  };
  keep(await call("GET", "/api/setup/status"));
  keep(await call("POST", "/api/setup/password", { body: { password: PASSWORD } }));
  const cookie = await signIn();
  keep(await call("POST", "/api/session", { body: { password: "wrong password!" } }));
  keep(await call("GET", "/api/session", { cookie }));
  keep(await call("POST", "/api/session/mind", { body: { mind: "linnet", key: LINNET_KEY } }));
  keep(await call("POST", "/api/session/mind", { body: { mind: "linnet", key: "a-wrong-key" } }));
  keep(await call("POST", "/api/session/password", { cookie, headers: CSRF, body: { oldPassword: PASSWORD, newPassword: NEW_PASSWORD } }));
  keep(await call("POST", "/api/session/everywhere", { cookie, headers: CSRF }));
  for (let i = 0; i < 6; i += 1) keep(await call("POST", "/api/session", { body: { password: "wrong password!" }, client: "10.9.9.9" }));

  const file = JSON.parse(await readFile(path.join(dir, "house.json"), "utf8"));
  const secrets = [PASSWORD, NEW_PASSWORD, "wrong password!", "a-wrong-key", CORIN_KEY, LINNET_KEY, ADMIN_KEY, file.password.hash, file.password.salt, file.secret];
  for (const text of [...outputs, ...logs]) {
    for (const secret of secrets) assert.ok(!text.includes(secret), `a secret appeared in: ${text.slice(0, 120)}`);
  }
  // a damaged store logs its class and nothing of the file
  await writeFile(path.join(dir, "house.json"), `{"password": "${PASSWORD}"`);
  const before = logs.length;
  await call("GET", "/api/setup/status");
  assert.ok(logs.length > before, "the failure is logged");
  for (const line of logs.slice(before)) assert.ok(!line.includes(PASSWORD) && !line.includes(dir), line);
});

// ─── the server: who is calling, and whether it was https ───────────────────

test("the server sets the caller's address itself; a client's own header and forwarding headers do not count unless the proxy is trusted", async () => {
  const seen: Array<{ address: string | null; protocol: string }> = [];
  const probe = {
    async fetch(request: Request): Promise<Response> {
      seen.push({ address: request.headers.get(CLIENT_ADDRESS_HEADER), protocol: new URL(request.url).protocol });
      return json({});
    },
  };
  const ask = async (options: { trustProxy: boolean }, headers: Record<string, string>) => {
    const server = createLocalMindServer(probe, {} as Env, options);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/session`, { headers });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    return seen[seen.length - 1];
  };
  const spoof = { [CLIENT_ADDRESS_HEADER]: "6.6.6.6", "X-Forwarded-For": "7.7.7.7, 5.5.5.5", "X-Forwarded-Proto": "https" };

  const direct = await ask({ trustProxy: false }, spoof);
  assert.match(direct.address!, /^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/);
  assert.equal(direct.protocol, "http:");
  const proxied = await ask({ trustProxy: true }, spoof);
  assert.equal(proxied.address, "5.5.5.5", "the proxy's own entry, the last, not what the client put first");
  assert.equal(proxied.protocol, "https:");
  const trustedButBare = await ask({ trustProxy: true }, { [CLIENT_ADDRESS_HEADER]: "6.6.6.6" });
  assert.notEqual(trustedButBare.address, "6.6.6.6");
});

test("the local server has the door: setup, sign in, who am I, over real HTTP with the real env", async () => {
  const config = parseLocalRuntimeConfig({
    LOCAL_MIND_DATA_DIR: dir,
    BASE_MIND_SLUG: "CORIN",
    MIND_CORIN_DATABASE: "mind_corin",
    MIND_CORIN_USER: "mind_corin_app",
    MIND_CORIN_PASSWORD: "test-password",
    MIND_API_KEY: CORIN_KEY,
    LOCAL_MIND_TRUST_PROXY: "1",
  });
  assert.equal(config.trustProxy, true);
  assert.equal(parseLocalRuntimeConfig({ ...process.env, LOCAL_MIND_DATA_DIR: dir, BASE_MIND_SLUG: "CORIN", MIND_CORIN_DATABASE: "a", MIND_CORIN_USER: "b", MIND_CORIN_PASSWORD: "c", MIND_API_KEY: "k" }).trustProxy, false);
  const realEnv = buildLocalEnv(config, { MCP_BASIC_CLIENT_ID: "my-house" });
  assert.equal(realEnv.MCP_BASIC_CLIENT_ID, "my-house");
  const server = createLocalMindServer(worker, realEnv, { trustProxy: true });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const status = (await (await fetch(`${base}/api/setup/status`)).json()) as object;
    assert.deepEqual({ ...status, version: "x" }, { passwordSet: false, minds: 1, version: "x", codeNeeded: true, codeIssued: true });
    // Claimed over HTTP with the code the terminal shows.
    const made = await fetch(`${base}/api/setup/password`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-Proto": "https", "X-Teiresias": "1" },
      body: JSON.stringify({ password: PASSWORD, code: realEnv.HOUSE!.setupCode.reveal()!.code }),
    });
    assert.equal(made.status, 201);
    const cookie = made.headers.get("set-cookie")!;
    assert.match(cookie, /; Secure/, "behind a trusted https proxy the cookie is Secure");
    const me = await fetch(`${base}/api/session`, { headers: { Cookie: cookie.split(";")[0] } });
    assert.deepEqual(await me.json(), { kind: "house" });
    assert.equal((await readdir(dir)).includes("house.json"), true);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

// ─── a burst of tries ───────────────────────────────────────────────────────

test("a try is counted before the check, so a burst cannot all pass the limit", () => {
  const limiter = new AttemptLimiter(() => clock.ms);
  const results = Array.from({ length: 20 }, () => limiter.attempt("a"));
  assert.equal(results.filter((wait) => wait === 0).length, 5);
  assert.ok(results.slice(5).every((wait) => wait === 60));
  limiter.clear("a");
  assert.equal(limiter.attempt("a"), 0);
  const gate = new ConcurrencyGate(2, 3);
  const a = gate.acquire("x");
  const b = gate.acquire("x");
  assert.ok(a && b);
  assert.equal(gate.acquire("x"), null, "two at once for one address");
  const c = gate.acquire("y");
  assert.ok(c);
  assert.equal(gate.acquire("z"), null, "three at once in all");
  a!();
  a!();
  assert.ok(gate.acquire("z"), "a slot given back once is one slot");
});

test("twenty simultaneous wrong passwords: a few are checked, none past five, the rest are told to wait", async () => {
  await setUp();
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const crypto = require("node:crypto") as typeof import("node:crypto");
  const real = crypto.scrypt;
  let checks = 0;
  const spy = mock.method(crypto, "scrypt", ((...args: unknown[]) => {
    checks += 1;
    return (real as (...a: unknown[]) => void)(...args);
  }) as never);
  try {
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) => call("POST", "/api/session", { body: { password: `wrong password ${i}` } })),
    );
    const statuses = results.map((r) => r.status);
    assert.ok(statuses.every((s) => s === 401 || s === 429), statuses.join());
    assert.ok(statuses.filter((s) => s === 401).length >= 1);
    assert.ok(statuses.filter((s) => s === 401).length <= 5);
    assert.ok(statuses.filter((s) => s === 429).length >= 15);
    assert.ok(checks >= 1 && checks <= 5, `${checks} password checks ran`);
    for (const r of results.filter((x) => x.status === 429)) assert.ok(r.body.retry_after_seconds >= 1);
  } finally {
    spy.mock.restore();
  }
  // nothing was left held: after the wait, the right password signs in
  clock.ms += 61_000;
  assert.equal((await call("POST", "/api/session", { body: { password: PASSWORD } })).status, 200);
});

test("many addresses at once cannot make the server run many password checks at once", async () => {
  await setUp();
  const results = await Promise.all(
    Array.from({ length: 12 }, (_, i) => call("POST", "/api/session", { body: { password: "wrong password!" }, client: `10.1.0.${i}` })),
  );
  const checked = results.filter((r) => r.status === 401).length;
  assert.ok(checked >= 1 && checked <= 4, `${checked} were checked`);
  assert.equal(results.filter((r) => r.status === 429).length, 12 - checked);
  // and the doors are open again once they are done
  assert.equal((await call("POST", "/api/session", { body: { password: PASSWORD }, client: "10.2.0.1" })).status, 200);
});

test("a login password over 512 characters is refused unchecked; a new password may not be the old one", async () => {
  await setUp();
  const long = await call("POST", "/api/session", { body: { password: "x".repeat(513) } });
  assert.equal(long.status, 400);
  const cookie = await signIn();
  const same = await call("POST", "/api/session/password", {
    cookie, headers: CSRF, body: { oldPassword: PASSWORD, newPassword: PASSWORD },
  });
  assert.equal(same.status, 400);
  assert.equal((await call("GET", "/api/session", { cookie })).status, 200, "nothing was changed or revoked");
  const tooLong = await call("POST", "/api/session/password", {
    cookie, headers: CSRF, body: { oldPassword: "x".repeat(513), newPassword: NEW_PASSWORD },
  });
  assert.equal(tooLong.status, 400);
});

// ─── the name a request is made to; the header at the doors ─────────────────

test("sign-in answers only to loopback names and the ones listed, so a rebinding page is refused", async () => {
  for (const host of ["evil.example", "evil.example:8797", "127.0.0.1.evil.example", "10.0.0.5:8797"]) {
    const status = await call("GET", "/api/setup/status", { host });
    assert.equal(status.status, 403, host);
    const setup = await call("POST", "/api/setup/password", { host, body: { password: PASSWORD } });
    assert.equal(setup.status, 403, host);
    assert.equal(setup.setCookie, null);
  }
  assert.equal(house.store.passwordSet(), false, "a rebinding page set no password");
  for (const host of ["localhost", "localhost:8797", "127.0.0.1", "127.0.0.1:1", "[::1]", "[::1]:9", "LOCALHOST:3000"]) {
    assert.equal((await call("GET", "/api/setup/status", { host })).status, 200, host);
  }

  const cookie = await setUp();
  // a cookie is not honoured under a foreign name, on the door or anywhere else
  assert.equal((await call("GET", "/api/session", { cookie, host: "evil.example" })).status, 403);
  assert.equal((await call("GET", "/api/admin/pride/nope", { cookie, host: "evil.example" })).status, 401);
  assert.equal((await call("GET", "/api/admin/pride/nope", { cookie })).status, 404);
  const linnet = await mindSignIn("linnet", LINNET_KEY);
  assert.equal((await call("GET", "/api/compass", { cookie: linnet, host: "evil.example" })).status, 401);
  // a key is not affected
  assert.equal((await call("GET", "/api/admin/pride/nope", { bearer: ADMIN_KEY, host: "evil.example" })).status, 404);
  assert.deepEqual((await call("GET", "/api/compass", { bearer: LINNET_KEY, host: "evil.example" })).body, { reached: "LINNET" });

  // a name added in LOCAL_MIND_ALLOWED_HOSTS, by name or name:port
  const listed = makeEnv({ LOCAL_MIND_ALLOWED_HOSTS: " Mind.example.org , nas.lan:8797 " });
  for (const host of ["mind.example.org", "mind.example.org:443", "nas.lan:8797"]) {
    assert.equal((await call("GET", "/api/session", { cookie, host, env: listed })).status, 200, host);
  }
  assert.equal((await call("GET", "/api/session", { cookie, host: "nas.lan:9999", env: listed })).status, 403);
  assert.equal((await call("GET", "/api/session", { cookie, host: "other.example.org", env: listed })).status, 403);
});

test("setup, sign-in and the mind door must carry X-Teiresias: 1, and a refusal for lack of it costs no try", async () => {
  const noHeader = { noCsrf: true };
  const setup = await call("POST", "/api/setup/password", { ...noHeader, body: { password: PASSWORD } });
  assert.equal(setup.status, 403);
  assert.equal(house.store.passwordSet(), false);
  await setUp();
  for (let i = 0; i < 8; i += 1) {
    const r = await call("POST", "/api/session", { ...noHeader, body: { password: "wrong password!" } });
    assert.equal(r.status, 403);
    assert.equal(r.setCookie, null);
  }
  assert.equal((await call("POST", "/api/session/mind", { ...noHeader, body: { mind: "linnet", key: LINNET_KEY } })).status, 403);
  // eight refusals later the limit is untouched
  assert.equal((await call("POST", "/api/session", { body: { password: PASSWORD } })).status, 200);
  assert.equal((await call("POST", "/api/session/mind", { body: { mind: "linnet", key: LINNET_KEY } })).status, 200);
});

test("a damaged house file is logged once, as a class, when it makes sessions fail closed", async () => {
  await setUp();
  const cookie = await signIn();
  await writeFile(path.join(dir, "house.json"), "{ damaged");
  const before = logs.length;
  for (let i = 0; i < 3; i += 1) assert.equal((await call("GET", "/api/admin/pride/nope", { cookie })).status, 401);
  const said = logs.slice(before).filter((line) => line.includes("[house]"));
  assert.equal(said.length, 1);
  assert.ok(!said[0].includes(dir));
});

// ─── the server: cookies and static files ───────────────────────────────────

test("the server forwards every Set-Cookie, not only the last", async () => {
  const probe = {
    async fetch(): Promise<Response> {
      const headers = new Headers();
      headers.append("Set-Cookie", "a=1; Path=/");
      headers.append("Set-Cookie", "b=2; Path=/");
      return new Response("{}", { headers });
    },
  };
  const server = createLocalMindServer(probe, {} as Env);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/x`);
    assert.deepEqual((response.headers as Headers & { getSetCookie(): string[] }).getSetCookie(), ["a=1; Path=/", "b=2; Path=/"]);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("static files never include the house file or anything dot-named, even if the assets directory is the data directory", async () => {
  await setUp();
  await writeFile(path.join(dir, "index.html"), "<h1>Observatory</h1>");
  await writeFile(path.join(dir, ".env"), "ADMIN_KEY=secret-in-a-dotfile");
  await writeFile(path.join(dir, "house.json.abc123.tmp"), "{}");
  const server = createLocalMindServer({ async fetch() { return json({ worker: true }); } }, {} as Env, { assetsDir: dir });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    for (const route of ["/house.json", "/House.JSON", "/house%2Ejson", "/house.json.abc123.tmp", "/.env", "/%2eenv", "/sub/.secret"]) {
      const response = await fetch(`${base}${route}`);
      const text = await response.text();
      assert.equal(response.status, 404, route);
      assert.ok(!text.includes("secret") && !text.includes("scrypt"), route);
    }
    const home = await fetch(`${base}/`);
    assert.equal(home.status, 200);
    assert.match(await home.text(), /Observatory/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("tries are counted by client, an IPv6 client by its /64, and there is a house-wide budget besides", async () => {
  const { addressKey } = await import("../src/house/session");
  assert.equal(addressKey("2001:db8:1:2:3:4:5:6"), "2001:db8:1:2::/64");
  assert.equal(addressKey("2001:db8:1:2::9"), "2001:db8:1:2::/64");
  assert.equal(addressKey("[2001:db8::1]"), "2001:db8:0:0::/64");
  assert.equal(addressKey("::ffff:10.1.2.3"), "10.1.2.3");
  assert.equal(addressKey("10.0.0.1"), "10.0.0.1");
  assert.equal(addressKey("unknown"), "unknown");

  const clock = { ms: 0 };
  const limiter = new AttemptLimiter(() => clock.ms, 5, 60_000, 10_000, 12);
  for (let i = 0; i < 5; i++) assert.equal(limiter.attempt(`2001:db8:1:2::${i + 1}`), 0);
  assert.ok(limiter.attempt("2001:db8:1:2::ffff") > 0, "another address in the same /64 has no fresh tries");
  assert.equal(limiter.attempt("2001:db8:9:9::1"), 0, "another /64 does");
  for (let i = 0; i < 6; i++) assert.equal(limiter.attempt(`10.0.0.${i + 1}`), 0);
  assert.ok(limiter.attempt("10.0.1.1") > 0, "the house-wide budget of 12 is spent, whoever asks");
  limiter.clear("10.0.0.1");
  assert.equal(limiter.attempt("10.0.1.1"), 0, "a success gives that client's tries back to the house too");
  clock.ms = 61_000;
  assert.equal(limiter.attempt("2001:db8:1:2::1"), 0, "a window later, all is forgiven");
});

test("the house file is read once while it is unchanged, and a change on disk is seen", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "house-cache-"));
  try {
    const store = new HouseStore(dir, { N: 1024, r: 8, p: 1, keylen: 64 });
    const secret = store.secret();
    const first = store.epoch();
    assert.equal(store.epoch(), first);
    assert.deepEqual(store.secretIfAny(), secret);
    store.bumpEpoch();
    assert.equal(store.epoch(), first + 1, "a write is seen at once");
    const file = path.join(dir, "house.json");
    const onDisk = JSON.parse(await readFile(file, "utf8"));
    await writeFile(file, JSON.stringify({ ...onDisk, epoch: 41 }, null, 2));
    assert.equal(store.epoch(), 41, "a change by hand is seen on the next read");
    await rm(file);
    assert.equal(store.epoch(), 0, "deleting the file is the recovery, as before");
    await writeFile(file, "{ not json");
    assert.throws(() => store.epoch(), HouseStoreError);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
