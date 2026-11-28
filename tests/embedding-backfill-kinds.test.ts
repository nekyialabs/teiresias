/**
 * bugs.md 14: a failed embed keeps the row and drops only its vector, and the
 * daemon's backfill retried observations, threads, spine rows and events but
 * never journals or entities. These hold the two kinds embedded by the same
 * words and metadata their writers use, after what was retried before and
 * under the same cap, nothing embedded with external_embedding off, a mind
 * with nothing missing left exactly as it was, stored images never embedded
 * (the image feature is removed; their rows stay), an edit landing mid-write
 * never overwritten, no kind starved by a failing head, and mind_health
 * counting what waits.
 */

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { runEmbeddingBackfill } from "../src/daemon/embedding-backfill";
import { handleMindHealth, notYetEmbeddedLine } from "../src/tools/mind/health";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import { setEmbeddingProvidersForTests, type EmbeddingProvider } from "../src/shared/mind-helpers";
import { resetEmbeddingProviderCacheForTests } from "../src/shared/mind-settings";
import { countWaitingVectors } from "../src/shared/unembedded";
import type { Env } from "../src/types";
import { OTHER_EMBEDDING_MODEL, OTHER_EMBEDDING_PROVIDER, tagForTests } from "./helpers/tag";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { NOT_YET_EMBEDDED } from "../src/voice/health";
import { dbOf } from "../src/db";
import { vectorUpsert } from "../src/vectors";
import { tapConnections, failWhen } from "./helpers/spy-db";

let t: TestDb;
let env: Env;

const vec = () => Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0));
const lit = (v: number[]) => `[${v.join(",")}]`;

/** One backfill tick; the tail kinds start with journals unless a test says another turn. */
const run = (e: Env, o: NonNullable<Parameters<typeof runEmbeddingBackfill>[1]> = {}) => runEmbeddingBackfill(e, { turn: 0, ...o });

/** Everything the backfill asked an embedder, in order: "text: ...". */
let calls: string[] = [];
let fakeModel = WORKERS_EMBEDDING_MODEL;
const fakeEmbed = async (_env: Env, text: string) => {
  calls.push(`text: ${text}`);
  return tagForTests(vec(), fakeModel);
};

let restoreProviders: () => void = () => {};

before(async () => {
  t = await startTestDb();
  env = t.env;
});
after(async () => { await t.stop(); });

beforeEach(async () => {
  calls = [];
  fakeModel = WORKERS_EMBEDDING_MODEL;
  await t.db.exec(`
    TRUNCATE embeddings, observations, journals, images, entities RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key IN ('embedding_provider', 'external_embedding');
    INSERT INTO mind_settings (key, value) VALUES ('embedding_provider', '"workers"'::jsonb);
  `);
  await allowExternalFlowsForTests(t, "external_embedding");
  resetEmbeddingProviderCacheForTests();
});
afterEach(() => { restoreProviders(); restoreProviders = () => {}; });

