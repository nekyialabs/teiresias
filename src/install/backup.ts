/**
 * `teiresias backup` and the manifest it leaves.
 *
 *   <to>/teiresias-20261031T181500Z/
 *     manifest.json     what is in the folder, each file with its size and SHA-256
 *     SHA256SUMS        the same sums, for `sha256sum -c`
 *     db/<database>.dump   pg_dump -Fc of each mind's database, read back with pg_restore --list
 *     data/             the house's files: house.json, minds.json, audit.log, images/
 *     config/teiresias.env   the house's secrets
 *
 * The folder is private (0700, files 0600) and holds secrets: anyone who can read it can read every mind in it and
 * sign in as the house. Keep it where only you can. A backup can be taken while the Mind runs (pg_dump is
 * consistent, and the house's files are written whole); with nothing running, Postgres is started just for it.
 */
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, chmodSync, writeFileSync } from "node:fs";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import path from "node:path";

import { readMigrationFiles } from "../db/migrate";
import { SLUG_PATTERN, baseSlugOf } from "../minds/names";
import { MindRegistry } from "../minds/registry";
import { parseEnvText } from "./envfile";
import { mindLabels } from "./labels";
import { loadHouseConfig, loginsOf, runtimeConfig, runtimeSettings, type MindLogin } from "./house-config";
import { runTool } from "./postgres";
import { postgresFile } from "./winpath";
import { provisionerFor } from "./setup";
import { requireState, withPostgres, type InstallContext } from "./target";
import * as say from "../voice/cli";

export const MANIFEST_FORMAT = 1;
export const MANIFEST_FILE = "manifest.json";

export interface ManifestFile {
  /** Relative to the backup folder, with forward slashes. */
  path: string;
  bytes: number;
  sha256: string;
}

export interface ManifestMind extends ManifestFile {
  slug: string;
  /** What the mind is called to a person (see labels.ts); the slug is only for machines. */
  label: string;
  /** Named in the server's settings, or added from the dashboard. */
  source: "settings" | "registry";
  database: string;
  role: string;
}

export interface BackupManifest {
  format: typeof MANIFEST_FORMAT;
  createdAt: string;
  postgres: string | null;
  pgvector: string | null;
  /** The newest migration the code carried, e.g. "0003". */
  migrations: string | null;
  /**
   * The slug of the house's first mind (BASE_MIND_SLUG in the settings the backup holds; left out where they name none). A backup made before
   * this was written has none: the settings file in the backup is then what says. A restore checks the two agree, and refuses a backup whose settings name none.
   */
  baseSlug?: string;
  minds: ManifestMind[];
  files: ManifestFile[];
}

export class BackupError extends Error {}

/** teiresias-20261031T181500Z */
export function backupFolderName(at: Date): string {
  return `teiresias-${at.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")}`;
}

export function sha256Text(text: string | Buffer): string {
  return createHash("sha256").update(text).digest("hex");
}

/** Copy a file, hashing what is written, and leave it private. */
export async function copyHashed(from: string, to: string): Promise<{ bytes: number; sha256: string }> {
  mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 });
  const hash = createHash("sha256");
  let bytes = 0;
  const counter = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      hash.update(chunk);
      bytes += chunk.length;
      done(null, chunk);
    },
  });
  await pipeline(createReadStream(from), counter, createWriteStream(to, { mode: 0o600 }));
  try {
    chmodSync(to, 0o600);
  } catch {
    /* the OS has no modes */
  }
  return { bytes, sha256: hash.digest("hex") };
}

export async function hashFile(file: string): Promise<{ bytes: number; sha256: string }> {
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of createReadStream(file)) {
    hash.update(chunk as Buffer);
    bytes += (chunk as Buffer).length;
  }
  return { bytes, sha256: hash.digest("hex") };
}

/** Every regular file under `dir`, relative, forward slashes, in order. Links are not followed. */
export function listFiles(dir: string): string[] {
  return walkEntries(dir).filter((e) => e.kind === "file").map((e) => e.rel);
}

