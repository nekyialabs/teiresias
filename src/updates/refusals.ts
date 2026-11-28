/**
 * Step 1 of an update, before anything changes: the reasons the update is refused. Each is one plain sentence, the same on the
 * Update page and in the terminal, and each says that nothing was changed. This file is the words and the rule that picks them
 * from the facts; the facts are gathered in preflight.ts.
 *
 * A refusal is not a failure: the house is as it was, and the person can do what the sentence says and ask again.
 */

export type RefusalCode =
  | "source" | "in-progress" | "interrupted" | "held" | "not-listed" | "not-newer" | "no-build" | "major" | "postgres-major"
  | "no-room" | "no-write" | "extra-migrations" | "unhealthy" | "terminal" | "busy" | "mode-unknown" | "system-service" | "feed" | "damaged" | "surface" | "leftovers";

export interface Refusal {
  code: RefusalCode;
  text: string;
}

export interface Facts {
  from: string;
  to: string;
  install: "release" | "source";
  /** The updater's lock: none, a live updater, or one whose process is gone. */
  updater: "none" | "running" | "gone";
  /** hold.json is there: putting the old version back failed last time. */
  held: boolean;
  /** How the house is running now: not at all, as a service, in the background, in a terminal, or something else has the home. */
  house: "none" | "service" | "background" | "terminal" | "unknown" | { busyWith: string };
  /** The target is a different major version of Teiresias. */
  majorChanges: boolean;
  /** Postgres: the version the cluster was made with, and the one the target brings (majors); null when not known. */
  postgres: { cluster: number | null; target: number | null };
  room: { needBytes: number; freeBytes: number | null };
  /** The program's folder can be written beside (a folder made there and taken away again). */
  writableBeside: boolean;
  /** Files in the installed program's migrations/ folder that the target release does not know. */
  extraMigrations: string[];
  /** Null when the house was not asked (it is not running and the check was left to the engine). */
  health: { ok: boolean; problem: string | null } | null;
  /** The house runs as a system service (Linux, for the whole computer): starting it again needs administrator rights. */
  systemService: boolean;
  /** The update's own files (lock, journal, hold) that are there and cannot be understood. */
  damaged?: string[];
  /** Folders an update leaves beside the program, with no journal to say what they are. */
  leftovers?: string[];
  /** What the new version brings could not be read from the release host, so its migrations could not be compared with the ones installed. */
  surfaceUnreadable?: boolean;
}

const gigabytes = (bytes: number): string => `${(bytes / 1024 ** 3).toFixed(1)} GB`;

// worded: DRAFT, awaiting the house
export const SENTENCES = {
  source: "This runs from source, so it is updated with git, not by this program. Nothing was changed.",
  inProgress: "An update is already running. Nothing was changed; wait for it to finish.",
  interrupted: "An earlier update stopped part-way and its updater is gone. Nothing was changed. Finish putting things right first: run `teiresias update --recover` on this computer.",
  held: "The last update could not be put back by itself, so no new one is started until you have looked. Nothing was changed. `teiresias update --recover` tries again; `teiresias update --log` says what happened.",
  notListed: (to: string) => `${to} is not in the signed list of releases any more, so there is nothing to update to. Nothing was changed.`,
  notNewer: (to: string, from: string) => `${to} is not newer than ${from}, which is what runs. Nothing was changed.`,
  noBuild: (to: string, platform: string) => `${to} is out, but the list has no build of it for this computer (${platform}). Nothing was changed.`,
  major: (from: string, to: string) => `${to} is a different major version from ${from}. A major update comes with its own notes and is not done by this path yet. Nothing was changed.`,
  postgresMajor: (cluster: number, target: number) =>
    `The new version brings Postgres ${target}, and the databases here were made with Postgres ${cluster}. A different Postgres cannot open them as they are, so this update is not done by this path. Nothing was changed.`,
  noRoom: (need: number, free: number) => `There isn't room: this needs about ${gigabytes(need)} free for the download, the new program and the backup, and there is ${gigabytes(free)}. Nothing was changed.`,
  noRoomUnknown: "There is no telling how much room is left on the disk, so the update was not started. Nothing was changed.",
  noWrite: "The house can't write beside its program's folder, so it can't put a new version in place there. Nothing was changed. (Is the folder owned by another user?)",
  extraMigrations: (names: string[]) =>
    `This install holds database changes the new version doesn't know (${names.slice(0, 3).join(", ")}${names.length > 3 ? `, and ${names.length - 3} more` : ""}). An update replaces the program's folder, so they would be lost and the house would refuse to start. Nothing was changed. See \`teiresias compat\` and the skill's updating-safely page.`,
  unhealthy: (problem: string) => `The house isn't healthy right now (${problem}), and a mind that doesn't answer before an update can't be checked after it. Nothing was changed.`,
  terminal: "The house is running in a terminal. Stop it first (Ctrl-C there), then run `teiresias update`. Nothing was changed.",
  terminalPage: "This house was started in a terminal, so it can't be updated from here. Stop it there (Ctrl-C), then run `teiresias update`. Nothing was changed.",
  systemService: "This house runs as a system service. Putting a new version in place means starting that service again, which needs administrator rights this program does not take on its own. Update it by hand (docs/install.md, \"Upgrading\"). Nothing was changed.",
  busy: (by: string) => `Something else is using the house right now (${by}). Wait until it is done. Nothing was changed.`,
  modeUnknown: "The house is running, and there is no telling how it was started, so it is not stopped. Stop it yourself (`teiresias stop`), then run `teiresias update`. Nothing was changed.",
  feed: (why: string) => `${why} Nothing was changed.`,
  damaged: (files: readonly string[]) =>
    `${files.length === 1 ? `The update's own file ${files[0]} is` : `The update's own files (${files.join(", ")}) are`} empty or damaged, so there is no telling whether an earlier update was part-way. Nothing was changed. Run \`teiresias update --recover\` on this computer to look at it.`,
  leftovers: (names: readonly string[]) =>
    `${names.length === 1 ? "A folder" : "Folders"} an update leaves beside the program (${names.join(", ")}) ${names.length === 1 ? "is" : "are"} here, and there is no update journal to say what ${names.length === 1 ? "it is" : "they are"}. Nothing was changed. Run \`teiresias update --recover\` on this computer to look at it.`,
  surface: "Couldn't read what the new version brings, so there is no telling whether it knows every database change this install holds. Nothing was changed. Try again in a little while.",
} as const;

