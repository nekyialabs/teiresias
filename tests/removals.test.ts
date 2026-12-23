/**
 * Review item 14 (29 Sep; Tova approved 2 Oct): delete stays hard, and is
 * recorded and tight.
 *
 *   - removals (0038): one content-free row per delete, in the same
 *     transaction or statement as the delete, for mind_delete, weather_log
 *     clear, deleteEntity/mergeEntities, retention and the HTTP routes.
 *   - text_match deletes only on exactly one literal match; otherwise the
 *     candidates, and nothing deleted.
 *   - entity_name above 5 observations previews unless confirm: true.
 *   - A deleted observation takes its vectors by source_id, and its words
 *     leave dreams.fragments ('[removed]').
 *   - orient v2's delta says how many went, and who removed them.
 */

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { runRetention } from "../src/daemon/retention";
import { handleApiObservations } from "../src/http/handlers/observations";
import { handleApiEntities } from "../src/http/handlers/entities";
import { handleMindDelete, likeLiteral } from "../src/tools/mind/delete";
import { readSinceLanding, renderSinceLanding } from "../src/tools/ritual/orient-reads";
import { isRefusal } from "../src/mcp/protocol";
import { deleteRecorded, readRemovedSince } from "../src/memory/removals";
import { handleWeatherLog } from "../src/tools/weather/log";
import { mergeEntities } from "../src/shared/surgery";
import { startTestDb, type TestDb } from "./helpers/test-db";
import { FRAGMENT_REMOVED } from "../src/voice/dreams";
import { DELETE_OBS_DONE, DELETE_OBS_DONE_TEXT, DELETE_OBS_LEFT_RETIRED } from "../src/voice/memory";
import { CONTEXT_CLEAR_NEEDS, CONTEXT_DELETED, CONTEXT_NO_SUCH, CONTEXT_NO_SUCH_SCOPE, CONTEXT_ROW, CONTEXT_UPDATED, CONTEXT_UPDATE_NEEDS } from "../src/voice/threads";
import { handleActiveContext } from "../src/tools/active/context";
import { supersede } from "../src/memory/supersede";
import { withTx } from "../src/memory/tx";
import { dbOf } from "../src/db";

let t: TestDb;

before(async () => {
  t = await startTestDb();
});

after(async () => {
  await t.stop();
});

beforeEach(async () => {
  await t.db.exec(`
    TRUNCATE removals, observations, entities, relations, journals, dreams, embeddings, relational_state,
             drive_events, mind_self, landings, citations, affect
    RESTART IDENTITY CASCADE;
  `);
});

const real = { log: console.log, error: console.error };
beforeEach(() => {
  console.log = () => {};
});
afterEach(() => {
  console.log = real.log;
  console.error = real.error;
});

async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await t.db.query<T>(sql, params)).rows;
}

async function entity(name: string): Promise<number> {
  return (await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, 'person') RETURNING id`, [name]))[0].id;
}

async function observation(entityId: number, content: string): Promise<number> {
  return (await rows<{ id: number }>(
    `INSERT INTO observations (entity_id, content) VALUES ($1, $2) RETURNING id`, [entityId, content]))[0].id;
}

const VECTOR = `[${Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)).join(",")}]`;

async function vector(id: string, sourceType: string, sourceId: number): Promise<void> {
  await t.db.query(`INSERT INTO embeddings (id, source_type, source_id, embedding, content, embedding_model) VALUES ($1, $2, $3, $4, 'x', '@cf/google/embeddinggemma-300m')`,
    [id, sourceType, sourceId, VECTOR]);
}

async function removals(): Promise<Array<{ table_name: string; row_id: string | null; actor: string; n_rows: number }>> {
  return rows(`SELECT table_name, row_id, actor, n_rows FROM removals ORDER BY id`);
}

const count = async (table: string) => Number((await rows<{ n: string }>(`SELECT COUNT(*) AS n FROM ${table}`))[0].n);

function req(method: string, path: string, headers: Record<string, string> = {}): Request {
  return new Request(`https://mind.test${path}`, { method, headers: { "Content-Type": "application/json", ...headers } });
}
const parts = (path: string) => path.split("/").filter(Boolean);

