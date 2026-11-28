/**
 * Looking for updates: the one object the dashboard's routes, the daily look, the command line and a mind's landing
 * all go through. It looks (asks where the list of releases is kept, checks the signature, compares versions here),
 * keeps what it found and what the person chose in updates.json, and says what it knows. It never changes the
 * installed program; taking an update is `apply.ts`, which sits on this: the list, its signature check and the
 * "what's waiting" state are what it reuses.
 *
 * Where the list is: TEIRESIAS_RELEASES in the process's environment, else TEIRESIAS_RELEASES in the settings file, else
 * the public release host built into the program (keys.ts). Naming one by hand also lets a house be offered a
 * pre-release (the owner's release candidate). Looking sends nothing about the house (fetch.ts).
 */
import { isReleaseInstall } from "../cli/app-root";
import { readSettings } from "../install/settings-file";
import { APP_VERSION } from "../shared/constants";
import { FeedError, checkIssued, decide, parseFeed, verifyFeed, type Feed } from "./feed";
import type { UpdateNotice, UpdatedNotice, WaitingUpdate } from "./notice";
import { inspectUpdaterLock, readProgress, updaterIsAlive, type Progress, type ProcessProbe } from "./files";
import { realProbe } from "./probe";
import type { Refusal } from "./refusals";
import type { UpdateStarter } from "./starter";
import { lastLog } from "./update-log";
import { readFeedFiles, parseLocation, type FetchIo, type Location } from "./fetch";
import { RELEASES_FEED_URL, TRUSTED_RELEASE_KEYS, type TrustedKey } from "./keys";
import { freshState, readUpdateState, writeUpdateState, type Reason, type UpdateState } from "./state";
import { compareVersions, isPrerelease, isVersion } from "./version";
import { viewOf, waitingRelease, type UpdateFacts, type UpdateView } from "./view";

/** About a day between looks, plus up to this much so that houses do not all ask at the same minute. */
export const LOOK_EVERY_MS = 24 * 60 * 60_000;
export const LOOK_JITTER_MS = 2 * 60 * 60_000;
/** The first look of a house that has never looked comes this long after it starts, at random. */
export const FIRST_LOOK_MIN_MS = 5 * 60_000;
export const FIRST_LOOK_SPREAD_MS = 40 * 60_000;
/** Looking now by hand: at most this many in a minute. */
export const MAX_MANUAL_LOOKS = 4;
export const MANUAL_WINDOW_MS = 60_000;

export class LookThrottled extends Error {
  constructor() {
    super("That is a lot of looking for one minute. Wait a little and try again.");
    this.name = "LookThrottled";
  }
}

/** A skip or an un-skip that names a version that is not the one waiting. */
export class NotTheWaitingVersion extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotTheWaitingVersion";
  }
}

export interface UpdatesOptions {
  /** The home: updates.json is kept here. Null keeps the state in memory only (a command in a folder that is not a house). */
  dir: string | null;
  /** The version that is running. */
  version?: string;
  /** The app's folder (for telling an installed release from a checkout). */
  appRoot: string | null;
  /** The settings file, where a house may name its own release address (TEIRESIAS_RELEASES). */
  settingsFile?: string;
  /** The process's environment. */
  env?: Record<string, string | undefined>;
  keys?: readonly TrustedKey[];
  /** The release host built into the program (keys.ts). */
  defaultFeed?: string;
  platform?: string;
  now?: () => number;
  random?: () => number;
  io?: FetchIo;
  /** True while the house is being set up, when no look is made on its own. */
  inSetup?: () => boolean;
  /** Overrides how an install is told from a checkout (a test). */
  isRelease?: (appRoot: string | null) => boolean;
  warn?: (line: string) => void;
  /** Tests: how a live updater is told from a dead one. */
  probe?: ProcessProbe;
}

/** How long an update is news to a mind that has not yet landed since. */
export const UPDATED_NEWS_DAYS = 14;

/** "linux-x64", "windows-x64", "macos-arm64": the names the list uses for a kind of computer. */
export function platformName(platform: string = process.platform, arch: string = process.arch): string {
  const os = platform === "win32" ? "windows" : platform === "darwin" ? "macos" : platform;
  return `${os}-${arch}`;
}

