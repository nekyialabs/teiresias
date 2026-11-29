/**
 * Onboarding O1: the undo in docs/runbooks/onboard-a-mind.md section 14,
 * as the operator pastes it.
 *
 * First what the subshell says: the health check after the restart retries
 * while the server starts (the unit is Type=simple, so an immediate curl is
 * refused), and once the daemon timer is stopped a trap starts it again on
 * any exit. Then the subshell itself, run by bash with sudo, systemctl,
 * curl, dropdb, dropuser and install stubbed (each one logged), over env
 * files and backups made by real onboarding runs (tests/helpers/
 * onboard-fakes.ts): it restores the latest attempt's backups only, both
 * files of that one attempt; it moves them aside once it is done; it drops
 * the database only when no MIND_ORRIN_DATABASE line is left; a failure or a
 * "no" leaves the timer running. Skipped where no bash can be run (on
 * Windows, only an MSYS bash such as Git's is used).
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { onboardMind, type ConnectAs, type OnboardDeps, type OnboardInput } from "../scripts/maintenance/lib/onboard";
import { RUNTIME_ENV, TENANTS_ENV, startFakeCluster, type FakeCluster } from "./helpers/onboard-fakes";
import { migrationFile } from "../src/db/migrate";

const RUNBOOK = readFileSync(join(__dirname, "..", "docs", "runbooks", "onboard-a-mind.md"), "utf8").replace(/\r\n/g, "\n");
const SECTION_14 = RUNBOOK.slice(RUNBOOK.indexOf("## 14. "), RUNBOOK.indexOf("## 15. "));

/** The undo subshell of section 14, exactly as written there. */
const UNDO = (() => {
  const m = /```bash\n(\(\n[\s\S]*?\n\))\n```/.exec(SECTION_14);
  assert.ok(m, "section 14 holds the undo subshell");
  return m[1];
})();

