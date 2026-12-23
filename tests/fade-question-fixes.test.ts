// The fade question, second round (fix round from the independent review): asks capped per night, only the current
// asking counts, tend offers only what the pass would still move, no ask outlives its memory's move, the grace date is
// on the active clock, the answer and the move agree, and the down migration.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { askedTonight, consolidationMoveStatement, runDeepArchivePass } from "../src/daemon/archive";
import { readDeepMoves } from "../src/daemon/night-log";
import { handleMindArchive } from "../src/tools/mind/archive";
import { handleLessonKeep } from "../src/tools/lesson/keep";
import { handleMindProposals } from "../src/tools/ritual/tend";
import { graceEndsAt } from "../src/memory/fade-asks";
import { FADE_GRACE_DAYS } from "../src/shared/constants";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { resetToolSurfaceForTests } from "../src/mcp/surface";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
let restoreEmbedder: () => void;
const real = { log: console.log, error: console.error };
const DAY = 86_400_000;

before(async () => {
  t = await startTestDb();
  restoreEmbedder = setEmbedderForTests(async () => Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));
});
after(async () => {
  restoreEmbedder();
  resetToolSurfaceForTests();
  await t.stop();
});
beforeEach(async () => {
  console.log = () => {};
  await t.db.exec(`
    TRUNCATE observations, entities, images, night_log, risen, landings, journals, subconscious, orphan_observations,
             tool_log, lessons, lesson_outcomes, daemon_proposals
    RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key IN ('forgetting', 'fade_question', 'lessons');
  `);
  resetToolSurfaceForTests();
});
afterEach(() => {
  console.log = real.log;
  console.error = real.error;
});

async function setting(key: string, value: unknown): Promise<void> {
  await t.db.query(
    `INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [key, JSON.stringify(value)]);
  resetToolSurfaceForTests();
}
const asked = async () => { await setting("fade_question", true); await setting("lessons", true); };
const entity = async (name = "Tova") =>
  (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, 'person') RETURNING id`, [name])).rows[0].id;
const obs = async (e: number, content: string, weight = "light", ageDays = 40) =>
  (await t.db.query<{ id: number }>(
    `INSERT INTO observations (entity_id, content, weight, added_at) VALUES ($1, $2, $3, NOW() - $4::interval) RETURNING id`,
    [e, content, weight, `${ageDays} days`])).rows[0].id;
const words = (i: number) => `Memory ${i}: the rowan by the gate, planted the week the rain would not stop.`;
interface Ask { id: number; observation_id: number; outcome: string | null; answered_by: string | null; spent: boolean }
const asks = async () => (await t.db.query<Ask>(
  `SELECT id::int, observation_id, outcome, answered_by, spent_at IS NOT NULL AS spent FROM fade_asks ORDER BY id`)).rows;
const archived = async (id: number) =>
  (await t.db.query<{ a: boolean }>(`SELECT archived_at IS NOT NULL AS a FROM observations WHERE id = $1`, [id])).rows[0].a;
const backdate = (days: number) => t.db.query(`UPDATE fade_asks SET asked_at = NOW() - $1::interval WHERE outcome IS NULL`, [`${days} days`]);
const OWN = (perNight: number) => ({ light: { age: 30, untouched: 30 }, medium: { age: 90, untouched: 60 }, per_night: perNight });

// 1. Asks are capped per night, as moves are; and the memory that moves is the one asked first --------------------

test("several ticks in one night with per_night 2 ask two questions in all, not two a tick", async () => {
  await asked();
  await setting("forgetting", OWN(2));
  const e = await entity();
  for (let i = 0; i < 6; i++) await obs(e, words(i));
  const now = new Date();
  for (let tick = 0; tick < 4; tick++) await runDeepArchivePass(t.env, undefined, { now });
  assert.equal((await asks()).length, 2, "four ticks, two questions");
  assert.equal(await askedTonight(t.env, now), 2);
  // They are all out of grace now: two move at most, and the night's backlog stays two deep.
  await backdate(FADE_GRACE_DAYS + 1);
  for (let tick = 0; tick < 4; tick++) await runDeepArchivePass(t.env, undefined, { now });
  assert.equal((await t.db.query(`SELECT 1 FROM deep_moves`)).rows.length, 2, "moves hold the cap too");
  assert.ok((await asks()).filter((a) => a.outcome === null).length <= 2, "the open backlog is bounded by the night's cap");
});

