/**
 * What each call of the Lab, Settings and System pages sends, as plain data: a method, a path and a body. No
 * fetch and no DOM here, so the root tests can hold the routes and bodies to account (tests/dashboard-settings.test.ts);
 * lib/views/calls.ts hands each to the one `call` in lib/api.ts, which adds X-Teiresias: 1 to every change.
 *
 * Nothing here edits a memory. The writes are the house's own: a mind's switches, connectors, pause and delete,
 * the clean-up of a leftover, and the house's password and sessions.
 */

export interface Req {
  method: "GET" | "POST" | "PUT" | "DELETE";
  path: string;
  body?: unknown;
}

/** The slug as the wire wants it: upper case, and safe in a path. */
export const slugPath = (slug: string): string => encodeURIComponent(slug.toUpperCase());

const mind = (slug: string): string => `/api/admin/minds/${slugPath(slug)}`;

export const mindRead = (slug: string): Req => ({ method: "GET", path: mind(slug) });

export const switchSet = (slug: string, key: string, on: boolean): Req => ({ method: "PUT", path: `${mind(slug)}/switches/${encodeURIComponent(key)}`, body: { on } });

/** A blank label is not sent: the server uses the app's name. */
export const connectorMake = (slug: string, app: string, label: string): Req => ({
  method: "POST",
  path: `${mind(slug)}/connectors`,
  body: label.trim() ? { app, label: label.trim() } : { app },
});

export const connectorRotate = (slug: string, id: string): Req => ({ method: "POST", path: `${mind(slug)}/connectors/${encodeURIComponent(id)}/rotate` });

export const connectorRevoke = (slug: string, id: string): Req => ({ method: "DELETE", path: `${mind(slug)}/connectors/${encodeURIComponent(id)}` });

export const mindPause = (slug: string): Req => ({ method: "POST", path: `${mind(slug)}/pause` });
export const mindResume = (slug: string): Req => ({ method: "POST", path: `${mind(slug)}/resume` });
/** Put back a mind whose delete was interrupted, while its database is still there. */
export const mindRestore = (slug: string): Req => ({ method: "POST", path: `${mind(slug)}/restore` });

/** Deleting asks for the short name, exactly, in the body. */
export const mindDelete = (slug: string): Req => ({ method: "DELETE", path: mind(slug), body: { confirm: slug.toUpperCase() } });

export const jobRead = (id: string): Req => ({ method: "GET", path: `/api/admin/minds/jobs/${encodeURIComponent(id)}` });

export const mindsList: Req = { method: "GET", path: "/api/admin/minds" };

export const auditRead = (limit: number): Req => ({ method: "GET", path: `/api/admin/audit?limit=${Math.min(1000, Math.max(1, Math.floor(limit) || 1))}` });

export const healthRead: Req = { method: "GET", path: "/health" };

export const leftoverClean = (slug: string): Req => ({ method: "POST", path: `/api/admin/minds/leftovers/${slugPath(slug)}/clean` });

export const passwordChange = (oldPassword: string, newPassword: string): Req => ({
  method: "POST",
  path: "/api/session/password",
  body: { oldPassword, newPassword },
});

export const sessionsEnd: Req = { method: "POST", path: "/api/session/everywhere" };

// ── Looking for updates, and taking one (only the house's own admin routes; a mind's key reaches none of them) ──

export const updatesRead: Req = { method: "GET", path: "/api/admin/updates" };
export const updatesLook: Req = { method: "POST", path: "/api/admin/updates/look" };
export const updatesSwitch = (on: boolean): Req => ({ method: "PUT", path: "/api/admin/updates/looking", body: { on } });
export const updatesSkip = (version: string): Req => ({ method: "POST", path: "/api/admin/updates/skip", body: { version } });
export const updatesUnskip = (version: string): Req => ({ method: "POST", path: "/api/admin/updates/unskip", body: { version } });
/** What is in the way of taking the waiting update (reads the disk and the databases; asks the release host nothing). */
export const updatesReady: Req = { method: "GET", path: "/api/admin/updates/ready" };
/** Take the update that waits. The server answers at once; the page follows the progress, since the server is the one that is replaced. */
export const updatesStart = (version: string): Req => ({ method: "POST", path: "/api/admin/updates/start", body: { version } });
export const updatesProgress: Req = { method: "GET", path: "/api/admin/updates/progress" };
export const updatesLog: Req = { method: "GET", path: "/api/admin/updates/log" };
/** The person has seen that an update did not take. */
export const updatesSeenPutBack: Req = { method: "POST", path: "/api/admin/updates/acknowledge", body: { what: "put-back" } };
