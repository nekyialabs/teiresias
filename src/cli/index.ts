/**
 * The `teiresias` command: init, start, stop, status, doctor, backup, restore. Each is a thin reading of the
 * arguments around the work in src/install; everything it says comes from src/voice/cli.ts. Output goes to the `io`
 * it is given and the result is an exit code (0 done, 1 something went wrong, 2 not understood, 3 status: not
 * running), so a test can run a whole command with fakes. No secret is ever written to `io`.
 */
import { existsSync, rmSync } from "node:fs";
import path, { dirname } from "node:path";

import { APP_VERSION } from "../shared/constants";
import { DEFAULT_DATA_DIR } from "../local/config";
import { AlreadyRunningError, LockUnsupportedError, clearStaleLock, liveHolder, readLock, requestStop, stopRequested, clearStopRequest } from "../install/instance";
import { runBackup, BackupError, keepCount, pruneBackups } from "../install/backup";
import { ConfigError, isExternal, isTimezone, loadHouseConfig, type ExternalPostgres } from "../install/house-config";
import { resolvePronouns } from "./pronouns";
import { NAME_MAX, PRONOUNS_MAX, chooseBaseSlug, plainLine } from "../minds/names";
import { runDoctor, worst } from "../install/doctor";
import { resolveLayout, type Environment } from "../install/paths";
import { loadBundle } from "../install/home-minds";
import { embedderCommand, type EmbedderDeps } from "./embedder";
import { NoFreePortError } from "../install/ports";
import { PathNotPlainError } from "../install/winpath";
import { PostgresError, PostgresManager } from "../install/postgres";
import { runRestore } from "../install/restore";
import { runMind } from "../install/runtime";
import { HomeNotEmptyError, initHome, inspectHome, type InitStep } from "../install/setup";
import { readState, StateError } from "../install/state";
import { NotSetUpError, canLogIn, type InstallContext } from "../install/target";
import * as say from "../voice/cli";
import { InputClosed, UsageError, COMMANDS, parseArgs, type Flags } from "./args";
import { findAppRoot, migrationsDirOf } from "./app-root";
import { hostsCommand, serviceCommand, type ServiceContext } from "./service";
import { changeHosts, normalizeHost } from "../install/hosts";
import { HouseStore, HouseStoreError } from "../house/store";
import { SetupCodeStore } from "../house/setup-code";
import * as codeSay from "./messages";
import { Steps, lookOf, okLines } from "./art";
import { compatCommand, updateCommand, type UpdateRunDeps } from "./update";
import { skillCommand } from "./skill";
import { guardStart } from "../updates/guard";
import { releaseVersionOf } from "../updates/guard";
import { realProbe } from "../updates/real-ops";
import type { UpdatesOptions } from "../updates/updates";

export interface CliIO {
  out(line: string): void;
  err(line: string): void;
  /** Raw text, no newline added: for the one working line that is rewritten. Present only when stdout is a terminal. */
  raw?(text: string): void;
  /** stdout is a terminal. Colour and motion are decided from this and the environment (art.ts `lookOf`). */
  tty?: boolean;
  /** Ask a question and read one line of the answer. Present only when there is a terminal to ask in (stdin and stdout are both one). */
  ask?(question: string): Promise<string>;
}

export interface CliDeps {
  env: Environment;
  io: CliIO;
  /** The script being run (dist/cli.mjs, or src/cli/bin.ts in a checkout): where the app's own files are found from. */
  scriptPath: string;
  /** How long `stop` waits to be heard before it says the lock looks stale (a test shortens it). */
  stopAnswerMs?: number;
  /** Tests only: stands in for the network, the keys, the clock and the kind of install of `update --check` and `compat`. */
  updates?: Partial<UpdatesOptions>;
  /** Tests only: how the updater of `teiresias update` is started and watched. */
  updateRun?: UpdateRunDeps;
  /** Tests only: stands in for the restore itself, so what is asked before it can be tested without a database. */
  restore?: typeof runRestore;
  /** Tests only: stands in for the home's minds and for the embedder `teiresias embedder` asks, so it can run against a test database. */
  embedder?: EmbedderDeps;
  /** Tests only: the person's home folder, where `teiresias skill install` finds Claude Code's skills folder (never the real one). */
  skill?: { userHome?: string };
  /** Tests only: replaces the real systemctl, launchctl and schtasks, the platform and the facts about the user. */
  service?: { exec?: ServiceContext["exec"]; platform?: NodeJS.Platform; facts?: ServiceContext["facts"]; superviseOptions?: ServiceContext["superviseOptions"]; timing?: ServiceContext["timing"] };
}

