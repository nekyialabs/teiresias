import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";

import { recalcNoveltyScores } from "../src/daemon/novelty";
import { identifyOrphans } from "../src/daemon/orphans";
import { runProposals } from "../src/daemon/proposals";
import { runRetention } from "../src/daemon/retention";
import { computeSomaticMarkers } from "../src/daemon/somatic";
import type { Env } from "../src/types";
import { startTestDb, type TestDb } from "./helpers/test-db";
import { dbOf } from "../src/db";
import { tapDb } from "./helpers/spy-db";

// Lighter daemon, same meaning (2026-09-23). Five passes stopped redoing
// whole-table work every tick. Each is checked two ways: the pass leaves
// exactly the rows the whole-table passes it replaced left (tests/fixtures/
// daemon-incremental-golden.json holds that state for each dataset below),
// and an idle tick does no work.
//
// Time is frozen for the whole file. Novelty and retention read NOW(), and a
// few milliseconds would move every uncapped time-based score — the expected
// state is for one instant. PGlite is a single session behind the socket, so
// a public.now() ahead of pg_catalog on the search_path is what every adapter
// connection sees.

type Golden = {
  novelty: unknown[];
  somaticCount: number;
  somatic: unknown[];
  orphanCount: number;
  orphans: unknown[];
  retentionSummary: Record<string, number>;
  retention: unknown[][];
  proposalsResult: unknown;
  proposals: unknown[];
  proposalsCo: unknown[];
};
const golden: Golden = JSON.parse(readFileSync(join(__dirname, "fixtures", "daemon-incremental-golden.json"), "utf8"));

/** Rows as the fixture holds them: JSON-shaped (dates as strings). */
const plain = (x: unknown): unknown => JSON.parse(JSON.stringify(x));

let t: TestDb;

before(async () => {
  t = await startTestDb();
  await t.db.exec(`
    CREATE FUNCTION public.now() RETURNS timestamptz LANGUAGE sql STABLE
      AS $$ SELECT '2026-09-01 12:00:00+00'::timestamptz $$;
    SET search_path = public, pg_catalog;
  `);
});

after(async () => {
  await t.stop();
});

beforeEach(reset);

async function reset(): Promise<void> {
  for (const table of [
    "orphan_observations", "daemon_proposals", "co_surfacing", "observation_versions",
    "observations", "relations", "entities", "mood_log", "drive_events", "inner_entries", "write_receipts",
  ]) {
    await t.db.query(`DELETE FROM ${table}`);
  }
}

/** The same env, counting every statement the pass sends. */
function counting(env: Env): { env: Env; statements: () => number } {
  let n = 0;
  const DB_OVERRIDE = tapDb(dbOf(env), () => { n++; });
  return { env: { ...env, DB_OVERRIDE } as unknown as Env, statements: () => n };
}

/** Deterministic pseudo-random numbers, so a dataset is the same every run. */
function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(r: () => number, xs: readonly T[]): T {
  return xs[Math.floor(r() * xs.length)];
}

async function rows(sql: string): Promise<unknown[]> {
  return (await t.db.query(sql)).rows;
}

/** id → row version. A changed xmin means the row was rewritten. */
async function versions(table: string): Promise<Map<number, string>> {
  const r = await t.db.query<{ id: number; v: string }>(`SELECT id, xmin::text AS v FROM ${table}`);
  return new Map(r.rows.map((row) => [row.id, row.v]));
}

function rewritten(before: Map<number, string>, after: Map<number, string>): number[] {
  return [...after].filter(([id, v]) => before.get(id) !== v).map(([id]) => id);
}

// ------------------------------------------------------------------
// Datasets. Explicit ids everywhere, so a reset + reseed is an identical copy.
// ------------------------------------------------------------------

const EMOTIONS = [null, "joy", "grief", "fear", "calm", "joy, calm", "grief, fear", "tender", "unmapped-word", "joy,joy,grief"];

