import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { handleMindHealth } from "../src/tools/mind/health";
import { handleMindSurface } from "../src/tools/dream/resonant";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import { setEmbeddingProvidersForTests } from "../src/shared/mind-helpers";
import { startTestDb, type TestDb } from "./helpers/test-db";
import { dbOf } from "../src/db";
import { vectorUpsert } from "../src/vectors";

let t: TestDb;
let restore: () => void;
before(async () => {
  t = await startTestDb();
  await t.db.exec(`INSERT INTO mind_settings (key, value) VALUES ('embedding_provider', '"workers"')`);
  restore = setEmbeddingProvidersForTests({ workers: {
    model: WORKERS_EMBEDDING_MODEL,
    embed: async (_env, texts) => texts.map(() => Array.from({ length: 768 }, (_, i) => i === 0 ? 1 : 0)),
  } });
});
after(async () => { restore(); await t.stop(); });
beforeEach(async () => {
  await t.db.exec(`DELETE FROM embeddings; DELETE FROM observations; DELETE FROM entities; DELETE FROM subconscious;`);
});

async function observation(content: string, novelty: number | null, similarity?: number) {
  const entity = await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, 'concept') RETURNING id`, [content]);
  const entityId = entity.rows[0].id;
  const obs = await t.db.query<{ id: number }>(
    `INSERT INTO observations (entity_id, content, weight, novelty_score) VALUES ($1, $2, 'light', $3) RETURNING id`,
    [entityId, content, novelty],
  );
  if (similarity !== undefined) {
    const values = Array.from({ length: 768 }, (_, i) => i === 0 ? similarity : i === 1 ? Math.sqrt(1 - similarity ** 2) : 0);
    await vectorUpsert(dbOf(t.env), [{ id: `obs-${entityId}-${obs.rows[0].id}`, values, model: WORKERS_EMBEDDING_MODEL,
      metadata: { source: "observation", content, entity: content } }]);
  }
}

test("queue surfacing reports zero novelty as 0%, while missing novelty keeps the 100% default", async () => {
  await observation("fully familiar", 0);
  await observation("novelty not recorded", null);
  const output = await handleMindSurface(t.env, { limit: 2 });
  assert.match(output, /novelty: 0%[^\n]*\n\*\*fully familiar\*\*/);
  assert.match(output, /novelty: 100%[^\n]*\n\*\*novelty not recorded\*\*/);
});

test("a fully familiar observation receives no novelty boost in resonant ranking", async () => {
  await observation("fully familiar", 0, 0.90);
  await observation("genuinely novel", 1, 0.85);
  const output = await handleMindSurface(t.env, { query: "memory", limit: 2 });
  assert.ok(output.includes("fully familiar") && output.includes("genuinely novel"), output);
  assert.ok(output.indexOf("genuinely novel") < output.indexOf("fully familiar"), output);
});

test("health reports a measured average novelty of zero rather than unavailable", async () => {
  await observation("fully familiar", 0);
  const output = await handleMindHealth(t.env);
  assert.match(output, /Avg Novelty: +0\.00/);
});
