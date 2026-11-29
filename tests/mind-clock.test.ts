// The tools speak the mind's clock (round 2 plan, phase 5, fix 17; cross-system X4, writes #7 and #11, daemon L2 and L5,
// reads L1, 29 Nov 2026). formatDay, formatClock, formatLandingStamp and houseDay took the house's zone, London, whatever
// the mind's; a journal's date was the UTC day; a thread line, an event offer's title and the dormancy line were the
// house's or UTC days; episode_recall filed a memory under its UTC day; a bare time was read as UTC. Each now follows the
// mind's zone (MIND_TIMEZONE), and a calendar date stays the date it names. These invert the audit's probes X4, R2-J1
// and R7. Names are invented.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { dbOf } from "../src/db";
import { mcpToolHandlers } from "../src/mcp/registry";
import { mcpContext } from "../src/memory/context";
import { journalEntryDate } from "../src/memory/journals";
import { appendToThread } from "../src/memory/threads";
import { resolvePart, whenPart } from "../src/memory/when";
import { dormancyLine, livedDaysLine, type Dormancy } from "../src/daemon/dormancy";
import { runEventGather } from "../src/daemon/event-gather";
import type { LivedClock } from "../src/daemon/lived-days";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import {
  clockZone, formatCalendarDay, formatClock, formatDay, formatLandingStamp, houseDay, localDay, withMindClock,
} from "../src/shared/time";
import { handleEpisodeRecall } from "../src/tools/episode/recall";
import { inDateRange } from "../src/tools/mind/search";
import type { Env } from "../src/types";
import { vectorUpsert } from "../src/vectors";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";

const NEW_YORK = "America/New_York";
// 23:30 on 1 July in New York; 04:30 on 2 July in London.
const LATE = new Date("2026-07-02T03:30:00Z");

const unit = (): number[] => Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0));
let t: TestDb;
let restore: () => void;
const ny = (): Env => ({ ...t.env, MIND_TIMEZONE: NEW_YORK }) as Env;
const london = (): Env => ({ ...t.env, MIND_TIMEZONE: "Europe/London" }) as Env;

before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
  restore = setEmbedderForTests(async () => unit());
});
after(async () => { restore(); await t.stop(); });
beforeEach(async () => {
  await t.db.exec(`TRUNCATE observations, journals, entities, embeddings, events, threads, daemon_proposals RESTART IDENTITY CASCADE`);
  await allowExternalFlowsForTests(t, "external_embedding");
});

