// An install, start to finish, against a real Postgres: init, start, write and search a memory through the server,
// back up while it runs, stop, restore into a second home, check it, start it. And what a crash leaves behind.
//
// Needs the Postgres bundle: TEIRESIAS_PG_BIN is the folder with postgres, initdb, pg_ctl, pg_dump and pg_restore
// (pgvector installed beside it). Without it the whole file is skipped. Everything is in temp folders and uses ports
// chosen free at run time; nothing else on the machine is touched. The command line under test is the bundled
// dist/cli.mjs, built here, run with plain node.
import assert from "node:assert/strict";
import { ChildProcess, execFileSync, spawn } from "node:child_process";
import net from "node:net";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

import { findAppRoot } from "../src/cli/app-root";
import { readManifest, verifyBackup } from "../src/install/backup";
import { resolveLayout } from "../src/install/paths";
import { choosePort, withFreePort } from "../src/install/ports";
import { PortTakenError, PostgresManager, canLogIn, openBundle } from "../src/install/postgres";
import { runRestore } from "../src/install/restore";
import { runMind } from "../src/install/runtime";
import { withPostgres } from "../src/install/target";
import { PG_BIN, pgSkip, takePortLock } from "./helpers/real-pg";

const skip = pgSkip();
const CLI = path.resolve("dist", "cli.mjs");

// The houses here choose their Postgres port as a real install does; one such file at a time (tests/helpers/real-pg.ts).
let releasePortLock: (() => void) | undefined;
before(async () => { if (!skip) releasePortLock = await takePortLock(); });

const roots: string[] = [];
const children = new Set<ChildProcess>();
const homes: string[] = [];

/** The environment a command runs in: this process's own, with the home and the bundle named. */
const envFor = (home: string): NodeJS.ProcessEnv => ({ ...process.env, TEIRESIAS_HOME: home, TEIRESIAS_PG_BIN: PG_BIN });

function cli(args: string[], home: string): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { env: envFor(home), stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (out += chunk));
    child.once("exit", (code) => resolve({ code, out }));
  });
}

/** A Mind running in the foreground, with what it has said so far. */
function startMind(home: string) {
  const child = spawn(process.execPath, [CLI, "start"], { env: envFor(home), stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  children.add(child);
  const mind = { child, out: "", exit: null as number | null | undefined, url: "" };
  child.stdout.on("data", (chunk) => (mind.out += chunk));
  child.stderr.on("data", (chunk) => (mind.out += chunk));
  const exited = new Promise<number | null>((resolve) =>
    child.once("exit", (code) => {
      mind.exit = code;
      children.delete(child);
      resolve(code);
    }),
  );
  const ready = waitFor(() => /Open (http:\/\/\S+)/.exec(mind.out)?.[1] ?? null, 120_000, "the Mind to be ready")
    .then((url) => (mind.url = url))
    .catch((error: Error) => {
      throw new Error(`${error.message}; it said:\n${mind.out}`);
    });
  return { ...mind, child, exited, ready, say: () => mind.out, url: () => mind.url };
}

async function waitFor<T>(probe: () => T | null | undefined | false, ms: number, what: string): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const found = probe();
    if (found) return found;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/**
 * A real listener on a loopback port: something else that has the port, and answers nothing a database would. Anything
 * that connects to it (a readiness probe) is dropped when it is released, so closing it cannot wait for them.
 */
async function occupy(port: number): Promise<{ port: number; release(): Promise<void> }> {
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => undefined);
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  return {
    port: (server.address() as net.AddressInfo).port,
    release: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}

/**
 * Copy a folder, file by file. (fs.cpSync is not used: with a folder name outside ASCII, as these tests use on purpose,
 * it has brought Node down on Windows with no message.)
 */
function copyTree(from: string, to: string): void {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) copyTree(source, target);
    else copyFileSync(source, target);
  }
}

const homeIn = (root: string, name: string): string => {
  const home = path.join(root, name);
  homes.push(home);
  return home;
};

const secretsOf = (home: string): string[] =>
  readFileSync(path.join(home, "config", "teiresias.env"), "utf8")
    .split("\n")
    .map((line) => line.split("=")[1] ?? "")
    .filter((value) => /^[0-9a-f]{48}$/.test(value));

