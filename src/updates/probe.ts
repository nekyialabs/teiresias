/**
 * Telling a live process from a dead one, for the updater's lock (files.ts `updaterIsAlive`): is the process there, which program is
 * it, and when did it begin. The system is asked in the way each one answers best (/proc on Linux, PowerShell's Get-Process on Windows,
 * ps elsewhere); when it will not say, the answer is "unknown" and the program's name has to agree.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { imageNameOfSync, processIsAlive } from "../install/pid";
import type { ProcessProbe } from "./files";

/** When a process began (ms since 1970), as far as the system will say; null if it will not. */
export function processStartTime(pid: number): number | null {
  try {
    if (process.platform === "linux") {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      const ticks = Number(fields[19]);
      const boot = Number(/^btime (\d+)/m.exec(readFileSync("/proc/stat", "utf8"))?.[1]);
      return Number.isFinite(ticks) && Number.isFinite(boot) ? (boot + ticks / 100) * 1000 : null;
    }
    if (process.platform === "win32") {
      const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `(Get-Process -Id ${Math.trunc(pid)}).StartTime.ToUniversalTime().ToString('o')`], {
        encoding: "utf8", windowsHide: true, timeout: 15_000,
      });
      const ms = r.status === 0 ? Date.parse(r.stdout.trim()) : NaN;
      return Number.isFinite(ms) ? ms : null;
    }
    const r = spawnSync("ps", ["-o", "lstart=", "-p", String(Math.trunc(pid))], { encoding: "utf8", windowsHide: true, timeout: 8_000, env: { ...process.env, LC_ALL: "C" } });
    const ms = r.status === 0 ? Date.parse(r.stdout.trim()) : NaN;
    return Number.isFinite(ms) ? ms : null;
  } catch {
    return null;
  }
}

/**
 * What is asked of the system about a process does not change while the process lives, and the page asks about the updater every
 * second or so: each answer is kept a minute, so that a poll does not start a program (tasklist, PowerShell) each time.
 */
function remembered<T>(ask: (pid: number) => T, forMs = 60_000, now: () => number = Date.now): (pid: number) => T {
  const seen = new Map<number, { at: number; value: T }>();
  return (pid) => {
    const hit = seen.get(pid);
    if (hit && now() - hit.at < forMs) return hit.value;
    const value = ask(pid);
    seen.set(pid, { at: now(), value });
    if (seen.size > 64) seen.delete(seen.keys().next().value as number);
    return value;
  };
}

const image = remembered((pid) => imageNameOfSync(pid));
const startedAt = remembered((pid) => processStartTime(pid));

export function realProbe(): ProcessProbe {
  return { alive: processIsAlive, image, startedAt };
}
