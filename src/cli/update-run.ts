/**
 * `teiresias update`, once it is going: the terminal watches the updater's progress file (updates/progress.json) and prints what has
 * happened since it last looked, in the terminal's own style (art.ts: `ok` lines with their times at column 76, `!!` for what failed,
 * a working line only on a terminal that can take it). The updater is a program of its own (src/updates/runner.ts), so this can be
 * stopped without stopping it; the progress file is where the page reads the same thing.
 *
 * Exit codes: 0 updated, 1 it failed before anything changed (or was refused), 3 it did not take and the old version was put back (or
 * could not be, which is said louder), 5 the updater went away (or could not be confirmed started) and the house may be half-way through:
 * not 1, which a script reads as safe, 6 `--recover` found nothing half-done.
 */
import { readFileSync } from "node:fs";

import { processIsAlive } from "../install/pid";
import { EXIT_FAILED, EXIT_NOTHING_TO_RECOVER, EXIT_PUT_BACK, EXIT_STOPPED_PARTWAY, EXIT_UPDATED } from "../updates/apply";
import { readProgress, type Progress, type ProgressResult, type ProgressStep } from "../updates/files";
import { Steps, okLine, paint, wrap, WIDTH, type Look } from "./art";
import type { CliIO } from "./index";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export { EXIT_NOTHING_TO_RECOVER, EXIT_PUT_BACK, EXIT_STOPPED_PARTWAY, EXIT_UPDATED };
export const EXIT_FAILED_EARLY = EXIT_FAILED;

/** How a run ended, as a code: no result at all (the updater went away without saying) is the one that is not safe to take for "nothing changed". */
export const exitOf = (result: ProgressResult | null): number =>
  result === null ? EXIT_STOPPED_PARTWAY : result.outcome === "updated" ? EXIT_UPDATED : result.outcome === "failed" ? EXIT_FAILED_EARLY : EXIT_PUT_BACK;

/** What the updater said in its output file when it ended without writing a result: it was refused (nothing was changed), or there was nothing to recover. */
export interface Said {
  kind: "refused" | "nothing-to-recover" | "cannot-recover";
  text: string;
}

export function saidIn(file: string | undefined): Said | null {
  if (!file) return null;
  try {
    const lines = readFileSync(file, "utf8").split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i--) {
      const m = /^(refused|nothing-to-recover|cannot-recover): (.+)$/.exec(lines[i]);
      if (m) return { kind: m[1] as Said["kind"], text: m[2] };
    }
  } catch {
    /* no output file */
  }
  return null;
}

const seconds = (ms: number): string => `${(Math.round(ms / 100) / 10).toFixed(1)}s`;

/** The line a finished step prints. */
export function stepText(s: ProgressStep): string {
  return s.short ? `${s.line} (${s.short})` : s.line;
}

function hang(first: string, rest: string, text: string): string[] {
  return wrap(text, WIDTH - Math.max(first.length, rest.length)).map((line, index) => (index === 0 ? first : rest) + line);
}

/** What is said about a failed step: the line with its time, and the error as the database or the system said it. */
export function failedLines(look: Look, s: ProgressStep, error: Progress["error"]): string[] {
  const head = okLine(look, s.failed, s.ms).replace(/^(\s*)\S+/, (m, space: string) => `${space}${paint(look, "red", "!!")}`);
  const out = [head];
  if (error && error.step === s.id) {
    for (const line of error.text.split("\n")) out.push(...hang("     ", "     ", line).map((l) => paint(look, "red", l)));
  }
  return out;
}

