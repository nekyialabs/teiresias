import assert from "node:assert/strict";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import test from "node:test";

import { startTestDb } from "./helpers/test-db";
import { dbOf } from "../src/db";
import { vectorUpsert } from "../src/vectors";

const vec = (x: number) => Array.from({ length: 768 }, (_, i) => (i === 0 ? x : 0));

test("a dream vector is stored as source_type 'dream' with its own id", async () => {
  const { env, db, stop } = await startTestDb();
  try {
    await vectorUpsert(dbOf(env), [{ id: "dream-130", values: vec(1), model: WORKERS_EMBEDDING_MODEL, metadata: { source: "dream", content: "a dream" } }]);
    const { rows } = await db.query<{ source_type: string; source_id: number }>(
      `SELECT source_type, source_id FROM embeddings WHERE id = $1`,
      ["dream-130"],
    );
    assert.deepEqual(rows, [{ source_type: "dream", source_id: 130 }]);
  } finally {
    await stop();
  }
});

test("re-embedding a mislabelled dream fixes its label", async () => {
  const { env, db, stop } = await startTestDb();
  try {
    await db.query(
      `INSERT INTO embeddings (id, source_type, source_id, embedding, content, metadata, embedding_model)
       VALUES ('dream-7', 'unknown', 0, $1, 'old', '{}', '@cf/google/embeddinggemma-300m')`,
      [`[${vec(1).join(",")}]`],
    );
    await vectorUpsert(dbOf(env), [{ id: "dream-7", values: vec(0.5), model: WORKERS_EMBEDDING_MODEL, metadata: { source: "dream", content: "new" } }]);
    const { rows } = await db.query(`SELECT source_type, source_id FROM embeddings WHERE id = 'dream-7'`);
    assert.deepEqual(rows, [{ source_type: "dream", source_id: 7 }]);
  } finally {
    await stop();
  }
});
