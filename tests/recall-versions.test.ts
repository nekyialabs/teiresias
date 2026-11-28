/**
 * episode_recall {scope: 'observation'} (tools/episode/read.ts) reads one
 * memory by id with its edit history. It once selected previous_content,
 * previous_weight, previous_emotion and changed_at from observation_versions,
 * columns no migration makes (0001 makes id, observation_id, version_num,
 * content, weight, emotion, edited_at), so on every mind the read answered
 * an error. On a fully migrated database: a memory edited twice through
 * mind_edit is read with both earlier versions, newest edit first, under the
 * field names the reader has always given them.
 */

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { handleMindEdit } from "../src/tools/mind/edit";
import { handleMindRead } from "../src/tools/episode/read";
import { handleEpisodeRecall } from "../src/tools/episode/recall";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
let restoreEmbedder: () => void;

before(async () => {
  t = await startTestDb();
  restoreEmbedder = setEmbedderForTests(async () => Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));
});

after(async () => {
  restoreEmbedder();
  await t.stop();
});

beforeEach(async () => {
  await t.db.exec(`
    TRUNCATE observations, entities, observation_versions, embeddings RESTART IDENTITY CASCADE;
  `);
});

async function seed(): Promise<{ edited: number; plain: number }> {
  const e = (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Linnet', 'place') RETURNING id`)).rows[0].id;
  const add = async (content: string) => (await t.db.query<{ id: number }>(`
    INSERT INTO observations (entity_id, content, weight, known_as, written_by) VALUES ($1, $2, 'light', 'lived', 'self') RETURNING id`,
  [e, content])).rows[0].id;
  const edited = await add("the rowan will never fruit");
  const plain = await add("the rowan in snow");
  assert.match(await handleMindEdit(t.env, { observation_id: edited, new_content: "the rowan may fruit", new_weight: "medium", new_emotion: "unsure" }), /updated \(v2\)/);
  assert.match(await handleMindEdit(t.env, { observation_id: edited, new_content: "the rowan fruited after all", new_emotion: "glad" }), /updated \(v3\)/);
  return { edited, plain };
}

/** The versions as the database keeps them, newest edit first, under the names the reader gives them. */
async function kept(id: number): Promise<Array<Record<string, unknown>>> {
  return (await t.db.query<{ content: string; weight: string | null; emotion: string | null; edited_at: Date }>(
    `SELECT content, weight, emotion, edited_at FROM observation_versions WHERE observation_id = $1 ORDER BY version_num DESC`, [id]))
    .rows.map((r) => ({ previous_content: r.content, previous_weight: r.weight, previous_emotion: r.emotion, changed_at: r.edited_at.toISOString() }));
}

test("the migrated observation_versions has the columns 0001 makes, and none the reader once asked for", async () => {
  const cols = (await t.db.query<{ c: string }>(
    `SELECT column_name AS c FROM information_schema.columns WHERE table_name = 'observation_versions' ORDER BY ordinal_position`)).rows.map((r) => r.c);
  // The three after edited_at are 0012's (where a move took the observation from); a row an edit writes leaves them null.
  assert.deepEqual(cols, ["id", "observation_id", "version_num", "content", "weight", "emotion", "edited_at", "moved_from_entity_id", "moved_from_name", "moved_by"]);
});

test("recall by id of a memory edited twice answers it, with both earlier versions newest first; one never edited has no edit_history", async () => {
  const { edited, plain } = await seed();
  const history = await kept(edited);
  assert.deepEqual(history.map((v) => [v.previous_content, v.previous_weight, v.previous_emotion]), [
    ["the rowan may fruit", "medium", "unsure"],
    ["the rowan will never fruit", "light", null],
  ]);

  const read = JSON.parse(await handleMindRead(t.env, { scope: "observation", observation_id: edited }));
  assert.equal(read.error, undefined, read.error);
  assert.equal(read.id, edited);
  assert.equal(read.content, "the rowan fruited after all");
  assert.deepEqual(read.edit_history, history);

  const untouched = JSON.parse(await handleMindRead(t.env, { scope: "observation", observation_id: plain }));
  assert.equal(untouched.error, undefined, untouched.error);
  assert.equal(untouched.edit_history, undefined);

  // Through the tool, as the mind calls it: the same JSON, with how it is known.
  const via = JSON.parse(await handleEpisodeRecall(t.env, { scope: "observation", observation_id: edited }));
  assert.equal(via.error, undefined, via.error);
  assert.deepEqual(via.edit_history, history);
  assert.equal(via.provenance.how_known, "lived");
});
