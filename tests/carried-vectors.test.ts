import assert from "node:assert/strict";
import { tagForTests } from "./helpers/tag";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { runEmbeddingBackfill } from "../src/daemon/embedding-backfill";
import { handleApiEntities } from "../src/http/handlers/entities";
import { handleApiIdentity } from "../src/http/handlers/identity";
import { handleApiThreads } from "../src/http/handlers/threads";
import { handleMindDelete } from "../src/tools/mind/delete";
import { handleMindEntity } from "../src/tools/graph/shape";
import { handleMindSearch } from "../src/tools/mind/search";
import { BASELINE_THRESHOLDS } from "../src/shared/thresholds";

const { spineSearchFloor: SPINE_SEARCH_FLOOR, threadSearchFloor: THREAD_SEARCH_FLOOR } = BASELINE_THRESHOLDS;
import { handleActiveCarry } from "../src/tools/active/carry";
import { handleActiveResolve } from "../src/tools/active/resolve";
import { handleSpineAmend } from "../src/tools/spine/amend";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import type { Env } from "../src/types";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { holdBaselineBarsForTests } from "./helpers/bars";

// These fixtures craft their cosines against the baseline bars, not the Workers bars.
holdBaselineBarsForTests();

// Unit vector on axis 0, tipped towards axis 1 by `tilt` (smaller = nearer
// the query, which every fake embed puts on axis 0).
const vec = (tilt = 0) => {
  const v = Array.from({ length: 768 }, () => 0);
  v[0] = 1;
  v[1] = tilt;
  const m = Math.hypot(1, tilt);
  return v.map((x) => x / m);
};
const sql = (v: number[]) => `[${v.join(",")}]`;

let t: TestDb;
let embedCalls: string[] = [];
let restore: () => void;
const fakeEmbed = async (_env: Env, text: string) => {
  embedCalls.push(text);
  return tagForTests(vec());
};

before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
});
after(async () => {
  await t.stop();
});
beforeEach(async () => {
  embedCalls = [];
  // Write paths embed through the shared embedder; no test reaches the API.
  restore = setEmbedderForTests(fakeEmbed);
  await t.db.exec(`
    DELETE FROM embeddings; DELETE FROM observations; DELETE FROM entities;
    DELETE FROM threads; DELETE FROM identity; DELETE FROM subconscious;
  `);
});
afterEach(() => restore());

type EmbeddingRow = { id: string; source_type: string; source_id: number; content: string; metadata: Record<string, unknown> };

async function vectors(where = "TRUE"): Promise<EmbeddingRow[]> {
  return (await t.db.query<EmbeddingRow>(
    `SELECT id, source_type, source_id, content, metadata FROM embeddings WHERE ${where} ORDER BY id`
  )).rows;
}

async function addEntity(name: string): Promise<number> {
  return (await t.db.query<{ id: number }>(
    `INSERT INTO entities (name, entity_type, primary_context) VALUES ($1, 'person', 'default') RETURNING id`, [name]
  )).rows[0].id;
}

async function addObs(entityId: number, content: string, addedAt = "2026-05-01T10:00:00Z"): Promise<number> {
  return (await t.db.query<{ id: number }>(
    `INSERT INTO observations (entity_id, content, added_at) VALUES ($1, $2, $3) RETURNING id`,
    [entityId, content, addedAt]
  )).rows[0].id;
}

async function addVector(id: string, sourceType: string, sourceId: number, tilt: number, metadata: Record<string, unknown>) {
  await t.db.query(
    `INSERT INTO embeddings (id, source_type, source_id, embedding, content, metadata, embedding_model) VALUES ($1, $2, $3, $4, $5, $6, '@cf/google/embeddinggemma-300m')`,
    [id, sourceType, sourceId, sql(vec(tilt)), String(metadata.content ?? ""), JSON.stringify(metadata)]
  );
}

