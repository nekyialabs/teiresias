/**
 * `teiresias restore <backup folder>`: put a backup (backup.ts) into a home that is fresh or stopped.
 *
 * The manifest and every file's SHA-256 are checked before anything is touched, and again as each file is copied.
 * Only what the manifest lists is written, and only to the places a backup can hold (isAllowedBackupPath); a file in
 * the backup that the manifest does not list stops the restore. A backup taken with a newer Postgres than the one
 * installed is refused.
 *
 * The backup says which mind is the house's first (the manifest's baseSlug, and BASE_MIND_SLUG in the settings it holds): a fresh home takes
 * that from it, and a backup whose first mind is not the existing home's is refused, never put over it (even with --force).
 *
 * A home that already holds a Teiresias is refused unless --force, and then it is not deleted: the whole folder is
 * renamed beside itself (…​.before-restore-<time>), so the old home is still there. --force never applies to a folder
 * that holds something else, to the person's own home folder or a folder that holds it, or to the top of a drive. A
 * running Teiresias is always refused; a database an earlier run left up is stopped first (once shown to be ours) or
 * the restore is refused before anything is moved.
 *
 * If the restore fails after the old home was moved, the old home is put back where it was, and the half-made one is
 * left beside it; if that cannot be done, the message says where the old home is.
 *
 * The restored home gets a new Postgres cluster with a new superuser password. Each mind's login is made again with
 * the password the restored files hold (teiresias.env, minds.json), its database is made empty and the dump is
 * restored into it as the superuser, so the objects keep their owners; then the database is closed to other logins
 * and migrated forward if the code is newer than the backup.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

import { readMigrationFiles } from "../db/migrate";

import { RESERVED_WORDS, SLUG_PATTERN, configuredBaseSlug } from "../minds/names";
import { makePassfile } from "../minds/pg-admin";
import { MindRegistry } from "../minds/registry";
import {
  BackupError, copyHashed, hashFile, pgTool, verifyBackup, walkEntries, type BackupManifest, type ManifestMind,
} from "./backup";
import { parseEnvText } from "./envfile";
import { mindLabels } from "./labels";
import { isExternal, loadHouseConfig, loginsOf, runtimeConfig, runtimeSettings, type MindLogin } from "./house-config";
import { liveHolder, takeLock, type HeldLock } from "./instance";
import { choosePort, PG_PORTS, SERVER_PORTS } from "./ports";
import { PostgresError, PostgresManager, runTool } from "./postgres";
import { postgresFile } from "./winpath";
import { HomeNotEmptyError, assertSafeHome, inspectHome, makeMindDatabase, provisionerFor } from "./setup";
import { defaultSignals, onStopSignals } from "./signals";
import { readState, STATE_FORMAT, writeState } from "./state";
import { withPostgres, type InstallContext, type PgTarget } from "./target";
import * as say from "../voice/cli";

export interface RestoreResult {
  minds: string[];
  /** Where the home that was there before went, if --force moved one aside. */
  movedTo: string | null;
}

/** …/Teiresias -> …/Teiresias.before-restore-20261031T181500Z */
export function asidePath(dir: string, stamp: Date, kind = "before-restore"): string {
  return `${dir}.${kind}-${stamp.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")}`;
}

/**
 * Anything in the backup folder that the manifest does not vouch for: at the top, anything but db/, data/, config/,
 * manifest.json and SHA256SUMS; inside those three folders, any file the manifest does not list, and any link or
 * other kind of entry that is not a plain file.
 */
export function unlistedFiles(dir: string, manifest: BackupManifest): string[] {
  const listed = new Set([...manifest.minds, ...manifest.files].map((f) => f.path));
  const extra: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const folder = entry.isDirectory() && ["db", "data", "config"].includes(entry.name);
    const known = entry.isFile() && ["manifest.json", "SHA256SUMS"].includes(entry.name);
    if (!folder && !known) extra.push(entry.name);
  }
  for (const sub of ["db", "data", "config"]) {
    for (const found of walkEntries(path.join(dir, sub))) {
      if (found.kind !== "file" || !listed.has(`${sub}/${found.rel}`)) extra.push(`${sub}/${found.rel}`);
    }
  }
  return extra;
}

/**
 * The first mind's slug of a backup: the one its settings file names (a settings file that names none is refused). The manifest's baseSlug, where it has one,
 * must be the same: a backup that says two things is not restored.
 */
