// A memory with no vector because the mind's own switch is off (external_embedding) is "kept home", not an outage.
// Every writer that embeds says which one it was. An outage keeps its old words; kept home says what it is.
//
// Also: a mind whose embedding is off, with memories waiting, hears of it at its landing (the older server read a
// missing switch row as ON and Teiresias reads it as OFF, so a mind moved across could stop embedding unheard).
import assert from "node:assert/strict";
import { after, before, beforeEach, afterEach, test } from "node:test";

import { handleMindWrite } from "../src/tools/mind/write";
import { handleMindEdit } from "../src/tools/mind/edit";
import { handleMindHealth } from "../src/tools/mind/health";
import { handleMindOrient } from "../src/tools/ritual/orient";
import { handleEpisodeRecord } from "../src/tools/episode/record";
import { KEPT_HOME_NO_VECTOR } from "../src/voice/common";
import { ORIENT_EMBEDDING_OFF_WAITING } from "../src/voice/orient";
import { EmbedBreakerOpen, resetEmbedBreakerForTests, workersProvider, type EmbeddingProvider } from "../src/shared/embedding-providers";
import { setEmbeddingProvidersForTests } from "../src/shared/mind-helpers";
import type { Env } from "../src/types";
import { tagForTests } from "./helpers/tag";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
let env: Env;
let restore: () => void;
let embedCalls = 0;
let outage = false;

const axis = (i: number) => tagForTests(Array.from({ length: 768 }, (_, k) => (k === i % 768 ? 1 : 0)));
const provider: EmbeddingProvider = {
  model: workersProvider.model,
  async embed(_env, texts) {
    embedCalls++;
    if (outage) throw new EmbedBreakerOpen(30_000);
    return texts.map((_, i) => axis(i));
  },
};

const setSwitch = (on: boolean) =>
  t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('external_embedding', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [on ? "true" : "false"]);
const removeSwitchRow = () => t.db.query(`DELETE FROM mind_settings WHERE key = 'external_embedding'`);

before(async () => {
  t = await startTestDb();
  env = t.env;
});
after(async () => t.stop());
beforeEach(async () => {
  embedCalls = 0;
  outage = false;
  resetEmbedBreakerForTests();
  restore = setEmbeddingProvidersForTests({ workers: provider });
  await t.db.exec(`
    TRUNCATE observations, journals, entities, relations, threads, events, event_participants, embeddings, images, mind_settings, landings
    RESTART IDENTITY CASCADE;
  `);
  await allowExternalFlowsForTests(t);
});
afterEach(() => restore());

const KEPT_ONE = KEPT_HOME_NO_VECTOR(1);
const OUTAGE_WORDS = /the embedder could not be reached/;

// ---------------------------------------------------------------------------
// 1. Kept home is said as kept home, on every writer that embeds
// ---------------------------------------------------------------------------

test("the words: kept home names the switch, says found by words only, and what turns it around", () => {
  assert.equal(KEPT_ONE, "kept home: external_embedding is off for this mind, so this memory has no vector and is found by its words only. It will be embedded if the switch is turned on.");
  assert.match(KEPT_HOME_NO_VECTOR(3), /^kept home: external_embedding is off for this mind, so these memories have no vector and are found by their words only\. They will be embedded/);
});

test("mind_write observation with the switch off says kept home, not an outage, and never calls the embedder", async () => {
  await setSwitch(false);
  const reply = await handleMindWrite(env, { type: "observation", entity_name: "Tova", observations: ["likes tea"] });
  assert.ok(reply.includes(` (${KEPT_ONE})`), reply);
  assert.doesNotMatch(reply, OUTAGE_WORDS);
  assert.doesNotMatch(reply, /unavailable|could not be reached/);
  assert.equal(embedCalls, 0, "nothing was sent out");
  assert.equal(Number((await t.db.query<{ n: string }>(`SELECT COUNT(*) AS n FROM observations`)).rows[0].n), 1, "the memory was kept");
});

test("mind_write observation of several, switch off, says these memories", async () => {
  await setSwitch(false);
  const reply = await handleMindWrite(env, { type: "observation", entity_name: "Tova", observations: ["a", "b", "c"] });
  assert.ok(reply.includes(KEPT_HOME_NO_VECTOR(3)), reply);
  assert.doesNotMatch(reply, OUTAGE_WORDS);
});

test("mind_write observation with the switch missing (a mind moved across) says kept home too", async () => {
  await removeSwitchRow();
  const reply = await handleMindWrite(env, { type: "observation", entity_name: "Tova", observations: ["likes tea"] });
  assert.ok(reply.includes(KEPT_ONE), reply);
});

