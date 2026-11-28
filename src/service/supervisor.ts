/**
 * `teiresias service run`: starts `teiresias start` and starts it again if it stops with an error. This is what the
 * Windows scheduled task runs (see plan.ts for why); Linux and macOS have the system do it.
 *
 * - A clean stop (exit 0: `teiresias stop`, Ctrl-C) ends the supervisor too, so a stop on purpose stays stopped.
 * - An error stop is followed by a wait that grows (10 s, 20 s, ... up to 5 minutes) and starts over once a run has
 *   lasted ten minutes, so a Teiresias that cannot start does not spin.
 * - A stop asked of the supervisor (sign-out, shutdown, `service uninstall`, `service restart`) is never lost: once it
 *   is asked no new Teiresias is started, the request file that `teiresias stop` writes is written again every half
 *   second until Teiresias has gone (a Teiresias that is still starting clears a file it finds at its own start), and
 *   only after the grace period is Teiresias ended by force.
 * - The task is set not to start a second copy, so `schtasks /Run` does nothing while a supervisor is alive. Commands
 *   speak to the live one through service.control (control.ts): "restart" stops Teiresias and starts it at once (or cuts
 *   a wait short); "exit" stops it and ends.
 * - What the program says goes to service.log, through this program, so the log can be kept to a size: at 5 MB the file
 *   is set aside as service.log.1 (the one before it is replaced), also in the middle of a run.
 *
 * Ending the task from Task Scheduler ("End") is a hard terminate: the supervisor is not told and cannot tidy up. The
 * Teiresias under it is then closed with the console it runs in, and its Postgres recovers from its log at the next
 * start, as after a power cut. Everything above is for the stops that can be asked politely.
 *
 * The program is started hidden: it has no window of its own to show.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, fstatSync, mkdirSync, openSync, renameSync, rmSync, writeSync } from "node:fs";
import path from "node:path";

import { defaultSignals, onStopSignals } from "../install/signals";
import { requestStop } from "../install/instance";
import * as say from "../voice/cli";
import { clearSupervisorRecord, takeControl, writeSupervisorRecord } from "./control";

const MB = 1024 * 1024;

/** An append-only log that is kept to a size: past `limit` it is set aside as <file>.1 (replacing the one before) and started again. */
export class RotatingLog {
  private fd: number;
  private size: number;

  constructor(private readonly file: string, private readonly limit = 5 * MB) {
    mkdirSync(path.dirname(file), { recursive: true });
    this.fd = openSync(file, "a");
    this.size = fstatSync(this.fd).size;
    if (this.size > limit) this.rotate();
  }

  write(data: Buffer | string): void {
    const bytes = typeof data === "string" ? Buffer.from(data) : data;
    if (this.size > 0 && this.size + bytes.length > this.limit) this.rotate();
    writeSync(this.fd, bytes);
    this.size += bytes.length;
  }

  private rotate(): void {
    closeSync(this.fd);
    try {
      rmSync(`${this.file}.1`, { force: true });
      renameSync(this.file, `${this.file}.1`);
    } catch {
      /* a log that cannot be set aside is still written to */
    }
    this.fd = openSync(this.file, "a");
    this.size = fstatSync(this.fd).size;
  }

  close(): void {
    closeSync(this.fd);
  }
}

export interface SuperviseOptions {
  /** What to run: node, and the program with `start` and its options. */
  command: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
  logFile: string;
  /** The file `teiresias stop` writes, so that a stop asked of the supervisor reaches Teiresias the same way. */
  stopFile: string;
  /** service.control and service.pid (control.ts); without them the supervisor takes no commands and leaves no record. */
  controlFile?: string;
  pidFile?: string;
  /** First wait after an error, and the longest wait, and how long a run must last for the wait to start over (tests shorten them). */
  firstDelayMs?: number;
  longestDelayMs?: number;
  steadyMs?: number;
  /** How long Teiresias gets to stop when asked, before it is ended by force. */
  stopGraceMs?: number;
  /** How often the stop request is written again while Teiresias is going, and how often service.control is looked at. */
  stopRepeatMs?: number;
  controlPollMs?: number;
  /** The size at which the log is set aside. */
  logLimitBytes?: number;
  /** Where "stop" comes from; defaults to the process's own stop signals. A test passes its own. */
  stopSignals?: (handler: () => void) => () => void;
  now?: () => number;
  /** Waiting between tries; a test replaces it to see the waits asked for. */
  pause?: (ms: number) => Promise<void>;
  /** Replaces child_process.spawn in tests. */
  start?: (command: string, args: string[]) => ChildProcess;
}

