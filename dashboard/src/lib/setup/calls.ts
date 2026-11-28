/**
 * Every call the first-run guide and Add a mind make, each reading its answer through the tolerant readers beside it.
 * What each sends is in requests.ts; this runs it through `call` in lib/api.ts, so every change carries X-Teiresias: 1
 * and every failure is an ApiError with the server's own sentence. Nothing here edits a memory.
 */

import { call } from "../api";
import { normalizeJob, type JobView } from "../views/settings";
import type { Req } from "../views/requests";
import { normalizeCloudflareSave, normalizeCloudflareTest, type CloudflareSave, type CloudflareTest } from "./cloudflare";
import { normalizeDatabaseChecks, type DatabaseChecks } from "./database";
import * as req from "./requests";
import { normalizeSetupState, type SetupState } from "./state";
import type { Session } from "../types";

const run = <T = unknown>(r: Req, signal?: AbortSignal, door = false, timeoutMs?: number): Promise<T> => call<T>(r.method, r.path, { body: r.body, signal, door, timeoutMs });

/** The server lets Workers AI take up to 120 s to answer the Cloudflare test; this waits a little longer than that. */
export const CLOUDFLARE_TEST_TIMEOUT_MS = 130_000;

export const getSetupState = async (signal?: AbortSignal): Promise<SetupState> => normalizeSetupState(await run(req.setupRead, signal));

export const getDatabaseChecks = async (signal?: AbortSignal): Promise<DatabaseChecks> => normalizeDatabaseChecks(await run(req.databaseRead, signal));

/**
 * Set the house password with the setup code. `door`: a wrong code is a 403 and a limit a 429, both shown as they are;
 * none of them means "your session ended".
 */
export const setHousePassword = (code: string, password: string): Promise<Session> => run<Session>(req.housePasswordSet(code, password), undefined, true);

export const saveCloudflare = async (accountId: string, apiToken: string): Promise<CloudflareSave> => normalizeCloudflareSave(await run(req.cloudflareSave(accountId, apiToken)));

export const testCloudflare = async (typed?: { accountId: string; apiToken: string }): Promise<CloudflareTest> => normalizeCloudflareTest(await run(req.cloudflareTest(typed), undefined, false, CLOUDFLARE_TEST_TIMEOUT_MS));

export const markProgress = async (mark: req.ProgressMark): Promise<SetupState> => normalizeSetupState(await run(req.progressMark(mark)));

export const setFirstMindDetails = (slug: string, body: Record<string, string>): Promise<unknown> => run(req.detailsSet(slug, body));

/** Make a mind: the server answers 202 with its short name and the job to follow. */
export async function createMind(body: Record<string, string>): Promise<{ slug: string; job: JobView | null }> {
  const answer = (await run(req.mindCreate(body))) as { slug?: unknown; job?: unknown } | undefined;
  return { slug: typeof answer?.slug === "string" ? answer.slug : "", job: normalizeJob({ job: answer?.job }) };
}
