/**
 * Every call the Lab, Settings and System pages make, each reading its answer through the tolerant readers in
 * this folder. What each call sends is in requests.ts (plain data, held by the root tests); this runs it through
 * `call` and `getMindView` in lib/api.ts, so every change carries X-Teiresias: 1 and every failure is an
 * ApiError with the server's own sentence. Nothing here edits a memory.
 */

import { call, getMindView } from "../api";
import { unreadableAnswer } from "../apiCore";
import { normalizeLab, type LabView } from "./lab";
import {
  normalizeLandingEntry, normalizeLandingList, normalizeLandingPreview,
  type LandingEntry, type LandingList, type LandingPreview, type LandingTool,
} from "./landing";
import { normalizeLogs, type LogsView } from "./logs";
import { normalizeRecordsIndex, normalizeRecordsPage, type RecordsIndex, type RecordsPage } from "./records";
import * as req from "./requests";
import { normalizeJob, normalizeMindDetail, normalizeSwitchChange, type JobView, type MindDetail, type SwitchRow } from "./settings";
import { normalizeAudit, normalizeHealth, normalizeHouseMinds, normalizeMessage, type AuditRow, type Health, type HouseMinds } from "./system";
import { normalizeProgress, normalizeReady, type ProgressAnswer, type ReadyView, normalizeUpdates, type UpdatesView } from "./updates";

const run = <T = unknown>(r: req.Req, signal?: AbortSignal, timeoutMs?: number): Promise<T> => call<T>(r.method, r.path, { body: r.body, signal, timeoutMs });

/** Starting an update reads the signed list, fetches the target's surface, checks the house and may start Postgres first: well over the usual 30 s. */
export const START_UPDATE_TIMEOUT_MS = 120_000;

// ── The Lab ─────────────────────────────────────────────────────────────

export const getLab = async (slug: string, signal?: AbortSignal): Promise<LabView> => normalizeLab(await getMindView(slug, "lab", undefined, signal));

export const getLandingList = async (slug: string, signal?: AbortSignal): Promise<LandingList> =>
  normalizeLandingList(await getMindView(slug, "landing", undefined, signal));

/** One kept landing, word for word. Null when the answer holds none. */
export const getLandingEntry = async (slug: string, id: number, signal?: AbortSignal): Promise<LandingEntry | null> =>
  normalizeLandingEntry(await getMindView(slug, "landing", { id }, signal));

/** What the tool would hand the mind now. A preview writes nothing and counts as no landing. */
export const getLandingPreview = async (slug: string, tool: LandingTool, signal?: AbortSignal): Promise<LandingPreview | null> =>
  normalizeLandingPreview(await getMindView(slug, "landing", { preview: tool }, signal));

export const getRecordsIndex = async (slug: string, signal?: AbortSignal): Promise<RecordsIndex> =>
  normalizeRecordsIndex(await getMindView(slug, "records", undefined, signal));

export const getRecordsPage = async (slug: string, query: Record<string, string | number>, signal?: AbortSignal): Promise<RecordsPage> =>
  normalizeRecordsPage(await getMindView(slug, "records", query, signal));

export const getLogs = async (slug: string, query: Record<string, string | number>, signal?: AbortSignal): Promise<LogsView> =>
  normalizeLogs(await getMindView(slug, "logs", query, signal));

// ── A mind's settings ───────────────────────────────────────────────────

export const getMindDetail = async (slug: string, signal?: AbortSignal): Promise<MindDetail | null> =>
  normalizeMindDetail(await run(req.mindRead(slug), signal), slug);

/** Set a switch. Resolves to the switch as it now stands and whether anything was written. */
export async function setSwitch(slug: string, key: string, on: boolean): Promise<{ switch: SwitchRow | null; changed: boolean }> {
  return normalizeSwitchChange(await run(req.switchSet(slug, key, on)));
}

/** Make a connector. The answer holds the secret, once: hand it straight to `revealSecret`. */
export const createConnector = (slug: string, app: string, label: string): Promise<unknown> => run(req.connectorMake(slug, app, label));

/** Rotate a connector. The old secret stops in the same write; the answer holds the new one, once. */
export const rotateConnector = (slug: string, id: string): Promise<unknown> => run(req.connectorRotate(slug, id));

