/**
 * The words of an update's steps, one place for the Update page and the terminal (and the log). The Update page shows `doing`
 * while a step runs and `done` after it, with `detail` under it; the terminal prints `line` for a step that is done; a step
 * that failed says `failed`. They follow the Updates design (lab/2026-11-02-updates: U2 and T7/T8).
 */
import type { HouseMode } from "./files";

/** The names of the minds as a sentence says them: "Wren", "Wren and Orrin", "Wren, Orrin and Bram". */
export function listNames(names: readonly string[]): string {
  if (names.length === 0) return "the minds";
  if (names.length === 1) return names[0];
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

export interface StepWords {
  doing: string;
  done: string;
  failed: string;
  /** What the terminal prints when it is done (the part before the time). */
  line: string;
}

export interface WordsContext {
  from: string;
  to: string;
  /** The names of the minds, as a sentence says them. */
  names: readonly string[];
  mode: HouseMode;
  /** The backup's name ("before-3.2.0"), once there is one. */
  backup?: string | null;
}

const who = (c: WordsContext): string => listNames(c.names);
const plural = (c: WordsContext): boolean => c.names.length > 1;

export function wordsFor(id: string, c: WordsContext, mind?: string): StepWords {
  switch (id) {
    case "backup":
      return {
        doing: `Backing up ${who(c)}`,
        done: `Backed up ${who(c)}`,
        failed: `The backup of ${who(c)} could not be made`,
        line: `Backed up ${who(c)}`,
      };
    case "download":
      return {
        doing: `Downloading ${c.to} and checking it`,
        done: `Downloaded ${c.to} and checked it`,
        failed: `${c.to} could not be downloaded and checked`,
        line: `Downloaded ${c.to}`,
      };
    case "pause":
      return c.mode === "none"
        ? { doing: "Making sure nothing is running", done: "Nothing was running, so there was nothing to pause", failed: "The house could not be paused", line: "Nothing was running to pause" }
        : { doing: "Pausing the minds and the nightly work", done: "Paused the minds and the nightly work", failed: "The house could not be paused", line: "Paused the minds and the nightly work" };
    case "place":
      return {
        doing: `Putting ${c.to} in place`,
        done: `Put ${c.to} in place`,
        failed: `${c.to} could not be put in place`,
        line: `Put ${c.to} in place`,
      };
    case "restart":
      return c.mode === "none"
        ? { doing: "Starting it to check, and asking each mind to answer", done: "Started it to check, and asked each mind to answer", failed: "The house did not come up as it should", line: `Started it to check; ${who(c)} answered` }
        : { doing: "Restarting, and asking each mind to answer", done: "Restarted, and asked each mind to answer", failed: "The house did not come up as it should", line: `Restarted; ${who(c)} answered` };
    case "wake":
      return c.mode === "none"
        ? { doing: "Putting it as it was", done: "Stopped it again, as it was", failed: "The house could not be put as it was", line: "Stopped it again, as it was" }
        : { doing: "Waking the minds and the nightly work", done: "Woke the minds and the nightly work", failed: "The minds could not be woken", line: "Woke the minds and the nightly work" };
    case "put-back":
      return { doing: `Putting ${c.from} back`, done: `Put ${c.from} back`, failed: `${c.from} could not be put back`, line: `Put ${c.from} back` };
    case "restore":
      return {
        doing: `Restoring ${who(c)} from ${c.backup ?? "the backup"}`,
        done: `Restored ${who(c)} from ${c.backup ?? "the backup"}`,
        failed: `${who(c)} could not be restored from ${c.backup ?? "the backup"}`,
        line: `Restored ${c.names.length > 2 ? "all" : plural(c) ? "both" : "it"} from ${c.backup ?? "the backup"}`,
      };
    case "restart-back":
      return c.mode === "none"
        ? { doing: `Starting it on ${c.from} to check`, done: `Started it on ${c.from} to check, and each mind answered`, failed: `The house did not come up on ${c.from}`, line: `Checked on ${c.from}; ${who(c)} answered` }
        : { doing: `Restarting on ${c.from}, and asking each mind to answer`, done: `Restarted on ${c.from}, and each mind answered`, failed: `The house did not come up on ${c.from}`, line: `Restarted on ${c.from}; ${who(c)} answered` };
    default:
      if (id.startsWith("database:") && mind !== undefined) {
        return {
          doing: `Updating ${mind}'s database`,
          done: `Updated ${mind}'s database`,
          failed: `${mind}'s database refused its change`,
          line: `Updated ${mind}'s database`,
        };
      }
      return { doing: id, done: id, failed: id, line: id };
  }
}

/** "58 MB", "1.2 GB". */
export function sizeWords(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export const changes = (n: number): string => `${n} ${n === 1 ? "change" : "changes"}`;
