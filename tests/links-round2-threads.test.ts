/**
 * Links round 2, item 7: a thread's entities are found by the name scanner for a mind with links and link_names on (every thing it
 * names, by alias too), and are exactly what they were for any other mind.
 */

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { populateThreadEntities } from "../src/shared/thread-entities";
import { resolveTool, resetToolSurfaceForTests } from "../src/mcp/surface";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import type { Env } from "../src/types";
import { startTestDb, type TestDb } from "./helpers/test-db";
import { seedNamesWorld } from "./helpers/names-world";

let t: TestDb;
let restoreEmbedder: () => void;
before(async () => {
  restoreEmbedder = setEmbedderForTests(async () => Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));
  t = await startTestDb();
});
after(async () => { restoreEmbedder(); resetToolSurfaceForTests(); await t.stop(); });

const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> => (await t.db.query<T>(sql, params)).rows;

async function setting(key: string, on: boolean | null): Promise<void> {
  if (on === null) await t.db.query(`DELETE FROM mind_settings WHERE key = $1`, [key]);
  else await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`, [key, JSON.stringify(on)]);
  resetToolSurfaceForTests();
}

beforeEach(async () => {
  console.log = () => {};
  await t.db.exec(`
    TRUNCATE memory_entities, name_pass_cursor, name_pass_run, observations, observation_versions, entities, entity_aliases, mind_self, journals, events,
             event_participants, lessons, predictions, inner_entries, threads, thread_entities, tensions, removals, night_log, embeddings
    RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key IN ('links', 'link_names');
  `);
});

/** A thread row, then the entities populateThreadEntities finds for it, as "Name (role)". */
async function threadOf(id: string, content: string, context: string | null = null): Promise<string[]> {
  await q(`INSERT INTO threads (id, thread_type, content, context) VALUES ($1, 'intention', $2, $3) ON CONFLICT (id) DO NOTHING`, [id, content, context]);
  await t.db.query(`DELETE FROM thread_entities WHERE thread_id = $1`, [id]);
  await populateThreadEntities(t.env, id, content, context);
  return (await q<{ name: string; role: string }>(`SELECT e.name, te.role FROM thread_entities te JOIN entities e ON e.id = te.entity_id WHERE te.thread_id = $1 ORDER BY e.name`, [id]))
    .map((r) => `${r.name} (${r.role})`);
}

const WORDS = "Maudland trip: ask Cazza about the Orchard, and Hope, and Al, and Fabula, and Pim Hale.";

test("for a mind with links off, or with link_names off, a thread finds what it always found: the people, by a name of 3 letters or more, anywhere in the words", async () => {
  await seedNamesWorld(t.db);
  // Today: the people of the `people` table (self, person, peer_ai), by substring. Maudland holds Maud; Al is too short; the rest by their own names.
  const old = ["Fabula (mentioned)", "Maud (mentioned)", "Pim Hale (mentioned)"];
  assert.deepEqual(await threadOf("a1", WORDS), old, "links off");
  await setting("links", true);
  assert.deepEqual(await threadOf("a2", WORDS), old, "links on, link_names off");
  await setting("links", false);
  await setting("link_names", true);
  assert.deepEqual(await threadOf("a3", WORDS), old, "link_names on without links");
  await setting("link_names", null);
  assert.deepEqual(await threadOf("a4", "Sorrel and Maud"), ["Maud (mentioned)", "Sorrel (mentioned)"]);
});

test("for a mind with links and link_names on, a thread gets every thing it names, by alias too, and not what a name is only part of", async () => {
  await seedNamesWorld(t.db);
  await setting("links", true);
  await setting("link_names", true);
  // Cazza is Sorrel's alias, Orchard is a place (not a person), Pim Hale is the longer of the two Pims; Maudland is not Maud; Hope is a
  // common word, Al is short, Fabula is the anchored self: skipped.
  assert.deepEqual(await threadOf("b1", WORDS), ["Orchard (mentioned)", "Pim Hale (mentioned)", "Sorrel (mentioned)"]);
  // The context is read too, as it always was.
  assert.deepEqual(await threadOf("b2", "Nothing named", "with Maud at the Orchard"), ["Maud (mentioned)", "Orchard (mentioned)"]);
  assert.deepEqual(await threadOf("b3", "   ", null), []);
});

test("a thing named on an active thread boosts night links, whatever kind of thing it is (pinned)", async () => {
  // A quiet object whose only observation went to the deep 60 days ago.
  const entity = Number((await q<{ id: number }>(
    `INSERT INTO entities (name, entity_type, created_at, updated_at) VALUES ('Lanternfield', 'object', NOW() - interval '120 days', NOW() - interval '120 days') RETURNING id`))[0].id);
  await q(`INSERT INTO observations (entity_id, content, added_at, archived_at) VALUES ($1, 'something once noticed', NOW() - interval '100 days', NOW() - interval '60 days')`, [entity]);
  const onActiveThread = async (): Promise<boolean> =>
    (await q(`SELECT 1 FROM thread_entities te JOIN threads t ON t.id = te.thread_id AND t.status = 'active' WHERE te.entity_id = $1`, [entity])).length === 1;
  // For a mind without link_names the thread finds only people, as before.
  await threadOf("h1", "Fix the Lanternfield before winter");
  assert.equal(await onActiveThread(), false, "link_names off: the thread names a thing that is not a person, and finds nothing");
  // With links and link_names on, the thread gets every thing it names, and lifts the weight of its observations in the night
  // links, as a person's always did (night-links.ts).
  await setting("links", true);
  await setting("link_names", true);
  assert.deepEqual(await threadOf("h1", "Fix the Lanternfield before winter"), ["Lanternfield (mentioned)"]);
  assert.equal(await onActiveThread(), true);
  // A thread that is done lifts nothing.
  await q(`UPDATE threads SET status = 'resolved' WHERE id = 'h1'`);
  assert.equal(await onActiveThread(), false);
});

test("the table, the role and the callers are the same: active_carry opens a thread and its entities are there, tags are not disturbed", async () => {
  await seedNamesWorld(t.db);
  await setting("links", true);
  await setting("link_names", true);
  const handler = await resolveTool(t.env, "active_carry");
  assert.ok(handler, "active_carry is a tool");
  const reply = await (handler as (env: Env, p: Record<string, unknown>) => Promise<string>)(t.env, { content: "Write to Cazza about the Orchard visit", thread_type: "intention" });
  assert.ok(reply.length > 0);
  const id = (await q<{ id: string }>(`SELECT id FROM threads WHERE content LIKE 'Write to Cazza%'`))[0].id;
  assert.deepEqual(
    (await q<{ name: string; role: string }>(`SELECT e.name, te.role FROM thread_entities te JOIN entities e ON e.id = te.entity_id WHERE te.thread_id = $1 ORDER BY e.name`, [id])).map((r) => `${r.name} (${r.role})`),
    ["Orchard (mentioned)", "Sorrel (mentioned)"]);
  // A tag the mind gave stays, and a second call does not duplicate a row.
  const maud = Number((await q<{ id: number }>(`SELECT id FROM entities WHERE name = 'Maud'`))[0].id);
  await q(`INSERT INTO thread_entities (thread_id, entity_id, role) VALUES ($1, $2, 'tagged')`, [id, maud]);
  await populateThreadEntities(t.env, id, "Write to Cazza about the Orchard visit", null);
  assert.equal((await q(`SELECT 1 FROM thread_entities WHERE thread_id = $1`, [id])).length, 3);
});
