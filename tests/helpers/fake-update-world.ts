// A small pretend computer for the update engine (src/updates/apply.ts): real folders in a temp directory for the install, the
// staging, the backups and the home; and a pretend house and pretend databases that the engine's operations change. The point is to
// try the sequence, the journal and the put-back at every step, fast, with nothing real in the way. (tests/updates-e2e.test.ts is the
// real thing.)
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { SimulatedCrash, type Db, type EngineConfig, HealthAnswer, MindRef, Ops, StagedChecks, VerifiedRelease } from "../../src/updates/apply";
import type { Facts, Refusal } from "../../src/updates/refusals";
import { updateLeftovers } from "../../src/updates/guard";
import { LOCK_FILE, damagedFiles, fileIn, readHold, readJournal, type HouseMode } from "../../src/updates/files";
import { Updates } from "../../src/updates/updates";
import { resolveLayout, type Layout } from "../../src/install/paths";
import { makeRelease } from "./updates-fixtures";

export interface Failures {
  /** Throw (a database's own words) when this mind is migrated. */
  migrate?: Record<string, Error>;
  /** Throw when restoring from the backup. */
  restore?: Error;
  start?: Error;
  /** Health of the new / old version. */
  healthNew?: string;
  healthOld?: string;
  pause?: Error;
  verified?: Refusal;
  facts?: Partial<Facts>;
  staged?: Partial<StagedChecks>;
  backup?: Error;
  download?: Error;
  nightly?: boolean;
  place?: boolean;
}

export class World {
  readonly root = mkdtempSync(path.join(os.tmpdir(), "updates-world-"));
  readonly layout: Layout;
  readonly install: string;
  readonly home: string;
  readonly minds: MindRef[] = [{ slug: "WREN", label: "Wren" }, { slug: "ORRIN", label: "Orrin" }];
  /** What is running: nothing, or the version in the install folder at the time it was started. */
  running: string | null = null;
  held = false;
  /** Each mind's database: the changes applied to it. */
  db = new Map<string, string[]>([["WREN", ["0001", "0002"]], ["ORRIN", ["0001", "0002"]]]);
  readonly snapshots = new Map<string, Map<string, string[]>>();
  /** Minds whose replaced database copy is kept (a restore makes one; it is dropped when the old version has answered). */
  replacedCopies = new Map<string, string[]>();
  /** Copies of databases that a restore found left by an earlier try and kept under another name (never dropped). */
  keptCopies: string[] = [];
  /** A crash for a test: after the live database was moved aside and before the restored one took its name. */
  crashBetweenRenames: string | null = null;
  /** The restore of the next mind throws, once this mind has been swapped in (a mind restored and the next one failing). */
  failAfterSwapOf: string | null = null;
  /** How many times the minds were restored from a backup, over everything that has run. */
  restores = 0;
  /** Watch the updater's lock: any operation done at a moment when there is none is listed in `lockGaps`. */
  watchLock = false;
  lockGaps: string[] = [];
  fail: Failures = {};
  calls: string[] = [];
  clock = Date.parse("2026-11-02T10:00:00Z");
  mode: HouseMode = "service";
  updates: Updates;

  constructor() {
    this.home = path.join(this.root, "home");
    this.layout = resolveLayout({ TEIRESIAS_HOME: this.home });
    this.install = path.join(this.root, "app");
    mkdirSync(this.home, { recursive: true });
    mkdirSync(path.join(this.install, "migrations"), { recursive: true });
    writeFileSync(path.join(this.install, "VERSION"), "3.1.0");
    this.updates = new Updates({ dir: this.home, appRoot: this.install, version: "3.1.0", env: {}, defaultFeed: "", isRelease: () => true, now: () => this.clock });
    this.running = "3.1.0";
  }

  dispose(): void {
    rmSync(this.root, { recursive: true, force: true });
  }

  version(): string {
    return readFileSync(path.join(this.install, "VERSION"), "utf8");
  }

