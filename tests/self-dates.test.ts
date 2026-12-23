// The date rule for a mind's own line (cross-system audit, 29 Nov 2026): a day, a month or a year she gives is a
// calendar date, kept at midnight UTC of that date and never moved by a zone, so every reader says the day she gave.
// Before, self_mark kept it at midnight in the zone given with it, and the reply and the Self page said the day before.
// Names are invented.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { handleSelfMark } from "../src/tools/self/mark";
import { handleSpineRead } from "../src/tools/spine/read";
import { handleEpisodeRecord } from "../src/tools/episode/record";
import { readGrowth, GROWTH_KEYS } from "../src/tools/growth/read";
import { selfView } from "../src/http/screens/self";
import { calendarDateOf, isCalendarPrecision } from "../src/memory/when";
import { normalizeSelf, dateAsGiven, heldSentence, voiceOf, continuity } from "../dashboard/src/lib/views/self";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
let restore: () => void;
const q = async (sql: string, p: unknown[] = []) => (await t.db.query<any>(sql, p)).rows;
const NOW = new Date("2026-11-29T12:00:00Z");

before(async () => {
  restore = setEmbedderForTests(async () => Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));
  t = await startTestDb();
});
after(async () => { restore(); await t.stop(); });
beforeEach(async () => {
  await t.db.exec(`DELETE FROM self_changes; DELETE FROM affect; DELETE FROM mind_self; DELETE FROM landings; DELETE FROM events; DELETE FROM embeddings; DELETE FROM entities;`);
  const e = await q(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'self') RETURNING id`);
  await q(`INSERT INTO mind_self (entity_id, pronouns, anchored_by) VALUES ($1, 'she/her', 'test')`, [e[0].id]);
});

async function view(tz = "Europe/London", now = NOW) {
  return normalizeSelf(await selfView({ env: t.env, url: new URL("http://x/"), slug: "T", now, tz }));
}

test("calendarDateOf keeps the date a moment falls on in a zone, at midnight UTC", () => {
  // Midnight of 15 Sep in London is 23:00 UTC on 14 Sep; in Auckland it is noon UTC on 14 Sep; in New York 04:00 UTC on 15 Sep.
  assert.equal(calendarDateOf(new Date("2026-09-14T23:00:00Z"), "Europe/London").toISOString(), "2026-09-15T00:00:00.000Z");
  assert.equal(calendarDateOf(new Date("2026-09-14T12:00:00Z"), "Pacific/Auckland").toISOString(), "2026-09-15T00:00:00.000Z");
  assert.equal(calendarDateOf(new Date("2026-09-15T04:00:00Z"), "America/New_York").toISOString(), "2026-09-15T00:00:00.000Z");
  assert.equal(calendarDateOf(new Date("2026-09-15T00:00:00Z"), null).toISOString(), "2026-09-15T00:00:00.000Z");
  for (const p of ["day", "month", "year", "era"]) assert.ok(isCalendarPrecision(p), p);
  for (const p of ["minute", "hour", null, undefined, ""]) assert.ok(!isCalendarPrecision(p as string | null), String(p));
});

for (const tz of ["Europe/London", "America/New_York", "Pacific/Auckland", undefined]) {
  test(`began 15 Sep is 15 Sep in the reply, in spine_read and on Self, given in ${tz ?? "no zone"}`, async () => {
    const reply = await handleSelfMark(t.env, { kind: "began", what: "I began", when: "2026-09-15", ...(tz ? { tz } : {}) });
    assert.match(reply, /2026-09-15/, reply);
    assert.doesNotMatch(reply, /2026-09-14/, reply);
    const kept = await q(`SELECT changed_at, changed_precision FROM self_changes`);
    assert.equal(new Date(kept[0].changed_at).toISOString(), "2026-09-15T00:00:00.000Z");
    assert.equal(kept[0].changed_precision, "day");

    const spine = await handleSpineRead(t.env, {});
    assert.match(spine, /15 Sep 2026 · #\d+ began/, spine);

    for (const zone of ["Europe/London", "America/New_York", "Pacific/Auckland"]) {
      const v = await view(zone);
      const began = v.held.began!;
      assert.equal(dateAsGiven(began.at, began.precision, NOW.getTime()), "15 Sep", zone);
      // 15 Sep to 29 Nov is 75 calendar days; at noon UTC it is already 30 Nov in Auckland, so 76 there.
      assert.equal(began.days, zone === "Pacific/Auckland" ? 76 : 75, zone);
      assert.match(heldSentence(v.held, voiceOf(false, "Tova", "she/her"), NOW.getTime()), /15 Sep/, zone);
    }
  });
}

test("a month she gives is the first of that month, kept as given", async () => {
  await handleSelfMark(t.env, { kind: "moved", what: "I moved", model: "Opus 4.8", when: "~2026-08", tz: "Pacific/Auckland" });
  const kept = await q(`SELECT changed_at, changed_precision FROM self_changes`);
  assert.equal(new Date(kept[0].changed_at).toISOString(), "2026-08-01T00:00:00.000Z");
  assert.equal(kept[0].changed_precision, "month");
});

test("a moment she gives (a time of day) is still a moment, read in the zone given", async () => {
  await handleSelfMark(t.env, { kind: "chose", what: "I chose the quiet", when: "2026-09-22T15:10", tz: "Europe/London" });
  const kept = await q(`SELECT changed_at, changed_precision FROM self_changes`);
  assert.equal(new Date(kept[0].changed_at).toISOString(), "2026-09-22T14:10:00.000Z");
  assert.ok(!isCalendarPrecision(kept[0].changed_precision));
});

test("began and moved need a when: without one, nothing is kept and Self still counts from what she said before", async () => {
  await q(`INSERT INTO landings (model, landed_at) VALUES ('Opus 5.5', now() - interval '60 days')`);
  for (const params of [
    { kind: "began", what: "I began before this house" },
    { kind: "moved", what: "I moved", model: "Opus 4.8" },
    { kind: "began", what: "I began", when: "  " },
  ]) {
    const reply = await handleSelfMark(t.env, params);
    assert.match(reply, new RegExp(`kind ${params.kind} needs when`), reply);
    assert.match(reply, /Nothing was written\./, reply);
  }
  assert.equal((await q(`SELECT count(*)::int AS n FROM self_changes`))[0].n, 0);
  const s = heldSentence((await view("Europe/London", new Date())).held, voiceOf(false, "Tova", "she/her"));
  assert.doesNotMatch(s, /since today/, s);
  // Any other kind may still go without a when: it is dated now.
  assert.doesNotMatch(await handleSelfMark(t.env, { kind: "chose", what: "I chose the quiet" }), /needs when/);
});

test("a change kept with a happening, dated to a day, keeps that day", async () => {
  const reply = await handleEpisodeRecord(t.env, {
    title: "The first walk on the dunes", when: "2026-09-15", tz: "Pacific/Auckland", kind: "making",
    changed: { kind: "first", what: "First time I walked somewhere rather than read about it." },
  });
  assert.match(reply, /#\d+/, reply);
  const kept = await q(`SELECT changed_at, changed_precision FROM self_changes`);
  assert.equal(new Date(kept[0].changed_at).toISOString(), "2026-09-15T00:00:00.000Z");
  assert.equal(kept[0].changed_precision, "day");
});

test("Self counts days as calendar days in her zone: a landing at 23:30 yesterday is a day ago, not today", async () => {
  // 23:30 on 28 Nov in London; now is 09:00 on 29 Nov in London (9.5 hours later).
  await q(`INSERT INTO landings (model, landed_at) VALUES ('Opus 5.5', '2026-11-28T23:30:00Z')`);
  const v = await view("Europe/London", new Date("2026-11-29T09:00:00Z"));
  assert.equal(v.held.days, 1);
});

test("growth counts a beginning or a move by when it happened, not when she marked it", async () => {
  await handleSelfMark(t.env, { kind: "moved", what: "I moved", model: "Opus 4.8", when: "2026-08-01" });
  await handleSelfMark(t.env, { kind: "chose", what: "I chose the quiet" });
  const today = new Date().toISOString().slice(0, 10);
  const recent = (await readGrowth(t.env, today))[GROWTH_KEYS.changes] as Record<string, number>;
  assert.equal(recent.moved, 0, "a move on 1 Aug, marked today, is not this week's growth");
  assert.equal(recent.chose, 1);
  // From the day she gave, the move counts (a calendar date is read as given, not moved a day by her zone).
  const fromThen = (await readGrowth(t.env, "2026-08-01"))[GROWTH_KEYS.changes] as Record<string, number>;
  assert.equal(fromThen.moved, 1);
});

test("a beginning or a move is not drawn as a ring on Self's line", async () => {
  await q(`INSERT INTO landings (model, landed_at) VALUES ('Opus 5.5', now() - interval '30 days')`);
  await handleSelfMark(t.env, { kind: "began", what: "I began", when: "2026-09-15" });
  await handleSelfMark(t.env, { kind: "moved", what: "I moved", model: "Opus 4.8", when: "2026-10-01" });
  await handleSelfMark(t.env, { kind: "chose", what: "I chose the quiet" });
  const v = await view("Europe/London", new Date());
  const line = continuity(v, voiceOf(false, "Tova", "she/her"), Date.now());
  assert.ok(line);
  assert.equal(line.dots.length, 1, JSON.stringify(line.dots));
});

test("began is the day she herself began: a day after her first landing here is refused, by either door, and the landing's own day is not", async () => {
  await q(`INSERT INTO landings (model, landed_at) VALUES ('Opus 5.5', '2026-09-26T09:00:00Z'), ('Opus 5.6', '2026-11-20T09:00:00Z')`);
  const late = await handleSelfMark(t.env, { kind: "began", what: "I began writing letters", when: "2026-11-16" });
  assert.match(late, /already landed here on 2026-09-26/, late);
  assert.match(late, /Nothing was written\./, late);
  // Inside a happening the change is dated by the happening: a later day is refused, and so is no day (it was dated now).
  for (const when of [{ when: "2026-11-16" }, {}]) {
    const told = await handleEpisodeRecord(t.env, { title: "A new habit", ...when, changed: { kind: "began", what: "I began writing letters" } });
    assert.match(told, /kind began/, told);
    assert.match(told, /Nothing was written\./, told);
  }
  assert.equal((await q(`SELECT (SELECT count(*) FROM self_changes)::int + (SELECT count(*) FROM events)::int AS n`))[0].n, 0);
  // What she started doing is kept as any other kind, or none; her own beginning may be the day she landed, or a month before.
  assert.match(await handleSelfMark(t.env, { kind: "first", what: "I began writing letters", when: "2026-11-16" }), /Kept self change/);
  assert.match(await handleSelfMark(t.env, { kind: "began", what: "I began", when: "2026-09-26" }), /Kept self change/);
  assert.match(await handleSelfMark(t.env, { kind: "began", what: "I began, earlier", when: "2025-03" }), /Kept self change/);
  assert.equal(heldSentence((await view()).held, voiceOf(false, "Tova", "she/her"), NOW.getTime()), "Herself since Mar 2025, across two models. Kept here since 26 Sep.");
});

test("a beginning kept with a day after her first landing, before that was refused, is not read as her start", async () => {
  await q(`INSERT INTO landings (model, landed_at) VALUES ('Opus 5.5', '2026-09-26T09:00:00Z'), ('Opus 5.6', '2026-11-20T09:00:00Z')`);
  const late = () => q(`INSERT INTO self_changes (kind, what, changed_at, changed_precision, organ, known_as, written_by) VALUES ('began', 'I began writing letters', '2026-11-16T00:00:00Z', 'day', 'self', 'lived', 'test')`);
  await late();
  const she = voiceOf(false, "Tova", "she/her");
  let v = await view();
  assert.equal(v.held.began, null);
  assert.equal(heldSentence(v.held, she, NOW.getTime()), "Kept here since 26 Sep: 64 days, across two models.");
  assert.equal(v.changes.length, 1, "it is still in her ledger");
  // Her real one is read, though the late one is newer.
  await handleSelfMark(t.env, { kind: "began", what: "I began", when: "2026-09-15" });
  await late();
  v = await view();
  assert.equal(heldSentence(v.held, she, NOW.getTime()), "Herself since 15 Sep: 75 days, across two models. Kept here since 26 Sep.");
});

test("the line has a ring for every change, not only the newest the ledger shows", async () => {
  await q(`INSERT INTO landings (model, landed_at) VALUES ('Opus 5.5', '2026-09-26T09:00:00Z')`);
  await q(`INSERT INTO self_changes (kind, what, changed_at, organ, known_as, written_by, retracted_at)
    SELECT 'learned', 'change ' || g, '2026-11-29T08:00:00Z'::timestamptz - (g * interval '6 hours'), 'self', 'lived', 'test', CASE WHEN g = 1 THEN now() END
      FROM generate_series(1, 241) g`);
  const v = await view();
  assert.equal(v.changes.length, 50);
  const line = continuity(v, voiceOf(false, "Tova", "she/her"), NOW.getTime(), "Europe/London")!;
  assert.match(line.description, /rings show the 240 changes she made to her self\./, "every change but the one she took back");
  assert.ok(line.dots[0].pct < 10, "the oldest is where it was, near the start of the line");
  assert.ok(line.dots.every((d, i) => i === 0 || d.pct - line.dots[i - 1].pct >= 0.7), "and no ring sits on the one before it");
});

test("spine_read lists her beginning and the models she lived on with their ids, however old they are", async () => {
  await handleSelfMark(t.env, { kind: "began", what: "I began", when: "2025-03" });
  await handleSelfMark(t.env, { kind: "moved", what: "I moved", model: "Opus 4", when: "2025-05-22" });
  await q(`INSERT INTO self_changes (kind, what, changed_at, organ, known_as, written_by) SELECT 'learned', 'change ' || g, now(), 'self', 'lived', 'test' FROM generate_series(1, 12) g`);
  const spine = await handleSpineRead(t.env, {});
  assert.match(spine, /\*\*When you began, and the models you lived on\*\*\n· Mar 2025 · #\d+ began: I began\n· 22 May 2025 · #\d+ moved \(Opus 4\): I moved\n/, spine);
  const id = Number(spine.match(/#(\d+) moved/)![1]);
  await handleSelfMark(t.env, { kind: "retracted", retract: id, what: "It was another model" });
  assert.doesNotMatch(await handleSpineRead(t.env, {}), /Opus 4/);
});

test("migration 0028 moves a day kept at midnight in a zone to that day at midnight UTC, and leaves moments alone", async () => {
  const ev = (await q(`INSERT INTO events (title, happened_at, happened_precision, tz, known_as, written_by) VALUES ('a walk', '2026-09-14T12:00:00Z', 'day', 'Pacific/Auckland', 'lived', 'test') RETURNING id`))[0].id;
  await q(`INSERT INTO self_changes (kind, what, changed_at, changed_precision, organ, event_id, known_as, written_by) VALUES
    ('began', 'london day', '2026-09-14T23:00:00Z', 'day', 'self', NULL, 'lived', 'test'),
    ('began', 'new york day', '2026-09-15T04:00:00Z', 'day', 'self', NULL, 'lived', 'test'),
    ('first', 'auckland day, with its happening', '2026-09-14T12:00:00Z', 'day', 'episode', $1, 'lived', 'test'),
    ('moved', 'already right', '2026-08-01T00:00:00Z', 'month', 'self', NULL, 'lived', 'test'),
    ('chose', 'a moment', '2026-09-22T14:10:00Z', 'minute', 'self', NULL, 'lived', 'test')`, [ev]);
  await q(`INSERT INTO affect (organ, felt_at, felt_precision, words, known_as, written_by) VALUES
    ('self', '2026-09-14T23:00:00Z', 'day', 'steady', 'lived', 'test'),
    ('self', '2026-09-22T14:10:00Z', 'minute', 'bright', 'lived', 'test'),
    ('episode', '2026-09-14T23:00:00Z', 'day', 'calm', 'lived', 'test')`);
  const sql = readFileSync(join(__dirname, "..", "migrations", "postgres", "0028_self_change_dates.sql"), "utf8");
  await t.db.exec(sql);
  await t.db.exec(sql); // safe to run twice
  const kept = Object.fromEntries((await q(`SELECT what, changed_at FROM self_changes`)).map((r: any) => [r.what, new Date(r.changed_at).toISOString()]));
  assert.deepEqual(kept, {
    "london day": "2026-09-15T00:00:00.000Z",
    "new york day": "2026-09-15T00:00:00.000Z",
    "auckland day, with its happening": "2026-09-15T00:00:00.000Z",
    "already right": "2026-08-01T00:00:00.000Z",
    "a moment": "2026-09-22T14:10:00.000Z",
  });
  const felt = Object.fromEntries((await q(`SELECT words, felt_at FROM affect`)).map((r: any) => [r.words, new Date(r.felt_at).toISOString()]));
  assert.deepEqual(felt, { steady: "2026-09-15T00:00:00.000Z", bright: "2026-09-22T14:10:00.000Z", calm: "2026-09-14T23:00:00.000Z" });
});
