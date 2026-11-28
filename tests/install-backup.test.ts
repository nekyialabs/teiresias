// The backup folder and its manifest: names, checksums, and refusing a backup that is not what it says.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";

import {
  BackupError, MANIFEST_FILE, MANIFEST_FORMAT, assertNoDuplicateMinds, keepCount, pruneBackups, backupFolderName, fileKind, copyHashed, hashFile, isSafeRelative, listFiles, readManifest, sha256Text,
  sumsText, verifyBackup, type BackupManifest,
} from "../src/install/backup";
import { asidePath } from "../src/install/restore";
import { makeFakeBackup } from "./helpers/fake-backup";

const roots: string[] = [];
const scratch = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), "teiresias-bk-"));
  roots.push(dir);
  return dir;
};
after(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

const makeBackup = () => makeFakeBackup(roots);

test("backup: the folder is named for the UTC time, to the second, and sorts in time order", () => {
  assert.equal(backupFolderName(new Date("2026-10-31T18:15:00.123Z")), "teiresias-20261031T181500Z");
  assert.ok(backupFolderName(new Date("2026-10-31T18:15:00Z")) < backupFolderName(new Date("2026-11-01T00:00:00Z")));
});

test("backup: SHA256SUMS is `<hash>  <path>` for every file, in path order, LF, one trailing newline", () => {
  const { manifest } = makeBackup();
  const lines = sumsText(manifest).split("\n");
  assert.equal(lines.pop(), "");
  assert.deepEqual(lines.map((l) => l.split("  ")[1]), ["config/teiresias.env", "data/house.json", "db/mind_wren.dump"]);
  for (const line of lines) assert.match(line, /^[0-9a-f]{64}  \S+$/);
});

test("backup: a manifest that is right about its files is accepted", async () => {
  const { dir, manifest } = makeBackup();
  assert.deepEqual(await verifyBackup(dir), manifest);
});

test("backup: a file changed after the backup was taken is named, and nothing is accepted", async () => {
  const { dir } = makeBackup();
  writeFileSync(path.join(dir, "data", "house.json"), '{"password":"changed"}\n');
  await assert.rejects(verifyBackup(dir), (error: Error) => error instanceof BackupError && /data\/house\.json is not the file that was backed up/.test(error.message));
});

test("backup: a file that is gone is named", async () => {
  const { dir } = makeBackup();
  rmSync(path.join(dir, "db", "mind_wren.dump"));
  await assert.rejects(verifyBackup(dir), /db\/mind_wren\.dump is missing/);
});

test("backup: a folder with no manifest is not a backup", () => {
  assert.throws(() => readManifest(scratch()), /no manifest\.json/);
});

test("backup: a manifest in another format, or not JSON, or without its lists, is refused with a reason", () => {
  const { dir, manifest } = makeBackup();
  writeFileSync(path.join(dir, MANIFEST_FILE), JSON.stringify({ ...manifest, format: 99 }));
  assert.throws(() => readManifest(dir), /format is 99/);
  writeFileSync(path.join(dir, MANIFEST_FILE), "not json");
  assert.throws(() => readManifest(dir), /cannot be read/);
  writeFileSync(path.join(dir, MANIFEST_FILE), JSON.stringify({ format: MANIFEST_FORMAT, createdAt: "x" }));
  assert.throws(() => readManifest(dir), /missing its lists/);
});

test("backup: a manifest that points outside its own folder is refused before any file is read", () => {
  const { dir, manifest } = makeBackup();
  for (const evil of ["../outside.txt", "/etc/passwd", "C:\\Windows\\win.ini", "data/../../x"]) {
    const bad = { ...manifest, files: [{ path: evil, bytes: 1, sha256: "0".repeat(64) }] };
    writeFileSync(path.join(dir, MANIFEST_FILE), JSON.stringify(bad));
    assert.throws(() => readManifest(dir), BackupError, evil);
  }
  assert.equal(isSafeRelative("data/images/wren/a.png"), true);
  assert.equal(isSafeRelative("data/../x"), false);
});

test("backup: a mind entry without its names, or from an unknown source, is refused", () => {
  const { dir, manifest } = makeBackup();
  writeFileSync(path.join(dir, MANIFEST_FILE), JSON.stringify({ ...manifest, minds: [{ ...manifest.minds[0], source: "elsewhere" }] }));
  assert.throws(() => readManifest(dir), /list of minds/);
});

test("backup: copying hashes what it wrote, makes the folders it needs, and the copy equals the original", async () => {
  const dir = scratch();
  const from = path.join(dir, "a.bin");
  writeFileSync(from, Buffer.from("some bytes\n".repeat(1000)));
  const to = path.join(dir, "deep", "er", "a.bin");
  const copied = await copyHashed(from, to);
  assert.equal(copied.bytes, 11000);
  assert.equal(copied.sha256, (await hashFile(from)).sha256);
  assert.equal(readFileSync(to).equals(readFileSync(from)), true);
});

test("backup: listing a folder gives its files, relative, forward slashes, in order, and nothing for a missing folder", () => {
  const dir = scratch();
  mkdirSync(path.join(dir, "wren"), { recursive: true });
  writeFileSync(path.join(dir, "wren", "b.png"), "b");
  writeFileSync(path.join(dir, "wren", "a.png"), "a");
  writeFileSync(path.join(dir, "c.png"), "c");
  assert.deepEqual(listFiles(dir), ["c.png", "wren/a.png", "wren/b.png"]);
  assert.deepEqual(listFiles(path.join(dir, "missing")), []);
});

test("restore: a home moved aside is renamed beside itself with the time, never deleted", () => {
  assert.equal(
    asidePath(path.join("/h", "Teiresias"), new Date("2026-10-31T18:15:00Z")),
    path.join("/h", "Teiresias") + ".before-restore-20261031T181500Z",
  );
});

test("backup: a manifest path may not be a Windows device (CON, NUL, COM1 ... with any extension, in any folder), or a name Windows reads as something else", () => {
  for (const bad of ["data/images/con", "data/images/NUL.png", "data/images/wren/aux.txt", "data/images/com1.dat", "data/images/LPT9", "db/prn.dump", "data/images/a.", "data/images/a ", "data/images/a:stream", "data/images/./a", "data/images//a"]) {
    assert.equal(isSafeRelative(bad), false, bad);
  }
  for (const good of ["data/images/wren/console.png", "data/images/comet.png", "data/images/nullable.png", "data/images/com10.png", "db/mind_wren.dump"]) {
    assert.equal(isSafeRelative(good), true, good);
  }
});

test("backup: a file that is reached through a link (the file itself, or a folder on the way) is a link, not a file", () => {
  const { dir } = makeBackup();
  const elsewhere = scratch();
  mkdirSync(path.join(elsewhere, "wren"));
  writeFileSync(path.join(elsewhere, "wren", "a.png"), "outside");
  mkdirSync(path.join(dir, "data", "images"));
  symlinkSync(path.join(elsewhere, "wren"), path.join(dir, "data", "images", "wren"), process.platform === "win32" ? "junction" : "dir");
  assert.equal(fileKind(dir, "data/images/wren/a.png"), "link");
  assert.equal(fileKind(dir, "data/house.json"), "file");
  assert.equal(fileKind(dir, "data/none.json"), "missing");
  assert.equal(fileKind(dir, "data"), "missing", "a folder is not a file");
});

test("backup: a manifest that lists a file reached through a link is refused, with the link named, and nothing outside is read", async () => {
  const { dir, manifest } = makeBackup();
  const elsewhere = scratch();
  mkdirSync(path.join(elsewhere, "wren"));
  writeFileSync(path.join(elsewhere, "wren", "a.png"), "outside");
  mkdirSync(path.join(dir, "data", "images"));
  symlinkSync(path.join(elsewhere, "wren"), path.join(dir, "data", "images", "wren"), process.platform === "win32" ? "junction" : "dir");
  const entry = { path: "data/images/wren/a.png", bytes: 7, sha256: sha256Text("outside") };
  writeFileSync(path.join(dir, MANIFEST_FILE), JSON.stringify({ ...manifest, files: [...manifest.files, entry] }));
  await assert.rejects(verifyBackup(dir), /data\/images\/wren\/a\.png is a link, which a Teiresias backup never holds/);
});

test("backup: a mind listed twice, by short name or by database, is refused in the manifest and in the roster to be dumped", () => {
  const { dir, manifest } = makeBackup();
  const twice = { ...manifest.minds[0] };
  writeFileSync(path.join(dir, MANIFEST_FILE), JSON.stringify({ ...manifest, minds: [manifest.minds[0], twice] }));
  assert.throws(() => readManifest(dir), /lists Wren more than once/);
  writeFileSync(path.join(dir, MANIFEST_FILE), JSON.stringify({ ...manifest, minds: [manifest.minds[0], { ...twice, slug: "OTHER", path: "db/other.dump" }] }));
  assert.throws(() => readManifest(dir), /more than once/, "the same database under another name");

  const labelOf = (slug: string) => (slug === "WREN" ? "Wren" : slug);
  assert.doesNotThrow(() => assertNoDuplicateMinds([{ slug: "WREN", database: "mind_wren" }, { slug: "ELM", database: "mind_elm" }], labelOf));
  assert.throws(() => assertNoDuplicateMinds([{ slug: "WREN", database: "mind_wren" }, { slug: "WREN", database: "mind_wren2" }], labelOf), /Wren is in the house twice/);
  assert.throws(() => assertNoDuplicateMinds([{ slug: "WREN", database: "mind_wren" }, { slug: "ELM", database: "mind_wren" }], labelOf), BackupError);
});

test("backup --keep: the newest N backups it made stay, the older go; an update's backup, a folder that is not a backup and one whose manifest is damaged are never touched", () => {
  const root = scratch();
  const manifest = `${JSON.stringify({ format: MANIFEST_FORMAT, createdAt: "x", postgres: null, pgvector: null, migrations: null, minds: [], files: [] })}\n`;
  const made = (name: string, text = manifest): void => {
    mkdirSync(path.join(root, name), { recursive: true });
    writeFileSync(path.join(root, name, MANIFEST_FILE), text);
  };
  for (const at of ["20261101T040000Z", "20261102T040000Z", "20261103T040000Z", "20261104T040000Z"]) made(`teiresias-${at}`);
  made("before-1.1.0");
  made("teiresias-20261001T040000Z", "not json");
  mkdirSync(path.join(root, "teiresias-20260901T040000Z"));
  mkdirSync(path.join(root, "my own things"));
  writeFileSync(path.join(root, "ORRIN-deleted-20261020.dump"), "dump");

  const r = pruneBackups(root, 2);
  assert.deepEqual(r, { removed: ["teiresias-20261102T040000Z", "teiresias-20261101T040000Z"], left: [] });
  assert.deepEqual(readdirSync(root).sort(), [
    "ORRIN-deleted-20261020.dump", "before-1.1.0", "my own things", "teiresias-20260901T040000Z", "teiresias-20261001T040000Z", "teiresias-20261103T040000Z", "teiresias-20261104T040000Z",
  ]);
  // Keeping as many as there are, or more, removes nothing; a folder that is not there is nothing to do.
  assert.deepEqual(pruneBackups(root, 2).removed, []);
  assert.deepEqual(pruneBackups(path.join(root, "missing"), 1), { removed: [], left: [] });
  assert.ok(existsSync(path.join(root, "teiresias-20261104T040000Z")));
});

test("backup --keep: a number of 1 or more, or it is refused before anything is backed up", () => {
  assert.equal(keepCount(undefined), null);
  assert.equal(keepCount("3"), 3);
  for (const bad of ["0", "-1", "two", "1.5", ""]) assert.throws(() => keepCount(bad), BackupError, bad);
  assert.throws(() => pruneBackups(scratch(), 0), BackupError);
});
