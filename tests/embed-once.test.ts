// Phase 2, part A, item 1: embed once, and batch.
//
// A write used to embed the same text twice (mind_write: the contradiction
// check, then the stored vector; active_carry: the dedupe check, then the
// thread's vector) or one text per call (episode_record, entity writes,
// redolence cues). These count the PROVIDER calls a tool makes: the unit is
// one embed(texts) request, which the Workers provider sends as one env.WORKERS_AI.run.
//
// Before: mind_write of N observations 2N requests; active_carry 2; episode_record
// with F facets + a telling + the event, F + 2; mind_write type=entity with N
// observations, N + 1; redolence with C cues, C.
// After: 1, 1, 1, 2 (the observations together, then the entity's own), 1.
import assert from "node:assert/strict";
import { after, before, beforeEach, afterEach, test } from "node:test";

import { handleMindWrite } from "../src/tools/mind/write";
import { handleActiveCarry } from "../src/tools/active/carry";
import { handleEpisodeRecord } from "../src/tools/episode/record";
import { runRedolence } from "../src/daemon/redolence";
import { runEmbeddingBackfill } from "../src/daemon/embedding-backfill";
import { EmbedBreakerOpen, resetEmbedBreakerForTests, workersProvider, type EmbeddingProvider } from "../src/shared/embedding-providers";
import { setEmbeddingProvidersForTests } from "../src/shared/mind-helpers";
import { tagForTests } from "./helpers/tag";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
let restore: () => void;
let calls: Array<{ texts: string[]; task: string }> = [];
// How the fake provider behaves on the next requests.
let behaviour: (texts: string[], task: string) => Promise<void> = async () => {};

const axis = (i: number) => tagForTests(Array.from({ length: 768 }, (_, k) => (k === i % 768 ? 1 : 0)));
const provider: EmbeddingProvider = {
  model: workersProvider.model,
  async embed(_env, texts, task) {
    calls.push({ texts: [...texts], task });
    await behaviour(texts, task);
    return texts.map((_, i) => axis(i));
  },
};

before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
});
after(async () => t.stop());
beforeEach(async () => {
  calls = [];
  behaviour = async () => {};
  resetEmbedBreakerForTests();
  restore = setEmbeddingProvidersForTests({ workers: provider });
  await t.db.exec(`
    TRUNCATE observations, journals, entities, relations, threads, events, event_participants, embeddings, mind_settings
    RESTART IDENTITY CASCADE;
  `);
  await allowExternalFlowsForTests(t);
});
afterEach(() => restore());

const vectorCount = async (type: string) =>
  Number((await t.db.query<{ n: string }>(`SELECT COUNT(*) AS n FROM embeddings WHERE source_type = $1`, [type])).rows[0].n);

test("mind_write of three observations is ONE embed request carrying the three texts, and each is stored with its vector", async () => {
  const reply = await handleMindWrite(t.env, { type: "observation", entity_name: "Maud", observations: ["likes tea", "walks at dusk", "keeps a rowan"] });
  assert.match(reply, /Added 3 observations to 'Maud' \(vectorized\)/);
  assert.equal(calls.length, 1, "one request, not six");
  assert.deepEqual(calls[0].texts, ["Maud: likes tea", "Maud: walks at dusk", "Maud: keeps a rowan"]);
  assert.equal(calls[0].task, "document");
  assert.equal(await vectorCount("observation"), 3);
});

test("a single observation is one request, not two", async () => {
  await handleMindWrite(t.env, { type: "observation", entity_name: "Maud", observations: ["likes tea"] });
  assert.equal(calls.length, 1);
  assert.equal(await vectorCount("observation"), 1);
});

