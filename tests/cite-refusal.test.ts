/**
 * Grain's ask: a refusal by the cite guard (derived_must_cite, 0027) said
 * where the mind can see it, not only in the system journal. runPass reads
 * the refusal off the error and keeps it on the pass's record (still
 * failed); the night log gives it a row of its own; mind_health's "Last
 * night" and "Failed passes" lines and orient's night line say it. With
 * no refusal every one of them is as it was, byte for byte.
 *
 * The refusals here are the real trigger's, switched on the way
 * scripts/maintenance/lib/tighten.ts switches it on: the trigger enabled on the
 * table, and the pass's flag in mind_settings.derived_must_cite.
 *
 * Dream processing lets a refusal reach runPass, and so does consolidation
 * since batch F3 (its own test is in tests/consolidation-proposal.test.ts).
 * Every Reflection refusal here is synthetic: an uncited derived journal
 * raised directly inside runPass under the Reflection name, as a future
 * reflection pass that lets refusals through would see it. Today's
 * generateSessionReflection catches its own write errors, so its refusal
 * never reaches runPass (src/daemon/cite-guard.ts).
 */

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { asRefusal, citeRefusal } from "../src/daemon/cite-guard";
import { carryFailedPasses, runPass, type PassRecord } from "../src/daemon/index";
import {
  citeGuardPass,
  nightDeltaLine,
  nightHealthLine,
  PASS,
  readLastNight,
  readNight,
  recordNightLog,
} from "../src/daemon/night-log";
import { failedPassesLine, handleMindHealth } from "../src/tools/mind/health";
import { handleMindOrient } from "../src/tools/ritual/orient";
import { writeDream, type DreamInput } from "../src/memory/dreams";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { startTestDb, type TestDb } from "./helpers/test-db";
import { dbOf } from "../src/db";

let t: TestDb;
let restoreEmbedder: () => void;
const HOUR = 3_600_000;
const stamp = (d: Date) => d.toISOString().slice(0, 16).replace("T", " ");

before(async () => {
  t = await startTestDb();
  restoreEmbedder = setEmbedderForTests(async () => new Array(768).fill(0.01));
});

after(async () => {
  restoreEmbedder();
  await t.stop();
});

const real = { log: console.log, error: console.error };
let errors: string[] = [];
beforeEach(async () => {
  errors = [];
  console.log = () => {};
  console.error = (...a: unknown[]) => void errors.push(a.map(String).join(" "));
  await t.db.exec(`
    TRUNCATE night_log, risen, landings, citations, observations, journals, dreams, entities, subconscious, tool_log
    RESTART IDENTITY CASCADE;
  `);
});

afterEach(async () => {
  console.log = real.log;
  console.error = real.error;
  await t.db.exec(`
    ALTER TABLE observations DISABLE TRIGGER derived_must_cite;
    ALTER TABLE journals DISABLE TRIGGER derived_must_cite;
    ALTER TABLE dreams DISABLE TRIGGER derived_must_cite;
    UPDATE mind_settings SET value = '{"consolidation": false, "reflection": false, "dream": false}'::jsonb
      WHERE key = 'derived_must_cite';
  `);
});

/** The guard on for one pass, as tighten switches it on. */
async function guardOn(table: "journals" | "dreams", pass: "reflection" | "dream") {
  await t.db.exec(`ALTER TABLE ${table} ENABLE TRIGGER derived_must_cite`);
  await t.db.query(`UPDATE mind_settings SET value = jsonb_set(value, $1, 'true') WHERE key = 'derived_must_cite'`, [`{${pass}}`]);
}

const dream: DreamInput = {
  dream_date: "2026-10-04", content: "a stair", emotional_seed: "calm",
  recurring_dream_id: null, recurrence_count: 0, composed_by: "template",
};

/**
 * One tick's refused passes, through the real guard: the dream pass's own
 * write with no fragment it can cite (a fragment id of no known shape: the
 * night's one way to a derived dream that cites nothing), and a synthetic
 * Reflection refusal: a journal written derived and uncited, raised
 * directly inside runPass, as a future reflection pass that lets refusals
 * through would see it. Today's reflection pass catches its own write
 * errors, so its refusal never reaches runPass.
 */
