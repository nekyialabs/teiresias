/**
 * The update itself: one engine, driven by two front doors (`teiresias update` and the Update page), that takes the waiting
 * version, and puts the old one back by itself if anything from the pause on goes wrong.
 *
 *   1  Check, before anything changes. The list is read and its signature checked again now (a remembered copy is never trusted
 *      for the archive's sha256), and the update is refused, changing nothing and writing nothing, in the cases refusals.ts names.
 *   2  Download the archive for this computer; its sha256 against the signed value before it is unpacked; unpack it beside the
 *      install and check it against its own SHA256SUMS; make sure it starts here, brings the migrations this install has, and
 *      brings the same Postgres major. The house is running and nothing has been changed.
 *   3  Pause: stop the house the way it was running, and hold the home's lock so nothing else starts it.
 *   4  Back up every mind and the house's files into `before-<version>` and read the backup back. This is done with the house
 *      paused, after the download and not before it: a put-back restores from this backup, so it has to hold everything the minds
 *      have written up to the moment nothing could write any more.
 *   5  Put the new version in place, keeping the old folder beside it.
 *   6  Run the new version's migrations, one mind at a time.
 *   7  Start the house again the way it was, and ask: the server answers, every mind answers, its migrations are all applied.
 *   8  Wake: write down that the update took, then record the result and that each mind is to be told.
 *   9  Only now tidy up: the old folder is KEPT beside the install (`<install>.previous-<version>`, marked as kept) until the next update that
 *      takes, so going back by hand is always possible; the ones earlier updates kept are removed, so at most one stays. The download's
 *      folder is removed. The backup stays.
 *
 * A failure in 1 or 2 changes nothing (the download and the staging are cleaned up). A failure from 3 on puts the house back: whatever
 * runs is stopped, the old folder returns to its place, every mind that may have been changed is restored from the backup, the old
 * version is started the way it was, and the same health check is made. (A failure of the backup itself, taken with the house paused
 * and before anything else was touched, is put back in the same way: there is nothing to restore, the old version is started again, and
 * the words say that the backup could not be made and nothing was updated.) If putting it back fails too, nothing more is touched
 * (neither folder, nor the backup), a hold is written so the house does not start into a half state, and the report says exactly what
 * to do by hand.
 *
 * Every step is written down as it goes (files.ts) before it is done, so an updater that dies (power, a kill) leaves enough to
 * finish putting things right (`recover`). The journal is written first and the results after: "finished" is written before the result
 * is recorded, and "restored" before the old version is started, so a recovery from any point goes forward from where the work really
 * was and never undoes an update that took or restores a database over what the old version has written since. Everything that touches
 * the computer goes through `Ops`, so the sequencing, the journal and the put-back can be tried against a fake
 * (tests/updates-apply.test.ts) and against the real thing (tests/updates-e2e.test.ts).
 */
import { existsSync, renameSync, rmSync } from "node:fs";
import path from "node:path";

import type { Layout } from "../install/paths";
import type { RestoreEvents } from "../install/restore-minds";
import type { FeedArchive, FeedRelease } from "./feed";
import type { Location } from "./fetch";
import {
  LOCK_FILE, clearHold, fileIn, inspectJournal, inspectUpdaterLock, readProgress, refreshUpdaterLock, releaseUpdaterLock, takeOverUpdaterLock, takeUpdaterLock, updaterIsAlive, writeHold,
  writeJournal, writeProgress,
  type HouseMode, type Journal, type Outcome, type ProcessProbe, type Progress, type ProgressResult, type ProgressStep, type ServiceKind, type UpdaterLock,
} from "./files";
import { KEPT_MARK, isKept, markKept, previousDirs, settleUpdateFiles, updateLeftovers } from "./guard";
import { SENTENCES, refusalsOf, type Facts, type Refusal } from "./refusals";
import { UpdateLog, stamp, wordsOf } from "./update-log";
import { changes, sizeWords, wordsFor, type WordsContext } from "./words";

/** Throw this from a test's hook to be the updater dying at that point: the engine does not catch it, as nothing would have. */
export class SimulatedCrash extends Error {
  constructor(readonly point: string) {
    super(`simulated crash at ${point}`);
    this.name = "SimulatedCrash";
  }
}

/** The update was asked to stop (Ctrl-C, a kill): before the pause it ends cleanly; after, it is put back. */
export class Interrupted extends Error {
  constructor() {
    super("The update was asked to stop.");
    this.name = "Interrupted";
  }
}

/** A refusal found after the download (the new program's own facts). */
export class EarlyRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EarlyRefusal";
  }
}

/** The house came up and did not answer as it should. */
export class HealthFailed extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HealthFailed";
  }
}

/** `recover` found nothing half-done (or an updater that is still there). Nothing was changed. */
export class NothingToRecover extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NothingToRecover";
  }
}

/** `recover` was asked while an updater is still running: refused, and nothing was changed (exit 1, as for an update that is refused). */
export class UpdaterRunning extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UpdaterRunning";
  }
}

/** `recover` found something half-done that it will not guess about. Nothing was changed, and the words say what to do by hand. */
export class CannotRecover extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CannotRecover";
  }
}

export interface MindRef {
  slug: string;
  label: string;
}

export interface VerifiedRelease {
  release: FeedRelease;
  archive: FeedArchive;
  /** Where the list was read, so what it names beside itself can be fetched from the same place. */
  location: Location;
}

export interface BackupMade {
  dir: string;
  name: string;
  bytes: number;
  /**
   * The minds the backup holds, read from its own manifest. Taken with the house paused, this is the list the rest of the update works
   * on: a mind made or deleted while the update downloaded is then neither migrated without a backup nor restored from one that lacks it.
   */
  minds?: MindRef[];
}

export interface StagedChecks {
  /** The migrations the installed program holds that the new one does not. */
  extraMigrations: string[];
  /** Postgres majors: the databases' and the new bundle's. */
  postgres: { cluster: number | null; target: number | null };
  /** The new program ran (`--version`) on this computer. */
  startsHere: boolean;
}

/** What the engine does in a Postgres of one version or the other. */
export interface Db {
  /** Run the new version's migrations on one mind; resolves to how many files were applied, and their names. */
  migrate(mind: MindRef): Promise<{ applied: number; summary: string[] }>;
  /** Put the minds' databases back from the backup (a new database is restored beside each and takes its name); resolves to the minds whose old copy is kept to be dropped once the old version has answered. */
  restore(backupDir: string, slugs: string[] | "all", events?: RestoreEvents): Promise<string[]>;
}

