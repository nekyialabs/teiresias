/**
 * The Teiresias skill, as a thing the program ships and keeps current in the places a person puts it.
 *
 * The program carries one copy of the skill (skills/teiresias in the release archive, in the repository's own folder in a checkout). `teiresias
 * skill install` copies it into a skills folder (Claude Code's user folder by default) and writes a small marker beside it, `.teiresias-skill.json`:
 * the program's version and a sha256 for each file as it was written. The house keeps the list of folders it installed to (skill-installs.json in
 * the home), so `skill status`, `skill update`, `doctor` and `teiresias update` can find them again.
 *
 * What the marker is for: a person or a mind may edit a file of an installed skill. A refresh compares each file on disk with the marker's hash. Same
 * as the marker: nobody touched it, so it is replaced. Different: it is the person's now, so it is kept, the program's new version is written beside it
 * (`<file>.teiresias-new`) and the refresh says so. Only `force` overwrites. A folder with no marker is never ours to refresh, and is refused unless
 * `force` says it may be written into; even then nothing in it that is not a skill file is removed.
 *
 * Everything here takes its folders as arguments (nothing reads the real home), so it is tried against temp folders.
 */
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { APP_VERSION } from "../shared/constants";
import * as say from "../voice/cli";

export const SKILL_NAME = "teiresias";
/** Written beside an installed skill: which program wrote it, and what each file was when it was written. */
export const MARKER_FILE = ".teiresias-skill.json";
/** What a new version of a file the person changed is written as, beside it. */
export const SIDECAR_SUFFIX = ".teiresias-new";
/** In the home: the folders this house installed the skill to. */
export const RECORD_FILE = "skill-installs.json";

const MARKER_FORMAT = 1;
const RECORD_FORMAT = 1;

export type SkillErrorCode = "no-source" | "unmarked" | "not-a-folder";

/** The command was understood and cannot be done as asked; the message says why and what to do. */
export class SkillError extends Error {
  constructor(readonly code: SkillErrorCode, message: string) {
    super(message);
    this.name = "SkillError";
  }
}

// ─── Where things are ───────────────────────────────────────────────────────────

/** The program's copy of the skill: the folder with SKILL.md in it, or null when this program has none to give. */
export function skillSourceOf(appRoot: string | null): string | null {
  if (!appRoot) return null;
  const dir = path.join(appRoot, "skills", SKILL_NAME);
  return existsSync(path.join(dir, "SKILL.md")) ? dir : null;
}

/** Claude Code's user skills folder: ~/.claude/skills. Each skill is a folder in it. */
export const defaultSkillsFolder = (home: string = os.homedir()): string => path.join(home, ".claude", "skills");

/** The skill's own folder in a skills folder. */
export const skillFolderIn = (skillsFolder: string): string => path.join(skillsFolder, SKILL_NAME);

/** The version of the program whose files these are: its release.json when it has one (the code that runs may be an older program's), else the one built in. */
export function programVersion(appRoot: string | null): string {
  if (appRoot) {
    try {
      const v = (JSON.parse(readFileSync(path.join(appRoot, "release.json"), "utf8")) as { version?: unknown }).version;
      if (typeof v === "string" && v) return v;
    } catch {
      /* a checkout has no release.json */
    }
  }
  return APP_VERSION;
}

// ─── Hashing a folder ───────────────────────────────────────────────────────────

const sha256 = (file: string): string => createHash("sha256").update(readFileSync(file)).digest("hex");

const isBookkeeping = (name: string): boolean => name === MARKER_FILE || name.endsWith(SIDECAR_SUFFIX);

function isFile(file: string): boolean {
  try {
    return lstatSync(file).isFile();
  } catch {
    return false;
  }
}

function isFolder(file: string): boolean {
  try {
    return lstatSync(file).isDirectory();
  } catch {
    return false;
  }
}