export class Updates {
  private readonly o: UpdatesOptions;
  private memory: UpdateState = freshState();
  private starter: UpdateStarter | null = null;
  /** An update has been started from here and the updater has not yet said so in updates.json: for a moment it is already "updating". */
  private starting: { version: string; at: number } | null = null;
  private running: Promise<UpdateView> | null = null;
  private readonly manual: number[] = [];

  constructor(options: UpdatesOptions) {
    this.o = options;
  }

  get version(): string {
    return this.o.version ?? APP_VERSION;
  }
  private now(): number {
    return (this.o.now ?? Date.now)();
  }
  private random(): number {
    return (this.o.random ?? Math.random)();
  }
  private get platform(): string {
    return this.o.platform ?? platformName();
  }
  /** How the list and the archives are fetched (tests widen the schemes). */
  get fetchIo(): FetchIo {
    return this.o.io ?? {};
  }

  get install(): "release" | "source" {
    const isRelease = this.o.isRelease ?? ((root: string | null) => isReleaseInstall(root));
    return isRelease(this.o.appRoot) ? "release" : "source";
  }

  // ─── Where the list is ────────────────────────────────────────────────────────

  /** The address or folder to look at, and whether a person named it (which also allows a pre-release). */
  feedLocation(): { text: string; byHand: boolean } {
    const fromEnv = this.o.env?.TEIRESIAS_RELEASES?.trim();
    if (fromEnv) return { text: fromEnv, byHand: true };
    const fromFile = readSettings(this.o.settingsFile)?.TEIRESIAS_RELEASES?.trim();
    if (fromFile) return { text: fromFile, byHand: true };
    return { text: (this.o.defaultFeed ?? RELEASES_FEED_URL).trim(), byHand: false };
  }

  /** The place as a person would name it ("releases.example.org", "the folder rc"), or null when there is none. */
  feedLabel(): string | null {
    const { text } = this.feedLocation();
    if (text === "") return null;
    try {
      return parseLocation(text, this.o.io).label;
    } catch {
      return text.length > 60 ? `${text.slice(0, 57)}...` : text;
    }
  }

  private location(): Location {
    return parseLocation(this.feedLocation().text, this.o.io);
  }

  // ─── The state ────────────────────────────────────────────────────────────────

  private read(): { state: UpdateState; problem: "unreadable" | null } {
    if (this.o.dir === null) return { state: this.memory, problem: null };
    return readUpdateState(this.o.dir, this.now());
  }

  private write(state: UpdateState): void {
    if (this.o.dir === null) {
      this.memory = state;
      return;
    }
    try {
      writeUpdateState(this.o.dir, state);
    } catch (error) {
      // What was learned is still told this once; the next look learns it again. It is said, not hidden.
      this.memory = state;
      this.o.warn?.(`updates: the state could not be written (${errName(error)})`);
    }
  }

  private facts(): UpdateFacts {
    const { text, byHand } = this.feedLocation();
    return {
      running: this.version,
      install: this.install,
      platform: this.platform,
      feed: { set: text !== "", label: this.feedLabel(), byHand },
      looking: this.running !== null,
    };
  }

  /** What the house knows, as the dashboard, the terminal and the landing tell it. */
  view(): UpdateView {
    const { state, problem } = this.read();
    return viewOf(this.withStarting(state), this.facts(), problem);
  }

  /** The state, with an update that has just been started counted as running (its updater takes a moment to say so itself). */
  private withStarting(state: UpdateState): UpdateState {
    const s = this.starting;
    if (!s) return state;
    if (state.inProgress || this.now() - s.at > 60_000) {
      this.starting = null;
      return state;
    }
    return { ...state, inProgress: { version: s.version, startedAt: new Date(s.at).toISOString(), runId: null } };
  }

  isLooking(): boolean {
    return this.running !== null;
  }

  /** Whether a release is allowed to be offered if it is a pre-release: the house is on one, or named its list by hand. */
  allowsPrereleases(): boolean {
    return this.feedLocation().byHand || isPrerelease(this.version);
  }

  /** The state itself, for the code that has to act on it (the daily look, and the update when it comes). */
  rawState(): UpdateState {
    return this.read().state;
  }

  // ─── Looking ──────────────────────────────────────────────────────────────────

