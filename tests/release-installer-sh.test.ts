// install.sh, run for real with `sh` against small fake archives (the "node" in them is a shell script), on a pretend
// Linux (a `uname` that says so). The real archive is installed in CI, by this script, on a real Linux.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";

import { BANNER } from "../src/cli/art";
import { isKept, updateLeftovers } from "../src/updates/guard";
// @ts-expect-error plain JavaScript module without type declarations
import { makeInstallers } from "../scripts/release/make-installers.mjs";

const haveTools = spawnSync("sh", ["-c", "command -v tar >/dev/null && command -v sha256sum >/dev/null"], { windowsHide: true }).status === 0;
const skip = haveTools ? false : "needs sh, tar and sha256sum";

const roots: string[] = [];
const scratch = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), "teiresias-sh-"));
  roots.push(dir);
  return dir;
};
after(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

const put = (file: string, text: string, mode?: number): void => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  if (mode !== undefined) chmodSync(file, mode);
};
// `sh` reads POSIX-style paths; on Windows (Git for Windows) C:\x\y is /c/x/y.
const posix = (p: string): string => (process.platform === "win32" ? p.replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`).replaceAll("\\", "/") : p);

const FAKE_NODE = `#!/bin/sh
# stands in for node: --version works, "status" says running when the marker file exists
case "$2" in
  --version) echo "teiresias 0.0.0-fake"; exit 0 ;;
  status) [ -f "$FAKE_RUNNING" ] && exit 0; exit 3 ;;
  backup) echo "$1" >> "$FAKE_BACKUP_LOG"; [ -n "$FAKE_BACKUP_FAIL" ] && { echo "pg_dump: could not connect" >&2; exit 1; }; echo "  Backed up to $TEIRESIAS_HOME/backups/teiresias-20261127T120000Z (1 mind, 3 files)."; exit 0 ;;
esac
exit 0
`;

/** Make a fake release archive for `target` with the real assemble script. Returns its path. */
function makeArchive(target: string, version: string, mark = "one"): string {
  const root = scratch();
  const build = path.join(root, "build");
  put(path.join(build, "dist", "cli.mjs"), `// ${mark}\n`);
  put(path.join(build, "migrations", "postgres", "001.sql"), "select 1;\n");
  put(path.join(build, "dashboard", "dist", "index.html"), "<!doctype html>\n");
  put(path.join(build, "dist", "THIRD-PARTY-SCOWL.txt"), "SCOWL notice\n");
  put(path.join(build, "THIRD-PARTY-NPM.txt"), "Third-party notices\n\nEvery package listed here has its licence text below.\n");
  put(path.join(build, "surface.json"), '{"format":1}\n');
  put(path.join(build, "skills", "teiresias", "SKILL.md"), "the skill\n");
  put(path.join(build, "LICENSE"), "Apache\n");
  const nodeDir = path.join(root, "node");
  put(path.join(nodeDir, "node"), FAKE_NODE, 0o755);
  put(path.join(nodeDir, "LICENSE-node.txt"), "n\n");
  const pg = path.join(root, "pg");
  for (const n of ["postgres", "initdb", "pg_ctl", "pg_dump", "pg_restore", "psql"]) put(path.join(pg, "bin", n), n, 0o755);
  put(path.join(pg, "share", "extension", "vector.control"), "x");
  put(path.join(pg, "lib", "vector.so"), "x");
  const out = path.join(root, "out");
  const r = spawnSync(process.execPath, [path.resolve("scripts/release/assemble.mjs"), "--target", target, "--version", version, "--build", build, "--node", nodeDir, "--postgres", pg, "--out", out], { encoding: "utf8", windowsHide: true });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  return path.join(out, readdirSync(out).find((f) => f.endsWith(".tar.gz"))!);
}

/** A `uname` that says this is x86-64 Linux, ahead of the real one on the PATH. */
function shim(): string {
  const dir = scratch();
  put(path.join(dir, "uname"), '#!/bin/sh\ncase "$1" in -s) echo Linux ;; -m) echo x86_64 ;; *) echo Linux ;; esac\n', 0o755);
  return dir;
}

function install(script: string, args: string[], extraEnv: Record<string, string> = {}): { status: number | null; out: string; err: string } {
  const bin = shim();
  const env = { ...process.env, ...extraEnv, PATH: `${bin}${path.delimiter}${process.env.PATH}`, HOME: posix(extraEnv.HOME ?? scratch()) };
  const r = spawnSync("sh", [posix(script), ...args.map((a) => (path.isAbsolute(a) ? posix(a) : a))], { env, encoding: "utf8", windowsHide: true });
  return { status: r.status, out: r.stdout, err: r.stderr };
}

