/**
 * Where an installed Teiresias keeps things, per OS, and where its Postgres bundle and app files are found.
 *
 *   Windows  %LOCALAPPDATA%\Teiresias                          (config in its config\ folder)
 *   macOS    ~/Library/Application Support/Teiresias           (config in its config/ folder)
 *   Linux    $XDG_DATA_HOME/teiresias and $XDG_CONFIG_HOME/teiresias, with the usual fallbacks
 *            (~/.local/share and ~/.config; an XDG value that is not an absolute path is ignored)
 *   TEIRESIAS_HOME, when set, is the one override: the data folder is that folder, the config is its config/ folder.
 *
 * The data folder is "the home": the Postgres cluster, the house's files (house.json, minds.json, audit.log,
 * images/), the heartbeat, the instance lock and the default place backups go. The config folder holds the one
 * file with the house's secrets. Paths are built with the path module of the OS being asked about, so the answer
 * for another OS can be checked on this one.
 */
import os from "node:os";
import path from "node:path";

export type Environment = Record<string, string | undefined>;

/** Every place the installed app reads or writes. */
export interface Layout {
  /** The home. */
  dataDir: string;
  configDir: string;
  /** The env-style file with the house's generated secrets (0600). */
  configFile: string;
  /** Postgres: the cluster, its log, and the file holding the superuser's password (0600). */
  pgDir: string;
  pgData: string;
  pgLog: string;
  pgPasswordFile: string;
  /** What the install knows about itself: its format, its ports, whether init finished. */
  stateFile: string;
  /** Held by the running Mind (and by init, backup and restore while they work). */
  lockFile: string;
  /** `teiresias stop` writes this; the running Mind sees it and shuts down cleanly. */
  stopFile: string;
  backupsDir: string;
  /** TEIRESIAS_HOME was used. */
  overridden: boolean;
}

function pathFor(platform: NodeJS.Platform): typeof path.posix {
  return platform === "win32" ? path.win32 : path.posix;
}

/** A value that names an absolute folder, or undefined. */
function absoluteOrUndefined(p: typeof path.posix, value: string | undefined): string | undefined {
  const text = value?.trim();
  return text && p.isAbsolute(text) ? text : undefined;
}

export function layoutAt(p: typeof path.posix, dataDir: string, configDir: string, overridden: boolean): Layout {
  const pgDir = p.join(dataDir, "pg");
  return {
    dataDir,
    configDir,
    configFile: p.join(configDir, "teiresias.env"),
    pgDir,
    pgData: p.join(pgDir, "data"),
    pgLog: p.join(pgDir, "postgres.log"),
    pgPasswordFile: p.join(pgDir, "superuser.pw"),
    stateFile: p.join(dataDir, "install.json"),
    lockFile: p.join(dataDir, "instance.lock"),
    stopFile: p.join(dataDir, "stop.request"),
    backupsDir: p.join(dataDir, "backups"),
    overridden,
  };
}

export function resolveLayout(
  env: Environment = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = os.homedir(),
): Layout {
  const p = pathFor(platform);
  const override = env.TEIRESIAS_HOME?.trim();
  if (override) {
    const dataDir = p.resolve(override);
    return layoutAt(p, dataDir, p.join(dataDir, "config"), true);
  }
  if (platform === "win32") {
    const base = absoluteOrUndefined(p, env.LOCALAPPDATA) ?? p.join(home, "AppData", "Local");
    const dataDir = p.join(base, "Teiresias");
    return layoutAt(p, dataDir, p.join(dataDir, "config"), false);
  }
  if (platform === "darwin") {
    const dataDir = p.join(home, "Library", "Application Support", "Teiresias");
    return layoutAt(p, dataDir, p.join(dataDir, "config"), false);
  }
  const data = absoluteOrUndefined(p, env.XDG_DATA_HOME) ?? p.join(home, ".local", "share");
  const config = absoluteOrUndefined(p, env.XDG_CONFIG_HOME) ?? p.join(home, ".config");
  return layoutAt(p, p.join(data, "teiresias"), p.join(config, "teiresias"), false);
}

/** The postgres program and friends inside a bundle's bin folder. */
export function pgProgram(binDir: string, name: string, platform: NodeJS.Platform = process.platform): string {
  return pathFor(platform).join(binDir, platform === "win32" ? `${name}.exe` : name);
}

export interface PgBundleLocation {
  binDir: string;
  /** TEIRESIAS_PG_BIN named it, or it was found next to the app. */
  source: "TEIRESIAS_PG_BIN" | "app";
}

/**
 * The folder with postgres, initdb and pg_ctl: TEIRESIAS_PG_BIN when set (it is used as given, so a wrong value is
 * said, not silently replaced), else postgres/bin next to the app. Null when neither names a folder that exists.
 */
export function findBundle(
  env: Environment,
  appRoot: string | null,
  exists: (file: string) => boolean,
  platform: NodeJS.Platform = process.platform,
): PgBundleLocation | null {
  const p = pathFor(platform);
  const named = env.TEIRESIAS_PG_BIN?.trim();
  if (named) return { binDir: p.resolve(named), source: "TEIRESIAS_PG_BIN" };
  if (appRoot) {
    const binDir = p.join(appRoot, "postgres", "bin");
    if (exists(pgProgram(binDir, "postgres", platform))) return { binDir, source: "app" };
  }
  return null;
}