export interface Started {
  child: { pid: number | undefined } | null;
}

export interface HealthAnswer {
  ok: boolean;
  problem: string | null;
}

export interface Ops {
  now(): number;
  /** The minds of the house (for the rows and the words). */
  minds(): Promise<MindRef[]>;
  /** How the house is running now, and whether the service is there. */
  houseMode(): Promise<{ mode: HouseMode; service: ServiceKind | null; now: Facts["house"] }>;
  /** The list, read and verified again now; the version asked for must be in it, newer than the running one, with a build for this computer. */
  verified(to: string): Promise<VerifiedRelease | Refusal>;
  /** The facts step 1 judges (disk, health and the rest). */
  facts(v: VerifiedRelease, house: Facts["house"]): Promise<Facts>;
  /** Back up every mind and the house's files into `name`, and read the backup back. Called with the house paused and the home's lock held. */
  backup(name: string): Promise<BackupMade>;
  /** Download to the staging folder, check the checksum and unpack. Returns the program folder and the bytes downloaded. */
  download(v: VerifiedRelease, stagingDir: string): Promise<{ programDir: string; bytes: number }>;
  checkStaged(programDir: string): Promise<StagedChecks>;
  /** Stop the house the way it was running, and hold the home's lock (safe to call again when it is held already). */
  pause(mode: HouseMode): Promise<void>;
  /** Hold the lock no longer, so that a start can take it. */
  letGo(): void;
  /** The updater `pid` is gone (its lock says so, by process and start time): the home's lock it held is not a live one, whatever program has its number now. */
  forgetHold(pid: number): void;
  /** A Postgres of the new (`which: "new"`) or old version up for the work in `fn`; stopped after. */
  withDatabase<T>(which: "new" | "old", fn: (db: Db) => Promise<T>): Promise<T>;
  /** Start the house the way it was (a house that already answers is left); resolves when it answers. */
  start(mode: HouseMode, service: ServiceKind | null, which: "new" | "old"): Promise<Started>;
  /** Ask: the Postgres is up, every mind answers and, with `server`, the server does. */
  health(which: "new" | "old", server: boolean): Promise<HealthAnswer>;
  /** Stop a house this update started (and no other). */
  stopStarted(started: Started | null): Promise<void>;
  /** Drop the old copies of the databases a put-back replaced (the old version has answered). */
  discardReplaced(slugs: string[]): Promise<void>;
  /** The nightly work is running (the Mind's own scheduler answered). */
  nightlyWorkRuns(): Promise<boolean>;
  /** What the house remembers (updates.json). */
  state: {
    markInProgress(to: string, runId: string): void;
    clearInProgress(): void;
    recordUpdated(u: { version: string; from: string; notes: string[] }): void;
    /** The version the house has recorded as updated to, or null. */
    updatedVersion(): string | null;
    recordPutBack(p: { version: string; note: string | null; failed: boolean; backup: string | null }): void;
  };
  /** Remove a folder; false when it could not be (it is left). */
  removeTree(dir: string): Promise<boolean>;
  /** A folder that is in use now (on Windows, the program that is being replaced is the one that started the update): a program of its own removes it once it is not. False when none could be started. */
  removeLater(dir: string): boolean;
  /** The version of the program in a folder (its release.json), or null when there is none. */
  versionOf(dir: string): string | null;
}

export interface Timeouts {
  /** Renaming a folder that something still holds (a virus scanner on Windows) is tried this many times. */
  renameTries: number;
  renameWaitMs: number;
}

export interface EngineConfig {
  runId: string;
  from: string;
  to: string;
  layout: Layout;
  installDir: string;
  /** Tests only: called at each point of the sequence; throw SimulatedCrash to die there. */
  hook?: (point: string) => void | Promise<void>;
  /** True once something asked the updater to stop. */
  stopAsked?: () => boolean;
  timeouts?: Partial<Timeouts>;
  /** The updater's own process, for its lock. */
  process: { pid: number; startedAtMs: number; image: string | null };
  /** How a lock's updater is told from a dead one (recover). */
  probe?: ProcessProbe;
  heartbeatMs?: number;
}

export interface RunResult {
  outcome: Outcome;
  exit: 0 | 1 | 3;
  result: ProgressResult;
  /** The refusals, when the update was refused in step 1. */
  refusals: Refusal[];
}

/** The exit codes of `teiresias update` (the engine's own are 0, 1 and 3; 5 and 6 are what a front door says when the engine could not). */
export const EXIT_UPDATED = 0;
export const EXIT_FAILED = 1;
export const EXIT_PUT_BACK = 3;
/** The updater went away, or could not be confirmed started, after the house may have been touched: not safe to take for "nothing changed". `teiresias update --recover` says where things are. */
export const EXIT_STOPPED_PARTWAY = 5;
/** `teiresias update --recover` found nothing half-done (or an updater still there). Nothing was changed; it did not update anything. */
export const EXIT_NOTHING_TO_RECOVER = 6;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Rename, trying again for a moment: a folder on Windows can be held for a second by something that is looking at it. */
export async function renameDir(from: string, to: string, tries: number, waitMs: number): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt >= tries || (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES" && code !== "ENOTEMPTY")) throw error;
      await sleep(waitMs);
    }
  }
}

/** The name the old program is kept under: beside the install, with the version it was. */
export function previousDirOf(installDir: string, from: string, taken: (dir: string) => boolean = existsSync): string {
  const base = `${installDir}.previous-${from}`;
  if (!taken(base)) return base;
  for (let n = 2; ; n++) if (!taken(`${base}-${n}`)) return `${base}-${n}`;
}

export const stagingDirOf = (installDir: string, runId: string): string => `${installDir}.update-${runId}`;

/** The name the new program's folder is put aside under by a put-back: a name that is free, so no folder that was already there is ever deleted. */
export function failedDirOf(installDir: string, to: string, taken: (dir: string) => boolean = existsSync): string {
  const base = `${installDir}.failed-${to}`;
  if (!taken(base)) return base;
  for (let n = 2; ; n++) if (!taken(`${base}-${n}`)) return `${base}-${n}`;
}

export class Updater {
  private progress!: Progress;
  private journal!: Journal;
  private log!: UpdateLog;
  private names: string[] = [];
  private mindList: MindRef[] = [];
  private words!: WordsContext;
  private beat: NodeJS.Timeout | null = null;
  private startedMs = 0;
  private startedHouse: Started | null = null;
  private readonly stepStarted = new Map<string, number>();
  private logOpened = false;
  /** Whether anything but the lock is written yet. A run that is refused in step 1 writes nothing to the home (not the progress, not the journal, not the marks). */
  private persist = false;

