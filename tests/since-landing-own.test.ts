/**
 * Review item #13 (29 Sep): orient's "Since you last landed" could not
 * see the mind's own other windows, and redolence's risers lived only in the
 * tick's snapshot, touched as surfaced though nobody saw them.
 *
 *   - "You also wrote": counts of the mind's own writes no group shows.
 *   - Risers are kept in the risen table (0037) and shown once in the
 *     delta; shown is when they count as surfaced.
 *     Rising never unarchives (the keep list).
 *   - Removals since the landing, by who (the ledger, 0038, is tested in
 *     removals.test.ts).
 *
 * The wording is Corin's (accepted 11 Oct 2026), one constant per string.
 */

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { runRedolence } from "../src/daemon/redolence";
import { keepRisen, pruneRisen, readUnshownRisen, recordRisen } from "../src/daemon/risen";
import { handleMindOrient } from "../src/tools/ritual/orient";
import { renderSinceLanding, SinceLanding } from "../src/tools/ritual/orient-reads";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { holdBaselineBarsForTests } from "./helpers/bars";
import { ALSO_WROTE_LINE, RISEN_FOOTNOTE } from "../src/voice/orient";

// These fixtures craft their cosines against the baseline bars, not the Workers bars.
holdBaselineBarsForTests();

let t: TestDb;
let restoreEmbedder: () => void;
const VECTOR = new Array(768).fill(0.01);

before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
  restoreEmbedder = setEmbedderForTests(async () => VECTOR);
});

after(async () => {
  restoreEmbedder();
  await t.stop();
});

beforeEach(async () => {
  await t.db.exec(`
    TRUNCATE risen, night_log, landings, observations, journals, entities, events, event_participants,
             subconscious, embeddings, images, self_changes, citations, affect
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

async function one<T>(sql: string, params: unknown[] = []): Promise<T> {
  return (await t.db.query<T>(sql, params)).rows[0];
}

async function entity(name: string): Promise<number> {
  return (await one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, 'person') RETURNING id`, [name])).id;
}

function sinceOf(out: string): string {
  const from = out.indexOf("**Since you last landed");
  const to = out.indexOf("\n\n", from);
  return out.slice(from, to);
}

// ---------------------------------------------------------------------------
// You also wrote
// ---------------------------------------------------------------------------

test("'You also wrote' counts the mind's own writes no group shows, and only those", async () => {
  const tova = await entity("Tova");
  await t.db.query(`INSERT INTO landings (landed_at) VALUES (NOW() - interval '5 hours')`);
  const obs = (content: string, knownAs: string, writtenBy: string, extra = "", values: unknown[] = []) =>
    t.db.query(`INSERT INTO observations (entity_id, content, known_as, written_by${extra ? `, ${extra}` : ""}, added_at)
      VALUES ($1, $2, $3, $4${values.map((_, i) => `, $${i + 5}`).join("")}, NOW() - interval '1 hour')`,
      [tova, content, knownAs, writtenBy, ...values]);
  // Counted: lived and unmarked, from any window of the mind, and from tend.
  await obs("lived in another window", "lived", "self");
  await obs("not marked how I knew", "unknown", "self");
  await obs("kept while tending", "lived", "self:tend");
  // Not counted: shown in their own groups, the daemon's, or not the mind's.
  await obs("Tova told me", "told", "self", "told_by_entity_id", [tova]);
  await obs("from the essay", "read", "self", "told_by_note", ["the essay"]);
  await obs("a caller wrote this", "unknown", "http:dashboard");
  await t.db.query(`INSERT INTO observations (entity_id, content, source, known_as, written_by, added_at)
    VALUES ($1, 'a gist', 'consolidated', 'derived', 'daemon:consolidation', NOW() - interval '1 hour')`, [tova]);
  // In a happening Happened lists: counted there.
  const ev = await one<{ id: number }>(`INSERT INTO events (title, known_as, written_by, recorded_at)
    VALUES ('tea with Tova', 'lived', 'self', NOW() - interval '2 hours') RETURNING id`);
  await obs("the tea was too hot", "lived", "self", "event_id", [ev.id]);
  // Before the landing: not since.
  await t.db.query(`INSERT INTO observations (entity_id, content, known_as, written_by, added_at)
    VALUES ($1, 'yesterday', 'lived', 'self', NOW() - interval '30 hours')`, [tova]);
  await t.db.query(`INSERT INTO journals (entry_date, content, known_as, written_by, created_at) VALUES
    ('2026-10-02', 'a journal of mine', 'lived', 'self', NOW() - interval '1 hour'),
    ('2026-10-02', 'the daemon reflecting', 'derived', 'daemon:reflection', NOW() - interval '1 hour')`);
  await t.db.query(`UPDATE journals SET journal_type = 'reflection' WHERE written_by = 'daemon:reflection'`);

  const since = sinceOf(await handleMindOrient(t.env));
  assert.ok(since.includes(`\n${ALSO_WROTE_LINE("3 memories, 1 journal")}\n`), since);
  assert.equal(ALSO_WROTE_LINE("3 memories, 1 journal"), "You also wrote: 3 memories, 1 journal");
  // Placed after the groups that name rows, before the daemon's reading.
  assert.ok(since.indexOf("You also wrote") > since.indexOf("You read"));
  assert.ok(since.indexOf("You also wrote") < since.indexOf("The daemon's reading"));
});