export const revokeConnector = (slug: string, id: string): Promise<unknown> => run(req.connectorRevoke(slug, id));

export const pauseMind = (slug: string): Promise<unknown> => run(req.mindPause(slug));
export const resumeMind = (slug: string): Promise<unknown> => run(req.mindResume(slug));
export const restoreMind = (slug: string): Promise<unknown> => run(req.mindRestore(slug));

/** Delete a mind: the server writes a backup first, then drops it, as a job. The confirmation is the short name, exactly. */
export async function deleteMind(slug: string): Promise<JobView | null> {
  return normalizeJob(await run(req.mindDelete(slug)));
}

export const getJob = async (id: string, signal?: AbortSignal): Promise<JobView | null> => normalizeJob(await run(req.jobRead(id), signal));

// ── The house ───────────────────────────────────────────────────────────

export const getHouseMinds = async (signal?: AbortSignal): Promise<HouseMinds> => normalizeHouseMinds(await run(req.mindsList, signal));

export const getAudit = async (limit: number, signal?: AbortSignal): Promise<AuditRow[]> => normalizeAudit(await run(req.auditRead(limit), signal));

export const getHealth = async (signal?: AbortSignal): Promise<Health> => normalizeHealth(await run(req.healthRead, signal));

export const cleanLeftover = (slug: string): Promise<unknown> => run(req.leftoverClean(slug));

/**
 * Change the house password; resolves to the server's sentence (or null). The server keeps this browser signed in
 * under the new one. A wrong old password is a 403 with its own sentence, so it shows inline; a 401 means the
 * session ended, and signs the page out like any other call.
 */
export const changePassword = async (oldPassword: string, newPassword: string): Promise<string | null> =>
  normalizeMessage(await run(req.passwordChange(oldPassword, newPassword)));

/** End every session of the house, this one included. */
export const signOutEverywhere = async (): Promise<string | null> => normalizeMessage(await run(req.sessionsEnd));

// ── Looking for updates ─────────────────────────────────────────────────

/** An answer about updates, read; one that is not an answer is said, not shown as nothing. */
function updatesAnswer(v: unknown): UpdatesView {
  const view = normalizeUpdates(v);
  if (!view) throw unreadableAnswer(200);
  return view;
}

export const getUpdates = async (signal?: AbortSignal): Promise<UpdatesView> => updatesAnswer(await run(req.updatesRead, signal));
/** Look now, whether the daily switch is on or off. Takes up to ten seconds. */
export const lookForUpdates = async (): Promise<UpdatesView> => updatesAnswer(await run(req.updatesLook));
export const setLookingForUpdates = async (on: boolean): Promise<UpdatesView> => updatesAnswer(await run(req.updatesSwitch(on)));
export const skipUpdate = async (version: string): Promise<UpdatesView> => updatesAnswer(await run(req.updatesSkip(version)));
export const unskipUpdate = async (version: string): Promise<UpdatesView> => updatesAnswer(await run(req.updatesUnskip(version)));

// ── Taking one ──────────────────────────────────────────────────────────

/** What is in the way of taking the waiting update, each as a sentence. An empty list: nothing. */
export const getUpdateReady = async (signal?: AbortSignal): Promise<ReadyView> => normalizeReady(await run(req.updatesReady, signal));
/** Start it. Resolves to the run's name; a refusal is an ApiError with the server's sentence. */
export const startUpdate = async (version: string): Promise<string> => {
  const answer = (await run<{ runId?: unknown }>(req.updatesStart(version), undefined, START_UPDATE_TIMEOUT_MS)) as { runId?: unknown };
  return typeof answer?.runId === "string" ? answer.runId : "";
};
/** The steps of the update that runs or ran last, and whether its updater is there. Rejects while the server is away. */
export const getUpdateProgress = async (signal?: AbortSignal): Promise<ProgressAnswer> => normalizeProgress(await run(req.updatesProgress, signal));
/** The text of the last update's log: the same text `teiresias update --log` prints. Null when there is none. */
export const getUpdateLog = async (): Promise<string | null> => {
  const answer = (await run<{ text?: unknown }>(req.updatesLog)) as { text?: unknown };
  return typeof answer?.text === "string" ? answer.text : null;
};
export const seenPutBack = async (): Promise<UpdatesView> => updatesAnswer(await run(req.updatesSeenPutBack));