test("the undo subshell: the health check retries while the server starts, and a trap starts the daemon timer again on any exit once it is stopped", () => {
  const lines = UNDO.split("\n");
  const at = (re: RegExp) => {
    const i = lines.findIndex((l) => re.test(l));
    assert.ok(i >= 0, String(re));
    return i;
  };
  assert.equal(lines[1], "  set -euo pipefail");
  const prompt = at(/^ {2}read -r -p /);
  const trap = at(/^ {2}trap 'sudo systemctl start teiresias-daemon\.timer; .*' EXIT$/);
  const signals = at(/^ {2}trap 'exit 130' INT TERM HUP$/);
  const stop = at(/^ {2}sudo systemctl stop teiresias-daemon\.timer$/);
  const restart = at(/^ {2}sudo systemctl restart teiresias-local\.service$/);
  assert.ok(prompt < trap && trap < signals && signals < stop && stop < restart, "the prompt, then the traps, then the stop");
  assert.equal(lines[restart + 1], "  curl -fsS --retry 15 --retry-connrefused --retry-delay 1 http://127.0.0.1:8797/health");
  assert.equal(lines.filter((l) => /systemctl start teiresias-daemon\.timer/.test(l)).length, 1, "the trap is the only start");
  assert.doesNotMatch(UNDO, /head -n 1/, "never the earliest backup");
  assert.deepEqual(UNDO.match(/\/etc\/teiresias/g), ["/etc/teiresias"], "the directory is named once, in dir=");

  // Every health check in the runbook follows a restart, so every one retries.
  const checks = RUNBOOK.split("\n").filter((l) => /8797\/health/.test(l));
  assert.ok(checks.length >= 3);
  for (const l of checks) assert.match(l, /curl -fsS --retry 15 --retry-connrefused --retry-delay 1 http:\/\/127\.0\.0\.1:8797\/health/, l);

  // The operator is told to answer no when a diff shows more than the new mind's lines.
  assert.match(SECTION_14, /\*\*If a diff shows anything else, answer no\*\*/);

  // Each diff goes through the mask, after diff has compared the files whole (never the inputs masked).
  const diffs = lines.filter((l) => /sudo diff /.test(l));
  assert.equal(diffs.length, 2);
  for (const l of diffs) assert.match(l, /^ {2}\[ -z "\$[rt]" \] \|\| \{ sudo diff "\$dir\/\$[rt]" "\$dir\/[a-z-]+\.env" \|\| true; \} \| sed -E "\$hide"$/, l);
  assert.ok(at(/^ {2}hide='s\//) < lines.indexOf(diffs[0]), "the mask is set before the diffs");
});

// --- the subshell, run --------------------------------------------------------------------

function findBash(): string | null {
  const r = spawnSync("bash", ["-c", "uname -s"], { encoding: "utf8", windowsHide: true });
  if (r.error || r.status !== 0) return null;
  if (process.platform === "win32" && !/^(MINGW|MSYS|CYGWIN)/.test(r.stdout.trim())) return null;
  return "bash";
}
const BASH = findBash();
const posix = (p: string) => p.replace(/\\/g, "/");

/** Everything the undo reaches outside its files, as logging stand-ins; the rest (ls, sed, diff, cp, grep, mv) is real. */
const STUBS = [
  `sudo() { if [ "$1" = -u ]; then shift 2; fi; "$@"; }`,
  `systemctl() { echo "systemctl $*" >> "$LOG"; if [ "$1" = is-active ]; then echo active; fi; }`,
  `curl() { echo "curl $*" >> "$LOG"; return "$CURL_EXIT"; }`,
  `dropdb() { echo "dropdb $*" >> "$LOG"; }`,
  `dropuser() { echo "dropuser $*" >> "$LOG"; }`,
  `install() { echo "install -d ... onboard-undone" >> "$LOG"; mkdir -p "\${@: -1}"; }`,
].join("\n");

interface Undone {
  status: number | null;
  out: string;
  /** What it did outside the files, in order. */
  log: string[];
}

function runUndo(dir: string, opts: { answer?: string; curlExit?: number } = {}): Undone {
  const work = mkdtempSync(join(tmpdir(), "onboard-undo-"));
  try {
    const log = join(work, "log");
    writeFileSync(log, "");
    const script = join(work, "undo.sh");
    writeFileSync(script, [
      STUBS,
      `LOG=${JSON.stringify(posix(log))}`,
      `CURL_EXIT=${opts.curlExit ?? 0}`,
      UNDO.replace("dir=/etc/teiresias", `dir=${JSON.stringify(posix(dir))}`),
      "",
    ].join("\n"));
    const r = spawnSync(BASH!, [posix(script)], { input: `${opts.answer ?? "yes"}\n`, encoding: "utf8", timeout: 60_000, windowsHide: true });
    assert.ok(!r.error, String(r.error));
    return { status: r.status, out: r.stdout + r.stderr, log: readFileSync(log, "utf8").split("\n").filter(Boolean) };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const OWNER: OnboardInput = { mind: "orrin", introducedBy: "Sam", supportedBy: "Rusty", pride: "visible" };
const at = (iso: string): Partial<OnboardDeps> => ({ now: () => new Date(iso) });

function stopAfterBaseline(c: FakeCluster): Partial<OnboardDeps> {
  return { migrations: [...c.deps().migrations, migrationFile("0099_fails.sql", "SELECT 1/0;")] };
}

/** As `sudo -u postgres dropdb mind_orrin` on the server (one physical database in the fake). */
async function dropdb(c: FakeCluster): Promise<void> {
  await c.q(`DROP DATABASE mind_orrin`);
  await c.t.db.exec(`DROP SCHEMA public CASCADE; CREATE SCHEMA public; ALTER SCHEMA public OWNER TO pg_database_owner; GRANT USAGE ON SCHEMA public TO PUBLIC;`);
}

const tenants = (c: FakeCluster) => readFileSync(c.paths.tenants, "utf8");
const runtime = (c: FakeCluster) => readFileSync(c.paths.runtime, "utf8");

/** The value of KEY in an env file's text, one pair of quotes removed. */
function valueOf(text: string, key: string): string {
  const m = new RegExp(`^(?:export\\s+)?${key}\\s*=\\s*(.*?)\\s*$`, "m").exec(text);
  assert.ok(m, `${key} is in the file`);
  return m[1].replace(/^(["'])(.*)\1$/, "$2");
}

/** Every secret the fake env files hold, by key, as they are now. */
function secretsOf(c: FakeCluster): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [text, keys] of [
    [tenants(c), ["MIND_CORIN_PASSWORD", "MIND_RUSTY_PASSWORD", "MIND_ORRIN_PASSWORD"]],
    [runtime(c), ["MIND_API_KEY", "MCP_CONNECTOR_SECRET", "RUSTY_MIND_API_KEY", "RUSTY_MCP_CONNECTOR_SECRET", "ADMIN_KEY", "GEMINI_API_KEY", "ORRIN_MIND_API_KEY", "ORRIN_MCP_CONNECTOR_SECRET"]],
  ] as const) {
    for (const k of keys) out[k] = valueOf(text, k);
  }
  return out;
}

/** What the undo printed holds none of these values (the transcript of a session that ran it would hold them). */
function assertNoSecret(out: string, secrets: Record<string, string>, label: string): void {
  for (const [k, v] of Object.entries(secrets)) {
    assert.ok(v.length >= 16, `${k} is a real value`);
    assert.ok(!out.includes(v), `${label}: the value of ${k} is printed`);
  }
}
const backupsIn = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.includes(".bak-onboard-ORRIN-")).sort() : []);

const RESTORED_AND_DROPPED = [
  "systemctl stop teiresias-daemon.timer",
  "systemctl restart teiresias-local.service",
  "curl -fsS --retry 15 --retry-connrefused --retry-delay 1 http://127.0.0.1:8797/health",
  "dropdb --if-exists mind_orrin",
  "dropuser --if-exists mind_orrin_app",
  "install -d ... onboard-undone",
  "systemctl start teiresias-daemon.timer",
  "systemctl is-active teiresias-daemon.timer",
];

test("undo: the latest attempt's backups only, both files of it; another mind's lines added between attempts stay; a no changes nothing", { skip: BASH ? false : "no bash to run the runbook's subshell" }, async () => {
  const c = await startFakeCluster();
  try {
    assert.equal((await onboardMind(c.deps({ ...stopAfterBaseline(c), ...at("2026-10-05T11:00:00Z") }), OWNER, { apply: true })).ok, false);
    await dropdb(c);
    // Between the two attempts, someone adds another mind's lines by hand.
    appendFileSync(c.paths.tenants, "MIND_LINNET_USER=mind_linnet_app\n");
    const beforeSecond = tenants(c);
    const second = await onboardMind(c.deps(at("2026-10-05T12:00:00Z")), OWNER, { apply: true });
    assert.equal(second.ok, true);
    assert.equal(second.attempt, "ORRIN-20261005-120000");
    const secrets = secretsOf(c);
    assert.deepEqual(backupsIn(c.dir), [
      "postgres-tenants.env.bak-onboard-ORRIN-20261005-110000",
      "postgres-tenants.env.bak-onboard-ORRIN-20261005-120000",
      "runtime.env.bak-onboard-ORRIN-20261005-120000",
    ]);

    // The latest attempt: both its backups, and Linnet's line is kept.
    const first = runUndo(c.dir);
    assert.equal(first.status, 0, first.out);
    assert.match(first.out, /^attempt ORRIN-20261005-120000$/m);
    assert.match(first.out, /^> ORRIN_MIND_API_KEY=<secret, not shown>$/m, "the line that goes, its value hidden");
    assert.match(first.out, /^> ORRIN_MCP_CONNECTOR_SECRET=<secret, not shown>$/m);
    assert.match(first.out, /^> MIND_ORRIN_DATABASE=mind_orrin$/m, "a line that is not a secret, whole");
    assertNoSecret(first.out, secrets, "first");
    assert.equal(runtime(c), RUNTIME_ENV);
    assert.equal(tenants(c), beforeSecond);
    assert.match(tenants(c), /^MIND_LINNET_USER=mind_linnet_app$/m);
    assert.doesNotMatch(tenants(c), /^MIND_ORRIN_DATABASE=/m);
    assert.deepEqual(first.log, RESTORED_AND_DROPPED);
    assert.deepEqual(backupsIn(c.dir), ["postgres-tenants.env.bak-onboard-ORRIN-20261005-110000"]);
    assert.deepEqual(readdirSync(join(c.dir, "onboard-undone")).sort(), [
      "postgres-tenants.env.bak-onboard-ORRIN-20261005-120000",
      "runtime.env.bak-onboard-ORRIN-20261005-120000",
    ]);
    assert.match(first.out, /an earlier attempt's backups are still there: run this again for it/);

    // The attempt before: its diff would take Linnet's line out too, so the operator answers no, and nothing moves.
    const kept = { t: tenants(c), r: runtime(c) };
    const no = runUndo(c.dir, { answer: "no" });
    assert.notEqual(no.status, 0);
    assert.match(no.out, /^attempt ORRIN-20261005-110000$/m);
    assert.match(no.out, /^> MIND_LINNET_USER=mind_linnet_app$/m, "the diff shows the line that is not ORRIN's");
    assert.match(no.out, /^> MIND_ORRIN_PASSWORD=<secret, not shown>$/m);
    assertNoSecret(no.out, secrets, "no");
    assert.match(no.out, /^runtime\.env <- not written by this attempt; left as it is$/m);
    assert.deepEqual(no.log, [], "the timer was never stopped, nothing restarted or dropped");
    assert.deepEqual({ t: tenants(c), r: runtime(c) }, kept);
    assert.deepEqual(backupsIn(c.dir), ["postgres-tenants.env.bak-onboard-ORRIN-20261005-110000"]);

    // Answered yes, it goes back to before onboarding, Linnet's line with it (which is why the runbook says no).
    const last = runUndo(c.dir);
    assert.equal(last.status, 0, last.out);
    assert.match(last.out, /^> MIND_ORRIN_PASSWORD=<secret, not shown>$/m);
    assertNoSecret(last.out, secrets, "last");
    assert.equal(tenants(c), TENANTS_ENV);
    assert.deepEqual(backupsIn(c.dir), []);
    assert.doesNotMatch(last.out, /an earlier attempt/);

    // Nothing left: said, and nothing done.
    const none = runUndo(c.dir);
    assert.notEqual(none.status, 0);
    assert.match(none.out, /no onboarding backups of ORRIN are left: nothing to undo/);
    assert.deepEqual(none.log, []);
  } finally {
    await c.stop();
  }
});

test("undo: the diffs never print a secret, and a key rotated after the backup still shows as a < and > pair, so the answer is no", { skip: BASH ? false : "no bash to run the runbook's subshell" }, async () => {
  const c = await startFakeCluster();
  try {
    assert.equal((await onboardMind(c.deps(), OWNER, { apply: true })).ok, true);
    const was = secretsOf(c);
    // After this attempt's backups, Rusty's API key, the admin key and Rusty's password are rotated (written a little differently, too).
    const now = {
      RUSTY_MIND_API_KEY: "second-api-key-rotated-0a1b2c3d4e5f",
      ADMIN_KEY: "admin-key-rotated-1b2c3d4e5f6a7b",
      MIND_RUSTY_PASSWORD: "rusty-password-rotated-2c3d4e5f6a7b",
    };
    const swap = (text: string, from: string, to: string) => {
      assert.equal(text.split(from).length, 2, from);
      return text.replace(from, to);
    };
    let r = swap(runtime(c), `RUSTY_MIND_API_KEY=${was.RUSTY_MIND_API_KEY}`, `RUSTY_MIND_API_KEY=${now.RUSTY_MIND_API_KEY}`);
    r = swap(r, `ADMIN_KEY=${was.ADMIN_KEY}`, ` ADMIN_KEY = ${now.ADMIN_KEY}`);
    writeFileSync(c.paths.runtime, r);
    writeFileSync(c.paths.tenants, swap(tenants(c), `MIND_RUSTY_PASSWORD="${was.MIND_RUSTY_PASSWORD}"`, `export MIND_RUSTY_PASSWORD='${now.MIND_RUSTY_PASSWORD}'`));
    const kept = { t: tenants(c), r: runtime(c) };

    const no = runUndo(c.dir, { answer: "no" });
    assert.notEqual(no.status, 0);
    const shown = no.out.split("\n");
    for (const line of [
      "< RUSTY_MIND_API_KEY=<secret, not shown>",
      "> RUSTY_MIND_API_KEY=<secret, not shown>",
      "< ADMIN_KEY=<secret, not shown>",
      ">  ADMIN_KEY =<secret, not shown>",
      "< MIND_RUSTY_PASSWORD=<secret, not shown>",
      "> export MIND_RUSTY_PASSWORD=<secret, not shown>",
      "> ORRIN_MIND_API_KEY=<secret, not shown>",
      "> ORRIN_MCP_CONNECTOR_SECRET=<secret, not shown>",
      "> MIND_ORRIN_PASSWORD=<secret, not shown>",
      "> MIND_ORRIN_USER=mind_orrin_app",
    ]) {
      assert.ok(shown.includes(line), `${line}\n--- in ---\n${no.out}`);
    }
    assertNoSecret(no.out, { ...was, ...now }, "rotated");
    assert.deepEqual(no.log, [], "a no: the timer never stopped, nothing restarted or dropped");
    assert.deepEqual({ t: tenants(c), r: runtime(c) }, kept);
    assert.equal(backupsIn(c.dir).length, 2);
  } finally {
    await c.stop();
  }
});

test("undo: when the server does not answer, the subshell stops before the dropdb, the trap starts the timer again, and the backups stay for the next try", { skip: BASH ? false : "no bash to run the runbook's subshell" }, async () => {
  const c = await startFakeCluster();
  try {
    assert.equal((await onboardMind(c.deps(), OWNER, { apply: true })).ok, true);
    const failed = runUndo(c.dir, { curlExit: 7 });
    assert.notEqual(failed.status, 0);
    assert.deepEqual(failed.log, [
      "systemctl stop teiresias-daemon.timer",
      "systemctl restart teiresias-local.service",
      "curl -fsS --retry 15 --retry-connrefused --retry-delay 1 http://127.0.0.1:8797/health",
      "systemctl start teiresias-daemon.timer",
      "systemctl is-active teiresias-daemon.timer",
    ]);
    assert.match(failed.out, /teiresias-daemon\.timer: active/);
    // The files are restored (no DATABASE line names a database that is still there, which is safe); nothing dropped.
    assert.equal(tenants(c), TENANTS_ENV);
    assert.equal(runtime(c), RUNTIME_ENV);
    assert.equal(backupsIn(c.dir).length, 2, "the backups stay");

    // Run again once the server answers: the diffs are empty, and it carries on.
    const again = runUndo(c.dir);
    assert.equal(again.status, 0, again.out);
    assert.deepEqual(again.log, RESTORED_AND_DROPPED);
    assert.deepEqual(backupsIn(c.dir), []);
  } finally {
    await c.stop();
  }
});

test("undo: a DATABASE line an earlier attempt wrote keeps the database until that attempt is undone", { skip: BASH ? false : "no bash to run the runbook's subshell" }, async () => {
  const c = await startFakeCluster();
  try {
    // The first attempt writes postgres-tenants.env whole, DATABASE line too, then its check fails (no login).
    const refused: ConnectAs = async (login, opts) => {
      if (opts.readOnly) throw Object.assign(new Error("password authentication failed"), { code: "28P01" });
      return c.connectAs(login, opts);
    };
    const first = await onboardMind(c.deps({ connectAs: refused, ...at("2026-10-05T11:00:00Z") }), OWNER, { apply: true });
    assert.equal(first.ok, false);
    assert.match(tenants(c), /^MIND_ORRIN_DATABASE=mind_orrin$/m);
    // The second writes runtime.env alone.
    const second = await onboardMind(c.deps(at("2026-10-05T12:00:00Z")), OWNER, { apply: true });
    assert.equal(second.ok, true);
    assert.deepEqual(second.backups.map((b) => b.slice(c.dir.length + 1)), ["runtime.env.bak-onboard-ORRIN-20261005-120000"]);

    const latest = runUndo(c.dir);
    assert.equal(latest.status, 0, latest.out);
    assert.equal(runtime(c), RUNTIME_ENV);
    assert.match(tenants(c), /^MIND_ORRIN_DATABASE=mind_orrin$/m, "postgres-tenants.env was not this attempt's to restore");
    assert.match(latest.out, /MIND_ORRIN_DATABASE is still in postgres-tenants\.env \(an earlier attempt wrote it\), so mind_orrin and mind_orrin_app stay/);
    assert.ok(!latest.log.some((l) => l.startsWith("dropdb") || l.startsWith("dropuser")), latest.log.join("\n"));
    assert.equal(latest.log.at(-2), "systemctl start teiresias-daemon.timer");

    const earlier = runUndo(c.dir);
    assert.equal(earlier.status, 0, earlier.out);
    assert.equal(tenants(c), TENANTS_ENV);
    assert.deepEqual(earlier.log, RESTORED_AND_DROPPED);
    assert.deepEqual(backupsIn(c.dir), []);
  } finally {
    await c.stop();
  }
});
