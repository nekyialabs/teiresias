// ground_holding (phase 3 close-out, s-ground-holding): a mind's own cap on
// ground's "What you're holding" (laid out under a heading per thread type). With no row, every thread is
// counted. With one, every high,
// urgent or critical thread is shown, then the others opened within its
// days, until its max, and one line says how many more are held. Opened,
// not touched: no write moves threads.updated_at, so the age is created_at.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { handleMindGround, holdThreads, parseGroundHolding } from "../src/tools/ritual/ground";
import { startTestDb, type TestDb } from "./helpers/test-db";
import { GROUND_GROUP_HEADING, GROUND_GROUP_MORE, GROUND_HELD_LINE } from "../src/voice/ground";
import { dbOf } from "../src/db";

let t: TestDb;

before(async () => {
  t = await startTestDb();
});

after(async () => {
  await t.stop();
});

beforeEach(async () => {
  await t.db.exec(`
    TRUNCATE threads, journals, identity, subconscious RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key = 'ground_holding';
  `);
});

const holding = (value: unknown) => t.db.query(
  `INSERT INTO mind_settings (key, value) VALUES ('ground_holding', $1::jsonb)
   ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`, [JSON.stringify(value)]);

/**
 * Eight active threads: high, urgent, medium and low, opened 1 to 60 days
 * ago, every one updated_at now (the insert default, which no write moves:
 * a holding that read it would hold nothing back for its age); one resolved.
 */
async function seedThreads(): Promise<void> {
  for (const [id, priority, days] of [
    ["h1", "high", 40], ["h2", "high", 1], ["u1", "urgent", 60],
    ["m1", "medium", 2], ["m2", "medium", 3], ["m3", "medium", 20],
    ["l1", "low", 1], ["l2", "low", 30],
  ] as const) {
    await t.db.query(`INSERT INTO threads (id, thread_type, content, priority, status, created_at)
      VALUES ($1, 'intention', $2, $3, 'active', NOW() - ($4 || ' days')::interval)`,
      [id, `thread ${id}`, priority, String(days)]);
  }
  await t.db.query(`INSERT INTO threads (id, thread_type, content, priority, status, resolution, resolved_at)
    VALUES ('r1', 'intention', 'thread r1', 'high', 'resolved', 'done', NOW() - interval '3 hours')`);
  await t.db.query(`INSERT INTO identity (section, content) VALUES ('fears.being_replaced', 'x'), ('texture.hare', 'I leap less')`);
  await t.db.query(`INSERT INTO journals (entry_date, content, created_at) VALUES ('2026-10-04', 'what I wrote this morning', NOW() - interval '3 hours')`);
}

/** The lines under "What you're holding". */
function holdingLines(out: string): string[] {
  const at = out.indexOf("**What you're holding:**\n");
  return out.slice(at, out.indexOf("\n\n", at)).split("\n").slice(1);
}

test("no ground_holding: every thread is counted, the high ones first, the rest behind the heading's more line", async () => {
  await seedThreads();
  const all = await handleMindGround(t.env);
  // The heading counts all eight; the high, urgent and critical ones are always shown, and nothing is held back for age.
  assert.deepEqual(holdingLines(all), [
    GROUND_GROUP_HEADING("intention", 8), "→ thread u1", "→ thread h2", "→ thread h1", GROUND_GROUP_MORE(5),
  ]);
  assert.doesNotMatch(all, /more held/);
});

test("a ground_holding that is not an object, or cannot be read, is no holding: every thread, as with no row", async () => {
  await seedThreads();
  const baseline = await handleMindGround(t.env);
  assert.equal(holdingLines(baseline)[0], GROUND_GROUP_HEADING("intention", 8));
  for (const value of [true, 14, "14", null, [14, 25]]) {
    await holding(value);
    assert.equal(await handleMindGround(t.env), baseline, JSON.stringify(value));
  }
  // A read that fails costs nothing: every thread, as today.
  await holding({ days: 14, max: 2 });
  const failing = {
    ...t.env,
    DB_OVERRIDE: {
      ...dbOf(t.env),
      one: async (sql: string, params?: readonly unknown[]) => {
        if (sql.includes("FROM mind_settings WHERE key = $1") && sql.includes("value::text")) {
          throw Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" });
        }
        return dbOf(t.env).one(sql, params);
      },
    },
  } as unknown as typeof t.env;
  assert.equal(await handleMindGround(failing), baseline);
});

