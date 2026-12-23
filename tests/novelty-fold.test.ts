/**
 * The decay of the unaccessed folded into the Novelty recalc (27 Nov 2026, the optimisation plan's A3). Before, the
 * recalc wrote each score from its formula and a second pass, Decay-unaccessed, took a flat penalty off; next tick the
 * recalc put it back and the decay took it off again, so about half the live rows were rewritten twice every tick.
 * Now the formula carries the penalty and each score is written once, only when it changes.
 *
 * The minds asked for proof that every novelty score is unchanged. The two old passes are kept here word for word
 * (from main 9429a46) and both ways are run on the same rows, inside one transaction, so NOW() is the same instant
 * for both and the scores can be compared exactly, not within a tolerance.
 */

import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { dbOf, type Conn, type Db } from "../src/db";
import { recalcNoveltyScores } from "../src/daemon/novelty";
import { cutoffSql, activeAgeDaysSql, type ActiveClock } from "../src/daemon/dormancy";
import {
  NOVELTY_FLOORS,
  NOVELTY_DECAY_RATES,
  NOVELTY_TIME_RECOVERY_RATE,
  NOVELTY_TIME_RECOVERY_CAP,
  NOVELTY_AGE_DECAY_RATE,
  NOVELTY_AGE_DECAY_CAP,
  ACCESS_DECAY_PENALTY,
  ACCESS_DECAY_AGE_DAYS,
  ACCESS_DECAY_FLOORS,
} from "../src/shared/constants";
import type { Env } from "../src/types";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
before(async () => { t = await startTestDb(); });
after(async () => { await t.stop(); });

// ---- The two passes as they were on main 9429a46, word for word. ----


async function oldRecalc(env: Env, clock?: ActiveClock): Promise<void> {
  // Pending-rescue rows (rescued_at set, not yet resurfaced — 0020) are held
  // out of the recalc: a deliberate rescue pins novelty at 1.0 until the
  // observation genuinely surfaces, otherwise this idempotent pass flattens
  // the rescue within one tick (finding 8).
  // The target value, written once and used twice: as the SET and as the
  // change filter. Most live rows sit at a clamp (1.0 ceiling, weight floor,
  // or a capped recovery/penalty), so rewriting them every tick was pure
  // churn — a new row version per observation per tick, for the same number.
  // Skipping rows already at their value leaves every result identical.
  // NOW() is the statement's transaction time, so both uses agree exactly.
  // The ::double precision cast makes the comparison the same rounding the
  // assignment to the float8 column does.
  // The never-surfaced age penalty counts active days (./dormancy): a
  // dormant spell does not age a memory. With no clock, or none paused, the
  // expressions are the text they always were.
  const ageGrace = cutoffSql(clock, 7, "NOW() - INTERVAL '7 days'");
  const ageDays = activeAgeDaysSql(clock, 'added_at', 'EXTRACT(EPOCH FROM (NOW() - added_at)) / 86400.0');
  const target = `GREATEST(
      CASE weight
        WHEN 'heavy' THEN ${NOVELTY_FLOORS.heavy}
        WHEN 'medium' THEN ${NOVELTY_FLOORS.medium}
        ELSE ${NOVELTY_FLOORS.light}
      END,
      LEAST(1.0,
        (1.0 - COALESCE(surface_count, 0) *
          CASE weight
            WHEN 'heavy' THEN ${NOVELTY_DECAY_RATES.heavy}
            WHEN 'medium' THEN ${NOVELTY_DECAY_RATES.medium}
            ELSE ${NOVELTY_DECAY_RATES.light}
          END)
        + CASE
            WHEN last_surfaced_at IS NOT NULL
            THEN LEAST(${NOVELTY_TIME_RECOVERY_CAP},
              EXTRACT(EPOCH FROM (NOW() - last_surfaced_at)) / 86400.0 * ${NOVELTY_TIME_RECOVERY_RATE})
            ELSE 0
          END
        - CASE
            WHEN last_surfaced_at IS NULL
              AND added_at < ${ageGrace}
            THEN LEAST(${NOVELTY_AGE_DECAY_CAP},
              ${ageDays} * ${NOVELTY_AGE_DECAY_RATE})
            ELSE 0
          END
      )
    )`;
  await dbOf(env).exec(`
    UPDATE observations
    SET novelty_score = ${target}
    WHERE archived_at IS NULL
      AND (charge != 'metabolized' OR charge IS NULL)
      AND NOT (rescued_at IS NOT NULL AND last_surfaced_at IS NULL)
      AND novelty_score IS DISTINCT FROM (${target})::double precision
  `);
}