export function backupBaseSlug(manifest: BackupManifest, backedUpConfig: Record<string, string>, asked?: string): string {
  let fromSettings: string;
  let given: string | undefined;
  if (asked !== undefined) {
    given = asked.trim().toUpperCase();
    if (!SLUG_PATTERN.test(given) || RESERVED_WORDS.has(given)) throw new BackupError(say.RESTORE_BASE_FLAG_UNUSABLE);
  }
  if (backedUpConfig.BASE_MIND_SLUG === undefined) {
    // --base-slug supplies it for a backup whose settings name none; it is written into the restored settings, never into the backup.
    if (given === undefined) throw new BackupError(say.RESTORE_BASE_MISSING);
    if (manifest.baseSlug !== undefined && manifest.baseSlug !== given) throw new BackupError(say.RESTORE_BASE_DISAGREES(manifest.baseSlug, given));
    return given;
  }
  try {
    fromSettings = configuredBaseSlug(backedUpConfig);
  } catch {
    throw new BackupError(say.RESTORE_BASE_UNUSABLE);
  }
  if (manifest.baseSlug !== undefined && manifest.baseSlug !== fromSettings) throw new BackupError(say.RESTORE_BASE_DISAGREES(manifest.baseSlug, fromSettings));
  if (given !== undefined && given !== fromSettings) throw new BackupError(say.RESTORE_BASE_FLAG_DIFFERS(fromSettings, given));
  return fromSettings;
}

/**
 * Refuse a backup of another house: the home it would replace has a different first mind. The home's own settings file says which
 * (install.json when the settings were never written). A home that has a settings file that cannot be read, or that names a first mind
 * that cannot be used, is refused too: nobody can tell whose house it is, so another house's backup is not put over it (a home with no
 * settings file and no readable install.json has nothing to tell, and the restore goes on).
 */
export function refuseOtherHouse(layout: InstallContext["layout"], backupBase: string, backedUpConfig: Record<string, string>): void {
  let homeBase: string | null = null;
  let homeLabel = "";
  if (existsSync(layout.configFile)) {
    try {
      const entries = loadHouseConfig(layout);
      homeBase = configuredBaseSlug(entries);
      homeLabel = mindLabels(entries).of(homeBase);
    } catch {
      throw new BackupError(say.RESTORE_HOME_SETTINGS_UNREADABLE);
    }
  } else {
    try {
      homeBase = readState(layout.stateFile)?.baseSlug ?? null;
    } catch {
      return;
    }
    homeLabel = homeBase ?? "";
  }
  if (homeBase === null || homeBase === backupBase) return;
  throw new BackupError(say.RESTORE_OTHER_HOUSE(`${mindLabels(backedUpConfig).of(backupBase)} (${backupBase})`, `${homeLabel} (${homeBase})`));
}

/** The major version in a Postgres version string ("18.6" -> 18), or null. */
export const majorOf = (version: string | null): number | null => {
  const major = Number((version ?? "").split(".")[0]);
  return Number.isInteger(major) && major > 0 ? major : null;
};

export async function loginFor(entry: ManifestMind, ctx: InstallContext, target: PgTarget): Promise<MindLogin> {
  const { layout } = ctx;
  const missing = (): BackupError => new BackupError(say.RESTORE_MIND_NOT_IN_FILES(entry.label));
  if (entry.source === "registry") {
    const stored = new MindRegistry(layout.dataDir).load().minds.find((m) => m.slug === entry.slug);
    if (!stored) throw missing();
    return { slug: stored.slug, host: target.host, port: target.port, database: stored.database.name, user: stored.database.role, password: stored.database.password };
  }
  const state = { ...readState(layout.stateFile)!, pgPort: target.port };
  const settings = runtimeSettings({ layout, state, entries: loadHouseConfig(layout), adminPassword: null, pgBinDir: null, assetsDir: null });
  const found = loginsOf(runtimeConfig(settings)).find((l) => l.slug === entry.slug);
  if (!found) throw missing();
  return { ...found, host: target.host, port: target.port };
}

/** Where a restore has got to, for putting things right if it stops. */
interface RestoreProgress {
  moved: { home: string; config: string | null } | null;
  lock: HeldLock | null;
  /** Postgres is up for it, and withPostgres's own interrupt handler is the one that tidies. */
  inPostgres: boolean;
}

