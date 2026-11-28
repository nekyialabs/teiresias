/**
 * `teiresias update` and `teiresias compat`.
 *
 *   update --check   looks now (whether the daily switch is on or off), says what it found in the terminal's style, and ends with a
 *                    code a script can use: 0 up to date, 10 an update is waiting, 1 it could not look.
 *   update           takes the waiting version, by the same path as the Update page (src/updates/apply.ts): it shows what is coming, asks
 *                    `Back up and update to X? [y/N]` on a terminal (with no terminal to ask in it needs --yes, and otherwise changes
 *                    nothing and ends 1), downloads and checks, pauses, backs up (with the house paused, so the backup holds everything the
 *                    minds have written), puts the new version in place, updates each mind's database, starts the house the way it was
 *                    running, asks each mind to answer, and puts the old version back by itself if anything from the pause on fails. Ends
 *                    0 updated, 1 it failed or was refused before anything changed, 3 it did not take and the old version was put back (or
 *                    could not be, which is said louder), 5 the updater went away (or could not be confirmed started) and the house may be
 *                    half-way through: run `update --recover`.
 *   update --log     the log of the last update, with no memories in it.
 *   update --recover finishes putting things right after an update whose updater died part-way. Ends as an update does, or 6 when nothing
 *                    was half-done (it did not update anything), or 5 when the update's journal cannot be read and it will not guess.
 *   compat [version] says what changes between the version that runs and a listed one in what upstream keeps stable, and with a layer file
 *                    which of a fork's own things need a look: 0 nothing, 4 something, 1 the target's surface could not be had.
 *
 * The updater is a program of its own (src/updates/runner.ts); this command starts it and watches the progress file it writes
 * (src/cli/update-run.ts). Ctrl-C here does not stop an update that is going.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { isExternal, loadHouseConfig } from "../install/house-config";
import { mindLabels, registryNames } from "../install/labels";
import type { Environment, Layout } from "../install/paths";
import { inspectHome } from "../install/setup";
import { baseSlugOf } from "../minds/names";
import { LAYER_FILE, NothingToCompare, runCompat } from "../updates/compat";
import { FeedError } from "../updates/feed";
import { readHold, readJournal } from "../updates/files";
import { launchUpdater, LaunchError, newRunId, outputFileOf } from "../updates/runner";
import { realOps, realProbe } from "../updates/real-ops";
import { SENTENCES, refusalsOf } from "../updates/refusals";
import { recoverCommand, releaseVersionOf, settleUpdateFiles } from "../updates/guard";
import { SurfaceError, parseLayer } from "../updates/surface";
import { lastLog } from "../updates/update-log";
import { Updates, platformName, type UpdatesOptions } from "../updates/updates";
import { runnerMain } from "../updates/runner";
import { lookOf, paint, Steps, wrap, WIDTH, type Look } from "./art";
import { InputClosed, type Flags } from "./args";
import type { CliIO } from "./index";
import { follow, exitOf, EXIT_NOTHING_TO_RECOVER, EXIT_STOPPED_PARTWAY, type Said } from "./update-run";
import * as say from "./update-messages";
import { refreshAfterUpdate } from "../install/skill";

export interface UpdateCommandContext {
  layout: Layout;
  appRoot: string | null;
  env: Environment;
  flags: Flags;
  io: CliIO;
  /** Tests only: stands in for the network, the keys, the clock and the kind of install. */
  updates?: Partial<UpdatesOptions>;
  /** Tests only: how the updater is started and watched, and what stands in for the list and the facts step 1 judges. */
  run?: UpdateRunDeps;
}

export interface UpdateRunDeps {
  program?: { node: string; cli: string };
  pollMs?: number;
  stopMs?: number;
  startMs?: number;
  /** Stands in for the verified list and the facts (no database is needed to try the questions and the words). */
  ops?: Pick<ReturnType<typeof realOps>, "verified" | "gatherFacts">;
  /** Stands in for starting the updater. */
  launch?: typeof launchUpdater;
}

function makeUpdates(c: UpdateCommandContext): Updates {
  // A folder that is not a house gets no file written in it: the look is kept in memory for this one command.
  const keep = inspectHome(c.layout) === "initialized";
  const env = c.flags.feed ? { ...c.env, TEIRESIAS_RELEASES: c.flags.feed } : c.env;
  return new Updates({ dir: keep ? c.layout.dataDir : null, appRoot: c.appRoot, settingsFile: c.layout.configFile, env, ...c.updates });
}

