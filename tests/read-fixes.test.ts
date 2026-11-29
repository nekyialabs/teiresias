// Read-side fixes from Ewart's tools_v2 report of 5 Oct 2026
// (point 11), each read on the
// path the server runs: the database's TimeZone is Europe/London, and the pg
// driver hands a DATE back as a Date at midnight in this process's zone,
// which on the server is Europe/London too. Both are set here, so these tests
// read as the server reads whatever machine runs them.
//
//   - predict with no claim: dates shown as the house shows a day, never a
//     JS date string, and a claim past its day flagged overdue. The
//     dashboard is sent each claim's day as text, and overdue by that rule.
//   - weather_notice {days} (the trend): each day labelled as the day it
//     is in the mind's own zone, in summer and in winter, and each Two
//     clocks tick written in that zone too.
//   - graph_look survey with a limit: "15 of 46", not "15".
//   - ritual_tend's footer: declare, and accepting a growth or a gathering
//     wherever one can come.
//   - compass_assert on a row already there: its id and its count.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { handlePredict } from "../src/tools/predict/predict";
import { handlePredictContest } from "../src/tools/predict/contest";
import { handlePredictResolve } from "../src/tools/predict/resolve";
import { handleApiPredictions } from "../src/http/handlers/predictions";
import { handleMindProposals } from "../src/tools/ritual/tend";
import { takeDuePredictions } from "../src/tools/ritual/orient-reasons";
import { resetToolSurfaceForTests, resolveTool } from "../src/mcp/surface";
import { addDays, localDay } from "../src/shared/time";
import type { Env } from "../src/types";
import { startTestDb, type TestDb } from "./helpers/test-db";
import { TEND_DECLARE_ACTION } from "../src/voice/tend";
import { ASSERTED } from "../src/voice/compass";
import { dbOf } from "../src/db";

const TZ = "Europe/London";
const zoneBefore = process.env.TZ;
let t: TestDb;

before(async () => {
  process.env.TZ = TZ;
  t = await startTestDb({ MIND_TIMEZONE: TZ });
  // PGlite serves every client from one session: this is the database's zone for all of them.
  await t.db.exec(`SET TimeZone = '${TZ}'`);
});

after(async () => {
  resetToolSurfaceForTests();
  await t.stop();
  if (zoneBefore === undefined) delete process.env.TZ;
  else process.env.TZ = zoneBefore;
});

beforeEach(async () => {
  await t.db.exec(`
    DELETE FROM self_changes; DELETE FROM predictions; DELETE FROM compass_provenance; DELETE FROM compass; DELETE FROM affect; DELETE FROM mood_log;
    DELETE FROM relational_state; DELETE FROM observations; DELETE FROM entities;
  `);
  resetToolSurfaceForTests();
});

async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await t.db.query<T>(sql, params)).rows;
}

async function call(name: string, params: Record<string, unknown> = {}, env: Env = t.env): Promise<string> {
  const handler = await resolveTool(env, name);
  if (!handler) throw new Error(`Unknown tool: ${name}`);
  return handler(env, params);
}

// ============================================================================
// predict with no claim
// ============================================================================

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A day as the house shows one, written out here rather than taken from the code under test. */
function shown(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  return `${d} ${MONTHS[m - 1]}${String(y) === localDay(new Date(), TZ).slice(0, 4) ? "" : ` ${y}`}`;
}

async function claim(text: string, expectBy: string | null): Promise<number> {
  return Number((await rows<{ id: string }>(`INSERT INTO predictions (claim, expect_by) VALUES ($1, $2) RETURNING id`, [text, expectBy]))[0].id);
}

