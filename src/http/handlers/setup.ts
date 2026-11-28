// The first-run guide's server side: /api/admin/setup and what is under it.
//
//   GET  /api/admin/setup                    where the guide has got to, from the server's own state, so a reload or a
//                                            closed tab lands on the right step (nothing is kept in the browser)
//   GET  /api/admin/setup/database           the database checks of step 3, read-only
//   PUT  /api/admin/setup/cloudflare         step 4: save a Cloudflare account into the settings file
//   POST /api/admin/setup/cloudflare/test    step 4: one real, cheap call to Workers AI with what was typed (or saved)
//   POST /api/admin/setup/progress           note that Cloudflare was skipped, the switches were looked at, or the guide is over
//
// Reached only through the router's admin gate (the admin key, or a signed-in house session that carries
// X-Teiresias: 1 for a change). No response carries the Cloudflare token, a password, a secret or a hash. What the
// guide does to a mind (its details, its switches, its connector) goes through the routes of src/http/handlers/minds.ts,
// which write the audit log; nothing here touches a memory.
import { dbOf } from "../../db";
import { readMigrationFiles } from "../../db/migrate";
import { isAuthorizedAdminRequest } from "../auth";
import { jsonResponse } from "../response";
import { SettingsFileError, changeSettings, readSettings } from "../../install/settings-file";
import { createRestWorkersAi } from "../../local/workers-ai";
import { baseSlugOf } from "../../minds/names";
import { PROGRESS_MARKS, type ProgressMark } from "../../house/setup-progress";
import { errClass } from "../../shared/err-class";
import { GEMMA2_EMBEDDING_MODEL } from "../../shared/embedding-models";
import { APP_VERSION } from "../../shared/constants";
import type { Env } from "../../types";
import * as say from "../../voice/setup";

const BODY_LIMIT = 10_000;

