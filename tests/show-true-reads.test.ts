// Show what is true, the readers (round 2 plan, phase 2; reads H1, H2, H3, M3, M4, 29 Nov 2026). A replaced fact is
// never shown as current; the deep is tagged where it is reached; dreams and gists keep to their own section of
// search; a theme through time keeps its nearest memories; a memory is shown as it now reads. These invert the
// audit's probes R1, R2, R3a-d, R4 and R6. Names and memories are invented.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { dbOf } from "../src/db";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { archiveObservation } from "../src/shared/archive-observation";
import { handleMindSearch } from "../src/tools/mind/search";
import { handleDreamSurface } from "../src/tools/dream/surface";
import { graphLookVerb } from "../src/tools/graph/look";
import { handleMindSit } from "../src/tools/mind/sit";
import { handleEpisodeRecall } from "../src/tools/episode/recall";
import { handleBondEnter } from "../src/tools/bond/enter";
import { readRisingCandidates, risingSourcesFor } from "../src/tools/ritual/orient-reads";
import { vectorUpsert } from "../src/vectors";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";

/** A unit vector `deg` degrees from the query (which sits at 0): cosine = cos(deg). */
function at(deg: number): number[] {
  const v = Array.from({ length: 768 }, () => 0);
  v[0] = Math.cos((deg * Math.PI) / 180);
  v[1] = Math.sin((deg * Math.PI) / 180);
  return v;
}

let t: TestDb;
let restore: () => void;
before(async () => {
  t = await startTestDb({ MIND_API_KEY: "k" });
  await allowExternalFlowsForTests(t);
  restore = setEmbedderForTests(async () => at(0));
});
after(async () => { restore(); await t.stop(); });
beforeEach(async () => {
  await t.db.exec(`TRUNCATE observations, journals, entities, embeddings, dreams, memory_links, citations, subconscious, threads, deep_moves RESTART IDENTITY CASCADE;`);
  await allowExternalFlowsForTests(t, "external_embedding");
});

const one = async <T,>(sql: string, p: unknown[] = []) => (await t.db.query<T>(sql, p)).rows[0];
const vec = (id: string, deg: number, metadata: Record<string, unknown>) =>
  vectorUpsert(dbOf(t.env), [{ id, values: at(deg), model: WORKERS_EMBEDDING_MODEL, metadata }]);
async function entity(name: string, type = "person"): Promise<number> {
  return (await one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1,$2) RETURNING id`, [name, type])).id;
}
/** An observation with a vector at `deg` (null: no vector). `extra` is a SET clause run after the insert. */
async function obs(ent: number, name: string, content: string, deg: number | null, o: { extra?: string; addedAt?: string; weight?: string } = {}): Promise<number> {
  const id = (await one<{ id: number }>(
    `INSERT INTO observations (entity_id, content, weight, added_at) VALUES ($1,$2,$3, COALESCE($4::timestamptz, now() - interval '2 days')) RETURNING id`,
    [ent, content, o.weight ?? "medium", o.addedAt ?? null])).id;
  if (o.extra) await t.db.query(`UPDATE observations SET ${o.extra} WHERE id = $1`, [id]);
  if (deg !== null) await vec(`obs-${ent}-${id}`, deg, { source: "observation", entity: name, content });
  return id;
}
async function dream(content: string, deg: number): Promise<void> {
  const id = (await one<{ id: number }>(`INSERT INTO dreams (dream_date, content, created_at) VALUES ('2026-11-20',$1,NOW()) RETURNING id`, [content])).id;
  await vec(`dream-${id}`, deg, { source: "dream", content, dream_date: "2026-11-20" });
}
const superseded = (by: number) => ({ extra: `superseded_by = ${by}, valid_until = now() - interval '1 day'` });
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

test("R3a dream_surface: a replaced fact does not surface, and no surfacing is written for it", async () => {
  const e = await entity("Wren");
  const newer = await obs(e, "Wren", "Wren lives in York now", 4, { weight: "heavy" });
  const old = await obs(e, "Wren", "Wren lives in Leeds", 1, { ...superseded(newer), weight: "heavy" });
  const out = await handleDreamSurface(t.env, { kind: "resonant", query: "where does Wren live" });
  assert.doesNotMatch(out, /Leeds/, out);
  assert.match(out, /York/, out);
  const row = await one<{ surface_count: number | null }>(`SELECT surface_count FROM observations WHERE id = $1`, [old]);
  assert.ok(!row.surface_count, "nothing surfaced, nothing written");
  // The queue it falls back to, with no query, holds to the same rule.
  const queue = await handleDreamSurface(t.env, { kind: "resonant" });
  assert.doesNotMatch(queue, /Leeds/, queue);
});

test("R3b mind_sit by query sits with the current memory, not the replaced one", async () => {
  const e = await entity("Wren");
  const newer = await obs(e, "Wren", "we made up after the argument", 6, { weight: "heavy" });
  const old = await obs(e, "Wren", "the argument with Wren still hurts", 1, { ...superseded(newer), weight: "heavy" });
  await handleMindSit(t.env, { query: "the argument", sit_note: "it is softer now" });
  const sat = await one<{ id: number }>(`SELECT id FROM observations WHERE sit_count > 0`);
  assert.notEqual(sat.id, old);
  assert.equal(sat.id, newer);
});

test("mind_sit by text finds as mind_edit does: literally, live only, and asks when several match", async () => {
  const e = await entity("Wren");
  const newer = await obs(e, "Wren", "the 50% sale at the market", null);
  await obs(e, "Wren", "the 50% sale at the market was a trick", null, superseded(newer));
  await obs(e, "Wren", "the 5000 sale at the market", null);
  // '%' is the text itself, not a wildcard; the replaced line is not a candidate.
  const reply = await handleMindSit(t.env, { text_match: "50% sale", sit_note: "a good day" });
  assert.match(reply, new RegExp(`#${newer}\\b`), reply);
  assert.equal((await one<{ n: number }>(`SELECT COUNT(*)::int AS n FROM observations WHERE sit_count > 0`)).n, 1);
  assert.equal((await one<{ id: number }>(`SELECT id FROM observations WHERE sit_count > 0`)).id, newer);
  // Two live memories hold the text and neither is it whole: nothing is written, and both are listed.
  const two = await handleMindSit(t.env, { text_match: "sale at the market", sit_note: "which one?" });
  assert.match(two, /Nothing was written/, two);
  assert.equal((await one<{ n: number }>(`SELECT COUNT(*)::int AS n FROM observations WHERE sit_count > 0`)).n, 1);
});

