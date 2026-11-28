// The release archive: the zip and tar helpers, the pinned Node, the assembly of an archive from its pieces, and the
// installers that are generated for a release. Pieces are tiny fakes in temp folders; the real ones are put together
// in CI (.github/workflows/release.yml) and by hand, see docs/install.md.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";

// @ts-expect-error plain JavaScript modules without type declarations
import { extractZip, listZip, writeZip, crc32 } from "../scripts/release/lib/zip.mjs";
// @ts-expect-error plain JavaScript modules without type declarations
import { createTarGz, extractTar } from "../scripts/release/lib/tar.mjs";
// @ts-expect-error plain JavaScript modules without type declarations
import { keep } from "../scripts/release/windows-postgres.mjs";
// @ts-expect-error plain JavaScript modules without type declarations
import { makeInstallers, pinsFromSums } from "../scripts/release/make-installers.mjs";

const roots: string[] = [];
const scratch = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), "teiresias-rel-"));
  roots.push(dir);
  return dir;
};
after(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

const ASSEMBLE = path.resolve("scripts/release/assemble.mjs");
const FETCH_NODE = path.resolve("scripts/release/fetch-node.mjs");

function node(script: string, args: string[]): { status: number | null; out: string } {
  const r = spawnSync(process.execPath, [script, ...args], { encoding: "utf8", windowsHide: true });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

function put(file: string, text: string, mode?: number): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  if (mode !== undefined) chmodSync(file, mode);
}

/** The pieces an archive is made from, as tiny fakes. */
function pieces(windows: boolean): { build: string; nodeDir: string; pg: string } {
  const root = scratch();
  const build = path.join(root, "build");
  put(path.join(build, "dist", "cli.mjs"), "console.log('teiresias');\n");
  put(path.join(build, "dist", "THIRD-PARTY-SCOWL.txt"), "SCOWL notice\n");
  put(path.join(build, "migrations", "postgres", "001_a.sql"), "select 1;\n");
  put(path.join(build, "dashboard", "dist", "index.html"), "<!doctype html>\n");
  put(path.join(build, "dashboard", "dist", "assets", "app.js"), "//\n");
  put(path.join(build, "THIRD-PARTY-NPM.txt"), "Third-party notices\n\nEvery package listed here has its licence text below.\n");
  put(path.join(build, "LICENSE"), "Apache License\n");
  put(path.join(build, "surface.json"), '{"format":1}\n');
  put(path.join(build, "skills", "teiresias", "SKILL.md"), "---\nname: teiresias\n---\nthe skill\n");
  put(path.join(build, "skills", "teiresias", "references", "meaning.md"), "meaning\n");
  put(path.join(build, "skills", "teiresias", "references", "generated", "tools.md"), "tools\n");
  put(path.join(build, "skills", "teiresias", "hooks", "cue.mjs"), "// the hook\n");
  const nodeDir = path.join(root, "node");
  put(path.join(nodeDir, windows ? "node.exe" : "node"), "not a real node\n", 0o755);
  put(path.join(nodeDir, "LICENSE-node.txt"), "Node licence\n");
  const pg = path.join(root, "postgres");
  const exe = (n: string): string => (windows ? `${n}.exe` : n);
  for (const n of ["postgres", "initdb", "pg_ctl", "pg_dump", "pg_restore", "psql"]) put(path.join(pg, "bin", exe(n)), `${n}\n`, 0o755);
  put(path.join(pg, "share", "extension", "vector.control"), "default_version = '0.8.7'\n");
  put(path.join(pg, "lib", windows ? "vector.dll" : "vector.so"), "v\n");
  put(path.join(pg, "LICENSE-postgresql.txt"), "PostgreSQL licence\n");
  put(path.join(pg, "LICENSE-pgvector.txt"), "pgvector licence\n");
  put(path.join(pg, "SHA256SUMS"), "stale list from the bundle\n");
  return { build, nodeDir, pg };
}

test("zip: what is written reads back, in order, with sizes, checksums and file modes", async () => {
  const dir = scratch();
  const big = Buffer.from("teiresias ".repeat(5000));
  await writeZip(path.join(dir, "a.zip"), [
    { name: "top/", dir: true },
    { name: "top/hello.txt", data: Buffer.from("hello\n") },
    { name: "top/run.sh", data: Buffer.from("#!/bin/sh\n"), mode: 0o755 },
    { name: "top/big.txt", data: big },
    { name: "top/empty", data: Buffer.alloc(0) },
    { name: "top/naïve ✓.txt", data: Buffer.from("utf-8 names\n") },
  ]);
  const entries = listZip(path.join(dir, "a.zip"));
  assert.deepEqual(entries.map((e: { name: string }) => e.name), ["top/", "top/hello.txt", "top/run.sh", "top/big.txt", "top/empty", "top/naïve ✓.txt"]);
  assert.equal(entries.find((e: { name: string }) => e.name === "top/big.txt").method, 8, "a large text file is deflated");
  assert.equal(entries.find((e: { name: string }) => e.name === "top/run.sh").mode & 0o777, 0o755);
  const out = path.join(dir, "out");
  extractZip(path.join(dir, "a.zip"), out);
  assert.equal(readFileSync(path.join(out, "top", "hello.txt"), "utf8"), "hello\n");
  assert.deepEqual(readFileSync(path.join(out, "top", "big.txt")), big);
  assert.equal(readFileSync(path.join(out, "top", "naïve ✓.txt"), "utf8"), "utf-8 names\n");
  if (process.platform !== "win32") assert.equal(statSync(path.join(out, "top", "run.sh")).mode & 0o777, 0o755);
  assert.equal(crc32(Buffer.from("123456789")), 0xcbf43926);
});

test("zip: Windows' own unpacker reads it (where there is one), a name that climbs out of its folder is refused, and a damaged file is noticed", async () => {
  const dir = scratch();
  await writeZip(path.join(dir, "ok.zip"), [{ name: "t/a.txt", data: Buffer.from("a\n") }]);
  if (process.platform === "win32") {
    const script = `Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::ExtractToDirectory('${path.join(dir, "ok.zip")}', '${path.join(dir, "dotnet")}'); Get-Content '${path.join(dir, "dotnet", "t", "a.txt")}'`;
    assert.equal(execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8", windowsHide: true }).trim(), "a");
  }
  await writeZip(path.join(dir, "slip.zip"), [{ name: "../escape.txt", data: Buffer.from("x") }]);
  assert.throws(() => extractZip(path.join(dir, "slip.zip"), path.join(dir, "o1")), /outside its folder/);
  assert.ok(!existsSync(path.join(dir, "escape.txt")));
  const bytes = readFileSync(path.join(dir, "ok.zip"));
  bytes[40] ^= 0xff; // a byte of the file's content
  writeFileSync(path.join(dir, "bad.zip"), bytes);
  assert.throws(() => extractZip(path.join(dir, "bad.zip"), path.join(dir, "o2")), /damaged/);
});

test("the pinned Node: five targets, each with a file name for the pinned version and a 64-digit sha256; a download that does not match is refused unopened", () => {
  const pins = JSON.parse(readFileSync("scripts/release/pins.json", "utf8"));
  assert.deepEqual(Object.keys(pins.node.targets).sort(), ["linux-arm64", "linux-x64", "macos-arm64", "macos-x64", "windows-x64"]);
  assert.match(pins.node.version, /^\d+\.\d+\.\d+$/);
  for (const [target, pin] of Object.entries(pins.node.targets) as [string, { file: string; sha256: string }][]) {
    assert.match(pin.sha256, /^[0-9a-f]{64}$/, target);
    assert.ok(pin.file.includes(`v${pins.node.version}-`), `${target}: ${pin.file}`);
  }
  assert.match(pins.node.baseUrl, new RegExp(`^https://nodejs\\.org/dist/v${pins.node.version.replaceAll(".", "\\.")}/$`));
  assert.match(pins.postgres.windowsZip.sha256, /^[0-9a-f]{64}$/);
  const dir = scratch();
  const fake = path.join(dir, pins.node.targets["linux-x64"].file);
  writeFileSync(fake, "this is not node");
  const refused = node(FETCH_NODE, ["--target", "linux-x64", "--out", path.join(dir, "out"), "--archive", fake]);
  assert.equal(refused.status, 1);
  assert.match(refused.out, /has sha256 [0-9a-f]{64}, and the pinned value is/);
  assert.match(refused.out, /Nothing was unpacked/);
  assert.ok(!existsSync(path.join(dir, "out", "node")));
  assert.equal(node(FETCH_NODE, ["--target", "plan9-mips", "--out", dir]).status, 1);
});

test("the Windows Postgres bundle keeps bin, lib and share and EDB's two licence files, and leaves pgAdmin, docs and headers behind", () => {
  for (const kept of ["pgsql/bin/postgres.exe", "pgsql/lib/libpq.dll", "pgsql/share/postgresql.conf.sample", "pgsql/server_license.txt", "pgsql/commandlinetools_3rd_party_licenses.txt", "pgsql/lib/vector.dll"]) assert.equal(keep(kept), true, kept);
  for (const left of ["pgsql/pgAdmin 4/runtime/pgAdmin4.exe", "pgsql/doc/postgresql/html/index.html", "pgsql/include/libpq-fe.h", "pgsql/StackBuilder/bin/x.exe", "pgsql/lib/libpq.lib", "pgsql/lib/pgxs/src/Makefile.global", "pgsql/pgAdmin_license.txt", "other/bin/x.exe"]) assert.equal(keep(left), false, left);
});

test("assemble (Windows): a zip with one top folder holding the layout docs/install.md describes, a CRLF launcher, the licences and a SHA256SUMS that matches", async () => {
  const { build, nodeDir, pg } = pieces(true);
  // what this version promises to keep stable (scripts/release/surface.ts) travels in the archive, for `teiresias compat`
  const out = path.join(scratch(), "out");
  const r = node(ASSEMBLE, ["--target", "windows-x64", "--version", "9.9.9-test", "--commit", "abc1234", "--build", build, "--node", nodeDir, "--postgres", pg, "--out", out]);
  assert.equal(r.status, 0, r.out);
  const archive = path.join(out, "teiresias-9.9.9-test-windows-x64.zip");
  const sidecar = readFileSync(`${archive}.sha256`, "utf8");
  assert.match(sidecar, /^[0-9a-f]{64}  teiresias-9\.9\.9-test-windows-x64\.zip\n$/);
  const unpacked = path.join(scratch(), "u");
  extractZip(archive, unpacked);
  assert.deepEqual(readdirSync(unpacked), ["teiresias-9.9.9-test-windows-x64"]);
  const top = path.join(unpacked, "teiresias-9.9.9-test-windows-x64");
  for (const f of ["dist/cli.mjs", "migrations/postgres/001_a.sql", "dashboard/dist/index.html", "dashboard/dist/assets/app.js", "runtime/node.exe", "runtime/LICENSE-node.txt", "postgres/bin/postgres.exe", "postgres/share/extension/vector.control", "postgres/lib/vector.dll", "postgres/LICENSE-pgvector.txt", "LICENSE", "THIRD-PARTY.txt", "THIRD-PARTY-NPM.txt", "release.json", "surface.json", "teiresias.cmd", "SHA256SUMS"]) assert.ok(existsSync(path.join(top, f)), f);
  // (goto) 2>nul ends the batch file before the program runs: the folder it is in can be swapped by an update while it runs, and the exit code is the program's.
  assert.equal(readFileSync(path.join(top, "teiresias.cmd"), "utf8"), '@echo off\r\n(goto) 2>nul & "%~dp0runtime\\node.exe" "%~dp0dist\\cli.mjs" %*\r\n');
  const release = JSON.parse(readFileSync(path.join(top, "release.json"), "utf8"));
  assert.deepEqual({ os: release.os, arch: release.arch, version: release.version, commit: release.commit }, { os: "windows", arch: "x64", version: "9.9.9-test", commit: "abc1234" });
  assert.match(readFileSync(path.join(top, "THIRD-PARTY.txt"), "utf8"), /LICENSE-postgresql\.txt/);
  // SCOWL's notice travels with the word list inside the program: named in THIRD-PARTY.txt, and its own file is in the archive.
  assert.match(readFileSync(path.join(top, "THIRD-PARTY.txt"), "utf8"), /SCOWL.*Kevin Atkinson[\s\S]*THIRD-PARTY-SCOWL\.txt/);
  assert.ok(existsSync(path.join(top, "THIRD-PARTY-SCOWL.txt")));
  assert.equal(readFileSync(path.join(top, "THIRD-PARTY-SCOWL.txt"), "utf8"), "SCOWL notice\n");
  assert.ok(readFileSync(path.join(top, "SHA256SUMS"), "utf8").includes("  THIRD-PARTY-SCOWL.txt"));
  const sums = readFileSync(path.join(top, "SHA256SUMS"), "utf8").trim().split("\n");
  assert.ok(sums.length >= 14);
  assert.ok(!sums.some((l) => l.endsWith("  SHA256SUMS")), "the list does not list itself");
  assert.ok(!readFileSync(path.join(top, "SHA256SUMS"), "utf8").includes("stale list"), "the bundle's own list was replaced");
  const { createHash } = await import("node:crypto");
  for (const line of sums) {
    const [hash, name] = [line.slice(0, 64), line.slice(66)];
    assert.equal(createHash("sha256").update(readFileSync(path.join(top, name))).digest("hex"), hash, name);
  }
  // the whole tree can be put where the program looks for its files
  assert.ok(existsSync(path.join(top, "migrations", "postgres")) && existsSync(path.join(top, "dist", "cli.mjs")));
  // the skill ships whole (SKILL.md, references, the generated pages, the hook), under the archive's SHA256SUMS like every other file:
  // `teiresias skill install` copies it from here, and an update checks it with the rest
  const skillFiles = ["skills/teiresias/SKILL.md", "skills/teiresias/references/meaning.md", "skills/teiresias/references/generated/tools.md", "skills/teiresias/hooks/cue.mjs"];
  for (const f of skillFiles) {
    assert.ok(existsSync(path.join(top, f)), f);
    assert.ok(sums.some((l) => l.endsWith(`  ${f}`)), `${f} is in SHA256SUMS`);
  }
  assert.equal(readFileSync(path.join(top, "skills", "teiresias", "hooks", "cue.mjs"), "utf8"), "// the hook\n");
});

test("assemble refuses a build folder without the skill: an archive without it would leave a house with nothing to install", () => {
  const { build, nodeDir, pg } = pieces(true);
  rmSync(path.join(build, "skills"), { recursive: true });
  const out = path.join(scratch(), "out");
  const r = node(ASSEMBLE, ["--target", "windows-x64", "--version", "1.0.0", "--build", build, "--node", nodeDir, "--postgres", pg, "--out", out]);
  assert.equal(r.status, 1);
  assert.match(r.out, /is missing skills\/teiresias\/SKILL\.md/);
  assert.ok(!existsSync(path.join(out, "teiresias-1.0.0-windows-x64.zip")));
});

test("the real skill folder is what release.yml gathers and assemble copies: SKILL.md, references with generated pages, and the hook are all there to ship", () => {
  for (const f of ["SKILL.md", "references/meaning.md", "references/updating-safely.md", "references/generated/tools.md", "hooks/cue.mjs"]) assert.ok(existsSync(path.join("skills", "teiresias", f)), f);
  const workflow = readFileSync(".github/workflows/release.yml", "utf8");
  assert.match(workflow, /cp -r skills "\$RUNNER_TEMP\/input\/skills"/);
});

test("assemble (Linux): a tar.gz made from a Postgres tarball, with an executable launcher and the same layout", { skip: spawnSync("tar", ["--version"], { windowsHide: true }).error ? "no tar on this system" : false }, () => {
  const { build, nodeDir, pg } = pieces(false);
  const parent = scratch();
  // the Unix bundle is a tarball with one top folder
  const wrapped = path.join(parent, "wrap");
  mkdirSync(wrapped);
  const top = path.join(wrapped, "postgres-18.6-pgvector-0.8.7-linux-x64");
  mkdirSync(top);
  execFileSync(process.execPath, ["-e", `require("fs").cpSync(${JSON.stringify(pg)}, ${JSON.stringify(top)}, {recursive:true})`], { windowsHide: true });
  const tarball = path.join(parent, "postgres.tar.gz");
  createTarGz(tarball, wrapped, "postgres-18.6-pgvector-0.8.7-linux-x64");
  const out = path.join(parent, "out");
  const r = node(ASSEMBLE, ["--target", "linux-x64", "--version", "9.9.9-test", "--build", build, "--node", nodeDir, "--postgres", tarball, "--out", out]);
  assert.equal(r.status, 0, r.out);
  const archive = path.join(out, "teiresias-9.9.9-test-linux-x64.tar.gz");
  assert.ok(existsSync(archive));
  const unpacked = path.join(scratch(), "u");
  mkdirSync(unpacked);
  extractTar(archive, unpacked);
  const root = path.join(unpacked, "teiresias-9.9.9-test-linux-x64");
  for (const f of ["teiresias", "runtime/node", "dist/cli.mjs", "postgres/bin/postgres", "postgres/lib/vector.so", "SHA256SUMS", "release.json", "skills/teiresias/SKILL.md", "skills/teiresias/hooks/cue.mjs"]) assert.ok(existsSync(path.join(root, f)), f);
  assert.match(readFileSync(path.join(root, "teiresias"), "utf8"), /^#!\/bin\/sh\n[\s\S]*exec "\$here\/runtime\/node" "\$here\/dist\/cli\.mjs" "\$@"\n$/);
  assert.ok(!readFileSync(path.join(root, "SHA256SUMS"), "utf8").includes("stale list"));
  if (process.platform !== "win32") {
    assert.equal(statSync(path.join(root, "teiresias")).mode & 0o111, 0o111);
    assert.equal(statSync(path.join(root, "runtime", "node")).mode & 0o111, 0o111);
  }
});

test("assemble refuses a build folder with no surface.json: an archive without it would not ship", () => {
  const { build, nodeDir, pg } = pieces(true);
  rmSync(path.join(build, "surface.json"));
  const out = path.join(scratch(), "out");
  const r = node(ASSEMBLE, ["--target", "windows-x64", "--version", "1.0.0", "--build", build, "--node", nodeDir, "--postgres", pg, "--out", out]);
  assert.equal(r.status, 1);
  assert.match(r.out, /is missing surface\.json/);
  assert.ok(!existsSync(path.join(out, "teiresias-1.0.0-windows-x64.zip")));
});

test("assemble refuses an incomplete set of pieces, in plain words", () => {
  const { build, nodeDir, pg } = pieces(true);
  rmSync(path.join(pg, "share", "extension", "vector.control"));
  const out = path.join(scratch(), "out");
  const r = node(ASSEMBLE, ["--target", "windows-x64", "--version", "1.0.0", "--build", build, "--node", nodeDir, "--postgres", pg, "--out", out]);
  assert.equal(r.status, 1);
  assert.match(r.out, /the Postgres bundle is missing share\/extension\/vector\.control/);
  assert.ok(!existsSync(path.join(out, "teiresias-1.0.0-windows-x64.zip")));
  assert.equal(node(ASSEMBLE, ["--target", "windows-x64"]).status, 2);
});

test("installers made for a release carry that release's version, address and hashes, and nothing else changes", () => {
  const sums = [
    `${"a".repeat(64)}  teiresias-1.2.3-linux-x64.tar.gz`,
    `${"b".repeat(64)}  teiresias-1.2.3-linux-arm64.tar.gz`,
    `${"c".repeat(64)}  teiresias-1.2.3-macos-arm64.tar.gz`,
    `${"d".repeat(64)}  teiresias-1.2.3-macos-x64.tar.gz`,
    `${"e".repeat(64)}  teiresias-1.2.3-windows-x64.zip`,
    `${"f".repeat(64)}  teiresias-1.2.2-windows-x64.zip`,
  ].join("\n");
  assert.equal(pinsFromSums(sums, "1.2.3")["windows-x64"], "e".repeat(64));
  const out = path.join(scratch(), "inst");
  makeInstallers({ sums, version: "1.2.3", baseUrl: "https://example.org/releases/v1.2.3/", out });
  const sh = readFileSync(path.join(out, "install.sh"), "utf8");
  assert.match(sh, /^RELEASE_VERSION="1\.2\.3"$/m);
  assert.match(sh, /^RELEASE_BASE_URL="https:\/\/example\.org\/releases\/v1\.2\.3\/"$/m);
  assert.match(sh, new RegExp(`^PIN_linux_x64="${"a".repeat(64)}"$`, "m"));
  assert.match(sh, new RegExp(`^PIN_macos_x64="${"d".repeat(64)}"$`, "m"));
  const ps = readFileSync(path.join(out, "install.ps1"), "utf8");
  assert.match(ps, new RegExp(`^\\$PinWindowsX64 = '${"e".repeat(64)}'$`, "m"));
  const template = readFileSync("scripts/install/install.sh", "utf8").replace(/\r\n/g, "\n");
  const changed = sh.split("\n").filter((line, i) => line !== template.split("\n")[i]);
  assert.equal(changed.length, 6, "only the six pin lines differ from the template");
  assert.throws(() => makeInstallers({ sums, version: "9.9.9", out }), /no archive of version 9\.9\.9/);
  assert.throws(() => makeInstallers({ sums, version: "1.2.3", baseUrl: "http://example.org/", out }), /https/);
  // the template in the repository carries no pins: it cannot be tricked into trusting a download
  assert.match(template, /^RELEASE_VERSION=""$/m);
  assert.match(template, /^PIN_linux_x64=""$/m);
});

test("installers: the base address is checked strictly, because it is written into a shell script and a PowerShell script", () => {
  const sums = `${"a".repeat(64)}  teiresias-1.2.3-linux-x64.tar.gz`;
  const out = path.join(scratch(), "inst");
  for (const ok of ["https://example.org/releases/v1.2.3/", "https://example.org", "https://dl.example.org:8443/a_b-c.d/~x%20y+z@w"]) {
    assert.doesNotThrow(() => makeInstallers({ sums, version: "1.2.3", baseUrl: ok, out }), ok);
  }
  for (const bad of ['https://example.org/"; rm -rf ~; "', "https://example.org/a b", "https://example.org/$HOME", "https://example.org/`id`", "https://example.org/a'b", "https://example.org/a\\b", "https://example.org/a;b", "https://example.org/a&b", "https://example.org/a\nb", "http://example.org/", "https://", "https://example.org/{x}", "javascript:alert(1)"]) {
    assert.throws(() => makeInstallers({ sums, version: "1.2.3", baseUrl: bad, out }), /base address/, JSON.stringify(bad));
  }
});

test("assemble refuses a build folder without the npm notices, or with notices that were not finished", () => {
  const { build, nodeDir, pg } = pieces(true);
  const out = path.join(scratch(), "out");
  const args = ["--target", "windows-x64", "--version", "1.0.0", "--build", build, "--node", nodeDir, "--postgres", pg, "--out", out];
  writeFileSync(path.join(build, "THIRD-PARTY-NPM.txt"), "a list somebody typed\n");
  const unfinished = node(ASSEMBLE, args);
  assert.equal(unfinished.status, 1);
  assert.match(unfinished.out, /not a finished notices file/);
  rmSync(path.join(build, "THIRD-PARTY-NPM.txt"));
  const missing = node(ASSEMBLE, args);
  assert.equal(missing.status, 1);
  assert.match(missing.out, /missing THIRD-PARTY-NPM\.txt/);
  assert.ok(!existsSync(out) || readdirSync(out).length === 0, "no archive was made");
});

test("notices: every production package gets its licence text (from a licence file, else the README's license section), and a package with none fails the run", () => {
  const root = scratch();
  const project = (dir: string, packages: Record<string, { files?: Record<string, string>; dev?: boolean; license?: string }>): void => {
    const lock: { lockfileVersion: number; packages: Record<string, unknown> } = { lockfileVersion: 3, packages: { "": { name: "x" } } };
    for (const [name, p] of Object.entries(packages)) {
      lock.packages[`node_modules/${name}`] = { version: "1.0.0", license: p.license ?? "MIT", ...(p.dev ? { dev: true } : {}) };
      for (const [file, text] of Object.entries(p.files ?? {})) put(path.join(dir, "node_modules", name, file), text);
    }
    put(path.join(dir, "package-lock.json"), JSON.stringify(lock));
  };
  const MIT = "Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the Software), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies.";
  project(root, {
    alpha: { files: { LICENSE: `MIT\nCopyright (c) A\n${MIT}\n` } },
    beta: { files: { "LICENSE.md": `ISC\n${MIT}\n`, "README.md": "# beta\n" }, license: "ISC" },
    gamma: { files: { "README.md": `# gamma\n\n## License\n\nCopyright (c) G\n\n${MIT}\n\n## Other\n\nnot this\n` } },
    "dev-only": { dev: true }, // not shipped: needs nothing
  });
  project(path.join(root, "dashboard"), { delta: { files: { COPYING: `Copying\n${MIT}\n` } } });
  const ok = node(path.resolve("scripts/release/notices.mjs"), ["--root", root, "--out", path.join(root, "N.txt")]);
  assert.equal(ok.status, 0, ok.out);
  const text = readFileSync(path.join(root, "N.txt"), "utf8");
  assert.match(text, /Every package listed here has its licence text below\./);
  for (const name of ["alpha@1.0.0  (MIT)", "beta@1.0.0  (ISC)", "gamma@1.0.0  (MIT)", "delta@1.0.0  (MIT)"]) assert.ok(text.includes(`--- ${name}`), name);
  assert.ok(!text.includes("dev-only"), "a development-only package is not listed");
  assert.match(text, /Copyright \(c\) G/);
  assert.doesNotMatch(text, /not this/, "only the license section of a README, not the rest of it");
  assert.match(text, /the program \(dist\/cli\.mjs\): 3 packages[\s\S]*the dashboard \(dashboard\/dist\): 1 packages/);

  project(path.join(root, "dashboard"), { delta: { files: { COPYING: `Copying\n${MIT}\n` } }, nolicence: { files: { "README.md": "# nothing here\n" } } });
  const failed = node(path.resolve("scripts/release/notices.mjs"), ["--root", root, "--out", path.join(root, "M.txt")]);
  assert.equal(failed.status, 1);
  assert.match(failed.out, /nolicence@1\.0\.0 \(MIT\) has no licence file/);
  assert.ok(!existsSync(path.join(root, "M.txt")), "nothing was written");
});

test("notices: for this repository every production package of the program and the dashboard has its licence text", { skip: existsSync("node_modules/pg") && existsSync("dashboard/node_modules/react") ? false : "dependencies are not installed here" }, () => {
  const out = path.join(scratch(), "N.txt");
  const r = node(path.resolve("scripts/release/notices.mjs"), ["--out", out]);
  assert.equal(r.status, 0, r.out);
  const text = readFileSync(out, "utf8");
  for (const name of ["pg@", "pg-pool@", "pgpass@", "pg-types@", "react@", "react-dom@", "react-router@"]) assert.ok(text.includes(`--- ${name}`), name);
  assert.ok(!/\n--- (vite|typescript|tsx|esbuild)@/.test(text), "tools that only build are not listed");
});