const TEMPLATE = path.resolve("scripts/install/install.sh");
const sumsFor = (archive: string): string => {
  const sha = readFileSync(`${archive}.sha256`, "utf8").slice(0, 64);
  writeFileSync(path.join(path.dirname(archive), "SHA256SUMS"), `${sha}  ${path.basename(archive)}\n`);
  return sha;
};

test("install.sh: a local archive with a SHA256SUMS beside it installs; the link goes on the PATH; --no-path makes none", { skip }, () => {
  const archive = makeArchive("linux-x64", "1.0.0");
  sumsFor(archive);
  const prefix = path.join(scratch(), "app");
  const home = scratch();
  const bin = path.join(home, "bin");
  const r = install(TEMPLATE, ["--prefix", prefix, "--bin-dir", bin, archive], { HOME: home });
  assert.equal(r.status, 0, r.err + r.out);
  assert.match(r.out, /matches the sha256 from .*SHA256SUMS/);
  assert.match(r.out, /Teiresias 1\.0\.0 is installed at/);
  assert.ok(existsSync(path.join(prefix, "dist", "cli.mjs")));
  assert.ok(existsSync(path.join(prefix, "release.json")));
  if (process.platform !== "win32") assert.ok(lstatSync(path.join(bin, "teiresias")).isSymbolicLink());
  assert.match(r.out, /is not on your PATH yet/);
  const none = path.join(scratch(), "app");
  const noPathBin = path.join(scratch(), "bin");
  const n = install(TEMPLATE, ["--prefix", none, "--bin-dir", noPathBin, "--no-path", archive]);
  assert.equal(n.status, 0, n.err);
  assert.ok(!existsSync(path.join(noPathBin, "teiresias")), "--no-path put nothing on the PATH");
});

test("install.sh: a wrong sha256 stops it before anything is unpacked or written", { skip }, () => {
  const archive = makeArchive("linux-x64", "1.0.0");
  const parent = scratch();
  const prefix = path.join(parent, "app");
  const r = install(TEMPLATE, ["--prefix", prefix, "--no-path", "--sha256", "0".repeat(64), archive]);
  assert.notEqual(r.status, 0);
  assert.match(r.err, /does not match its sha256, so nothing was installed/);
  assert.deepEqual(readdirSync(parent), [], "nothing, not even a temporary folder, was left");
  const bad = install(TEMPLATE, ["--prefix", prefix, "--no-path", "--sha256", "xyz", archive]);
  assert.notEqual(bad.status, 0);
  assert.match(bad.err, /not 64 hexadecimal/);
});

test("install.sh: with nothing to check the archive against it refuses, and does not look inside the download for a checksum", { skip }, () => {
  const archive = makeArchive("linux-x64", "1.0.0");
  rmSync(`${archive}.sha256`); // the archive alone
  const r = install(TEMPLATE, ["--prefix", path.join(scratch(), "app"), "--no-path", archive]);
  assert.notEqual(r.status, 0);
  assert.match(r.err, /no sha256 to check/);
  const web = install(TEMPLATE, ["--prefix", path.join(scratch(), "app"), "--no-path", "http://example.org/x.tar.gz", "--sha256", "a".repeat(64)]);
  assert.notEqual(web.status, 0);
  assert.match(web.err, /plain http:\/\/ is not accepted/);
  const missing = install(TEMPLATE, ["--prefix", path.join(scratch(), "app"), "--no-path", "--sha256", "a".repeat(64), "/nowhere/x.tar.gz"]);
  assert.match(missing.err, /there is no file at/);
});

test("install.sh made for a release: the value built into it is the one that counts, and another archive is refused", { skip }, () => {
  const mine = makeArchive("linux-x64", "1.0.0");
  const other = makeArchive("linux-x64", "1.0.0", "a different build");
  const sum = readFileSync(`${mine}.sha256`, "utf8");
  const dir = scratch();
  makeInstallers({ sums: sum, version: "1.0.0", out: dir });
  sumsFor(other); // a SHA256SUMS beside the other archive does not matter: the built-in value wins
  const ok = install(path.join(dir, "install.sh"), ["--prefix", path.join(scratch(), "app"), "--no-path", mine]);
  assert.equal(ok.status, 0, ok.err);
  assert.match(ok.out, /value built into this installer for linux-x64/);
  const refused = install(path.join(dir, "install.sh"), ["--prefix", path.join(scratch(), "app"), "--no-path", other]);
  assert.notEqual(refused.status, 0);
  assert.match(refused.err, /does not match its sha256/);
  assert.match(refused.err, /--sha256/);
});

