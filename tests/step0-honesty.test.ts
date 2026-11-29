// Phase 3, step 0: the daemon's writing is never shown as the mind's own.
// Reflections leave the journal slots (orient, ground, the dream's last
// journal) for one labelled line; consolidation summaries never rise.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { handleMindOrient } from "../src/tools/ritual/orient";
import { handleMindGround } from "../src/tools/ritual/ground";
import { handleApiThreads } from "../src/http/handlers/threads";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
let restoreEmbedder: () => void;

before(async () => {
  t = await startTestDb();
  restoreEmbedder = setEmbedderForTests(async () => new Array(768).fill(0.01));
});

after(async () => {
  restoreEmbedder();
  await t.stop();
});

beforeEach(async () => {
  await t.db.query(`DELETE FROM journals`);
  await t.db.query(`DELETE FROM observations`);
  await t.db.query(`DELETE FROM entities`);
});

async function journal(content: string, type: string | null, hoursAgo: number) {
  const r = await t.db.query<{ id: number }>(
    `INSERT INTO journals (entry_date, content, journal_type, created_at)
     VALUES (to_char(NOW(), 'YYYY-MM-DD'), $1, $2, NOW() - ($3 || ' hours')::interval) RETURNING id`,
    [content, type, String(hoursAgo)]
  );
  return r.rows[0].id;
}

test("orient carries the mind's own journal; a newer reflection is one labelled line", async () => {
  await journal("I walked Millbrook with Tova and the light was gold.", "entry", 5);
  const rid = await journal("A steady return to questions of continuity and making.", "reflection", 1);
  const carryingOf = (out: string) => out.slice(out.indexOf("**What you're carrying:**"), out.indexOf("**How you're feeling:**"));

  // First landing: the reflection is new since (no landing on record), so it is
  // listed once, labelled, under Since you last landed and not said again in the carry.
  let out = await handleMindOrient(t.env);
  let carrying = carryingOf(out);
  assert.match(carrying, /^\*\*What you're carrying:\*\*\nI walked Millbrook with Tova/);
  assert.doesNotMatch(carrying, /A steady return/);
  assert.match(out, new RegExp(`The daemon's reading — cited, not mine \\(1\\)\\n- [^\\n]*reflection -> journal #${rid}[^\\n]*: A steady return`));
  assert.equal(out.split("A steady return").length, 2);

  // Next landing: it is no longer new, so it is one labelled line after the mind's own journal.
  out = await handleMindOrient(t.env);
  carrying = carryingOf(out);
  assert.match(carrying, /^\*\*What you're carrying:\*\*\nI walked Millbrook with Tova/);
  assert.match(carrying, new RegExp(`The daemon's reading — cited, not mine \\(reflection, journal #${rid}, 1h ago\\): A steady return`));
  // The reflection appears once, only on the labelled line.
  assert.equal(out.split("A steady return").length, 2);
});

test("a reflection older than the mind's own journal is not mentioned", async () => {
  await journal("the daemon's older reading", "reflection", 6);
  await journal("my own words, newer", null, 2); // legacy rows may have no type
  const out = await handleMindOrient(t.env);
  assert.match(out, /my own words, newer/);
  assert.doesNotMatch(out, /daemon's older reading/);
});

test("ground's recent journals leave reflections out", async () => {
  await journal("what I wrote this morning", "entry", 3);
  await journal("what the daemon made of it", "reflection", 1);
  const out = await handleMindGround(t.env);
  assert.match(out, /what I wrote this morning/);
  assert.doesNotMatch(out, /what the daemon made of it/);
});

test("Rising never surfaces a consolidation summary", async () => {
  const e = await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person') RETURNING id`);
  const entityId = e.rows[0].id;
  const ids: number[] = [];
  for (const [content, source] of [
    ["She fell asleep mid-sentence and I kept the lamp on.", "conversation"],
    ["Tova's relationship with the deck carries both ritual and play.", "consolidated"],
  ]) {
    const r = await t.db.query<{ id: number }>(
      `INSERT INTO observations (entity_id, content, weight, source, added_at) VALUES ($1, $2, 'heavy', $3, NOW() - interval '30 days') RETURNING id`,
      [entityId, content, source]
    );
    ids.push(r.rows[0].id);
  }
  // The summary cites the lived memory: when the draw lands on the summary,
  // the memory it was made from rises in its place, never the summary itself.
  await t.db.query(
    `INSERT INTO citations (derived_table, derived_id, source_table, source_id, role, pass)
     VALUES ('observations', $1, 'observations', $2, 'summarizes', 'daemon:consolidation')`,
    [ids[1], String(ids[0])]
  );
  for (let i = 0; i < 8; i++) {
    await t.db.query(`UPDATE observations SET last_surfaced_at = NULL`);
    const out = await handleMindOrient(t.env);
    assert.doesNotMatch(out, /ritual and play/);
    assert.match(out, /\*\*Rising:\*\*\n· \(Tova, by at least [^)]*\) She fell asleep/);
  }
});

function json(method: string, path: string, body?: unknown) {
  return new Request(`http://mind.local${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

test("HTTP thread POST creates a thread with a real id, and the by-id routes find it", async () => {
  let res = await handleApiThreads(json("POST", "/api/threads", { content: "ship step 0", priority: "high" }), t.env, ["api", "threads"]);
  assert.equal(res.status, 201);
  const created = (await res.json()) as { id: string };
  assert.match(created.id, /^thread-/);

  res = await handleApiThreads(json("GET", `/api/threads/${created.id}`), t.env, ["api", "threads", created.id]);
  assert.equal(res.status, 200);
  assert.equal(((await res.json()) as { content: string }).content, "ship step 0");

  res = await handleApiThreads(json("POST", `/api/threads/${created.id}/resolve`, { resolution: "shipped" }), t.env, ["api", "threads", created.id, "resolve"]);
  assert.equal(res.status, 200);
  const row = await t.db.query<{ status: string }>(`SELECT status FROM threads WHERE id = $1`, [created.id]);
  assert.equal(row.rows[0].status, "resolved");

  res = await handleApiThreads(json("POST", "/api/threads", { priority: "low" }), t.env, ["api", "threads"]);
  assert.equal(res.status, 400);
});

test("HTTP thread PUT changes only the fields it names", async () => {
  await t.db.query(`INSERT INTO threads (id, thread_type, content, priority, status, notes) VALUES ('thread-put', 'intention', 'keep me', 'low', 'active', 'a note')`);
  const res = await handleApiThreads(json("PUT", "/api/threads/thread-put", { priority: "high" }), t.env, ["api", "threads", "thread-put"]);
  assert.equal(res.status, 200);
  const row = await t.db.query<{ content: string; priority: string; status: string; notes: string }>(
    `SELECT content, priority, status, notes FROM threads WHERE id = 'thread-put'`
  );
  assert.deepEqual(row.rows[0], { content: "keep me", priority: "high", status: "active", notes: "a note" });

  const bad = await handleApiThreads(json("GET", "/api/threads/%E0"), t.env, ["api", "threads", "%E0"]);
  assert.equal(bad.status, 400);
});
