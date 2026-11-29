import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { computeParity, latestParity, PARITY_STEP, runParityCheck } from "../src/daemon/parity";
import { handleMindHealth } from "../src/tools/mind/health";
import { handleMindWrite } from "../src/tools/mind/write";
import { writeDerived } from "../src/memory/derive";
import { daemonContext } from "../src/memory/context";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { startTestDb, type TestDb } from "./helpers/test-db";

// Phase 3 step 4: the nightly parity check. New rows with no written_by are a
// writer that missed the layer; derived rows with no citations break "cite,
// don't assert". Both are reported in mind_health.

let t: TestDb;
let restoreEmbedder: () => void;

before(async () => {
  restoreEmbedder = setEmbedderForTests(async () => Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));
  t = await startTestDb();
});

after(async () => {
  restoreEmbedder();
  await t.stop();
});

beforeEach(async () => {
  await t.db.exec(`
    DELETE FROM migration_reports; DELETE FROM citations; DELETE FROM relations; DELETE FROM threads;
    DELETE FROM journals; DELETE FROM observations; DELETE FROM entities; DELETE FROM embeddings;
    DELETE FROM dreams; DELETE FROM context_entries; DELETE FROM relational_state;
  `);
});

async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await t.db.query<T>(sql, params)).rows;
}

const HOUR = 60 * 60 * 1000;

