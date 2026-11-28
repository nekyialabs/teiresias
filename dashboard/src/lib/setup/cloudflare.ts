/**
 * Step 4: a Cloudflare account, optional. What is typed is checked the way the server checks it (an account ID is 32
 * hex digits; a token is one run of letters, digits, dashes and underscores), the test result is read, and what the
 * page says about the token is only ever "saved" or not: it is never shown and never echoed back by the server.
 *
 * Pure (tests/dashboard-setup.test.ts).
 */

import { flag, record, text } from "../normalize";

const ACCOUNT = /^[0-9a-f]{32}$/i;
const TOKEN = /^[A-Za-z0-9_-]{20,200}$/;

export interface CloudflareForm {
  accountId: string;
  apiToken: string;
}

export interface CloudflareCheck {
  accountProblem: string | null;
  tokenProblem: string | null;
  /** Both look right: the test and the save may be made. */
  ready: boolean;
}

export function checkCloudflareForm(form: CloudflareForm): CloudflareCheck {
  const account = form.accountId.trim();
  const token = form.apiToken.trim();
  const accountProblem = account === "" || ACCOUNT.test(account) ? null : "An account ID is 32 letters and digits (a to f, 0 to 9). Copy it from the Cloudflare dashboard.";
  const tokenProblem = token === "" || TOKEN.test(token) ? null : "A token is one run of letters, digits, dashes and underscores, with no spaces. Copy it whole.";
  return { accountProblem, tokenProblem, ready: ACCOUNT.test(account) && TOKEN.test(token) };
}

export interface CloudflareTest {
  ok: boolean;
  ms: number | null;
  message: string;
}

export function normalizeCloudflareTest(v: unknown): CloudflareTest {
  const r = record(v);
  return { ok: flag(r.ok), ms: typeof r.ms === "number" ? r.ms : null, message: text(r.message, flag(r.ok) ? "It works." : "That did not work.") };
}

export interface CloudflareSave {
  saved: boolean;
  restartNeeded: boolean;
  message: string;
}

export function normalizeCloudflareSave(v: unknown): CloudflareSave {
  const r = record(v);
  return { saved: flag(r.saved), restartNeeded: flag(r.restartNeeded), message: text(r.message) };
}

/** What Cloudflare would be used for, and that skipping it is fine. */
export const WHAT_CLOUDFLARE_IS_FOR =
  "Search by meaning, reflection, gathering and dreams use small models at Cloudflare Workers AI. Paste your account ID and a token here; whether each mind uses them is decided later, mind by mind.";
export const SKIPPING_IS_FINE =
  "You can skip this. Without it a mind still remembers, finds things by their words and has its weather. You can add an account later by putting CF_ACCOUNT_ID and CF_API_TOKEN in the settings file.";

/** The cost line: what a house of three minds was measured to cost in November 2026. */
// worded: DRAFT (Fable), awaiting Simon
export const COST_LINE =
  "Measured on a house of three minds in November 2026: under 2 US cents per mind per day, mostly the night's dreams and reflections; a small house usually stays inside Cloudflare's free 10,000 neurons a day.";

/** Said after a save, when the server says the running program needs a restart (it does not today: the account is used from the next call). */
export const restartWords = (restartNeeded: boolean): string | null =>
  restartNeeded ? "Stop Teiresias and start it again for this to take effect." : null;