/** The names of the minds in this house, as a sentence says them. */
function mindNames(layout: Layout): string[] {
  try {
    if (inspectHome(layout) !== "initialized" || !existsSync(layout.configFile)) return [];
    const entries = loadHouseConfig(layout);
    if (isExternal(entries) && !entries.MIND_NAME) return [];
    const registry = registryNames(layout.dataDir);
    const labels = mindLabels(entries, registry);
    const slugs = [baseSlugOf(entries), ...(entries.TENANT_SLUGS ?? "").split(",").map((s) => s.trim().toUpperCase()).filter(Boolean), ...registry.map((m) => m.slug)].filter(Boolean);
    return [...new Set(slugs)].map((slug) => labels.of(slug));
  } catch {
    return [];
  }
}

export async function updateCommand(c: UpdateCommandContext): Promise<number> {
  if (c.flags.run) return runUpdater(c);
  if (c.flags.log) return showLog(c);
  if (c.flags.recover) return recoverUpdate(c);
  if (!c.flags.check) return takeUpdate(c);
  const { io } = c;
  const updates = makeUpdates(c);
  const view = await updates.look("manual");
  const look = lookOf(c.env, io.tty === true);
  const { lines, code } = say.checkLines(look, view, mindNames(c.layout));
  if (c.flags.json) {
    io.out(JSON.stringify({ ...view, exit: code }, null, 2));
    return code;
  }
  for (const line of lines) io.out(line);
  return code;
}

// ─── The updater, started by this program or by the page ────────────────────────

async function runUpdater(c: UpdateCommandContext): Promise<number> {
  try {
    return await runnerMain(path.resolve(c.flags.run!), { updates: c.updates });
  } catch (error) {
    c.io.err(error instanceof Error ? error.message.split("\n")[0].slice(0, 300) : "The updater stopped.");
    return 1;
  }
}

// ─── --log ──────────────────────────────────────────────────────────────────────

function showLog(c: UpdateCommandContext): number {
  const log = lastLog(c.layout.dataDir);
  if (!log) {
    c.io.err(say.NO_LOG);
    return 1;
  }
  for (const line of log.text.replace(/\r/g, "").replace(/\n$/, "").split("\n")) c.io.out(line);
  return 0;
}

// ─── The update ─────────────────────────────────────────────────────────────────

const hang = (first: string, rest: string, text: string): string[] => wrap(text, WIDTH - Math.max(first.length, rest.length)).map((l, i) => (i === 0 ? first : rest) + l);

function printRefusals(c: UpdateCommandContext, look: Look, refusals: ReadonlyArray<{ text: string }>): void {
  for (const r of refusals) for (const [i, line] of hang(`  ${paint(look, "red", "!!")} `, "     ", r.text).entries()) c.io.err(i === 0 ? line : line);
}