async function oldDecay(env: Env, clock?: ActiveClock): Promise<void> {
  // On the forgetting clock (./dormancy): a dormant spell is not counted.
  const ago = cutoffSql(clock, ACCESS_DECAY_AGE_DAYS, `NOW() - INTERVAL '${ACCESS_DECAY_AGE_DAYS} days'`);
  try {
    await dbOf(env).exec(`
      UPDATE observations
      SET novelty_score = GREATEST(
        CASE weight WHEN 'heavy' THEN ${ACCESS_DECAY_FLOORS.heavy} WHEN 'medium' THEN ${ACCESS_DECAY_FLOORS.medium} ELSE ${ACCESS_DECAY_FLOORS.light} END,
        novelty_score - ${ACCESS_DECAY_PENALTY}
      )
      WHERE archived_at IS NULL
        AND (charge != 'metabolized' OR charge IS NULL)
        AND COALESCE(access_count, 0) = 0
        AND (last_accessed_at IS NULL OR last_accessed_at < ${ago})
        AND (last_surfaced_at IS NULL OR last_surfaced_at < ${ago})
        AND added_at < ${ago}
        AND novelty_score > 0.3
        AND NOT (rescued_at IS NOT NULL AND last_surfaced_at IS NULL)
    `);
  } catch (e) {
    console.error(`decayUnaccessed(observations) failed: ${e instanceof Error ? e.message : e}`);
  }
}

// ---- The world. ----

