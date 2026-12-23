// Audit 3 (dashboard numbers and visibility), the fixes of PR 9, each read from the invented world (tests/helpers/screens-world.ts):
//   1. a refused call is not a failed one;
//   2. "waiting for a vector" counts only memories not in the deep (the backfill does not embed the deep);
//   4. the Room says whether the mind dreams at all, apart from the voice its dreams are told in;
//   6. the Lab does not ask for a look at a mind that keeps its embedding at home;
//   9. Home's "late" is the scheduler's: two intervals;
//   and the smaller ones: running days end today or yesterday, the house's last tick is the stalest mind's, a score said as a
//   percentage stays within 100.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { clampShare, scoreText } from "../src/shared/hybrid-search";
import { LATE_TICKS } from "../src/http/screens/home";
import { TICK_EVERY_MINUTES } from "../src/http/screens/night";
import { runningDays, type WeatherDay } from "../src/http/screens/weather";
import { startWorld, type World } from "./helpers/screens-world";

let w: World;
before(async () => { w = await startWorld(); });
after(async () => { await w.stop(); });

const view = async (name: string, query = "") => {
  const r = await w.get(`/api/admin/pride/mind/${w.slug.toLowerCase()}/${name}${query}`);
  assert.equal(r.status, 200, r.text.slice(0, 300));
  return r.body;
};
const q = (sql: string, params: unknown[] = []) => w.base.db.query(sql, params);
const kinds = (home: { attention: Array<{ kind: string }> }) => home.attention.map((a) => a.kind);

test("a refused call is not a failure: no red line for it on Home, its own count and filter in the Logs", async () => {
  // The world has one refused and one failed call today. Leave only the refusal.
  await q(`UPDATE tool_log SET ok = true, err = NULL WHERE NOT ok AND err IS DISTINCT FROM 'refused'`);
  const home = await view("home");
  assert.ok(!kinds(home).includes("calls_failed"), `calls_failed in ${kinds(home).join(", ")}`);
  const logs = await view("logs");
  assert.equal(logs.calls.failed_today, 0);
  assert.equal(logs.calls.refused_today, 1);
  assert.ok(logs.calls.filters.includes("refused"));
  assert.equal((await view("logs", "?filter=failed")).calls.total, 0);
  assert.equal((await view("logs", "?filter=refused")).calls.total, 1);
  const records = await view("records", "?table=tool_log&state=failed");
  assert.equal(records.total, 0, "the Database's failed state leaves refusals out too");
  assert.equal((await view("records", "?table=tool_log&state=refused")).total, 1);
});

test("an archived memory with no vector is not waiting for one: the backfill does not embed the deep", async () => {
  const before = await view("lab");
  const waiting = before.instruments.find((i: { key: string }) => i.key === "embedding").numbers.unembedded;
  await q(`DELETE FROM embeddings WHERE source_type = 'observation' AND source_id = $1`, [w.ids.m6]); // m6 is archived
  const lab = await view("lab");
  assert.equal(lab.instruments.find((i: { key: string }) => i.key === "embedding").numbers.unembedded, waiting);
  const home = await view("home");
  assert.match(home.attention.find((a: { kind: string }) => a.kind === "unembedded").text, new RegExp(`^${waiting} memories are waiting`));
  const sky = await view("sky");
  assert.ok(!sky.check.unembedded.items.some((m: { id: number }) => m.id === w.ids.m6), "the Sky's list leaves it out");
  // What is waiting is exactly what the backfill would take.
  const { rows } = await q(`SELECT count(*)::int AS c FROM observations o WHERE o.archived_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM embeddings e WHERE e.source_type = 'observation' AND e.source_id = o.id)`);
  assert.equal(waiting, (rows[0] as { c: number }).c);
});

test("the Room says the mind dreams in the plain template, not that dreams are off", async () => {
  const room = await view("room");
  // The world: embedding on, external_dreams off, one dream.
  assert.deepEqual({ dreaming: room.beneath.dreams.dreaming, model_voice: room.beneath.dreams.model_voice }, { dreaming: true, model_voice: false });
  assert.equal(room.beneath.dreams.last_date, w.dreamDate);
});

