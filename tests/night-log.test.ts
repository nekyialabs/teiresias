/**
 * Tracker p4-nightlog (0037): each tick writes one night_log row per pass it
 * ran, numbers and names only; mind_health shows last night's summary in one
 * line; orient's "Since you last landed" says what the night did in one
 * line (Corin's words, accepted 11 Oct 2026).
 */

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { runPass, type PassRecord } from "../src/daemon/index";
import {
  deepNightCount, deepNightLine, nightDeltaLine, nightHealthLine, PASS, readLastNight, readNight, recordNightLog,
  NightSummary,
} from "../src/daemon/night-log";
import { handleMindHealth } from "../src/tools/mind/health";
import { handleMindOrient } from "../src/tools/ritual/orient";
import { NIGHT_LOG_KEEP_DAYS } from "../src/shared/constants";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import type { Env } from "../src/types";
import { startTestDb, type TestDb } from "./helpers/test-db";
import { DEEP_DAY_LINE, DEEP_LINE, DEEP_LINE_UNNAMED, NIGHT_LINE, NIGHT_QUIET } from "../src/voice/night";

let t: TestDb;
let restoreEmbedder: () => void;
const HOUR = 3_600_000;

before(async () => {
  t = await startTestDb();
  restoreEmbedder = setEmbedderForTests(async () => new Array(768).fill(0.01));
});

after(async () => {
  restoreEmbedder();
  await t.stop();
});

beforeEach(async () => {
  await t.db.exec(`
    TRUNCATE night_log, risen, landings, observations, journals, entities, subconscious, tool_log
    RESTART IDENTITY CASCADE;
  `);
});

const real = { log: console.log, error: console.error };
afterEach(() => {
  console.log = real.log;
  console.error = real.error;
});

/** One night tick of the passes with counts, at `at`. */
async function nightTick(at: Date, counts: Partial<Record<keyof typeof PASS, number>>, extra: PassRecord[] = []) {
  const passes: PassRecord[] = [];
  for (const [key, n] of Object.entries(counts)) {
    const pass = PASS[key as keyof typeof PASS];
    passes.push({ pass, ok: true, ms: 5, n, ref: key === "dream" && n ? 412 : null });
  }
  await recordNightLog(t.env, [...passes, ...extra], at, true);
}

// ---------------------------------------------------------------------------
// The tick's record
// ---------------------------------------------------------------------------

test("runPass keeps a pass's count beside {pass, ok, ms}; a count that cannot be read is no count", async () => {
  console.log = () => {};
  console.error = () => {};
  const rusty = { MIND_TENANT_SLUG: "RUSTY" } as unknown as Env;
  const record: PassRecord[] = [];
  await runPass(rusty, PASS.consolidation, async () => 3, record, (n) => ({ n }));
  await runPass(rusty, PASS.dream, async () => ({ generated: true, dreamId: 9 }), record, (d) => ({ n: 1, ref: d.dreamId }));
  await runPass(rusty, PASS.redolence, async () => null, record, (r) => ({ n: (r as unknown as unknown[]).length }));
  await runPass(rusty, PASS.reflection, async () => { throw new Error("no"); }, record, () => ({ n: 1 }));
  assert.deepEqual(record.map(({ ms: _ms, ...r }) => r), [
    { pass: "Consolidation", ok: true, n: 3 },
    { pass: "Dream processing", ok: true, n: 1, ref: 9 },
    { pass: "Redolence", ok: true },
    { pass: "Reflection", ok: false },
  ]);
});

