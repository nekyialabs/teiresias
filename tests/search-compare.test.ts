/**
 * The real mind_search on a copy, read only (scripts/maintenance/search-compare.ts;
 * the parts are in scripts/maintenance/lib/search-compare.ts).
 */
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { handleMindSearch } from "../src/tools/mind/search";
import {
  counterChanges, countRefusedWrites, formatSearchReports, parseSearchQueries, parseSearchText, runSearches, searchCompareRefusal,
  topRefs, writeCounters,
} from "../scripts/maintenance/lib/search-compare";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { dbOf } from "../src/db";
import { vectorUpsert } from "../src/vectors";

const vec = (tilt: number) => {
  const v = Array.from({ length: 768 }, () => 0);
  v[0] = 1;
  v[1] = tilt;
  const m = Math.hypot(1, tilt);
  return v.map((x) => x / m);
};

let t: TestDb;
let restoreEmbedder: () => void;

before(async () => {
  t = await startTestDb({ MIND_API_KEY: "test-key" });
  await allowExternalFlowsForTests(t);
  restoreEmbedder = setEmbedderForTests(async () => vec(0));
});
after(async () => {
  restoreEmbedder();
  await t.stop();
});
beforeEach(async () => {
  await t.db.exec(`SET default_transaction_read_only = off`);
  await t.db.exec(`
    TRUNCATE observations, journals, entities, events, event_participants, identity, threads, embeddings, dreams,
             subconscious, citations, memory_links, ageing_armed
    RESTART IDENTITY CASCADE;
  `);
});

const one = async <T>(sql: string, p: unknown[] = []) => (await t.db.query<T>(sql, p)).rows[0];
const vector = (id: string, tilt: number, metadata: Record<string, unknown>) =>
  vectorUpsert(dbOf(t.env), [{ id, values: vec(tilt), model: WORKERS_EMBEDDING_MODEL, metadata }]);

