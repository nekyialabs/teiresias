// `teiresias skill` (install, status, update, pack), the record of installs in the house, and doctor's row for the skill. Everything is
// done against temp folders: a fake app (the program's own copy of the skill beside a release.json), a fake home, and a fake person's
// home folder standing in for ~/.claude. Nothing here reads or writes the real one. The update that refreshes the folders is tried in
// updates-cli.test.ts, beside the update it follows; the archive that carries the skill in release-assemble.test.ts.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { afterEach, beforeEach } from "node:test";

import { main } from "../src/cli";
import { checkSkill } from "../src/install/doctor";
import {
  MARKER_FILE, RECORD_FILE, SIDECAR_SUFFIX, defaultSkillsFolder, hashTree, lookAtInstall, packEntries, readInstalls, readMarker, recordInstall,
  refreshInstalls, skillSourceOf, syncSkill,
} from "../src/install/skill";
import { writeState } from "../src/install/state";
// @ts-expect-error a plain JavaScript module without type declarations
import { extractZip, listZip } from "../scripts/release/lib/zip.mjs";

let root: string;
let app: string;
let home: string;
let person: string;

const put = (file: string, text: string): void => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const read = (...parts: string[]): string => readFileSync(path.join(...parts), "utf8");

/** The program's skill: three files in three places, as the real one is laid out. */
function writeProgramSkill(version: string, text = "the skill"): void {
  put(path.join(app, "release.json"), JSON.stringify({ name: "t", version }));
  put(path.join(app, "skills", "teiresias", "SKILL.md"), `---\nname: teiresias\n---\n${text}\n`);
  put(path.join(app, "skills", "teiresias", "references", "meaning.md"), `meaning ${text}\n`);
  put(path.join(app, "skills", "teiresias", "references", "generated", "tools.md"), "tools\n");
  put(path.join(app, "skills", "teiresias", "hooks", "cue.mjs"), "// the hook\n");
}

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "skill-ship-"));
  app = path.join(root, "app");
  home = path.join(root, "home");
  person = path.join(root, "person");
  mkdirSync(path.join(app, "migrations", "postgres"), { recursive: true });
  mkdirSync(path.join(app, "dist"), { recursive: true });
  mkdirSync(person, { recursive: true });
  writeProgramSkill("3.2.0");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const initialised = (): void => {
  mkdirSync(home, { recursive: true });
  writeState(path.join(home, "install.json"), { format: 1, createdAt: "2026-11-01T00:00:00Z", initialized: true, pgPort: 5440, serverPort: 8797, baseSlug: "CORIN", pgVersion: null });
};

