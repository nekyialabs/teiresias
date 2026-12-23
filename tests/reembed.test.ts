import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { runEmbeddingBackfill } from "../src/daemon/embedding-backfill";
import { WORKERS_EMBEDDING_MODEL, vectorModel } from "../src/shared/embedding-models";
import { setEmbeddingProvidersForTests, type EmbeddingProvider } from "../src/shared/mind-helpers";
import { resetEmbeddingProviderCacheForTests } from "../src/shared/mind-settings";
import { countForeign, reembedRows } from "../src/daemon/reembed";
import { ReembedRefused, formatMindReembed, reembedMind } from "../scripts/maintenance/lib/reembed-mind";
import type { Db } from "../src/shared/rebuild-text";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { OTHER_EMBEDDING_MODEL, OTHER_EMBEDDING_PROVIDER } from "./helpers/tag";
import { dbOf } from "../src/db";
import { vectorRestamp } from "../src/vectors";

const unit = (axis: number): number[] => Array.from({ length: 768 }, (_, i) => (i === axis ? 1 : 0));
const lit = (v: number[]) => `[${v.join(",")}]`;

let t: TestDb;
let tova: number;
let imageId: number;
let restoreRegistry: () => void;
before(async () => {
  // The provider a mind is switched to; tests that look at what it was asked register their own.
  restoreRegistry = setEmbeddingProvidersForTests({ other: { model: OTHER_EMBEDDING_MODEL, embed: async () => { throw new Error("no embedder here"); } } });
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
  tova = (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person') RETURNING id`)).rows[0].id;
  imageId = (await t.db.query<{ id: number }>(
    `INSERT INTO images (path, description, context, entity_id) VALUES ('p.webp', 'the rowan in autumn', 'the garden', $1) RETURNING id`, [tova])).rows[0].id;
});
after(async () => { restoreRegistry(); await t.stop(); });

const setProvider = async (json: string | null) => {
  if (json === null) await t.db.query(`DELETE FROM mind_settings WHERE key = 'embedding_provider'`);
  else {
    await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('embedding_provider', $1::jsonb)
                      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`, [json]);
  }
  resetEmbeddingProviderCacheForTests();
};

/** Providers that answer the axis of what the text is about, and remember what they were asked. */
function providers() {
  const asked = { workers: [] as string[], other: [] as string[] };
  const axisOf = (text: string) => (/rowan/.test(text) ? 5 : /frost/.test(text) ? 6 : 7);
  const make = (name: "workers" | "other", model: string): EmbeddingProvider => ({
    model,
    embed: async (_env, texts) => { asked[name].push(...texts); return texts.map((x) => unit(axisOf(x))); },
  });
  return { asked, workers: make("workers", WORKERS_EMBEDDING_MODEL), other: make("other", OTHER_EMBEDDING_MODEL) };
}

let restore: () => void = () => {};
beforeEach(async () => { await t.db.exec(`DELETE FROM embeddings`); await setProvider('"workers"'); });
afterEach(() => restore());

async function seed() {
  const rows: Array<[string, string, number, string, object, string | null]> = [
    ["obs-1-1", "observation", 1, "likes the rowan", { entity: "Tova", content: "likes the rowan", weight: "heavy" }, null],
    ["obs-1-2", "observation", 2, "dislikes frost", { entity: "Tova", content: "dislikes frost" }, WORKERS_EMBEDDING_MODEL],
    ["journal-1", "journal", 1, "a rowan morning", { source: "journal" }, null],
    [`img-${imageId}`, "image", imageId, "", { description: "stale words", entity: "Tova" }, WORKERS_EMBEDDING_MODEL],
    ["journal-2", "journal", 2, "already in the other space, frost", {}, OTHER_EMBEDDING_MODEL],
    ["journal-3", "journal", 3, "", {}, null],
    // Tova's own vector, already in the other space: the backfill's last steps (journals, entities, images with none) find nothing to do.
    [`entity-${tova}`, "entity", tova, "", { source: "entity", name: "Tova" }, OTHER_EMBEDDING_MODEL],
  ];
  for (const [id, type, sid, content, metadata, model] of rows) {
    await t.db.query(
      `INSERT INTO embeddings (id, source_type, source_id, embedding, content, metadata, embedding_model) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [id, type, sid, lit(unit(0)), content, JSON.stringify(metadata), model]);
  }
}
const stamps = async () => Object.fromEntries((await t.db.query<{ id: string; embedding_model: string | null }>(`SELECT id, embedding_model FROM embeddings ORDER BY id`)).rows.map((r) => [r.id, r.embedding_model]));
const axisOfRow = async (id: string) => {
  const v = (await t.db.query<{ v: string }>(`SELECT embedding::text AS v FROM embeddings WHERE id = $1`, [id])).rows[0].v;
  return (JSON.parse(v) as number[]).indexOf(1);
};
const frozen = async () => (await t.db.query(`SELECT id, content, metadata::text AS m FROM embeddings ORDER BY id`)).rows;

// --- the daemon's backfill ---

