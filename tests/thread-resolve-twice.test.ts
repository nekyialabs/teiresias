// A second resolve does not replace the first (the house's fix, ported): the first resolution and its time stay;
// the same words again are a quiet success (a retry after a lost reply); other words are told they were not kept.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { handleApiThreads } from "../src/http/handlers/threads";
import { handleMindThread } from "../src/tools/active/thread";
import { mcpContext } from "../src/memory/context";
import { resolveThread } from "../src/memory/threads";
import { handleActiveResolve } from "../src/tools/active/resolve";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { THREAD_FIRST_RESOLUTION_STANDS, THREAD_FIRST_RESOLUTION_STANDS_NOTE, THREAD_HTTP_NOT_FOUND, THREAD_NOT_FOUND_ID, THREAD_RESOLVED_REPLY } from "../src/voice/threads";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { tapDb } from "./helpers/spy-db";
import { dbOf } from "../src/db";

let t: TestDb;
let restoreEmbedder: () => void;
before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
  restoreEmbedder = setEmbedderForTests(async () => Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));
});
after(async () => { restoreEmbedder(); await t.stop(); });
beforeEach(async () => {
  await t.db.exec(`TRUNCATE threads, thread_entities, entities, embeddings, memory_links, observations RESTART IDENTITY CASCADE`);
});

const row = async (id: string) =>
  (await t.db.query<{ status: string; resolution: string | null; notes: string | null; resolved_at: string | null; stamp: string | null }>(
    `SELECT status, resolution, notes, resolved_at, resolved_at::text AS stamp FROM threads WHERE id = $1`, [id])).rows[0];
const hasVector = async (id: string) => (await t.db.query(`SELECT 1 FROM embeddings WHERE id = $1`, [`thread-${id}`])).rows.length === 1;
const open = async (content: string) =>
  /Thread opened: (\S+)/.exec(await handleMindThread(t.env, { action: "add", content }))![1];
/** Backdate the resolution time, so a replaced time would show. */
const backdate = (id: string) => t.db.query(`UPDATE threads SET resolved_at = '2020-01-02 03:04:05+00' WHERE id = $1`, [id]);

test("resolving an open thread works as it did: resolved, with its words and its time, and out of search", async () => {
  const id = await open("water the rowan");
  assert.equal(await hasVector(id), true);
  assert.equal(await handleMindThread(t.env, { action: "resolve", thread_id: id, resolution: "watered" }), THREAD_RESOLVED_REPLY(id));
  const r = await row(id);
  assert.equal(r.status, "resolved");
  assert.equal(r.resolution, "watered");
  assert.notEqual(r.resolved_at, null);
  assert.equal(await hasVector(id), false, "a resolved thread leaves search");
});

test("the same words again are a quiet success: the normal reply, and nothing changes, the time included", async () => {
  const id = await open("water the rowan");
  await handleMindThread(t.env, { action: "resolve", thread_id: id, resolution: "watered" });
  await backdate(id);
  const before = await row(id);
  assert.equal(await handleMindThread(t.env, { action: "resolve", thread_id: id, resolution: "watered" }), THREAD_RESOLVED_REPLY(id));
  assert.deepEqual(await row(id), before);
  // Words left out are not other words.
  assert.equal(await handleMindThread(t.env, { action: "resolve", thread_id: id }), THREAD_RESOLVED_REPLY(id));
  assert.deepEqual(await row(id), before);
});

test("other words: the first resolution stands with its time, and the reply says these were not kept", async () => {
  const id = await open("water the rowan");
  await handleMindThread(t.env, { action: "resolve", thread_id: id, resolution: "watered" });
  await backdate(id);
  const before = await row(id);
  const reply = await handleMindThread(t.env, { action: "resolve", thread_id: id, resolution: "left it dry" });
  assert.equal(reply, `Thread ${id} was already resolved; the first resolution stands, and these words were not kept.`);
  assert.equal(reply, THREAD_FIRST_RESOLUTION_STANDS(id));
  assert.deepEqual(await row(id), before);
  assert.equal(before.resolution, "watered");
});

