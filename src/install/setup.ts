/**
 * `teiresias init`: make the home. The folders, the Postgres cluster (or, for a person's own Postgres, nothing),
 * the house configuration with its generated secrets, and the base mind's login, database and schema. It can be run
 * again: a home that is set up is left alone, a home that stopped half-way is carried on from where it stopped (the
 * configuration is written before anything is made in Postgres, so the password a half-made login has is known),
 * and a folder that holds something else is refused.
 */
import { existsSync, mkdirSync, readdirSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { NAME_MAX, PRONOUNS_MAX, configuredBaseSlug, chooseBaseSlug, databaseNamesFor, plainLine } from "../minds/names";
import { PostgresProvisioner, type MindConnection, type MindProvisioner } from "../minds/pg-admin";
import {
  ConfigError, generateHouseConfig, isExternal, isTimezone, loadHouseConfig, renderHouseConfig, systemTimezone,
  type ExternalPostgres, type MindLogin,
} from "./house-config";
import { writePrivateFile } from "./envfile";
import { takeLock } from "./instance";
import { choosePort, PG_PORTS, SERVER_PORTS } from "./ports";
import { PostgresError, PostgresManager } from "./postgres";
import { readState, StateError, STATE_FORMAT, writeState, type InstallState } from "./state";
import { postgresFile } from "./winpath";
import { withPostgres, type InstallContext, type PgTarget } from "./target";
import * as say from "../voice/cli";

export type HomeStatus = "empty" | "partial" | "initialized" | "foreign";

/** Files init and the running Mind make in the home that do not make it a folder with something else in it. */
const OURS = new Set(["instance.lock", "stop.request"]);

export function inspectHome(layout: { dataDir: string; configFile: string; stateFile: string }): HomeStatus {
  let state: InstallState | null = null;
  try {
    state = readState(layout.stateFile);
  } catch (error) {
    if (error instanceof StateError) return "foreign";
    throw error;
  }
  if (state) return state.initialized ? "initialized" : "partial";
  if (existsSync(layout.configFile)) return "foreign";
  if (!existsSync(layout.dataDir)) return "empty";
  return readdirSync(layout.dataDir).some((name) => !OURS.has(name)) ? "foreign" : "empty";
}

export class HomeNotEmptyError extends Error {}

/**
 * A folder Teiresias will not make its home, and will not move aside to make room for one: the person's own home
 * folder, any folder that holds it, or the top of a drive. (Their data would be inside, or the rename would take
 * their whole profile with it.)
 */
export function isUnsafeHome(
  dir: string,
  userHome: string = os.homedir(),
  pathApi: typeof path.posix = path,
  real: (p: string) => string = pathApi === path ? realPathOf : (p) => p,
): boolean {
  const fold = (p: string): string => (pathApi === path.win32 ? pathApi.resolve(real(p)).toLowerCase() : pathApi.resolve(real(p)));
  const target = fold(dir);
  if (pathApi.parse(target).root === target) return true;
  const relative = pathApi.relative(target, fold(userHome));
  return relative === "" || (!relative.startsWith("..") && !pathApi.isAbsolute(relative));
}

/**
 * The path as the file system itself names it: short (8.3) names spelled out, links and junctions followed. For a
 * folder that is not made yet, its nearest folder that exists is resolved and the rest put back on. (A person's
 * profile is the same folder as C:\\Users\\EXAMPL~1, and a link to it is the same folder too; comparing the words
 * alone would not see that.)
 */
export function realPathOf(p: string): string {
  const wanted = path.resolve(p);
  let head = wanted;
  const rest: string[] = [];
  for (;;) {
    try {
      const real = realpathSync.native(head);
      return rest.length ? path.join(real, ...rest.reverse()) : real;
    } catch {
      const up = path.dirname(head);
      if (up === head) return wanted;
      rest.push(path.basename(head));
      head = up;
    }
  }
}

export function assertSafeHome(dir: string): void {
  if (isUnsafeHome(dir)) throw new HomeNotEmptyError(say.HOME_UNSAFE(dir));
}

/**
 * What `initHome` is about to do, for a command that wants to show the steps with their times. Each event starts a step
 * and so ends the one before it; `schema` carries what the migrations did. (`log` says the same in a sentence for any
 * caller that only wants lines.)
 */
export type InitStep =
  | { id: "resume" }
  | { id: "home" }
  | { id: "settings"; file: string }
  | { id: "cluster" }
  | { id: "mind" }
  | { id: "schema"; applied: number; total: number };

export interface InitOptions {
  mindName?: string;
  /** The first mind's short name, when it is not the one its name makes (--slug). Only used by a home that is not begun yet. */
  baseSlug?: string;
  pronouns?: string;
  timezone?: string;
  external?: ExternalPostgres;
  /** Told as each step begins (see InitStep). Nothing needs it. */
  onStep?: (step: InitStep) => void;
}

export interface InitResult {
  /** The home was already set up and nothing was changed. */
  already: boolean;
  state: InstallState;
}

/**
 * Make a login and an empty database for a mind. Each step is safe to run again: a login that is there has its
 * password set to the one given, a database that is there is kept.
 */
export async function makeMindDatabase(p: MindProvisioner, login: MindLogin): Promise<void> {
  if (await p.roleExists(login.user)) await p.setRolePassword(login.user, login.password);
  else await p.createRole(login.user, login.password);
  if (!(await p.databaseExists(login.database))) await p.createDatabase(login.database, login.user);
}

export function provisionerFor(target: PgTarget): PostgresProvisioner {
  return new PostgresProvisioner({
    host: target.host, port: target.port, user: target.user, password: target.password, binDir: target.binDir ?? undefined,
    // pg_dump is given the password in a private temporary file, not in its environment.
    passfile: (file) => postgresFile(file),
  });
}

export async function initHome(ctx: InstallContext, options: InitOptions = {}): Promise<InitResult> {
  const { layout, log } = ctx;
  // A folder with something else in it is refused before anything is put in it, not even the lock.
  assertSafeHome(layout.dataDir);
  if (inspectHome(layout) === "foreign") throw new HomeNotEmptyError(say.HOME_NOT_EMPTY);
  mkdirSync(layout.dataDir, { recursive: true, mode: 0o700 });
  const lock = takeLock(layout.lockFile, "init");
  try {
    const status = inspectHome(layout);
    if (status === "foreign") throw new HomeNotEmptyError(say.HOME_NOT_EMPTY);
    if (status === "initialized") return { already: true, state: readState(layout.stateFile)! };
    const external = options.external;
    if (!external && !ctx.bundle) throw new PostgresError(say.NO_BUNDLE);
    // A name goes into the settings file and into sentences: one plain line.
    if (options.mindName !== undefined && options.mindName.trim() !== "" && plainLine(options.mindName, NAME_MAX) === null) {
      throw new ConfigError(say.BAD_MIND_NAME(NAME_MAX));
    }
    if (options.pronouns !== undefined && options.pronouns.trim() !== "" && plainLine(options.pronouns, PRONOUNS_MAX) === null) {
      throw new ConfigError(say.BAD_PRONOUNS(PRONOUNS_MAX));
    }

    // The first mind's short name is made once, here, from its name (or --slug), and never again: it is in the mind's address, its
    // database and its settings. A home that was begun keeps what it has: the settings file if it was written (the source of
    // truth), else the install.json that began it unless this run names the mind again (nothing depends on the slug before the settings).
    let state = readState(layout.stateFile);
    const writtenSettings = existsSync(layout.configFile) ? loadHouseConfig(layout) : null;
    let baseSlug: string;
    if (writtenSettings) {
      // A hand-edited value is judged as `start` would judge it, before anything is written or made.
      try {
        baseSlug = configuredBaseSlug(writtenSettings);
      } catch (error) {
        throw new ConfigError(error instanceof Error ? error.message : String(error));
      }
    }
    else if (state && options.mindName === undefined && options.baseSlug === undefined) baseSlug = state.baseSlug;
    else {
      const chosen = chooseBaseSlug(options.mindName, options.baseSlug);
      if (!chosen.ok) throw new ConfigError(chosen.error);
      baseSlug = chosen.value;
    }

    log(status === "partial" ? say.INIT_RESUMING : say.INIT_STARTING);
    const step = options.onStep ?? (() => undefined);
    if (status === "partial") step({ id: "resume" });
    step({ id: "home" });
    mkdirSync(layout.configDir, { recursive: true, mode: 0o700 });
    mkdirSync(layout.pgDir, { recursive: true, mode: 0o700 });

    // The state first: from here on this folder is recognisably ours, and says what is done.
    if (!state) {
      const pgPort = await choosePort({ ...PG_PORTS });
      const serverPort = await choosePort({ ...SERVER_PORTS, avoid: [pgPort] });
      state = {
        format: STATE_FORMAT, createdAt: new Date().toISOString(), initialized: false, pgPort, serverPort, baseSlug,
        pgVersion: ctx.bundle?.version ?? null,
      };
      writeState(layout.stateFile, state);
    } else if (state.baseSlug !== baseSlug) {
      // install.json is a copy of the settings' BASE_MIND_SLUG, kept to match it.
      state = { ...state, baseSlug };
      writeState(layout.stateFile, state);
    }

    // The configuration before anything is made in Postgres, so a login made and then lost has a password on file.
    if (!existsSync(layout.configFile)) {
      const timezone = options.timezone ?? systemTimezone();
      if (!isTimezone(timezone)) throw new ConfigError(say.BAD_TIMEZONE(timezone));
      writePrivateFile(
        layout.configFile,
        renderHouseConfig(generateHouseConfig({
          mindName: options.mindName?.trim() || say.DEFAULT_MIND_NAME,
          pronouns: options.pronouns?.trim() || say.DEFAULT_PRONOUNS,
          timezone,
          baseSlug,
          external,
        })),
      );
      log(say.INIT_CONFIG_WRITTEN);
      step({ id: "settings", file: layout.configFile });
    }
    const entries = loadHouseConfig(layout);
    const { database, role } = databaseNamesFor(baseSlug);

    if (!isExternal(entries)) {
      const manager = new PostgresManager(layout, ctx.bundle!);
      if (!manager.hasCluster()) {
        log(say.INIT_MAKING_CLUSTER);
        step({ id: "cluster" });
        await manager.init();
      }
    }

    await withPostgres(ctx, "init", async (target) => {
      const p = provisionerFor(target);
      const login: MindLogin = {
        slug: baseSlug, host: target.host, port: target.port, database, user: role,
        password: entries[`MIND_${baseSlug}_PASSWORD`],
      };
      log(say.INIT_MAKING_MIND);
      step({ id: "mind" });
      await makeMindDatabase(p, login);
      await p.addVector(database);
      await p.closeDoor(database);
      const connection: MindConnection = { host: target.host, port: target.port, database, user: role, password: login.password };
      const result = await p.migrate(connection, () => undefined);
      await p.seedSettings(connection);
      log(say.INIT_SCHEMA(result.applied, result.total));
      step({ id: "schema", applied: result.applied, total: result.total });
    }, { holdingLock: true, entries });

    state = { ...readState(layout.stateFile)!, initialized: true, baseSlug, pgVersion: ctx.bundle?.version ?? null };
    writeState(layout.stateFile, state);
    return { already: false, state };
  } finally {
    lock.release();
  }
}