  constructor(private readonly ops: Ops, private cfg: EngineConfig) {}

  private get home(): string {
    return this.cfg.layout.dataDir;
  }

  private at(point: string): void | Promise<void> {
    return this.cfg.hook?.(point);
  }

  private checkStop(): void {
    if (this.cfg.stopAsked?.()) throw new Interrupted();
  }

  private say(about: string, text: string): void {
    this.log.line(about, text);
    this.logOpened = true;
  }

  // ─── Writing down ───────────────────────────────────────────────────────────

  private save(): void {
    this.progress.heartbeatAt = new Date(this.ops.now()).toISOString();
    if (this.persist) writeProgress(this.home, this.progress);
  }

  private saveJournal(): void {
    if (this.persist) writeJournal(this.home, this.journal);
  }

  private step(id: string): ProgressStep {
    const found = this.progress.steps.find((s) => s.id === id);
    if (!found) throw new Error(`no step ${id}`);
    return found;
  }

  private addStep(id: string, kind: "forward" | "back", mind?: string): void {
    const w = wordsFor(id, this.words, mind);
    this.progress.steps.push({ id, kind, doing: w.doing, done: w.done, failed: w.failed, detail: null, line: w.line, short: null, state: "pending", ms: null });
  }

  private begin(id: string): void {
    const s = this.step(id);
    s.state = "running";
    this.stepStarted.set(id, this.ops.now());
    this.say(id, `begin: ${s.doing}`);
    this.save();
  }

  private took(id: string): number {
    return this.ops.now() - (this.stepStarted.get(id) ?? this.ops.now());
  }

  private finish(id: string, detail: string | null, short: string | null = null): void {
    const s = this.step(id);
    s.state = "done";
    s.ms = this.took(id);
    s.detail = detail;
    s.short = short;
    this.say(id, `done in ${s.ms} ms: ${s.done}${detail ? ` (${detail})` : ""}`);
    this.save();
  }

  private markFailed(id: string | null): void {
    const s = id ? this.progress.steps.find((x) => x.id === id) : this.progress.steps.find((x) => x.state === "running");
    if (!s) return;
    s.state = "failed";
    s.ms = this.took(s.id);
    s.detail = null;
  }

  // ─── The run ────────────────────────────────────────────────────────────────

  async run(): Promise<RunResult> {
    const { runId, from, to, layout, installDir } = this.cfg;
    this.startedMs = this.ops.now();
    const lock: UpdaterLock = {
      runId, pid: this.cfg.process.pid, startedAtMs: this.cfg.process.startedAtMs, image: this.cfg.process.image,
      heartbeatAt: new Date(this.startedMs).toISOString(), allowStart: false,
    };
    let mine = takeUpdaterLock(this.home, lock);
    if (!mine) {
      // A lock is there: a live updater's, or a leftover of one that is gone. A leftover whose update ended is taken away (by who the updater
      // was, never by how old the file is) and this one goes on; anything else is said as it is, and nothing of it is written over.
      const settled = this.cfg.probe ? settleUpdateFiles(this.home, this.cfg.probe, installDir) : null;
      if (settled?.kind === "none") mine = takeUpdaterLock(this.home, lock);
      if (!mine) {
        const refusal: Refusal =
          settled?.kind === "interrupted" ? { code: "interrupted", text: SENTENCES.interrupted }
          : settled?.kind === "damaged" ? { code: "damaged", text: SENTENCES.damaged(settled.files) }
          : settled?.kind === "leftovers" ? { code: "leftovers", text: SENTENCES.leftovers(settled.names) }
          : { code: "in-progress", text: SENTENCES.inProgress };
        return { outcome: "failed", exit: 1, refusals: [refusal], result: this.plainResult("failed", refusal.text) };
      }
    }
    this.log = new UpdateLog(this.home, this.startedMs, from, to, () => this.ops.now());
    this.progress = {
      format: 1, runId, from, to, startedAt: new Date(this.startedMs).toISOString(), mode: "", minds: [], steps: [], error: null,
      heartbeatAt: new Date(this.startedMs).toISOString(), result: null,
    };
    this.journal = {
      format: 1, runId, from, to, layout, installDir, previousDir: previousDirOf(installDir, from), stagingDir: stagingDirOf(installDir, runId),
      programDir: null, backupDir: null, backupName: null, mode: "none", swap: "none", dbTouched: [], phase: "checking", pausedAtMs: null,
      startedAtMs: this.startedMs, service: null, pgBin: null, notes: [], failedDir: null, newRan: false, replaced: [], backupDone: false, keptCopies: [],
    };
    this.words = { from, to, names: [], mode: "none" };
    // Nothing but the lock is written until step 1 has passed: a refused update leaves no trace in the home.
    this.beat = setInterval(() => {
      try {
        refreshUpdaterLock(this.home, { heartbeatAt: new Date(this.ops.now()).toISOString() }, runId);
        this.save();
      } catch {
        /* the next beat tries again */
      }
    }, this.cfg.heartbeatMs ?? 5_000);
    this.beat.unref();
    try {
      return await this.sequence();
    } finally {
      this.stopBeat();
    }
  }

  private stopBeat(): void {
    if (this.beat) clearInterval(this.beat);
    this.beat = null;
  }

  private async sequence(): Promise<RunResult> {
    const { to } = this.cfg;
    let verified: VerifiedRelease;
    try {
      await this.at("before:check");
      this.checkStop();
      const house = await this.ops.houseMode();
      this.journal.mode = house.mode;
      this.journal.service = house.service;
      const got = await this.ops.verified(to);
      if ("code" in got) return this.refused([got]);
      verified = got;
      const facts = await this.ops.facts(verified, house.now);
      const refusals = refusalsOf(facts);
      if (refusals.length > 0) return this.refused(refusals);
      this.mindList = await this.ops.minds();
      this.names = this.mindList.map((m) => m.label);
      this.words = { from: this.cfg.from, to, names: this.names, mode: house.mode };
      this.progress.mode = house.mode;
      this.progress.minds = this.names;
      this.buildSteps();
      this.journal.notes = verified.release.notes;
      // Step 1 has passed: from here the update is written down, and the house is told one is under way.
      this.persist = true;
      this.saveJournal();
      this.save();
      this.ops.state.markInProgress(to, this.cfg.runId);
      this.say("start", `update ${this.cfg.from} -> ${to}; the house is ${house.mode === "none" ? "not running" : house.mode === "service" ? "a service" : "running in the background"}`);
      await this.at("after:check");
    } catch (error) {
      if (error instanceof SimulatedCrash) throw error;
      return this.failedEarly(error);
    }

    // 2: the download and what is checked of it. Nothing is changed yet.
    try {
      await this.download(verified);
      // Asked to stop while nothing had been changed yet: it ends here, cleanly.
      this.checkStop();
    } catch (error) {
      if (error instanceof SimulatedCrash) throw error;
      return this.failedEarly(error);
    }

    // 3 to 8: from here a failure puts the old version back.
    try {
      await this.pause();
      await this.backup();
      await this.place();
      await this.migrate();
      await this.restart();
      await this.wake();
    } catch (error) {
      if (error instanceof SimulatedCrash) throw error;
      // An update that took (it was written down as finished) is never undone for what went wrong after that.
      if (this.journal.phase === "finished") this.say("wake", `after the update took: ${wordsOf(error)}`);
      else return this.putBack(error);
    }
    return this.cleanUp();
  }

