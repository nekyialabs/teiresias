// The parts the update is made of, one at a time: what is kept of a database's words, the archive (fetched, hashed, unpacked, checked), the
// reasons it is refused, when the house may start, where the updater is started from, and how the house was running.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, afterEach, beforeEach } from "node:test";

// @ts-expect-error plain JavaScript modules without type declarations
import { writeZip } from "../scripts/release/lib/zip.mjs";
import { ArchiveError, checkUnpacked, extractZip, fetchArchive, sha256File, unpackArchive, unsafeName } from "../src/updates/archive";
import { FeedError, type FeedArchive } from "../src/updates/feed";
import type { Location } from "../src/updates/fetch";
import {
  HOLD_FILE, JOURNAL_FILE, LOCK_FILE, damagedFiles, fileIn, inspectHold, inspectJournal, inspectUpdaterLock, readUpdaterLock, takeOverUpdaterLock, takeUpdaterLock, writeHold, writeJournal, writeWhole,
  type Journal, type UpdaterLock,
} from "../src/updates/files";
import { KEPT_MARK, WORDS as GUARD_WORDS, guardStart, isKept, markKept, previousDirs, recoverCommand, releaseVersionOf, settleUpdateFiles, updateLeftovers } from "../src/updates/guard";
import { askServerAbout, houseEnvironment, howIWasStarted, lastWords, serviceKindOf, serviceStart } from "../src/updates/house";
import { SENTENCES, neededBytes, refusalsOf, type Facts } from "../src/updates/refusals";
import { escapeSteps, updateTaskXml, updateTaskName, newRunId } from "../src/updates/runner";
import { failedDirOf, previousDirOf, stagingDirOf } from "../src/updates/apply";
import { scrub, scrubLine, wordsOf, logFileName, stamp, UpdateLog, lastLog } from "../src/updates/update-log";
import { changes, listNames, sizeWords, wordsFor } from "../src/updates/words";
import { resolveLayout } from "../src/install/paths";
import { canWriteBeside, freeBytesAt, migrationIdsIn, removeWhenFree } from "../src/updates/real-ops";
import { realProbe } from "../src/updates/probe";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "updates-parts-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const dbError = (message: string, fields: Record<string, string>): Error => Object.assign(new Error(message), fields);

// ─── What is kept of a database's words ─────────────────────────────────────────

test("a database's words: the message and the SQLSTATE and the names of the schema; never the value a mind wrote", () => {
  const SECRET = "the garden gate at seven";
  // a value in the message (class 22): the part before the colon is the error
  assert.equal(
    wordsOf(dbError(`invalid input syntax for type integer: "${SECRET}"`, { code: "22P02" })),
    "ERROR: invalid input syntax for type integer (the value is left out) [SQLSTATE 22P02]",
  );
  // a unique violation (class 23): the table and constraint are the schema's, the DETAIL holds the row
  const unique = wordsOf(dbError('duplicate key value violates unique constraint "entities_name_key"', { code: "23505", table: "entities", constraint: "entities_name_key", detail: `Key (name)=(${SECRET}) already exists.` }));
  assert.match(unique, /duplicate key value violates unique constraint "entities_name_key" \(table entities, constraint entities_name_key\) \[SQLSTATE 23505\]/);
  assert.ok(!unique.includes(SECRET));
  assert.match(unique, /DETAIL: left out/);
  // a failing row of a check
  const check = wordsOf(dbError('new row for relation "observations" violates check constraint "x"', { code: "23514", detail: `Failing row contains (1, ${SECRET}).` }));
  assert.ok(!check.includes(SECRET));
  // a syntax error or a missing object (class 42): the detail is the schema's own words and stays
  assert.match(wordsOf(dbError('relation "update_probe" already exists', { code: "42P07" })), /relation "update_probe" already exists \[SQLSTATE 42P07\]/);
  assert.match(wordsOf(dbError("could not create index", { code: "42P07", detail: "Table has duplicate keys in column 3.", hint: "Remove them first." })), /DETAIL: Table has duplicate keys in column 3\.\nHINT: Remove them first\./);
  // a message that quotes a value though its class is not 22
  assert.ok(!wordsOf(dbError(`invalid input value for enum mood: "${SECRET}"`, { code: "XX000" })).includes(SECRET));
});

test("the migration runner's own sentence is kept with its file name, and what follows is cleaned as a message", () => {
  const w = wordsOf(new Error('0005_x.sql failed and was rolled back: invalid input syntax for type integer: "a secret"'));
  assert.equal(w, "0005_x.sql failed and was rolled back: ERROR: invalid input syntax for type integer (the value is left out)");
  assert.equal(wordsOf(new Error("0005_x.sql failed and was rolled back: relation \"a\" already exists")), '0005_x.sql failed and was rolled back: ERROR: relation "a" already exists');
});

test("an operating system's words are the code, the call and the file's name (not its folder); anything else is its first line, cut", () => {
  assert.equal(wordsOf(Object.assign(new Error("EPERM: operation not permitted, rename"), { code: "EPERM", syscall: "rename", path: "C:\\Users\\x\\app" })), "EPERM: rename failed app");
  assert.equal(wordsOf(Object.assign(new Error("spawn x ENOENT"), { code: "ENOENT", syscall: "spawn x" })), "ENOENT: spawn x failed");
  assert.equal(wordsOf(new Error("line one\nline two with more")), "line one");
  assert.ok(wordsOf(new Error("x".repeat(5000))).length <= 600);
  assert.equal(wordsOf("not an error"), "an error that is not an Error");
  assert.ok(scrub({ message: "m".repeat(3000), code: "42601" }).length <= 600);
});

test("the log: a file named for the time and the two versions, a line a thing, and the last one is found", () => {
  assert.equal(logFileName(Date.parse("2026-11-02T10:15:30Z"), "3.1.0", "3.2.0"), "20261102T101530Z-3.1.0-to-3.2.0.log");
  assert.equal(stamp(Date.parse("2026-11-02T10:15:30.456Z")), "20261102T101530Z");
  const log = new UpdateLog(dir, Date.parse("2026-11-02T10:15:30Z"), "3.1.0", "3.2.0", () => Date.parse("2026-11-02T10:15:31Z"));
  log.line("backup", "begin: Backing up\nsecond line");
  const text = readFileSync(log.file, "utf8");
  assert.match(text, /^2026-11-02T10:15:31\.000Z backup {5}begin: Backing up\n {36}second line\n$/);
  new UpdateLog(dir, Date.parse("2026-11-03T10:00:00Z"), "3.2.0", "3.3.0").line("start", "later");
  assert.equal(lastLog(dir)?.name, "20261103T100000Z-3.2.0-to-3.3.0.log");
  assert.equal(lastLog(path.join(dir, "elsewhere")), null);
});