export async function runRestore(
  ctx: InstallContext,
  backupDir: string,
  options: { force?: boolean; baseSlug?: string; knownMigration?: string | null; now?: () => Date; signals?: NodeJS.Signals[]; exit?: (code: number) => void } = {},
): Promise<RestoreResult> {
  const { layout, log } = ctx;
  const dir = path.resolve(backupDir);
  const stamp = (options.now ?? (() => new Date()))();
  log(say.RESTORE_CHECKING);
  const manifest = await verifyBackup(dir);
  const extra = unlistedFiles(dir, manifest);
  if (extra.length) throw new BackupError(say.BACKUP_EXTRA_FILE(extra[0]));

  if (liveHolder(layout.lockFile)) throw new BackupError(say.RESTORE_RUNNING);

  // The config file inside the backup says which kind of Postgres the house used.
  const backedUpConfig = parseEnvText(readFileSync(path.join(dir, "config", "teiresias.env"), "utf8"));
  const external = isExternal(backedUpConfig);
  const baseSlug = backupBaseSlug(manifest, backedUpConfig, options.baseSlug);
  if (!external && !ctx.bundle) throw new PostgresError(say.NO_BUNDLE);
  const backedUpMajor = majorOf(manifest.postgres);
  if (ctx.bundle && backedUpMajor !== null && backedUpMajor > ctx.bundle.major) {
    throw new BackupError(say.RESTORE_NEWER_POSTGRES(manifest.postgres!, ctx.bundle.version));
  }

  // A backup from code with migrations this code does not know cannot be restored here: refused before anything moves.
  const known = options.knownMigration === undefined ? newestKnownMigration() : options.knownMigration;
  if (newerMigration(manifest.migrations, known)) throw new BackupError(say.RESTORE_NEWER_MIGRATIONS(manifest.migrations!, known!));

  // Never move aside, or write into, a folder that is not a Teiresias home of its own.
  assertSafeHome(layout.dataDir);
  if (!layout.configDir.startsWith(layout.dataDir + path.sep)) assertSafeHome(layout.configDir);
  const status = inspectHome(layout);
  if (status === "foreign") throw new HomeNotEmptyError(say.RESTORE_HOME_FOREIGN);
  if (status !== "empty") {
    if (!options.force) throw new HomeNotEmptyError(say.RESTORE_HOME_NOT_EMPTY);
    // One house's backup is not put over another house: it is refused before anything is moved or stopped.
    refuseOtherHouse(layout, baseSlug, backedUpConfig);
    // A database the old home left running is stopped first (once shown to be ours), or nothing is moved.
    if (existsSync(path.join(layout.pgData, "postmaster.pid"))) {
      if (!ctx.bundle) throw new BackupError(say.RESTORE_LEFTOVER_DATABASE);
      try {
        await new PostgresManager(layout, ctx.bundle).reclaim();
      } catch {
        throw new BackupError(say.RESTORE_LEFTOVER_DATABASE);
      }
    }
  }

  // From here on anything that stops the restore, an error or Ctrl-C, puts the old home back.
  const progress: RestoreProgress = { moved: null, lock: null, inPostgres: false };
  const exit = options.exit ?? ((code: number) => process.exit(code));
  // Putting things right happens once, however many things ask for it (the interrupt, and the failure that stopping
  // causes in the work that was running), and each asks for the same account of it.
  let account: string | null = null;
  const putRight = (): string => {
    if (account === null) {
      progress.lock?.release();
      progress.lock = null;
      account = explainAfterFailure(layout, progress.moved, stamp);
    }
    return account;
  };
  let finishedTidying: () => void = () => undefined;
  const tidiedUp = new Promise<void>((resolve) => (finishedTidying = resolve));
  const tidy = async (): Promise<void> => {
    log(`${say.RESTORE_INTERRUPTED}\n${putRight()}`);
    finishedTidying();
  };
  let interrupted = false;
  const stopListening = onStopSignals(options.signals ?? defaultSignals(), () => {
    if (interrupted) return;
    interrupted = true;
    // With Postgres up, the command that started it stops it first and then calls tidy; otherwise it is done here.
    if (!progress.inPostgres) void tidy().finally(() => exit(130));
  });
  try {
    if (status !== "empty") {
      const home = asidePath(layout.dataDir, stamp);
      renameSync(layout.dataDir, home);
      progress.moved = { home, config: null };
      if (existsSync(layout.configDir) && !layout.configDir.startsWith(layout.dataDir + path.sep)) {
        const config = asidePath(layout.configDir, stamp);
        renameSync(layout.configDir, config);
        progress.moved = { home, config };
      }
      log(say.RESTORE_MOVED_ASIDE);
    }
    // A backup kept inside the home (the default place, <home>/backups/, and the updater's before-<version>) moved
    // with it: it is read from where it is now.
    const from = progress.moved ? movedWith(dir, layout, progress.moved) : dir;
    const minds = await restoreInto(ctx, from, manifest, backedUpConfig, external, baseSlug, progress, {
      signals: options.signals,
      exit: options.exit,
      afterInterrupt: tidy,
    });
    return { minds, movedTo: progress.moved?.home ?? null };
  } catch (error) {
    // After an interrupt, the work that was running fails because its database was stopped under it. That failure waits
    // for the interrupt's own tidying (which stops Postgres first) and does not race it.
    if (interrupted) {
      let giveUp: NodeJS.Timeout | undefined;
      await Promise.race([tidiedUp, new Promise((resolve) => (giveUp = setTimeout(resolve, 120_000)))]);
      clearTimeout(giveUp);
    }
    throw new BackupError(`${describeFailure(error)}\n${putRight()}`);
  } finally {
    stopListening();
  }
}