  siblings(): string[] {
    return readdirSync(this.root).filter((n) => n !== "home").sort();
  }

  config(over: Partial<EngineConfig> = {}): EngineConfig {
    return {
      runId: "20261102T100000Z-aaaa", from: "3.1.0", to: "3.2.0", layout: this.layout, installDir: this.install,
      process: { pid: process.pid, startedAtMs: Date.now(), image: "node" }, heartbeatMs: 3_600_000, timeouts: { renameTries: 30, renameWaitMs: 40 }, ...over,
    };
  }

  facts(): Facts {
    // As the real facts read them: a journal of an earlier update that did not end, or folders an update leaves with no journal to say what they are.
    const earlier = readJournal(this.home);
    return {
      from: "3.1.0", to: "3.2.0", install: "release", updater: earlier && earlier.phase !== "ended" && earlier.phase !== "finished" ? "gone" : "none",
      leftovers: earlier ? [] : updateLeftovers(this.install), house: this.mode === "service" ? "service" : this.mode === "background" ? "background" : "none",
      majorChanges: false, postgres: { cluster: 18, target: null }, room: { needBytes: 1, freeBytes: 10 ** 12 }, writableBeside: true, extraMigrations: [],
      health: { ok: true, problem: null }, systemService: false, surfaceUnreadable: false,
      // As the real facts read them: a hold, and the update's own files that cannot be understood.
      held: readHold(this.home) !== null, damaged: damagedFiles(this.home), ...this.fail.facts,
    };
  }

