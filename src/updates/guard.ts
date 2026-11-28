/**
 * Whether the house may start. `teiresias start` asks before it takes the lock, because an update that is running, or that stopped
 * part-way, means the program's folder or a database may be half changed and a house started into that would be started into a
 * half state.
 *
 *   - an updater that is running: the start is refused until it says it is time (its lock carries `allowStart`, which it sets for
 *     the moment it starts the house itself, and which it takes down again once the house answers);
 *   - an updater that is gone (its process is not there, or is another program, or began at another time) and did not finish: refused,
 *     with the sentence that says what to run;
 *   - a hold (putting the old version back failed too): refused, with the sentence that says what to do;
 *   - one of the update's own files (the lock, the journal, the hold) that is there and cannot be understood (empty, cut short): refused,
 *     and never read as "no update";
 *   - folders an update leaves beside the install (the old program kept aside, the unpacked download) with no journal that can be read
 *     to say what they are: refused, since nothing then says whether the install is whole. (The one old program an update that took keeps
 *     beside the install is marked as kept inside it, so it is not among them, with a journal or without.)
 *
 * A lock that is only a leftover of an update that ended is taken away, and the start goes on.
 */
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { Layout } from "../install/paths";
import { LOCK_FILE, damagedFiles, fileIn, inspectJournal, readHold, readJournal, readUpdaterLock, updaterIsAlive, type Journal, type ProcessProbe, type UpdaterLock } from "./files";

/** The version of the program in a folder (its release.json), or null when there is none. */
export function releaseVersionOf(dir: string): string | null {
  try {
    const v = (JSON.parse(readFileSync(path.join(dir, "release.json"), "utf8")) as { version?: unknown }).version;
    return typeof v === "string" ? v : null;
  } catch {
    return null;
  }
}

export type StartVerdict = { ok: true } | { ok: false; message: string };

// worded: DRAFT, awaiting the house
export const WORDS = {
  running: "An update is running, so the house is not started now. When it is done the house is running again (or the old version is back); `teiresias update --log` says how it went.",
  hold: (reason: string) => `The last update could not be put back by itself, so the house does not start into a half-finished state. ${reason}`,
  interrupted: (command: string) =>
    `An update stopped part-way (its updater is gone), so the house does not start into a half-finished state. Finish putting things right first: run \`${command}\`. Nothing is lost; it restores from the backup the update made.`,
  damaged: (files: readonly string[]) =>
    `${files.length === 1 ? `The update's own file ${files[0]} is` : `The update's own files (${files.join(", ")}) are`} empty or damaged, so there is no telling whether an update was part-way. The house does not start until that has been looked at: run \`teiresias update --recover\`. Nothing has been changed.`,
  leftovers: (names: readonly string[]) =>
    `${names.length === 1 ? `A folder` : `Folders`} an update leaves beside the program (${names.join(", ")}) ${names.length === 1 ? "is" : "are"} here, and there is no update journal (updates/journal.json is missing, not damaged) to say what ${names.length === 1 ? "it is" : "they are"}. The house does not start until that has been looked at: run \`teiresias update --recover\`. Nothing has been changed.`,
} as const;

/** The command that finishes an update, as a person can run it from where they are. */
export function recoverCommand(layout: Layout, installDir: string, from: string, previousDir: string, versionOf: (dir: string) => string | null, windows: boolean): string {
  const launcher = windows ? "teiresias.cmd" : "teiresias";
  if (existsSync(path.join(installDir, "dist", "cli.mjs")) && versionOf(installDir) === from) return "teiresias update --recover";
  if (existsSync(path.join(previousDir, launcher))) return `"${path.join(previousDir, launcher)}" update --recover`;
  void layout;
  return "teiresias update --recover";
}

/**
 * What an update that took leaves inside the old program's folder, which it keeps beside the install until the next update. It says,
 * without the journal (which a restore into a fresh home does not bring), that this folder was kept on purpose by an update that finished,
 * and is not what an update that stopped part-way leaves. It is written only once the update has taken.
 */
export const KEPT_MARK = "kept-after-update.json";

/** Mark `dir` (the old program's folder, named `<install>.previous-<version>`) as kept by an update that took. False when it could not be written. */
export function markKept(dir: string, info: { from: string; to: string; at: string }): boolean {
  try {
    writeFileSync(path.join(dir, KEPT_MARK), `${JSON.stringify({ format: 1, kept: path.basename(dir), ...info }, null, 2)}\n`);
    return true;
  } catch {
    return false;
  }
}