async function takeUpdate(c: UpdateCommandContext): Promise<number> {
  const { io, layout, flags } = c;
  const look = lookOf(c.env, io.tty === true);
  if (inspectHome(layout) !== "initialized") {
    io.err(say.NOT_SET_UP);
    return 1;
  }
  // An updater that is running, that died part-way, or files of an update that cannot be understood, are said before anything is looked at or
  // asked. (A lock that is only a leftover of an update that ended is taken away here, by who the updater was and never by how old the file is.)
  const settled = settleUpdateFiles(layout.dataDir, realProbe(), c.appRoot);
  if (settled.kind === "running") {
    printRefusals(c, look, [{ text: say.ALREADY_RUNNING }]);
    return 1;
  }
  if (settled.kind === "leftovers") {
    printRefusals(c, look, [{ text: SENTENCES.leftovers(settled.names) }]);
    return 1;
  }
  if (settled.kind === "damaged") {
    printRefusals(c, look, [{ text: SENTENCES.damaged(settled.files) }]);
    return 1;
  }
  if (settled.kind === "interrupted") {
    const journal = settled.journal;
    const command = recoverCommand(layout, journal.installDir, journal.from, journal.previousDir, releaseVersionOf, process.platform === "win32");
    printRefusals(c, look, [{ text: SENTENCES.interrupted.replace("`teiresias update --recover`", `\`${command}\``) }]);
    return 1;
  }
  const updates = makeUpdates(c);
  const steps = new Steps({ line: (text) => io.out(text), raw: io.raw ? (text) => io.raw!(text) : undefined, now: Date.now }, look);
  steps.begin("Looking for a newer version");
  const view = await updates.look("manual");
  steps.stop();
  if (view.status === "updating") {
    printRefusals(c, look, [{ text: say.ALREADY_RUNNING }]);
    return 1;
  }
  const last = view.lastLook;
  if (last?.outcome === "couldnt-look" || view.status === "no-host") {
    const checked = say.checkLines(look, view, mindNames(layout));
    for (const line of checked.lines) io.err(line);
    return 1;
  }
  if (!view.release) {
    for (const line of say.checkLines(look, view, mindNames(layout)).lines) io.out(line);
    return 0;
  }
  const to = view.release.version;
  if (view.install === "source") {
    printRefusals(c, look, [{ text: say.SOURCE }]);
    return 1;
  }
  const ops =
    c.run?.ops ??
    realOps({
      layout, installDir: c.appRoot!, env: flags.feed ? { ...c.env, TEIRESIAS_RELEASES: flags.feed } : c.env, platform: process.platform, updates,
      from: updates.version, platformName: platformName(), probe: realProbe(), exec: undefined,
    });
  const verified = await ops.verified(to);
  if ("code" in verified) {
    printRefusals(c, look, [verified]);
    return 1;
  }
  steps.begin("Checking that nothing is in the way");
  const facts = await ops.gatherFacts(verified);
  steps.stop();
  const refusals = refusalsOf(facts, "terminal");
  if (refusals.length > 0) {
    printRefusals(c, look, refusals);
    return 1;
  }
  const names = mindNames(layout);
  for (const line of say.releaseBlock(look, view, names)) io.out(line);
  for (const line of say.firstRow(look, names, to)) io.out(line);
  io.out("");
  if (!flags.yes) {
    if (!io.ask) {
      printRefusals(c, look, [{ text: say.NEEDS_YES }]);
      return 1;
    }
    // A closed input is no: nothing is changed on a question nobody answered.
    const answer = (await io.ask(`  ${paint(look, "bright", say.QUESTION(to))} ${paint(look, "dim", "[y/N]")} `).catch((e: unknown) => {
      if (e instanceof InputClosed) return "";
      throw e;
    })).trim().toLowerCase();
    if (answer !== "y" && answer !== "yes") {
      io.out(`  ${paint(look, "dim", say.DECLINED)}`);
      return 1;
    }
    io.out("");
  }
  const runId = newRunId();
  let launched;
  try {
    launched = await (c.run?.launch ?? launchUpdater)({
      layout, installDir: c.appRoot!, env: flags.feed ? { ...c.env, TEIRESIAS_RELEASES: flags.feed } : c.env, kind: "update", runId, from: updates.version, to,
      from_: "terminal", service: null, stopMs: c.run?.stopMs, startMs: c.run?.startMs, program: c.run?.program,
    });
  } catch (error) {
    io.err(error instanceof LaunchError || error instanceof Error ? error.message : say.COULD_NOT_START);
    return 1;
  }
  const { result, said } = await follow({ home: layout.dataDir, runId, pid: launched.pid, io, look, pollMs: c.run?.pollMs, outputFile: outputFileOf(layout.dataDir, runId) });
  if (!result) return endedWithoutResult(c, look, said);
  if (result.outcome === "updated") tellAboutSkill(c, look);
  return exitOf(result);
}

/**
 * The version is in: the skill folders this house has put the skill in are brought up to the new program's copy, and what that did is said under the
 * summary. It runs after the update has ended and can change nothing about how it ended: a refresh that fails is said, and `teiresias skill update` tries again.
 */
function tellAboutSkill(c: UpdateCommandContext, look: Look): void {
  const lines: string[] = [];
  refreshAfterUpdate(c.layout.dataDir, c.appRoot, (text) => lines.push(text));
  for (const text of lines) for (const line of hang("     ", "     ", text.trim())) c.io.out(paint(look, "dim", line));
}

/** The updater ended and wrote no result: it said why (it was refused, and changed nothing), or it did not, and the house may be half-way through. */
function endedWithoutResult(c: UpdateCommandContext, look: Look, said: Said | null): number {
  if (said?.kind === "refused") {
    printRefusals(c, look, [{ text: said.text }]);
    return 1;
  }
  if (said?.kind === "nothing-to-recover") {
    c.io.out(`  ${paint(look, "dim", "ok")} ${said.text}`);
    return EXIT_NOTHING_TO_RECOVER;
  }
  if (said?.kind === "cannot-recover") {
    for (const line of hang(`  ${paint(look, "red", "!!")} `, "     ", said.text)) c.io.err(line);
    return EXIT_STOPPED_PARTWAY;
  }
  for (const line of say.updaterWentAway(look)) c.io.err(line);
  // Not 1: a script reads 1 as "nothing was changed", and this is not known.
  return EXIT_STOPPED_PARTWAY;
}

// ─── --recover ──────────────────────────────────────────────────────────────────