function rng(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 1,500 observations over every case the two passes weigh: each weight, surfaced or not (recently, long ago), read or
 * not, ages from today to two years (so recovery and penalty both inside and at their caps), every charge, archived,
 * rescued and waiting to resurface, and scores of every kind to start from (none, at the formula, at the penalised
 * value, anything).
 */
async function seed(s: number): Promise<void> {
  const r = rng(s);
  await t.db.exec(`TRUNCATE observations, entities RESTART IDENTITY CASCADE`);
  const e = (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('a place', 'place') RETURNING id`)).rows[0].id;
  const pick = <T,>(xs: T[]): T => xs[Math.floor(r() * xs.length)];
  const days = () => pick([0.2, 3, 6.9, 7.1, 12, 20, 29.5, 30.5, 45, 119, 121, 200, 700]) + r();
  const values: string[] = [];
  const params: unknown[] = [];
  for (let i = 0; i < 1500; i++) {
    const surfaced = r() < 0.5;
    const row = [
      e, `memory ${i}`, pick(["heavy", "medium", "light"]),
      `${days()} days`,
      surfaced ? Math.floor(r() * 15) : pick([0, null]),
      surfaced ? `${days()} days` : null,
      pick([0, 0, 0, null, 1, 4]),
      r() < 0.5 ? `${days()} days` : null,
      pick(["fresh", "active", "processing", "metabolized", null]),
      r() < 0.08 ? new Date().toISOString() : null,
      r() < 0.06 ? new Date().toISOString() : null,
      pick([null, 1.0, 0.9, 0.5, 0.31, 0.3, 0.25, 0.2, 0.1, 0.05, r()]),
    ];
    const at = params.length;
    const p = (k: number) => `$${at + k}`;
    values.push(`(${p(1)}::int, ${p(2)}, ${p(3)}, NOW() - ${p(4)}::interval, ${p(5)}::int, NOW() - ${p(6)}::interval, ${p(7)}::int,
      NOW() - ${p(8)}::interval, ${p(9)}, ${p(10)}::timestamptz, ${p(11)}::timestamptz, ${p(12)}::double precision)`);
    params.push(...row);
  }
  await t.db.query(`INSERT INTO observations (entity_id, content, weight, added_at, surface_count, last_surfaced_at, access_count,
      last_accessed_at, charge, archived_at, rescued_at, novelty_score) VALUES ${values.join(",")}`, params);
  // A rescued row waiting to resurface has no last_surfaced_at; half of the rescued rows above stand for that.
  await t.db.exec(`UPDATE observations SET last_surfaced_at = NULL WHERE rescued_at IS NOT NULL AND id % 2 = 0`);
  // Some rows at their formula's value and some at the penalised one, as a mind's rows are after a tick; some not.
  await oldRecalc(t.env);
  await t.db.exec(`UPDATE observations SET novelty_score = 0.77 WHERE id % 11 = 0`);
  await oldDecay(t.env);
  await t.db.exec(`UPDATE observations SET novelty_score = NULL WHERE id % 13 = 0`);
}

/** One connection as a Db, so every statement runs in the same transaction. */
function onConn(conn: Conn, key: string): Db {
  return {
    key,
    one: (s, p) => conn.one(s, p),
    many: (s, p) => conn.many(s, p),
    exec: (s, p) => conn.exec(s, p),
    connection: (work) => work(conn),
  } as Db;
}

type Score = { id: number; s: number | null };
const scores = (q: Db) => q.many<Score>(`SELECT id, novelty_score AS s FROM observations ORDER BY id`);

/** Every score both ways at one instant: the old two passes, then (rolled back to before them) the folded recalc. */
async function bothWays(clock?: ActiveClock): Promise<{ before: Score[]; after: Score[]; oldWrites: number; newWrites: number }> {
  return dbOf(t.env).connection(async (conn) => {
    const db = onConn(conn, "fold");
    const env = { ...t.env, DB_OVERRIDE: db } as Env;
    await conn.exec("BEGIN");
    try {
      await conn.exec("SAVEPOINT start");
      const oldWrites = (await oldRecalcCounted(db, env, clock));
      const before = await scores(db);
      await conn.exec("ROLLBACK TO SAVEPOINT start");
      const newWrites = await counted(db, () => recalcNoveltyScores(env, clock));
      const after = await scores(db);
      return { before, after, oldWrites, newWrites };
    } finally {
      await conn.exec("ROLLBACK");
    }
  });
}

/** Rows written by `work`: row versions made in observations (xmin is this transaction's for each one written). */
async function counted(db: Db, work: () => Promise<void>): Promise<number> {
  const before = await db.many<{ ctid: string }>(`SELECT ctid::text FROM observations`);
  await work();
  const afterRows = await db.many<{ ctid: string }>(`SELECT ctid::text FROM observations`);
  const was = new Set(before.map((r) => r.ctid));
  return afterRows.filter((r) => !was.has(r.ctid)).length;
}

async function oldRecalcCounted(db: Db, env: Env, clock?: ActiveClock): Promise<number> {
  let n = 0;
  n += await counted(db, () => oldRecalc(env, clock));
  n += await counted(db, () => oldDecay(env, clock));
  return n;
}

test("every novelty score is exactly what the old recalc and decay left, on the calendar and on a dormant clock", async () => {
  const now = new Date();
  const dormant: ActiveClock = { now, spans: [{ from: new Date(now.getTime() - 40 * 86_400_000), to: new Date(now.getTime() - 25 * 86_400_000) }] };
  for (const s of [1, 2, 3]) {
    await seed(s);
    for (const clock of [undefined, dormant]) {
      const r = await bothWays(clock);
      assert.equal(r.after.length, 1500);
      assert.deepEqual(r.after, r.before, `seed ${s}, ${clock ? "dormant clock" : "calendar"}`);
    }
  }
});

test("a later tick: the folded recalc writes only the rows whose score moved; the old passes wrote every penalised row twice", async () => {
  await seed(4);
  // The scores as a tick leaves them (the same either way, by the test above).
  await recalcNoveltyScores(t.env);
  const stored = new Map((await scores(dbOf(t.env))).map((r) => [r.id, r.s]));
  const r = await bothWays();
  assert.deepEqual(r.after, r.before);
  // What moves between ticks is only time: a recovery or an age penalty not yet at its cap.
  const moved = r.after.filter((row) => row.s !== stored.get(row.id)).length;
  assert.equal(r.newWrites, moved, "written once, and only when the score changed");
  assert.ok(r.oldWrites >= moved + 200, `the old passes wrote ${r.oldWrites} row versions for ${moved} changed scores`);
});
