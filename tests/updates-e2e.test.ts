// The update, for real. Two releases of this repository's own program are built and packed with scripts/release/assemble.mjs (3.1.0, and
// 3.2.0 with one new migration, or with a migration that fails half-way), a signed folder feed is made for 3.2.0 with a throwaway key (the
// key is put into the bundle while it is built; keys.ts is not touched), 3.1.0 is installed into a temp prefix with a temp home and its own
// ports, a house with two minds and some invented data is started, and the update is run against it:
//
//   - an update that works, from the terminal, on a house running in the background;
//   - an update from the Update page's route (POST /api/admin/updates/start), followed through the gap while the server is replaced;
//   - a change that fails in the second mind: the old version is put back, both minds equal what they were, exit 3, Postgres's own words
//     in the log and none of the words a mind wrote;
//   - an updater killed in the middle: the house refuses to start into the half state, and `update --recover` puts it back;
//   - putting it back fails too (the backup is damaged under it): nothing is deleted, a hold is written, the words say what to do by hand.
//
// Needs the Postgres bundle (TEIRESIAS_PG_BIN, as the install test does); without it the whole file is skipped. Everything lives in temp
// folders, and every program started is ended (the house is detached, so a test that failed ends it by where it runs from).
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, appendFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

import { verifyBackup } from "../src/install/backup";
import { HOLD_FILE, LOCK_FILE, fileIn, readHold, readJournal, readProgress, readUpdaterLock } from "../src/updates/files";
import { isKept } from "../src/updates/guard";
import { readUpdateState } from "../src/updates/state";
import { lastLog } from "../src/updates/update-log";
import { makeKit, writeFeed, type BuiltArchive, type Kit } from "./helpers/release-kit";
import { pgSkip, takePortLock } from "./helpers/real-pg";
import {
  addMind, adminKeyOf, cli, connectMind, envFor, filesHash, databaseNamesStopped, fingerprint, fingerprintStopped, installArchive, killUnder, layoutOf, runLauncher, seedMind, startHouse, stopAll, stopHouse, waitFor,
  type RunningHouse,
} from "./helpers/e2e-house";

const skip = pgSkip();

const SENTINEL = "SENTINEL-MIND-WORDS";
// The probe is the release's next migration: one past the highest the repository has, so a new real migration never collides with it.
const PROBE_VERSION = String(
  Math.max(0, ...readdirSync(path.join(__dirname, "..", "migrations", "postgres")).map((f) => /^(\d{4})_.*\.sql$/.exec(f)).filter((m): m is RegExpExecArray => m !== null).map((m) => Number(m[1]))) + 1
).padStart(4, "0");
const PROBE_FILE = `${PROBE_VERSION}_update_probe.sql`;
const OK_MIGRATION = {
  [PROBE_FILE]: "CREATE TABLE update_probe (id integer PRIMARY KEY, note text NOT NULL);\nINSERT INTO update_probe (id, note) VALUES (1, 'the update ran this');\n",
};
// Half done, then a value cast that fails in the one mind that holds the sentinel words, with Postgres quoting the value in its message.
const BAD_MIGRATION = {
  [PROBE_FILE]: `CREATE TABLE update_probe (id integer PRIMARY KEY, note text NOT NULL);
INSERT INTO update_probe (id, note) VALUES (1, 'half done');
DO $$ BEGIN PERFORM content::integer FROM observations WHERE content LIKE '%${SENTINEL}%'; END $$;
`,
};

let kit: Kit;
let v1: BuiltArchive;
let v2: BuiltArchive;
let v2bad: BuiltArchive;
let feedGood: string;
let feedBad: string;
const roots: string[] = [];

// The houses here choose their Postgres port as a real install does; one such file at a time (tests/helpers/real-pg.ts).
let releasePortLock: (() => void) | undefined;

