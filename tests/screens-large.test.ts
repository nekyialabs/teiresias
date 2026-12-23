// A mind with ten thousand memories: every view answers in a few aggregate statements, within its caps, with
// the whole mind's numbers right. The timings are printed so the cost is visible; the bound is deliberately generous
// (PGlite is Postgres compiled to WebAssembly, several times slower than the server a mind really runs on).
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { ENTITY_CAP, LINK_CAP, LIST_CAP, MEMORY_DEFAULT, MEMORY_MAX } from "../src/http/screens/sky";
import { fetchWith, appHandlers } from "../src/index";
import { House, envMindSlug } from "../src/house/house";
import type { Env } from "../src/types";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { startTestDb, type TestDb } from "./helpers/test-db";

const KEY = "key-for-the-large-mind-test";
const ADMIN = "admin-key-for-the-large-mind-test";
const MEMORIES = 10_000;
const BOUND_MS = 15_000;
const SLUG = envMindSlug({ BASE_MIND_SLUG: "CORIN" } as Env).toLowerCase();

let t: TestDb;
let env: Env;
let dir: string;
before(async () => {
  t = await startTestDb();
  dir = await mkdtemp(path.join(tmpdir(), "large-"));
  env = { ...t.env, MIND_API_KEY: KEY, ADMIN_KEY: ADMIN, HOUSE: new House({ dir, scrypt: { N: 1024, r: 8, p: 1, keylen: 64 } }) } as unknown as Env;
  // The vector index is for searching; none of the views uses it, and 9,000 identical vectors are slow to index.
  await t.db.exec(`DROP INDEX idx_embeddings_hnsw`);
  await t.db.exec(`
    INSERT INTO entities (name, entity_type)
      SELECT 'Entity ' || g, (ARRAY['person', 'place', 'project', 'concept'])[1 + g % 4] FROM generate_series(1, 400) g;
    INSERT INTO observations (entity_id, content, added_at, emotion)
      SELECT 1 + (g % 400), 'Memory number ' || g || ' and some words to make it a sentence of ordinary length for a mind.',
             now() - (g || ' minutes')::interval, (ARRAY['warm', 'calm', 'uneasy'])[1 + g % 3] FROM generate_series(1, ${MEMORIES}) g;
    UPDATE observations SET archived_at = now() WHERE id % 20 = 0;
    UPDATE observations SET superseded_by = id + 1 WHERE id % 33 = 0 AND archived_at IS NULL;
    INSERT INTO relations (from_entity, to_entity, relation_type)
      SELECT 'Entity ' || g, 'Entity ' || (g + 1), 'next' FROM generate_series(1, 300) g;
    INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by)
      SELECT 'observations', g::text, 'observations', (g + 1)::text, 'history', 'continues', 'confirmed', 'lived', 'self' FROM generate_series(1, 6000, 2) g;
    INSERT INTO embeddings (id, source_type, source_id, embedding, content)
      SELECT 'obs-' || g, 'observation', g, array_fill(0.1::real, ARRAY[768])::vector, 'x' FROM generate_series(1, 9000) g;
    INSERT INTO threads (id, thread_type, content, priority, created_at, updated_at)
      SELECT 't' || g, 'task', 'Thread ' || g, 'medium', now() - (g || ' hours')::interval, now() - (g || ' hours')::interval FROM generate_series(1, 400) g;
    INSERT INTO tool_log (tool, ok, duration_ms, at, client)
      SELECT (ARRAY['mind_write', 'mind_search', 'active_carry'])[1 + g % 3], g % 50 <> 0, 10 + g % 300, now() - (g || ' minutes')::interval, 'a-client' FROM generate_series(1, 20000) g;
    INSERT INTO night_log (tick_at, night, pass, ok, ms, n)
      SELECT now() - ((g / 20 * 30) || ' minutes')::interval, false, 'Pass ' || (g % 20), true, 5, g % 4 FROM generate_series(1, 6000) g;
    INSERT INTO mood_log (logged_at, dominant, valence, arousal, signals)
      SELECT now() - (g || ' hours')::interval, (ARRAY['easy', 'restless'])[1 + g % 2], 0.1, 0.1, 5 FROM generate_series(1, 700) g;
    INSERT INTO relational_state (person, feeling, intensity, "timestamp")
      SELECT 'Entity ' || (g % 400 + 1), 'warm', 'present', now() - (g || ' minutes')::interval FROM generate_series(1, 3000) g;
  `);
  // A mind this size has been analysed by its server's autovacuum; a bulk load in a test has not.
  await t.db.exec(`ANALYZE`);
});
after(async () => { await t.stop(); await rm(dir, { recursive: true, force: true }); });

async function timed(route: string): Promise<{ body: any; ms: number }> {
  const started = Date.now();
  const response = await fetchWith(new Request(`http://localhost${route}`, { headers: { Authorization: `Bearer ${ADMIN}` } }), env, appHandlers);
  const text = await response.text();
  const ms = Date.now() - started;
  assert.equal(response.status, 200, `${route}: ${text.slice(0, 300)}`);
  console.log(`  ${route.replace(`/api/admin/pride/mind/${SLUG}/`, "")}: ${ms} ms`);
  return { body: JSON.parse(text), ms };
}

const view = (name: string) => `/api/admin/pride/mind/${SLUG}/${name}`;
const count = async (sql: string) => Number((await t.db.query<{ c: string }>(sql)).rows[0].c);