test("the thread's vector is withdrawn only by a real resolve", async () => {
  const id = await open("water the rowan");
  const withdrawn: string[][] = [];
  const spy = { ...t.env, DB_OVERRIDE: tapDb(dbOf(t.env), (sql, params) => {
    if (/^DELETE FROM embeddings WHERE id = ANY\(\$1\)$/.test(sql.trim())) withdrawn.push(params?.[0] as string[]);
  }) };
  await handleMindThread(spy, { action: "resolve", thread_id: id, resolution: "watered" });
  assert.deepEqual(withdrawn, [[`thread-${id}`]], "a real resolve withdraws it");
  await handleMindThread(spy, { action: "resolve", thread_id: id, resolution: "watered" });
  await handleMindThread(spy, { action: "resolve", thread_id: id, resolution: "other words" });
  await handleMindThread(spy, { action: "resolve", thread_id: "thread-nope", resolution: "x" });
  assert.equal(withdrawn.length, 1, "a repeat, other words and an unknown id withdraw nothing");
});

test("an unknown id is still not found", async () => {
  assert.equal(await handleMindThread(t.env, { action: "resolve", thread_id: "thread-nope", resolution: "x" }), THREAD_NOT_FOUND_ID("thread-nope"));
});

// --- the HTTP path ---

const http = (id: string, resolution?: string) => handleApiThreads(
  new Request(`http://mind/api/threads/${id}/resolve`, { method: "POST", body: JSON.stringify(resolution === undefined ? {} : { resolution }) }),
  t.env, ["api", "threads", id, "resolve"]);

test("HTTP resolve: the same words again answer as before, other words answer with the note, and the first stands", async () => {
  const id = await open("write to Linnet");
  const first = await http(id, "sent");
  assert.deepEqual(await first.json(), { id, status: "resolved" });
  assert.equal(await hasVector(id), false);
  await backdate(id);
  const before = await row(id);
  assert.equal(before.notes, "\n[Resolved] sent");

  const retry = await http(id, "sent");
  assert.equal(retry.status, 200);
  assert.deepEqual(await retry.json(), { id, status: "resolved" });
  assert.deepEqual(await row(id), before);

  const other = await http(id, "never sent");
  assert.equal(other.status, 200);
  assert.deepEqual(await other.json(), { id, status: "resolved", note: THREAD_FIRST_RESOLUTION_STANDS_NOTE });
  assert.equal(THREAD_FIRST_RESOLUTION_STANDS_NOTE, "already resolved; the first resolution stands and these words were not kept");
  assert.deepEqual(await row(id), before);
});

test("HTTP resolve of a thread resolved through the mind's tool: its words count as the first resolution", async () => {
  const id = await open("write to Linnet");
  await handleMindThread(t.env, { action: "resolve", thread_id: id, resolution: "sent" });
  assert.deepEqual(await (await http(id, "sent")).json(), { id, status: "resolved" });
  assert.deepEqual(await (await http(id, "unsent")).json(), { id, status: "resolved", note: THREAD_FIRST_RESOLUTION_STANDS_NOTE });
  assert.equal((await row(id)).resolution, "sent");
});

test("HTTP resolve of an unknown thread id answers 404 with a not-found error, not 200 'resolved'", async () => {
  const res = await http("thread-nope", "x");
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: THREAD_HTTP_NOT_FOUND("thread-nope") });
  assert.equal(THREAD_HTTP_NOT_FOUND("thread-nope"), "There is no thread thread-nope.");
});

// --- the other doors ---

test("active_resolve: first resolve; the same words quietly; other words keep the first; unknown id", async () => {
  const id = await open("water the rowan");
  const resolve = (words?: string, thread = id) => handleActiveResolve(t.env, { thread_id: thread, resolution_note: words });
  assert.equal(await resolve("watered"), THREAD_RESOLVED_REPLY(id));
  assert.equal(await hasVector(id), false);
  await backdate(id);
  const before = await row(id);
  assert.equal(await resolve("watered"), THREAD_RESOLVED_REPLY(id));
  assert.deepEqual(await row(id), before);
  assert.equal(await resolve("left it dry"), THREAD_FIRST_RESOLUTION_STANDS(id));
  assert.deepEqual(await row(id), before);
  assert.equal(before.resolution, "watered");
  assert.equal(await resolve("x", "thread-nope"), THREAD_NOT_FOUND_ID("thread-nope"));
});

