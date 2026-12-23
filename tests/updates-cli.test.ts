// `teiresias update --check` and `teiresias compat`, as a person (or a script) meets them: what they print, that it fits
// the terminal (ASCII, 80 columns, no colour off a terminal), and the exit codes. The list is a folder signed with a
// throwaway key; the app's own surface is a small file beside a fake script path. Nothing is fetched or changed.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { afterEach, beforeEach } from "node:test";

import { main, type CliDeps, type CliIO } from "../src/cli";
import type { Facts } from "../src/updates/refusals";
import { SENTENCES } from "../src/updates/refusals";
import { writeProgress, writeJournal, writeHold, fileIn, LOCK_FILE, type Progress, type ProgressResult, type ProgressStep, type Journal } from "../src/updates/files";
import { resolveLayout } from "../src/install/paths";
import { newRunId, outputFileOf } from "../src/updates/runner";
import { makeRelease as makeRel } from "./helpers/updates-fixtures";
import { writeState } from "../src/install/state";
import { APP_VERSION } from "../src/shared/constants";
import { UPDATES_FILE } from "../src/updates/state";
import { surfaceText, type Surface } from "../src/updates/surface";
import { makeFeed, makeKey, makeRelease, sha256Of, writeFeedFolder, type TestKey } from "./helpers/updates-fixtures";

const [MAJOR, MINOR] = APP_VERSION.split(".").map(Number);
const NEXT = `${MAJOR}.${MINOR + 1}.0`;