/** Everything under `dir` that is not a folder: its relative path (forward slashes) and whether it is a plain file, a link or something else. */
export function walkEntries(dir: string): Array<{ rel: string; kind: "file" | "link" | "other" }> {
  const out: Array<{ rel: string; kind: "file" | "link" | "other" }> = [];
  const walk = (current: string, prefix: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (entry.isSymbolicLink()) out.push({ rel: `${prefix}${entry.name}`, kind: "link" });
      else if (entry.isDirectory()) walk(path.join(current, entry.name), `${prefix}${entry.name}/`);
      else out.push({ rel: `${prefix}${entry.name}`, kind: entry.isFile() ? "file" : "other" });
    }
  };
  if (existsSync(dir)) walk(dir, "");
  return out;
}

/** The text of SHA256SUMS: `<hash>  <path>` lines, LF. */
export function sumsText(manifest: BackupManifest): string {
  const all = [...manifest.minds, ...manifest.files].sort((a, b) => (a.path < b.path ? -1 : 1));
  return `${all.map((f) => `${f.sha256}  ${f.path}`).join("\n")}\n`;
}

/**
 * The only places a backup holds files, and so the only places a restore will write: a dump under db/, the settings
 * file, and the house's own files under data/ (house.json, minds.json, audit.log, images/). Nothing else, so a
 * manifest cannot name the Postgres cluster, install.json or anything outside the home.
 */
export function isAllowedBackupPath(p: string, kind: "mind" | "file"): boolean {
  if (kind === "mind") return /^db\/[A-Za-z0-9_.-]+\.dump$/.test(p);
  if (p === "config/teiresias.env") return true;
  if (p === "data/house.json" || p === "data/minds.json" || p === "data/audit.log") return true;
  return p.startsWith("data/images/") && p.length > "data/images/".length;
}

/** Windows device names, which name a device and not a file, in any folder and with any extension. */
const DEVICE_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/**
 * A path in a manifest stays inside the backup folder, and names a file and nothing else: not an absolute path, not a
 * way out (`..`), not a Windows device (CON, NUL, COM1 and the rest, with any extension), not a name Windows reads as
 * something else (a trailing dot or space, a colon, which makes an alternate data stream).
 */
export function isSafeRelative(p: string): boolean {
  if (p.length === 0 || path.isAbsolute(p) || /^[A-Za-z]:/.test(p) || p.includes("\0") || p.includes(":")) return false;
  const parts = p.split(/[\\/]/);
  return parts.every((part) => part !== ".." && part !== "." && part !== "" && !/[. ]$/.test(part) && !DEVICE_NAME.test(part.split(".")[0]));
}

function checkEntry(e: unknown, what: "minds" | "files"): ManifestFile {
  const f = e as Partial<ManifestFile> | null;
  if (!f || typeof f.path !== "string" || !isSafeRelative(f.path) || !Number.isInteger(f.bytes) || typeof f.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(f.sha256)) {
    throw new BackupError(say.BACKUP_MANIFEST_BAD(say.BACKUP_MANIFEST_ENTRY(what)));
  }
  return f as ManifestFile;
}

