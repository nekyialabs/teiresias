/**
 * What the house tells the dashboard, the terminal and a mind's landing about updates, worked out from the state file
 * and the facts of this install. Pure: the same state and facts give the same view (tests/updates-view.test.ts).
 *
 * The status is the one thing the card is drawn from:
 *   updating       an update is running (set by the update itself, a later slice)
 *   put-back       an update did not take and the old version was put back (written by the update)
 *   waiting        a newer release is known and not skipped
 *   skipped        the newest known release was skipped by the person; a newer one would be `waiting` again
 *   couldnt-look   the last look did not work (and nothing newer is known)
 *   no-host        this build has no release host and none was set by hand
 *   looking-off    the person turned the daily look off
 *   ahead          the house runs a version newer than anything it may be offered (a candidate not listed yet, a checkout ahead of the newest release): quiet, not a failure
 *   never-looked   the switch is on and no look has been made yet
 *   up-to-date     the last look found nothing newer
 */
import type { FeedRelease } from "./feed";
import type { Outcome, Reason, UpdateState } from "./state";
import { compareVersions } from "./version";

export type UpdateStatus = "updating" | "put-back" | "waiting" | "skipped" | "couldnt-look" | "no-host" | "looking-off" | "never-looked" | "ahead" | "up-to-date";

export interface UpdateFacts {
  running: string;
  /** "release" for an installed release, "source" for a checkout, which is updated with git. */
  install: "release" | "source";
  platform: string;
  feed: { set: boolean; label: string | null; byHand: boolean };
  /** A look is being made now. */
  looking: boolean;
}

export interface UpdateView {
  version: string;
  install: "release" | "source";
  platform: string;
  status: UpdateStatus;
  /** A look is being made now. */
  looking: boolean;
  /** The daily switch, and since when it has been so (null: never changed, so on by default). */
  switch: { on: boolean; since: string | null };
  feed: UpdateFacts["feed"];
  lastLook: { at: string; outcome: Outcome; reason: Reason | null } | null;
  /** When the next daily look is due; null when the switch is off or nothing is scheduled. */
  nextLookAt: string | null;
  /** The release that waits (or was skipped): what the card and the update page show. Null when none. */
  release: Pick<FeedRelease, "version" | "date" | "kind" | "notes" | "notesUrl" | "forForks" | "migrations"> | null;
  /** The running version's entry in the list, if the list has one: where to read what it brought. */
  current: UpdateState["current"];
  /** A release can be taken from the dashboard: an installed release, with a build for this computer. (Taking it is a later slice.) */
  canUpdate: boolean;
  skipped: Array<{ version: string; at: string }>;
  inProgress: UpdateState["inProgress"];
  putBack: UpdateState["putBack"];
  /** What the house remembered about updates could not be read, was kept aside, and looking was turned off until the person turns it on. */
  stateProblem: "unreadable" | null;
  /** What the damaged file was kept as, when there was one. */
  keptAs: string | null;
}

/** Whether a release newer than `running` is known. */
export function waitingRelease(state: UpdateState, running: string): FeedRelease | null {
  const known = state.newest?.release;
  return known && compareVersions(known.version, running) > 0 ? known : null;
}

export function isSkipped(state: UpdateState, version: string): boolean {
  return state.skipped.some((s) => s.version === version);
}

export function statusOf(state: UpdateState, facts: UpdateFacts): UpdateStatus {
  if (state.inProgress) return "updating";
  if (state.putBack) return "put-back";
  const waiting = waitingRelease(state, facts.running);
  if (waiting) return isSkipped(state, waiting.version) ? "skipped" : "waiting";
  if (!facts.feed.set) return "no-host";
  if (state.lastLook?.outcome === "couldnt-look") return "couldnt-look";
  if (!state.looking.on) return "looking-off";
  if (state.lastLook === null) return "never-looked";
  if (state.lastLook.outcome === "ahead") return "ahead";
  return "up-to-date";
}

export function viewOf(state: UpdateState, facts: UpdateFacts, problem: "unreadable" | null = null): UpdateView {
  const waiting = waitingRelease(state, facts.running);
  const release = waiting
    ? { version: waiting.version, date: waiting.date, kind: waiting.kind, notes: waiting.notes, notesUrl: waiting.notesUrl, forForks: waiting.forForks, migrations: waiting.migrations }
    : null;
  return {
    version: facts.running,
    install: facts.install,
    platform: facts.platform,
    status: statusOf(state, facts),
    looking: facts.looking,
    switch: { on: state.looking.on, since: state.looking.changedAt },
    feed: facts.feed,
    lastLook: state.lastLook,
    nextLookAt: state.looking.on && facts.feed.set ? state.nextLookAt : null,
    release,
    current: state.current,
    canUpdate: waiting !== null && facts.install === "release" && state.newest?.archive != null,
    skipped: state.skipped,
    inProgress: state.inProgress,
    putBack: state.putBack,
    stateProblem: problem ?? (state.damaged ? "unreadable" : null),
    keptAs: state.damaged?.keptAs ?? null,
  };
}
