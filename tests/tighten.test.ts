import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { consolidateRelatedObservations } from "../src/daemon/consolidation";
import { PARITY_STEP } from "../src/daemon/parity";
import { daemonContext } from "../src/memory/context";
import { writeDerived } from "../src/memory/derive";
import { PHASE3_CONSTRAINTS, tighten, TIGHTEN_STEP } from "../scripts/maintenance/lib/tighten";
import { startTestDb, type TestDb } from "./helpers/test-db";

// Phase 3 step 12: tighten one mind after 7 clean parity nights. A fresh
// database per test: VALIDATE, SET NOT NULL and an enabled trigger outlive
// the test that made them.
//
// A database made from the baseline has every constraint valid already. The
// minds that were migrated one file at a time still have the phase 3 ones NOT
// VALID, and tighten is for them: asOldMind() puts a fresh database back in
// that state.

let t: TestDb;

beforeEach(async () => {
  t = await startTestDb();
  await asOldMind();
});

afterEach(async () => {
  await t.stop();
});

/** Every constraint tighten validates, dropped and added again NOT VALID, as on a mind migrated file by file. */
async function asOldMind(): Promise<void> {
  for (const full of PHASE3_CONSTRAINTS) {
    const [table, name] = full.split(".");
    const found = await t.db.query<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = $1::regclass AND conname = $2`, [table, name]);
    assert.equal(found.rows.length, 1, `${full} is in the baseline`);
    await t.db.exec(`ALTER TABLE ${table} DROP CONSTRAINT ${name}; ALTER TABLE ${table} ADD CONSTRAINT ${name} ${found.rows[0].def} NOT VALID`);
  }
}

async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await t.db.query<T>(sql, params)).rows;
}

const DAY = 24 * 60 * 60 * 1000;

/** Nightly parity reports, newest last; true is clean, a number is that many new rows without written_by. */
async function nights(...marks: Array<true | number>): Promise<void> {
  const start = Date.now() - marks.length * DAY;
  for (const [i, mark] of marks.entries()) {
    const detail = {
      since: new Date(start + (i - 1) * DAY).toISOString(),
      until: new Date(start + i * DAY).toISOString(),
      missing_written_by: mark === true ? {} : { observations: { count: mark, sample_ids: ["1"] } },
      uncited_derived: {},
      affect: {},
      skipped: [],
    };
    await t.db.query(`INSERT INTO migration_reports (step, item, detail, at) VALUES ($1, 'nightly', $2, $3)`,
      [PARITY_STEP, JSON.stringify(detail), new Date(start + i * DAY).toISOString()]);
  }
}
const CLEAN_WEEK: true[] = Array(7).fill(true);

async function notValid(): Promise<string[]> {
  return (await rows<{ name: string }>(`
    SELECT cl.relname || '.' || c.conname AS name FROM pg_constraint c JOIN pg_class cl ON cl.oid = c.conrelid
    WHERE NOT c.convalidated ORDER BY 1`)).map((r) => r.name);
}

async function notNull(table: string, column: string): Promise<boolean> {
  return (await rows<{ attnotnull: boolean }>(
    `SELECT attnotnull FROM pg_attribute WHERE attrelid = $1::regclass AND attname = $2`, [table, column]))[0].attnotnull;
}

async function tightenLog(): Promise<Array<{ item: string; detail: Record<string, unknown> }>> {
  return rows(`SELECT item, detail FROM migration_reports WHERE step = $1 ORDER BY id`, [TIGHTEN_STEP]);
}

// --- the parity gate -------------------------------------------------------------------

test("refuses without 7 nightly reports, or with one unclean among the last 7", async () => {
  const before = await notValid();
  assert.ok(before.length > 0, "asOldMind leaves constraints NOT VALID");

  await nights(true, true, true);
  let r = await tighten(t.env, { apply: true });
  assert.match(r.refused!, /only 3 nightly parity report\(s\)/);
  assert.equal(r.applied, false);

  // An old unclean night does not count; one within the last 7 does.
  await t.db.exec(`DELETE FROM migration_reports`);
  await nights(4, ...CLEAN_WEEK);
  r = await tighten(t.env, { apply: true });
  assert.equal(r.refused, null);
  assert.equal(r.parity.clean, true);

  await t.db.exec(`DELETE FROM migration_reports`);
  await nights(true, true, true, 2, true, true, true);
  r = await tighten(t.env, { apply: true });
  assert.equal(r.refused, "1 of the last 7 nightly parity reports are not clean");
  assert.equal(r.parity.nights.length, 7);
  assert.deepEqual(await tightenLog(), []);
});

test("--i-know runs past an unclean week, and the override is logged", async () => {
  await nights(true, 3, true);
  const r = await tighten(t.env, { apply: true, iKnow: true });
  assert.equal(r.refused, null);
  assert.equal(r.applied, true);
  assert.equal(r.parity.overridden, true);
  const log = await tightenLog();
  assert.deepEqual(log.map((l) => l.item), ["parity override (--i-know)", "run"]);
  assert.equal((log[0].detail.nights as unknown[]).length, 3);
  assert.deepEqual(await notValid(), []);
});

// --- validate and not null -----------------------------------------------------------------

test("a dry run reports what apply would do and changes nothing", async () => {
  await nights(...CLEAN_WEEK);
  const before = await notValid();
  const r = await tighten(t.env, { apply: false });
  assert.equal(r.applied, false);
  assert.deepEqual(r.validated, before);
  assert.ok(r.notNull.includes("observations.known_as") && r.notNull.includes("dreams.written_by"));
  assert.deepEqual(await notValid(), before);
  assert.equal(await notNull("observations", "known_as"), false);
  assert.deepEqual(await tightenLog(), []);
});

test("a dry run finds the rows a CHECK or a foreign key would reject with a SELECT, as apply then does; other NOT VALID constraints are left alone", async () => {
  await nights(...CLEAN_WEEK);
  const tova = (await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person') RETURNING id`))[0].id;
  await t.db.exec(`ALTER TABLE observations DROP CONSTRAINT observations_known_as_check`);
  await t.db.exec(`ALTER TABLE observations DROP CONSTRAINT observations_told_by_entity_fk`);
  await t.db.query(`INSERT INTO observations (entity_id, content, known_as, written_by) VALUES ($1, 'odd', 'remembered', 'legacy')`, [tova]);
  await t.db.query(`INSERT INTO observations (entity_id, content, known_as, written_by, told_by_entity_id) VALUES ($1, 'gone', 'unknown', 'legacy', 99999)`, [tova]);
  await t.db.query(`INSERT INTO observations (entity_id, content, known_as, written_by, told_by_entity_id) VALUES ($1, 'fine', 'unknown', 'legacy', $1)`, [tova]);
  await t.db.exec(`ALTER TABLE observations ADD CONSTRAINT observations_known_as_check
    CHECK (known_as IN ('lived', 'told', 'inferred', 'derived', 'unknown')) NOT VALID`);
  await t.db.exec(`ALTER TABLE observations ADD CONSTRAINT observations_told_by_entity_fk
    FOREIGN KEY (told_by_entity_id) REFERENCES entities(id) ON DELETE SET NULL NOT VALID`);
  // Someone else's NOT VALID constraint, left that way on purpose.
  await t.db.exec(`ALTER TABLE entities ADD CONSTRAINT entities_by_hand_check CHECK (length(name) > 100) NOT VALID`);

  const dry = await tighten(t.env, { apply: false });
  assert.deepEqual(dry.validateFailed, [
    { constraint: "observations.observations_known_as_check", error: "1 existing row(s) would be violated" },
    { constraint: "observations.observations_told_by_entity_fk", error: "1 existing row(s) would be violated" },
  ]);
  assert.ok(!dry.validated.includes("entities.entities_by_hand_check"));

  const applied = await tighten(t.env, { apply: true });
  assert.deepEqual(applied.validateFailed.map((f) => f.constraint), dry.validateFailed.map((f) => f.constraint));
  assert.deepEqual(applied.validated, dry.validated);
  assert.deepEqual(applied.notNull, dry.notNull);
  assert.deepEqual(await notValid(), [
    "entities.entities_by_hand_check",
    "observations.observations_known_as_check",
    "observations.observations_told_by_entity_fk",
  ]);
});