/** The manifest of a backup folder, read and checked for shape (not yet against the files). */
export function readManifest(dir: string): BackupManifest {
  const file = path.join(dir, MANIFEST_FILE);
  if (!existsSync(file)) throw new BackupError(say.BACKUP_NO_MANIFEST);
  let parsed: Partial<BackupManifest>;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<BackupManifest>;
  } catch {
    throw new BackupError(say.BACKUP_MANIFEST_BAD(say.BACKUP_MANIFEST_UNREADABLE));
  }
  if (parsed.format !== MANIFEST_FORMAT) throw new BackupError(say.BACKUP_MANIFEST_BAD(say.BACKUP_MANIFEST_FORMAT(String(parsed.format), MANIFEST_FORMAT)));
  if (!Array.isArray(parsed.minds) || !Array.isArray(parsed.files) || typeof parsed.createdAt !== "string") {
    throw new BackupError(say.BACKUP_MANIFEST_BAD(say.BACKUP_MANIFEST_NO_LISTS));
  }
  const minds = parsed.minds.map((m) => {
    const base = checkEntry(m, "minds");
    const x = m as Partial<ManifestMind>;
    if (typeof x.slug !== "string" || typeof x.database !== "string" || typeof x.role !== "string" || (x.source !== "settings" && x.source !== "registry")) {
      throw new BackupError(say.BACKUP_MANIFEST_BAD(say.BACKUP_MANIFEST_ENTRY("minds")));
    }
    if (!isAllowedBackupPath(base.path, "mind")) throw new BackupError(say.BACKUP_UNKNOWN_PATH(base.path));
    // Older manifests have no label; the slug is all there is to call the mind by.
    return { ...base, slug: x.slug, label: typeof x.label === "string" && x.label ? x.label : x.slug, source: x.source, database: x.database, role: x.role };
  });
  if (parsed.baseSlug !== undefined && (typeof parsed.baseSlug !== "string" || !SLUG_PATTERN.test(parsed.baseSlug))) {
    throw new BackupError(say.BACKUP_MANIFEST_BAD(say.BACKUP_MANIFEST_BASE));
  }
  const files = parsed.files.map((f) => {
    const entry = checkEntry(f, "files");
    if (!isAllowedBackupPath(entry.path, "file")) throw new BackupError(say.BACKUP_UNKNOWN_PATH(entry.path));
    return entry;
  });
  // A mind is in a backup once: a slug or a database listed twice would be restored over itself.
  const seenSlugs = new Set<string>();
  const seenDatabases = new Set<string>();
  for (const mind of minds) {
    if (seenSlugs.has(mind.slug) || seenDatabases.has(mind.database)) throw new BackupError(say.BACKUP_MANIFEST_BAD(say.BACKUP_MANIFEST_DUPLICATE(mind.label)));
    seenSlugs.add(mind.slug);
    seenDatabases.add(mind.database);
  }
  return {
    format: MANIFEST_FORMAT, createdAt: parsed.createdAt, postgres: parsed.postgres ?? null, pgvector: parsed.pgvector ?? null,
    migrations: parsed.migrations ?? null, ...(parsed.baseSlug !== undefined ? { baseSlug: parsed.baseSlug } : {}), minds, files,
  };
}

/**
 * What `rel` is under `dir`, looking at each step of the way without following links: a plain file, a link (the file,
 * or any folder on the way, is one), or not there / not a file.
 */
export function fileKind(dir: string, rel: string): "file" | "link" | "missing" {
  let current = dir;
  const parts = rel.split("/");
  for (let i = 0; i < parts.length; i++) {
    current = path.join(current, parts[i]);
    let info;
    try {
      info = lstatSync(current);
    } catch {
      return "missing";
    }
    if (info.isSymbolicLink()) return "link";
    if (i === parts.length - 1) return info.isFile() ? "file" : "missing";
    if (!info.isDirectory()) return "missing";
  }
  return "missing";
}

/** A mind named twice in the roster to be dumped (the settings and the registry both list it) is refused, not dumped twice. */
export function assertNoDuplicateMinds(logins: ReadonlyArray<{ slug: string; database: string }>, labelOf: (slug: string) => string): void {
  const slugs = new Set<string>();
  const databases = new Set<string>();
  for (const login of logins) {
    if (slugs.has(login.slug) || databases.has(login.database)) throw new BackupError(say.BACKUP_DUPLICATE_MIND(labelOf(login.slug)));
    slugs.add(login.slug);
    databases.add(login.database);
  }
}