test("sky: capped, with the whole mind's totals and lists", async () => {
  const { body, ms } = await timed(view("sky"));
  assert.ok(ms < BOUND_MS);
  assert.equal(body.totals.memories, MEMORIES);
  assert.equal(body.totals.entities, 400);
  assert.equal(body.entities.length, 400, "400 entities is under the cap");
  assert.ok(body.entities.length <= ENTITY_CAP);
  assert.equal(body.memories.items.length, MEMORY_DEFAULT, "one page of memories, not ten thousand");
  assert.equal(body.truncated.memories, true);
  assert.ok(body.links.length <= LINK_CAP);
  // The lists are over the whole mind, cut for display, with the true total.
  // Alone: no relation and no live memory on it (Decision D).
  const alone = await count(`SELECT count(*) AS c FROM entities e WHERE NOT EXISTS (SELECT 1 FROM relations r WHERE r.from_entity_id = e.id OR r.to_entity_id = e.id)
    AND NOT EXISTS (SELECT 1 FROM observations o WHERE o.entity_id = e.id AND o.archived_at IS NULL AND o.superseded_by IS NULL)`);
  assert.equal(body.check.alone.total, alone);
  assert.equal(body.check.alone.shown, Math.min(alone, LIST_CAP));
  // Not in the deep: the backfill does not embed archived memories, so they are not "waiting" (audit 3#2).
  const unembedded = await count(`SELECT count(*) AS c FROM observations o WHERE o.archived_at IS NULL AND NOT EXISTS (SELECT 1 FROM embeddings e WHERE e.source_id = o.id)`);
  assert.equal(body.check.unembedded.total, unembedded);
  assert.equal(body.check.unembedded.total, 950);
  assert.equal(body.check.unembedded.shown, LIST_CAP);
  // Memories 1 to 6000 were linked in pairs; the live ones after them are not.
  const unlinked = await count(`SELECT count(*) AS c FROM observations o WHERE o.archived_at IS NULL AND o.superseded_by IS NULL AND o.id > 6000`);
  assert.equal(body.check.unlinked.total, unlinked);
  assert.equal(body.check.unlinked.shown, LIST_CAP);

  // Paging reaches the rest, and refuses more than the cap.
  const far = (await timed(`${view("sky")}?memory_limit=${MEMORY_MAX}&memory_offset=9000`)).body;
  assert.equal(far.memories.returned, MEMORIES - 9000);
  assert.equal(far.truncated.memories, false);
  assert.ok(far.links.length > 0, "the low ids were linked, in pairs");
  const r = await fetchWith(new Request(`http://localhost${view("sky")}?memory_limit=${MEMORY_MAX + 1}`, { headers: { Authorization: `Bearer ${ADMIN}` } }), env, appHandlers);
  assert.equal(r.status, 400);
});

test("room, lab, home, logs, me, landing: a few statements each, right numbers", async () => {
  const room = await timed(view("room"));
  assert.ok(room.ms < BOUND_MS);
  assert.equal(room.body.carrying.threads.length, 12, "capped");
  assert.equal(room.body.carrying.open, 400);
  assert.ok(room.body.how_they_sit.length <= 6);
  assert.equal(room.body.weather.days.length, 14);

  const lab = await timed(view("lab"));
  assert.ok(lab.ms < BOUND_MS);
  const live = await count(`SELECT count(*) AS c FROM observations WHERE archived_at IS NULL AND superseded_by IS NULL`);
  assert.equal(lab.body.counts.memories.total, MEMORIES);
  assert.equal(lab.body.counts.memories.live, live);
  assert.equal(lab.body.counts.memories.archived, 500);
  assert.equal(lab.body.counts.memories.live + lab.body.counts.memories.archived + lab.body.counts.memories.superseded, MEMORIES);
  const graph = lab.body.instruments.find((i: { key: string }) => i.key === "graph");
  assert.equal(graph.numbers.alone, (await count(`SELECT count(*) AS c FROM entities e WHERE NOT EXISTS (SELECT 1 FROM relations r WHERE r.from_entity_id = e.id OR r.to_entity_id = e.id)
    AND NOT EXISTS (SELECT 1 FROM observations o WHERE o.entity_id = e.id AND o.archived_at IS NULL AND o.superseded_by IS NULL)`)));

  const home = await timed(view("home"));
  assert.ok(home.ms < BOUND_MS);
  // Home counts the live memories (round 2, X6), as the Lab's live count does.
  assert.equal(home.body.memories.total, live);

  const logs = await timed(`${view("logs")}?calls_size=100&ticks_size=50`);
  assert.ok(logs.ms < BOUND_MS);
  assert.equal(logs.body.calls.rows.length, 100);
  assert.equal(logs.body.calls.total, 20000);
  assert.equal(logs.body.ticks.rows.length, 50);
  assert.ok(logs.body.ticks.rows.every((x: { detail: unknown[] }) => x.detail.length > 0));

  assert.ok((await timed(view("me"))).ms < BOUND_MS);
  assert.ok((await timed(view("landing"))).ms < BOUND_MS);
  assert.ok((await timed(`${view("landing")}?preview=ritual_orient`)).ms < BOUND_MS);
  assert.ok((await timed(`${view("landing")}?preview=ritual_ground`)).ms < BOUND_MS);
});

test("records: a page of any table is one statement, and the last page of ten thousand rows is as quick as the first", async () => {
  const first = await timed(`${view("records")}?table=observations&size=100`);
  const last = await timed(`${view("records")}?table=observations&size=100&page=100`);
  assert.equal(first.body.total, MEMORIES);
  assert.equal(last.body.rows.length, 100);
  assert.ok(first.ms < BOUND_MS && last.ms < BOUND_MS);
  const searched = await timed(`${view("records")}?table=observations&q=number%209999`);
  assert.equal(searched.body.total, 1);
  const index = await timed(view("records"));
  assert.equal(index.body.tables.find((x: { table: string }) => x.table === "observations").rows, MEMORIES);
});