async function refusedPasses(): Promise<PassRecord[]> {
  await guardOn("dreams", "dream");
  await guardOn("journals", "reflection");
  const record: PassRecord[] = [];
  await runPass(t.env, PASS.dream,
    () => writeDream(t.env, dream, [{ type: "memory", id: "no-known-shape", score: 0.9, content: "a stair" }]),
    record, (d) => ({ n: 1, ref: d.id }));
  await runPass(t.env, PASS.reflection, () => dbOf(t.env).exec(`
    INSERT INTO journals (content, journal_type, known_as, written_by) VALUES ('a reading', 'reflection', 'derived', 'daemon:reflection')
  `), record);
  return record;
}

// ---------------------------------------------------------------------------
// Reading the refusal
// ---------------------------------------------------------------------------

test("citeRefusal reads the table and written_by off the trigger's words, never the row id; anything else is null", () => {
  assert.deepEqual(
    citeRefusal(new Error("derived_must_cite: journals.42 (written_by daemon:reflection) is derived and cites nothing")),
    { guard: "cite", table: "journals", written_by: "daemon:reflection" },
  );
  assert.deepEqual(
    citeRefusal(new Error("derived_must_cite: dreams.7 (written_by daemon:dream:gemini-2.5-flash) is derived and cites nothing")),
    { guard: "cite", table: "dreams", written_by: "daemon:dream:gemini-2.5-flash" },
  );
  assert.equal(citeRefusal(new Error("llama timed out")), null);
  assert.equal(citeRefusal(new Error("derived_must_cite: worded some other way")), null);
  assert.equal(citeRefusal(Object.assign(new Error("relation does not exist"), { code: "42P01" })), null);
  assert.equal(citeRefusal(undefined), null);
  assert.equal(citeRefusal(null), null);

  // A snapshot's entry: only a cite refusal with a plain table name counts.
  assert.deepEqual(asRefusal({ guard: "cite", table: "journals", written_by: "daemon:reflection" }), { guard: "cite", table: "journals" });
  assert.equal(asRefusal(undefined), null);
  assert.equal(asRefusal({ guard: "other", table: "journals" }), null);
  assert.equal(asRefusal({ guard: "cite", table: "she said \"hello\"" }), null);
});

test("a refusal's night_log name keeps the table whole and fits night_log_pass_check", async () => {
  assert.equal(citeGuardPass(PASS.reflection, "journals"), "Cite guard: Reflection (journals)");
  assert.equal(citeGuardPass("Somatic markers", "observations"), "Cite guard: Somatic markers (observations)");
  const long = citeGuardPass("x".repeat(80), "observations");
  assert.equal(long.length, 64);
  assert.ok(long.endsWith("x (observations)"));
  await t.db.query(`INSERT INTO night_log (tick_at, night, pass, ok) VALUES (NOW(), true, $1, true)`, [long]);
});

// ---------------------------------------------------------------------------
// The real guard, from the pass to what the mind reads
// ---------------------------------------------------------------------------

test("the real guard: runPass keeps the refusal on the pass's record, still failed; the refused row is gone and the journal keeps the whole message (Reflection's refusal synthetic)", async () => {
  const record = await refusedPasses();
  assert.deepEqual(record.map(({ ms: _ms, ...r }) => r), [
    { pass: "Dream processing", ok: false, refused: { guard: "cite", table: "dreams", written_by: "daemon:dream:template" } },
    { pass: "Reflection", ok: false, refused: { guard: "cite", table: "journals", written_by: "daemon:reflection" } },
  ]);
  // Both transactions rolled back.
  assert.equal((await t.db.query(`SELECT 1 FROM dreams`)).rows.length, 0);
  assert.equal((await t.db.query(`SELECT 1 FROM journals`)).rows.length, 0);
  assert.equal(errors.length, 2);
  assert.match(errors[0], /^\[daemon SILAS\] Dream processing failed: derived_must_cite: dreams\.\d+ \(written_by daemon:dream:template\) is derived and cites nothing$/);
  assert.match(errors[1], /^\[daemon SILAS\] Reflection failed: derived_must_cite: journals\.\d+ \(written_by daemon:reflection\) is derived and cites nothing$/);
});

