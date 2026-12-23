/**
 * The regions' own tools, audit of 27 Nov 2026 (findings 1 and 3 to 7; finding 2 is in search-lessons.test.ts
 * and lessons below). Each test says the wrong it holds shut.
 */

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { runDriveTick } from "../src/daemon/drives";
import { readDriveContext } from "../src/tools/drive/context";
import { handleDrivePulse } from "../src/tools/drive/pulse";
import { computeMoodFromAffect } from "../src/daemon/mood";
import { lessonRankFactor, listLessons, type LessonRow } from "../src/memory/lessons";
import { compassAssertVerb } from "../src/tools/compass/assert";
import { handleCompassHold } from "../src/tools/compass/hold";
import { handleCompassRefuse } from "../src/tools/compass/refuse";
import { handleCompassRead } from "../src/tools/compass/read";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
before(async () => {
  t = await startTestDb();
});
after(async () => {
  await t.stop();
});
beforeEach(async () => {
  await t.db.exec(`
    DELETE FROM drive_states; DELETE FROM drives; DELETE FROM affect; DELETE FROM lessons;
    DELETE FROM compass_provenance; DELETE FROM compass; DELETE FROM threads;
    DELETE FROM mind_settings WHERE key IN ('drive_house_fade', 'mood_own_feelings', 'lesson_strength_rank');
  `);
});