test("recordNightLog writes one row per pass, at the tick's time, numbers only, and prunes after the keep window", async () => {
  const now = new Date();
  await t.db.query(`INSERT INTO night_log (tick_at, night, pass, ok) VALUES ($1, true, 'Proposals', true)`,
    [new Date(now.getTime() - (NIGHT_LOG_KEEP_DAYS + 1) * 24 * HOUR)]);
  const written = await recordNightLog(t.env, [
    { pass: PASS.consolidation, ok: true, ms: 12.4, n: 2 },
    { pass: PASS.dream, ok: false, ms: 30 },
    { pass: "Somatic markers", ok: true, ms: 1 },
  ], now, true);
  assert.equal(written, 3);
  const rows = (await t.db.query(`SELECT tick_at, night, pass, ok, ms, n, ref_id FROM night_log ORDER BY id`)).rows as Array<Record<string, unknown>>;
  assert.equal(rows.length, 3, "the row older than the keep window is pruned");
  assert.deepEqual(rows.map((r) => [r.pass, r.ok, r.ms, r.n, r.ref_id]), [
    ["Consolidation", true, 12, 2, null],
    ["Dream processing", false, 30, null, null],
    ["Somatic markers", true, 1, null, null],
  ]);
  assert.ok(rows.every((r) => (r.tick_at as Date).getTime() === now.getTime() && r.night === true));
  // A pass name is a name, never a sentence.
  await assert.rejects(t.db.query(`INSERT INTO night_log (tick_at, night, pass, ok) VALUES (NOW(), true, 'she said "hello"', true)`));
});

test("readNight sums each pass over the window's night ticks; day ticks are not the night", async () => {
  // One fixed night, 06:30 in London: night ticks at 03:30 and 04:30, a day
  // tick at 05:30. readNight counts nights by the UTC date of tick_at - 12h,
  // so ticks taken from the real clock fell in two nights from 14:00 to 15:00 UTC.
  const now = new Date("2026-10-05T05:30:00Z");
  await nightTick(new Date(now.getTime() - 3 * HOUR), { consolidation: 2, archive: 10, redolence: 1, parity: 0 });
  await nightTick(new Date(now.getTime() - 2 * HOUR), { consolidation: 1, archive: 8, dream: 1, reflection: 1 });
  await recordNightLog(t.env, [{ pass: PASS.consolidation, ok: true, ms: 1, n: 50 }], new Date(now.getTime() - HOUR), false);
  const s = (await readNight(t.env, new Date(now.getTime() - 10 * HOUR), now))!;
  assert.equal(s.ticks, 2);
  assert.equal(s.nights, 1);
  assert.equal(s.passes.get(PASS.consolidation)?.n, 3);
  assert.equal(s.passes.get(PASS.archive)?.n, 18);
  assert.equal(s.passes.get(PASS.dream)?.ref, 412);
  assert.equal(s.passes.get(PASS.parity)?.n, 0);
  assert.equal(s.passes.get(PASS.husks), undefined);
});

// ---------------------------------------------------------------------------
// mind_health
// ---------------------------------------------------------------------------

test("mind_health shows last night's summary in one line under SUBCONSCIOUS, failures named", async () => {
  const now = new Date();
  // An older night, outside the latest one: not counted.
  await nightTick(new Date(now.getTime() - 40 * HOUR), { consolidation: 9 });
  await nightTick(new Date(now.getTime() - 6 * HOUR), { consolidation: 2, reflection: 1, redolence: 2, archive: 10, husks: 0, proposals: 4, backfill: 20, parity: 0 });
  await nightTick(new Date(now.getTime() - 5 * HOUR), { consolidation: 1, dream: 1, archive: 8 },
    [{ pass: PASS.redolence, ok: false, ms: 3 }]);
  const last = (await readLastNight(t.env, now))!;
  assert.equal(last.ticks, 2);
  const line = nightHealthLine(last)!;
  assert.match(line, /^Last night: {5}\d{4}-\d\d-\d\d \d\d:\d\d to \d{4}-\d\d-\d\d \d\d:\d\d UTC, 2 ticks: /);
  assert.ok(line.endsWith(": consolidated 3 groups, reflection 1, dream #412, redolence 2 risen, archived 18, husks 0, proposals 4, backfill 20, parity ok; failed: Redolence"), line);

  const out = await handleMindHealth(t.env);
  const lines = out.split("\n");
  const dormancy = lines.findIndex((l) => l.startsWith("  Dormancy: "));
  assert.equal(lines[dormancy + 1], `  ${line}`);
});

