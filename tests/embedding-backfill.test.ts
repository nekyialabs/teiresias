import assert from "node:assert/strict";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import { tagForTests } from "./helpers/tag";
import { after, before, beforeEach, test } from "node:test";

import { runEmbeddingBackfill } from "../src/daemon/embedding-backfill";
import type { Env } from "../src/types";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { dbOf } from "../src/db";
import { vectorUpsert } from "../src/vectors";

let t: TestDb;
let env: Env;
let entityId: number;

const vec = () => Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0));
const embedCalls: string[] = [];
const fakeEmbed = async (_env: Env, text: string) => {
  embedCalls.push(text);
  return tagForTests(vec());
};

before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
  // As the live house's minds are: set to "workers" (the 300m model) in so many words; these fixtures are vectors of that space.
  await t.db.exec(`INSERT INTO mind_settings (key, value) VALUES ('embedding_provider', '"workers"'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
  env = t.env;
  entityId = (await t.db.query<{ id: number }>(
    `INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person') RETURNING id`
  )).rows[0].id;
});

after(async () => {
  await t.stop();
});

beforeEach(async () => {
  embedCalls.length = 0;
  await t.db.exec(`DELETE FROM embeddings; DELETE FROM observations;`);
  // Tova's own vector, so the backfill's last steps (entities with none) have nothing to do here.
  await vectorUpsert(dbOf(t.env), [{ id: `entity-${entityId}`, values: tagForTests(vec()), model: WORKERS_EMBEDDING_MODEL, metadata: { source: "entity", name: "Tova" } }]);
});

// Direct SQL, the way the audit's un-embedded rows were created.
async function insertObs(content: string, addedAt: string, extra: { archived?: boolean } = {}): Promise<number> {
  return (await t.db.query<{ id: number }>(
    `INSERT INTO observations (entity_id, content, added_at, weight, certainty, source, context, archived_at)
     VALUES ($1, $2, $3, 'heavy', 'known', 'realization', 'research', $4) RETURNING id`,
    [entityId, content, addedAt, extra.archived ? "2026-08-01" : null]
  )).rows[0].id;
}

async function embeddingRows() {
  return (await t.db.query<{ id: string; source_type: string; source_id: number; content: string; metadata: Record<string, unknown> }>(
    `SELECT id, source_type, source_id, content, metadata FROM embeddings WHERE source_type <> 'entity' ORDER BY source_id`
  )).rows;
}

test("embeds live un-embedded observations in mind_write's shape; skips archived and already-embedded", async () => {
  const missing = await insertObs("remembers the orange hedge-apple", "2026-05-01T10:00:00Z");
  const archived = await insertObs("old and archived", "2026-04-01T10:00:00Z", { archived: true });
  const covered = await insertObs("already has a vector", "2026-03-01T10:00:00Z");
  // A vector under a stale entity id still covers the row (entity merge).
  await t.db.query(
    `INSERT INTO embeddings (id, source_type, source_id, embedding, content, metadata, embedding_model)
     VALUES ($1, 'observation', $2, $3, 'already has a vector', '{}', '@cf/google/embeddinggemma-300m')`,
    [`obs-999-${covered}`, covered, `[${vec().join(",")}]`]
  );

  const result = await runEmbeddingBackfill(env, { embed: fakeEmbed });

  assert.deepEqual(result, { embedded: 1, failed: 0 });
  assert.deepEqual(embedCalls, ["Tova: remembers the orange hedge-apple"]);
  const rows = await embeddingRows();
  assert.equal(rows.length, 2);
  const row = rows.find((r) => r.source_id === missing)!;
  assert.equal(row.id, `obs-${entityId}-${missing}`);
  assert.equal(row.source_type, "observation");
  assert.equal(row.content, "remembers the orange hedge-apple");
  assert.deepEqual(row.metadata, {
    source: "observation", entity: "Tova", content: "remembers the orange hedge-apple", context: "research",
    weight: "heavy", certainty: "known", observation_source: "realization",
    added_at: "2026-05-01T10:00:00.000Z",
  });
  assert.ok(!rows.some((r) => r.source_id === archived));

  // Nothing left to do: a second tick is a no-op.
  assert.deepEqual(await runEmbeddingBackfill(env, { embed: fakeEmbed }), { embedded: 0, failed: 0 });
});

test("capped per tick, oldest first", async () => {
  const ids: number[] = [];
  for (let i = 0; i < 25; i++) {
    ids.push(await insertObs(`obs ${i}`, new Date(Date.UTC(2026, 0, 1 + i)).toISOString()));
  }

  const first = await runEmbeddingBackfill(env, { embed: fakeEmbed });
  assert.deepEqual(first, { embedded: 20, failed: 0 });
  assert.deepEqual((await embeddingRows()).map((r) => r.source_id), ids.slice(0, 20));

  const second = await runEmbeddingBackfill(env, { embed: fakeEmbed });
  assert.deepEqual(second, { embedded: 5, failed: 0 });
  assert.equal((await embeddingRows()).length, 25);
});