test("when the cap lets one move, the one that moves is the one asked first", async () => {
  await asked();
  const e = await entity();
  const [a, b, c] = [await obs(e, words(1)), await obs(e, words(2)), await obs(e, words(3))];
  await runDeepArchivePass(t.env);
  assert.equal((await asks()).length, 3);
  await t.db.query(`UPDATE fade_asks SET asked_at = NOW() - interval '8 days' WHERE observation_id = $1`, [c]);
  await t.db.query(`UPDATE fade_asks SET asked_at = NOW() - interval '9 days' WHERE observation_id = $1`, [a]);
  await t.db.query(`UPDATE fade_asks SET asked_at = NOW() - interval '10 days' WHERE observation_id = $1`, [b]);
  await setting("forgetting", OWN(1));
  assert.equal(await runDeepArchivePass(t.env), 1);
  assert.deepEqual([await archived(a), await archived(b), await archived(c)], [false, true, false], "the oldest ask moved");
});

// 2. Only the current asking counts -----------------------------------------------------------------------------

test("ask, answer with a lesson, move, rescue, fade again: it is asked again, with its grace period", async () => {
  await asked();
  const e = await entity();
  const id = await obs(e, words(1));
  await runDeepArchivePass(t.env);
  await handleLessonKeep(t.env, { text: "A tree planted in the rain still takes.", evidence: [{ t: "observations", id }] });
  assert.equal(await runDeepArchivePass(t.env), 1, "taught, so it fades as planned");
  assert.deepEqual((await asks()).map((a) => [a.outcome, a.spent]), [["lesson", true]], "that asking is spent with the move");

  await handleMindArchive(t.env, { action: "rescue", observation_id: id });
  await t.db.query(`UPDATE observations SET rescued_at = NULL WHERE id = $1`, [id]); // the rescue hold has run out
  assert.equal(await runDeepArchivePass(t.env), 0, "fading again, it is asked, not moved at once");
  assert.equal(await archived(id), false);
  assert.deepEqual((await asks()).map((a) => [a.outcome, a.spent]), [["lesson", true], [null, false]]);
  await backdate(FADE_GRACE_DAYS - 1);
  assert.equal(await runDeepArchivePass(t.env), 0, "and it has its grace period");
  await backdate(FADE_GRACE_DAYS + 1);
  assert.equal(await runDeepArchivePass(t.env), 1);
  assert.equal((await asks())[1].outcome, "silence");
});

test("a lesson that is deleted leaves no instant-move answer: the memory is asked again", async () => {
  await asked();
  const e = await entity();
  const id = await obs(e, words(1));
  await runDeepArchivePass(t.env);
  await handleLessonKeep(t.env, { text: "Rain is not a reason to wait.", evidence: [{ t: "observations", id }] });
  await t.db.query(`DELETE FROM lessons`);
  assert.equal(await runDeepArchivePass(t.env), 0, "nothing taught any more, so nothing moves at once");
  assert.equal(await archived(id), false);
  assert.equal((await asks()).filter((a) => a.outcome === null && !a.spent).length, 1, "asked afresh");
});

// 3. Tend offers only what the pass would still move -----------------------------------------------------------

test("a closed entity's memories, a touched one and one sat with are never offered in tend, before the lapse sweep", async () => {
  await asked();
  const open = await entity("Open");
  const shut = await entity("Shut");
  const [plain, closed, touched, sat] = [await obs(open, words(1)), await obs(shut, words(2)), await obs(open, words(3)), await obs(open, words(4))];
  await runDeepArchivePass(t.env);
  assert.equal((await asks()).length, 4);
  const listed = await handleMindProposals(t.env, { action: "list" });
  for (const id of [plain, closed, touched, sat]) assert.ok(listed.includes(`(#${id}).`) || listed.includes("more wait"), `#${id} or its turn`);
  await t.db.query(`UPDATE entities SET closed_at = NOW(), closed_reason = 'done' WHERE id = $1`, [shut]);
  await t.db.query(`UPDATE observations SET last_accessed_at = NOW() WHERE id = $1`, [touched]);
  await t.db.query(`UPDATE observations SET sit_count = 1 WHERE id = $1`, [sat]);
  const after = await handleMindProposals(t.env, { action: "list" });
  assert.ok(after.includes(`(#${plain}).`), "the plain one is still asked");
  for (const id of [closed, touched, sat]) assert.ok(!after.includes(`(#${id}).`), `#${id} is not offered`);
  assert.match(after, /About to fade \(1\)/);
});