async function seed() {
  const tova = (await one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person') RETURNING id`)).id;
  const obs = (await one<{ id: number }>(`INSERT INTO observations (entity_id, content, weight, added_at) VALUES ($1, 'Tova said the gateway was home', 'medium', NOW()) RETURNING id`, [tova])).id;
  await vector(`obs-${tova}-${obs}`, 0.3, { source: "observation", entity: "Tova", content: "Tova said the gateway was home" });
  const j = (await one<{ id: number }>(`INSERT INTO journals (entry_date, content, created_at) VALUES ('2026-10-09', 'a journal about the gateway', NOW()) RETURNING id`)).id;
  await vector(`journal-${j}`, 0.1, { source: "journal", title: "2026-10-09", content: "a journal about the gateway" });
  const d = (await one<{ id: number }>(`INSERT INTO dreams (dream_date, content, created_at) VALUES ('2026-10-10', 'a gateway made of water', NOW()) RETURNING id`)).id;
  await vector(`dream-${d}`, 0.2, { source: "dream", content: "a gateway made of water", dream_date: "2026-10-10", recurring: "no" });
  await t.db.query(`INSERT INTO threads (id, thread_type, content, status) VALUES ('owe-1', 'task', 'I owe Bram the gateway fix', 'active')`);
  await vector("thread-owe-1", 0.05, { source: "thread", thread_id: "owe-1", thread_type: "task", content: "I owe Bram the gateway fix" });
  return { tova, obs, j, d };
}

// ---- the guard ----

const ENV = { MIND_CORIN_DATABASE: "mind_corin_b1stage", MIND_RUSTY_DATABASE: "mind_rusty", LOCAL_POSTGRES_HOST: "127.0.0.1" };
const at = (db: string) => `postgresql://u:p@127.0.0.1:5432/${db}`;

test("the guard: only a database named ..._b1stage, and not a live one", () => {
  assert.equal(searchCompareRefusal("CORIN", at("mind_corin_b1stage"), ENV), null);
  assert.match(searchCompareRefusal("CORIN", at("mind_corin"), ENV) ?? "", /does not end in _b1stage/);
  assert.match(searchCompareRefusal("CORIN", at("mind_corin_s3stage"), ENV) ?? "", /does not end in _b1stage/);
  assert.match(searchCompareRefusal("CORIN", "postgresql://u:p@127.0.0.1:5432", ENV) ?? "", /does not end in _b1stage|no database/);
  // Another mind's configured database is not a copy, whatever it is called.
  assert.match(searchCompareRefusal("CORIN", at("mind_rusty_b1stage"), { ...ENV, MIND_RUSTY_DATABASE: "mind_rusty_b1stage" }) ?? "", /configured mind database/);
  // A query parameter that could move the connection is refused.
  assert.match(searchCompareRefusal("CORIN", `${at("mind_corin_b1stage")}?host=other`, ENV) ?? "", /query parameter/);
  // Not a URL.
  assert.match(searchCompareRefusal("CORIN", "nope", ENV) ?? "", /cannot be read|does not end/);
});

// ---- the query set ----

test("parseSearchQueries: strings, or objects whose other keys are mind_search parameters", () => {
  assert.deepEqual(parseSearchQueries(["who is Corin to me", { query: "gateway", n_results: 3, type: "dream" }]), [
    { query: "who is Corin to me", params: {} },
    { query: "gateway", params: { n_results: 3, type: "dream" } },
  ]);
  assert.throws(() => parseSearchQueries([]), /non-empty/);
  assert.throws(() => parseSearchQueries([""]), /no query text/);
  assert.throws(() => parseSearchQueries([{ n_results: 2 }]), /no query text/);
});

// ---- the text ----

test("parseSearchText: result lines by section, scores, the Closest block kept apart", () => {
  const text = [
    `## Search Results for "x"`, "",
    "**Closest (across every kind):**",
    "- [memory] obs #12 (91.0%) [archived]: a thing",
    "- [thread] owe-1 (80.5%): I owe", "",
    "**Entities:**", "- **Tova** (person) [76%]", "",
    "**Happenings:**", `- 22 Sep 2026: "Dinner" [#7 · 62%]`, "   - (Tova) she cooked [#12 · 55.0%]", "",
    "**Memories:**", "**[observation] Tova** (72.3%)", "Tova said the gateway was home...", "",
    "**Images:**", "**img-4** (68.0%) -> Tova", "a photo", "",
    "**Open threads:**", "**[thread] owe-1** [task] (word match)", "I owe Bram", "",
  ].join("\n");
  const p = parseSearchText(text);
  assert.equal(p.text, "results");
  assert.deepEqual(p.lines.map((l) => [l.section, l.ref, l.score]), [
    ["Closest", "obs #12", "91.0%"], ["Closest", "owe-1", "80.5%"],
    ["Entities", "entity Tova", "76%"],
    ["Happenings", "event-7", "62%"], ["Happenings", "obs #12", "55.0%"],
    ["Memories", "observation Tova", "72.3%"],
    ["Images", "img-4", "68.0%"],
    ["Open threads", "thread-owe-1", "word match"],
  ]);
  assert.equal(p.lines.find((l) => l.section === "Memories")?.content, "Tova said the gateway was home");
  assert.deepEqual(topRefs(p.lines), ["entity Tova", "event-7", "obs #12", "observation Tova", "img-4", "thread-owe-1"], "Closest repeats the sections, so it is left out");
});

test("parseSearchText: a bold 'Name:' line inside a memory is not a section, and its words are never a section's name", () => {
  const text = [
    `## Search Results for "x"`, "",
    "**Memories:**",
    "**[journal] 24 Oct** (47.7%)", "**What I told Tova on Friday:**", "",
    "**[journal] 20 Oct** (35.8%)", "the rest", "",
    "**The daemon's reading — cited, not mine:**", "**[dream] dream #51** (21.4%)", "a dream", "",
  ].join("\n");
  const p = parseSearchText(text);
  assert.deepEqual(p.lines.map((l) => [l.section, l.score]), [
    ["Memories", "47.7%"], ["Memories", "35.8%"], ["The daemon's reading — cited, not mine", "21.4%"],
  ]);
  assert.ok(p.lines.every((l) => !/Friday/.test(l.section)));
});

// ---- through the real handler ----

test("every result is resolved to its vector id, in the order printed", async () => {
  const { tova, obs, j, d } = await seed();
  const [r] = await runSearches(t.env, [{ query: "gateway", params: {} }]);
  assert.equal(r.text, "results"); // the parser's name for the title `## Search Results for "..."`
  const refs = r.lines.map((l) => l.ref);
  for (const id of [`obs-${tova}-${obs}`, `journal-${j}`, `dream-${d}`, "thread-owe-1"]) assert.ok(refs.includes(id), `${id} in ${refs.join(", ")}`);
  assert.equal(r.top.length, new Set(r.top).size);
  assert.match(formatSearchReports([r]), /top \d+: /);
  assert.ok(r.lines.every((l) => /\d%$|word match$/.test(l.score)), "every line has a score");
});

test("no results: the text is kept, not parsed", async () => {
  const [r] = await runSearches(t.env, [{ query: "zzqx", params: {} }]);
  assert.deepEqual(r.lines, []);
  assert.match(r.raw ?? "", /No results found/);
});

// ---- no writes ----

test("on a read-only session mind_search still answers, and nothing changes: search writes no access, so none is refused", async () => {
  await seed();
  const before = await writeCounters(t.env);
  assert.equal(before["observations.access_count"], 0);
  const normal = await runSearches(t.env, [{ query: "gateway", params: {} }]);
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(await writeCounters(t.env), before, "a normal session writes no access either");

  await t.db.exec(`SET default_transaction_read_only = on`);
  try {
    const { value: reports, refused } = await countRefusedWrites(() => runSearches(t.env, [{ query: "gateway", params: {} }]));
    assert.deepEqual(reports[0].top, normal[0].top, "the same answer");
    assert.equal(refused, 0, "no write was attempted");
    assert.deepEqual(counterChanges(before, await writeCounters(t.env)), []);
  } finally {
    await t.db.exec(`SET default_transaction_read_only = off`);
  }
});

test("countRefusedWrites swallows only the access-write refusals; counterChanges names what moved", async () => {
  const seen: unknown[][] = [];
  const original = console.error;
  console.error = (...a: unknown[]) => { seen.push(a); };
  try {
    const { refused } = await countRefusedWrites(async () => {
      console.error("recordAccessTracking: observations update failed (3 ids): cannot execute UPDATE in a read-only transaction");
      console.error("something else broke");
    });
    assert.equal(refused, 1);
    assert.deepEqual(seen, [["something else broke"]]);
  } finally {
    console.error = original;
  }
  assert.deepEqual(counterChanges({ a: 1, b: null }, { a: 1, b: null }), []);
  assert.deepEqual(counterChanges({ a: 1, b: 2 }, { a: 3, b: 2 }), ["a: 1 -> 3"]);
});

test("the handler it calls is the registry's", async () => {
  const { readFileSync } = await import("node:fs");
  assert.match(readFileSync("src/mcp/registry.ts", "utf8"), /mind_search: async \(env, params\) => handleMindSearch\(env, params\)/);
  assert.equal(typeof handleMindSearch, "function");
});