async function setFlag(key: string, on: boolean) {
  await t.db.query(
    `INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [key, JSON.stringify(on)],
  );
}
async function careDrive(sensitivity: Record<string, number>) {
  await t.db.query(
    `INSERT INTO drives (drive, display_name, baseline, env_sensitivity, body_feel) VALUES ('care', 'Care', 0.2, $1::jsonb, '[{"min":0,"label":"x"}]'::jsonb)`,
    [JSON.stringify(sensitivity)],
  );
}

// --- 3. drive_pulse --------------------------------------------------------

test("a pulse lays its keys over the last tick's environment; it no longer wipes the rest until the next tick", async () => {
  await careDrive({ inner_valence: 0.3, person_presence: 0.2 });
  await runDriveTick(t.env, { valence: 0.9, arousal: 0.5 } as never, new Date());
  const before = await readDriveContext(t.env, new Date());
  assert.equal(Math.round(before.states[0].effBase * 100) / 100, 0.47, "0.2 + 0.3 x 0.9");

  const reply = await handleDrivePulse(t.env, { person_presence: 0.5 });
  const now = await readDriveContext(t.env, new Date());
  assert.equal(now.payload.inner_valence, 0.9, "inner valence is still felt after the pulse");
  assert.equal(now.payload.person_presence, 0.5);
  // 0.2 + 0.3 x 0.9 + 0.2 x 0.5 = 0.57, capped at ENV_CONTRIBUTION_CAP (0.3): 0.5
  assert.equal(Math.round(now.states[0].effBase * 100) / 100, 0.5);
  assert.match(reply, /CARE → resting toward 0\.50/, "the pulse says the resting point the verbs will use");
});

test("a fresh pulse wins over the value the last tick carried for its key", async () => {
  await careDrive({ person_presence: 0.3 });
  await t.db.query(`INSERT INTO drive_states (state_type, content, source, created_at)
    VALUES ('environment', '{"person_presence": 0.8}'::jsonb, 'pulse', NOW() - interval '5 minutes')`);
  await runDriveTick(t.env, null, new Date());
  await handleDrivePulse(t.env, { person_presence: -0.5 });
  assert.equal((await readDriveContext(t.env, new Date())).payload.person_presence, -0.5);
});

// --- 4. drive_house_fade ---------------------------------------------------

async function restingAtHouseAge(minutes: number): Promise<number> {
  await t.db.query(`DELETE FROM drive_states`);
  await t.db.query(`INSERT INTO drive_states (state_type, content, source, created_at)
    VALUES ('environment:house', '{"care":{"missedFirstMeal":true,"missedSecondMeal":true}}'::jsonb, 'house', NOW() - ($1 || ' minutes')::interval)`,
    [String(minutes)]);
  return (await runDriveTick(t.env, null, new Date())).drives[0].resting_toward;
}

test("drive_house_fade stored false: the house push holds full weight until two hours, then stops at once (as before)", async () => {
  await careDrive({ care_deficit: 0.3 });
  await setFlag("drive_house_fade", false);
  assert.equal(await restingAtHouseAge(10), 0.41);
  assert.equal(await restingAtHouseAge(119), 0.41);
  assert.equal(await restingAtHouseAge(121), 0.2);
});

test("drive_house_fade, on with no row (a bug fix ships on): full weight under half an hour, fading to nothing at two hours", async () => {
  await careDrive({ care_deficit: 0.3 });
  assert.equal(await restingAtHouseAge(10), 0.41);
  const middle = await restingAtHouseAge(75);
  assert.ok(middle > 0.29 && middle < 0.32, `about half way at 75 minutes: ${middle}`);
  assert.ok((await restingAtHouseAge(118)) <= 0.21, "almost nothing just before two hours");
  assert.equal(await restingAtHouseAge(121), 0.2);
});

// --- 1. mood_own_feelings --------------------------------------------------

test("mood_own_feelings, on with no row: a told feeling no longer becomes the mind's mood; stored false, it votes as before", async () => {
  for (let i = 0; i < 5; i++) await t.db.query(`INSERT INTO affect (words, organ, known_as, written_by) VALUES ('grief', 'memory', 'told', 'mind')`);
  for (let i = 0; i < 2; i++) await t.db.query(`INSERT INTO affect (words, organ, known_as, written_by) VALUES ('calm', 'memory', 'lived', 'mind')`);
  const cutoff = new Date(Date.now() - 48 * 3600e3).toISOString();
  const own = await computeMoodFromAffect(t.env, cutoff, new Date());
  assert.equal(own.dominantEmotion, "calm");
  assert.equal(own.totalEmotionSignals, 4);
  await setFlag("mood_own_feelings", false);
  assert.equal((await computeMoodFromAffect(t.env, cutoff, new Date())).dominantEmotion, "grief");
});

// --- 2. lesson_strength_rank -----------------------------------------------

const row = (o: Partial<LessonRow>): LessonRow => ({
  strength: 0, uses: 0, wrong_count: 0, shown_count: 0, last_used_at: null, created_at: new Date().toISOString(), ...o,
} as unknown as LessonRow);

test("lessonRankFactor: untried 0.8, helped twice 1, wrong three times and never helped 0.5, faded back toward untried", () => {
  const now = new Date();
  assert.equal(lessonRankFactor(row({}), now), 0.8);
  assert.equal(lessonRankFactor(row({ uses: 2, strength: Math.log(3) }), now), 1);
  assert.equal(lessonRankFactor(row({ wrong_count: 3 }), now), 0.5);
  assert.equal(lessonRankFactor(row({ wrong_count: 3, uses: 3, strength: 0.34 }), now).toFixed(3), "0.868");
  const yearOld = new Date(now.getTime() - 365 * 86400e3).toISOString();
  assert.equal(lessonRankFactor(row({ uses: 2, strength: Math.log(3), last_used_at: yearOld }), now), 0.8);
});

test("lesson_strength_rank: lesson_keep's list is by the faded strength; off, by the stored one", async () => {
  await t.db.query(`INSERT INTO lessons (text, cue_text, source, known_as, written_by, strength, last_used_at, created_at)
    VALUES ('old and strong', 'c', 'self', 'inferred', 'self', 2, NOW() - interval '400 days', NOW() - interval '400 days'),
           ('lately useful', 'c', 'self', 'inferred', 'self', 1, NOW() - interval '1 day', NOW() - interval '10 days')`);
  assert.equal((await listLessons(t.env))[0].text, "old and strong");
  await setFlag("lesson_strength_rank", true);
  assert.equal((await listLessons(t.env))[0].text, "lately useful");
});

// --- 5 and 6. compass ------------------------------------------------------

async function compassRow(): Promise<number> {
  return (await t.db.query<{ id: number }>(`INSERT INTO compass (kind, content) VALUES ('value', 'tell the truth') RETURNING id`)).rows[0].id;
}

test("compass_assert can name a thread by its own id, once per thread; a source that is not there writes no edge", async () => {
  const id = await compassRow();
  await t.db.query(`INSERT INTO threads (id, thread_type, content, status) VALUES ('thread-20261127093000-abcd', 'intention', 'the hard talk', 'active')`);
  const said = await compassAssertVerb(t.env, { compass_id: id, source_type: "thread", thread_id: "thread-20261127093000-abcd", reason: "it came up" });
  assert.match(said, /Linked to its source: thread #thread-20261127093000-abcd — it came up/);
  await compassAssertVerb(t.env, { compass_id: id, source_type: "thread", thread_id: "thread-20261127093000-abcd" });
  const edges = (await t.db.query(`SELECT source_type, source_id, thread_id, act FROM compass_provenance`)).rows;
  assert.deepEqual(edges, [{ source_type: "thread", source_id: null, thread_id: "thread-20261127093000-abcd", act: null }]);

  const missing = await compassAssertVerb(t.env, { compass_id: id, source_type: "observation", source_id: 999999 });
  assert.match(missing, /no observation 999999/);
  const noThread = await compassAssertVerb(t.env, { compass_id: id, source_type: "thread", thread_id: "thread-nope" });
  assert.match(noThread, /no thread thread-nope/);
  assert.equal((await t.db.query(`SELECT 1 FROM compass_provenance`)).rows.length, 1);
  assert.equal((await t.db.query<{ asserted_count: number }>(`SELECT asserted_count FROM compass WHERE id = $1`, [id])).rows[0].asserted_count, 4,
    "the assertion stands whatever became of its edge");
});

test("a refusal and a hold say what they are (act), and compass_read shows them by it, not as a thread", async () => {
  const id = await compassRow();
  await handleCompassRefuse(t.env, { compass_id: id, reason: "the easy lie" });
  await handleCompassHold(t.env, { compass_id: id, note: "the talk tonight" });
  const acts = (await t.db.query(`SELECT act FROM compass_provenance ORDER BY id`)).rows.map((r) => (r as { act: string | null }).act);
  assert.deepEqual(acts, ["refused", "held"]);
  const read = await handleCompassRead(t.env, { show_provenance: true });
  assert.match(read, /← refused \(strength 1\.00/);
  assert.match(read, /← held \(strength 0\.50/);
  assert.doesNotMatch(read, /← thread#/);
});

test("a hold is the value in use: it touches last_asserted_at without counting as an assertion", async () => {
  const id = await compassRow();
  await t.db.query(`UPDATE compass SET last_asserted_at = NOW() - interval '200 days', asserted_count = 2 WHERE id = $1`, [id]);
  await handleCompassHold(t.env, { compass_id: id });
  const r = (await t.db.query<{ fresh: boolean; asserted_count: number }>(
    `SELECT last_asserted_at > NOW() - interval '1 minute' AS fresh, asserted_count FROM compass WHERE id = $1`, [id])).rows[0];
  assert.deepEqual(r, { fresh: true, asserted_count: 2 });
});

test("migration 0024 marks the refusals and holds written before it from their reason", async () => {
  const id = await compassRow();
  await t.db.query(`INSERT INTO compass_provenance (compass_id, source_type, source_id, reason, strength) VALUES
    ($1, 'thread', 1764000000, 'refusal: the easy lie', 1), ($1, 'thread', 1764000001, 'held', 0.5),
    ($1, 'thread', 1764000002, 'held: the talk', 0.5), ($1, 'thread', 7, 'an old real one', 1)`, [id]);
  const { readFileSync } = await import("node:fs");
  await t.db.exec(readFileSync("migrations/postgres/0024_compass_thread_edges.sql", "utf8"));
  const acts = (await t.db.query(`SELECT act FROM compass_provenance ORDER BY source_id`)).rows.map((r) => (r as { act: string | null }).act);
  assert.deepEqual(acts, [null, "refused", "held", "held"]);
});

test("down/0024 refuses while an edge names a thread, and runs once it is removed on purpose", async () => {
  const id = await compassRow();
  await t.db.query(`INSERT INTO threads (id, thread_type, content, status) VALUES ('thread-20261127093000-abcd', 'intention', 'the talk', 'active')`);
  await compassAssertVerb(t.env, { compass_id: id, source_type: "thread", thread_id: "thread-20261127093000-abcd" });
  const { readFileSync } = await import("node:fs");
  const down = readFileSync("migrations/postgres/down/0024.down.sql", "utf8");
  await assert.rejects(t.db.exec(down), /edges to threads/);
  assert.equal((await t.db.query(`SELECT 1 FROM compass_provenance WHERE thread_id IS NOT NULL`)).rows.length, 1, "nothing is lost");
  await t.db.query(`DELETE FROM compass_provenance WHERE thread_id IS NOT NULL`);
  await t.db.exec(down);
  await t.db.exec(down);
  await t.db.exec(readFileSync("migrations/postgres/0024_compass_thread_edges.sql", "utf8"));
});
