/**
 * mind_search and /api/search apply the retired-row rule and the observation filters before their top-K cut
 * (audit, 27 Nov 2026). Before, both ran on the n nearest rows afterwards and nothing refilled the list: retired rows
 * took current memories' places, a top n that was all retired answered "Nothing current matches" with current ones
 * just behind, and entity=X could come back empty while X had memories.
 */

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { dbOf } from "../src/db";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { handleMindSearch } from "../src/tools/mind/search";
import { handleApiSearch } from "../src/http/handlers/search";
import { vectorUpsert } from "../src/vectors";
import { SEARCH_FILTERS_MATCHED_NONE, SEARCH_ONLY_RETIRED } from "../src/voice/memory";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";

function at(degrees: number): number[] {
  const v = Array.from({ length: 768 }, () => 0);
  v[0] = Math.cos((degrees * Math.PI) / 180);
  v[1] = Math.sin((degrees * Math.PI) / 180);
  return v;
}

let t: TestDb;
let restoreEmbedder: () => void;

before(async () => {
  t = await startTestDb({ MIND_API_KEY: "test-key" });
  await allowExternalFlowsForTests(t);
  restoreEmbedder = setEmbedderForTests(async () => at(0));
});
after(async () => { restoreEmbedder(); await t.stop(); });
beforeEach(async () => {
  await t.db.exec(`TRUNCATE observations, journals, entities, embeddings, memory_links, subconscious RESTART IDENTITY CASCADE;`);
  await allowExternalFlowsForTests(t, "external_embedding");
});

async function entity(name: string): Promise<number> {
  return (await dbOf(t.env).one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, 'person') RETURNING id`, [name]))!.id;
}

async function obs(ent: number, name: string, content: string, angle: number, opts: { retired?: "superseded" | "expired"; source?: string; weight?: string } = {}): Promise<number> {
  const id = (await dbOf(t.env).one<{ id: number }>(
    `INSERT INTO observations (entity_id, content, weight, source, added_at) VALUES ($1, $2, $3, $4, now() - interval '5 days') RETURNING id`,
    [ent, content, opts.weight ?? "medium", opts.source ?? "conversation"]))!.id;
  if (opts.retired === "superseded") await t.db.query(`UPDATE observations SET superseded_by = $1, valid_until = now() - interval '1 day' WHERE id = $1`, [id]);
  if (opts.retired === "expired") await t.db.query(`UPDATE observations SET valid_until = now() - interval '1 day' WHERE id = $1`, [id]);
  await vectorUpsert(dbOf(t.env), [{ id: `obs-${ent}-${id}`, values: at(angle), model: WORKERS_EMBEDDING_MODEL, metadata: { source: "observation", entity: name, content } }]);
  return id;
}

test("retired rows nearer the question do not take current memories' places", async () => {
  const mara = await entity("Mara");
  for (let i = 0; i < 5; i++) await obs(mara, "Mara", `old fact ${i}`, i, { retired: i % 2 ? "expired" : "superseded" });
  for (let i = 0; i < 5; i++) await obs(mara, "Mara", `live fact ${i}`, 20 + i);
  const out = await handleMindSearch(t.env, { query: "quiet evening", n_results: 5 });
  for (let i = 0; i < 5; i++) assert.match(out, new RegExp(`live fact ${i}`), out);
  assert.doesNotMatch(out, /old fact/, out);
  assert.doesNotMatch(out, /Nothing current matches/, out);
  // include_expired still asks for the history: the nearest are the retired ones.
  const all = await handleMindSearch(t.env, { query: "quiet evening", n_results: 5, include_expired: true });
  for (let i = 0; i < 5; i++) assert.match(all, new RegExp(`old fact ${i}`), all);
});

test("when nothing current matches, the older lines are counted honestly, at most n_results", async () => {
  const mara = await entity("Mara");
  const juno = await entity("Juno");
  for (let i = 0; i < 7; i++) await obs(mara, "Mara", `old fact ${i}`, i, { retired: "superseded" });
  await obs(juno, "Juno", "juno lives by the sea", 30);
  const out = await handleMindSearch(t.env, { query: "quiet evening", entity: "Mara", n_results: 5 });
  assert.match(out, new RegExp(SEARCH_ONLY_RETIRED(5).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), out);
});

test("entity, source and weight filters find what lies beyond the n nearest", async () => {
  const juno = await entity("Juno");
  const mara = await entity("Mara");
  for (let i = 0; i < 12; i++) await obs(juno, "Juno", `juno fact ${i}`, i, { source: "conversation", weight: "medium" });
  for (let i = 0; i < 3; i++) await obs(mara, "Mara", `mara fact ${i}`, 40 + i, { source: "realization", weight: "heavy" });
  for (const filter of [{ entity: "mara" }, { source: "realization" }, { weight: "heavy" }]) {
    const out = await handleMindSearch(t.env, { query: "quiet evening", n_results: 5, ...filter });
    for (let i = 0; i < 3; i++) assert.match(out, new RegExp(`mara fact ${i}`), `${JSON.stringify(filter)}\n${out}`);
    assert.doesNotMatch(out, /juno fact/, out);
  }
});

test("a keyword filter looks wider than the n nearest", async () => {
  const juno = await entity("Juno");
  for (let i = 0; i < 12; i++) await obs(juno, "Juno", `plain fact ${i}`, i);
  await obs(juno, "Juno", "the lantern by the door", 30);
  const out = await handleMindSearch(t.env, { query: "quiet evening", n_results: 5, keyword: "lantern" });
  assert.match(out, /the lantern by the door/, out);
});

test("filters that leave nothing say so, under the filter line", async () => {
  const juno = await entity("Juno");
  await obs(juno, "Juno", "plain fact", 0);
  const out = await handleMindSearch(t.env, { query: "quiet evening", keyword: "nowhere-to-be-found" });
  assert.match(out, new RegExp(SEARCH_FILTERS_MATCHED_NONE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), out);
  assert.match(out, /keyword="nowhere-to-be-found"/, out);
  assert.doesNotMatch(out, /\*\*Memories:\*\*/, out);
});

test("/api/search leaves out retired observations and lists results in the order of their score", async () => {
  const mara = await entity("Mara");
  await obs(mara, "Mara", "lives in Leeds", 0, { retired: "superseded" });
  await obs(mara, "Mara", "lived in Hull until it ran out", 1, { retired: "expired" });
  await obs(mara, "Mara", "lives in York", 5, { weight: "light" });
  await obs(mara, "Mara", "keeps a small boat", 15, { weight: "heavy" });
  const res = await handleApiSearch(new Request("http://x/api/search?q=where"), t.env);
  const body = await res.json() as { results: Array<{ rank: number; score: number; content: string }> };
  const texts = body.results.map((r) => r.content);
  assert.ok(!texts.includes("lives in Leeds") && !texts.includes("lived in Hull until it ran out"), JSON.stringify(texts));
  assert.ok(texts.includes("lives in York"), JSON.stringify(texts));
  for (let i = 1; i < body.results.length; i++) assert.ok(body.results[i - 1].score >= body.results[i].score, JSON.stringify(body.results));
  // The heavy memory, a little further in meaning, outscores the light one: it is listed first, as its score says.
  assert.equal(body.results[0].content, "keeps a small boat");
});