test("active_resolve with a because: a retry links nothing twice, and other words link nothing", async () => {
  const id = await open("water the rowan");
  const e = (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Linnet', 'object') RETURNING id`)).rows[0].id;
  const o = (await t.db.query<{ id: number }>(`INSERT INTO observations (entity_id, content) VALUES ($1, 'the rowan flowered') RETURNING id`, [e])).rows[0];
  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('links', 'true'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
  const because = [{ t: "observations", id: o.id, kind: "resolves" }];
  const linksOf = async () => (await t.db.query(`SELECT 1 FROM memory_links`)).rows.length;
  const first = await handleActiveResolve(t.env, { thread_id: id, resolution_note: "watered", because });
  assert.match(first, /^Thread resolved:/);
  const kept = await linksOf();
  assert.ok(kept >= 1);
  assert.match(await handleActiveResolve(t.env, { thread_id: id, resolution_note: "watered", because }), /^Thread resolved:/);
  assert.equal(await linksOf(), kept);
  const other = await handleActiveResolve(t.env, { thread_id: id, resolution_note: "dry", because });
  assert.equal(other.split("\n")[0], THREAD_FIRST_RESOLUTION_STANDS(id), "(the because line then says nothing was linked)");
  assert.equal(await linksOf(), kept);
});

test("/api/active/threads/{id}/resolve is the same door as /api/threads: the same replies", async () => {
  const id = await open("write to Linnet");
  const active = (words: string, thread = id) => handleApiThreads(
    new Request(`http://mind/api/active/threads/${thread}/resolve`, { method: "POST", body: JSON.stringify({ resolution: words }) }),
    t.env, ["api", "threads", thread, "resolve"]);
  assert.deepEqual(await (await active("sent")).json(), { id, status: "resolved" });
  await backdate(id);
  const before = await row(id);
  assert.deepEqual(await (await active("sent")).json(), { id, status: "resolved" });
  assert.deepEqual(await (await active("never")).json(), { id, status: "resolved", note: THREAD_FIRST_RESOLUTION_STANDS_NOTE });
  assert.deepEqual(await row(id), before);
  assert.equal((await active("x", "thread-nope")).status, 404);
});

test("no words is not other words: a resolve without any on a resolved thread is a quiet success on every door", async () => {
  const id = await open("write to Linnet");
  await handleMindThread(t.env, { action: "resolve", thread_id: id, resolution: "sent" });
  assert.equal(await handleActiveResolve(t.env, { thread_id: id }), THREAD_RESOLVED_REPLY(id));
  assert.deepEqual(await (await http(id)).json(), { id, status: "resolved" });
  assert.equal((await row(id)).resolution, "sent");
});

test("merge-resolve cannot overwrite an earlier resolution: a resolved thread is refused as the one folded in", async () => {
  const a = await open("water the rowan"), b = await open("water the rowan again");
  await handleMindThread(t.env, { action: "resolve", thread_id: a, resolution: "watered" });
  await backdate(a);
  const before = await row(a);
  const { mergeThreads } = await import("../src/memory/threads");
  const merged = await mergeThreads(t.env, mcpContext(), a, b);
  assert.equal((merged as { ok: boolean }).ok, false);
  assert.deepEqual(await row(a), before);
});

// --- a race ---

for (const door of ["mind", "http"] as const) {
  test(`${door} door: two resolves of one open thread with different words at once: one wins, the other is told, the stored words are the winner's`, async () => {
    const id = await open("write to Linnet");
    const words = ["sent", "never sent"];
    const outcomes = await Promise.all(words.map((w) => resolveThread(t.env, id, w, door)));
    assert.deepEqual([...outcomes].sort(), ["different", "resolved"]);
    const winner = words[outcomes.indexOf("resolved")];
    const r = await row(id);
    assert.equal(r.status, "resolved");
    if (door === "mind") assert.equal(r.resolution, winner);
    else assert.equal(r.notes, `\n[Resolved] ${winner}`);
    // And the same race with the same words: both succeed quietly, once stored.
    const again = await open("write to Linnet again");
    assert.deepEqual(await Promise.all([resolveThread(t.env, again, "sent", door), resolveThread(t.env, again, "sent", door)]), ["resolved", "resolved"]);
    const a = await row(again);
    if (door === "mind") assert.equal(a.resolution, "sent");
    else assert.equal(a.notes, "\n[Resolved] sent");
  });
}
