// The rules the release workflow lives by, as checks on the files: minimal permissions, actions pinned to a commit and
// only GitHub's own, a release that is only ever a draft and made by one job, every download checked, and the pins in one place
// agreeing with the pins in the S9a workflows they were copied from.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const WORKFLOWS = ".github/workflows";
const read = (file: string): string => readFileSync(file, "utf8").replace(/\r\n/g, "\n");
const all = readdirSync(WORKFLOWS).filter((f) => f.endsWith(".yml"));
const pins = JSON.parse(read("scripts/release/pins.json"));
const env = (text: string, key: string): string => new RegExp(`^  ${key}: "([^"]*)"$`, "m").exec(text)?.[1] ?? "";

/** The text of each job of a workflow file, by job name (a job starts at a line with two spaces and its name). */
function jobsOf(text: string): Record<string, string> {
  const lines = text.split("\n");
  const start = lines.indexOf("jobs:");
  assert.ok(start >= 0, "the file has jobs");
  const out: Record<string, string[]> = {};
  let current: string[] | null = null;
  for (const line of lines.slice(start + 1)) {
    const m = /^  ([a-z0-9-]+):\s*$/.exec(line);
    if (m) out[m[1]] = current = [];
    else if (current) current.push(line);
  }
  return Object.fromEntries(Object.entries(out).map(([name, body]) => [name, body.join("\n")]));
}

/** What a job's own `permissions:` block says, as { name: level }; null when it has none. */
function permissionsOf(job: string): Record<string, string> | null {
  const m = /^    permissions:\n((?:      .+\n)+)/m.exec(job);
  if (!m) return null;
  return Object.fromEntries([...m[1].matchAll(/^      ([a-z-]+): (\w+)/gm)].map((x) => [x[1], x[2]]));
}

const release = read(path.join(WORKFLOWS, "release.yml"));
const jobs = jobsOf(release);

test("every workflow: permissions are set at the top, every action is GitHub's own and pinned to a full commit", () => {
  assert.ok(all.includes("release.yml"));
  for (const file of all) {
    const text = read(path.join(WORKFLOWS, file));
    assert.match(text, /^permissions:\n  contents: read\n/m, `${file}: top-level permissions are read-only`);
    assert.doesNotMatch(text, /[\r\f\v\0]/, `${file}: has a stray control character (a "\\r" or "\\f" that was meant to be a backslash and a letter?)`);
    for (const m of text.matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)) {
      // An action of GitHub's own, pinned to a commit; or a workflow of this repository, called by its path (it runs at this commit).
      assert.match(m[1], /^(actions\/[a-z-]+@[0-9a-f]{40}|\.\/\.github\/workflows\/[a-z-]+\.yml)$/, `${file}: ${m[1]} is not an actions/* action pinned to a 40-digit commit, nor a workflow of this repository`);
    }
  }
});

test("release.yml: it makes no tag and pushes nothing; the one thing it makes is a draft, by one script, in one job that alone can write", () => {
  for (const bad of [/git tag/, /git push/, /packages:\s*write/, /id-token/, /softprops/, /create-release/, /upload-release-asset/, /gh release/, /gh api[^\n]*-X\s*(POST|PUT|PATCH|DELETE)/i, /curl[^\n|]*\|\s*(ba)?sh/]) {
    assert.doesNotMatch(release, bad, String(bad));
  }
  for (const f of readdirSync("scripts/release/ci")) {
    const script = read(path.join("scripts/release/ci", f));
    for (const bad of [/git tag/, /git push/, /gh api[^\n]*-X\s*(POST|PUT|PATCH|DELETE)/i, /curl[^\n|]*\|\s*(ba)?sh/]) assert.doesNotMatch(script, bad, `${f}: ${bad}`);
    if (f !== "publish-draft.sh") assert.doesNotMatch(script, /gh release/, `${f}: only publish-draft.sh touches a release`);
  }
  // The script: create a draft and nothing else. It never publishes, edits, uploads to or deletes a release.
  const publish = read("scripts/release/ci/publish-draft.sh");
  const calls = [...publish.matchAll(/^\s*(?:if )?gh release (\w+)/gm)].map((m) => m[1]);
  assert.deepEqual(calls.sort(), ["create", "view"]);
  assert.match(publish, /gh release create "\$tag" --draft --verify-tag /);
  for (const bad of [/--draft=false/, /--latest/, /gh release (edit|delete|upload)/, /--clobber/]) assert.doesNotMatch(publish, bad, String(bad));

  assert.match(release, /actions: read/, "the job that downloads artifacts of another run says so");
  // Permissions: exactly one job can write, it is the publish job, and what it can write is the repository's contents.
  assert.equal([...release.matchAll(/contents:\s*write/g)].length, 1);
  for (const [name, body] of Object.entries(jobs)) {
    const perms = permissionsOf(body);
    if (name === "publish") assert.deepEqual(perms, { contents: "write" });
    else if (perms) {
      assert.equal(perms.contents, "read", name);
      assert.ok(Object.keys(perms).every((k) => k === "contents" || (k === "actions" && perms.actions === "read")), `${name}: ${JSON.stringify(perms)}`);
    }
  }
});

