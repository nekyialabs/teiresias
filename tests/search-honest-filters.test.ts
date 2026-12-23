// mind_search's filters say what they did, and dream_surface's numbers mean one thing (round 2 plan, phase 6, fix 18;
// reads M1 keyword part, M2, M5, L2, L3, L4, L5, L7, 29 Nov 2026). These invert the audit's probes R3a (its "%"), R5a,
// R5c, R8 and R9. Names and memories are invented.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { dbOf } from "../src/db";
import { handleApiSearch } from "../src/http/handlers/search";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { handleDreamSurface } from "../src/tools/dream/surface";
import { handleEpisodeRecall } from "../src/tools/episode/recall";
import { handleMindSearch, MIND_SEARCH_TOOL } from "../src/tools/mind/search";
import { vectorUpsert } from "../src/vectors";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";

/** A unit vector `deg` degrees from the query (which sits at 0): cosine = cos(deg). */
function at(deg: number): number[] {
  const v = Array.from({ length: 768 }, () => 0);
  v[0] = Math.cos((deg * Math.PI) / 180);
  v[1] = Math.sin((deg * Math.PI) / 180);
  return v;
}

let t: TestDb;
let restore: () => void;
before(async () => {
  t = await startTestDb({ MIND_API_KEY: "k" });
  await allowExternalFlowsForTests(t);
  restore = setEmbedderForTests(async () => at(0));
});
after(async () => { restore(); await t.stop(); });
beforeEach(async () => {
  await t.db.exec(`TRUNCATE observations, journals, entities, embeddings, dreams, threads, subconscious RESTART IDENTITY CASCADE`);
  await allowExternalFlowsForTests(t, "external_embedding");
});

const one = async <T,>(sql: string, p: unknown[] = []) => (await t.db.query<T>(sql, p)).rows[0];
const vec = (id: string, deg: number, metadata: Record<string, unknown>) =>
  vectorUpsert(dbOf(t.env), [{ id, values: at(deg), model: WORKERS_EMBEDDING_MODEL, metadata }]);