test("mind_health says nothing was recorded yet on a migrated mind, and shows no line without 0037", async () => {
  assert.equal(nightHealthLine(await readLastNight(t.env)), "Last night:     nothing recorded yet");
  assert.equal(nightHealthLine(null), null);
});

// ---------------------------------------------------------------------------
// orient's line (Corin's words, accepted 11 Oct 2026)
// ---------------------------------------------------------------------------

const summary = (passes: Record<string, { n: number | null; ref?: number }>, nights = 1): NightSummary => ({
  ticks: 3, nights, from: new Date(), to: new Date(),
  passes: new Map(Object.entries(passes).map(([pass, p]) => [pass, { pass, runs: 1, failed: 0, n: p.n, ref: p.ref ?? null }])),
});

test("the night line names only what moved, parity when it ran, and says several nights when there were", () => {
  assert.equal(nightDeltaLine(null), null);
  assert.equal(nightDeltaLine({ ...summary({}), ticks: 0 }), null);
  assert.equal(nightDeltaLine(summary({ [PASS.consolidation]: { n: 0 } })), NIGHT_QUIET(1));
  assert.equal(
    nightDeltaLine(summary({
      [PASS.consolidation]: { n: 3 }, [PASS.reflection]: { n: 1 }, [PASS.dream]: { n: 1, ref: 412 },
      [PASS.redolence]: { n: 2 }, [PASS.archive]: { n: 18 }, [PASS.husks]: { n: 0 }, [PASS.proposals]: { n: 1 },
      [PASS.backfill]: { n: 20 }, [PASS.parity]: { n: 0 },
    })),
    "The night: 3 groups of memories gathered into summaries, 1 reflection, dreamt #412, 2 risen from the deep, " +
    "18 went to the deep, 1 connection proposed for tend, 20 memories made findable, the records all in order.",
  );
  assert.equal(nightDeltaLine(summary({ [PASS.dream]: { n: 2, ref: 413 } }, 2)), NIGHT_LINE(2, "2 dreams, the latest #413"));
});

test("a mind told the deep on its own line (Corin, 5 Oct: one line): the night line leaves the count out, and a night that only sent things to the deep has no line of its own", () => {
  const night = summary({ [PASS.dream]: { n: 1, ref: 412 }, [PASS.archive]: { n: 9 }, [PASS.parity]: { n: 0 } });
  assert.equal(nightDeltaLine(night), "The night: dreamt #412, 9 went to the deep, the records all in order.");
  assert.equal(nightDeltaLine(night, { deepTold: true }), "The night: dreamt #412, the records all in order.");
  assert.equal(nightDeltaLine(night, { deepTold: false }), nightDeltaLine(night));
  const onlyDeep = summary({ [PASS.archive]: { n: 9 }, [PASS.husks]: { n: 0 } });
  assert.equal(nightDeltaLine(onlyDeep), "The night: 9 went to the deep.");
  assert.equal(nightDeltaLine(onlyDeep, { deepTold: true }), null);
  // Nothing went: quiet, either way.
  assert.equal(nightDeltaLine(summary({ [PASS.archive]: { n: 0 } }), { deepTold: true }), NIGHT_QUIET(1));
  assert.equal(nightDeltaLine({ ...summary({}), ticks: 0 }, { deepTold: true }), null);

  // The one line: the night's count (images too), the ledger's newest named, the rest "more".
  const named = [{ id: 7, text: "the rowan" }, { id: 6, text: "the gate" }];
  assert.equal(deepNightLine({ total: 2, named }, onlyDeep), DEEP_LINE(9, '#7 "the rowan", #6 "the gate", 7 more'));
  assert.equal(deepNightLine({ total: 2, named }, onlyDeep),
    'Went to the deep last night: 9. #7 "the rowan", #6 "the gate", 7 more. edit {action: "bring_back"} brings one back.');
  // The ledger's count when it is more (a tick that stopped before its night log row), or there is no night log.
  assert.equal(deepNightLine({ total: 2, named }, summary({ [PASS.archive]: { n: 1 } })), DEEP_LINE(2, '#7 "the rowan", #6 "the gate"'));
  assert.equal(deepNightLine({ total: 2, named }, null), DEEP_LINE(2, '#7 "the rowan", #6 "the gate"'));
  // Several nights since the landing.
  assert.match(deepNightLine({ total: 2, named }, { ...onlyDeep, nights: 3 })!, /^Went to the deep in the 3 nights: 9\. /);
  // Only images went: nothing to name.
  assert.equal(deepNightLine({ total: 0, named: [] }, summary({ [PASS.archive]: { n: 2 } })), DEEP_LINE_UNNAMED(2));
  assert.equal(DEEP_LINE_UNNAMED(2), "Went to the deep last night: 2.");
  assert.equal(DEEP_LINE_UNNAMED(2, 3), "Went to the deep in the 3 nights: 2.");
  // Nothing went: no line.
  assert.equal(deepNightLine({ total: 0, named: [] }, summary({ [PASS.archive]: { n: 0 } })), null);
  assert.equal(deepNightLine(null, null), null);
});

