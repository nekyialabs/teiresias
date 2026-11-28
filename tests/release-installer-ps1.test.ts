// install.ps1, run for real with Windows PowerShell against a small archive made by the real assemble script (the
// "program" in it is a few lines of JavaScript run by a copy of this machine's node.exe). Always with --no-path and a
// temp --prefix: nothing on the PATH or in the registry is touched.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";

import { BANNER } from "../src/cli/art";

// @ts-expect-error plain JavaScript module without type declarations
import { writeZip } from "../scripts/release/lib/zip.mjs";

const skip = process.platform === "win32" ? false : "Windows only";
const roots: string[] = [];
const scratch = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), "teiresias-ps-"));
  roots.push(dir);
  return dir;
};
after(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});
const put = (file: string, text: string): void => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};

const PROGRAM = `import { existsSync } from "node:fs";
const c = process.argv[2];
if (c === "--version") console.log("teiresias 0.0.0-fake");
else if (c === "status") process.exit(existsSync(process.env.FAKE_RUNNING || "") ? 0 : 3);
`;

let nodeCopy: string | null = null;
function makeArchive(version: string, mark: string): string {
  const root = scratch();
  const build = path.join(root, "build");
  put(path.join(build, "dist", "cli.mjs"), `${PROGRAM}// ${mark}\n`);
  put(path.join(build, "migrations", "postgres", "001.sql"), "select 1;\n");
  put(path.join(build, "dashboard", "dist", "index.html"), "<!doctype html>\n");
  put(path.join(build, "dist", "THIRD-PARTY-SCOWL.txt"), "SCOWL notice\n");
  put(path.join(build, "THIRD-PARTY-NPM.txt"), "Third-party notices\n\nEvery package listed here has its licence text below.\n");
  put(path.join(build, "surface.json"), '{"format":1}\n');
  put(path.join(build, "skills", "teiresias", "SKILL.md"), "the skill\n");
  put(path.join(build, "LICENSE"), "Apache\n");
  const nodeDir = path.join(root, "node");
  mkdirSync(nodeDir);
  nodeCopy ??= process.execPath;
  copyFileSync(nodeCopy, path.join(nodeDir, "node.exe"));
  put(path.join(nodeDir, "LICENSE-node.txt"), "n\n");
  const pg = path.join(root, "pg");
  for (const n of ["postgres", "initdb", "pg_ctl", "pg_dump", "pg_restore", "psql"]) put(path.join(pg, "bin", `${n}.exe`), n);
  put(path.join(pg, "share", "extension", "vector.control"), "x");
  put(path.join(pg, "lib", "vector.dll"), "x");
  const out = path.join(root, "out");
  const r = spawnSync(process.execPath, [path.resolve("scripts/release/assemble.mjs"), "--target", "windows-x64", "--version", version, "--build", build, "--node", nodeDir, "--postgres", pg, "--out", out], { encoding: "utf8", windowsHide: true });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  return path.join(out, `teiresias-${version}-windows-x64.zip`);
}

function install(args: string[], env: Record<string, string> = {}): { status: number | null; out: string; err: string } {
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.resolve("scripts/install/install.ps1"), ...args], {
    encoding: "utf8",
    windowsHide: true,
    env: { ...process.env, ...env },
  });
  return { status: r.status, out: r.stdout, err: r.stderr };
}

test("install.ps1: a local archive with its .sha256 beside it installs with --prefix and --no-path; the same archive over it is an upgrade that leaves data alone", { skip }, () => {
  const v1 = makeArchive("1.0.0", "one");
  const v2 = makeArchive("1.1.0", "two");
  const parent = scratch();
  const prefix = path.join(parent, "app");
  put(path.join(parent, "data", "house.json"), "{}\n");
  const first = install(["--prefix", prefix, "--no-path", v1]);
  assert.equal(first.status, 0, first.err + first.out);
  assert.match(first.out, /Teiresias 1\.0\.0 is installed at/);
  assert.ok(existsSync(path.join(prefix, "teiresias.cmd")));
  assert.match(readFileSync(path.join(prefix, "dist", "cli.mjs"), "utf8"), /one/);
  const running = path.join(scratch(), "running");
  writeFileSync(running, "");
  const busy = install(["--prefix", prefix, "--no-path", v2], { FAKE_RUNNING: running });
  assert.equal(busy.status, 1);
  assert.match(busy.err, /Teiresias is running from/);
  const up = install(["--prefix", prefix, "--no-path", v2]);
  assert.equal(up.status, 0, up.err);
  assert.match(up.out, /upgraded to 1\.1\.0/);
  assert.match(readFileSync(path.join(prefix, "dist", "cli.mjs"), "utf8"), /two/);
  assert.equal(readFileSync(path.join(parent, "data", "house.json"), "utf8"), "{}\n");
  assert.deepEqual(readdirSync(parent).sort(), ["app", "data"], "no staging or old copy left behind");
});