  private nextDue(after: number): string {
    return new Date(after + LOOK_EVERY_MS + Math.floor(this.random() * LOOK_JITTER_MS)).toISOString();
  }

  /**
   * Look now. A look in progress is joined, not repeated. By hand it is limited to a few a minute (LookThrottled); the
   * daily look is not. Resolves to what the house now knows; a look that did not work is a view saying so, not a throw.
   */
  look(trigger: "manual" | "daily" = "manual"): Promise<UpdateView> {
    if (this.running) return this.running;
    // While an update runs nothing else writes the house's state or asks the host.
    if (this.read().state.inProgress) return Promise.resolve(this.view());
    if (trigger === "manual") {
      const at = this.now();
      while (this.manual.length > 0 && at - this.manual[0] > MANUAL_WINDOW_MS) this.manual.shift();
      if (this.manual.length >= MAX_MANUAL_LOOKS) return Promise.reject(new LookThrottled());
      this.manual.push(at);
    }
    const work = this.lookOnce().finally(() => {
      this.running = null;
    });
    this.running = work;
    return work;
  }

  /**
   * The list, read from where it is kept and believed: the signature checked against the keys this program carries, and
   * only then read as a list. Throws FeedError (the reason is in its message). The look uses it; so does `teiresias compat`.
   */
  async openFeed(): Promise<{ feed: Feed; location: Location }> {
    if (this.feedLocation().text === "") throw new FeedError("no-host", "No release host is set for this build.");
    const location = this.location();
    const files = await readFeedFiles(location, this.o.io);
    // Believed only once the signature has been checked, against keys that came with this program.
    verifyFeed(files.bytes, files.signature, this.o.keys ?? TRUSTED_RELEASE_KEYS);
    return { feed: parseFeed(files.bytes), location };
  }

  private async lookOnce(): Promise<UpdateView> {
    const at = this.now();
    const when = new Date(at).toISOString();
    const { byHand } = this.feedLocation();
    // What this look found, and only that: it is written over whatever the state is when the look ends (a switch turned off or a
    // version skipped while it was in flight must still be there).
    let lastLook: NonNullable<UpdateState["lastLook"]>;
    let found: { newest: UpdateState["newest"]; current: UpdateState["current"]; newestSeen: string | null; issued: string } | null = null;
    try {
      const { feed, location } = await this.openFeed();
      const known = this.read().state;
      // The clock, and (for the usual list only) the newest one accepted: an old list put back is refused; a list named by hand is held to neither floor.
      const issued = checkIssued(feed, { nowMs: at, floor: known.newestIssued, byHand });
      const decision = decide(feed, {
        running: this.version,
        platform: this.platform,
        source: this.install === "source",
        allowPre: byHand || isPrerelease(this.version),
        newestSeen: byHand ? null : known.newestSeen,
      });
      const here = feed.releases.find((r) => r.version === this.version);
      found = {
        newest: decision.release ? { release: { ...decision.release, notesUrl: addressOf(location, decision.release.notesUrl) }, archive: decision.archive, seenAt: when } : null,
        current: here ? { version: here.version, notesUrl: addressOf(location, here.notesUrl) } : null,
        newestSeen: decision.newestListed,
        issued,
      };
      lastLook = { at: when, outcome: decision.release ? "waiting" : decision.ahead ? "ahead" : "up-to-date", reason: null };
    } catch (error) {
      const reason = reasonOf(error);
      lastLook = { at: when, outcome: reason.code === "no-host" ? "no-host" : "couldnt-look", reason };
    }
    const latest = this.read().state;
    const next: UpdateState = { ...latest, lastLook, nextLookAt: this.nextDue(at) };
    if (found) {
      next.newest = found.newest;
      next.current = found.current;
      // A skip of a version that is now behind the running one means nothing any more.
      next.skipped = latest.skipped.filter((s) => compareVersions(s.version, this.version) > 0);
      // Only the usual list sets the floors; one named by hand (a candidate, a copied folder) never does.
      if (!byHand) {
        if (found.newestSeen !== null && (latest.newestSeen === null || compareVersions(found.newestSeen, latest.newestSeen) > 0)) next.newestSeen = found.newestSeen;
        if (latest.newestIssued === null || Date.parse(found.issued) > Date.parse(latest.newestIssued)) next.newestIssued = found.issued;
      }
    }
    this.write(next);
    return this.view();
  }