// ---------------------------------------------------------------------------
// The ledger
// ---------------------------------------------------------------------------

test("mind_delete by id records the removal, takes every vector by source_id, and leaves the dreams' fragments '[removed]'", async () => {
  const tova = await entity("Tova");
  const gone = await observation(tova, "the secret I said aloud");
  const kept = await observation(tova, "the lamp kept on");
  await vector(`obs-${tova}-${gone}`, "observation", gone);
  // A vector under an old entity id (left by a merge until the backfill re-embeds it).
  await vector(`obs-999-${gone}`, "observation", gone);
  await vector(`obs-${tova}-${kept}`, "observation", kept);
  const fragments = [
    { type: "observation", id: `obs-999-${gone}`, score: 0.7, content: "the secret I said aloud", entity: "Tova", known_as: "unknown" },
    { type: "observation", id: `obs-${tova}-${kept}`, score: 0.6, content: "the lamp kept on", entity: "Tova", known_as: "unknown" },
    // An id that only looks close: ends in the deleted id's digits.
    { type: "observation", id: `obs-${tova}-1${gone}`, score: 0.5, content: "another", entity: "Tova" },
  ];
  const [{ id: dream }] = await rows<{ id: number }>(
    `INSERT INTO dreams (dream_date, content, fragments) VALUES ('2026-10-01', 'a dream', $1) RETURNING id`, [JSON.stringify(fragments)]);

  const out = await handleMindDelete(t.env, { observation_id: gone });
  assert.match(out, new RegExp(`^Deleted observation #${gone}:`));

  assert.deepEqual(await removals(), [{ table_name: "observations", row_id: String(gone), actor: "self", n_rows: 1 }]);
  assert.deepEqual((await rows<{ id: string }>(`SELECT id FROM embeddings ORDER BY id`)).map((r) => r.id), [`obs-${tova}-${kept}`]);
  const [{ fragments: after }] = await rows<{ fragments: string }>(`SELECT fragments FROM dreams WHERE id = $1`, [dream]);
  const parsed = JSON.parse(after);
  assert.deepEqual(parsed[0], { ...fragments[0], content: FRAGMENT_REMOVED });
  assert.deepEqual(parsed[1], fragments[1]);
  assert.deepEqual(parsed[2], fragments[2]);
  assert.ok(!after.includes("secret"));
});

test("a memory in a chain of replaced ones deletes from any place in it: the rest keeps its order, and nothing older comes back", async () => {
  const rusty = await entity("Rusty");
  const chain = async () => {
    await t.db.exec(`TRUNCATE observations RESTART IDENTITY CASCADE`);
    const ids = [await observation(rusty, "sleeps on the stairs"), await observation(rusty, "sleeps on the mat"), await observation(rusty, "sleeps on the chair")];
    for (const [older, newer] of [[ids[0], ids[1]], [ids[1], ids[2]]]) assert.equal(await withTx(t.env, (tx) => supersede(tx, older, newer)), true);
    return ids;
  };
  const state = () => rows(`SELECT id, supersedes, superseded_by, valid_until IS NOT NULL AS retired FROM observations ORDER BY id`);

  // The middle one, by its words: the newest stands over the oldest.
  let [a, b, c] = await chain();
  assert.equal(await handleMindDelete(t.env, { text_match: "the mat" }), DELETE_OBS_DONE_TEXT(b, "sleeps on the mat"));
  assert.deepEqual(await state(), [
    { id: a, supersedes: null, superseded_by: c, retired: true }, { id: c, supersedes: a, superseded_by: null, retired: false },
  ]);

  // The oldest: the one that replaced it stops naming it.
  [a, b, c] = await chain();
  assert.equal(await handleMindDelete(t.env, { observation_id: a }), DELETE_OBS_DONE(a, "sleeps on the stairs"));
  assert.deepEqual(await state(), [
    { id: b, supersedes: null, superseded_by: c, retired: true }, { id: c, supersedes: b, superseded_by: null, retired: false },
  ]);

  // The newest: what it had replaced stays retired, and the reply says so.
  [a, b, c] = await chain();
  assert.equal(await handleMindDelete(t.env, { observation_id: c }), DELETE_OBS_DONE(c, "sleeps on the chair") + DELETE_OBS_LEFT_RETIRED([b]));
  assert.deepEqual(await state(), [
    { id: a, supersedes: null, superseded_by: b, retired: true }, { id: b, supersedes: a, superseded_by: null, retired: true },
  ]);
});