async function run(argv: string[], over: { noApp?: boolean } = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(argv, {
    env: { TEIRESIAS_HOME: home },
    scriptPath: over.noApp ? path.join(root, "nowhere", "dist", "cli.mjs") : path.join(app, "dist", "cli.mjs"),
    io: { out: (line) => out.push(line), err: (line) => err.push(line) },
    skill: { userHome: person },
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const skillsFolder = (): string => path.join(person, ".claude", "skills");
const installed = (): string => path.join(skillsFolder(), "teiresias");

// ─── install ────────────────────────────────────────────────────────────────────

test("skill install: a fresh install copies the whole skill into Claude Code's user folder, writes the marker, and records the folder in the house", async () => {
  initialised();
  const r = await run(["skill", "install"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /The skill is installed at .*teiresias \(3\.2\.0, 4 files\)\./);
  assert.match(r.out, /Recorded in /);
  for (const f of ["SKILL.md", "references/meaning.md", "references/generated/tools.md", "hooks/cue.mjs"]) assert.ok(existsSync(path.join(installed(), f)), f);
  const marker = readMarker(installed());
  assert.equal(marker.state, "ok");
  if (marker.state === "ok") {
    assert.equal(marker.marker.version, "3.2.0");
    assert.deepEqual(marker.marker.files, Object.fromEntries(hashTree(path.join(app, "skills", "teiresias"))));
  }
  assert.deepEqual(readInstalls(home), [path.resolve(installed())]);
  assert.ok(existsSync(path.join(home, RECORD_FILE)));
  // the real user folder is only what the test said it was
  assert.equal(defaultSkillsFolder(person), skillsFolder());
});

test("skill install --to puts the skill in <folder>/teiresias; a house that is not set up has nothing to record in and says so, and the skill is installed all the same", async () => {
  const to = path.join(root, "project", ".claude", "skills");
  const r = await run(["skill", "install", "--to", to]);
  assert.equal(r.code, 0, r.err);
  assert.ok(existsSync(path.join(to, "teiresias", "SKILL.md")));
  assert.match(r.out, /not recorded/);
  assert.ok(!existsSync(home), "nothing was made in a home that is not set up");
});

test("skill install over a folder it did not make is refused, and --force writes the skill into it without taking anything else away", async () => {
  initialised();
  put(path.join(installed(), "notes.txt"), "mine\n");
  put(path.join(installed(), "SKILL.md"), "somebody else's\n");
  const refused = await run(["skill", "install"]);
  assert.equal(refused.code, 1);
  assert.match(refused.err, /did not put there/);
  assert.match(refused.err, /--force/);
  assert.equal(read(installed(), "SKILL.md"), "somebody else's\n");
  assert.deepEqual(readInstalls(home), [], "a refused install is not recorded");
  const forced = await run(["skill", "install", "--force"]);
  assert.equal(forced.code, 0, forced.err);
  assert.match(read(installed(), "SKILL.md"), /^---\nname: teiresias/);
  assert.equal(read(installed(), "notes.txt"), "mine\n");
  assert.equal(readMarker(installed()).state, "ok");
});

test("skill install twice is an update of what is there: nothing changes, and it is said", async () => {
  initialised();
  await run(["skill", "install"]);
  const again = await run(["skill", "install"]);
  assert.equal(again.code, 0);
  assert.match(again.out, /already the program's own \(3\.2\.0\); nothing to change/);
  assert.equal(readInstalls(home).length, 1, "the folder is in the record once");
});

test("skill: a program with no copy of the skill says so and exits 1; an unknown or missing subcommand exits 2", async () => {
  initialised();
  // an app whose folder holds no skills/ at all
  rmSync(path.join(app, "skills"), { recursive: true });
  const none = await run(["skill", "install"]);
  assert.equal(none.code, 1);
  assert.match(none.err, /no copy of the skill to give/);
  assert.equal((await run(["skill", "frobnicate"])).code, 2);
  assert.match((await run(["skill", "frobnicate"])).err, /"frobnicate" is not something "teiresias skill" does/);
  const bare = await run(["skill"]);
  assert.equal(bare.code, 2);
  assert.match(bare.err, /Say what to do with the skill/);
  assert.equal((await run(["skill", "install", "--wat"])).code, 2);
});

// ─── status ─────────────────────────────────────────────────────────────────────

test("skill status: nothing recorded says how to install; a current install says it matches; a program that moved on says what an update would replace", async () => {
  initialised();
  assert.match((await run(["skill", "status"])).out, /not installed anywhere this house knows of/);
  await run(["skill", "install"]);
  const current = await run(["skill", "status"]);
  assert.equal(current.code, 0);
  assert.match(current.out, /program's own copy of the skill is 3\.2\.0/);
  assert.match(current.out, /3\.2\.0; matches the program's copy\./);
  writeProgramSkill("3.3.0", "a newer skill");
  const behind = (await run(["skill", "status"])).out;
  assert.match(behind, /3\.2\.0; the program's is 3\.3\.0\./);
  assert.match(behind, /2 files differ from the program's: SKILL\.md, references\/meaning\.md\. "teiresias skill update" replaces them\./);
});

test("skill status names the files that were changed here, and the new ones waiting beside them", async () => {
  initialised();
  await run(["skill", "install"]);
  writeFileSync(path.join(installed(), "SKILL.md"), "my own take\n");
  const edited = (await run(["skill", "status"])).out;
  assert.match(edited, /matches the program's copy except where it was changed here: SKILL\.md\./);
  writeProgramSkill("3.3.0", "a newer skill");
  await run(["skill", "update"]);
  const waiting = (await run(["skill", "status"])).out;
  assert.match(waiting, /except where it was changed here: SKILL\.md\./);
  assert.match(waiting, /new version waits beside it, for you to look at: SKILL\.md\.teiresias-new\./);
});

test("skill status says when a recorded folder is gone or is not one it made", async () => {
  initialised();
  await run(["skill", "install"]);
  rmSync(path.join(installed(), MARKER_FILE));
  assert.match((await run(["skill", "status"])).out, /did not put what is there/);
  rmSync(installed(), { recursive: true });
  assert.match((await run(["skill", "status"])).out, /The folder is not there any more/);
});

// ─── update ─────────────────────────────────────────────────────────────────────

test("skill update: files nobody touched are replaced, new ones added, ones the program dropped taken away, and the marker moves to the new version", async () => {
  initialised();
  await run(["skill", "install"]);
  writeProgramSkill("3.3.0", "a newer skill");
  put(path.join(app, "skills", "teiresias", "references", "fresh.md"), "fresh\n");
  rmSync(path.join(app, "skills", "teiresias", "hooks"), { recursive: true });
  const r = await run(["skill", "update"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /brought up to date \(3\.3\.0\)/);
  assert.match(r.out, /Added: references\/fresh\.md\./);
  assert.match(r.out, /Replaced: SKILL\.md, references\/meaning\.md\./);
  assert.match(r.out, /Taken away, because the program no longer has it: hooks\/cue\.mjs\./);
  assert.match(read(installed(), "SKILL.md"), /a newer skill/);
  assert.ok(!existsSync(path.join(installed(), "hooks")), "the emptied folder went with its file");
  const marker = readMarker(installed());
  assert.ok(marker.state === "ok" && marker.marker.version === "3.3.0" && !("hooks/cue.mjs" in marker.marker.files));
  assert.equal(lookAtInstall(installed(), path.join(app, "skills", "teiresias")).state, "current");
});

test("skill update never overwrites a file changed here: it is kept, the new one is written beside it and said, and it stays so until --force", async () => {
  initialised();
  await run(["skill", "install"]);
  writeFileSync(path.join(installed(), "SKILL.md"), "my own take\n");
  writeProgramSkill("3.3.0", "a newer skill");
  const r = await run(["skill", "update"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /You changed SKILL\.md, so it was kept as it is\. The program's new one is beside it as SKILL\.md\.teiresias-new/);
  assert.match(r.out, /--force would write the program's files over yours/);
  assert.equal(read(installed(), "SKILL.md"), "my own take\n");
  assert.match(read(installed(), `SKILL.md${SIDECAR_SUFFIX}`), /a newer skill/);
  assert.match(read(installed(), "references", "meaning.md"), /a newer skill/, "the files nobody touched were replaced");
  // again: still kept, still said
  const again = await run(["skill", "update"]);
  assert.match(again.out, /You changed SKILL\.md/);
  assert.equal(read(installed(), "SKILL.md"), "my own take\n");
  // the sidecar and the marker never count as the skill's own files
  assert.ok(!hashTree(installed()).has(`SKILL.md${SIDECAR_SUFFIX}`) && !hashTree(installed()).has(MARKER_FILE));
  const forced = await run(["skill", "update", "--force"]);
  assert.equal(forced.code, 0, forced.err);
  assert.match(read(installed(), "SKILL.md"), /a newer skill/);
  assert.ok(!existsSync(path.join(installed(), `SKILL.md${SIDECAR_SUFFIX}`)), "the sidecar goes when the file is the program's again");
  assert.equal(lookAtInstall(installed(), path.join(app, "skills", "teiresias")).state, "current");
});

test("skill update: a file changed here that the program no longer has is left where it is, and said", async () => {
  initialised();
  await run(["skill", "install"]);
  writeFileSync(path.join(installed(), "hooks", "cue.mjs"), "// my hook\n");
  rmSync(path.join(app, "skills", "teiresias", "hooks"), { recursive: true });
  const r = await run(["skill", "update"]);
  assert.match(r.out, /Left where it is, because you changed it and the program no longer has it: hooks\/cue\.mjs\./);
  assert.equal(read(installed(), "hooks", "cue.mjs"), "// my hook\n");
});

test("skill update: a file that was deleted comes back; with nothing recorded it says so; a folder that is gone is forgotten and said", async () => {
  initialised();
  assert.match((await run(["skill", "update"])).out, /No install of the skill is recorded/);
  await run(["skill", "install"]);
  rmSync(path.join(installed(), "references", "meaning.md"));
  const back = await run(["skill", "update"]);
  assert.match(back.out, /Added: references\/meaning\.md\./);
  rmSync(installed(), { recursive: true });
  const gone = await run(["skill", "update"]);
  assert.equal(gone.code, 0);
  assert.match(gone.out, /is not there any more, so it is no longer kept current/);
  assert.deepEqual(readInstalls(home), []);
});

test("skill update on a folder that lost its marker is left alone and exits 1; --force writes it again", async () => {
  initialised();
  await run(["skill", "install"]);
  rmSync(path.join(installed(), MARKER_FILE));
  writeFileSync(path.join(installed(), "SKILL.md"), "mine\n");
  const r = await run(["skill", "update"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /no longer has the file that says Teiresias put it there/);
  assert.equal(read(installed(), "SKILL.md"), "mine\n");
  assert.equal((await run(["skill", "update", "--force"])).code, 0);
  assert.match(read(installed(), "SKILL.md"), /name: teiresias/);
});

test("the record of installs: each folder once, in the house's own data; a record that cannot be read is an empty list", () => {
  initialised();
  const a = path.join(root, "a", "teiresias");
  const b = path.join(root, "b", "teiresias");
  recordInstall(home, a);
  recordInstall(home, b);
  recordInstall(home, a);
  assert.deepEqual(readInstalls(home), [path.resolve(a), path.resolve(b)]);
  writeFileSync(path.join(home, RECORD_FILE), "{ not json");
  assert.deepEqual(readInstalls(home), []);
});

test("refreshInstalls never throws: a folder it cannot write is a failure in the outcomes, and the others are still refreshed", () => {
  initialised();
  const source = skillSourceOf(app)!;
  const good = path.join(root, "good", "teiresias");
  const bad = path.join(root, "bad", "teiresias");
  for (const dest of [bad, good]) {
    syncSkill({ source, dest, version: "3.2.0" });
    recordInstall(home, dest);
  }
  writeProgramSkill("3.3.0", "a newer skill");
  // SKILL.md in the bad folder is a folder: the program's file cannot be put there
  rmSync(path.join(bad, "SKILL.md"));
  mkdirSync(path.join(bad, "SKILL.md"));
  const outcomes = refreshInstalls({ home, source, version: "3.3.0" });
  assert.equal(outcomes.length, 2);
  assert.equal(outcomes[0].result.kind, "failed");
  assert.equal(outcomes[1].result.kind, "refreshed");
  assert.match(read(good, "SKILL.md"), /a newer skill/);
});

// ─── pack ───────────────────────────────────────────────────────────────────────

test("skill pack writes a zip with a teiresias folder holding the whole skill, for an app that takes a skill as an upload", async () => {
  const out = path.join(root, "out", "teiresias-skill.zip");
  const r = await run(["skill", "pack", "--out", out]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Wrote .*teiresias-skill\.zip: the skill \(3\.2\.0, 4 files\)/);
  const names = listZip(out).map((e: { name: string }) => e.name);
  assert.deepEqual(names, ["teiresias/", "teiresias/SKILL.md", "teiresias/hooks/cue.mjs", "teiresias/references/generated/tools.md", "teiresias/references/meaning.md"]);
  const unpacked = path.join(root, "unzipped");
  extractZip(out, unpacked);
  assert.equal(read(unpacked, "teiresias", "SKILL.md"), read(app, "skills", "teiresias", "SKILL.md"));
  assert.deepEqual(packEntries(path.join(app, "skills", "teiresias")).map((e) => e.name).sort(), names.filter((n: string) => !n.endsWith("/")).sort());
});

test("skill pack: it needs --out, the name ends in .zip, and it will not write over a file unless --force", async () => {
  const none = await run(["skill", "pack"]);
  assert.equal(none.code, 2);
  assert.match(none.err, /Say where to write the zip/);
  const odd = await run(["skill", "pack", "--out", path.join(root, "skill.tar")]);
  assert.equal(odd.code, 2);
  assert.match(odd.err, /does not end in \.zip/);
  const out = path.join(root, "skill.zip");
  writeFileSync(out, "something of mine");
  const refused = await run(["skill", "pack", "--out", out]);
  assert.equal(refused.code, 1);
  assert.match(refused.err, /left alone/);
  assert.equal(read(out), "something of mine");
  assert.equal((await run(["skill", "pack", "--out", out, "--force"])).code, 0);
  assert.ok(listZip(out).length > 1);
});

test("the pack is made from files in the program's folder, never from the installed copy: edits made in an installed skill do not travel", async () => {
  initialised();
  await run(["skill", "install"]);
  writeFileSync(path.join(installed(), "SKILL.md"), "edited in place\n");
  const out = path.join(root, "p.zip");
  await run(["skill", "pack", "--out", out]);
  extractZip(out, path.join(root, "pz"));
  assert.match(read(root, "pz", "teiresias", "SKILL.md"), /name: teiresias/);
});

// ─── doctor ─────────────────────────────────────────────────────────────────────

test("doctor's row: not installed is ok and says how; current is ok; edited by hand is ok and names the file; behind, gone and unmarked warn with what to run", async () => {
  initialised();
  const source = skillSourceOf(app)!;
  const none = checkSkill("3.2.0", []);
  assert.equal(none.length, 1);
  assert.equal(none[0].status, "ok");
  assert.match(none[0].line, /^Skill: not installed anywhere this house knows of\. "teiresias skill install"/);

  await run(["skill", "install"]);
  const rowFor = (): ReturnType<typeof checkSkill> => checkSkill("3.2.0", readInstalls(home).map((d) => lookAtInstall(d, source)));
  assert.equal(rowFor()[0].status, "ok");
  assert.match(rowFor()[0].line, /^Skill: installed at .*teiresias, and it is the program's own \(3\.2\.0\)\.$/);

  writeFileSync(path.join(installed(), "SKILL.md"), "mine\n");
  assert.equal(rowFor()[0].status, "ok");
  assert.match(rowFor()[0].line, /this file was changed here and is kept as it is: SKILL\.md\.$/);

  writeProgramSkill("3.3.0", "a newer skill");
  const behind = checkSkill("3.3.0", readInstalls(home).map((d) => lookAtInstall(d, source)))[0];
  assert.equal(behind.status, "warn");
  assert.match(behind.line, /from 3\.2\.0; the program's is 3\.3\.0\. Run "teiresias skill update"/);

  rmSync(path.join(installed(), MARKER_FILE));
  assert.match(rowFor()[0].line, /no longer has the file that says Teiresias put it there\. Run "teiresias skill install --force"/);
  rmSync(installed(), { recursive: true });
  const gone = rowFor()[0];
  assert.equal(gone.status, "warn");
  assert.match(gone.line, /that folder is not there any more\. Run "teiresias skill install"/);
});

test("the help names the skill command and its --out option", async () => {
  const r = await run(["--help"]);
  assert.match(r.out, /^ {2}skill {5}put the skill where Claude Code reads it/m);
  assert.match(r.out, /^ {2}--out <file\.zip> {4}skill pack/m);
});