let root: string;
let home: string;
let app: string;
let feed: string;
let key: TestKey;

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "updates-cli-"));
  home = path.join(root, "home");
  app = path.join(root, "app");
  feed = path.join(root, "feed");
  key = makeKey();
  mkdirSync(path.join(app, "migrations", "postgres"), { recursive: true });
  mkdirSync(path.join(app, "dist"), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const tool = (props: Record<string, any>, required: string[] = []): Surface["tools"][string] => ({ schema: { type: "object", properties: props, required } });

function surface(version: string, over: Partial<Surface> = {}): Surface {
  return {
    format: 1,
    version,
    tools: { mind_write: tool({ text: { type: "string" } }, ["text"]), mind_search: tool({ query: { type: "string" } }, ["query"]) },
    routes: { "GET /api/search": { auth: "mind" }, "POST /api/observations": { auth: "mind" } },
    settings: { env: ["MIND_NAME"], switches: { links: { default: "off" } } },
    migrations: [{ id: "0001_baseline", sha256: "a", touches: { observations: ["create-table"] } }],
    ...over,
  };
}

/** The app has its own surface; the list names the target's, which sits in the feed folder. */
function setup(target: Surface | null, options: { release?: boolean } = {}): { running: Surface } {
  const running = surface(APP_VERSION);
  writeFileSync(path.join(app, "surface.json"), surfaceText(running));
  if (options.release !== false) writeFileSync(path.join(app, "release.json"), JSON.stringify({ name: "x", version: APP_VERSION }));
  if (target) {
    const text = surfaceText(target);
    mkdirSync(feed, { recursive: true });
    writeFileSync(path.join(feed, `surface-${NEXT}.json`), text);
    writeFeedFolder(feed, makeFeed(makeRelease(NEXT, { surface: { url: `surface-${NEXT}.json`, sha256: sha256Of(text), bytes: Buffer.byteLength(text) } }), APP_VERSION), key);
  }
  return { running };
}

async function run(argv: string[], env: Record<string, string | undefined> = {}, extra: Record<string, unknown> = {}, deps: Partial<CliDeps> = {}, io: Partial<CliIO> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(argv, {
    env: { TEIRESIAS_HOME: home, TEIRESIAS_RELEASES: feed, ...env } as Record<string, string>,
    scriptPath: path.join(app, "dist", "cli.mjs"),
    io: { out: (line) => out.push(line), err: (line) => err.push(line), ...io },
    updates: { keys: [key.trusted], platform: "linux-x64", defaultFeed: "", ...extra },
    ...deps,
  });
  return { code, out: out.join("\n"), err: err.join("\n"), outLines: out, errLines: err };
}

function fitsTheTerminal(lines: string[]): void {
  for (const line of lines) {
    assert.ok(line.length <= 80, `${line.length} columns: ${line}`);
    assert.ok(/^[\x20-\x7e]*$/.test(line), `not plain ASCII: ${JSON.stringify(line)}`);
  }
}

// ─── update ─────────────────────────────────────────────────────────────────────

// ─── update: the questions and the words (the updater itself is tried in updates-apply and updates-e2e) ──

const goodFacts = (over: Partial<Facts> = {}): Facts => ({
  from: APP_VERSION, to: NEXT, install: "release", updater: "none", held: false, house: "none", majorChanges: false, postgres: { cluster: 18, target: null },
  room: { needBytes: 1, freeBytes: 10 ** 12 }, writableBeside: true, extraMigrations: [], health: { ok: true, problem: null }, systemService: false, ...over,
});

function fakeOps(facts: Facts) {
  return {
    async verified() {
      const release = makeRel(NEXT);
      return { release, archive: release.archives["linux-x64"], location: { kind: "folder" as const, dir: feed, label: "the folder" } };
    },
    async gatherFacts() {
      return facts;
    },
  };
}

const step = (id: string, state: ProgressStep["state"], line: string, ms: number | null, short: string | null = null, extra: Partial<ProgressStep> = {}): ProgressStep => ({
  id, kind: "forward", doing: line, done: line, failed: `${line} failed`, detail: null, line, short, state, ms, ...extra,
});

/** A launch that writes the progress file the updater would have, and the result it would have ended with. */
function fakeLaunch(steps: ProgressStep[], result: Partial<ProgressResult> & { outcome: ProgressResult["outcome"] }, error: Progress["error"] = null) {
  const calls: unknown[] = [];
  const launch = async (o: { runId: string; layout: { dataDir: string }; from: string; to: string }) => {
    calls.push(o);
    const progress: Progress = {
      format: 1, runId: o.runId, from: o.from, to: o.to, startedAt: "2026-11-02T10:00:00.000Z", mode: "background", minds: ["Wren", "Orrin"], steps, error,
      heartbeatAt: "2026-11-02T10:00:20.000Z",
      result: { at: "2026-11-02T10:00:20.000Z", totalMs: 13_900, pausedMs: 9_800, summary: "", error, backup: "before-1.1.0", oldRemoved: true, writesDropped: false, ...result },
    };
    writeProgress(o.layout.dataDir, progress);
    return { pid: undefined, plan: {} as never };
  };
  return { launch: launch as never, calls };
}

const worked = [
  step("download", "done", "Downloaded 1.1.0", 3400, "matches SHA256SUMS"),
  step("pause", "done", "Paused the minds and the nightly work", 100),
  step("backup", "done", "Backed up Wren and Orrin", 2100, "58 MB, checked"),
  step("place", "done", "Put 1.1.0 in place", 4800, "1.0.0 kept beside it"),
  step("database:CORIN", "done", "Updated Wren's database", 600, "1 change"),
  step("database:ORRIN", "done", "Updated Orrin's database", 500, "1 change"),
  step("restart", "done", "Restarted; Wren and Orrin answered", 2300),
  step("wake", "done", "Woke the minds and the nightly work", 100),
];

test("update in a folder that is not a house says so and changes nothing", async () => {
  setup(surface(NEXT));
  const r = await run(["update", "--yes"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /not set up yet/);
});

test("update on a source checkout: told it is updated with git, exit 1, nothing asked", async () => {
  initialised();
  setup(surface(NEXT), { release: false });
  const r = await run(["update", "--yes"]);
  assert.equal(r.code, 1);
  assert.match(r.err.replace(/\s+/g, " "), /This runs from source, so it is updated with git/);
});

test("update when something is in the way: the sentence of each reason, exit 1, and nothing is asked or started", async () => {
  initialised();
  setup(surface(NEXT));
  const launched = fakeLaunch(worked, { outcome: "updated" });
  const ask: string[] = [];
  const r = await run(["update"], {}, {}, { updateRun: { ops: fakeOps(goodFacts({ house: "terminal", health: { ok: false, problem: "Orrin: it cannot be logged in to" } })), launch: launched.launch } }, { ask: async (q) => { ask.push(q); return "y"; } });
  assert.equal(r.code, 1);
  assert.match(r.err.replace(/\s+/g, " "), /The house is running in a terminal\. Stop it first \(Ctrl-C there\), then run `teiresias update`\. Nothing was changed\./);
  assert.match(r.err.replace(/\s+/g, " "), /Orrin: it cannot be logged in to/);
  assert.deepEqual(ask, []);
  assert.equal(launched.calls.length, 0);
  fitsTheTerminal(r.errLines);
});

test("update with no terminal to ask in needs --yes, and without it changes nothing and ends 1", async () => {
  initialised();
  setup(surface(NEXT));
  const launched = fakeLaunch(worked, { outcome: "updated" });
  const r = await run(["update"], {}, {}, { updateRun: { ops: fakeOps(goodFacts()), launch: launched.launch } });
  assert.equal(r.code, 1);
  assert.match(r.err, /There is no terminal to ask in, so this needs --yes/);
  assert.match(r.err, /Nothing was changed\./);
  assert.equal(launched.calls.length, 0);
  // what is coming was shown before it said so
  assert.match(r.out.replace(/\s+/g, " "), /First the download, checked; then, with the house paused, a backup of every mind \(before-/);
});

test("update on a terminal asks 'Back up and update to X? [y/N]', and no is no", async () => {
  initialised();
  setup(surface(NEXT));
  const launched = fakeLaunch(worked, { outcome: "updated" });
  const asked: string[] = [];
  for (const answer of ["", "n", "no", "maybe"]) {
    const r = await run(["update"], {}, {}, { updateRun: { ops: fakeOps(goodFacts()), launch: launched.launch } }, { ask: async (q) => { asked.push(q); return answer; } });
    assert.equal(r.code, 1, answer);
    assert.match(r.out, /No update was started\. Nothing was changed\./);
  }
  assert.equal(launched.calls.length, 0);
  assert.ok(asked.every((q) => q === `  Back up and update to ${NEXT}? [y/N] `), asked[0]);
});

test("update that took: the old program kept beside the install is named, with the one an earlier update kept said as it went", async () => {
  initialised();
  setup(surface(NEXT));
  for (const [oldRemoved, extra] of [[null, null], ["later", /earlier update kept is removed as soon as this window is done/], [false, /earlier update kept could not be removed/]] as const) {
    const launched = fakeLaunch(worked, { outcome: "updated", kept: `app.previous-${APP_VERSION}`, oldRemoved });
    const r = await run(["update", "--yes"], {}, {}, { updateRun: { ops: fakeOps(goodFacts()), launch: launched.launch, pollMs: 5 } });
    assert.equal(r.code, 0, r.err + r.out);
    fitsTheTerminal(r.outLines);
    const flatOut = r.outLines.join(" ").replace(/\s+/g, " ");
    const v = APP_VERSION.replace(/\./g, "\\.");
    assert.match(flatOut, new RegExp(`${v} stays beside the install as app\\.previous-${v} until the next update, so going back by hand is possible\\.`));
    if (extra) assert.match(flatOut, extra);
    else assert.ok(!/earlier update kept/.test(flatOut));
  }
});

test("update, answered yes (or --yes): the steps as ok lines with their times at column 76, the amber star, and exit 0", async () => {
  initialised();
  setup(surface(NEXT));
  for (const argv of [["update", "--yes"], ["update"]]) {
    const launched = fakeLaunch(worked, { outcome: "updated" });
    const r = await run(argv, {}, {}, { updateRun: { ops: fakeOps(goodFacts()), launch: launched.launch, pollMs: 5 } }, argv.includes("--yes") ? {} : { ask: async () => "y" });
    assert.equal(r.code, 0, r.err + r.out);
    assert.equal(launched.calls.length, 1);
    fitsTheTerminal(r.outLines);
    const lines = r.outLines;
    assert.ok(lines.includes("  ok Backed up Wren and Orrin (58 MB, checked)" + " ".repeat(76 - "  ok Backed up Wren and Orrin (58 MB, checked)".length - 4) + "2.1s"), lines.join("\n"));
    assert.ok(lines.some((l) => /^  ok Downloaded 1\.1\.0 \(matches SHA256SUMS\) +3\.4s$/.test(l)));
    assert.ok(lines.some((l) => /^  ok Put 1\.1\.0 in place \(1\.0\.0 kept beside it\) +4\.8s$/.test(l)));
    assert.ok(lines.some((l) => /^  ok Updated Orrin's database \(1 change\) +0\.5s$/.test(l)));
    assert.ok(lines.some((l) => /^  ok Woke the minds and the nightly work +0\.1s$/.test(l)));
    for (const l of lines.filter((x) => /^  ok /.test(x))) assert.equal(l.length, 76, l);
    assert.ok(lines.includes(`  *  ${NEXT} is in.  13.9s; the minds were paused for 9.8s.`));
    assert.ok(lines.includes(`     The backup stays as before-1.1.0, if you ever want ${APP_VERSION} back.`));
    assert.ok(!lines.some((l) => /stays beside the install/.test(l)), "no program kept, none said");
  }
});

test("update that did not take: the !! line with the database's words, the put-back steps, the star, and exit 3", async () => {
  initialised();
  setup(surface(NEXT));
  const error = { step: "database:ORRIN", text: "0005_search_index.sql failed and was rolled back: ERROR: could not create index \"observations_embedding_idx\"" };
  const steps = [
    ...worked.slice(0, 4),
    step("database:CORIN", "done", "Updated Wren's database", 600, "1 change"),
    step("database:ORRIN", "failed", "Updated Orrin's database", 200, null, { failed: "Orrin's database refused its change" }),
    step("restart", "pending", "Restarted", null),
    step("put-back", "done", "Put 1.0.0 back", 1200, null, { kind: "back" }),
    step("restore", "done", "Restored both from before-1.1.0", 3000, "checked", { kind: "back" }),
    step("restart-back", "done", "Restarted on 1.0.0; Wren and Orrin answered", 2200, null, { kind: "back" }),
  ];
  const launched = fakeLaunch(steps, { outcome: "put-back", error, summary: "It didn't take." }, error);
  const r = await run(["update", "--yes"], {}, {}, { updateRun: { ops: fakeOps(goodFacts()), launch: launched.launch, pollMs: 5 } });
  assert.equal(r.code, 3);
  fitsTheTerminal(r.outLines);
  const text = r.outLines.join("\n");
  assert.match(text, /^  !! Orrin's database refused its change +0\.2s$/m);
  assert.match(text.replace(/\n {5}/g, " "), /0005_search_index\.sql failed and was rolled back: ERROR: could not create index "observations_embedding_idx"/);
  assert.match(text, /^  ok Put 1\.0\.0 back +1\.2s$/m);
  assert.match(text, /^  ok Restored both from before-1\.1\.0 \(checked\) +3\.0s$/m);
  assert.match(text, /^  ok Restarted on 1\.0\.0; Wren and Orrin answered +2\.2s$/m);
  assert.ok(r.outLines.includes(`  *  It didn't take, so the house is back on ${APP_VERSION}.`));
  assert.ok(r.outLines.includes(`     Nothing was lost. ${NEXT} still waits; trying again backs up first.`));
  assert.ok(r.outLines.includes("     The details, with no memories in them: teiresias update --log"));
  assert.ok(!text.includes("Restarted  "), "the step that never began is not shown");
});

test("update that could not be put back: louder, with the words that say what to do by hand, and still exit 3", async () => {
  initialised();
  setup(surface(NEXT));
  const summary = "It didn't take, and putting 1.0.0 back did not work either (pg_restore: error). Nothing was deleted: the backup is at /home/x/backups/before-1.1.0. Run `teiresias update --recover` to try again, or restore the backup by hand: `teiresias restore \"/home/x/backups/before-1.1.0\" --force`.";
  const launched = fakeLaunch([...worked.slice(0, 4), step("restore", "failed", "Restored", 400, null, { kind: "back", failed: "Wren and Orrin could not be restored from before-1.1.0" })], { outcome: "put-back-failed", summary });
  const r = await run(["update", "--yes"], {}, {}, { updateRun: { ops: fakeOps(goodFacts()), launch: launched.launch, pollMs: 5 } });
  assert.equal(r.code, 3);
  const text = r.outLines.join("\n").replace(/\s+/g, " ");
  assert.match(text, /!! It didn't take, and putting 1\.0\.0 back did not work either/);
  assert.match(text, /Nothing was deleted: the backup is at/);
  assert.match(text, /teiresias update --recover/);
  assert.match(text, /teiresias restore/);
});

test("update that was refused by the updater itself, or stopped before anything changed: exit 1", async () => {
  initialised();
  setup(surface(NEXT));
  const launched = fakeLaunch([step("backup", "failed", "Backed up", 100, null, { failed: "The backup of Wren and Orrin could not be made" })], { outcome: "failed", summary: "It stopped before it changed anything." });
  const r = await run(["update", "--yes"], {}, {}, { updateRun: { ops: fakeOps(goodFacts()), launch: launched.launch, pollMs: 5 } });
  assert.equal(r.code, 1);
  assert.match(r.outLines.join("\n"), /^  !! The backup of Wren and Orrin could not be made/m);
  assert.match(r.outLines.join("\n"), /It stopped before it changed anything\./);
});

test("an updater that goes away without saying how it ended is said, with what to run", async () => {
  initialised();
  setup(surface(NEXT));
  const launch = (async (o: { runId: string; layout: { dataDir: string }; from: string; to: string }) => {
    writeProgress(o.layout.dataDir, { format: 1, runId: o.runId, from: o.from, to: o.to, startedAt: "2026-11-02T10:00:00.000Z", mode: "background", minds: ["Wren"], steps: worked.slice(0, 2), error: null, heartbeatAt: "x", result: null });
    return { pid: 2_147_000_000, plan: {} as never };
  }) as never;
  const r = await run(["update", "--yes"], {}, {}, { updateRun: { ops: fakeOps(goodFacts()), launch, pollMs: 5 } });
  // Not 1: a script reads 1 as "nothing was changed", and that is not known here.
  assert.equal(r.code, 5);
  assert.match(r.err.replace(/\s+/g, " "), /The updater stopped without saying how it ended\. The house may be half-way through an update\./);
  assert.match(r.err.replace(/\s+/g, " "), /Run `teiresias update --recover`/);
});

test("update --log prints the last log, and says when there is none", async () => {
  initialised();
  setup(null);
  const none = await run(["update", "--log"]);
  assert.equal(none.code, 1);
  assert.match(none.err, /There is no log yet/);
  const { mkdirSync: mk, writeFileSync: wf } = await import("node:fs");
  mk(path.join(home, "updates"), { recursive: true });
  wf(path.join(home, "updates", "20261102T100000Z-1.0.0-to-1.1.0.log"), "2026-11-02T10:00:00.000Z backup     done in 2100 ms: Backed up Wren and Orrin\n");
  wf(path.join(home, "updates", "20261101T100000Z-3.0.0-to-1.0.0.log"), "an older one\n");
  const r = await run(["update", "--log"]);
  assert.equal(r.code, 0);
  assert.equal(r.out, "2026-11-02T10:00:00.000Z backup     done in 2100 ms: Backed up Wren and Orrin");
});

test("update --recover with nothing half-done says so and ends 6 (it updated nothing, and 0 is what an update that took ends with)", async () => {
  initialised();
  setup(null);
  const r = await run(["update", "--recover"]);
  assert.equal(r.code, 6);
  assert.match(r.out, /No update was left half-done/);
});

test("an update that stopped part-way blocks the next, and names the command that finishes it", async () => {
  initialised();
  setup(surface(NEXT));
  const layout = resolveLayout({ TEIRESIAS_HOME: home });
  const { writeFileSync: wf, mkdirSync: mk } = await import("node:fs");
  mk(path.join(home, "updates"), { recursive: true });
  wf(fileIn(home, LOCK_FILE), JSON.stringify({ runId: "r1", pid: 2_147_000_000, startedAtMs: Date.now(), image: "node", heartbeatAt: new Date().toISOString(), allowStart: false }));
  const journal: Journal = {
    format: 1, runId: "r1", from: APP_VERSION, to: NEXT, layout, installDir: app, previousDir: `${app}.previous-${APP_VERSION}`, stagingDir: `${app}.update-r1`, programDir: null,
    backupDir: null, backupName: null, mode: "background", swap: "none", dbTouched: [], phase: "paused", pausedAtMs: 1, startedAtMs: 1, service: null, pgBin: null,
    notes: [], failedDir: null, newRan: false, replaced: [], backupDone: false, keptCopies: [],
  };
  writeJournal(home, journal);
  const r = await run(["update", "--yes"], {}, {}, { updateRun: { ops: fakeOps(goodFacts()) } });
  assert.equal(r.code, 1);
  assert.match(r.err.replace(/\s+/g, " "), /An earlier update stopped part-way and its updater is gone/);
  assert.match(r.err.replace(/\s+/g, " "), /run `[^`]*update --recover`/);
  void writeHold; void SENTENCES; void newRunId;
});

/** A launch that starts nothing, but leaves in the updater's output file what an updater that ended without a result would have said. */
const launchSaying = (line: string) =>
  (async (o: { runId: string; layout: { dataDir: string } }) => {
    mkdirSync(path.join(o.layout.dataDir, "updates"), { recursive: true });
    writeFileSync(outputFileOf(o.layout.dataDir, o.runId), `${line}\n`);
    return { pid: 2_147_000_000, plan: {} as never };
  }) as never;

test("an update the updater refused after the command had checked (it writes no progress) is said as that and ends 1: nothing was changed", async () => {
  initialised();
  setup(surface(NEXT));
  const launch = launchSaying("refused: The house isn't healthy right now (Orrin: it cannot be logged in to), and a mind that doesn't answer before an update can't be checked after it. Nothing was changed.");
  const r = await run(["update", "--yes"], {}, {}, { updateRun: { ops: fakeOps(goodFacts()), launch, pollMs: 5 } });
  assert.equal(r.code, 1);
  assert.match(r.err.replace(/\s+/g, " "), /isn't healthy right now.*Nothing was changed/);
  assert.doesNotMatch(r.err, /stopped without saying/);
});

test("update --recover that the updater found nothing to recover ends 6 and says what it said; one it will not guess about ends 5", async () => {
  initialised();
  setup(surface(NEXT));
  const layout = resolveLayout({ TEIRESIAS_HOME: home });
  mkdirSync(path.join(home, "updates"), { recursive: true });
  const journal: Journal = {
    format: 1, runId: "r1", from: APP_VERSION, to: NEXT, layout, installDir: app, previousDir: `${app}.previous-${APP_VERSION}`, stagingDir: `${app}.update-r1`, programDir: null,
    backupDir: null, backupName: null, mode: "background", swap: "none", dbTouched: [], phase: "finished", pausedAtMs: 1, startedAtMs: 1, service: null, pgBin: null,
    notes: [], failedDir: null, newRan: false, replaced: [], backupDone: false, keptCopies: [],
  };
  writeJournal(home, journal);
  const nothing = await run(["update", "--recover"], {}, {}, { updateRun: { launch: launchSaying("nothing-to-recover: The last update finished and everything about it is tidy; there is nothing left to finish."), pollMs: 5 } });
  assert.equal(nothing.code, 6);
  assert.match(nothing.out, /everything about it is tidy/);
  const wontGuess = await run(["update", "--recover"], {}, {}, { updateRun: { launch: launchSaying("cannot-recover: The update's journal (journal.json) is empty, and app.previous-1.0.0 is beside the program."), pollMs: 5 } });
  assert.equal(wontGuess.code, 5);
  assert.match(wontGuess.err.replace(/\s+/g, " "), /journal\.json\) is empty/);
});

test("update files that are empty or damaged refuse an update, never taken for 'no update', and say to run --recover", async () => {
  initialised();
  setup(surface(NEXT));
  mkdirSync(path.join(home, "updates"), { recursive: true });
  writeFileSync(fileIn(home, "journal.json"), "");
  const r = await run(["update", "--yes"], {}, {}, { updateRun: { ops: fakeOps(goodFacts()) } });
  assert.equal(r.code, 1);
  assert.match(r.err.replace(/\s+/g, " "), /journal\.json is empty or damaged.*update --recover/);
  assert.equal(readFileSync(fileIn(home, "journal.json"), "utf8"), "", "the file is left for the person to look at");
});

test("no journal and the old program kept aside beside the install: update refuses, and update --recover goes to the updater (exit 5) instead of saying nothing was under way", async () => {
  initialised();
  setup(surface(NEXT));
  mkdirSync(`${app}.previous-${APP_VERSION}`, { recursive: true });
  const refused = await run(["update", "--yes"], {}, {}, { updateRun: { ops: fakeOps(goodFacts()) } });
  assert.equal(refused.code, 1);
  assert.match(refused.err.replace(/\s+/g, " "), /no update journal.*update --recover/);
  const launch = launchSaying("cannot-recover: The update's journal (journal.json) is missing, and app.previous is beside the program, so there is no telling how far the update got, and nothing was changed.");
  const recovered = await run(["update", "--recover"], {}, {}, { updateRun: { launch, pollMs: 5 } });
  assert.equal(recovered.code, 5);
  assert.doesNotMatch(recovered.out, /No update was left half-done/);
  assert.match(recovered.err.replace(/\s+/g, " "), /is missing.*nothing was changed/);
});

test("a dead updater's lock whose update ended (or left no journal) is a leftover: the update goes on, and the lock is taken away", async () => {
  initialised();
  setup(surface(NEXT));
  mkdirSync(path.join(home, "updates"), { recursive: true });
  writeFileSync(fileIn(home, LOCK_FILE), JSON.stringify({ runId: "r0", pid: 2_147_000_000, startedAtMs: 1, image: "node", heartbeatAt: new Date().toISOString(), allowStart: false }));
  const launch = fakeLaunch(worked, { outcome: "updated", summary: "1.1.0 is in." });
  const r = await run(["update", "--yes"], {}, {}, { updateRun: { ops: fakeOps(goodFacts()), launch: launch.launch, pollMs: 5 } });
  assert.equal(r.code, 0, r.err);
  assert.doesNotMatch(r.err, /already running/);
  assert.equal(launch.calls.length, 1);
});

test("update --check: up to date ends with 0 and says so in one ok line", async () => {
  writeFeedFolder(feed, makeFeed(APP_VERSION), key);
  setup(null);
  const r = await run(["update", "--check"]);
  assert.equal(r.code, 0);
  assert.deepEqual(r.outLines, [`  ok ${APP_VERSION} is the newest there is`]);
});

test("update --check: a waiting update ends with 10, and says what it brings, plainly, within the terminal", async () => {
  setup(surface(NEXT));
  const r = await run(["update", "--check"]);
  assert.equal(r.code, 10);
  fitsTheTerminal(r.outLines);
  assert.ok(!r.out.includes("\x1b"), "no escape sequence off a terminal");
  assert.match(r.outLines[0], new RegExp(`^  Teiresias ${APP_VERSION.replace(/\./g, "\\.")}  ->  ${NEXT.replace(/\./g, "\\.")}     released 1 Nov, a minor update$`));
  assert.match(r.out, /\n  What's new\n    - Search answers faster on minds with many memories\n    - Fix: a thread resolved twice keeps its first resolution\n\n/);
  assert.doesNotMatch(r.out, /All the notes/, "a folder feed names its notes by a path beside the list, which is not an address: the line is left out");
  assert.match(r.out, /\n  Databases   1 change each \(a new index for search\)/);
  assert.match(r.out, /\n  For forks   Nothing a house layer relies on has changed\./);
  assert.match(r.out, new RegExp(`\\n  \\*  ${NEXT.replace(/\./g, "\\.")} is waiting\\. Nothing was changed\\.\\n`));
  assert.match(r.out, /Take it with: teiresias update/);
  assert.equal(r.err, "");
});

test("update --check: the minds of an initialised house are named", async () => {
  mkdirSync(home, { recursive: true });
  writeState(path.join(home, "install.json"), { format: 1, createdAt: "2026-11-01T00:00:00Z", initialized: true, pgPort: 5440, serverPort: 8797, baseSlug: "CORIN", pgVersion: null });
  mkdirSync(path.join(home, "config"), { recursive: true });
  writeFileSync(path.join(home, "config", "teiresias.env"), "BASE_MIND_SLUG=CORIN\nMIND_NAME=Wren\nTENANT_SLUGS=ORRIN\nORRIN_MIND_NAME=Orrin\n");
  setup(surface(NEXT));
  const r = await run(["update", "--check"]);
  assert.match(r.out, /Your minds  Wren and Orrin pause for about a minute/);
  assert.ok(readFileSync(path.join(home, UPDATES_FILE), "utf8").includes('"outcome": "waiting"'), "and what it found is kept, for the dashboard");
});

test("update --check: a source checkout is told it is updated with git", async () => {
  setup(surface(NEXT), { release: false });
  const r = await run(["update", "--check"]);
  assert.equal(r.code, 10);
  assert.match(r.out, /This runs from source, so it is updated with git, not by this program\./);
  assert.doesNotMatch(r.out, /Updating from the terminal/);
});

test("update --check: a list that can't be believed is exit 1 and says why, never 'up to date'", async () => {
  setup(surface(NEXT));
  writeFeedFolder(feed, makeFeed(APP_VERSION), makeKey("stranger"));
  const r = await run(["update", "--check"]);
  assert.equal(r.code, 1);
  fitsTheTerminal(r.outLines);
  assert.match(r.out, /^  !! Couldn't look for updates\./);
  assert.match(r.out, /not signed by a key this version trusts/);
  assert.match(r.out, /Nothing is wrong with the house, and nothing was changed\./);
  assert.doesNotMatch(r.out, /newest there is/);
});

test("update --check: no release host is exit 1 with its own sentence, and a folder or address can be named", async () => {
  setup(null);
  const r = await run(["update", "--check"], { TEIRESIAS_RELEASES: "" });
  assert.equal(r.code, 1);
  assert.match(r.out, /Updates are not switched on for this build: no release host is set in it, so there is nowhere to look\./);
  assert.match(r.out.replace(/\s+/g, " "), /Upgrade by hand with the installer of a newer version, which backs the house up first\./);
  assert.match(r.out, /TEIRESIAS_RELEASES/);
  writeFeedFolder(feed, makeFeed(APP_VERSION), key);
  const named = await run(["update", "--check", "--feed", feed], { TEIRESIAS_RELEASES: "" });
  assert.equal(named.code, 0, "--feed names it for this one command");
});

test("update --check --json: the state, for a script, with the code", async () => {
  setup(surface(NEXT));
  const r = await run(["update", "--check", "--json"]);
  assert.equal(r.code, 10);
  const json = JSON.parse(r.out) as { status: string; exit: number; release: { version: string }; version: string };
  assert.deepEqual([json.status, json.exit, json.release.version, json.version], ["waiting", 10, NEXT, APP_VERSION]);
  assert.ok(!r.out.includes("sha256"));
});

test("update --check after a put-back: the version still waits (exit 10), it is said that it didn't take, and it is not 'the newest there is'", async () => {
  initialised();
  setup(surface(NEXT));
  assert.equal((await run(["update", "--check"])).code, 10);
  const state = JSON.parse(readFileSync(path.join(home, UPDATES_FILE), "utf8")) as Record<string, unknown>;
  writeFileSync(path.join(home, UPDATES_FILE), JSON.stringify({ ...state, putBack: { version: NEXT, at: "2026-11-02T10:01:00.000Z", note: "0005_x.sql failed and was rolled back", failed: false, backup: "before-x" } }));
  const r = await run(["update", "--check"]);
  assert.equal(r.code, 10, r.out);
  fitsTheTerminal(r.outLines);
  assert.match(r.out.replace(/\s+/g, " "), new RegExp(`${NEXT.replace(/\./g, "\\.")} didn't take on 2 Nov and was put back; it still waits\\.`));
  assert.match(r.out, /0005_x\.sql failed and was rolled back/);
  assert.match(r.out, /teiresias update --log/);
  assert.doesNotMatch(r.out, /newest there is/);
  const json = JSON.parse((await run(["update", "--check", "--json"])).out) as { status: string; exit: number };
  assert.deepEqual([json.status, json.exit], ["put-back", 10]);
  // one that could not be put back is said louder
  writeFileSync(path.join(home, UPDATES_FILE), JSON.stringify({ ...state, putBack: { version: NEXT, at: "2026-11-02T10:01:00.000Z", note: "do this by hand", failed: true, backup: "before-x" } }));
  const louder = await run(["update", "--check"]);
  assert.equal(louder.code, 10);
  assert.match(louder.out.replace(/\s+/g, " "), /putting .* back did not work either/);
  assert.match(louder.out, /update --recover/);
});

test("update --check: every state of the house has its own case, and none falls through to 'the newest there is' unless that is true", async () => {
  const { checkLines } = await import("../src/cli/update-messages");
  const { lookOf } = await import("../src/cli/art");
  const look = lookOf({}, false);
  const release = { version: NEXT, date: "2026-11-01", kind: "minor" as const, notes: ["a"], notesUrl: "n", forForks: { summary: "x", items: [] }, migrations: { count: 1, summary: "y" } };
  const base = {
    version: APP_VERSION, install: "release" as const, platform: "linux-x64", looking: false, switch: { on: true, since: null }, feed: { set: true, label: "x", byHand: false },
    lastLook: { at: "2026-11-02T10:00:00.000Z", outcome: "up-to-date" as const, reason: null }, nextLookAt: null, release: null, current: null, canUpdate: false, skipped: [],
    inProgress: null, putBack: null, stateProblem: null, keptAs: null,
  };
  const put = { version: NEXT, at: "2026-11-02T10:01:00.000Z", note: "n", failed: false, backup: null };
  const cases: Record<string, { view: Record<string, unknown>; code: number; says: RegExp }> = {
    "updating": { view: { inProgress: { version: NEXT, startedAt: "x", runId: "r" } }, code: 1, says: /An update is running/ },
    "put-back": { view: { putBack: put, release }, code: 10, says: /didn't take/ },
    "waiting": { view: { release }, code: 10, says: /is waiting/ },
    "skipped": { view: { release, skipped: [{ version: NEXT, at: "2026-11-02T09:00:00.000Z" }] }, code: 0, says: /you skipped it/ },
    "couldnt-look": { view: { lastLook: { at: "x", outcome: "couldnt-look", reason: { code: "feed", text: "no list" } } }, code: 1, says: /Couldn't look/ },
    "no-host": { view: { feed: { set: false, label: null, byHand: false } }, code: 1, says: /not switched on for this build: no release host/ },
    "looking-off": { view: { switch: { on: false, since: "x" } }, code: 0, says: /once a day is off/ },
    "never-looked": { view: { lastLook: null }, code: 1, says: /Nothing has been looked at/ },
    "ahead": { view: { lastLook: { at: "x", outcome: "ahead", reason: null } }, code: 0, says: /newer than anything listed/ },
    "up-to-date": { view: {}, code: 0, says: /is the newest there is/ },
  };
  const { statusOf } = await import("../src/updates/view");
  void statusOf;
  for (const [status, c] of Object.entries(cases)) {
    const out = checkLines(look, { ...base, ...c.view, status } as never, []);
    assert.equal(out.code, c.code, status);
    assert.match(out.lines.join("\n"), c.says, status);
    if (!["up-to-date", "looking-off"].includes(status)) assert.doesNotMatch(out.lines.join("\n"), /is the newest there is/, `${status} is not told as up to date`);
  }
  // and the list above is every status there is
  const all = ["updating", "put-back", "waiting", "skipped", "couldnt-look", "no-host", "looking-off", "never-looked", "ahead", "up-to-date"];
  assert.deepEqual(Object.keys(cases).sort(), all.sort());
});

test("update --check: a skipped version is not 'waiting' to a script (exit 0), and is said", async () => {
  mkdirSync(home, { recursive: true });
  writeState(path.join(home, "install.json"), { format: 1, createdAt: "2026-11-01T00:00:00Z", initialized: true, pgPort: 5440, serverPort: 8797, baseSlug: "CORIN", pgVersion: null });
  setup(surface(NEXT));
  assert.equal((await run(["update", "--check"])).code, 10);
  const state = JSON.parse(readFileSync(path.join(home, UPDATES_FILE), "utf8")) as Record<string, unknown>;
  writeFileSync(path.join(home, UPDATES_FILE), JSON.stringify({ ...state, skipped: [{ version: NEXT, at: "2026-11-02T09:00:00.000Z" }] }));
  const r = await run(["update", "--check"]);
  assert.equal(r.code, 0);
  assert.match(r.out, new RegExp(`${NEXT.replace(/\./g, "\\.")} is out, and you skipped it on 2 Nov\\. Nothing is waiting\\.`));
});

test("update --check: with the switch off it still looks, because it was asked to", async () => {
  mkdirSync(home, { recursive: true });
  writeState(path.join(home, "install.json"), { format: 1, createdAt: "2026-11-01T00:00:00Z", initialized: true, pgPort: 5440, serverPort: 8797, baseSlug: "CORIN", pgVersion: null });
  writeFileSync(path.join(home, UPDATES_FILE), JSON.stringify({ format: 1, looking: { on: false, changedAt: "2026-11-02T08:00:00.000Z" } }));
  setup(surface(NEXT));
  assert.equal((await run(["update", "--check"])).code, 10);
});

const initialised = (): void => {
  mkdirSync(home, { recursive: true });
  writeState(path.join(home, "install.json"), { format: 1, createdAt: "2026-11-01T00:00:00Z", initialized: true, pgPort: 5440, serverPort: 8797, baseSlug: "CORIN", pgVersion: null });
};

test("update --check: a look that failed says so and ends 1, even when an earlier look found something waiting", async () => {
  initialised();
  setup(surface(NEXT));
  assert.equal((await run(["update", "--check"])).code, 10);
  writeFeedFolder(feed, makeFeed(NEXT), null);
  const r = await run(["update", "--check"]);
  assert.equal(r.code, 1, "not 10: the look did not work");
  fitsTheTerminal(r.outLines);
  assert.match(r.out, /!! Couldn't look for updates\./);
  assert.match(r.out, /not signed by a key this version trusts/);
  assert.match(r.out, new RegExp(`Last known: ${NEXT.replace(/\./g, "\.")} was waiting, from a look that worked earlier\.`));
  assert.doesNotMatch(r.out, /is waiting\./);
  const json = JSON.parse((await run(["update", "--check", "--json"])).out) as { exit: number; lastLook: { outcome: string } };
  assert.deepEqual([json.exit, json.lastLook.outcome], [1, "couldnt-look"]);
});

test("update --check: a house newer than anything listed says so quietly and ends 0", async () => {
  setup(null);
  writeFeedFolder(feed, makeFeed("0.0.2", "0.0.1"), key);
  const r = await run(["update", "--check"]);
  assert.equal(r.code, 0);
  assert.deepEqual(r.outLines, [`  ok You run ${APP_VERSION}, which is newer than anything listed. Nothing is waiting.`]);
});

test("update --check: a damaged file of what the house remembered is kept aside, said, and looking stays off", async () => {
  initialised();
  writeFileSync(path.join(home, UPDATES_FILE), "{ broken");
  setup(surface(NEXT));
  const r = await run(["update", "--check"]);
  assert.equal(r.code, 10, "it was asked to look, so it looks");
  assert.match(r.outLines.slice(0, 2).join(" ").replace(/\s+/g, " "), /What the house remembered about updates could not be read, so it was kept aside and looking is off until it is turned on again\./);
  fitsTheTerminal(r.outLines);
  const state = JSON.parse(readFileSync(path.join(home, UPDATES_FILE), "utf8")) as { looking: { on: boolean } };
  assert.equal(state.looking.on, false);
});

// ─── compat ─────────────────────────────────────────────────────────────────────

test("compat with no layer: what changed in what upstream keeps stable, and 'Nothing was changed.'", async () => {
  const target = surface(NEXT, {
    tools: { mind_write: tool({ text: { type: "string" }, tag: { type: "string" } }, ["text"]), mind_new: tool({}) },
    routes: { "GET /api/search": { auth: "mind" }, "POST /api/observations": { auth: "mind" } },
    migrations: [{ id: "0001_baseline", sha256: "a", touches: { observations: ["create-table"] } }, { id: "0005_search_index", sha256: "z", touches: { observations: ["create-index"] } }],
  });
  setup(target);
  const r = await run(["compat"]);
  fitsTheTerminal(r.outLines);
  assert.equal(r.code, 4);
  assert.match(r.outLines[0], new RegExp(`^  What changes from ${APP_VERSION.replace(/\./g, "\\.")} to ${NEXT.replace(/\./g, "\\.")}`));
  assert.match(r.out, /!! Tools {14}- Tool mind_search is gone\n {24}- Tool mind_write changed: parameter "tag" added\n {24} {2}\(optional\)/);
  assert.match(r.out, /\n  ok Routes {13}none gone or changed\n/);
  assert.match(r.out, /Tool mind_search is gone/);
  assert.match(r.out, /ok Database {11}1 new \(0005\), touching observations/);
  assert.match(r.out, /\n  2 things to look at before you update\. Nothing was changed\.\n/);
  assert.doesNotMatch(r.out, /The release notes, for forks/, "(a folder feed's notes are a path, not an address)");
  assert.match(r.out, /give it a layer file: teiresias compat\n  --layer <file>\./);
});

test("compat with nothing changed is exit 0 and says how many things to look at", async () => {
  setup(surface(NEXT));
  const r = await run(["compat", NEXT]);
  assert.equal(r.code, 0);
  assert.match(r.out, /0 things to look at\. Nothing was changed\./);
  fitsTheTerminal(r.outLines);
});

const LAYER = JSON.stringify({
  format: 1,
  name: "teiresias-house",
  tools: ["mind_write", "mind_search"],
  routes: ["GET /api/search"],
  settings: ["MIND_NAME", "links"],
  migrations: [{ id: "9003_house_notes", tables: ["observations"] }],
});

test("compat with a layer: each part is ok or !! with the reason, as the design has it", async () => {
  const target = surface(NEXT, {
    migrations: [{ id: "0001_baseline", sha256: "a", touches: { observations: ["create-table"] } }, { id: "0047_search_index", sha256: "z", touches: { observations: ["create-index"] } }],
  });
  setup(target);
  writeFileSync(path.join(root, "layer.json"), LAYER);
  const r = await run(["compat", NEXT, "--layer", path.join(root, "layer.json")]);
  fitsTheTerminal(r.outLines);
  assert.equal(r.code, 4);
  assert.match(r.outLines[0], new RegExp(`^  Your layer against ${NEXT.replace(/\./g, "\\.")}     house layer: teiresias-house$`));
  assert.match(r.out, /\n  ok Tools you call {5}2 of 2 there, same shapes\n/);
  assert.match(r.out, /\n  ok Routes you use {5}1 of 1 answer as before\n/);
  assert.match(r.out, /\n  ok Settings you read {2}2 of 2 unchanged\n/);
  assert.match(r.out, new RegExp(`\\n  !! Your migrations {4}- 9003_house_notes touches observations; ${NEXT.replace(/\./g, "\\.")} adds an\\n {24} {2}index there \\(0047\\)\\n`));
  assert.match(r.out, /\n {24}- 0047 is numbered below 9003_house_notes, and\n/);
  assert.match(r.out, /\n(  .*\n)?  .* thing(s)? to look at before you update\. Nothing was changed\.(\n|$)/);
});

test("compat finds teiresias-layer.json in the home", async () => {
  setup(surface(NEXT));
  mkdirSync(home, { recursive: true });
  writeFileSync(path.join(home, "teiresias-layer.json"), '{"format":1,"name":"in the home","tools":["mind_write"]}');
  const r = await run(["compat"]);
  assert.match(r.out, /house layer: in the home/);
  assert.equal(r.code, 0);
});

test("compat: a layer file that can't be read is exit 2 and says what is wrong with it", async () => {
  setup(surface(NEXT));
  writeFileSync(path.join(root, "bad.json"), '{"format":1,"tools":"mind_write"}');
  const r = await run(["compat", "--layer", path.join(root, "bad.json")]);
  assert.equal(r.code, 2);
  assert.match(r.err, /"tools" has to be a list of names/);
  assert.equal((await run(["compat", "--layer", path.join(root, "not-there.json")])).code, 2);
});

test("compat: the target's surface can't be had is exit 1, and nothing is compared", async () => {
  setup(surface(NEXT));
  rmSync(path.join(feed, `surface-${NEXT}.json`));
  const missing = await run(["compat"]);
  assert.equal(missing.code, 1);
  assert.match(missing.err, /Couldn't get what the target keeps stable, so nothing was compared\./);
  assert.match(missing.err, /is not in the folder feed/);
  // a surface that is not the one the signed list names
  writeFileSync(path.join(feed, `surface-${NEXT}.json`), surfaceText(surface(NEXT, { routes: {} })));
  const swapped = await run(["compat"]);
  assert.equal(swapped.code, 1);
  assert.match(swapped.err, /not the one the signed list names/);
  // a list nobody signed
  writeFeedFolder(feed, makeFeed(NEXT), null);
  assert.equal((await run(["compat"])).code, 1);
});

test("compat: nothing newer is waiting, a version that isn't listed, a word that isn't a version", async () => {
  writeFeedFolder(feed, makeFeed(APP_VERSION), key);
  setup(null);
  const none = await run(["compat"]);
  assert.equal(none.code, 0);
  assert.match(none.out, /Nothing newer than .* is waiting/);
  assert.equal((await run(["compat", "9.9.9"])).code, 1);
  assert.equal((await run(["compat", "soon"])).code, 2);
});

test("compat: an install with no surface of its own says so", async () => {
  setup(surface(NEXT));
  rmSync(path.join(app, "surface.json"));
  const r = await run(["compat"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /This install has no surface\.json/);
});

test("the help names both commands and the exit codes", async () => {
  const r = await run(["--help"]);
  assert.match(r.out, /^  update {4}take the newer version/m);
  assert.match(r.out, /^  compat {4}what a newer version changes/m);
  assert.match(r.out, /10 \(update --check\) an update is waiting, 4 \(compat\) something to look at,\s+3 \(update\) it did not take and the old version was put back/);
  for (const line of r.out.split("\n").filter((l) => /^ {2}(update|compat|--check|--json|--layer|--feed|--yes|--log|--recover) /.test(l))) assert.ok(line.length <= 100, line);
});

// ─── update refreshes the skill folders the house recorded ──────────────────────

/** The program's own skill, as the new version brings it (the app folder holds whatever the update put in place). */
function programSkill(text: string): void {
  const dir = path.join(app, "skills", "teiresias");
  mkdirSync(path.join(dir, "references"), { recursive: true });
  writeFileSync(path.join(dir, "SKILL.md"), `---\nname: teiresias\n---\n${text}\n`);
  writeFileSync(path.join(dir, "references", "meaning.md"), `meaning ${text}\n`);
}

test("update that took refreshes the skill folders the house recorded, says what it did under the summary, and keeps what was changed by hand", async () => {
  initialised();
  setup(surface(NEXT));
  programSkill("the first skill");
  const skills = path.join(root, "s");
  assert.equal((await run(["skill", "install", "--to", skills])).code, 0);
  const installed = path.join(skills, "teiresias");
  writeFileSync(path.join(installed, "SKILL.md"), "my own take\n");
  programSkill("the second skill");
  const launched = fakeLaunch(worked, { outcome: "updated" });
  const r = await run(["update", "--yes"], {}, {}, { updateRun: { ops: fakeOps(goodFacts()), launch: launched.launch, pollMs: 5 } });
  assert.equal(r.code, 0, r.err + r.out);
  fitsTheTerminal(r.outLines);
  const flat = r.outLines.join(" ").replace(/\s+/g, " ");
  assert.match(flat, /is in\. .* The skill at .*teiresias was brought up to date: 1 file changed\./);
  assert.match(flat, /You changed SKILL\.md, so it was kept; the new one is beside it as SKILL\.md\.teiresias-new\./);
  assert.equal(readFileSync(path.join(installed, "SKILL.md"), "utf8"), "my own take\n");
  assert.match(readFileSync(path.join(installed, "SKILL.md.teiresias-new"), "utf8"), /the second skill/);
  assert.match(readFileSync(path.join(installed, "references", "meaning.md"), "utf8"), /the second skill/);
  // the version it was written at is the program's (release.json), not the running code's
  writeFileSync(path.join(app, "release.json"), JSON.stringify({ name: "x", version: NEXT }));
  assert.equal((await run(["skill", "update"])).code, 0);
  assert.match(readFileSync(path.join(installed, ".teiresias-skill.json"), "utf8"), new RegExp(`"version": "${NEXT.replaceAll(".", "\\.")}"`));
});

test("update with no skill recorded says nothing about the skill; one that did not take, or was put back, does not refresh anything", async () => {
  initialised();
  setup(surface(NEXT));
  programSkill("the first skill");
  const quiet = await run(["update", "--yes"], {}, {}, { updateRun: { ops: fakeOps(goodFacts()), launch: fakeLaunch(worked, { outcome: "updated" }).launch, pollMs: 5 } });
  assert.equal(quiet.code, 0, quiet.err);
  assert.ok(!/skill/i.test(quiet.out), quiet.out);
  const skills = path.join(root, "s");
  await run(["skill", "install", "--to", skills]);
  programSkill("the second skill");
  const putBack = await run(["update", "--yes"], {}, {}, { updateRun: { ops: fakeOps(goodFacts()), launch: fakeLaunch(worked, { outcome: "put-back", summary: "It didn't take." }).launch, pollMs: 5 } });
  assert.equal(putBack.code, 3);
  assert.ok(!/skill/i.test(putBack.out), putBack.out);
  assert.match(readFileSync(path.join(skills, "teiresias", "SKILL.md"), "utf8"), /the first skill/);
});

test("a skill folder that cannot be refreshed is said after the update, and the update still ends 0", async () => {
  initialised();
  setup(surface(NEXT));
  programSkill("the first skill");
  const skills = path.join(root, "s");
  await run(["skill", "install", "--to", skills]);
  // the program's SKILL.md cannot be put where a folder of that name is
  rmSync(path.join(skills, "teiresias", "SKILL.md"));
  mkdirSync(path.join(skills, "teiresias", "SKILL.md"));
  programSkill("the second skill");
  const r = await run(["update", "--yes"], {}, {}, { updateRun: { ops: fakeOps(goodFacts()), launch: fakeLaunch(worked, { outcome: "updated" }).launch, pollMs: 5 } });
  assert.equal(r.code, 0, r.err);
  fitsTheTerminal(r.outLines);
  assert.match(r.outLines.join(" ").replace(/\s+/g, " "), /could not be refreshed .*"teiresias skill update" tries again\./);
});