test("a thing deletes although a memory moved off it still names one of its own, and a memory resolved by a deleted one keeps its resolution", async () => {
  const [rusty, wren] = [await entity("Rusty"), await entity("Wren")];
  const [older, newer] = [await observation(rusty, "is afraid of the van"), await observation(rusty, "likes the van now")];
  assert.equal(await withTx(t.env, (tx) => supersede(tx, older, newer)), true);
  await t.db.query(`UPDATE observations SET entity_id = $1 WHERE id = $2`, [wren, older]);
  await handleMindDelete(t.env, { entity_name: "Rusty" });
  assert.deepEqual(await rows(`SELECT id, superseded_by, valid_until IS NOT NULL AS retired FROM observations`), [{ id: older, superseded_by: null, retired: true }]);

  const answer = await observation(wren, "the van was sold");
  await t.db.query(`UPDATE observations SET charge = 'metabolized', resolution_note = 'it is over', linked_observation_id = $1 WHERE id = $2`, [answer, older]);
  await handleMindDelete(t.env, { observation_id: answer });
  assert.deepEqual(await rows(`SELECT id, resolution_note, linked_observation_id FROM observations`), [{ id: older, resolution_note: "it is over", linked_observation_id: null }]);
});

test("a session note that is not there is said, not reported changed or deleted", async () => {
  await t.db.exec(`TRUNCATE context_entries CASCADE`);
  assert.equal(await handleActiveContext(t.env, { action: "update", id: "ctx-none", content: "x" }), CONTEXT_NO_SUCH("ctx-none"));
  assert.equal(await handleActiveContext(t.env, { action: "clear", id: "ctx-none" }), CONTEXT_NO_SUCH("ctx-none"));
  assert.equal(await handleActiveContext(t.env, { action: "clear", scope: "work" }), CONTEXT_NO_SUCH_SCOPE("work"));
  assert.equal(await handleActiveContext(t.env, { action: "update", id: "ctx-none" }), CONTEXT_UPDATE_NEEDS);
  for (const said of [CONTEXT_NO_SUCH("a"), CONTEXT_NO_SUCH_SCOPE("a"), CONTEXT_UPDATE_NEEDS]) assert.ok(isRefusal(said));

  const id = /ctx-\S+/.exec(await handleActiveContext(t.env, { action: "set", scope: "work", content: "the kettle" }))![0];
  assert.equal(await handleActiveContext(t.env, { action: "update", id, content: "the kettle is fixed" }), CONTEXT_UPDATED(id));
  // Read back with its id; a clear that does not say which clears nothing.
  assert.ok((await handleActiveContext(t.env, { action: "read" })).includes(CONTEXT_ROW("work", "the kettle is fixed", id)));
  assert.equal(await handleActiveContext(t.env, { action: "clear" }), CONTEXT_CLEAR_NEEDS);
  assert.ok(isRefusal(CONTEXT_CLEAR_NEEDS));
  assert.equal(await count("context_entries"), 1);
  assert.equal(await handleActiveContext(t.env, { action: "clear", id }), CONTEXT_DELETED(id));
  assert.equal(await count("context_entries"), 0);
});

