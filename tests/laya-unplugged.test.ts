// Laya is not part of Teiresias (docs/laya.md, migration 0015, 12 Nov 2026). What is left to hold:
//  - the per-mind `laya` switch is gone from the list, and nothing can switch it;
//  - the two routes are gone from the route table (their 404 is in tests/house-minds.test.ts);
//  - the old LAYA_* settings are not read by the runtime (a home that still has them starts: tests/install-integration.test.ts);
//  - migration 0015 drops the daily tally and the switch's row, and its down file puts the empty table back;
//  - mind_health says nothing of Laya, even for a mind whose database still had the switch on.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";

import { migrate, pgliteExecutor, readMigrationFiles } from "../src/db/migrate";
import { ROUTE_TABLE } from "../src/http/route-table";
import { buildLocalEnv } from "../src/local/env";
import { parseLocalRuntimeConfig } from "../src/local/config";
import { SWITCHES, switchDef } from "../src/minds/switches";
import { handleMindHealth } from "../src/tools/mind/health";
import { startTestDb } from "./helpers/test-db";

const tableThere = async (db: PGlite): Promise<boolean> => (await db.query<{ r: unknown }>(`SELECT to_regclass('laya_days') AS r`)).rows[0].r !== null;

test("the switch list has no laya, and exactly the 33 other switches", () => {
  assert.equal(switchDef("laya"), undefined);
  assert.equal(SWITCHES.some((s) => /laya/i.test(s.key)), false);
  assert.equal(SWITCHES.length, 33, "25 with laya; lesson_triggers made it 24 on 16 Nov 2026; the regions audit 27, link_fade unlisted 26, tool_log_trim 27 and proximity_evidence 28, on 27 Nov; search_seen 29 and front_coverage 30, on 29 Nov; cue_index 31, on 1 Dec; tool_shape 32 and tool_shape_only 33, on 18 Dec");
});

test("the route table has no Laya route", () => {
  assert.equal(ROUTE_TABLE.some((r) => /laya/i.test(`${r.path} ${r.handler} ${r.purpose}`)), false);
});

test("the runtime does not read LAYA_URL, LAYA_KEY_FILE or LAYA_MODEL: a settings file that has them gives an environment without them", () => {
  const settings = {
    BASE_MIND_SLUG: "CORIN",
    MIND_CORIN_DATABASE: "mind_corin", MIND_CORIN_USER: "mind_corin_app", MIND_CORIN_PASSWORD: "corin-password",
    MIND_API_KEY: "example-api-key-for-test",
  };
  const without = buildLocalEnv(parseLocalRuntimeConfig(settings), settings);
  const withLaya = { ...settings, LAYA_URL: "http://127.0.0.1:1", LAYA_KEY_FILE: "/nowhere/laya-key", LAYA_MODEL: "laya" };
  const errors: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => { errors.push(args.join(" ")); };
  let env;
  try {
    env = buildLocalEnv(parseLocalRuntimeConfig(withLaya), withLaya);
  } finally {
    console.error = original;
  }
  for (const key of ["LAYA_URL", "LAYA_KEY_FILE", "LAYA_MODEL"]) {
    assert.equal(key in (env as object), false, `${key} is not carried`);
    assert.equal(key in (without as object), false);
  }
  assert.deepEqual(errors, [], "and nothing is said about them at start");
});