/**
 * A realistic mixed mind: 40 entities, 400 observations across every weight
 * (and NULL), surface history, age, archive, metabolized, pending-rescue and
 * stale scores — most of it sitting at a clamp, some of it mid-curve.
 */
async function seedMind(seed = 7): Promise<void> {
  const r = rng(seed);
  const types = ["concept", "project", "person", "place", "practice"];
  for (let e = 1; e <= 40; e++) {
    await t.db.query(
      `INSERT INTO entities (id, name, entity_type) VALUES ($1, $2, $3)`,
      [e, `entity-${e}`, types[e % types.length]]
    );
  }
  for (let o = 1; o <= 400; o++) {
    const surfaces = pick(r, [0, 0, 0, 1, 2, 3, 5, 8]);
    const lastSurfaced = surfaces === 0 ? null : pick(r, ["2 hours", "3 days", "10 days", "40 days", "400 days"]);
    await t.db.query(
      `INSERT INTO observations
         (id, entity_id, content, weight, emotion, added_at, surface_count, last_surfaced_at,
          novelty_score, archived_at, charge, rescued_at)
       VALUES ($1, $2, $3, $4, $5, NOW() - $6::interval, $7,
               CASE WHEN $8::text IS NULL THEN NULL ELSE NOW() - $8::interval END,
               $9, CASE WHEN $10 THEN NOW() - INTERVAL '5 days' END, $11,
               CASE WHEN $12 THEN NOW() - INTERVAL '1 day' END)`,
      [
        o,
        1 + Math.floor(r() * 40),
        `observation ${o}`,
        pick(r, ["heavy", "medium", "light", null]),
        pick(r, EMOTIONS),
        pick(r, ["1 hour", "3 days", "20 days", "45 days", "100 days", "300 days"]),
        surfaces,
        lastSurfaced,
        pick(r, [null, 1.0, 0.9, 0.5, 0.3, 0.1, 0.42]),
        r() < 0.1,
        pick(r, ["fresh", "fresh", "active", "processing", "metabolized"]),
        r() < 0.05,
      ]
    );
  }
}

const OBS_STATE = `SELECT id, novelty_score FROM observations ORDER BY id`;
const ENTITY_STATE = `SELECT id, affect_valence, affect_arousal, affect_n FROM entities ORDER BY id`;
const ORPHAN_STATE = `SELECT observation_id, rescue_attempts FROM orphan_observations ORDER BY observation_id`;

// ------------------------------------------------------------------
// novelty
// ------------------------------------------------------------------