test("a mind with NO stored provider is on Workers, and its backfill moves vectors of other models (and unstamped ones) into that space, as a stored \"workers\" does", async () => {
  await seed();
  const p = providers();
  restore = setEmbeddingProvidersForTests({ other: p.other, workers: p.workers });
  await setProvider(null);
  const before = await frozen();
  const out = await runEmbeddingBackfill(t.env, { cap: 20 });
  assert.deepEqual(out, { embedded: 4, failed: 0 }, "all but journal-3, which has no text");
  assert.deepEqual(p.asked.other, [], "nothing is asked of a provider the mind is not on");
  const after = await stamps();
  assert.equal(after["obs-1-1"], WORKERS_EMBEDDING_MODEL, "an unstamped row now belongs to Workers' space");
  assert.equal(after["journal-2"], WORKERS_EMBEDDING_MODEL, "so does one of the other model");
  assert.deepEqual(await frozen(), before, "content and metadata are as they were");
  assert.deepEqual(await runEmbeddingBackfill(t.env, { cap: 20 }), { embedded: 0, failed: 0 }, "and settled");
});


test("a mind with a stored provider: its backfill re-embeds vectors of another model in its own space, from the text their writers embedded, under its cap", async () => {
  await seed();
  const p = providers();
  restore = setEmbeddingProvidersForTests({ workers: p.workers, other: p.other });
  await setProvider('"other"');
  const rows = await frozen();

  // The cap is shared with the rest of the pass: 2 this tick.
  assert.deepEqual(await runEmbeddingBackfill(t.env, { cap: 2 }), { embedded: 2, failed: 0 });
  const afterOne = await stamps();
  assert.equal(Object.values(afterOne).filter((m) => m === OTHER_EMBEDDING_MODEL).length, 4, "journal-2 and Tova's entity were already in the space, plus the two");
  assert.deepEqual(p.asked.workers, [], "the other provider is never asked");

  assert.deepEqual(await runEmbeddingBackfill(t.env, { cap: 20 }), { embedded: 2, failed: 0 });
  const done = await stamps();
  // journal-3 has no text to embed: left as it is, never blocking the others.
  assert.deepEqual(done, {
    "obs-1-1": OTHER_EMBEDDING_MODEL, "obs-1-2": OTHER_EMBEDDING_MODEL, "journal-1": OTHER_EMBEDDING_MODEL,
    [`img-${imageId}`]: OTHER_EMBEDDING_MODEL, "journal-2": OTHER_EMBEDDING_MODEL, "journal-3": null,
    [`entity-${tova}`]: OTHER_EMBEDDING_MODEL,
  });
  assert.deepEqual(p.asked.other.sort(), [
    "Tova: dislikes frost", "Tova: likes the rowan", "Tova: the rowan in autumn (the garden)", "a rowan morning",
  ].sort(), "an observation's entity leads, and the image from its table");
  assert.equal(await axisOfRow("obs-1-1"), 5);
  assert.equal(await axisOfRow("obs-1-2"), 6);
  assert.equal(await axisOfRow("journal-2"), 0, "a vector already in the space is not touched");
  assert.deepEqual(await frozen(), rows, "content and metadata are as they were");

  // And now there is nothing left: no embeds.
  const asked = p.asked.other.length;
  assert.deepEqual(await runEmbeddingBackfill(t.env, { cap: 20 }), { embedded: 0, failed: 0 });
  assert.equal(p.asked.other.length, asked);
});

test("the vectors the backfill writes carry the provider's model, and a failing embedder counts as failed and writes nothing", async () => {
  await seed();
  const failing: EmbeddingProvider = { model: OTHER_EMBEDDING_MODEL, embed: async () => { throw new Error("embedder down"); } };
  restore = setEmbeddingProvidersForTests({ other: failing });
  await setProvider('"other"');
  const log = console.log;
  console.log = () => {};
  try {
    const out = await runEmbeddingBackfill(t.env, { cap: 20 });
    assert.equal(out.embedded, 0);
    // The batch is refused, each text is tried on its own, and each that still fails is its own row's failure.
    assert.equal(out.failed, 4);
  } finally {
    console.log = log;
  }
  assert.equal((await stamps())["obs-1-1"], null);
});

test("restamp writes a row only if it is still as it was read", async () => {
  await seed();
  const item = (content: string | null, model: string | null) => ({ id: "obs-1-1", values: unit(9), model: OTHER_EMBEDDING_MODEL, was: { content, model } });
  assert.equal(await vectorRestamp(dbOf(t.env), [item("likes the rowan", WORKERS_EMBEDDING_MODEL)]), 0, "another model");
  assert.equal(await vectorRestamp(dbOf(t.env), [item("edited meanwhile", null)]), 0, "another content");
  assert.equal((await stamps())["obs-1-1"], null);
  assert.equal(await vectorRestamp(dbOf(t.env), [item("likes the rowan", null)]), 1);
  assert.equal((await stamps())["obs-1-1"], OTHER_EMBEDDING_MODEL);
  assert.equal(await axisOfRow("obs-1-1"), 9);
});

// --- the script's library ---

