/**
 * The Phase B measuring program (scripts/maintenance/lib/measure-mind.ts): every section is measured on a small mind,
 * nothing is written (it runs READ ONLY and rolls back), and no memory's words are printed; the names of things only
 * when asked.
 */

import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { getPool } from "../src/pool";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import { dbOf } from "../src/db";
import { vectorUpsert } from "../src/vectors";
import { measureMind } from "../scripts/maintenance/lib/measure-mind";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;

function vec(i: number): number[] {
  const v = Array.from({ length: 768 }, () => 0);
  v[i % 768] = 1;
  v[(i * 7 + 3) % 768] = 0.5;
  return v;
}

before(async () => {
  t = await startTestDb();
  const ids: number[] = [];
  for (const name of ["Quince", "Yarrow", "Sorrel"]) {
    ids.push((await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, 'concept') RETURNING id`, [name])).rows[0].id);
  }
  for (let i = 0; i < 40; i++) {
    const e = ids[i % 3];
    const o = (await t.db.query<{ id: number }>(
      `INSERT INTO observations (entity_id, content, added_at) VALUES ($1, $2, NOW() - ($3 || ' days')::interval) RETURNING id`,
      [e, `SECRETWORDS memory number ${i}`, String(i % 9)])).rows[0].id;
    await vectorUpsert(dbOf(t.env), [{ id: `obs-${e}-${o}`, values: vec(i), model: WORKERS_EMBEDDING_MODEL, metadata: { source: "observation" } }]);
  }
  await t.db.exec(`INSERT INTO night_log (tick_at, night, pass, ok, ms, n) VALUES (NOW() - interval '1 hour', true, 'Proposals', true, 120, 1), (NOW() - interval '1 hour', true, 'Novelty', false, 30, null)`);
});
after(async () => { await t.stop(); });

const counts = async () => (await t.db.query(`SELECT (SELECT COUNT(*) FROM observations) o, (SELECT COUNT(*) FROM embeddings) e, (SELECT COUNT(*) FROM daemon_proposals) p, (SELECT COUNT(*) FROM night_log) n`)).rows[0];

async function measure(names: boolean): Promise<string> {
  const client = await getPool(t.env.POSTGRES.connectionString).connect();
  try {
    return await measureMind(client, "WREN", { timeZone: "Europe/London", model: WORKERS_EMBEDDING_MODEL, sample: 10, names });
  } finally {
    client.release();
  }
}

test("every section is measured, nothing is written, and no memory's words are printed", async () => {
  const before = await counts();
  const report = await measure(false);
  for (const heading of ["Size and settings", "B1. The night", "B1. Proximity offers", "B2. Search accuracy", "B3. Which indexes"]) {
    assert.match(report, new RegExp(`## ${heading.replace(/[.]/g, "\\.")}`), heading);
  }
  assert.doesNotMatch(report, /Not measured/, report);
  assert.match(report, /\| Proposals \| 1 \| 120 \| 120 \| 0 \|/);
  assert.match(report, /\| Novelty \| 1 \| 30 \| 30 \| 1 \|/);
  assert.match(report, /Average share of the exact top 10 that the index found \| \d+\.\d%/);
  assert.match(report, /idx_embeddings_hnsw/);
  assert.doesNotMatch(report, /SECRETWORDS/);
  assert.doesNotMatch(report, /Quince|Yarrow|Sorrel/, "names only when asked");
  assert.deepEqual(await counts(), before);
});

test("with names, the proximity pairs are named", async () => {
  const report = await measure(true);
  assert.match(report, /(Quince|Yarrow|Sorrel) ↔ (Quince|Yarrow|Sorrel)/);
});

test("it cannot write: the transaction is read-only", async () => {
  const client = await getPool(t.env.POSTGRES.connectionString).connect();
  try {
    await client.query("BEGIN READ ONLY");
    await assert.rejects(client.query(`INSERT INTO night_log (tick_at, night, pass, ok) VALUES (NOW(), true, 'x', true)`), /read-only/);
    await client.query("ROLLBACK");
  } finally {
    client.release();
  }
});
