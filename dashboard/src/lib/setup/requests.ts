/**
 * What each call of the first-run guide and of Add a mind sends, as plain data: a method, a path and a body. No
 * fetch and no DOM, so the root tests can hold the routes and bodies to account (tests/dashboard-setup.test.ts);
 * lib/setup/calls.ts hands each to the one `call` in lib/api.ts, which adds X-Teiresias: 1 to every change.
 *
 * The password and the Cloudflare token travel only in these bodies, to the server, over the connection the page
 * was opened on; nothing here keeps them.
 */

import { slugPath, type Req } from "../views/requests";

export const setupRead: Req = { method: "GET", path: "/api/admin/setup" };
export const databaseRead: Req = { method: "GET", path: "/api/admin/setup/database" };

/** The first password, with the setup code that goes with it. */
export const housePasswordSet = (code: string, password: string): Req => ({ method: "POST", path: "/api/setup/password", body: { code, password } });

export const cloudflareSave = (accountId: string, apiToken: string): Req => ({
  method: "PUT",
  path: "/api/admin/setup/cloudflare",
  body: { accountId: accountId.trim(), apiToken: apiToken.trim() },
});

/** With nothing typed the server tests what was saved. */
export const cloudflareTest = (typed?: { accountId: string; apiToken: string }): Req => ({
  method: "POST",
  path: "/api/admin/setup/cloudflare/test",
  body: typed ? { accountId: typed.accountId.trim(), apiToken: typed.apiToken.trim() } : {},
});

export type ProgressMark = "cloudflare-skipped" | "consent-reviewed" | "finished";
export const progressMark = (mark: ProgressMark): Req => ({ method: "POST", path: "/api/admin/setup/progress", body: { mark } });

/** The first mind's details. Allowed only before it has landed. */
export const detailsSet = (slug: string, body: Record<string, string>): Req => ({ method: "PUT", path: `/api/admin/minds/${slugPath(slug)}/details`, body });

/** Make a new mind; the answer is a 202 with a job to follow. */
export const mindCreate = (body: Record<string, string>): Req => ({ method: "POST", path: "/api/admin/minds", body });
