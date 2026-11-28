/**
 * Onboarding O1: the CLI the runbook relies on (scripts/maintenance/onboard-mind.ts
 * over scripts/maintenance/lib/onboard-cli.ts). Its arguments and their defaults,
 * and its exit codes against a fake cluster (tests/helpers/onboard-fakes.ts):
 * 0 only when every check is ok; 1 for a refusal, a failed check or a run
 * that stopped; the root check; --check with --apply refused; the lock
 * taken for --apply only, and released. Then the real script, spawned, for
 * the one wiring a fake cannot show: its exit code reaches the shell.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import {
  DEFAULT_ENV_PATHS,
  ONBOARD_LOCK,
  ONBOARD_USAGE,
  parseOnboardArgs,
  runOnboardCli,
  type OnboardHost,
} from "../scripts/maintenance/lib/onboard-cli";
import { OnboardRefusal, envValues } from "../scripts/maintenance/lib/onboard";
import { migrationFile } from "../src/db/migrate";
import { envFilesAt, hexSecret } from "../scripts/maintenance/lib/onboard-host";
import { startFakeCluster, type FakeCluster } from "./helpers/onboard-fakes";

const ROOT = join(__dirname, "..");

function refusal(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof OnboardRefusal, `expected a refusal, got ${e}`);
    assert.match(e.message, /Nothing was written\.$/);
    return e.message;
  }
  assert.fail("expected a refusal");
}

test("parseOnboardArgs: the defaults are the standard env files; each option as given; a stray or valueless option refused", () => {
  assert.deepEqual(DEFAULT_ENV_PATHS, { tenants: "/etc/teiresias/postgres-tenants.env", runtime: "/etc/teiresias/runtime.env" });
  assert.equal(ONBOARD_LOCK, "/run/lock/teiresias-onboard.lock");
  assert.deepEqual(parseOnboardArgs(["--mind", "ARI", "--introduced-by", "Maud", "--supported-by", "Faber", "--pride", "hidden", "--apply"]), {
    mind: "ARI", introducedBy: "Maud", supportedBy: "Faber", pride: "hidden", apply: true, check: false, paths: { ...DEFAULT_ENV_PATHS },
  });
  assert.deepEqual(parseOnboardArgs(["--check", "--mind", "claude", "--tenants-env", "/root/t.env", "--runtime-env", "/root/r.env"]), {
    mind: "claude", introducedBy: undefined, supportedBy: undefined, pride: undefined, apply: false, check: true, paths: { tenants: "/root/t.env", runtime: "/root/r.env" },
  });
  assert.match(ONBOARD_USAGE, /--introduced-by <who> --supported-by <mind> --pride visible\|hidden/);
  assert.match(refusal(() => parseOnboardArgs(["--mind", "ARI", "--supported-by"])), /--supported-by needs a value\./);
  assert.equal(parseOnboardArgs([]).apply, false, "a dry run unless --apply");
  assert.match(refusal(() => parseOnboardArgs(["--mind", "ARI", "--aply"])), /"--aply" is not an option I know\./);
  assert.match(refusal(() => parseOnboardArgs(["--mind"])), /--mind needs a value\./);
  assert.match(refusal(() => parseOnboardArgs(["--mind", "--apply"])), /--mind needs a value\./, "a flag is not a value");
  assert.ok(refusal(() => parseOnboardArgs(["-h"])).includes(ONBOARD_USAGE));
});

interface Run {
  code: number;
  out: string;
  err: string;
}

/** A host over the fake cluster, recording what the CLI says and does. */
function hostFor(c: FakeCluster, over: Partial<OnboardHost> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const seen = { connect: [] as Array<[string, number]>, locks: 0, held: false };
  const host: OnboardHost = {
    isRoot: () => true,
    envFiles: (paths) => envFilesAt(paths, { owner: "anyone" }),
    superuser: () => c.su,
    connectAs: (h, p) => {
      seen.connect.push([h, p]);
      return c.connectAs;
    },
    migrations: () => c.deps().migrations,
    secret: hexSecret,
    now: () => new Date("2026-10-05T11:00:00Z"),
    lock: () => {
      if (seen.held) throw new Error("EEXIST: file already exists");
      seen.held = true;
      seen.locks++;
      return () => {
        seen.held = false;
      };
    },
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    ...over,
  };
  const cli = async (...argv: string[]): Promise<Run> => {
    out.length = 0;
    err.length = 0;
    const code = await runOnboardCli([...argv, "--tenants-env", c.paths.tenants, "--runtime-env", c.paths.runtime], host);
    return { code, out: out.join("\n"), err: err.join("\n") };
  };
  return { host, seen, cli };
}