test("each refusal gets its own night_log row beside its pass's; mind_health and orient's night line say it in words", async () => {
  const now = new Date();
  const at = new Date(now.getTime() - HOUR);
  const record = await refusedPasses();
  const written = await recordNightLog(t.env, [{ pass: PASS.consolidation, ok: true, ms: 4, n: 2 }, ...record], at, true);
  assert.equal(written, 5);
  const rows = (await t.db.query(`SELECT pass, ok, ms, n, ref_id FROM night_log ORDER BY id`)).rows as Array<Record<string, unknown>>;
  assert.deepEqual(rows.map((r) => [r.pass, r.ok, r.n, r.ref_id]), [
    ["Consolidation", true, 2, null],
    ["Dream processing", false, null, null],
    ["Cite guard: Dream processing (dreams)", true, 1, null],
    ["Reflection", false, null, null],
    ["Cite guard: Reflection (journals)", true, 1, null],
  ]);
  // The pass's row keeps the time; the guard's row has none of its own.
  assert.deepEqual(rows.map((r) => r.ms === null), [false, false, true, false, true]);

  assert.equal(
    nightHealthLine(await readLastNight(t.env, now)),
    `Last night:     ${stamp(at)} to ${stamp(at)} UTC, 1 tick: consolidated 2 groups; failed: Dream processing, Reflection; ` +
    "cite guard refused Dream processing x1 (dreams), cite guard refused Reflection x1 (journals)",
  );
  assert.equal(
    nightDeltaLine(await readNight(t.env, new Date(now.getTime() - 2 * HOUR), now)),
    "The night: 2 groups of memories gathered into summaries, " +
    "the cite guard refused Dream processing once (a dreams row that cited nothing), " +
    "the cite guard refused Reflection once (a journals row that cited nothing).",
  );

  // The tick's failed_passes keep the refusals; mind_health's failed line says why.
  const failed = carryFailedPasses([], record, at);
  assert.deepEqual(failed.map((f) => [f.pass, f.refused?.table]), [["Reflection", "journals"], ["Dream processing", "dreams"]]);
  await t.db.query(`INSERT INTO subconscious (id, state_type, data, updated_at) VALUES (1, 'daemon', $1, NOW())`, [
    JSON.stringify({ processed_at: now.toISOString(), living_surface: { failed_passes: failed } }),
  ]);
  const lines = (await handleMindHealth(t.env)).split("\n");
  const dormancy = lines.findIndex((l) => l.startsWith("  Dormancy: "));
  assert.equal(lines[dormancy + 1], `  ${nightHealthLine(await readLastNight(t.env))}`);
  assert.equal(lines[dormancy + 2],
    "  Failed passes:  Reflection x1 (cite guard: a journals row cited nothing), " +
    `Dream processing x1 (cite guard: a dreams row cited nothing) (last 24h; latest ${stamp(at)} UTC)`);
});