/** Every plain file under `dir` (not the marker, not a sidecar, not a link), as forward-slash paths in code-point order, each with its sha256. */
export function hashTree(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (rel: string): void => {
    for (const entry of readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const name = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(name);
      else if (entry.isFile() && !isBookkeeping(entry.name)) out.set(name, sha256(path.join(dir, name)));
    }
  };
  if (isFolder(dir)) walk("");
  return new Map([...out].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

const onDisk = (dir: string, rel: string): string => path.join(dir, ...rel.split("/"));

// ─── The marker ─────────────────────────────────────────────────────────────────

export interface Marker {
  format: number;
  program: "teiresias";
  version: string;
  files: Record<string, string>;
}

export type MarkerRead = { state: "absent" } | { state: "unreadable" } | { state: "ok"; marker: Marker };

export function readMarker(dest: string): MarkerRead {
  const file = path.join(dest, MARKER_FILE);
  if (!existsSync(file)) return { state: "absent" };
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as Partial<Marker>;
    if (v.program !== "teiresias" || typeof v.version !== "string" || !v.files || typeof v.files !== "object" || Array.isArray(v.files)) return { state: "unreadable" };
    const files: Record<string, string> = {};
    for (const [k, h] of Object.entries(v.files)) if (typeof h === "string") files[k] = h;
    return { state: "ok", marker: { format: typeof v.format === "number" ? v.format : MARKER_FORMAT, program: "teiresias", version: v.version, files } };
  } catch {
    return { state: "unreadable" };
  }
}

/** Written whole: to a temporary file beside it, then renamed over, so a reader never sees half. */
function writeWhole(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, text);
  try {
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

function writeMarker(dest: string, marker: Marker): void {
  const sorted: Record<string, string> = {};
  for (const k of Object.keys(marker.files).sort()) sorted[k] = marker.files[k];
  writeWhole(path.join(dest, MARKER_FILE), `${JSON.stringify({ ...marker, files: sorted }, null, 2)}\n`);
}

// ─── Installing and refreshing one folder ───────────────────────────────────────

export interface SyncReport {
  dest: string;
  version: string;
  /** The folder was made (or was empty) by this run. */
  fresh: boolean;
  added: string[];
  replaced: string[];
  /** Files already as the program has them. */
  unchanged: number;
  /** Files the program no longer has, taken away because nobody had changed them. */
  removed: string[];
  /** Files changed by hand and kept; the program's version is beside each as `sidecar`. */
  kept: Array<{ file: string; sidecar: string }>;
  /** Files the program no longer has that were changed by hand: left where they are. */
  keptRetired: string[];
  forced: boolean;
}

export interface SyncOptions {
  /** The program's copy of the skill. */
  source: string;
  /** The skill's folder in a skills folder. */
  dest: string;
  version: string;
  /** Write over files changed by hand, and into a folder that has no marker. */
  force?: boolean;
}

/** Whether `dest` has anything in it, so that putting a skill there is putting it among someone's files. Throws when it is not a folder. */
function hasContent(dest: string): boolean {
  if (!existsSync(dest)) return false;
  if (!isFolder(dest)) throw new SkillError("not-a-folder", `${dest} is not a folder.`);
  return readdirSync(dest).length > 0;
}

/**
 * Put the program's copy of the skill into `dest`, or bring what is there up to date, by the rules at the top of this file.
 * The same call serves `skill install` and `skill update`: installing over a folder this program already wrote is a refresh.
 */
export function syncSkill(o: SyncOptions): SyncReport {
  const wanted = hashTree(o.source);
  if (!wanted.has("SKILL.md")) throw new SkillError("no-source", "This program has no copy of the skill to give (its skills/teiresias folder is not there).");
  const force = o.force === true;
  const content = hasContent(o.dest);
  const read = readMarker(o.dest);
  if (content && read.state !== "ok" && !force) {
    throw new SkillError("unmarked", `${o.dest} has files in it that Teiresias did not put there (it has no ${MARKER_FILE}), so it was left alone. Choose another folder with --to, or add --force to write the skill into it (nothing else in it is removed).`);
  }
  const was: Record<string, string> = read.state === "ok" ? read.marker.files : {};
  const report: SyncReport = { dest: o.dest, version: o.version, fresh: !content, added: [], replaced: [], unchanged: 0, removed: [], kept: [], keptRetired: [], forced: force };
  const now: Record<string, string> = {};

  mkdirSync(o.dest, { recursive: true });
  for (const [rel, want] of wanted) {
    const target = onDisk(o.dest, rel);
    const sidecar = `${target}${SIDECAR_SUFFIX}`;
    const have = isFile(target) ? sha256(target) : null;
    const recorded = was[rel];
    const write = (): void => {
      mkdirSync(path.dirname(target), { recursive: true });
      copyFileSync(onDisk(o.source, rel), target);
      rmSync(sidecar, { force: true });
      now[rel] = want;
    };
    if (have === null) {
      write();
      report.added.push(rel);
    } else if (have === want) {
      rmSync(sidecar, { force: true });
      now[rel] = want;
      report.unchanged += 1;
    } else if (force || (recorded !== undefined && have === recorded)) {
      write();
      report.replaced.push(rel);
    } else {
      // Changed by hand (or a file of someone else's with the name of one of ours): kept, and the new one is put beside it.
      mkdirSync(path.dirname(sidecar), { recursive: true });
      copyFileSync(onDisk(o.source, rel), sidecar);
      if (recorded !== undefined) now[rel] = recorded;
      report.kept.push({ file: rel, sidecar: `${rel}${SIDECAR_SUFFIX}` });
    }
  }

  // What the program used to have and no longer does.
  for (const [rel, old] of Object.entries(was)) {
    if (wanted.has(rel)) continue;
    const target = onDisk(o.dest, rel);
    if (!isFile(target)) continue;
    if (force || sha256(target) === old) {
      rmSync(target, { force: true });
      rmSync(`${target}${SIDECAR_SUFFIX}`, { force: true });
      report.removed.push(rel);
      // An emptied folder goes too, up to the skill's own.
      for (let dir = path.dirname(target); dir !== o.dest && dir.startsWith(o.dest); dir = path.dirname(dir)) {
        try {
          rmdirSync(dir);
        } catch {
          break;
        }
      }
    } else {
      report.keptRetired.push(rel);
    }
  }

  writeMarker(o.dest, { format: MARKER_FORMAT, program: "teiresias", version: o.version, files: now });
  return report;
}

/** True when a run changed nothing on disk (a refresh that found everything as it should be). */
export const changedNothing = (r: SyncReport): boolean => r.added.length + r.replaced.length + r.removed.length + r.kept.length + r.keptRetired.length === 0 && !r.fresh;

// ─── Looking at one folder ──────────────────────────────────────────────────────

export type InstallState =
  /** The folder is not there any more. */
  | "missing"
  /** There is a folder, and no readable marker: not one this program wrote. */
  | "unmarked"
  /** Every file is the program's. */
  | "current"
  /** The files match the program's except where they were changed by hand. */
  | "edited"
  /** The program has newer files than the folder has (or the folder has lost some). */
  | "behind";

export interface InstallStatus {
  path: string;
  state: InstallState;
  /** The program's version as the marker says it was written at. */
  version: string | null;
  /** Files the program's copy has differently, that nobody changed: an update would replace them. */
  behind: string[];
  /** Files changed by hand. */
  edited: string[];
  /** Files the program has that the folder does not. */
  absent: string[];
  /** Files with a new version of the program's beside them, waiting to be looked at. */
  waiting: string[];
}

export function lookAtInstall(dest: string, source: string): InstallStatus {
  const out: InstallStatus = { path: dest, state: "current", version: null, behind: [], edited: [], absent: [], waiting: [] };
  if (!isFolder(dest)) return { ...out, state: "missing" };
  const read = readMarker(dest);
  if (read.state !== "ok") return { ...out, state: "unmarked" };
  out.version = read.marker.version;
  for (const [rel, want] of hashTree(source)) {
    const target = onDisk(dest, rel);
    if (existsSync(`${target}${SIDECAR_SUFFIX}`)) out.waiting.push(rel);
    if (!isFile(target)) {
      out.absent.push(rel);
      continue;
    }
    const have = sha256(target);
    if (have === want) continue;
    const recorded = read.marker.files[rel];
    if (recorded !== undefined && have === recorded) out.behind.push(rel);
    else out.edited.push(rel);
  }
  out.state = out.behind.length + out.absent.length > 0 ? "behind" : out.edited.length > 0 ? "edited" : "current";
  return out;
}

// ─── The record of installs, in the home ────────────────────────────────────────

const same = (a: string, b: string): boolean => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);

/** The folders recorded in `home`, as they were written. A record that is not there, or cannot be read, is an empty list. */
export function readInstalls(home: string): string[] {
  try {
    const v = JSON.parse(readFileSync(path.join(home, RECORD_FILE), "utf8")) as { installs?: unknown };
    if (!Array.isArray(v.installs)) return [];
    return v.installs.filter((p): p is string => typeof p === "string" && path.isAbsolute(p));
  } catch {
    return [];
  }
}

function writeInstalls(home: string, installs: string[]): void {
  writeWhole(path.join(home, RECORD_FILE), `${JSON.stringify({ format: RECORD_FORMAT, installs }, null, 2)}\n`);
}

/** Note that the skill was installed at `dest`. */
export function recordInstall(home: string, dest: string): void {
  const resolved = path.resolve(dest);
  const have = readInstalls(home);
  if (have.some((p) => same(p, resolved))) return;
  writeInstalls(home, [...have, resolved]);
}

/** Forget the folders that are gone. */
export function forgetInstalls(home: string, gone: readonly string[]): void {
  if (gone.length === 0) return;
  const left = readInstalls(home).filter((p) => !gone.some((g) => same(g, p)));
  writeInstalls(home, left);
}

// ─── Refreshing every recorded install ──────────────────────────────────────────

export interface RefreshOutcome {
  path: string;
  /** What happened: refreshed (with the report), the folder was gone (forgotten), it is not one of ours any more, or it failed. */
  result: { kind: "refreshed"; report: SyncReport } | { kind: "gone" } | { kind: "unmarked" } | { kind: "failed"; why: string };
}

/** Why a write failed, in a few words and without a path in them (a refusal said on a terminal is short). */
function reasonOf(error: unknown): string {
  if (error instanceof SkillError) return error.message.split("\n")[0].slice(0, 200);
  switch ((error as NodeJS.ErrnoException | null)?.code) {
    case "EISDIR":
    case "ENOTDIR":
      return "a folder is where one of its files should be, or a file where a folder should be";
    case "EACCES":
    case "EPERM":
    case "EROFS":
      return "the folder cannot be written to";
    case "ENOSPC":
      return "the disk is full";
    case "EBUSY":
      return "something has a file open";
    default:
      return "it could not be written";
  }
}

/**
 * Bring every recorded install up to the program's copy, by the same rules as `skill update`. Never throws: what could not be done is in the outcomes.
 * A folder that is gone is dropped from the record; one that is no longer marked is left alone and said.
 */
export function refreshInstalls(o: { home: string; source: string | null; version: string; force?: boolean }): RefreshOutcome[] {
  const outcomes: RefreshOutcome[] = [];
  let installs: string[];
  try {
    installs = readInstalls(o.home);
  } catch {
    return outcomes;
  }
  const gone: string[] = [];
  for (const dest of installs) {
    if (!isFolder(dest)) {
      gone.push(dest);
      outcomes.push({ path: dest, result: { kind: "gone" } });
      continue;
    }
    if (!o.source) {
      outcomes.push({ path: dest, result: { kind: "failed", why: "this program has no copy of the skill to give" } });
      continue;
    }
    if (!o.force && readMarker(dest).state !== "ok") {
      outcomes.push({ path: dest, result: { kind: "unmarked" } });
      continue;
    }
    try {
      outcomes.push({ path: dest, result: { kind: "refreshed", report: syncSkill({ source: o.source, dest, version: o.version, force: o.force }) } });
    } catch (error) {
      outcomes.push({ path: dest, result: { kind: "failed", why: reasonOf(error) } });
    }
  }
  try {
    forgetInstalls(o.home, gone);
  } catch {
    /* the record is left as it was; the next refresh sees the same folders gone */
  }
  return outcomes;
}

/**
 * After an update has put a version in: bring each recorded install of the skill up to that version's copy, by the rules of `skill update`, and say
 * what was done through `tell`, a short paragraph a folder (nothing at all when no folder is recorded). It never throws and never changes how the
 * update ended: what could not be done is said, and `teiresias skill update` tries again. `appRoot` is the install folder, which now holds the new
 * program; the code that runs is the old version's, so the version and the files are read from the folder and not from the code.
 */
export function refreshAfterUpdate(home: string, appRoot: string | null, tell: (text: string) => void): void {
  try {
    if (readInstalls(home).length === 0) return;
    const outcomes = refreshInstalls({ home, source: skillSourceOf(appRoot), version: programVersion(appRoot) });
    for (const o of outcomes) {
      switch (o.result.kind) {
        case "refreshed":
          for (const line of say.SKILL_AFTER_UPDATE(o.path, o.result.report)) tell(line);
          break;
        case "gone":
          tell(say.SKILL_GONE(o.path));
          break;
        case "unmarked":
          tell(say.SKILL_UNMARKED_SKIPPED(o.path));
          break;
        case "failed":
          tell(say.SKILL_REFRESH_FAILED(o.path, o.result.why));
          break;
      }
    }
  } catch {
    tell(say.SKILL_REFRESH_FAILED("the skill folders", "it could not be read or written"));
  }
}

/** The files `skill pack` puts in the zip: the program's copy, under a folder named for the skill (which is what an app that takes a skill as an upload looks for). */
export function packEntries(source: string): Array<{ name: string; data: Buffer }> {
  return [...hashTree(source).keys()].map((rel) => ({ name: `${SKILL_NAME}/${rel}`, data: readFileSync(onDisk(source, rel)) }));
}