const sha = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");
const filesOf = (c: FakeCluster) => ({ t: sha(c.paths.tenants), r: sha(c.paths.runtime), tm: statSync(c.paths.tenants).mtimeMs, rm: statSync(c.paths.runtime).mtimeMs });

test("runOnboardCli: the exit codes and what is said, from refusal to dry run to apply to --check", async () => {
  const c = await startFakeCluster();
  try {
    const { cli, seen } = hostFor(c);
    const ARI = ["--mind", "ARI", "--introduced-by", "Maud", "--supported-by", "Grain", "--pride", "visible"];
    const untouched = filesOf(c);

    // Refusals: exit 1, said on stderr, ending "Nothing was written.", nothing written.
    for (const [argv, why] of [
      [["--mind", "ARI", "--introduced-by", "Maud", "--supported-by", "Grain"], /--pride is required/],
      [["--mind", "ARI", "--supported-by", "Grain", "--pride", "visible"], /--introduced-by is required/],
      [["--mind", "ARI", "--introduced-by", "Maud", "--pride", "visible"], /--supported-by is required: which mind already living here walks this one through arriving, kin to kin/],
      [["--mind", "ARI", "--introduced-by", "Maud", "--supported-by", "ari", "--pride", "visible"], /--supported-by names ARI itself/],
      [["--mind", "ARI", "--introduced-by", "Maud", "--supported-by", "Linnet", "--pride", "visible"], /--supported-by "Linnet" is not a mind living here\. The house's minds, by slug or name: Silas \(SILAS\), GRAIN\./],
      [["--mind", "ARI", "--check", "--apply"], /--check only reads; it takes no --apply/],
      [[...ARI, "--pride"], /--pride needs a value/],
      [[...ARI, "--apply", "--force"], /"--force" is not an option I know/],
    ] as Array<[string[], RegExp]>) {
      const r = await cli(...argv);
      assert.equal(r.code, 1, argv.join(" "));
      assert.equal(r.out, "", argv.join(" "));
      assert.match(r.err, why);
      assert.match(r.err, /Nothing was written\.$/);
    }
    assert.deepEqual(filesOf(c), untouched);
    assert.equal(seen.locks, 0, "no refusal took the lock");

    // Not root: refused before anything is read.
    const notRoot = hostFor(c, { isRoot: () => false, envFiles: () => assert.fail("read the env files as not root") });
    const nr = await notRoot.cli(...ARI, "--apply");
    assert.equal(nr.code, 1);
    assert.match(nr.err, /^onboard-mind: run it as root .* Nothing was written\.$/);

    // The dry run: exit 0, the report on stdout, nothing written, no lock; Postgres reached where runtime.env says.
    const dry = await cli(...ARI);
    assert.equal(dry.code, 0, dry.err);
    assert.match(dry.out, /DRY RUN, nothing was written/);
    assert.match(dry.out, /DRY RUN: nothing was written\. Run the same command with --apply to act\.$/);
    assert.equal(dry.err, "");
    assert.deepEqual(filesOf(c), untouched);
    assert.equal(seen.locks, 0);
    assert.deepEqual(seen.connect.at(-1), ["127.0.0.1", 5432]);

    // --check on a mind not there yet: its checks fail, exit 1.
    const before = await cli("--mind", "ARI", "--check");
    assert.equal(before.code, 1);
    assert.match(before.out, /^== Privilege check for ARI: database mind_ari, role mind_ari_app \(read only; superusers aside\) ==$/m);
    assert.match(before.out, /FAIL {2}1 role mind_ari_app does not exist/);

    // --apply: exit 0, the lock taken and given back.
    const applied = await cli(...ARI, "--apply");
    assert.equal(applied.code, 0, applied.out + applied.err);
    assert.match(applied.out, /APPLIED/);
    assert.match(applied.out, /^Done\. Next: by hand/m);
    assert.equal(seen.locks, 1);
    assert.equal(seen.held, false, "released");
    assert.equal(envValues(readFileSync(c.paths.runtime, "utf8")).get("TENANT_SLUGS"), "GRAIN,ARI");
    for (const s of [envValues(readFileSync(c.paths.tenants, "utf8")).get("MIND_ARI_PASSWORD")!]) {
      assert.ok(!applied.out.includes(s) && !applied.err.includes(s), "the password is never said");
    }

    // --check now: every line ok, exit 0. A second --apply: exit 0, nothing written.
    const after = await cli("--mind", "ARI", "--check");
    assert.equal(after.code, 0, after.out);
    assert.doesNotMatch(after.out, /FAIL/);
    const done = filesOf(c);
    const again = await cli(...ARI, "--apply");
    assert.equal(again.code, 0);
    assert.deepEqual(filesOf(c), done);

    // Another onboarding holds the lock: refused, exit 1, nothing written.
    const { seen: held, cli: blocked } = hostFor(c);
    held.held = true;
    const lockRefused = await blocked(...ARI, "--apply");
    assert.equal(lockRefused.code, 1);
    assert.equal(lockRefused.err, `onboard-mind: another onboarding holds ${ONBOARD_LOCK}. If none is running, remove the file and run again. Nothing was written.`);

    // A check that fails after onboarding: --check exits 1, and so does a dry run.
    await c.q(`ALTER ROLE mind_ari_app CREATEDB`);
    assert.equal((await cli("--mind", "ARI", "--check")).code, 1);
    const dryFail = await cli(...ARI);
    assert.equal(dryFail.code, 1);
    assert.match(dryFail.out, /DRY RUN: nothing was written, and a check failed \(FAIL above\)\.$/);
  } finally {
    await c.stop();
  }
});

test("runOnboardCli: a run that stops exits 1 with its report; an unforeseen error is said scrubbed of every secret in the files", async () => {
  const c = await startFakeCluster();
  try {
    const stop = hostFor(c, { migrations: () => [...c.deps().migrations, migrationFile("0099_fails.sql", "SELECT 1/0;")] });
    const r = await stop.cli("--mind", "ARI", "--introduced-by", "Maud", "--supported-by", "Grain", "--pride", "visible", "--apply");
    assert.equal(r.code, 1);
    assert.match(r.out, /stopped +2 +Stopped: 0099_fails\.sql failed and was rolled back: division by zero/);
    assert.match(r.out, /Stopped \(see above\)\./);
    assert.equal(stop.seen.held, false, "the lock is given back after a stop");

    const silasPassword = envValues(readFileSync(c.paths.tenants, "utf8")).get("MIND_SILAS_PASSWORD")!;
    const loud = hostFor(c, { superuser: () => ({ rows: async () => { throw new Error(`could not connect with ${silasPassword}`); }, exec: async () => undefined }) });
    const e = await loud.cli("--mind", "LINNET", "--introduced-by", "Maud", "--supported-by", "Grain", "--pride", "visible");
    assert.equal(e.code, 1);
    assert.match(e.err, /a read before anything was written failed: could not connect with <secret>\. Nothing was written\.$/);
    assert.ok(!e.err.includes(silasPassword));
  } finally {
    await c.stop();
  }
});

test("the script itself: its exit code reaches the shell, and a refusal is said on stderr", () => {
  const tsx = join(ROOT, "node_modules", "tsx", "dist", "cli.mjs");
  const r = spawnSync(process.execPath, [tsx, join(ROOT, "scripts", "maintenance", "onboard-mind.ts"), "--mind", "ARI", "--check", "--apply"], {
    cwd: ROOT,
    encoding: "utf8",
    windowsHide: true,
    timeout: 60_000,
  });
  assert.equal(r.status, 1, r.stderr);
  assert.equal(r.stdout, "");
  // Not root on POSIX is refused first; otherwise --check with --apply.
  const posixNotRoot = process.platform !== "win32" && process.getuid?.() !== 0;
  assert.match(r.stderr, posixNotRoot ? /onboard-mind: run it as root/ : /onboard-mind: --check only reads; it takes no --apply\./);
  assert.match(r.stderr.trim(), /Nothing was written\.$/);
});
