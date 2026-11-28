// The command line as a person meets it, with no Postgres: usage, refusals and exit codes.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";

import { main } from "../src/cli";

const roots: string[] = [];
const scratch = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), "teiresias-cli-"));
  roots.push(dir);
  return dir;
};
after(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

async function run(argv: string[], env: Record<string, string> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  // No bundle anywhere: TEIRESIAS_PG_BIN is not set, and the script is in a folder with no postgres beside it.
  const code = await main(argv, {
    env: { ...env },
    scriptPath: path.resolve("src/cli/bin.ts"),
    io: { out: (line) => out.push(line), err: (line) => err.push(line) },
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

test("cli: --version and --help say so and succeed; no command shows usage and is a usage error", async () => {
  assert.match((await run(["--version"])).out, /^teiresias \d+\.\d+\.\d+$/);
  const help = await run(["--help"]);
  assert.equal(help.code, 0);
  for (const command of ["init", "start", "stop", "status", "doctor", "backup", "restore"]) assert.match(help.out, new RegExp(`^  ${command} `, "m"));
  const none = await run([]);
  assert.equal(none.code, 2);
  assert.match(none.out, /Usage: teiresias/);
});

test("cli: an unknown command or option is exit 2 and says which", async () => {
  const unknown = await run(["frobnicate"]);
  assert.equal(unknown.code, 2);
  assert.match(unknown.err, /command called "frobnicate"/);
  const option = await run(["init", "--wat"]);
  assert.equal(option.code, 2);
  assert.match(option.err, /--wat/);
});

test("cli: restore without a folder is exit 2", async () => {
  const { code, err } = await run(["restore"]);
  assert.equal(code, 2);
  assert.match(err, /restore <backup folder>/);
});

test("cli: in a folder where nothing is set up, status is exit 1, stop is a calm exit 0, doctor fails and says to run init", async () => {
  const home = path.join(scratch(), "home");
  const env = { TEIRESIAS_HOME: home };
  const status = await run(["status"], env);
  assert.equal(status.code, 1);
  assert.match(status.out, /not set up/);
  const stop = await run(["stop"], env);
  assert.equal(stop.code, 0);
  assert.match(stop.out, /not running/);
  const doctor = await run(["doctor"], env);
  assert.equal(doctor.code, 1);
  assert.match(doctor.out, /FAIL\s+Home\s+Teiresias is not set up here\. Run "teiresias init"\./);
  assert.match(doctor.out, /Something above needs fixing\./);
});

test("cli: start and backup in a folder that is not set up say so and exit 1", async () => {
  const env = { TEIRESIAS_HOME: path.join(scratch(), "home") };
  for (const command of ["start", "backup"]) {
    const { code, err } = await run([command], env);
    assert.equal(code, 1, command);
    assert.match(err, /not set up|settings file is missing/, command);
  }
});

test("cli: init with no Postgres to be found says how to get one and leaves nothing behind", async () => {
  const home = path.join(scratch(), "home");
  const { code, err } = await run(["init"], { TEIRESIAS_HOME: home });
  assert.equal(code, 1);
  assert.match(err, /TEIRESIAS_PG_BIN/);
  assert.deepEqual(readdirSync(home).filter((name) => name !== "instance.lock"), [], "no state, no config");
});

test("cli: init in a folder that holds something else is refused and the folder is not touched", async () => {
  const home = scratch();
  writeFileSync(path.join(home, "holiday-photos.txt"), "mine");
  const { code, err } = await run(["init"], { TEIRESIAS_HOME: home });
  assert.equal(code, 1);
  assert.match(err, /not a Teiresias home/);
  assert.deepEqual(readdirSync(home), ["holiday-photos.txt"]);
});

test("cli: --home is the same as TEIRESIAS_HOME", async () => {
  const home = path.join(scratch(), "via-flag");
  const { out } = await run(["status", "--home", home]);
  assert.match(out, /not set up/);
});

test("cli: init for a Postgres of one's own says where its login comes from and never takes it from the command line", async () => {
  const home = path.join(scratch(), "home");
  const { code, err } = await run(["init", "--external-postgres"], { TEIRESIAS_HOME: home });
  assert.equal(code, 1);
  assert.match(err, /TEIRESIAS_PG_USER and TEIRESIAS_PG_PASSWORD/);
});

test("cli: if the schema files cannot be found, every command that needs a database says so in plain words, with no file path in the message", async () => {
  const saved = process.env.TEIRESIAS_MIGRATIONS_DIR;
  delete process.env.TEIRESIAS_MIGRATIONS_DIR;
  try {
    const elsewhere = scratch();
    for (const command of ["init", "start", "doctor", "backup"]) {
      const out: string[] = [];
      const err: string[] = [];
      const code = await main([command], {
        env: { TEIRESIAS_HOME: path.join(elsewhere, "home") },
        scriptPath: path.join(elsewhere, "dist", "cli.mjs"),
        io: { out: (l) => out.push(l), err: (l) => err.push(l) },
      });
      assert.equal(code, 1, command);
      assert.match(err.join("\n"), /could not find its schema files/, command);
      const said = err.join("\n");
      assert.equal(said.includes(elsewhere) || said.includes("ENOENT"), false, command);
    }
  } finally {
    if (saved === undefined) delete process.env.TEIRESIAS_MIGRATIONS_DIR;
    else process.env.TEIRESIAS_MIGRATIONS_DIR = saved;
  }
});

test("cli: stop that is not heard says the lock looks stale, instead of waiting for ninety seconds", async () => {
  const home = path.join(scratch(), "home");
  mkdirSync(home, { recursive: true });
  // A fresh-looking lock held by a process that is alive (this test's parent) but is not listening for a stop.
  writeFileSync(path.join(home, "instance.lock"), JSON.stringify({ pid: process.ppid, startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), by: "start" }));
  const out: string[] = [];
  const err: string[] = [];
  const started = Date.now();
  const code = await main(["stop"], {
    env: { TEIRESIAS_HOME: home },
    scriptPath: path.resolve("src/cli/bin.ts"),
    stopAnswerMs: 300,
    io: { out: (l) => out.push(l), err: (l) => err.push(l) },
  });
  assert.equal(code, 1);
  assert.ok(Date.now() - started < 10_000);
  assert.match(err.join("\n"), /did not answer within a few seconds.*may no longer be Teiresias.*delete .*instance\.lock/);
  assert.equal(existsSync(path.join(home, "stop.request")), false, "the request is withdrawn so it cannot stop a later start");
});

test("cli: a lock whose holder has stopped refreshing it is a leftover: stop clears it and says nothing is running", async () => {
  const home = path.join(scratch(), "home");
  mkdirSync(home, { recursive: true });
  const old = new Date(Date.now() - 10 * 60_000).toISOString();
  writeFileSync(path.join(home, "instance.lock"), JSON.stringify({ pid: process.ppid, startedAt: old, updatedAt: old, by: "start", image: "a-program-that-this-process-is-not.exe" }));
  const { code, out } = await run(["stop"], { TEIRESIAS_HOME: home });
  assert.equal(code, 0);
  assert.match(out, /not running/);
  assert.equal(existsSync(path.join(home, "instance.lock")), false);
});