/** The commands that do not touch a database, so need neither the schema files nor a Postgres bundle. */
const NEEDS_NO_DATABASE: readonly string[] = ["stop", "status", "service", "hosts", "setup-code", "update", "compat", "skill"];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function externalFrom(env: Environment): ExternalPostgres {
  const user = env.TEIRESIAS_PG_USER?.trim();
  const password = env.TEIRESIAS_PG_PASSWORD;
  if (!user || !password) throw new ConfigError(say.EXTERNAL_NEEDS_LOGIN);
  const port = Number(env.TEIRESIAS_PG_PORT || 5432);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ConfigError(say.EXTERNAL_NEEDS_LOGIN);
  return { host: env.TEIRESIAS_PG_HOST?.trim() || "127.0.0.1", port, user, password };
}

/** What a known failure says; an unknown one says its first line and nothing more. */
function describe(error: unknown): string {
  if (error instanceof AlreadyRunningError) return say.ALREADY_RUNNING(error.holder.pid, error.holder.by);
  if (
    error instanceof HomeNotEmptyError || error instanceof NotSetUpError || error instanceof PostgresError ||
    error instanceof ConfigError || error instanceof BackupError || error instanceof StateError || error instanceof NoFreePortError || error instanceof PathNotPlainError || error instanceof LockUnsupportedError
  ) {
    return error.message;
  }
  if (error instanceof HouseStoreError) return say.HOUSE_FILE_UNREADABLE;
  const text = error instanceof Error ? error.message : String(error);
  return say.GENERIC_FAILURE(text.split("\n")[0].slice(0, 300));
}

export async function main(argv: readonly string[], deps: CliDeps): Promise<number> {
  const { io } = deps;
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (error) {
    if (error instanceof UsageError) {
      io.err(error.message);
      return 2;
    }
    throw error;
  }
  const { command, positional, flags } = parsed;
  if (flags.version) {
    io.out(`teiresias ${APP_VERSION}`);
    return 0;
  }
  if (flags.help || command === null || command === "help") {
    io.out(say.USAGE);
    return flags.help || command === "help" ? 0 : 2;
  }
  if (!(COMMANDS as readonly string[]).includes(command)) {
    io.err(say.UNKNOWN_COMMAND(command));
    return 2;
  }
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  if (nodeMajor < 22) {
    io.err(say.NODE_TOO_OLD(process.versions.node));
    return 1;
  }
  if (command === "restore" && positional.length === 0) {
    io.err(say.RESTORE_NEEDS_FOLDER);
    return 2;
  }

  const env: Environment = flags.home ? { ...deps.env, TEIRESIAS_HOME: flags.home } : deps.env;
  const layout = resolveLayout(env);
  const appRoot = findAppRoot(dirname(deps.scriptPath));
  // The bundled code cannot find its migrations by where it sits, so it is told.
  if (appRoot && !process.env.TEIRESIAS_MIGRATIONS_DIR) process.env.TEIRESIAS_MIGRATIONS_DIR = migrationsDirOf(appRoot);
  // Every command that touches a database needs the schema files; if they are not there, say so in plain words
  // rather than letting a missing-file error with a path in it be the message.
  const migrationsDir = process.env.TEIRESIAS_MIGRATIONS_DIR;
  if (!NEEDS_NO_DATABASE.includes(command) && (!migrationsDir || !existsSync(migrationsDir))) {
    io.err(say.MIGRATIONS_NOT_FOUND);
    return 1;
  }

  try {
    const { bundle, problem } = await loadBundle(env, appRoot);
    const ctx: InstallContext = { layout, bundle, appRoot, log: (line) => io.out(line) };
    if (problem && command !== "doctor" && !NEEDS_NO_DATABASE.includes(command)) {
      io.err(problem);
      return 1;
    }
    switch (command) {
      case "init":
        return await init(ctx, flags, env, io);
      case "start":
        return await start(ctx, io);
      case "stop":
        return await stop(ctx, io, deps.stopAnswerMs);
      case "status":
        return await status(ctx, io, env);
      case "doctor":
        return await doctor(ctx, problem, io, env);
      case "backup":
        return await backup(ctx, flags, io);
      case "setup-code":
        return await setupCode(ctx, flags, io, env);
      case "service":
        return await serviceCommand(positional[0], { layout, appRoot, scriptPath: deps.scriptPath, env, flags, io, ...deps.service });
      case "update":
        return await updateCommand({ layout, appRoot, env, flags, io, updates: deps.updates, run: deps.updateRun });
      case "compat":
        return await compatCommand({ layout, appRoot, env, flags, io, updates: deps.updates }, positional[0]);
      case "embedder":
        return await embedderCommand(positional[0], ctx, flags, io, deps.embedder);
      case "skill":
        return await skillCommand(positional[0], { layout, appRoot, flags, io, userHome: deps.skill?.userHome });
      case "hosts":
        return await hostsCommand(positional[0], positional.slice(1), { layout, appRoot, scriptPath: deps.scriptPath, env, flags, io });
      default:
        return await restore(ctx, positional[0], flags, io, deps.restore);
    }
  } catch (error) {
    io.err(describe(error));
    return 1;
  }
}

