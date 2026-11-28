/**
 * The engine's `Ops` (apply.ts) made of the real things: the signed list, the backup, the download, the folders, the house, Postgres.
 * Nothing here decides anything; each function does one thing the engine asked for and says what happened.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, statfsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { readMigrationFiles } from "../db/migrate";
import { runBackup, verifyBackup } from "../install/backup";
import { loadHouseConfig, isExternal } from "../install/house-config";
import { readLock, takeLock, type HeldLock } from "../install/instance";
import { findBundle, type Layout } from "../install/paths";
import { PostgresProvisioner } from "../minds/pg-admin";
import { PostgresManager, openBundle, type PgBundle } from "../install/postgres";
import { dropReplaced, restoreMindDatabases } from "../install/restore-minds";
import { majorOf } from "../install/restore";
import { readState } from "../install/state";
import { externalTarget, withPostgres, type InstallContext, type PgTarget } from "../install/target";
import { postgresFile } from "../install/winpath";
import { realExec, type Exec } from "../service/run";
import { realProbe } from "./probe";
import { checkIssued, FeedError, type FeedRelease } from "./feed";
import { releaseVersionOf } from "./guard";
import { targetSurface } from "./compat";
import { checkUnpacked, fetchArchive, unpackArchive } from "./archive";
import { checkHealth, houseNow, modeOf, pgAddress, rosterOf, serverAnswers, serviceKindOf, startHouse, stopHouse, type HouseNow } from "./house";
import type { Db, HealthAnswer, Ops, VerifiedRelease } from "./apply";
import { SENTENCES, neededBytes, type Facts, type Refusal } from "./refusals";
import { damagedFiles, readHold, readJournal, readUpdaterLock, type HouseMode, type ProcessProbe, type ServiceKind } from "./files";
import { settleUpdateFiles, updateLeftovers } from "./guard";
import type { Updates } from "./updates";
import { compareVersions, isPrerelease, parseVersion } from "./version";

export type Environment = Record<string, string | undefined>;

export interface RealOpsConfig {
  layout: Layout;
  installDir: string;
  env: Environment;
  platform: NodeJS.Platform;
  updates: Updates;
  from: string;
  /** "windows-x64" ... : the name the list uses. */
  platformName: string;
  probe: ProcessProbe;
  exec?: Exec;
  now?: () => number;
  /** Time allowed to stop the house, and to start it and see it answer. */
  stopMs?: number;
  startMs?: number;
  log?: (about: string, text: string) => void;
  userHome?: string;
  uid?: number;
  /** This process is the house itself (the server answering the page): see houseNow. */
  selfPid?: number;
}

const dirSize = (dir: string): number => {
  let total = 0;
  const walk = (d: string): void => {
    let entries;
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(d, e.name);
      try {
        if (e.isDirectory()) walk(full);
        else if (e.isFile()) total += statSync(full).size;
      } catch {
        /* gone while we looked */
      }
    }
  };
  walk(dir);
  return total;
};

/** Free bytes on the volume that holds `dir` (or its nearest folder that exists), or null. */
export function freeBytesAt(dir: string): { free: number | null; device: number | null } {
  let probe = dir;
  while (!existsSync(probe)) {
    const up = path.dirname(probe);
    if (up === probe) return { free: null, device: null };
    probe = up;
  }
  try {
    const s = statfsSync(probe);
    return { free: Number(s.bavail) * Number(s.bsize), device: statSync(probe).dev };
  } catch {
    return { free: null, device: null };
  }
}

