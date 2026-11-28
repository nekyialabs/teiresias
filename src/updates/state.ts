/**
 * updates.json, in the home: what the house knows about updates. When it last looked and how that went, the newest
 * release it was told of (with its entry from the signed list, so the card and a later update need not ask again),
 * the versions the person skipped, the switch for looking once a day and since when it has been so, and two things a
 * later slice writes (an update in progress, and an update that was put back). No secret is in it.
 *
 * The file is a cache of the list plus the person's choices. If it cannot be read it is **kept aside** (renamed, with the
 * time) and the house starts afresh with looking turned **off**, and says so until the person decides: a damaged file may have
 * held their choice to look or not, and a silent reset to "on" would be the house deciding for them.
 */
import { existsSync, readFileSync, renameSync } from "node:fs";
import path from "node:path";

import { writePrivateFile } from "../install/envfile";
import { KINDS, type FeedArchive, type FeedRelease } from "./feed";
import { isVersion } from "./version";

export const UPDATES_FILE = "updates.json";
export const UPDATES_STATE_FORMAT = 1;

/** How the last look ended. (The switch being off is not an outcome of a look: it is `looking.on`.) */
export type Outcome = "up-to-date" | "ahead" | "waiting" | "couldnt-look" | "no-host";
const OUTCOMES: readonly Outcome[] = ["up-to-date", "ahead", "waiting", "couldnt-look", "no-host"];

export interface Reason {
  /** A FeedErrorCode, or "failed" for something unexpected. */
  code: string;
  /** A plain sentence for the person, with no time in it. */
  text: string;
}

export interface UpdateState {
  format: typeof UPDATES_STATE_FORMAT;
  /** "Look for updates about once a day". On unless the person turned it off; `changedAt` is when they last did either. */
  looking: { on: boolean; changedAt: string | null };
  lastLook: { at: string; outcome: Outcome; reason: Reason | null } | null;
  /** The newest release this house could be offered, as of the last look that found one. */
  newest: { release: FeedRelease; archive: FeedArchive | null; seenAt: string } | null;
  /** The running version's own entry in the list, when the list has one: where to read what it brought. */
  current: { version: string; notesUrl: string } | null;
  /** The highest release, not counting pre-releases, that the usual list (not one named by hand) has said so far: a later list may not say less. */
  newestSeen: string | null;
  /** When the newest list accepted from the usual place was made: a list made earlier than this is a replayed old one. */
  newestIssued: string | null;
  skipped: Array<{ version: string; at: string }>;
  /** When the next daily look is due (set after a look, with a jitter so houses do not all ask at once). */
  nextLookAt: string | null;
  /** Set by the update itself while it runs (src/updates/apply.ts): no look is made, and the card says so. `runId` names the run whose progress is in updates/progress.json. */
  inProgress: { version: string; startedAt: string; runId: string | null } | null;
  /**
   * Set by the update when it did not take and the old version was put back. `failed` is the louder case: putting it back
   * failed too, and `backup` is where the backup is (so a person can restore by hand).
   */
  putBack: { version: string; at: string; note: string | null; failed: boolean; backup: string | null } | null;
  /** Set when an update took: each mind is told once, at its next landing, that the house moved. `told` are the minds that have been. */
  updated: { version: string; from: string; at: string; notes: string[]; told: string[] } | null;
  /** This file could not be read once: when, and what the damaged one was kept as. Cleared when the person turns looking on. */
  damaged: { at: string; keptAs: string | null } | null;
}

export function freshState(): UpdateState {
  return {
    format: UPDATES_STATE_FORMAT, looking: { on: true, changedAt: null }, lastLook: null, newest: null, current: null, newestSeen: null, newestIssued: null,
    skipped: [], nextLookAt: null, inProgress: null, putBack: null, updated: null, damaged: null,
  };
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const timeOrNull = (v: unknown): string | null => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? v : null);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").map((x) => x.trim()).filter(Boolean) : []);

/**
 * A release as the file holds it, made safe to show: every field is checked, a field that is not what it should be is made what it
 * would be if absent (a note that is not a string is dropped, not the whole line), and only a release with no usable version is dropped.
 */
export function sanitizeRelease(raw: unknown): FeedRelease | null {
  if (!isObject(raw) || typeof raw.version !== "string" || !isVersion(raw.version)) return null;
  const forks = isObject(raw.forForks) ? raw.forForks : {};
  const migrations = isObject(raw.migrations) ? raw.migrations : {};
  return {
    version: raw.version,
    date: typeof raw.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.date) ? raw.date : "",
    kind: KINDS.includes(raw.kind as never) ? (raw.kind as FeedRelease["kind"]) : "minor",
    notes: strings(raw.notes),
    notesUrl: typeof raw.notesUrl === "string" ? raw.notesUrl : "",
    forForks: { summary: typeof forks.summary === "string" ? forks.summary : "", items: strings(forks.items) },
    migrations: {
      count: typeof migrations.count === "number" && Number.isSafeInteger(migrations.count) && migrations.count >= 0 ? migrations.count : 0,
      summary: typeof migrations.summary === "string" ? migrations.summary : "",
    },
    surface: isObject(raw.surface) && typeof raw.surface.url === "string" && typeof raw.surface.sha256 === "string" && typeof raw.surface.bytes === "number"
      ? { url: raw.surface.url, sha256: raw.surface.sha256, bytes: raw.surface.bytes }
      : { url: "", sha256: "", bytes: 0 },
    archives: {},
  };
}