/** Where a path inside the home, or inside a settings folder kept apart, is after the move aside; anything else is where it was. */
export function movedWith(dir: string, layout: { dataDir: string; configDir: string }, moved: { home: string; config: string | null }): string {
  const within = (parent: string): string | null => {
    const rel = path.relative(parent, dir);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel)) ? rel : null;
  };
  const inHome = within(path.resolve(layout.dataDir));
  if (inHome !== null) return path.join(moved.home, inHome);
  const inConfig = moved.config ? within(path.resolve(layout.configDir)) : null;
  if (inConfig !== null) return path.join(moved.config!, inConfig);
  return dir;
}

function newestKnownMigration(): string | null {
  const files = readMigrationFiles();
  return files.length ? files[files.length - 1].version : null;
}

/** True when the backup names a migration newer than the newest this code carries ("0024" against "0023"). */
export function newerMigration(backup: string | null, known: string | null): boolean {
  if (backup === null || known === null) return false;
  const a = Number.parseInt(backup, 10);
  const b = Number.parseInt(known, 10);
  return Number.isFinite(a) && Number.isFinite(b) && a > b;
}

function describeFailure(error: unknown): string {
  if (error instanceof Error && (error instanceof BackupError || error instanceof PostgresError || error instanceof HomeNotEmptyError)) return error.message;
  return say.GENERIC_FAILURE(error instanceof Error ? error.message.split("\n")[0].slice(0, 300) : "error");
}

/** After a failed restore: put the old home back if one was moved, and say where everything is. */
function explainAfterFailure(
  layout: InstallContext["layout"],
  moved: { home: string; config: string | null } | null,
  stamp: Date,
): string {
  if (!moved) return say.RESTORE_FAILED_FRESH;
  let halfAt: string | null = null;
  try {
    // What the restore had made, if it got as far as making anything, is set beside the old home, not deleted.
    if (existsSync(layout.dataDir)) {
      halfAt = asidePath(layout.dataDir, stamp, "failed-restore");
      renameSync(layout.dataDir, halfAt);
    }
    if (moved.config) {
      if (existsSync(layout.configDir)) renameSync(layout.configDir, asidePath(layout.configDir, stamp, "failed-restore"));
      renameSync(moved.config, layout.configDir);
    }
    renameSync(moved.home, layout.dataDir);
    return halfAt ? say.RESTORE_FAILED_PUT_BACK(halfAt) : say.RESTORE_FAILED_PUT_BACK_ONLY;
  } catch {
    // Whatever could not be moved stays where it is; say where the old home is.
    return say.RESTORE_FAILED_MOVED(moved.home, halfAt);
  }
}

