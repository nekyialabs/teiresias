/**
 * Review item #5 (29 Sep): when the query cannot be embedded (Gemini down),
 * search runs its lexical half alone and says so in one line, instead of
 * failing. With the embedder up, nothing changes and no line is shown.
 */

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { handleMindSearch } from "../src/tools/mind/search";
import { handleEpisodeRecall } from "../src/tools/episode/recall";
import { isEmbedFailure, searchHybrid, setEmbedderForTests } from "../src/shared/mind-helpers";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { MEANING_SEARCH_DOWN } from "../src/voice/common";
import { WORD_MATCH_LABEL } from "../src/voice/memory";
import { dbOf } from "../src/db";
import type { Env } from "../src/types";

const axis0 = () => Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0));
const sql = (v: number[]) => `[${v.join(",")}]`;

let t: TestDb;
let restore: (() => void) | undefined;

const embedderDown = () =>
  setEmbedderForTests(async () => {
    throw new Error("503 UNAVAILABLE: the model is overloaded");
  });

before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
});
after(async () => {
  await t.stop();
});
beforeEach(async () => {
  await t.db.exec(
    `DELETE FROM embeddings; DELETE FROM observations; DELETE FROM entities; DELETE FROM journals; DELETE FROM subconscious;`,
  );
});
afterEach(() => {
  restore?.();
  restore = undefined;
});

/** An observation with its vector, the content also in embeddings.content (the lexical half reads it). */
async function addObservation(content: string, withVector = true): Promise<number> {
  let entity = (await t.db.query<{ id: number }>(`SELECT id FROM entities WHERE name = 'Maud'`)).rows[0];
  if (!entity) {
    entity = (
      await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Maud', 'person') RETURNING id`)
    ).rows[0];
  }
  const { rows } = await t.db.query<{ id: number }>(
    `INSERT INTO observations (entity_id, content) VALUES ($1, $2) RETURNING id`,
    [entity.id, content],
  );
  if (withVector) {
    await t.db.query(
      `INSERT INTO embeddings (id, source_type, source_id, embedding, content, metadata, embedding_model) VALUES ($1, 'observation', $2, $3, $4, $5, '@cf/google/embeddinggemma-300m')`,
      [
        `obs-${entity.id}-${rows[0].id}`,
        rows[0].id,
        sql(axis0()),
        content,
        JSON.stringify({ source: "observation", entity: "Maud", content, added_at: "2026-09-20T10:00:00Z" }),
      ],
    );
  }
  return rows[0].id;
}

test("mind_search with the embedder down: word matches come back, under the honest line", async () => {
  await addObservation("the hallway light flickers again");
  await addObservation("orange hedge-apple on the step");
  restore = embedderDown();

  const out = await handleMindSearch(t.env, { query: "hallway" });
  assert.ok(out.startsWith(`${MEANING_SEARCH_DOWN}\n\n## Search Results`), out);
  assert.match(out, /the hallway light flickers again/);
  assert.doesNotMatch(out, /hedge-apple/);
});

test("searchHybrid marks a words-only result; with the embedder up there is no mark", async () => {
  await addObservation("the hallway light flickers again");
  restore = embedderDown();
  const down = await searchHybrid(t.env, "hallway", 5);
  assert.equal(down.wordsOnly, true);
  assert.equal(down.matches.length, 1);
  restore();

  restore = setEmbedderForTests(async () => axis0());
  const up = await searchHybrid(t.env, "hallway", 5);
  assert.equal("wordsOnly" in up, false);
  const out = await handleMindSearch(t.env, { query: "hallway" });
  assert.ok(!out.includes(MEANING_SEARCH_DOWN), out);
});

test("with the embedder down a word match shows as one, not as a percentage it does not have", async () => {
  await addObservation("the hallway light flickers again");
  restore = embedderDown();
  const out = await handleMindSearch(t.env, { query: "hallway" });
  assert.ok(out.includes(`(${WORD_MATCH_LABEL})\nthe hallway light flickers again`), out);
  assert.doesNotMatch(out, /\d%\)/);
});

test("with the embedder down a type-filtered thread or spine hit shows 'word match' too, never a made-up percentage", async () => {
  for (const [id, source, extra] of [
    ["thread-thread-x", "thread", { thread_id: "thread-x", thread_type: "intention" }],
    ["identity-7", "identity", { section: "texture.hall" }],
  ] as const) {
    await t.db.query(
      `INSERT INTO embeddings (id, source_type, source_id, embedding, content, metadata, embedding_model) VALUES ($1, $2, $3, $4, $5, $6, '@cf/google/embeddinggemma-300m')`,
      [id, source, source === "thread" ? 0 : 7, sql(axis0()), "the hallway lamp", JSON.stringify({ source, content: "the hallway lamp", ...extra })],
    );
  }
  restore = embedderDown();
  for (const type of ["thread", "identity"]) {
    const out = await handleMindSearch(t.env, { query: "hallway", type });
    assert.ok(out.includes(`(${WORD_MATCH_LABEL})\nthe hallway lamp`), out);
    assert.doesNotMatch(out, /\d%\)/);
  }
});

test("the text fallback is case-blind (ILIKE), and still says meaning-search is down", async () => {
  // No vector, and a tenant whose full-text search is unavailable:
  // exercise the legacy substring fallback rather than the new raw-row FTS.
  await addObservation("The Hallway light flickers again", false);
  restore = embedderDown();
  const env = { ...t.env, DB_OVERRIDE: { ...dbOf(t.env), many: async (sql: string, params?: readonly unknown[]) => (/websearch_to_tsquery/.test(sql) ? [] : dbOf(t.env).many(sql, params)) } } as unknown as Env;
  const out = await handleMindSearch(env, { query: "hallway" });
  assert.ok(out.startsWith(`${MEANING_SEARCH_DOWN}\n\n## Search Results (text match)`), out);
  assert.match(out, /The Hallway light flickers again/);
});

test("episode_recall {query} with the embedder down: the thread by its words, under the line", async () => {
  await addObservation("the hallway light flickers again");
  restore = embedderDown();
  const out = await handleEpisodeRecall(t.env, { query: "hallway" });
  assert.ok(out.startsWith(`${MEANING_SEARCH_DOWN}\n\n=== THREAD BACK:`), out);
  assert.match(out, /the hallway light flickers again/);
});

test("an embedder failure is marked, so the house can tell it from a database error", async () => {
  restore = embedderDown();
  const { getQueryEmbedding } = await import("../src/shared/mind-helpers");
  const e = await getQueryEmbedding(t.env, "anything").catch((err) => err);
  assert.equal(isEmbedFailure(e), true);
  assert.match(String(e), /UNAVAILABLE/);
  assert.equal(isEmbedFailure(new Error("relation does not exist")), false);
});