before(async () => {
  if (skip) return;
  releasePortLock = await takePortLock();
  kit = await makeKit();
  v1 = await kit.archive({ version: "3.1.0" }, path.join(kit.root, "out1"));
  v2 = await kit.archive({ version: "3.2.0", migrations: OK_MIGRATION }, path.join(kit.root, "out2"));
  v2bad = await kit.archive({ version: "3.2.0", migrations: BAD_MIGRATION }, path.join(kit.root, "out3"));
  feedGood = path.join(kit.root, "feed-good");
  feedBad = path.join(kit.root, "feed-bad");
  writeFeed(feedGood, kit.key, [{ built: v2 }]);
  writeFeed(feedBad, kit.key, [{ built: v2bad }]);
});

after(() => {
  stopAll();
  for (const r of roots) killUnder(r);
  if (kit) killUnder(kit.root);
  // Programs that were ended a moment ago still hold their files for a moment.
  const gone = (dir: string): void => {
    for (let i = 0; i < 20; i++) {
      try {
        rmSync(dir, { recursive: true, force: true });
        return;
      } catch {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
      }
    }
  };
  if (kit) gone(kit.root);
  for (const r of roots) gone(r);
});

interface World {
  root: string;
  prefix: string;
  home: string;
  env: NodeJS.ProcessEnv;
  feedEnv: (feed: string) => NodeJS.ProcessEnv;
  house: RunningHouse | null;
  url: string;
}

/** A house on 3.1.0 with two minds: the first, and Orrin, who has the sentinel words in an observation. */
async function houseOn31(opts: { running: boolean; releases?: string }): Promise<World> {
  const root = mkdtempSync(path.join(os.tmpdir(), "updates-e2e-"));
  roots.push(root);
  const prefix = path.join(root, "app");
  const home = path.join(root, "home");
  await installArchive(v1, prefix);
  const env = envFor(home);
  if (opts.releases) env.TEIRESIAS_RELEASES = opts.releases;
  const init = await cli(prefix, ["init", "--name", "Wren"], env);
  assert.equal(init.code, 0, init.out);
  const house = await startHouse(prefix, env);
  const key = adminKeyOf(home);
  await addMind(house.url, key, "Orrin", "ORRIN");
  await seedMind(home, "WREN", ["Wren remembers the garden gate.", "A second thing Wren wrote."]);
  await seedMind(home, "ORRIN", [`Orrin wrote ${SENTINEL} on a quiet day.`, "Orrin's second note."]);
  const url = house.url;
  const world: World = { root, prefix, home, env, feedEnv: (feed) => ({ ...env, TEIRESIAS_RELEASES: feed }), house, url };
  if (!opts.running) {
    await stopHouse(prefix, env, house);
    world.house = null;
  }
  return world;
}

const parentOf = (w: World): string => path.dirname(w.prefix);
const besideInstall = (w: World): string[] => readdirSync(parentOf(w)).filter((n) => n.startsWith("app."));

async function folderGone(w: World, keptPrevious = false): Promise<void> {
  // After an update that took, the old program stays beside the install (marked as kept) and the staging and the unpacked archive go; after a put-back nothing is left.
  // On Windows a folder the update was started from cannot be removed while the command that started it is still going: it goes at once after.
  const want = keptPrevious ? ["app.previous-3.1.0"] : [];
  await waitFor(() => JSON.stringify(besideInstall(w)) === JSON.stringify(want), 90_000, keptPrevious ? "the staging and the unpacked archive to be gone, and the old program to be kept" : "the old folder, the staging and the unpacked archive to be gone");
  if (keptPrevious) assert.equal(isKept(path.join(parentOf(w), "app.previous-3.1.0")), true, "the kept program is marked as kept");
}

const quiet = (table: string): boolean => /^(subconscious|mind_settings|landing_log|heartbeat|ticks?|tick_log|daemon_)/.test(table);

function sameData(before: Record<string, Record<string, string>>, after: Record<string, Record<string, string>>): void {
  for (const slug of Object.keys(before)) {
    for (const [table, print] of Object.entries(before[slug])) assert.equal(after[slug][table], print, `${slug}.${table} is as it was`);
    assert.deepEqual(Object.keys(after[slug]).filter((t) => !(t in before[slug])), [], `${slug} has no table it did not have`);
  }
}