/** The reasons, most important first. An empty list means the update may go on. `page` is true when the Update page is asking. */
export function refusalsOf(f: Facts, where: "page" | "terminal" = "terminal"): Refusal[] {
  const out: Refusal[] = [];
  const add = (code: RefusalCode, text: string): void => void out.push({ code, text });
  if (f.install === "source") add("source", SENTENCES.source);
  if (f.damaged && f.damaged.length > 0) add("damaged", SENTENCES.damaged(f.damaged));
  if (f.leftovers && f.leftovers.length > 0) add("leftovers", SENTENCES.leftovers(f.leftovers));
  if (f.updater === "running") add("in-progress", SENTENCES.inProgress);
  if (f.updater === "gone") add("interrupted", SENTENCES.interrupted);
  if (f.held) add("held", SENTENCES.held);
  if (f.majorChanges) add("major", SENTENCES.major(f.from, f.to));
  if (f.postgres.cluster !== null && f.postgres.target !== null && f.postgres.cluster !== f.postgres.target) {
    add("postgres-major", SENTENCES.postgresMajor(f.postgres.cluster, f.postgres.target));
  }
  if (typeof f.house === "object") add("busy", SENTENCES.busy(f.house.busyWith));
  else if (f.house === "terminal") add("terminal", where === "page" ? SENTENCES.terminalPage : SENTENCES.terminal);
  else if (f.house === "unknown") add("mode-unknown", SENTENCES.modeUnknown);
  if (f.systemService) add("system-service", SENTENCES.systemService);
  if (!f.writableBeside) add("no-write", SENTENCES.noWrite);
  if (f.room.freeBytes === null) add("no-room", SENTENCES.noRoomUnknown);
  else if (f.room.freeBytes < f.room.needBytes) add("no-room", SENTENCES.noRoom(f.room.needBytes, f.room.freeBytes));
  if (f.surfaceUnreadable) add("surface", SENTENCES.surface);
  if (f.extraMigrations.length > 0) add("extra-migrations", SENTENCES.extraMigrations(f.extraMigrations));
  if (f.health && !f.health.ok) add("unhealthy", SENTENCES.unhealthy(f.health.problem ?? "something does not answer"));
  return out;
}

/** How much room an update needs: the download, the unpacked program (as large as the one that is there, or more) and the backup, with a margin. */
export function neededBytes(o: { archiveBytes: number; installBytes: number; databaseBytes: number }): number {
  const unpacked = Math.max(o.installBytes, o.archiveBytes * 2.5);
  const base = o.archiveBytes + unpacked + o.databaseBytes;
  return Math.ceil(base * 1.2 + 200 * 1024 ** 2);
}