test("release.yml: the publish job runs only for a release, only after everything that proves it, and the script makes the draft from this run's files", () => {
  const publish = jobs.publish;
  assert.ok(publish, "there is a publish job");
  assert.match(publish, /^    if: \$\{\{ needs\.assemble\.outputs\.release == 'true' \}\}$/m);
  const needs = /^    needs: \[([^\]]*)\]$/m.exec(publish)?.[1].split(",").map((s) => s.trim());
  assert.deepEqual(needs, ["checks", "assemble", "feed", "install-test", "install-test-windows", "install-test-macos"]);
  // What is released has passed the typecheck and the whole suite, on the very commit (a tag does not go through test.yml).
  assert.match(jobs.checks, /run: npm run typecheck$/m);
  assert.match(jobs.checks, /run: npm test$/m);
  // Every other job that is only for a release is gated the same way, and none but publish publishes.
  assert.match(publish, /bash scripts\/release\/ci\/publish-draft\.sh "\$RUNNER_TEMP\/release" "\$RUNNER_TEMP\/feed" release-notes\.txt "\$TAG" "\$VERSION"/);
  assert.match(publish, /name: teiresias-release/);
  assert.match(publish, /name: teiresias-feed/);
  // The install test of every system runs for a release, whatever the commit message says.
  for (const name of ["install-test-windows", "install-test-macos"]) assert.match(jobs[name], /^    if: \$\{\{ !cancelled\(\) && !failure\(\) && \(needs\.assemble\.outputs\.release == 'true' \|\| /m, name);
});

test("release.yml: a run by hand skips the Postgres jobs, and the jobs after assemble still run, so a practice run signs and checks the list", () => {
  // Without a status check GitHub skips a job when any job up its chain was skipped (the Postgres jobs are, outside a release).
  for (const name of ["assemble", "feed", "install-test"]) assert.match(jobs[name], /^    if: \$\{\{ !cancelled\(\) && !failure\(\) \}\}$/m, name);
  for (const name of ["install-test-windows", "install-test-macos"]) assert.match(jobs[name], /^    if: \$\{\{ !cancelled\(\) && !failure\(\) && \(/m, name);
});

test("release.yml: a release is the push of a tag v<version> that is the program's own version; anything else is a development build", () => {
  assert.match(release, /^  push:\n    branches: \["phase3\/\*\*"\]\n(    #.*\n)?    tags: \["v\[0-9\]\*\.\[0-9\]\*\.\[0-9\]\*"\]\n    paths:\n/m);
  const build = jobs.build;
  assert.match(build, /release: \$\{\{ steps\.version\.outputs\.release \}\}/);
  assert.match(build, /if \[ "\$EVENT" = push \] && \[ "\$REF_TYPE" = tag \]/);
  assert.match(build, /"v\$app" \| "v\$app"-\*\) ;;/, "the tag has to be the program's own version");
  assert.match(build, /\*-dev\.\*\)/, "a tag with -dev. is refused");
  assert.match(build, /echo "version=\$app-dev\.\$\{GITHUB_SHA::7\}"; echo "release=false"/, "everything else keeps the development version");
  assert.match(build, /echo "version=\$\{REF_NAME#v\}"; echo "release=true"; echo "tag=\$REF_NAME"/);
  // What an outside person can type reaches the script through env, never into its text.
  assert.match(build, /REF_NAME: \$\{\{ github\.ref_name \}\}/);
  // The notes of the release page, the download address and the base of the list's addresses are the same release folder.
  assert.match(jobs.feed, /--base-url "\$GITHUB_SERVER_URL\/\$GITHUB_REPOSITORY\/releases\/download\/\$TAG\/"/);
  assert.match(jobs.feed, /notes_url="\$GITHUB_SERVER_URL\/\$GITHUB_REPOSITORY\/releases\/tag\/\$TAG"/);
  assert.match(jobs.assemble, /base="\$GITHUB_SERVER_URL\/\$GITHUB_REPOSITORY\/releases\/download\/\$TAG\/"/);
  // A release without notes, or with no key, or that would forget the releases before it, fails and makes no draft.
  assert.match(jobs.feed, /a release needs release-notes\.txt/);
  assert.match(jobs.feed, /the repository variable TEIRESIAS_RELEASES_URL is not set, so the new list would forget them/);
});

test("release.yml: runs by hand, on a push to phase3/** that touches its own files and on a version tag; a newer push replaces an older run but a release is never replaced", () => {
  assert.match(release, /^on:\n  workflow_dispatch:\n/m);
  assert.match(release, /^    paths:\n      - "\.github\/workflows\/release\.yml"\n/m);
  assert.doesNotMatch(release, /^  (pull_request|schedule|release|workflow_run):/m);
  assert.match(release, /^concurrency:\n  group: release-\$\{\{ github\.ref \}\}\n  cancel-in-progress: \$\{\{ github\.ref_type != 'tag' \}\}$/m);
  assert.match(release, /install-test:[\s\S]*runs-on: ubuntu-22\.04/);
});

test("the Postgres bundles of a release are built in the same run; a development build takes them from an earlier run, unless it asks to try the release's way", () => {
  // `fresh` is that choice: a release always, a run by hand when it says so (that run is how the path is tried without a tag).
  assert.match(release, /^      fresh_bundles:\n        description: .+\n        type: boolean\n        default: false$/m);
  assert.match(jobs.build, /^      fresh: \$\{\{ steps\.version\.outputs\.release == 'true' \|\| inputs\.fresh_bundles == true \}\}$/m);
  assert.match(jobs.assemble, /^      fresh: \$\{\{ needs\.build\.outputs\.fresh \}\}$/m);
  // The two workflows can be called, and ask for nothing but how long to keep their artifacts.
  for (const file of ["postgres-unix.yml", "pgvector-windows.yml"]) {
    const text = read(path.join(WORKFLOWS, file));
    assert.match(text, /^  workflow_call:\n    inputs:\n      retention_days:\n/m, file);
    assert.match(text, /retention-days: \$\{\{ inputs\.retention_days \|\| 90 \}\}/, `${file}: the default is the 90 days it had`);
    assert.match(text, /^  workflow_dispatch:\n/m, `${file}: still runs by hand`);
  }
  for (const [name, file] of [["postgres-unix", "postgres-unix.yml"], ["pgvector-windows", "pgvector-windows.yml"]]) {
    const job = jobs[name];
    assert.match(job, new RegExp(`^    uses: \\./\\.github/workflows/${file.replace(".", "\\.")}$`, "m"), name);
    assert.match(job, /^    if: \$\{\{ needs\.build\.outputs\.fresh == 'true' \}\}$/m, `${name}: only when the run builds its own`);
    assert.deepEqual(permissionsOf(job), { contents: "read" }, name);
  }
  // assemble waits for them and still runs when they were skipped, and takes this run's artifacts by name, with no run id.
  const assemble = jobs.assemble;
  assert.match(assemble, /^    needs: \[build, postgres-unix, pgvector-windows\]$/m);
  assert.match(assemble, /^    if: \$\{\{ !cancelled\(\) && !failure\(\) \}\}$/m);
  const thisRun = assemble.slice(assemble.indexOf("- name: The name of the pinned pgvector for Windows"), assemble.indexOf("- name: Postgres bundles from the runs that built them"));
  assert.match(thisRun, /pattern: postgres-\*/);
  assert.match(thisRun, /name: \$\{\{ steps\.windows\.outputs\.name \}\}\n          path: \$\{\{ runner\.temp \}\}\/bundles\/\$\{\{ steps\.windows\.outputs\.name \}\}\n/);
  assert.match(thisRun, /check-bundles\.sh "\$RUNNER_TEMP\/bundles" "\$TARGETS"/);
  assert.doesNotMatch(thisRun, /run-id|gh run|fetch-bundles/);
  assert.equal([...thisRun.matchAll(/if: \$\{\{ needs\.build\.outputs\.fresh == 'true' \}\}/g)].length, 4);
  // The by-run-id path is kept, for development builds only.
  const dev = assemble.slice(assemble.indexOf("- name: Postgres bundles from the runs that built them"), assemble.indexOf("# For a release the installers"));
  assert.match(dev, /if: \$\{\{ needs\.build\.outputs\.fresh != 'true' \}\}/);
  assert.match(dev, /fetch-bundles\.sh/);
  // The Linux install test: this run's bundle for a release, the earlier run's otherwise, then the same unpacking.
  const install = jobs["install-test"];
  assert.match(install, /if: \$\{\{ needs\.assemble\.outputs\.fresh == 'true' \}\}\n        uses: actions\/download-artifact@[0-9a-f]{40} # v[\d.]+\n        with:\n          name: \$\{\{ steps\.linux\.outputs\.name \}\}\n          path: \$\{\{ runner\.temp \}\}\/pgbundle\/\$\{\{ steps\.linux\.outputs\.name \}\}\n/);
  assert.match(install, /if: \$\{\{ needs\.assemble\.outputs\.fresh != 'true' \}\}\n        env:\n          POSTGRES_RUN_ID: /);
  assert.match(install, /TEIRESIAS_PG_BIN=\$RUNNER_TEMP\/pgbundle\/\$name\/\$name\/bin/);
});

test("a pattern is used only where several artifacts match: a single match is unpacked with no folder of its name (this stopped the first v0.2.0 run)", () => {
  const patterns = all.flatMap((file) => [...read(path.join(WORKFLOWS, file)).matchAll(/^          pattern: (\S+)$/gm)].map((m) => `${file}: ${m[1]}`));
  // postgres-* matches the four Unix bundles. Anything that is one artifact is asked for by `name:`, with its folder in `path:`.
  assert.deepEqual(patterns, ["release.yml: postgres-*"]);
  // The names the two steps make from the pins are the ones check-bundles.sh and the workflows that upload them use.
  const made = (job: string, id: string): string => {
    const script = new RegExp(`id: ${id}\\n        run: node -p '([^']+)' >> "\\$GITHUB_OUTPUT"`).exec(job)?.[1];
    assert.ok(script, `the step ${id} makes a name`);
    return execFileSync(process.execPath, ["-p", script], { encoding: "utf8", windowsHide: true }).trim();
  };
  assert.equal(made(jobs.assemble, "windows"), `name=pgvector-${pins.postgres.pgvector}-pg${pins.postgres.windowsEdbVersion}-windows-x64`);
  assert.equal(made(jobs["install-test"], "linux"), `name=postgres-${pins.postgres.version}-pgvector-${pins.postgres.pgvector}-linux-x64`);
});

/** The text of every `run:` step: the one-line form and the `|` / `>` block form, with the line it starts on. */
function runBlocks(text: string): Array<{ line: number; body: string }> {
  const lines = text.split("\n");
  const blocks: Array<{ line: number; body: string }> = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)(?:- )?run:\s*(.*)$/.exec(lines[i]);
    if (!m) continue;
    const indent = m[1].length + (lines[i].trimStart().startsWith("- ") ? 2 : 0);
    if (/^[|>][+-]?\s*(#.*)?$/.test(m[2])) {
      const body: string[] = [];
      for (let j = i + 1; j < lines.length && (lines[j].trim() === "" || lines[j].search(/\S/) > indent); j++) body.push(lines[j]);
      blocks.push({ line: i + 1, body: body.join("\n") });
    } else blocks.push({ line: i + 1, body: m[2] });
  }
  return blocks;
}

/** Expressions a run step may contain: values the workflow itself fixes. Anything an outside person can type (inputs, event text, branch names) or that a step produced goes through env instead. */
const ALLOWED_IN_RUN = /^\$\{\{\s*(matrix\.[a-z_]+|runner\.[a-z_]+|github\.(sha|repository|workspace))\s*\}\}$/;

function expressionsNotAllowed(body: string): string[] {
  return [...body.matchAll(/\$\{\{[^}]*\}\}/g)].map((m) => m[0]).filter((e) => !ALLOWED_IN_RUN.test(e));
}

test("release.yml: nothing an outside person can type, and nothing a step produced, is written into a command, in one-line or multi-line run steps", () => {
  const blocks = runBlocks(release);
  assert.ok(blocks.length >= 15, `the scan found the run steps (${blocks.length})`);
  assert.ok(blocks.some((b) => b.body.includes("\n")), "and some of them are multi-line");
  for (const block of blocks) assert.deepEqual(expressionsNotAllowed(block.body), [], `release.yml:${block.line}`);
  for (const file of all) for (const block of runBlocks(read(path.join(WORKFLOWS, file)))) assert.deepEqual(expressionsNotAllowed(block.body), [], `${file}:${block.line}`);
});

test("the run-step scan knows an injection when it sees one, in a block too", () => {
  const sample = [
    "steps:",
    "  - name: one line",
    '    run: echo "${{ inputs.name }}"',
    "  - name: a block",
    "    run: |",
    "      echo start",
    '      echo "${{ github.event.head_commit.message }}"',
    "      echo ${{ matrix.platform }} ${{ runner.temp }}",
    "  - name: after",
    "    run: echo ${{ steps.x.outputs.y }}",
    "  - name: fine",
    "    run: |",
    "      echo ${{ matrix.platform }}",
    "    env:",
    "      X: ${{ inputs.name }}",
  ].join("\n");
  const blocks = runBlocks(sample);
  assert.equal(blocks.length, 4);
  assert.deepEqual(
    blocks.map((b) => expressionsNotAllowed(b.body)),
    [["${{ inputs.name }}"], ["${{ github.event.head_commit.message }}"], ["${{ steps.x.outputs.y }}"], []],
  );
});

test("the pins in release tooling agree with the S9a workflows they were taken from", () => {
  const unix = read(path.join(WORKFLOWS, "postgres-unix.yml"));
  const windows = read(path.join(WORKFLOWS, "pgvector-windows.yml"));
  assert.equal(pins.postgres.version, env(unix, "PG_VERSION"));
  assert.equal(pins.postgres.pgvector, env(unix, "PGVECTOR_VERSION"));
  assert.equal(pins.postgres.pgvector, env(windows, "PGVECTOR_VERSION"));
  assert.equal(pins.postgres.windowsEdbVersion, env(windows, "PG_VERSION"));
  assert.equal(pins.postgres.windowsZip.url, env(windows, "PG_ZIP_URL"));
  assert.equal(pins.postgres.windowsZip.sha256, env(windows, "PG_ZIP_SHA256"));
  // The artifact names the scripts build are the ones those workflows upload.
  assert.match(unix, /PKG_NAME=postgres-\$PG_VERSION-pgvector-\$PGVECTOR_VERSION-\$\{\{ matrix\.os \}\}-\$\{\{ matrix\.arch \}\}/);
  assert.match(windows, /\$name = "pgvector-\$env:PGVECTOR_VERSION-pg\$env:PG_VERSION-windows-x64"/);
  for (const script of ["fetch-bundles.sh", "check-bundles.sh"]) {
    const text = read(path.join("scripts/release/ci", script));
    assert.match(text, /name="postgres-\$pg_version-pgvector-\$pgvector_version-\$t"/, script);
  }
  assert.match(read("scripts/release/ci/check-bundles.sh"), /pgvector-\$pgvector_version-pg\$edb_version-windows-x64/);
  assert.match(read("scripts/release/ci/fetch-bundles.sh"), /pgvector-\$pgvector_version-pg\$edb_version-windows-x64/);
  // Both ways of getting the bundles end in the same check against the pinned versions.
  assert.match(read("scripts/release/ci/fetch-bundles.sh"), /check-bundles\.sh" "\$out" "\$which"/);
});

test("the bundled Node: the version the workflow builds with is the one that ships", () => {
  for (const m of release.matchAll(/node-version: "([^"]+)"/g)) assert.equal(m[1], pins.node.version);
  for (const [target, pin] of Object.entries(pins.node.targets) as [string, { file: string }][]) assert.ok(pin.file.includes(`v${pins.node.version}-`), target);
});

test("release.yml's gather step puts in the build folder every file assemble.mjs needs from it", () => {
  const text = release;
  const start = text.indexOf("- name: Gather what goes in the archives");
  assert.ok(start >= 0, "the gather step is there");
  const end = text.indexOf("- uses:", start);
  const gather = text.slice(start, end);
  const assemble = read("scripts/release/assemble.mjs");
  const needed = /need\(build, \[([^\]]*)\]/.exec(assemble)?.[1];
  assert.ok(needed, "assemble.mjs names what it needs from the build folder");
  const files = [...needed.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  assert.ok(files.includes("dist/cli.mjs") && files.includes("dist/THIRD-PARTY-SCOWL.txt"), files.join(", "));
  for (const file of files) {
    // Copied by name, written there by a script (--out), or its top folder copied whole (cp -r migrations).
    const top = file.split("/")[0];
    const there = gather.includes(file) || (file.includes("/") && gather.includes(`cp -r ${top} `));
    assert.ok(there, `the gather step does not put ${file} in the build folder`);
  }
});