  private buildSteps(): void {
    this.addStep("download", "forward");
    this.addStep("pause", "forward");
    this.addStep("backup", "forward");
    this.addStep("place", "forward");
    for (const m of this.mindList) this.addStep(`database:${m.slug}`, "forward", m.label);
    this.addStep("restart", "forward");
    this.addStep("wake", "forward");
  }

  // ─── 2 ──────────────────────────────────────────────────────────────────────

  private async download(v: VerifiedRelease): Promise<void> {
    await this.at("before:download");
    this.checkStop();
    this.begin("download");
    const got = await this.ops.download(v, this.journal.stagingDir);
    this.journal.programDir = got.programDir;
    this.saveJournal();
    const staged = await this.ops.checkStaged(got.programDir);
    if (!staged.startsHere) throw new EarlyRefusal("The new program would not start on this computer, so nothing was changed.");
    if (staged.extraMigrations.length > 0) throw new EarlyRefusal(SENTENCES.extraMigrations(staged.extraMigrations));
    if (staged.postgres.cluster !== null && staged.postgres.target !== null && staged.postgres.cluster !== staged.postgres.target) {
      throw new EarlyRefusal(SENTENCES.postgresMajor(staged.postgres.cluster, staged.postgres.target));
    }
    this.journal.phase = "downloaded";
    this.saveJournal();
    this.finish("download", `${sizeWords(got.bytes)} · matches the signed checksum`, "matches SHA256SUMS");
    await this.at("after:download");
  }

  // ─── 3 ──────────────────────────────────────────────────────────────────────

  private async pause(): Promise<void> {
    await this.at("before:pause");
    this.checkStop();
    this.begin("pause");
    this.journal.pausedAtMs = this.ops.now();
    this.journal.phase = "paused";
    this.saveJournal();
    await this.ops.pause(this.journal.mode);
    this.finish("pause", null);
    await this.at("after:pause");
  }

  // ─── 4 ──────────────────────────────────────────────────────────────────────

  /** The backup, with the house paused: what it holds is everything the minds had written when nothing could write any more. */
  private async backup(): Promise<void> {
    const { layout, to } = this.cfg;
    await this.at("before:backup");
    this.checkStop();
    this.begin("backup");
    let name = `before-${to}`;
    if (existsSync(path.join(layout.backupsDir, name))) name = `${name}-${stamp(this.ops.now())}`;
    // Written down before it is made: a backup that was begun and not finished is known by this, and taken away.
    this.journal.backupName = name;
    this.journal.backupDir = path.join(layout.backupsDir, name);
    this.saveJournal();
    await this.at("during:backup");
    const made = await this.ops.backup(name);
    if (made.minds) this.takeMinds(made.minds);
    this.words = { ...this.words, backup: made.name };
    this.journal.backupDir = made.dir;
    this.journal.backupDone = true;
    this.journal.phase = "backed-up";
    this.saveJournal();
    this.finish("backup", `${sizeWords(made.bytes)} · ${this.names.length > 1 ? "all" : "the mind"} checked · ${made.name}`, `${sizeWords(made.bytes)}, checked`);
    await this.at("after:backup");
  }

  /** From the backup on, the update works on the minds the backup holds: the rows on the page follow, in the backup's order. */
  private takeMinds(list: MindRef[]): void {
    const was = this.progress.minds;
    const rowsNow = this.progress.steps.filter((s) => s.id.startsWith("database:")).map((s) => s.id).join(",");
    if (list.map((m) => `database:${m.slug}`).join(",") === rowsNow) {
      this.mindList = list;
      return;
    }
    this.mindList = list;
    this.names = list.map((m) => m.label);
    this.words = { ...this.words, names: this.names };
    this.progress.minds = this.names;
    const kept = this.progress.steps.filter((s) => !s.id.startsWith("database:"));
    const at = kept.findIndex((s) => s.id === "restart");
    this.progress.steps = at < 0 ? kept : kept.slice(0, at);
    for (const m of list) this.addStep(`database:${m.slug}`, "forward", m.label);
    if (at >= 0) this.progress.steps.push(...kept.slice(at));
    this.say("backup", `the minds changed while the update downloaded (${was.join(", ") || "none"} -> ${this.names.join(", ") || "none"}); it goes on with the ones the backup holds`);
    this.save();
  }

  // ─── 5 ──────────────────────────────────────────────────────────────────────

  private async place(): Promise<void> {
    const { installDir, from } = this.cfg;
    const j = this.journal;
    const t = { renameTries: 40, renameWaitMs: 250, ...this.cfg.timeouts };
    await this.at("before:place");
    this.checkStop();
    this.begin("place");
    j.swap = "moving";
    this.saveJournal();
    // A mark left in the install by a folder that was swapped back by hand is not this update's to carry into its previous folder.
    rmSync(path.join(installDir, KEPT_MARK), { force: true });
    await renameDir(installDir, j.previousDir, t.renameTries, t.renameWaitMs);
    j.swap = "install-moved";
    this.saveJournal();
    await this.at("between:swap");
    j.swap = "placing";
    this.saveJournal();
    await renameDir(j.programDir!, installDir, t.renameTries, t.renameWaitMs);
    j.swap = "placed";
    j.phase = "swapped";
    this.saveJournal();
    // worded: DRAFT (Fable), awaiting Simon
    this.finish("place", `${from} kept beside it until the next update`, `${from} kept beside it`);
    await this.at("after:place");
  }

  // ─── 6 ──────────────────────────────────────────────────────────────────────