export interface StateRead {
  state: UpdateState;
  /** "unreadable" while the house is carrying the news that its file could not be read (`state.damaged`). */
  problem: "unreadable" | null;
}

const stamp = (ms: number): string => new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");

/** Keep a file that cannot be read out of the way, and start the house afresh with looking off. */
function setAside(dir: string, file: string, nowMs: number): UpdateState {
  const state = freshState();
  const aside = `${file}.unreadable-${stamp(nowMs)}`;
  let keptAs: string | null = null;
  try {
    renameSync(file, aside);
    keptAs = path.basename(aside);
  } catch {
    keptAs = null;
  }
  const at = new Date(nowMs).toISOString();
  state.looking = { on: false, changedAt: at };
  state.damaged = { at, keptAs };
  try {
    writeUpdateState(dir, state);
  } catch {
    /* said by the card anyway; the next change writes it */
  }
  return state;
}

/** The state in `dir`, tolerant: a missing file is a fresh state, a damaged one is kept aside and looking is turned off. */
export function readUpdateState(dir: string, nowMs: number = Date.now()): StateRead {
  const file = path.join(dir, UPDATES_FILE);
  if (!existsSync(file)) return { state: freshState(), problem: null };
  try {
    const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!isObject(raw) || raw.format !== UPDATES_STATE_FORMAT) throw new Error("format");
    const state = freshState();
    if (isObject(raw.looking)) state.looking = { on: raw.looking.on !== false, changedAt: timeOrNull(raw.looking.changedAt) };
    if (isObject(raw.lastLook) && OUTCOMES.includes(raw.lastLook.outcome as Outcome) && timeOrNull(raw.lastLook.at)) {
      const r = raw.lastLook.reason;
      state.lastLook = {
        at: raw.lastLook.at as string,
        outcome: raw.lastLook.outcome as Outcome,
        reason: isObject(r) && typeof r.code === "string" && typeof r.text === "string" ? { code: r.code, text: r.text } : null,
      };
    }
    if (isObject(raw.newest)) {
      // What is kept is what the list said; it is only ever shown, and anything an update would act on is read again from a fresh, verified list.
      const release = sanitizeRelease(raw.newest.release);
      if (release) {
        state.newest = {
          release,
          archive: isObject(raw.newest.archive) ? (raw.newest.archive as unknown as FeedArchive) : null,
          seenAt: timeOrNull(raw.newest.seenAt) ?? new Date(0).toISOString(),
        };
      }
    }
    if (isObject(raw.current) && typeof raw.current.version === "string" && typeof raw.current.notesUrl === "string") {
      state.current = { version: raw.current.version, notesUrl: raw.current.notesUrl };
    }
    if (typeof raw.newestSeen === "string" && isVersion(raw.newestSeen)) state.newestSeen = raw.newestSeen;
    state.newestIssued = timeOrNull(raw.newestIssued);
    if (Array.isArray(raw.skipped)) {
      state.skipped = raw.skipped
        .filter((s): s is { version: string; at: string } => isObject(s) && typeof s.version === "string" && isVersion(s.version) && timeOrNull(s.at) !== null)
        .map((s) => ({ version: s.version, at: s.at }));
    }
    state.nextLookAt = timeOrNull(raw.nextLookAt);
    if (isObject(raw.inProgress) && typeof raw.inProgress.version === "string" && timeOrNull(raw.inProgress.startedAt)) {
      state.inProgress = {
        version: raw.inProgress.version,
        startedAt: raw.inProgress.startedAt as string,
        runId: typeof raw.inProgress.runId === "string" ? raw.inProgress.runId : null,
      };
    }
    if (isObject(raw.putBack) && typeof raw.putBack.version === "string" && timeOrNull(raw.putBack.at)) {
      state.putBack = {
        version: raw.putBack.version,
        at: raw.putBack.at as string,
        note: typeof raw.putBack.note === "string" ? raw.putBack.note : null,
        failed: raw.putBack.failed === true,
        backup: typeof raw.putBack.backup === "string" ? raw.putBack.backup : null,
      };
    }
    if (isObject(raw.updated) && typeof raw.updated.version === "string" && typeof raw.updated.from === "string" && timeOrNull(raw.updated.at)) {
      state.updated = {
        version: raw.updated.version,
        from: raw.updated.from,
        at: raw.updated.at as string,
        notes: strings(raw.updated.notes),
        told: strings(raw.updated.told),
      };
    }
    if (isObject(raw.damaged) && timeOrNull(raw.damaged.at)) state.damaged = { at: raw.damaged.at as string, keptAs: typeof raw.damaged.keptAs === "string" ? raw.damaged.keptAs : null };
    return { state, problem: state.damaged ? "unreadable" : null };
  } catch {
    const state = setAside(dir, file, nowMs);
    return { state, problem: "unreadable" };
  }
}

export function writeUpdateState(dir: string, state: UpdateState): void {
  writePrivateFile(path.join(dir, UPDATES_FILE), `${JSON.stringify(state, null, 2)}\n`);
}