test("the night line counts a pass refused more than once; the failed line says how many of a pass's failures were refusals", async () => {
  // Anchored to the last 03:00 UTC, so both ticks fall in one night (a night
  // is keyed on tick_at - 12h), as in tests/night-log.test.ts.
  const now = new Date();
  now.setUTCHours(3, 0, 0, 0);
  if (now.getTime() > Date.now()) now.setUTCDate(now.getUTCDate() - 1);
  for (const h of [1, 0]) {
    await recordNightLog(t.env, [
      { pass: PASS.dream, ok: false, ms: 9, refused: { guard: "cite", table: "dreams", written_by: "daemon:dream:template" } },
    ], new Date(now.getTime() - h * HOUR), true);
  }
  const s = await readNight(t.env, new Date(now.getTime() - 4 * HOUR), now);
  assert.equal(nightDeltaLine(s), "The night: the cite guard refused Dream processing 2 times (dreams rows that cited nothing).");
  assert.match(nightHealthLine(s)!, /: nothing counted; failed: Dream processing x2; cite guard refused Dream processing x2 \(dreams\)$/);

  const day = new Date("2026-10-02T12:00:00Z");
  assert.equal(
    failedPassesLine([
      { pass: "Dream processing", ms: 1, at: "2026-10-02T03:30:00Z", refused: { guard: "cite", table: "dreams", written_by: "daemon:dream:template" } },
      { pass: "Dream processing", ms: 1, at: "2026-10-02T02:30:00Z" },
      { pass: "Redolence", ms: 1, at: "2026-10-02T01:00:00Z" },
      { pass: "Dream processing", ms: 1, at: "2026-10-02T02:00:00Z", refused: { guard: "cite", table: "dreams" } },
      // Entries as they are kept: consolidation lets a refusal through since
      // batch F3; reflection does not yet, so its entry is synthetic.
      { pass: "Reflection", ms: 1, at: "2026-10-02T00:30:00Z", refused: { guard: "cite", table: "journals" } },
      { pass: "Consolidation", ms: 1, at: "2026-10-02T00:20:00Z", refused: { guard: "cite", table: "observations" } },
      { pass: "Consolidation", ms: 1, at: "2026-10-02T00:10:00Z", refused: { guard: "cite", table: "observations" } },
      // Not the shape a refusal is kept in: a plain failure.
      { pass: "Proposals", ms: 1, at: "2026-10-02T00:05:00Z", refused: { guard: "cite", table: "a row; DROP" } },
    ], day),
    "Failed passes:  Dream processing x3 (cite guard x2: dreams rows cited nothing), Redolence, " +
    "Reflection x1 (cite guard: a journals row cited nothing), Consolidation x2 (cite guard: observations rows cited nothing), " +
    "Proposals (last 24h; latest 2026-10-02 03:30 UTC)",
  );
});

// ---------------------------------------------------------------------------
// No refusal: as before, byte for byte
// ---------------------------------------------------------------------------