test("a real outage keeps its old words: embedding API unavailable, and never kept home", async () => {
  outage = true;
  const reply = await handleMindWrite(env, { type: "observation", entity_name: "Tova", observations: ["likes tea"] });
  assert.match(reply, OUTAGE_WORDS);
  assert.doesNotMatch(reply, /kept home/);
  assert.equal(embedCalls, 1);
});

test("mind_write entity with observations, switch off: kept home in the entity's own reply; an outage still says it was not vectorized", async () => {
  await setSwitch(false);
  const kept = await handleMindWrite(env, { type: "entity", name: "Linnet", entity_type: "place", observations: ["by the gate", "red in autumn"] });
  assert.ok(kept.includes(`(${KEPT_HOME_NO_VECTOR(2)})`), kept);
  assert.doesNotMatch(kept, /vectorized/);

  await setSwitch(true);
  outage = true;
  const down = await handleMindWrite(env, { type: "entity", name: "Elder", entity_type: "place", observations: ["by the wall", "white in spring"] });
  assert.match(down, /0\/2 embedded/);
  assert.doesNotMatch(down, /kept home/);
});

test("mind_write entity with no observations, switch off: its own vector is kept home, and is said so", async () => {
  await setSwitch(false);
  const reply = await handleMindWrite(env, { type: "entity", name: "Linnet", entity_type: "place" });
  assert.ok(reply.includes(KEPT_HOME_NO_VECTOR(1, "entity")), reply);
});

test("mind_write entity with no observations while the embedder is down says the outage, not vectorized", async () => {
  outage = true;
  const reply = await handleMindWrite(env, { type: "entity", name: "Linnet", entity_type: "place" });
  assert.match(reply, /kept without a vector: the embedder could not be reached/, reply);
  assert.doesNotMatch(reply, /vectorized|kept home/);
  // Up again: it is vectorized.
  outage = false;
  assert.match(await handleMindWrite(env, { type: "entity", name: "Elder", entity_type: "place" }), /\(embedded\)/);
});

test("mind_write journal, switch off: kept home; on: vectorized; outage: stored without vector", async () => {
  await setSwitch(false);
  const kept = await handleMindWrite(env, { type: "journal", entry: "A quiet day." });
  assert.ok(kept.includes(`(${KEPT_HOME_NO_VECTOR(1, "entry")})`), kept);
  assert.doesNotMatch(kept, /without vector/);

  await setSwitch(true);
  assert.match(await handleMindWrite(env, { type: "journal", entry: "Another day." }), /\(embedded\)/);

  outage = true;
  const down = await handleMindWrite(env, { type: "journal", entry: "A day the embedder was down." });
  assert.match(down, /\(kept without a vector\)/);
  assert.doesNotMatch(down, /kept home/);
});