test("install.ps1: a wrong hash, no hash, another folder's contents and an unknown option are all refused, and nothing is written", { skip }, () => {
  const archive = makeArchive("1.0.0", "one");
  const parent = scratch();
  const prefix = path.join(parent, "app");
  const wrong = install(["--prefix", prefix, "--no-path", "--sha256", "0".repeat(64), archive]);
  assert.equal(wrong.status, 1);
  assert.match(wrong.err, /does not match its sha256, so nothing was installed/);
  assert.deepEqual(readdirSync(parent), []);
  rmSync(`${archive}.sha256`);
  const none = install(["--prefix", prefix, "--no-path", archive]);
  assert.equal(none.status, 1);
  assert.match(none.err, /no sha256 to check/);
  const given = install(["--prefix", prefix, "--no-path", "--sha256", "not-hex", archive]);
  assert.match(given.err, /not 64 hexadecimal/);
  put(path.join(parent, "mine", "notes.txt"), "mine\n");
  const foreign = install(["--prefix", path.join(parent, "mine"), "--no-path", "--sha256", createHash("sha256").update(readFileSync(archive)).digest("hex"), archive]);
  assert.equal(foreign.status, 1);
  assert.match(foreign.err, /is not a Teiresias install, so I will not replace it/);
  assert.equal(readFileSync(path.join(parent, "mine", "notes.txt"), "utf8"), "mine\n");
  const unknown = install(["--frobnicate"]);
  assert.equal(unknown.status, 1);
  assert.match(unknown.err, /do not know the option --frobnicate/);
  const help = install(["--help"]);
  assert.equal(help.status, 0);
  assert.match(help.out, /--no-path/);
});


test("install.ps1: an archive with a name that climbs out of its folder is refused before anything is unpacked, and nothing lands outside", { skip }, async () => {
  const parent = scratch();
  const zip = path.join(parent, "evil.zip");
  await writeZip(zip, [
    { name: "teiresias-9-windows-x64/release.json", data: Buffer.from("{}") },
    { name: "teiresias-9-windows-x64/../../escaped.txt", data: Buffer.from("out") },
  ]);
  const sha = createHash("sha256").update(readFileSync(zip)).digest("hex");
  const work = path.join(parent, "work");
  mkdirSync(work);
  const prefix = path.join(work, "app");
  const r = install(["--prefix", prefix, "--no-path", "--sha256", sha, zip]);
  assert.equal(r.status, 1);
  assert.match(r.err, /would be put outside its folder/);
  assert.ok(!existsSync(prefix));
  assert.ok(!existsSync(path.join(parent, "escaped.txt")) && !existsSync(path.join(work, "escaped.txt")), "nothing was written outside");
  assert.deepEqual(readdirSync(work), [], "not even a staging folder is left");
});

test("install.ps1: redirected, it prints the picked banner and the ok lines as plain ASCII with no escape sequence", { skip }, () => {
  const archive = makeArchive("1.0.0", "one");
  const prefix = path.join(scratch(), "app");
  const r = install(["--prefix", prefix, "--no-path", archive]);
  assert.equal(r.status, 0, r.err + r.out);
  assert.equal(r.out.includes(String.fromCharCode(27)), false, "no escape sequence");
  assert.match(r.out, /^[\x09\x0a\x0d\x20-\x7e]*$/, "ASCII only");
  const lines = r.out.split(/\r?\n/);
  assert.deepEqual(lines.slice(1, 1 + BANNER.length), [...BANNER]);
  assert.ok(lines.some((l) => /^ {2}ok Unpacked it and checked every file {2,}\S+s$/.test(l)), "a timing, right-aligned");
  // 80 columns: every ok line (a path goes on a line of its own under it), and every other line that holds no path of this run.
  for (const l of lines.filter((x) => /^ {2}ok /.test(x))) assert.ok(l.length <= 80, `${l.length} columns: ${l}`);
  const mine = [prefix, path.dirname(archive)];
  for (const l of lines) if (!mine.some((m) => l.includes(m))) assert.ok(l.length <= 80, `${l.length} columns: ${l}`);
  assert.ok(lines.includes(`     ${prefix}`), "where it was put is on a line of its own under its ok line");
});