test("a failed embed is logged and retried next tick; the rest of the batch still lands", async () => {
  const bad = await insertObs("the embedder chokes on this", "2026-01-01T00:00:00Z");
  const good = await insertObs("this one is fine", "2026-01-02T00:00:00Z");
  let failing = true;
  const flaky = async (e: Env, text: string) => {
    if (failing && text.includes("chokes")) throw new Error("embedder 503");
    return fakeEmbed(e, text);
  };

  assert.deepEqual(await runEmbeddingBackfill(env, { embed: flaky }), { embedded: 1, failed: 1 });
  assert.deepEqual((await embeddingRows()).map((r) => r.source_id), [good]);

  failing = false;
  assert.deepEqual(await runEmbeddingBackfill(env, { embed: flaky }), { embedded: 1, failed: 0 });
  assert.deepEqual((await embeddingRows()).map((r) => r.source_id), [bad, good]);
});

test("a row deleted or edited while its embed is in flight leaves no stale vector", async () => {
  // Found by the adversarial review: the embed takes seconds, the row can change.
  const deleted = await insertObs("secret to delete", "2026-05-01T10:00:00Z");
  const edited = await insertObs("before the edit", "2026-05-02T10:00:00Z");
  const racing = async (_env: Env, text: string) => {
    if (text.includes("secret to delete")) await t.db.query(`DELETE FROM observations WHERE id = $1`, [deleted]);
    if (text.includes("before the edit")) await t.db.query(`UPDATE observations SET content = 'after the edit' WHERE id = $1`, [edited]);
    return vec();
  };
  const r = await runEmbeddingBackfill(env, { embed: racing });
  assert.equal(r.embedded, 0);
  assert.deepEqual(await embeddingRows(), [], "no orphaned or stale vectors");

  // Next tick, the edited row is embedded with its current text.
  await runEmbeddingBackfill(env, { embed: fakeEmbed });
  const rows = await embeddingRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].source_id, edited);
  assert.equal(rows[0].content, "after the edit");
});

test("a row the embedder keeps refusing is passed over after 3 tries, so the rows behind it get their vectors (0026)", async () => {
  await t.db.exec(`DELETE FROM embed_attempts`);
  const stuck = await insertObs("POISON one the embedder refuses", "2026-01-01T00:00:00Z");
  const next = await insertObs("a plain one behind it", "2026-01-02T00:00:00Z");
  const refusing = async (e: Env, text: string) => {
    if (text.includes("POISON")) throw new Error("400 input refused");
    return fakeEmbed(e, text);
  };
  const tries = async () => Number((await t.db.query<{ tries: number }>(`SELECT tries FROM embed_attempts WHERE observation_id = $1`, [stuck])).rows[0]?.tries ?? 0);
  // A cap of 1: the stuck row is the oldest and takes it every tick, until it is passed over.
  for (let tick = 1; tick <= 3; tick++) {
    const r = await runEmbeddingBackfill(env, { cap: 1, embed: refusing });
    assert.deepEqual(r, { embedded: 0, failed: 1 }, `tick ${tick}`);
    assert.equal(await tries(), tick);
  }
  const r = await runEmbeddingBackfill(env, { cap: 1, embed: refusing });
  assert.equal(r.embedded, 1, "the row behind it is embedded");
  assert.deepEqual((await embeddingRows()).map((row) => row.source_id), [next]);

  // A day on it is tried again; when it embeds, its count goes.
  await t.db.query(`UPDATE embed_attempts SET last_tried_at = NOW() - INTERVAL '25 hours' WHERE observation_id = $1`, [stuck]);
  const again = await runEmbeddingBackfill(env, { cap: 1, embed: fakeEmbed });
  assert.equal(again.embedded, 1);
  assert.equal(await tries(), 0);
});

test("an outage is not counted against the row", async () => {
  await t.db.exec(`DELETE FROM embed_attempts`);
  const id = await insertObs("waiting through an outage", "2026-01-01T00:00:00Z");
  const { EmbedBreakerOpen } = await import("../src/shared/embedding-providers");
  const down = async () => { throw new EmbedBreakerOpen(30_000); };
  for (let i = 0; i < 4; i++) await runEmbeddingBackfill(env, { cap: 1, embed: down as never });
  assert.equal((await t.db.query(`SELECT 1 FROM embed_attempts WHERE observation_id = $1`, [id])).rows.length, 0);
});