test("computeParity: a new legacy-shaped row is counted; old rows and layer rows are not", async () => {
  const tova = (await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person') RETURNING id`))[0].id;
  // Legacy past: older than the window, never counted.
  await t.db.query(`INSERT INTO observations (entity_id, content, added_at) VALUES ($1, 'last week', NOW() - INTERVAL '7 days')`, [tova]);
  // A writer that missed the layer, today.
  const missed = (await rows<{ id: number }>(`INSERT INTO observations (entity_id, content) VALUES ($1, 'raw insert') RETURNING id`, [tova]))[0].id;
  await t.db.query(`INSERT INTO threads (id, thread_type, content) VALUES ('thread-raw', 'intention', 'raw thread')`);
  // Through the layer: counted nowhere.
  await handleMindWrite(t.env, { type: "observation", entity_name: "Tova", observations: ["through the door"] });

  const report = await computeParity(t.env, new Date(Date.now() - 24 * HOUR));
  assert.deepEqual(report.missing_written_by, {
    observations: { count: 1, sample_ids: [String(missed)] },
    threads: { count: 1, sample_ids: ["thread-raw"] },
  });
  assert.deepEqual(report.uncited_derived, {});
  assert.deepEqual(report.skipped, []);
});

test("computeParity: the dream pass has moved, so a raw dream insert is a missed writer", async () => {
  const dream = (await rows<{ id: number }>(
    `INSERT INTO dreams (dream_date, content) VALUES ('2026-09-26', 'a river of keys') RETURNING id`
  ))[0].id;
  const report = await computeParity(t.env, new Date(Date.now() - 24 * HOUR));
  assert.deepEqual(report.missing_written_by, { dreams: { count: 1, sample_ids: [String(dream)] } });
});

test("computeParity: context_entries waits for its backfill, since an edit looks like a new row", async () => {
  const since = new Date(Date.now() - 24 * HOUR);
  // A legacy entry from last month, edited today.
  await t.db.query(`INSERT INTO context_entries (id, scope, content, updated_at) VALUES ('ctx-old', 'house', 'x', NOW() - INTERVAL '30 days')`);
  await t.db.query(`UPDATE context_entries SET content = 'y', updated_at = NOW() WHERE id = 'ctx-old'`);
  await t.db.query(`INSERT INTO context_entries (id, scope, content, updated_at) VALUES ('ctx-older', 'house', 'z', NOW() - INTERVAL '40 days')`);
  let report = await computeParity(t.env, since);
  assert.deepEqual(report.missing_written_by, {});
  assert.deepEqual(report.skipped, ["context_entries"]);

  // After the backfill every legacy row has a written_by; a raw insert now counts.
  await t.db.query(`UPDATE context_entries SET written_by = 'legacy', known_as = 'unknown', provenance_basis = 'backfill:test'`);
  await t.db.query(`INSERT INTO context_entries (id, scope, content) VALUES ('ctx-raw', 'house', 'raw')`);
  report = await computeParity(t.env, since);
  assert.deepEqual(report.missing_written_by, { context_entries: { count: 1, sample_ids: ["ctx-raw"] } });
  assert.deepEqual(report.skipped, []);
});

test("computeParity: a derived row with no citations is counted at any age; cited and backfilled ones are not", async () => {
  const tova = (await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person') RETURNING id`))[0].id;
  const bare = (await rows<{ id: number }>(
    `INSERT INTO journals (entry_date, content, journal_type, known_as, written_by, created_at)
     VALUES ('2026-01-01', 'uncited reading', 'reflection', 'derived', 'daemon:reflection', NOW() - INTERVAL '90 days') RETURNING id`
  ))[0].id;
  await t.db.query(
    `INSERT INTO journals (entry_date, content, journal_type, known_as, written_by, provenance_basis)
     VALUES ('2026-01-02', 'old reflection', 'reflection', 'derived', 'daemon:reflection', 'backfill:journal_type')`
  );
  const source = (await rows<{ id: number }>(`INSERT INTO observations (entity_id, content) VALUES ($1, 'x') RETURNING id`, [tova]))[0].id;
  await writeDerived(t.env, daemonContext("reflection"), "journals",
    { entry_date: "2026-09-26", content: "cited reading", journal_type: "reflection" },
    [{ sourceTable: "observations", sourceId: source, role: "reflects_on" }]);

  const report = await computeParity(t.env, new Date(Date.now() - 24 * HOUR));
  assert.deepEqual(report.uncited_derived, { journals: { count: 1, sample_ids: [String(bare)] } });
});

test("runParityCheck: once per night, each window starting where the last one ended", async () => {
  const now = new Date();
  const first = await runParityCheck(t.env, now);
  assert.ok(first);
  assert.equal(first.until, now.toISOString());
  assert.equal(new Date(first.since).getTime(), now.getTime() - 24 * HOUR);

  // The night's later ticks do nothing.
  assert.equal(await runParityCheck(t.env, new Date(now.getTime() + 2 * HOUR)), null);

  const next = new Date(now.getTime() + 21 * HOUR);
  const second = await runParityCheck(t.env, next);
  assert.ok(second);
  assert.equal(second.since, first.until);

  const stored = await rows<{ step: string; item: string }>(`SELECT step, item FROM migration_reports ORDER BY at`);
  assert.deepEqual(stored, [{ step: PARITY_STEP, item: "nightly" }, { step: PARITY_STEP, item: "nightly" }]);
  const latest = await latestParity(t.env);
  assert.equal(latest?.report.since, first.until);
});

test("mind_health shows the parity report, and says when none has run", async () => {
  const before = await handleMindHealth(t.env);
  assert.match(before, /PROVENANCE PARITY/);
  assert.match(before, /Last check:\s+not run yet/);

  const tova = (await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person') RETURNING id`))[0].id;
  await t.db.query(`INSERT INTO observations (entity_id, content) VALUES ($1, 'a'), ($1, 'b')`, [tova]);
  await t.db.query(`INSERT INTO relations (from_entity, to_entity, relation_type) VALUES ('Tova', 'Rusty', 'is')`);
  // Two feelings toward a name no entity has: one name, counted once.
  await t.db.query(`INSERT INTO relational_state (person, feeling, intensity) VALUES ('Tova Lusk', 'warm', 'present'), ('Tova Lusk', 'fond', 'present')`);
  await runParityCheck(t.env);

  const out = await handleMindHealth(t.env);
  assert.match(out, /No written_by:\s+3 new rows \(observations 2, relations 1\)/);
  assert.match(out, /Uncited derived:\s+0/);
  assert.match(out, /Unresolved links: 2 /);
  assert.doesNotMatch(out, /Not moved yet/);
});
