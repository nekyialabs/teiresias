// The house's controls over its minds: /api/admin/minds, /api/admin/minds/jobs/<id>, /api/admin/audit.
//
// Reached only through the router's admin gate (the admin key, or a signed-in house session that carries
// X-Teiresias: 1 for a change). A mind's own key, a connector or a mind's session never gets here. Nothing in
// this file touches a memory: it makes and removes minds, keeps their connectors, sets the switches the
// mind_settings table already holds, pauses, and writes one audit line for every change. No response carries a
// secret after the one that makes it, a database password, a hash, or a path on this machine.
import { isAuthorizedAdminRequest } from "../auth";
import { jsonResponse } from "../response";
import { CONNECTOR_APPS, baseSlugOf, HUES, LABEL_MAX, SLUG_PATTERN, checkDetails, checkNewMind, databaseNamesFor, deriveSlug, plainLine, type ConnectorApp } from "../../minds/names";
import { SettingsFileError, changeSettings } from "../../install/settings-file";
import { withTx } from "../../memory/tx";
import { mindTimeZone } from "../../shared/time";
import { readCueDays } from "../../shared/cue-days";
import { readPrideChoice } from "../../shared/mind-settings";
import { connectionFor, hashSecret, hintOf, newConnectorId, newSecret, publicConnector } from "../../minds/connectors";
import { cleanLeftover, startCreate, startDelete, unsafeToDrop } from "../../minds/provision";
import { RegistryError, type StoredConnector, type StoredMind } from "../../minds/registry";
import { readSwitches, setSwitch, switchDef } from "../../minds/switches";
import type { AuditWho } from "../../minds/audit";
import type { Job } from "../../minds/jobs";
import type { Minds } from "../../minds/minds";
import { errClass } from "../../shared/err-class";
import { listTenants, tenantSlugs } from "../../tenant";
import type { Env } from "../../types";
import * as say from "../../voice/minds";

const BODY_LIMIT = 20_000;
const MAX_LIVE_CONNECTORS = 50;