// ─── The words of the steps ─────────────────────────────────────────────────────

test("the steps' words follow the design, and say the truth about a house that was not running", () => {
  const c = { from: "3.1.0", to: "3.2.0", names: ["Wren", "Orrin"], mode: "background" as const, backup: "before-3.2.0" };
  assert.equal(wordsFor("backup", c).done, "Backed up Wren and Orrin");
  assert.equal(wordsFor("download", c).line, "Downloaded 3.2.0");
  assert.equal(wordsFor("database:ORRIN", c, "Orrin").failed, "Orrin's database refused its change");
  assert.equal(wordsFor("restart", c).line, "Restarted; Wren and Orrin answered");
  assert.equal(wordsFor("restore", c).line, "Restored both from before-3.2.0");
  assert.equal(wordsFor("restart-back", c).done, "Restarted on 3.1.0, and each mind answered");
  const none = { ...c, mode: "none" as const };
  assert.equal(wordsFor("pause", none).done, "Nothing was running, so there was nothing to pause");
  assert.equal(wordsFor("wake", none).done, "Stopped it again, as it was");
  assert.equal(wordsFor("restart", none).done, "Started it to check, and asked each mind to answer");
  assert.equal(listNames([]), "the minds");
  assert.equal(listNames(["a", "b", "c"]), "a, b and c");
  assert.equal(sizeWords(58 * 1024 ** 2), "58 MB");
  assert.equal(sizeWords(1.5 * 1024 ** 3), "1.5 GB");
  assert.equal(changes(1), "1 change");
  assert.equal(changes(2), "2 changes");
});

// ─── Step 1: the reasons ────────────────────────────────────────────────────────

const facts = (over: Partial<Facts> = {}): Facts => ({
  from: "3.1.0", to: "3.2.0", install: "release", updater: "none", held: false, house: "background", majorChanges: false, postgres: { cluster: 18, target: 18 },
  room: { needBytes: 1, freeBytes: 2 }, writableBeside: true, extraMigrations: [], health: { ok: true, problem: null }, systemService: false, ...over,
});