/** Check every file the manifest lists: it is there, the size is right and the SHA-256 matches. Throws naming the first few that are not. */
export async function verifyBackup(dir: string): Promise<BackupManifest> {
  const manifest = readManifest(dir);
  const problems: string[] = [];
  for (const entry of [...manifest.minds, ...manifest.files]) {
    const file = path.join(dir, ...entry.path.split("/"));
    const how = fileKind(dir, entry.path);
    if (how === "link") {
      problems.push(say.BACKUP_SYMLINK(entry.path));
      continue;
    }
    if (how !== "file") {
      problems.push(say.BACKUP_FILE_MISSING(entry.path));
      continue;
    }
    const found = await hashFile(file);
    if (found.bytes !== entry.bytes || found.sha256 !== entry.sha256) problems.push(say.BACKUP_FILE_NOT_THE_SAME(entry.path));
  }
  if (problems.length) throw new BackupError(say.BACKUP_VERIFY_FAILED(problems));
  return manifest;
}

export interface BackupResult {
  dir: string;
  manifest: BackupManifest;
}

/** What to copy from the home, as [path in the home, path in the backup]. */
export function houseFiles(dataDir: string): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const name of ["house.json", "minds.json", "audit.log"]) {
    if (existsSync(path.join(dataDir, name))) out.push([path.join(dataDir, name), `data/${name}`]);
  }
  for (const rel of listFiles(path.join(dataDir, "images"))) out.push([path.join(dataDir, "images", ...rel.split("/")), `data/images/${rel}`]);
  return out;
}

