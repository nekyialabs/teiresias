// The update engine (src/updates/apply.ts) against a pretend computer (tests/helpers/fake-update-world.ts): the whole sequence, a
// failure at each step from the pause on and what is put back, a failure before the pause and what is cleaned up, the refusals of
// step 1 (and that a refused update writes nothing), an updater that dies at every point and the recovery that finishes putting things
// right (or goes forward, or leaves an update that took alone, and never restores a database twice), and a put-back that fails too.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import test, { afterEach } from "node:test";

import { CannotRecover, Interrupted, NothingToRecover, SimulatedCrash, Updater, type StagedChecks } from "../src/updates/apply";
import { HOLD_FILE, JOURNAL_FILE, LOCK_FILE, PROGRESS_FILE, fileIn, readHold, readJournal, readProgress, readUpdaterLock, type ProcessProbe } from "../src/updates/files";
import { guardStart, isKept, markKept, settleUpdateFiles, updateLeftovers } from "../src/updates/guard";
import { lastLog } from "../src/updates/update-log";
import { World } from "./helpers/fake-update-world";

let world: World;
afterEach(() => world?.dispose());

const dead: ProcessProbe = { alive: () => false, image: () => null, startedAt: () => null };
const pgError = (message: string, code = "42P07", extra: Record<string, string> = {}): Error => Object.assign(new Error(message), { code, ...extra });

const rows = (): string[] => readProgress(world.home)!.steps.map((s) => `${s.id}=${s.state}`);
const apps = (): string[] => world.siblings().filter((n) => n.startsWith("app."));

function assertBackToTheStart(withBackup = true): void {
  assert.equal(world.version(), "3.1.0", "the old program is in place");
  assert.deepEqual(world.db.get("WREN"), ["0001", "0002"], "Wren's database is as it was");
  assert.deepEqual(world.db.get("ORRIN"), ["0001", "0002"], "Orrin's database is as it was");
  assert.equal(world.running, "3.1.0", "the old version runs");
  assert.equal(world.held, false);
  assert.equal(world.updates.rawState().inProgress, null);
  assert.equal(existsSync(fileIn(world.home, LOCK_FILE)), false, "the updater's lock is let go");
  assert.equal(existsSync(fileIn(world.home, HOLD_FILE)), false);
  assert.equal(existsSync(path.join(world.layout.backupsDir, "before-3.2.0")), withBackup, withBackup ? "the backup stays" : "no half of a backup is left");
  assert.equal(world.replacedCopies.size, 0, "the old copies of the databases that were replaced are dropped");
}

/** Nothing of an update is left in the home: no progress, journal, lock or hold. */
function assertNothingWritten(): void {
  for (const f of [PROGRESS_FILE, JOURNAL_FILE, LOCK_FILE, HOLD_FILE]) assert.equal(existsSync(fileIn(world.home, f)), false, `${f} is not there`);
  assert.equal(lastLog(world.home), null, "no log is made of a thing that did not happen");
}

// ─── The whole sequence ─────────────────────────────────────────────────────────

test("an update that works: the eight steps, in order, each timed; the new version in place; the old one kept beside it; the backup kept", async () => {
  world = new World();
  const result = await new Updater(world.ops(), world.config()).run();
  assert.equal(result.outcome, "updated");
  assert.equal(result.exit, 0);
  assert.equal(world.version(), "3.2.0");
  assert.equal(world.running, "3.2.0");
  assert.deepEqual(world.db.get("WREN"), ["0001", "0002", "0003"]);
  // the download first (nothing is changed), then the pause, then the backup of the paused house
  assert.deepEqual(rows(), ["download=done", "pause=done", "backup=done", "place=done", "database:WREN=done", "database:ORRIN=done", "restart=done", "wake=done"]);
  const p = readProgress(world.home)!;
  assert.ok(p.steps.every((s) => s.ms !== null && s.ms >= 0));
  assert.equal(p.result?.outcome, "updated");
  assert.equal(p.result?.backup, "before-3.2.0");
  assert.equal(p.result?.oldRemoved, null, "there was no program kept by an earlier update to remove");
  assert.equal(p.result?.kept, "app.previous-3.1.0");
  assert.ok(p.result!.pausedMs! > 0 && p.result!.pausedMs! < p.result!.totalMs);
  // the order the engine did things in
  const order = world.calls.filter((c) => !c.startsWith("db:") && c !== "facts" && c !== "verified");
  assert.deepEqual(order, ["download", "checkStaged", "pause", "backup", "migrate:WREN", "migrate:ORRIN", "letGo", "start:new", "health:new"]);
  // what is left: the install (new), the old program kept beside it, and no .update / .failed
  assert.deepEqual(apps(), ["app.previous-3.1.0"]);
  assert.equal(readFileSync(path.join(world.root, "app.previous-3.1.0", "VERSION"), "utf8"), "3.1.0", "the kept folder is the old program, whole");
  assert.ok(isKept(path.join(world.root, "app.previous-3.1.0")));
  assert.ok(existsSync(path.join(world.layout.backupsDir, "before-3.2.0")));
  // what the house remembers
  const state = world.updates.rawState();
  assert.equal(state.inProgress, null);
  assert.equal(state.putBack, null);
  assert.deepEqual({ ...state.updated!, at: "x" }, { version: "3.2.0", from: "3.1.0", at: "x", notes: state.updated!.notes, told: [] });
  assert.ok(state.updated!.notes.length > 0, "the notes are kept");
  assert.equal(world.held, false);
  assert.equal(existsSync(fileIn(world.home, LOCK_FILE)), false);
  // the log
  const log = lastLog(world.home)!;
  assert.match(log.name, /^\d{8}T\d{6}Z-3\.1\.0-to-3\.2\.0\.log$/);
  assert.match(log.text, /backup\s+done in \d+ ms: Backed up Wren and Orrin/);
  assert.match(log.text, /end\s+updated: 3\.2\.0 is in\./);
});

test("the programs earlier updates kept are removed once this one has taken, so at most one stays; the put-back's and other folders are not touched", async () => {
  world = new World();
  for (const old of ["app.previous-3.0.0", "app.previous-2.9.0-2"]) {
    mkdirSync(path.join(world.root, old), { recursive: true });
    writeFileSync(path.join(world.root, old, "VERSION"), "older");
    markKept(path.join(world.root, old), { from: "3.0.0", to: "3.1.0", at: "2026-11-01T10:00:00.000Z" });
  }
  mkdirSync(path.join(world.root, "app.failed-3.1.5"), { recursive: true });
  mkdirSync(path.join(world.root, "app-notes"), { recursive: true });
  const result = await new Updater(world.ops(), world.config()).run();
  assert.equal(result.outcome, "updated");
  assert.deepEqual(apps(), ["app.failed-3.1.5", "app.previous-3.1.0"], "only the program this update replaced is kept");
  assert.ok(existsSync(path.join(world.root, "app-notes")));
  assert.equal(result.result.kept, "app.previous-3.1.0");
  assert.equal(result.result.oldRemoved, true);
  assert.match(lastLog(world.home)!.text, /cleanup\s+3\.1\.0 is kept beside the install as app\.previous-3\.1\.0 until the next update/);
});

