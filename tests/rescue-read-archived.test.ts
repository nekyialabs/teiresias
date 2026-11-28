import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { runDeepArchivePass } from "../src/daemon/archive";
import { applyRescue, planRescue, renderPlan, RESCUE_ACTOR, RESCUE_STEP } from "../scripts/maintenance/lib/rescue-read-archived";
import { hostActor } from "../src/shared/archive-observation";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
let restoreEmbedder: () => void;

before(async () => {
  t = await startTestDb();
  restoreEmbedder = setEmbedderForTests(async () => new Array(768).fill(0.01));
});
after(async () => {
  restoreEmbedder();
  await t.stop();
});

test("rescue: read in the 30 days before the deep archive took them; heavy, consolidated and superseded are left; a rescue holds through the next archive pass", async () => {
  const quiet = console.log;
  console.log = () => {};
  try {
    const e = (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('may', 'concept') RETURNING id`)).rows[0].id;
    const ins = async (content: string, weight: string, readDaysBeforeArchive: number | null) =>
      (await t.db.query<{ id: number }>(`
        INSERT INTO observations (entity_id, content, weight, added_at, archived_at, last_accessed_at, access_count, novelty_score, last_surfaced_at)
        VALUES ($1, $2, $3, NOW() - interval '300 days', NOW() - interval '140 days',
                CASE WHEN $4::int IS NULL THEN NULL ELSE NOW() - interval '140 days' - make_interval(days => $4::int) END,
                CASE WHEN $4::int IS NULL THEN 0 ELSE 2 END, 0.3, NOW() - interval '170 days')
        RETURNING id`, [e, content, weight, readDaysBeforeArchive])).rows[0].id;

    const medium = await ins("read 5 days before", "medium", 5);
    const light = await ins("light, read 20 days before", "light", 20);
    const heavy = await ins("heavy, read 3 days before", "heavy", 3);
    const longBefore = await ins("read 45 days before", "medium", 45);
    const never = await ins("never read", "medium", null);
    const source = await ins("a consolidation source", "medium", 2);
    const gist = await ins("the gist", "medium", null);
    await t.db.query(`INSERT INTO consolidation_groups (entity_id, source_observation_ids, consolidated_observation_id, summary) VALUES ($1, ARRAY[$2::int], $3, 'gist')`, [e, source, gist]);
    const old = await ins("superseded", "medium", 4);
    const newer = await ins("newer", "medium", null);
    await t.db.query(`UPDATE observations SET superseded_by = $1 WHERE id = $2`, [newer, old]);
    // Sat with once: the deep pass could never have taken it, so its archive was an act.
    const sat = await ins("sat with, then archived by hand", "medium", 6);
    await t.db.query(`UPDATE observations SET sit_count = 1 WHERE id = $1`, [sat]);

    const plan = await planRescue(t.env);
    assert.deepEqual(plan.candidates.map((r) => r.id), [medium, light]);
    assert.deepEqual(plan.left, { heavy: 1, consolidated: 1, superseded: 1, notThePass: 1 });
    // Timestamps are ISO, and the earlier rescued_at is kept, so the file can undo it.
    assert.match(plan.candidates[0].archived_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    assert.equal(plan.candidates[0].rescued_at, null);
    assert.match(renderPlan("TEST", plan, null), /2 to rescue \(1 medium, 1 light\)[\s\S]*dry run: nothing changed/);
    // A dry run changes nothing.
    assert.equal((await t.db.query(`SELECT 1 FROM observations WHERE archived_at IS NULL`)).rows.length, 0);

    assert.equal(await applyRescue(t.env, plan), 2);
    const after1 = await t.db.query<{ id: number; novelty_score: number; rescued: boolean; surfaced: string | null }>(
      `SELECT id, novelty_score, rescued_at IS NOT NULL AS rescued, last_surfaced_at AS surfaced FROM observations WHERE archived_at IS NULL ORDER BY id`);
    assert.deepEqual(after1.rows.map((r) => [r.id, Number(r.novelty_score), r.rescued, r.surfaced]), [[medium, 0.3, true, null], [light, 0.3, true, null]]);
    const report = await t.db.query<{ detail: { rescued: number } }>(`SELECT detail FROM migration_reports WHERE step = $1`, [RESCUE_STEP]);
    assert.equal(report.rows[0].detail.rescued, 2);
    // Each rescue is in the deep ledger as this script (0049), never as the mind or the daemon.
    assert.equal(RESCUE_ACTOR, "host:rescue-read-archived");
    const ledger = async () => (await t.db.query<{ observation_id: number; move: string; by: string; rule: string | null; reason: string | null }>(
      `SELECT observation_id, move, by, rule, reason FROM deep_moves WHERE move = 'rescued' ORDER BY id`)).rows;
    assert.deepEqual(await ledger(), [
      { observation_id: medium, move: "rescued", by: "host:rescue-read-archived", rule: null, reason: null },
      { observation_id: light, move: "rescued", by: "host:rescue-read-archived", rule: null, reason: null },
    ]);

    // The next night does not take them back.
    await runDeepArchivePass(t.env);
    assert.equal((await t.db.query(`SELECT 1 FROM observations WHERE id IN ($1, $2) AND archived_at IS NOT NULL`, [medium, light])).rows.length, 0);
    // Applying again rescues nothing more, and ledgers nothing more.
    assert.equal(await applyRescue(t.env, plan), 0);
    assert.equal((await ledger()).length, 2);

    // The hold ends: a rescue that never surfaced in 60 days can go to the deep again.
    await t.db.query(`UPDATE observations SET rescued_at = NOW() - interval '70 days' WHERE id = $1`, [medium]);
    await runDeepArchivePass(t.env);
    assert.equal((await t.db.query(`SELECT 1 FROM observations WHERE id = $1 AND archived_at IS NOT NULL`, [medium])).rows.length, 1);
    assert.equal((await t.db.query(`SELECT 1 FROM observations WHERE id = $1 AND archived_at IS NULL`, [light])).rows.length, 1);
    void longBefore; void never;
  } finally {
    console.log = quiet;
  }
});

test("hostActor: host:<script> in the form removals.actor holds (0038), refused for a name the ledger would refuse", () => {
  assert.equal(hostActor("merge-maud-hale-into-maud"), "host:merge-maud-hale-into-maud");
  assert.equal(hostActor("a_b.c:d-1"), "host:a_b.c:d-1");
  assert.equal(hostActor("x".repeat(75)).length, 80);
  for (const bad of ["", "Rescue", "a b", "x".repeat(76), "rescue/read"]) {
    assert.throws(() => hostActor(bad), /is not a host script name/, bad);
  }
});