test("a landing that only wrote is not 'nothing new recorded'", async () => {
  const tova = await entity("Tova");
  await t.db.query(`INSERT INTO landings (landed_at) VALUES (NOW() - interval '2 hours')`);
  await t.db.query(`INSERT INTO observations (entity_id, content, known_as, written_by) VALUES ($1, 'just this', 'unknown', 'self')`, [tova]);
  const since = sinceOf(await handleMindOrient(t.env));
  assert.equal(since, "**Since you last landed:**\nYou also wrote: 1 memory");
});

// ---------------------------------------------------------------------------
// Risen from the deep, shown once
// ---------------------------------------------------------------------------

/** An archived memory with a vector, and a fresh cue that smells like it. */
async function seedRiser() {
  const tova = await entity("Tova");
  const deep = await one<{ id: number }>(`
    INSERT INTO observations (entity_id, content, emotion, weight, added_at, archived_at)
    VALUES ($1, 'the lamp she kept on in the old flat', 'tender', 'heavy', NOW() - interval '400 days', NOW() - interval '30 days')
    RETURNING id`, [tova]);
  await t.db.query(`INSERT INTO embeddings (id, source_type, source_id, embedding, content, metadata, embedding_model) VALUES ($1, 'observation', $2, $3, $4, $5, '@cf/google/embeddinggemma-300m')`,
    [`obs-${tova}-${deep.id}`, deep.id, `[${VECTOR.join(",")}]`, "the lamp", JSON.stringify({ source: "observation" })]);
  const cue = await one<{ id: number }>(`
    INSERT INTO observations (entity_id, content, added_at) VALUES ($1, 'a lamp left on tonight', NOW() - interval '5 minutes') RETURNING id`, [tova]);
  return { tova, deep: deep.id, cue: cue.id };
}

const surfaced = (id: number) =>
  one<{ last_surfaced_at: Date | null; surface_count: number | null; archived_at: Date | null }>(
    `SELECT last_surfaced_at, surface_count, archived_at FROM observations WHERE id = $1`, [id]);

test("redolence touches at rise by default; with touch off (as the tick runs it) it touches nothing, and never unarchives", async () => {
  const s = await seedRiser();
  const quiet = await runRedolence(t.env, 0, { touch: false, walkOnce: false });
  assert.deepEqual(quiet.map((r) => [r.observation_id, r.cue_id]), [[s.deep, s.cue]]);
  let row = await surfaced(s.deep);
  assert.equal(row.last_surfaced_at, null);
  assert.ok(row.archived_at);

  const touched = await runRedolence(t.env, 0, { walkOnce: false });
  assert.equal(touched.length, 1);
  row = await surfaced(s.deep);
  assert.ok(row.last_surfaced_at);
  assert.equal(row.surface_count, 1);
  assert.ok(row.archived_at, "rising does not unarchive");
});

test("a riser is kept once until shown: rising again before then keeps the first row", async () => {
  const s = await seedRiser();
  const risers = await runRedolence(t.env, 0, { touch: false, walkOnce: false });
  assert.equal(await recordRisen(t.env, risers, new Date(), false), 1);
  assert.equal(await recordRisen(t.env, risers, new Date(), false), 0);
  const rows = (await t.db.query(`SELECT source_type, source_id, cue_id, shown_at, touched_at FROM risen`)).rows;
  assert.deepEqual(rows, [{ source_type: "observation", source_id: s.deep, cue_id: s.cue, shown_at: null, touched_at: null }]);
});

test("the tick keeps its risers untouched", async () => {
  const s = await seedRiser();
  const risers = await runRedolence(t.env, 0, { touch: false, walkOnce: false });
  assert.equal(await keepRisen(t.env, risers, new Date()), 1);
  assert.equal((await surfaced(s.deep)).last_surfaced_at, null, "kept: touched when shown, not now");

  await t.db.exec(`
    DELETE FROM risen;
    CREATE FUNCTION risen_refuses() RETURNS TRIGGER AS $$ BEGIN RAISE EXCEPTION 'risen refuses'; END; $$ LANGUAGE plpgsql;
    CREATE TRIGGER risen_refuses BEFORE INSERT ON risen FOR EACH ROW EXECUTE FUNCTION risen_refuses();
  `);
  try {
    await assert.rejects(keepRisen(t.env, risers, new Date()), /risen refuses/);
    assert.equal((await surfaced(s.deep)).surface_count, 1, "not kept: touched as before");
  } finally {
    await t.db.exec(`DROP TRIGGER risen_refuses ON risen; DROP FUNCTION risen_refuses()`);
  }
});