  /** Whether the daily look is due: the switch is on, a host is named, the house is not being set up or updated, and its time has come. */
  dueForDailyLook(): boolean {
    const { state } = this.read();
    if (!state.looking.on || state.inProgress || this.running) return false;
    if (this.feedLocation().text === "") return false;
    if (this.o.inSetup?.()) return false;
    if (state.nextLookAt === null) return true;
    return this.now() >= Date.parse(state.nextLookAt);
  }

  /** The first look of a house that has not looked: soon, at a random moment, not at the minute it starts. */
  scheduleFirstLookIfNone(): void {
    const { state } = this.read();
    if (state.nextLookAt !== null) return;
    this.write({ ...state, nextLookAt: new Date(this.now() + FIRST_LOOK_MIN_MS + Math.floor(this.random() * FIRST_LOOK_SPREAD_MS)).toISOString() });
  }

  // ─── What the person chooses ──────────────────────────────────────────────────

  /** "Look for updates about once a day". Remembered with when. */
  setLooking(on: boolean): UpdateView {
    const { state } = this.read();
    if (state.looking.on !== on) {
      // Turning looking on is the person's answer to a file that could not be read: it is no longer news.
      this.write({ ...state, looking: { on, changedAt: new Date(this.now()).toISOString() }, damaged: on ? null : state.damaged });
    }
    return this.view();
  }

  /** Stop treating the waiting version as waiting. A newer one is waiting again when it comes. */
  skip(version: string): UpdateView {
    const { state } = this.read();
    const waiting = waitingRelease(state, this.version);
    if (!isVersion(version) || !waiting || waiting.version !== version) {
      throw new NotTheWaitingVersion("That is not the version that is waiting, so there is nothing to skip.");
    }
    if (!state.skipped.some((s) => s.version === version)) {
      this.write({ ...state, skipped: [...state.skipped, { version, at: new Date(this.now()).toISOString() }] });
    }
    return this.view();
  }

  /** "Show 3.2.0 again". */
  unskip(version: string): UpdateView {
    const { state } = this.read();
    if (!state.skipped.some((s) => s.version === version)) {
      throw new NotTheWaitingVersion("That version was not skipped.");
    }
    this.write({ ...state, skipped: state.skipped.filter((s) => s.version !== version) });
    return this.view();
  }

  // ─── The update itself (src/updates/apply.ts) writes these ────────────────────

  /** The update is starting: no look is made, and the card says so, until it is cleared. An earlier put-back is no longer the news. */
  markInProgress(version: string, runId: string | null = null): void {
    const { state } = this.read();
    this.write({ ...state, inProgress: { version, startedAt: new Date(this.now()).toISOString(), runId }, putBack: null });
  }

  clearInProgress(): void {
    const { state } = this.read();
    if (state.inProgress) this.write({ ...state, inProgress: null });
  }

  /** The update took: each mind is to be told once, at its next landing. */
  recordUpdated(u: { version: string; from: string; notes: string[] }): void {
    const { state } = this.read();
    const at = new Date(this.now()).toISOString();
    this.write({
      ...state,
      updated: { version: u.version, from: u.from, at, notes: u.notes, told: [] },
      putBack: null,
      lastLook: { at, outcome: "up-to-date", reason: null },
    });
  }

  /** The update did not take and the old version was put back (or could not be). */
  recordPutBack(p: { version: string; note: string | null; failed: boolean; backup: string | null }): void {
    const { state } = this.read();
    this.write({ ...state, putBack: { version: p.version, at: new Date(this.now()).toISOString(), note: p.note, failed: p.failed, backup: p.backup } });
  }

  /** "Back to the house": the person has seen that an update did not take. */
  acknowledgePutBack(): UpdateView {
    const { state } = this.read();
    if (state.putBack && !state.inProgress) this.write({ ...state, putBack: null });
    return this.view();
  }

  // ─── Starting it, and following it ────────────────────────────────────────────

  /** What starts an update from the page (src/updates/starter.ts). Only the house's own server has one. */
  setStarter(starter: UpdateStarter | null): void {
    this.starter = starter;
  }

  get canStartFromPage(): boolean {
    return this.starter !== null;
  }