test("text_match is literal and deletes only on exactly one match; several list the candidates and delete nothing", async () => {
  const tova = await entity("Tova");
  const a = await observation(tova, "she said 500 times");
  const b = await observation(tova, "the tea was cold, the tea was dark, the tea was a long sentence that runs on past sixty characters");
  const c = await observation(tova, "more tea");

  // % is not a wildcard: '50%' matches nothing, where it once matched '500'.
  assert.equal(likeLiteral("50%_\\"), "50\\%\\_\\\\");
  assert.equal(await handleMindDelete(t.env, { text_match: "50%" }), `No observation matches "50%". Nothing was deleted.`);

  const many = await handleMindDelete(t.env, { text_match: "tea" });
  assert.ok(isRefusal(many), many);
  assert.match(many, /^delete: text_match "tea" is part of 2 observations/);
  assert.ok(many.includes(`- #${c}: "more tea"`));
  assert.ok(many.includes(`- #${b}: "${"the tea was cold, the tea was dark, the tea was a long sentence that runs on past sixty characters".slice(0, 60)}"`));
  assert.ok(many.endsWith("Nothing was written."));
  assert.equal(await count("observations"), 3);
  assert.deepEqual(await removals(), []);

  const one = await handleMindDelete(t.env, { text_match: "500" });
  assert.match(one, new RegExp(`^Deleted observation #${a}:`));
  assert.deepEqual(await removals(), [{ table_name: "observations", row_id: String(a), actor: "self", n_rows: 1 }]);

  // Part of two, the whole of one: that one goes, the longer stays.
  const short = await observation(tova, "I love tea");
  const long = await observation(tova, "I love tea and cake");
  assert.match(await handleMindDelete(t.env, { text_match: "I love tea" }), new RegExp(`^Deleted observation #${short}:`));
  assert.ok((await t.db.query(`SELECT 1 FROM observations WHERE id = $1`, [long])).rows.length);
  // The whole of two (the same words twice): still a list, nothing deleted.
  await observation(tova, "I love tea and cake");
  assert.ok(isRefusal(await handleMindDelete(t.env, { text_match: "I love tea and cake" })));
  assert.ok((await t.db.query(`SELECT 1 FROM observations WHERE id = $1`, [long])).rows.length);
});