  private async migrate(): Promise<void> {
    await this.at("before:migrate");
    await this.ops.withDatabase("new", async (db) => {
      for (const mind of this.mindList) {
        this.checkStop();
        const id = `database:${mind.slug}`;
        this.begin(id);
        // Written before the change is begun: if the updater dies in it, this mind is among those to be restored.
        this.journal.dbTouched = [...new Set([...this.journal.dbTouched, mind.slug])];
        this.saveJournal();
        await this.at(`during:migrate:${mind.slug}`);
        const r = await db.migrate(mind);
        this.finish(id, r.applied === 0 ? "no change" : `${changes(r.applied)}${r.summary.length > 0 ? ` · ${r.summary.join(", ")}` : ""}`, r.applied === 0 ? "no change" : changes(r.applied));
      }
    });
    this.journal.phase = "migrated";
    this.saveJournal();
    await this.at("after:migrate");
  }

  // ─── 7 ──────────────────────────────────────────────────────────────────────

  private async restart(): Promise<void> {
    const j = this.journal;
    await this.at("before:restart");
    this.checkStop();
    this.begin("restart");
    // The new house migrates every mind again when it starts (and a mind added from the dashboard may be among them), so from here any may have been
    // touched; and it may be given writes that a put-back does not keep, which the words then say.
    j.dbTouched = this.mindList.map((m) => m.slug);
    j.newRan = true;
    this.saveJournal();
    this.ops.letGo();
    refreshUpdaterLock(this.home, { allowStart: true }, this.cfg.runId);
    this.startedHouse = await this.ops.start(j.mode, j.service, "new");
    j.phase = "started";
    this.saveJournal();
    await this.at("started");
    await this.checkNew();
    await this.at("after:restart");
  }

  /** The new house answers: the server and every mind; and a house that was not running is stopped again. */
  private async checkNew(): Promise<void> {
    const j = this.journal;
    const health = await this.ops.health("new", true);
    if (!health.ok) throw new HealthFailed(health.problem ?? "something does not answer");
    if (j.mode === "none") {
      await this.ops.stopStarted(this.startedHouse ?? { child: null });
      this.startedHouse = null;
    }
    this.finish("restart", this.names.length > 0 ? this.names.map((n) => `${n} answered`).join(" · ") : null);
  }

  // ─── 8 ──────────────────────────────────────────────────────────────────────

  private async wake(): Promise<void> {
    const { from, to } = this.cfg;
    await this.at("before:wake");
    this.begin("wake");
    if (this.journal.mode !== "none" && !(await this.ops.nightlyWorkRuns())) throw new HealthFailed("the nightly work did not start");
    refreshUpdaterLock(this.home, { allowStart: false }, this.cfg.runId);
    this.finish("wake", null);
    // The update has taken. That is written down before anything is recorded: a recovery from any point after this goes forward, and never
    // puts back an update that took.
    this.journal.phase = "finished";
    this.saveJournal();
    await this.at("between:finished");
    this.record(from, to);
    await this.at("after:wake");
  }

  /** What the house remembers of an update that took: each mind is to be told, and nothing is under way. */
  private record(from: string, to: string): void {
    this.ops.state.recordUpdated({ version: to, from, notes: this.journal.notes });
    this.ops.state.clearInProgress();
  }

  // ─── 9 ──────────────────────────────────────────────────────────────────────

  private async cleanUp(): Promise<RunResult> {
    const j = this.journal;
    await this.at("before:cleanup");
    // The old program stays beside the install until the next update that takes, so that going back by hand is always possible. It is marked
    // as kept (a restore into a fresh home brings no journal to say so), and the ones earlier updates kept go, so at most one stays. (Only
    // when this one is there: with nothing kept, an older one is the only old program there is, and it is left.)
    let keptName: string | null = null;
    let older: boolean | "later" | null = null;
    if (existsSync(j.previousDir)) {
      keptName = path.basename(j.previousDir);
      // worded: DRAFT (Fable), awaiting Simon
      if (!markKept(j.previousDir, { from: this.cfg.from, to: this.cfg.to, at: new Date(this.ops.now()).toISOString() }) && !isKept(j.previousDir)) {
        this.say("cleanup", `${keptName} is kept beside the install, but could not be marked as kept`);
      } else this.say("cleanup", `${this.cfg.from} is kept beside the install as ${keptName} until the next update`);
      for (const dir of previousDirs(j.installDir)) {
        if (dir === j.previousDir) continue;
        const removed = await this.ops.removeTree(dir);
        const later = !removed && this.ops.removeLater(dir);
        if (!removed) this.say("cleanup", later ? `${path.basename(dir)}, kept by an earlier update, is still in use; it will be removed as soon as it is not` : `${path.basename(dir)}, kept by an earlier update, could not be removed; it is left beside the install`);
        // false beats "later" beats true
        const now: boolean | "later" = removed ? true : later ? "later" : false;
        older = older === false || now === false ? false : older === "later" || now === "later" ? "later" : true;
      }
    }
    if (!(await this.ops.removeTree(j.stagingDir))) this.ops.removeLater(j.stagingDir);
    const result = this.finishWith("updated", { error: null, summary: `${this.cfg.to} is in.`, oldRemoved: older, kept: keptName });
    return { outcome: "updated", exit: 0, result, refusals: [] };
  }

  // ─── Ends ───────────────────────────────────────────────────────────────────

  private plainResult(outcome: Outcome, summary: string): ProgressResult {
    return { outcome, at: new Date(this.ops.now()).toISOString(), totalMs: 0, pausedMs: null, summary, error: null, backup: null, oldRemoved: null, writesDropped: false };
  }

  private finishWith(outcome: Outcome, o: { error: ProgressResult["error"]; summary: string; oldRemoved: boolean | "later" | null; kept?: string | null }): ProgressResult {
    const now = this.ops.now();
    const result: ProgressResult = {
      outcome,
      at: new Date(now).toISOString(),
      totalMs: now - this.startedMs,
      pausedMs: this.journal.pausedAtMs === null ? null : now - this.journal.pausedAtMs,
      summary: o.summary,
      error: o.error,
      backup: this.journal.backupName,
      oldRemoved: o.oldRemoved,
      kept: o.kept ?? null,
      writesDropped: outcome === "put-back" && this.journal.newRan,
    };
    this.progress.result = result;
    // "finished" is an update that took; a put-back that failed is still to be finished (recover), and any other end is just an end.
    this.journal.phase = outcome === "updated" ? "finished" : outcome === "put-back-failed" ? "putting-back" : "ended";
    this.saveJournal();
    this.save();
    if (this.logOpened) this.say("end", `${outcome}: ${o.summary}`);
    releaseUpdaterLock(this.home, this.cfg.runId);
    return result;
  }