export async function supervise(options: SuperviseOptions): Promise<number> {
  const first = options.firstDelayMs ?? 10_000;
  const longest = options.longestDelayMs ?? 300_000;
  const steady = options.steadyMs ?? 600_000;
  const grace = options.stopGraceMs ?? 100_000;
  const repeat = options.stopRepeatMs ?? 500;
  const now = options.now ?? Date.now;
  const pause = options.pause ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const log = new RotatingLog(options.logFile, options.logLimitBytes);
  const note = (line: string): void => log.write(`${new Date().toISOString()} [service] ${line}\n`);
  const launch = options.start ?? ((command, args) => spawn(command, args, { env: options.env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true }));

  let stopping = false;
  let restarting = false;
  let child: ChildProcess | null = null;
  let wake: (() => void) | null = null;
  let repeatTimer: NodeJS.Timeout | null = null;
  let graceTimer: NodeJS.Timeout | null = null;

  /** Ask the running Teiresias to stop, the way `teiresias stop` does, until it has gone; end it by force after the grace period. */
  const stopChild = (): void => {
    if (!child) return;
    requestStop(options.stopFile);
    repeatTimer ??= setInterval(() => {
      if (child) requestStop(options.stopFile);
    }, repeat);
    graceTimer ??= setTimeout(() => child?.kill(), grace);
    graceTimer.unref();
  };
  const clearTimers = (): void => {
    if (repeatTimer) clearInterval(repeatTimer);
    if (graceTimer) clearTimeout(graceTimer);
    repeatTimer = graceTimer = null;
  };
  const onStop = (): void => {
    if (stopping) return;
    stopping = true;
    note(say.SERVICE_RUN_STOPPING);
    stopChild();
    wake?.();
  };
  const onControl = (word: "restart" | "exit"): void => {
    note(say.SERVICE_RUN_ASKED(word));
    if (word === "exit") return onStop();
    if (stopping) return;
    restarting = true;
    if (child) stopChild();
    else wake?.();
  };
  const unlisten = (options.stopSignals ?? ((handler) => onStopSignals(defaultSignals(), handler)))(onStop);
  const controlTimer = options.controlFile
    ? setInterval(() => {
        const word = takeControl(options.controlFile!);
        if (word) onControl(word);
      }, options.controlPollMs ?? 500)
    : null;
  if (options.pidFile) writeSupervisorRecord(options.pidFile);

  try {
    let failures = 0;
    for (;;) {
      // A stop asked at any moment, including while the last Teiresias was going, means no new one.
      if (stopping) return 0;
      note(say.SERVICE_RUN_STARTING(failures));
      const startedAt = now();
      const code = await new Promise<number | null>((resolve) => {
        const started = launch(options.command, options.args);
        child = started;
        started.stdout?.on("data", (chunk: Buffer) => log.write(chunk));
        started.stderr?.on("data", (chunk: Buffer) => log.write(chunk));
        started.once("error", (error) => {
          note(say.SERVICE_RUN_COULD_NOT_START(error.message.split("\n")[0]));
          resolve(127);
        });
        started.once("exit", (exitCode) => resolve(exitCode));
        // Asked to restart or stop in the instant before this child existed: it is told now.
        if (stopping || restarting) stopChild();
      });
      child = null;
      clearTimers();
      note(say.SERVICE_RUN_STOPPED(code));
      if (stopping) return 0;
      if (restarting) {
        restarting = false;
        failures = 0;
        continue;
      }
      if (code === 0) return 0;
      failures = now() - startedAt >= steady ? 1 : failures + 1;
      const wait = Math.min(longest, first * 2 ** (failures - 1));
      note(say.SERVICE_RUN_WAITING(Math.round(wait / 1000)));
      await Promise.race([
        pause(wait),
        new Promise<void>((resolve) => {
          wake = resolve;
        }),
      ]);
      wake = null;
      if (restarting) {
        restarting = false;
        failures = 0;
      }
    }
  } finally {
    clearTimers();
    if (controlTimer) clearInterval(controlTimer);
    unlisten();
    if (options.pidFile) clearSupervisorRecord(options.pidFile);
    log.close();
  }
}