async function entity(name: string): Promise<number> {
  return (await one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, 'person') RETURNING id`, [name])).id;
}
async function obs(ent: number, name: string, content: string, deg: number, o: { extra?: string; weight?: string } = {}): Promise<number> {
  const id = (await one<{ id: number }>(
    `INSERT INTO observations (entity_id, content, weight, added_at) VALUES ($1, $2, $3, now() - interval '2 days') RETURNING id`,
    [ent, content, o.weight ?? "medium"])).id;
  if (o.extra) await t.db.query(`UPDATE observations SET ${o.extra} WHERE id = $1`, [id]);
  await vec(`obs-${ent}-${id}`, deg, { source: "observation", entity: name, content });
  return id;
}
async function journal(content: string, deg: number): Promise<number> {
  const id = (await one<{ id: number }>(`INSERT INTO journals (entry_date, content, created_at) VALUES ('2026-11-20', $1, NOW()) RETURNING id`, [content])).id;
  await vec(`journal-${id}`, deg, { source: "journal", title: "2026-11-20", content });
  return id;
}

test("R5a: keyword is tested on every kind, a journal's own words among them", async () => {
  const e = await entity("Wren");
  await obs(e, "Wren", "we drank tea by the window", 5);
  await obs(e, "Wren", "the bus was late", 3);
  await journal("a long walk by the river, no hot drinks at all", 1);
  await journal("tea on the step after the walk", 2);
  const out = await handleMindSearch(t.env, { query: "quiet evening", keyword: "TEA" });
  assert.doesNotMatch(out, /river|bus was late/, out);
  assert.match(out, /tea by the window/, out);
  assert.match(out, /tea on the step/, out);
  // A wildcard in the keyword is itself, not any text.
  assert.match(await handleMindSearch(t.env, { query: "quiet evening", keyword: "%" }), /No memory matches these filters\./);
});

test("R5c and M2: a keyword memory outside the nearest hundred is found; dates that leave none say 'of the nearest'", async () => {
  const e = await entity("Wren");
  for (let i = 0; i < 110; i++) await obs(e, "Wren", `an evening walk number ${i}`, 1 + i * 0.3);
  await obs(e, "Wren", "we drank tea at the station", 80);
  assert.match(await handleMindSearch(t.env, { query: "quiet night", keyword: "tea" }), /tea at the station/);
  // The dates are read from the nearest rows only, so the reply says so, not that no memory exists.
  const dated = await handleMindSearch(t.env, { query: "quiet night", date_from: "2001-01-01", date_to: "2001-01-02" });
  assert.match(dated, /None of the nearest 100 memories matches these filters\./, dated);
  assert.doesNotMatch(dated, /No memory matches/, dated);
});

test("R8: n_results below one is one, never a database error, in mind_search and episode_recall", async () => {
  const e = await entity("Wren");
  for (let i = 0; i < 3; i++) await obs(e, "Wren", `fact ${i}`, i);
  const out = await handleMindSearch(t.env, { query: "anything", n_results: -3 });
  assert.match(out, /fact 0/, out);
  await assert.doesNotReject(handleEpisodeRecall(t.env, { query: "fact", n_results: -3 }));
});

test("R9: type=thread shows its threads, with no empty Memories heading and no second search", async () => {
  await t.db.query(`INSERT INTO threads (id, content, status, priority, thread_type) VALUES ('thread-1', 'finish the shelf', 'active', 'medium', 'intention')`);
  await vec("thread-thread-1", 2, { source: "thread", thread_id: "thread-1", content: "finish the shelf" });
  const out = await handleMindSearch(t.env, { query: "the shelf", type: "thread" });
  assert.match(out, /thread-1/, out);
  assert.doesNotMatch(out, /\*\*Memories:\*\*/, out);
});

test("L7: mind_search no longer lists a context it never read", () => {
  assert.ok(!("context" in (MIND_SEARCH_TOOL.inputSchema.properties as Record<string, unknown>)));
});

test("L4: /api/search lists memories on their composite first, and an entity's raw similarity after, saying its scale", async () => {
  const e = await entity("Wren");
  await obs(e, "Wren", "Wren mended the boat", 30);
  await vec(`entity-${e}`, 1, { source: "entity", name: "Wren", entity_type: "person" });
  const res = await handleApiSearch(new Request("http://x/api/search?q=boat"), t.env);
  const body = await res.json() as { results: Array<{ id: string; rank: number; scale: string }> };
  assert.deepEqual(body.results.map((r) => [r.id.split("-")[0], r.scale]), [["obs", "composite"], ["entity", "similarity"]]);
});

test("M5 (probe R3a): dream_surface says how near, never a percent above 100, and weight_bias keeps to that weight", async () => {
  const e = await entity("Wren");
  await obs(e, "Wren", "Wren lives by the sea now", 4, { weight: "heavy" });
  await obs(e, "Wren", "the gulls at dawn", 8, { weight: "light" });
  const out = await handleDreamSurface(t.env, { kind: "resonant", query: "where does Wren live" });
  assert.doesNotMatch(out, /\b(10[1-9]|1[1-9]\d|[2-9]\d\d)%/, out);
  assert.match(out, /\[heavy\|fresh\] \d{1,3}% near/, out);
  const heavy = await handleDreamSurface(t.env, { kind: "resonant", query: "where does Wren live", weight_bias: "heavy" });
  assert.match(heavy, /lives by the sea/, heavy);
  assert.doesNotMatch(heavy, /gulls/, heavy);
});

test("L5: patterns read the window's own live memories, never the deep, the old or the daemon's gists", async () => {
  const e = await entity("Wren");
  await t.db.query(`INSERT INTO observations (entity_id, content, added_at, salience) VALUES
    ($1, 'this week, live', now() - interval '1 day', 'active'),
    ($1, 'this week, in the deep', now() - interval '1 day', 'active'),
    ($1, 'last year', now() - interval '400 days', 'active'),
    ($1, 'a gist', now() - interval '1 day', 'active')`, [e]);
  await t.db.exec(`UPDATE observations SET archived_at = now() WHERE content = 'this week, in the deep'`);
  await t.db.exec(`UPDATE observations SET known_as = 'derived', source = 'consolidated' WHERE content = 'a gist'`);
  const out = await handleDreamSurface(t.env, { kind: "patterns", days: 7 });
  const salience = out.slice(out.indexOf("SALIENCE DISTRIBUTION"));
  assert.match(salience, /\n {2}active: 1\n/, salience);
});