  /** The update was refused: nothing was changed, nothing is left in the home but what was there (the lock is let go), and no log is made of a thing that did not happen. */
  private refused(refusals: Refusal[]): RunResult {
    releaseUpdaterLock(this.home, this.cfg.runId);
    return { outcome: "failed", exit: 1, refusals, result: this.plainResult("failed", refusals.map((r) => r.text).join(" ")) };
  }

  /** A failure before the pause: the download and the staging are cleaned up, nothing else was touched. */
  private async failedEarly(error: unknown): Promise<RunResult> {
    const text = error instanceof EarlyRefusal ? error.message : error instanceof Interrupted ? error.message : wordsOf(error);
    const running = this.progress.steps.find((s) => s.state === "running") ?? null;
    // What happened is written down, even when it happened before step 1 was done (an error, as against a refusal).
    this.persist = true;
    this.markFailed(running?.id ?? null);
    this.say(running?.id ?? "check", `failed: ${text}`);
    if (!(error instanceof EarlyRefusal || error instanceof Interrupted)) this.progress.error = { step: running?.id ?? "check", text };
    this.save();
    await this.ops.removeTree(this.journal.stagingDir).catch(() => false);
    this.ops.state.clearInProgress();
    const summary =
      error instanceof Interrupted ? "The update was stopped before it changed anything."
      : error instanceof EarlyRefusal ? text
      : `It stopped before it changed anything: ${running ? this.words && wordsFor(running.id, this.words, this.mindList.find((m) => `database:${m.slug}` === running.id)?.label).failed.toLowerCase() : "it could not be checked"}.`;
    const result = this.finishWith("failed", {
      error: error instanceof EarlyRefusal || error instanceof Interrupted ? null : { step: running?.id ?? "check", text },
      summary,
      oldRemoved: null,
    });
    return { outcome: "failed", exit: 1, result, refusals: [] };
  }

  // ─── Putting it back ────────────────────────────────────────────────────────

  /** From the pause on: put the old version back, restore what may have been changed, start it the way it was, and ask. */
  private async putBack(cause: unknown): Promise<RunResult> {
    const running = this.progress.steps.find((s) => s.state === "running");
    const text = cause instanceof Interrupted ? "The update was asked to stop." : cause instanceof HealthFailed ? `The new version did not come up as it should: ${cause.message}.` : wordsOf(cause);
    this.say(running?.id ?? "update", `FAILED: ${text}`);
    this.markFailed(running?.id ?? null);
    this.progress.error = { step: running?.id ?? "update", text };
    if (this.journal.phase !== "restored") this.journal.phase = "putting-back";
    this.saveJournal();
    this.save();
    await this.at("before:put-back");
    return this.undo({ step: running?.id ?? "update", text });
  }

  /** A backup that was begun and did not finish is not a backup: it is taken away, so no half of one is mistaken for one. */
  private async dropUnfinishedBackup(): Promise<void> {
    const j = this.journal;
    if (j.backupDone || !j.backupDir || !j.backupName) return;
    // Only a folder that is this update's own: inside the backups folder and named for it.
    if (path.dirname(j.backupDir) !== j.layout.backupsDir || !j.backupName.startsWith("before-")) return;
    await this.ops.removeTree(j.backupDir).catch(() => false);
    j.backupName = null;
    j.backupDir = null;
    this.saveJournal();
  }

  /**
   * The put-back proper, shared by a failed update and by `recover`: what has to be undone is read from the journal and the folders as
   * they are, not from where the code believes it was.
   */
  private async undo(error: { step: string; text: string }): Promise<RunResult> {
    const j = this.journal;
    const { from, to } = this.cfg;
    await this.dropUnfinishedBackup();
    const folderWork = j.swap !== "none";
    const restoreWork = j.dbTouched.length > 0;
    const somethingElseRuns = restoreWork || folderWork || j.newRan || this.startedHouse !== null;
    if (folderWork) this.addOnce("put-back");
    if (restoreWork) this.addOnce("restore");
    this.addOnce("restart-back");
    try {
      if (somethingElseRuns) {
        // Whatever is running is stopped first, and the lock held again.
        await this.ops.stopStarted(this.startedHouse).catch(() => undefined);
        this.startedHouse = null;
        await this.ops.pause(j.mode);
      }
      if (folderWork) {
        this.begin("put-back");
        await this.putFoldersBack();
        this.finish("put-back", null);
        await this.at("after:put-back-folders");
      }
      if (restoreWork) {
        this.begin("restore");
        if (!j.backupDir) throw new Error("There is no backup to restore from.");
        const restored = await this.ops.withDatabase("old", (db) =>
          db.restore(j.backupDir!, j.dbTouched, {
            // Each mind's swap is written down before it is made (the journal knows a mind's old copy is about to exist, even if the update dies between
            // the two renames), and a copy an earlier try left is named as it is kept.
            swapping: (slug) => {
              if (!j.replaced.includes(slug)) j.replaced.push(slug);
              this.saveJournal();
            },
            kept: (slug, name) => {
              j.keptCopies.push(name);
              this.saveJournal();
              this.say("restore", `a copy of ${slug}'s database from an earlier try was found and kept as ${name}`);
            },
          }),
        );
        // Written down before anything else is done: the databases are back as the backup held them, and no later try (a recovery) may restore
        // them again over what the old version writes from now on. The old copies are kept until the old version has answered.
        j.replaced = [...new Set([...j.replaced, ...restored])];
        j.dbTouched = [];
        j.phase = "restored";
        this.saveJournal();
        this.finish("restore", "checked against the backup", "checked");
        await this.at("after:restore");
      }
      this.begin("restart-back");
      this.ops.letGo();
      refreshUpdaterLock(this.home, { allowStart: true }, this.cfg.runId);
      const started = await this.ops.start(j.mode, j.service, "old");
      const health = await this.ops.health("old", true);
      if (!health.ok) throw new HealthFailed(health.problem ?? "something does not answer");
      // The old version has answered: only now are the old copies of the databases dropped (while its Postgres is up, which a house that was
      // not running has only until it is stopped again).
      if (j.replaced.length > 0) {
        await this.ops.discardReplaced(j.replaced).catch((e: unknown) => this.say("restore", `the old copies of the databases were left (${wordsOf(e)})`));
        j.replaced = [];
        this.saveJournal();
      }
      if (j.mode === "none") await this.ops.stopStarted(started);
      refreshUpdaterLock(this.home, { allowStart: false }, this.cfg.runId);
      this.finish("restart-back", this.names.length > 0 ? this.names.map((n) => `${n} answered`).join(" · ") : null);
      await this.at("after:restart-back");
    } catch (second) {
      if (second instanceof SimulatedCrash) throw second;
      return this.putBackFailed(error, second);
    }
    // It is back. The new program's folder and the staging are taken away only now.
    await this.at("during:final-removal");
    if (j.failedDir) await this.ops.removeTree(j.failedDir).catch(() => false);
    await this.ops.removeTree(j.stagingDir).catch(() => false);
    this.ops.state.recordPutBack({ version: to, note: error.text.replace(/\s*\n+\s*/g, " ").slice(0, 400), failed: false, backup: j.backupName });
    this.ops.state.clearInProgress();
    const summary =
      error.step === "backup" ? `The backup could not be made, so nothing was updated. The house is back on ${from}, as it was.`
      : j.newRan ? `It didn't take, so the house is back on ${from}, with the minds as they were when the update began. Anything written in the moments ${to} was running is not kept.`
      : `It didn't take, so the house is back on ${from}. Nothing was lost.`;
    const result = this.finishWith("put-back", { error, summary: summary + this.keptWords(), oldRemoved: null });
    return { outcome: "put-back", exit: 3, result, refusals: [] };
  }

