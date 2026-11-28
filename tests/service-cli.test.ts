// `teiresias service` and `teiresias hosts` as a person meets them, with the system's own programs (systemctl,
// launchctl, schtasks) replaced by a recorder, so nothing is registered anywhere. And the supervisor that Windows runs.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";

import { main } from "../src/cli";
import { changeHosts, normalizeHost, parseHosts } from "../src/install/hosts";
import { setEnvValue } from "../src/install/envfile";
import { resolveLayout } from "../src/install/paths";
import { controlFileOf, pidFileOf, takeControl, writeSupervisorRecord } from "../src/service/control";
import { isLoopbackAddress } from "../src/local/server";
import type { ExecResult } from "../src/service/run";

const roots: string[] = [];
const scratch = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), "teiresias-svc-"));
  roots.push(dir);
  return dir;
};
after(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

interface Run {
  code: number;
  out: string;
  err: string;
  calls: string[];
}

/** An "installed" app: a folder with the bundled program and a fake runtime, so the service has real paths to name. */
function fakeApp(): { app: string; cli: string } {
  const app = path.join(scratch(), "app");
  mkdirSync(path.join(app, "dist"), { recursive: true });
  mkdirSync(path.join(app, "runtime"), { recursive: true });
  mkdirSync(path.join(app, "migrations", "postgres"), { recursive: true });
  writeFileSync(path.join(app, "dist", "cli.mjs"), "");
  writeFileSync(path.join(app, "runtime", process.platform === "win32" ? "node.exe" : "node"), "");
  return { app, cli: path.join(app, "dist", "cli.mjs") };
}

/** A home that init has finished, as far as the service command can tell (the state file says so). */
function initializedHome(): string {
  const home = path.join(scratch(), "home");
  mkdirSync(path.join(home, "config"), { recursive: true });
  writeFileSync(path.join(home, "install.json"), JSON.stringify({ format: 1, createdAt: "x", initialized: true, pgPort: 54400, serverPort: 8797, baseSlug: "x", pgVersion: "18.6" }));
  writeFileSync(path.join(home, "config", "teiresias.env"), "MIND_NAME=Mind\n# LOCAL_MIND_ALLOWED_HOSTS=commented.example\nMIND_TIMEZONE=UTC\n");
  return home;
}

async function run(
  argv: string[],
  options: { home: string; cli?: string; platform?: NodeJS.Platform; exec?: (command: string, args: string[]) => ExecResult; facts?: object; env?: Record<string, string>; timing?: { answerMs?: number; startMs?: number; endMs?: number } },
): Promise<Run> {
  const out: string[] = [];
  const err: string[] = [];
  const calls: string[] = [];
  const code = await main(argv, {
    env: { TEIRESIAS_HOME: options.home, ...options.env },
    scriptPath: options.cli ?? path.resolve("src/cli/bin.ts"),
    io: { out: (line) => out.push(line), err: (line) => err.push(line) },
    service: {
      platform: options.platform,
      timing: options.timing,
      facts: { isRoot: false, userHome: path.join(options.home, "..", "userhome"), uid: 501, userName: "ada", osRelease: "10.0.22631", ...options.facts },
      exec: async (command, args) => {
        calls.push([command, ...args].join(" "));
        return options.exec ? options.exec(command, args) : { code: 0, out: "" };
      },
    },
  });
  return { code, out: out.join("\n"), err: err.join("\n"), calls };
}

test("service install --dry-run on Linux prints the unit and the commands and writes nothing", async () => {
  const { cli, app } = fakeApp();
  const home = path.join(scratch(), "nothing-here");
  const r = await run(["service", "install", "--dry-run"], { home, cli, platform: "linux" });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Dry run: nothing is written or registered/);
  assert.match(r.out, /Would write .*teiresias\.service:/);
  // The home was named by TEIRESIAS_HOME (the harness sets it), so the unit names it too: a service does not see the shell's settings.
  assert.match(r.out, new RegExp(`ExecStart=.*cli\\.mjs start --home ${home.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "m"));
  assert.match(r.out, /Would run \(reload systemd\): systemctl --user daemon-reload/);
  assert.match(r.out, /Would run \(start at login\/boot\): systemctl --user enable teiresias\.service/);
  assert.match(r.out, /Would run \(start it now\): systemctl --user start teiresias\.service/);
  assert.deepEqual(r.calls, [], "nothing was run");
  assert.ok(!existsSync(home), "nothing was made");
  assert.ok(existsSync(app));
});

test("service install --dry-run --system on Linux names the user and needs no root to show", async () => {
  const { cli } = fakeApp();
  const r = await run(["service", "install", "--system", "--dry-run"], { home: scratch(), cli, platform: "linux" });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Would write \/etc\/systemd\/system\/teiresias\.service:/);
  assert.match(r.out, /User=ada/);
  assert.match(r.out, /WantedBy=multi-user\.target/);
});

test("service install --system without root says to use sudo and runs nothing; as root it needs a user to run as", async () => {
  const { cli } = fakeApp();
  const home = initializedHome();
  const plain = await run(["service", "install", "--system"], { home, cli, platform: "linux" });
  assert.equal(plain.code, 1);
  assert.match(plain.err, /needs administrator rights/);
  assert.match(plain.err, /sudo ".*teiresias(.cmd)?" service install --system/);
  assert.deepEqual(plain.calls, []);
  const bare = await run(["service", "install", "--system"], { home, cli, platform: "linux", facts: { isRoot: true } });
  assert.equal(bare.code, 1);
  assert.match(bare.err, /must not run as root/);
});

test("service install on macOS --dry-run prints the agent; on Windows it prints the task; neither runs anything", async () => {
  const { cli } = fakeApp();
  const mac = await run(["service", "install", "--dry-run"], { home: scratch(), cli, platform: "darwin" });
  assert.equal(mac.code, 0, mac.err);
  assert.match(mac.out, /LaunchAgents\/org\.teiresias\.server\.plist/);
  assert.match(mac.out, /launchctl bootstrap gui\/501 /);
  const win = await run(["service", "install", "--dry-run"], { home: scratch(), cli, platform: "win32", env: { USERDOMAIN: "PC", USERNAME: "Ada", SystemRoot: "C:\\Windows" } });
  assert.equal(win.code, 0, win.err);
  assert.match(win.out, /conhost\.exe/);
  assert.match(win.out, /--headless/);
  assert.match(win.out, /schtasks\.exe \/Create \/TN Teiresias \/XML /);
  assert.deepEqual([...mac.calls, ...win.calls], []);
});

test("service install on Windows build older than 2004 is refused with the reason", async () => {
  const { cli } = fakeApp();
  const r = await run(["service", "install", "--dry-run"], { home: scratch(), cli, platform: "win32", facts: { osRelease: "10.0.18363" }, env: { USERDOMAIN: "PC", USERNAME: "Ada" } });
  assert.equal(r.code, 1);
  assert.match(r.err, /Windows 10 version 2004/);
});

test("service from a source checkout (not the bundled program) is refused in plain words", async () => {
  const r = await run(["service", "install", "--dry-run"], { home: scratch(), platform: "linux" });
  assert.equal(r.code, 1);
  assert.match(r.err, /source checkout/);
});

test("service install for real (against the recorder): files written, systemctl commands in order, and a second install is refused while running", async () => {
  const { cli } = fakeApp();
  const userHome = scratch();
  const home = initializedHome();
  const r = await run(["service", "install"], { home, cli, platform: "linux", facts: { userHome } });
  assert.equal(r.code, 0, r.err);
  const unit = path.join(userHome, ".config", "systemd", "user", "teiresias.service");
  assert.match(readFileSync(unit, "utf8"), /Restart=on-failure/);
  assert.deepEqual(r.calls, ["systemctl --user daemon-reload", "systemctl --user enable teiresias.service", "systemctl --user start teiresias.service"]);
  assert.match(r.out, /set to start on its own/);
  // uninstall finds the unit file, disables, removes the file, reloads
  const u = await run(["service", "uninstall"], { home, cli, platform: "linux", facts: { userHome }, exec: () => ({ code: 0, out: "LoadState=loaded" }) });
  assert.equal(u.code, 0, u.err);
  assert.ok(!existsSync(unit));
  assert.deepEqual(u.calls, ["systemctl --user show teiresias.service --property=LoadState,UnitFileState,ActiveState,SubState,ExecMainPID", "systemctl --user disable --now teiresias.service", "systemctl --user daemon-reload"]);
});

test("service install refuses a home that is not set up, and a failing command is said with what it printed", async () => {
  const { cli } = fakeApp();
  const empty = await run(["service", "install"], { home: path.join(scratch(), "empty"), cli, platform: "linux", facts: { userHome: scratch() } });
  assert.equal(empty.code, 1);
  assert.match(empty.err, /teiresias init/);
  const failing = await run(["service", "install"], { home: initializedHome(), cli, platform: "linux", facts: { userHome: scratch() }, exec: () => ({ code: 1, out: "Failed to connect to bus: No medium found" }) });
  assert.equal(failing.code, 1);
  assert.match(failing.err, /Could not reload systemd/);
  assert.match(failing.err, /No medium found/);
});

test("service status: registered and running states are told apart; not installed is exit 3", async () => {
  const { cli } = fakeApp();
  const home = initializedHome();
  const yes = await run(["service", "status"], { home, cli, platform: "linux", exec: () => ({ code: 0, out: "LoadState=loaded\nUnitFileState=enabled\nActiveState=active\nSubState=running\nExecMainPID=4242" }) });
  assert.equal(yes.code, 0);
  assert.match(yes.out, /set to start on its own/);
  assert.match(yes.out, /active \(running\), starts at login\/boot/);
  const no = await run(["service", "status"], { home, cli, platform: "linux", exec: () => ({ code: 1, out: "" }) });
  assert.equal(no.code, 3);
  assert.match(no.out, /not set to start on its own/);
  const win = await run(["service", "status"], { home, cli, platform: "win32", env: { USERDOMAIN: "PC", USERNAME: "Ada" }, exec: () => ({ code: 0, out: '"PC","\\Teiresias","N/A","Running","Interactive only","31/10/2026 20:00:00","0","Ada"' }) });
  assert.match(win.out, /Running; last run 31\/10\/2026 20:00:00, last result 0/);
});

test("service with no action or a wrong one is a usage error", async () => {
  assert.equal((await run(["service"], { home: scratch() })).code, 2);
  assert.equal((await run(["service", "frobnicate"], { home: scratch() })).code, 2);
  assert.equal((await run(["service", "install", "--user", "--system"], { home: scratch(), cli: fakeApp().cli, platform: "linux" })).code, 1);
  assert.equal((await run(["service", "install", "--system", "--dry-run"], { home: scratch(), cli: fakeApp().cli, platform: "darwin" })).code, 1);
});

// ─── hosts ───────────────────────────────────────────────────────────────────

test("hosts: add, list and remove change one setting and leave the rest of the file exactly as it was", async () => {
  const home = initializedHome();
  const file = path.join(home, "config", "teiresias.env");
  const before = readFileSync(file, "utf8");
  const none = await run(["hosts", "list"], { home });
  assert.match(none.out, /answers only to this computer/);
  const add = await run(["hosts", "add", "Mind.tail1234.ts.net", "nas.lan:8797"], { home });
  assert.equal(add.code, 0, add.err);
  assert.match(add.out, /Added mind\.tail1234\.ts\.net\./);
  assert.match(add.out, /next time Teiresias starts/);
  assert.equal(readFileSync(file, "utf8"), `${before}LOCAL_MIND_ALLOWED_HOSTS=mind.tail1234.ts.net,nas.lan:8797\n`);
  const again = await run(["hosts", "add", "mind.tail1234.ts.net"], { home });
  assert.match(again.out, /already there/);
  const list = await run(["hosts", "list"], { home });
  assert.match(list.out, /mind\.tail1234\.ts\.net\n {2}nas\.lan:8797/);
  const remove = await run(["hosts", "remove", "nas.lan:8797"], { home });
  assert.match(remove.out, /Removed nas\.lan:8797/);
  assert.equal(readFileSync(file, "utf8"), `${before}LOCAL_MIND_ALLOWED_HOSTS=mind.tail1234.ts.net\n`);
  const last = await run(["hosts", "remove", "mind.tail1234.ts.net"], { home });
  assert.equal(last.code, 0);
  assert.equal(readFileSync(file, "utf8"), before, "the last name out takes the setting out");
  const missing = await run(["hosts", "remove", "never.added"], { home });
  assert.equal(missing.code, 1);
  assert.match(missing.out, /was not in the list/);
});

test("hosts: a name that is not a plain host name is refused and nothing changes", async () => {
  const home = initializedHome();
  const file = path.join(home, "config", "teiresias.env");
  const before = readFileSync(file, "utf8");
  for (const bad of ["https://mind.example.org", "mind.example.org/path", "has space.example", "a,b", "*.example.org", "", "x:99999", "-bad.example"]) {
    const r = await run(["hosts", "add", bad], { home });
    assert.equal(r.code, 1, `${bad} should be refused`);
  }
  const local = await run(["hosts", "add", "localhost"], { home });
  assert.match(local.err, /always allowed/);
  assert.equal(readFileSync(file, "utf8"), before);
  assert.equal((await run(["hosts", "add"], { home })).code, 2);
  assert.equal((await run(["hosts"], { home })).code, 2);
});

test("hosts: without a set-up home it says to run init", async () => {
  const r = await run(["hosts", "add", "mind.example.org"], { home: path.join(scratch(), "none") });
  assert.equal(r.code, 1);
  assert.match(r.err, /settings file is missing/);
});

test("hosts: normalizing, parsing and editing the settings text", () => {
  assert.equal(normalizeHost(" Mind.Example.ORG. "), "mind.example.org");
  assert.equal(normalizeHost("100.101.102.103"), "100.101.102.103");
  assert.deepEqual(parseHosts(" A.b , ,a.B,c "), ["a.b", "c"]);
  assert.equal(setEnvValue("A=1\r\nB=2\r\n", "B", "3"), "A=1\r\nB=3\r\n");
  assert.equal(setEnvValue("A=1\n# B=old\n", "B", "3"), "A=1\n# B=old\nB=3\n");
  assert.equal(setEnvValue("A=1\nB=2\nB=9\nC=3\n", "B", null), "A=1\nC=3\n");
  assert.equal(setEnvValue("", "B", "1"), "B=1\n");
  assert.equal(setEnvValue("A=1", "A", null), "");
});

test("hosts: changeHosts keeps the file private-writable the same way the rest of the settings are", () => {
  const home = initializedHome();
  const layout = resolveLayout({ TEIRESIAS_HOME: home }, process.platform);
  const result = changeHosts(layout, "add", ["a.example", "b.example"]);
  assert.deepEqual(result.hosts, ["a.example", "b.example"]);
  assert.ok(readFileSync(layout.configFile, "utf8").endsWith("LOCAL_MIND_ALLOWED_HOSTS=a.example,b.example\n"));
});

test("a proxy is believed only when it is on this computer", () => {
  for (const address of ["127.0.0.1", "127.5.6.7", "::1", "::ffff:127.0.0.1"]) assert.equal(isLoopbackAddress(address), true, address);
  for (const address of ["10.0.0.5", "100.64.1.2", "::ffff:10.0.0.5", "fe80::1", "", undefined, "1270.0.0.1"]) assert.equal(isLoopbackAddress(address), false, String(address));
});

// ─── Windows: a supervisor that is alive changes what restart, install and uninstall can do ──────────────────────────

const WIN_ENV = { USERDOMAIN: "PC", USERNAME: "Ada", SystemRoot: "C:\\Windows" };

/** A pretend supervisor for this home: its record says it is alive (it is this process), and `onControl` answers what it is told. */
function liveSupervisor(home: string, onControl: (word: string) => void): { stop: () => void } {
  writeSupervisorRecord(pidFileOf(home));
  const timer = setInterval(() => {
    const word = takeControl(controlFileOf(home));
    if (word) onControl(word);
  }, 20);
  return {
    stop: () => {
      clearInterval(timer);
      rmSync(pidFileOf(home), { force: true });
    },
  };
}

test("windows restart with a supervisor alive tells it to restart; it does not start the task (which would do nothing) and says only what happened", async () => {
  const { cli } = fakeApp();
  const home = initializedHome();
  const words: string[] = [];
  const fake = liveSupervisor(home, (w) => words.push(w));
  try {
    const r = await run(["service", "restart"], { home, cli, platform: "win32", env: WIN_ENV, timing: { answerMs: 2000 } });
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(words, ["restart"]);
    assert.deepEqual(r.calls, [], "schtasks /Run was not used");
    assert.match(r.out, /Told the running service to restart Teiresias/);
    assert.doesNotMatch(r.out, /Asked the system to start/);
  } finally {
    fake.stop();
  }
});

test("windows restart with a supervisor that does not answer says so, exits 1, and leaves no word behind", async () => {
  const { cli } = fakeApp();
  const home = initializedHome();
  writeSupervisorRecord(pidFileOf(home)); // alive, but not listening
  try {
    const r = await run(["service", "restart"], { home, cli, platform: "win32", env: WIN_ENV, timing: { answerMs: 300 } });
    assert.equal(r.code, 1);
    assert.match(r.err, /did not answer/);
    assert.equal(existsSync(controlFileOf(home)), false);
    assert.deepEqual(r.calls, []);
  } finally {
    rmSync(pidFileOf(home), { force: true });
  }
});

test("windows restart with no supervisor starts the task, and only claims success once a supervisor is there", async () => {
  const { cli } = fakeApp();
  const home = initializedHome();
  const nothing = await run(["service", "restart"], { home, cli, platform: "win32", env: WIN_ENV, timing: { startMs: 300 } });
  assert.equal(nothing.code, 1, "the task was run but nothing started");
  assert.deepEqual(nothing.calls, ["schtasks.exe /Run /TN Teiresias"]);
  assert.match(nothing.err, /nothing started/);
  const started = await run(["service", "restart"], {
    home, cli, platform: "win32", env: WIN_ENV, timing: { startMs: 2000 },
    exec: () => (writeSupervisorRecord(pidFileOf(home)), { code: 0, out: "" }),
  });
  try {
    assert.equal(started.code, 0, started.err);
    assert.match(started.out, /Task Scheduler started the service/);
  } finally {
    rmSync(pidFileOf(home), { force: true });
  }
  const failing = await run(["service", "restart"], { home, cli, platform: "win32", env: WIN_ENV, exec: () => ({ code: 1, out: "ERROR: The system cannot find the file specified." }) });
  assert.equal(failing.code, 1, "a task that is not registered is an error, not a success");
  assert.match(failing.err, /cannot find the file/);
});

test("windows restart and install are refused while Teiresias runs on its own, and install ends a supervisor that is only waiting", async () => {
  const { cli } = fakeApp();
  const home = initializedHome();
  const layout = resolveLayout({ TEIRESIAS_HOME: home }, process.platform);
  // held by another live process (a lock held by this very process reads as a leftover): this one's parent
  const now = new Date().toISOString();
  writeFileSync(layout.lockFile, JSON.stringify({ pid: process.ppid, startedAt: now, updatedAt: now, by: "start", image: null }));
  try {
    const restart = await run(["service", "restart"], { home, cli, platform: "win32", env: WIN_ENV });
    assert.equal(restart.code, 1);
    assert.match(restart.err, /not started by the service/);
    const install = await run(["service", "install"], { home, cli, platform: "win32", env: WIN_ENV });
    assert.equal(install.code, 1);
    assert.match(install.err, /Teiresias is running now/);
    assert.deepEqual([...restart.calls, ...install.calls], []);
  } finally {
    rmSync(layout.lockFile, { force: true });
  }
  // a supervisor alive between tries (no lock): install tells it to end, waits for it, then registers the task
  const fake = liveSupervisor(home, (w) => w === "exit" && fake.stop());
  const install = await run(["service", "install"], { home, cli, platform: "win32", env: WIN_ENV, timing: { endMs: 2000 } });
  assert.equal(install.code, 0, install.err);
  assert.match(install.out, /ended first/);
  assert.match(install.calls[0], /^schtasks\.exe \/Create \/TN Teiresias \/XML /);
  assert.equal(install.calls[1], "schtasks.exe /Run /TN Teiresias");
  // one that does not end: nothing is registered
  writeSupervisorRecord(pidFileOf(home));
  try {
    const stuck = await run(["service", "install"], { home, cli, platform: "win32", env: WIN_ENV, timing: { endMs: 300 } });
    assert.equal(stuck.code, 1);
    assert.match(stuck.err, /did not end/);
    assert.deepEqual(stuck.calls, []);
  } finally {
    rmSync(pidFileOf(home), { force: true });
  }
});

test("windows uninstall ends a live supervisor first, or it would start Teiresias again, then removes the task", async () => {
  const { cli } = fakeApp();
  const home = initializedHome();
  const fake = liveSupervisor(home, (w) => w === "exit" && fake.stop());
  const r = await run(["service", "uninstall"], {
    home, cli, platform: "win32", env: WIN_ENV, timing: { endMs: 2000 },
    exec: (_c, a) => ({ code: 0, out: a.includes("/Query") ? '"PC","\\Teiresias","N/A","Ready","x","y","0"' : "" }),
  });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /told to stop Teiresias and end/);
  assert.ok(r.calls.some((c) => c === "schtasks.exe /Delete /TN Teiresias /F"));
});

// ─── values that go into service files ───────────────────────────────────────

test("a line break (or any control character) in a path or a user name is refused, for systemd, launchd and the task alike, and nothing is written", async () => {
  const { cli } = fakeApp();
  const evil = "/home/ada/x\nExecStartPre=/bin/evil";
  const linux = await run(["service", "install", "--dry-run", "--home", evil], { home: scratch(), cli, platform: "linux" });
  assert.equal(linux.code, 1);
  assert.match(linux.err, /line break or another control character/);
  assert.doesNotMatch(linux.out, /ExecStartPre/);
  const mac = await run(["service", "install", "--dry-run", "--home", "/x\r\n<string>y"], { home: scratch(), cli, platform: "darwin" });
  assert.equal(mac.code, 1);
  const win = await run(["service", "install", "--dry-run", "--home", "C:\\x\ny"], { home: scratch(), cli, platform: "win32", env: WIN_ENV });
  assert.equal(win.code, 1);
  const user = await run(["service", "install", "--dry-run"], { home: scratch(), cli, platform: "win32", env: { ...WIN_ENV, USERNAME: "Ada\n</UserId>" } });
  assert.equal(user.code, 1);
  const tab = await run(["service", "install", "--dry-run", "--home", "/x\ty"], { home: scratch(), cli, platform: "linux" });
  assert.equal(tab.code, 1);
  for (const r of [linux, mac, win, user, tab]) assert.deepEqual(r.calls, []);
});

test("--run-as must look like a user name; an injection through it is refused", async () => {
  const { cli } = fakeApp();
  for (const bad of ["ada\nExecStartPre=/bin/evil", "ada ", "ada;x", "../root", "1ada", "a".repeat(40), "ada\u2028x"]) {
    const r = await run(["service", "install", "--system", "--dry-run", "--run-as", bad], { home: scratch(), cli, platform: "linux", facts: { isRoot: true } });
    assert.equal(r.code, 1, JSON.stringify(bad));
    assert.doesNotMatch(r.out, /ExecStartPre|\[Unit\]/, JSON.stringify(bad));
  }
  const good = await run(["service", "install", "--system", "--dry-run", "--run-as", "ada.l-2_x"], { home: scratch(), cli, platform: "linux", facts: { isRoot: true } });
  assert.equal(good.code, 0, good.err);
  assert.match(good.out, /^ {4}User=ada\.l-2_x$/m);
});

test("as root, status, uninstall and restart of a system service do not ask who it runs as", async () => {
  const { cli } = fakeApp();
  for (const action of ["status", "uninstall", "restart"]) {
    const r = await run(["service", action, "--system"], {
      home: initializedHome(), cli, platform: "linux", facts: { isRoot: true },
      exec: () => ({ code: 0, out: "LoadState=loaded\nActiveState=active\nSubState=running\nUnitFileState=enabled" }),
    });
    assert.doesNotMatch(r.err, /must not run as root|run-as/, action);
    assert.equal(r.code, 0, `${action}: ${r.err}`);
  }
});

test("a home named by TEIRESIAS_HOME alone reaches the service on every system, as --home does", async () => {
  const { cli } = fakeApp();
  const home = path.join(scratch(), "named home");
  const linux = await run(["service", "install", "--dry-run"], { home, cli, platform: "linux" });
  assert.equal(linux.code, 0, linux.err);
  assert.match(linux.out, /^ {4}ExecStart=.* start --home ".*named home"$/m);
  const mac = await run(["service", "install", "--dry-run"], { home, cli, platform: "darwin" });
  assert.equal(mac.code, 0, mac.err);
  assert.match(mac.out, /<string>--home<\/string>\n {8}<string>.*named home<\/string>/);
  const win = await run(["service", "install", "--dry-run"], { home, cli, platform: "win32", env: WIN_ENV });
  assert.equal(win.code, 0, win.err);
  assert.match(win.out, /service run --home &quot;.*named home&quot;/);
});

test("Linux, no home named: the XDG folders the shell set are written into the unit, so the service finds the same home", async () => {
  const { cli } = fakeApp();
  const r = await run(["service", "install", "--dry-run"], { home: "", cli, platform: "linux", env: { TEIRESIAS_HOME: "", XDG_DATA_HOME: "/srv/data", XDG_CONFIG_HOME: "/srv/my config", HOME: "/home/ada" } });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^ {4}Environment=XDG_DATA_HOME=\/srv\/data$/m);
  assert.match(r.out, /^ {4}Environment="XDG_CONFIG_HOME=\/srv\/my config"$/m);
  assert.doesNotMatch(r.out, /--home/);
  // A value that is not an absolute path is ignored by the program, so it is not written either.
  const relative = await run(["service", "install", "--dry-run"], { home: "", cli, platform: "linux", env: { TEIRESIAS_HOME: "", XDG_DATA_HOME: "data" } });
  assert.doesNotMatch(relative.out, /Environment=/);
});
