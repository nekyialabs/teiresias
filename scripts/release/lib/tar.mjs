/**
 * tar, through the system's own program. Archive file names are passed relative to the folder tar is run in, because
 * GNU tar reads "C:\..." as "the file ... on a host called C" (the Git for Windows one does).
 */
import { spawnSync } from "node:child_process";
import path from "node:path";

const slashes = (p) => p.replaceAll("\\", "/");

function tar(args, cwd) {
  const env = { ...process.env, COPYFILE_DISABLE: "1" };
  const result = spawnSync("tar", args, { cwd, env, stdio: ["ignore", "inherit", "inherit"], windowsHide: true });
  if (result.error) throw new Error(`could not run tar: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`tar ${args.slice(0, 2).join(" ")} failed (${result.status})`);
}

/** Unpack `file` (tar, tar.gz, tar.xz) into `dest`; only `members` if given; `strip` leading folders removed. */
export function extractTar(file, dest, { members = [], strip = 0 } = {}) {
  tar(["-xf", path.basename(file), "-C", slashes(dest), ...(strip ? [`--strip-components=${strip}`] : []), ...members], path.dirname(path.resolve(file)));
}

/** Make `<outFile>` (a .tar.gz) holding the folder `name` found in `parent`. */
export function createTarGz(outFile, parent, name) {
  tar(["-czf", path.basename(outFile), "-C", slashes(parent), name], path.dirname(path.resolve(outFile)));
}
