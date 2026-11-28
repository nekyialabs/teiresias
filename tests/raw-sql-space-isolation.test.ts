/**
 * The raw-SQL readers of embeddings (the named-entity pull, the invention
 * probe) hold the same space rule as vectors.ts: a mind sees only rows
 * stamped with its own model. A row with no stamp is of no space.
 */

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { pullEntityObservations } from "../src/tools/mind/search-entity";
import { pickRestatements } from "../scripts/maintenance/lib/invention-probe";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import { setEmbeddingProvidersForTests } from "../src/shared/mind-helpers";
import { resetEmbeddingProviderCacheForTests } from "../src/shared/mind-settings";
import { startTestDb, type TestDb } from "./helpers/test-db";
import { OTHER_EMBEDDING_MODEL, OTHER_EMBEDDING_PROVIDER, tagForTests } from "./helpers/tag";

let t: TestDb;
let restore: () => void;
before(async () => {
  t = await startTestDb();
  restore = setEmbeddingProvidersForTests({
    [OTHER_EMBEDDING_PROVIDER]: { model: OTHER_EMBEDDING_MODEL, embed: async () => [] },
    workers: { model: WORKERS_EMBEDDING_MODEL, embed: async () => [] },
  });
});
after(async () => { restore(); await t.stop(); });

const unit = (axis: number) => Array.from({ length: 768 }, (_, i) => (i === axis ? 1 : 0));
const lit = (v: number[]) => `[${v.join(",")}]`;
async function provider(json: string) {
  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('embedding_provider', $1::jsonb)
                    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`, [json]);
  resetEmbeddingProviderCacheForTests();
}

let entity = 0;
beforeEach(async () => {
  await t.db.exec(`TRUNCATE observations, entities, embeddings RESTART IDENTITY CASCADE`);
  entity = (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Maud', 'person') RETURNING id`)).rows[0].id;
});

/** An observation of Maud's with a vector on `axis`, stamped `model` (null: before 0055). */
async function seedObs(axis: number, model: string | null, stamped = true): Promise<number> {
  const id = (await t.db.query<{ id: number }>(
    `INSERT INTO observations (entity_id, content, known_as, written_by, weight) VALUES ($1, 'x', 'lived', 'self', 'light') RETURNING id`, [entity])).rows[0].id;
  if (stamped) {
    await t.db.query(`INSERT INTO embeddings (id, source_type, source_id, embedding, content, metadata, embedding_model)
                      VALUES ($1, 'observation', $2, $3, 'x', '{}', $4)`, [`obs-${entity}-${id}`, id, lit(unit(axis)), model]);
  } else {
    await t.db.query(`INSERT INTO embeddings (id, source_type, source_id, embedding, content, metadata)
                      VALUES ($1, 'observation', $2, $3, 'x', '{}')`, [`obs-${entity}-${id}`, id, lit(unit(axis))]);
  }
  return id;
}
const ids = (ms: Array<{ id: string }>) => ms.map((m) => m.id).sort();

test("the entity pull: a mind sees only the rows stamped with its own model, never an unstamped one", async () => {
  const other = await seedObs(0, OTHER_EMBEDDING_MODEL);
  const legacy = await seedObs(0, null);
  const w = await seedObs(0, WORKERS_EMBEDDING_MODEL);
  const name = (n: number) => `obs-${entity}-${n}`;

  await provider(`"${OTHER_EMBEDDING_PROVIDER}"`);
  assert.deepEqual(ids(await pullEntityObservations(t.env, tagForTests(unit(0), OTHER_EMBEDDING_MODEL), entity, new Set())), [name(other)]);

  await provider('"workers"');
  assert.deepEqual(ids(await pullEntityObservations(t.env, tagForTests(unit(0), WORKERS_EMBEDDING_MODEL), entity, new Set())), [name(w)]);
  assert.notEqual(legacy, w);
});

/** A restatement pair on one entity, vectors on axis 0 (cosine 1), both stamped `model`. */
async function seedPair(model: string | null) {
  const older = await seedObs(0, model);
  const newer = await seedObs(0, model);
  await t.db.query(`UPDATE observations SET supersedes = $1 WHERE id = $2`, [older, newer]);
  await t.db.query(`UPDATE observations SET superseded_by = $1, valid_until = NOW() WHERE id = $2`, [newer, older]);
  return newer;
}

test("the probe takes pairs in its own stamped space only: not an unstamped pair, not another model's", async () => {
  const other = await seedPair(OTHER_EMBEDDING_MODEL);
  await seedPair(null);
  await seedPair(WORKERS_EMBEDDING_MODEL);
  await provider(`"${OTHER_EMBEDDING_PROVIDER}"`);
  assert.deepEqual((await pickRestatements(t.env)).map((p) => p.a), [other]);
  await provider('"workers"');
  assert.equal((await pickRestatements(t.env)).length, 1, "Workers sees its own pair only");
});