/** The checks initHome makes on --name, --slug, --timezone and --pronouns, made first (same words), for a run that writes the settings. */
function checkInitFlags(flags: Flags): void {
  const name = flags.name;
  if (name !== undefined && name.trim() !== "" && plainLine(name, NAME_MAX) === null) throw new ConfigError(say.BAD_MIND_NAME(NAME_MAX));
  if (flags.pronouns !== undefined && flags.pronouns.trim() !== "" && plainLine(flags.pronouns, PRONOUNS_MAX) === null) throw new ConfigError(say.BAD_PRONOUNS(PRONOUNS_MAX));
  // A begun home with neither flag keeps the short name it has; only a name or a --slug is judged here.
  if (name !== undefined || flags.slug !== undefined) {
    const chosen = chooseBaseSlug(name, flags.slug);
    if (!chosen.ok) throw new ConfigError(chosen.error);
  }
  if (flags.timezone !== undefined && !isTimezone(flags.timezone)) throw new ConfigError(say.BAD_TIMEZONE(flags.timezone));
}

async function init(ctx: InstallContext, flags: Flags, env: Environment, io: CliIO): Promise<number> {
  // The names are checked before anything is made, so a typo does not leave a half-set-up home.
  const hosts = flags.allowedHost.map(normalizeHost);
  const look = lookOf(env, io.tty === true);
  const steps = new Steps({ line: (text) => io.out(text), raw: io.raw ? (text) => io.raw!(text) : undefined, now: Date.now }, look);
  // The step that is working, and what it says when it is done. Each new step ends the one before it.
  let pending: string | null = null;
  let pendingDetail: string | undefined;
  const finish = (): void => {
    if (pending !== null) steps.done(pending, pendingDetail);
    pending = null;
    pendingDetail = undefined;
  };
  const onStep = (step: InitStep): void => {
    switch (step.id) {
      case "resume":
        steps.note(`  ${codeSay.INIT_STEPS.resume}`);
        return;
      case "home":
        steps.begin(codeSay.INIT_STEPS.home.doing);
        pending = codeSay.INIT_STEPS.home.done;
        pendingDetail = ctx.layout.dataDir;
        return;
      case "settings":
        finish();
        for (const line of okLines(look, codeSay.INIT_STEPS.settings, null, step.file)) steps.note(line);
        return;
      case "cluster":
        finish();
        steps.begin(codeSay.INIT_STEPS.cluster.doing);
        pending = codeSay.INIT_STEPS.cluster.done;
        return;
      case "mind":
        finish();
        steps.begin(codeSay.INIT_STEPS.mind.doing);
        return;
      case "schema":
        pending = codeSay.INIT_STEPS.mind.done(step.applied, step.total);
        return;
    }
  };
  // initHome also says its steps in sentences (for any other caller); here the steps above say them, so only an interruption is let through.
  const quiet: InstallContext = { ...ctx, log: (line) => { if (line === say.INTERRUPTED) { steps.stop(); io.out(line); } } };
  // The first mind's pronouns: --pronouns, else asked for on a terminal, else the default, said in the output. Only for a home whose
  // settings this run writes; a home that is set up or has its settings keeps what it has.
  const mindWord = flags.name?.trim() || say.DEFAULT_MIND_NAME;
  const writesSettings = inspectHome(ctx.layout) !== "initialized" && !existsSync(ctx.layout.configFile);
  // What init would refuse is refused before anything is asked, so a bad flag does not throw an answer away.
  if (writesSettings) checkInitFlags(flags);
  const { value: pronouns, defaulted } = await resolvePronouns({
    flag: flags.pronouns, writesSettings,
    ask: io.ask ? (question) => io.ask!(question) : undefined, out: (line) => io.out(line), name: mindWord,
  });
  let result;
  try {
    result = await initHome(quiet, {
      mindName: flags.name,
      baseSlug: flags.slug,
      pronouns,
      timezone: flags.timezone,
      external: flags.externalPostgres ? externalFrom(env) : undefined,
      onStep,
    });
    finish();
  } catch (error) {
    steps.stop();
    throw error;
  }
  // --pronouns names the first mind of a new home; on one that has its settings already it can only say so.
  if (flags.pronouns?.trim() && !writesSettings) io.out(say.PRONOUNS_FLAG_NOT_APPLIED(flags.name?.trim() || undefined));
  if (hosts.length > 0) {
    const change = changeHosts(ctx.layout, "add", hosts);
    // A fresh home shows its names on the card; one that was set up already says so here.
    if (result.already) io.out(say.INIT_HOSTS(change.hosts));
  }
  // The code that goes with the house password. A home that was already set up keeps whatever it has: `init` never
  // makes a second code behind the person's back (`setup-code --new` does that, on purpose).
  const house = new HouseStore(ctx.layout.dataDir);
  const codes = new SetupCodeStore(ctx.layout.dataDir);
  const where = whereTheDashboardIs(ctx.layout, result.state.serverPort);
  let passwordSet: boolean;
  try {
    passwordSet = house.passwordSet();
  } catch (error) {
    // The home is set up; a damaged password file is said, and no code is made for a house whose state is not known.
    if (!(error instanceof HouseStoreError)) throw error;
    io.err(say.HOUSE_FILE_UNREADABLE);
    return 0;
  }
  if (result.already) {
    const facts: codeSay.CodeFacts = passwordSet
      ? { passwordSet: true, state: "none", code: null, usedAt: null }
      : { passwordSet: false, state: codes.state(), code: codes.state() === "ready" ? codes.reveal()?.code ?? null : null, usedAt: null };
    for (const line of codeSay.initAlready(look, ctx.layout.dataDir, facts, where)) io.out(line);
    return 0;
  }
  const code = passwordSet ? null : codes.issue().code;
  // Nobody chose the pronouns: said on lines of their own, before the card, with how to choose them.
  if (defaulted) {
    io.out("");
    for (const line of say.PRONOUNS_DEFAULTED(mindWord)) io.out(`  ${line}`);
  }
  for (const line of codeSay.initReady(look, { code, passwordSet, where })) io.out(line);
  return 0;
}