test("R3c bond_enter does not list a replaced fact as recent", async () => {
  const e = await entity("Juno");
  const newer = await obs(e, "Juno", "Juno moved to York", null, { addedAt: daysAgo(20) });
  await obs(e, "Juno", "Juno lives in Leeds", null, { ...superseded(newer), addedAt: daysAgo(20) });
  await t.db.query(`UPDATE observations SET person_id = entity_id`);
  const out = await handleBondEnter(t.env, { name: "Juno" });
  assert.doesNotMatch(out, /Leeds/, out);
  assert.match(out, /York/, out);
});

test("R3d Rising at landing draws no replaced fact", async () => {
  const e = await entity("Juno");
  const newer = await obs(e, "Juno", "Juno moved to York", null, { weight: "light", addedAt: daysAgo(20) });
  await obs(e, "Juno", "Juno lives in Leeds", null, { ...superseded(newer), weight: "heavy", addedAt: daysAgo(20) });
  await obs(e, "Juno", "Juno's garden in summer", null, { weight: "heavy", addedAt: daysAgo(20), extra: `valid_until = now() - interval '3 days'` });
  const got = await readRisingCandidates(t.env, 10);
  assert.ok(!got.some((g) => /Leeds|garden/.test(g.content)), JSON.stringify(got));
});

test("Rising raises a gist's sources, a resting one too, but not one replaced or let go", async () => {
  const juno = await entity("Juno");
  const wren = await entity("Wren");
  const kai = await entity("Kai");
  const newer = await obs(juno, "Juno", "Juno moved to York", null);
  const replaced = await obs(juno, "Juno", "Juno lives in Leeds", null, superseded(newer));
  const letGo = await obs(wren, "Wren", "Wren's old bicycle", null);
  await archiveObservation(t.env, letGo, { by: "self", rule: "let_go" });
  const resting = await obs(kai, "Kai", "Kai's laugh on the pier", null, { extra: `archived_at = now() - interval '1 day'` });
  const gist = (await one<{ id: number }>(`INSERT INTO observations (entity_id, content, weight, source, known_as, added_at)
    VALUES ($1, 'the three of them, that year', 'heavy', 'consolidated', 'derived', now() - interval '20 days') RETURNING id`, [juno])).id;
  for (const s of [replaced, letGo, resting]) {
    await t.db.query(`INSERT INTO citations (derived_table, derived_id, source_table, source_id, role, pass) VALUES ('observations', $1, 'observations', $2, 'summarizes', 'consolidation')`, [gist, String(s)]);
  }
  const risen = await risingSourcesFor(t.env, [{ id: gist, content: "the three of them, that year", entity_name: "Juno", weight: "heavy", known_as: "derived", source: "consolidated", emotion: null } as never], 5);
  assert.deepEqual(risen.map((r) => r.id), [resting]);
});

