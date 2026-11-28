import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { editObservation } from "../src/memory/observations";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { dbOf } from "../src/db";
import { vectorUpsert } from "../src/vectors";

let t: TestDb, id: number, entityId: number;
let restore: (() => void) | undefined;
const vector = (axis: number) => Array.from({ length: 768 }, (_, i) => i === axis ? 1 : 0);
function deferred<T>() { let resolve!: (v: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }
before(async () => { t = await startTestDb(); await allowExternalFlowsForTests(t); });
after(async () => { await t.stop(); });
afterEach(() => { restore?.(); restore = undefined; });
beforeEach(async () => {
  await t.db.exec(`DELETE FROM embeddings; DELETE FROM observations; DELETE FROM entities;`);
  entityId = (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Maud', 'person') RETURNING id`)).rows[0].id;
  id = (await t.db.query<{ id: number }>(`INSERT INTO observations (entity_id, content, weight) VALUES ($1, 'original text', 'light') RETURNING id`, [entityId])).rows[0].id;
  await vectorUpsert(dbOf(t.env), [{ id: `obs-${entityId}-${id}`, values: vector(0), model: WORKERS_EMBEDDING_MODEL,
    metadata: { content: "original text", weight: "light" } }]);
});
async function stored() {
  return (await t.db.query<{ content: string; metadata: { weight: string }; embedding: string }>(
    `SELECT content, metadata, embedding::text AS embedding FROM embeddings WHERE id = $1`, [`obs-${entityId}-${id}`])).rows[0];
}

test("a slower older edit cannot replace the newer edit's embedding", async () => {
  const began = deferred<void>(), older = deferred<number[]>();
  restore = setEmbedderForTests(async (_env, text) => {
    if (text.endsWith("older edit")) { began.resolve(); return older.promise; }
    return vector(2);
  });
  const first = editObservation(t.env, id, { content: "older edit" });
  await began.promise;
  assert.equal((await editObservation(t.env, id, { content: "newer edit" })).reembedded, true);
  older.resolve(vector(1));
  assert.equal((await first).reembedded, false);
  assert.equal((await stored()).content, "newer edit");
  assert.deepEqual(JSON.parse((await stored()).embedding), vector(2));
});

test("a row deleted while embedding is pending cannot have its vector recreated", async () => {
  const began = deferred<void>(), answer = deferred<number[]>();
  restore = setEmbedderForTests(async () => { began.resolve(); return answer.promise; });
  const pending = editObservation(t.env, id, { content: "pending edit" });
  await began.promise;
  await t.db.query(`DELETE FROM observations WHERE id = $1`, [id]);
  await t.db.query(`DELETE FROM embeddings WHERE id = $1`, [`obs-${entityId}-${id}`]);
  answer.resolve(vector(1));
  assert.equal((await pending).reembedded, false);
  assert.equal(await stored(), undefined);
});

test("a metadata-only edit does not discard a still-valid pending text vector or restore stale weight", async () => {
  const began = deferred<void>(), answer = deferred<number[]>();
  restore = setEmbedderForTests(async () => { began.resolve(); return answer.promise; });
  const pending = editObservation(t.env, id, { content: "current text" });
  await began.promise;
  await editObservation(t.env, id, { weight: "heavy" });
  answer.resolve(vector(1));
  assert.equal((await pending).reembedded, true);
  assert.equal((await stored()).content, "current text");
  assert.equal((await stored()).metadata.weight, "heavy");
});

test("a later same-text edit's already-stored vector wins over an earlier answer", async () => {
  const began = deferred<void>(), answer = deferred<number[]>();
  let calls = 0;
  restore = setEmbedderForTests(async () => {
    if (++calls === 1) { began.resolve(); return answer.promise; }
    return vector(2);
  });
  const pending = editObservation(t.env, id, { content: "same text" });
  await began.promise;
  await editObservation(t.env, id, { content: "same text" });
  answer.resolve(vector(1));
  assert.equal((await pending).reembedded, false);
  assert.deepEqual(JSON.parse((await stored()).embedding), vector(2));
});

test("with versions untracked, a kept same-text vector still takes the weight of a metadata-only edit that landed after it", async () => {
  const began = deferred<void>(), answer = deferred<number[]>();
  let calls = 0;
  restore = setEmbedderForTests(async () => {
    if (++calls === 1) { began.resolve(); return answer.promise; }
    return vector(2);
  });
  await t.db.exec(`ALTER TABLE observation_versions RENAME TO observation_versions_away`);
  try {
    const pending = editObservation(t.env, id, { content: "same text" });
    await began.promise;
    await editObservation(t.env, id, { content: "same text", weight: "heavy" });
    assert.equal((await stored()).metadata.weight, "heavy");
    await editObservation(t.env, id, { weight: "light" });
    assert.equal((await stored()).metadata.weight, "heavy");
    answer.resolve(vector(1));
    assert.equal((await pending).reembedded, false);
    assert.equal((await stored()).metadata.weight, "light");
    assert.equal((await stored()).content, "same text");
    assert.deepEqual(JSON.parse((await stored()).embedding), vector(2));
  } finally {
    await t.db.exec(`ALTER TABLE observation_versions_away RENAME TO observation_versions`);
  }
});