test("the contradiction check still runs on the one vector: an identical earlier observation is superseded", async () => {
  // The fake embeds every text at axis 0 when alone, so the same text twice is a perfect match.
  await handleMindWrite(t.env, { type: "observation", entity_name: "Maud", observations: ["likes tea"] });
  calls = [];
  const reply = await handleMindWrite(t.env, { type: "observation", entity_name: "Maud", observations: ["likes tea"] });
  assert.equal(calls.length, 1);
  const rows = (await t.db.query<{ id: number; superseded_by: number | null }>(`SELECT id, superseded_by FROM observations ORDER BY id`)).rows;
  assert.equal(rows.length, 2);
  assert.equal(rows[0].superseded_by, rows[1].id, "the first is superseded by the second: found on the one vector");
  assert.ok(reply.length > 0);
});

test("mind_write while Workers AI is down: the row is kept, the contradiction check is not waited on, one request is tried and no per-text retry follows", async () => {
  behaviour = async () => { throw new EmbedBreakerOpen(30_000); };
  const reply = await handleMindWrite(t.env, { type: "observation", entity_name: "Maud", observations: ["a", "b", "c"] });
  assert.match(reply, /stored without vectors/);
  assert.equal(calls.length, 1, "the batch failed as an outage: nothing more was tried");
  assert.equal(Number((await t.db.query<{ n: string }>(`SELECT COUNT(*) AS n FROM observations`)).rows[0].n), 3, "the memories were kept");
  assert.equal(await vectorCount("observation"), 0, "their vectors wait for the backfill");
});

test("a batch refused for a reason that is not an outage falls back to one request per text, and one bad text costs only itself", async () => {
  behaviour = async (texts) => { if (texts.length > 1 || texts[0].includes("bad")) throw new Error("the embedder refused a text"); };
  const reply = await handleMindWrite(t.env, { type: "observation", entity_name: "Maud", observations: ["good one", "bad one", "good two"] });
  assert.match(reply, /2 vectorized, 1 stored without vector/);
  assert.equal(calls.length, 1 + 3, "the batch, then each text alone");
  assert.equal(await vectorCount("observation"), 2);
});

test("an entity write embeds its observations together, then the entity's own vector: 2 requests, not N + 1", async () => {
  const reply = await handleMindWrite(t.env, { type: "entity", name: "Linnet", entity_type: "place", observations: ["by the gate", "red in autumn", "older than the house"] });
  assert.match(reply, /\(vectorized\)/);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].texts.length, 3);
  assert.equal(calls[1].texts.length, 1);
  assert.equal(await vectorCount("observation"), 3);
  assert.equal(await vectorCount("entity"), 1);
});

test("active_carry embeds the thread once: the dedupe check's vector is the thread's own", async () => {
  const reply = await handleActiveCarry(t.env, { content: "finish the deck", context: "for Silas" });
  assert.match(reply, /^Thread created: /);
  assert.equal(calls.length, 1, "was two");
  assert.equal(calls[0].texts[0], "finish the deck\nfor Silas");
  assert.equal(await vectorCount("thread"), 1);
});

test("active_carry with force embeds the thread once too (no dedupe vector to reuse, so it embeds for its own)", async () => {
  await handleActiveCarry(t.env, { content: "finish the deck", force: true });
  assert.equal(calls.length, 1);
  assert.equal(await vectorCount("thread"), 1);
});

