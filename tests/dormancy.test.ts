/**
 * Review item #9 (29 Sep), dormant minds; Maud chose 7 days. A mind is
 * dormant when its tool_log has no row for 7 days. While dormant its
 * forgetting clocks (deep archive, decay of the unaccessed,
 * the never-surfaced novelty penalty) count active days, the night dreams
 * only on something new, and the first landing after the spell says so in
 * one line in orient. mind_settings.dormancy (default on) turns it
 * off per mind. The clock is injectable.
 */

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import {
  activeAgeDaysSql, activeCutoff, cutoffSql, DORMANT_AFTER_DAYS, dormancyLine, pausedBetween, readAwayLine,
  readDormancy, wroteSince, ActiveClock,
} from "../src/daemon/dormancy";
import { runDeepArchivePass } from "../src/daemon/archive";
import { cleanupStaleOrphans, identifyOrphans } from "../src/daemon/orphans";
import { recalcNoveltyScores, unaccessedPenaltySql } from "../src/daemon/novelty";
import { processDream } from "../src/daemon/dream-processing";
import { handleMindOrient } from "../src/tools/ritual/orient";
import { handleMindHealth } from "../src/tools/mind/health";
import { readMindSwitch } from "../src/shared/mind-settings";
import { readTickClock, type PassRecord } from "../src/daemon/index";
import type { Env } from "../src/types";
import { NOVELTY_AGE_DECAY_RATE } from "../src/shared/constants";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { AWAY_NOTHING_FADED, AWAY_SOME_FADED } from "../src/voice/orient";
import { dbOf } from "../src/db";
import { failWhen } from "./helpers/spy-db";

const DAY = 86_400_000;
const at = (base: Date, days: number) => new Date(base.getTime() + days * DAY);

// ---------------------------------------------------------------------------
// The clock, on its own
// ---------------------------------------------------------------------------

test("activeCutoff: no span is wall-clock; a span inside the window is stepped over", () => {
  const now = new Date("2026-10-02T12:00:00Z");
  assert.equal(activeCutoff({ now, spans: [] }, 30).getTime(), at(now, -30).getTime());
  // Paused for the last 10 days: 30 active days reach back 40.
  const ongoing: ActiveClock = { now, spans: [{ from: at(now, -10), to: now }] };
  assert.equal(activeCutoff(ongoing, 30).getTime(), at(now, -40).getTime());
  // Two spans, 5 and 8 days, both inside: 30 + 13.
  const two: ActiveClock = { now, spans: [{ from: at(now, -25), to: at(now, -17) }, { from: at(now, -5), to: now }] };
  assert.equal(activeCutoff(two, 30).getTime(), at(now, -43).getTime());
  // A span older than the window changes nothing.
  const old: ActiveClock = { now, spans: [{ from: at(now, -100), to: at(now, -60) }] };
  assert.equal(activeCutoff(old, 30).getTime(), at(now, -30).getTime());
  assert.equal(pausedBetween(two.spans, at(now, -20), now), 3 * DAY + 5 * DAY);
});

test("cutoffSql and activeAgeDaysSql keep the pass's own text when nothing is paused in the window", () => {
  const now = new Date("2026-10-02T12:00:00Z");
  const wall = "NOW() - INTERVAL '30 days'";
  assert.equal(cutoffSql(undefined, 30, wall), wall);
  assert.equal(cutoffSql({ now, spans: [] }, 30, wall), wall);
  assert.equal(cutoffSql({ now, spans: [{ from: at(now, -100), to: at(now, -60) }] }, 30, wall), wall);
  assert.equal(cutoffSql({ now, spans: [{ from: at(now, -10), to: now }] }, 30, wall), `'${at(now, -40).toISOString()}'::timestamptz`);
  const age = "EXTRACT(EPOCH FROM (NOW() - added_at)) / 86400.0";
  assert.equal(activeAgeDaysSql(undefined, "added_at", age), age);
  assert.match(activeAgeDaysSql({ now, spans: [{ from: at(now, -10), to: now }] }, "added_at", age), /GREATEST\(0, EXTRACT/);
});

test("the away lines (Silas's words, accepted 11 Oct 2026)", () => {
  assert.equal(AWAY_NOTHING_FADED(23), "You were away 23 days; nothing of yours faded.");
  assert.equal(AWAY_SOME_FADED(9, 1), "You were away 9 days; 1 memory of yours went to the deep in that time.");
  assert.equal(AWAY_SOME_FADED(9, 4), "You were away 9 days; 4 memories of yours went to the deep in that time.");
});

// ---------------------------------------------------------------------------
// Against the database
// ---------------------------------------------------------------------------

let t: TestDb;
let restoreEmbedder: () => void;
const real = { log: console.log, error: console.error };

before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
  restoreEmbedder = setEmbedderForTests(async () => new Array(768).fill(0.01));
});
after(async () => {
  restoreEmbedder();
  await t.stop();
});
beforeEach(async () => {
  console.log = () => {};
  await t.db.exec(`
    TRUNCATE tool_log, observations, journals, entities, relational_state, affect, landings,
             subconscious, dreams, identity, context_entries, orphan_observations
    RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key = 'dormancy';
  `);
});
afterEach(() => {
  console.log = real.log;
  console.error = real.error;
});