async function mcp(url: string, key: string, method: string, params: unknown) {
  const answer = await fetch(`${url}mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return (await answer.json()) as { result?: { content?: Array<{ text: string }> }; error?: unknown };
}

const keyOf = (home: string): string => /^MIND_API_KEY=(.+)$/m.exec(readFileSync(path.join(home, "config", "teiresias.env"), "utf8"))![1].trim();

async function search(url: string, key: string, q: string): Promise<string> {
  return (await fetch(`${url}api/search?q=${encodeURIComponent(q)}`, { headers: { Authorization: `Bearer ${key}` } })).text();
}

/** Stop whatever is still going and clear the folders; a Windows file can be held a moment longer than its process. */
after(async () => {
  for (const home of homes) {
    if (existsSync(home)) await cli(["stop"], home).catch(() => undefined);
  }
  for (const child of children) child.kill();
  for (const root of roots) rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
});

// The first mind's short name is made from its name at init: "Wren" makes WREN, in the settings, install.json and the manifest.
const BASE_MIND_SLUG = "WREN";

test("an install end to end: init, start, write and search, back up, stop, restore into a second home, check it, start it", { skip, timeout: 900_000 }, async (t) => {
  execFileSync(process.execPath, [path.resolve("scripts", "build-server.mjs")], { stdio: "pipe", windowsHide: true });
  // Spaces and characters outside ASCII in the path, as a real user's folder can have (a name, a language).
  const root = mkdtempSync(path.join(tmpdir(), "teiresias int ü 日本-"));
  roots.push(root);
  const homeA = homeIn(root, "a");
  const homeB = homeIn(root, "b");
  const backups = path.join(root, "backups");
  let key = "";
  let backupDir = "";

  await t.test("init makes the home, keeps its secrets to itself, and is safe to run again", async () => {
    const first = await cli(["init", "--name", "Wren"], homeA);
    assert.equal(first.code, 0, first.out);
    assert.match(first.out, /The house is ready\./);
    // The one-time setup code is printed (it is for the person at the terminal), and is not one of the home's secrets.
    const printedCode = first.out.match(/Code\s+([0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4})\b/)?.[1];
    assert.ok(printedCode, "init prints the setup code");
    const secrets = secretsOf(homeA);
    assert.ok(secrets.length >= 4, "the keys and passwords were generated");
    for (const secret of secrets) assert.equal(first.out.includes(secret), false, "no secret on stdout");
    assert.equal(readFileSync(path.join(homeA, "pg", "superuser.pw"), "utf8").trim().length >= 32, true);
    const settings = readFileSync(path.join(homeA, "config", "teiresias.env"), "utf8");
    assert.match(settings, /^BASE_MIND_SLUG=WREN$/m, "the settings name the first mind");
    assert.match(settings, /^MIND_WREN_DATABASE=mind_wren$/m);
    assert.doesNotMatch(settings, /MIND_SILAS_/);
    assert.equal(JSON.parse(readFileSync(path.join(homeA, "install.json"), "utf8")).baseSlug, "WREN", "and install.json agrees");
    if (process.platform !== "win32") {
      assert.equal(statSync(path.join(homeA, "config", "teiresias.env")).mode & 0o777, 0o600);
      assert.equal(statSync(path.join(homeA, "pg", "superuser.pw")).mode & 0o777, 0o600);
    }
    const hba = readFileSync(path.join(homeA, "pg", "data", "pg_hba.conf"), "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"));
    assert.ok(hba.length > 0);
    assert.equal(hba.some((line) => /\btrust\b/.test(line)), false, "no line lets anyone in without a password");
    assert.ok(hba.every((line) => /scram-sha-256/.test(line)), "every rule asks for a scram password");
    assert.equal(existsSync(path.join(homeA, "pg", "data", "postmaster.pid")), false, "Postgres was stopped when init finished");
    assert.equal(existsSync(path.join(homeA, "instance.lock")), false, "and the lock let go");

    const before = readFileSync(path.join(homeA, "config", "teiresias.env"), "utf8");
    const again = await cli(["init"], homeA);
    assert.equal(again.code, 0, again.out);
    assert.match(again.out, /already set up/);
    assert.ok(again.out.includes(printedCode), "an unused code is shown again, not replaced");
    assert.ok((await cli(["status"], homeA)).out.includes(printedCode), "status shows it while the house has no password");
    assert.equal(readFileSync(path.join(homeA, "config", "teiresias.env"), "utf8"), before, "nothing was clobbered");
    key = keyOf(homeA);
  });

  await t.test("a settings file that still has the old Laya lines (Laya is no longer part of Teiresias) is left as it is", () => {
    const file = path.join(homeA, "config", "teiresias.env");
    const withLaya = `${readFileSync(file, "utf8")}\nLAYA_URL=http://127.0.0.1:1\nLAYA_KEY_FILE=${path.join(root, "no-such-laya-key")}\nLAYA_MODEL=laya\n`;
    writeFileSync(file, withLaya);
    assert.match(readFileSync(file, "utf8"), /^LAYA_URL=/m);
  });

  await t.test("a postmaster.pid left by a Postgres that is gone does not stop a start", () => {
    writeFileSync(path.join(homeA, "pg", "data", "postmaster.pid"), "4194301\nC:/gone\n1\n54400\n\n\n\n\n");
  });

  const a = startMind(homeA);
  await t.test("start brings Postgres, the schema and the server up, and says where", async () => {
    await a.ready;
    assert.match(a.url(), /^http:\/\/127\.0\.0\.1:\d+\/$/);
    assert.match(a.say(), /Starting the database on 127\.0\.0\.1:\d+/);
    for (const secret of secretsOf(homeA)) assert.equal(a.say().includes(secret), false, "no secret in what start says");
    const health = (await (await fetch(`${a.url()}health`)).json()) as { status: string; scheduler: { state: string; intervalMinutes: number } };
    assert.equal(health.status, "ok");
    assert.equal((health as unknown as { service: string }).service, "teiresias", "an installed Teiresias says what it is");
    assert.equal(a.say().includes(BASE_MIND_SLUG), false, "the short name is for machines, not for people to read");
    assert.match(a.say(), /Schema: Wren: /);
    assert.equal(health.scheduler.intervalMinutes, 30);
    assert.match(health.scheduler.state, /^(starting|ok)$/);
  });

  await t.test("with the old Laya lines in the settings it started without a word about them, and doctor passes without a Laya line", async () => {
    assert.equal(/laya/i.test(a.say()), false, "start said nothing about Laya");
    const doctor = await cli(["doctor"], homeA);
    assert.equal(doctor.code, 0, doctor.out);
    assert.doesNotMatch(doctor.out, /FAIL/);
    assert.equal(/laya/i.test(doctor.out), false, "doctor has no Laya line, ok or warn");
    assert.match(readFileSync(path.join(homeA, "config", "teiresias.env"), "utf8"), /^LAYA_MODEL=laya$/m, "the settings file was not rewritten");
  });

  await t.test("a second start on the same home is refused, and the first is untouched", async () => {
    const second = await cli(["start"], homeA);
    assert.equal(second.code, 1);
    assert.match(second.out, /already running here/);
    assert.equal((await fetch(`${a.url()}health`)).status, 200);
  });

  await t.test("status says it is running and the database answers", async () => {
    const status = await cli(["status"], homeA);
    assert.equal(status.code, 0, status.out);
    assert.match(status.out, /running \(process \d+\)/);
    assert.match(status.out, /Listens\s+127\.0\.0\.1:\d+/);
    assert.match(status.out, /answering/);
  });

  await t.test("a memory written through the server is found by a search", async () => {
    const written = await mcp(a.url(), key, "tools/call", {
      name: "mind_write",
      arguments: { type: "observation", entity_name: "Garden", observations: ["The blue door sticks in wet weather."] },
    });
    assert.equal(written.error, undefined);
    assert.match(written.result!.content![0].text, /Added 1 observation/);
    assert.match(await search(a.url(), key, "blue door"), /sticks in wet weather/);
  });

  await t.test("a backup can be taken while it runs, and its manifest holds against its files", async () => {
    const made = await cli(["backup", "--to", backups], homeA);
    assert.equal(made.code, 0, made.out);
    assert.match(made.out, /Backed up 1 mind/);
    const folders = readdirSync(backups);
    assert.equal(folders.length, 1);
    backupDir = path.join(backups, folders[0]);
    const manifest = await verifyBackup(backupDir);
    assert.equal(manifest.minds.length, 1);
    assert.equal(manifest.postgres !== null && manifest.pgvector !== null, true);
    assert.ok(readdirSync(path.join(backupDir, "db")).some((f) => f.endsWith(".dump")));
    assert.ok(readFileSync(path.join(backupDir, "SHA256SUMS"), "utf8").includes("db/"));
    for (const secret of secretsOf(homeA)) assert.equal(made.out.includes(secret), false);
    assert.match(made.out, /Copying Wren's database/);
    assert.equal(made.out.includes(BASE_MIND_SLUG), false);
    assert.equal(manifest.minds[0].label, "Wren");
    assert.equal(manifest.minds[0].slug, BASE_MIND_SLUG, "the short name stays in the manifest, for machines");
    assert.equal(manifest.baseSlug, BASE_MIND_SLUG, "and the manifest says which mind is the first");
  });

  await t.test("stop ends it cleanly: exit 0, Postgres down, no lock, no postmaster.pid", async () => {
    const stopped = await cli(["stop"], homeA);
    assert.equal(stopped.code, 0, stopped.out);
    assert.equal(await a.exited, 0, a.say());
    assert.match(a.say(), /Stopping: finishing what is running/);
    assert.equal(existsSync(path.join(homeA, "pg", "data", "postmaster.pid")), false);
    assert.equal(existsSync(path.join(homeA, "instance.lock")), false);
    assert.equal((await cli(["status"], homeA)).code, 3);
  });

  await t.test("a port that was free when chosen and is taken when Postgres binds is retried on another, with the real manager", async () => {
    const layout = resolveLayout({ TEIRESIAS_HOME: homeA });
    const manager = new PostgresManager(layout, await openBundle(PG_BIN!));
    const holder = await occupy(0);
    const taken = holder.port;
    const free = await choosePort({ first: 54450, last: 54480 });
    const tried: number[] = [];
    try {
      // The chooser says the taken port is free, as it would if it had been free a moment ago.
      const started = await withFreePort(
        async (avoid) => (avoid.includes(taken) ? free : taken),
        async (port) => {
          tried.push(port);
          await manager.start(port);
        },
      );
      assert.deepEqual(tried, [taken, free], "the first bind failed and a second port was tried");
      assert.equal(started.port, free);
      assert.equal(await canLogIn(manager.adminConnection(free)), true, "and the new Postgres is up, not stopped by the failed attempt");
    } finally {
      await manager.stop();
      await holder.release();
    }
    assert.equal(existsSync(path.join(homeA, "pg", "data", "postmaster.pid")), false);
    // And the error the first attempt gave is the plain one.
    const second = new PostgresManager(layout, await openBundle(PG_BIN!));
    const again = await occupy(0);
    try {
      await assert.rejects(second.start(again.port), PortTakenError);
    } finally {
      await again.release();
    }
  });

  await t.test("start with its recorded port taken by something else moves to another port and says so", async () => {
    const recorded = JSON.parse(readFileSync(path.join(homeA, "install.json"), "utf8")).pgPort as number;
    const holder = await occupy(recorded);
    try {
      const moved = startMind(homeA);
      await moved.ready;
      const now = JSON.parse(readFileSync(path.join(homeA, "install.json"), "utf8")).pgPort as number;
      assert.notEqual(now, recorded, "the new port is recorded");
      assert.match(moved.say(), new RegExp(`Starting the database on 127\\.0\\.0\\.1:${now}\\b`));
      assert.match(await search(moved.url(), key, "blue door"), /sticks in wet weather/);
      assert.equal((await cli(["stop"], homeA)).code, 0);
      assert.equal(await moved.exited, 0, moved.say());
    } finally {
      await holder.release();
    }
  });

  await t.test("a Mind whose lock was taken over (the computer slept) stops cleanly instead of serving without it", async () => {
    const lockFile = path.join(homeA, "instance.lock");
    const displaced = startMind(homeA);
    await displaced.ready;
    // Another live program claims the lock, as a newcomer would after judging this one stale.
    const stamp = new Date().toISOString();
    writeFileSync(lockFile, JSON.stringify({ pid: process.ppid, startedAt: stamp, updatedAt: stamp, by: "start", image: null }));
    assert.equal(await displaced.exited, 0, displaced.say());
    assert.match(displaced.say(), /Another Teiresias has taken over this home/);
    assert.equal(existsSync(path.join(homeA, "pg", "data", "postmaster.pid")), false, "Postgres was put away");
    assert.equal(JSON.parse(readFileSync(lockFile, "utf8")).pid, process.ppid, "and the other's lock was not removed");
    rmSync(lockFile);
  });

  await t.test("a postmaster.pid whose number now belongs to another program is not acted on: it is removed, and that program is left alone", async () => {
    // This test process is a live program that is not called postgres. If start trusted the number, it would try to stop it.
    writeFileSync(path.join(homeA, "pg", "data", "postmaster.pid"), `${process.pid}\nC:/gone\n1\n54400\n\n\n\n\n`);
    const again = startMind(homeA);
    await again.ready;
    assert.doesNotMatch(again.say(), /had not shut down/, "it did not think a Postgres was left over");
    assert.match(await search(again.url(), key, "blue door"), /sticks in wet weather/);
    assert.equal((await cli(["stop"], homeA)).code, 0);
    assert.equal(await again.exited, 0, again.say());
  });

  await t.test("a backup that was changed afterwards is refused and nothing is made", async () => {
    const tampered = path.join(root, "tampered");
    copyTree(backupDir, tampered);
    const dump = path.join(tampered, "db", readdirSync(path.join(tampered, "db"))[0]);
    const bytes = readFileSync(dump);
    bytes[bytes.length - 3] ^= 0xff;
    writeFileSync(dump, bytes);
    const homeC = homeIn(root, "c");
    const refused = await cli(["restore", tampered, "--yes"], homeC);
    assert.equal(refused.code, 1);
    assert.match(refused.out, /does not match its manifest/);
    assert.equal(existsSync(homeC), false);
    assert.equal(readManifest(tampered).minds.length, 1);
  });

  await t.test("restore puts it into a second home; a home that has something is refused", async () => {
    const restored = await cli(["restore", backupDir, "--yes"], homeB);
    assert.equal(restored.code, 0, restored.out);
    assert.match(restored.out, /Restored 1 mind/);
    assert.match(restored.out, /Restoring Wren's database/);
    assert.equal(restored.out.includes(BASE_MIND_SLUG), false);
    assert.equal(readFileSync(path.join(homeB, "config", "teiresias.env"), "utf8"), readFileSync(path.join(homeA, "config", "teiresias.env"), "utf8"));
    assert.equal(existsSync(path.join(homeB, "pg", "data", "postmaster.pid")), false);
    assert.equal(JSON.parse(readFileSync(path.join(homeB, "install.json"), "utf8")).baseSlug, BASE_MIND_SLUG, "the restored house's first mind is the backup's");
    const again = await cli(["restore", backupDir, "--yes"], homeB);
    assert.equal(again.code, 1);
    assert.match(again.out, /already holds a Teiresias/);
  });

  await t.test("doctor on the restored home finds nothing broken", async () => {
    const doctor = await cli(["doctor"], homeB);
    assert.equal(doctor.code, 0, doctor.out);
    assert.doesNotMatch(doctor.out, /FAIL/);
    assert.match(doctor.out, /ok\s+Postgres\s+\d+\.\d+ is present/);
    assert.match(doctor.out, /ok\s+pgvector\s+\d/);
    assert.match(doctor.out, /ok\s+Schema\s+Wren is up to date/);
    assert.equal(doctor.out.includes(BASE_MIND_SLUG), false);
  });

  await t.test("the restored home starts, and the memory is in it", async () => {
    const b = startMind(homeB);
    await b.ready;
    assert.match(await search(b.url(), key, "blue door"), /sticks in wet weather/);
    assert.equal((await cli(["stop"], homeB)).code, 0);
    assert.equal(await b.exited, 0, b.say());
  });

  await t.test("restore --force moves the existing home aside, whole, and restores in its place", async () => {
    const forced = await cli(["restore", backupDir, "--force", "--yes"], homeB);
    assert.equal(forced.code, 0, forced.out);
    assert.match(forced.out, /home that was here before is in /);
    const aside = readdirSync(root).filter((name) => name.startsWith("b.before-restore-"));
    assert.equal(aside.length, 1);
    assert.equal(existsSync(path.join(root, aside[0], "config", "teiresias.env")), true, "the old home is still there");
    assert.equal((await cli(["doctor"], homeB)).code, 0);
  });

  await t.test("a restore interrupted with Postgres up stops it, puts the old home back, says so, and ends", async () => {
    const signal = process.platform === "win32" ? "SIGBREAK" : "SIGUSR2";
    const markerPath = path.join(homeB, "marker-of-the-old-home.txt");
    writeFileSync(markerPath, "this is the home that was here before");
    const said: string[] = [];
    let exitedWith: number | null = null;
    const ctx = {
      layout: resolveLayout({ TEIRESIAS_HOME: homeB }),
      bundle: await openBundle(PG_BIN!),
      appRoot: findAppRoot(process.cwd()),
      log: (line: string) => {
        said.push(line);
        if (/Restoring Wren's database/.test(line)) process.emit(signal);
      },
    };
    // The restore fails as well, because its database is stopped under it; that rejection is expected and is taken at once.
    const attempt = runRestore(ctx, backupDir, { force: true, signals: [signal], exit: (code) => (exitedWith = code) }).then(() => "completed", () => "failed");
    await waitFor(() => exitedWith, 120_000, "the interrupted restore to finish putting things right");
    assert.equal(exitedWith, 130);
    assert.equal(await attempt, "failed", "it did not complete");
    const text = said.join("\n");
    assert.match(text, /Interrupted: putting things right/);
    assert.match(text, /put back exactly as it was/);
    assert.equal(readFileSync(markerPath, "utf8"), "this is the home that was here before", "the old home is back where it was");
    assert.equal(existsSync(path.join(homeB, "pg", "data", "postmaster.pid")), false);
    assert.equal(existsSync(path.join(homeB, "instance.lock")), false);
    const siblings = readdirSync(path.dirname(homeB));
    assert.equal(siblings.filter((name) => name.startsWith(`${path.basename(homeB)}.failed-restore-`)).length, 1, "what the restore had made is beside it");
    assert.equal(siblings.filter((name) => name.startsWith(`${path.basename(homeB)}.before-restore-`)).length, 1, "(and the earlier --force's aside is untouched)");
    const sideways = siblings.filter((name) => name.startsWith(`${path.basename(homeB)}.failed-restore-`))[0];
    assert.equal(existsSync(path.join(path.dirname(homeB), sideways, "pg", "data", "postmaster.pid")), false, "no Postgres is left running in it");
  });

  /** The process number on the first line of the Postgres pid file, or null. */
  const postgresPid = (home: string): number | null => {
    try {
      const n = Number(readFileSync(path.join(home, "pg", "data", "postmaster.pid"), "utf8").split("\n")[0]);
      return Number.isInteger(n) && n > 0 ? n : null;
    } catch {
      return null;
    }
  };
  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "EPERM";
    }
  };
  /** Kill a Mind outright (no chance to stop anything) and say whether its Postgres went with it, after the OS has had its moment. */
  async function killHard(mind: ReturnType<typeof startMind>, home: string): Promise<{ postgresWentWithIt: boolean }> {
    const pgPid = postgresPid(home);
    assert.ok(pgPid, "there is a Postgres to see about");
    mind.child.kill(process.platform === "win32" ? undefined : "SIGKILL");
    await mind.exited;
    for (let i = 0; i < 25; i++) {
      if (!alive(pgPid)) return { postgresWentWithIt: true };
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    return { postgresWentWithIt: false };
  }

  await t.test("a Mind that is killed outright: on Windows its Postgres goes with it (it is in the Mind's job), elsewhere it is left up; either way the next start runs and nothing the dead Mind left blocks it", async () => {
    const killed = startMind(homeA);
    await killed.ready;
    const { postgresWentWithIt } = await killHard(killed, homeA);
    // The truth on each system: Windows ends a child with its parent unless it was detached; the others leave it.
    assert.equal(postgresWentWithIt, process.platform === "win32", "Windows takes Postgres down with the Mind; elsewhere it stays up");
    assert.equal(existsSync(path.join(homeA, "instance.lock")), true, "the dead Mind's lock is still there...");
    const next = startMind(homeA);
    try {
      await next.ready; // ...and does not stop the next start: its holder is gone
      assert.equal(/had not shut down; it was stopped cleanly first/.test(next.say()), !postgresWentWithIt, "a Postgres left up is stopped cleanly first; one that is gone is not made a fuss of");
      assert.match(await search(next.url(), key, "blue door"), /sticks in wet weather/, "and the data came through the crash");
    } finally {
      await cli(["stop"], homeA);
      next.child.kill();
    }
    assert.equal(await next.exited, 0, next.say());
  });

  await t.test("stop after a Mind was killed outright leaves nothing behind, whether or not its Postgres was left up", async () => {
    const killed = startMind(homeA);
    await killed.ready;
    const { postgresWentWithIt } = await killHard(killed, homeA);
    const cleaned = await cli(["stop"], homeA);
    assert.equal(cleaned.code, 0, cleaned.out);
    assert.match(cleaned.out, postgresWentWithIt ? /not running/ : /stopped cleanly/);
    assert.equal(existsSync(path.join(homeA, "pg", "data", "postmaster.pid")), false);
    assert.equal(existsSync(path.join(homeA, "instance.lock")), false);
  });

  await t.test("a Postgres left up by a Mind that died is found by the next start, shown to be ours, and stopped cleanly first (on every system)", async () => {
    // What a crashed Mind leaves on a system that does not take Postgres down with it: a Postgres running, a pid file, no
    // Mind. Made here by starting Postgres from this process and simply not stopping it.
    const layout = resolveLayout({ TEIRESIAS_HOME: homeA });
    const orphan = new PostgresManager(layout, await openBundle(PG_BIN!));
    await orphan.start(await choosePort({ first: 54450, last: 54480 }));
    const next = startMind(homeA);
    try {
      await next.ready;
      assert.match(next.say(), /had not shut down; it was stopped cleanly first/);
      assert.match(await search(next.url(), key, "blue door"), /sticks in wet weather/);
    } finally {
      await cli(["stop"], homeA);
      next.child.kill();
      await orphan.stop().catch(() => undefined);
    }
    assert.equal(await next.exited, 0, next.say());
  });

  await t.test("a stop signal ends it in order, in this process too: the server, then Postgres, then the lock; a second signal is only told so", async () => {
    // A signal the test runner does not listen for; the handlers are the ones start installs for Ctrl-C and SIGTERM.
    const signal = process.platform === "win32" ? "SIGBREAK" : "SIGUSR2";
    const said: string[] = [];
    const ctx = {
      layout: resolveLayout({ TEIRESIAS_HOME: homeA }),
      bundle: await openBundle(PG_BIN!),
      appRoot: findAppRoot(process.cwd()),
      log: (line: string) => said.push(line),
    };
    let url = "";
    const running = runMind(ctx, { signals: [signal], onReady: (info) => (url = info.url) });
    await waitFor(() => url, 120_000, "the Mind to be ready in this process");
    assert.equal((await fetch(`${url}health`)).status, 200);
    assert.equal(existsSync(path.join(homeA, "instance.lock")), true);
    process.emit(signal);
    process.emit(signal);
    assert.equal(await running, 0);
    assert.match(said.join("\n"), /Stopping: finishing what is running/);
    assert.match(said.join("\n"), /Already stopping/);
    assert.equal(existsSync(path.join(homeA, "pg", "data", "postmaster.pid")), false, "Postgres was stopped");
    assert.equal(existsSync(path.join(homeA, "instance.lock")), false, "and the lock let go");
    await assert.rejects(fetch(`${url}health`), "and the server is not listening any more");
  });

  await t.test("a command that has started Postgres puts it away if it is interrupted, then ends", async () => {
    const signal = process.platform === "win32" ? "SIGBREAK" : "SIGUSR2";
    const said: string[] = [];
    const ctx = {
      layout: resolveLayout({ TEIRESIAS_HOME: homeA }),
      bundle: await openBundle(PG_BIN!),
      appRoot: findAppRoot(process.cwd()),
      log: (line: string) => said.push(line),
    };
    let exitedWith: number | null = null;
    let release: () => void = () => undefined;
    const holdOpen = new Promise<void>((resolve) => (release = resolve));
    let up = false;
    const work = withPostgres(ctx, "doctor", async () => {
      up = true;
      await holdOpen;
    }, { signals: [signal], exit: (code) => (exitedWith = code) });
    await waitFor(() => up, 120_000, "Postgres to be up for the command");
    assert.equal(existsSync(path.join(homeA, "pg", "data", "postmaster.pid")), true);
    assert.equal(existsSync(path.join(homeA, "instance.lock")), true);
    process.emit(signal);
    await waitFor(() => exitedWith, 60_000, "the interrupted command to finish putting Postgres away");
    assert.equal(exitedWith, 130);
    assert.equal(existsSync(path.join(homeA, "pg", "data", "postmaster.pid")), false, "Postgres was stopped");
    assert.equal(existsSync(path.join(homeA, "instance.lock")), false, "and the lock let go");
    assert.match(said.join("\n"), /Interrupted: putting the database away/);
    release();
    await work;
  });
});

after(() => releasePortLock?.());