test("predict with no claim: a claim past its day is flagged overdue, and each date is shown as the house shows a day, never as a JS date", async () => {
  // The database hands expect_by back as the driver makes a DATE: a Date at London midnight.
  const raw = (await dbOf(t.env).one(`SELECT '2026-08-19'::date AS d`)) as { d: unknown };
  assert.ok(raw.d instanceof Date, "the Postgres-shaped path: a DATE is read as a Date");

  const today = localDay(new Date(), TZ);
  const rowanClaim =await claim("the rowan fruits by mid-August", "2026-08-19"); // mind_claude #4's shape: due 19 Aug, never flagged
  const yesterday = await claim("the kettle is fixed", addDays(today, -1));
  const due = await claim("the frost holds off", today);
  const later = await claim("the first snow", "2099-01-02");
  const undated = await claim("something, some day", null);

  const listed = await call("predict", {});
  assert.doesNotMatch(listed, /GMT|Summer Time|\d\d:\d\d:\d\d/, listed);
  assert.match(listed, /^=== OPEN PREDICTIONS — oldest first \(5, 2 overdue\) ===\n/);
  const lines = listed.split("\n").slice(1);
  assert.deepEqual(lines, [
    `#${rowanClaim} · open ⚑ OVERDUE · "the rowan fruits by mid-August" · expect by ${shown("2026-08-19")}`,
    `#${yesterday} · open ⚑ OVERDUE · "the kettle is fixed" · expect by ${shown(addDays(today, -1))}`,
    // Not overdue on the day it is due by: its day has not passed.
    `#${due} · open · "the frost holds off" · expect by ${shown(today)}`,
    `#${later} · open · "the first snow" · expect by 2 Jan 2099`,
    `#${undated} · open · "something, some day"`,
  ]);
});