async function entity(name: string): Promise<number> {
  return (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, 'person') RETURNING id`, [name])).rows[0].id;
}

test("X4: the clock helpers speak the mind's zone, and the house's only outside a mind's call", () => {
  const now = new Date("2026-07-02T12:00:00Z");
  const said = withMindClock({ MIND_TIMEZONE: NEW_YORK }, () =>
    [clockZone(), formatDay(LATE), formatClock(LATE, now), formatLandingStamp(LATE), houseDay(LATE)]);
  assert.deepEqual(said, [NEW_YORK, "1 Jul 2026", "1 Jul 23:30", "Wed 1 Jul, 23:30", "2026-07-01"]);
  // Outside a mind's call (a script), the house's, as before.
  assert.deepEqual([clockZone(), formatDay(LATE), houseDay(LATE)], ["Europe/London", "2 Jul 2026", "2026-07-02"]);
  // A zone given wins; a calendar date is never moved by one.
  assert.equal(formatDay(LATE, "Asia/Tokyo"), "2 Jul 2026");
  assert.equal(withMindClock({ MIND_TIMEZONE: NEW_YORK }, () => formatCalendarDay("2026-07-01", now)), "1 Jul");
  // An unknown zone is the house's, loudly, never a failed call.
  assert.equal(withMindClock({ MIND_TIMEZONE: "Mars/Olympus" }, () => clockZone()), "Europe/London");
});

test("X4 through the tools: episode_record reads a bare time in the mind's zone and says it there; a date stays its date", async () => {
  // Rule 5: "23:30" from a New York mind is 23:30 there, not 23:30 UTC.
  const reply = await mcpToolHandlers.episode_record(ny(), { title: "A late swim", when: "2026-07-01T23:30" });
  assert.match(reply, /A late swim \(1 Jul 2026 23:30\)/, reply);
  const kept = (await t.db.query<{ happened_at: Date; tz: string | null }>(`SELECT happened_at, tz FROM events ORDER BY id DESC LIMIT 1`)).rows[0];
  assert.equal(kept.happened_at.toISOString(), LATE.toISOString());

  // A day is the date it names, wherever the mind is.
  const day = await mcpToolHandlers.episode_record(ny(), { title: "The fair", when: "2026-07-01" });
  assert.match(day, /The fair \(1 Jul 2026\)/, day);
  const dayKept = (await t.db.query<{ happened_at: Date }>(`SELECT happened_at FROM events ORDER BY id DESC LIMIT 1`)).rows[0];
  assert.equal(dayKept.happened_at.toISOString(), "2026-07-01T00:00:00.000Z");

  // A London mind in summer: "14:30" is kept as 13:30 UTC, where it was kept as 14:30 UTC and said as 15:30.
  const at = await resolvePart(london(), whenPart("2026-07-01T14:30")!, null);
  assert.equal(at.toISOString(), "2026-07-01T13:30:00.000Z");
  assert.equal((await resolvePart(london(), whenPart("2026-07-01T14:30Z")!, null)).toISOString(), "2026-07-01T14:30:00.000Z", "an offset given is kept");
});

test("X4 through the tools: mind_search dates and filters by the mind's days", async () => {
  const wren = await entity("Wren");
  const add = async (content: string, happened: string, precision: string): Promise<number> => {
    const id = (await t.db.query<{ id: number }>(
      `INSERT INTO observations (entity_id, content, weight, added_at, happened_at, happened_precision) VALUES ($1, $2, 'medium', NOW() - interval '2 days', $3, $4) RETURNING id`,
      [wren, content, happened, precision])).rows[0].id;
    await vectorUpsert(dbOf(t.env), [{ id: `obs-${wren}-${id}`, values: unit(), model: WORKERS_EMBEDDING_MODEL, metadata: { source: "observation", entity: "Wren", content } }]);
    return id;
  };
  await add("the late swim in the lake", LATE.toISOString(), "minute");
  await add("the lake fair", "2026-07-01T00:00:00Z", "day");
  const out = await mcpToolHandlers.mind_search(ny(), { query: "lake", date_from: "2026-07-01", date_to: "2026-07-01" });
  assert.match(out, /the late swim in the lake/, out);
  assert.match(out, /the lake fair/, out);
  assert.match(out, /1 Jul 2026 23:30/, out);
  assert.doesNotMatch(out, /2 Jul 2026/, out);

  // The filter itself: a moment's day is the mind's, a date's is the date.
  withMindClock({ MIND_TIMEZONE: NEW_YORK }, () => {
    assert.ok(inDateRange({ at: LATE, until: null, precision: "minute" }, null, "2026-07-01", "2026-07-01"));
    assert.ok(!inDateRange({ at: LATE, until: null, precision: "minute" }, null, "2026-07-02", undefined));
    assert.ok(inDateRange({ at: new Date("2026-07-01T00:00:00Z"), until: null, precision: "day" }, null, "2026-07-01", "2026-07-01"),
      "a date is never 30 June in New York");
  });
});

test("reads L1 (probe R7): episode_recall files a memory under the mind's day, as mind_search does", async () => {
  const wren = await entity("Wren");
  // 00:30 BST on 16 Jun 2026 is 23:30 UTC on 15 Jun. For a London mind it happened on the 16th.
  const id = (await t.db.query<{ id: number }>(
    `INSERT INTO observations (entity_id, content, weight, added_at, happened_at, happened_precision) VALUES ($1, 'the midnight swim', 'medium', NOW() - interval '2 days', '2026-06-15T23:30:00Z', 'minute') RETURNING id`,
    [wren])).rows[0].id;
  await vectorUpsert(dbOf(t.env), [{ id: `obs-${wren}-${id}`, values: unit(), model: WORKERS_EMBEDDING_MODEL, metadata: { source: "observation", entity: "Wren", content: "the midnight swim" } }]);
  const recall = await handleEpisodeRecall(london(), { query: "swim", start_date: "2026-06-16", end_date: "2026-06-16" });
  assert.match(recall, /midnight swim/, recall);
  assert.doesNotMatch(await handleEpisodeRecall(london(), { query: "swim", start_date: "2026-06-15", end_date: "2026-06-15" }), /midnight swim/);
  // In New York the same moment is the evening of the 15th.
  assert.match(await handleEpisodeRecall(ny(), { query: "swim", start_date: "2026-06-15", end_date: "2026-06-15" }), /midnight swim/);
});

test("writes #7 (probe R2-J1): a journal is dated the mind's day", () => {
  assert.equal(journalEntryDate({ MIND_TIMEZONE: "Europe/London" }, new Date("2026-07-01T23:30:00Z")), "2026-07-02", "00:30 on 2 July in London");
  assert.equal(journalEntryDate({ MIND_TIMEZONE: NEW_YORK }, LATE), "2026-07-01", "23:30 on 1 July in New York");
});

test("writes #11: a thread's line is dated the mind's day", async (c) => {
  await t.db.query(`INSERT INTO threads (id, content, status, priority, thread_type) VALUES ('thread-1', 'mend the fence', 'active', 'medium', 'intention')`);
  c.mock.timers.enable({ apis: ["Date"], now: LATE });
  await appendToThread(ny(), mcpContext(), "thread-1", "bought the wire");
  c.mock.timers.reset();
  const content = (await t.db.query<{ content: string }>(`SELECT content FROM threads WHERE id = 'thread-1'`)).rows[0].content;
  assert.match(content, /\n\[2026-07-01\] bought the wire$/, content);
});

test("daemon L5: an event offer's reason and title are the mind's day and time", async () => {
  const wren = await entity("Wren");
  await t.db.exec(`INSERT INTO mind_settings (key, value) VALUES ('event_gather', 'true'::jsonb) ON CONFLICT (key) DO UPDATE SET value = 'true'::jsonb`);
  for (const [i, content] of ["the boat", "the oars", "the far bank"].entries()) {
    await t.db.query(`INSERT INTO observations (entity_id, content, added_at, context) VALUES ($1, $2, $3, 'episodic')`,
      [wren, content, new Date(LATE.getTime() + i * 100).toISOString()]);
  }
  assert.deepEqual(await runEventGather(ny()), { proposed: 1 });
  const p = (await t.db.query<{ reason: string; detail: { title: string } }>(`SELECT reason, detail FROM daemon_proposals WHERE proposal_type = 'event_gather'`)).rows[0];
  assert.equal(p.detail.title, "Wren, 1 Jul 2026");
  assert.match(p.reason, /1 Jul 2026 23:30/, p.reason);
});

test("daemon L2: the dormancy line's day is the mind's, and lived days are said, not taken for dormancy's pauses", () => {
  const now = new Date("2026-07-03T12:00:00Z");
  const d: Dormancy = {
    enabled: true, now, lastToolUse: new Date("2026-07-01T23:30:00Z"), dormant: false, dormantSince: null, lastGap: null,
    spans: [{ from: new Date("2026-06-01T00:00:00Z"), to: new Date("2026-06-09T00:00:00Z") }],
  };
  const line = dormancyLine(d, "Europe/London");
  assert.match(line, /last tool use 2026-07-02\)/, "00:30 on 2 July in London");
  assert.match(line, /forgetting clocks paused 8 days in all/);
  // With lived days on, dormancy's spans are not the forgetting clock: the line does not say they are.
  assert.doesNotMatch(dormancyLine(d, "Europe/London", true), /forgetting clocks paused/);
  const lived: LivedClock = {
    now, indexed: true, tz: "Europe/London", livedDays: 12, firstLived: "2026-06-10", lastLived: "2026-07-02",
    spans: [{ from: new Date("2026-06-11T00:00:00Z"), to: new Date("2026-06-14T00:00:00Z") }],
  };
  assert.match(livedDaysLine(lived), /^Lived days: {5}on; .*12 days from 2026-06-10 to 2026-07-02, clocks paused 3 days in all/);
});

test("mind_health says the lived-day clock when the mind chose it, and dates its report on the mind's day", async () => {
  const report = async (env: Env) => mcpToolHandlers.mind_health(env, {});
  const off = await report(ny());
  assert.doesNotMatch(off, /Lived days:/, "off: no line");
  assert.match(off, new RegExp(`MIND HEALTH \u2014 ${localDay(new Date(), NEW_YORK)}\n`));
  await t.db.exec(`INSERT INTO mind_settings (key, value) VALUES ('lived_days', 'true'::jsonb) ON CONFLICT (key) DO UPDATE SET value = 'true'::jsonb`);
  try {
    assert.match(await report(ny()), /\n {2}Lived days: {5}on; /);
  } finally {
    await t.db.exec(`DELETE FROM mind_settings WHERE key = 'lived_days'`);
  }
});