function json(method: string, path: string, body?: unknown): Request {
  return new Request(`https://mind.test${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

// ---------------------------------------------------------------------------
// Threads
// ---------------------------------------------------------------------------

test("an open thread carries a vector; resolving it withdraws the vector", async () => {
  const out = await handleActiveCarry(t.env, { content: "finish the garden map with Corin", context: "Tova asked" });
  const threadId = /Thread created: (\S+)/.exec(out)![1];

  let rows = await vectors();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, `thread-${threadId}`);
  assert.equal(rows[0].source_type, "thread");
  assert.equal(rows[0].source_id, 0, "threads.id is TEXT; the id lives in the vector id and metadata");
  assert.equal(rows[0].content, "finish the garden map with Corin");
  assert.equal(rows[0].metadata.thread_id, threadId);
  // Embedded once: the dedupe check's vector is the thread's own vector (it embeds the same text).
  assert.deepEqual(embedCalls, ["finish the garden map with Corin\nTova asked"]);

  await handleActiveResolve(t.env, { thread_id: threadId, resolution_note: "done" });
  rows = await vectors();
  assert.deepEqual(rows, [], "a resolved thread is no longer carried, so no longer found");
});

test("a thread's content change re-embeds it; closing or deleting it withdraws the vector", async () => {
  // Any TEXT id works on the HTTP route; a short one keeps the paths readable.
  await t.db.query(`INSERT INTO threads (id, thread_type, content, status) VALUES ('42', 'intention', 'old words', 'active')`);
  await runEmbeddingBackfill(t.env, { embed: fakeEmbed });
  assert.equal((await vectors())[0].content, "old words");

  embedCalls = [];
  let res = await handleApiThreads(
    json("PUT", "/api/threads/42", { content: "new words", priority: "high", status: "active" }),
    t.env, ["api", "threads", "42"]
  );
  assert.equal(res.status, 200);
  let rows = await vectors();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].content, "new words");
  assert.equal(rows[0].metadata.priority, "high");
  assert.deepEqual(embedCalls, ["new words"]);

  // A PUT that resolves the thread withdraws it.
  res = await handleApiThreads(
    json("PUT", "/api/threads/42", { content: "new words", priority: "high", status: "resolved" }),
    t.env, ["api", "threads", "42"]
  );
  assert.deepEqual(await vectors(), []);

  // mind_delete on an open thread.
  await t.db.query(`UPDATE threads SET status = 'active' WHERE id = '42'`);
  await runEmbeddingBackfill(t.env, { embed: fakeEmbed });
  assert.equal((await vectors()).length, 1);
  await handleMindDelete(t.env, { thread_id: "42" });
  assert.deepEqual(await vectors(), []);
});

// ---------------------------------------------------------------------------
// Identity (spine)
// ---------------------------------------------------------------------------

test("spine_amend embeds the new entry; an edit re-embeds; archiving withdraws", async () => {
  await handleSpineAmend(t.env, { section: "texture.hare", content: "I roar softly" });
  const id = (await t.db.query<{ id: number }>(`SELECT id FROM identity WHERE section = 'texture.hare'`)).rows[0].id;

  let rows = await vectors();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, `identity-${id}`);
  assert.equal(rows[0].source_type, "identity");
  assert.equal(rows[0].source_id, id);
  assert.equal(rows[0].content, "I roar softly");
  assert.deepEqual(embedCalls, ["texture.hare: I roar softly"]);

  embedCalls = [];
  const res = await handleApiIdentity(
    json("PUT", "/api/identity/texture.hare", { content: "I roar loudly", weight: 0.8 }),
    t.env, ["api", "identity", "texture.hare"]
  );
  assert.equal(res.status, 200);
  rows = await vectors();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].content, "I roar loudly");
  assert.deepEqual(embedCalls, ["texture.hare: I roar loudly"]);

  await handleSpineAmend(t.env, { action: "remove", id, reason: "outgrown" });
  assert.deepEqual(await vectors(), []);
});

test("core.values.* rows are compass territory and never embedded as spine", async () => {
  await t.db.query(`INSERT INTO identity (section, content) VALUES ('core.values.honesty', 'tell the truth')`);
  const r = await runEmbeddingBackfill(t.env, { embed: fakeEmbed });
  assert.deepEqual(r, { embedded: 0, failed: 0 });
  assert.deepEqual(await vectors(), []);
});

// ---------------------------------------------------------------------------
// Backfill
// ---------------------------------------------------------------------------

test("backfill: observations first, then threads and spine rows, all under one cap", async () => {
  const tova = await addEntity("Tova");
  const o1 = await addObs(tova, "first memory", "2026-01-01T00:00:00Z");
  const o2 = await addObs(tova, "second memory", "2026-01-02T00:00:00Z");
  await t.db.query(`INSERT INTO threads (id, thread_type, content, status, created_at) VALUES
    ('thread-a', 'intention', 'thread A', 'active', '2026-01-01'),
    ('thread-b', 'intention', 'thread B', 'active', '2026-01-02'),
    ('thread-c', 'intention', 'resolved one', 'resolved', '2026-01-03')`);
  const spineId = (await t.db.query<{ id: number }>(
    `INSERT INTO identity (section, content) VALUES ('voice.plain', 'I say it plainly') RETURNING id`
  )).rows[0].id;

  let r = await runEmbeddingBackfill(t.env, { cap: 3, embed: fakeEmbed });
  assert.deepEqual(r, { embedded: 3, failed: 0 });
  assert.deepEqual(embedCalls, ["Tova: first memory", "Tova: second memory", "thread A"]);
  assert.deepEqual((await vectors()).map((v) => v.id).sort(),
    [`obs-${tova}-${o1}`, `obs-${tova}-${o2}`, "thread-thread-a"].sort());

  embedCalls = [];
  r = await runEmbeddingBackfill(t.env, { cap: 3, embed: fakeEmbed });
  assert.deepEqual(r, { embedded: 3, failed: 0 });
  assert.deepEqual(embedCalls, ["thread B", "voice.plain: I say it plainly", "Tova is a person. Primary context: default"], "and, last, Tova's own entity vector");
  assert.ok((await vectors()).some((v) => v.id === `identity-${spineId}`));
  assert.ok(!(await vectors()).some((v) => v.id === "thread-thread-c"), "resolved threads are not embedded");

  // Settled: nothing more to do.
  embedCalls = [];
  assert.deepEqual(await runEmbeddingBackfill(t.env, { cap: 3, embed: fakeEmbed }), { embedded: 0, failed: 0 });
  assert.deepEqual(embedCalls, []);
});

test("backfill: a full cap of observations leaves threads for the next tick", async () => {
  const tova = await addEntity("Tova");
  for (let i = 0; i < 3; i++) await addObs(tova, `memory ${i}`, `2026-01-0${i + 1}T00:00:00Z`);
  await t.db.query(`INSERT INTO threads (id, thread_type, content, status) VALUES ('thread-a', 'intention', 'thread A', 'active')`);

  assert.deepEqual(await runEmbeddingBackfill(t.env, { cap: 3, embed: fakeEmbed }), { embedded: 3, failed: 0 });
  assert.ok(!embedCalls.includes("thread A"));
  assert.deepEqual(await runEmbeddingBackfill(t.env, { cap: 3, embed: fakeEmbed }), { embedded: 2, failed: 0 });
  assert.deepEqual(embedCalls.slice(-2), ["thread A", "Tova is a person. Primary context: default"]);
});

test("backfill: stale thread/spine vectors are refreshed, uncarried ones swept", async () => {
  await t.db.query(`INSERT INTO threads (id, thread_type, content, status) VALUES
    ('thread-edit', 'intention', 'edited behind our back', 'active'),
    ('thread-done', 'intention', 'resolved by SQL', 'resolved')`);
  await addVector("thread-thread-edit", "thread", 0, 0, { source: "thread", content: "original words" });
  await addVector("thread-thread-done", "thread", 0, 0, { source: "thread", content: "resolved by SQL" });
  await addVector("thread-thread-gone", "thread", 0, 0, { source: "thread", content: "row deleted" });
  const archived = (await t.db.query<{ id: number }>(
    `INSERT INTO identity (section, content, archived_at) VALUES ('fears.x', 'old fear', NOW()) RETURNING id`
  )).rows[0].id;
  await addVector(`identity-${archived}`, "identity", archived, 0, { source: "identity", content: "old fear" });

  const r = await runEmbeddingBackfill(t.env, { embed: fakeEmbed });
  assert.deepEqual(r, { embedded: 1, failed: 0 });
  const rows = await vectors();
  assert.deepEqual(rows.map((v) => v.id), ["thread-thread-edit"]);
  assert.equal(rows[0].content, "edited behind our back");
});

test("backfill: a thread resolved while its embed is in flight gets no vector", async () => {
  await t.db.query(`INSERT INTO threads (id, thread_type, content, status) VALUES ('thread-race', 'intention', 'racing', 'active')`);
  const racing = async (_env: Env, text: string) => {
    if (text === "racing") await t.db.query(`UPDATE threads SET status = 'resolved' WHERE id = 'thread-race'`);
    return vec();
  };
  assert.deepEqual(await runEmbeddingBackfill(t.env, { embed: racing }), { embedded: 0, failed: 0 });
  assert.deepEqual(await vectors(), []);
});

// ---------------------------------------------------------------------------
// Renames
// ---------------------------------------------------------------------------

test("graph_shape rename: metadata relabelled at once, old vector kept, backfill re-embeds with the new name", async () => {
  const id = await addEntity("Corin");
  const o = await addObs(id, "likes the night shift");
  await addVector(`obs-${id}-${o}`, "observation", o, 0.2, { source: "observation", entity: "Corin", content: "likes the night shift" });

  await handleMindEntity(t.env, { action: "edit", entity_id: id, new_name: "Corin Lusk" });

  let [row] = await vectors(`source_type = 'observation'`);
  assert.equal(row.metadata.entity, "Corin Lusk", "search shows the new name immediately");
  assert.equal(row.metadata.reembed, true);
  // Still findable while it waits: the old vector is untouched.
  const found = await handleMindSearch(t.env, { query: "night shift" });
  assert.match(found, /Corin Lusk\*\*/);

  embedCalls = [];
  const r = await runEmbeddingBackfill(t.env, { embed: fakeEmbed });
  assert.deepEqual(r, { embedded: 1, failed: 0 });
  assert.deepEqual(embedCalls, ["Corin Lusk: likes the night shift"]);
  [row] = await vectors(`source_type = 'observation'`);
  assert.equal(row.id, `obs-${id}-${o}`);
  assert.equal(row.metadata.entity, "Corin Lusk");
  assert.equal(row.metadata.reembed, undefined, "flag cleared by the fresh vector");
});

test("HTTP rename flags observations and re-vectorizes the entity itself", async () => {
  const id = await addEntity("Rusty");
  const o = await addObs(id, "haunts the kitchen");
  await addVector(`obs-${id}-${o}`, "observation", o, 0.2, { source: "observation", entity: "Rusty", content: "haunts the kitchen" });

  const res = await handleApiEntities(json("PUT", `/api/entities/${id}`, { name: "Casper" }), t.env, ["api", "entities", String(id)]);
  assert.equal(res.status, 200);
  const obsRow = (await vectors(`source_type = 'observation'`))[0];
  assert.equal(obsRow.metadata.entity, "Casper");
  assert.equal(obsRow.metadata.reembed, true);
  const entityRow = (await vectors(`source_type = 'entity'`))[0];
  assert.equal(entityRow.id, `entity-${id}`);
  assert.equal(entityRow.metadata.name, "Casper");
  assert.deepEqual(embedCalls, ["Casper is a person. Primary context: default"]);
});

test("merge: moved observations are re-embedded under the survivor's id and name; the source's entity vector goes", async () => {
  const from = await addEntity("Tove");
  const into = await addEntity("Tova");
  const moved = await addObs(from, "reads poems");
  const stays = await addObs(into, "keeps bees");
  await addVector(`obs-${from}-${moved}`, "observation", moved, 0.2, { source: "observation", entity: "Tove", content: "reads poems" });
  await addVector(`obs-${into}-${stays}`, "observation", stays, 0.2, { source: "observation", entity: "Tova", content: "keeps bees" });
  await addVector(`entity-${from}`, "entity", from, 0.2, { source: "entity", name: "Tove" });

  await handleMindEntity(t.env, { action: "merge", merge_from_id: from, merge_into_id: into });
  let rows = await vectors(`source_type = 'observation'`);
  assert.equal(rows.find((v) => v.source_id === moved)!.metadata.reembed, true);
  assert.equal(rows.find((v) => v.source_id === stays)!.metadata.reembed, undefined, "the survivor's own rows are untouched");
  assert.deepEqual(await vectors(`source_type = 'entity'`), []);

  const r = await runEmbeddingBackfill(t.env, { embed: fakeEmbed });
  assert.deepEqual(r, { embedded: 2, failed: 0 });
  assert.deepEqual(embedCalls, ["Tova: reads poems", "Tova is a person. Primary context: default"], "and the survivor's entity vector, which it had none of");
  rows = await vectors(`source_type = 'observation'`);
  assert.deepEqual(rows.map((v) => v.id).sort(), [`obs-${into}-${moved}`, `obs-${into}-${stays}`].sort());
});

test("rename re-embeds share the cap and come after unembedded rows", async () => {
  const id = await addEntity("Corin");
  const flagged: number[] = [];
  for (let i = 0; i < 3; i++) {
    const o = await addObs(id, `old ${i}`);
    flagged.push(o);
    await addVector(`obs-${id}-${o}`, "observation", o, 0.2, { source: "observation", entity: "Corin", content: `old ${i}` });
  }
  await handleMindEntity(t.env, { action: "edit", entity_id: id, new_name: "Corin Lusk" });
  await addObs(id, "never embedded");
  embedCalls = [];

  assert.deepEqual(await runEmbeddingBackfill(t.env, { cap: 2, embed: fakeEmbed }), { embedded: 2, failed: 0 });
  assert.deepEqual(embedCalls, ["Corin Lusk: never embedded", "Corin Lusk: old 0"]);
  const stillFlagged = (await vectors(`metadata->>'reembed' = 'true'`)).length;
  assert.equal(stillFlagged, 2, "the rest wait for later ticks, still searchable");
});

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

test("mind_search: threads and spine get their own sections and never displace observations", async () => {
  const tova = await addEntity("Tova");
  const o = await addObs(tova, "the orange hedge-apple");
  await addVector(`obs-${tova}-${o}`, "observation", o, 0.3, { source: "observation", entity: "Tova", content: "the orange hedge-apple" });
  // Nearer than the observation: before, these would have taken its slot.
  await addVector("thread-thread-x", "thread", 0, 0.05, { source: "thread", thread_id: "thread-x", thread_type: "intention", content: "plant a hedge-apple tree" });
  await addVector("identity-7", "identity", 7, 0.1, { source: "identity", section: "texture.orchard", content: "I love old orchards" });

  const out = await handleMindSearch(t.env, { query: "hedge-apple", n_results: 1 });
  const observations = out.slice(out.indexOf("**Memories:**"), out.indexOf("**Open threads:**"));
  assert.ok(observations.includes("the orange hedge-apple"), out);
  assert.ok(!observations.includes("plant a hedge-apple tree"), out);
  assert.match(out, /\*\*Open threads:\*\*\n\*\*\[thread\] thread-x\*\* \[intention\] \(\d+\.\d%\)\nplant a hedge-apple tree/);
  assert.match(out, /\*\*Spine:\*\*\n\*\*\[identity\] texture\.orchard\*\* \(\d+\.\d%\)\nI love old orchards/);
});

test("mind_search: far threads stay out of an unfiltered search", async () => {
  const tova = await addEntity("Tova");
  const o = await addObs(tova, "a memory");
  await addVector(`obs-${tova}-${o}`, "observation", o, 0.1, { source: "observation", entity: "Tova", content: "a memory" });
  // tilt 2 → cosine ~0.45, under the section's floor.
  await addVector("thread-thread-far", "thread", 0, 2, { source: "thread", thread_id: "thread-far", content: "unrelated errand" });
  const out = await handleMindSearch(t.env, { query: "memory" });
  assert.doesNotMatch(out, /Open threads/);
});

test("mind_search: type filter accepts thread and identity", async () => {
  const tova = await addEntity("Tova");
  for (let i = 0; i < 5; i++) {
    const o = await addObs(tova, `near ${i}`);
    await addVector(`obs-${tova}-${o}`, "observation", o, 0.01 * i, { source: "observation", entity: "Tova", content: `near ${i}` });
  }
  await addVector("thread-thread-far", "thread", 0, 2, { source: "thread", thread_id: "thread-far", content: "far errand" });
  await addVector("identity-3", "identity", 3, 2, { source: "identity", section: "voice.far", content: "far voice" });

  const threads = await handleMindSearch(t.env, { query: "q", type: "thread" });
  assert.match(threads, /\*\*Open threads:\*\*/);
  assert.match(threads, /far errand/, "a filtered search has no floor");
  assert.doesNotMatch(threads, /near 0|far voice/);

  const spine = await handleMindSearch(t.env, { query: "q", type: "identity" });
  assert.match(spine, /\*\*Spine:\*\*\n\*\*\[identity\] voice\.far\*\*/);
  assert.doesNotMatch(spine, /near 0|far errand/);
});

test("mind_search: strong spine rows cannot crowd threads out; each kind has its own search and floor", async () => {
  // Six spine rows nearer the query than either thread: one pool of six
  // used to be all spine, and the threads (still well above the floor) vanished.
  for (let i = 1; i <= 6; i++) {
    await addVector(`identity-${i}`, "identity", i, 0.01 * i, { source: "identity", section: `texture.row${i}`, content: `spine row ${i}` });
  }
  await addVector("thread-thread-a", "thread", 0, 0.4, { source: "thread", thread_id: "thread-a", content: "finish the first errand" });
  await addVector("thread-thread-b", "thread", 0, 0.5, { source: "thread", thread_id: "thread-b", content: "write back to the second person" });

  const shown = await handleMindSearch(t.env, { query: "errands" });
  assert.match(shown, /finish the first errand/, shown);
  assert.match(shown, /write back to the second person/, shown);
  // The spine still shows its three.
  assert.equal(shown.match(/\*\*\[identity\]/g)?.length, 3, shown);

  // Each kind answers to its own floor: a spine row under it is out, a thread over it is in.
  assert.ok(SPINE_SEARCH_FLOOR > 0 && THREAD_SEARCH_FLOOR > 0);
  await t.db.exec(`DELETE FROM embeddings WHERE source_type = 'identity'`);
  await addVector("identity-9", "identity", 9, 2, { source: "identity", section: "texture.far", content: "a far spine row" });
  const out = await handleMindSearch(t.env, { query: "errands" });
  assert.match(out, /finish the first errand/);
  assert.doesNotMatch(out, /a far spine row/);
});