test("nothing in the way is no reasons; every reason ends by saying nothing was changed", () => {
  assert.deepEqual(refusalsOf(facts()), []);
  const all = refusalsOf(facts({
    install: "source", updater: "gone", held: true, majorChanges: true, postgres: { cluster: 18, target: 19 }, house: { busyWith: "a backup" }, writableBeside: false,
    room: { needBytes: 5 * 1024 ** 3, freeBytes: 1024 ** 3 }, extraMigrations: ["9003_a", "9004_b", "9005_c", "9006_d"], health: { ok: false, problem: "Orrin does not answer" }, systemService: true,
  }));
  assert.deepEqual(all.map((r) => r.code), ["source", "interrupted", "held", "major", "postgres-major", "busy", "system-service", "no-write", "no-room", "extra-migrations", "unhealthy"]);
  for (const r of all) assert.match(r.text, /Nothing was changed\./, r.code);
  assert.match(all.find((r) => r.code === "extra-migrations")!.text, /9003_a, 9004_b, 9005_c, and 1 more/);
  assert.match(all.find((r) => r.code === "no-room")!.text, /needs about 5\.0 GB free .* and there is 1\.0 GB/);
  // the page and the terminal say the terminal case in their own way
  assert.match(refusalsOf(facts({ house: "terminal" }), "page")[0].text, /can't be updated from here/);
  assert.match(refusalsOf(facts({ house: "terminal" }), "terminal")[0].text, /Stop it first \(Ctrl-C there\), then run `teiresias update`/);
  assert.equal(refusalsOf(facts({ house: "unknown" }))[0].code, "mode-unknown");
  assert.equal(refusalsOf(facts({ room: { needBytes: 1, freeBytes: null } }))[0].code, "no-room");
  assert.equal(refusalsOf(facts({ updater: "running" }))[0].text, SENTENCES.inProgress);
  assert.equal(refusalsOf(facts({ postgres: { cluster: null, target: 19 } })).length, 0, "a Postgres major that is not known is not a reason");
});

test("room: the download, the program and the backup, with a margin", () => {
  const MB = 1024 ** 2;
  const need = neededBytes({ archiveBytes: 100 * MB, installBytes: 400 * MB, databaseBytes: 50 * MB });
  assert.ok(need > 100 * MB + 400 * MB + 50 * MB, "with a margin");
  assert.ok(need < 1000 * MB);
  // the program unpacked is taken to be at least what the archive was, a few times over
  assert.ok(neededBytes({ archiveBytes: 100 * MB, installBytes: 0, databaseBytes: 0 }) >= 350 * MB);
});

// ─── The archive ────────────────────────────────────────────────────────────────

const sha = (b: Buffer | string): string => createHash("sha256").update(b).digest("hex");

function feedFolder(name: string, body: Buffer): { location: Location; archive: FeedArchive } {
  const feed = path.join(dir, "feed");
  mkdirSync(feed, { recursive: true });
  writeFileSync(path.join(feed, name), body);
  return { location: { kind: "folder", dir: feed, label: "the folder feed" }, archive: { name, url: name, sha256: sha(body), bytes: body.length } };
}

test("an archive from a folder feed is kept only if it is the size and the sha256 the signed list gives", async () => {
  const body = Buffer.from("an archive, in a manner of speaking");
  const { location, archive } = feedFolder("teiresias-3.2.0-linux-x64.tar.gz", body);
  const dest = path.join(dir, "stage", archive.name);
  const got = await fetchArchive(location, archive, dest);
  assert.equal(got.sha256, archive.sha256);
  assert.deepEqual(readFileSync(dest), body);
  // another checksum: dropped, and nothing is left
  const wrong = path.join(dir, "stage", "other");
  await assert.rejects(fetchArchive(location, { ...archive, sha256: sha("something else") }, wrong), (e: unknown) => e instanceof ArchiveError && e.code === "hash" && /checksum differs/.test(e.message));
  assert.equal(existsSync(wrong), false);
  // the list says it is smaller than it is
  await assert.rejects(fetchArchive(location, { ...archive, bytes: body.length - 3 }, wrong), (e: unknown) => e instanceof ArchiveError && e.code === "hash");
  assert.equal(existsSync(wrong), false);
  // the list says it is larger than it is
  await assert.rejects(fetchArchive(location, { ...archive, bytes: body.length + 3 }, wrong), (e: unknown) => e instanceof ArchiveError && e.code === "hash" && /size/.test(e.message));
  assert.equal(existsSync(wrong), false);
  // not in the folder
  await assert.rejects(fetchArchive(location, { ...archive, url: "missing.tar.gz" }, wrong), /not in the folder feed/);
  // an address that leads out of the folder is not read
  writeFileSync(path.join(dir, "outside.bin"), "x");
  await assert.rejects(fetchArchive(location, { ...archive, url: "../outside.bin" }, wrong), ArchiveError);
  // an archive larger than any release is not even fetched
  await assert.rejects(fetchArchive(location, { ...archive, bytes: 5 * 1024 ** 3 }, wrong), /larger than any release should be/);
});

test("an archive from an address: https only; a redirect is followed only to https; the bytes are hashed as they come", async () => {
  const body = Buffer.from("served over a socket".repeat(1000));
  const archive: FeedArchive = { name: "a.tar.gz", url: "", sha256: sha(body), bytes: body.length };
  const server: Server = createServer((request, response) => {
    if (request.url === "/hop") {
      response.writeHead(302, { Location: "/a.tar.gz" });
      response.end();
    } else if (request.url === "/a.tar.gz") {
      assert.equal(request.headers["user-agent"], "teiresias", "who is asking, as plainly as can be");
      assert.equal(request.headers.cookie, undefined);
      response.writeHead(200, { "Content-Length": String(body.length) });
      response.end(body);
    } else {
      response.writeHead(404);
      response.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  try {
    const location: Location = { kind: "folder", dir, label: "x" };
    // plain http is refused as the real thing sees it
    await assert.rejects(fetchArchive(location, { ...archive, url: `http://127.0.0.1:${port}/a.tar.gz` }, path.join(dir, "n")), /not https/);
    // a test widens the schemes to reach a server on this computer
    const io = { schemes: ["http:", "https:"] };
    const got = await fetchArchive(location, { ...archive, url: `http://127.0.0.1:${port}/hop` }, path.join(dir, "got"), io);
    assert.equal(got.bytes, body.length);
    await assert.rejects(fetchArchive(location, { ...archive, url: `http://127.0.0.1:${port}/nope` }, path.join(dir, "n2"), io), /answered 404/);
    await assert.rejects(fetchArchive(location, { ...archive, url: `http://user:pw@127.0.0.1:${port}/a.tar.gz` }, path.join(dir, "n3"), io), /carries a login/);
    assert.equal(existsSync(path.join(dir, "n2")), false);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("names in an archive: nothing outside the folder, no drive, no stream, no backslash", () => {
  for (const bad of ["../x", "a/../../x", "/etc/passwd", "C:/x", "a\\b", "x:y", "", "a/./..", "ok/../../no"]) assert.equal(unsafeName(bad), true, bad);
  for (const good of ["teiresias-3.2.0-windows-x64/runtime/node.exe", "a/b/c.txt", "a.b/c"]) assert.equal(unsafeName(good), false, good);
});

async function zipOf(entries: Array<{ name: string; data?: string; dir?: boolean }>): Promise<string> {
  const file = path.join(dir, `a-${entries.length}-${Math.random().toString(16).slice(2, 6)}.zip`);
  await writeZip(file, entries.map((e) => (e.dir ? { name: e.name, dir: true } : { name: e.name, data: Buffer.from(e.data ?? ""), mode: 0o644 })));
  return file;
}

test("a zip with a name that would land outside its folder unpacks nothing at all", async () => {
  const file = await zipOf([{ name: "top/ok.txt", data: "fine" }, { name: "top/../../escape.txt", data: "no" }]);
  const to = path.join(dir, "out");
  assert.throws(() => extractZip(file, to), (e: unknown) => e instanceof ArchiveError && /outside its folder/.test(e.message));
  assert.equal(existsSync(path.join(to, "top", "ok.txt")), false, "nothing was written before every name was looked at");
  assert.equal(existsSync(path.join(dir, "escape.txt")), false);
  const slashed = await zipOf([{ name: "C:/Windows/x.txt", data: "no" }]);
  assert.throws(() => extractZip(slashed, path.join(dir, "out2")), ArchiveError);
});

/** A release folder as the archive would hold it, packed as a zip. */
async function release(over: { version?: string; os?: string; arch?: string; damage?: boolean; noSums?: boolean; extraTop?: boolean; missing?: string } = {}): Promise<string> {
  const top = "teiresias-3.2.0-windows-x64";
  const files: Record<string, string> = {
    "release.json": JSON.stringify({ name: top, version: over.version ?? "3.2.0", os: over.os ?? "windows", arch: over.arch ?? "x64", postgres: "18.6" }),
    "dist/cli.mjs": "export {};",
    "runtime/node.exe": "n",
    "teiresias.cmd": "@echo off",
    "migrations/postgres/0001_baseline.sql": "select 1;",
  };
  if (over.missing) delete files[over.missing];
  const sums = Object.entries(files).map(([f, text]) => `${sha(text)}  ${f}`);
  if (over.damage) sums[1] = `${sha("another")}  dist/cli.mjs`;
  const entries = Object.entries(files).map(([f, data]) => ({ name: `${top}/${f}`, data }));
  if (!over.noSums) entries.push({ name: `${top}/SHA256SUMS`, data: `${sums.join("\n")}\n` });
  if (over.extraTop) entries.push({ name: "another/x.txt", data: "x" });
  return zipOf(entries);
}

test("an unpacked release is checked: one top folder, the layout, this system, this version, and every file against its own SHA256SUMS", async () => {
  const unpack = async (file: string): Promise<string> => {
    const to = path.join(dir, `u-${Math.random().toString(16).slice(2, 8)}`);
    await unpackArchive(file, to);
    return to;
  };
  const want = { platform: "windows-x64", version: "3.2.0" };
  const good = await checkUnpacked(await unpack(await release()), want);
  assert.equal(good.release.version, "3.2.0");
  assert.equal(good.files, 5);
  await assert.rejects(checkUnpacked(await unpack(await release({ extraTop: true })), want), /exactly one top folder/);
  await assert.rejects(checkUnpacked(await unpack(await release({ missing: "dist/cli.mjs" })), want), /does not have the layout/);
  await assert.rejects(checkUnpacked(await unpack(await release({ os: "linux" })), want), (e: unknown) => e instanceof ArchiveError && e.code === "wrong-system");
  await assert.rejects(checkUnpacked(await unpack(await release({ version: "3.2.1" })), want), /says it is 3\.2\.1, not the 3\.2\.0/);
  await assert.rejects(checkUnpacked(await unpack(await release({ damage: true })), want), (e: unknown) => e instanceof ArchiveError && e.code === "damaged" && /dist\/cli\.mjs differs/.test(e.message));
  await assert.rejects(checkUnpacked(await unpack(await release({ noSums: true })), want), /no SHA256SUMS of its own/);
  await assert.rejects(unpackArchive(path.join(dir, "x.rar"), path.join(dir, "o")), /neither a \.zip nor a \.tar\.gz/);
  const one = await release();
  assert.equal(await sha256File(one), sha(readFileSync(one)));
});

test("a link in an archive that leads outside its folder is refused", { skip: process.platform === "win32" ? "links need a privilege on Windows" : false }, async () => {
  const to = path.join(dir, "linked");
  await unpackArchive(await release(), to);
  symlinkSync(path.join(dir, "..", ".."), path.join(to, "teiresias-3.2.0-windows-x64", "escape"));
  await assert.rejects(checkUnpacked(to, { platform: "windows-x64", version: "3.2.0" }), /leads outside its folder/);
});

// ─── The files an update leaves ─────────────────────────────────────────────────

test("the updater's lock can be taken by one and not two; a lock is read back whole; a hold is one file", () => {
  const lock: UpdaterLock = { runId: "r1", pid: 1234, startedAtMs: 5, image: "node.exe", heartbeatAt: "2026-11-02T10:00:00.000Z", allowStart: false };
  assert.equal(takeUpdaterLock(dir, lock), true);
  assert.equal(takeUpdaterLock(dir, { ...lock, runId: "r2" }), false, "the second taker is refused");
  assert.deepEqual(readUpdaterLock(dir), lock);
  writeFileSync(fileIn(dir, LOCK_FILE), "{ half a file");
  assert.equal(readUpdaterLock(dir), null, "a lock that cannot be read is not one that can be used");
  assert.equal(inspectUpdaterLock(dir).state, "unreadable", "but it is not \"no lock\" either: it is there, and it cannot be understood");
  writeWhole(path.join(dir, "x", "y.json"), "{}");
  assert.equal(readFileSync(path.join(dir, "x", "y.json"), "utf8"), "{}");
  assert.deepEqual(readdirSync(path.join(dir, "x")), ["y.json"], "no temporary file is left beside it");
});

// ─── When the house may start ───────────────────────────────────────────────────

const journalAt = (layout: ReturnType<typeof resolveLayout>, phase: Journal["phase"], app: string): Journal => ({
  format: 1, runId: "r1", from: "3.1.0", to: "3.2.0", layout, installDir: app, previousDir: `${app}.previous-3.1.0`, stagingDir: `${app}.update-r1`, programDir: null,
  backupDir: null, backupName: null, mode: "background", swap: "none", dbTouched: [], phase, pausedAtMs: null, startedAtMs: 1, service: null, pgBin: null,
  notes: [], failedDir: null, newRan: false, replaced: [], backupDone: false, keptCopies: [],
});

test("a house starts when no update is under way; not into one that is running, one that stopped, or a hold", () => {
  const layout = resolveLayout({ TEIRESIAS_HOME: path.join(dir, "home") });
  const app = path.join(dir, "app");
  mkdirSync(app, { recursive: true });
  const alive = { alive: () => true, image: () => "node.exe", startedAt: () => null };
  const dead = { alive: () => false, image: () => null, startedAt: () => null };
  const lock: UpdaterLock = { runId: "r1", pid: 1234, startedAtMs: 5, image: "node.exe", heartbeatAt: "x", allowStart: false };
  assert.deepEqual(guardStart(layout, dead, releaseVersionOf), { ok: true });
  // running: refused until the updater says it is time
  takeUpdaterLock(layout.dataDir, lock);
  assert.deepEqual(guardStart(layout, alive, releaseVersionOf), { ok: false, message: GUARD_WORDS.running });
  writeWhole(fileIn(layout.dataDir, LOCK_FILE), JSON.stringify({ ...lock, allowStart: true }));
  assert.deepEqual(guardStart(layout, alive, releaseVersionOf), { ok: true });
  // gone and unfinished: refused with the command; gone and ended: the lock is a leftover and goes
  writeJournal(layout.dataDir, journalAt(layout, "swapped", app));
  const stopped = guardStart(layout, dead, releaseVersionOf);
  assert.equal(stopped.ok, false);
  assert.match((stopped as { message: string }).message, /An update stopped part-way \(its updater is gone\)/);
  assert.match((stopped as { message: string }).message, /run `teiresias update --recover`/);
  writeJournal(layout.dataDir, journalAt(layout, "ended", app));
  assert.deepEqual(guardStart(layout, dead, releaseVersionOf), { ok: true });
  assert.equal(existsSync(fileIn(layout.dataDir, LOCK_FILE)), false, "the leftover lock is taken away");
  // a hold
  writeHold(layout.dataDir, { at: "x", runId: "r1", from: "3.1.0", to: "3.2.0", backup: null, reason: "Run `teiresias update --recover`." });
  const held = guardStart(layout, dead, releaseVersionOf);
  assert.equal(held.ok, false);
  assert.match((held as { message: string }).message, /does not start into a half-finished state\. Run `teiresias update --recover`\./);
  assert.ok(existsSync(fileIn(layout.dataDir, HOLD_FILE)));
});

test("the command that finishes an update is the one that works from where the programs are", () => {
  const layout = resolveLayout({ TEIRESIAS_HOME: path.join(dir, "home") });
  const app = path.join(dir, "app");
  const previous = `${app}.previous-3.1.0`;
  mkdirSync(path.join(app, "dist"), { recursive: true });
  mkdirSync(previous, { recursive: true });
  writeFileSync(path.join(app, "dist", "cli.mjs"), "");
  writeFileSync(path.join(app, "release.json"), JSON.stringify({ version: "3.1.0" }));
  writeFileSync(path.join(previous, "teiresias"), "");
  writeFileSync(path.join(previous, "teiresias.cmd"), "");
  // the old program is still in its place: the plain command
  assert.equal(recoverCommand(layout, app, "3.1.0", previous, releaseVersionOf, false), "teiresias update --recover");
  // the new one is in its place: the old program's own launcher
  writeFileSync(path.join(app, "release.json"), JSON.stringify({ version: "3.2.0" }));
  assert.equal(recoverCommand(layout, app, "3.1.0", previous, releaseVersionOf, false), `"${path.join(previous, "teiresias")}" update --recover`);
  assert.equal(recoverCommand(layout, app, "3.1.0", previous, releaseVersionOf, true), `"${path.join(previous, "teiresias.cmd")}" update --recover`);
});

// ─── Where the updater runs, and how the house was running ──────────────────────

test("how a house was started: a service manager's marks, a terminal, or neither", () => {
  assert.equal(howIWasStarted({ INVOCATION_ID: "abc" }, false), "service", "systemd");
  assert.equal(howIWasStarted({ XPC_SERVICE_NAME: "org.teiresias.server" }, false), "service", "launchd, for our own job");
  assert.equal(howIWasStarted({ XPC_SERVICE_NAME: "application.com.apple.Terminal" }, true), "terminal", "not a job of ours");
  assert.equal(howIWasStarted({ TEIRESIAS_SUPERVISED: "1" }, true), "service", "the Windows supervisor");
  assert.equal(howIWasStarted({}, true), "terminal");
  assert.equal(howIWasStarted({}, false), "background");
});

test("a house started by the updater does not carry what only a service or the old program should hand on", () => {
  const env = houseEnvironment({ PATH: "p", TEIRESIAS_HOME: "h", TEIRESIAS_MIGRATIONS_DIR: "old/migrations", INVOCATION_ID: "x", TEIRESIAS_SUPERVISED: "1", XPC_SERVICE_NAME: "org.teiresias.server" });
  assert.deepEqual(env, { PATH: "p", TEIRESIAS_HOME: "h" });
});

test("starting the service: each system's own command; a system service for the whole computer is not started by this", () => {
  assert.deepEqual(serviceStart("linux-user", 1000), { command: "systemctl", args: ["--user", "start", "teiresias.service"] });
  assert.deepEqual(serviceStart("linux-system", 1000), { command: "systemctl", args: ["start", "teiresias.service"] });
  assert.deepEqual(serviceStart("macos", 502), { command: "launchctl", args: ["kickstart", "gui/502/org.teiresias.server"] });
  assert.deepEqual(serviceStart("windows", undefined), { command: "schtasks.exe", args: ["/Run", "/TN", "Teiresias"] });
  const has = (files: string[]) => (f: string): boolean => files.includes(f);
  assert.equal(serviceKindOf("linux", "/home/u", has(["/home/u/.config/systemd/user/teiresias.service"])), "linux-user");
  assert.equal(serviceKindOf("linux", "/home/u", has(["/etc/systemd/system/teiresias.service"])), "linux-system");
  assert.equal(serviceKindOf("linux", "/home/u", has([])), null);
  assert.equal(serviceKindOf("darwin", "/Users/u", has(["/Users/u/Library/LaunchAgents/org.teiresias.server.plist"])), "macos");
  assert.equal(serviceKindOf("win32", "C:\\Users\\u", has([])), "windows");
});

test("an updater outside a service's group: a unit of its own, a job of its own, a one-off task; each by the system's own command", () => {
  const words = ["/home/u/h/updates/runner-r1/cli.mjs", "update", "--run", "/home/u/h/updates/plan-r1.json"];
  const [unit] = escapeSteps("linux-user", "r1", "/home/u/h/updates/runner-r1/node", words, { taskFile: "" });
  assert.equal(unit.command, "systemd-run");
  assert.deepEqual(unit.args.slice(0, 4), ["--user", "--collect", "--quiet", "--unit=teiresias-update-r1"]);
  assert.deepEqual(unit.args.slice(4), ["/home/u/h/updates/runner-r1/node", ...words]);
  assert.deepEqual(escapeSteps("linux-system", "r1", "n", words, { taskFile: "" }), [], "nothing: that is the system service's, which this does not start");
  const [job] = escapeSteps("macos", "r1", "/n/node", words, { taskFile: "" });
  assert.deepEqual(job.args.slice(0, 4), ["submit", "-l", "org.teiresias.update.r1", "--"]);
  const [create, run] = escapeSteps("windows", "r1", "C:\\n\\node.exe", words, { taskFile: "C:\\t\\task.xml" });
  assert.deepEqual(create.args, ["/Create", "/TN", updateTaskName("r1"), "/XML", "C:\\t\\task.xml", "/F"]);
  assert.deepEqual(run.args, ["/Run", "/TN", updateTaskName("r1")]);
  const xml = updateTaskXml({ windowsUser: "PC\\maud", windowsDir: "C:\\Windows", node: "C:\\n\\node.exe", words: ["C:\\a b\\cli.mjs", "update", "--run", "C:\\p.json"] });
  assert.match(xml, /<Triggers \/>/, "it runs only when asked to, once");
  assert.match(xml, /<Command>C:\\Windows\\System32\\conhost\.exe<\/Command>/, "with no window");
  assert.match(xml, /<Arguments>--headless C:\\n\\node\.exe &quot;C:\\a b\\cli\.mjs&quot; update --run C:\\p\.json<\/Arguments>/);
  assert.match(xml, /<RunLevel>LeastPrivilege<\/RunLevel>/, "no more rights than the person has");
  assert.match(newRunId(Date.parse("2026-11-02T10:15:30Z")), /^20261102T101530Z-[0-9a-f]{1,4}$/);
});

test("where the old program is kept beside the install, and what is not taken", () => {
  assert.equal(previousDirOf("/opt/teiresias", "3.1.0", () => false), "/opt/teiresias.previous-3.1.0");
  const taken = new Set(["/opt/teiresias.previous-3.1.0", "/opt/teiresias.previous-3.1.0-2"]);
  assert.equal(previousDirOf("/opt/teiresias", "3.1.0", (d) => taken.has(d)), "/opt/teiresias.previous-3.1.0-3");
  assert.equal(stagingDirOf("/opt/teiresias", "r1"), "/opt/teiresias.update-r1");
});

// ─── What step 1 reads off the disk ─────────────────────────────────────────────

test("the migrations a program holds are its top-level .sql files, by name without the extension", () => {
  const app = path.join(dir, "app");
  mkdirSync(path.join(app, "migrations", "postgres", "down"), { recursive: true });
  for (const f of ["0002_b.sql", "0001_baseline.sql", "9003_house_notes.sql", "README.md"]) writeFileSync(path.join(app, "migrations", "postgres", f), "select 1;");
  writeFileSync(path.join(app, "migrations", "postgres", "down", "0002.down.sql"), "select 1;");
  assert.deepEqual(migrationIdsIn(app), ["0001_baseline", "0002_b", "9003_house_notes"]);
  assert.deepEqual(migrationIdsIn(path.join(dir, "nowhere")), []);
});

test("room and writability: a number for a folder that exists, none that cannot be told, and a folder beside the program that can or cannot be made", () => {
  const free = freeBytesAt(dir);
  assert.ok(free.free !== null && free.free > 0);
  assert.ok(free.device !== null);
  // a folder that does not exist yet is measured where it will be
  assert.equal(freeBytesAt(path.join(dir, "not", "made", "yet")).device, free.device);
  const app = path.join(dir, "beside", "app");
  mkdirSync(path.dirname(app), { recursive: true });
  assert.equal(canWriteBeside(app), true);
  assert.deepEqual(readdirSync(path.dirname(app)), [], "what was made to find out is taken away");
  assert.equal(canWriteBeside(path.join(dir, "no", "such", "parent", "app")), false);
});

test("the probe of a process answers for this one, and keeps the answer", () => {
  const probe = realProbe();
  assert.equal(probe.alive(process.pid), true);
  assert.equal(probe.alive(2_147_000_000), false);
  const first = probe.image(process.pid);
  assert.ok(first === null || /node/i.test(first), String(first));
  assert.equal(probe.image(process.pid), first, "the second answer is the first, kept");
  const began = probe.startedAt(process.pid);
  if (began !== null) assert.ok(Math.abs(began - (Date.now() - process.uptime() * 1000)) < 60_000, "when this process began, as the system says it");
});

test("a folder in use is removed once nothing holds it, by a program of its own", async () => {
  const gone = path.join(dir, "old-program");
  mkdirSync(path.join(gone, "runtime"), { recursive: true });
  writeFileSync(path.join(gone, "runtime", "x"), "x");
  assert.equal(removeWhenFree(gone), true);
  for (let i = 0; i < 20 && existsSync(gone); i++) await new Promise((r) => setTimeout(r, 500));
  assert.equal(existsSync(gone), false);
});

// ─── Files that are empty or torn are never "no update" ─────────────────────────

test("writing a file whole puts it on the disk before the rename (and the folder, where the system lets it be)", async () => {
  const { createRequire, syncBuiltinESMExports } = await import("node:module");
  const fs = createRequire(import.meta.url)("node:fs") as typeof import("node:fs");
  const { mock } = await import("node:test");
  const order: string[] = [];
  const realFsync = fs.fsyncSync;
  const realRename = fs.renameSync;
  mock.method(fs, "fsyncSync", (fd: number) => {
    order.push("fsync");
    return realFsync(fd);
  });
  mock.method(fs, "renameSync", (a: string, b: string) => {
    order.push("rename");
    return realRename(a, b);
  });
  syncBuiltinESMExports();
  try {
    writeWhole(path.join(dir, "whole.json"), "{}\n");
  } finally {
    mock.restoreAll();
    syncBuiltinESMExports();
  }
  assert.equal(order[0], "fsync", "the temporary file is synced first");
  assert.equal(order[1], "rename", "then it replaces the file");
  assert.equal(readFileSync(path.join(dir, "whole.json"), "utf8"), "{}\n");
});

test("a file of the update's that is absent, readable or unreadable is told apart, and an empty or torn one is unreadable, not absent", () => {
  assert.equal(inspectUpdaterLock(dir).state, "absent");
  assert.equal(inspectJournal(dir).state, "absent");
  assert.equal(inspectHold(dir).state, "absent");
  assert.deepEqual(damagedFiles(dir), []);
  mkdirSync(path.join(dir, "updates"), { recursive: true });
  writeFileSync(fileIn(dir, LOCK_FILE), "");
  writeFileSync(fileIn(dir, JOURNAL_FILE), "{\"format\":1,\"runId\":\"r");
  writeFileSync(fileIn(dir, HOLD_FILE), "\u0000\u0000\u0000\u0000");
  for (const r of [inspectUpdaterLock(dir), inspectJournal(dir), inspectHold(dir)]) assert.equal(r.state, "unreadable");
  assert.equal((inspectUpdaterLock(dir) as { why: string }).why, "it is empty");
  assert.deepEqual(damagedFiles(dir), [LOCK_FILE, JOURNAL_FILE, HOLD_FILE]);
  // JSON that is not what the file should be is unreadable too
  writeFileSync(fileIn(dir, LOCK_FILE), "[1,2]");
  assert.equal(inspectUpdaterLock(dir).state, "unreadable");
  writeFileSync(fileIn(dir, LOCK_FILE), JSON.stringify({ runId: "r", pid: 1, startedAtMs: 1 }));
  assert.equal(inspectUpdaterLock(dir).state, "ok");
});

for (const [file, text] of [
  [LOCK_FILE, ""], [LOCK_FILE, "{ \"runId\": \"r1\", \"pi"], [JOURNAL_FILE, ""], [JOURNAL_FILE, "\u0000\u0000"], [HOLD_FILE, ""], [HOLD_FILE, "<html>"],
] as const) {
  test(`the house does not start while ${file} is ${text === "" ? "empty" : "damaged"}: it says which file and what to run, and takes nothing away`, () => {
    const layout = resolveLayout({ TEIRESIAS_HOME: path.join(dir, "home") });
    const dead = { alive: () => false, image: () => null, startedAt: () => null };
    mkdirSync(path.join(layout.dataDir, "updates"), { recursive: true });
    writeFileSync(fileIn(layout.dataDir, file), text);
    const verdict = guardStart(layout, dead, releaseVersionOf);
    assert.equal(verdict.ok, false);
    const message = (verdict as { message: string }).message;
    assert.ok(message.includes(file), message);
    assert.match(message, /empty or damaged/);
    assert.match(message, /run `teiresias update --recover`/);
    assert.equal(readFileSync(fileIn(layout.dataDir, file), "utf8"), text, "the file is left for the person to look at");
  });
}

test("the old program an update that took keeps beside the install is not a leftover; one with no mark, or an unfinished journal, still is", () => {
  const layout = resolveLayout({ TEIRESIAS_HOME: path.join(dir, "home") });
  const app = path.join(dir, "app");
  mkdirSync(app, { recursive: true });
  const dead = { alive: () => false, image: () => null, startedAt: () => null };
  const kept = `${app}.previous-3.1.0`;
  mkdirSync(kept, { recursive: true });
  // not marked, and no journal: what an update that stopped part-way leaves
  assert.deepEqual(updateLeftovers(app), [path.basename(kept)]);
  assert.equal(guardStart(layout, dead, releaseVersionOf, false, app).ok, false);
  // marked as kept by an update that took: not a leftover, whatever the journal says or does not say
  assert.equal(markKept(kept, { from: "3.1.0", to: "3.2.0", at: "2026-11-14T10:00:00.000Z" }), true);
  assert.equal(isKept(kept), true);
  assert.deepEqual(updateLeftovers(app), []);
  assert.deepEqual(settleUpdateFiles(layout.dataDir, dead, app), { kind: "none" });
  assert.deepEqual(guardStart(layout, dead, releaseVersionOf, false, app), { ok: true });
  writeJournal(layout.dataDir, journalAt(layout, "finished", app));
  assert.deepEqual(guardStart(layout, dead, releaseVersionOf, false, app), { ok: true });
  // a later update that stopped part-way: its journal says so, mark or no mark, exactly as before
  writeJournal(layout.dataDir, journalAt(layout, "swapped", app));
  assert.equal(settleUpdateFiles(layout.dataDir, dead, app).kind, "interrupted");
  const refused = guardStart(layout, dead, releaseVersionOf, false, app);
  assert.equal(refused.ok, false);
  assert.match((refused as { message: string }).message, /An update stopped part-way/);
  // a marked folder beside an unmarked one: only the unmarked one is named
  rmSync(fileIn(layout.dataDir, JOURNAL_FILE));
  mkdirSync(`${app}.previous-3.2.0`, { recursive: true });
  assert.deepEqual(settleUpdateFiles(layout.dataDir, dead, app), { kind: "leftovers", names: [`${path.basename(app)}.previous-3.2.0`] });
  // a mark that was carried to another name (a folder swapped by hand) is not taken on trust
  writeFileSync(path.join(`${app}.previous-3.2.0`, KEPT_MARK), readFileSync(path.join(kept, KEPT_MARK)));
  assert.equal(isKept(`${app}.previous-3.2.0`), false);
  assert.deepEqual(previousDirs(app), [kept, `${app}.previous-3.2.0`]);
});

test("folders an update leaves beside the program, with no journal that can be read, refuse the start; with a journal, or when they are not an update's, they do not", () => {
  const layout = resolveLayout({ TEIRESIAS_HOME: path.join(dir, "home") });
  const app = path.join(dir, "app");
  mkdirSync(app, { recursive: true });
  const dead = { alive: () => false, image: () => null, startedAt: () => null };
  assert.deepEqual(guardStart(layout, dead, releaseVersionOf, false, app), { ok: true });
  mkdirSync(`${app}.backup-by-hand`, { recursive: true });
  mkdirSync(`${app}-notes`, { recursive: true });
  assert.deepEqual(updateLeftovers(app), [], "other folders are not an update's");
  assert.deepEqual(guardStart(layout, dead, releaseVersionOf, false, app), { ok: true });
  mkdirSync(`${app}.previous-3.1.0`, { recursive: true });
  mkdirSync(`${app}.update-20261102T100000Z-ab12`, { recursive: true });
  assert.deepEqual(updateLeftovers(app), [`${path.basename(app)}.previous-3.1.0`, `${path.basename(app)}.update-20261102T100000Z-ab12`]);
  const refused = guardStart(layout, dead, releaseVersionOf, false, app);
  assert.equal(refused.ok, false);
  assert.match((refused as { message: string }).message, /app\.previous-3\.1\.0, app\.update-20261102T100000Z-ab12/);
  assert.match((refused as { message: string }).message, /run `teiresias update --recover`/);
  // with a journal that says the update finished, they are an update's remains (the staging being removed; the old program kept), and the start goes on
  writeJournal(layout.dataDir, journalAt(layout, "finished", app));
  assert.deepEqual(guardStart(layout, dead, releaseVersionOf, false, app), { ok: true });
});

test("what the update's files say: nothing, an updater there, one that stopped part-way, or files that cannot be understood; a leftover lock goes", () => {
  const layout = resolveLayout({ TEIRESIAS_HOME: path.join(dir, "home") });
  const home = layout.dataDir;
  const app = path.join(dir, "app");
  const alive = { alive: () => true, image: () => "node.exe", startedAt: () => null };
  const dead = { alive: () => false, image: () => null, startedAt: () => null };
  const lock: UpdaterLock = { runId: "r1", pid: 1234, startedAtMs: 5, image: "node.exe", heartbeatAt: "x", allowStart: false };
  assert.deepEqual(settleUpdateFiles(home, dead), { kind: "none" });
  takeUpdaterLock(home, lock);
  assert.equal(settleUpdateFiles(home, alive).kind, "running");
  // gone, and no journal: a leftover
  assert.deepEqual(settleUpdateFiles(home, dead), { kind: "none" });
  assert.equal(existsSync(fileIn(home, LOCK_FILE)), false);
  // gone, and the journal says it finished or ended: a leftover
  for (const phase of ["finished", "ended"] as const) {
    takeUpdaterLock(home, lock);
    writeJournal(home, journalAt(layout, phase, app));
    assert.deepEqual(settleUpdateFiles(home, dead), { kind: "none" }, phase);
    assert.equal(existsSync(fileIn(home, LOCK_FILE)), false);
  }
  // gone, and unfinished: not a leftover
  takeUpdaterLock(home, lock);
  writeJournal(home, journalAt(layout, "migrated", app));
  const stopped = settleUpdateFiles(home, dead);
  assert.equal(stopped.kind, "interrupted");
  assert.ok(existsSync(fileIn(home, LOCK_FILE)), "left for the recovery");
  // damaged files are said before anything
  writeFileSync(fileIn(home, HOLD_FILE), "");
  assert.deepEqual(settleUpdateFiles(home, dead), { kind: "damaged", files: [HOLD_FILE] });
});

test("a dead updater's lock is taken over in one step; two that try at once, or a lock that changed since it was judged, get false", () => {
  const mine: UpdaterLock = { runId: "mine", pid: 99, startedAtMs: 9, image: "node", heartbeatAt: "x", allowStart: false };
  const dead: UpdaterLock = { runId: "dead", pid: 1234, startedAtMs: 5, image: "node", heartbeatAt: "x", allowStart: true };
  // none there: taken
  assert.equal(takeOverUpdaterLock(dir, mine, { state: "absent" }), true);
  rmSync(fileIn(dir, LOCK_FILE));
  // a dead one's: replaced, never absent
  takeUpdaterLock(dir, dead);
  assert.equal(takeOverUpdaterLock(dir, mine, { state: "ok", value: dead }), true);
  assert.equal(readUpdaterLock(dir)?.runId, "mine");
  assert.equal(existsSync(fileIn(dir, "update.lock.takeover")), false, "the marker is let go");
  // changed since it was judged: not taken
  assert.equal(takeOverUpdaterLock(dir, { ...mine, runId: "other" }, { state: "ok", value: dead }), false);
  assert.equal(readUpdaterLock(dir)?.runId, "mine");
  // an unreadable one: replaced
  writeFileSync(fileIn(dir, LOCK_FILE), "");
  assert.equal(takeOverUpdaterLock(dir, { ...mine, runId: "again" }, { state: "unreadable", why: "it is empty" }), true);
  assert.equal(readUpdaterLock(dir)?.runId, "again");
  // two at once: the marker is only one's
  writeFileSync(fileIn(dir, "update.lock.takeover"), `${Date.now()}\n`);
  assert.equal(takeOverUpdaterLock(dir, { ...mine, runId: "late" }, { state: "ok", value: readUpdaterLock(dir)! }), false);
  assert.equal(readUpdaterLock(dir)?.runId, "again");
  // a marker that was left by a takeover that died is not for ever
  const old = new Date(Date.now() - 10 * 60_000);
  utimesSync(fileIn(dir, "update.lock.takeover"), old, old);
  assert.equal(takeOverUpdaterLock(dir, { ...mine, runId: "later" }, { state: "ok", value: readUpdaterLock(dir)! }), true);
  assert.equal(readUpdaterLock(dir)?.runId, "later");
});

test("the new program goes aside under a free name: a folder already named for a failed update is not taken for it", () => {
  assert.equal(failedDirOf("/opt/teiresias", "3.2.0", () => false), "/opt/teiresias.failed-3.2.0");
  const taken = new Set(["/opt/teiresias.failed-3.2.0", "/opt/teiresias.failed-3.2.0-2"]);
  assert.equal(failedDirOf("/opt/teiresias", "3.2.0", (d) => taken.has(d)), "/opt/teiresias.failed-3.2.0-3");
});

// ─── Asking each mind, and what the house says ──────────────────────────────────

test("a mind that could not be asked is not a mind that answered: no admin key, no port, a refusal, an unavailable mind, no answer", async () => {
  const ok = (async () => new Response(JSON.stringify({ status: "available" }), { status: 200 })) as unknown as typeof fetch;
  assert.equal(await askServerAbout(8797, "key", "WREN", ok), null);
  assert.match((await askServerAbout(8797, undefined, "WREN", ok)) ?? "", /no admin key in the house's settings/);
  assert.match((await askServerAbout(undefined, "key", "WREN", ok)) ?? "", /no port/);
  assert.match((await askServerAbout(8797, "key", "WREN", (async () => new Response("no", { status: 401 })) as unknown as typeof fetch)) ?? "", /answered 401/);
  assert.match((await askServerAbout(8797, "key", "WREN", (async () => new Response(JSON.stringify({ status: "unavailable" }), { status: 200 })) as unknown as typeof fetch)) ?? "", /not serving it/);
  assert.match((await askServerAbout(8797, "key", "WREN", (async () => { throw new Error("ECONNREFUSED"); }) as unknown as typeof fetch)) ?? "", /did not answer/);
});

test("the house's last words are cleaned like a database's: a quoted value is left out, and the line is cut", () => {
  assert.equal(scrubLine("invalid input syntax for type integer: \"the garden gate\""), "invalid input syntax for type integer (the value is left out)");
  assert.equal(scrubLine("Error: could not read memory 'Wren wrote this' in /home/x"), "Error: could not read memory (left out) in /home/x");
  assert.equal(scrubLine("a ".repeat(300)).length, 200);
  const out = path.join(dir, "house.log");
  writeFileSync(out, "starting\nCannot parse observation \"SENTINEL words a mind wrote\": unexpected token\n");
  const said = lastWords(out);
  assert.ok(!said.includes("SENTINEL"), said);
  assert.match(said, /Cannot parse observation \(left out\)/);
  assert.equal(lastWords(path.join(dir, "nothing.log")), "it said nothing");
});

test("settling the update's files: a journal that did not end with no lock is an update that stopped; a read for the page leaves a leftover lock alone; folders with no journal are said", () => {
  const layout = resolveLayout({ TEIRESIAS_HOME: path.join(dir, "home") });
  const home = layout.dataDir;
  const app = path.join(dir, "app");
  mkdirSync(app, { recursive: true });
  const dead = { alive: () => false, image: () => null, startedAt: () => null };
  const lock: UpdaterLock = { runId: "r1", pid: 1234, startedAtMs: 5, image: "node.exe", heartbeatAt: "x", allowStart: false };
  // no lock, a journal whose update was putting back (a put-back that failed leaves exactly this): not a start
  writeJournal(home, journalAt(layout, "putting-back", app));
  assert.equal(settleUpdateFiles(home, dead).kind, "interrupted");
  writeJournal(home, journalAt(layout, "ended", app));
  assert.equal(settleUpdateFiles(home, dead).kind, "none");
  // a leftover lock is left where it is by a read that is only looking (the page), and taken away by one that acts
  takeUpdaterLock(home, lock);
  assert.equal(settleUpdateFiles(home, dead, null, false).kind, "none");
  assert.ok(existsSync(fileIn(home, LOCK_FILE)), "a look does not delete a lock");
  assert.equal(settleUpdateFiles(home, dead).kind, "none");
  assert.equal(existsSync(fileIn(home, LOCK_FILE)), false);
  // folders and no journal at all
  rmSync(fileIn(home, JOURNAL_FILE));
  mkdirSync(`${app}.previous-3.1.0`, { recursive: true });
  assert.deepEqual(settleUpdateFiles(home, dead, app), { kind: "leftovers", names: [`${path.basename(app)}.previous-3.1.0`] });
  assert.equal(settleUpdateFiles(home, dead).kind, "none", "without the install folder to look beside, nothing is said");
  assert.match((guardStart(layout, dead, releaseVersionOf, false, app) as { message: string }).message, /journal\.json is missing, not damaged/);
});

test("what the Update page follows says the updater's lock is damaged when it is, and not 'no updater'", async () => {
  const { Updates } = await import("../src/updates/updates");
  const u = new Updates({ dir, appRoot: dir, version: "3.1.0", env: {}, defaultFeed: "", isRelease: () => true, now: () => Date.now() });
  assert.equal(u.progress()!.updater, "none");
  mkdirSync(path.join(dir, "updates"), { recursive: true });
  writeFileSync(fileIn(dir, LOCK_FILE), "");
  assert.equal(u.progress()!.updater, "damaged");
  writeFileSync(fileIn(dir, LOCK_FILE), JSON.stringify({ runId: "r", pid: 2_147_000_000, startedAtMs: 1, image: "node", heartbeatAt: "x", allowStart: false }));
  assert.equal(u.progress()!.updater, "gone");
});

test("a file of the update's is never written in place: a rename that cannot be done throws and leaves the old file; only the progress file asks for the last resort", async () => {
  const { createRequire, syncBuiltinESMExports } = await import("node:module");
  const { mock } = await import("node:test");
  const fs = createRequire(import.meta.url)("node:fs") as typeof import("node:fs");
  const file = path.join(dir, "j.json");
  writeFileSync(file, "old");
  mock.method(fs, "renameSync", () => {
    throw Object.assign(new Error("cross-device"), { code: "EXDEV" });
  });
  syncBuiltinESMExports();
  try {
    assert.throws(() => writeWhole(file, "new"), /cross-device/);
    assert.equal(readFileSync(file, "utf8"), "old", "the file is not torn");
    assert.deepEqual(readdirSync(dir).filter((n) => n.endsWith(".tmp")), [], "no temporary file is left");
    writeWhole(file, "progress", { inPlaceIfHeld: true });
    assert.equal(readFileSync(file, "utf8"), "progress", "a file whose torn copy harms nothing may be written where it is");
  } finally {
    mock.restoreAll();
    syncBuiltinESMExports();
  }
});

after(() => undefined);
void FeedError;