test("install.sh: running it again upgrades in place, leaves the data alone, and refuses while Teiresias is running", { skip }, () => {
  const v1 = makeArchive("linux-x64", "1.0.0", "one");
  const v2 = makeArchive("linux-x64", "1.1.0", "two");
  sumsFor(v1);
  sumsFor(v2);
  const parent = scratch();
  const prefix = path.join(parent, "app");
  const data = path.join(parent, "data");
  put(path.join(data, "house.json"), "{}\n");
  assert.equal(install(TEMPLATE, ["--prefix", prefix, "--no-path", v1]).status, 0);
  assert.match(readFileSync(path.join(prefix, "dist", "cli.mjs"), "utf8"), /one/);
  const running = path.join(scratch(), "running");
  writeFileSync(running, "");
  const busy = install(TEMPLATE, ["--prefix", prefix, "--no-path", v2], { FAKE_RUNNING: posix(running) });
  assert.notEqual(busy.status, 0);
  assert.match(busy.err, /Teiresias is running from/);
  assert.match(readFileSync(path.join(prefix, "dist", "cli.mjs"), "utf8"), /one/, "the running install was not touched");
  const up = install(TEMPLATE, ["--prefix", prefix, "--no-path", v2]);
  assert.equal(up.status, 0, up.err);
  assert.match(up.out, /upgraded to 1\.1\.0/);
  assert.match(readFileSync(path.join(prefix, "dist", "cli.mjs"), "utf8"), /two/);
  assert.equal(readFileSync(path.join(data, "house.json"), "utf8"), "{}\n");
  // The old program is kept beside the new one, marked as kept, as `teiresias update` keeps it; no staging is left.
  assert.deepEqual(readdirSync(parent).sort(), ["app", "app.previous-1.0.0", "data"]);
  assert.match(readFileSync(path.join(prefix + ".previous-1.0.0", "dist", "cli.mjs"), "utf8"), /one/);
  assert.equal(isKept(prefix + ".previous-1.0.0"), true, "marked as kept under its own name");
  assert.deepEqual(updateLeftovers(prefix), [], "so start and update do not take it for a leftover");
  assert.match(up.out, /old program is kept beside it/);
  // A third version: the one kept before goes, the newest old one stays.
  const v3 = makeArchive("linux-x64", "1.2.0", "three");
  sumsFor(v3);
  assert.equal(install(TEMPLATE, ["--prefix", prefix, "--no-path", v3]).status, 0);
  assert.deepEqual(readdirSync(parent).sort(), ["app", "app.previous-1.1.0", "data"]);
});

test("install.sh: upgrading a house that has been set up backs it up first, with the old program; a failed backup changes nothing", { skip }, () => {
  const v1 = makeArchive("linux-x64", "1.0.0", "one");
  const v2 = makeArchive("linux-x64", "1.1.0", "two");
  sumsFor(v1);
  sumsFor(v2);
  const parent = scratch();
  const prefix = path.join(parent, "app");
  const home = path.join(parent, "house");
  put(path.join(home, "install.json"), JSON.stringify({ format: 1, initialized: true }, null, 2));
  const log = path.join(scratch(), "backups.log");
  const env = { TEIRESIAS_HOME: posix(home), FAKE_BACKUP_LOG: posix(log) };
  assert.equal(install(TEMPLATE, ["--prefix", prefix, "--no-path", v1], env).status, 0);
  assert.equal(existsSync(log), false, "a first install backs nothing up");

  const failed = install(TEMPLATE, ["--prefix", prefix, "--no-path", v2], { ...env, FAKE_BACKUP_FAIL: "1" });
  assert.notEqual(failed.status, 0);
  assert.match(failed.err, /could not be backed up before the upgrade, so nothing was changed/);
  assert.match(failed.err, /could not connect/, "what the backup said is shown");
  assert.match(readFileSync(path.join(prefix, "dist", "cli.mjs"), "utf8"), /one/, "the old program is untouched");

  const up = install(TEMPLATE, ["--prefix", prefix, "--no-path", v2], env);
  assert.equal(up.status, 0, up.err);
  assert.match(up.out, /Backed up the house first/);
  assert.match(up.out, /backups\/teiresias-20261127T120000Z/);
  assert.equal(readFileSync(log, "utf8").trim().split("\n").length, 2, "backed up by the program that was installed, once per try");
  assert.match(readFileSync(path.join(prefix, "dist", "cli.mjs"), "utf8"), /two/);

  // --no-backup skips it (for a person with a backup of their own); a home not set up yet has nothing to back up.
  const v3 = makeArchive("linux-x64", "1.2.0", "three");
  sumsFor(v3);
  assert.equal(install(TEMPLATE, ["--prefix", prefix, "--no-path", "--no-backup", v3], env).status, 0);
  assert.equal(readFileSync(log, "utf8").trim().split("\n").length, 2);
});

