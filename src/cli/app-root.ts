/**
 * Where the app's own files are: the folder that holds migrations/postgres, and beside it dashboard/dist and the
 * Postgres bundle (postgres/bin). Run from a checkout that is the repository root; run from the release archive it
 * is the folder the archive unpacked to, with dist/cli.mjs inside it. Found by walking up from the running script,
 * so neither layout is hard-coded and a moved folder still works.
 */
import { existsSync } from "node:fs";
import path from "node:path";

const MIGRATIONS = path.join("migrations", "postgres");

/** The nearest folder at or above `from` that holds migrations/postgres, within `levels` steps; null if none. */
export function findAppRoot(from: string, exists: (file: string) => boolean = existsSync, levels = 5): string | null {
  let dir = path.resolve(from);
  for (let i = 0; i <= levels; i++) {
    if (exists(path.join(dir, MIGRATIONS))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
  return null;
}

export const migrationsDirOf = (appRoot: string): string => path.join(appRoot, MIGRATIONS);
export const dashboardDirOf = (appRoot: string): string => path.join(appRoot, "dashboard", "dist");

/**
 * Whether the app is an installed release (its archive's release.json is in the root) or a checkout of the source.
 * A checkout can look for updates but is updated with git, not by this program.
 */
export function isReleaseInstall(appRoot: string | null, exists: (file: string) => boolean = existsSync): boolean {
  return appRoot !== null && exists(path.join(appRoot, "release.json"));
}
