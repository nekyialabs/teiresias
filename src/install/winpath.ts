/**
 * Postgres's programs on Windows read their command line in the machine's ANSI code page, not in Unicode, so a
 * folder whose name has a letter outside that code page (a CJK name on a Western machine, an accented one on a
 * Japanese machine) reaches them as question marks and "file not found". Teiresias's own home can be anywhere a
 * person's profile is, so before a path is handed to initdb, pg_ctl, postgres, pg_dump or pg_restore it is turned
 * into its short (8.3) form, which is always plain ASCII and names the same folder. Folders and files are used by
 * Node under their real names; only what is put on a Postgres program's command line goes through here.
 *
 * Where the volume keeps no short names, a path with such letters cannot be used and is refused in plain words.
 */
import { spawn } from "node:child_process";
import path from "node:path";

import * as say from "../voice/cli";

/** The folder has letters Postgres's programs cannot be told on this Windows, and no short form to use instead. */
export class PathNotPlainError extends Error {}

/** Printable ASCII only: the same in every code page. */
export const isPlainPath = (p: string): boolean => /^[\x20-\x7e]*$/.test(p);

/** The short form of an existing folder, by asking cmd.exe (which reads the name as Unicode); null if it has none. */
export function askForShortPath(dir: string): Promise<string | null> {
  return new Promise((resolve) => {
    let out = "";
    try {
      // cmd.exe by its absolute path (not whatever the PATH finds first), with delayed expansion off so that a "!" in a
      // folder name is just a letter.
      const systemRoot = process.env.SystemRoot || process.env.windir || "C:\\Windows";
      const child = spawn(
        path.win32.join(systemRoot, "System32", "cmd.exe"),
        ["/d", "/v:off", "/s", "/c", '"for %I in ("%TEIRESIAS_LONG_PATH%") do @echo %~sI"'],
        {
          env: { SystemRoot: systemRoot, TEIRESIAS_LONG_PATH: dir },
          stdio: ["ignore", "pipe", "ignore"],
          windowsHide: true,
          windowsVerbatimArguments: true,
        },
      );
      const timer = setTimeout(() => {
        child.kill();
        resolve(null);
      }, 10_000);
      child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString("latin1")));
      child.once("error", () => {
        clearTimeout(timer);
        resolve(null);
      });
      child.once("exit", () => {
        clearTimeout(timer);
        resolve(out.trim() || null);
      });
    } catch {
      resolve(null);
    }
  });
}

/**
 * A folder, as a Postgres program can be told it. On other systems, and for a path that is plain already, the path
 * itself. The folder must exist. Throws a plain PostgresError if there is no usable short form.
 */
export async function postgresFolder(
  dir: string,
  platform: NodeJS.Platform = process.platform,
  ask: (dir: string) => Promise<string | null> = askForShortPath,
): Promise<string> {
  if (platform !== "win32" || isPlainPath(dir)) return dir;
  const short = await ask(dir);
  if (!short || !isPlainPath(short)) throw new PathNotPlainError(say.PG_PATH_NOT_PLAIN(dir));
  return short;
}

/** A file in an existing folder, as a Postgres program can be told it (the file's own name must be plain; ours are). */
export async function postgresFile(file: string, platform: NodeJS.Platform = process.platform): Promise<string> {
  if (platform !== "win32" || isPlainPath(file)) return file;
  return path.win32.join(await postgresFolder(path.win32.dirname(file), platform), path.win32.basename(file));
}