/** The dashboard's address on this computer, and any other names it answers to (read from the settings file if there is one). */
function whereTheDashboardIs(layout: InstallContext["layout"], serverPort: number): codeSay.SetupAddress {
  let hosts: string[] = [];
  try {
    hosts = (loadHouseConfig(layout).LOCAL_MIND_ALLOWED_HOSTS ?? "").split(",").map((h) => h.trim()).filter(Boolean);
  } catch {
    /* no settings file yet: only the local address */
  }
  return { local: `http://127.0.0.1:${serverPort}/`, hosts };
}

/**
 * The folder the server looks for the house's files in, as `setup-code` should: the same one the server uses.
 *   - `--home` or TEIRESIAS_HOME: an installed home (made by `init`), nothing else;
 *   - else LOCAL_MIND_DATA_DIR, which is what a server started with `local:start` is given and what it reads (src/local/config.ts);
 *   - else the installed home at its usual place, if there is one;
 *   - else the folder the server falls back to when it is given none, if that exists.
 * Null when none of them is a house: the command then says what to do.
 */
function houseFolder(ctx: InstallContext, env: Environment, explicitHome: boolean): { dir: string; where: codeSay.SetupAddress } | { problem: string } {
  const { layout } = ctx;
  const installed = (): { dir: string; where: codeSay.SetupAddress } | null => {
    const state = inspectHome(layout) === "initialized" ? readState(layout.stateFile) : null;
    return state ? { dir: layout.dataDir, where: whereTheDashboardIs(layout, state.serverPort) } : null;
  };
  if (explicitHome) return installed() ?? { problem: codeSay.CODE_NOT_SET_UP };
  const named = env.LOCAL_MIND_DATA_DIR?.trim();
  if (named) {
    const dir = path.resolve(named);
    return existsSync(dir) ? { dir, where: { local: null, folder: dir } } : { problem: codeSay.CODE_NO_FOLDER(dir) };
  }
  const found = installed();
  if (found) return found;
  const fallback = path.resolve(DEFAULT_DATA_DIR);
  if (existsSync(fallback)) return { dir: fallback, where: { local: null, folder: fallback } };
  return { problem: codeSay.CODE_NOT_SET_UP };
}