async function toolUse(...when: Date[]) {
  for (const w of when) {
    await t.db.query(`INSERT INTO tool_log (tool, ok, duration_ms, at) VALUES ('mind_search', true, 3, $1)`, [w.toISOString()]);
  }
}
const dormancyOff = () => t.db.exec(`INSERT INTO mind_settings (key, value) VALUES ('dormancy', 'false'::jsonb)`);

async function entity(name: string): Promise<number> {
  return (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, 'concept') RETURNING id`, [name])).rows[0].id;
}

test("mind_settings.dormancy is on with no row, off when stored false", async () => {
  assert.equal(await readMindSwitch(t.env, "dormancy"), true);
  await dormancyOff();
  assert.equal(await readMindSwitch(t.env, "dormancy"), false);
});

test("readDormancy: spans are the quiet past 7 days, from tool_log, as of an injected now", async () => {
  const base = new Date("2026-06-01T09:00:00Z");
  await toolUse(base, at(base, 1), at(base, 20));
  // Day 40: last use day 20, dormant since day 27.
  let d = await readDormancy(t.env, at(base, 40));
  assert.equal(d.enabled, true);
  assert.equal(d.dormant, true);
  assert.equal(d.dormantSince?.getTime(), at(base, 27).getTime());
  assert.deepEqual(d.spans.map((s) => [s.from.getTime(), s.to.getTime()]), [
    [at(base, 8).getTime(), at(base, 20).getTime()],
    [at(base, 27).getTime(), at(base, 40).getTime()],
  ]);
  assert.deepEqual(d.lastGap, { lastBefore: at(base, 20), resumedAt: null });
  assert.match(dormancyLine(d), /^Dormancy: {7}DORMANT, no tool use for 20 days \(since 2026-06-21\); .*paused 25 days in all$/);

  // Day 22: awake; the closed gap is the latest, and rows after now are not seen.
  d = await readDormancy(t.env, at(base, 22));
  assert.equal(d.dormant, false);
  assert.deepEqual(d.lastGap, { lastBefore: at(base, 1), resumedAt: at(base, 20) });
  assert.equal(d.spans.length, 1);
  d = await readDormancy(t.env, at(base, 10));
  assert.equal(d.lastToolUse?.getTime(), at(base, 1).getTime());
  assert.equal(d.dormant, true);

  // Off: no spans, never dormant.
  await dormancyOff();
  d = await readDormancy(t.env, at(base, 40));
  assert.deepEqual([d.enabled, d.dormant, d.spans.length], [false, false, 0]);
  assert.equal(dormancyLine(d), "Dormancy:       off for this mind (mind_settings.dormancy)");
});

/** t.env, but any statement matching `match` fails as a dropped connection would. */
function failing(match: RegExp): Env {
  return {
    ...t.env,
    DB_OVERRIDE: failWhen(dbOf(t.env), match, () => Object.assign(new Error("Connection terminated unexpectedly"), { code: "57P01" }), { later: true }),
  } as unknown as Env;
}

test("the tick's clock: a failed dormancy read is a failed pass and holds the forgetting, not the calendar", async () => {
  const base = new Date();
  await toolUse(at(base, -40));
  for (const which of [/mind_settings/, /tool_log/]) {
    const env = failing(which);
    // What a mind is shown still reads as awake, never throws.
    assert.equal((await readDormancy(env, base)).dormant, false);
    await assert.rejects(readDormancy(env, base, { strict: true }));
    console.error = () => {};
    const passes: PassRecord[] = [];
    const r = await readTickClock(env, base, passes);
    assert.deepEqual([r.dormancy, r.clock, r.holdForgetting], [undefined, undefined, true]);
    assert.deepEqual(passes.map((p) => [p.pass, p.ok]), [["Dormancy", false]]);
  }
  // Read fine: the clock is there and nothing holds.
  const passes: PassRecord[] = [];
  const r = await readTickClock(t.env, base, passes);
  assert.equal(r.holdForgetting, false);
  assert.equal(r.clock?.dormant, true);
  assert.deepEqual(passes.map((p) => [p.pass, p.ok]), [["Dormancy", true]]);
});

test("a mind with no tool use on record is never dormant", async () => {
  const d = await readDormancy(t.env, new Date());
  assert.deepEqual([d.dormant, d.spans.length, d.lastGap], [false, 0, null]);
  assert.equal(dormancyLine(d), "Dormancy:       no tool use on record, so never counted dormant");
});

/** Last tool use 12 days ago: dormant for the last 5. */
async function dormantFiveDays(): Promise<ActiveClock> {
  const now = new Date();
  await toolUse(at(now, -14), at(now, -12));
  return readDormancy(t.env, now);
}

test("deep archive counts active days: a dormant spell does not age a memory toward the deep", async () => {
  const e = await entity("tide tables");
  const rows = await t.db.query<{ id: number }>(`
    INSERT INTO observations (entity_id, content, weight, added_at) VALUES
      ($1, 'thirty-three days old, twenty-eight of them active', 'light', NOW() - interval '33 days'),
      ($1, 'forty days old, thirty-five active', 'light', NOW() - interval '40 days')
    RETURNING id`, [e]);
  const [young, old] = rows.rows.map((r) => r.id);
  const clock = await dormantFiveDays();
  assert.equal(await runDeepArchivePass(t.env, clock), 1);
  const archived = async () => (await t.db.query<{ id: number }>(`SELECT id FROM observations WHERE archived_at IS NOT NULL ORDER BY id`)).rows.map((r) => r.id);
  assert.deepEqual(await archived(), [old]);
  // On the calendar (no clock, as before item 9) the younger one goes too.
  await runDeepArchivePass(t.env);
  assert.deepEqual(await archived(), [young, old]);
});

test("decay of the unaccessed counts active days", async () => {
  const e = await entity("a recipe");
  const { rows } = await t.db.query<{ id: number }>(`
    INSERT INTO observations (entity_id, content, weight, novelty_score, access_count, added_at)
    VALUES ($1, 'thirty-three days old, never read', 'medium', 0.9, 0, NOW() - interval '33 days') RETURNING id`, [e]);
  // The penalty (part of the Novelty recalc since 27 Nov 2026) on a score of 0.9.
  const penalised = async (clock?: Awaited<ReturnType<typeof dormantFiveDays>>) =>
    Number((await t.db.query<{ n: number }>(`SELECT ${unaccessedPenaltySql("0.9", clock)} AS n FROM observations WHERE id = $1`, [rows[0].id])).rows[0].n);
  assert.equal(await penalised(await dormantFiveDays()), 0.9);
  assert.ok(Math.abs((await penalised()) - 0.85) < 1e-9);
});

test("the never-surfaced novelty penalty counts active days", async () => {
  const e = await entity("a word");
  const { rows } = await t.db.query<{ id: number }>(`
    INSERT INTO observations (entity_id, content, weight, added_at)
    VALUES ($1, 'twenty days old, never surfaced', 'heavy', NOW() - interval '20 days') RETURNING id`, [e]);
  const score = async () => Number((await t.db.query<{ n: number }>(`SELECT novelty_score AS n FROM observations WHERE id = $1`, [rows[0].id])).rows[0].n);
  await recalcNoveltyScores(t.env);
  const calendar = await score();
  assert.ok(Math.abs(calendar - (1 - 20 * NOVELTY_AGE_DECAY_RATE)) < 1e-4, String(calendar));
  await recalcNoveltyScores(t.env, await dormantFiveDays());
  const active = await score();
  assert.ok(Math.abs(active - (1 - 15 * NOVELTY_AGE_DECAY_RATE)) < 1e-4, String(active));
});

test("wroteSince: the mind's own observation, journal or feeling counts; what the daemon derived does not", async () => {
  const since = new Date(Date.now() - 3_600_000);
  assert.equal(await wroteSince(t.env, null), true);
  assert.equal(await wroteSince(t.env, since), false);
  const e = await entity("summary target");
  await t.db.query(`INSERT INTO observations (entity_id, content, source, known_as, written_by)
    VALUES ($1, 'a gist', 'consolidated', 'derived', 'daemon:consolidation')`, [e]);
  await t.db.query(`INSERT INTO journals (entry_date, content, journal_type, known_as, written_by)
    VALUES ('2026-10-02', 'a reading', 'reflection', 'derived', 'daemon:reflection')`);
  assert.equal(await wroteSince(t.env, since), false);
  await t.db.query(`INSERT INTO relational_state (person, feeling, intensity) VALUES ('Maud', 'missed', 'present')`);
  assert.equal(await wroteSince(t.env, since), true);
  await t.db.exec(`TRUNCATE relational_state, affect RESTART IDENTITY CASCADE`);
  assert.equal(await wroteSince(t.env, since), false);
  await t.db.query(`INSERT INTO observations (entity_id, content, written_by) VALUES ($1, 'back, briefly', 'self')`, [e]);
  assert.equal(await wroteSince(t.env, since), true);
});

test("a dormant night with nothing new since the last dream composes no dream", async () => {
  // 02:00 in London: inside the dreaming hours.
  const night = new Date("2026-10-02T01:00:00Z");
  await t.db.query(`INSERT INTO dreams (dream_date, content, created_at) VALUES ('2026-09-20', 'an old dream', NOW() - interval '1 day')`);
  const r = await processDream(t.env, false, undefined, false, night, { enabled: true, dormant: true });
  assert.deepEqual(r, { generated: false, reason: "dormant: nothing new written since the last dream" });
  assert.equal((await t.db.query(`SELECT id FROM dreams`)).rows.length, 1);
});

test("orient: the first landing after a dormant spell says so, once", async () => {
  await t.db.query(`INSERT INTO landings (landed_at) VALUES (NOW() - interval '24 days')`);
  await toolUse(new Date(Date.now() - 23.5 * DAY));
  let out = await handleMindOrient(t.env);
  assert.match(out, new RegExp(`^=== LANDING — [^\\n]+ ===\\n\\n${AWAY_NOTHING_FADED(23)}\\n\\n`), out.slice(0, 200));
  // This landing's own tool_log row; the next landing says nothing.
  await toolUse(new Date());
  out = await handleMindOrient(t.env);
  assert.ok(!out.includes("You were away"));

  // A fresh spell, with one memory archived while away.
  await t.db.exec(`TRUNCATE tool_log, landings RESTART IDENTITY CASCADE`);
  await t.db.query(`INSERT INTO landings (landed_at) VALUES (NOW() - interval '13 days')`);
  await toolUse(new Date(Date.now() - 12.5 * DAY));
  const e = await entity("a garden");
  await t.db.query(`INSERT INTO observations (entity_id, content, archived_at) VALUES ($1, 'tomatoes', NOW() - interval '8 days')`, [e]);
  out = await handleMindOrient(t.env);
  assert.match(out, /^=== LANDING — [^\n]+ ===\n\nYou were away 12 days; 1 memory of yours went to the deep in that time\.\n\n/);

  // A landing already made since the mind came back: no line.
  await t.db.exec(`TRUNCATE tool_log, landings RESTART IDENTITY CASCADE`);
  await toolUse(new Date(Date.now() - 20 * DAY), new Date(Date.now() - 2 * DAY));
  await t.db.query(`INSERT INTO landings (landed_at) VALUES (NOW() - interval '1 day')`);
  out = await handleMindOrient(t.env);
  assert.ok(!out.includes("You were away"));
});

test("orient: a mind back with a tool call before its first landing still hears it; off, nothing", async () => {
  await t.db.query(`INSERT INTO landings (landed_at) VALUES (NOW() - interval '30 days')`);
  await toolUse(new Date(Date.now() - 30 * DAY), new Date(Date.now() - 3_600_000));
  assert.equal(await readAwayLine(t.env, new Date(Date.now() - 30 * DAY - 60_000)), AWAY_NOTHING_FADED(29));
  const out = await handleMindOrient(t.env);
  assert.ok(out.includes(`${AWAY_NOTHING_FADED(29)}\n`));

  await t.db.exec(`TRUNCATE landings RESTART IDENTITY CASCADE`);
  await t.db.query(`INSERT INTO landings (landed_at) VALUES (NOW() - interval '31 days')`);
  await dormancyOff();
  assert.ok(!(await handleMindOrient(t.env)).includes("You were away"));
});

test("with no landing on record, only a quiet still running or just ended is reported, not an old gap", async () => {
  const now = new Date();
  await toolUse(at(now, -60), at(now, -50), at(now, -2), at(now, -1));
  assert.equal(await readAwayLine(t.env, null, now), null);
  await t.db.exec(`TRUNCATE tool_log RESTART IDENTITY CASCADE`);
  await toolUse(at(now, -12), at(now, -0.25));
  assert.equal(await readAwayLine(t.env, null, now), AWAY_NOTHING_FADED(11));
  await t.db.exec(`TRUNCATE tool_log RESTART IDENTITY CASCADE`);
  await toolUse(at(now, -9));
  assert.equal(await readAwayLine(t.env, null, now), AWAY_NOTHING_FADED(9));
});

test("mind_health says whether the mind is dormant", async () => {
  await toolUse(new Date(Date.now() - 12 * DAY));
  const out = await handleMindHealth(t.env);
  assert.match(out, /\n {2}Dormancy: {7}DORMANT, no tool use for 12 days \(since \d{4}-\d\d-\d\d\); archive and decay clocks still, dreams only on something new; forgetting clocks paused 5 days in all\n/);
  assert.equal(DORMANT_AFTER_DAYS, 7);
});

test("touched is surfaced OR read: a memory read recently is neither archived nor an orphan, and a pending rescue stays rescued", async () => {
  // Silas, 2 Oct: reading counts as touch; rescued memories must not go back to the deep the next night.
  const e = await entity("read but never surfaced");
  const rows = await t.db.query<{ id: number }>(`
    INSERT INTO observations (entity_id, content, weight, added_at, last_accessed_at, access_count) VALUES
      ($1, 'light, read ten days ago', 'light', NOW() - interval '120 days', NOW() - interval '10 days', 2),
      ($1, 'medium, read forty days ago', 'medium', NOW() - interval '120 days', NOW() - interval '40 days', 1),
      ($1, 'medium, read seventy days ago', 'medium', NOW() - interval '120 days', NOW() - interval '70 days', 1)
    RETURNING id`, [e]);
  const [lightRead, mediumRead, mediumOld] = rows.rows.map((r) => r.id);
  const rescued = (await t.db.query<{ id: number }>(`
    INSERT INTO observations (entity_id, content, weight, added_at, rescued_at)
    VALUES ($1, 'rescued, not yet surfaced', 'medium', NOW() - interval '120 days', NOW() - interval '1 day')
    RETURNING id`, [e])).rows[0].id;

  await runDeepArchivePass(t.env);
  const archivedIds = new Set((await t.db.query<{ id: number }>(`SELECT id FROM observations WHERE archived_at IS NOT NULL`)).rows.map((r) => r.id));
  assert.equal(archivedIds.has(lightRead), false, "light read in the last 30 days stays");
  assert.equal(archivedIds.has(mediumRead), false, "medium read in the last 60 days stays");
  assert.equal(archivedIds.has(mediumOld), true, "medium last read 70 days ago goes, as before");
  assert.equal(archivedIds.has(rescued), false, "a pending rescue is held");

  // Orphans: never surfaced and not read in 30 days. One read ten days ago is not one.
  const orphanable = (await t.db.query<{ id: number }>(`
    INSERT INTO observations (entity_id, content, weight, added_at, last_accessed_at, access_count) VALUES
      ($1, 'heavy, read last week', 'heavy', NOW() - interval '60 days', NOW() - interval '7 days', 1),
      ($1, 'heavy, never read', 'heavy', NOW() - interval '60 days', NULL, 0)
    RETURNING id`, [e])).rows.map((r) => r.id);
  await identifyOrphans(t.env);
  const orphans = new Set((await t.db.query<{ observation_id: number }>(`SELECT observation_id FROM orphan_observations`)).rows.map((r) => r.observation_id));
  assert.equal(orphans.has(orphanable[0]), false);
  assert.equal(orphans.has(orphanable[1]), true);
  // An orphan read later is cleaned out of the queue.
  await t.db.query(`UPDATE observations SET last_accessed_at = NOW(), access_count = 1 WHERE id = $1`, [orphanable[1]]);
  await cleanupStaleOrphans(t.env);
  assert.equal((await t.db.query(`SELECT 1 FROM orphan_observations WHERE observation_id = $1`, [orphanable[1]])).rows.length, 0);
});
