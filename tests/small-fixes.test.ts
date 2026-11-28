// Phase 2, part A, item 8: the smaller things. Same answers, fewer round trips.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { handleApiIdentity } from "../src/http/handlers/identity";
import { handleMindWrite } from "../src/tools/mind/write";
import { searchCarriedKinds } from "../src/tools/mind/search";
import { addThreadTags, resolveEntityNames } from "../src/shared/thread-entities";
import { workersProvider, type EmbeddingProvider } from "../src/shared/embedding-providers";
import { setEmbeddingProvidersForTests } from "../src/shared/mind-helpers";
import type { Env } from "../src/types";
import { tagForTests } from "./helpers/tag";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { dbOf } from "../src/db";
import { vectorUpsert } from "../src/vectors";
import { tapDb } from "./helpers/spy-db";

let t: TestDb;
let restore: () => void;
let providerCalls: Array<{ texts: string[]; task: string }> = [];
const axis0 = () => tagForTests(Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));
const provider: EmbeddingProvider = {
  model: workersProvider.model,
  async embed(_env, texts, task) {
    providerCalls.push({ texts: [...texts], task });
    return texts.map(axis0);
  },
};

before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
});
after(async () => t.stop());
beforeEach(async () => {
  providerCalls = [];
  restore = setEmbeddingProvidersForTests({ workers: provider });
  await t.db.exec(`TRUNCATE entities, observations, embeddings, identity, threads, thread_entities RESTART IDENTITY CASCADE`);
});
afterEach(() => restore());

const rows = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await t.db.query<T>(sql, params)).rows;

/** An env that records every statement sent on its DB. */
function counting(): { env: Env; sql: string[] } {
  const sql: string[] = [];
  const env = { ...t.env, DB_OVERRIDE: tapDb(dbOf(t.env), (text) => { sql.push(text); }) } as unknown as Env;
  return { env, sql };
}

test("resolveEntityNames is one query for all the names, with the answers the one-name lookup gave", async () => {
  await t.db.query(`INSERT INTO entities (name, entity_type) VALUES ('Maud', 'person'), ('Silas', 'person'), ('maud', 'person')`);
  const { env, sql } = counting();
  const out = await resolveEntityNames(dbOf(env), ["  MAUD ", "silas", "Nobody", "", "Maud", "grain"]);
  assert.deepEqual(out, { ids: [1, 2], unknown: ["Nobody", "grain"] }, "the lowest id of a name, no duplicates, the unknown as written, in order");
  assert.equal(sql.length, 1);
  assert.deepEqual(await resolveEntityNames(dbOf(env), []), { ids: [], unknown: [] });
  assert.deepEqual(await resolveEntityNames(dbOf(env), ["  ", ""]), { ids: [], unknown: [] });
  assert.equal(sql.length, 1, "nothing to look up, nothing asked");
});

test("addThreadTags adds all the tags in one statement and keeps those already there", async () => {
  await t.db.query(`INSERT INTO entities (name, entity_type) VALUES ('Maud', 'person'), ('Silas', 'person'), ('Grain', 'person')`);
  await t.db.query(`INSERT INTO threads (id, thread_type, content, status) VALUES ('th-1', 'intention', 'x', 'active')`);
  const { env, sql } = counting();
  await addThreadTags(dbOf(env), "th-1", [1, 2]);
  await addThreadTags(dbOf(env), "th-1", [2, 3]);
  assert.equal(sql.length, 2);
  assert.deepEqual((await rows<{ entity_id: number; role: string }>(`SELECT entity_id, role FROM thread_entities WHERE thread_id = 'th-1' ORDER BY entity_id`)), [
    { entity_id: 1, role: "tagged" }, { entity_id: 2, role: "tagged" }, { entity_id: 3, role: "tagged" },
  ]);
});

test("contradiction candidates are checked with one query, not one per near match", async () => {
  await handleMindWrite(t.env, { type: "observation", entity_name: "Maud", observations: ["likes tea", "likes tea", "likes tea"] });
  const { env, sql } = counting();
  await handleMindWrite(env, { type: "observation", entity_name: "Maud", observations: ["likes tea"] });
  assert.equal(sql.filter((s) => /FROM observations WHERE id = ANY/.test(s)).length, 1);
  assert.equal(sql.filter((s) => /FROM observations WHERE id = \?/.test(s)).length, 0);
});

test("the note beside new ids still says how many are held and how many are in the deep", async () => {
  await handleMindWrite(t.env, { type: "observation", entity_name: "Maud", observations: ["one", "two", "three"] });
  await t.db.query(`UPDATE observations SET archived_at = NOW() WHERE content = 'three'`);
  const reply = await handleMindWrite(t.env, { type: "observation", entity_name: "Maud", observations: ["four"] });
  assert.match(reply, /: observation id 4 \(an id, not a count: you hold 3 in reach and 1 in the deep\)$/);
});

test("the carried kinds are three searches on one embed of the query, in the order of the kinds", async () => {
  const entries = [
    ["thread", "thread-a", { thread_id: "a", content: "water the rowan" }],
    ["identity", "identity-1", { identity_id: 1, section: "texture.garden", content: "I tend things" }],
    ["event", "event-1", { event_id: 1, title: "Tea", content: "Tea" }],
  ] as const;
  let n = 0;
  for (const [type, id, metadata] of entries) {
    await vectorUpsert(dbOf(t.env), [{ id, values: axis0(), model: workersProvider.model, metadata: { source: type, ...metadata } }]);
    n++;
  }
  assert.equal(n, 3);
  providerCalls = [];
  const found = await searchCarriedKinds(t.env, "the rowan", [
    { sourceType: "thread", floor: "carriedMinScore" },
    { sourceType: "identity", floor: "carriedMinScore" },
    { sourceType: "event", floor: "carriedMinScore" },
  ]);
  assert.deepEqual(found.map((m) => m.id), ["thread-a", "identity-1", "event-1"]);
  assert.equal(providerCalls.filter((c) => c.task === "query").length, 1, "one embed for the three searches");
});

test("PUT /api/spine/identity/:section without a weight keeps the weight; with one, sets it", async () => {
  await t.db.query(`INSERT INTO identity (section, content, weight) VALUES ('texture.garden', 'I tend things', 0.4)`);
  const put = (body: Record<string, unknown>) => handleApiIdentity(
    new Request("http://mind/api/identity/texture.garden", { method: "PUT", body: JSON.stringify(body) }), t.env, ["api", "identity", "texture.garden"]);
  assert.equal((await put({ content: "I tend things well" })).status, 200);
  assert.deepEqual((await rows(`SELECT content, weight FROM identity`))[0], { content: "I tend things well", weight: 0.4 });
  await put({ content: "I tend things well", weight: 0.9 });
  assert.equal((await rows<{ weight: number }>(`SELECT weight FROM identity`))[0].weight, 0.9);
});