async function setupCode(ctx: InstallContext, flags: Flags, io: CliIO, env: Environment): Promise<number> {
  const look = lookOf(env, io.tty === true);
  const folder = houseFolder(ctx, env, Boolean(flags.home || env.TEIRESIAS_HOME));
  if ("problem" in folder) {
    io.err(folder.problem);
    return 1;
  }
  const { dir, where } = folder;
  const house = new HouseStore(dir);
  const codes = new SetupCodeStore(dir);
  // A code file left half written by a write that died holds a secret: it goes.
  codes.sweepTemps();
  if (house.passwordSet()) {
    if (flags.new) {
      io.err(codeSay.CODE_REFUSED_PASSWORD_SET);
      return 1;
    }
    const state = codes.state();
    io.out(state === "used" ? codeSay.CODE_USED(codes.usedAt()) : state === "damaged" ? codeSay.CODE_FILE_UNREADABLE_BUT_SET : codeSay.CODE_NEVER_HAD_ONE);
    return 0;
  }
  if (flags.new) {
    for (const line of codeSay.codeMade(look, codes.issue().code, where)) io.out(line);
    return 0;
  }
  switch (codes.state()) {
    case "ready":
      for (const line of codeSay.codeShown(look, codes.reveal()!.code, where)) io.out(line);
      return 0;
    case "damaged":
      io.err(codeSay.CODE_DAMAGED);
      return 1;
    default:
      io.err(codeSay.CODE_NONE);
      return 1;
  }
}

async function start(ctx: InstallContext, io: CliIO): Promise<number> {
  // An update that is running, or that stopped part-way, means the program or a database may be half changed: not started into that.
  const verdict = guardStart(ctx.layout, realProbe(), releaseVersionOf, process.platform === "win32", ctx.appRoot);
  if (!verdict.ok) {
    io.err(verdict.message);
    return 1;
  }
  const code = await runMind(ctx, { onReady: ({ url }) => io.out(say.START_READY(url)) });
  io.out(say.STOPPED);
  return code;
}

async function stop(ctx: InstallContext, io: CliIO, answerWithin = 10_000): Promise<number> {
  const { layout } = ctx;
  const holder = liveHolder(layout.lockFile);
  if (!holder) {
    // Nobody is running. A crash may have left a lock, and a database, behind: put both away.
    clearStaleLock(layout.lockFile);
    const state = readState(layout.stateFile);
    if (state?.initialized && ctx.bundle && existsSync(layout.pgData)) {
      const manager = new PostgresManager(layout, ctx.bundle);
      if ((await manager.reclaim()) === "stopped") {
        io.out(say.STOP_CLEANED);
        return 0;
      }
    }
    io.out(say.STOP_NOT_RUNNING);
    return 0;
  }
  if (holder.by !== "start") {
    io.err(say.STOP_BUSY(holder.by, holder.pid));
    return 1;
  }
  io.out(say.STOP_ASKED(holder.pid));
  requestStop(layout.stopFile);
  // The running Mind takes the request file away as soon as it has heard it. If it is still there after a few
  // seconds nothing is listening, and the lock is probably a leftover whose process number now belongs to another
  // program: say so, rather than wait for something that is not going to answer.
  const seconds = 90;
  for (let waited = 0; waited < seconds * 1000; waited += 250) {
    if (!liveHolder(layout.lockFile)) {
      io.out(say.STOPPED);
      return 0;
    }
    if (waited >= answerWithin && stopRequested(layout.stopFile)) {
      clearStopRequest(layout.stopFile);
      io.err(say.STOP_NO_ANSWER(holder.pid, layout.lockFile, readLock(layout.lockFile)?.updatedAt ?? holder.updatedAt));
      return 1;
    }
    await sleep(250);
  }
  io.err(say.STOP_TOO_SLOW(seconds));
  return 1;
}