test("with no refusal, the record, the night log, mind_health and the night line are what they were, byte for byte", async () => {
  // The guard is on and the dream cites: it lands and nothing is refused.
  await guardOn("dreams", "dream");
  await guardOn("journals", "reflection");
  const e = (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Stair', 'concept') RETURNING id`)).rows[0].id;
  const o = (await t.db.query<{ id: number }>(`INSERT INTO observations (entity_id, content) VALUES ($1, 'a stair') RETURNING id`, [e])).rows[0].id;
  const record: PassRecord[] = [];
  const written = await runPass(t.env, PASS.dream,
    () => writeDream(t.env, dream, [{ type: "memory", id: `obs-${e}-${o}`, score: 0.9, content: "a stair" }]),
    record, (d) => ({ n: 1, ref: d.id }));
  const dreamId = written!.id;
  // Another check violation, with the guard's own SQLSTATE (23514): not the guard.
  await runPass(t.env, PASS.reflection, () => dbOf(t.env).exec(`
    INSERT INTO journals (content, journal_type, known_as) VALUES ('a reading', 'reflection', 'lived')
  `), record);
  await runPass(t.env, PASS.redolence, async () => { throw new Error("llama timed out"); }, record);

  assert.deepEqual(record.map(({ ms: _ms, ...r }) => r), [
    { pass: "Dream processing", ok: true, n: 1, ref: dreamId },
    { pass: "Reflection", ok: false },
    { pass: "Redolence", ok: false },
  ]);
  assert.ok(record.every((r) => !("refused" in r)));

  const now = new Date();
  const at = new Date(now.getTime() - HOUR);
  assert.equal(await recordNightLog(t.env, record, at, true), 3);
  const rows = (await t.db.query(`SELECT pass, ok, n, ref_id FROM night_log ORDER BY id`)).rows as Array<Record<string, unknown>>;
  assert.deepEqual(rows.map((r) => [r.pass, r.ok, r.n, r.ref_id === null ? null : Number(r.ref_id)]), [
    ["Dream processing", true, 1, dreamId],
    ["Reflection", false, null, null],
    ["Redolence", false, null, null],
  ]);
  const health = `Last night:     ${stamp(at)} to ${stamp(at)} UTC, 1 tick: dream #${dreamId}; failed: Redolence, Reflection`;
  assert.equal(nightHealthLine(await readLastNight(t.env, now)), health);
  assert.equal(nightDeltaLine(await readNight(t.env, new Date(now.getTime() - 2 * HOUR), now)), `The night: dreamt #${dreamId}.`);

  // living_surface.failed_passes as it was kept before: pass, ms, at, nothing more.
  const failed = carryFailedPasses([], record, at);
  const [redolence, reflection] = [record[2].ms, record[1].ms];
  assert.equal(JSON.stringify(failed),
    `[{"pass":"Redolence","ms":${redolence},"at":"${at.toISOString()}"},{"pass":"Reflection","ms":${reflection},"at":"${at.toISOString()}"}]`);
  const line = `Failed passes:  Redolence, Reflection (last 24h; latest ${stamp(at)} UTC)`;
  assert.equal(failedPassesLine(failed, now), line);

  await t.db.query(`INSERT INTO subconscious (id, state_type, data, updated_at) VALUES (1, 'daemon', $1, NOW())`, [
    JSON.stringify({ processed_at: now.toISOString(), living_surface: { failed_passes: failed } }),
  ]);
  const lines = (await handleMindHealth(t.env)).split("\n");
  const dormancy = lines.findIndex((l) => l.startsWith("  Dormancy: "));
  assert.deepEqual(lines.slice(dormancy + 1, dormancy + 3), [`  ${health}`, `  ${line}`]);
});

test("an entry kept before refusals were recorded reads as it always has", () => {
  const now = new Date("2026-10-02T12:00:00Z");
  assert.equal(
    failedPassesLine([
      { pass: "Dream processing", ms: 1, at: "2026-10-02T03:30:00Z" },
      { pass: "Redolence", ms: 1, at: "2026-10-02T01:00:00Z" },
      { pass: "Dream processing", ms: 1, at: "2026-10-02T02:00:00Z" },
    ], now),
    "Failed passes:  Dream processing x2, Redolence (last 24h; latest 2026-10-02 03:30 UTC)",
  );
});

test("failedPassesLine's own example, a Dream processing refusal (the one pass that surfaces one today), reads as its comment says", () => {
  const now = new Date("2026-10-02T12:00:00Z");
  assert.equal(
    failedPassesLine([
      { pass: "Dream processing", ms: 1, at: "2026-10-02T03:30:00Z", refused: { guard: "cite", table: "dreams", written_by: "daemon:dream:template" } },
      { pass: "Dream processing", ms: 1, at: "2026-10-02T02:00:00Z" },
    ], now),
    "Failed passes:  Dream processing x2 (cite guard x1: a dreams row cited nothing) (last 24h; latest 2026-10-02 03:30 UTC)",
  );
});

// ---------------------------------------------------------------------------
// Orient
// ---------------------------------------------------------------------------

test("orient says the cite guard's refusals in the night line", async () => {
  const now = Date.now();
  await t.db.query(`INSERT INTO landings (landed_at) VALUES ($1)`, [new Date(now - 8 * HOUR)]);
  const record = await refusedPasses();
  const at = new Date(now - 6 * HOUR);
  await recordNightLog(t.env, record, at, true);
  await t.db.query(`INSERT INTO subconscious (id, state_type, data, updated_at) VALUES (1, 'daemon', $1, NOW())`, [
    JSON.stringify({ processed_at: new Date(now).toISOString(), living_surface: { failed_passes: carryFailedPasses([], record, at) } }),
  ]);
  const shown = await handleMindOrient(t.env);
  assert.ok(shown.includes(
    "The night: the cite guard refused Dream processing once (a dreams row that cited nothing), " +
    "the cite guard refused Reflection once (a journals row that cited nothing)."), shown);
});