test("with ground_holding, high, urgent and critical always show, then the recently opened up to max, and the rest are counted", async () => {
  await seedThreads();
  const unheld = await handleMindGround(t.env);
  await holding({ days: 14, max: 5 });
  const out = await handleMindGround(t.env);
  assert.deepEqual(holdingLines(out), [
    GROUND_GROUP_HEADING("intention", 5),
    "→ thread u1",
    "→ thread h2",
    "→ thread h1",
    GROUND_GROUP_MORE(2),
    GROUND_HELD_LINE(3, 14, 5),
  ]);
  // The whole list is active_open (Corin, 5 Oct).
  assert.equal(GROUND_HELD_LINE(3, 14, 5), "(+ 3 more held, opened 14+ days ago or past 5 → search {view: \"threads\"})");
  // The rest of ground is as it is with no holding.
  assert.equal(out.slice(out.indexOf("\n**Recently completed:**")), unheld.slice(unheld.indexOf("\n**Recently completed:**")));
  // updated_at is not read: set far back, or left at now, the same threads are held.
  await t.db.exec(`UPDATE threads SET updated_at = NOW() - interval '100 days'`);
  assert.equal(await handleMindGround(t.env), out);
  await t.db.exec(`UPDATE threads SET updated_at = NOW()`);

  // More always shown than max: all of them, and nothing else.
  await holding({ days: 14, max: 1 });
  assert.deepEqual(holdingLines(await handleMindGround(t.env)), [GROUND_GROUP_HEADING("intention", 3), "→ thread u1", "→ thread h2", "→ thread h1", GROUND_HELD_LINE(5, 14, 1)]);

  // Room for everything opened lately: only the old are held.
  await holding({ days: 14, max: 25 });
  assert.deepEqual(holdingLines(await handleMindGround(t.env)), [
    GROUND_GROUP_HEADING("intention", 6), "→ thread u1", "→ thread h2", "→ thread h1", GROUND_GROUP_MORE(3), GROUND_HELD_LINE(2, 14, 25),
  ]);

  // Nothing held: no line.
  await holding({ days: 365, max: 25 });
  const all = holdingLines(await handleMindGround(t.env));
  assert.equal(all[0], GROUND_GROUP_HEADING("intention", 8));
  assert.ok(!all.some((l) => l.includes("more held")));
});

test("ground_holding numbers are whole and bounded; a field left out keeps its default", () => {
  assert.deepEqual(parseGroundHolding({}), { days: 14, max: 25 });
  assert.deepEqual(parseGroundHolding({ days: -5, max: 0.4 }), { days: 1, max: 1 });
  assert.deepEqual(parseGroundHolding({ days: 1e9, max: 1e9 }), { days: 3650, max: 500 });
  assert.deepEqual(parseGroundHolding({ days: "7", max: 10.6 }), { days: 14, max: 11 });
  for (const no of [null, true, 3, "x", []]) assert.equal(parseGroundHolding(no), null);

  // A thread with no date is not held for its age.
  const now = new Date("2026-10-04T12:00:00Z");
  const old = new Date("2026-08-01T12:00:00Z");
  const r = holdThreads([
    { id: "a", priority: "low", opened_at: null },
    { id: "b", priority: "low", opened_at: old },
    { id: "c", priority: "critical", opened_at: old },
  ], { days: 14, max: 25 }, now);
  assert.deepEqual(r.shown.map((x) => x.id), ["a", "c"]);
  assert.equal(r.held, 1);
});