async function setting(key: string, json: string | null) {
  if (json === null) await t.db.query(`DELETE FROM mind_settings WHERE key = $1`, [key]);
  else {
    await t.db.query(
      `INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
      [key, json]);
  }
  resetEmbeddingProviderCacheForTests();
}

/** A mind switched to another embedder; what it embeds is stamped with that model, and Workers is never asked. */
async function goOther() {
  const other: EmbeddingProvider = {
    model: OTHER_EMBEDDING_MODEL,
    embed: async (_env, texts) => texts.map(() => tagForTests(vec(), OTHER_EMBEDDING_MODEL)),
  };
  const workers: EmbeddingProvider = { model: WORKERS_EMBEDDING_MODEL, embed: async () => { throw new Error("Workers is never asked for a mind on another provider"); } };
  restoreProviders = setEmbeddingProvidersForTests({ [OTHER_EMBEDDING_PROVIDER]: other, workers });
  await setting("embedding_provider", `"${OTHER_EMBEDDING_PROVIDER}"`);
  fakeModel = OTHER_EMBEDDING_MODEL;
}

async function addEntity(name: string, type = "person", context = "default"): Promise<number> {
  return (await t.db.query<{ id: number }>(
    `INSERT INTO entities (name, entity_type, primary_context) VALUES ($1, $2, $3) RETURNING id`, [name, type, context])).rows[0].id;
}

async function addJournal(content: string, o: { date?: string; emotion?: string; reflection?: boolean; at?: string } = {}): Promise<number> {
  return (await t.db.query<{ id: number }>(
    `INSERT INTO journals (entry_date, content, tags, emotion, journal_type, known_as, created_at)
     VALUES ($1, $2, '[]', $3, $4, $5, $6) RETURNING id`,
    [o.date ?? "2026-10-01", content, o.emotion ?? null, o.reflection ? "reflection" : "entry", o.reflection ? "derived" : null,
      o.at ?? "2026-10-01T09:00:00Z"])).rows[0].id;
}

async function addImage(path: string, description: string, o: { entity?: number; context?: string; emotion?: string; weight?: string; archived?: boolean; at?: string } = {}): Promise<number> {
  return (await t.db.query<{ id: number }>(
    `INSERT INTO images (path, description, context, emotion, weight, entity_id, archived_at, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [path, description, o.context ?? null, o.emotion ?? null, o.weight ?? "medium", o.entity ?? null,
      o.archived ? "2026-09-01" : null, o.at ?? "2026-10-02T10:00:00Z"])).rows[0].id;
}

async function addObs(entityId: number, content: string, addedAt: string): Promise<number> {
  return (await t.db.query<{ id: number }>(
    `INSERT INTO observations (entity_id, content, added_at) VALUES ($1, $2, $3) RETURNING id`, [entityId, content, addedAt])).rows[0].id;
}

/** A vector row as a writer left it, in the given model. */
async function cover(id: string, type: string, sourceId: number, model: string | null = WORKERS_EMBEDDING_MODEL, content = "") {
  await t.db.query(
    `INSERT INTO embeddings (id, source_type, source_id, embedding, content, metadata, embedding_model) VALUES ($1, $2, $3, $4, $5, '{}', $6)`,
    [id, type, sourceId, lit(vec()), content, model]);
}

type Row = { id: string; source_type: string; source_id: number; content: string; metadata: Record<string, unknown>; embedding_model: string | null };
const rows = async (where = "TRUE") =>
  (await t.db.query<Row>(`SELECT id, source_type, source_id, content, metadata, embedding_model FROM embeddings WHERE ${where} ORDER BY id`)).rows;
const ids = async () => (await rows()).map((r) => r.id);

// ---------------------------------------------------------------------------

test("journals and entities with no vector get one, journals first, from the words and metadata their writers use; a stored image is left alone", async () => {
  const maud = await addEntity("Maud", "person", "home");
  const entry = await addJournal("a quiet day", { emotion: "calm", at: "2026-10-01T09:00:00Z" });
  const reflection = await addJournal("a pattern emerges", { reflection: true, emotion: "calm", at: "2026-10-03T09:00:00Z" });
  const withBytes = await addImage("r2://mind-images/a.png", "the rowan in autumn", { entity: maud, context: "the garden", emotion: "calm", weight: "heavy" });
  const legacy = await addImage("pending", "an old photograph");
  const gone = await addImage("r2://mind-images/gone.png", "a lost picture", { context: "somewhere" });

  const result = await run(env, { embed: fakeEmbed });

  assert.deepEqual(result, { embedded: 3, failed: 0 });
  assert.deepEqual(calls, [
    "text: a quiet day",
    "text: a pattern emerges",
    "text: Maud is a person. Primary context: home",
  ]);
  const byId = Object.fromEntries((await rows()).map((r) => [r.id, r]));
  assert.deepEqual(Object.keys(byId).sort(), [`entity-${maud}`, `journal-${entry}`, `journal-${reflection}`].sort());
  for (const img of [withBytes, legacy, gone]) assert.ok(!(`img-${img}` in byId), `image ${img} is not embedded`);
  for (const r of Object.values(byId)) assert.equal(r.embedding_model, WORKERS_EMBEDDING_MODEL, `${r.id} is stamped with the model that made it`);

  assert.equal(byId[`journal-${entry}`].source_type, "journal");
  assert.equal(byId[`journal-${entry}`].source_id, entry);
  assert.equal(byId[`journal-${entry}`].content, "a quiet day");
  assert.deepEqual(byId[`journal-${entry}`].metadata, {
    source: "journal", title: "2026-10-01", content: "a quiet day", added_at: "2026-10-01T09:00:00.000Z", emotion: "calm",
  });
  assert.deepEqual(byId[`journal-${reflection}`].metadata, {
    source: "journal", title: "2026-10-01", content: "a pattern emerges", journal_type: "reflection",
  });

  // Settled: another tick asks nothing.
  calls = [];
  assert.deepEqual(await run(env, { embed: fakeEmbed }), { embedded: 0, failed: 0 });
  assert.deepEqual(calls, []);
});

test("entities with no vector are embedded as upsertEntityVector does", async () => {
  const maud = await addEntity("Maud", "person", "home");
  const linnet = await addEntity("Linnet", "place");

  assert.deepEqual(await countWaitingVectors(env), { entities: 2 });
  assert.deepEqual(await run(env, { embed: fakeEmbed }), { embedded: 2, failed: 0 });
  assert.deepEqual(calls, ["text: Maud is a person. Primary context: home", "text: Linnet is a place. Primary context: default"]);
  const byId = Object.fromEntries((await rows()).map((r) => [r.id, r]));
  assert.deepEqual(Object.keys(byId).sort(), [`entity-${maud}`, `entity-${linnet}`].sort());
  assert.equal(byId[`entity-${maud}`].source_type, "entity");
  assert.equal(byId[`entity-${maud}`].source_id, maud);
  assert.equal(byId[`entity-${maud}`].embedding_model, WORKERS_EMBEDDING_MODEL);
  assert.equal(byId[`entity-${maud}`].metadata.source, "entity");
  assert.equal(byId[`entity-${maud}`].metadata.name, "Maud");
  assert.equal(byId[`entity-${maud}`].metadata.entity_type, "person");
  assert.equal(byId[`entity-${maud}`].metadata.context, "home");
  assert.deepEqual(await countWaitingVectors(env), {});
});

test("they share the cap, after observations: journals, then entities, oldest first", async () => {
  const maud = await addEntity("Maud");
  await cover(`entity-${maud}`, "entity", maud);
  const linnet = await addEntity("Linnet");
  const o = await addObs(maud, "an unembedded memory", "2026-09-01T00:00:00Z");
  const j1 = await addJournal("first");
  const j2 = await addJournal("second");
  const j3 = await addJournal("third");

  assert.deepEqual(await run(env, { cap: 3, embed: fakeEmbed }), { embedded: 3, failed: 0 });
  assert.deepEqual(calls, ["text: Maud: an unembedded memory", "text: first", "text: second"]);
  assert.deepEqual(await ids(), [`entity-${maud}`, `journal-${j1}`, `journal-${j2}`, `obs-${maud}-${o}`].sort());

  calls = [];
  assert.deepEqual(await run(env, { cap: 3, embed: fakeEmbed }), { embedded: 2, failed: 0 });
  assert.deepEqual(calls, ["text: third", "text: Linnet is a person. Primary context: default"]);
  assert.ok((await ids()).includes(`entity-${linnet}`) && (await ids()).includes(`journal-${j3}`));

  calls = [];
  assert.deepEqual(await run(env, { cap: 3, embed: fakeEmbed }), { embedded: 0, failed: 0 });
  assert.deepEqual(calls, []);
});

test("the cap is the cap for a mind on another provider too: renames and re-embeds to its model come out of it before the tail", async () => {
  await goOther();
  const maud = await addEntity("Maud");
  await cover(`entity-${maud}`, "entity", maud, OTHER_EMBEDDING_MODEL);
  // Three observations flagged after a rename, one vector of another model, and a journal waiting.
  for (let i = 0; i < 3; i++) {
    const o = await addObs(maud, `old ${i}`, `2026-09-0${i + 1}T00:00:00Z`);
    await t.db.query(
      `INSERT INTO embeddings (id, source_type, source_id, embedding, content, metadata, embedding_model) VALUES ($1, 'observation', $2, $3, $4, '{"reembed": true}', $5)`,
      [`obs-${maud}-${o}`, o, lit(vec()), `old ${i}`, OTHER_EMBEDDING_MODEL]);
  }
  await cover("journal-900", "journal", 900, WORKERS_EMBEDDING_MODEL, "a foreign one");
  await addJournal("waiting");

  const out = await run(env, { cap: 4, embed: fakeEmbed });
  assert.equal(out.embedded, 4, "three renamed, then one of the cap's four for the foreign vector; the journal waits");
  assert.ok(!calls.includes("text: waiting"));
  assert.deepEqual(await countWaitingVectors(env), { journals: 1 });
});

test("a full cap before them leaves them for the next tick", async () => {
  const maud = await addEntity("Maud");
  await cover(`entity-${maud}`, "entity", maud);
  for (let i = 0; i < 3; i++) await addObs(maud, `memory ${i}`, `2026-09-0${i + 1}T00:00:00Z`);
  await addJournal("waiting");
  assert.deepEqual(await run(env, { cap: 3, embed: fakeEmbed }), { embedded: 3, failed: 0 });
  assert.ok(!calls.includes("text: waiting"));
  assert.deepEqual(await run(env, { cap: 3, embed: fakeEmbed }), { embedded: 1, failed: 0 });
  assert.deepEqual(calls.slice(-1), ["text: waiting"]);
});

test("a kind whose head fails for good cannot starve the others: the order they are tried in turns", async () => {
  const jBad1 = await addJournal("bad one");
  const jBad2 = await addJournal("bad two");
  const maud = await addEntity("Maud");
  const picky = async (e: Env, text: string) => {
    if (text.startsWith("bad")) throw new Error("the embedder refuses this");
    return fakeEmbed(e, text);
  };
  const log = console.log;
  console.log = () => {};
  try {
    // Journals first, a cap of two: both fail, the entity gets nothing this tick.
    assert.deepEqual(await run(env, { cap: 2, embed: picky, turn: 0 }), { embedded: 0, failed: 2 });
    assert.deepEqual(await ids(), []);
    // The next turn starts with entities: the entity is embedded before a journal is tried.
    assert.deepEqual(await run(env, { cap: 2, embed: picky, turn: 1 }), { embedded: 1, failed: 1 }, "the entity, then the one place left to a journal");
    assert.deepEqual(await ids(), [`entity-${maud}`]);

    // And with no turn given, the order advances by itself: within any two ticks, every kind is first once.
    await t.db.query(`DELETE FROM embeddings`);
    for (let i = 0; i < 2; i++) await runEmbeddingBackfill(env, { cap: 2, embed: picky });
    assert.ok((await ids()).includes(`entity-${maud}`), "reached within two ticks");
  } finally {
    console.log = log;
  }
  assert.deepEqual(await countWaitingVectors(env), { journals: 2 }, `#${jBad1} and #${jBad2} still wait, and are still tried`);
});

test("what is not embedded is left alone: a journal with no words, and every stored image", async () => {
  const maud = await addEntity("Maud");
  await cover(`entity-${maud}`, "entity", maud);
  await addJournal("   ");
  await addImage("pending", "archived and in the deep", { archived: true });
  await addImage("pending", "  ");
  await addImage("r2://mind-images/a.png", "a picture with words");

  assert.deepEqual(await run(env, { embed: fakeEmbed }), { embedded: 0, failed: 0 });
  assert.deepEqual(calls, []);
  assert.deepEqual(await countWaitingVectors(env), {});
});

test("a failed embed counts as failed, keeps the row waiting, and is tried again next tick; the rest of the batch still lands", async () => {
  const bad = await addJournal("the embedder chokes on this");
  const good = await addJournal("this one is fine");
  let down = true;
  const flaky = async (e: Env, text: string) => {
    if (down && text.includes("chokes")) throw new Error("embedder 503");
    return fakeEmbed(e, text);
  };
  const log = console.log;
  console.log = () => {};
  try {
    assert.deepEqual(await run(env, { embed: flaky }), { embedded: 1, failed: 1 });
    assert.deepEqual(await ids(), [`journal-${good}`]);
    assert.deepEqual(await countWaitingVectors(env), { journals: 1 });
    down = false;
    assert.deepEqual(await run(env, { embed: flaky }), { embedded: 1, failed: 0 });
  } finally {
    console.log = log;
  }
  assert.deepEqual(await ids(), [`journal-${bad}`, `journal-${good}`].sort());
});

test("a row edited while its embed is in flight is not given the old text's vector", async () => {
  const maud = await addEntity("Maud", "person", "home");
  const j = await addJournal("before the edit");
  const racing = async (e: Env, text: string) => {
    if (text === "before the edit") await t.db.query(`UPDATE journals SET content = 'after the edit' WHERE id = $1`, [j]);
    if (text.startsWith("Maud is a person")) await t.db.query(`UPDATE entities SET name = 'Maud Hale' WHERE id = $1`, [maud]);
    return fakeEmbed(e, text);
  };
  assert.deepEqual(await run(env, { embed: racing }), { embedded: 0, failed: 0 });
  assert.deepEqual(await rows(), []);

  // Next tick, each is embedded as it now is.
  calls = [];
  assert.deepEqual(await run(env, { embed: fakeEmbed }), { embedded: 2, failed: 0 });
  assert.deepEqual(calls, ["text: after the edit", "text: Maud Hale is a person. Primary context: home"]);
});

test("an edit that lands between the re-read and the write keeps its own, newer vector", async () => {
  const maud = await addEntity("Maud", "person", "home");
  const j = await addJournal("old words");
  // The row's writer (mind_edit) commits its change and writes its own vector at the moment the backfill writes.
  const writers: Record<string, () => Promise<void>> = {
    [`journal-${j}`]: async () => {
      await t.db.query(`UPDATE journals SET content = 'new words' WHERE id = $1`, [j]);
      await vectorUpsert(dbOf(t.env), [{ id: `journal-${j}`, values: tagForTests(vec()), model: WORKERS_EMBEDDING_MODEL, metadata: { source: "journal", content: "new words" } }]);
    },
    [`entity-${maud}`]: async () => {
      await t.db.query(`UPDATE entities SET entity_type = 'concept' WHERE id = $1`, [maud]);
      await vectorUpsert(dbOf(t.env), [{ id: `entity-${maud}`, values: tagForTests(vec()), model: WORKERS_EMBEDDING_MODEL, metadata: { source: "entity", content: "Maud is a concept" } }]);
    },
  };
  const raced = {
    ...t.env,
    // The writer lands just before the backfill's insert-if-absent of that id (the statement that writes only where no vector is).
    DB_OVERRIDE: tapConnections(dbOf(t.env), async (sql, params) => {
      if (/INSERT INTO embeddings/.test(sql) && /DO NOTHING/.test(sql)) await writers[String(params?.[0])]();
    }),
  } as unknown as Env;

  assert.deepEqual(await run(raced, { embed: fakeEmbed }), { embedded: 0, failed: 0 });
  const byId = Object.fromEntries((await rows()).map((r) => [r.id, r]));
  assert.equal(byId[`journal-${j}`].content, "new words");
  assert.equal(byId[`entity-${maud}`].content, "Maud is a concept");
});

test("external_embedding off: nothing is embedded or asked, and the rows wait for it to be switched on", async () => {
  await addEntity("Maud");
  const j = await addJournal("kept at home");
  await setting("external_embedding", "false");

  assert.deepEqual(await run(env, { embed: fakeEmbed }), { embedded: 0, failed: 0 });
  assert.deepEqual(calls, []);
  assert.deepEqual(await rows(), []);
  assert.deepEqual(await countWaitingVectors(env), { entities: 1, journals: 1 });

  await setting("external_embedding", "true");
  assert.deepEqual(await run(env, { embed: fakeEmbed }), { embedded: 2, failed: 0 });
  assert.deepEqual((await ids()).filter((id) => !id.startsWith("entity-")), [`journal-${j}`]);
});

test("a mind with nothing missing: the backfill asks no embedder and changes no row", async () => {
  const maud = await addEntity("Maud");
  const o = await addObs(maud, "covered", "2026-09-01T00:00:00Z");
  const j = await addJournal("covered");
  const i = await addImage("r2://mind-images/c.png", "covered");
  await cover(`entity-${maud}`, "entity", maud);
  await cover(`obs-${maud}-${o}`, "observation", o, WORKERS_EMBEDDING_MODEL, "covered");
  await cover(`journal-${j}`, "journal", j, WORKERS_EMBEDDING_MODEL, "covered");
  await cover(`img-${i}`, "image", i, WORKERS_EMBEDDING_MODEL, "covered");
  // Rows no step selects: images (kept, never embedded), a journal with no words.
  await addImage("pending", "never embedded");
  await addJournal("");
  const before = await t.db.query(`SELECT id, content, metadata::text AS m, embedding_model FROM embeddings ORDER BY id`);

  assert.deepEqual(await run(env), { embedded: 0, failed: 0 }, "the real embedder: it is never reached");
  assert.deepEqual(calls, []);
  assert.deepEqual((await t.db.query(`SELECT id, content, metadata::text AS m, embedding_model FROM embeddings ORDER BY id`)).rows, before.rows);
});

test("a stored image with no vector is never embedded and its bytes are never read; every vector is stamped with the provider's model", async () => {
  const asked: string[] = [];
  const workers: EmbeddingProvider = {
    model: WORKERS_EMBEDDING_MODEL,
    embed: async (_env, texts) => { asked.push(...texts); return texts.map(() => tagForTests(vec(), WORKERS_EMBEDDING_MODEL)); },
  };
  restoreProviders = setEmbeddingProvidersForTests({ workers });
  const readBytes: string[] = [];
  const spy = { ...t.env, IMAGES: { get: async (key: string) => { readBytes.push(key); return null; } } } as unknown as Env;

  const maud = await addEntity("Maud");
  const j = await addJournal("a journal");
  const i = await addImage("r2://mind-images/a.png", "a rowan", { entity: maud, emotion: "calm" });

  // The default embedder: the seam, which is Workers for this mind.
  assert.deepEqual(await run(spy), { embedded: 2, failed: 0 });
  assert.deepEqual(asked, ["a journal", "Maud is a person. Primary context: default"]);
  assert.deepEqual(readBytes, [], "no pixels are read");
  assert.deepEqual(calls, []);
  for (const r of await rows()) assert.equal(r.embedding_model, WORKERS_EMBEDDING_MODEL, r.id);
  assert.deepEqual(await ids(), [`entity-${maud}`, `journal-${j}`].sort(), `image ${i} is left as it is`);
});

// ---------------------------------------------------------------------------
// mind_health
// ---------------------------------------------------------------------------

test("mind_health says how many rows wait for a vector, by kind, in the subconscious lines", async () => {
  const maud = await addEntity("Maud");
  await addEntity("Linnet");
  await addObs(maud, "one", "2026-09-01T00:00:00Z");
  await addJournal("a");
  await addJournal("b");
  await addJournal("c");
  await addImage("pending", "waiting");
  await addImage("pending", "in the deep", { archived: true });
  await cover(`img-9999`, "image", 9999); // a vector for no row waits for nothing

  assert.deepEqual(await countWaitingVectors(env), { observations: 1, journals: 3, entities: 2 }, "stored images never wait");
  const line = "Not yet embedded: 1 observation, 3 journals, 2 entities (the daemon fills 20 a tick)";
  assert.equal(await notYetEmbeddedLine(env), line);
  assert.equal(NOT_YET_EMBEDDED({ observations: 1, journals: 3 }, 20), "Not yet embedded: 1 observation, 3 journals (the daemon fills 20 a tick)");
  assert.equal(NOT_YET_EMBEDDED({ journals: 1, entities: 2 }, 20), "Not yet embedded: 1 journal, 2 entities (the daemon fills 20 a tick)");

  const report = await handleMindHealth(env);
  assert.ok(report.includes(`\n  ${line}\n`), report);
  const subconscious = report.slice(report.indexOf("SUBCONSCIOUS"), report.indexOf("DATABASE"));
  assert.ok(subconscious.includes(line), "under the subconscious lines");

  // The backfill empties it, and the line goes with it.
  await run(env, { embed: fakeEmbed });
  assert.deepEqual(await countWaitingVectors(env), {});
  assert.equal(await notYetEmbeddedLine(env), null);
  assert.ok(!(await handleMindHealth(env)).includes("Not yet embedded"));
});

test("with external_embedding off the line says they wait, not that the daemon fills them", async () => {
  await addJournal("kept at home");
  await setting("external_embedding", "false");
  assert.equal(await notYetEmbeddedLine(env), "Not yet embedded: 1 journal (kept home: external_embedding is off for this mind, so they have no vector and are found by words only until it is turned on)");
  assert.ok((await handleMindHealth(env)).includes("(kept home: external_embedding is off for this mind, so they have no vector and are found by words only until it is turned on)"));
  await setting("external_embedding", "true");
  assert.equal(await notYetEmbeddedLine(env), "Not yet embedded: 1 journal (the daemon fills 20 a tick)");
});

test("a mind with nothing waiting has no such line, and a count that cannot be made never fails the report", async () => {
  assert.ok(!(await handleMindHealth(env)).includes("Not yet embedded"));

  const maud = await addEntity("Maud");
  const broken = failWhen(dbOf(t.env), /FROM embeddings em/, () => new Error("the count is down"));
  const flaky = { ...t.env, DB_OVERRIDE: broken } as unknown as Env;
  const err = console.error;
  console.error = () => {};
  try {
    assert.deepEqual(await countWaitingVectors(flaky), {});
    const report = await handleMindHealth(flaky);
    assert.ok(report.includes("MIND HEALTH"));
    assert.ok(!report.includes("Not yet embedded"));
  } finally {
    console.error = err;
  }
  assert.deepEqual(await countWaitingVectors(env), { entities: 1 }, `Maud #${maud} is waiting when it can be read`);
});