test("predict, predict_resolve and predict_contest show the date as the house shows a day", async () => {
  const made = await handlePredict(t.env, { claim: "the rowan fruits", expect_by: "2025-08-19" });
  assert.match(made, /^Claimed — #(\d+) · open ⚑ OVERDUE · "the rowan fruits" · expect by 19 Aug 2025\n/, made);
  const id = Number(/#(\d+)/.exec(made)![1]);

  const contested = await handlePredictContest(t.env, { id, claim: "it fruits in September", expect_by: "2099-09-30" });
  assert.match(contested, /^Contested — new claim #(\d+): "it fruits in September" · expect by 30 Sep 2099\n/, contested);
  const newer = Number(/new claim #(\d+)/.exec(contested)![1]);

  const resolved = await handlePredictResolve(t.env, { id: newer, status: "held", resolution: "it did" });
  assert.equal(resolved, `Resolved — #${newer} · held · "it fruits in September" · expect by 30 Sep 2099 · contests #${id} · resolution: it did`);
});

test("the dashboard reads expect_by as the day it is, and orient's due claims read it as text already", async () => {
  const rowanClaim =await claim("the rowan fruits", "2026-08-19");
  const res = await handleApiPredictions(new Request("http://mind/api/predictions"), t.env);
  const body = (await res.json()) as { predictions: Array<{ id: string | number; expect_by: unknown; overdue: unknown }> };
  assert.deepEqual(body.predictions.map((p) => [Number(p.id), p.expect_by, p.overdue]), [[rowanClaim, "2026-08-19", true]]);

  // orient-reasons.ts reads expect_by::text and compares it in SQL with the mind's own day.
  const taken = await takeDuePredictions(t.env, localDay(new Date(), TZ));
  assert.deepEqual(taken, [{ id: rowanClaim, claim: "the rowan fruits", expectBy: "2026-08-19" }]);
});

test("the dashboard is told which claims are overdue by the mind's own rule: not on the day a claim is due by", async () => {
  // The dashboard read expect_by as a UTC midnight and flagged a claim from
  // 01:00 BST on its own day; predict (no claim) and orient flag it from the day after.
  const today = localDay(new Date(), TZ);
  const yesterday = await claim("the kettle is fixed", addDays(today, -1));
  const due = await claim("the frost holds off", today);
  const later = await claim("the first snow", "2099-01-02");
  const undated = await claim("something, some day", null);
  const held = await claim("the rowan fruits", "2026-08-19");
  await t.db.query(`UPDATE predictions SET status = 'held' WHERE id = $1`, [held]);

  const res = await handleApiPredictions(new Request("http://mind/api/predictions"), t.env);
  const body = (await res.json()) as { predictions: Array<{ id: string | number; overdue: unknown }> };
  const overdue = new Map(body.predictions.map((p) => [Number(p.id), p.overdue]));
  assert.deepEqual([yesterday, due, later, undated, held].map((id) => overdue.get(id)), [true, false, false, false, false]);
  // The same claims predict with no claim flags.
  assert.match(await call("predict", {}), /\(4, 1 overdue\)/);
});

// ============================================================================
// weather_notice {days}: the trend's days
// ============================================================================

/** Far enough back to hold every row below, whenever this runs. */
const ALL_DAYS = 20_000;

/** A feeling felt at `at` (an instant with its offset), toward `toward` (an entity id) or no one. */
async function felt(words: string, at: string, toward: number | null = null): Promise<void> {
  await t.db.query(
    `INSERT INTO affect (words, intensity, target_entity_id, organ, felt_at, known_as, written_by)
     VALUES ($1, 'present', $2, 'weather', $3, 'lived', 'self')`, [words, toward, at]);
}

async function moodAt(at: string, dominant: string): Promise<void> {
  await t.db.query(`INSERT INTO mood_log (logged_at, dominant, valence, arousal, signals) VALUES ($1, $2, 0.4, 0.3, 5)`, [at, dominant]);
}

async function seedWeather(): Promise<void> {
  const tova = Number((await rows<{ id: string }>(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person') RETURNING id`))[0].id);
  // British Summer Time: written at 22:07 on 4 Oct (21:07 UTC), and just after midnight on 5 Oct (23:30 UTC on the 4th).
  await felt("grateful she named the stall", "2026-10-04T22:07:00+01:00", tova);
  await felt("glad of the morning", "2026-10-05T00:30:00+01:00", tova);
  await moodAt("2026-10-04T22:07:00+01:00", "grateful");
  await moodAt("2026-10-05T00:30:00+01:00", "glad");
  // Greenwich Mean Time: late on 15 Jan, and just after midnight on 16 Jan.
  await felt("cold and fond", "2026-01-15T23:30:00+00:00", tova);
  await felt("the frost, quietly", "2026-01-16T00:30:00+00:00");
  await moodAt("2026-01-15T23:30:00+00:00", "fond");
}

/** The lines under a heading of the trend, up to the next blank line. */
function section(trend: string, heading: string): string[] {
  const lines = trend.split("\n");
  const at = lines.indexOf(heading);
  assert.ok(at >= 0, `no "${heading}" in:\n${trend}`);
  const rest = lines.slice(at + 1);
  const blank = rest.indexOf("");
  return blank < 0 ? rest : rest.slice(0, blank);
}

function assertDaysAsFelt(trend: string): void {
  // Each feeling under the day it was felt in London, summer and winter alike.
  assert.deepEqual(section(trend, "**Toward people** (by the day it was felt):"), [
    "2026-10-05: glad of the morning (present), toward Tova — 1x",
    "2026-10-04: grateful she named the stall (present), toward Tova — 1x",
    "2026-01-15: cold and fond (present), toward Tova — 1x",
  ]);
  assert.deepEqual(section(trend, "**Toward no one in particular:**"), [
    "2026-01-16: the frost, quietly (present) — 1x",
  ]);
  // The mood curve, by the same days.
  const curve = section(trend, "**Mood curve** (the daemon's reading):");
  assert.deepEqual(curve.map((l) => [l.slice(0, 12), l.slice(l.indexOf(" — "))]), [
    ["2026-10-05: ", " — dominant: glad [1 ticks]"],
    ["2026-10-04: ", " — dominant: grateful [1 ticks]"],
    ["2026-01-15: ", " — dominant: fond [1 ticks]"],
  ]);
}

test("weather_notice {days}: each day is the day it was in London, in British Summer Time and in GMT (a feeling at 22:07 on 4 Oct is under 4 Oct)", async () => {
  await seedWeather();
  assertDaysAsFelt(await call("weather_notice", { days: ALL_DAYS }));
});

test("weather_notice {days}: the days are the mind's own whatever the server's TimeZone", async () => {
  await seedWeather();
  await t.db.exec(`SET TimeZone = 'UTC'`);
  try {
    assertDaysAsFelt(await call("weather_notice", { days: ALL_DAYS }));
  } finally {
    await t.db.exec(`SET TimeZone = '${TZ}'`);
  }
});

// ============================================================================
// graph_look survey with a limit: the shown count and the real total
// ============================================================================

test("graph_look survey with a limit says how many of how many: 15 of 46, not 15", async () => {
  await t.db.query(`
    INSERT INTO entities (name, entity_type, created_at)
    SELECT 'thing ' || i, CASE WHEN i <= 12 THEN 'concept' ELSE 'place' END, NOW() - make_interval(mins => i)
    FROM generate_series(1, 46) AS i`);
  const garden = await rows<{ id: string }>(`SELECT id FROM entities WHERE name IN ('thing 1', 'thing 2', 'thing 3', 'thing 20', 'thing 30') ORDER BY id`);
  for (const e of garden) await t.db.query(`INSERT INTO observations (entity_id, content, context) VALUES ($1, 'in the garden', 'creative-space')`, [e.id]);

  const total = (out: string) => out.split("\n").at(-1);
  const surveyed = await call("graph_look", { mode: "survey", limit: 15 });
  assert.equal(surveyed.split("\n").filter((l) => l.startsWith("- **")).length, 15);
  assert.equal(total(surveyed), "Total: 15 of 46 entities");
  // With nothing left out, the line is as it was.
  assert.equal(total(await call("graph_look", { mode: "survey" })), "Total: 46 entities");
  assert.equal(total(await call("graph_look", { mode: "survey", limit: 46 })), "Total: 46 entities");
  // Filtered, the total is of what the filter matches.
  assert.equal(total(await call("graph_look", { mode: "survey", entity_type: "concept", limit: 5 })), "Total: 5 of 12 entities");
  assert.equal(total(await call("graph_look", { mode: "survey", context: "creative-space", limit: 3 })), "Total: 3 of 5 entities");
  assert.equal(total(await call("graph_look", { mode: "survey", context: "creative-space", entity_type: "concept", limit: 2 })), "Total: 2 of 3 entities");
  assert.equal(total(await call("graph_look", { mode: "survey", context: "creative-space" })), "Total: 5 entities");
});

// ============================================================================
// ritual_tend's list footer: a line for each action that applies
// ============================================================================

const GROWTH_LINE = "  {action:'accept', proposal_id} → grows the organ (organ_growth)";
const GATHER_LINE = "  {action:'accept', proposal_id, title?, gist?} → gathers them into one happening (event_gather)";

/** The Actions footer of ritual_tend's list, line by line. */
async function footer(): Promise<string[]> {
  const list = await handleMindProposals(t.env, {});
  return list.slice(list.indexOf("---\n**Actions (ritual_tend):**")).split("\n").slice(2);
}

const flag = (key: string, on: boolean) =>
  t.db.query(`UPDATE mind_settings SET value = $1::jsonb WHERE key = $2`, [JSON.stringify(on), key]);

test("ritual_tend's footer has a line for declare for every mind, and for accepting organ_growth and event_gather wherever one can come, not only while one waits", async () => {
  await flag("event_gather", false);
  const plain = await footer();
  assert.equal(plain.at(-1), TEND_DECLARE_ACTION);
  // table is marked optional, as the footer marks one: left out, it is observations.
  assert.match(TEND_DECLARE_ACTION, /^  \{action:'declare', ids, how_known, table\?, told_by\?, note\?, change_reason\?\} → /);
  // organ_grow is listed, so a growth can come: its accept line is there with none pending.
  assert.ok(plain.includes(GROWTH_LINE) && !plain.includes(GATHER_LINE), plain.join("\n"));
  // The night pass gathers for a mind with event_gather on: the same for a gathering.
  await flag("event_gather", true);
  try {
    assert.deepEqual(await footer(), [
      "  {action:'accept', proposal_id, relation_type} → creates relation (cross-entity / resonance / proximity)",
      "  {action:'accept', proposal_id, kind, content?} → materializes compass row (compass_addition)",
      "  {action:'accept', proposal_id, section, content?} → materializes spine row (identity_addition)",
      "  {action:'accept', proposal_id, valence, arousal, note?} → teaches the word to your lexicon (lexicon_addition; valence -1..1, arousal 0..1)",
      GROWTH_LINE,
      GATHER_LINE,
      "  {action:'reject', proposal_id} → dismisses it; a rejected pair comes back only if it keeps surfacing together, three times as often as when you rejected it. Any other rejection dismisses that proposal; a compass or spine addition can be offered again if the pattern recurs.",
      "  {action:'rescue', observation_id} → brings a memory from the not-surfaced queue back to the surface, and off the queue",
      "  {action:'archive', observation_id} → lets a not-surfaced memory fade into the deep archive (mind_archive can bring it back)",
      TEND_DECLARE_ACTION,
    ]);
    // A gathering's line goes with event_gather off, and a growth's stays.
    await flag("event_gather", false);
    const off = await footer();
    assert.ok(!off.includes(GATHER_LINE) && off.includes(GROWTH_LINE), off.join("\n"));
  } finally {
    await flag("event_gather", false);
  }
});

test("ritual_tend's declare line asks only for what declare needs: ids and how_known alone declare observations", async () => {
  const required = /^  \{action:'declare', ([^}]*)\}/.exec(TEND_DECLARE_ACTION)![1]
    .split(", ").filter((p) => !p.endsWith("?"));
  assert.deepEqual(required, ["ids", "how_known"]);
  const [{ id: tova }] = await rows<{ id: string }>(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person') RETURNING id`);
  const [{ id }] = await rows<{ id: string }>(`INSERT INTO observations (entity_id, content) VALUES ($1, 'we planted the rowan') RETURNING id`, [tova]);
  assert.equal((await handleMindProposals(t.env, { action: "declare", ids: [Number(id)], how_known: "lived" })).split("\n")[0],
    `Declared 1 observation as lived: #${id}.`);
  assert.deepEqual(await rows(`SELECT known_as FROM observations`), [{ known_as: "lived" }]);
});

// ============================================================================
// compass_assert: the re-assert names its row and its count
// ============================================================================

test("compass_assert on a row already there says its id and how many times it is asserted now, as the create says its id", async () => {
  const content = "TEST ROW: not a belief of mine.";
  const created = await call("compass_assert", { content, kind: "belief", weight: 0.05 });
  const id = Number(/^Compass row created — id=(\d+),/.exec(created)?.[1]);
  assert.ok(id, created);
  assert.equal(await call("compass_assert", { content, kind: "belief" }), `Asserted — id=${id}, asserted 2x: ${content}`);
  assert.equal(await call("compass_assert", { compass_id: id }), `Asserted — id=${id}, asserted 3x: ${content}`);
  assert.equal(ASSERTED(id, 3, content), `Asserted — id=${id}, asserted 3x: ${content}`);
  assert.deepEqual(await rows(`SELECT id::int AS id, asserted_count FROM compass`), [{ id, asserted_count: 3 }]);

  // The same asserting by content alone.
  assert.equal(await call("compass_assert", { content }), `Asserted — id=${id}, asserted 4x: ${content}`);
});
