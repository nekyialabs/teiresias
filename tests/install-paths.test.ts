// Where an installed Teiresias keeps things, per OS, and where its Postgres bundle is found.
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import { resolveLayout, findBundle, pgProgram } from "../src/install/paths";
import { findAppRoot } from "../src/cli/app-root";

test("paths: Windows keeps the data in %LOCALAPPDATA%\\Teiresias and the config in its config folder", () => {
  const layout = resolveLayout({ LOCALAPPDATA: "C:\\Users\\ada\\AppData\\Local" }, "win32", "C:\\Users\\ada");
  assert.equal(layout.dataDir, "C:\\Users\\ada\\AppData\\Local\\Teiresias");
  assert.equal(layout.configDir, "C:\\Users\\ada\\AppData\\Local\\Teiresias\\config");
  assert.equal(layout.configFile, "C:\\Users\\ada\\AppData\\Local\\Teiresias\\config\\teiresias.env");
  assert.equal(layout.pgData, "C:\\Users\\ada\\AppData\\Local\\Teiresias\\pg\\data");
  assert.equal(layout.overridden, false);
});

test("paths: Windows without LOCALAPPDATA falls back to the profile's AppData\\Local", () => {
  assert.equal(resolveLayout({}, "win32", "C:\\Users\\ada").dataDir, "C:\\Users\\ada\\AppData\\Local\\Teiresias");
});

test("paths: macOS keeps both under Application Support", () => {
  const layout = resolveLayout({}, "darwin", "/Users/ada");
  assert.equal(layout.dataDir, "/Users/ada/Library/Application Support/Teiresias");
  assert.equal(layout.configDir, "/Users/ada/Library/Application Support/Teiresias/config");
});

test("paths: Linux uses the XDG data and config folders, with the usual fallbacks", () => {
  const set = resolveLayout({ XDG_DATA_HOME: "/data/ada", XDG_CONFIG_HOME: "/conf/ada" }, "linux", "/home/ada");
  assert.equal(set.dataDir, "/data/ada/teiresias");
  assert.equal(set.configDir, "/conf/ada/teiresias");
  assert.equal(set.configFile, "/conf/ada/teiresias/teiresias.env");
  const fallback = resolveLayout({}, "linux", "/home/ada");
  assert.equal(fallback.dataDir, "/home/ada/.local/share/teiresias");
  assert.equal(fallback.configDir, "/home/ada/.config/teiresias");
});

test("paths: an XDG value that is not an absolute path is ignored, as the spec says", () => {
  const layout = resolveLayout({ XDG_DATA_HOME: "relative/dir", XDG_CONFIG_HOME: "" }, "linux", "/home/ada");
  assert.equal(layout.dataDir, "/home/ada/.local/share/teiresias");
  assert.equal(layout.configDir, "/home/ada/.config/teiresias");
});

test("paths: TEIRESIAS_HOME overrides everything, on every OS", () => {
  const linux = resolveLayout({ TEIRESIAS_HOME: "/srv/t", XDG_DATA_HOME: "/data" }, "linux", "/home/ada");
  assert.equal(linux.dataDir, "/srv/t");
  assert.equal(linux.configDir, "/srv/t/config");
  assert.equal(linux.overridden, true);
  const win = resolveLayout({ TEIRESIAS_HOME: "D:\\t", LOCALAPPDATA: "C:\\x" }, "win32", "C:\\Users\\ada");
  assert.equal(win.dataDir, "D:\\t");
  assert.equal(win.lockFile, "D:\\t\\instance.lock");
});

test("paths: the cluster, its log and its password file are inside the home, and the password file has a name of its own", () => {
  const layout = resolveLayout({ TEIRESIAS_HOME: "/srv/t" }, "linux", "/home/ada");
  assert.equal(layout.pgData, "/srv/t/pg/data");
  assert.equal(layout.pgLog, "/srv/t/pg/postgres.log");
  assert.equal(layout.pgPasswordFile, "/srv/t/pg/superuser.pw");
  assert.equal(layout.backupsDir, "/srv/t/backups");
});

test("paths: TEIRESIAS_PG_BIN is used as given, even when nothing is there (so a wrong value is said, not replaced)", () => {
  const found = findBundle({ TEIRESIAS_PG_BIN: "/opt/pg/bin" }, "/app", () => true, "linux");
  assert.deepEqual(found, { binDir: "/opt/pg/bin", source: "TEIRESIAS_PG_BIN" });
});

test("paths: without it, the bundle is postgres/bin beside the app, if it is there", () => {
  const there = findBundle({}, "/app", (file) => file === "/app/postgres/bin/postgres", "linux");
  assert.deepEqual(there, { binDir: "/app/postgres/bin", source: "app" });
  assert.equal(findBundle({}, "/app", () => false, "linux"), null);
  assert.equal(findBundle({}, null, () => true, "linux"), null);
  assert.equal(pgProgram("C:\\pg\\bin", "initdb", "win32"), "C:\\pg\\bin\\initdb.exe");
});

test("app root: the nearest folder above the script that holds migrations/postgres", () => {
  const root = path.resolve("/x/app");
  const has = (p: string) => p === path.join(root, "migrations", "postgres");
  assert.equal(findAppRoot(path.join(root, "dist"), has), root);
  assert.equal(findAppRoot(path.join(root, "src", "cli"), has), root);
  assert.equal(findAppRoot(path.resolve("/elsewhere/deep/er"), has), null);
});