describe("recalcNoveltyScores", () => {
  test("leaves exactly the scores a whole-table recalc left", async () => {
    await seedMind();
    await recalcNoveltyScores(t.env);
    assert.deepEqual(plain(await rows(OBS_STATE)), golden.novelty);
  });

  test("rewrites only the rows whose score moved, and none on an idle tick", async () => {
    await seedMind();
    const seeded = await versions("observations");
    await recalcNoveltyScores(t.env);
    const first = await versions("observations");
    const touched = rewritten(seeded, first);
    // Something was stale, and not every live row was.
    assert.ok(touched.length > 0);
    const live = await t.db.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM observations
       WHERE archived_at IS NULL AND (charge != 'metabolized' OR charge IS NULL)
         AND NOT (rescued_at IS NOT NULL AND last_surfaced_at IS NULL)`
    );
    assert.ok(touched.length < live.rows[0].n, `${touched.length} of ${live.rows[0].n} live rows rewritten`);

    await recalcNoveltyScores(t.env);
    assert.deepEqual(rewritten(first, await versions("observations")), []);
  });
});

// ------------------------------------------------------------------
// somatic
// ------------------------------------------------------------------

describe("computeSomaticMarkers", () => {
  test("leaves exactly the markers a whole-table pass left", async () => {
    await seedMind();
    // Pre-existing markers on two entities: overwritten if the entity still
    // qualifies (both do), cleared if it doesn't (item 12; tests/somatic-memories.test.ts).
    await t.db.query(`UPDATE entities SET affect_valence = 0.9, affect_arousal = 0.1, affect_n = 99 WHERE id IN (3, 17)`);
    const count = await computeSomaticMarkers(t.env);
    assert.deepEqual(plain(await rows(ENTITY_STATE)), golden.somatic);
    // The return value is still "entities with a marker", not rows written.
    assert.equal(count, golden.somaticCount);
  });

  test("an idle tick rewrites no entity and fires no people/nodes mirror", async () => {
    await seedMind();
    assert.ok((await computeSomaticMarkers(t.env)) > 0);
    const entities = await versions("entities");
    const people = await versions("people");
    const nodes = await versions("nodes");

    assert.ok((await computeSomaticMarkers(t.env)) > 0);
    assert.deepEqual(rewritten(entities, await versions("entities")), []);
    assert.deepEqual(rewritten(people, await versions("people")), []);
    assert.deepEqual(rewritten(nodes, await versions("nodes")), []);
  });

  test("a moved marker is still written", async () => {
    await seedMind();
    await computeSomaticMarkers(t.env);
    const target = await t.db.query<{ id: number; affect_n: number }>(
      `SELECT id, affect_n FROM entities WHERE affect_n IS NOT NULL ORDER BY id LIMIT 1`
    );
    const { id } = target.rows[0];
    const before = await rows(`SELECT affect_valence, affect_arousal, affect_n FROM entities WHERE id = ${id}`);
    await t.db.query(`UPDATE entities SET affect_valence = -1, affect_n = 0 WHERE id = $1`, [id]);
    await computeSomaticMarkers(t.env);
    assert.deepEqual(await rows(`SELECT affect_valence, affect_arousal, affect_n FROM entities WHERE id = ${id}`), before);
  });
});

// ------------------------------------------------------------------
// orphans
// ------------------------------------------------------------------

describe("identifyOrphans", () => {
  test("queues exactly the orphans a whole-table pass queued, and says how many", async () => {
    assert.ok(golden.orphanCount > 10, `dataset should have orphans, got ${golden.orphanCount}`);
    await seedMind();
    await t.db.query(`INSERT INTO orphan_observations (observation_id, rescue_attempts) SELECT id, 2 FROM observations WHERE id % 37 = 0`);
    const counted = counting(t.env);
    const newCount = await identifyOrphans(counted.env);
    assert.deepEqual(plain(await rows(ORPHAN_STATE)), golden.orphans);
    assert.equal(newCount, golden.orphanCount);
    // One INSERT ... SELECT, not a SELECT plus one INSERT per orphan.
    assert.equal(counted.statements(), 1);

    assert.equal(await identifyOrphans(t.env), 0);
    assert.deepEqual(plain(await rows(ORPHAN_STATE)), golden.orphans);
  });
});

// ------------------------------------------------------------------
// retention
// ------------------------------------------------------------------

/**
 * Candidates for every retention sub-pass, plus rows each one must keep.
 * drive_events goes past the 500 cap (its selection is ORDER BY created_at,
 * so which 500 is defined); the others stay under it, where LIMIT without
 * ORDER BY still picks a defined set.
 */
async function seedRetention(): Promise<void> {
  // mood_log: 4 rows/day for 60 days in the 30-180d band (3 go per day),
  // 3 rows/day for 20 days past 180d (all but one per week go), and fresh
  // rows that stay whole.
  let id = 1;
  for (let d = 31; d < 91; d++) {
    for (let h = 0; h < 4; h++) {
      await t.db.query(`INSERT INTO mood_log (id, logged_at, dominant) VALUES ($1, NOW() - ($2 || ' days')::interval - ($3 || ' hours')::interval, 'x')`, [id++, d, h * 5]);
    }
  }
  for (let d = 181; d < 201; d++) {
    for (let h = 0; h < 3; h++) {
      await t.db.query(`INSERT INTO mood_log (id, logged_at, dominant) VALUES ($1, NOW() - ($2 || ' days')::interval - ($3 || ' hours')::interval, 'x')`, [id++, d, h * 5]);
    }
  }
  for (let d = 0; d < 10; d++) {
    await t.db.query(`INSERT INTO mood_log (id, logged_at, dominant) VALUES ($1, NOW() - ($2 || ' days')::interval, 'x')`, [id++, d]);
  }

  // drive_events: 620 past 90d (over the cap), 20 inside it.
  await t.db.query(`
    INSERT INTO drive_events (id, perception, created_at)
    SELECT g, 'p', NOW() - INTERVAL '91 days' - (g || ' hours')::interval FROM generate_series(1, 620) g
  `);
  await t.db.query(`
    INSERT INTO drive_events (id, perception, created_at)
    SELECT g, 'p', NOW() - (g - 1000 || ' hours')::interval FROM generate_series(1001, 1020) g
  `);

  // inner_entries: old satisfied wants (archive), recent ones, unsatisfied,
  // already archived, and small joys.
  await t.db.query(`
    INSERT INTO inner_entries (id, kind, body, satisfied_at, archived_at)
    SELECT g,
           CASE WHEN g % 7 = 0 THEN 'small_joy' ELSE 'quiet_want' END,
           'b',
           CASE WHEN g % 7 = 0 THEN NULL
                WHEN g % 5 = 0 THEN NOW() - INTERVAL '10 days'
                WHEN g % 3 = 0 THEN NULL
                ELSE NOW() - INTERVAL '100 days' END,
           CASE WHEN g % 11 = 0 THEN NOW() - INTERVAL '2 days' END
    FROM generate_series(1, 120) g
  `);

  // observations for co_surfacing / versions / proposals to hang off.
  await t.db.query(`INSERT INTO entities (id, name, entity_type) VALUES (1, 'e1', 'concept')`);
  await t.db.query(`
    INSERT INTO observations (id, entity_id, content)
    SELECT g, 1, 'o' || g FROM generate_series(1, 60) g
  `);
  // co_surfacing: resolved and old (prune), resolved and recent, unresolved and old.
  await t.db.query(`
    INSERT INTO co_surfacing (id, obs_a_id, obs_b_id, co_count, relation_created, last_co_surfaced)
    SELECT row_number() OVER (), a, b, 2,
           CASE WHEN (a + b) % 3 = 0 THEN 0 ELSE 1 END,
           CASE WHEN (a + b) % 4 = 0 THEN NOW() - INTERVAL '10 days' ELSE NOW() - INTERVAL '120 days' END
    FROM generate_series(1, 20) a, generate_series(21, 30) b
  `);
  // observation_versions: 30 versions on some observations, 5 on others.
  await t.db.query(`
    INSERT INTO observation_versions (id, observation_id, version_num, content)
    SELECT row_number() OVER (), o, v, 'v'
    FROM generate_series(1, 12) o, generate_series(1, 30) v
    WHERE o % 2 = 0 OR v <= 5
  `);
  // daemon_proposals: ancient expired (prune), recent expired, decisions.
  await t.db.query(`
    INSERT INTO daemon_proposals (id, proposal_type, reason, status, resolved_at)
    SELECT g, 'relation', 'r',
           CASE g % 4 WHEN 0 THEN 'accepted' WHEN 1 THEN 'rejected' ELSE 'expired' END,
           CASE WHEN g % 3 = 0 THEN NOW() - INTERVAL '30 days' ELSE NOW() - INTERVAL '200 days' END
    FROM generate_series(1, 90) g
  `);
  // write_receipts (0061): a day and more old (prune), minutes old (keep).
  await t.db.query(`
    INSERT INTO write_receipts (id, tool, key_hash, token, state, created_at)
    SELECT g, 'mind_write', lpad(to_hex(g), 64, '0'), 't', 'done',
           NOW() - CASE WHEN g <= 30 THEN (25 + g || ' hours')::interval ELSE (g || ' minutes')::interval END
    FROM generate_series(1, 35) g
  `);
}

const RETENTION_STATE = [
  `SELECT id FROM mood_log ORDER BY id`,
  `SELECT id FROM drive_events ORDER BY id`,
  `SELECT id, archived_at FROM inner_entries ORDER BY id`,
  `SELECT id FROM co_surfacing ORDER BY id`,
  `SELECT id FROM observation_versions ORDER BY id`,
  `SELECT id, status FROM daemon_proposals ORDER BY id`,
  `SELECT id FROM write_receipts ORDER BY id`,
];

async function retentionState(): Promise<unknown[][]> {
  const out: unknown[][] = [];
  for (const sql of RETENTION_STATE) out.push(await rows(sql));
  return out;
}

describe("runRetention", () => {
  test("forgets exactly what a per-id pass forgot, reports the same, in a handful of statements", async () => {
    // Every sub-pass had work, and drive_events hit the cap.
    for (const [k, v] of Object.entries(golden.retentionSummary)) assert.ok(v > 0, `${k} should have had candidates`);
    assert.equal(golden.retentionSummary.drive_events_deleted, 500);

    await seedRetention();
    const counted = counting(t.env);
    // The tool_log trim is off here (its own tests are tests/tool-hours.test.ts): it trims nothing and reads its switch once.
    const { tool_log_trimmed, ...summary } = await runRetention(counted.env);
    assert.equal(tool_log_trimmed, 0);
    assert.deepEqual(summary, golden.retentionSummary);
    assert.deepEqual(plain(await retentionState()), golden.retention);
    // Eight selections (mood_log has two buckets) and eight set-based writes,
    // where the old pass issued one statement per id — over a thousand here; and the trim's switch.
    assert.equal(counted.statements(), 17);
  });

  test("an idle night issues the selections and nothing else", async () => {
    await seedRetention();
    await runRetention(t.env);
    // drive_events still has 120 past the cap; drain them, then go idle.
    await runRetention(t.env);
    const settled = await retentionState();

    const counted = counting(t.env);
    const summary = await runRetention(counted.env);
    assert.ok(Object.values(summary).every((v) => v === 0));
    assert.equal(counted.statements(), 9, "the selections, and the tool_log trim's switch");
    assert.deepEqual(await retentionState(), settled);
  });
});

// ------------------------------------------------------------------
// proposals
// ------------------------------------------------------------------

/**
 * Proximity candidates with distinct ranks (LEAST(count_a, count_b) ties are
 * unordered in both queries, so the dataset avoids them): A..F with 20..15
 * live observations, relations blocking every pair but the chain AB BC CD DE
 * EF. Around them: an entity that is big only counting archived rows, small
 * entities, a hub already holding 3 pending proximity proposals, a pair with
 * an old proximity proposal, and co-surfacing pairs for the other pass.
 */
async function seedProposals(): Promise<void> {
  const ents: Array<[number, string, number, number]> = [
    // id, name, live obs, archived obs
    [1, "A", 20, 0], [2, "B", 19, 2], [3, "C", 18, 0], [4, "D", 17, 5],
    [5, "E", 16, 0], [6, "F", 15, 0],
    [7, "Grain", 3, 30],   // 33 rows, 3 live — never eligible
    [8, "Hub", 40, 0],     // biggest, but capped by pending proposals
    [9, "small1", 4, 0], [10, "small2", 2, 0], [11, "empty", 0, 0],
    [12, "Hubfriend1", 6, 0], [13, "Hubfriend2", 7, 0], [14, "Hubfriend3", 8, 0],
  ];
  let obs = 1;
  for (const [id, name, live, archived] of ents) {
    await t.db.query(`INSERT INTO entities (id, name, entity_type) VALUES ($1, $2, 'concept')`, [id, name]);
    for (let i = 0; i < live + archived; i++) {
      await t.db.query(
        // A second of its own each: rows from one write call are not offered as proximity (daemon/proposals.ts).
        `INSERT INTO observations (id, entity_id, content, archived_at, added_at) VALUES ($1, $2, $3, CASE WHEN $4 THEN NOW() END, NOW() - ($1::int || ' seconds')::interval)`,
        [obs++, id, `${name} ${i}`, i >= live]
      );
    }
  }
  const allowed = new Set(["A|B", "B|C", "C|D", "D|E", "E|F"]);
  const six = ["A", "B", "C", "D", "E", "F"];
  for (let i = 0; i < six.length; i++) {
    for (let j = i + 1; j < six.length; j++) {
      if (!allowed.has(`${six[i]}|${six[j]}`)) {
        // Both directions of the relation check are exercised.
        const [from, to] = (i + j) % 2 ? [six[i], six[j]] : [six[j], six[i]];
        await t.db.query(`INSERT INTO relations (from_entity, to_entity, relation_type) VALUES ($1, $2, 'knows')`, [from, to]);
      }
    }
  }
  // The Hub's 3 pending proximity proposals, and every Hubfriend pair already
  // proposed once (expired), so only the hub cap stands between the Hub and A..F.
  await t.db.query(`
    INSERT INTO daemon_proposals (id, proposal_type, from_entity_id, to_entity_id, reason, status, proposed_at)
    VALUES (1, 'proximity', 8, 12, 'r', 'pending', NOW()),
           (2, 'proximity', 13, 8, 'r', 'pending', NOW()),
           (3, 'proximity', 8, 14, 'r', 'pending', NOW()),
           (4, 'proximity', 12, 13, 'r', 'expired', NOW() - INTERVAL '40 days'),
           (5, 'proximity', 14, 12, 'r', 'expired', NOW() - INTERVAL '40 days'),
           (6, 'proximity', 13, 14, 'r', 'expired', NOW() - INTERVAL '40 days'),
           (7, 'relation', 1, 2, 'r', 'pending', NOW() - INTERVAL '45 days')
  `);
  await t.db.query(`SELECT setval(pg_get_serial_sequence('daemon_proposals', 'id'), 100)`);
  // Co-surfacing pairs with distinct counts, one already proposed and open.
  await t.db.query(`
    INSERT INTO co_surfacing (id, obs_a_id, obs_b_id, co_count)
    VALUES (1, 1, 30, 6), (2, 2, 3, 5), (3, 40, 41, 4), (4, 5, 60, 3), (5, 7, 8, 1)
  `);
  await t.db.query(`
    INSERT INTO daemon_proposals (id, proposal_type, from_obs_id, to_obs_id, reason, status)
    VALUES (8, 'relation', 40, 41, 'open', 'pending')
  `);
}

const PROPOSAL_STATE = `
  SELECT proposal_type, from_obs_id, to_obs_id, from_entity_id, to_entity_id, reason, confidence, status, resolved_at
  FROM daemon_proposals ORDER BY proposal_type, from_entity_id, to_entity_id, from_obs_id, to_obs_id, status
`;

describe("runProposals", () => {
  test("proposes exactly what a whole-table pass proposed", async () => {
    await seedProposals();
    const result = await runProposals(t.env);
    const state = await rows(PROPOSAL_STATE);
    const proximity = (state as Array<{ proposal_type: string; status: string }>).filter(
      (p) => p.proposal_type === "proximity" && p.status === "pending"
    );
    // The three Hub proposals plus the five-link chain.
    assert.equal(proximity.length, 8);

    assert.deepEqual(plain(result), golden.proposalsResult);
    assert.deepEqual(plain(state), golden.proposals);
    assert.deepEqual(plain(await rows(`SELECT id, relation_proposed FROM co_surfacing ORDER BY id`)), golden.proposalsCo);
  });
});