/** Whether a path belongs to the first-run guide; the router asks. */
export function isSetupAdminPath(pathname: string): boolean {
  const path = pathname.replace(/\/+$/, "");
  return path === "/api/admin/setup" || path.startsWith("/api/admin/setup/");
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const reply = (status: number, body: unknown): Response => jsonResponse(body, status);
const sentence = (status: number, text: string): Response => reply(status, { error: text });

async function bodyOf(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const text = await request.text();
    if (text.length > BODY_LIMIT) return null;
    const parsed: unknown = JSON.parse(text);
    return isObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

// ─── Where the guide has got to ─────────────────────────────────────────────

export type GuideStep = "database" | "cloudflare" | "mind" | "consent" | "connect" | "done";

/** What the server knows that decides the step; every one of these is read from the house's own state. */
export interface GuideFacts {
  cloudflareConfigured: boolean;
  cloudflareSkipped: boolean;
  /** The first mind has been given its details. */
  detailed: boolean;
  consentReviewed: boolean;
  /** Live connectors of the first mind. */
  connectors: number;
  /** The person finished, or chose to leave the rest for later. */
  finished: boolean;
}

/**
 * The step to resume at. The password (step 2) is behind the person by the time any of this is asked. The database
 * check (step 3) has nothing to remember, so a person who has done nothing since the password goes back to it; once
 * Cloudflare is settled one way or the other, to the mind; once the mind has its details, to the switches; once the
 * switches were looked at, to connecting an app; and when an app is connected, or they have finished, the guide is over.
 */
export function resumeStep(f: GuideFacts): GuideStep {
  if (f.finished) return "done";
  if (!f.detailed) return f.cloudflareConfigured || f.cloudflareSkipped ? "mind" : "database";
  if (!f.consentReviewed) return "consent";
  if (f.connectors === 0) return "connect";
  return "done";
}

// ─── The routes ─────────────────────────────────────────────────────────────

export async function handleSetupAdmin(request: Request, env: Env): Promise<Response> {
  if (!env.HOUSE || !env.MINDS) return sentence(503, say.SETUP_NOT_ON_THIS_SERVER);
  try {
    return await route(request, env);
  } catch (error) {
    console.error(`[setup] ${request.method} failed (${errClass(error)})`);
    return sentence(500, say.SETUP_FAILED);
  }
}

async function route(request: Request, env: Env): Promise<Response> {
  const parts = new URL(request.url).pathname.split("/").filter(Boolean); // ["api","admin","setup",...]
  const rest = parts.slice(3);
  const method = request.method;
  const notThat = (): Response => sentence(405, say.SETUP_METHOD_NOT_ALLOWED);

  if (rest.length === 0) return method === "GET" ? state(env) : notThat();
  if (rest.length === 1 && rest[0] === "database") return method === "GET" ? databaseChecks(env) : notThat();
  if (rest.length === 1 && rest[0] === "progress") return method === "POST" ? markProgress(request, env) : notThat();
  if (rest[0] === "cloudflare") {
    if (rest.length === 1) return method === "PUT" ? saveCloudflare(request, env) : notThat();
    if (rest.length === 2 && rest[1] === "test") return method === "POST" ? testCloudflare(request, env) : notThat();
  }
  return sentence(404, say.SETUP_UNKNOWN_ROUTE);
}

async function hasLanded(env: Env): Promise<boolean | null> {
  try {
    return (await dbOf(env).one(`SELECT 1 AS landed FROM landings LIMIT 1`)) != null;
  } catch (error) {
    console.error(`[setup] landings not read (${errClass(error)})`);
    return null;
  }
}

function cloudflareSaved(env: Env): { configured: boolean; canSave: boolean } {
  const settings = readSettings(env.LOCAL_MIND_SETTINGS_FILE);
  if (!settings) return { configured: false, canSave: false };
  return { configured: Boolean(settings.CF_ACCOUNT_ID?.trim() && settings.CF_API_TOKEN?.trim()), canSave: true };
}

async function state(env: Env): Promise<Response> {
  const house = env.HOUSE!;
  const minds = env.MINDS!;
  const progress = house.progress.read();
  const base = minds.base();
  const live = base.connectors.filter((c) => !c.revokedAt);
  const used = live.map((c) => c.lastUsedAt).filter((t): t is string => Boolean(t)).sort();
  const cloudflare = cloudflareSaved(env);
  const facts: GuideFacts = {
    cloudflareConfigured: cloudflare.configured,
    cloudflareSkipped: progress?.cloudflare === "skipped",
    detailed: base.detailedAt !== null,
    consentReviewed: progress?.consentReviewedAt != null,
    connectors: live.length,
    finished: progress?.finishedAt != null,
  };
  return reply(200, {
    version: APP_VERSION,
    // Whether this house has a guide at all, and whether it is still open to the signed-in house.
    guide: progress !== null,
    open: progress !== null && progress.finishedAt === null,
    step: resumeStep(facts),
    cloudflare: { configured: cloudflare.configured, skipped: facts.cloudflareSkipped, canSave: cloudflare.canSave },
    mind: {
      slug: baseSlugOf(env),
      name: env.MIND_NAME?.trim() || null,
      pronouns: env.MIND_PRONOUNS?.trim() || null,
      timezone: env.MIND_TIMEZONE?.trim() || null,
      hue: base.hue,
      with: base.with,
      detailed: facts.detailed,
      landed: await hasLanded(env),
    },
    consentReviewed: facts.consentReviewed,
    connector: { count: live.length, lastUsedAt: used.length ? used[used.length - 1] : null },
    finished: facts.finished,
  });
}

// ─── Step 3: the database ───────────────────────────────────────────────────

interface CheckResult {
  key: keyof typeof say.CHECK_LABELS;
  label: string;
  state: "done" | "warn" | "failed";
  detail: string;
  tookMs: number;
}

async function timed(key: CheckResult["key"], work: () => Promise<{ state: CheckResult["state"]; detail: string }>): Promise<CheckResult> {
  const started = Date.now();
  const result = await work();
  return { key, label: say.CHECK_LABELS[key], ...result, tookMs: Date.now() - started };
}

/** The checks of step 3, all read-only: Postgres answers, pgvector is on, the layout is current, the house's files read. */
async function databaseChecks(env: Env): Promise<Response> {
  const db = dbOf(env);
  const checks: CheckResult[] = [];

  let answered = true;
  checks.push(await timed("postgres", async () => {
    try {
      const row = await db.one<{ v: string }>(`SELECT current_setting('server_version') AS v`);
      return { state: "done", detail: say.POSTGRES_OK(String(row?.v ?? "").split(" ")[0] || "database") };
    } catch (error) {
      answered = false;
      console.error(`[setup] database check: postgres did not answer (${errClass(error)})`);
      return { state: "failed", detail: say.POSTGRES_FAILED };
    }
  }));

  checks.push(await timed("pgvector", async () => {
    if (!answered) return { state: "failed", detail: say.POSTGRES_FAILED };
    try {
      const row = await db.one<{ v: string }>(`SELECT extversion AS v FROM pg_extension WHERE extname = 'vector'`);
      return row ? { state: "done", detail: say.PGVECTOR_OK(String(row.v)) } : { state: "failed", detail: say.PGVECTOR_MISSING };
    } catch (error) {
      console.error(`[setup] database check: pgvector not read (${errClass(error)})`);
      return { state: "failed", detail: say.PGVECTOR_MISSING };
    }
  }));

  checks.push(await timed("migrations", async () => {
    if (!answered) return { state: "failed", detail: say.POSTGRES_FAILED };
    try {
      const files = readMigrationFiles();
      const applied = (await db.many<{ version: string }>(`SELECT version FROM schema_migrations`)).map((r) => r.version);
      const known = new Set(files.map((f) => f.version));
      if (applied.some((v) => !known.has(v))) return { state: "failed", detail: say.MIGRATIONS_AHEAD };
      const waiting = files.filter((f) => !applied.includes(f.version)).length;
      if (waiting > 0) return { state: "warn", detail: say.MIGRATIONS_WAITING(waiting) };
      return { state: "done", detail: say.MIGRATIONS_OK(files.length) };
    } catch (error) {
      console.error(`[setup] database check: migrations not read (${errClass(error)})`);
      return { state: "failed", detail: say.MIGRATIONS_UNREADABLE };
    }
  }));

  checks.push(await timed("records", async () => {
    try {
      env.HOUSE!.store.passwordSet();
      env.MINDS!.strictList();
      return { state: "done", detail: say.RECORDS_OK };
    } catch {
      return { state: "failed", detail: say.RECORDS_FAILED };
    }
  }));

  const minds = env.MINDS!;
  return reply(200, {
    checks,
    ok: checks.every((c) => c.state !== "failed"),
    // Where things are, for the page to show: the home, and the address the database listens on (this computer only).
    dataFolder: minds.dir,
    listening: `${minds.host}:${minds.port}`,
  });
}

// ─── Step 4: Cloudflare ─────────────────────────────────────────────────────

const ACCOUNT_PATTERN = /^[0-9a-f]{32}$/i;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{20,200}$/;

function checkedCloudflare(body: Record<string, unknown>): { accountId: string; apiToken: string } | Response {
  const accountId = typeof body.accountId === "string" ? body.accountId.trim() : "";
  const apiToken = typeof body.apiToken === "string" ? body.apiToken.trim() : "";
  if (!ACCOUNT_PATTERN.test(accountId)) return sentence(400, say.CF_BAD_ACCOUNT);
  if (!TOKEN_PATTERN.test(apiToken)) return sentence(400, say.CF_BAD_TOKEN);
  return { accountId, apiToken };
}

async function saveCloudflare(request: Request, env: Env): Promise<Response> {
  const body = await bodyOf(request);
  if (!body) return sentence(400, say.SETUP_BAD_REQUEST);
  const checked = checkedCloudflare(body);
  if (checked instanceof Response) return checked;
  const file = env.LOCAL_MIND_SETTINGS_FILE;
  if (!file) return sentence(409, say.CF_NOT_KEPT_HERE);
  try {
    changeSettings(file, { CF_ACCOUNT_ID: checked.accountId, CF_API_TOKEN: checked.apiToken });
  } catch (error) {
    console.error(`[setup] the Cloudflare account was not saved (${error instanceof SettingsFileError ? "SettingsFileError" : errClass(error)})`);
    return sentence(500, say.CF_NOT_SAVED);
  }
  // The running server uses it from the next call: every mind's env is made from this one on each request, and the
  // models are asked for when they are needed, so no restart is wanted. (Nothing is sent until a mind's switch is on.)
  Object.assign(env, { WORKERS_AI: createRestWorkersAi({ accountId: checked.accountId, apiToken: checked.apiToken }) });
  env.MINDS!.audit.append({
    who: isAuthorizedAdminRequest(request, env) ? "admin-key" : "house",
    action: "setup.cloudflare",
    slug: null,
    outcome: "ok",
  });
  // The token is never answered back: the page shows "saved" and nothing else.
  return reply(200, { saved: true, restartNeeded: false, message: say.CF_SAVED });
}

/** One real, cheap call: a single short sentence turned into an embedding. Nothing is stored anywhere. */
async function testCloudflare(request: Request, env: Env): Promise<Response> {
  const body = await bodyOf(request);
  if (!body) return sentence(400, say.SETUP_BAD_REQUEST);
  let account: { accountId: string; apiToken: string };
  if (body.accountId === undefined && body.apiToken === undefined) {
    // Nothing typed: test what was saved.
    const saved = readSettings(env.LOCAL_MIND_SETTINGS_FILE);
    const accountId = saved?.CF_ACCOUNT_ID?.trim();
    const apiToken = saved?.CF_API_TOKEN?.trim();
    if (!accountId || !apiToken) return sentence(400, say.CF_NOTHING_TO_TEST);
    account = { accountId, apiToken };
  } else {
    const checked = checkedCloudflare(body);
    if (checked instanceof Response) return checked;
    account = checked;
  }
  const started = Date.now();
  try {
    // The default embedder's model (a new house is set to it), in its own request shape.
    await createRestWorkersAi(account)!.run(GEMMA2_EMBEDDING_MODEL, { input: ["Teiresias is checking that this account works."] });
  } catch (error) {
    // The class and the status only: an error from outside can carry anything, and the token must not reach a log.
    const status = (error as { status?: unknown }).status;
    console.error(`[setup] the Cloudflare test failed (${errClass(error)}${typeof status === "number" ? ` ${status}` : ""})`);
    const why =
      status === 401 || status === 403 ? say.CF_RESULTS.token
      : status === 404 ? say.CF_RESULTS.account
      : typeof status === "number" ? say.CF_RESULTS.other
      : say.CF_RESULTS.unreachable;
    return reply(200, { ok: false, message: why });
  }
  const ms = Date.now() - started;
  return reply(200, { ok: true, ms, model: GEMMA2_EMBEDDING_MODEL, message: say.CF_RESULTS.ok(ms) });
}

// ─── Progress ───────────────────────────────────────────────────────────────

async function markProgress(request: Request, env: Env): Promise<Response> {
  const body = await bodyOf(request);
  if (!body) return sentence(400, say.SETUP_BAD_REQUEST);
  const mark = body.mark;
  if (typeof mark !== "string" || !(PROGRESS_MARKS as readonly string[]).includes(mark)) return sentence(400, say.BAD_MARK);
  const done = env.HOUSE!.progress.mark(mark as ProgressMark, new Date(env.MINDS!.now()));
  if (!done) return sentence(409, say.NO_GUIDE);
  return state(env);
}