/** Whether `dir` was marked as kept by an update that took, under the name it has now (a folder that was renamed or swapped by hand is not taken on trust). */
export function isKept(dir: string): boolean {
  try {
    const mark = JSON.parse(readFileSync(path.join(dir, KEPT_MARK), "utf8")) as { format?: unknown; kept?: unknown };
    return mark.format === 1 && mark.kept === path.basename(dir);
  } catch {
    return false;
  }
}

const escapeForPattern = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Every `<install>.previous-<version>` folder beside the install, kept or not (full paths, sorted). */
export function previousDirs(installDir: string): string[] {
  const pattern = new RegExp(`^${escapeForPattern(path.basename(installDir))}\\.previous-\\d+\\.\\d+\\.\\d+.*$`);
  try {
    return readdirSync(path.dirname(installDir)).filter((n) => pattern.test(n)).sort().map((n) => path.join(path.dirname(installDir), n));
  } catch {
    return [];
  }
}

/**
 * Folders beside the install that only an update leaves: the old program kept aside (`<install>.previous-<version>`) and the unpacked
 * download (`<install>.update-<run>`). A previous folder that an update which took marked as kept (`markKept`) is not one of them: it is
 * kept on purpose, so that going back by hand is possible, and nothing about it is half-done.
 */
export function updateLeftovers(installDir: string): string[] {
  const parent = path.dirname(installDir);
  const base = path.basename(installDir);
  const previous = new RegExp(`^${escapeForPattern(base)}\\.(previous-\\d+\\.\\d+\\.\\d+.*|update-\\d{8}T\\d{6}Z-[0-9a-f]+)$`);
  try {
    return readdirSync(parent).filter((n) => previous.test(n) && !(n.includes(".previous-") && isKept(path.join(parent, n)))).sort();
  } catch {
    return [];
  }
}

export type Settled =
  | { kind: "none" }
  | { kind: "running"; lock: UpdaterLock }
  | { kind: "interrupted"; journal: Journal }
  | { kind: "damaged"; files: string[] }
  | { kind: "leftovers"; names: string[] };

/** A journal whose update did not end: it was begun and is neither finished nor ended (a put-back that failed is among these). */
const unfinished = (journal: Journal): boolean => journal.phase !== "ended" && journal.phase !== "finished";

/**
 * What the update's files say about whether an update is going: nothing, an updater that is there, an update that stopped part-way (its
 * updater is gone and the journal says it had not finished, or there is no lock but the journal says the same: a put-back that failed
 * leaves exactly that, with or without a hold), files that cannot be understood, or, with `installDir`, folders an update leaves beside the
 * program when there is no journal to say what they are. A lock that is only a leftover (its updater gone, and the journal absent, ended or
 * finished) is taken away here when `clear` is true (`start`, `update` and `--recover` do; a read for the page does not), by who the
 * updater was (process, program, start time), never by how old the file is.
 */
export function settleUpdateFiles(home: string, probe: ProcessProbe, installDir: string | null = null, clear = true): Settled {
  const damaged = damagedFiles(home);
  if (damaged.length > 0) return { kind: "damaged", files: damaged };
  const lock = readUpdaterLock(home);
  const journal = readJournal(home);
  if (lock) {
    if (updaterIsAlive(lock, probe)) return { kind: "running", lock };
    if (journal && unfinished(journal)) return { kind: "interrupted", journal };
    // A leftover: an update that ended and did not take its lock away with it.
    if (clear) rmSync(fileIn(home, LOCK_FILE), { force: true });
  } else if (journal && unfinished(journal)) {
    return { kind: "interrupted", journal };
  }
  if (installDir && !journal) {
    const names = updateLeftovers(installDir);
    if (names.length > 0) return { kind: "leftovers", names };
  }
  return { kind: "none" };
}

export function guardStart(
  layout: Layout,
  probe: ProcessProbe,
  versionOf: (dir: string) => string | null,
  windows: boolean = process.platform === "win32",
  installDir: string | null = null,
): StartVerdict {
  const home = layout.dataDir;
  const settled = settleUpdateFiles(home, probe, installDir);
  if (settled.kind === "damaged") return { ok: false, message: WORDS.damaged(settled.files) };
  const hold = readHold(home);
  if (hold) return { ok: false, message: WORDS.hold(hold.reason) };
  if (settled.kind === "running") return settled.lock.allowStart ? { ok: true } : { ok: false, message: WORDS.running };
  if (settled.kind === "interrupted") {
    const journal = settled.journal;
    return { ok: false, message: WORDS.interrupted(recoverCommand(layout, journal.installDir, journal.from, journal.previousDir, versionOf, windows)) };
  }
  if (settled.kind === "leftovers") return { ok: false, message: WORDS.leftovers(settled.names) };
  return { ok: true };
}