export function summaryLines(look: Look, r: ProgressResult, p: Progress): string[] {
  const star = paint(look, "amber", "*");
  const bright = (t: string): string => paint(look, "bright", t);
  const dim = (t: string): string => paint(look, "dim", t);
  if (r.outcome === "updated") {
    const paused = r.pausedMs === null ? "" : `; the minds were paused for ${seconds(r.pausedMs)}`;
    const out = [``, `  ${star}  ${bright(`${p.to} is in.`)}  ${dim(`${seconds(r.totalMs)}${paused}.`)}`];
    if (r.backup) out.push(dim(`     The backup stays as ${r.backup}, if you ever want ${p.from} back.`));
    // worded: DRAFT (Fable), awaiting Simon
    if (r.kept) out.push(...hang("     ", "     ", `${p.from} stays beside the install as ${r.kept} until the next update, so going back by hand is possible.`).map(dim));
    if (r.oldRemoved === "later") out.push(...hang("     ", "     ", "The program an earlier update kept is removed as soon as this window is done with it.").map(dim));
    if (r.oldRemoved === false) out.push(...hang("     ", "     ", `The program an earlier update kept could not be removed; it is left beside the install and can be deleted by hand.`).map(dim));
    return out;
  }
  if (r.outcome === "put-back") {
    const backupFailed = p.error?.step === "backup";
    // Said as it is: a new version that had been running may have been given writes, and the put-back keeps the minds as they were when it began.
    const second = backupFailed
      ? `     The backup could not be made, so nothing was updated. ${p.to} still waits; trying again makes a fresh backup.`
      : r.writesDropped
        ? `     The minds are as they were when the update began; anything written in the moments ${p.to} was running is not kept. ${p.to} still waits.`
        : `     Nothing was lost. ${p.to} still waits; trying again backs up first.`;
    return [
      ``,
      `  ${star}  ${bright(`It didn't take, so the house is back on ${p.from}.`)}`,
      ...hang("     ", "     ", second.trim()).map(dim),
      dim("     The details, with no memories in them: teiresias update --log"),
    ];
  }
  if (r.outcome === "put-back-failed") {
    return [``, ...hang(`  ${paint(look, "red", "!!")} `, "     ", r.summary), dim("     The details, with no memories in them: teiresias update --log")];
  }
  return [``, ...hang(`  ${paint(look, "red", "!!")} `, "     ", r.summary), dim("     Nothing else was changed.")];
}

export interface FollowOptions {
  home: string;
  runId: string;
  /** The updater's process, when it was started by this program: if it is gone and has said nothing, say so. */
  pid?: number;
  io: CliIO;
  look: Look;
  /** Do not print the steps that were already done when this began (recovery picks up an old progress file). */
  skipDone?: boolean;
  alive?: (pid: number) => boolean;
  pollMs?: number;
  /** How long a started updater may say nothing before it is taken to have failed to start. */
  startupMs?: number;
  /** The updater's output file: what it said when it ended without a result. */
  outputFile?: string;
}

/** Print the run as it goes; resolves to how it ended (null: the updater went away without saying). */
export async function follow(o: FollowOptions): Promise<{ result: ProgressResult | null; progress: Progress | null; said: Said | null }> {
  const { io, look } = o;
  const steps = new Steps({ line: (text) => io.out(text), raw: io.raw ? (text) => io.raw!(text) : undefined, now: Date.now }, look);
  const seen = new Map<string, string>();
  const alive = o.alive ?? processIsAlive;
  const started = Date.now();
  let first = true;
  let last: Progress | null = null;
  for (;;) {
    const p = readProgress(o.home);
    if (p && p.runId === o.runId) {
      last = p;
      for (const s of p.steps) {
        const before = seen.get(s.id);
        if (first && o.skipDone && (s.state === "done" || s.state === "failed")) {
          seen.set(s.id, s.state);
          continue;
        }
        if (s.state === "running" && before !== "running") steps.begin(s.doing);
        else if (s.state === "done" && before !== "done") {
          steps.stop();
          io.out(okLine(look, stepText(s), s.ms));
        } else if (s.state === "failed" && before !== "failed") {
          steps.stop();
          for (const line of failedLines(look, s, p.error)) io.out(line);
        }
        seen.set(s.id, s.state);
      }
      first = false;
      if (p.result) {
        steps.stop();
        for (const line of summaryLines(look, p.result, p)) io.out(line);
        return { result: p.result, progress: p, said: null };
      }
    }
    const waited = Date.now() - started;
    if (o.pid !== undefined && !alive(o.pid) && (!last || last.result === null)) {
      // The updater has gone. Give a moment for a last write to be seen, then say so.
      await sleep(400);
      const again = readProgress(o.home);
      if (again && again.runId === o.runId && again.result) continue;
      steps.stop();
      return { result: null, progress: again && again.runId === o.runId ? again : last, said: saidIn(o.outputFile) };
    }
    // An updater that is there and has said nothing yet is checking (the disk, the list, the house): it is waited for. One that cannot be seen (the
    // page's, started outside a service) is given the startup time, and an hour at the most is given to any.
    const silent = !last && (o.pid === undefined ? waited > (o.startupMs ?? 60_000) : waited > 3_600_000);
    if (silent) {
      steps.stop();
      return { result: null, progress: null, said: saidIn(o.outputFile) };
    }
    await sleep(o.pollMs ?? 150);
  }
}