  /** A sentence about copies of databases an earlier try left that were kept (and not dropped), or nothing. */
  private keptWords(): string {
    const names = this.journal.keptCopies;
    return names.length === 0 ? "" : ` A copy of a database an earlier try left was kept as ${names.join(", ")}; it may hold what that run wrote, so it is yours to look at and drop.`;
  }

  private addOnce(id: string): void {
    if (!this.progress.steps.some((s) => s.id === id)) this.addStep(id, "back");
  }

  /** The program folders as they were, whatever order they were left in. */
  private async putFoldersBack(): Promise<void> {
    const { installDir, to } = this.cfg;
    const j = this.journal;
    const t = { renameTries: 40, renameWaitMs: 250, ...this.cfg.timeouts };
    // What is in each folder decides, not where the code believes it was: the folders are looked at.
    const inInstall = existsSync(installDir) ? this.ops.versionOf(installDir) : null;
    const inPrevious = existsSync(j.previousDir) ? this.ops.versionOf(j.previousDir) : null;
    if (inInstall === this.cfg.from) {
      // The old program is in its place already (the swap had not begun, or has been undone).
    } else if (inPrevious === this.cfg.from) {
      if (existsSync(installDir)) {
        // The new one is in the old one's place: it goes aside, the old one comes back. The name it goes aside under is free, and written down
        // first: a folder that was already there is never deleted for it.
        if (!j.failedDir) {
          j.failedDir = failedDirOf(installDir, to);
          this.saveJournal();
        }
        await renameDir(installDir, j.failedDir, t.renameTries, t.renameWaitMs);
        await this.at("between:put-back");
      }
      await renameDir(j.previousDir, installDir, t.renameTries, t.renameWaitMs);
    } else {
      throw new Error(`The old program (${this.cfg.from}) is in neither of the folders it should be in, so it was not put back.`);
    }
    j.swap = "none";
    this.saveJournal();
  }

  /** Putting it back failed too. Nothing more is touched; a hold keeps the house from starting into a half state; the words say what to do. */
  private async putBackFailed(error: { step: string; text: string }, second: unknown): Promise<RunResult> {
    const j = this.journal;
    const reason = second instanceof HealthFailed ? `the old version did not come up either: ${second.message}` : wordsOf(second);
    this.say("put-back", `FAILED TOO: ${reason}`);
    this.markFailed(null);
    const where = j.backupDir ?? path.join(j.layout.backupsDir, "(the update's backup)");
    const summary =
      `It didn't take, and putting ${this.cfg.from} back did not work either (${reason.split("\n")[0]}). Nothing was deleted: the backup is at ${where}` +
      (existsSync(j.previousDir) ? `, and ${j.previousDir} holds the old program` : "") +
      (j.replaced.length > 0 ? `; the databases as the failed update left them are kept beside the restored ones, under names ending _replaced` : "") +
      (j.keptCopies.length > 0 ? `; a copy of a database an earlier try left was kept as ${j.keptCopies.join(", ")} (it may hold what that run wrote)` : "") +
      `. Run \`teiresias update --recover\` to try again, or restore the backup by hand: \`teiresias restore "${where}" --force\`.`;
    try {
      writeHold(this.home, { at: new Date(this.ops.now()).toISOString(), runId: this.cfg.runId, from: this.cfg.from, to: this.cfg.to, backup: j.backupDir, reason: summary });
    } catch {
      /* the progress file says it anyway */
    }
    this.ops.state.recordPutBack({ version: this.cfg.to, note: summary, failed: true, backup: j.backupDir });
    this.ops.state.clearInProgress();
    const result = this.finishWith("put-back-failed", { error: { step: error.step, text: `${error.text}\nThen, putting it back: ${reason}` }, summary, oldRemoved: null });
    return { outcome: "put-back-failed", exit: 3, result, refusals: [] };
  }

  // ─── Finishing an update that died ──────────────────────────────────────────