test("apply validates what it can, sets NOT NULL where nothing is NULL, and never touches happened_at", async () => {
  await nights(...CLEAN_WEEK);
  const tova = (await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person') RETURNING id`))[0].id;
  // A row an old writer left breaking the known_as CHECK: that one stays NOT VALID.
  await t.db.exec(`ALTER TABLE observations DROP CONSTRAINT observations_known_as_check`);
  await t.db.query(`INSERT INTO observations (entity_id, content, known_as, written_by) VALUES ($1, 'odd', 'remembered', 'legacy')`, [tova]);
  await t.db.exec(`ALTER TABLE observations ADD CONSTRAINT observations_known_as_check
    CHECK (known_as IN ('lived', 'told', 'inferred', 'derived', 'unknown')) NOT VALID`);
  // A thread nobody marked: threads.written_by and threads.known_as wait.
  await t.db.query(`INSERT INTO threads (id, thread_type, content) VALUES ('thread-raw', 'intention', 'raw')`);

  const r = await tighten(t.env, { apply: true });
  assert.equal(r.applied, true);
  assert.deepEqual(r.validateFailed.map((f) => f.constraint), ["observations.observations_known_as_check"]);
  assert.match(r.validateFailed[0].error, /violated/);
  assert.deepEqual(await notValid(), ["observations.observations_known_as_check"]);

  assert.deepEqual(r.notNullBlocked, [
    { column: "threads.known_as", nulls: 1 },
    { column: "threads.written_by", nulls: 1 },
  ]);
  assert.equal(r.notNull.length, 11 * 2 - 2);
  assert.equal(await notNull("observations", "written_by"), true);
  assert.equal(await notNull("threads", "written_by"), false);
  for (const table of ["observations", "journals", "dreams", "images"]) {
    assert.equal(await notNull(table, "happened_at"), false, `${table}.happened_at stays nullable`);
  }
  // A writer that misses the layer is now refused where it was only counted.
  await assert.rejects(t.db.query(`INSERT INTO journals (content) VALUES ('raw')`), /null value in column "known_as"/);

  // Again: what was done is already done; the blocked stay blocked.
  await t.db.query(`UPDATE threads SET known_as = 'unknown', written_by = 'legacy'`);
  const again = await tighten(t.env, { apply: true });
  assert.deepEqual(again.validated, []);
  assert.deepEqual(again.notNull, ["threads.known_as", "threads.written_by"]);
  assert.equal(again.alreadyNotNull.length, 11 * 2 - 2);
  assert.deepEqual((await tightenLog()).map((l) => l.item), ["run", "run"]);
});

// --- derived_must_cite, one pass at a time ------------------------------------------------------

test("a pass is switched on alone, in order, and only one that writes inside withTx", async () => {
  await nights(...CLEAN_WEEK);
  let r = await tighten(t.env, { apply: true, pass: "embedding" });
  assert.match(r.refused!, /pass 'embedding' does not write inside withTx/);
  r = await tighten(t.env, { apply: true, pass: "reflection" });
  assert.equal(r.refused, "derived_must_cite goes on one pass at a time, in order: switch on 'consolidation' before 'reflection'");
  // Nothing was done by a refused run.
  assert.ok((await notValid()).length > 0);

  r = await tighten(t.env, { apply: true, pass: "consolidation" });
  assert.deepEqual(r.pass, { pass: "consolidation", table: "observations", outcome: "enabled" });
  const [flags] = await rows<{ value: Record<string, boolean> }>(`SELECT value FROM mind_settings WHERE key = 'derived_must_cite'`);
  assert.deepEqual(flags.value, { consolidation: true, reflection: false, dream: false });
  const enabled = await rows<{ tbl: string; on: boolean }>(`
    SELECT tgrelid::regclass::text AS tbl, tgenabled <> 'D' AS on FROM pg_trigger WHERE tgname = 'derived_must_cite' ORDER BY 1`);
  assert.deepEqual(enabled, [{ tbl: "dreams", on: false }, { tbl: "journals", on: false }, { tbl: "observations", on: true }]);

  // It bites: a consolidation gist with no citations is refused at COMMIT.
  const tova = (await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person') RETURNING id`))[0].id;
  await assert.rejects(t.db.exec(`
    BEGIN;
    INSERT INTO observations (entity_id, content, source) VALUES (${tova}, 'an uncited gist', 'consolidated');
    COMMIT;`), /derived_must_cite/);
  await t.db.exec(`ROLLBACK`).catch(() => undefined);
  // The layer's way still lands.
  const [{ id: source }] = await rows<{ id: number }>(
    `INSERT INTO observations (entity_id, content, known_as, written_by) VALUES ($1, 'a note', 'unknown', 'self') RETURNING id`, [tova]);
  await writeDerived(t.env, daemonContext("consolidation"), "observations",
    { entity_id: tova, content: "a cited gist", source: "consolidated" },
    [{ sourceTable: "observations", sourceId: source, role: "summarizes" }]);

  r = await tighten(t.env, { apply: true, pass: "consolidation" });
  assert.equal(r.pass!.outcome, "already");
  r = await tighten(t.env, { apply: false, pass: "reflection" });
  assert.deepEqual(r.pass, { pass: "reflection", table: "journals", outcome: "enabled" });
  assert.equal((await rows(`SELECT 1 FROM pg_trigger WHERE tgname = 'derived_must_cite' AND tgenabled <> 'D' AND tgrelid = 'journals'::regclass`)).length, 0,
    "a dry run switched nothing on");
});

test("consolidation goes on while external_consolidation is off: the pass writes nothing, so nothing trips the guard, and reflection may follow", async () => {
  // Rusty, 4 Oct: consolidation kept home until the tend proposal flow exists.
  await nights(...CLEAN_WEEK);
  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('external_consolidation', 'false')
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);

  let r = await tighten(t.env, { apply: true, pass: "consolidation" });
  assert.equal(r.refused, null);
  assert.deepEqual(r.pass, { pass: "consolidation", table: "observations", outcome: "enabled" });

  // The pass refuses before it reads or writes anything, so the guard sees no row.
  const tova = (await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person') RETURNING id`))[0].id;
  for (let i = 0; i < 12; i++) {
    await t.db.query(`INSERT INTO observations (entity_id, content, known_as, written_by) VALUES ($1, $2, 'lived', 'self')`, [tova, `moment ${i}`]);
  }
  const generate = async (): Promise<{ text: string; model: string }> => { throw new Error("the model was called"); };
  assert.equal(await consolidateRelatedObservations(t.env, 3, generate), 0);
  assert.deepEqual(await rows(`SELECT id FROM observations WHERE source = 'consolidated' OR archived_at IS NOT NULL`), []);

  // The order rule is met: reflection can go on next.
  r = await tighten(t.env, { apply: true, pass: "reflection" });
  assert.equal(r.refused, null);
  assert.equal(r.pass!.outcome, "enabled");

  // And the guard is in place for the day consolidation comes back: an
  // uncited gist is refused, the layer's cited one lands.
  await assert.rejects(t.db.exec(`
    BEGIN;
    INSERT INTO observations (entity_id, content, source) VALUES (${tova}, 'an uncited gist', 'consolidated');
    COMMIT;`), /derived_must_cite/);
  await t.db.exec(`ROLLBACK`).catch(() => undefined);
});