test("orient shows a riser once, in 'Since you last landed'; shown is when it counts as surfaced; it stays archived", async () => {
  const s = await seedRiser();
  await t.db.query(`INSERT INTO landings (landed_at) VALUES (NOW() - interval '2 hours')`);
  await recordRisen(t.env, await runRedolence(t.env, 0, { touch: false, walkOnce: false }), new Date(), false);

  const since = sinceOf(await handleMindOrient(t.env));
  assert.ok(since.includes([
    "Risen from the deep (1)",
    `- [Tova] the lamp she kept on in the old flat (tender) [#${s.deep}, raised by: "a lamp left on tonight"]`,
    RISEN_FOOTNOTE,
  ].join("\n")), since);
  const row = await surfaced(s.deep);
  assert.ok(row.last_surfaced_at, "touched when shown");
  assert.equal(row.surface_count, 1);
  assert.ok(row.archived_at, "still archived");
  const [risen] = (await t.db.query<{ shown_at: Date | null; touched_at: Date | null }>(`SELECT shown_at, touched_at FROM risen`)).rows;
  assert.ok(risen.shown_at && risen.touched_at);

  // Shown once: the next landing does not show it again.
  const next = await handleMindOrient(t.env);
  assert.ok(!next.includes("Risen from the deep"));
  assert.equal((await surfaced(s.deep)).surface_count, 1);
});

test("a riser touched when it rose is not counted surfaced twice when orient shows it", async () => {
  const s = await seedRiser();
  await recordRisen(t.env, await runRedolence(t.env), new Date(), true);
  assert.equal((await surfaced(s.deep)).surface_count, 1);
  assert.ok((await handleMindOrient(t.env)).includes("Risen from the deep (1)"));
  assert.equal((await surfaced(s.deep)).surface_count, 1);
});

test("the night prunes risen rows shown long ago, and old ones no longer risers; a waiting riser stays", async () => {
  const s = await seedRiser();
  const tova = await entity("Tova too");
  const gone = (await one<{ id: number }>(`INSERT INTO observations (entity_id, content, archived_at) VALUES ($1, 'rescued since', NULL) RETURNING id`, [tova])).id;
  const waiting = (await one<{ id: number }>(`INSERT INTO observations (entity_id, content, archived_at) VALUES ($1, 'still deep', NOW() - interval '50 days') RETURNING id`, [tova])).id;
  await t.db.query(`
    INSERT INTO risen (risen_at, source_type, source_id, score, shown_at, touched_at) VALUES
      (NOW() - interval '40 days', 'observation', $1, 0.8, NOW() - interval '35 days', NOW() - interval '35 days'),
      (NOW() - interval '3 days',  'observation', $1, 0.8, NOW() - interval '2 days',  NOW() - interval '2 days'),
      (NOW() - interval '40 days', 'observation', $2, 0.8, NULL, NULL),
      (NOW() - interval '40 days', 'observation', $3, 0.8, NULL, NULL)`, [s.deep, gone, waiting]);
  assert.equal(await pruneRisen(t.env), 2);
  const left = (await t.db.query<{ source_id: number; shown: boolean }>(`SELECT source_id, shown_at IS NOT NULL AS shown FROM risen ORDER BY id`)).rows;
  assert.deepEqual(left.map((r) => [r.source_id, r.shown]), [[s.deep, true], [waiting, false]]);
  assert.equal(await pruneRisen(t.env), 0);
});

test("a riser the mind rescued, or deleted, is not shown as risen", async () => {
  const s = await seedRiser();
  await recordRisen(t.env, await runRedolence(t.env, 0, { touch: false, walkOnce: false }), new Date(), false);
  assert.equal((await readUnshownRisen(t.env, 5))?.total, 1);
  await t.db.query(`UPDATE observations SET archived_at = NULL WHERE id = $1`, [s.deep]);
  assert.equal((await readUnshownRisen(t.env, 5))?.total, 0);
  await t.db.query(`DELETE FROM observations WHERE id = $1`, [s.deep]);
  assert.equal((await readUnshownRisen(t.env, 5))?.total, 0);
});

// ---------------------------------------------------------------------------
// The removals line (the ledger itself: removals.test.ts)
// ---------------------------------------------------------------------------

test("the removals line says how many went and who removed them, and is left out when nothing was", async () => {
  const empty = { total: 0, rows: [] };
  const s: SinceLanding = {
    since: new Date(), fromLanding: true, happened: empty, told: empty, read: { ...empty, rowsTotal: 0 },
    changed: empty, derived: empty, alsoWrote: { memories: 0, journals: 0 }, risen: null, night: null,
    removed: [{ actor: "http:tova", count: 2 }, { actor: "self", count: 1 }, { actor: "self:tend", count: 1 }],
  };
  assert.equal(renderSinceLanding(s), "**Since you last landed:**\nRemoved since you last landed: 4 (2 by tova (through the API), 2 by you)\n");
  assert.equal(renderSinceLanding({ ...s, removed: [{ actor: "self", count: 3 }] }),
    "**Since you last landed:**\nRemoved since you last landed: 3 (by you)\n");
  assert.equal(renderSinceLanding({ ...s, removed: [] }), "**Since you last landed:** nothing new recorded.\n");
});