test("episode_record embeds the facets, the telling and the event in ONE request", async () => {
  const reply = await handleEpisodeRecord(t.env, {
    title: "Tea in the park", when: "2026-10-04T16:00", tz: "Europe/London", gist: "we talked about the deck",
    who: [{ name: "Maud" }],
    facets: [{ about: "Maud", note: "laughed at the squirrel" }, { about: "Maud", note: "wore the green coat" }],
    entry: "A good afternoon.",
  });
  assert.match(reply, /Kept #/);
  assert.equal(calls.length, 1, "was facets + telling + event, one request each");
  assert.equal(calls[0].texts.length, 4);
  assert.ok(calls[0].texts.includes("Maud: laughed at the squirrel"));
  assert.ok(calls[0].texts.includes("A good afternoon."));
  assert.ok(calls[0].texts.includes("Tea in the park\nwe talked about the deck"));
  assert.equal(await vectorCount("observation"), 2);
  assert.equal(await vectorCount("journal"), 1);
  assert.equal(await vectorCount("event"), 1);
});

test("episode_record: a batch refused for a reason that is not an outage is retried text by text, and what could not be embedded is counted", async () => {
  behaviour = async (texts) => { if (texts.length > 1 || texts[0] === "A good afternoon.") throw new Error("refused"); };
  const reply = await handleEpisodeRecord(t.env, {
    title: "Tea", when: "2026-10-04T16:00", tz: "Europe/London", who: [{ name: "Maud" }],
    facets: [{ about: "Maud", note: "laughed" }], entry: "A good afternoon.",
  });
  assert.match(reply, /Kept #/);
  assert.equal(calls.length, 1 + 3);
  assert.equal(await vectorCount("observation"), 1);
  assert.equal(await vectorCount("event"), 1);
  assert.equal(await vectorCount("journal"), 0, "the telling that was refused waits for the backfill");
});

test("episode_record while Workers AI is down keeps the happening, tries once, and leaves every vector to the backfill", async () => {
  behaviour = async () => { throw new EmbedBreakerOpen(40_000); };
  const reply = await handleEpisodeRecord(t.env, {
    title: "Tea", when: "2026-10-04T16:00", tz: "Europe/London", who: [{ name: "Maud" }],
    facets: [{ about: "Maud", note: "laughed" }], entry: "A good afternoon.",
  });
  assert.match(reply, /Kept #/);
  assert.equal(calls.length, 1);
  assert.equal(Number((await t.db.query<{ n: string }>(`SELECT COUNT(*) AS n FROM events`)).rows[0].n), 1);
});

test("redolence embeds its cues in one request, then walks each from the cache", async () => {
  await t.db.query(`INSERT INTO entities (id, name, entity_type) VALUES (1, 'Maud', 'person')`);
  for (const [i, content] of ["the rowan was red", "tea went cold", "a squirrel ran"].entries()) {
    await t.db.query(`INSERT INTO observations (entity_id, content, context, weight, added_at) VALUES (1, $1, 'default', 'medium', NOW() - ($2 || ' minutes')::interval)`, [content, String(i + 1)]);
  }
  await runRedolence(t.env, 0, { touch: false, walkOnce: false });
  const queries = calls.filter((c) => c.task === "query");
  assert.equal(queries.length, 1, "was one request per cue");
  assert.deepEqual([...queries[0].texts].sort(), ["a squirrel ran", "tea went cold", "the rowan was red"]);
});

test("the backfill stops for the rest of the tick at the first outage, and the rows wait", async () => {
  await t.db.query(`INSERT INTO entities (id, name, entity_type) VALUES (1, 'Maud', 'person')`);
  for (let i = 0; i < 6; i++) await t.db.query(`INSERT INTO observations (entity_id, content, context) VALUES (1, $1, 'default')`, [`row ${i}`]);
  await t.db.query(`INSERT INTO threads (id, content, thread_type, status) VALUES ('th1', 'a thread', 'intention', 'active')`);
  let attempts = 0;
  const result = await runEmbeddingBackfill(t.env, {
    embed: async () => { attempts++; throw new EmbedBreakerOpen(10_000); },
  });
  assert.equal(attempts, 1, "one try, then nothing: not six observations and a thread");
  assert.deepEqual(result, { embedded: 0, failed: 1 });
});

test("a failure that is not an outage does not stop the backfill: each row is still tried", async () => {
  await t.db.query(`INSERT INTO entities (id, name, entity_type) VALUES (1, 'Maud', 'person')`);
  for (let i = 0; i < 4; i++) await t.db.query(`INSERT INTO observations (entity_id, content, context) VALUES (1, $1, 'default')`, [`row ${i}`]);
  let attempts = 0;
  const result = await runEmbeddingBackfill(t.env, { embed: async () => { attempts++; throw new Error("the embedder refused this one"); } });
  assert.ok(attempts >= 4, "the four observations (and the entity) were each tried");
  assert.equal(result.failed, attempts);
});
