// scripts/release/ci/publish-draft.sh and check-bundles.sh, run for real with `sh` against small fake files. `gh` is a shell script that
// writes down what it was asked and answers as a repository would; no network is used. What the real GitHub does with a draft is only
// proved by a real run of the release workflow.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";

// The scripts are bash (#!/usr/bin/env bash; set -o pipefail), so they are run with bash. On Windows, "sh" is Git's bash; "bash"
// could be WSL's, which sees other paths. Elsewhere "sh" may be dash (Ubuntu), which refuses pipefail.
const SHELL = process.platform === "win32" ? "sh" : "bash";
const haveTools = spawnSync("sh", ["-c", "command -v tar >/dev/null && command -v sha256sum >/dev/null && command -v sed >/dev/null"], { windowsHide: true }).status === 0;
const skip = haveTools ? false : "needs sh, tar, sed and sha256sum";

const roots: string[] = [];
const scratch = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), "teiresias-publish-"));
  roots.push(dir);
  return dir;
};
after(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

// `sh` reads POSIX-style paths; on Windows (Git for Windows) C:\x\y is /c/x/y.
const posix = (p: string): string => (process.platform === "win32" ? p.replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`).replaceAll("\\", "/") : p);
const put = (file: string, text: string | Buffer, mode?: number): void => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  if (mode !== undefined) chmodSync(file, mode);
};
const sha = (bytes: string): string => createHash("sha256").update(bytes).digest("hex");

// ─── publish-draft.sh ────────────────────────────────────────────────────────────

const FAKE_GH = `#!/bin/sh
# stands in for gh: writes down each call; "release view" says there is no such release unless FAKE_EXISTS is set
echo "$@" >> "$FAKE_LOG"
if [ "$1 $2" = "release view" ]; then [ -n "\${FAKE_EXISTS:-}" ] && exit 0; exit 1; fi
if [ "$1 $2" = "release create" ]; then
  while [ $# -gt 0 ]; do
    if [ "$1" = "--notes-file" ]; then cp "$2" "$FAKE_NOTES"; fi
    shift
  done
  exit 0
fi
echo "unexpected gh call: $*" >&2
exit 9
`;

const TARGETS: Record<string, string> = { "linux-x64": "tar.gz", "linux-arm64": "tar.gz", "macos-arm64": "tar.gz", "macos-x64": "tar.gz", "windows-x64": "zip" };

interface Rig {
  root: string;
  release: string;
  feed: string;
  notes: string;
  log: string;
  notesCopy: string;
  bin: string;
}

/** The files the assemble and feed jobs hand over for `version`, a notes file, and a `gh` on the path. */
function rig(version: string, notesText = "- Search is faster\nOne more thing\n"): Rig {
  const root = scratch();
  const release = path.join(root, "release");
  const feed = path.join(root, "feed");
  const sums: string[] = [];
  for (const [target, ext] of Object.entries(TARGETS)) {
    const name = `teiresias-${version}-${target}.${ext}`;
    const body = `archive of ${target}\n`;
    put(path.join(release, name), body);
    put(path.join(release, `${name}.sha256`), `${sha(body)}  ${name}\n`);
    sums.push(`${sha(body)}  ${name}`);
  }
  put(path.join(release, "SHA256SUMS"), `${sums.join("\n")}\n`);
  put(path.join(release, "install.sh"), "#!/bin/sh\n");
  put(path.join(release, "install.ps1"), "# ps\n");
  put(path.join(feed, "releases.json"), `{ "format": 1, "releases": [ { "version": "${version}" } ] }\n`);
  put(path.join(feed, "releases.json.sig"), "c2ln\n");
  put(path.join(feed, `surface-${version}.json`), "{}\n");
  const notes = path.join(root, "release-notes.txt");
  put(notes, notesText);
  const bin = path.join(root, "bin");
  put(path.join(bin, "gh"), FAKE_GH, 0o755);
  return { root, release, feed, notes, log: path.join(root, "gh.log"), notesCopy: path.join(root, "notes.out"), bin };
}

function publish(r: Rig, tag: string, version: string, extraEnv: Record<string, string> = {}): { status: number | null; out: string } {
  const result = spawnSync(SHELL, [posix(path.resolve("scripts/release/ci/publish-draft.sh")), posix(r.release), posix(r.feed), posix(r.notes), tag, version], {
    encoding: "utf8",
    windowsHide: true,
    env: { ...process.env, PATH: `${posix(r.bin)}:${process.env.PATH ?? ""}`, FAKE_LOG: posix(r.log), FAKE_NOTES: posix(r.notesCopy), ...extraEnv },
  });
  return { status: result.status, out: `${result.stdout}${result.stderr}` };
}

const calls = (r: Rig): string[] => (existsSync(r.log) ? readFileSync(r.log, "utf8").split("\n").filter(Boolean) : []);

test("publish-draft: makes one draft for the tag, with every file a house and a person need, and the notes as a list", { skip }, () => {
  const r = rig("3.2.0");
  const { status, out } = publish(r, "v3.2.0", "3.2.0");
  assert.equal(status, 0, out);
  const made = calls(r).filter((c) => c.startsWith("release create"));
  assert.equal(made.length, 1);
  const call = made[0];
  assert.match(call, /^release create v3\.2\.0 --draft --verify-tag --title Teiresias 3\.2\.0 --notes-file /);
  assert.doesNotMatch(call, /--prerelease/);
  for (const name of [
    ...Object.entries(TARGETS).flatMap(([t, ext]) => [`teiresias-3.2.0-${t}.${ext}`, `teiresias-3.2.0-${t}.${ext}.sha256`]),
    "SHA256SUMS",
    "install.sh",
    "install.ps1",
    "releases.json",
    "releases.json.sig",
    "surface-3.2.0.json",
  ]) {
    assert.ok(call.includes(`/${name}`) && call.split(" ").some((a) => a.endsWith(`/${name}`)), `${name} is attached`);
  }
  // Nothing but a look and a create: never a publish, an edit, a delete.
  assert.deepEqual(calls(r).map((c) => c.split(" ").slice(0, 2).join(" ")), ["release view", "release create"]);
  const notes = readFileSync(r.notesCopy, "utf8");
  assert.match(notes, /^- Search is faster\n- One more thing\n/);
  assert.match(notes, /sha256sum -c SHA256SUMS/);
  assert.match(out, /DRAFT/);
});

test("publish-draft: a candidate (a suffix in the version) is a pre-release, so 'latest' never serves it", { skip }, () => {
  const r = rig("3.2.0-rc.1");
  const { status, out } = publish(r, "v3.2.0-rc.1", "3.2.0-rc.1");
  assert.equal(status, 0, out);
  assert.match(calls(r).find((c) => c.startsWith("release create")) ?? "", / --prerelease /);
});

test("publish-draft: a development version, a tag that is not the version, or a tag with a release already makes nothing", { skip }, () => {
  const dev = rig("3.2.0-dev.abc1234");
  const a = publish(dev, "v3.2.0-dev.abc1234", "3.2.0-dev.abc1234");
  assert.equal(a.status, 1);
  assert.match(a.out, /development build/);
  assert.deepEqual(calls(dev), []);

  const wrong = rig("3.2.0");
  const b = publish(wrong, "v3.2.1", "3.2.0");
  assert.equal(b.status, 1);
  assert.match(b.out, /is not v3\.2\.0/);
  assert.deepEqual(calls(wrong), []);

  const taken = rig("3.2.0");
  const c = publish(taken, "v3.2.0", "3.2.0", { FAKE_EXISTS: "1" });
  assert.equal(c.status, 1);
  assert.match(c.out, /already has a release/);
  assert.deepEqual(calls(taken).map((x) => x.split(" ").slice(0, 2).join(" ")), ["release view"]);
});

test("publish-draft: a file missing, an archive that is not what SHA256SUMS says, or a list for another version makes nothing", { skip }, () => {
  const missing = rig("3.2.0");
  rmSync(path.join(missing.release, "teiresias-3.2.0-macos-x64.tar.gz"));
  const a = publish(missing, "v3.2.0", "3.2.0");
  assert.equal(a.status, 1);
  assert.match(a.out, /teiresias-3\.2\.0-macos-x64\.tar\.gz is missing/);
  assert.deepEqual(calls(missing), []);

  const noSig = rig("3.2.0");
  rmSync(path.join(noSig.feed, "releases.json.sig"));
  assert.match(publish(noSig, "v3.2.0", "3.2.0").out, /releases\.json\.sig is missing/);
  assert.deepEqual(calls(noSig), []);

  const changed = rig("3.2.0");
  put(path.join(changed.release, "teiresias-3.2.0-linux-x64.tar.gz"), "not the archive that was summed\n");
  const b = publish(changed, "v3.2.0", "3.2.0");
  assert.equal(b.status, 1);
  assert.match(b.out, /do not match SHA256SUMS/);
  assert.deepEqual(calls(changed), []);

  const other = rig("3.2.0");
  put(path.join(other.feed, "releases.json"), '{ "format": 1, "releases": [ { "version": "3.1.0" } ] }\n');
  assert.match(publish(other, "v3.2.0", "3.2.0").out, /does not name 3\.2\.0/);
  assert.deepEqual(calls(other), []);

  const noNotes = rig("3.2.0", "\n  \n");
  assert.match(publish(noNotes, "v3.2.0", "3.2.0").out, /has no notes in it/);
  assert.deepEqual(calls(noNotes).filter((c) => c.startsWith("release create")), []);
});

// ─── check-bundles.sh ────────────────────────────────────────────────────────────

const PINS = JSON.parse(readFileSync("scripts/release/pins.json", "utf8")).postgres as { version: string; pgvector: string; windowsEdbVersion: string };

/** A bundles folder as the workflows leave it: a folder per artifact, a tarball with one top folder, and its .sha256. */
function bundles(options: { skipTarget?: string; topName?: string } = {}): string {
  const root = scratch();
  for (const t of ["linux-x64", "linux-arm64", "macos-arm64", "macos-x64"]) {
    if (t === options.skipTarget) continue;
    const name = `postgres-${PINS.version}-pgvector-${PINS.pgvector}-${t}`;
    const stage = path.join(root, "stage", options.topName ?? name);
    put(path.join(stage, "bin", "postgres"), "pg", 0o755);
    const dir = path.join(root, "bundles", name);
    mkdirSync(dir, { recursive: true });
    const made = spawnSync("tar", ["-czf", posix(path.join(dir, `${name}.tar.gz`)), "-C", posix(path.join(root, "stage")), options.topName ?? name], { windowsHide: true });
    assert.equal(made.status, 0, String(made.stderr));
    const sums = spawnSync("sh", ["-c", `cd '${posix(dir)}' && sha256sum '${name}.tar.gz' > '${name}.tar.gz.sha256'`], { windowsHide: true });
    assert.equal(sums.status, 0, String(sums.stderr));
    rmSync(path.join(root, "stage"), { recursive: true, force: true });
  }
  const win = `pgvector-${PINS.pgvector}-pg${PINS.windowsEdbVersion}-windows-x64`;
  put(path.join(root, "bundles", win, "lib", "vector.dll"), "dll");
  put(path.join(root, "bundles", win, "SHA256SUMS"), `${sha("dll")}  lib/vector.dll\n`);
  return path.join(root, "bundles");
}

function check(folder: string, which: string): { status: number | null; out: string } {
  const result = spawnSync(SHELL, [posix(path.resolve("scripts/release/ci/check-bundles.sh")), posix(folder), which], { encoding: "utf8", windowsHide: true });
  return { status: result.status, out: `${result.stdout}${result.stderr}` };
}

test("check-bundles: the five pinned bundles pass; a missing one, a damaged one or one of another version does not", { skip }, () => {
  const good = bundles();
  const ok = check(good, "all");
  assert.equal(ok.status, 0, ok.out);
  assert.match(ok.out, new RegExp(`postgres-${PINS.version.replaceAll(".", "\\.")}-pgvector-${PINS.pgvector.replaceAll(".", "\\.")}-macos-arm64: checked`));

  // The Linux and Windows build does not need the Mac ones.
  const noMac = bundles({ skipTarget: "macos-x64" });
  assert.equal(check(noMac, "linux-and-windows").status, 0);
  const lacking = check(noMac, "all");
  assert.equal(lacking.status, 1);
  assert.match(lacking.out, /postgres-.*-macos-x64 is missing/);

  // Damaged on the way: the tarball no longer matches its .sha256.
  const damaged = bundles();
  const tarball = path.join(damaged, `postgres-${PINS.version}-pgvector-${PINS.pgvector}-linux-arm64`, `postgres-${PINS.version}-pgvector-${PINS.pgvector}-linux-arm64.tar.gz`);
  writeFileSync(tarball, Buffer.concat([readFileSync(tarball), Buffer.from("x")]));
  const bad = check(damaged, "all");
  assert.equal(bad.status, 1);

  // A tarball whose folder is not the pinned name is not the pinned bundle.
  const renamed = bundles({ topName: "postgres-17.0-pgvector-0.1.0-something" });
  const wrong = check(renamed, "all");
  assert.equal(wrong.status, 1);
  assert.match(wrong.out, /does not hold the folder/);
});