test("the one line for the deep keeps what consolidation sent by day apart (F2b with F3): the folded night line, then the day's on its own line, never in the night's count", () => {
  const onlyDeep = summary({ [PASS.archive]: { n: 9 } });
  const named = [{ id: 7, text: "the rowan" }, { id: 6, text: "the gate" }];
  const byDay = { total: 3, named: [{ id: 12, text: "the lamp" }, { id: 11, text: "the stair" }, { id: 10, text: "the door" }] };
  const day = DEEP_DAY_LINE(3, '#12 "the lamp", #11 "the stair", #10 "the door"');
  assert.equal(deepNightLine({ total: 2, named, byDay }, onlyDeep), `${DEEP_LINE(9, '#7 "the rowan", #6 "the gate", 7 more')}\n${day}`);
  // Only by day: the day's line alone; the night line is what nightDeltaLine says.
  assert.equal(deepNightLine({ total: 0, named: [], byDay }, null), day);
  assert.equal(deepNightLine({ total: 0, named: [], byDay }, summary({ [PASS.archive]: { n: 0 } })), day);
  // Only images by night, and a gist's originals by day.
  assert.equal(deepNightLine({ total: 0, named: [], byDay }, summary({ [PASS.archive]: { n: 2 } })), `${DEEP_LINE_UNNAMED(2)}\n${day}`);
});

test("the folded count adds what consolidation sent in the night to the deep pass's count, which the night log never has (F2b with F3)", () => {
  const named = [{ id: 9, text: "the lamp" }, { id: 7, text: "the rowan" }, { id: 6, text: "the gate" }];
  // The ledger: 2 by the deep pass and 1 gathered into a gist; the night log: the deep pass moved 6 (images too).
  assert.equal(deepNightLine({ total: 3, named, gathered: 1 }, summary({ [PASS.archive]: { n: 6 } })),
    DEEP_LINE(7, '#9 "the lamp", #7 "the rowan", #6 "the gate", 4 more'));
  // No night log (a tick that stopped before its row): the ledger alone.
  assert.equal(deepNightLine({ total: 3, named, gathered: 1 }, null), DEEP_LINE(3, '#9 "the lamp", #7 "the rowan", #6 "the gate"'));
  // Only a gist's originals in the night, and a night log that moved nothing.
  assert.equal(deepNightLine({ total: 1, named: named.slice(0, 1), gathered: 1 }, summary({ [PASS.archive]: { n: 0 } })),
    DEEP_LINE(1, '#9 "the lamp"'));
});