// 4. No ask outlives its memory ----------------------------------------------------------------------------------

test("asked, switched off, moved by the plain pass, rescued, switched on: it is asked afresh, not moved at once", async () => {
  await asked();
  const e = await entity();
  const id = await obs(e, words(1));
  await runDeepArchivePass(t.env);
  await backdate(FADE_GRACE_DAYS + 1);
  await setting("fade_question", false);
  assert.equal(await runDeepArchivePass(t.env), 1, "off: the pass moves it as it always did");
  assert.deepEqual((await asks()).map((a) => [a.outcome, a.spent]), [["lapsed", true]], "the ask is settled with the move, though the switch is off");
  await handleMindArchive(t.env, { action: "rescue", observation_id: id });
  await t.db.query(`UPDATE observations SET rescued_at = NULL WHERE id = $1`, [id]);
  await setting("fade_question", true);
  assert.equal(await runDeepArchivePass(t.env), 0, "on again, it waits");
  assert.equal(await archived(id), false);
  assert.equal((await asks()).length, 2);
});

test("open asks are not cleared by the switch going off: they wait for it to come back", async () => {
  await asked();
  const e = await entity();
  const id = await obs(e, words(1));
  await runDeepArchivePass(t.env);
  const [first] = await asks();
  await setting("forgetting", OWN(0)); // nothing may move tonight, so the off pass leaves the memory where it is
  await setting("fade_question", false);
  await runDeepArchivePass(t.env);
  assert.deepEqual((await asks()).map((a) => [a.outcome, a.spent]), [[null, false]], "switched off: the question is still there");
  await t.db.query(`DELETE FROM mind_settings WHERE key = 'forgetting'`);
  await setting("fade_question", true);
  assert.equal(await runDeepArchivePass(t.env), 0, "back on: it is the same asking, still inside its grace period");
  assert.equal((await asks()).length, 1);
  assert.equal((await asks())[0].id, first.id);
  assert.equal(await archived(id), false);
});

test("consolidation's move of an asked memory ends the ask the same way", async () => {
  await asked();
  const e = await entity();
  const [open, taught] = [await obs(e, words(1)), await obs(e, words(2))];
  await runDeepArchivePass(t.env);
  await handleLessonKeep(t.env, { text: "Kept for the garden.", evidence: [{ t: "observations", id: taught }] });
  const { sql, binds } = consolidationMoveStatement([open, taught]);
  await t.db.query(sql, binds);
  assert.deepEqual((await asks()).map((a) => [a.observation_id, a.outcome, a.spent]), [[open, "lapsed", true], [taught, "lesson", true]]);
});

// 5. The grace date is on the active clock -----------------------------------------------------------------------

test("the grace period counts active days: a dormant stretch inside the wait does not count", async () => {
  await asked();
  const e = await entity();
  const id = await obs(e, words(1));
  const now = new Date();
  const clock = { now, spans: [{ from: new Date(now.getTime() - 9 * DAY), to: new Date(now.getTime() - 2 * DAY) }] };
  await runDeepArchivePass(t.env, clock, { now });
  await backdate(8); // 8 wall days, 7 of them dormant: one active day
  assert.equal(await runDeepArchivePass(t.env, clock, { now }), 0);
  assert.equal(await archived(id), false);
  await backdate(16); // nine active days
  assert.equal(await runDeepArchivePass(t.env, clock, { now }), 1);
});

test("graceEndsAt steps over dormant stretches and says when it is not exact", () => {
  const asked = new Date("2026-11-01T12:00:00Z");
  const plain = graceEndsAt(asked, 7, []);
  assert.equal(plain.at.toISOString(), "2026-11-08T12:00:00.000Z");
  assert.equal(plain.exact, true);
  const away = graceEndsAt(asked, 7, [{ from: new Date("2026-11-03T12:00:00Z"), to: new Date("2026-11-06T12:00:00Z") }]);
  assert.equal(away.at.toISOString(), "2026-11-11T12:00:00.000Z", "three away days push it three days");
  assert.equal(away.exact, false);
  const before = graceEndsAt(asked, 7, [{ from: new Date("2026-10-01T00:00:00Z"), to: new Date("2026-10-10T00:00:00Z") }]);
  assert.equal(before.exact, true, "a stretch before the asking changes nothing");
});