test("an older kept program that cannot be removed now is handed to the program that removes it later, and the new one is kept all the same", async () => {
  world = new World();
  mkdirSync(path.join(world.root, "app.previous-3.0.0"), { recursive: true });
  markKept(path.join(world.root, "app.previous-3.0.0"), { from: "3.0.0", to: "3.1.0", at: "2026-11-01T10:00:00.000Z" });
  const ops = world.ops();
  const asked: string[] = [];
  const result = await new Updater({ ...ops, removeTree: async (dir: string) => (dir.endsWith("app.previous-3.0.0") ? false : ops.removeTree(dir)), removeLater: (dir: string) => (asked.push(path.basename(dir)), true) }, world.config()).run();
  assert.equal(result.outcome, "updated");
  assert.deepEqual(asked, ["app.previous-3.0.0"]);
  assert.equal(result.result.oldRemoved, "later");
  assert.equal(result.result.kept, "app.previous-3.1.0");
  assert.ok(existsSync(path.join(world.root, "app.previous-3.1.0")));
  assert.match(lastLog(world.home)!.text, /app\.previous-3\.0\.0, kept by an earlier update, is still in use/);
  // and when it cannot be started either, it is said, and left
  world.dispose();
  world = new World();
  mkdirSync(path.join(world.root, "app.previous-3.0.0"), { recursive: true });
  markKept(path.join(world.root, "app.previous-3.0.0"), { from: "3.0.0", to: "3.1.0", at: "2026-11-01T10:00:00.000Z" });
  const ops2 = world.ops();
  const again = await new Updater({ ...ops2, removeTree: async (dir: string) => (dir.endsWith("app.previous-3.0.0") ? false : ops2.removeTree(dir)), removeLater: () => false }, world.config()).run();
  assert.equal(again.result.oldRemoved, false);
  assert.deepEqual(apps(), ["app.previous-3.0.0", "app.previous-3.1.0"]);
});

test("the program kept after an update that took does not block the house or the next update, with its journal or without it", async () => {
  world = new World();
  world.mode = "none";
  await new Updater(world.ops(), world.config()).run();
  assert.deepEqual(apps(), ["app.previous-3.1.0"]);
  assert.deepEqual(settleUpdateFiles(world.home, dead, world.install), { kind: "none" });
  assert.equal(guardStart(world.layout, dead, () => null, false, world.install).ok, true);
  // a restore into a fresh home brings no journal: the mark inside the folder is what says it was kept on purpose
  rmSync(fileIn(world.home, JOURNAL_FILE));
  assert.deepEqual(settleUpdateFiles(world.home, dead, world.install), { kind: "none" });
  assert.equal(guardStart(world.layout, dead, () => null, false, world.install).ok, true);
  assert.deepEqual(updateLeftovers(world.install), []);
});

test("a name already taken by an earlier backup gets a time added", async () => {
  world = new World();
  world.mode = "none";
  await new Updater(world.ops(), world.config()).run();
  world.dispose();
  world = new World();
  const taken = path.join(world.layout.backupsDir, "before-3.2.0");
  mkdirSync(taken, { recursive: true });
  const result = await new Updater(world.ops(), world.config()).run();
  assert.match(result.result.backup!, /^before-3\.2\.0-\d{8}T\d{6}Z$/);
  assert.ok(existsSync(taken), "the earlier one is not touched");
});

test("a house that was not running is started to be asked, and stopped again", async () => {
  world = new World();
  world.mode = "none";
  world.running = null;
  const result = await new Updater(world.ops(), world.config()).run();
  assert.equal(result.outcome, "updated");
  assert.equal(world.running, null, "left as it was: not running");
  assert.ok(world.calls.includes("stopStarted"));
  const p = readProgress(world.home)!;
  assert.match(p.steps.find((s) => s.id === "wake")!.done, /Stopped it again/);
});

// ─── Step 1: refused, nothing changed, nothing written ──────────────────────────