test("a mind that keeps its embedding at home: nothing for the Lab to look at, as on Home", async () => {
  await q(`UPDATE mind_settings SET value = 'false' WHERE key = 'external_embedding'`);
  try {
    const lab = await view("lab");
    const embedding = lab.instruments.find((i: { key: string }) => i.key === "embedding");
    assert.equal(embedding.state, "ok");
    assert.match(embedding.detail, /kept home/);
    assert.ok(!kinds(await view("home")).includes("unembedded"));
    assert.equal((await view("room")).beneath.dreams.dreaming, false, "no dream without search by meaning");
  } finally {
    await q(`UPDATE mind_settings SET value = 'true' WHERE key = 'external_embedding'`);
  }
});

test("Home's late bar is the scheduler's: two intervals", async () => {
  assert.equal(TICK_EVERY_MINUTES * LATE_TICKS, 60);
  // Every tick moved back together, so the newest is `minutes` old; put back as it was after.
  let shifted = 0;
  const newestAgo = async (minutes: number) => {
    const { rows } = await q(`SELECT EXTRACT(EPOCH FROM (now() - max(tick_at))) / 60 AS m FROM night_log`);
    const by = minutes - Number((rows[0] as { m: string }).m);
    await q(`UPDATE night_log SET tick_at = tick_at - make_interval(secs => $1)`, [by * 60]);
    shifted += by;
  };
  try {
    await newestAgo(50);
    assert.ok(!kinds(await view("home")).includes("tick_late"), "50 min is not late");
    await newestAgo(70.2);
    const home = await view("home");
    const late = home.attention.find((a: { kind: string }) => a.kind === "tick_late");
    assert.ok(late, `tick_late in ${kinds(home).join(", ")}`);
    assert.match(late.text, /^The daemon has not ticked for 1 h 10 min\.$/);
  } finally {
    await q(`UPDATE night_log SET tick_at = tick_at + make_interval(secs => $1)`, [shifted * 60]);
  }
});

test("the house's totals carry the stalest mind's last tick beside the newest", async () => {
  const r = await w.get(`/api/admin/pride/home`);
  assert.equal(r.status, 200, r.text.slice(0, 300));
  const t = r.body.totals;
  const ticks = r.body.minds.filter((m: { available: boolean }) => m.available).map((m: { last_tick: { at: string } | null }) => m.last_tick?.at).filter(Boolean).sort();
  assert.equal(t.oldest_last_tick, ticks[0] ?? null);
  assert.equal(t.last_tick, ticks.at(-1) ?? null);
});

test("running days end today, or yesterday while today has no reading yet; a run that ended before is not running", () => {
  const day = (word: string | null, i: number): WeatherDay => ({ day: `2026-11-${String(10 + i).padStart(2, "0")}`, word, readings: word ? 3 : 0, word_count: word ? 3 : 0, valence: null });
  const of = (...words: Array<string | null>) => runningDays(words.map(day), "easy");
  assert.equal(of("calm", "easy", "easy", "easy"), 3);
  assert.equal(of("easy", "easy", "easy", null), 3, "today not read yet: the run ends yesterday");
  assert.equal(of("easy", "easy", null, null), 0, "no reading yesterday or today: nothing is running");
  assert.equal(of(null, null, null), 0);
  assert.equal(of("easy", null, "easy"), 1, "a gap breaks a run");
});

test("the run is the days of the word shown, never another word's (round 2, dashboard #3, probe N1)", () => {
  const day = (word: string | null, i: number): WeatherDay => ({ day: `2026-11-${String(10 + i).padStart(2, "0")}`, word, readings: word ? 3 : 0, word_count: word ? 3 : 0, valence: null });
  const days = ["restless", "restless", "restless", "easy", "easy", "easy"].map(day);
  assert.equal(runningDays(days, "easy"), 3);
  assert.equal(runningDays(days, "restless"), 0, "the last tick read restless, but the last three days were easy: no run of restless");
  assert.equal(runningDays(["restless", "restless", null].map(day), "restless"), 2, "today not read yet: yesterday's run of the word shown");
  assert.equal(runningDays(days, null), 0, "no word shown, no run");
});

test("a score said as a percentage stays within 0 to 100", () => {
  assert.equal(scoreText(1.271, false), "100.0%");
  assert.equal(scoreText(0.553, false), "55.3%");
  assert.equal(scoreText(-0.2, false, 0), "0%");
  assert.equal(clampShare(Number.NaN), 0);
});
