// A backup kept inside the home it backs up (<home>/backups/, and the updater's before-<version>) can be restored over
// that home: the move aside takes the backup with it, and the restore reads it from where it went (fix plan, PR R).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";

import { layoutAt } from "../src/install/paths";
import type { PgBundle } from "../src/install/postgres";
import { movedWith, newerMigration, runRestore } from "../src/install/restore";
import { STATE_FORMAT, writeState } from "../src/install/state";
import type { InstallContext } from "../src/install/target";
import { makeFakeBackup } from "./helpers/fake-backup";

const roots: string[] = [];
const scratch = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), "teiresias-rip-"));
  roots.push(dir);
  return dir;
};
after(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

// A stand-in bundle whose programs do not exist: the restore gets as far as making the cluster, and stops there.
const bundle: PgBundle = {
  binDir: path.join(tmpdir(), "no-such-postgres", "bin"),
  version: "18.6",
  major: 18,
  pgvector: "0.8.7",
  program: (name) => path.join(tmpdir(), "no-such-postgres", "bin", `${name}-does-not-exist`),
};

function contextAt(home: string): { ctx: InstallContext; said: string[] } {
  const said: string[] = [];
  const layout = layoutAt(path, home, path.join(home, "config"), true);
  return { ctx: { layout, bundle, appRoot: null, log: (line) => said.push(line) }, said };
}

function makeOldHome(home: string): void {
  mkdirSync(path.join(home, "config"), { recursive: true });
  writeFileSync(path.join(home, "config", "teiresias.env"), "BASE_MIND_SLUG=WREN\nOLD=settings\n");
  writeFileSync(path.join(home, "house.json"), '{"old":true}\n');
  writeState(path.join(home, "install.json"), {
    format: STATE_FORMAT, createdAt: "2026-10-01T00:00:00.000Z", initialized: true, pgPort: 54400, serverPort: 8797, baseSlug: "WREN", pgVersion: "18.6",
  });
}

test("restore --force from <home>/backups/before-<version> reads the backup after the move, not ENOENT", async () => {
  const home = path.join(scratch(), "home");
  makeOldHome(home);
  const { dir } = makeFakeBackup(roots);
  const inside = path.join(home, "backups", "before-1.1.0");
  mkdirSync(path.dirname(inside), { recursive: true });
  renameSync(dir, inside);
  const { ctx, said } = contextAt(home);
  await assert.rejects(runRestore(ctx, inside, { force: true }), (error: Error) => {
    assert.doesNotMatch(error.message, /before-1\.1\.0/, "the backup was found");
    // It got past copying the files, as far as making the cluster, which the stand-in bundle cannot do.
    assert.match(error.message, /initdb\S* could not be run/);
    assert.match(error.message, /put back/);
    return true;
  });
  assert.ok(said.some((line) => /files/i.test(line)), "the files step ran");
  // The old home, and the backup inside it, are back where they were.
  assert.equal(readFileSync(path.join(home, "house.json"), "utf8"), '{"old":true}\n');
  assert.equal(readFileSync(path.join(inside, "data", "house.json"), "utf8"), "{}\n");
});

test("movedWith: a path inside the home follows it, one in a settings folder kept apart follows that, anything else stays", () => {
  const layout = { dataDir: "/srv/home", configDir: "/etc/teiresias" };
  const moved = { home: "/srv/home.before-restore-x", config: "/etc/teiresias.before-restore-x" };
  assert.equal(movedWith("/srv/home/backups/before-1.1.0", layout, moved), "/srv/home.before-restore-x/backups/before-1.1.0");
  assert.equal(movedWith("/etc/teiresias/old", layout, moved), "/etc/teiresias.before-restore-x/old");
  assert.equal(movedWith("/srv/home-backups/b1", layout, moved), "/srv/home-backups/b1", "a sibling with the same prefix is not inside");
  assert.equal(movedWith("/mnt/usb/b1", layout, moved), "/mnt/usb/b1");
  assert.equal(movedWith("/etc/teiresias/old", layout, { home: moved.home, config: null }), "/etc/teiresias/old");
});

test("restore refuses a backup from a newer Teiresias (an unknown migration) before anything is moved", async () => {
  const home = path.join(scratch(), "home");
  makeOldHome(home);
  const { dir } = makeFakeBackup(roots);
  const { ctx } = contextAt(home);
  await assert.rejects(runRestore(ctx, dir, { force: true, knownMigration: "0003" }), /newer Teiresias.*0004.*0003/);
  assert.equal(readFileSync(path.join(home, "house.json"), "utf8"), '{"old":true}\n', "nothing was moved");
  assert.equal(newerMigration("0024", "0023"), true);
  assert.equal(newerMigration("0023", "0023"), false);
  assert.equal(newerMigration(null, "0023"), false);
});