test("episode_record, switch off: the vectors it could not make are kept home; an outage keeps the plain count", async () => {
  const record = { title: "Tea", when: "2026-10-04T16:00", tz: "Europe/London", who: [{ name: "Tova" }], facets: [{ about: "Tova", note: "laughed" }], entry: "A good afternoon." };
  await setSwitch(false);
  const kept = await handleEpisodeRecord(env, record);
  assert.match(kept, /Kept #/);
  assert.match(kept, /\(3 kept without a vector\. kept home: external_embedding is off for this mind, so these items have no vector and are found by their words only\./, kept);

  await setSwitch(true);
  outage = true;
  const down = await handleEpisodeRecord(env, { ...record, title: "Tea again" });
  assert.match(down, / \(3 kept without a vector\)/);
  assert.doesNotMatch(down, /kept home/);
});

test("mind_edit of an observation and of a journal, switch off: not re-embedded, kept home; an outage still says FAILED", async () => {
  await setSwitch(true);
  await handleMindWrite(env, { type: "observation", entity_name: "Tova", observations: ["likes tea"] });
  await handleMindWrite(env, { type: "journal", entry: "A quiet day." });
  const obs = Number((await t.db.query<{ id: number }>(`SELECT id FROM observations`)).rows[0].id);
  const journal = Number((await t.db.query<{ id: number }>(`SELECT id FROM journals`)).rows[0].id);

  await setSwitch(false);
  const keptObs = await handleMindEdit(env, { observation_id: obs, new_content: "likes green tea" });
  assert.match(keptObs, /\[not re-embedded: kept home, external_embedding is off for this mind/, keptObs);
  assert.doesNotMatch(keptObs, /FAILED/);
  const keptJournal = await handleMindEdit(env, { journal_id: journal, new_content: "A quiet, long day." });
  assert.match(keptJournal, /\[not re-embedded: kept home, external_embedding is off for this mind/, keptJournal);
  assert.doesNotMatch(keptJournal, /FAILED/);

  await setSwitch(true);
  outage = true;
  const downObs = await handleMindEdit(env, { observation_id: obs, new_content: "likes black tea" });
  assert.match(downObs, /\[re-embedding FAILED/);
  const downJournal = await handleMindEdit(env, { journal_id: journal, new_content: "A quiet, longer day." });
  assert.match(downJournal, /\[re-embedding FAILED/);
});

test("the read paths: search by meaning with the switch off says word matches only because it is kept home, and an outage says the embedder is down", async () => {
  const { handleMindSearch } = await import("../src/tools/mind/search");
  await setSwitch(true);
  await handleMindWrite(env, { type: "observation", entity_name: "Tova", observations: ["likes tea"] });
  await setSwitch(false);
  const kept = await handleMindSearch(env, { query: "tea" });
  assert.match(kept, /meaning-search is off for this mind \(nothing is sent out to be embedded\)/, kept);
  await setSwitch(true);
  outage = true;
  const down = await handleMindSearch(env, { query: "tea" });
  assert.doesNotMatch(down, /is off for this mind/, down);
});

const vectorRow = async (id: string) =>
  (await t.db.query<{ content: string | null; metadata: Record<string, unknown> | null }>(`SELECT content, metadata FROM embeddings WHERE id = $1`, [id])).rows[0];

test("an edit kept home is flagged, and once the switch is on the backfill re-embeds it: observation and journal", async () => {
  const { runEmbeddingBackfill } = await import("../src/daemon/embedding-backfill");
  await setSwitch(true);
  await handleMindWrite(env, { type: "observation", entity_name: "Tova", observations: ["likes tea"] });
  await handleMindWrite(env, { type: "journal", entry: "A quiet day." });
  const obs = Number((await t.db.query<{ id: number }>(`SELECT id FROM observations`)).rows[0].id);
  const journal = Number((await t.db.query<{ id: number }>(`SELECT id FROM journals`)).rows[0].id);

  await setSwitch(false);
  const o = await handleMindEdit(env, { observation_id: obs, new_content: "likes green tea" });
  const j = await handleMindEdit(env, { journal_id: journal, new_content: "A quiet, long day." });
  assert.match(o, /It will be re-embedded if the switch is turned on/, o);
  assert.match(j, /It will be re-embedded if the switch is turned on/, j);
  // Flagged for the backfill: the observation carries reembed, the journal's stale vector is withdrawn.
  assert.equal((await t.db.query(`SELECT 1 FROM embeddings WHERE source_type = 'observation' AND source_id = $1 AND metadata->>'reembed' = 'true'`, [obs])).rows.length, 1);
  assert.equal(await vectorRow(`journal-${journal}`), undefined);

  // The switch is turned on and the backfill runs: each vector now says the new text.
  await setSwitch(true);
  const texts: string[] = [];
  await runEmbeddingBackfill(env, { embed: async (_e, text) => { texts.push(text); return axis(0); } });
  assert.ok(texts.some((x) => x.includes("likes green tea")), texts.join(" | "));
  assert.ok(texts.some((x) => x.includes("A quiet, long day.")), texts.join(" | "));
  assert.match((await vectorRow(`journal-${journal}`)).content ?? "", /A quiet, long day\./);
  assert.equal((await t.db.query(`SELECT 1 FROM embeddings WHERE metadata->>'reembed' = 'true'`)).rows.length, 0, "nothing left flagged");
});

test("an edit made while the embedder is down is flagged, and re-embedded once it is back: observation and journal", async () => {
  const { runEmbeddingBackfill } = await import("../src/daemon/embedding-backfill");
  await setSwitch(true);
  await handleMindWrite(env, { type: "observation", entity_name: "Tova", observations: ["likes tea"] });
  await handleMindWrite(env, { type: "journal", entry: "A quiet day.", emotion: "calm" });
  const obs = Number((await t.db.query<{ id: number }>(`SELECT id FROM observations`)).rows[0].id);
  const journal = Number((await t.db.query<{ id: number }>(`SELECT id FROM journals`)).rows[0].id);
  await runEmbeddingBackfill(env, { embed: async () => axis(0) }); // the entity's own vector, so that only the edits are left
  const vectorOf = async (type: string, id: number) =>
    (await t.db.query<{ content: string; metadata: Record<string, unknown> }>(`SELECT content, metadata FROM embeddings WHERE source_type = $1 AND source_id = $2`, [type, id])).rows;

  outage = true;
  assert.match(await handleMindEdit(env, { observation_id: obs, new_content: "likes green tea" }), /\[re-embedding FAILED/);
  assert.match(await handleMindEdit(env, { journal_id: journal, new_content: "A quiet, long day." }), /\[re-embedding FAILED/);
  for (const [type, id] of [["observation", obs], ["journal", journal]] as const) {
    assert.equal((await vectorOf(type, id))[0].metadata.reembed, true, `${type} is flagged`);
  }
  // Still down: nothing is lost, and the flags stay for the next tick.
  await runEmbeddingBackfill(env, { embed: async () => { throw new EmbedBreakerOpen(30_000); } });
  assert.equal((await t.db.query(`SELECT 1 FROM embeddings WHERE metadata->>'reembed' = 'true'`)).rows.length, 2);

  // Back: each vector says the new words, and there is still one for each.
  const texts: string[] = [];
  const result = await runEmbeddingBackfill(env, { embed: async (_e, text) => { texts.push(text); return axis(0); } });
  assert.deepEqual([...texts].sort(), ["A quiet, long day.", "Tova: likes green tea"]);
  assert.deepEqual(result, { embedded: 2, failed: 0 });
  const [o, ...moreO] = await vectorOf("observation", obs);
  const [j, ...moreJ] = await vectorOf("journal", journal);
  assert.deepEqual([o.content, j.content, moreO.length, moreJ.length], ["likes green tea", "A quiet, long day.", 0, 0]);
  assert.equal(j.metadata.emotion, "calm", "a journal's vector keeps what its writer gave it");
  assert.equal((await t.db.query(`SELECT 1 FROM embeddings WHERE metadata->>'reembed' = 'true'`)).rows.length, 0, "nothing left flagged");
});

// ---------------------------------------------------------------------------
// 2. A mind whose embedding is off, with memories waiting, is told when it lands
// ---------------------------------------------------------------------------

const landing = async () => handleMindOrient(env, {});

test("a mind with embedding off and memories waiting hears of it at its landing, once, in one plain line", async () => {
  await setSwitch(false);
  await handleMindWrite(env, { type: "observation", entity_name: "Tova", observations: ["likes tea", "walks at dusk"] });
  const first = await landing();
  assert.ok(first.includes(ORIENT_EMBEDDING_OFF_WAITING(2).trimEnd()), first);
  assert.equal(first.split("external_embedding").length - 1, 1, "named once");
  assert.match(first, /2 memories are waiting for a vector and search finds words only/);
  assert.match(first, /That switch is yours alone/);
});

test("the same for a mind with no switch row at all (copied across): consent defaults off and the mind is told", async () => {
  await removeSwitchRow();
  await handleMindWrite(env, { type: "observation", entity_name: "Tova", observations: ["likes tea"] });
  const text = await landing();
  assert.match(text, /1 memory is waiting for a vector and search finds words only/);
});

test("embedding off and nothing waiting: no new line (a mind that chose off already knows)", async () => {
  await setSwitch(false);
  const text = await landing();
  assert.doesNotMatch(text, /waiting for a vector/);
});

test("embedding off with only an entity waiting (no memory): no line; the count looks at memories, not entities", async () => {
  await setSwitch(false);
  await handleMindWrite(env, { type: "entity", name: "Linnet", entity_type: "place" });
  const { countWaitingMemories } = await import("../src/shared/unembedded");
  assert.equal(await countWaitingMemories(env), 0);
  assert.doesNotMatch(await landing(), /waiting for a vector/);
  await handleMindWrite(env, { type: "journal", entry: "Now there is one." });
  assert.equal(await countWaitingMemories(env), 1);
});

test("embedding on: no line, even with a memory waiting for the backfill", async () => {
  await setSwitch(true);
  outage = true;
  await handleMindWrite(env, { type: "observation", entity_name: "Tova", observations: ["likes tea"] });
  const text = await landing();
  assert.doesNotMatch(text, /Embedding is off for you/);
});

test("mind_health shows the count and the cause where it reports embeddings: kept home, not a fault", async () => {
  await setSwitch(false);
  await handleMindWrite(env, { type: "observation", entity_name: "Tova", observations: ["likes tea", "walks at dusk"] });
  const report = await handleMindHealth(env);
  assert.match(report, /Not yet embedded: 2 observations, 1 thing \(kept home: external_embedding is off for this mind, so they have no vector and are found by words only until it is turned on\)/, report);
});
