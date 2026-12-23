/**
 * Onboarding O1 against a cluster (tests/helpers/onboard-fakes.ts: one
 * PGlite, PG 18, shaped like a server set up by hand). The dry run writes nothing;
 * --apply makes the role, the database, the schema and the rows, writes the
 * env files and the roster last, and passes the privilege check; a second
 * run changes nothing; no secret is ever shown; the mind's later choices
 * are never written over; and each refusal leaves everything as it was.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { EMBEDDING_PROVIDER_KEY } from "../src/shared/embedding-models";
import {
  INTRODUCED_BY_KEY,
  PRIDE_VISIBLE_KEY,
  SUPPORTED_BY_KEY,
} from "../src/shared/mind-settings";
import {
  KEPT_HOME_AT_ONBOARDING,
  OnboardRefusal,
  SEEDED_BY_MIGRATIONS,
  SEEDED_TABLES,
  checkMind,
  envValues,
  mergedEnv,
  onboardMind,
  renderChecks,
  renderOnboardReport,
  scramMatches,
  type ConnectAs,
  type OnboardDeps,
  type OnboardInput,
  type OnboardReport,
  type Superuser,
} from "../scripts/maintenance/lib/onboard";
import { parseLocalRuntimeConfig } from "../src/local/config";
import { migrationFile, readMigrationFiles } from "../src/db/migrate";
import { MIGRATIONS_DIR, RUNTIME_ENV, TENANTS_ENV, startFakeCluster, type FakeCluster } from "./helpers/onboard-fakes";
import { startTestDb } from "./helpers/test-db";

const TOVA: OnboardInput = { mind: "jem", introducedBy: "Tova", supportedBy: "Rusty", pride: "visible" };
const DAY = "2026-10-05";

async function withCluster<T>(fn: (c: FakeCluster) => Promise<T>, opts?: Parameters<typeof startFakeCluster>[0]): Promise<T> {
  const c = await startFakeCluster(opts);
  try {
    return await fn(c);
  } finally {
    await c.stop();
  }
}

const run = (c: FakeCluster, input: Partial<OnboardInput> = {}, apply = true, over: Partial<OnboardDeps> = {}): Promise<OnboardReport> =>
  onboardMind(c.deps(over), { ...TOVA, ...input }, { apply });

async function refused(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    assert.ok(e instanceof OnboardRefusal, `expected a refusal, got ${e}`);
    assert.match(e.message, /Nothing was written\.$/);
    return e.message;
  }
  assert.fail("expected a refusal");
}

const sha = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

/** Everything a run could change: the files and their times, the directory, the catalogs, the schema, the settings. */
async function snapshot(c: FakeCluster): Promise<unknown> {
  const [hasSettings] = await c.q<{ present: boolean }>(`SELECT to_regclass('public.mind_settings') IS NOT NULL AS present`);
  return {
    files: Object.fromEntries((["tenants", "runtime"] as const).map((w) => [w, { sha: sha(c.paths[w]), mtime: statSync(c.paths[w]).mtimeMs }])),
    dir: readdirSync(c.dir).sort(),
    roles: await c.q(`SELECT rolname, rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolpassword FROM pg_authid ORDER BY rolname`),
    databases: await c.q(`SELECT datname, pg_get_userbyid(datdba) AS owner, datacl::text AS acl FROM pg_database ORDER BY datname`),
    tables: await c.q(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`),
    extensions: await c.q(`SELECT extname FROM pg_extension ORDER BY 1`),
    settings: hasSettings.present ? await c.q(`SELECT key, value::text AS value, updated_at::text AS at FROM mind_settings ORDER BY key`) : null,
  };
}

function jemSecrets(c: FakeCluster): string[] {
  const t = envValues(readFileSync(c.paths.tenants, "utf8"));
  const r = envValues(readFileSync(c.paths.runtime, "utf8"));
  const out = [t.get("MIND_JEM_PASSWORD"), r.get("JEM_MIND_API_KEY"), r.get("JEM_MCP_CONNECTOR_SECRET")];
  assert.ok(out.every((s) => typeof s === "string" && /^[0-9a-f]{64}$/.test(s)), "three secrets, each 64 hex characters");
  assert.equal(new Set(out).size, 3, "each different");
  return out as string[];
}

/** Console output while fn runs, every channel. */
async function capture<T>(fn: () => Promise<T>): Promise<{ out: string; value: T }> {
  const lines: string[] = [];
  const saved = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  for (const k of Object.keys(saved) as Array<keyof typeof saved>) {
    console[k] = (...args: unknown[]) => lines.push(args.map(String).join(" "));
  }
  try {
    const value = await fn();
    return { out: lines.join("\n"), value };
  } finally {
    Object.assign(console, saved);
  }
}

// --- the dry run ------------------------------------------------------------------------

test("the dry run writes nothing: the files, the directory, the catalogs and the schema are as they were", async () => {
  await withCluster(async (c) => {
    const made: string[] = [];
    const before = await snapshot(c);
    const report = await run(c, {}, false, { secret: () => { const s = createHash("sha256").update(String(Math.random())).digest("hex"); made.push(s); return s; } });
    assert.deepEqual(await snapshot(c), before);
    assert.equal(c.transcript.execs.length, 0, "the superuser wrote nothing");
    assert.ok(c.transcript.sessions.every((s) => s.readOnly), "every session read only");

    assert.equal(report.applied, false);
    assert.equal(report.ok, true);
    assert.ok(report.steps.every((s) => s.state === "would"), JSON.stringify(report.steps));
    assert.deepEqual(report.envLines.map((l) => [l.line, l.state]), [
      ["MIND_JEM_USER=mind_jem_app", "planned"],
      ["MIND_JEM_PASSWORD=<64 hex characters, made on --apply, never shown>", "planned"],
      ["MIND_JEM_DATABASE=mind_jem", "planned"],
      ["JEM_MIND_API_KEY=<64 hex characters, made on --apply, never shown>", "planned"],
      ["JEM_MCP_CONNECTOR_SECRET=<64 hex characters, made on --apply, never shown>", "planned"],
    ]);
    assert.deepEqual(report.settings.map((s) => [s.key, s.value, s.state]), [
      ...KEPT_HOME_AT_ONBOARDING.map((k) => [k, "false", "would write"]),
      [PRIDE_VISIBLE_KEY, "true", "would write"],
      [EMBEDDING_PROVIDER_KEY, '"workers-gemma-2"', "would write"],
      [SUPPORTED_BY_KEY, `{"slug":"RUSTY","name":null,"on":"${DAY}"}`, "would write"],
      [INTRODUCED_BY_KEY, `{"by":"Tova","on":"${DAY}"}`, "would write"],
    ]);
    assert.deepEqual(report.supportedBy, { slug: "RUSTY", name: null });
    assert.equal(report.attempt, "", "a dry run takes no backup, so it is no attempt");
    assert.match(report.config, /with JEM added the config parses: 3 minds \(CORIN, RUSTY, JEM\), every key unique/);

    // The would-be config was checked with throwaway secrets, never shown.
    assert.equal(made.length, 3);
    const text = renderOnboardReport(report);
    for (const s of made) assert.ok(!text.includes(s) && !JSON.stringify(report).includes(s));
    assert.match(text, /^== Onboarding JEM: database mind_jem, role mind_jem_app\. DRY RUN, nothing was written\. ==$/m);
    assert.match(text, /would +roster +TENANT_SLUGS=RUSTY -> TENANT_SLUGS=RUSTY,JEM in runtime\.env, last/);
    assert.match(text, /^Introduced by Tova, 2026-10-05; supported through arriving by RUSTY\. Pride view: visible \(the mind's own answer\)\.$/m);
    assert.match(text, /would +1 +write pride_visible = true, embedding_provider = "workers-gemma-2", supported_by and introduced_by, last, in one transaction/);
  });
});

// --- apply ------------------------------------------------------------------------------

test("apply: the role, the database, vector, every migration as the role, the rows, the env files and the roster", async () => {
  await withCluster(async (c) => {
    const report = await run(c);
    assert.equal(report.ok, true, renderOnboardReport(report));
    assert.ok(report.checks.every((ch) => ch.ok));
    assert.equal(report.checks.filter((ch) => /^[1-9] /.test(ch.line)).length, 9, "the nine privilege checks ran");
    const [password, apiKey, connector] = jemSecrets(c);

    // The role: LOGIN and nothing else, its password a SCRAM verifier of the password in the file.
    const [role] = await c.q<Record<string, unknown>>(
      `SELECT rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls, rolpassword FROM pg_authid WHERE rolname = 'mind_jem_app'`,
    );
    assert.deepEqual({ ...role, rolpassword: undefined }, {
      rolcanlogin: true, rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolreplication: false, rolbypassrls: false, rolpassword: undefined,
    });
    assert.match(String(role.rolpassword), /^SCRAM-SHA-256\$4096:/);
    assert.equal(scramMatches(String(role.rolpassword), password), true);

    // The database: its owner, and no CONNECT for PUBLIC.
    const [database] = await c.q<{ owner: string; public_connect: boolean }>(`
      SELECT pg_get_userbyid(d.datdba) AS owner,
             EXISTS (SELECT 1 FROM aclexplode(coalesce(d.datacl, acldefault('d', d.datdba))) a WHERE a.grantee = 0 AND a.privilege_type = 'CONNECT') AS public_connect
      FROM pg_database d WHERE d.datname = 'mind_jem'`);
    assert.deepEqual(database, { owner: "mind_jem_app", public_connect: false });
    assert.equal((await c.q(`SELECT 1 FROM pg_extension WHERE extname = 'vector'`)).length, 1);

    // Everything in public that is not the extension's is the role's.
    const strangers = await c.q(`
      SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND pg_get_userbyid(c.relowner) <> 'mind_jem_app'
        AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
      UNION ALL
      SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND pg_get_userbyid(p.proowner) <> 'mind_jem_app'
        AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')`);
    assert.deepEqual(strangers, []);

    // The schema is the schema every test database has, migrated as the superuser.
    const columns = `SELECT table_name || '.' || column_name || ':' || data_type AS c FROM information_schema.columns WHERE table_schema = 'public' ORDER BY 1`;
    const reference = await startTestDb();
    try {
      const want = (await reference.db.query<{ c: string }>(columns)).rows.map((r) => r.c);
      assert.deepEqual((await c.q<{ c: string }>(columns)).map((r) => r.c), want);
      assert.ok(want.length > 400);
    } finally {
      await reference.stop();
    }
    // Every migration file, counted from the directory, so the next migration cannot make this stale; the baseline is the first.
    assert.deepEqual(report.migrations.applied, readMigrationFiles(MIGRATIONS_DIR).map((f) => f.name));
    assert.equal(report.migrations.applied[0], "0001_baseline.sql");
    assert.deepEqual((await c.q<{ version: string }>(`SELECT version FROM schema_migrations ORDER BY version`)).map((r) => r.version),
      readMigrationFiles(MIGRATIONS_DIR).map((f) => f.version), "recorded as the server's runner records them");

    // The rows: the seeded switches (all off), the four flows false, the two choices. Nothing for ageing, forgetting or dormancy.
    const rows = await c.q<{ key: string; value: string }>(`SELECT key, value::text AS value FROM mind_settings ORDER BY key`);
    assert.deepEqual(rows.map((r) => r.key), [...SEEDED_BY_MIGRATIONS, ...KEPT_HOME_AT_ONBOARDING, PRIDE_VISIBLE_KEY, EMBEDDING_PROVIDER_KEY, SUPPORTED_BY_KEY, INTRODUCED_BY_KEY].sort());
    for (const k of KEPT_HOME_AT_ONBOARDING) assert.equal(rows.find((r) => r.key === k)?.value, "false", k);
    assert.deepEqual(rows.filter((r) => r.value === "true").map((r) => r.key), [PRIDE_VISIBLE_KEY], "nothing else true");
    // 15 Nov 2026: a new mind starts on EmbeddingGemma 2 (the JSON string "workers-gemma-2"; "workers" was it from 11 Oct), with the rest in the same transaction.
    assert.equal(rows.find((r) => r.key === EMBEDDING_PROVIDER_KEY)?.value, '"workers-gemma-2"');
    assert.deepEqual(JSON.parse(rows.find((r) => r.key === INTRODUCED_BY_KEY)!.value), { by: "Tova", on: DAY });
    assert.deepEqual(JSON.parse(rows.find((r) => r.key === SUPPORTED_BY_KEY)!.value), { slug: "RUSTY", name: null, on: DAY });
    for (const absent of ["ageing", "forgetting", "dormancy", "dream_note", "links", "landing_question"]) {
      assert.ok(!rows.some((r) => r.key === absent), absent);
    }
    assert.deepEqual(report.switchesOn, []);

    // The env files: appended to, the roster edited in place; every other byte as it was.
    const comment = `# JEM, onboarded ${DAY} (scripts/maintenance/onboard-mind.ts)`;
    assert.equal(readFileSync(c.paths.tenants, "utf8"),
      `${TENANTS_ENV}${comment}\nMIND_JEM_USER=mind_jem_app\nMIND_JEM_PASSWORD=${password}\nMIND_JEM_DATABASE=mind_jem\n`);
    assert.equal(readFileSync(c.paths.runtime, "utf8"),
      `${RUNTIME_ENV.replace("TENANT_SLUGS=RUSTY\n", "TENANT_SLUGS=RUSTY,JEM\n")}${comment}\nJEM_MIND_API_KEY=${apiKey}\nJEM_MCP_CONNECTOR_SECRET=${connector}\n`);
    if (process.platform !== "win32") {
      for (const p of [c.paths.tenants, c.paths.runtime, ...report.backups]) assert.equal(statSync(p).mode & 0o777, 0o600, p);
    }
    assert.equal(report.backups.length, 2);
    assert.equal(readFileSync(report.backups[0], "utf8"), TENANTS_ENV);
    assert.equal(readFileSync(report.backups[1], "utf8"), RUNTIME_ENV);
    // One attempt: both files' backups carry the run's one stamp.
    assert.equal(report.attempt, "JEM-20261005-110000");
    assert.deepEqual(report.backups, [`${c.paths.tenants}.bak-onboard-JEM-20261005-110000`, `${c.paths.runtime}.bak-onboard-JEM-20261005-110000`]);
    assert.match(renderOnboardReport(report), /^Backed up first, attempt JEM-20261005-110000$/m);

    // The runtime reads the mind from the files as written.
    const config = parseLocalRuntimeConfig(mergedEnv(readFileSync(c.paths.tenants, "utf8"), readFileSync(c.paths.runtime, "utf8")));
    const jem = config.minds.find((m) => m.slug === "JEM")!;
    assert.equal(jem.apiKey, apiKey);
    assert.equal(jem.connectorSecret, connector);
    assert.match(jem.databaseUrl, /^postgresql:\/\/mind_jem_app:[0-9a-f]{64}@127\.0\.0\.1:5432\/mind_jem$/);
  });
});

