// Review 2026-09-29 item 7: the read-only counts behind
// scripts/maintenance/forgetting-counts.ts, on a seeded PGlite.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { countForgetting, renderForgetting } from "../src/memory/forgetting-counts";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;

before(async () => {
  t = await startTestDb();
});

after(async () => {
  await t.stop();
});

const NOW = new Date("2026-10-02T12:00:00Z");
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86400000).toISOString();

async function obs(fields: Record<string, unknown> = {}): Promise<number> {
  const entity = (await t.db.query<{ id: number }>(
    `INSERT INTO entities (name, entity_type) VALUES ('E' || (random()*1e9)::bigint, 'concept') RETURNING id`
  )).rows[0].id;
  const cols = ["entity_id", "content", "weight", "added_at", ...Object.keys(fields)];
  const vals = [entity, "x", "medium", daysAgo(60), ...Object.values(fields)];
  return (await t.db.query<{ id: number }>(
    `INSERT INTO observations (${cols.join(", ")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`,
    vals
  )).rows[0].id;
}

async function orphan(id: number, markedDaysAgo: number): Promise<void> {
  await t.db.query(`INSERT INTO orphan_observations (observation_id, first_marked) VALUES ($1, $2)`, [id, daysAgo(markedDaysAgo)]);
}

test("forgetting counts: each signal counted from the schema, and nothing changes", async () => {
  // Live orphans.
  const plain = await obs();
  await orphan(plain, 20);
  const readOld = await obs({ access_count: 2, last_accessed_at: daysAgo(45) }); // read, not in 30 days
  await orphan(readOld, 20);
  const readRecent = await obs({ access_count: 1, last_accessed_at: daysAgo(3) }); // read in 30 days
  await orphan(readRecent, 20);
  const surfaced = await obs({ last_surfaced_at: daysAgo(5), surface_count: 1 }); // rose after marking
  await orphan(surfaced, 20);
  const surfacedBefore = await obs({ last_surfaced_at: daysAgo(25), surface_count: 1 }); // before marking: not later
  await orphan(surfacedBefore, 20);
  const newer = await obs();
  const replaced = await obs({ superseded_by: newer, valid_until: daysAgo(10) });
  await orphan(replaced, 20);

  // Live, not orphans.
  await obs({ access_count: 5, last_accessed_at: daysAgo(1) });

  // Archived.
  await obs({ archived_at: daysAgo(10), last_accessed_at: daysAgo(15) }); // read 5 days before archive
  await obs({ archived_at: daysAgo(10), last_accessed_at: daysAgo(70) }); // read long before
  await obs({ archived_at: daysAgo(10), last_accessed_at: daysAgo(2) }); // read after archive
  await obs({ archived_at: daysAgo(10) }); // never read
  const archivedOld = await obs();
  await obs({ archived_at: daysAgo(4), superseded_by: archivedOld });
  // An orphan row on an archived observation is not live.
  const archivedOrphan = await obs({ archived_at: daysAgo(1) });
  await orphan(archivedOrphan, 20);

  const snapshot = async () => [
    (await t.db.query(`SELECT * FROM observations ORDER BY id`)).rows,
    (await t.db.query(`SELECT * FROM orphan_observations ORDER BY id`)).rows,
  ];
  const beforeRows = await snapshot();

  const c = await countForgetting(t.env, { now: NOW, samples: true });
  assert.deepEqual(c, {
    liveRows: 9,
    liveOrphans: 6,
    orphansReadEver: 2,
    orphansRead30d: 1,
    orphansReadEither: 2,
    orphansSurfacedLater: 1,
    orphansSuperseded: 1,
    archivedRows: 6,
    archivedReadBefore: 1,
    archivedReadAfter: 1,
    superseded: 2,
    supersededLive: 1,
    samplePairs: [
      [archivedOld + 1, archivedOld],
      [replaced, newer],
    ],
  });
  assert.deepEqual(await snapshot(), beforeRows);

  const text = renderForgetting("SILAS", c);
  assert.match(text, /^== SILAS ==\nlive observations: 9\nlive orphans: 6 \(67%\)/);
  assert.match(text, /newest 2 pairs, old id -> superseded by: \d+->\d+, \d+->\d+$/);
  assert.doesNotMatch(text, /\bx\b/, "no content, ids only");

  const plainCounts = await countForgetting(t.env, { now: NOW });
  assert.equal(plainCounts.samplePairs, undefined);
  assert.doesNotMatch(renderForgetting("GRAIN", plainCounts), /pairs/);
});