test("install.sh: a folder that is not a Teiresias install is not replaced, and an archive for another system is refused", { skip }, () => {
  const archive = makeArchive("linux-x64", "1.0.0");
  sumsFor(archive);
  const prefix = path.join(scratch(), "mine");
  put(path.join(prefix, "notes.txt"), "mine\n");
  const r = install(TEMPLATE, ["--prefix", prefix, "--no-path", archive]);
  assert.notEqual(r.status, 0);
  assert.match(r.err, /is not a Teiresias install, so I will not replace it/);
  assert.equal(readFileSync(path.join(prefix, "notes.txt"), "utf8"), "mine\n");
  const mac = makeArchive("macos-arm64", "1.0.0");
  sumsFor(mac);
  const wrong = install(TEMPLATE, ["--prefix", path.join(scratch(), "app"), "--no-path", mac]);
  assert.notEqual(wrong.status, 0);
  assert.match(wrong.err, /for another system than this one/);
});

test("install.sh: --help says what it does; an unknown option is an error", { skip }, () => {
  const help = install(TEMPLATE, ["--help"]);
  assert.equal(help.status, 0);
  assert.match(help.out, /--prefix DIR/);
  assert.match(help.out, /--no-path/);
  const bad = install(TEMPLATE, ["--frobnicate"]);
  assert.notEqual(bad.status, 0);
  assert.match(bad.err, /do not know the option/);
});

test("install.sh: the archive's name is compared as text in a SHA256SUMS, not read as a pattern (a name that only matches because of its dots is not the one)", { skip }, () => {
  const archive = makeArchive("linux-x64", "1.0.0");
  const real = readFileSync(`${archive}.sha256`, "utf8").slice(0, 64);
  rmSync(`${archive}.sha256`);
  // a decoy line first: the same name with the dots standing for other characters, and a hash that would be wrong
  const decoy = path.basename(archive).replace("1.0.0", "1X0X0");
  writeFileSync(path.join(path.dirname(archive), "SHA256SUMS"), `${"b".repeat(64)}  ${decoy}\n${real} *${path.basename(archive)}\n`);
  const r = install(TEMPLATE, ["--prefix", path.join(scratch(), "app"), "--no-path", archive]);
  assert.equal(r.status, 0, r.err);
  assert.match(r.out, /matches the sha256 from .*SHA256SUMS/);
});

test("install.sh: a download goes through curl with https only, also for redirects", () => {
  const text = readFileSync(TEMPLATE, "utf8");
  assert.match(text, /curl [^\n]*--proto '=https' --proto-redir '=https' --tlsv1\.2/);
  assert.match(text, /wget [^\n]*--https-only/);
});

test("install.sh: off a terminal it prints the picked banner and the ok lines as plain ASCII, with no escape sequence, no waiting and a time column", { skip }, () => {
  const archive = makeArchive("linux-x64", "1.0.0");
  sumsFor(archive);
  const home = scratch();
  const prefix = path.join(scratch(), "app");
  const r = install(TEMPLATE, ["--prefix", prefix, "--bin-dir", path.join(home, "bin"), archive], { HOME: home, NO_COLOR: "", CI: "", TERM: "xterm-256color" });
  assert.equal(r.status, 0, r.err + r.out);
  assert.equal(r.out.includes(String.fromCharCode(27)), false, "no escape sequence when stdout is not a terminal");
  assert.match(r.out, /^[\x09\x0a\x20-\x7e]*$/, "ASCII only");
  const lines = r.out.split("\n");
  // The banner is the one Tova picked, the same rows the CLI prints (src/cli/art.ts), after one blank line.
  assert.deepEqual(lines.slice(1, 1 + BANNER.length), [...BANNER]);
  const oks = lines.filter((l) => /^ {2}ok /.test(l));
  assert.ok(oks.length >= 4, r.out);
  assert.ok(oks.some((l) => /Unpacked it and checked every file {2,}\S+s$/.test(l)), "a timing, right-aligned");
  // 80 columns: every ok line (a path goes on a line of its own under it), and every other line that holds no path of this run.
  for (const l of oks) assert.ok(l.length <= 80, `${l.length} columns: ${l}`);
  const mine = [posix(prefix), posix(home), posix(path.dirname(archive))];
  for (const l of lines) if (!mine.some((m) => l.includes(m))) assert.ok(l.length <= 80, `${l.length} columns: ${l}`);
  assert.ok(lines.some((l) => l === `     ${posix(prefix)}`), "where it was put is on a line of its own under its ok line");
});