export async function runBackup(ctx: InstallContext, options: { to?: string; now?: () => Date; name?: string; holdingLock?: boolean } = {}): Promise<BackupResult> {
  const { layout, log } = ctx;
  const entries = loadHouseConfig(layout);
  const stamp = (options.now ?? (() => new Date()))();
  const root = path.resolve(options.to ?? layout.backupsDir);
  // The folder is named for the time unless the caller names it (the update's "before-3.2.0"); a name already taken is refused, as a time is.
  const dir = path.join(root, options.name ?? backupFolderName(stamp));
  if (existsSync(dir)) throw new BackupError(say.BACKUP_EXISTS);
  mkdirSync(dir, { recursive: true, mode: 0o700 });

  return withPostgres(ctx, "backup", async (target) => {
    // The house's files and settings first. The roster of minds to dump is then read from the copies, so the backup
    // holds exactly the minds its own copy of the registry lists, whatever is added or removed while it runs.
    log(say.BACKUP_COPYING);
    const files: ManifestFile[] = [];
    for (const [from, rel] of houseFiles(layout.dataDir)) files.push({ path: rel, ...(await copyHashed(from, path.join(dir, ...rel.split("/")))) });
    files.push({ path: "config/teiresias.env", ...(await copyHashed(layout.configFile, path.join(dir, "config", "teiresias.env"))) });

    const copiedEntries = parseEnvText(readFileSync(path.join(dir, "config", "teiresias.env"), "utf8"));
    const copiedRegistry = new MindRegistry(path.join(dir, "data"));
    const registered = copiedRegistry.load().minds.filter((m) => m.status !== "deleting");
    const labels = mindLabels(copiedEntries, registered.map((m) => ({ slug: m.slug, name: m.name })));
    const state = { ...requireState(layout), pgPort: target.port };
    const settings = runtimeSettings({ layout, state, entries: copiedEntries, adminPassword: null, pgBinDir: null, assetsDir: null });
    const logins: Array<MindLogin & { source: "settings" | "registry" }> = loginsOf(runtimeConfig(settings)).map((l) => ({
      ...l, host: target.host, port: target.port, source: "settings" as const,
    }));
    for (const mind of registered) {
      logins.push({
        slug: mind.slug, host: target.host, port: target.port, database: mind.database.name, user: mind.database.role,
        password: mind.database.password, source: "registry",
      });
    }

    assertNoDuplicateMinds(logins, (slug) => labels.of(slug));
    const p = provisionerFor(target);
    if (!(await p.backupAvailable())) throw new BackupError(say.NO_PG_DUMP);
    const minds: ManifestMind[] = [];
    for (const login of logins) {
      const label = labels.of(login.slug);
      const rel = `db/${login.database}.dump`;
      const file = path.join(dir, ...rel.split("/"));
      mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      log(say.BACKUP_DUMPING(label));
      // The programs are told the dump's place in a form they can read on every Windows (winpath.ts).
      const forPostgres = await postgresFile(file);
      try {
        await p.backup(login, forPostgres);
      } catch (error) {
        // A mind taken away between the copy of the registry and its dump is a backup that is not whole, said as that.
        if (!(await p.databaseExists(login.database).catch(() => true))) throw new BackupError(say.BACKUP_MIND_REMOVED(label));
        throw error;
      }
      // A dump that cannot be read back is not a backup.
      const listing = await runTool(pgTool(target.binDir, "pg_restore"), ["--list", forPostgres], { timeoutMs: 120_000 });
      if (listing.code !== 0) throw new BackupError(say.BACKUP_DUMP_UNREADABLE(label));
      minds.push({ path: rel, ...(await hashFile(file)), slug: login.slug, label, source: login.source, database: login.database, role: login.user });
    }

    const migrations = readMigrationFiles();
    const manifest: BackupManifest = {
      format: MANIFEST_FORMAT, createdAt: stamp.toISOString(), postgres: ctx.bundle?.version ?? null, pgvector: ctx.bundle?.pgvector ?? null,
      migrations: migrations.length ? migrations[migrations.length - 1].version : null, ...(baseSlugOf(copiedEntries) ? { baseSlug: baseSlugOf(copiedEntries) } : {}), minds, files,
    };
    writeFileSync(path.join(dir, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
    writeFileSync(path.join(dir, "SHA256SUMS"), sumsText(manifest), { mode: 0o600 });
    return { dir, manifest };
  }, { entries, holdingLock: options.holdingLock });
}

/** The name `teiresias backup` gives a backup's folder (backupFolderName), and nothing else. */
const BACKUP_FOLDER = /^teiresias-\d{8}T\d{6}Z$/;

/**
 * `teiresias backup --keep N`: in `root`, keep the `keep` newest backups that `teiresias backup` made and remove the older ones. Only a
 * folder named as it names them and holding a manifest that reads is counted or removed: an update's `before-<version>`, a deleted mind's
 * dump, a folder that is not a backup, or one whose manifest cannot be read are never touched. The names are times, so their order is the
 * order they were made in. Returns what was removed and what could not be.
 */
export function pruneBackups(root: string, keep: number): { removed: string[]; left: string[] } {
  if (!Number.isInteger(keep) || keep < 1) throw new BackupError(say.BACKUP_KEEP_BAD);
  let names: string[];
  try {
    names = readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory() && BACKUP_FOLDER.test(e.name)).map((e) => e.name);
  } catch {
    return { removed: [], left: [] };
  }
  const backups = names.filter((name) => {
    try {
      readManifest(path.join(root, name));
      return true;
    } catch {
      return false;
    }
  });
  backups.sort().reverse();
  const removed: string[] = [];
  const left: string[] = [];
  for (const name of backups.slice(keep)) {
    try {
      rmSync(path.join(root, name), { recursive: true, force: true });
      if (existsSync(path.join(root, name))) left.push(name);
      else removed.push(name);
    } catch {
      left.push(name);
    }
  }
  return { removed, left };
}

/** The number --keep was given, or a refusal (before anything is backed up). */
export function keepCount(text: string | undefined): number | null {
  if (text === undefined) return null;
  if (!/^\d+$/.test(text.trim()) || Number(text) < 1) throw new BackupError(say.BACKUP_KEEP_BAD);
  return Number(text);
}

/** pg_dump, pg_restore and the rest from the bundle's folder, or by name when there is none (a person's own Postgres). */
export function pgTool(binDir: string | null, name: string): string {
  if (!binDir) return name;
  return path.join(binDir, process.platform === "win32" ? `${name}.exe` : name);
}
