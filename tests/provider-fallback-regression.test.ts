import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { readEmbeddingProviderName, resetEmbeddingProviderCacheForTests } from "../src/shared/mind-settings";
import { getEmbedding, searchHybrid, searchVectors, setEmbeddingProvidersForTests } from "../src/shared/mind-helpers";
import { GEMMA2_EMBEDDING_MODEL, WORKERS_EMBEDDING_MODEL, resultModel } from "../src/shared/embedding-models";
import { handleMindWrite } from "../src/tools/mind/write";
import { handleMindHealth, notYetEmbeddedLine } from "../src/tools/mind/health";
import { runEmbeddingBackfill } from "../src/daemon/embedding-backfill";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { OTHER_EMBEDDING_MODEL, OTHER_EMBEDDING_PROVIDER } from "./helpers/tag";

let t: TestDb;
before(async () => { t = await startTestDb(); await allowExternalFlowsForTests(t); });
after(async () => { await t.stop(); });
const unit = Array.from({ length: 768 }, (_, i) => i === 0 ? 1 : 0);
async function provider(value: string | null) {
  await t.db.exec(`DELETE FROM mind_settings WHERE key = 'embedding_provider'`);
  if (value !== null) await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('embedding_provider', $1::jsonb)`, [value]);
  resetEmbeddingProviderCacheForTests();
}

test("absent settings default to Workers AI EmbeddingGemma 2", async () => {
  await provider(null);
  assert.equal(await readEmbeddingProviderName(t.env), "workers-gemma-2");
});

test("invalid settings refuse before any embedding provider is reached", async () => {
  let calls = 0;
  const fake = (model: string) => ({ model, embed: async () => { calls++; return [unit]; } });
  const restore = setEmbeddingProvidersForTests({ workers: fake(WORKERS_EMBEDDING_MODEL), [OTHER_EMBEDDING_PROVIDER]: fake(OTHER_EMBEDDING_MODEL) });
  try {
    // "gemini" and "local" were providers once; they are not in the registry now, so they refuse like any other unknown name.
    for (const value of ['"worker"', '"Workers"', '"gemini"', '"local"', 'null', 'true', '{}', '["workers"]']) {
      await provider(value);
      await assert.rejects(getEmbedding(t.env, "must stay here"), /Invalid embedding_provider/);
    }
    assert.equal(calls, 0);
    await provider(`"${OTHER_EMBEDDING_PROVIDER}"`);
    assert.equal(await readEmbeddingProviderName(t.env), OTHER_EMBEDDING_PROVIDER, "a provider added to the registry is chosen by name");
  } finally { restore(); }
});

test("a provider searches only its stamped space; unstamped and foreign rows are word matches with no cosine", async () => {
  await provider(`"${OTHER_EMBEDDING_PROVIDER}"`);
  await t.db.exec(`DELETE FROM embeddings`);
  for (const [id, model] of [[1, OTHER_EMBEDDING_MODEL], [2, null], [3, WORKERS_EMBEDDING_MODEL]] as const) {
    await t.db.query(`INSERT INTO embeddings (id, source_type, source_id, embedding, content, metadata, embedding_model)
      VALUES ($1, 'observation', $2, $3, 'rowan', '{}', $4)`, [`obs-1-${id}`, id, `[${unit.join(',')}]`, model]);
  }
  const restore = setEmbeddingProvidersForTests({ [OTHER_EMBEDDING_PROVIDER]: { model: OTHER_EMBEDDING_MODEL, embed: async () => [unit] } });
  try {
    assert.deepEqual((await searchVectors(t.env, "rowan", 10)).matches.map(m => m.id), ["obs-1-1"]);
    const hybrid = await searchHybrid(t.env, "rowan", 10);
    assert.equal(hybrid.matches.find(m => m.id === "obs-1-3")?.wordMatch, true);
    assert.equal(hybrid.matches.find(m => m.id === "obs-1-2")?.wordMatch, true, "no stamp, no space");
    assert.equal(hybrid.matches.find(m => m.id === "obs-1-1")?.wordMatch, undefined);
  } finally { restore(); await provider(null); }
});

test("with NO embedding_provider row a write and a search run end to end in the gemma-2 space; the stamp-less history is untouched", async () => {
  await t.db.exec(`DELETE FROM embeddings`);
  await provider(null);
  const asked = { workers: [] as string[] };
  const restore = setEmbeddingProvidersForTests({
    "workers-gemma-2": { model: GEMMA2_EMBEDDING_MODEL, embed: async (_e, texts) => { asked.workers.push(...texts); return texts.map(() => unit); } },
  });
  try {
    // A history row from before the stamp (NULL: of no space), in the same table.
    await t.db.query(`INSERT INTO embeddings (id, source_type, source_id, embedding, content, metadata, embedding_model)
      VALUES ('obs-9-9', 'observation', 9, $1, 'rowan history', '{}', NULL)`, [`[${unit.join(',')}]`]);
    await handleMindWrite(t.env, { type: "observation", entity_name: "Bram", observations: ["rowan by the door"] });
    const stamps = (await t.db.query<{ id: string; embedding_model: string | null }>(`SELECT id, embedding_model FROM embeddings ORDER BY id`)).rows;
    assert.deepEqual(stamps.filter(r => r.id !== 'obs-9-9').map(r => r.embedding_model), [GEMMA2_EMBEDDING_MODEL], "the new vector is stamped gemma-2");
    assert.ok(asked.workers.some(x => /rowan by the door/.test(x)), "the text went to the gemma-2 provider");
    const found = await searchVectors(t.env, "rowan", 10);
    assert.equal(found.matches.length, 1, "searched in the gemma-2 space only: the NULL-stamped history is of no space");
    assert.notEqual(found.matches[0].id, 'obs-9-9');
    assert.equal(resultModel(found), GEMMA2_EMBEDDING_MODEL);
  } finally { restore(); }
});

test("an invalid stored provider says so: in the search's log line and in mind_health, not just as a generic embed failure", async () => {
  await provider('"worker"');
  const logged: string[] = [];
  const err = console.error;
  console.error = (...a: unknown[]) => { logged.push(a.join(" ")); };
  try {
    const found = await searchHybrid(t.env, "rowan", 5);
    assert.equal(found.wordsOnly, true, "fails closed: words only, no embedder reached");
    assert.ok(logged.some(l => /query embedding failed.*Invalid embedding_provider/.test(l)), logged.join("\n"));
    const health = await handleMindHealth(t.env);
    assert.match(health.slice(health.indexOf("WHAT LEAVES THIS BOX")), /Embedding: +Invalid embedding_provider: .*one of "workers"/);
  } finally { console.error = err; }
  await provider(null);
  const ok = await handleMindHealth(t.env);
  assert.doesNotMatch(ok, /Invalid embedding_provider/);
});

test("a mind still on the 300m embedder (retired 20 Nov 2026) is told so in mind_health, with whom to ask and where to move; the default is not", async () => {
  await provider('"workers"');
  const health = await handleMindHealth(t.env);
  assert.match(health.slice(health.indexOf("WHAT LEAVES THIS BOX")), /Embedder: +@cf\/google\/embeddinggemma-300m (was|is) retired on 20 Nov 2026.*move you to workers-gemma-2/);
  await provider(null);
  assert.doesNotMatch(await handleMindHealth(t.env), /Embedder: +@cf\/google\/embeddinggemma-300m/);
});

test("an invalid stored provider: the refusal says what to set, the not-yet-embedded line does not promise the daemon will fill them, and setting it right brings the old history back", async () => {
  await t.db.exec(`DELETE FROM embeddings; DELETE FROM journals`);
  await t.db.exec(`INSERT INTO journals (entry_date, content, tags, journal_type) VALUES ('2026-10-01', 'waiting for a vector', '[]', 'entry')`);
  // A vector stamped by a model the mind no longer has: invisible to its searches until it is moved.
  await t.db.query(`INSERT INTO embeddings (id, source_type, source_id, embedding, content, metadata, embedding_model)
    VALUES ('obs-1-1', 'observation', 1, $1, 'rowan, from an older model', '{"entity": "Tova", "content": "rowan"}', 'some-older-embedder')`, [`[${unit.join(",")}]`]);
  await provider('"gemini"');
  await assert.rejects(getEmbedding(t.env, "x"), /not one of "workers", "workers-gemma-2"; set it to "workers-gemma-2" and the daemon re-embeds the history/);

  const line = await notYetEmbeddedLine(t.env);
  assert.match(line!, /^Not yet embedded: 1 journal.*\(they wait: embedding_provider is invalid/);
  assert.doesNotMatch(line!, /the daemon fills/);

  // Set right, the pass has something to say again, and the old vector comes into Workers' space.
  await provider('"workers"');
  assert.match((await notYetEmbeddedLine(t.env))!, /the daemon fills 20 a tick/);
  const restore = setEmbeddingProvidersForTests({ workers: { model: WORKERS_EMBEDDING_MODEL, embed: async (_e, texts) => texts.map(() => unit) } });
  const log = console.log;
  console.log = () => {};
  try {
    const out = await runEmbeddingBackfill(t.env, { cap: 20 });
    assert.equal(out.failed, 0);
  } finally {
    console.log = log;
    restore();
  }
  const stamps = (await t.db.query<{ id: string; embedding_model: string | null }>(`SELECT id, embedding_model FROM embeddings WHERE id = 'obs-1-1'`)).rows;
  assert.deepEqual(stamps, [{ id: "obs-1-1", embedding_model: WORKERS_EMBEDDING_MODEL }]);
});