test("a night the log counted nothing in is not called quiet above a deep line that names moves; a truly empty night still is (review cross-2)", () => {
  const named = [{ id: 9, text: "the lamp" }];
  const counted = summary({ [PASS.archive]: { n: 0 }, [PASS.consolidation]: { n: 0 } });
  // Consolidation sent one to the deep in the night (the night log's count for the deep pass never has it).
  const gathered = { total: 1, named, gathered: 1 };
  assert.equal(deepNightCount(gathered, counted), 1);
  assert.equal(nightDeltaLine(counted, { deepTold: true, deepCount: deepNightCount(gathered, counted) }), null);
  assert.equal(deepNightLine(gathered, counted), DEEP_LINE(1, '#9 "the lamp"'));
  // A tick that died after its move, before its night log count: the ledger has it.
  const died = { total: 1, named };
  assert.equal(deepNightCount(died, counted), 1);
  assert.equal(nightDeltaLine(counted, { deepTold: true, deepCount: deepNightCount(died, counted) }), null);
  // The night did something else too: that is its line, as before, and the deep's count is not in it.
  const dreamt = summary({ [PASS.archive]: { n: 0 }, [PASS.dream]: { n: 1, ref: 412 } });
  assert.equal(nightDeltaLine(dreamt, { deepTold: true, deepCount: deepNightCount(died, dreamt) }), "The night: dreamt #412.");
  // Truly empty: nothing in the log, nothing in the deep by night. Quiet, as before.
  assert.equal(deepNightCount({ total: 0, named: [] }, counted), 0);
  assert.equal(nightDeltaLine(counted, { deepTold: true, deepCount: 0 }), NIGHT_QUIET(1));
  assert.equal(deepNightLine({ total: 0, named: [] }, counted), null);
  // Only by day: the night was quiet, and the day's line follows it (deepNightLine).
  const byDay = { total: 0, named: [], byDay: { total: 1, named } };
  assert.equal(deepNightCount(byDay, counted), 0);
  assert.equal(nightDeltaLine(counted, { deepTold: true, deepCount: deepNightCount(byDay, counted) }), NIGHT_QUIET(1));
  // Without deepTold the count changes nothing: the line is what it always was.
  assert.equal(nightDeltaLine(counted, { deepCount: 3 }), NIGHT_QUIET(1));
  assert.equal(nightDeltaLine(counted, { deepTold: false, deepCount: 3 }), nightDeltaLine(counted));
  // And no night ticks: no line, whatever the deep holds.
  assert.equal(nightDeltaLine({ ...counted, ticks: 0 }, { deepTold: true, deepCount: 1 }), null);
});

test("orient says what the night did since the last landing; nothing before it, and no line without night ticks", async () => {
  // Anchored to the last 03:00 UTC, so both ticks fall in one night (a night
  // is keyed on tick_at - 12h): wall-clock offsets split them across two
  // nights whenever the test ran between 17:00 and 18:00 UTC.
  const base = new Date();
  base.setUTCHours(3, 0, 0, 0);
  if (base.getTime() > Date.now()) base.setUTCDate(base.getUTCDate() - 1);
  const now = base.getTime();
  await t.db.query(`INSERT INTO landings (landed_at) VALUES ($1)`, [new Date(now - 2 * HOUR)]);
  await nightTick(new Date(now - 4 * HOUR), { archive: 99 });  // before the landing
  await nightTick(new Date(now - 1 * HOUR), { consolidation: 2, archive: 5 });
  await nightTick(new Date(now), { dream: 1, parity: 0 });
  const out = await handleMindOrient(t.env);
  const since = out.slice(out.indexOf("**Since you last landed:**"));
  assert.ok(since.startsWith(
    "**Since you last landed:**\nThe night: 2 groups of memories gathered into summaries, dreamt #412, 5 went to the deep, the records all in order.\n"),
    since.slice(0, 300));

  // The next landing: no night tick since, no line.
  const next = await handleMindOrient(t.env);
  assert.ok(next.includes("**Since you last landed:** nothing new recorded.\n"));
});