/** Whether a folder can be made beside `dir` (and taken away again). */
export function canWriteBeside(dir: string): boolean {
  try {
    const probe = mkdtempSync(path.join(path.dirname(dir), ".teiresias-write-check-"));
    rmSync(probe, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

/** The migration ids (file names without .sql) a program folder holds. */
export function migrationIdsIn(appRoot: string): string[] {
  const dir = path.join(appRoot, "migrations", "postgres");
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith(".sql")).map((e) => e.name.replace(/\.sql$/, "")).sort();
  } catch {
    return [];
  }
}

export function realOps(c: RealOpsConfig): Ops & { gatherFacts(v: VerifiedRelease | null, network?: boolean, clearLeftovers?: boolean): Promise<Facts> } {
  const { layout, installDir } = c;
  const now = c.now ?? Date.now;
  const exec = c.exec ?? realExec;
  const say = c.log ?? (() => undefined);
  let held: HeldLock | null = null;

  const installNode = (): string => {
    const bundled = path.join(installDir, "runtime", c.platform === "win32" ? "node.exe" : "node");
    return existsSync(bundled) ? bundled : process.execPath;
  };
  const installCli = (): string => path.join(installDir, "dist", "cli.mjs");

  const bundleOf = async (appRoot: string): Promise<PgBundle | null> => {
    const found = findBundle(c.env, appRoot, existsSync, c.platform);
    return found ? openBundle(found.binDir) : null;
  };
  const contextOf = async (log: (line: string) => void = () => undefined): Promise<InstallContext> => ({ layout, bundle: await bundleOf(installDir), appRoot: installDir, log });
  const entries = (): Record<string, string> => (existsSync(layout.configFile) ? loadHouseConfig(layout) : {});
  const external = (): boolean => isExternal(entries());
  const migrationsDir = (): string => path.join(installDir, "migrations", "postgres");

  const ops = {
    now,

    async minds() {
      const addr = pgAddress(layout) ?? { host: "127.0.0.1", port: 0 };
      return rosterOf(layout, addr).map((m) => ({ slug: m.slug, label: m.label }));
    },

    async houseMode() {
      const { now: houseState } = houseNow(layout, c.selfPid ?? null);
      const service = serviceKindOf(c.platform, c.userHome ?? os.homedir());
      return { mode: modeOf(houseState), service: houseState === "service" ? service : null, now: houseState as Facts["house"] };
    },

    async verified(to: string): Promise<VerifiedRelease | Refusal> {
      let opened;
      try {
        opened = await c.updates.openFeed();
        checkIssued(opened.feed, { nowMs: now(), floor: c.updates.rawState().newestIssued, byHand: c.updates.feedLocation().byHand });
      } catch (error) {
        const why = error instanceof FeedError ? error.message : "The list of releases could not be read.";
        return { code: "feed", text: SENTENCES.feed(why) };
      }
      const release = opened.feed.releases.find((r) => r.version === to);
      if (!release || (isPrerelease(to) && !c.updates.allowsPrereleases())) return { code: "not-listed", text: SENTENCES.notListed(to) };
      if (compareVersions(to, c.from) <= 0) return { code: "not-newer", text: SENTENCES.notNewer(to, c.from) };
      const archive = release.archives[c.platformName];
      if (!archive) return { code: "no-build", text: SENTENCES.noBuild(to, c.platformName) };
      return { release, archive, location: opened.location };
    },

    async facts(v: VerifiedRelease, house: Facts["house"]): Promise<Facts> {
      return gather(v, house);
    },

    /** The facts, for a front door to judge before it starts the updater. `network` false leaves out what needs the release host (the page asks without it). */
    async gatherFacts(v: VerifiedRelease | null, network = true, clearLeftovers = true): Promise<Facts> {
      const { now: houseState } = houseNow(layout, c.selfPid ?? null);
      return gather(v, houseState as Facts["house"], network, clearLeftovers);
    },

    async backup(name: string) {
      const ctx = await contextOf((line) => say("backup", line));
      // The house is paused and the home's lock is this update's: Postgres is started for the backup and stopped after it.
      const made = await runBackup(ctx, { name, holdingLock: true });
      await verifyBackup(made.dir);
      const bytes = [...made.manifest.minds, ...made.manifest.files].reduce((n, f) => n + f.bytes, 0);
      return { dir: made.dir, name, bytes, minds: made.manifest.minds.map((m) => ({ slug: m.slug, label: m.label })) };
    },

    async download(v: VerifiedRelease, stagingDir: string) {
      mkdirSync(stagingDir, { recursive: true });
      const file = path.join(stagingDir, v.archive.name);
      const got = await fetchArchive(v.location, v.archive, file, c.updates.fetchIo);
      say("download", `${got.bytes} bytes, sha256 ${got.sha256} (the signed value)`);
      const unpackedTo = path.join(stagingDir, "unpacked");
      await unpackArchive(file, unpackedTo);
      rmSync(file, { force: true });
      const checked = await checkUnpacked(unpackedTo, { platform: c.platformName, version: v.release.version });
      say("download", `unpacked ${checked.files} files, each matches the archive's own SHA256SUMS`);
      return { programDir: checked.programDir, bytes: got.bytes };
    },

    async checkStaged(programDir: string) {
      const node = path.join(programDir, "runtime", c.platform === "win32" ? "node.exe" : "node");
      const startsHere = await new Promise<boolean>((resolve) => {
        try {
          const child = spawn(node, [path.join(programDir, "dist", "cli.mjs"), "--version"], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
          let out = "";
          const timer = setTimeout(() => {
            child.kill();
            resolve(false);
          }, 30_000);
          child.stdout.on("data", (d: Buffer) => (out += d.toString("utf8")));
          child.once("error", () => {
            clearTimeout(timer);
            resolve(false);
          });
          child.once("exit", (code) => {
            clearTimeout(timer);
            resolve(code === 0 && /^teiresias \d/.test(out.trim()));
          });
        } catch {
          resolve(false);
        }
      });
      const newIds = new Set(migrationIdsIn(programDir));
      const extraMigrations = migrationIdsIn(installDir).filter((id) => !newIds.has(id));
      let cluster: number | null = null;
      let target: number | null = null;
      if (!external()) {
        const old = await bundleOf(installDir).catch(() => null);
        cluster = old ? new PostgresManager(layout, old).clusterMajor() : null;
        const fresh = await bundleOf(programDir).catch(() => null);
        target = fresh ? fresh.major : null;
        if (cluster === null) cluster = majorOf(readState(layout.stateFile)?.pgVersion ?? null);
      }
      return { startsHere, extraMigrations, postgres: { cluster, target } };
    },

    async pause(mode: HouseMode) {
      // The same polite request `teiresias stop` makes; a house that is not running is only checked for a Postgres it left behind.
      void mode;
      await stopHouse(layout, { timeoutMs: c.stopMs ?? 120_000, bundle: await bundleOf(installDir).catch(() => null) });
      if (!held) held = takeLock(layout.lockFile, "update");
    },

    letGo() {
      held?.release();
      held = null;
    },

    forgetHold(pid: number) {
      const info = readLock(layout.lockFile);
      if (info && info.by === "update" && info.pid === pid && pid !== process.pid) rmSync(layout.lockFile, { force: true });
    },

    async withDatabase<T>(_which: "new" | "old", fn: (db: Db) => Promise<T>): Promise<T> {
      const ctx = await contextOf((line) => say("postgres", line));
      return withPostgres(ctx, "update", async (target) => {
        const db: Db = {
          async migrate(mind) {
            const roster = rosterOf(layout, target).find((m) => m.slug === mind.slug);
            if (!roster) throw new Error(`${mind.label} is not in the house's list of minds any more.`);
            const p = new PostgresProvisioner({
              host: target.host, port: target.port, user: target.user, password: target.password, binDir: target.binDir ?? undefined,
              passfile: (file) => postgresFile(file),
              migrationFiles: () => readMigrationFiles(migrationsDir()),
            });
            const applied: string[] = [];
            const r = await p.migrate(roster.login, (file) => applied.push(file));
            return { applied: r.applied, summary: [] };
          },
          async restore(backupDir, slugs, events) {
            const done = await restoreMindDatabases(ctx, target, backupDir, slugs, (label) => say("restore", `restoring ${label}`), events);
            return done.map((d) => d.slug);
          },
        };
        return fn(db);
      }, { holdingLock: true, entries: entries() });
    },

    async discardReplaced(slugs: string[]) {
      if (slugs.length === 0) return;
      const addr = pgAddress(layout);
      if (!addr) return;
      const bundle = await bundleOf(installDir).catch(() => null);
      const target: PgTarget = external()
        ? externalTarget(entries(), bundle)
        : { ...new PostgresManager(layout, bundle!).adminConnection(addr.port), binDir: bundle?.binDir ?? null, external: false };
      const databases = rosterOf(layout, addr).filter((m) => slugs.includes(m.slug)).map((m) => m.login.database);
      await dropReplaced(target, databases);
    },

    async start(mode: HouseMode, service: ServiceKind | null, _which: "new" | "old") {
      const answer = await serverAnswers(layout);
      if (answer.ok && liveStart()) return { child: null };
      const started = await startHouse(layout, {
        mode: mode === "service" && service ? "service" : "background",
        service,
        node: installNode(),
        cli: installCli(),
        env: { ...c.env, TEIRESIAS_UPDATE_STARTED: "1" },
        exec,
        outputFile: path.join(layout.dataDir, "updates", "house.log"),
        timeoutMs: c.startMs ?? 300_000,
        uid: c.uid,
      });
      return started;
    },

    async health(_which: "new" | "old", server: boolean): Promise<HealthAnswer> {
      const target = pgAddress(layout);
      if (!target) return { ok: false, problem: "there is no address for the database" };
      const report = await checkHealth(layout, { migrationsDir: migrationsDir(), target, server });
      return { ok: report.ok, problem: report.problem };
    },

    async stopStarted(started: { child: { pid: number | undefined } | null } | null) {
      if (!started) return;
      await stopHouse(layout, { timeoutMs: c.stopMs ?? 120_000, bundle: await bundleOf(installDir).catch(() => null) });
    },

    async nightlyWorkRuns() {
      const port = readState(layout.stateFile)?.serverPort;
      if (!port) return false;
      try {
        const answer = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(5000) });
        const body = (await answer.json()) as { scheduler?: { state?: string; nextRoundAt?: string | null } };
        return body.scheduler !== undefined && body.scheduler.nextRoundAt !== null && body.scheduler.state !== "failing";
      } catch {
        return false;
      }
    },

    state: {
      markInProgress: (to: string, runId: string) => c.updates.markInProgress(to, runId),
      clearInProgress: () => c.updates.clearInProgress(),
      recordUpdated: (u: { version: string; from: string; notes: string[] }) => c.updates.recordUpdated(u),
      updatedVersion: () => c.updates.rawState().updated?.version ?? null,
      recordPutBack: (p: { version: string; note: string | null; failed: boolean; backup: string | null }) => c.updates.recordPutBack(p),
    },

    versionOf: releaseVersionOf,

    removeLater(dir: string): boolean {
      return removeWhenFree(dir);
    },

    async removeTree(dir: string) {
      if (!existsSync(dir)) return true;
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          rmSync(dir, { recursive: true, force: true });
          if (!existsSync(dir)) return true;
        } catch {
          /* held for a moment by something that is looking at it, or running from it */
        }
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
      return !existsSync(dir);
    },
  };

  function liveStart(): boolean {
    const { now: h } = houseNow(layout, c.selfPid ?? null);
    return h !== "none" && typeof h !== "object";
  }

  async function gather(v: VerifiedRelease | null, house: HouseNow, network = true, clearLeftovers = true): Promise<Facts> {
    const to = v?.release.version ?? c.from;
    const from = c.from;
    // What the update's own files say. A lock this very process holds is the update that is asking, not another; a lock whose updater is
    // gone and whose journal says it ended (or says nothing) is a leftover and is taken away, as `teiresias start` does.
    const lock = readUpdaterLock(layout.dataDir);
    let updater: Facts["updater"] = "none";
    let damaged: string[];
    let leftovers: string[] = [];
    if (lock && lock.pid === process.pid) {
      damaged = damagedFiles(layout.dataDir);
      // (this update's own journal is not written until step 1 has passed, so a journal that did not end is an earlier update's)
      const earlier = readJournal(layout.dataDir);
      if (earlier && earlier.phase !== "ended" && earlier.phase !== "finished") updater = "gone";
      else if (!earlier && damaged.length === 0) leftovers = updateLeftovers(installDir);
    } else {
      // (the page only reads: it does not take a leftover lock away; `start`, `update` and `--recover` do)
      const settled = settleUpdateFiles(layout.dataDir, c.probe, installDir, clearLeftovers);
      updater = settled.kind === "running" ? "running" : settled.kind === "interrupted" ? "gone" : "none";
      damaged = settled.kind === "damaged" ? settled.files : [];
      leftovers = settled.kind === "leftovers" ? settled.names : [];
    }
    const a = parseVersion(from);
    const b = parseVersion(to);
    const bundle = await bundleOf(installDir).catch(() => null);
    const clusterMajor = bundle && !external() ? new PostgresManager(layout, bundle).clusterMajor() : null;
    const installBytes = dirSize(installDir);
    const archiveBytes = v?.archive.bytes ?? 0;
    // The backup is about the size of the databases; the cluster's folder on disk is a safe bound for it.
    const databaseBytes = external() ? 0 : dirSize(layout.pgData);
    const need = neededBytes({ archiveBytes, installBytes, databaseBytes });
    const beside = freeBytesAt(path.dirname(installDir));
    const homeVol = freeBytesAt(layout.dataDir);
    let room: Facts["room"];
    if (beside.device !== null && beside.device === homeVol.device) room = { needBytes: need, freeBytes: beside.free };
    else {
      const programNeed = neededBytes({ archiveBytes, installBytes, databaseBytes: 0 });
      const backupNeed = neededBytes({ archiveBytes: 0, installBytes: 0, databaseBytes });
      room = beside.free !== null && beside.free < programNeed ? { needBytes: programNeed, freeBytes: beside.free } : { needBytes: backupNeed, freeBytes: homeVol.free };
    }
    let extra: string[] = [];
    let surfaceUnreadable = false;
    if (v && network) {
      try {
        const surface = await targetSurface(v.location, v.release, c.updates.fetchIo);
        const known = new Set(surface.migrations.map((m) => m.id));
        extra = migrationIdsIn(installDir).filter((id) => !known.has(id));
      } catch {
        // What the new version brings could not be read: that is a refusal, not "nothing extra". (The unpacked program is looked at again
        // before anything is paused, but a check that could not be made is not one that passed.)
        surfaceUnreadable = true;
      }
    }
    // Is the house healthy now: asked of the running one, or of a Postgres started for the question.
    let health: Facts["health"] = null;
    if (house !== "terminal" && typeof house !== "object" && house !== "unknown") {
      try {
        const running = house !== "none";
        const check = async (target: { host: string; port: number }): Promise<Facts["health"]> => {
          const r = await checkHealth(layout, { migrationsDir: migrationsDir(), target, server: running });
          return { ok: r.ok, problem: r.problem };
        };
        if (running) {
          const addr = pgAddress(layout);
          health = addr ? await check(addr) : { ok: false, problem: "there is no address for the database" };
        } else {
          const ctx = await contextOf();
          health = await withPostgres(ctx, "update-check", (target) => check(target), { entries: entries() });
        }
      } catch (error) {
        health = { ok: false, problem: error instanceof Error ? error.message.split("\n")[0].slice(0, 160) : "it could not be asked" };
      }
    }
    const kind = serviceKindOf(c.platform, c.userHome ?? os.homedir());
    return {
      from, to,
      install: c.updates.install,
      updater,
      held: readHold(layout.dataDir) !== null,
      house,
      majorChanges: !!a && !!b && a.major !== b.major,
      postgres: { cluster: clusterMajor, target: null },
      room,
      writableBeside: canWriteBeside(installDir),
      extraMigrations: extra,
      health,
      systemService: house === "service" && kind === "linux-system",
      damaged,
      leftovers,
      surfaceUnreadable,
    };
  }

  return ops as unknown as Ops & { gatherFacts(v: VerifiedRelease | null, forPage?: boolean): Promise<Facts> };
}

export type { FeedRelease };

export { realProbe };

/**
 * Remove `dir` once nothing holds it: a program of its own (this Node, run on a short script) tries every couple of seconds for up
 * to three minutes. On Windows the program that is being replaced is the one that started the update, and the terminal's launcher
 * (teiresias.cmd) is read by cmd.exe while it runs, so the old folder cannot be taken away until they have ended. Hidden, and not
 * tied to this process. False if it could not be started. `node` is the Node it runs on: not one that is in the folder it is to remove.
 */
export function removeWhenFree(dir: string, node: string = process.execPath): boolean {
  const script = `const fs=require("node:fs");const d=${JSON.stringify(dir)};let n=0;const t=setInterval(()=>{try{fs.rmSync(d,{recursive:true,force:true})}catch{}if(!fs.existsSync(d)||++n>90){clearInterval(t)}},2000);`;
  try {
    // From the temporary folder: not from the one it is to remove, which a program's working folder would hold.
    const child = spawn(node, ["-e", script], { stdio: "ignore", cwd: os.tmpdir(), windowsHide: true, detached: true });
    child.on("error", () => undefined);
    child.unref();
    return true;
  } catch {
    return false;
  }
}