test("R4 graph_look lists a memory still valid until next month, tags the deep, and leaves out the replaced", async () => {
  const p = await entity("Harbour Flat", "place");
  await obs(p, "Harbour Flat", "staying here until the new year", null, { extra: `valid_until = now() + interval '30 days'` });
  await obs(p, "Harbour Flat", "the kettle is broken", null);
  await obs(p, "Harbour Flat", "the blue shutters", null, { extra: `archived_at = now() - interval '1 day'` });
  const fixed = await obs(p, "Harbour Flat", "the kettle works again", null);
  await obs(p, "Harbour Flat", "the boiler is out", null, superseded(fixed));
  const out = await graphLookVerb(t.env, { name: "Harbour Flat" });
  assert.match(out, /until the new year/, out);
  assert.match(out, /Observations \(4\)/, out);
  assert.match(out, /the blue shutters \[in the deep\]/, out);
  assert.doesNotMatch(out, /boiler/, out);
});

test("graph_look on a person counts live memories only", async () => {
  const p = await entity("Juno");
  const newer = await obs(p, "Juno", "Juno moved to York", null);
  await obs(p, "Juno", "Juno lives in Leeds", null, superseded(newer));
  await obs(p, "Juno", "Juno's old flat", null, { extra: `archived_at = now() - interval '1 day'` });
  await t.db.query(`UPDATE observations SET person_id = entity_id`);
  const out = await graphLookVerb(t.env, { name: "Juno" });
  assert.match(out, /Observations: 1\b/, out);
});

test("R2 episode_recall on a theme keeps the nearest memories, then orders them by date", async () => {
  const e = await entity("Wren");
  for (let i = 0; i < 50; i++) {
    await obs(e, "Wren", `RELEVANT the lighthouse with Wren ${i}`, i * 0.1, { addedAt: `2025-03-01T${String(i % 24).padStart(2, "0")}:00:00Z` });
  }
  for (let i = 0; i < 60; i++) {
    await obs(e, "Wren", `unrelated chore ${i}`, 70 + i * 0.2, { addedAt: new Date(Date.now() - i * 3_600_000).toISOString() });
  }
  const out = await handleEpisodeRecall(t.env, { query: "the lighthouse" });
  assert.equal((out.match(/RELEVANT/g) ?? []).length, 50, out.split("\n").slice(0, 6).join("\n"));
  assert.doesNotMatch(out, /unrelated chore/);
  // Few asked for: the nearest few, told in the order they happened.
  const few = await handleEpisodeRecall(t.env, { query: "the lighthouse", n_results: 3 });
  const ids = [...few.matchAll(/with Wren (\d+)/g)].map((m) => Number(m[1]));
  assert.deepEqual([...ids].sort((a, b) => a - b), [0, 1, 2], few);
  assert.deepEqual(ids, [0, 1, 2], "ordered by when they happened");
});

test("episode_recall on a theme tags a replaced line and one in the deep, and shows the words as they now read", async () => {
  const e = await entity("Wren");
  const newer = await obs(e, "Wren", "the lighthouse keeper is Juno now", 3);
  await obs(e, "Wren", "the lighthouse keeper is Kai", 1, superseded(newer));
  await obs(e, "Wren", "the lighthouse in fog", 2, { extra: `archived_at = now() - interval '1 day'` });
  const edited = await obs(e, "Wren", "the lighthouse was white", 4);
  await t.db.query(`UPDATE observations SET content = 'the lighthouse was painted red' WHERE id = $1`, [edited]);
  const out = await handleEpisodeRecall(t.env, { query: "the lighthouse" });
  assert.match(out, /keeper is Kai \[replaced\]/, out);
  assert.match(out, /in fog \[in the deep\]/, out);
  assert.match(out, /keeper is Juno now \[#/, out);
  assert.match(out, /painted red/, out);
  assert.doesNotMatch(out, /was white/, out);
});

test("R6 mind_search shows a memory as it now reads, not the vector's old words", async () => {
  const e = await entity("Wren");
  const id = await obs(e, "Wren", "Wren likes green tea", 2);
  await t.db.query(`UPDATE observations SET content = 'Wren gave up tea for coffee' WHERE id = $1`, [id]);
  await obs(e, "Wren", "the walk was cold", 5);
  const out = await handleMindSearch(t.env, { query: "what does Wren drink" });
  assert.match(out, /gave up tea/, out);
  assert.doesNotMatch(out, /likes green tea/, out);
});

test("R1 mind_search: dreams nearer than the memories never take a memory's place", async () => {
  const e = await entity("Wren");
  for (let i = 0; i < 5; i++) await dream(`dream ${i} of water`, i);
  for (let i = 0; i < 5; i++) await obs(e, "Wren", `lived fact ${i}`, 20 + i);
  const out = await handleMindSearch(t.env, { query: "quiet evening", n_results: 5 });
  for (let i = 0; i < 5; i++) assert.match(out, new RegExp(`lived fact ${i}`), out);
  // The dreams still have their own place, after the memories.
  assert.match(out, /dream 0 of water/, out);
});
