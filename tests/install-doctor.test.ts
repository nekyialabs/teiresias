// What `teiresias doctor` says for each fact it can find: one line, and what to do when it is not right.
import assert from "node:assert/strict";
import test from "node:test";

import {
  checkBundle, checkDashboard, checkDisk, checkHome, checkMigrations, checkPermissions, checkPgvector, checkPort, checkTimezone, worst,
} from "../src/install/doctor";

const MB = 1024 * 1024;

test("doctor: a set-up home is ok; a half-made, empty or foreign one fails and says what to do", () => {
  assert.equal(checkHome("initialized", "/h").status, "ok");
  const partial = checkHome("partial", "/h");
  assert.equal(partial.status, "fail");
  assert.match(partial.line, /teiresias init/);
  assert.match(checkHome("empty", "/h").line, /not set up/);
  assert.match(checkHome("foreign", "/h").line, /--home/);
});

test("doctor: the bundle's version is said when present; when missing the line says how to get one", () => {
  assert.match(checkBundle({ version: "18.6", where: "/pg/bin" }, null).line, /Postgres 18\.6 is present \(\/pg\/bin\)/);
  const missing = checkBundle(null, null);
  assert.equal(missing.status, "fail");
  assert.match(missing.line, /TEIRESIAS_PG_BIN/);
  assert.match(checkBundle(null, "the Postgres folder /x is missing initdb").line, /missing initdb/);
});

test("doctor: pgvector is checked only when there is a bundle to look in", () => {
  assert.equal(checkPgvector(null, false), null);
  assert.match(checkPgvector("0.8.7", true)!.line, /pgvector 0\.8\.7/);
  assert.equal(checkPgvector(null, true)!.status, "fail");
});

test("doctor: on a system with modes, anything readable by group or others fails and is named", () => {
  assert.equal(checkPermissions([{ label: "a", mode: 0o600 }, { label: "b", mode: 0o700 }], "linux").status, "ok");
  const open = checkPermissions([{ label: "/h/config/teiresias.env", mode: 0o644 }, { label: "/h", mode: 0o700 }], "linux");
  assert.equal(open.status, "fail");
  assert.match(open.line, /teiresias\.env/);
  assert.doesNotMatch(open.line, /\/h,/);
  assert.match(open.line, /chmod/);
});

test("doctor: Windows has no modes to read, and says so; outside the profile it warns", () => {
  assert.equal(checkPermissions([{ label: "x", mode: 0o666 }], "win32", true).status, "ok");
  assert.match(checkPermissions([], "win32", true).line, /not checked on Windows/);
  assert.equal(checkPermissions([], "win32", false).status, "warn");
});

test("doctor: a port that is free is ok, one that is ours is ok, one that something else holds is a warn with a fix", () => {
  assert.equal(checkPort("p", "Postgres", 54400, true, false).status, "ok");
  assert.match(checkPort("p", "the Mind", 8797, false, true).line, /in use by the Mind, which is running/);
  const taken = checkPort("p", "the Mind", 8797, false, false);
  assert.equal(taken.status, "warn");
  assert.match(taken.line, /another free port/);
});

test("doctor: disk space is ok above 2 GB, a warn below, a fail below 500 MB, and a warn when it cannot be told", () => {
  assert.equal(checkDisk(50 * 1024 * MB).status, "ok");
  assert.match(checkDisk(50 * 1024 * MB).line, /50\.0 GB/);
  assert.equal(checkDisk(1500 * MB).status, "warn");
  assert.equal(checkDisk(100 * MB).status, "fail");
  assert.match(checkDisk(100 * MB).line, /100 MB/);
  assert.equal(checkDisk(null).status, "warn");
});

test("doctor: the time zone is ok when set and real, a warn when it differs from the computer's, a fail when it is not a zone", () => {
  assert.equal(checkTimezone("Europe/London", "Europe/London").status, "ok");
  assert.equal(checkTimezone("Europe/London", undefined).status, "ok");
  const differs = checkTimezone("Europe/London", "America/New_York");
  assert.equal(differs.status, "warn");
  assert.match(differs.line, /America\/New_York/);
  assert.equal(checkTimezone("Europe/London", "Nowhere/Land").status, "fail");
});

test("doctor: the dashboard's files are ok when present and a warn (the API still works) when not", () => {
  assert.equal(checkDashboard("/app/dashboard/dist", true).status, "ok");
  assert.equal(checkDashboard("/app/dashboard/dist", false).status, "warn");
  assert.equal(checkDashboard(null, false).status, "warn");
});

test("doctor: schema — up to date is ok, steps waiting is a warn, a version the code does not know is a fail", () => {
  const files = [{ version: "0001" }, { version: "0002" }, { version: "0003" }];
  assert.match(checkMigrations("WREN", ["0001", "0002", "0003"], files).line, /WREN is up to date \(3 steps\)/);
  const waiting = checkMigrations("WREN", ["0001"], files);
  assert.equal(waiting.status, "warn");
  assert.match(waiting.line, /2 steps still to apply/);
  const ahead = checkMigrations("WREN", ["0001", "0009"], files);
  assert.equal(ahead.status, "fail");
  assert.match(ahead.line, /0009/);
  assert.match(ahead.line, /older than the data/);
});

test("doctor: the worst of the checks decides the summary", () => {
  const ok = { id: "a", status: "ok" as const, line: "" };
  const warn = { id: "b", status: "warn" as const, line: "" };
  const fail = { id: "c", status: "fail" as const, line: "" };
  assert.equal(worst([ok]), "ok");
  assert.equal(worst([ok, warn]), "warn");
  assert.equal(worst([warn, fail, ok]), "fail");
});

test("doctor: no line names a secret-looking value", () => {
  const lines = [
    checkHome("initialized", "/home/ada/.local/share/teiresias").line,
    checkBundle({ version: "18.6", where: "/pg/bin" }, null).line,
    checkDisk(10 * 1024 * MB).line,
    checkMigrations("WREN", [], [{ version: "0001" }]).line,
  ];
  for (const line of lines) assert.doesNotMatch(line, /[0-9a-f]{32}/);
});
