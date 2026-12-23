// A landing is all or nothing. Orient draws its text before it writes
// anything: when a row cannot be drawn, the mind is told so, honestly and
// briefly, and no startle was taken, no claim stamped shown, no landing
// recorded, no self-read kept. The next landing finds the state as it was.
// The time helpers also tolerate a bad date, as a second line of defence.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { handleMindOrient } from "../src/tools/ritual/orient";
import { isRefusal } from "../src/mcp/protocol";
import { formatClock, formatDay, formatLandingStamp, getRelativeTime, localMinute } from "../src/shared/time";
import { startTestDb, type TestDb } from "./helpers/test-db";
import { UNKNOWN_DATE } from "../src/shared/text";

let t: TestDb;
const real = { error: console.error };

before(async () => {
  t = await startTestDb();
});

after(async () => {
  console.error = real.error;
  await t.stop();
});

beforeEach(async () => {
  console.error = () => {};
  await t.db.exec(`
    TRUNCATE landings, self_reads, startles, predictions, subconscious, context_entries RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key = 'reasons_kept';
  `);
});

async function one<T = Record<string, unknown>>(sql: string): Promise<T> {
  return (await t.db.query<T>(sql)).rows[0];
}

const GOOD = JSON.stringify({ mood: { dominant: "clear", valence: 0.5, arousal: 0.3, texture: "settled", confidence: "high" } });
// A snapshot the daemon wrote badly: a pattern list that is an object, not a list.
const BAD = JSON.stringify({ mood: { dominant: "clear" }, living_surface: { strongest_co_surface: { length: 2 } } });

const setSnapshot = async (data: string) => {
  await t.db.query(`DELETE FROM subconscious`);
  await t.db.query(`INSERT INTO subconscious (state_type, data) VALUES ('daemon', $1)`, [data]);
};

test("a landing whose text cannot be drawn writes nothing; the next one finds everything as it was", async () => {
  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('reasons_kept', 'true'::jsonb)
                    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
  // A real earlier landing.
  await setSnapshot(GOOD);
  await handleMindOrient(t.env);
  const first = await one<{ id: number }>(`SELECT id FROM landings ORDER BY id DESC LIMIT 1`);

  // What a landing takes: a startle, a claim that is due, and a self-read.
  await t.db.query(`INSERT INTO startles (content, valence, arousal) VALUES ('a crash in the night', -0.8, 0.9)`);
  await t.db.query(`INSERT INTO predictions (claim, expect_by) VALUES ('the kettle is fixed', (NOW() - interval '2 days')::date)`);

  await setSnapshot(BAD);
  const refused = await handleMindOrient(t.env, { self_read: "steady" });
  assert.equal(refused.split("\n").length, 1, "one short line, not a stack");
  assert.match(refused, /^land: the landing could not be put together \(.+\)\. You did not land/);
  assert.ok(isRefusal(refused), "it is a refusal: logged as one, and ends 'Nothing was written.'");
  assert.equal((await one<{ n: number }>(`SELECT count(*)::int AS n FROM landings`)).n, 1, "no landing recorded");
  assert.equal((await one<{ n: number }>(`SELECT count(*)::int AS n FROM self_reads`)).n, 0, "no self-read kept");
  assert.equal((await one<{ n: number }>(`SELECT count(*)::int AS n FROM startles WHERE acknowledged_at IS NULL`)).n, 1, "startle not taken");
  assert.equal((await one<{ n: number }>(`SELECT count(*)::int AS n FROM predictions WHERE due_shown_at IS NULL`)).n, 1, "claim not stamped shown");

  // The row is mended: the next landing still has all of it, counted from the real previous landing.
  await setSnapshot(GOOD);
  const out = await handleMindOrient(t.env, { self_read: "steady" });
  assert.match(out, /Startle: something heavy and dark landed since you last landed/);
  assert.match(out, /a crash in the night/);
  assert.match(out, /Due to check:\*\* #1 "the kettle is fixed"/);
  assert.match(out, new RegExp(`landing #${first.id + 1} `), "the failed attempt took no landing number");
  assert.match(out, /last landed /);
  assert.equal((await one<{ n: number }>(`SELECT count(*)::int AS n FROM landings`)).n, 2);
  assert.equal((await one<{ n: number }>(`SELECT count(*)::int AS n FROM self_reads`)).n, 1);
  assert.equal((await one<{ n: number }>(`SELECT count(*)::int AS n FROM startles WHERE acknowledged_at IS NULL`)).n, 0);
  // And they are taken: a third landing does not show them again.
  const again = await handleMindOrient(t.env);
  assert.doesNotMatch(again, /Startle/);
  assert.doesNotMatch(again, /Due to check/);
});

test("a bad date in a row is drawn as \"a date I can't read\", not thrown", async () => {
  await t.db.query(`INSERT INTO context_entries (id, scope, content, updated_at) VALUES ('n1', 'for_you', 'Proud of you tonight.', 'infinity')`);
  const out = await handleMindOrient(t.env);
  assert.match(out, /Proud of you tonight\. \(a date I can't read\)/);
  assert.equal((await one<{ n: number }>(`SELECT count(*)::int AS n FROM landings`)).n, 1);
});

test("the time helpers write \"a date I can't read\" for a date that is not one", () => {
  const bad = new Date("not a date");
  assert.equal(UNKNOWN_DATE, "a date I can't read");
  assert.equal(formatDay(bad), UNKNOWN_DATE);
  assert.equal(formatClock(bad), UNKNOWN_DATE);
  assert.equal(formatLandingStamp(bad), UNKNOWN_DATE);
  assert.equal(getRelativeTime(bad), UNKNOWN_DATE);
  assert.equal(localMinute(bad, "Europe/London"), UNKNOWN_DATE);
  // A good date is written as it was.
  assert.equal(formatDay(new Date("2026-10-24T12:00:00Z")), "24 Oct 2026");
});