  /** Why the page may not start an update now (empty: it may). Reads the disk and the database; no network. */
  async readiness(): Promise<Refusal[]> {
    if (!this.starter) return [{ code: "mode-unknown", text: "Updating from this page is not available on this server. Run `teiresias update` in a terminal." }];
    return this.starter.refusals();
  }

  /** Start the update that waits. Checks again, and starts the updater, or says what is in the way. */
  async startUpdate(version: string): Promise<{ started: true; runId: string } | { started: false; refusals: Refusal[] }> {
    if (!this.starter) return { started: false, refusals: await this.readiness() };
    // A second click while the first is still starting: one update at a time.
    if (this.starting && this.now() - this.starting.at < 60_000 && !this.read().state.inProgress) {
      return { started: false, refusals: [{ code: "in-progress", text: "An update is already starting. Nothing was changed; wait for it." }] };
    }
    this.starting = { version, at: this.now() };
    try {
      const answer = await this.starter.start(version);
      if (!answer.started) this.starting = null;
      return answer;
    } catch (error) {
      this.starting = null;
      throw error;
    }
  }

  /** What the Update page follows: the progress file, and whether the updater that writes it is still there. */
  progress(): { progress: Progress | null; updater: "running" | "gone" | "damaged" | "none" } | null {
    if (this.o.dir === null) return null;
    const progress = readProgress(this.o.dir);
    // An updater's lock that is there and cannot be understood is not "no updater": it is said as damaged.
    const lock = inspectUpdaterLock(this.o.dir);
    const probe = this.o.probe ?? realProbe();
    return { progress, updater: lock.state === "absent" ? "none" : lock.state === "unreadable" ? "damaged" : updaterIsAlive(lock.value, probe) ? "running" : "gone" };
  }

  /** The text of the last update's log: the same text `teiresias update --log` prints. */
  lastLog(): { name: string; text: string } | null {
    return this.o.dir === null ? null : lastLog(this.o.dir);
  }

  // ─── Minds are told ───────────────────────────────────────────────────────────

  /** The update the house took lately, if this mind has not been told of it. */
  updatedFor(slug: string): UpdatedNotice | null {
    const { state } = this.read();
    const u = state.updated;
    if (!u || state.inProgress) return null;
    if (this.now() - Date.parse(u.at) > UPDATED_NEWS_DAYS * 86_400_000) return null;
    if (u.told.includes(slug.toUpperCase())) return null;
    return { version: u.version, from: u.from, notes: u.notes };
  }

  /** This mind has been told that the house moved. */
  markTold(slug: string): void {
    const { state } = this.read();
    if (!state.updated || state.updated.told.includes(slug.toUpperCase())) return;
    this.write({ ...state, updated: { ...state.updated, told: [...state.updated.told, slug.toUpperCase()] } });
  }

  /**
   * What each mind's landing says while an update waits: null when nothing waits or the person skipped it. Telling a
   * mind is all this is for: there is no way, here or anywhere a mind can reach, for a mind to start an update.
   */
  waitingForLanding(): WaitingUpdate | null {
    const view = this.view();
    if (view.status !== "waiting" || !view.release) return null;
    return { version: view.release.version, from: view.version, kind: view.release.kind, notes: view.release.notes, migrations: view.release.migrations.count };
  }

  /** What mind-facing code is given instead of this object: the one read a landing needs, and no way to do anything. */
  notice(): UpdateNotice {
    return Object.freeze({
      waitingForLanding: () => this.waitingForLanding(),
      updatedForLanding: (slug: string) => this.updatedFor(slug),
      toldAboutUpdate: (slug: string) => this.markTold(slug),
    });
  }
}

/** An address in the list as a link: an https address as it is, a path beside the list made whole when the list is at an address. */
function addressOf(location: Location, listed: string): string {
  if (listed.startsWith("https://") || location.kind !== "url") return listed;
  try {
    return new URL(listed, location.base).href;
  } catch {
    return listed;
  }
}

/** A sentence for a look that did not work, with a code for the program. */
export function reasonOf(error: unknown): Reason {
  if (error instanceof FeedError) return { code: error.code, text: error.message };
  return { code: "failed", text: `The look did not work (${errName(error)}). Nothing was changed.` };
}

const errName = (error: unknown): string => (error instanceof Error ? error.name : "error");

