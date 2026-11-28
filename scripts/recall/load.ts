/**
 * Put a synthetic life into a mind's database, the way the writers put a real one there: rows in the real tables,
 * each with its vector in `embeddings` built by the same helpers the writers use (observationVectorItem,
 * journalVectorItem, entityVectorItem), embedded through the provider registry with the document task.
 *
 * It does not go through the write tools: they are another piece of work, and a harness that wrote through them
 * would change with them. It writes the same rows by the same SQL a write ends in. What it cannot reproduce is
 * anything a write does around the row (receipts, links proposed, affect); a life has none of that.
 *
 * Times are relative to NOW() at load, so the recency term of the composite sees the ages the life has, whenever
 * the load runs. (Two loads a minute apart differ by that minute; the ranking does not move.)
 */

import { dbOf } from "../../src/db";
import { getEmbeddings } from "../../src/shared/mind-helpers";
import { entityVectorItem, entityVectorText } from "../../src/shared/entity-vector";
import { observationVectorItem, observationVectorText } from "../../src/shared/observation-vector";
import { journalVectorItem } from "../../src/memory/journals";
import { modelOfVector } from "../../src/shared/embedding-models";
import { vectorUpsert, type VectorUpsertItem } from "../../src/vectors";
import type { Env } from "../../src/types";
import type { Life, LifeMemory } from "./life";

export interface Loaded {
  /** Memory key -> its row and its vector id. */
  rows: Map<string, { vectorId: string; table: "observations" | "journals"; id: number }>;
  /** Vector id -> memory key. */
  keyOfVectorId: Map<string, string>;
  entityIds: Map<string, number>;
}

export const newLoaded = (): Loaded => ({ rows: new Map(), keyOfVectorId: new Map(), entityIds: new Map() });

const BATCH = 100;

/** Embed texts as documents, in batches, through the mind's own provider path. */
async function embedAll(env: Env, texts: string[]): Promise<number[][]> {
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += BATCH) out.push(...(await getEmbeddings(env, texts.slice(i, i + BATCH))));
  return out;
}

async function upsertAll(env: Env, items: VectorUpsertItem[]): Promise<void> {
  for (let i = 0; i < items.length; i += BATCH) await vectorUpsert(dbOf(env), items.slice(i, i + BATCH));
}

/** Everything a life is made of: the switch that lets text be embedded, the entities, the memories, links and threads. */
export async function loadLife(env: Env, life: Life): Promise<Loaded> {
  const db = dbOf(env);
  // The harness embeds text on purpose: the mind's own switch for that, on, as the tests set it.
  await db.exec(
    `INSERT INTO mind_settings (key, value) VALUES ('external_embedding', 'true'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
  );
  const loaded = newLoaded();

  const entityItems: Array<{ id: number; name: string; type: string }> = [];
  for (const e of life.entities) {
    const row = await db.one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, $2) RETURNING id`, [e.name, e.type]);
    loaded.entityIds.set(e.name, row!.id);
    entityItems.push({ id: row!.id, name: e.name, type: e.type });
  }
  const entityVectors = await embedAll(env, entityItems.map((e) => entityVectorText({ name: e.name, entity_type: e.type, primary_context: "default" })));
  await upsertAll(env, entityItems.map((e, i) => entityVectorItem({ id: e.id, name: e.name, entity_type: e.type, primary_context: "default" }, entityVectors[i])));

  await loadMemories(env, life.memories, loaded);

  for (const link of life.links) {
    const from = loaded.rows.get(link.from)!;
    const to = loaded.rows.get(link.to)!;
    await db.exec(
      `INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by)
       VALUES ($1, $2, $3, $4, 'history', $5, 'confirmed', 'lived', 'self')`,
      [from.table, String(from.id), to.table, String(to.id), link.kind],
    );
  }

  const threadVectors = await embedAll(env, life.threads.map((t) => t.content));
  const threadItems: VectorUpsertItem[] = [];
  for (const [i, t] of life.threads.entries()) {
    await db.exec(`INSERT INTO threads (id, thread_type, content, status) VALUES ($1, 'intention', $2, 'active')`, [t.id, t.content]);
    threadItems.push({
      id: `thread-${t.id}`, values: threadVectors[i], model: modelOfVector(threadVectors[i]),
      metadata: { source: "thread", thread_id: t.id, content: t.content, context: null, thread_type: "intention", priority: "medium" },
    });
  }
  await upsertAll(env, threadItems);
  return loaded;
}

/** Insert memories (observations and journals) with their vectors; the entities they are filed under must be loaded. */
export async function loadMemories(env: Env, memories: readonly LifeMemory[], loaded: Loaded): Promise<void> {
  const db = dbOf(env);
  const texts = memories.map((m) => (m.kind === "observation" ? observationVectorText({ entityName: m.entity!, content: m.content }) : m.content));
  const vectors = await embedAll(env, texts);
  const items: VectorUpsertItem[] = [];
  for (const [i, m] of memories.entries()) {
    if (m.kind === "observation") {
      const entityId = loaded.entityIds.get(m.entity!);
      if (entityId === undefined) throw new Error(`memory ${m.key}: no entity named ${m.entity}`);
      const row = await db.one<{ id: number; added_at: string }>(
        `INSERT INTO observations (entity_id, content, weight, added_at, access_count, archived_at, valid_until)
         VALUES ($1, $2, $3, now() - make_interval(days => $4::int), $5,
                 CASE WHEN $6::boolean THEN now() ELSE NULL END,
                 CASE WHEN $7::boolean THEN now() - interval '1 day' ELSE NULL END)
         RETURNING id, added_at`,
        [entityId, m.content, m.weight, m.daysAgo, m.accessCount, !!m.archived, !!m.expired],
      );
      const vectorId = `obs-${entityId}-${row!.id}`;
      loaded.rows.set(m.key, { vectorId, table: "observations", id: row!.id });
      loaded.keyOfVectorId.set(vectorId, m.key);
      items.push(observationVectorItem({
        entityId, observationId: row!.id, entityName: m.entity!, content: m.content, context: "default", weight: m.weight,
        certainty: "believed", source: "conversation", addedAt: new Date(row!.added_at).toISOString(),
      }, vectors[i]));
    } else {
      const row = await db.one<{ id: number; created_at: string }>(
        `INSERT INTO journals (entry_date, content, created_at, tags) VALUES ($1, $2, now() - make_interval(days => $3::int), $4) RETURNING id, created_at`,
        [m.day, m.content, m.daysAgo, JSON.stringify(m.tags ?? [])],
      );
      const vectorId = `journal-${row!.id}`;
      loaded.rows.set(m.key, { vectorId, table: "journals", id: row!.id });
      loaded.keyOfVectorId.set(vectorId, m.key);
      items.push(journalVectorItem({ id: row!.id, entry: m.content, entryDate: m.day, addedAt: new Date(row!.created_at).toISOString() }, vectors[i]));
    }
  }
  await upsertAll(env, items);
  // A memory that replaced another says so on both rows, after both exist.
  for (const m of memories) {
    if (!m.supersededBy) continue;
    const old = loaded.rows.get(m.key);
    const fresh = loaded.rows.get(m.supersededBy);
    if (!old || !fresh) continue;
    await db.exec(`UPDATE observations o SET superseded_by = n.id, valid_until = n.added_at FROM observations n WHERE o.id = $1 AND n.id = $2`, [old.id, fresh.id]);
    await db.exec(`UPDATE observations SET supersedes = $1 WHERE id = $2`, [old.id, fresh.id]);
  }
}