async function recoverUpdate(c: UpdateCommandContext): Promise<number> {
  const { io, layout } = c;
  const look = lookOf(c.env, io.tty === true);
  const home = layout.dataDir;
  // A lock that is only a leftover (its updater gone, its update ended or never written down) is taken away here, the way a start does it.
  const settled = settleUpdateFiles(home, realProbe(), c.appRoot);
  if (settled.kind === "running") {
    printRefusals(c, look, [{ text: say.ALREADY_RUNNING }]);
    return 1;
  }
  const journal = readJournal(home);
  const hold = readHold(home);
  if (settled.kind !== "damaged" && settled.kind !== "leftovers" && (!journal || (journal.phase === "ended" && !hold))) {
    // Nothing was half-done; a mark that says an update runs (an updater that died before it wrote anything down) is taken away.
    if (inspectHome(layout) === "initialized") makeUpdates(c).clearInProgress();
    io.out(`  ${paint(look, "dim", "ok")} ${say.NOTHING_TO_RECOVER}`);
    // Not 0: nothing was updated, and 0 is what an update that took ends with.
    return EXIT_NOTHING_TO_RECOVER;
  }
  // (A journal that cannot be read, or is missing with folders of an update beside the program, is the updater's to look at: it will not guess,
  // and says what to do by hand.)
  const installDir = journal?.installDir ?? c.appRoot;
  if (!installDir) {
    io.err(say.COULD_NOT_START);
    return 1;
  }
  const appRoot = c.appRoot ?? installDir;
  const runId = newRunId();
  let launched;
  try {
    launched = await (c.run?.launch ?? launchUpdater)({
      // The program that is running this command is the one that is copied to do it (when the command was typed from the old program's folder,
      // that is the old program), and the folders it swaps are the journal's.
      layout, installDir, programDir: appRoot, env: c.env, kind: "recover", runId, from: journal?.from ?? makeUpdates(c).version, to: journal?.to ?? "",
      from_: "terminal", service: null, stopMs: c.run?.stopMs, startMs: c.run?.startMs, program: c.run?.program,
    });
  } catch (error) {
    io.err(error instanceof Error ? error.message : say.COULD_NOT_START);
    return 1;
  }
  if (journal) io.out(`  ${paint(look, "dim", say.RECOVERING(journal.from, journal.to))}`);
  const { result, said } = await follow({
    home, runId: journal?.runId ?? runId, pid: launched.pid, io, look, skipDone: true, pollMs: c.run?.pollMs, outputFile: outputFileOf(home, runId),
  });
  if (!result) return endedWithoutResult(c, look, said);
  return exitOf(result);
}

/** The layer file: the one named, else the one in the home. Null when there is none. */
function layerFile(c: UpdateCommandContext): { text: string } | { problem: string } | null {
  const named = c.flags.layer;
  const file = named ? path.resolve(named) : path.join(c.layout.dataDir, LAYER_FILE);
  if (!named && !existsSync(file)) return null;
  try {
    return { text: readFileSync(file, "utf8") };
  } catch {
    return { problem: `The layer file ${named ?? LAYER_FILE} cannot be read.` };
  }
}

export async function compatCommand(c: UpdateCommandContext, version: string | undefined): Promise<number> {
  const { io } = c;
  const look = lookOf(c.env, io.tty === true);
  const layer = layerFile(c);
  if (layer && "problem" in layer) {
    io.err(layer.problem);
    return say.EXIT_NOT_UNDERSTOOD;
  }
  if (layer) {
    try {
      parseLayer(layer.text);
    } catch (error) {
      io.err(error instanceof SurfaceError ? error.message : "The layer file cannot be read.");
      return say.EXIT_NOT_UNDERSTOOD;
    }
  }
  try {
    const result = await runCompat({ updates: makeUpdates(c), appRoot: c.appRoot, version, layerText: layer?.text, io: c.updates?.io });
    const { lines, code } = say.compatLines(look, result);
    for (const line of lines) io.out(line);
    return code;
  } catch (error) {
    if (error instanceof NothingToCompare) {
      if (error.why === "up-to-date") {
        io.out(`  ${paint(look, "dim", "ok")} ${error.message}`);
        return say.EXIT_UP_TO_DATE;
      }
      io.err(error.message);
      return error.why === "not-a-version" ? say.EXIT_NOT_UNDERSTOOD : say.EXIT_COULDNT_LOOK;
    }
    if (error instanceof FeedError || error instanceof SurfaceError) {
      for (const line of say.compatCouldnt(look, error.message)) io.err(line);
      return say.EXIT_COULDNT_LOOK;
    }
    throw error;
  }
}