  ops(): Ops {
    const w = this;
    const note = (call: string): void => {
      w.calls.push(call);
      if (w.watchLock && !existsSync(fileIn(w.home, LOCK_FILE))) w.lockGaps.push(call);
    };
    return {
      now: () => (w.clock += 100),
      async minds() {
        return w.minds.map((m) => ({ ...m }));
      },
      async houseMode() {
        return { mode: w.mode, service: w.mode === "service" ? "linux-user" : null, now: w.facts().house };
      },
      async verified(to: string) {
        note("verified");
        if (w.fail.verified) return w.fail.verified;
        const release = makeRelease(to);
        return { release, archive: release.archives["linux-x64"], location: { kind: "folder", dir: w.root, label: "the folder" } } satisfies VerifiedRelease;
      },
      async facts() {
        note("facts");
        return w.facts();
      },
      async backup(name: string) {
        note("backup");
        // The backup is taken with the house paused: nothing can write while it is made.
        if (w.running !== null) throw new Error("the backup was taken with the house running");
        if (!w.held) throw new Error("the backup was taken without the home's lock");
        const dir = path.join(w.layout.backupsDir, name);
        mkdirSync(dir, { recursive: true });
        // (a backup that fails has begun: half of one is on the disk)
        if (w.fail.backup) {
          writeFileSync(path.join(dir, "half.dump"), "half");
          throw w.fail.backup;
        }
        writeFileSync(path.join(dir, "manifest.json"), "{}");
        w.snapshots.set(name, new Map([...w.db].map(([k, v]) => [k, [...v]])));
        // As the real one does: the minds the backup holds are the house's list as it is now, read from the backup's own manifest.
        return { dir, name, bytes: 58 * 1024 * 1024, minds: w.minds.map((m) => ({ ...m })) };
      },
      async download(_v, staging: string) {
        note("download");
        if (w.fail.download) throw w.fail.download;
        const program = path.join(staging, "unpacked", "teiresias-3.2.0-linux-x64");
        mkdirSync(path.join(program, "migrations"), { recursive: true });
        writeFileSync(path.join(program, "VERSION"), "3.2.0");
        return { programDir: program, bytes: 41 * 1024 * 1024 };
      },
      async checkStaged() {
        note("checkStaged");
        return { extraMigrations: [], postgres: { cluster: 18, target: 18 }, startsHere: true, ...w.fail.staged };
      },
      async pause() {
        note("pause");
        if (w.fail.pause) throw w.fail.pause;
        w.running = null;
        w.held = true;
      },
      letGo() {
        note("letGo");
        w.held = false;
      },
      forgetHold(pid: number) {
        note(`forgetHold:${pid}`);
      },
      async withDatabase<T>(which: "new" | "old", fn: (db: Db) => Promise<T>): Promise<T> {
        note(`db:${which}`);
        const db: Db = {
          async migrate(mind) {
            note(`migrate:${mind.slug}`);
            const failure = w.fail.migrate?.[mind.slug];
            const list = w.db.get(mind.slug)!;
            // A change that fails leaves the changes before it in the same database.
            if (failure) {
              list.push("0003-half");
              throw failure;
            }
            if (!list.includes("0003")) list.push("0003");
            return { applied: 1, summary: ["a new index for search"] };
          },
          async restore(backupDir, slugs, events) {
            note("restore");
            if (w.fail.restore) throw w.fail.restore;
            w.restores += 1;
            const snap = w.snapshots.get(path.basename(backupDir));
            if (!snap) throw new Error("no such backup");
            const which = slugs === "all" ? [...snap.keys()] : slugs;
            // As the real one: a mind the backup does not hold is an error, before anything is touched.
            const missing = which.filter((slug) => !snap.has(slug));
            if (missing.length > 0) throw new Error(`The backup does not hold ${missing.join(", ")}.`);
            // As the real one does it: the restored copy is made beside the live database, a copy an earlier try left is kept (not dropped), the
            // live database is moved aside, and only then does the restored one take its name.
            for (const slug of which) {
              const side = [...snap.get(slug)!];
              if (w.replacedCopies.has(slug)) {
                const name = `${slug.toLowerCase()}_replaced_20261102100000`;
                w.keptCopies.push(name);
                w.replacedCopies.delete(slug);
                events?.kept?.(slug, name);
              }
              events?.swapping?.(slug);
              const live = w.db.get(slug);
              if (live) {
                w.replacedCopies.set(slug, live);
                w.db.delete(slug);
              }
              if (w.crashBetweenRenames === slug) throw new SimulatedCrash(`between the renames of ${slug}`);
              w.db.set(slug, side);
              if (w.failAfterSwapOf === slug) throw new Error("pg_restore: the connection was lost");
            }
            return which;
          },
        };
        return fn(db);
      },
      async start(_mode, _service, which) {
        note(`start:${which}`);
        if (w.fail.start && which === "new") throw w.fail.start;
        const v = w.version();
        w.running = v;
        return { child: null };
      },
      async health(which: "new" | "old"): Promise<HealthAnswer> {
        note(`health:${which}`);
        const problem = which === "new" ? w.fail.healthNew : w.fail.healthOld;
        return problem ? { ok: false, problem } : { ok: true, problem: null };
      },
      async stopStarted() {
        note("stopStarted");
        w.running = null;
      },
      async discardReplaced(slugs: string[]) {
        note("discardReplaced");
        for (const slug of slugs) w.replacedCopies.delete(slug);
      },
      async nightlyWorkRuns() {
        return w.fail.nightly !== false;
      },
      state: {
        markInProgress: (to: string, runId: string) => w.updates.markInProgress(to, runId),
        clearInProgress: () => w.updates.clearInProgress(),
        recordUpdated: (u) => w.updates.recordUpdated(u),
        updatedVersion: () => w.updates.rawState().updated?.version ?? null,
        recordPutBack: (p) => w.updates.recordPutBack(p),
      },
      versionOf(dir: string) {
        try {
          return readFileSync(path.join(dir, "VERSION"), "utf8");
        } catch {
          return null;
        }
      },
      removeLater() {
        return false;
      },
      async removeTree(dir: string) {
        rmSync(dir, { recursive: true, force: true });
        return !existsSync(dir);
      },
    };
  }
}
