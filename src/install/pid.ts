/**
 * Is a process number still the program it was. A postmaster.pid or a lock names a process by number, and a number
 * can be given to some other program after the first one is gone (a crash, then a reboot, then something else
 * starting). Acting on the number alone (stopping "that Postgres") could stop a stranger. So before anything is
 * done to a leftover, it is looked at: is the process there, is it called postgres, and does our Postgres answer on
 * the port the file names, with our password.
 */
import { spawn, spawnSync } from "node:child_process";
import { readlinkSync } from "node:fs";
import path from "node:path";

/** Is there a process with this pid. EPERM means there is one that is not ours. */
export function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** What a process is called (its program's file name, no folder), or null if that cannot be found out. */
export function imageNameOf(pid: number, platform: NodeJS.Platform = process.platform): Promise<string | null> {
  if (platform === "linux") {
    const exe = linuxExeName(pid);
    if (exe !== null) return Promise.resolve(exe);
  }
  return new Promise((resolve) => {
    const [command, args] = platform === "win32"
      ? ["tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"]]
      : ["ps", ["-p", String(pid), "-o", "comm="]];
    let out = "";
    try {
      const child = spawn(command as string, args as string[], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
      const timer = setTimeout(() => {
        child.kill();
        resolve(null);
      }, 8000);
      child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString("utf8")));
      child.once("error", () => {
        clearTimeout(timer);
        resolve(null);
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        resolve(code === 0 ? parseImageName(out, platform) : null);
      });
    } catch {
      resolve(null);
    }
  });
}

/**
 * On Linux, the program's file as the kernel knows it (/proc/<pid>/exe), not `ps`'s comm column: comm is the main thread's
 * name, which a program may change (Node 26 calls its main thread "node-MainThread"), and is cut to 15 characters. The file
 * keeps its name when its folder is renamed (an update moving the install aside) and gains " (deleted)" when it is removed.
 * Null when it cannot be read (another user's process, or no /proc), so the caller asks `ps` instead.
 */
export function linuxExeName(pid: number, readlink: (file: string) => string = (file) => readlinkSync(file)): string | null {
  try {
    const target = readlink(`/proc/${Math.trunc(pid)}/exe`).replace(/ \(deleted\)$/, "");
    return target.length > 0 ? path.posix.basename(target) : null;
  } catch {
    return null;
  }
}

/** The same, waiting for the answer (used where a decision has to be made on the spot, as when judging a lock). */
export function imageNameOfSync(pid: number, platform: NodeJS.Platform = process.platform): string | null {
  if (platform === "linux") {
    const exe = linuxExeName(pid);
    if (exe !== null) return exe;
  }
  try {
    const [command, args] = platform === "win32"
      ? ["tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"]]
      : ["ps", ["-p", String(pid), "-o", "comm="]];
    const result = spawnSync(command as string, args as string[], { encoding: "utf8", windowsHide: true, timeout: 8000 });
    return result.status === 0 ? parseImageName(result.stdout, platform) : null;
  } catch {
    return null;
  }
}

/** The program name out of tasklist's CSV line or ps's comm column; null if there is none. */
export function parseImageName(out: string, platform: NodeJS.Platform = process.platform): string | null {
  const line = out.split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 0);
  if (!line) return null;
  if (platform === "win32") {
    const quoted = /^"([^"]+)"/.exec(line);
    return quoted ? quoted[1] : null;
  }
  // A thread name rather than a file (Node 26 on Linux, when /proc could not be read): the program is the part before it.
  return path.posix.basename(line).replace(/-MainThread$/, "");
}

/** What a postmaster.pid says: its process, its data folder and the port it listens on (lines 1, 2 and 4). */
export function parsePostmasterFile(text: string): { pid: number; port: number | null } | null {
  const lines = text.split(/\r?\n/);
  const pid = Number(lines[0]);
  if (!Number.isInteger(pid) || pid <= 0) return null;
  const port = Number(lines[3]);
  return { pid, port: Number.isInteger(port) && port > 0 && port < 65536 ? port : null };
}

export type Leftover = "stale" | "ours" | "unsure";

export interface PidProbe {
  alive(pid: number): boolean;
  imageName(pid: number): Promise<string | null>;
  /** Our superuser can log in to a Postgres on this port. */
  canLogIn(port: number): Promise<boolean>;
}

const POSTGRES_IMAGE = /^postgres(\.exe)?$/i;

/**
 * What a postmaster.pid is: a leftover of nothing (the process is gone, or is some other program), ours (a Postgres
 * that answers to our password on the file's port), or unsure (it is called postgres, or cannot be told, and does
 * not answer: it may be starting or shutting down, so it is neither stopped nor assumed gone).
 */
export async function judgeLeftover(file: { pid: number; port: number | null }, probe: PidProbe): Promise<Leftover> {
  if (!probe.alive(file.pid)) return "stale";
  const image = await probe.imageName(file.pid);
  if (image !== null && !POSTGRES_IMAGE.test(image)) return "stale";
  if (file.port !== null && (await probe.canLogIn(file.port))) return "ours";
  return "unsure";
}