const db = () => t.db as unknown as Db;
const embedOther = (asked: string[]) => async (texts: string[]) => { asked.push(...texts); return texts.map((x) => unit(/rowan/.test(x) ? 5 : 6)); };

test("reembed-mind refuses unless the mind's setting is already the provider (there is no way round it), and a dry run counts per source type and writes nothing", async () => {
  await seed();
  const asked: string[] = [];
  // No row (the Workers default), Workers stored, or an unreadable value: refused for the other provider, with the order of a switch.
  for (const stored of [null, '"workers"', "true"]) {
    await setProvider(stored);
    await assert.rejects(reembedMind(t.env, db(), embedOther(asked), { apply: true, provider: OTHER_EMBEDDING_PROVIDER }),
      (e: unknown) => e instanceof ReembedRefused && /not other.*the setting flipped to "other", then this script/.test(String(e)));
  }
  // An absent setting is the default, EmbeddingGemma 2: a run that moves a mind into it is not refused for it, and one into the 300m model is.
  await setProvider(null);
  assert.equal((await reembedMind(t.env, db(), embedOther(asked), { provider: "workers-gemma-2" })).dryRun, true);
  await assert.rejects(reembedMind(t.env, db(), embedOther(asked), { apply: true, provider: "workers" }), (e: unknown) => e instanceof ReembedRefused);
  await setProvider("true");
  await assert.rejects(reembedMind(t.env, db(), embedOther(asked), { apply: true, provider: "workers" }),
    (e: unknown) => e instanceof ReembedRefused && /not workers.*Invalid embedding_provider/.test(String(e)));
  assert.deepEqual(asked, []);

  await setProvider('"other"');
  const before = { stamps: await stamps(), rows: await frozen() };
  const dry = await reembedMind(t.env, db(), embedOther(asked), { provider: OTHER_EMBEDDING_PROVIDER });
  assert.equal(dry.dryRun, true);
  assert.deepEqual(dry.before, { bySource: { image: 1, journal: 2, observation: 2 }, total: 5 });
  assert.deepEqual(await countForeign(db(), OTHER_EMBEDDING_MODEL), dry.before);
  assert.deepEqual(asked, []);
  assert.deepEqual(await stamps(), before.stamps);
  assert.deepEqual(await frozen(), before.rows);
  assert.match(formatMindReembed(dry), /DRY RUN: vectors not of test-other-embedder: 5\n  image\s+1\n  journal\s+2\n  observation\s+2\nnothing was embedded or written\. Add --apply/);
});

test("reembed-mind --apply re-embeds in batches, resumable by --limit, and reports per source type", async () => {
  await seed();
  await setProvider('"other"');
  const asked: string[] = [];
  const first = await reembedMind(t.env, db(), embedOther(asked), { apply: true, limit: 2, provider: OTHER_EMBEDDING_PROVIDER });
  assert.equal(first.dryRun, false);
  assert.equal(Object.values(first.result!.written).reduce((n, x) => n + x, 0), 2);
  assert.equal(asked.length, 2);
  assert.equal((await countForeign(db(), OTHER_EMBEDDING_MODEL)).total, 3, "five were not in the space; two moved");

  // Resumed: the rest, with no text counted and not retried within the run.
  const rest = await reembedMind(t.env, db(), embedOther(asked), { apply: true, provider: OTHER_EMBEDDING_PROVIDER });
  assert.equal(rest.result!.noText, 1, "journal-3");
  assert.deepEqual(await stamps(), {
    "obs-1-1": OTHER_EMBEDDING_MODEL, "obs-1-2": OTHER_EMBEDDING_MODEL, "journal-1": OTHER_EMBEDDING_MODEL,
    [`img-${imageId}`]: OTHER_EMBEDDING_MODEL, "journal-2": OTHER_EMBEDDING_MODEL, "journal-3": null,
    [`entity-${tova}`]: OTHER_EMBEDDING_MODEL,
  });
  const text = formatMindReembed(rest);
  assert.match(text, /APPLIED: vectors not of test-other-embedder: 3/);
  assert.match(text, /no text to embed 1; changed meanwhile 0/);
  // A third run finds only the row with no text.
  const again = await reembedMind(t.env, db(), embedOther(asked), { apply: true, provider: OTHER_EMBEDDING_PROVIDER });
  assert.deepEqual(again.before.total, 1);
  assert.equal(asked.length, 4, "four texts in all, the empty one never");
});

test("a row edited during the embed is left for next time, not overwritten with the old text's vector", async () => {
  await seed();
  const result = await reembedRows(db(), {
    targetModel: OTHER_EMBEDDING_MODEL,
    embed: async (texts) => {
      await t.db.query(`UPDATE embeddings SET content = 'journal, edited' WHERE id = 'journal-1'`);
      return texts.map(() => unit(5));
    },
    restamp: (items) => vectorRestamp(dbOf(t.env), items),
  });
  assert.equal(result.changed, 1);
  assert.equal((await stamps())["journal-1"], null);
  assert.equal(result.written.journal, undefined);
  assert.equal(vectorModel(unit(0)), undefined);
});