test("tend gives the date in the mind's own zone, and says 'about' when away days are in the way", async () => {
  await asked();
  const e = await entity();
  await obs(e, words(1), "light", 120);
  await runDeepArchivePass(t.env);
  const plain = await handleMindProposals(t.env, { action: "list" });
  assert.match(plain, /say nothing and it goes to the deep about \d{4}-\d{2}-\d{2}; days you are away do not count/);
  assert.ok(!/on the night after/.test(plain), "never an exact claim: a future stretch away can move the day");
  // A quiet gap of two weeks inside the wait: the date can no longer be exact.
  await t.db.query(`UPDATE fade_asks SET asked_at = NOW() - interval '6 days'`);
  await t.db.query(`INSERT INTO tool_log (tool, ok, duration_ms, at) VALUES ('x', true, 1, NOW() - interval '5 days'), ('x', true, 1, NOW() - interval '1 hour')`);
  await t.db.query(`UPDATE tool_log SET at = NOW() - interval '30 days' WHERE id = (SELECT MIN(id) FROM tool_log)`);
  const away = await handleMindProposals(t.env, { action: "list" });
  assert.match(away, /goes to the deep about \d{4}-\d{2}-\d{2}; days you are away do not count/);
});

// 6. The answer and the move agree -------------------------------------------------------------------------------

test("a lesson written when the grace period has run out is recorded as the answer, not as silence", async () => {
  await asked();
  const e = await entity();
  const id = await obs(e, words(1));
  await runDeepArchivePass(t.env);
  await backdate(FADE_GRACE_DAYS + 1);
  await handleLessonKeep(t.env, { text: "Late, but said.", evidence: [{ t: "observations", id }] });
  const since = new Date(Date.now() - 60_000);
  assert.equal(await runDeepArchivePass(t.env), 1);
  assert.equal((await asks())[0].outcome, "lesson");
  const night = await readDeepMoves(t.env, since, new Date(Date.now() + 60_000));
  assert.deepEqual([night.fades?.taught.length, night.fades?.silent.length], [1, 0]);
});

test("a keep spends the ask it settles, and a lesson-answered ask on the kept memory; the no-ledger door spends too", async () => {
  await asked();
  const e = await entity();
  const [kept, taught, bare] = [await obs(e, words(1)), await obs(e, words(2)), await obs(e, words(3))];
  await runDeepArchivePass(t.env);
  await handleLessonKeep(t.env, { text: "Said.", evidence: [{ t: "observations", id: taught }] });
  await handleMindArchive(t.env, { action: "keep", observation_id: kept, reason: "mine" });
  await handleMindArchive(t.env, { action: "keep", observation_id: taught, reason: "mine too" });
  const { archiveObservation } = await import("../src/shared/archive-observation");
  assert.equal(await archiveObservation(t.env, bare), true, "the door with no ledger still reports the move");
  assert.deepEqual(
    (await asks()).map((a) => [a.observation_id, a.outcome, a.spent]),
    [[kept, "keep", true], [taught, "lesson", true], [bare, "lapsed", true]],
  );
  const idx = (await t.db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM pg_indexes WHERE tablename = 'fade_asks' AND indexname IN ('idx_fade_asks_unspent', 'idx_fade_asks_asked_at')`)).rows[0].n;
  assert.equal(idx, 2);
});

// 7. The down migration ------------------------------------------------------------------------------------------

test("the down migration takes the table back, twice over, and the up file puts it there again", async () => {
  const down = readFileSync("migrations/postgres/down/0006.down.sql", "utf8");
  const up = readFileSync("migrations/postgres/0006_fade_asks.sql", "utf8");
  const had = (await t.db.query<{ version: string; applied_at: Date; checksum: string }>(`SELECT version, applied_at, checksum FROM schema_migrations WHERE version = '0006'`)).rows[0];
  assert.ok(had, "applied through the runner");
  try {
    await t.db.exec(down);
    assert.equal((await t.db.query<{ r: unknown }>(`SELECT to_regclass('fade_asks') AS r`)).rows[0].r, null);
    assert.equal((await t.db.query(`SELECT 1 FROM schema_migrations WHERE version = '0006'`)).rows.length, 0);
    await t.db.exec(down); // safe to run twice
    await t.db.exec(up);
    assert.ok((await t.db.query<{ r: unknown }>(`SELECT to_regclass('fade_asks') AS r`)).rows[0].r);
  } finally {
    await t.db.query(`INSERT INTO schema_migrations (version, applied_at, checksum) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [had.version, had.applied_at, had.checksum]);
  }
});