  /**
   * An updater that died left a journal. Finish what it was doing, by what the journal and the folders say and not by where it believed
   * it was: an update that was written down as finished stands and is tidied; one that had stopped nothing is cleaned up; one whose new
   * house was started and answers as it should goes forward to its end; any other is put back as a failed update is, and a mind whose
   * databases were already restored is never restored again. Throws NothingToRecover when there was no update to recover (or one is
   * still running), and CannotRecover where the journal cannot be read and folders of an update are about.
   */
  async recover(): Promise<RunResult> {
    const home = this.home;
    const seenLock = inspectUpdaterLock(home);
    if (seenLock.state === "ok" && this.cfg.probe && updaterIsAlive(seenLock.value, this.cfg.probe)) throw new UpdaterRunning("An update is already running. Nothing was changed; wait for it to finish.");
    // Dead by its process and its start time. The home's lock it held says "live" to anything that only looks at the number and how fresh the
    // lock is (a program that was started since can have been given that number), so it is cleared by what is known here.
    if (seenLock.state === "ok") this.ops.forgetHold(seenLock.value.pid);
    this.startedMs = this.ops.now();
    const seenJournal = inspectJournal(home);
    if (seenJournal.state === "unreadable") return this.recoverBlind(seenJournal.why);
    const journal = seenJournal.state === "ok" ? seenJournal.value : null;
    const dropLock = (): void => rmSync(fileIn(home, LOCK_FILE), { force: true });
    if (!journal) {
      // Folders of an update beside the program and no journal to say what they are: no guess is made (the house does not start with them there either).
      if (updateLeftovers(this.cfg.installDir).length > 0) return this.recoverBlind("is missing");
      // An updater died before it wrote anything down, or never started: only the marks are cleared.
      this.ops.state.clearInProgress();
      dropLock();
      throw new NothingToRecover("No update was under way.");
    }
    if (journal.phase === "ended") {
      this.ops.state.clearInProgress();
      dropLock();
      throw new NothingToRecover("The last update has ended; there is nothing left to finish.");
    }
    const tidy = (!existsSync(journal.previousDir) || isKept(journal.previousDir)) && previousDirs(journal.installDir).every((d) => d === journal.previousDir);
    if (journal.phase === "finished" && tidy && !existsSync(journal.stagingDir) && this.ops.state.updatedVersion() === journal.to) {
      // The update took long ago and everything about it is tidy: there is nothing left to finish, and its result is not written again.
      this.ops.state.clearInProgress();
      dropLock();
      throw new NothingToRecover("The last update finished and everything about it is tidy; there is nothing left to finish.");
    }
    this.cfg = { ...this.cfg, from: journal.from, to: journal.to, installDir: journal.installDir, runId: journal.runId, layout: journal.layout };
    this.journal = journal;
    this.persist = true;
    this.log = new UpdateLog(this.home, journal.startedAtMs, journal.from, journal.to, () => this.ops.now());
    this.startedMs = journal.startedAtMs;
    this.mindList = await this.ops.minds();
    this.names = this.mindList.map((m) => m.label);
    this.words = { from: journal.from, to: journal.to, names: this.names, mode: journal.mode, backup: journal.backupName };
    const progress = readProgress(home);
    this.progress = progress && progress.runId === journal.runId ? progress : {
      format: 1, runId: journal.runId, from: journal.from, to: journal.to, startedAt: new Date(journal.startedAtMs).toISOString(), mode: journal.mode,
      minds: this.names, steps: [], error: null, heartbeatAt: new Date(this.startedMs).toISOString(), result: null,
    };
    if (this.progress.steps.length === 0) this.buildSteps();
    this.progress.result = null;
    // The dead updater's lock is replaced by ours in one step, so there is never a moment with no lock for a start to slip through.
    const mine: UpdaterLock = {
      runId: journal.runId, pid: this.cfg.process.pid, startedAtMs: this.cfg.process.startedAtMs, image: this.cfg.process.image,
      heartbeatAt: new Date(this.ops.now()).toISOString(), allowStart: false,
    };
    if (!takeOverUpdaterLock(home, mine, seenLock)) throw new NothingToRecover("Another updater has just started.");
    // A hold keeps the house from starting into a half state; this is the one thing that is allowed to try to end it (and writes it again if it cannot).
    clearHold(home);
    this.ops.state.markInProgress(journal.to, journal.runId);
    this.beat = setInterval(() => {
      try {
        refreshUpdaterLock(this.home, { heartbeatAt: new Date(this.ops.now()).toISOString() }, journal.runId);
      } catch {
        /* next beat */
      }
    }, this.cfg.heartbeatMs ?? 5_000);
    this.beat.unref();
    this.say("recover", `finishing an update that stopped (phase ${journal.phase}, folders ${journal.swap}, databases touched: ${journal.dbTouched.length})`);
    try {
      if (journal.phase === "finished") {
        // Done, and the updater died as it was recording it or tidying: the update stands, the house is told if it was not yet, and the old folder goes.
        if (this.ops.state.updatedVersion() !== journal.to) this.record(journal.from, journal.to);
        else this.ops.state.clearInProgress();
        return await this.cleanUp();
      }
      if ((journal.phase === "checking" || journal.phase === "downloaded") && journal.swap === "none" && journal.dbTouched.length === 0) {
        // It had not got as far as stopping anything. Nothing was changed but the download, which goes.
        await this.ops.removeTree(journal.stagingDir);
        this.ops.state.clearInProgress();
        const result = this.finishWith("failed", { error: null, summary: "The update stopped before it changed anything. The download was cleaned up.", oldRemoved: null });
        return { outcome: "failed", exit: 1, result, refusals: [] };
      }
      if (journal.phase === "started" && journal.swap === "placed") {
        // The new house was started when the updater died. If it answers as it should the update goes forward from here; if not, it is put back.
        try {
          this.begin("restart");
          await this.checkNew();
          await this.wake();
        } catch (error) {
          if (error instanceof SimulatedCrash) throw error;
          if (this.journal.phase !== "finished") return await this.putBack(error);
          this.say("wake", `after the update took: ${wordsOf(error)}`);
        }
        return await this.cleanUp();
      }
      if (this.journal.phase !== "restored") this.journal.phase = "putting-back";
      this.saveJournal();
      return await this.undo({ step: "interrupted", text: "The update stopped part-way (the updater was ended, or the computer lost power)." });
    } finally {
      this.stopBeat();
    }
  }

  /**
   * The journal cannot be read. With no folder of an update beside the program there is nothing half-done to find: the unreadable file is
   * taken away and the marks cleared. With one there is no telling how far the update got, and this does not guess: it changes nothing and
   * says what to do by hand.
   */
  private recoverBlind(why: string): never {
    const { installDir, layout } = this.cfg;
    const leftovers = updateLeftovers(installDir);
    const home = this.home;
    if (leftovers.length === 0) {
      rmSync(fileIn(home, "journal.json"), { force: true });
      rmSync(fileIn(home, LOCK_FILE), { force: true });
      clearHold(home);
      this.ops.state.clearInProgress();
      throw new NothingToRecover(`The update's journal (journal.json) ${why}, and no folder of an update is beside the program, so nothing was half-done. The file was taken away.`);
    }
    throw new CannotRecover(
      `The update's journal (journal.json) ${why}, and ${leftovers.join(", ")} ${leftovers.length === 1 ? "is" : "are"} beside the program, so there is no telling how far the update got, and nothing was changed. ` +
        `The folder named .previous-<version> holds the program that ran before. To put things right by hand: stop the house, move the program's folder aside and the previous one into its place, ` +
        `then restore the newest backup in ${layout.backupsDir} with \`teiresias restore "<that backup>" --force\`.`,
    );
  }
}

export { changes };