test("migration 0015 drops laya_days and the laya switch's row, leaves every other setting, and its down puts the empty table back", async () => {
  // Up to and including 0015: later migrations are not this test's business.
  const files = readMigrationFiles().filter((f) => f.version <= "0015");
  const latest = files[files.length - 1];
  assert.equal(latest.version, "0015", "the Laya migration is the last of these");
  const db = await PGlite.create({ extensions: { vector } });
  try {
    await migrate(pgliteExecutor(db), files.filter((f) => f.version <= "0014"));
    assert.equal(await tableThere(db), true, "0008's table is there before");
    await db.query(`INSERT INTO laya_days (day, purpose, calls) VALUES ('2026-11-08', 'scribe', 3), ('2026-11-09', 'cue', 1)`);
    await db.query(`INSERT INTO mind_settings (key, value) VALUES ('laya', 'true'), ('cue', 'true'), ('links', 'false')`);

    const before = (await db.query<{ key: string }>(`SELECT key FROM mind_settings ORDER BY key`)).rows.map((r) => r.key);
    assert.ok(before.includes("laya") && before.includes("cue") && before.includes("links"));
    const result = await migrate(pgliteExecutor(db), files);
    assert.deepEqual(result.applied, [latest.name]);
    assert.equal(await tableThere(db), false, "the table is gone");
    const keys = (await db.query<{ key: string }>(`SELECT key FROM mind_settings ORDER BY key`)).rows.map((r) => r.key);
    assert.equal(keys.includes("laya"), false, "the laya row is gone");
    assert.deepEqual(keys, [...before.filter((k) => k !== "laya")], "and the others are as they were (the baseline's own rows included)");

    const down = readFileSync("migrations/postgres/down/0015.down.sql", "utf8");
    await db.exec(down);
    assert.equal(await tableThere(db), true, "down brings the table back");
    assert.equal((await db.query(`SELECT 1 FROM laya_days`)).rows.length, 0, "empty: the counts cannot come back");
    assert.equal((await db.query(`SELECT 1 FROM mind_settings WHERE key = 'laya'`)).rows.length, 0, "and neither can the switch's value");
    assert.equal((await db.query(`SELECT 1 FROM schema_migrations WHERE version = '0015'`)).rows.length, 0);
    await db.exec(down); // safe to run twice
    // As 0008 made it: the same columns, the same key, the same checks.
    const columns = (await db.query<{ column_name: string }>(`SELECT column_name FROM information_schema.columns WHERE table_name = 'laya_days' ORDER BY ordinal_position`)).rows.map((r) => r.column_name);
    assert.deepEqual(columns, ["day", "purpose", "calls", "questions", "infer_ms", "wait_ms", "dropped", "timeouts", "errors", "refused"]);
    await assert.rejects(db.query(`INSERT INTO laya_days (day, purpose) VALUES ('2026-11-09', 'not-a-purpose')`), /check/i);
    await assert.rejects(db.query(`INSERT INTO laya_days (day, purpose, calls) VALUES ('2026-11-09', 'cue', -1)`), /check/i);
    await db.query(`INSERT INTO laya_days (day, purpose) VALUES ('2026-11-09', 'cue')`);
    await assert.rejects(db.query(`INSERT INTO laya_days (day, purpose) VALUES ('2026-11-09', 'cue')`), /duplicate|unique|primary/i);

    // Up again: the same result, and the other migrations are untouched.
    await db.query(`DELETE FROM laya_days`);
    const again = await migrate(pgliteExecutor(db), files);
    assert.deepEqual(again.applied, [latest.name]);
    assert.equal(await tableThere(db), false);
  } finally {
    await db.close();
  }
});

test("no other migration's schema still names laya_days: after 0015 no table, view, function or constraint mentions it", async () => {
  const db = await PGlite.create({ extensions: { vector } });
  try {
    await migrate(pgliteExecutor(db), readMigrationFiles());
    const views = (await db.query(`SELECT 1 FROM pg_views WHERE schemaname = 'public' AND definition ILIKE '%laya%'`)).rows;
    const functions = (await db.query(`SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.prosrc ILIKE '%laya%'`)).rows;
    const constraints = (await db.query(`SELECT 1 FROM pg_constraint WHERE pg_get_constraintdef(oid) ILIKE '%laya%'`)).rows;
    const tables = (await db.query(`SELECT 1 FROM information_schema.tables WHERE table_name ILIKE '%laya%'`)).rows;
    assert.deepEqual([views.length, functions.length, constraints.length, tables.length], [0, 0, 0, 0]);
  } finally {
    await db.close();
  }
});

test("mind_health has no Laya line: not with a stale laya switch left on, and not with a LAYA_URL in the environment", async () => {
  const t = await startTestDb();
  try {
    await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('laya', 'true') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
    const plain = await handleMindHealth(t.env);
    const withUrl = await handleMindHealth({ ...t.env, LAYA_URL: "http://127.0.0.1:1" } as typeof t.env);
    for (const out of [plain, withUrl]) {
      assert.equal(/laya/i.test(out), false);
      assert.match(out, /Overall:/);
    }
    assert.equal(plain, withUrl, "a LAYA_URL changes nothing in the report");
  } finally {
    await t.stop();
  }
});
