/**
 * Carries out a service plan (plan.ts): writes the files, runs the commands, says what it did. With dryRun it only
 * says. Programs are started through `Exec`, which a test replaces, so the whole thing runs without touching the
 * computer; the real one hides every window it could open.
 */
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import * as say from "../voice/cli";
import { windowsWord, type PlannedFile, type PlannedStep, type ServicePlan } from "./plan";

export interface ExecResult {
  code: number;
  out: string;
}
export type Exec = (command: string, args: string[]) => Promise<ExecResult>;

/** Run a program, hidden, and give its exit code and what it printed. A program that cannot be started is code 127. */
export const realExec: Exec = (command, args) =>
  new Promise((resolve) => {
    execFile(command, args, { windowsHide: true, timeout: 60_000, maxBuffer: 1024 * 1024, encoding: "utf8" }, (error, stdout, stderr) => {
      const out = `${stdout ?? ""}${stderr ?? ""}`.trim();
      if (!error) return resolve({ code: 0, out });
      const code = typeof (error as { code?: unknown }).code === "number" ? (error as unknown as { code: number }).code : 127;
      resolve({ code, out: out || error.message });
    });
  });

export interface RunOptions {
  exec: Exec;
  say: (line: string) => void;
  dryRun: boolean;
}

export class ServiceError extends Error {}

const display = (step: PlannedStep): string => [step.command, ...step.args].map((w) => (/[\s"]/.test(w) ? windowsWord(w) : w)).join(" ");

function encode(file: PlannedFile): Buffer {
  // schtasks reads a task definition as UTF-16 with a byte order mark.
  return file.encoding === "utf16le" ? Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(file.content, "utf16le")]) : Buffer.from(file.content, "utf8");
}

function writeFiles(plan: ServicePlan, options: RunOptions): void {
  for (const folder of plan.folders) {
    if (options.dryRun) options.say(say.SERVICE_WOULD_MAKE_FOLDER(folder));
    else mkdirSync(folder, { recursive: true });
  }
  for (const file of plan.files) {
    if (options.dryRun) {
      options.say(say.SERVICE_WOULD_WRITE(file.path));
      for (const line of file.content.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n")) options.say(`    ${line}`);
    } else {
      mkdirSync(path.dirname(file.path), { recursive: true });
      writeFileSync(file.path, encode(file), { mode: 0o644 });
    }
  }
}

async function runSteps(steps: PlannedStep[], options: RunOptions): Promise<void> {
  for (const step of steps) {
    if (options.dryRun) {
      options.say(say.SERVICE_WOULD_RUN(display(step), step.label));
      continue;
    }
    const result = await options.exec(step.command, step.args);
    if (result.code !== 0 && !step.optional) throw new ServiceError(say.SERVICE_STEP_FAILED(step.label, display(step), result.out.split("\n")[0].slice(0, 300)));
  }
}

/** Write the files, register the service, start it. */
export async function installService(plan: ServicePlan, options: RunOptions): Promise<void> {
  if (options.dryRun) options.say(say.SERVICE_DRY_RUN(plan.commandLine));
  writeFiles(plan, options);
  try {
    await runSteps(plan.install, options);
    await runSteps(plan.start, options);
  } finally {
    // The Windows task definition is a temporary file for schtasks to read; it is not kept.
    if (!options.dryRun && plan.platform === "win32") for (const file of plan.files) rmSync(file.path, { force: true });
  }
}

/** Stop it starting, take the files away. The data is not touched. */
export async function uninstallService(plan: ServicePlan, options: RunOptions): Promise<void> {
  if (options.dryRun) options.say(say.SERVICE_DRY_RUN_UNINSTALL);
  await runSteps(plan.uninstall, options);
  if (plan.platform === "win32") return;
  for (const file of plan.files) {
    if (options.dryRun) options.say(say.SERVICE_WOULD_REMOVE(file.path));
    else rmSync(file.path, { force: true });
  }
  if (plan.platform === "linux") await runSteps([{ ...plan.install[0], optional: true }], options);
}

export async function restartService(plan: ServicePlan, options: RunOptions): Promise<void> {
  await runSteps(plan.restart, options);
}

/** Whether the service's file or task is there, found without asking the system: the files for Linux and macOS. */
export const isRegisteredByFile = (plan: ServicePlan): boolean => plan.platform !== "win32" && plan.files.every((f) => existsSync(f.path));

export interface ServiceState {
  registered: boolean;
  /** A line or two from the system about what state it is in. */
  detail: string[];
}

/** Ask the system about the service. */
export async function serviceState(plan: ServicePlan, program: Exec): Promise<ServiceState> {
  const result = await program(plan.status.command, plan.status.args);
  if (plan.platform === "linux") {
    const values = Object.fromEntries(result.out.split("\n").map((line) => line.split(/=(.*)/s).slice(0, 2) as [string, string]));
    const registered = result.code === 0 && values.LoadState === "loaded";
    return {
      registered,
      detail: registered ? [`${values.ActiveState ?? "unknown"} (${values.SubState ?? "unknown"}), ${values.UnitFileState === "enabled" ? "starts at login/boot" : `not enabled (${values.UnitFileState ?? "unknown"})`}`] : [],
    };
  }
  if (plan.platform === "darwin") {
    const state = /\bstate = (\S+)/.exec(result.out)?.[1];
    const last = /last exit code = (\S+)/.exec(result.out)?.[1];
    return { registered: result.code === 0, detail: result.code === 0 ? [`${state ?? "loaded"}${last && last !== "(never" ? `, last exit code ${last}` : ""}`] : [] };
  }
  // Windows: the CSV columns do not change with the language of Windows: 1 name, 2 next run, 3 status, 5 last run, 6 last result.
  if (result.code !== 0) return { registered: false, detail: [] };
  const columns = result.out.split("\n")[0].replace(/\r$/, "").split('","').map((c) => c.replace(/^"|"$/g, ""));
  return { registered: true, detail: [`${columns[3] ?? "registered"}; last run ${columns[5] ?? "unknown"}, last result ${columns[6] ?? "unknown"}`] };
}

/** Where the Windows task definition is written for schtasks to read. */
export const taskFilePath = (): string => path.join(os.tmpdir(), `teiresias-task-${process.pid}.xml`);