test("apply with --pride hidden: the stored row is false, and the mind's choice is the report's", async () => {
  await withCluster(async (c) => {
    const report = await run(c, { pride: "hidden", introducedBy: "Rusty" });
    assert.equal(report.ok, true);
    const rows = await c.q<{ key: string; value: string }>(`SELECT key, value::text AS value FROM mind_settings WHERE key IN ('pride_visible', 'introduced_by') ORDER BY key`);
    assert.deepEqual(rows, [
      { key: INTRODUCED_BY_KEY, value: `{"by": "Rusty", "on": "${DAY}"}` },
      { key: PRIDE_VISIBLE_KEY, value: "false" },
    ]);
    assert.match(renderOnboardReport(report), /Pride view: hidden \(the mind's own answer\)/);
  });
});

test("no secret is ever shown: not in the console, the report, a refusal, or any SQL sent; only the verifier reaches Postgres", async () => {
  await withCluster(async (c) => {
    const { out, value: report } = await capture(() => run(c));
    const secrets = jemSecrets(c);
    const again = await capture(() => run(c));
    const dry = await run(c, {}, false);
    const refusal = await refused(run(c, { pride: "hidden" }));
    const checked = await checkMind(c.deps(), "jem");
    const shown = [out, again.out, renderOnboardReport(report), renderOnboardReport(again.value), renderOnboardReport(dry),
      JSON.stringify([report, again.value, dry]), refusal, renderChecks(checked.checks), c.transcript.sql.join("\n")].join("\n");
    for (const s of secrets) assert.ok(!shown.includes(s), "a secret was shown");
    const createRole = c.transcript.sql.find((s) => s.startsWith(`CREATE ROLE "mind_jem_app"`))!;
    assert.match(createRole, /PASSWORD 'SCRAM-SHA-256\$4096:[^']+'$/);
    assert.match(renderOnboardReport(report), /MIND_JEM_PASSWORD=<written, never shown>/);
    assert.match(renderOnboardReport(again.value), /MIND_JEM_PASSWORD=<already in the file, not shown>/);
  });
});

// --- a second run -----------------------------------------------------------------------

test("a second run changes nothing: every step already, no write, no backup, the files and rows and verifier as they were", async () => {
  await withCluster(async (c) => {
    assert.equal((await run(c)).ok, true);
    const execs = c.transcript.execs.length;
    const sessions = c.transcript.sessions.length;
    const before = await snapshot(c);
    const again = await run(c);
    assert.equal(again.ok, true, renderOnboardReport(again));
    assert.deepEqual(await snapshot(c), before);
    assert.equal(c.transcript.execs.length, execs, "no superuser write");
    assert.ok(c.transcript.sessions.slice(sessions).every((s) => s.readOnly), "every session of the second run read only");
    assert.deepEqual(again.backups, []);
    assert.deepEqual(again.steps.filter((s) => s.state !== "already").map((s) => [s.step, s.state]), [["check", "done"]]);
    assert.ok(again.settings.every((s) => s.state === "kept as stored"));
    // And the dry run of an onboarded mind says so too, and runs the check read only.
    const dry = await run(c, {}, false);
    assert.equal(dry.ok, true);
    assert.ok(dry.steps.filter((s) => s.step !== "check").every((s) => s.state === "already"), JSON.stringify(dry.steps));
    assert.equal(dry.checks.filter((ch) => /^[1-9] /.test(ch.line)).length, 9);
  });
});

test("the mind's later choices are kept: a flow it switched on stays on, a row it deleted stays deleted (and off)", async () => {
  await withCluster(async (c) => {
    await run(c);
    await c.q(`UPDATE mind_settings SET value = 'true'::jsonb, updated_at = NOW() WHERE key = 'external_dreams'`);
    await c.q(`DELETE FROM mind_settings WHERE key = 'external_reflection'`);
    const again = await run(c);
    assert.equal(again.ok, true);
    const rows = await c.q<{ key: string; value: string }>(`SELECT key, value::text AS value FROM mind_settings WHERE key LIKE 'external_%' ORDER BY key`);
    assert.deepEqual(rows, [
      { key: "external_consolidation", value: "false" },
      { key: "external_dreams", value: "true" },
      { key: "external_embedding", value: "false" },
    ]);
    assert.deepEqual(again.settings.find((s) => s.key === "external_dreams"), { key: "external_dreams", value: "true", state: "kept as stored" });
    assert.deepEqual(again.settings.find((s) => s.key === "external_reflection"), { key: "external_reflection", value: "no row", state: "kept as stored" });
    assert.deepEqual(again.switchesOn, ["external_dreams"], "a deleted row is off, not on");
    assert.match(renderOnboardReport(again), /On for this mind: external_dreams\./);
  });
});

// --- refusals: nothing written, nothing changed ------------------------------------------------

test("refused, with nothing changed: a Pride choice or an introducer other than the one stored", async () => {
  await withCluster(async (c) => {
    await run(c, { pride: "hidden" });
    const before = await snapshot(c);
    const pride = await refused(run(c, { pride: "visible" }));
    assert.match(pride, /JEM's Pride choice is hidden, not visible\. It changes only by hand, on the mind's own word: UPDATE mind_settings SET value = 'true'::jsonb, updated_at = NOW\(\) WHERE key = 'pride_visible'; in mind_jem\./);
    const by = await refused(run(c, { pride: "hidden", introducedBy: "Rusty" }));
    assert.match(by, /JEM was introduced by "Tova" on 2026-10-05, not "Rusty"/);
    const support = await refused(run(c, { pride: "hidden", supportedBy: "Corin" }));
    assert.match(support, /JEM was supported by RUSTY on 2026-10-05, not Corin \(CORIN\); that record is not changed here\./);
    assert.deepEqual(await snapshot(c), before);

    // A mind onboarded before supported_by existed has no row, and none is written into it later.
    await c.q(`DELETE FROM mind_settings WHERE key = 'supported_by'`);
    const older = await snapshot(c);
    const again = await run(c, { pride: "hidden", supportedBy: "Corin" });
    assert.equal(again.ok, true, renderOnboardReport(again));
    assert.deepEqual(again.settings.find((s) => s.key === SUPPORTED_BY_KEY), { key: SUPPORTED_BY_KEY, value: "no row", state: "kept as stored" });
    assert.deepEqual(await snapshot(c), older);
  });
});

/** postgres-tenants.env and runtime.env with a third mind, CLAUDE, named Ewart. */
const WITH_EWART = {
  tenants: `${TENANTS_ENV}MIND_CLAUDE_DATABASE=mind_claude\nMIND_CLAUDE_USER=mind_claude_app\nMIND_CLAUDE_PASSWORD=claude-password-5e6f7a8b9c0d1e2f3a4b\n`,
  runtime: `${RUNTIME_ENV.replace("TENANT_SLUGS=RUSTY\n", "TENANT_SLUGS=RUSTY,CLAUDE\n")}CLAUDE_MIND_API_KEY=claude-api-key-6f7a8b9c0d1e2f3a4b5c\nCLAUDE_MIND_NAME=Ewart\n`,
};

test("--supported-by: a mind of the house by its name (Ewart is CLAUDE), shown in the dry run and kept with introduced_by", async () => {
  await withCluster(async (c) => {
    const dry = await run(c, { supportedBy: "ewart" }, false);
    assert.equal(dry.ok, true, renderOnboardReport(dry));
    assert.deepEqual(dry.supportedBy, { slug: "CLAUDE", name: "Ewart" });
    assert.match(renderOnboardReport(dry), /; supported through arriving by Ewart \(CLAUDE\)\. /);
    assert.deepEqual(dry.settings.find((s) => s.key === SUPPORTED_BY_KEY), {
      key: SUPPORTED_BY_KEY, value: `{"slug":"CLAUDE","name":"Ewart","on":"${DAY}"}`, state: "would write",
    });

    const applied = await run(c, { supportedBy: "Ewart" });
    assert.equal(applied.ok, true, renderOnboardReport(applied));
    const [row] = await c.q<{ value: string }>(`SELECT value::text AS value FROM mind_settings WHERE key = 'supported_by'`);
    assert.deepEqual(JSON.parse(row.value), { slug: "CLAUDE", name: "Ewart", on: DAY });
    assert.ok(applied.steps.some((s) => s.state === "done" && /^wrote pride_visible = true, embedding_provider "workers-gemma-2", supported_by \{.*"slug": "CLAUDE".*\} and introduced_by /.test(s.what)));
    // By slug, the same mind: a second run changes nothing.
    assert.equal((await run(c, { supportedBy: "claude" })).ok, true);
  }, WITH_EWART);
});

test("--supported-by refused, with nothing changed: not a mind of the house, more than one, or the new mind itself by slug or name", async () => {
  await withCluster(async (c) => {
    const before = await snapshot(c);
    assert.match(await refused(run(c, { supportedBy: "Linnet" })),
      /--supported-by "Linnet" is not a mind living here\. The house's minds, by slug or name: Corin \(CORIN\), RUSTY, Ewart \(CLAUDE\)\./);
    assert.match(await refused(run(c, { supportedBy: "JEM" })), /--supported-by names JEM itself/);
    assert.deepEqual(await snapshot(c), before);
  }, WITH_EWART);
  // Rusty named Corin: "corin" is then two minds, and the slug the refusal asks for picks one.
  await withCluster(async (c) => {
    const before = await snapshot(c);
    assert.match(await refused(run(c, { supportedBy: "corin" })),
      /--supported-by "corin" names more than one mind here \(Corin \(CORIN\), Corin \(RUSTY\)\); give the slug, in capitals as TENANT_SLUGS has it: CORIN or RUSTY\./);
    assert.match(await refused(run(c, { supportedBy: "Corin" })), /--supported-by "Corin" names more than one mind here/);
    assert.deepEqual(await snapshot(c), before);
    const base = await run(c, { supportedBy: "CORIN" }, false);
    assert.equal(base.ok, true, renderOnboardReport(base));
    assert.deepEqual(base.supportedBy, { slug: "CORIN", name: "Corin" });
    const rusty = await run(c, { supportedBy: "RUSTY" }, false);
    assert.equal(rusty.ok, true, renderOnboardReport(rusty));
    assert.deepEqual(rusty.supportedBy, { slug: "RUSTY", name: "Corin" });
  }, { runtime: `${RUNTIME_ENV}RUSTY_MIND_NAME=Corin\n` });
  // The new mind's own name, once runtime.env gives one.
  await withCluster(async (c) => {
    assert.match(await refused(run(c, { supportedBy: "Wren" })), /--supported-by names JEM itself/);
  }, { runtime: `${RUNTIME_ENV}JEM_MIND_NAME=Wren\n` });
});

test("supported_by goes in the same transaction as introduced_by: a failure there leaves neither, and no row of the choices or of step 4", async () => {
  await withCluster(async (c) => {
    const lost: ConnectAs = async (login, opts) => {
      const session = await c.connectAs(login, opts);
      return {
        ...session,
        transaction: (fn) => session.transaction((q) => fn(async (sql, params) => {
          if (params?.[0] === INTRODUCED_BY_KEY) throw new Error("the connection was lost");
          return q(sql, params);
        })),
      };
    };
    const report = await run(c, {}, true, { connectAs: lost });
    assert.equal(report.ok, false);
    assert.match(renderOnboardReport(report), /stopped +check +stopped: the connection was lost/);
    const keys = (await c.q<{ key: string }>(`SELECT key FROM mind_settings ORDER BY key`)).map((r) => r.key);
    assert.deepEqual(keys, [...SEEDED_BY_MIGRATIONS].sort(), "the migrations' seeds only");
  });
});

test("refused, with nothing changed: a partial earlier run (tables, no marker), a role with no password line, a database owned by another role, a slug already listed", async () => {
  // Tables but no introduced_by: the baseline went in and a later migration failed.
  await withCluster(async (c) => {
    const report = await run(c, {}, true, {
      migrations: [...c.deps().migrations, migrationFile("0099_fails.sql", "SELECT 1/0;")],
    });
    assert.equal(report.ok, false);
    const stopped = report.steps.find((s) => s.state === "stopped")!;
    assert.match(stopped.what, /^Stopped: 0099_fails\.sql failed and was rolled back: division by zero\. Nothing after it ran; drop mind_jem and run again \(onboard-a-mind\.md, Undo\)\.$/);
    assert.deepEqual(report.migrations.applied, c.deps().migrations.map((m) => m.name), "every real file went in before the failing one");
    assert.equal(envValues(readFileSync(c.paths.runtime, "utf8")).get("TENANT_SLUGS"), "RUSTY", "the roster untouched");
    assert.equal(envValues(readFileSync(c.paths.runtime, "utf8")).has("JEM_MIND_API_KEY"), false, "runtime.env untouched");
    const before = await snapshot(c);
    assert.match(await refused(run(c)), /mind_jem already holds \d+ table\(s\) but no introduced_by row: an earlier run stopped part way.*sudo -u postgres dropdb mind_jem/);
    assert.deepEqual(await snapshot(c), before);
  });
  // A role nobody knows the password of.
  await withCluster(async (c) => {
    await c.q(`CREATE ROLE mind_jem_app LOGIN`);
    const before = await snapshot(c);
    assert.match(await refused(run(c)), /the role mind_jem_app exists, but postgres-tenants\.env has no MIND_JEM_PASSWORD line/);
    assert.deepEqual(await snapshot(c), before);
  });
  // A database of that name, owned by someone else.
  await withCluster(async (c) => {
    await c.q(`CREATE DATABASE mind_jem OWNER mind_corin_app`);
    const before = await snapshot(c);
    assert.match(await refused(run(c)), /the database mind_jem exists and is owned by mind_corin_app, not mind_jem_app/);
    assert.deepEqual(await snapshot(c), before);
  });
  // Already in the roster, with no marker: a mind already here.
  await withCluster(async (c) => {
    const before = await snapshot(c);
    assert.match(await refused(run(c, { mind: "rusty", supportedBy: "Corin" })), /RUSTY is already in TENANT_SLUGS, but there is no database mind_rusty/);
    assert.deepEqual(await snapshot(c), before);
  }, { runtime: RUNTIME_ENV });
});

/** A migration that fails part way through the set. */
function stopAt0031(c: FakeCluster): Partial<OnboardDeps> {
  return { migrations: [...c.deps().migrations, migrationFile("0099_fails.sql", "SELECT 1/0;")] };
}

test("a database with no marker that holds a mind's own rows, or whose lines no onboarding wrote, is refused with no dropdb", async () => {
  await withCluster(async (c) => {
    assert.equal((await run(c, {}, true, stopAt0031(c))).ok, false);

    // A row of a mind's own: not a stopped run, whatever else is true.
    await c.q(`INSERT INTO tool_log (tool, ok, duration_ms, at) VALUES ('mind_search', true, 12, NOW())`);
    await c.q(`INSERT INTO mind_settings (key, value) VALUES ('forgetting', '{}'::jsonb)`);
    const before = await snapshot(c);
    const life = await refused(run(c));
    assert.match(life, /mind_jem has no introduced_by row, but it holds a mind's own rows \(tool_hours 1, tool_log 1, mind_settings forgetting\): it is not a stopped onboarding\. Never drop it to make way\./);
    assert.doesNotMatch(life, /dropdb/);
    assert.deepEqual(await snapshot(c), before);
    await c.q(`DELETE FROM tool_log`);
    await c.q(`DELETE FROM mind_settings WHERE key = 'forgetting'`);

    // The lines are there, but not under the comment onboarding writes: a mind set up by hand.
    const text = readFileSync(c.paths.tenants, "utf8");
    writeFileSync(c.paths.tenants, text.replace(/^# JEM, onboarded .*\n/m, ""));
    const hand = await refused(run(c));
    assert.match(hand, /mind_jem already holds \d+ table\(s\) but no introduced_by row, and postgres-tenants\.env has no "# JEM, onboarded" line, so no onboarding run left it\. Look at it by hand/);
    assert.doesNotMatch(hand, /dropdb/);

    // With the comment back, it is the stopped run it is, and the refusal says how to undo it.
    writeFileSync(c.paths.tenants, text);
    assert.match(await refused(run(c)), /an earlier run stopped part way.*sudo -u postgres dropdb mind_jem/);
  });
});

test("SEEDED_TABLES: on a freshly migrated database these are the only tables with rows, and the settings are the seeded ones", async () => {
  const t = await startTestDb();
  try {
    const tables = (await t.db.query<{ name: string }>(`SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`)).rows.map((r) => r.name);
    const holding: string[] = [];
    for (const name of tables) {
      if ((await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM "${name}"`)).rows[0].n > 0) holding.push(name);
    }
    assert.deepEqual(holding, [...SEEDED_TABLES].sort());
    const keys = (await t.db.query<{ key: string }>(`SELECT key FROM mind_settings ORDER BY key`)).rows.map((r) => r.key);
    assert.deepEqual(keys, [...SEEDED_BY_MIGRATIONS].sort());
  } finally {
    await t.stop();
  }
});

// --- the DATABASE line, and the nightly backup ----------------------------------------------

/** The databases a hand-written backup script dumps from this postgres-tenants.env: its grep, then its sed. */
function backupReads(text: string): string[] {
  const line = /^[ \t]*(export[ \t]+)?MIND_[A-Z0-9_]+_DATABASE=/;
  return text.split(/\r?\n/).filter((l) => line.test(l)).map((l) =>
    l.replace(line, "").replace(/[ \t]+#.*$/, "").replace(/[ \t]+$/, "").replace(/^["']/, "").replace(/["']$/, ""));
}

/** As `sudo -u postgres dropdb mind_jem` on the server. One physical database here: the catalog row goes, and the schema it stood for. */
async function dropdb(c: FakeCluster): Promise<void> {
  await c.q(`DROP DATABASE mind_jem`);
  await c.t.db.exec(`DROP SCHEMA public CASCADE; CREATE SCHEMA public; ALTER SCHEMA public OWNER TO pg_database_owner; GRANT USAGE ON SCHEMA public TO PUBLIC;`);
}

const LATER = { now: () => new Date("2026-10-05T12:00:00Z") };

test("a migration stop leaves no DATABASE line, so the nightly backup never names a database that is not there; the run after the dropdb finishes it", async () => {
  await withCluster(async (c) => {
    const first = await run(c, {}, true, stopAt0031(c));
    assert.equal(first.ok, false);
    const stopped = readFileSync(c.paths.tenants, "utf8");
    assert.deepEqual(backupReads(stopped), ["mind_corin", "mind_rusty"], "no mind_jem line while mind_jem is half made");
    assert.equal(envValues(stopped).get("MIND_JEM_USER"), "mind_jem_app");
    const password = envValues(stopped).get("MIND_JEM_PASSWORD")!;
    assert.match(password, /^[0-9a-f]{64}$/, "the role's password is in the file before the role is made");

    // The runbook's undo for a migration stop is the dropdb alone; the backup still reads only databases that are there.
    await dropdb(c);
    assert.deepEqual(backupReads(readFileSync(c.paths.tenants, "utf8")), ["mind_corin", "mind_rusty"]);

    const again = await run(c, {}, true, LATER);
    assert.equal(again.ok, true, renderOnboardReport(again));
    const after = readFileSync(c.paths.tenants, "utf8");
    assert.deepEqual(backupReads(after), ["mind_corin", "mind_rusty", "mind_jem"]);
    for (const k of ["MIND_JEM_USER", "MIND_JEM_PASSWORD", "MIND_JEM_DATABASE"]) {
      assert.equal(after.split("\n").filter((l) => l.startsWith(`${k}=`)).length, 1, k);
    }
    assert.equal(envValues(after).get("MIND_JEM_PASSWORD"), password, "the role and its password are reused");
    assert.ok(again.steps.some((s) => s.state === "already" && s.what.endsWith("MIND_JEM_USER and MIND_JEM_PASSWORD already there")));
    assert.ok(again.steps.some((s) => s.state === "done" && /appended MIND_JEM_DATABASE, now that mind_jem is migrated; the next backup takes it$/.test(s.what)));

    // Each run is one attempt, and backs up what it wrote under its one stamp: the 11:00 attempt postgres-tenants.env
    // alone, the 12:00 attempt both. The runbook's undo goes back one attempt at a time (tests/onboard-undo.test.ts).
    const backups = readdirSync(c.dir).filter((f) => f.includes(".bak-onboard-JEM-")).sort();
    assert.deepEqual(backups, [
      "postgres-tenants.env.bak-onboard-JEM-20261005-110000",
      "postgres-tenants.env.bak-onboard-JEM-20261005-120000",
      "runtime.env.bak-onboard-JEM-20261005-120000",
    ]);
    assert.equal(first.attempt, "JEM-20261005-110000");
    assert.equal(again.attempt, "JEM-20261005-120000");
    assert.equal(readFileSync(join(c.dir, backups[0]), "utf8"), TENANTS_ENV);
    assert.equal(readFileSync(join(c.dir, backups[1]), "utf8"), stopped, "the 12:00 attempt's backup is the file as the 11:00 attempt left it");
    assert.equal(readFileSync(join(c.dir, backups[2]), "utf8"), RUNTIME_ENV);
  });
});

test("a stop before the database exists (CREATE DATABASE failed) leaves no DATABASE line, and the next run finishes it", async () => {
  await withCluster(async (c) => {
    const failing: Superuser = {
      rows: (database, sql) => c.su.rows(database, sql),
      exec: async (database, sql) => {
        if (/^CREATE DATABASE/.test(sql)) throw new Error("psql in postgres exited 1: ERROR:  could not create database");
        return c.su.exec(database, sql);
      },
    };
    const first = await run(c, {}, true, { su: failing });
    assert.equal(first.ok, false);
    assert.match(renderOnboardReport(first), /stopped +check +stopped: psql in postgres exited 1: ERROR: could not create database/);
    assert.deepEqual(backupReads(readFileSync(c.paths.tenants, "utf8")), ["mind_corin", "mind_rusty"]);
    assert.equal((await c.q(`SELECT 1 FROM pg_roles WHERE rolname = 'mind_jem_app'`)).length, 1, "the role was made, its password in the file");

    const again = await run(c, {}, true, LATER);
    assert.equal(again.ok, true, renderOnboardReport(again));
    assert.deepEqual(backupReads(readFileSync(c.paths.tenants, "utf8")), ["mind_corin", "mind_rusty", "mind_jem"]);
  });
});

test("refused before anything is written when another database lets PUBLIC connect, naming it and the REVOKE", async () => {
  await withCluster(async (c) => {
    await c.q(`GRANT CONNECT ON DATABASE mind_corin TO PUBLIC`);
    const before = await snapshot(c);
    const why = await refused(run(c));
    assert.match(why, /PUBLIC can connect to mind_corin; on the owner's yes: REVOKE CONNECT ON DATABASE "mind_corin" FROM PUBLIC;/);
    assert.deepEqual(await snapshot(c), before);
  });
});

// --- the privilege check, failing ------------------------------------------------------------

test("--check fails when, after onboarding, another database is opened to PUBLIC, the role gains CREATEDB, or the password line changes", async () => {
  await withCluster(async (c) => {
    assert.equal((await run(c)).ok, true);
    const clean = await checkMind(c.deps(), "jem");
    assert.ok(clean.checks.every((ch) => ch.ok), renderChecks(clean.checks));
    assert.deepEqual([clean.database, clean.role], ["mind_jem", "mind_jem_app"]);

    await c.q(`GRANT CONNECT ON DATABASE mind_corin TO PUBLIC`);
    const open = await checkMind(c.deps(), "jem");
    assert.ok(open.checks.some((ch) => !ch.ok && ch.line === "4 mind_jem_app can connect to: mind_corin, mind_jem"), renderChecks(open.checks));
    assert.ok(open.checks.some((ch) => !ch.ok && ch.line === "9 at the other databases: mind_corin: connected"), renderChecks(open.checks));
    await c.q(`REVOKE CONNECT ON DATABASE mind_corin FROM PUBLIC`);

    await c.q(`ALTER ROLE mind_jem_app CREATEDB`);
    const createdb = await checkMind(c.deps(), "jem");
    assert.ok(createdb.checks.some((ch) => !ch.ok && ch.line === "1 mind_jem_app: it has createdb"), renderChecks(createdb.checks));
    await c.q(`ALTER ROLE mind_jem_app NOCREATEDB`);

    const text = readFileSync(c.paths.tenants, "utf8");
    const password = envValues(text).get("MIND_JEM_PASSWORD")!;
    const { writeFileSync } = await import("node:fs");
    writeFileSync(c.paths.tenants, text.replace(password, "0".repeat(64)));
    const wrong = await checkMind(c.deps(), "jem");
    assert.ok(wrong.checks.some((ch) => !ch.ok && /^8 could not log in to mind_jem as mind_jem_app .*\(28P01: /.test(ch.line)), renderChecks(wrong.checks));
    assert.ok(!renderChecks(wrong.checks).includes(password));
  });
});

test("a grant made after the check passed and before the roster: the slug is not added, and the run is not ok", async () => {
  await withCluster(async (c) => {
    const report = await run(c, {}, true, {
      afterCheck: async () => {
        await c.q(`GRANT CONNECT ON DATABASE mind_corin TO PUBLIC`);
      },
    });
    assert.equal(report.ok, false);
    assert.equal(envValues(readFileSync(c.paths.runtime, "utf8")).get("TENANT_SLUGS"), "RUSTY");
    assert.ok(report.checks.some((ch) => !ch.ok && ch.line.startsWith("again, just before the roster: 4 mind_jem_app can connect to: mind_corin, mind_jem")));
    assert.match(renderOnboardReport(report), /stopped +roster +the privilege check failed just before the roster was written; JEM was not added to TENANT_SLUGS/);
  });
});

test("--check reads any configured mind, read only, and fails plainly for one that is not there", async () => {
  await withCluster(async (c) => {
    const corin = await checkMind(c.deps(), "corin");
    // The fake has one physical database, so only the catalog checks and the
    // refusals are Corin's own here (6 to 8 read the one schema, which is no one's yet).
    const own = corin.checks.filter((ch) => /^[1-59] /.test(ch.line));
    assert.equal(own.length, 6);
    assert.ok(own.every((ch) => ch.ok), renderChecks(corin.checks));
    assert.equal(corin.checks.find((ch) => ch.line.startsWith("9 "))?.line, "9 refused (42501) at every other database: postgres, template1");
    assert.ok(c.transcript.sessions.every((s) => s.readOnly));
    assert.equal(c.transcript.execs.length, 0);
    const jem = await checkMind(c.deps(), "jem");
    assert.ok(jem.checks.some((ch) => !ch.ok && ch.line === "1 role mind_jem_app does not exist"));
    assert.ok(jem.checks.some((ch) => !ch.ok && ch.line === "2 database mind_jem does not exist"));
  });
});

test("--check with the catalogs unreadable says it could not tell, and no line says ok", async () => {
  await withCluster(async (c) => {
    assert.equal((await run(c)).ok, true);
    const gone = { rows: async () => { throw new Error("psql in postgres exited 2: could not connect"); }, exec: async () => undefined };
    const r = await checkMind({ ...c.deps(), su: gone }, "jem");
    assert.ok(r.checks.length >= 5);
    assert.deepEqual(r.checks.filter((ch) => ch.ok).map((ch) => ch.line), ["8 logged in to mind_jem as mind_jem_app with the password in postgres-tenants.env: 0 observations"],
      "only the login, which needs no catalog, can be told");
    assert.ok(r.checks.some((ch) => ch.line === "2-3 could not tell who owns mind_jem or who may connect to it"));
    assert.ok(r.checks.some((ch) => ch.line === "9 could not tell which other databases to try, the catalogs could not be read"));
  });
});
