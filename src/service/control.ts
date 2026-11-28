/**
 * How `teiresias service ...` talks to a supervisor that is already running (Windows: the program the scheduled task
 * starts, see supervisor.ts), and the decisions that follow from whether there is one.
 *
 * Why it is needed: the task is set not to start a second copy of itself, so `schtasks /Run` while a supervisor is
 * alive (running Teiresias, or waiting between tries after an error) does nothing at all. Restarting, replacing the
 * task and removing it therefore speak to the live supervisor, through two small files in the home:
 *
 *   service.pid      who the supervisor is (written when it starts, removed when it ends)
 *   service.control  one word, "restart" (stop Teiresias and start it again) or "exit" (stop it and end), written by
 *                    a command and taken away by the supervisor when it has heard it
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { imageNameOfSync, processIsAlive } from "../install/pid";

export type ControlWord = "restart" | "exit";

export const controlFileOf = (dataDir: string): string => path.join(dataDir, "service.control");
export const pidFileOf = (dataDir: string): string => path.join(dataDir, "service.pid");

export function writeControl(file: string, word: ControlWord): void {
  writeFileSync(file, `${word}\n`);
}

/** What the file says, and the file is taken away. Anything but a known word is dropped. */
export function takeControl(file: string): ControlWord | null {
  if (!existsSync(file)) return null;
  let word: string;
  try {
    word = readFileSync(file, "utf8").trim();
  } catch {
    return null;
  }
  rmSync(file, { force: true });
  return word === "restart" || word === "exit" ? word : null;
}

export interface SupervisorRecord {
  pid: number;
  image: string | null;
}

export function writeSupervisorRecord(file: string, pid = process.pid): void {
  writeFileSync(file, `${JSON.stringify({ pid, image: imageNameOfSync(pid) } satisfies SupervisorRecord)}\n`);
}

export const clearSupervisorRecord = (file: string): void => rmSync(file, { force: true });

export interface AliveProbe {
  alive(pid: number): boolean;
  image(pid: number): string | null;
}
const realProbe: AliveProbe = { alive: processIsAlive, image: (pid) => imageNameOfSync(pid) };

/** Whether the supervisor named in the file is still there (the number could belong to another program by now, so its program name is checked too). */
export function supervisorAlive(file: string, probe: AliveProbe = realProbe): boolean {
  let record: SupervisorRecord;
  try {
    record = JSON.parse(readFileSync(file, "utf8")) as SupervisorRecord;
  } catch {
    return false;
  }
  if (!Number.isInteger(record.pid) || record.pid <= 0 || !probe.alive(record.pid)) return false;
  return record.image === null || probe.image(record.pid) === record.image;
}

// ─── what to do, given what is there ─────────────────────────────────────────

export interface Situation {
  /** A supervisor is alive. */
  supervisor: boolean;
  /** Something holds the home's lock as `start` (Teiresias is running, under a supervisor or on its own). */
  running: boolean;
}

/**
 * Windows `service restart`.
 *   ask the supervisor    it is alive, whether it is running Teiresias or waiting after an error: it is told, and does it
 *   run the task          nothing is there: Task Scheduler starts the supervisor
 *   refuse                Teiresias is running without a supervisor (started by hand): it is not ours to stop
 */
export function decideRestart(s: Situation): "ask the supervisor" | "run the task" | "refuse" {
  if (s.supervisor) return "ask the supervisor";
  return s.running ? "refuse" : "run the task";
}

/**
 * Windows `service install`, which replaces the task definition.
 *   refuse                Teiresias is running: stop it first (the task would be replaced under a live program)
 *   end the supervisor    one is alive but waiting after an error: it is told to end, so that the new task can start
 *   plain                 nothing is there
 */
export function decideInstall(s: Situation): "refuse" | "end the supervisor first" | "plain" {
  if (s.running) return "refuse";
  return s.supervisor ? "end the supervisor first" : "plain";
}

/** Windows `service uninstall`: a supervisor that is alive is told to end (which stops Teiresias cleanly, as disable --now does elsewhere), or it would start it again. */
export function decideUninstall(s: Situation): "end the supervisor" | "just remove" {
  return s.supervisor ? "end the supervisor" : "just remove";
}