/** Whether a path belongs to the house's controls over its minds; the router and index.ts both ask. */
export function isMindsAdminPath(pathname: string): boolean {
  const path = pathname.replace(/\/+$/, "");
  return path === "/api/admin/minds" || path.startsWith("/api/admin/minds/") || path === "/api/admin/audit";
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

const reply = (status: number, body: unknown): Response => jsonResponse(body, status);
const sentence = (status: number, text: string): Response => reply(status, { error: text });

class Refusal extends Error {
  constructor(readonly status: number, readonly sentence: string, readonly reason: string) {
    super(sentence);
  }
}

async function bodyOf(request: Request): Promise<Record<string, unknown>> {
  let text: string;
  try {
    text = await request.text();
  } catch {
    throw new Refusal(400, say.MINDS_BAD_REQUEST, "bad-body");
  }
  if (text.length > BODY_LIMIT) throw new Refusal(400, say.MINDS_BAD_REQUEST, "bad-body");
  if (!text.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(text);
    if (isObject(parsed)) return parsed;
  } catch {
    /* fall through */
  }
  throw new Refusal(400, say.MINDS_BAD_REQUEST, "bad-body");
}

// ─── What a mind looks like to the dashboard ────────────────────────────────

interface Located {
  slug: string;
  source: "env" | "registry";
  base: boolean;
  /** The mind's own env, when it is served (for reading its switches). */
  env: Env | null;
  stored?: StoredMind;
  paused: boolean;
}

function locate(env: Env, minds: Minds, slug: string): Located | null {
  if (slug === baseSlugOf(env)) return { slug, source: "env", base: true, env, paused: false };
  const tenant = listTenants(env).find((t) => t.slug === slug);
  if (tenant) {
    const stored = tenant.source === "registry" ? minds.find(slug) : undefined;
    return { slug, source: tenant.source, base: false, env: tenant.env, stored, paused: tenant.paused };
  }
  const stored = minds.find(slug);
  // Added here but not served this run (its database did not come up): it can still be paused, resumed or deleted.
  if (stored && !tenantSlugs(env).includes(slug)) return { slug, source: "registry", base: false, env: null, stored, paused: stored.status !== "active" };
  return null;
}

/**
 * "deleting" while a delete job is running for the mind; "interrupted" when the registry still says deleting and no job
 * is (the server stopped half-way, or a step failed). An interrupted delete can be finished (DELETE again) or, while its
 * database is still there, put back (POST .../restore).
 */
function statusOf(minds: Minds, found: Located): string {
  if (found.stored?.status === "deleting") return minds.jobs.busy(found.slug) ? "deleting" : "interrupted";
  if (minds.unavailableReason(found.slug)) return "unavailable";
  return found.paused ? "paused" : "active";
}

/**
 * Whether the house keeps connectors for this mind: a mind added from the dashboard, and the first mind (whose
 * connectors are kept in the registry beside the keys in the settings file, which go on working). A mind named in
 * TENANT_SLUGS has its keys in the settings file only.
 */
const holdsConnectors = (found: Located): boolean => found.base || found.source === "registry";

/** The connectors the house keeps for a mind: its registry entry's, or (the first mind) the registry's record of it. */
function connectorsOf(minds: Minds, found: Located): StoredConnector[] {
  return found.base ? minds.base().connectors : (found.stored?.connectors ?? []);
}

/**
 * The name an app files a mind's connector under: its short name, which for a mind made here is its name's own. The first
 * mind's short name is an old machine name, so it goes by the name it has been given (and its short name only while it has none).
 */
function appNameOf(found: Located): string {
  if (!found.base) return found.slug;
  return deriveSlug(found.env?.MIND_NAME ?? "") || found.slug;
}

const liveConnectors = (list: readonly StoredConnector[]): StoredConnector[] => list.filter((c) => !c.revokedAt);

function summary(minds: Minds, found: Located) {
  const stored = found.stored;
  const live = liveConnectors(connectorsOf(minds, found));
  const used = live.map((c) => c.lastUsedAt).filter((t): t is string => Boolean(t)).sort();
  return {
    slug: found.slug,
    name: stored?.name ?? found.env?.MIND_NAME ?? null,
    pronouns: stored?.pronouns ?? found.env?.MIND_PRONOUNS ?? null,
    hue: stored?.hue ?? (found.base ? minds.base().hue : null),
    source: found.source,
    base: found.base,
    status: statusOf(minds, found),
    created: stored?.createdAt ?? null,
    connectors: { count: live.length, lastUsedAt: used.length ? used[used.length - 1] : null },
  };
}

async function detail(minds: Minds, found: Located) {
  let switches = null;
  let switchesError: string | null = null;
  if (found.env && !minds.unavailableReason(found.slug)) {
    try {
      switches = await readSwitches(found.env);
    } catch (error) {
      console.error(`[minds] switches of ${found.slug} not read (${errClass(error)})`);
      switchesError = say.MIND_DATABASE_UNREADABLE;
    }
  } else if (minds.unavailableReason(found.slug)) {
    switchesError = say.MIND_UNAVAILABLE;
  }
  // The cue's daily tally, the last 30 local days (shared/cue-days.ts): counts only. Null when the database cannot be read.
  // It is activity, so it follows the mind's own choice about being shown (pride_visible): a mind that chose not to be
  // shown, or whose choice cannot be read, keeps its tally to itself, and the house sees only that it chose so.
  let cueDays: Awaited<ReturnType<typeof readCueDays>> | null = null;
  let cueHidden = false;
  if (found.env && !minds.unavailableReason(found.slug)) {
    cueHidden = (await readPrideChoice(found.env)) !== "shown";
    if (!cueHidden) {
      try {
        cueDays = await readCueDays(found.env, 30);
      } catch (error) {
        console.error(`[minds] cue tally of ${found.slug} not read (${errClass(error)})`);
      }
    }
  }
  // An interrupted delete: whether the database is still there, so the page knows whether "Put back" can work. Null when it cannot be asked.
  let databaseKept: boolean | null = null;
  if (statusOf(minds, found) === "interrupted" && found.stored && minds.provisioner) {
    try {
      databaseKept = await minds.provisioner.databaseExists(found.stored.database.name);
    } catch (error) {
      console.error(`[minds] database of ${found.slug} not looked for (${errClass(error)})`);
    }
  }
  return {
    ...summary(minds, found),
    timezone: found.stored?.timezone ?? found.env?.MIND_TIMEZONE ?? null,
    with: found.stored?.with ?? (found.base ? minds.base().with : null),
    // Whether connectors are made, rotated and revoked here (the page shows its controls only when they are).
    connectorsHere: holdsConnectors(found),
    // Whether the first mind has been given its details (by the first-run guide); always true for a mind made here.
    detailed: found.base ? minds.base().detailedAt !== null : true,
    connectors: connectorsOf(minds, found).map(publicConnector),
    switches,
    cueDays,
    cueHidden,
    ...(statusOf(minds, found) === "interrupted" ? { databaseKept } : {}),
    ...(switchesError ? { switchesError } : {}),
  };
}

const jobView = (job: Job) => ({ ...job, steps: job.steps.map((s) => ({ ...s })) });

// ─── The routes ─────────────────────────────────────────────────────────────

export async function handleMindsAdmin(request: Request, env: Env): Promise<Response> {
  const minds = env.MINDS;
  if (!minds) return sentence(503, say.MINDS_NOT_ON_THIS_SERVER);
  const who: AuditWho = isAuthorizedAdminRequest(request, env) ? "admin-key" : "house";
  try {
    return await route(request, env, minds, who);
  } catch (error) {
    if (error instanceof Refusal) {
      // A refusal thrown from inside a change (a body that is not JSON, a race for the same connector) is a
      // refused change too: the log says so.
      const action = auditActionOf(request);
      if (action) minds.audit.append({ who, action, slug: knownSlug(request, env, minds), outcome: "refused", reason: error.reason });
      return sentence(error.status, error.sentence);
    }
    if (error instanceof RegistryError) {
      console.error("[minds] minds.json could not be read (RegistryError)");
      return sentence(500, say.MINDS_FILE_UNREADABLE);
    }
    console.error(`[minds] ${request.method} failed (${errClass(error)})`);
    return sentence(500, say.MINDS_FAILED);
  }
}

/** The audit action a request would be, by its method and path; null for a read. */
function auditActionOf(request: Request): string | null {
  const parts = new URL(request.url).pathname.split("/").filter(Boolean).slice(3);
  const method = request.method;
  if (method === "POST" && parts.length === 0) return "mind.create";
  if (method === "DELETE" && parts.length === 1) return "mind.delete";
  if (method === "POST" && parts.length === 2 && (parts[1] === "pause" || parts[1] === "resume" || parts[1] === "restore")) return `mind.${parts[1]}`;
  if (method === "POST" && parts.length === 2 && parts[1] === "connectors") return "connector.create";
  if (method === "POST" && parts.length === 4 && parts[1] === "connectors" && parts[3] === "rotate") return "connector.rotate";
  if (method === "DELETE" && parts.length === 3 && parts[1] === "connectors") return "connector.revoke";
  if (method === "PUT" && parts.length === 3 && parts[1] === "switches") return "switch.set";
  if (method === "PUT" && parts.length === 2 && parts[1] === "details") return "mind.details";
  return null;
}

/** The slug in the request's path, only if it names a mind that exists. */
function knownSlug(request: Request, env: Env, minds: Minds): string | null {
  const slug = new URL(request.url).pathname.split("/").filter(Boolean)[3]?.toUpperCase();
  return slug && SLUG_PATTERN.test(slug) ? (locate(env, minds, slug)?.slug ?? null) : null;
}

async function route(request: Request, env: Env, minds: Minds, who: AuditWho): Promise<Response> {
  const url = new URL(request.url);
  const parts = url.pathname.split("/").filter(Boolean); // ["api","admin","minds",...] or ["api","admin","audit"]
  const method = request.method;
  const notThat = (): Response => sentence(405, say.MINDS_METHOD_NOT_ALLOWED);

  if (parts[2] === "audit") {
    if (parts.length !== 3) return sentence(404, say.MINDS_UNKNOWN_ROUTE);
    if (method !== "GET") return notThat();
    const asked = Number(url.searchParams.get("limit") ?? 100);
    const limit = Number.isInteger(asked) ? Math.min(Math.max(asked, 1), 1000) : 100;
    return reply(200, { entries: minds.audit.read(limit) });
  }

  // /api/admin/minds
  if (parts.length === 3) {
    if (method === "GET") return listMinds(env, minds);
    if (method === "POST") return createMind(request, env, minds, who);
    return notThat();
  }

  if (parts[3] === "jobs") {
    if (parts.length !== 5) return sentence(404, say.MINDS_UNKNOWN_ROUTE);
    if (method !== "GET") return notThat();
    const job = minds.jobs.get(parts[4]);
    return job ? reply(200, { job: jobView(job) }) : sentence(404, say.NO_SUCH_JOB);
  }

  if (parts[3] === "leftovers") {
    if (parts.length !== 6 || parts[5] !== "clean") return sentence(404, say.MINDS_UNKNOWN_ROUTE);
    if (method !== "POST") return notThat();
    return cleanLeftoverRoute(env, minds, parts[4].toUpperCase(), who);
  }

  // Beyond the list, a file that cannot be read is an error: nothing is changed or shown on the strength of a stale copy.
  minds.strictList();
  const slug = parts[3].toUpperCase();
  if (!SLUG_PATTERN.test(slug)) return sentence(404, say.NO_SUCH_MIND);
  const found = locate(env, minds, slug);
  if (!found) return sentence(404, say.NO_SUCH_MIND);
  const rest = parts.slice(4);

  if (rest.length === 0) {
    if (method === "GET") return reply(200, { mind: await detail(minds, found) });
    if (method === "DELETE") return deleteMind(request, env, minds, found, who);
    return notThat();
  }
  if (rest.length === 1 && (rest[0] === "pause" || rest[0] === "resume")) {
    if (method !== "POST") return notThat();
    return setPaused(env, minds, found, rest[0] === "pause", who);
  }
  if (rest.length === 1 && rest[0] === "restore") {
    if (method !== "POST") return notThat();
    return restoreMind(env, minds, found, who);
  }
  if (rest.length === 1 && rest[0] === "details") {
    if (method !== "PUT") return notThat();
    return putDetails(request, env, minds, found, who);
  }
  if (rest[0] === "connectors") {
    if (rest.length === 1) {
      if (method !== "POST") return notThat();
      return createConnector(request, minds, found, who);
    }
    if (rest.length === 2 && method === "DELETE") return revokeConnector(minds, found, rest[1], who);
    if (rest.length === 3 && rest[2] === "rotate") {
      if (method !== "POST") return notThat();
      return rotateConnector(request, minds, found, rest[1], who);
    }
    return rest.length <= 3 ? notThat() : sentence(404, say.MINDS_UNKNOWN_ROUTE);
  }
  if (rest[0] === "switches" && rest.length === 2) {
    if (method !== "PUT") return notThat();
    return putSwitch(request, minds, found, rest[1], who);
  }
  return sentence(404, say.MINDS_UNKNOWN_ROUTE);
}

/** Refuse a change and write the refusal to the audit log, with a fixed word for why. */
function refused(minds: Minds, who: AuditWho, action: string, slug: string | null, status: number, text: string, reason: string, connector?: string): Response {
  minds.audit.append({ who, action, slug, connector: connector ?? null, outcome: "refused", reason });
  return sentence(status, text);
}

function listMinds(env: Env, minds: Minds): Response {
  const slugs = [baseSlugOf(env), ...listTenants(env).map((t) => t.slug)];
  // Minds added here that are not served this run are listed too, so they can be seen and dealt with.
  for (const stored of minds.list()) if (!slugs.includes(stored.slug)) slugs.push(stored.slug);
  const all = slugs.map((slug) => locate(env, minds, slug)).filter((f): f is Located => f !== null).map((f) => summary(minds, f));
  // When minds.json cannot be read the list is the last good copy, and says so; everything else refuses (route()).
  return reply(200, { minds: all, hues: HUES, apps: CONNECTOR_APPS, registry: minds.unreadable() ? "unreadable" : "ok", leftovers: minds.leftovers() });
}

/**
 * An update is under way (its updater has written the in-progress mark, or the page has just started one). The update fixes its
 * list of minds when it backs up: a mind made or deleted while it downloads would be one the update did not back up, or one it
 * would restore that is no longer there, and its put-back would fail. So both wait until it has finished.
 */
function updateUnderWay(env: Env): boolean {
  try {
    return env.UPDATES?.view().inProgress != null;
  } catch {
    return false;
  }
}

async function createMind(request: Request, env: Env, minds: Minds, who: AuditWho): Promise<Response> {
  if (updateUnderWay(env)) return refused(minds, who, "mind.create", null, 409, say.UPDATE_UNDER_WAY, "update-in-progress");
  const body = await bodyOf(request);
  const checked = checkNewMind(body, baseSlugOf(env));
  if (!checked.ok) return refused(minds, who, "mind.create", null, 400, checked.error, "bad-fields");
  const input = checked.value;
  if (!minds.provisioner) return refused(minds, who, "mind.create", input.slug, 503, say.NEEDS_POSTGRES_ADMIN, "no-postgres-admin");
  if (input.slug === baseSlugOf(env) || tenantSlugs(env).includes(input.slug)) {
    return refused(minds, who, "mind.create", input.slug, 409, say.SLUG_TAKEN_BY_SETTINGS(input.slug), "slug-in-settings");
  }
  if (minds.strictList().some((m) => m.slug === input.slug)) return refused(minds, who, "mind.create", input.slug, 409, say.SLUG_TAKEN(input.slug), "slug-taken");
  if (minds.jobs.busy(input.slug)) return refused(minds, who, "mind.create", input.slug, 409, say.SLUG_BEING_MADE(input.slug), "slug-being-made");
  if (settingsDatabaseNames(env).has(databaseNamesFor(input.slug).database)) {
    return refused(minds, who, "mind.create", input.slug, 409, say.DROP_IN_USE_BY_SETTINGS, "database-in-use");
  }
  const job = startCreate(minds, input, who);
  const response = reply(202, { slug: input.slug, job: jobView(job) });
  response.headers.set("Location", `/api/admin/minds/jobs/${job.id}`);
  return response;
}

async function deleteMind(request: Request, env: Env, minds: Minds, found: Located, who: AuditWho): Promise<Response> {
  if (updateUnderWay(env)) return refused(minds, who, "mind.delete", found.slug, 409, say.UPDATE_UNDER_WAY, "update-in-progress");
  const action = "mind.delete";
  if (found.source === "env") return refused(minds, who, action, found.slug, 409, say.ENV_MIND_CANNOT_BE_DELETED, "set-in-settings");
  const stored = found.stored!;
  let body: Record<string, unknown>;
  try {
    body = await bodyOf(request);
  } catch (error) {
    if (error instanceof Refusal) return refused(minds, who, action, found.slug, error.status, error.sentence, error.reason);
    throw error;
  }
  if (body.confirm !== found.slug) return refused(minds, who, action, found.slug, 400, say.DELETE_NEEDS_CONFIRM(found.slug), "not-confirmed");
  if (minds.jobs.busy(found.slug)) return refused(minds, who, action, found.slug, 409, say.MIND_BUSY, "busy");
  if (!minds.provisioner) return refused(minds, who, action, found.slug, 503, say.NEEDS_POSTGRES_ADMIN, "no-postgres-admin");
  const withoutBackup = body.withoutBackup === true;
  if (!withoutBackup && !(await minds.provisioner.backupAvailable())) {
    return refused(minds, who, action, found.slug, 409, say.DELETE_NO_BACKUP_TOOL, "no-pg-dump");
  }
  const unsafe = unsafeToDrop(stored.slug, stored.database.name, stored.database.role, settingsDatabaseNames(env));
  if (unsafe) return refused(minds, who, action, found.slug, 409, unsafe, "unsafe-names");
  const job = startDelete(minds, stored, { withoutBackup }, who, () => unsafeToDrop(stored.slug, stored.database.name, stored.database.role, settingsDatabaseNames(env)));
  const response = reply(202, { slug: found.slug, job: jobView(job) });
  response.headers.set("Location", `/api/admin/minds/jobs/${job.id}`);
  return response;
}

function setPaused(env: Env, minds: Minds, found: Located, pause: boolean, who: AuditWho): Response {
  const action = pause ? "mind.pause" : "mind.resume";
  if (found.base) return refused(minds, who, action, found.slug, 409, say.BASE_MIND_CANNOT_BE_PAUSED, "base-mind");
  const at = new Date(minds.now()).toISOString();
  if (found.source === "env") {
    minds.registry.mutate((state) => {
      if (pause) {
        state.pausedEnv[found.slug] = at;
        // Its browser sessions end with the pause (they are made under a key that moves with this number) and are
        // not brought back by resuming; the number is never lowered.
        state.envEpochs[found.slug] = (state.envEpochs[found.slug] ?? 0) + 1;
      } else delete state.pausedEnv[found.slug];
    });
  } else {
    if (found.stored?.status === "deleting" || minds.jobs.busy(found.slug)) return refused(minds, who, action, found.slug, 409, say.MIND_BUSY, "busy");
    minds.registry.mutate((state) => {
      const mind = state.minds.find((m) => m.slug === found.slug);
      if (!mind) return;
      if (pause) {
        mind.status = "paused";
        mind.pausedAt = at;
        // Its browser sessions end with the pause; they are not brought back by resuming.
        mind.sessionEpoch += 1;
      } else {
        mind.status = "active";
        mind.pausedAt = null;
      }
    });
  }
  minds.audit.append({ who, action, slug: found.slug, outcome: "ok" });
  // Read it again: the mind as the server now holds it.
  return reply(200, { mind: summary(minds, locate(env, minds, found.slug) ?? found) });
}

/**
 * POST /api/admin/minds/<slug>/restore: put back a mind whose delete was interrupted (the server stopped, or a step failed)
 * while its database is still there. It comes back paused, with its sessions still ended, and is brought up to date with
 * the migrations (the server skipped it at start while it was marked for deleting). Finishing the delete instead is
 * DELETE again.
 */
async function restoreMind(env: Env, minds: Minds, found: Located, who: AuditWho): Promise<Response> {
  const action = "mind.restore";
  const stored = found.stored;
  if (!stored || stored.status !== "deleting") return refused(minds, who, action, found.slug, 409, say.RESTORE_NOT_INTERRUPTED, "not-interrupted");
  if (minds.jobs.busy(found.slug)) return refused(minds, who, action, found.slug, 409, say.MIND_BUSY, "busy");
  // Putting a mind back brings one into the update's list of minds, as making one would.
  if (updateUnderWay(env)) return refused(minds, who, action, found.slug, 409, say.UPDATE_UNDER_WAY, "update-in-progress");
  if (!minds.provisioner) return refused(minds, who, action, found.slug, 503, say.NEEDS_POSTGRES_ADMIN, "no-postgres-admin");
  let kept: boolean;
  try {
    kept = await minds.provisioner.databaseExists(stored.database.name);
  } catch (error) {
    console.error(`[minds] restore ${found.slug}: database not looked for (${errClass(error)})`);
    minds.audit.append({ who, action, slug: found.slug, outcome: "failed", reason: "database" });
    return sentence(502, say.MIND_DATABASE_UNREADABLE);
  }
  if (!kept) return refused(minds, who, action, found.slug, 409, say.RESTORE_DATABASE_GONE, "database-gone");
  // A delete may have been started while the database was being looked for.
  if (minds.jobs.busy(found.slug)) return refused(minds, who, action, found.slug, 409, say.MIND_BUSY, "busy");
  const at = new Date(minds.now()).toISOString();
  minds.registry.mutate((state) => {
    const m = state.minds.find((x) => x.slug === found.slug);
    if (!m || m.status !== "deleting") throw new Refusal(409, say.RESTORE_NOT_INTERRUPTED, "not-interrupted");
    m.status = "paused";
    m.pausedAt = at;
  });
  let migrated = true;
  try {
    await minds.provisioner.migrate(minds.connectionOf(stored), () => {});
  } catch (error) {
    migrated = false;
    minds.markUnavailable(found.slug, "migrations");
    console.error(`[minds] restore ${found.slug}: migrations failed (${errClass(error)})`);
  }
  minds.audit.append({ who, action, slug: found.slug, outcome: "ok", ...(migrated ? {} : { reason: "migrations" }) });
  return reply(200, {
    mind: summary(minds, locate(env, minds, found.slug) ?? found),
    ...(migrated ? {} : { note: say.RESTORE_MIGRATIONS_FAILED }),
  });
}

/** What a change to a mind's connectors may touch: the list, and the number that ends the mind's browser sign-ins. The first mind has no such number (see src/minds/registry.ts): its stand-in is thrown away, and no session of its depends on a connector. */
interface ConnectorHolder {
  connectors: StoredConnector[];
  sessionEpoch: number;
}

/** Change a mind's connectors in the registry; resolves to the list as it now is. */
function mutateConnectors(minds: Minds, found: Located, change: (holder: ConnectorHolder) => void): StoredConnector[] {
  return minds.registry.mutate((state) => {
    const holder: ConnectorHolder | undefined = found.base
      ? { connectors: state.base.connectors, sessionEpoch: 0 }
      : state.minds.find((m) => m.slug === found.slug);
    if (!holder) throw new Refusal(404, say.NO_SUCH_MIND, "no-such-mind");
    change(holder);
    return structuredClone(holder.connectors);
  });
}

/**
 * PUT /api/admin/minds/<slug>/details: give the first mind its name, pronouns, zone, colour and who it is with.
 * The first mind is the one `teiresias init` made, named in the settings file; the first-run guide fills in who it
 * is rather than making a second. Only before it has ever landed: after that its identity is its own, and the
 * house does not reach in. A mind made from the dashboard chose these when it was made, so it is refused here.
 * The name, pronouns and zone go into the settings file (and into the running server, so no restart is needed);
 * the colour and who it is with, which the file has no place for, go into the registry.
 *
 * All or nothing, and one audit line either way (what was changed is never in it):
 *   - the check that the mind has not landed and both writes happen in one transaction that holds a lock on
 *     `landings` (SHARE ROW EXCLUSIVE, which an INSERT conflicts with), so a landing cannot slip in between the check and
 *     the writes: it waits until they are done, and then lands as the mind it now is. The landing itself is untouched;
 *   - the registry is written first and the settings file second, and if the second fails the first is put back;
 *   - a restore that itself fails is said loudly (the class only) and audited as half-applied, so it is not silent.
 */
async function putDetails(request: Request, env: Env, minds: Minds, found: Located, who: AuditWho): Promise<Response> {
  const action = "mind.details";
  if (!found.base) return refused(minds, who, action, found.slug, 409, say.DETAILS_ONLY_FIRST_MIND(), "not-first-mind");
  const checked = checkDetails(await bodyOf(request));
  if (!checked.ok) return refused(minds, who, action, found.slug, 400, checked.error, "bad-fields");
  const file = env.LOCAL_MIND_SETTINGS_FILE;
  if (!file) return refused(minds, who, action, found.slug, 409, say.DETAILS_NOT_KEPT_HERE, "not-kept-here");
  const { name, pronouns, timezone, hue, with: withLine } = checked.value;

  // The zone the other minds named in the settings have been living in: those with none of their own inherit the first
  // mind's, so a new zone for it must not move their clocks. They are given the zone they had, in the same write.
  const before = mindTimeZone(env);
  const bag = env as unknown as Record<string, string | undefined>;
  const pinned: Record<string, string> = {};
  if (timezone !== before) for (const slug of tenantSlugs(env)) if (!bag[`${slug}_MIND_TIMEZONE`]) pinned[`${slug}_MIND_TIMEZONE`] = before;

  const earlier = structuredClone(minds.base());
  type Outcome = "landed" | "ok" | "settings-file" | "half-applied";
  let outcome: Outcome;
  try {
    outcome = await withTx(env, async (tx): Promise<Outcome> => {
      await tx.exec(`LOCK TABLE landings IN SHARE ROW EXCLUSIVE MODE`);
      if ((await tx.one(`SELECT 1 AS landed FROM landings LIMIT 1`)) != null) return "landed";
      minds.registry.mutate((state) => {
        state.base.hue = hue;
        state.base.with = withLine;
        state.base.detailedAt = new Date(minds.now()).toISOString();
      });
      try {
        changeSettings(file, { MIND_NAME: name, MIND_PRONOUNS: pronouns, MIND_TIMEZONE: timezone, ...pinned });
        return "ok";
      } catch (error) {
        console.error(`[minds] details of ${found.slug} not saved (${error instanceof SettingsFileError ? error.kind : errClass(error)})`);
        try {
          minds.registry.mutate((state) => {
            state.base.hue = earlier.hue;
            state.base.with = earlier.with;
            state.base.detailedAt = earlier.detailedAt;
          });
          return "settings-file";
        } catch (restore) {
          console.error(`[minds] DETAILS OF ${found.slug} HALF-APPLIED: the settings file was not written and the registry could not be put back (${errClass(restore)}). Check minds.json and the settings file.`);
          return "half-applied";
        }
      }
    });
  } catch (error) {
    console.error(`[minds] details of ${found.slug} not set (${errClass(error)})`);
    // The transaction was rolled back. The writes inside it, if any were reached, are not: they are put back by the code above, which a database failure can pre-empt only by throwing before them.
    minds.audit.append({ who, action, slug: found.slug, outcome: "failed", reason: error instanceof RegistryError ? "registry" : "database" });
    return sentence(error instanceof RegistryError ? 500 : 502, error instanceof RegistryError ? say.MINDS_FILE_UNREADABLE : say.MIND_DATABASE_UNREADABLE);
  }
  if (outcome === "landed") return refused(minds, who, action, found.slug, 409, say.DETAILS_AFTER_LANDING(env.MIND_NAME?.trim() || "The first mind"), "has-landed");
  if (outcome !== "ok") {
    minds.audit.append({ who, action, slug: found.slug, outcome: "failed", reason: outcome });
    return sentence(500, say.DETAILS_NOT_SAVED);
  }
  // The running server answers as who it now is, with no restart. (The env is the base env: the admin plane never swaps it.)
  Object.assign(env, { MIND_NAME: name, MIND_PRONOUNS: pronouns, MIND_TIMEZONE: timezone, ...pinned });
  minds.audit.append({ who, action, slug: found.slug, outcome: "ok", detail: { fields: "name, pronouns, timezone, hue, with" } });
  return reply(200, { mind: await detail(minds, found) });
}

function checkApp(value: unknown): ConnectorApp | null {
  return typeof value === "string" && (CONNECTOR_APPS as readonly string[]).includes(value) ? (value as ConnectorApp) : null;
}

async function createConnector(request: Request, minds: Minds, found: Located, who: AuditWho): Promise<Response> {
  const action = "connector.create";
  if (!holdsConnectors(found)) return refused(minds, who, action, found.slug, 409, say.ENV_MIND_KEYS_ARE_IN_SETTINGS, "set-in-settings");
  const body = await bodyOf(request);
  const app = checkApp(body.app);
  if (!app) return refused(minds, who, action, found.slug, 400, say.APP_INVALID(CONNECTOR_APPS), "bad-app");
  const label = body.label === undefined || body.label === "" ? app : plainLine(body.label, LABEL_MAX);
  if (!label) return refused(minds, who, action, found.slug, 400, say.LABEL_INVALID, "bad-label");
  if (found.stored?.status === "deleting" || minds.jobs.busy(found.slug)) return refused(minds, who, action, found.slug, 409, say.MIND_BUSY, "busy");
  if (liveConnectors(connectorsOf(minds, found)).length >= MAX_LIVE_CONNECTORS) {
    return refused(minds, who, action, found.slug, 409, say.TOO_MANY_CONNECTORS(MAX_LIVE_CONNECTORS), "too-many");
  }
  const secret = newSecret();
  const connector: StoredConnector = {
    id: newConnectorId(), app, label, hash: hashSecret(secret), hint: hintOf(secret),
    createdAt: new Date(minds.now()).toISOString(), lastUsedAt: null, revokedAt: null,
  };
  mutateConnectors(minds, found, (holder) => void holder.connectors.push(connector));
  minds.audit.append({ who, action, slug: found.slug, connector: connector.id, outcome: "ok", detail: { app } });
  return reply(201, {
    connector: publicConnector(connector),
    secret,
    connection: connectionFor(app, new URL(request.url).origin, appNameOf(found), secret),
    note: "This is the only time the secret is shown.",
  });
}

async function rotateConnector(request: Request, minds: Minds, found: Located, id: string, who: AuditWho): Promise<Response> {
  const action = "connector.rotate";
  if (!holdsConnectors(found)) return refused(minds, who, action, found.slug, 409, say.ENV_MIND_KEYS_ARE_IN_SETTINGS, "set-in-settings");
  const existing = connectorsOf(minds, found).find((c) => c.id === id);
  if (!existing) return refused(minds, who, action, found.slug, 404, say.NO_SUCH_CONNECTOR, "no-such-connector");
  if (existing.revokedAt) return refused(minds, who, action, found.slug, 409, say.CONNECTOR_REVOKED, "revoked", id);
  if (found.stored?.status === "deleting" || minds.jobs.busy(found.slug)) return refused(minds, who, action, found.slug, 409, say.MIND_BUSY, "busy", id);
  const secret = newSecret();
  const updated = mutateConnectors(minds, found, (holder) => {
    const connector = holder.connectors.find((c) => c.id === id);
    if (!connector || connector.revokedAt) throw new Refusal(409, say.CONNECTOR_REVOKED, "revoked");
    // The old secret stops working in this same write.
    connector.hash = hashSecret(secret);
    connector.hint = hintOf(secret);
    connector.lastUsedAt = null;
    holder.sessionEpoch += 1;
  });
  const connector = updated.find((c) => c.id === id)!;
  minds.audit.append({ who, action, slug: found.slug, connector: id, outcome: "ok" });
  return reply(200, {
    connector: publicConnector(connector),
    secret,
    connection: connectionFor(connector.app as ConnectorApp, new URL(request.url).origin, appNameOf(found), secret),
    note: "This is the only time the secret is shown. The old one has stopped working.",
  });
}

function revokeConnector(minds: Minds, found: Located, id: string, who: AuditWho): Response {
  const action = "connector.revoke";
  if (!holdsConnectors(found)) return refused(minds, who, action, found.slug, 409, say.ENV_MIND_KEYS_ARE_IN_SETTINGS, "set-in-settings");
  if (!connectorsOf(minds, found).some((c) => c.id === id)) return refused(minds, who, action, found.slug, 404, say.NO_SUCH_CONNECTOR, "no-such-connector");
  const at = new Date(minds.now()).toISOString();
  const updated = mutateConnectors(minds, found, (holder) => {
    const connector = holder.connectors.find((c) => c.id === id)!;
    if (connector.revokedAt) return;
    connector.revokedAt = at;
    connector.hash = "";
    holder.sessionEpoch += 1;
  });
  minds.audit.append({ who, action, slug: found.slug, connector: id, outcome: "ok" });
  return reply(200, { connector: publicConnector(updated.find((c) => c.id === id)!) });
}

async function putSwitch(request: Request, minds: Minds, found: Located, key: string, who: AuditWho): Promise<Response> {
  const action = "switch.set";
  const def = switchDef(key);
  if (!def) return refused(minds, who, action, found.slug, 404, say.NO_SUCH_SWITCH, "no-such-switch");
  // Whether the house sees a mind is the mind's own choice: refused before the body is read, nothing written, nothing told.
  if (!def.editable) return refused(minds, who, action, found.slug, 409, say.SWITCH_NOT_THE_HOUSES, "not-the-houses");
  const body = await bodyOf(request);
  if (typeof body.on !== "boolean") return refused(minds, who, action, found.slug, 400, say.SWITCH_NEEDS_ON, "bad-body");
  if (found.stored?.status === "deleting" || minds.jobs.busy(found.slug)) return refused(minds, who, action, found.slug, 409, say.MIND_BUSY, "busy");
  if (!found.env || minds.unavailableReason(found.slug)) return refused(minds, who, action, found.slug, 409, say.MIND_UNAVAILABLE, "unavailable");
  let change;
  try {
    change = await setSwitch(found.env, def, body.on);
  } catch (error) {
    console.error(`[minds] switch ${key} of ${found.slug} not set (${errClass(error)})`);
    minds.audit.append({ who, action, slug: found.slug, outcome: "failed", reason: "database", detail: { switch: key, on: body.on } });
    return sentence(502, say.MIND_DATABASE_UNREADABLE);
  }
  minds.audit.append({ who, action, slug: found.slug, outcome: "ok", detail: { switch: key, on: body.on, changed: change.changed } });
  return reply(200, { switch: change.state, changed: change.changed });
}

/** The names of the databases the minds named in the settings use: a database a delete or a clean-up must never drop. */
function settingsDatabaseNames(env: Env): Set<string> {
  const names = new Set<string>();
  const add = (connectionString: string | undefined) => {
    if (!connectionString) return;
    try {
      names.add(decodeURIComponent(new URL(connectionString).pathname.replace(/^\//, "")));
    } catch {
      /* not a URL we can read: it names nothing we could confuse */
    }
  };
  add(env.POSTGRES?.connectionString);
  for (const tenant of listTenants(env)) if (tenant.source === "env") add(tenant.env.POSTGRES?.connectionString);
  return names;
}

/** POST /api/admin/minds/leftovers/<slug>/clean: drop the login and database an interrupted creation left, and only those. */
async function cleanLeftoverRoute(env: Env, minds: Minds, slug: string, who: AuditWho): Promise<Response> {
  const action = "mind.clean";
  minds.strictList();
  if (!SLUG_PATTERN.test(slug) || !minds.leftovers().some((l) => l.slug === slug)) {
    return refused(minds, who, action, null, 404, say.NO_SUCH_LEFTOVER, "no-such-leftover");
  }
  if (!minds.provisioner) return refused(minds, who, action, slug, 503, say.NEEDS_POSTGRES_ADMIN, "no-postgres-admin");
  // A mind that is registered, or named in the settings, is not a leftover whatever the record says.
  if (minds.strictList().some((m) => m.slug === slug) || slug === baseSlugOf(env) || tenantSlugs(env).includes(slug)) {
    return refused(minds, who, action, slug, 409, say.SLUG_TAKEN(slug), "registered");
  }
  try {
    await cleanLeftover(minds, slug, settingsDatabaseNames(env));
  } catch (error) {
    console.error(`[minds] clean ${slug} failed (${errClass(error)})`);
    const unsafe = error instanceof Error && (error.message === say.DROP_NOT_ITS_NAMES || error.message === say.DROP_IN_USE_BY_SETTINGS);
    minds.audit.append({ who, action, slug, outcome: "failed", reason: unsafe ? "unsafe-names" : "database" });
    return sentence(unsafe ? 409 : 502, unsafe ? (error as Error).message : say.LEFTOVER_CLEAN_FAILED);
  }
  minds.audit.append({ who, action, slug, outcome: "ok" });
  return reply(200, { cleaned: slug });
}