// Prose wraps at 80 columns, at a place that depends on the length of the temp folder's path: match it as one line.
const flat = (text: string): string => text.replace(/\s+/g, " ");
const show = (label: string, out: string): void => console.log(`      ${label}\n${out.split("\n").map((l) => `      | ${l}`).join("\n")}`);

// ─── A house made before BASE_MIND_SLUG ─────────────────────────────────────────

// A house made before BASE_MIND_SLUG (settings with no such line) is no longer carried on as CORIN's: there is no default base slug, so
// its server refuses to start and says to add the line (tests/base-slug.test.ts). The update test that used to stand here is gone with the default.

// ─── An update that works ───────────────────────────────────────────────────────

test("an update that works, from the terminal, on a house running in the background: the new version runs, the change is applied, all the data is there, the old folder is gone, the backup is kept and checked, the log is written", { skip, timeout: 900_000 }, async () => {
  const w = await houseOn31({ running: true });
  const before = await fingerprint(w.home);
  // The skill goes with the program (the archive holds it), and the house keeps the folder it was installed to (--to: never the real ~/.claude).
  const skills = path.join(w.root, "s");
  const installedSkill = await cli(w.prefix, ["skill", "install", "--to", skills], w.env);
  assert.equal(installedSkill.code, 0, installedSkill.out);
  assert.match(readFileSync(path.join(skills, "teiresias", ".teiresias-skill.json"), "utf8"), /"version": "3\.1\.0"/);
  const started = Date.now();
  // Through the launcher a person types (teiresias.cmd on Windows), which runs from the very folder the update swaps.
  const r = await runLauncher(path.join(w.prefix, process.platform === "win32" ? "teiresias.cmd" : "teiresias"), ["update", "--yes"], w.feedEnv(feedGood));
  show(`update took ${Math.round((Date.now() - started) / 1000)} s`, r.out);
  assert.equal(r.code, 0, r.out);
  // The new program carries the skill, the update checked it with the rest (SHA256SUMS), and the recorded folder was brought to the new version.
  assert.ok(existsSync(path.join(w.prefix, "skills", "teiresias", "SKILL.md")), "the new program holds the skill");
  assert.match(readFileSync(path.join(skills, "teiresias", ".teiresias-skill.json"), "utf8"), /"version": "3\.2\.0"/);
  assert.match(flat(r.out), /The skill at .* was already the new version's\./);
  assert.doesNotMatch(r.out, /cannot find the path/);
  assert.match(r.out, /3\.2\.0 is in\./);
  assert.match(r.out, /ok Backed up Wren and Orrin/);
  assert.match(r.out, /ok Updated Orrin's database \(1 change\)/);
  for (const line of r.out.split("\n")) assert.ok(line.length <= 80, `${line.length} columns: ${line}`);
  // eslint-disable-next-line no-control-regex
  assert.ok(!/[^\x00-\x7f]/.test(r.out), "plain ASCII");

  // The new version is in place and runs, as it was running: in the background.
  assert.match((await cli(w.prefix, ["--version"], w.env)).out, /teiresias 3\.2\.0/);
  assert.equal(JSON.parse(readFileSync(path.join(w.prefix, "release.json"), "utf8")).version, "3.2.0");
  await folderGone(w, true);
  assert.equal((await cli(w.prefix, ["status"], w.env)).code, 0);
  assert.equal((await fetch(`${w.url}health`)).status, 200);
  const layout = layoutOf(w.home);
  const lock = JSON.parse(readFileSync(layout.lockFile, "utf8")) as { how?: string; by: string };
  assert.equal(lock.by, "start");
  assert.equal(lock.how, "background");

  // The change was applied to every mind, and nothing a mind wrote is missing.
  const after = await fingerprint(w.home);
  for (const slug of Object.keys(before)) assert.ok("update_probe" in after[slug], `${slug} has the new table`);
  for (const slug of Object.keys(before)) {
    for (const [table, print] of Object.entries(before[slug])) {
      if (table === "schema_migrations" || quiet(table)) continue;
      assert.equal(after[slug][table], print, `${slug}.${table} is as it was`);
    }
  }

  // The backup is kept, named for the version, and reads back.
  const backup = path.join(layout.backupsDir, "before-3.2.0");
  assert.equal((await verifyBackup(backup)).minds.length, 2);

  // What the house remembers, and what the log says.
  const state = readUpdateState(w.home).state;
  assert.equal(state.inProgress, null);
  assert.equal(state.putBack, null);
  assert.equal(state.updated?.version, "3.2.0");
  const progress = readProgress(w.home)!;
  assert.equal(progress.result?.outcome, "updated");
  assert.equal(progress.result?.kept, "app.previous-3.1.0");
  assert.equal(progress.result?.oldRemoved, null, "no program kept by an earlier update");
  assert.deepEqual(progress.steps.map((s) => s.id), ["download", "pause", "backup", "place", "database:WREN", "database:ORRIN", "restart", "wake"]);
  assert.ok(progress.steps.every((s) => s.state === "done" && s.ms !== null));
  const log = lastLog(w.home)!;
  assert.match(log.name, /-3\.1\.0-to-3\.2\.0\.log$/);
  assert.match(log.text, /Updated Orrin's database/);
  assert.ok(!log.text.includes(SENTINEL), "no word a mind wrote is in the log");
  assert.equal(existsSync(fileIn(w.home, LOCK_FILE)), false);
  assert.equal(r.out.includes(SENTINEL), false);

  // --log prints the same text.
  const printed = await cli(w.prefix, ["update", "--log"], w.env);
  assert.equal(printed.code, 0);
  assert.equal(printed.out.replace(/\r/g, "").trim(), log.text.replace(/\r/g, "").trim());

  // Asked again, the house says it is up to date.
  const again = await cli(w.prefix, ["update", "--check"], w.feedEnv(feedGood));
  assert.equal(again.code, 0, again.out);
  await stopHouse(w.prefix, w.env);
});

// ─── From the Update page's route, through the gap ──────────────────────────────

test("an update started from the page's route (POST /api/admin/updates/start) is followed through the gap while the server is replaced, and never shows a step done that is not", { skip, timeout: 900_000 }, async () => {
  const w = await houseOn31({ running: true, releases: feedGood });
  // A skill folder the house recorded (--to: never the real ~/.claude): the updater refreshes it as its last act, there being no terminal to say it in.
  const skills = path.join(w.root, "s");
  assert.equal((await cli(w.prefix, ["skill", "install", "--to", skills], w.env)).code, 0);
  const marker = path.join(skills, "teiresias", ".teiresias-skill.json");
  assert.match(readFileSync(marker, "utf8"), /"version": "3\.1\.0"/);
  const key = adminKeyOf(w.home);
  const auth = { Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
  const json = async (route: string, init: RequestInit = {}): Promise<{ status: number; body: any } | null> => {
    try {
      const r = await fetch(`${w.url}${route}`, { ...init, headers: { ...auth, ...(init.headers as Record<string, string>) }, signal: AbortSignal.timeout(4000) });
      return { status: r.status, body: await r.json().catch(() => null) };
    } catch (error) {
      console.log("      (a call that got no answer:", route, error instanceof Error ? `${error.name}: ${error.message} / ${String((error as { cause?: unknown }).cause)}` : error, ")");
      return null;
    }
  };
  // The house looks (the daily look would, in a day): then 3.2.0 waits.
  const looked = await json("api/admin/updates/look", { method: "POST", body: "{}" });
  assert.equal(looked?.body.status, "waiting");
  // Nothing in the way for a house in the background.
  const ready = await json("api/admin/updates/ready");
  assert.deepEqual(ready?.body, { ok: true, refusals: [] });
  // A mind's key cannot start one.
  const mindKey = readFileSync(layoutOf(w.home).configFile, "utf8").match(/^MIND_API_KEY=(.+)$/m)![1].trim();
  const asMind = await json("api/admin/updates/start", { method: "POST", body: JSON.stringify({ version: "3.2.0" }), headers: { Authorization: `Bearer ${mindKey}` } });
  if (asMind?.status !== 401) console.log("      the house said:\n" + w.house?.out(), "\n exit code", w.house?.child.exitCode);
  assert.equal(asMind?.status, 401);
  assert.equal((await json("api/admin/updates/start", { method: "GET" }))?.status, 405, "POST only");
  assert.equal((await json("api/admin/updates/start", { method: "POST", body: JSON.stringify({ version: "9.9.9" }) }))?.status, 409, "only the version that waits");

  const started = await json("api/admin/updates/start", { method: "POST", body: JSON.stringify({ version: "3.2.0" }) });
  assert.equal(started?.status, 202, JSON.stringify(started));
  const runId = started!.body.runId as string;
  // It refuses while one runs.
  const second = await json("api/admin/updates/start", { method: "POST", body: JSON.stringify({ version: "3.2.0" }) });
  assert.ok(second === null || second.status === 409, "a second one is refused (or the server is already gone)");

  // Follow it as the page does: poll, keep what has been seen, and note when the server did not answer.
  const seen = new Map<string, string>();
  let gaps = 0;
  let sawDoneBeforeRestart = false;
  let final: any = null;
  const deadline = Date.now() + 600_000;
  while (Date.now() < deadline) {
    const answer = await json("api/admin/updates/progress");
    if (!answer || answer.status !== 200) {
      gaps += 1;
    } else if (answer.body.progress && answer.body.progress.runId === runId) {
      const p = answer.body.progress as { steps: Array<{ id: string; state: string }>; result: { outcome: string } | null };
      for (const s of p.steps) {
        const before = seen.get(s.id);
        // A step that was done does not become anything else.
        if (before === "done") assert.equal(s.state, "done", `${s.id} stays done`);
        seen.set(s.id, s.state);
      }
      if (p.result && p.steps.some((s) => s.id === "restart" && s.state !== "done")) sawDoneBeforeRestart = true;
      if (p.result) {
        final = p;
        break;
      }
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.ok(final, "the update finished");
  assert.equal(sawDoneBeforeRestart, false, "the update was not shown as finished before the house answered");
  assert.equal(final.result.outcome, "updated");
  assert.ok(gaps >= 1, `the server was away for a while (${gaps} polls got no answer)`);
  const view = await json("api/admin/updates");
  assert.equal(view?.body.version, "3.2.0");
  assert.equal(view?.body.status, "up-to-date");
  assert.equal(view?.body.inProgress, null);
  assert.match(lastLog(w.home)!.text, /3\.2\.0 is in\./);
  await waitFor(() => /"version": "3\.2\.0"/.test(readFileSync(marker, "utf8")), 60_000, "the updater to bring the recorded skill folder to 3.2.0");
  await folderGone(w, true);
  await stopHouse(w.prefix, w.env);
});

// ─── A change that fails: put back ──────────────────────────────────────────────

test("a change that fails in the second mind, with the house running and a mind writing while the update downloads: the old version is put back, the write survives, both minds are as they were, exit 3, Postgres's own words are in the log and none of the words a mind wrote", { skip, timeout: 900_000 }, async () => {
  const w = await houseOn31({ running: true });
  const layout = layoutOf(w.home);
  const before = await fingerprint(w.home);
  const filesBefore = filesHash(layout, ["house.json", "minds.json", "config/teiresias.env"]);
  // A connection to each mind, made before the update begins, so that a write is one statement in the moment it is wanted.
  const wren = await connectMind(w.home, "WREN");
  const orrin = await connectMind(w.home, "ORRIN");
  const WRITTEN = "Written while the update was downloading, after it had been checked and before the house was paused.";
  const started = Date.now();
  try {
    const update = cli(w.prefix, ["update", "--yes"], w.feedEnv(feedBad));
    // As soon as the download is going and nothing has been paused, a mind writes: this is the write that a backup taken before the download would have missed.
    await waitFor(() => readProgress(w.home)?.steps.find((s) => s.id === "download")?.state === "running", 240_000, "the download to begin");
    await wren.query("INSERT INTO observations (entity_id, content) SELECT id, $1 FROM entities ORDER BY id LIMIT 1", [WRITTEN]);
    await orrin.query("INSERT INTO observations (entity_id, content) SELECT id, $1 FROM entities ORDER BY id LIMIT 1", [`${WRITTEN} (Orrin)`]);
    const at = readProgress(w.home)!;
    assert.notEqual(at.steps.find((s) => s.id === "pause")?.state, "done", "the write was made before the house was paused (a test that is too slow to prove it says so)");
    assert.equal(at.steps.find((s) => s.id === "pause")?.state, "pending", "nothing was paused when the write was made");
    // (the connections are let go now, so the pause is not held up by an idle session)
    await wren.end();
    await orrin.end();
    const r = await update;
    show(`put back after ${Math.round((Date.now() - started) / 1000)} s`, r.out);
    assert.equal(r.code, 3, r.out);
    assert.match(r.out, /ok Updated Wren's database/);
    assert.match(r.out, /!! Orrin's database refused its change/);
    assert.match(r.out.replace(/\s+/g, " "), /invalid input syntax for type integer/);
    assert.match(r.out, /Restored both from before-3\.2\.0/);
    assert.match(flat(r.out), /It didn't take, so the house is back on 3\.1\.0\./);
    assert.match(flat(r.out), /Nothing was lost/);
    assert.ok(!r.out.includes(SENTINEL), "the terminal does not carry what a mind wrote");
  } finally {
    await wren.end().catch(() => undefined);
    await orrin.end().catch(() => undefined);
  }

  // Back on 3.1.0, running as it was, and every table of every mind is what it was; the one thing more is what the minds wrote during the download.
  assert.match((await cli(w.prefix, ["--version"], w.env)).out, /teiresias 3\.1\.0/);
  assert.equal(JSON.parse(readFileSync(path.join(w.prefix, "release.json"), "utf8")).version, "3.1.0");
  await folderGone(w);
  assert.equal((await fetch(`${w.url}health`)).status, 200, "the house is running again");
  const after = await fingerprint(w.home);
  for (const slug of Object.keys(before)) {
    for (const [table, print] of Object.entries(before[slug])) {
      // (the tables the write itself reaches: the observation, and the queue that asks for its embedding)
      if (quiet(table) || table === "observations" || table === "embedding_waiting") continue;
      assert.equal(after[slug][table], print, `${slug}.${table} is as it was`);
    }
    assert.deepEqual(Object.keys(after[slug]).filter((t) => !(t in before[slug])), [], `${slug} has no table it did not have`);
  }
  const kept = await connectMind(w.home, "WREN");
  try {
    const rows = (await kept.query<{ n: string }>("SELECT count(*)::text AS n FROM observations WHERE content = $1", [WRITTEN])).rows[0].n;
    assert.equal(rows, "1", "what the mind wrote while the update downloaded survived the put-back");
    // The databases that were restored beside the live ones, and the ones they replaced, are not left.
    const names = (await kept.query<{ datname: string }>("SELECT datname FROM pg_database ORDER BY 1")).rows.map((r) => r.datname);
    assert.deepEqual(names.filter((n) => /_restoring$|_replaced$/.test(n)), [], `no copy is left over (${names.join(", ")})`);
  } finally {
    await kept.end();
  }
  const orrinKept = await connectMind(w.home, "ORRIN");
  try {
    assert.equal((await orrinKept.query<{ n: string }>("SELECT count(*)::text AS n FROM observations WHERE content = $1", [`${WRITTEN} (Orrin)`])).rows[0].n, "1");
    assert.equal((await orrinKept.query("SELECT to_regclass('public.update_probe') AS t")).rows[0].t, null, "the change that half-ran is not there");
  } finally {
    await orrinKept.end();
  }

  // The house's own files are what they were: nothing in them was rewritten by the new version having run, or by the put-back.
  assert.deepEqual(filesHash(layout, ["house.json", "minds.json", "config/teiresias.env"]), filesBefore);

  // What it recorded, and the log.
  const state = readUpdateState(w.home).state;
  assert.equal(state.putBack?.version, "3.2.0");
  assert.equal(state.putBack?.failed, false);
  assert.equal(state.inProgress, null);
  const progress = readProgress(w.home)!;
  assert.equal(progress.result?.outcome, "put-back");
  assert.equal(progress.result?.writesDropped, false);
  assert.deepEqual(progress.steps.filter((s) => s.state !== "pending").map((s) => `${s.id}=${s.state}`), [
    "download=done", "pause=done", "backup=done", "place=done", "database:WREN=done", "database:ORRIN=failed", "put-back=done", "restore=done", "restart-back=done",
  ]);
  const log = lastLog(w.home)!.text;
  assert.match(log, /invalid input syntax for type integer/, "Postgres's own words are there");
  assert.match(log, new RegExp(`${PROBE_VERSION}_update_probe\\.sql failed and was rolled back: ERROR: invalid input syntax for type integer \\(the value is left out\\)`));
  assert.ok(!log.includes(SENTINEL), "none of the words a mind wrote");
  assert.ok(!log.includes("Orrin wrote"), "none of the words a mind wrote");
  assert.ok(!log.includes("Written while"), "none of the words a mind wrote");
  assert.ok(!JSON.stringify(progress).includes(SENTINEL));
  assert.ok(existsSync(path.join(layout.backupsDir, "before-3.2.0")), "the backup is kept");
  assert.equal(existsSync(fileIn(w.home, LOCK_FILE)), false);
  assert.equal(readHold(w.home), null);

  // And a start refuses nothing: the house runs, on 3.1.0, with its data. Stop it.
  await stopHouse(w.prefix, w.env);
});

// ─── An updater that is killed ──────────────────────────────────────────────────

test("an updater killed in the middle: the house will not start into the half state, and `update --recover` puts it back", { skip, timeout: 900_000 }, async () => {
  const w = await houseOn31({ running: false });
  const before = await fingerprintStopped(w.prefix, w.home);
  // Run the update; when the first mind has its new change, end the updater the hard way.
  const update = cli(w.prefix, ["update", "--yes"], w.feedEnv(feedGood));
  const pid = await waitFor(() => {
    const p = readProgress(w.home);
    const done = p?.steps.find((s) => s.id === "database:WREN")?.state === "done";
    return done ? readUpdaterLock(w.home)?.pid : null;
  }, 240_000, "the first mind's change");
  process.kill(pid, "SIGKILL");
  const ended = await update;
  show("the updater was killed", ended.out);
  // Not 1: a script reads 1 as "nothing was changed".
  assert.equal(ended.code, 5, ended.out);
  assert.match(flat(ended.out), /updater stopped without saying how it ended/);
  assert.match(flat(ended.out), /update --recover/);
  // The half state is plain: the new program is in place and the old one beside it.
  assert.equal(JSON.parse(readFileSync(path.join(w.prefix, "release.json"), "utf8")).version, "3.2.0");
  assert.ok(besideInstall(w).some((n) => n.startsWith("app.previous-3.1.0")));
  assert.equal(readJournal(w.home)?.swap, "placed");

  // The house is not started into it.
  const refused = await cli(w.prefix, ["start"], w.env);
  assert.equal(refused.code, 1, refused.out);
  assert.match(flat(refused.out), /stopped part-way/);
  // The new program is in the install folder, so the words name the old one's launcher, which is where the way back is.
  const named = /run `"([^"]+)" update --recover`/.exec(refused.out.replace(/\s+/g, " "));
  assert.ok(named, refused.out);
  assert.ok(named![1].includes("app.previous-3.1.0"), named![1]);
  // Nor is a second update begun on top of it.
  const second = await cli(w.prefix, ["update", "--yes"], w.feedEnv(feedGood));
  assert.equal(second.code, 1, second.out);
  assert.match(flat(second.out), /earlier update stopped part-way/);

  const recovered = await runLauncher(named![1], ["update", "--recover"], w.feedEnv(feedGood));
  show("update --recover", recovered.out);
  if (recovered.code !== 3) {
    // (kept for the day it fails again: what held the home's lock, and which programs were about)
    const lockText = existsSync(layoutOf(w.home).lockFile) ? readFileSync(layoutOf(w.home).lockFile, "utf8") : "(no lock file)";
    console.log("      the home's lock:", lockText.trim(), "\n      the updater's pid was", pid, "\n      journal:", JSON.stringify({ ...readJournal(w.home), layout: undefined }));
  }
  assert.equal(recovered.code, 3, recovered.out);
  assert.match(flat(recovered.out), /back on 3\.1\.0/);
  assert.equal(JSON.parse(readFileSync(path.join(w.prefix, "release.json"), "utf8")).version, "3.1.0");
  await folderGone(w);
  sameData(before, await fingerprintStopped(w.prefix, w.home));
  const names = await databaseNamesStopped(w.prefix, w.home);
  assert.deepEqual(names.filter((n) => /_restoring$|_replaced$/.test(n)), [], `no copy of a replaced database is left (${names.join(", ")})`);
  assert.equal(existsSync(fileIn(w.home, LOCK_FILE)), false);
  assert.equal(readUpdateState(w.home).state.inProgress, null);
  const house = await startHouse(w.prefix, w.env);
  assert.equal((await fetch(`${house.url}health`)).status, 200);
  await stopHouse(w.prefix, w.env, house);
  // Nothing left to recover.
  const nothing = await cli(w.prefix, ["update", "--recover"], w.env);
  assert.equal(nothing.code, 6, nothing.out);
});

// ─── Putting it back fails too ──────────────────────────────────────────────────

test("putting it back fails too (the backup is damaged under it): nothing is deleted, a hold keeps the house from starting, and the words say what to do by hand", { skip, timeout: 900_000 }, async () => {
  const w = await houseOn31({ running: false });
  const update = cli(w.prefix, ["update", "--yes"], w.feedEnv(feedBad));
  // As soon as the new program is in place, damage the backup the put-back will need.
  const backup = path.join(layoutOf(w.home).backupsDir, "before-3.2.0");
  await waitFor(() => readProgress(w.home)?.steps.find((s) => s.id === "place")?.state === "done", 240_000, "the new program to be in place");
  for (const f of readdirSync(path.join(backup, "db"))) appendFileSync(path.join(backup, "db", f), "damage");
  const r = await update;
  show("putting it back failed too", r.out);
  assert.equal(r.code, 3, r.out);
  assert.match(flat(r.out), /putting 3\.1\.0 back did not work either/);
  assert.match(flat(r.out), /Nothing was deleted/);
  assert.match(flat(r.out), /teiresias restore/);
  assert.match(flat(r.out), /update --recover/);
  assert.ok(r.out.replace(/\s+/g, "").includes(backup.replace(/\s+/g, "")), "the backup's path is in the words");
  assert.ok(existsSync(backup), "the backup is not deleted");
  const hold = readHold(w.home)!;
  assert.ok(hold);
  assert.equal(hold.backup, backup);
  assert.equal(readUpdateState(w.home).state.putBack?.failed, true);
  assert.equal(readProgress(w.home)?.result?.outcome, "put-back-failed");
  assert.ok(existsSync(fileIn(w.home, HOLD_FILE)));

  // The house does not start into it.
  const refused = await cli(w.prefix, ["start"], w.env);
  assert.equal(refused.code, 1, refused.out);
  assert.match(flat(refused.out), /could not be put back by itself/);
  // The log still says it without a mind's words.
  assert.ok(!lastLog(w.home)!.text.includes(SENTINEL));
});

after(() => releasePortLock?.());
