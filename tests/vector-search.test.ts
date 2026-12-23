import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { startTestDb, type TestDb } from "./helpers/test-db";
import { dbOf } from "../src/db";
import { vectorSearch } from "../src/vectors";

// Deterministic fake embeddings: a seeded PRNG so every run crafts the same
// neighbourhood, and no test ever reaches the embedding API.
function prng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A unit vector near `axis`: mostly the axis, plus seeded noise of size `spread`. */
function near(axis: number, spread: number, rand: () => number): number[] {
  const v = Array.from({ length: 768 }, () => (rand() - 0.5) * spread);
  v[axis] += 1;
  const m = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  return v.map((x) => x / m);
}

const sql = (v: number[]) => `[${v.join(",")}]`;

let t: TestDb;
before(async () => {
  t = await startTestDb();
  // At production size (~5k embeddings per mind) the planner answers these
  // queries from the HNSW index; at a few hundred test rows it would sort
  // the whole table instead and hide every index-shaped bug. PGlite is one
  // session behind the socket, so these settings reach the production
  // client's connections too.
  await t.db.exec(`SET enable_seqscan = off; SET enable_bitmapscan = off;`);
});
after(async () => {
  await t.stop();
});
beforeEach(async () => {
  await t.db.exec(`DELETE FROM embeddings; DELETE FROM observations; DELETE FROM entities;`);
});

async function insertEmbedding(id: string, sourceType: string, sourceId: number, v: number[]) {
  await t.db.query(
    `INSERT INTO embeddings (id, source_type, source_id, embedding, content, metadata, embedding_model)
     VALUES ($1, $2, $3, $4, $5, $6, '@cf/google/embeddinggemma-300m')`,
    [id, sourceType, sourceId, sql(v), id, JSON.stringify({ source: sourceType, content: id })],
  );
}

test("a topK above the HNSW default candidate list (40) returns topK rows", async () => {
  const rand = prng(1);
  for (let i = 1; i <= 300; i++) await insertEmbedding(`obs-1-${i}`, "observation", i, near(0, 0.6, rand));
  const res = await vectorSearch(dbOf(t.env), near(0, 0.6, prng(99)), { topK: 100, returnMetadata: "all" });
  assert.equal(res.matches.length, 100);
  // Still nearest-first, and the result shape is unchanged.
  for (let i = 1; i < res.matches.length; i++) {
    assert.ok(res.matches[i - 1].score >= res.matches[i].score);
  }
  assert.deepEqual(Object.keys(res.matches[0]).sort(), ["id", "metadata", "score"]);
});

test("a sourceTypes filter returns only that type even when others own the neighbourhood", async () => {
  const rand = prng(2);
  // 300 entity vectors crowd the query's neighbourhood; the images sit further out.
  for (let i = 1; i <= 300; i++) await insertEmbedding(`entity-${i}`, "entity", i, near(0, 0.3, rand));
  for (let i = 1; i <= 6; i++) await insertEmbedding(`img-${i}`, "image", i, near(0, 3, rand));
  const res = await vectorSearch(dbOf(t.env), near(0, 0.3, prng(98)), {
    topK: 5,
    returnMetadata: "all",
    filter: { sourceTypes: ["image"] },
  });
  assert.equal(res.matches.length, 5);
  assert.ok(res.matches.every((m) => m.id.startsWith("img-")), res.matches.map((m) => m.id).join(","));
});

test("excludeSourceTypes drops a type without starving the rest", async () => {
  const rand = prng(3);
  for (let i = 1; i <= 200; i++) await insertEmbedding(`dream-${i}`, "dream", i, near(0, 0.3, rand));
  for (let i = 1; i <= 12; i++) await insertEmbedding(`obs-1-${i}`, "observation", i, near(0, 3, rand));
  const res = await vectorSearch(dbOf(t.env), near(0, 0.3, prng(97)), {
    topK: 10,
    returnMetadata: "all",
    filter: { excludeSourceTypes: ["dream"] },
  });
  assert.equal(res.matches.length, 10);
  assert.ok(res.matches.every((m) => m.id.startsWith("obs-")));
});

test("archivedObservationsOnly finds archived observations behind a crowd of active ones", async () => {
  const rand = prng(4);
  const [{ id: entityId }] = (
    await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person') RETURNING id`)
  ).rows;
  for (let i = 1; i <= 150; i++) {
    const archived = i > 140; // 10 archived, all further from the query than the active 140
    const { rows } = await t.db.query<{ id: number }>(
      `INSERT INTO observations (entity_id, content, archived_at) VALUES ($1, $2, ${archived ? "NOW()" : "NULL"}) RETURNING id`,
      [entityId, `obs ${i}`],
    );
    await insertEmbedding(`obs-${entityId}-${rows[0].id}`, "observation", rows[0].id, near(0, archived ? 3 : 0.3, rand));
  }
  // An entity vector right on the query must not leak through either.
  await insertEmbedding("entity-1", "entity", 1, near(0, 0.01, rand));
  const res = await vectorSearch(dbOf(t.env), near(0, 0.3, prng(96)), {
    topK: 20,
    returnMetadata: "all",
    filter: { archivedObservationsOnly: true },
  });
  assert.equal(res.matches.length, 10);
  const ids = res.matches.map((m) => Number(m.id.split("-")[2]));
  const { rows } = await t.db.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM observations WHERE id = ANY($1) AND archived_at IS NOT NULL`,
    [ids],
  );
  assert.equal(rows[0].n, 10);
});