async function status(ctx: InstallContext, io: CliIO, env: Environment): Promise<number> {
  const { layout } = ctx;
  const look = lookOf(env, io.tty === true);
  if (inspectHome(layout) === "empty") {
    io.out(say.STATUS_NOT_SET_UP);
    return 1;
  }
  const state = readState(layout.stateFile);
  const holder = liveHolder(layout.lockFile);
  const where = state?.initialized ? whereTheDashboardIs(layout, state.serverPort) : { local: null };
  // The setup code is a fact of the home's files, so it is said whether or not Teiresias is running.
  let setup: codeSay.CodeFacts | null = null;
  let houseFileProblem: string | null = null;
  if (state?.initialized) {
    try {
      const house = new HouseStore(layout.dataDir);
      const codes = new SetupCodeStore(layout.dataDir);
      const codeState = codes.state();
      setup = {
        passwordSet: house.passwordSet(),
        state: codeState,
        code: codeState === "ready" ? codes.reveal()?.code ?? null : null,
        usedAt: codeState === "used" ? codes.usedAt() : null,
      };
    } catch (error) {
      // Status never fails over the password file: it says it cannot be read, and goes on with the rest.
      if (!(error instanceof HouseStoreError)) throw error;
      houseFileProblem = say.HOUSE_FILE_UNREADABLE;
    }
  }
  const facts: codeSay.StatusFacts = { home: layout.dataDir, running: null, database: null, tick: null, noAnswer: false, setup, houseFileProblem, where };
  if (!state || !holder || holder.by !== "start") {
    for (const line of codeSay.statusLines(look, facts)) io.out(line);
    return 3;
  }
  const url = `http://127.0.0.1:${state.serverPort}/`;
  facts.running = { pid: holder.pid, url };
  const entries = loadHouseConfig(layout);
  if (isExternal(entries)) facts.database = "own";
  else if (ctx.bundle) {
    const manager = new PostgresManager(layout, ctx.bundle);
    facts.database = { port: state.pgPort, up: await canLogIn(manager.adminConnection(state.pgPort)) };
  }
  try {
    const answer = await fetch(`${url}health`, { signal: AbortSignal.timeout(3000) });
    const body = (await answer.json()) as { scheduler?: { state: string; lastOkAt: string | null } };
    if (body.scheduler) facts.tick = body.scheduler;
  } catch {
    facts.noAnswer = true;
  }
  for (const line of codeSay.statusLines(look, facts)) io.out(line);
  return 0;
}

async function doctor(ctx: InstallContext, problem: string | null, io: CliIO, env: Environment): Promise<number> {
  const checks = await runDoctor(ctx);
  if (problem) {
    const at = checks.findIndex((c) => c.id === "postgres");
    if (at >= 0) checks[at] = { id: "postgres", status: "fail", line: `${problem} ${say.FIX_BUNDLE}` };
  }
  const result = worst(checks);
  const summary = result === "ok" ? say.DOCTOR_SUMMARY_OK : result === "warn" ? say.DOCTOR_SUMMARY_WARN : say.DOCTOR_SUMMARY_FAIL;
  for (const line of codeSay.doctorLines(lookOf(env, io.tty === true), checks, summary)) io.out(line);
  return result === "fail" ? 1 : 0;
}

async function backup(ctx: InstallContext, flags: Flags, io: CliIO): Promise<number> {
  // A --keep that is not a number is refused before anything is backed up.
  const keep = keepCount(flags.keep);
  const result = await runBackup(ctx, { to: flags.to });
  io.out(say.BACKUP_DONE(result.dir, result.manifest.minds.length, result.manifest.files.length));
  if (keep !== null) {
    // Only after this backup is made and read back: the newest one counted is always the one just made.
    const pruned = pruneBackups(path.dirname(result.dir), keep);
    io.out(say.BACKUP_PRUNED(pruned.removed, keep));
    for (const name of pruned.left) io.err(say.BACKUP_PRUNE_LEFT(name));
  }
  return 0;
}

async function restore(ctx: InstallContext, folder: string, flags: Flags, io: CliIO, run: typeof runRestore = runRestore): Promise<number> {
  // A restore runs the backup's dumps as the database superuser, and its checksums are inside the backup itself.
  // So it says what it trusts, and asks, before anything is touched.
  io.out(say.RESTORE_TRUST(folder));
  if (!flags.yes) {
    if (!io.ask) {
      io.err(say.RESTORE_NEEDS_YES);
      return 1;
    }
    // A closed input is no.
    const answer = (await io.ask(`${say.RESTORE_QUESTION} [y/N] `).catch((e: unknown) => {
      if (e instanceof InputClosed) return "";
      throw e;
    })).trim().toLowerCase();
    if (answer !== "y" && answer !== "yes") {
      io.out(say.RESTORE_DECLINED);
      return 1;
    }
  }
  const result = await run(ctx, folder, { force: flags.force, ...(flags.baseSlug !== undefined ? { baseSlug: flags.baseSlug } : {}) });
  io.out(say.RESTORE_DONE(result.minds.length, result.movedTo));
  return 0;
}
