// The house's looking for updates: /api/admin/updates and what is under it.
//
//   GET  /api/admin/updates                what the house knows: the version, when it last looked and how that went, what
//                                          waits, what was skipped, the switch (the dashboard's Version card is drawn from it)
//   POST /api/admin/updates/look           look now, whether the daily switch is on or off; answers what the house now knows
//   PUT  /api/admin/updates/looking        { "on": true | false }  the switch "Look for updates about once a day"
//   POST /api/admin/updates/skip           { "version": "3.2.0" }   stop treating the waiting version as waiting
//   POST /api/admin/updates/unskip         { "version": "3.2.0" }   "Show 3.2.0 again"
//   GET  /api/admin/updates/ready          what is in the way of taking the waiting update (no network): the Update page's refusals
//   POST /api/admin/updates/start          { "version": "3.2.0" }   take the update that waits (the house's own, never a mind's)
//   GET  /api/admin/updates/progress       the steps of the update that is running or was last run, and whether its updater is there
//   GET  /api/admin/updates/log            the text of the last update's log (no memories in it)
//   POST /api/admin/updates/acknowledge    { "what": "put-back" }   the person has seen that an update did not take
//
// Reached only through the router's admin gate (the admin key, or a signed-in house session that carries
// X-Teiresias: 1 for a change); no mind's key, connector or session gets here, and the object these use (env.UPDATES) is taken off
// every request that is for a mind (forMinds in src/index.ts). Starting an update is POST only and refuses while one runs
// (src/updates/starter.ts checks again, reads the list and its signature again, and starts the updater of src/updates/runner.ts;
// the page follows the progress file, since the server it is talking to is the one that is replaced). A look is limited to a few
// a minute and only one runs at a time (src/updates/updates.ts). Nothing here touches a memory or sends anything about the house.
import { jsonResponse } from "../response";
import { LookThrottled, NotTheWaitingVersion } from "../../updates/updates";
import { isVersion } from "../../updates/version";
import type { Env } from "../../types";
import * as say from "../../voice/updates";

const BODY_LIMIT = 2_000;

/** Whether a path belongs to looking for updates; the router asks. */
export function isUpdatesAdminPath(pathname: string): boolean {
  const path = pathname.replace(/\/+$/, "");
  return path === "/api/admin/updates" || path.startsWith("/api/admin/updates/");
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const sentence = (status: number, text: string): Response => jsonResponse({ error: text }, status);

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

export async function handleUpdatesAdmin(request: Request, env: Env): Promise<Response> {
  const updates = env.UPDATES;
  if (!updates) return sentence(503, say.UPDATES_NOT_ON_THIS_SERVER);
  const rest = new URL(request.url).pathname.split("/").filter(Boolean).slice(3); // ["api","admin","updates", ...]
  const method = request.method;
  const notThat = (): Response => sentence(405, say.UPDATES_METHOD_NOT_ALLOWED);
  try {
    if (rest.length === 0) return method === "GET" ? jsonResponse(updates.view()) : notThat();
    if (rest.length !== 1) return sentence(404, say.UPDATES_UNKNOWN_ROUTE);
    switch (rest[0]) {
      case "look":
        return method === "POST" ? jsonResponse(await updates.look("manual")) : notThat();
      case "looking": {
        if (method !== "PUT") return notThat();
        const body = await bodyOf(request);
        if (!body || typeof body.on !== "boolean") return sentence(400, say.UPDATES_NEEDS_ON);
        if (updates.view().status === "updating") return sentence(409, say.UPDATES_WHILE_RUNNING);
        return jsonResponse(updates.setLooking(body.on));
      }
      case "ready": {
        if (method !== "GET") return notThat();
        const refusals = await updates.readiness();
        return jsonResponse({ ok: refusals.length === 0, refusals });
      }
      case "start": {
        if (method !== "POST") return notThat();
        const body = await bodyOf(request);
        if (!body || typeof body.version !== "string" || !isVersion(body.version)) return sentence(400, say.UPDATES_NEEDS_VERSION);
        const view = updates.view();
        if (view.status === "updating") return sentence(409, say.UPDATES_ALREADY_RUNNING);
        if (view.status !== "waiting" || !view.release || view.release.version !== body.version) return sentence(409, say.UPDATES_NOT_WAITING);
        const started = await updates.startUpdate(body.version);
        if (!started.started) return jsonResponse({ error: started.refusals.map((r) => r.text).join(" "), refusals: started.refusals }, 409);
        return jsonResponse({ started: true, runId: started.runId }, 202);
      }
      case "progress": {
        if (method !== "GET") return notThat();
        return jsonResponse(updates.progress() ?? { progress: null, updater: "none" });
      }
      case "log": {
        if (method !== "GET") return notThat();
        const log = updates.lastLog();
        return log ? jsonResponse(log) : sentence(404, say.UPDATES_NO_LOG);
      }
      case "acknowledge": {
        if (method !== "POST") return notThat();
        const body = await bodyOf(request);
        if (!body || body.what !== "put-back") return sentence(400, say.UPDATES_NEEDS_WHAT);
        return jsonResponse(updates.acknowledgePutBack());
      }
      case "skip":
      case "unskip": {
        if (method !== "POST") return notThat();
        const body = await bodyOf(request);
        if (!body || typeof body.version !== "string" || !isVersion(body.version)) return sentence(400, say.UPDATES_NEEDS_VERSION);
        if (updates.view().status === "updating") return sentence(409, say.UPDATES_WHILE_RUNNING);
        return jsonResponse(rest[0] === "skip" ? updates.skip(body.version) : updates.unskip(body.version));
      }
      default:
        return sentence(404, say.UPDATES_UNKNOWN_ROUTE);
    }
  } catch (error) {
    if (error instanceof LookThrottled) return sentence(429, say.UPDATES_THROTTLED);
    if (error instanceof NotTheWaitingVersion) {
      return sentence(409, rest[0] === "unskip" ? say.UPDATES_NOT_SKIPPED : say.UPDATES_NOT_SKIPPABLE);
    }
    console.error(`[updates] ${method} failed (${error instanceof Error ? error.name : "error"})`);
    return sentence(500, say.UPDATES_FAILED);
  }
}
