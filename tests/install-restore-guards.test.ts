// What a restore will not do, and what it does when it fails: none of this needs a Postgres. The bundle is a stand-in
// whose programs do not exist, so any step that would really start Postgres fails, which is what the failure tests use.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";

import { MANIFEST_FILE, isAllowedBackupPath, readManifest } from "../src/install/backup";
import { layoutAt } from "../src/install/paths";
import type { PgBundle } from "../src/install/postgres";
import { asidePath, runRestore, unlistedFiles, majorOf } from "../src/install/restore";
import { isUnsafeHome } from "../src/install/setup";
import { STATE_FORMAT, writeState } from "../src/install/state";
import type { InstallContext } from "../src/install/target";
import { makeFakeBackup } from "./helpers/fake-backup";

const roots: string[] = [];
const scratch = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), "teiresias-rg-"));
  roots.push(dir);
  return dir;
};
after(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

const bundleOf = (major: number): PgBundle => ({
  binDir: path.join(tmpdir(), "no-such-postgres", "bin"),
  version: `${major}.6`,
  major,
  pgvector: "0.8.7",
  program: (name) => path.join(tmpdir(), "no-such-postgres", "bin", `${name}-does-not-exist`),
});

function contextAt(home: string, major = 18): { ctx: InstallContext; said: string[] } {
  const said: string[] = [];
  const layout = layoutAt(path, home, path.join(home, "config"), true);
  return { ctx: { layout, bundle: bundleOf(major), appRoot: null, log: (line) => said.push(line) }, said };
}

/** A home that is set up (as far as inspectHome can tell) with a settings file of its own. */
function makeOldHome(home: string): void {
  mkdirSync(path.join(home, "config"), { recursive: true });
  writeFileSync(path.join(home, "config", "teiresias.env"), "BASE_MIND_SLUG=WREN\nOLD=settings\n");
  writeFileSync(path.join(home, "house.json"), '{"old":true}\n');
  writeState(path.join(home, "install.json"), {
    format: STATE_FORMAT, createdAt: "2026-10-01T00:00:00.000Z", initialized: true, pgPort: 54400, serverPort: 8797, baseSlug: "X", pgVersion: "18.6",
  });
}

test("restore --force: a folder that holds something else is refused, and nothing in it is touched or moved", async () => {
  const { dir } = makeFakeBackup(roots);
  const home = scratch();
  writeFileSync(path.join(home, "holiday-photos.txt"), "mine");
  mkdirSync(path.join(home, "documents"));
  writeFileSync(path.join(home, "documents", "tax.txt"), "also mine");
  const { ctx } = contextAt(home);
  await assert.rejects(runRestore(ctx, dir, { force: true }), /not a Teiresias home/);
  assert.deepEqual(readdirSync(home).sort(), ["documents", "holiday-photos.txt"]);
  assert.equal(readFileSync(path.join(home, "documents", "tax.txt"), "utf8"), "also mine");
  assert.deepEqual(readdirSync(path.dirname(home)).filter((n) => n.includes("before-restore")), []);
});

test("restore: a folder that is the person's own home, holds it, or is the top of a drive is never the target", async () => {
  const { dir } = makeFakeBackup(roots);
  const userHome = os.homedir();
  for (const target of [userHome, path.dirname(userHome), path.parse(userHome).root]) {
    const { ctx } = contextAt(target);
    await assert.rejects(runRestore(ctx, dir, { force: true }), /your own home folder, or holds it, or is the top of a drive/, target);
  }
});

test("unsafe homes: the user's folder, its ancestors and a drive root are unsafe; a folder inside it, or beside it, is not", () => {
  assert.equal(isUnsafeHome("/home/ada", "/home/ada", path.posix), true);
  assert.equal(isUnsafeHome("/home", "/home/ada", path.posix), true);
  assert.equal(isUnsafeHome("/", "/home/ada", path.posix), true);
  assert.equal(isUnsafeHome("/home/ada/.local/share/teiresias", "/home/ada", path.posix), false);
  assert.equal(isUnsafeHome("/srv/teiresias", "/home/ada", path.posix), false);
  assert.equal(isUnsafeHome("C:\\Users\\ada", "C:\\Users\\ada", path.win32), true);
  assert.equal(isUnsafeHome("c:\\users", "C:\\Users\\Ada", path.win32), true, "case does not matter on Windows");
  assert.equal(isUnsafeHome("C:\\", "C:\\Users\\ada", path.win32), true);
  assert.equal(isUnsafeHome("C:\\Users\\ada\\AppData\\Local\\Teiresias", "C:\\Users\\ada", path.win32), false);
  assert.equal(isUnsafeHome("D:\\Teiresias", "C:\\Users\\ada", path.win32), false);
});

test("restore: a backup taken with a newer Postgres than the installed one is refused in plain words, before anything is moved", async () => {
  const { dir } = makeFakeBackup(roots, { postgres: "19.1" });
  const home = scratch();
  makeOldHome(home);
  const { ctx } = contextAt(home, 18);
  await assert.rejects(runRestore(ctx, dir, { force: true }), /taken with Postgres 19\.1.*is 18\.6.*newer Teiresias/);
  assert.equal(readFileSync(path.join(home, "house.json"), "utf8"), '{"old":true}\n');
  assert.equal(majorOf("18.6"), 18);
  assert.equal(majorOf(null), null);
});

test("restore: a file in the backup that its manifest does not list stops the restore", async () => {
  const { dir, manifest } = makeFakeBackup(roots);
  mkdirSync(path.join(dir, "data", "images"), { recursive: true });
  writeFileSync(path.join(dir, "data", "images", "planted.png"), "x");
  assert.deepEqual(unlistedFiles(dir, manifest), ["data/images/planted.png"]);
  const home = path.join(scratch(), "home");
  const { ctx } = contextAt(home);
  await assert.rejects(runRestore(ctx, dir), /does not list \(data\/images\/planted\.png\)/);
  assert.equal(existsSync(home), false, "nothing was made");
});

test("a manifest can name only the places a backup holds: not the cluster, not install.json, not outside the home", () => {
  for (const bad of ["data/install.json", "data/pg/data/PG_VERSION", "data/instance.lock", "config/other.env", "elsewhere/x", "data/images/", "data/house.json.bak"]) {
    assert.equal(isAllowedBackupPath(bad, "file"), false, bad);
  }
  for (const good of ["data/house.json", "data/minds.json", "data/audit.log", "data/images/wren/a.png", "config/teiresias.env"]) {
    assert.equal(isAllowedBackupPath(good, "file"), true, good);
  }
  assert.equal(isAllowedBackupPath("db/mind_wren.dump", "mind"), true);
  assert.equal(isAllowedBackupPath("db/../x.dump", "mind"), false);
  assert.equal(isAllowedBackupPath("data/house.json", "mind"), false);
});

test("restore: a manifest that lists install.json is refused when it is read", () => {
  const { dir, manifest } = makeFakeBackup(roots);
  const bad = { ...manifest, files: [...manifest.files, { path: "data/install.json", bytes: 1, sha256: "0".repeat(64) }] };
  writeFileSync(path.join(dir, MANIFEST_FILE), JSON.stringify(bad));
  assert.throws(() => readManifest(dir), /lists data\/install\.json/);
});

test("the manifest names each mind by what it is called as well as by its short name; an older one falls back to the short name", () => {
  const { dir, manifest } = makeFakeBackup(roots, { label: "the first mind" });
  assert.equal(readManifest(dir).minds[0].label, "the first mind");
  const older = { ...manifest, minds: [{ ...manifest.minds[0], label: undefined }] };
  writeFileSync(path.join(dir, MANIFEST_FILE), JSON.stringify(older));
  assert.equal(readManifest(dir).minds[0].label, "WREN");
});

test("a restore that fails after --force moved the old home aside puts the old home back, whole, and says where the rest is", async () => {
  const { dir } = makeFakeBackup(roots);
  const parent = scratch();
  const home = path.join(parent, "home");
  makeOldHome(home);
  const { ctx, said } = contextAt(home);
  // The stand-in bundle has no initdb, so the restore fails once it gets as far as making a database.
  await assert.rejects(runRestore(ctx, dir, { force: true }), (error: Error) => {
    assert.match(error.message, /initdb\S* could not be run|could not be run/);
    assert.match(error.message, /home that was here before has been put back exactly as it was/);
    assert.match(error.message, /failed-restore/);
    return true;
  });
  assert.equal(readFileSync(path.join(home, "house.json"), "utf8"), '{"old":true}\n', "the old home is back");
  assert.equal(readFileSync(path.join(home, "config", "teiresias.env"), "utf8"), "BASE_MIND_SLUG=WREN\nOLD=settings\n");
  const names = readdirSync(parent);
  assert.equal(names.filter((n) => n.startsWith("home.failed-restore-")).length, 1, "what the restore made is beside it");
  assert.equal(names.filter((n) => n.startsWith("home.before-restore-")).length, 0, "and nothing is left aside");
  assert.ok(said.includes("Moved the existing home aside."));
});

test("a restore that fails into a folder that was empty says that what it made is left, marked not finished, and not to --force blindly", async () => {
  const { dir } = makeFakeBackup(roots);
  const home = path.join(scratch(), "home");
  const { ctx } = contextAt(home);
  await assert.rejects(runRestore(ctx, dir), (error: Error) => {
    assert.match(error.message, /There was no home here before/);
    assert.match(error.message, /delete that folder, or restore into another one/);
    assert.doesNotMatch(error.message, /--force/);
    return true;
  });
  assert.equal(JSON.parse(readFileSync(path.join(home, "install.json"), "utf8")).initialized, false);
});

test("restore --force: a postmaster.pid in the old home whose number is another program's is cleared, not trusted, and the move goes ahead", async () => {
  const { dir } = makeFakeBackup(roots);
  const parent = scratch();
  const home = path.join(parent, "home");
  makeOldHome(home);
  mkdirSync(path.join(home, "pg", "data"), { recursive: true });
  // This test process is a live program that is not Postgres.
  writeFileSync(path.join(home, "pg", "data", "postmaster.pid"), `${process.pid}\nC:/gone\n1\n54400\n\n\n\n\n`);
  const { ctx, said } = contextAt(home);
  await assert.rejects(runRestore(ctx, dir, { force: true }), /put back exactly as it was/);
  assert.ok(said.includes("Moved the existing home aside."), "the old home was moved: the pid file did not stop it");
  assert.equal(existsSync(path.join(home, "pg", "data", "postmaster.pid")), false, "and the stale file was cleared, not acted on");
  assert.equal(readFileSync(path.join(home, "house.json"), "utf8"), '{"old":true}\n');
});

test("unsafe homes: the profile under its short (8.3) name, or through a link, is still the profile", async (t) => {
  const userHome = os.homedir();
  // A link to the profile (a junction on Windows, which needs no privilege; a symlink elsewhere).
  const aside = scratch();
  const link = path.join(aside, "my-profile");
  symlinkSync(userHome, link, process.platform === "win32" ? "junction" : "dir");
  assert.equal(isUnsafeHome(link), true, "a link to the profile is the profile");
  assert.equal(isUnsafeHome(path.join(link, "Teiresias")), false, "a folder inside it is not");

  if (process.platform !== "win32") return t.skip("short names are a Windows thing");
  const { askForShortPath } = await import("../src/install/winpath");
  const short = await askForShortPath(userHome);
  const shortParent = await askForShortPath(path.dirname(userHome));
  if (!short || !shortParent) return t.skip("this volume keeps no short names");
  assert.equal(isUnsafeHome(short), true, `${short} is the profile`);
  assert.equal(isUnsafeHome(shortParent), true, `${shortParent} holds the profile`);
  assert.equal(isUnsafeHome(path.join(short, "AppData", "Local", "Teiresias")), false);
});

test("restore: a folder given by the profile's short name is refused like the profile itself", async (t) => {
  if (process.platform !== "win32") return t.skip("short names are a Windows thing");
  const { askForShortPath } = await import("../src/install/winpath");
  const short = await askForShortPath(os.homedir());
  if (!short) return t.skip("this volume keeps no short names");
  const { dir } = makeFakeBackup(roots);
  const { ctx } = contextAt(short);
  await assert.rejects(runRestore(ctx, dir, { force: true }), /your own home folder, or holds it, or is the top of a drive/);
});

test("a restore whose moves fail half-way (the settings folder, kept apart from the data on Linux, cannot be moved) puts the home back", async () => {
  const { dir } = makeFakeBackup(roots);
  const parent = scratch();
  const home = path.join(parent, "home");
  const configDir = path.join(parent, "home-config");
  const stamp = new Date("2026-10-31T18:15:00Z");
  // The old home, with its settings in a folder of their own.
  mkdirSync(home, { recursive: true });
  mkdirSync(configDir, { recursive: true });
  writeFileSync(path.join(configDir, "teiresias.env"), "BASE_MIND_SLUG=WREN\nOLD=settings\n");
  writeFileSync(path.join(home, "house.json"), '{"old":true}\n');
  writeState(path.join(home, "install.json"), {
    format: STATE_FORMAT, createdAt: "2026-10-01T00:00:00.000Z", initialized: true, pgPort: 54400, serverPort: 8797, baseSlug: "X", pgVersion: "18.6",
  });
  // Something already sits where the settings folder would be moved to, so that move fails after the home's succeeded.
  const blocked = asidePath(configDir, stamp);
  mkdirSync(blocked, { recursive: true });
  writeFileSync(path.join(blocked, "in-the-way.txt"), "x");
  const said: string[] = [];
  const layout = layoutAt(path, home, configDir, true);
  const ctx: InstallContext = { layout, bundle: bundleOf(18), appRoot: null, log: (line) => said.push(line) };
  await assert.rejects(runRestore(ctx, dir, { force: true, now: () => stamp }), (error: Error) => {
    assert.match(error.message, /put back exactly as it was/);
    return true;
  });
  assert.equal(readFileSync(path.join(home, "house.json"), "utf8"), '{"old":true}\n', "the home that had been moved is back");
  assert.equal(readFileSync(path.join(configDir, "teiresias.env"), "utf8"), "BASE_MIND_SLUG=WREN\nOLD=settings\n");
  assert.equal(readdirSync(parent).filter((n) => n.startsWith("home.before-restore-")).length, 0, "nothing is left aside");
});

test("a restore refuses a backup folder with anything at the top that the manifest does not vouch for, and any link inside it", () => {
  const { dir, manifest } = makeFakeBackup(roots);
  assert.deepEqual(unlistedFiles(dir, manifest), []);
  writeFileSync(path.join(dir, "README.txt"), "hello");
  mkdirSync(path.join(dir, "extra"));
  assert.deepEqual(unlistedFiles(dir, manifest).sort(), ["README.txt", "extra"]);
  rmSync(path.join(dir, "README.txt"));
  rmSync(path.join(dir, "extra"), { recursive: true });
  const target = scratch();
  symlinkSync(target, path.join(dir, "data", "images"), process.platform === "win32" ? "junction" : "dir");
  assert.deepEqual(unlistedFiles(dir, manifest), ["data/images"], "a link inside data/ is an extra, followed or not");
});
