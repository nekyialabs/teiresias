// The settings file (teiresias.env) as it is written and read back, and changed by two things at once.
//  - what is saved is what is read back (a name in quotes, a value with spaces at its ends);
//  - two changes made at the same moment, by different processes, both land;
//  - a lock a dead process left is taken over, and one that is held makes a change wait and then fail, writing nothing.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";

import { encodeValue, parseEnvText, renderEnvText, setEnvValue } from "../src/install/envfile";
import { changeHosts } from "../src/install/hosts";
import { layoutAt } from "../src/install/paths";
import { SettingsFileError, changeSettings, updateSettings, withSettingsLock } from "../src/install/settings-file";

const roots: string[] = [];
const scratch = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), "teiresias-settings-"));
  roots.push(dir);
  return dir;
};
after(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

const TRICKY = [
  "Wren", '"Wren"', "'Wren'", '"', "'", '""', "''", ' Wren', 'Wren ', '  ', '"a"b"', "'a'b'", '"it\'s"', "'say \"hi\"'", '"x" ', ' \'x\'', "a=b", "a # b", "#hash", "你好", 'a"', '"a', "it's", "\"'", "'\"",
];

test("a value is read back exactly as it was written, by setEnvValue and by renderEnvText, whatever quotes and spaces it has", () => {
  for (const value of TRICKY) {
    const set = parseEnvText(setEnvValue("# kept\nA=1\n", "MIND_NAME", value));
    assert.equal(set.MIND_NAME, value, `setEnvValue ${JSON.stringify(value)}`);
    assert.equal(set.A, "1");
    const rendered = parseEnvText(renderEnvText({ MIND_NAME: value, B: "2" }, ["header"]));
    assert.equal(rendered.MIND_NAME, value, `renderEnvText ${JSON.stringify(value)}`);
    // Changing it again, over what was written, still reads back.
    assert.equal(parseEnvText(setEnvValue(setEnvValue("", "K", value), "K", `${value}!`)).K, `${value}!`);
  }
});

test("an ordinary value is written exactly as it always was, with nothing added", () => {
  for (const plain of ["Wren", "a b", "Europe/London", "abc123", "x=y", "it's", 'say "hi"']) assert.equal(encodeValue(plain), plain);
  assert.equal(setEnvValue("", "K", "Wren"), "K=Wren\n");
  assert.equal(encodeValue('"Wren"'), `'"Wren"'`);
  assert.equal(encodeValue(" Wren"), '" Wren"');
});

test("a name in quotes goes through the guide's details route and comes back the same", async () => {
  // The route is tested with a database in tests/house-minds.test.ts; this is the file half of it.
  const file = path.join(scratch(), "teiresias.env");
  writeFileSync(file, "MIND_NAME=Mind\nMIND_PRONOUNS=they\n");
  changeSettings(file, { MIND_NAME: '"Wren"', MIND_PRONOUNS: "'she/her'" });
  const read = parseEnvText(readFileSync(file, "utf8"));
  assert.equal(read.MIND_NAME, '"Wren"');
  assert.equal(read.MIND_PRONOUNS, "'she/her'");
});

// ─── two changes at once ────────────────────────────────────────────────────

/** A child that makes `count` changes to its own key, one after another. */
function child(file: string, key: string, count: number): Promise<number | null> {
  const code = `
    import { changeSettings } from ${JSON.stringify(pathToFileURL(path.resolve("src/install/settings-file.ts")).href)};
    // A longer wait than the house's 8 s: this test is about no change being lost, not about the wait.
    for (let i = 1; i <= ${count}; i++) changeSettings(${JSON.stringify(file)}, { ${key}: String(i) }, { waitMs: 60_000, staleMs: 120_000 });
  `;
  return new Promise((resolve) => {
    // A child that fails says why: this test has failed now and then under a full suite's load (16 Nov, 3 of ~12 runs,
    // still after the longer wait), and an exit code alone does not say whether it was the lock, the rename or the start.
    const proc = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code], { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    proc.stderr?.on("data", (d: Buffer) => { err += d.toString(); });
    proc.on("exit", (exitCode) => {
      if (exitCode !== 0) console.error(`[settings-file race] child for ${key} exited ${exitCode}: ${err.slice(-2000)}`);
      resolve(exitCode);
    });
  });
}

test("changes made at the same moment by different processes are all kept (none loses another's line)", { timeout: 120_000 }, async () => {
  const dir = scratch();
  const file = path.join(dir, "teiresias.env");
  writeFileSync(file, "# the house\nFIRST=1\n");
  const keys = ["CHANGE_A", "CHANGE_B", "CHANGE_C", "CHANGE_D", "CHANGE_E", "CHANGE_F"];
  const codes = await Promise.all(keys.map((key) => child(file, key, 6)));
  assert.deepEqual(codes, keys.map(() => 0), "every child finished");
  const read = parseEnvText(readFileSync(file, "utf8"));
  for (const key of keys) assert.equal(read[key], "6", `${key} kept its last change`);
  assert.equal(read.FIRST, "1");
  assert.ok(readFileSync(file, "utf8").startsWith("# the house\n"), "the comment is where it was");
  assert.equal(existsSync(`${file}.lock`), false, "the lock is let go");
});

test("the hosts command and a Cloudflare save at the same moment both land", { timeout: 120_000 }, async () => {
  const dir = scratch();
  const layout = layoutAt(path, dir, dir, true);
  writeFileSync(layout.configFile, "MIND_NAME=Mind\n");
  const saving = child(layout.configFile, "CF_ACCOUNT_ID", 8);
  for (let i = 0; i < 8; i++) changeHosts(layout, "add", [`host${i}.example.ts.net`]);
  assert.equal(await saving, 0);
  const read = parseEnvText(readFileSync(layout.configFile, "utf8"));
  assert.equal(read.CF_ACCOUNT_ID, "8");
  assert.equal(read.LOCAL_MIND_ALLOWED_HOSTS?.split(",").length, 8);
  assert.equal(read.MIND_NAME, "Mind");
});

test("a lock that is held makes a change wait, then fail with nothing written; a lock left by a dead process is taken over", () => {
  const dir = scratch();
  const file = path.join(dir, "teiresias.env");
  writeFileSync(file, "A=1\n");
  const quick = { waitMs: 150, staleMs: 60_000 };

  withSettingsLock(file, () => {
    assert.throws(() => changeSettings(file, { A: "2" }, quick), (error: unknown) => error instanceof SettingsFileError && error.kind === "locked");
    // Not re-entrant: a second take inside the first is a wait that fails, never a deadlock.
    assert.throws(() => withSettingsLock(file, () => undefined, quick), SettingsFileError);
  });
  assert.equal(readFileSync(file, "utf8"), "A=1\n", "nothing was written while it was held");
  assert.equal(existsSync(`${file}.lock`), false);

  writeFileSync(`${file}.lock`, "99999\n");
  const old = new Date(Date.now() - 120_000);
  utimesSync(`${file}.lock`, old, old);
  changeSettings(file, { A: "3" }, { waitMs: 500, staleMs: 30_000 });
  assert.equal(readFileSync(file, "utf8"), "A=3\n", "an old lock was a dead process's, and is taken over");
  assert.equal(existsSync(`${file}.lock`), false);

  writeFileSync(`${file}.lock`, "99999\n");
  assert.throws(() => changeSettings(file, { A: "4" }, quick), (error: unknown) => error instanceof SettingsFileError && error.kind === "locked", "a fresh lock is respected");
  rmSync(`${file}.lock`);
});

test("a settings file that is not there is 'unreadable', writes nothing and leaves no lock; a change that is no change writes nothing", () => {
  const dir = scratch();
  const missing = path.join(dir, "nope.env");
  assert.throws(() => changeSettings(missing, { A: "1" }), (error: unknown) => error instanceof SettingsFileError && error.kind === "unreadable");
  assert.equal(existsSync(missing), false);
  assert.equal(existsSync(`${missing}.lock`), false);
  const file = path.join(dir, "teiresias.env");
  writeFileSync(file, "A=1\r\nB=2\r\n");
  updateSettings(file, () => null);
  changeSettings(file, { A: "1" });
  assert.equal(readFileSync(file, "utf8"), "A=1\r\nB=2\r\n", "line endings and everything else are as they were");
});