test("entity_name above 5 observations previews and deletes nothing, unless confirm: true; at 5 it deletes as before", async () => {
  const big = await entity("Garden");
  const small = await entity("Shed");
  await entity("Tova");
  for (let i = 1; i <= 6; i++) await observation(big, `planted row ${i}`);
  for (let i = 1; i <= 5; i++) await observation(small, `shelf ${i}`);
  await t.db.query(`INSERT INTO relations (from_entity, to_entity, relation_type) VALUES ('Tova', 'Garden', 'tends')`);

  const preview = await handleMindDelete(t.env, { entity_name: "Garden" });
  assert.ok(isRefusal(preview), preview);
  assert.match(preview, /^delete: 'Garden' holds 6 observations and 1 relation, and deleting it deletes all of them\. The newest:\n- #6: "planted row 6"\n/);
  assert.ok(preview.includes("(and 1 more)\nTo delete them all, call again with confirm: true. Nothing was written."));
  assert.equal(await count("observations"), 11);
  assert.deepEqual(await removals(), []);

  // Only true confirms (the string "true" too, from a client that sends strings).
  assert.ok(isRefusal(await handleMindDelete(t.env, { entity_name: "Garden", confirm: "yes" })));

  const done = await handleMindDelete(t.env, { entity_name: "Garden", confirm: "true" });
  assert.equal(done, "Deleted the thing 'Garden' with its 6 observations. Their vectors went with them.");
  assert.deepEqual(await removals(), [
    { table_name: "observations", row_id: null, actor: "self", n_rows: 6 },
    { table_name: "relations", row_id: null, actor: "self", n_rows: 1 },
    { table_name: "entities", row_id: String(big), actor: "self", n_rows: 1 },
  ]);

  assert.equal(await handleMindDelete(t.env, { entity_name: "Shed" }), "Deleted the thing 'Shed' with its 5 observations. Their vectors went with them.");
});

test("weather_log clear, a merge and the HTTP routes record who removed; the delta counts all but retention and the merge", async () => {
  const [{ id: landing }] = await rows<{ id: number }>(`INSERT INTO landings (model, landed_at) VALUES ('Opus 5.5', NOW() - interval '1 hour') RETURNING id`);
  assert.ok(landing);
  await t.db.query(`INSERT INTO relational_state (person, feeling, intensity) VALUES ('Tova', 'warm', 'strong'), ('Tova', 'wary', 'whisper')`);
  assert.match(await handleWeatherLog(t.env, { person: "Tova", clear: true }), /^Cleared 2 feelings toward Tova$/);

  const from = await entity("tova");
  const into = await entity("Tova Lusk");
  assert.equal((await mergeEntities(t.env, from, into, "self")).status, "merged");

  const lamp = await observation(into, "the lamp");
  const res = await handleApiObservations(req("DELETE", `/api/observations/${lamp}`, { "X-Mind-Actor": "dashboard" }), t.env, parts(`/api/observations/${lamp}`));
  assert.equal(res.status, 200);
  const other = await entity("Shed");
  await handleApiEntities(req("DELETE", `/api/entities/${other}`), t.env, parts(`/api/entities/${other}`));

  // Retention: a batch the ledger keeps and the delta leaves out.
  await t.db.query(`INSERT INTO drive_events (perception, created_at) VALUES ('touch: hug', NOW() - interval '100 days')`);
  await runRetention(t.env);

  assert.deepEqual(await removals(), [
    { table_name: "relational_state", row_id: null, actor: "self", n_rows: 2 },
    { table_name: "merged_entities", row_id: String(from), actor: "self", n_rows: 1 },
    { table_name: "observations", row_id: String(lamp), actor: "http:dashboard", n_rows: 1 },
    { table_name: "entities", row_id: String(other), actor: "http:unknown", n_rows: 1 },
    { table_name: "drive_events", row_id: null, actor: "daemon:retention", n_rows: 1 },
  ]);

  // Round 2, fix 20 (writes #5): the merge is kept in the ledger under its own name, and the delta leaves it out.
  assert.deepEqual(await readRemovedSince(t.env, new Date(Date.now() - 3_600_000)), [
    { actor: "self", count: 2 },
    { actor: "http:dashboard", count: 1 },
    { actor: "http:unknown", count: 1 },
  ]);
  const since = await readSinceLanding(t.env, { id: landing, landedAt: new Date(Date.now() - 3_600_000) } as never);
  assert.ok(renderSinceLanding(since).includes(
    "Removed since you last landed: 4 (2 by you, 1 by dashboard (through the API), 1 by unknown (through the API))"), renderSinceLanding(since));
});

test("a delete that fails leaves no removals row; one that deletes nothing leaves none either", async () => {
  const self = await entity("Corin");
  await t.db.query(`INSERT INTO mind_self (entity_id, anchored_by) VALUES ($1, 'test')`, [self]);
  await assert.rejects(deleteRecorded(dbOf(t.env), `DELETE FROM entities WHERE id = $1`, [self], { table: "entities", rowId: self, actor: "self" }),
    /mind_self_entity_id_fkey/);
  assert.equal(await deleteRecorded(dbOf(t.env), `DELETE FROM entities WHERE id = $1`, [99999], { table: "entities", rowId: 99999, actor: "self" }), 0);
  assert.deepEqual(await removals(), []);
  assert.equal(await handleMindDelete(t.env, { observation_id: 424242 }), "There is no observation #424242. Nothing was deleted.");
  assert.deepEqual(await removals(), []);
});

test("the ledger holds no content: a row id or actor that is not a slug is not written as given", async () => {
  await assert.rejects(t.db.query(`INSERT INTO removals (table_name, row_id, actor, n_rows) VALUES ('observations', '1', 'tova said so', 1)`), /removals_actor_check/);
  await assert.rejects(t.db.query(`INSERT INTO removals (table_name, row_id, actor, n_rows) VALUES ('observations', 'the secret', 'self', 1)`), /removals_row_id_check/);
  await assert.rejects(t.db.query(`INSERT INTO removals (table_name, row_id, actor, n_rows) VALUES ('observations', '1', 'self', 0)`), /removals_n_rows_check/);

  // The engine keeps such an id as a batch, rather than failing the delete.
  const tova = await entity("Tova");
  await observation(tova, "x");
  const n = await deleteRecorded(dbOf(t.env), `DELETE FROM observations WHERE entity_id = $1`, [tova], { table: "observations", rowId: "not a slug", actor: "Not A Slug" });
  assert.equal(n, 1);
  assert.deepEqual(await removals(), [{ table_name: "observations", row_id: null, actor: "unknown", n_rows: 1 }]);
});