const refusals: Array<[string, Partial<ReturnType<World["facts"]>>, RegExp]> = [
  ["a source checkout", { install: "source" }, /updated with git/],
  ["another update running", { updater: "running" }, /already running/],
  ["an updater that died", { updater: "gone" }, /update --recover/],
  ["a hold", { held: true }, /could not be put back by itself/],
  ["a different major version", { majorChanges: true }, /different major version/],
  ["a different Postgres major", { postgres: { cluster: 18, target: 19 } }, /Postgres 19/],
  ["no room", { room: { needBytes: 5 * 1024 ** 3, freeBytes: 1024 ** 3 } }, /There isn't room/],
  ["room that cannot be told", { room: { needBytes: 1, freeBytes: null } }, /no telling how much room/],
  ["a folder it can't write beside", { writableBeside: false }, /can't write beside/],
  ["migrations the target does not know", { extraMigrations: ["9003_house_notes"] }, /9003_house_notes/],
  ["what the new version brings, which could not be read", { surfaceUnreadable: true }, /Couldn't read what the new version brings.*Nothing was changed/],
  ["update files that are empty or damaged", { damaged: ["journal.json"] }, /journal\.json is empty or damaged.*update --recover/],
  ["a house that is not healthy", { health: { ok: false, problem: "Orrin: it cannot be logged in to" } }, /Orrin: it cannot be logged in to/],
  ["a house running in a terminal", { house: "terminal" }, /Stop it first \(Ctrl-C there\)/],
  ["a house that is busy", { house: { busyWith: "a backup" } }, /Something else is using the house/],
  ["a system service", { systemService: true }, /system service/],
];

for (const [name, facts, words] of refusals) {
  test(`refused, changing nothing and writing nothing: ${name}`, async () => {
    world = new World();
    world.fail.facts = facts;
    // An earlier put-back is still the news: a refused run does not take it away.
    world.updates.recordPutBack({ version: "3.2.0", note: "an earlier try", failed: false, backup: "before-3.2.0" });
    const result = await new Updater(world.ops(), world.config()).run();
    assert.equal(result.outcome, "failed");
    assert.equal(result.exit, 1);
    assert.ok(result.refusals.length > 0);
    assert.match(result.result.summary, words);
    assert.match(result.result.summary, /Nothing was changed/);
    assert.deepEqual(world.calls.filter((c) => !["verified", "facts"].includes(c)), [], "nothing was done");
    assert.equal(world.version(), "3.1.0");
    assert.equal(world.running, "3.1.0");
    assert.equal(world.updates.rawState().inProgress, null);
    assert.equal(world.updates.rawState().putBack?.note, "an earlier try", "the last put-back is still there");
    assert.equal(existsSync(path.join(world.layout.backupsDir)), false, "no backup was made");
    assertNothingWritten();
  });
}

test("refused when the list no longer holds the version, or it can't be believed", async () => {
  world = new World();
  world.fail.verified = { code: "feed", text: "The list of releases is not signed by a key this version trusts, so it was not used. Nothing was changed." };
  const result = await new Updater(world.ops(), world.config()).run();
  assert.equal(result.exit, 1);
  assert.match(result.result.summary, /not signed by a key/);
  assert.equal(world.version(), "3.1.0");
  assertNothingWritten();
});

test("a real hold on the disk refuses a real update, which writes nothing over it", async () => {
  world = new World();
  world.fail.migrate = { ORRIN: pgError("could not create index") };
  world.fail.restore = new Error("pg_restore: error: could not execute query");
  const first = await new Updater(world.ops(), world.config()).run();
  assert.equal(first.outcome, "put-back-failed");
  const progressBefore = readFileSync(fileIn(world.home, PROGRESS_FILE), "utf8");
  const holdBefore = readFileSync(fileIn(world.home, HOLD_FILE), "utf8");
  world.fail = {};
  world.calls.length = 0;
  const again = await new Updater(world.ops(), world.config({ runId: "20261102T110000Z-cccc", probe: dead })).run();
  assert.equal(again.outcome, "failed");
  assert.ok(again.refusals.some((r) => r.code === "held"), "the hold is among the reasons (so is the journal that did not end)");
  assert.match(again.result.summary, /could not be put back by itself/);
  assert.equal(readFileSync(fileIn(world.home, HOLD_FILE), "utf8"), holdBefore, "the hold is not cleared by a refused run");
  assert.equal(readFileSync(fileIn(world.home, PROGRESS_FILE), "utf8"), progressBefore, "the earlier progress is not written over");
  assert.equal(world.updates.rawState().putBack?.failed, true, "the put-back that failed is still the news");
  assert.deepEqual(world.calls.filter((c) => !["verified", "facts"].includes(c)), []);
  assert.equal(existsSync(fileIn(world.home, LOCK_FILE)), false);
});

test("a second updater while one is live is refused and touches nothing of the first's", async () => {
  world = new World();
  const first = new Updater(world.ops(), world.config({ hook: async (point) => { if (point === "after:backup") await second(); } }));
  let secondResult: Awaited<ReturnType<Updater["run"]>> | null = null;
  const second = async (): Promise<void> => {
    secondResult = await new Updater(world.ops(), world.config({ runId: "20261102T100001Z-bbbb" })).run();
  };
  const result = await first.run();
  assert.equal(result.outcome, "updated");
  assert.equal(secondResult!.exit, 1);
  assert.match(secondResult!.result.summary, /already running/);
  assert.equal(readProgress(world.home)!.runId, "20261102T100000Z-aaaa", "the first one's progress is not overwritten");
});

// ─── A lock that is a leftover ──────────────────────────────────────────────────

test("a dead updater's lock with no journal is a leftover: the next update takes it away and goes on, not 'already running'", async () => {
  world = new World();
  mkdirSync(path.dirname(fileIn(world.home, LOCK_FILE)), { recursive: true });
  writeFileSync(fileIn(world.home, LOCK_FILE), JSON.stringify({ runId: "old", pid: 2_147_000_000, startedAtMs: 1, image: "node", heartbeatAt: new Date().toISOString(), allowStart: false }));
  const result = await new Updater(world.ops(), world.config({ probe: dead })).run();
  assert.equal(result.outcome, "updated");
});

test("a dead updater's lock with a journal that ended is a leftover too; one that stopped part-way is said as that", async () => {
  world = new World();
  await new Updater(world.ops(), world.config({ hook: (p) => { if (p === "after:place") throw new SimulatedCrash(p); } })).run().catch(() => undefined);
  // the journal says "swapped": an interrupted update, and its updater is gone
  const refused = await new Updater(world.ops(), world.config({ runId: "20261102T120000Z-dddd", probe: dead })).run();
  assert.equal(refused.outcome, "failed");
  assert.equal(refused.refusals[0].code, "interrupted");
  assert.match(refused.result.summary, /update --recover/);
  assert.ok(readUpdaterLock(world.home), "the dead updater's lock is left for the recovery");
});

// ─── Step 2: a failure changes nothing ──────────────────────────────────────────

test("the download fails its checksum: the staging is cleaned up, nothing was paused, and no backup was made", async () => {
  world = new World();
  world.fail.download = new Error("The download is not the file the signed list names (its checksum differs), so it was dropped and nothing was unpacked.");
  const result = await new Updater(world.ops(), world.config()).run();
  assert.equal(result.outcome, "failed");
  assert.equal(result.exit, 1);
  assert.ok(!world.calls.includes("pause"), "the house was never paused");
  assert.ok(!world.calls.includes("backup"), "nothing was backed up");
  assert.equal(world.running, "3.1.0");
  assert.equal(world.version(), "3.1.0");
  assert.equal(existsSync(path.join(world.layout.backupsDir)), false);
  assert.deepEqual(apps(), []);
  assert.equal(world.updates.rawState().inProgress, null);
  assert.equal(existsSync(fileIn(world.home, LOCK_FILE)), false);
  assert.match(lastLog(world.home)!.text, /checksum differs/);
});

for (const [name, staged, words] of [
  ["migrations the installed program holds that the new one does not", { extraMigrations: ["9003_house_notes"] }, /9003_house_notes/],
  ["a Postgres of another major", { postgres: { cluster: 18, target: 19 } }, /Postgres 19/],
  ["a program that will not start here", { startsHere: false }, /would not start on this computer/],
] as const) {
  test(`after the download, before the pause: refused because of ${name}; the staging is gone and no backup was made`, async () => {
    world = new World();
    world.fail.staged = staged as Partial<StagedChecks>;
    const result = await new Updater(world.ops(), world.config()).run();
    assert.equal(result.exit, 1);
    assert.match(result.result.summary, words);
    assert.ok(!world.calls.includes("pause"));
    assert.ok(!world.calls.includes("backup"));
    assert.equal(world.running, "3.1.0");
    assert.deepEqual(apps(), [], "the staging is gone");
    assert.equal(existsSync(path.join(world.layout.backupsDir)), false, "no backup is left from a refused run");
  });
}

test("asked to stop before the pause: ends cleanly, changing nothing", async () => {
  world = new World();
  let asked = false;
  const result = await new Updater(world.ops(), world.config({ stopAsked: () => asked, hook: (p) => { if (p === "after:download") asked = true; } })).run();
  assert.equal(result.outcome, "failed");
  assert.match(result.result.summary, /stopped before it changed anything/);
  assert.equal(world.running, "3.1.0");
  assert.equal(world.version(), "3.1.0");
  assert.ok(!world.calls.includes("pause"));
  assert.deepEqual(apps(), []);
});

// ─── The backup is taken with the house paused ──────────────────────────────────

test("a write the minds make while the update downloads is in the backup, and survives a put-back", async () => {
  world = new World();
  world.fail.migrate = { ORRIN: Object.assign(new Error("0003_search_index.sql failed and was rolled back: could not create index"), {}) };
  const hook = (p: string): void => {
    if (p === "after:download") {
      // The house is still running: the minds write.
      assert.equal(world.running, "3.1.0", "the house is up while the update downloads");
      world.db.get("WREN")!.push("W-WHILE-DOWNLOADING");
      world.db.get("ORRIN")!.push("O-WHILE-DOWNLOADING");
    }
  };
  const result = await new Updater(world.ops(), world.config({ hook })).run();
  assert.equal(result.outcome, "put-back");
  assert.equal(result.exit, 3);
  // The backup holds what the minds had written when the house was paused, so the restore gives it back.
  assert.deepEqual(world.snapshots.get("before-3.2.0")!.get("WREN"), ["0001", "0002", "W-WHILE-DOWNLOADING"]);
  assert.deepEqual(world.db.get("WREN"), ["0001", "0002", "W-WHILE-DOWNLOADING"], "the write survived the put-back");
  assert.deepEqual(world.db.get("ORRIN"), ["0001", "0002", "O-WHILE-DOWNLOADING"]);
  assert.match(result.result.summary, /Nothing was lost/);
  assert.equal(result.result.writesDropped, false);
  // and the order says why: the pause came before the backup, the backup before anything was changed
  const order = world.calls.slice(0, world.calls.indexOf("migrate:WREN") + 1).filter((c) => ["download", "pause", "backup", "migrate:WREN"].includes(c));
  assert.deepEqual(order, ["download", "pause", "backup", "migrate:WREN"]);
});

test("a mind deleted while the update downloads: the update goes on with the minds the backup holds, and a put-back still works", async () => {
  world = new World();
  world.fail.migrate = { WREN: pgError("0003_search_index.sql failed and was rolled back: could not create index") };
  const hook = (p: string): void => {
    if (p === "after:download") {
      // Orrin is deleted from the dashboard while the house is still up.
      world.minds.splice(world.minds.findIndex((m) => m.slug === "ORRIN"), 1);
      world.db.delete("ORRIN");
    }
  };
  const result = await new Updater(world.ops(), world.config({ hook })).run();
  assert.equal(result.outcome, "put-back", "put back, not put-back-failed");
  assert.equal(result.exit, 3);
  assert.deepEqual(world.db.get("WREN"), ["0001", "0002"], "Wren is restored");
  assert.equal(world.calls.includes("migrate:ORRIN"), false, "the deleted mind is not migrated");
  assert.equal(rows().some((r) => r.startsWith("database:ORRIN")), false, "and has no row on the page");
  assert.equal(world.running, "3.1.0");
});

test("a mind made while the update downloads is backed up, migrated and, on a put-back, restored with the rest", async () => {
  world = new World();
  const hook = (p: string): void => {
    if (p === "after:download") {
      world.minds.push({ slug: "IVY", label: "Ivy" });
      world.db.set("IVY", ["0001", "0002"]);
    }
  };
  world.fail.nightly = false;
  const result = await new Updater(world.ops(), world.config({ hook })).run();
  assert.equal(result.outcome, "put-back");
  assert.ok(world.calls.includes("migrate:IVY"), "the new mind is migrated with the others");
  assert.deepEqual(world.db.get("IVY"), ["0001", "0002"], "and restored by the put-back, so the old version can open it");
  assert.ok(rows().includes("database:IVY=done"), "and has its own row on the page");
  assert.deepEqual(readProgress(world.home)!.minds, ["Wren", "Orrin", "Ivy"]);
});

test("the backup cannot be made (taken after the pause): the old version is started again, exit 3, and the words say nothing was updated", async () => {
  world = new World();
  world.fail.backup = new Error("ENOSPC: no space left on device, write");
  const result = await new Updater(world.ops(), world.config()).run();
  assert.equal(result.outcome, "put-back");
  assert.equal(result.exit, 3);
  assert.match(result.result.summary, /The backup could not be made, so nothing was updated/);
  assert.equal(world.version(), "3.1.0");
  assert.equal(world.running, "3.1.0", "the old version runs again");
  assert.equal(world.held, false);
  assert.equal(world.restores, 0, "nothing was restored: nothing was touched");
  assert.ok(!world.calls.includes("migrate:WREN"));
  assert.ok(!world.calls.includes("restore"));
  assert.deepEqual(rows().filter((r) => !r.endsWith("pending")), ["download=done", "pause=done", "backup=failed", "restart-back=done"]);
  assert.equal(result.result.backup, null);
  assert.equal(existsSync(path.join(world.layout.backupsDir, "before-3.2.0")), false, "the half of a backup is taken away");
  assert.equal(world.updates.rawState().inProgress, null);
  assert.equal(existsSync(fileIn(world.home, LOCK_FILE)), false);
  assert.deepEqual(apps(), []);
  assert.match(result.result.error!.text, /ENOSPC/);
  assert.equal(result.result.error!.step, "backup");
});

// ─── From the pause on: put back ────────────────────────────────────────────────

test("a mind's migration fails half-way: the old version is put back, every touched mind is restored, the error is Postgres's own words", async () => {
  world = new World();
  world.fail.migrate = { ORRIN: Object.assign(new Error(`0003_search_index.sql failed and was rolled back: could not create index "observations_embedding_idx"`), {}) };
  const result = await new Updater(world.ops(), world.config()).run();
  assert.equal(result.outcome, "put-back");
  assert.equal(result.exit, 3);
  assertBackToTheStart();
  assert.deepEqual(rows().filter((r) => !r.endsWith("pending")), [
    "download=done", "pause=done", "backup=done", "place=done", "database:WREN=done", "database:ORRIN=failed", "put-back=done", "restore=done", "restart-back=done",
  ]);
  const state = world.updates.rawState();
  assert.equal(state.putBack?.version, "3.2.0");
  assert.equal(state.putBack?.failed, false);
  assert.match(state.putBack!.note!, /observations_embedding_idx/);
  assert.match(result.result.error!.text, /could not create index "observations_embedding_idx"/);
  assert.equal(result.result.error!.step, "database:ORRIN");
  assert.equal(world.restores, 1);
  assert.deepEqual(apps(), [], "the failed new folder and the staging are gone once the old is back");
  const log = lastLog(world.home)!.text;
  assert.match(log, /FAILED: .*could not create index "observations_embedding_idx"/);
  assert.match(result.result.summary, /Nothing was lost/);
});

test("the very first change fails: Wren was not changed, and is restored all the same", async () => {
  world = new World();
  world.fail.migrate = { WREN: pgError("relation \"x\" already exists") };
  const result = await new Updater(world.ops(), world.config()).run();
  assert.equal(result.exit, 3);
  assertBackToTheStart();
  assert.ok(world.calls.includes("restore"));
});

test("the new version will not start: put back, and every mind restored, since the new house may have begun to change them; the words say what was not kept", async () => {
  world = new World();
  world.fail.start = new Error("The house did not answer within 300 seconds of being started.");
  const result = await new Updater(world.ops(), world.config()).run();
  assert.equal(result.exit, 3);
  assertBackToTheStart();
  assert.match(result.result.error!.text, /did not answer within 300 seconds/);
  assert.equal(result.result.error!.step, "restart");
  assert.equal(result.result.writesDropped, true);
  assert.match(result.result.summary, /as they were when the update began.*not kept/);
  assert.doesNotMatch(result.result.summary, /Nothing was lost/);
});

test("the new version starts but a mind does not answer: put back", async () => {
  world = new World();
  world.fail.healthNew = "Orrin: the server is not serving it";
  const result = await new Updater(world.ops(), world.config()).run();
  assert.equal(result.exit, 3);
  assertBackToTheStart();
  assert.match(result.result.error!.text, /Orrin: the server is not serving it/);
  assert.ok(world.calls.includes("stopStarted") || world.calls.filter((c) => c === "pause").length >= 2, "what started was stopped");
  assert.equal(result.result.writesDropped, true);
});

test("the house cannot be paused: nothing was changed, but it is a failure from step 3 and it ends as put back", async () => {
  world = new World();
  world.fail.pause = new Error("The house did not stop within 120 seconds.");
  const result = await new Updater(world.ops(), world.config()).run();
  assert.equal(result.exit, 3);
  assert.equal(world.version(), "3.1.0");
  assert.ok(!world.calls.includes("restore"), "no database was touched, so none is restored");
  assert.ok(!world.calls.includes("backup"), "and nothing was backed up");
  assert.ok(!world.calls.includes("migrate:WREN"));
});

test("the folders cannot be swapped (the old one is held): put back without touching a database", async () => {
  world = new World();
  const result = await new Updater(world.ops(), world.config({ hook: async (p) => { if (p === "before:place") rmSync(path.join(world.root, "app.update-20261102T100000Z-aaaa"), { recursive: true, force: true }); } })).run();
  // the staged program was taken away from under it: the second rename fails, after the first has moved the old one aside
  assert.equal(result.exit, 3);
  assert.equal(world.version(), "3.1.0");
  assert.ok(existsSync(world.install));
  assert.ok(!world.calls.includes("restore"));
});

test("asked to stop after the pause: put back", async () => {
  world = new World();
  let asked = false;
  const result = await new Updater(world.ops(), world.config({ stopAsked: () => asked, hook: (p) => { if (p === "after:place") asked = true; } })).run();
  assert.equal(result.exit, 3);
  assertBackToTheStart();
  assert.match(result.result.error!.text, /asked to stop/);
  void Interrupted;
});

test("the nightly work does not wake: put back", async () => {
  world = new World();
  world.fail.nightly = false;
  const result = await new Updater(world.ops(), world.config()).run();
  assert.equal(result.exit, 3);
  assertBackToTheStart();
});

test("a folder already named for a failed update is never deleted: the new program goes aside under a free name", async () => {
  world = new World();
  const old = path.join(world.root, "app.failed-3.2.0");
  mkdirSync(old, { recursive: true });
  writeFileSync(path.join(old, "keep.txt"), "an earlier failure's folder");
  world.fail.migrate = { ORRIN: pgError("could not create index") };
  const result = await new Updater(world.ops(), world.config()).run();
  assert.equal(result.exit, 3);
  assert.equal(readFileSync(path.join(old, "keep.txt"), "utf8"), "an earlier failure's folder", "it is still there");
  assert.deepEqual(apps(), ["app.failed-3.2.0"], "and ours, under another name, is gone");
});

// ─── Putting it back fails too ──────────────────────────────────────────────────

test("putting it back fails too: nothing more is touched, a hold is written, and the report says what to do by hand", async () => {
  world = new World();
  world.fail.migrate = { ORRIN: pgError("could not create index") };
  world.fail.restore = new Error("pg_restore: error: could not execute query");
  const result = await new Updater(world.ops(), world.config()).run();
  assert.equal(result.outcome, "put-back-failed");
  assert.equal(result.exit, 3);
  const backup = path.join(world.layout.backupsDir, "before-3.2.0");
  assert.ok(existsSync(backup), "the backup is not deleted");
  assert.equal(world.version(), "3.1.0", "the old program was put back before the databases failed to be");
  const hold = readHold(world.home)!;
  assert.equal(hold.backup, backup);
  assert.match(hold.reason, /teiresias update --recover/);
  assert.match(hold.reason, /teiresias restore/);
  assert.ok(hold.reason.includes(backup), "the backup's path is in the words");
  const state = world.updates.rawState();
  assert.equal(state.putBack?.failed, true);
  assert.equal(state.putBack?.backup, backup);
  assert.equal(state.inProgress, null);
  assert.equal(world.running, null, "nothing was started on a half-restored database");
  assert.match(result.result.error!.text, /Then, putting it back: .*could not execute query/);
});

test("putting it back fails because the old program cannot be put back: both folders stay where they are", async () => {
  world = new World();
  world.fail.healthNew = "Wren: it cannot be logged in to";
  const result = await new Updater(world.ops(), world.config({ hook: async (p) => { if (p === "before:put-back") rmSync(path.join(world.root, "app.previous-3.1.0"), { recursive: true, force: true }); } })).run();
  assert.equal(result.outcome, "put-back-failed");
  assert.equal(world.version(), "3.2.0", "the new one is left in place, not removed");
  assert.ok(existsSync(path.join(world.layout.backupsDir, "before-3.2.0")));
  assert.ok(readHold(world.home));
});

test("after a hold, recover tries again and ends it", async () => {
  world = new World();
  world.fail.migrate = { ORRIN: pgError("could not create index") };
  world.fail.restore = new Error("pg_restore: error");
  await new Updater(world.ops(), world.config()).run();
  assert.ok(readHold(world.home));
  world.fail = {};
  const again = await new Updater(world.ops(), world.config({ probe: dead })).recover();
  assert.equal(again.outcome, "put-back");
  assertBackToTheStart();
  assert.equal(readHold(world.home), null, "the hold is let go once it is back");
});

// ─── An updater that dies, at every point ───────────────────────────────────────

const BEFORE_THE_PAUSE = ["after:check", "before:download", "after:download", "before:pause"];
/** The new house was started and answers: a recovery goes forward and finishes the update. */
const GOES_FORWARD = ["started", "after:restart", "before:wake"];
const FORWARD_POINTS = [
  "before:check", ...BEFORE_THE_PAUSE, "after:pause", "before:backup", "during:backup", "after:backup", "before:place", "between:swap", "after:place", "before:migrate",
  "during:migrate:WREN", "during:migrate:ORRIN", "after:migrate", "before:restart", ...GOES_FORWARD,
];
/** Where the backup is already whole. */
const BACKUP_WHOLE = ["after:backup", "before:place", "between:swap", "after:place", "before:migrate", "during:migrate:WREN", "during:migrate:ORRIN", "after:migrate", "before:restart", ...GOES_FORWARD];

for (const point of FORWARD_POINTS) {
  test(`the updater dies at ${point}: recover ${GOES_FORWARD.includes(point) ? "goes forward and finishes the update" : BEFORE_THE_PAUSE.includes(point) || point === "before:check" ? "cleans up, the house untouched" : "finishes putting it back, and the house is as it was"}`, async () => {
    world = new World();
    const crash = (p: string): void => {
      if (p !== point) return;
      // (the backup dies half-made)
      if (p === "during:backup") {
        mkdirSync(path.join(world.layout.backupsDir, "before-3.2.0"), { recursive: true });
        writeFileSync(path.join(world.layout.backupsDir, "before-3.2.0", "half.dump"), "half");
      }
      throw new SimulatedCrash(p);
    };
    await assert.rejects(new Updater(world.ops(), world.config({ hook: crash })).run(), SimulatedCrash);
    // The updater is gone: its process is not there. What it left is a lock, a journal and whatever it had changed.
    assert.ok(readUpdaterLock(world.home), "a lock was left");
    if (point !== "before:check") assert.ok(readJournal(world.home), "a journal was left");
    world.watchLock = true;
    const recovered = await new Updater(world.ops(), world.config({ probe: dead })).recover().catch((e: Error) => e);
    if (recovered instanceof Error) {
      // Died before anything was written down: only the marks are cleared.
      assert.equal(recovered.name, "NothingToRecover");
      assert.equal(point, "before:check");
      assert.equal(world.updates.rawState().inProgress, null);
      assert.equal(world.version(), "3.1.0");
      return;
    }
    assert.deepEqual(world.lockGaps, [], "there was never a moment with no lock for a start to slip through");
    if (BEFORE_THE_PAUSE.includes(point)) {
      // It had not stopped anything: the download is cleaned up and the house is as it was.
      assert.equal(recovered.outcome, "failed", point);
      assert.equal(recovered.exit, 1);
      assert.equal(world.version(), "3.1.0");
      assert.equal(world.running, "3.1.0");
      assert.equal(world.updates.rawState().inProgress, null);
      assert.deepEqual(apps(), []);
      assert.ok(!world.calls.includes("backup") && !world.calls.includes("restore"));
      return;
    }
    if (GOES_FORWARD.includes(point)) {
      assert.equal(recovered.outcome, "updated", `${point}: ${recovered.result.summary} ${recovered.result.error?.text}`);
      assert.equal(recovered.exit, 0);
      assert.equal(world.version(), "3.2.0");
      assert.equal(world.running, "3.2.0");
      assert.deepEqual(world.db.get("WREN"), ["0001", "0002", "0003"]);
      assert.equal(world.restores, 0, "nothing was restored");
      assert.deepEqual(apps(), ["app.previous-3.1.0"], "the old program is kept beside the install, and the staging is gone");
      assert.ok(isKept(path.join(world.root, "app.previous-3.1.0")), "and marked as kept");
      assert.equal(world.updates.rawState().updated?.version, "3.2.0");
      assert.equal(world.updates.rawState().inProgress, null);
      assert.equal(existsSync(fileIn(world.home, LOCK_FILE)), false);
      return;
    }
    assert.equal(recovered.outcome, "put-back", `${point}: ${recovered.result.summary} ${recovered.result.error?.text}`);
    assert.equal(recovered.exit, 3);
    assertBackToTheStart(BACKUP_WHOLE.includes(point));
    assert.deepEqual(apps(), []);
    assert.equal(world.updates.rawState().putBack?.version, "3.2.0");
  });
}

test("the new house was started but does not answer when the updater is recovered: it is put back, not finished", async () => {
  world = new World();
  await assert.rejects(new Updater(world.ops(), world.config({ hook: (p) => { if (p === "started") throw new SimulatedCrash(p); } })).run(), SimulatedCrash);
  world.fail.healthNew = "Orrin: the server is not serving it";
  const recovered = await new Updater(world.ops(), world.config({ probe: dead })).recover();
  assert.equal(recovered.outcome, "put-back");
  assertBackToTheStart();
});

for (const point of ["between:finished", "after:wake", "before:cleanup"]) {
  test(`the updater dies at ${point}, when the update had already taken: recover leaves it taken, records it, and tidies up; nothing is undone`, async () => {
    world = new World();
    const crash = (p: string): void => {
      if (p === point) throw new SimulatedCrash(p);
    };
    await assert.rejects(new Updater(world.ops(), world.config({ hook: crash })).run(), SimulatedCrash);
    assert.equal(readJournal(world.home)!.phase, "finished", "it was written down as finished before anything else");
    const recovered = await new Updater(world.ops(), world.config({ probe: dead })).recover();
    assert.equal(recovered.outcome, "updated");
    assert.equal(world.version(), "3.2.0");
    assert.equal(world.running, "3.2.0");
    assert.deepEqual(world.db.get("WREN"), ["0001", "0002", "0003"]);
    assert.equal(world.restores, 0, "no database was restored");
    assert.equal(world.calls.filter((c) => c === "pause").length, 1, "the house was paused once, by the update, and not again to put anything back");
    assert.deepEqual(apps(), ["app.previous-3.1.0"], "the old folder is kept, and the staging is gone");
    assert.ok(isKept(path.join(world.root, "app.previous-3.1.0")), "and it is marked, though the updater died before it could");
    assert.equal(world.updates.rawState().inProgress, null);
    const updated = world.updates.rawState().updated!;
    assert.equal(updated.version, "3.2.0");
    assert.ok(updated.notes.length > 0, "each mind can still be told what is new");
    assert.equal(world.updates.rawState().putBack, null);
  });
}

test("recovering a finished update whose result was recorded does not record it again (the minds that were told are not told twice)", async () => {
  world = new World();
  await assert.rejects(new Updater(world.ops(), world.config({ hook: (p) => { if (p === "before:cleanup") throw new SimulatedCrash(p); } })).run(), SimulatedCrash);
  world.updates.markTold("WREN");
  await new Updater(world.ops(), world.config({ probe: dead })).recover();
  assert.deepEqual(world.updates.rawState().updated!.told, ["WREN"]);
});

test("recovering an update that finished and was tidied long ago is nothing to recover, and writes nothing", async () => {
  world = new World();
  await new Updater(world.ops(), world.config()).run();
  const before = readFileSync(fileIn(world.home, PROGRESS_FILE), "utf8");
  await assert.rejects(new Updater(world.ops(), world.config({ probe: dead })).recover(), NothingToRecover);
  assert.equal(readFileSync(fileIn(world.home, PROGRESS_FILE), "utf8"), before);
});

const PUT_BACK_POINTS = ["between:put-back", "after:put-back-folders", "after:restore", "after:restart-back", "during:final-removal"];

for (const point of PUT_BACK_POINTS) {
  test(`the updater dies while putting it back, at ${point}: recover finishes the job, and no database is restored a second time`, async () => {
    world = new World();
    world.fail.migrate = { ORRIN: pgError("could not create index") };
    const crash = (p: string): void => {
      if (p === point) throw new SimulatedCrash(p);
    };
    await assert.rejects(new Updater(world.ops(), world.config({ hook: crash })).run(), SimulatedCrash);
    const restoresBefore = world.restores;
    world.fail = {};
    const recovered = await new Updater(world.ops(), world.config({ probe: dead })).recover();
    assert.equal(recovered.outcome, "put-back");
    assertBackToTheStart();
    assert.deepEqual(apps(), []);
    if (["after:restore", "after:restart-back", "during:final-removal"].includes(point)) {
      assert.equal(restoresBefore, 1, "the first run restored");
      assert.equal(world.restores, 1, "and the recovery did not restore them again");
    } else {
      assert.equal(world.restores, 1, "restored once, by the recovery");
    }
  });
}

for (const point of ["after:restore", "after:restart-back"]) {
  test(`what the old version writes after the restore is not restored over by a recovery from ${point}`, async () => {
    world = new World();
    world.fail.migrate = { ORRIN: pgError("could not create index") };
    await assert.rejects(new Updater(world.ops(), world.config({ hook: (p) => { if (p === point) throw new SimulatedCrash(p); } })).run(), SimulatedCrash);
    assert.equal(readJournal(world.home)!.phase, "restored", "written down before the old version was started");
    assert.deepEqual(readJournal(world.home)!.dbTouched, [], "no mind is left to be restored");
    // The old version runs again and the minds write.
    world.db.get("WREN")!.push("W-AFTER-THE-RESTORE");
    world.db.get("ORRIN")!.push("O-AFTER-THE-RESTORE");
    world.fail = {};
    const recovered = await new Updater(world.ops(), world.config({ probe: dead })).recover();
    assert.equal(recovered.outcome, "put-back");
    assert.deepEqual(world.db.get("WREN"), ["0001", "0002", "W-AFTER-THE-RESTORE"], "the write is still there");
    assert.deepEqual(world.db.get("ORRIN"), ["0001", "0002", "O-AFTER-THE-RESTORE"]);
    assert.equal(world.restores, 1);
  });
}

test("recover clears the home's lock the dead updater held, by what it knows, before it asks for the lock itself", async () => {
  world = new World();
  await assert.rejects(new Updater(world.ops(), world.config({ hook: (p) => { if (p === "after:place") throw new SimulatedCrash(p); } })).run(), SimulatedCrash);
  const pid = readUpdaterLock(world.home)!.pid;
  world.calls.length = 0;
  await new Updater(world.ops(), world.config({ probe: dead })).recover();
  assert.equal(world.calls[0], `forgetHold:${pid}`, "first of all");
});

test("recover refuses while the updater it names is still there", async () => {
  world = new World();
  await assert.rejects(new Updater(world.ops(), world.config({ hook: (p) => { if (p === "after:backup") throw new SimulatedCrash(p); } })).run(), SimulatedCrash);
  const alive: ProcessProbe = { alive: () => true, image: () => "node", startedAt: () => readUpdaterLock(world.home)!.startedAtMs };
  await assert.rejects(new Updater(world.ops(), world.config({ probe: alive })).recover(), /already running/);
});

test("a lock whose process number now belongs to another program, or began at another time, is a dead updater's", async () => {
  world = new World();
  await assert.rejects(new Updater(world.ops(), world.config({ hook: (p) => { if (p === "after:backup") throw new SimulatedCrash(p); } })).run(), SimulatedCrash);
  const { updaterIsAlive } = await import("../src/updates/files");
  const lock = readUpdaterLock(world.home)!;
  assert.equal(updaterIsAlive(lock, { alive: () => true, image: () => "node", startedAt: () => lock.startedAtMs }), true);
  assert.equal(updaterIsAlive(lock, { alive: () => true, image: () => "notepad.exe", startedAt: () => lock.startedAtMs }), false, "another program");
  assert.equal(updaterIsAlive(lock, { alive: () => true, image: () => "node", startedAt: () => lock.startedAtMs + 3_600_000 }), false, "began at another time");
  assert.equal(updaterIsAlive(lock, { alive: () => false, image: () => null, startedAt: () => null }), false, "gone");
  assert.equal(updaterIsAlive(lock, { alive: () => true, image: () => null, startedAt: () => null }), true, "when the system can't say, it is taken to be there");
  const old = { ...lock, heartbeatAt: "2020-01-01T00:00:00.000Z" };
  assert.equal(updaterIsAlive(old, { alive: () => true, image: () => "node", startedAt: () => lock.startedAtMs }), true, "the age of the file does not decide");
});

// ─── Files that are empty or torn ───────────────────────────────────────────────

for (const [file, text] of [
  [LOCK_FILE, ""],
  [LOCK_FILE, "{\"runId\": \"r1\", \"pi"],
  [JOURNAL_FILE, ""],
  [JOURNAL_FILE, "\u0000\u0000\u0000"],
  [HOLD_FILE, "not json at all"],
] as const) {
  test(`${file} that is ${text === "" ? "empty" : "damaged"} refuses an update, and is never read as "no update"`, async () => {
    world = new World();
    mkdirSync(path.dirname(fileIn(world.home, file)), { recursive: true });
    writeFileSync(fileIn(world.home, file), text);
    const result = await new Updater(world.ops(), world.config({ probe: dead })).run();
    assert.equal(result.outcome, "failed");
    assert.equal(result.exit, 1);
    assert.equal(result.refusals[0].code, "damaged");
    assert.match(result.result.summary, new RegExp(`${file.replace(".", "\\.")}.*(empty or damaged).*update --recover`));
    assert.equal(world.version(), "3.1.0");
    assert.deepEqual(world.calls.filter((c) => !["verified", "facts"].includes(c)), []);
    assert.equal(readFileSync(fileIn(world.home, file), "utf8"), text, "the damaged file is left as it is, for the person to look at");
  });
}

test("recover with an empty journal and no folder of an update beside the program: nothing was half-done, the unreadable files are taken away", async () => {
  world = new World();
  mkdirSync(path.dirname(fileIn(world.home, JOURNAL_FILE)), { recursive: true });
  writeFileSync(fileIn(world.home, JOURNAL_FILE), "");
  writeFileSync(fileIn(world.home, LOCK_FILE), "{");
  await assert.rejects(new Updater(world.ops(), world.config({ probe: dead })).recover(), (e: Error) => e instanceof NothingToRecover && /journal\.json/.test(e.message));
  assert.equal(existsSync(fileIn(world.home, JOURNAL_FILE)), false);
  assert.equal(existsSync(fileIn(world.home, LOCK_FILE)), false);
  assert.equal(world.version(), "3.1.0");
});

test("recover with a torn journal and the old program kept aside beside the install: it will not guess, changes nothing, and says what to do by hand", async () => {
  world = new World();
  mkdirSync(path.join(world.root, "app.previous-3.1.0"), { recursive: true });
  mkdirSync(path.dirname(fileIn(world.home, JOURNAL_FILE)), { recursive: true });
  writeFileSync(fileIn(world.home, JOURNAL_FILE), "{\"format\":1,\"runId\":\"r");
  await assert.rejects(new Updater(world.ops(), world.config({ probe: dead })).recover(), (e: Error) => e instanceof CannotRecover && /app\.previous-3\.1\.0.*teiresias restore/.test(e.message));
  assert.ok(existsSync(fileIn(world.home, JOURNAL_FILE)), "the file is left");
  assert.ok(existsSync(path.join(world.root, "app.previous-3.1.0")), "so is the folder");
  assert.equal(world.version(), "3.1.0");
  assert.deepEqual(world.calls, []);
});

test("recover with a damaged hold and a readable journal puts the update back and lets go of the hold", async () => {
  world = new World();
  await assert.rejects(new Updater(world.ops(), world.config({ hook: (p) => { if (p === "after:migrate") throw new SimulatedCrash(p); } })).run(), SimulatedCrash);
  writeFileSync(fileIn(world.home, HOLD_FILE), "");
  const recovered = await new Updater(world.ops(), world.config({ probe: dead })).recover();
  assert.equal(recovered.outcome, "put-back");
  assert.equal(existsSync(fileIn(world.home, HOLD_FILE)), false);
});

test("progress and journal files hold no secret and the progress file holds no path", async () => {
  world = new World();
  await new Updater(world.ops(), world.config()).run();
  const text = readFileSync(fileIn(world.home, "progress.json"), "utf8");
  assert.ok(!text.includes(world.root), "no path of this computer");
  assert.ok(!/password|secret|token|key/i.test(text));
});

test("the folders beside the install after a put-back are what they were before the update began", async () => {
  world = new World();
  const before = readdirSync(world.root).sort();
  world.fail.migrate = { ORRIN: pgError("could not create index") };
  await new Updater(world.ops(), world.config()).run();
  assert.deepEqual(readdirSync(world.root).sort(), before);
});

// ─── A put-back that failed leaves its mark, with or without the hold ───────────

test("a put-back that failed is not forgotten when the hold could not be written: the journal still refuses a start and an update", async () => {
  world = new World();
  world.fail.migrate = { ORRIN: pgError("could not create index") };
  world.fail.restore = new Error("pg_restore: error");
  const first = await new Updater(world.ops(), world.config()).run();
  assert.equal(first.outcome, "put-back-failed");
  // writeHold failed, or the hold was taken away: only the journal is left, and the lock was let go
  rmSync(fileIn(world.home, HOLD_FILE));
  assert.equal(readUpdaterLock(world.home), null);
  assert.equal(readJournal(world.home)!.phase, "putting-back");
  const { guardStart, releaseVersionOf } = await import("../src/updates/guard");
  const verdict = guardStart(world.layout, dead, releaseVersionOf, false, world.install);
  assert.equal(verdict.ok, false);
  assert.match((verdict as { message: string }).message, /stopped part-way.*update --recover/);
  world.fail = {};
  world.calls.length = 0;
  const again = await new Updater(world.ops(), world.config({ runId: "20261102T130000Z-eeee", probe: dead })).run();
  assert.equal(again.outcome, "failed");
  assert.equal(again.refusals[0].code, "interrupted");
  assert.deepEqual(world.calls.filter((c) => !["verified", "facts"].includes(c)), [], "nothing was done");
  // and recover ends it
  const recovered = await new Updater(world.ops(), world.config({ probe: dead })).recover();
  assert.equal(recovered.outcome, "put-back");
  assertBackToTheStart();
});

// ─── A journal that is missing, with the folders an update leaves ───────────────

test("no journal and the old program kept aside beside the install: a new update is refused, and recover says what it found instead of 'no update was under way'", async () => {
  world = new World();
  mkdirSync(path.join(world.root, "app.previous-3.1.0"), { recursive: true });
  const refused = await new Updater(world.ops(), world.config({ probe: dead })).run();
  assert.equal(refused.outcome, "failed");
  assert.equal(refused.refusals[0].code, "leftovers");
  assert.match(refused.result.summary, /app\.previous-3\.1\.0.*no update journal.*update --recover/);
  assertNothingWritten();
  await assert.rejects(new Updater(world.ops(), world.config({ probe: dead })).recover(), (e: Error) => e instanceof CannotRecover && /journal\.json\) is missing.*app\.previous-3\.1\.0.*teiresias restore/.test(e.message));
  assert.ok(existsSync(path.join(world.root, "app.previous-3.1.0")), "nothing was touched");
});

// ─── A restore that is part-way ─────────────────────────────────────────────────

test("a restore that fails after the first mind was swapped records that mind's old copy; the hold says so, and a recovery keeps what an earlier try left instead of dropping it", async () => {
  world = new World();
  world.fail.migrate = { ORRIN: pgError("could not create index") };
  world.failAfterSwapOf = "WREN";
  const first = await new Updater(world.ops(), world.config()).run();
  assert.equal(first.outcome, "put-back-failed");
  assert.deepEqual(readJournal(world.home)!.replaced, ["WREN"], "the swap was written down as it happened");
  assert.ok(world.replacedCopies.has("WREN"), "Wren's database as the failed update left it is kept");
  assert.match(first.result.summary, /kept beside the restored ones, under names ending _replaced/);
  assert.match(first.result.summary, /Nothing was deleted/);
  // the try again: the copy the first try left is not in the way, and not dropped
  world.failAfterSwapOf = null;
  world.fail = {};
  const recovered = await new Updater(world.ops(), world.config({ probe: dead })).recover();
  assert.equal(recovered.outcome, "put-back");
  assertBackToTheStart();
  assert.equal(world.keptCopies.length, 1, "kept, not dropped");
  assert.deepEqual(readJournal(world.home)!.keptCopies, world.keptCopies);
  assert.match(recovered.result.summary, new RegExp(`kept as ${world.keptCopies[0]}`));
  assert.match(recovered.result.summary, /yours to look at and drop/);
});

test("the updater dies between the two renames of a restore (the live database aside, the restored one not yet in its place): recover finishes it, and the old copy is kept", async () => {
  world = new World();
  world.fail.migrate = { ORRIN: pgError("could not create index") };
  world.crashBetweenRenames = "WREN";
  await assert.rejects(new Updater(world.ops(), world.config()).run(), SimulatedCrash);
  assert.equal(world.db.has("WREN"), false, "the live database is not there at this moment");
  assert.ok(world.replacedCopies.has("WREN"));
  const j = readJournal(world.home)!;
  assert.deepEqual(j.replaced, ["WREN"], "written down before the first rename");
  assert.ok(j.dbTouched.length > 0, "the restore is not finished, so it is done again");
  world.crashBetweenRenames = null;
  world.fail = {};
  const recovered = await new Updater(world.ops(), world.config({ probe: dead })).recover();
  assert.equal(recovered.outcome, "put-back");
  assertBackToTheStart();
  assert.equal(world.keptCopies.length, 1, "the copy the dead restore left is kept under its own name, not dropped");
  assert.match(recovered.result.summary, /kept as/);
});