async function restoreInto(
  ctx: InstallContext,
  dir: string,
  manifest: BackupManifest,
  backedUpConfig: Record<string, string>,
  external: boolean,
  baseSlug: string,
  progress: RestoreProgress,
  interrupt: { signals?: NodeJS.Signals[]; exit?: (code: number) => void; afterInterrupt: () => Promise<void> },
): Promise<string[]> {
  const { layout, log } = ctx;
  mkdirSync(layout.dataDir, { recursive: true, mode: 0o700 });
  mkdirSync(layout.configDir, { recursive: true, mode: 0o700 });
  mkdirSync(layout.pgDir, { recursive: true, mode: 0o700 });
  const lock = takeLock(layout.lockFile, "restore");
  progress.lock = lock;
  try {
    log(say.RESTORE_FILES);
    // Only what the manifest lists, hashed again as it is copied.
    for (const entry of manifest.files) {
      const to = entry.path === "config/teiresias.env" ? layout.configFile : path.join(layout.dataDir, ...entry.path.slice("data/".length).split("/"));
      const copied = await copyHashed(path.join(dir, ...entry.path.split("/")), to);
      if (copied.sha256 !== entry.sha256 || copied.bytes !== entry.bytes) throw new BackupError(say.BACKUP_FILE_CHANGED(entry.path));
      // And what is now on disk, read back, is what the manifest says.
      const written = await hashFile(to);
      if (written.sha256 !== entry.sha256 || written.bytes !== entry.bytes) throw new BackupError(say.BACKUP_FILE_CHANGED(entry.path));
    }
    // A backup whose settings name no first mind was restored with --base-slug: the line goes into the restored settings, now that the
    // backup has verified (the backup's own files are never touched).
    if (backedUpConfig.BASE_MIND_SLUG === undefined) {
      const text = readFileSync(layout.configFile, "utf8");
      writeFileSync(layout.configFile, `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}BASE_MIND_SLUG=${baseSlug}\n`);
    }

    const pgPort = await choosePort({ ...PG_PORTS });
    const serverPort = await choosePort({ ...SERVER_PORTS, avoid: [pgPort] });
    writeState(layout.stateFile, {
      format: STATE_FORMAT, createdAt: new Date().toISOString(), initialized: false, pgPort, serverPort,
      baseSlug, pgVersion: ctx.bundle?.version ?? null,
    });
    if (!external) {
      const manager = new PostgresManager(layout, ctx.bundle!);
      log(say.INIT_MAKING_CLUSTER);
      await manager.init();
    }

    const names: string[] = [];
    progress.inPostgres = !external;
    await withPostgres(ctx, "restore", async (target) => {
      const p = provisionerFor(target);
      for (const entry of manifest.minds) {
        const login = await loginFor(entry, ctx, target);
        if (await p.databaseExists(login.database)) throw new BackupError(say.RESTORE_DATABASE_EXISTS(entry.label));
        log(say.RESTORE_MIND(entry.label));
        await makeMindDatabase(p, login);
        await restoreDump(target, login, entry, path.join(dir, ...entry.path.split("/")));
        await p.closeDoor(login.database);
        const migrated = await p.migrate(login, () => undefined);
        if (migrated.applied) log(say.RESTORE_MIGRATED(entry.label, migrated.applied));
        names.push(entry.slug);
      }
    }, { holdingLock: true, entries: loadHouseConfig(layout), ...interrupt }).finally(() => {
      progress.inPostgres = false;
    });

    writeState(layout.stateFile, { ...readState(layout.stateFile)!, initialized: true });
    return names;
  } finally {
    lock.release();
    progress.lock = null;
  }
}

/**
 * pg_restore as the superuser, in one transaction, stopping at the first error. The dump is hashed once more just
 * before it is read, so what is restored is what the manifest vouches for. The password is in a private temporary
 * password file (PGPASSFILE) that is gone when the program is done, not in its arguments or its environment.
 */
export async function restoreDump(target: PgTarget, login: MindLogin, entry: ManifestMind, file: string): Promise<void> {
  const found = await hashFile(file);
  if (found.sha256 !== entry.sha256 || found.bytes !== entry.bytes) throw new BackupError(say.BACKUP_FILE_CHANGED(entry.path));
  const passfile = makePassfile({ host: target.host, port: target.port, database: login.database, user: target.user, password: target.password });
  try {
    const result = await runTool(
      pgTool(target.binDir, "pg_restore"),
      [
        "--no-password", "--single-transaction", "--exit-on-error",
        `--host=${target.host}`, `--port=${target.port}`, `--username=${target.user}`, `--dbname=${login.database}`, await postgresFile(file),
      ],
      { env: { PGPASSFILE: await postgresFile(passfile.file) }, timeoutMs: 30 * 60_000 },
    );
    if (result.code !== 0) {
      throw new BackupError(say.RESTORE_DUMP_FAILED(entry.label, (result.stderr.trim().split(/\r?\n/).find((l) => l.length) ?? "").slice(0, 240)));
    }
  } finally {
    passfile.remove();
  }
}
