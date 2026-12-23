/**
 * The observation filters of a vector or word search (vectors.ts buildFilterSql: current only, entity, source, weight)
 * are one lookup of the row's own observation by its key, not an EXISTS (27 Nov 2026, the optimisation plan's A2). An
 * EXISTS let Postgres hash every observation before walking the vector index; the lookup only reads the rows the walk
 * reaches. The answer must be the same, so every case the old EXISTS decided is pinned here: a superseded row, one
 * expired, one valid into the future, a vector whose observation row is gone, other kinds, and each filter with another.
 */

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { dbOf } from "../src/db";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import { vectorLexical, vectorSearch, vectorUpsert, type VectorQueryFilter } from "../src/vectors";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
before(async () => { t = await startTestDb(); });
after(async () => { await t.stop(); });

function near(i: number): number[] {
  const v = Array.from({ length: 768 }, () => 0);
  v[0] = 1;
  v[1] = i / 100;
  return v;
}

let n = 0;
async function obs(entity: number, entityName: string, label: string, cols: { superseded?: boolean; validUntil?: string; source?: string; weight?: string; vector?: boolean; row?: boolean } = {}): Promise<string> {
  n++;
  let id = 100_000 + n;
  if (cols.row !== false) {
    id = (await dbOf(t.env).one<{ id: number }>(
      `INSERT INTO observations (entity_id, content, weight, source, valid_until) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [entity, `${label} the brass compass`, cols.weight ?? "medium", cols.source ?? "conversation", cols.validUntil ?? null]))!.id;
    if (cols.superseded) {
      const newer = (await dbOf(t.env).one<{ id: number }>(
        `INSERT INTO observations (entity_id, content, supersedes) VALUES ($1, 'a newer word on it', $2) RETURNING id`, [entity, id]))!.id;
      await t.db.query(`UPDATE observations SET superseded_by = $2 WHERE id = $1`, [id, newer]);
    }
  }
  const vid = `obs-${entity}-${id}`;
  if (cols.vector !== false) {
    await vectorUpsert(dbOf(t.env), [{ id: vid, values: near(n), model: WORKERS_EMBEDDING_MODEL, metadata: { source: "observation", entity: entityName, content: `${label} the brass compass` } }]);
  }
  return label;
}

const labels = (ms: Array<{ metadata?: Record<string, unknown> }>) =>
  ms.map((m) => String(m.metadata?.content ?? "").split(" ")[0]).filter(Boolean).sort();

async function both(filter: VectorQueryFilter): Promise<{ meaning: string[]; words: string[] }> {
  const meaning = await vectorSearch(dbOf(t.env), near(0), { topK: 50, returnMetadata: "all", filter, embeddingModel: WORKERS_EMBEDDING_MODEL });
  const words = await vectorLexical(dbOf(t.env), "brass compass", { topK: 50, filter, mode: "strict" });
  return { meaning: labels(meaning.matches), words: labels(words.matches) };
}

beforeEach(async () => {
  await t.db.exec(`TRUNCATE observations, entities, embeddings, journals RESTART IDENTITY CASCADE`);
  n = 0;
  const mara = (await dbOf(t.env).one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Mara', 'person') RETURNING id`))!.id;
  const kes = (await dbOf(t.env).one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Kes', 'person') RETURNING id`))!.id;
  await obs(mara, "Mara", "LIVE");
  await obs(mara, "Mara", "SUPERSEDED", { superseded: true });
  await obs(mara, "Mara", "EXPIRED", { validUntil: "2020-01-01" });
  await obs(mara, "Mara", "FUTURE", { validUntil: "2999-01-01" });
  await obs(mara, "Mara", "HEAVY", { weight: "heavy" });
  await obs(kes, "Kes", "KITLIVE", { source: "external" });
  await obs(kes, "Kes", "KITOLD", { superseded: true, source: "external" });
  // A vector whose observation row is gone: no observation, so no filter on observations keeps it.
  await obs(kes, "Kes", "ORPHAN", { row: false });
  const j = (await dbOf(t.env).one<{ id: number }>(`INSERT INTO journals (entry_date, content) VALUES ('2026-11-01', 'JOURNAL the brass compass') RETURNING id`))!.id;
  await vectorUpsert(dbOf(t.env), [{ id: `journal-${j}`, values: near(99), model: WORKERS_EMBEDDING_MODEL, metadata: { source: "journal", content: "JOURNAL the brass compass" } }]);
});

test("current only: superseded and expired rows, and a vector with no observation row, are left out; a future end date and other kinds stay", async () => {
  const r = await both({ currentObservationsOnly: true });
  assert.deepEqual(r.meaning, ["FUTURE", "HEAVY", "JOURNAL", "KITLIVE", "LIVE"]);
  assert.ok(!r.words.includes("SUPERSEDED") && !r.words.includes("EXPIRED") && !r.words.includes("KITOLD"), r.words.join(","));
  assert.ok(r.words.includes("LIVE") && r.words.includes("JOURNAL"), r.words.join(","));
});

test("no observation filter: every row is found, the orphan vector too", async () => {
  const r = await both({});
  assert.deepEqual(r.meaning, ["EXPIRED", "FUTURE", "HEAVY", "JOURNAL", "KITLIVE", "KITOLD", "LIVE", "ORPHAN", "SUPERSEDED"]);
});

test("current only with an entity, a source or a weight: every condition holds at once", async () => {
  assert.deepEqual((await both({ currentObservationsOnly: true, observationEntity: "kes" })).meaning, ["JOURNAL", "KITLIVE"]);
  assert.deepEqual((await both({ currentObservationsOnly: true, observationSource: "external" })).meaning, ["JOURNAL", "KITLIVE"]);
  assert.deepEqual((await both({ observationSource: "external" })).meaning, ["JOURNAL", "KITLIVE", "KITOLD"]);
  assert.deepEqual((await both({ currentObservationsOnly: true, observationWeight: "heavy" })).meaning, ["HEAVY", "JOURNAL"]);
  assert.deepEqual((await both({ observationEntity: "Nobody" })).meaning, ["JOURNAL"]);
});
