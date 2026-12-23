// Search plan 2026-10-11, step 4: on mind_search, an archived candidate scores
// ARCHIVED_DEMOTION lower in the composite, so a fresh memory of similar
// meaning outranks an archived one. Archived rows are ranked lower, not
// removed: shown (tagged [in the deep, ranked down], with the score from before)
// while they make n_results. A quiet belief is exempt. And what a search shows
// counts as no access (Corin, 25 Oct 2026: being seen is not being used); sitting with a memory, opening it by id and linking it do.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { compositeScore, handleMindSearch, isDemoted } from "../src/tools/mind/search";
import { unaccessedPenaltySql } from "../src/daemon/novelty";
import { archiveCandidatesSql } from "../src/daemon/archive";
import { HOUSE_FORGETTING } from "../src/shared/mind-settings";
import { handleMindSit } from "../src/tools/mind/sit";
import { handleMindLink } from "../src/tools/mind/link";
import { handleEpisodeRecall } from "../src/tools/episode/recall";
import { SEARCH_SCORING } from "../src/shared/constants";
import { BASELINE_THRESHOLDS } from "../src/shared/thresholds";

const ARCHIVED_DEMOTION = BASELINE_THRESHOLDS.archivedDemotion;
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { holdBaselineBarsForTests } from "./helpers/bars";
import { ARCHIVED_RANKED_DOWN_TAG } from "../src/voice/memory";
import { dbOf } from "../src/db";

// These fixtures craft their cosines against the baseline bars, not the Workers bars.
holdBaselineBarsForTests();

// The query sits on axis 0. A vector with cosine `cos` to it: unit length,
// tipped towards axis 1 by tan(acos(cos)).
const vecAtCosine = (cos: number) => {
  const v = Array.from({ length: 768 }, () => 0);
  v[0] = cos;
  v[1] = Math.sqrt(1 - cos * cos);
  return `[${v.join(",")}]`;
};

let t: TestDb;
let percy: number | undefined;
// What each seeded memory's access count was seeded at, to put back between searches
// (a search writes access for what it shows, which would move the next one's scores).
let seeded: Array<[number, number]> = [];
let restoreEmbedder: () => void;

before(async () => {
  t = await startTestDb({ MIND_API_KEY: "test-key" });
  await allowExternalFlowsForTests(t);
  restoreEmbedder = setEmbedderForTests(async () => {
    const v = Array.from({ length: 768 }, () => 0);
    v[0] = 1;
    return v;
  });
});
after(async () => {
  restoreEmbedder();
  await t.stop();
});
beforeEach(async () => {
  percy = undefined;
  seeded = [];
  await t.db.exec(`
    TRUNCATE observations, entities, embeddings, subconscious, images, memory_links, ageing_armed RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key = 'ageing';
  `);
});

async function settle() {
  await new Promise((r) => setTimeout(r, 80));
}

/** Wait for the search's access write, then put every seeded count back and clear last_accessed_at. */
async function restoreAccess() {
  await settle();
  for (const [id, n] of seeded) await t.db.query(`UPDATE observations SET access_count = $2, last_accessed_at = NULL WHERE id = $1`, [id, n]);
}

async function accessOf(id: number): Promise<{ count: number; last: unknown }> {
  const r = (await t.db.query<{ access_count: number; last_accessed_at: unknown }>(
    `SELECT COALESCE(access_count, 0) AS access_count, last_accessed_at FROM observations WHERE id = $1`, [id])).rows[0];
  return { count: Number(r.access_count), last: r.last_accessed_at };
}

interface Seed {
  weight: string;
  daysOld: number;
  accessCount: number;
  archived: boolean;
  cosine: number;
  content: string;
}


async function seed(o: Seed): Promise<number> {
  percy ??= (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Percy', 'person') RETURNING id`)).rows[0].id;
  const { rows } = await t.db.query<{ id: number }>(
    `INSERT INTO observations (entity_id, content, weight, added_at, access_count, archived_at)
     VALUES ($1, $2, $3, NOW() - ($4 || ' days')::interval, $5, ${o.archived ? "NOW() - interval '100 days'" : "NULL"}) RETURNING id`,
    [percy, o.content, o.weight, String(o.daysOld), o.accessCount],
  );
  const id = rows[0].id;
  seeded.push([id, o.accessCount]);
  await t.db.query(
    `INSERT INTO embeddings (id, source_type, source_id, embedding, content, metadata, embedding_model) VALUES ($1, 'observation', $2, $3, '', $4, '@cf/google/embeddinggemma-300m')`,
    [`obs-${percy}-${id}`, id, vecAtCosine(o.cosine), JSON.stringify({ source: "observation", entity: "Percy", content: o.content })],
  );
  return id;
}

/**
 * Corin's miss, in shape ("Who is Percy to Tova... right now?"): an archived
 * heavy memory from months back that has been shown often, a little closer in
 * meaning, against last night's medium one.
 */
async function corinsCase() {
  const old = await seed({ weight: "heavy", daysOld: 300, accessCount: 20, archived: true, cosine: 0.86, content: "Percy is the cat who owns the porch (old, archived)" });
  const fresh = await seed({ weight: "medium", daysOld: 0.5, accessCount: 0, archived: false, cosine: 0.78, content: "Percy slept on Tova's feet last night (fresh)" });
  return { old, fresh };
}

/** The Memories section: Closest above it also names rows the section's cut leaves out. */
const memoriesOf = (out: string) => out.slice(out.indexOf("**Memories:**"));

const at = (out: string, needle: string) => {
  const i = out.indexOf(needle);
  assert.ok(i >= 0, `"${needle}" is in the output:\n${out}`);
  return i;
};

// ============================================================================
// the arithmetic
// ============================================================================

test("compositeScore: the demotion is ARCHIVED_DEMOTION, only for archived facts", () => {
  const now = Date.now();
  const facts = { addedAt: new Date(now - 300 * 86400000).toISOString(), weight: "heavy", accessCount: 20 };
  const plain = compositeScore(0.86, facts, now);
  // Not archived: the plain score.
  assert.equal(compositeScore(0.86, { ...facts, archived: false }, now), plain);
  // Archived: lowered by the constant, no other term moves.
  assert.equal(compositeScore(0.86, { ...facts, archived: true }, now), plain - ARCHIVED_DEMOTION);
});

test("Corin's case by the constants: an archived heavy memory would beat a fresh one without the demotion, and loses to it with it", () => {
  const now = Date.now();
  const oldFacts = { addedAt: new Date(now - 300 * 86400000).toISOString(), weight: "heavy", accessCount: 20 };
  const fresh = compositeScore(0.78, { addedAt: new Date(now - 0.5 * 86400000).toISOString(), weight: "medium", accessCount: 0, archived: false }, now);
  const undemoted = compositeScore(0.86, { ...oldFacts, archived: false }, now);
  assert.ok(undemoted > fresh, `undemoted: ${undemoted} > ${fresh}`);
  const demoted = compositeScore(0.86, { ...oldFacts, archived: true }, now);
  assert.ok(demoted < fresh, `demoted: ${demoted} < ${fresh}`);
  // The demotion is worth a cosine gap of ARCHIVED_DEMOTION / alpha.
  assert.equal(ARCHIVED_DEMOTION / SEARCH_SCORING.alpha, 0.3);
});

// ============================================================================
// the archived demotion
// ============================================================================

test(`the fresh memory ranks first and the archived one, if it makes the cut, is tagged ranked down and shows its score from before`, async () => {
  await corinsCase();
  const pct = (out: string, s: string) => Number(new RegExp(`\\(([0-9.]+)%\\)\\n[^\\n]*${s.replace(/[()]/g, "\\$&")}`).exec(out)?.[1]);
  const out = await handleMindSearch(t.env, { query: "Who is Percy to Tova right now" });
  assert.ok(at(out, "(fresh)") < at(out, "(old, archived)"), out);
  assert.ok(out.includes(`**[observation] Percy**${ARCHIVED_RANKED_DOWN_TAG}`), out);
  assert.doesNotMatch(out, /\[in the deep\]/);
  // The number beside it is not its rank: it is what it scored before the demotion.
  assert.ok(pct(out, "(old, archived)") > pct(out, "(fresh)"), "listed second, shown higher: the tag says why");
});

test(`with a small n_results the demotion can drop an archived row past the cut; with room it is shown`, async () => {
  await corinsCase();
  // The pool is n_results wide unless something widens it (a type filter does, word matches can),
  // so the demotion can only drop a row when the pool is wider than n_results.
  const query = { query: "Who is Percy to Tova right now", n_results: 1, type: "observation" };
  const on = await handleMindSearch(t.env, query);
  await restoreAccess();
  assert.match(memoriesOf(on), /\(fresh\)/);
  assert.doesNotMatch(memoriesOf(on), /\(old, archived\)/, "ranked down past n_results = 1: not in the section");
  const room = await handleMindSearch(t.env, { ...query, n_results: 2 });
  assert.match(memoriesOf(room), /\(fresh\)[\s\S]*\(old, archived\)/);
});

test(`the demotion touches only archived rows: the heavy, often-read live one stays ahead`, async () => {
  await seed({ weight: "heavy", daysOld: 300, accessCount: 20, archived: false, cosine: 0.86, content: "an old live one" });
  await seed({ weight: "medium", daysOld: 0.5, accessCount: 0, archived: false, cosine: 0.78, content: "a fresh live one" });
  const out = await handleMindSearch(t.env, { query: "Percy" });
  await restoreAccess();
  assert.ok(at(out, "an old live one") < at(out, "a fresh live one"), out);
  assert.doesNotMatch(out, /ranked down/);
});

// ============================================================================
// access: being shown is not being used (Corin, 25 Oct 2026)
// ============================================================================

const SAT = "sat with it";

/** Every access field of the observations (and one image), as forgetting and ranking read them. */
async function accessState(imgId?: number) {
  const o = (await t.db.query<{ id: number; access_count: number; last_accessed_at: unknown; linked_at: unknown }>(
    `SELECT id, COALESCE(access_count, 0) AS access_count, last_accessed_at, linked_at FROM observations ORDER BY id`)).rows;
  const img = imgId === undefined ? null : (await t.db.query(`SELECT COALESCE(access_count, 0) AS access_count, last_accessed_at FROM images WHERE id = $1`, [imgId])).rows[0];
  return JSON.stringify({ o, img });
}

test("mind_search records no access for what it shows: observations and dreams-in-reading alike, text unchanged by the absence; a stored image is never shown", async () => {
  const { old, fresh } = await corinsCase();
  await seed({ weight: "light", daysOld: 40, accessCount: 3, archived: false, cosine: 0.7, content: "a third, live, lighter one" });
  const imgId = (await t.db.query<{ id: number }>(`INSERT INTO images (path, description) VALUES ('percy.jpg', 'Percy on the porch') RETURNING id`)).rows[0].id;
  await t.db.query(
    `INSERT INTO embeddings (id, source_type, source_id, embedding, content, metadata, embedding_model) VALUES ($1, 'image', $2, $3, '', $4, '@cf/google/embeddinggemma-300m')`,
    [`img-${imgId}`, imgId, vecAtCosine(0.88), JSON.stringify({ source: "image", description: "Percy on the porch", entity: "Percy" })]);
  const before = await accessState(imgId);
  const first = await handleMindSearch(t.env, { query: "Percy" });
  await settle();
  assert.doesNotMatch(first, /img-|Percy on the porch/, "the stored image is kept, and never shown (the image feature is removed)");
  assert.match(first, /\(fresh\)/);
  assert.doesNotMatch(first, /https?:\/\//i, "no host name");
  assert.equal(await accessState(imgId), before, "nothing about access moved");
  assert.equal((await accessOf(old)).count, 20);
  assert.equal((await accessOf(fresh)).last, null);
  // And again: shown twice is still not used, and the text is the same.
  assert.equal(await handleMindSearch(t.env, { query: "Percy" }), first);
  await settle();
  assert.equal(await accessState(imgId), before);
});

test("a memory that keeps turning up in search is still untouched to the archive pass and to decay; a memory sat with is not", async () => {
  const ago = (d: number) => `NOW() - INTERVAL '${d} days'`;
  const candidates = async () => (await dbOf(t.env).many(
    `SELECT o.id FROM observations o WHERE o.id IN (${archiveCandidatesSql(HOUSE_FORGETTING, ago)}) ORDER BY o.id`)).map((r) => Number(r.id));
  const shownOne = await seed({ weight: "light", daysOld: 400, accessCount: 0, archived: false, cosine: 0.9, content: "old and light, shown by search" });
  const satWith = await seed({ weight: "light", daysOld: 400, accessCount: 0, archived: false, cosine: 0.2, content: "old and light, sat with" });
  await t.db.exec(`UPDATE observations SET novelty_score = 1.0`);

  const out = await handleMindSearch(t.env, { query: "Percy", n_results: 1 });
  await settle();
  assert.match(out, /shown by search/);
  assert.deepEqual(await candidates(), [shownOne, satWith], "shown many times, still a candidate");
  // The decay of the unaccessed (part of the Novelty recalc since 27 Nov 2026), on a score of 1.0.
  const novelty = async (id: number) => Number((await t.db.query<{ n: number }>(`SELECT ${unaccessedPenaltySql("1.0")} AS n FROM observations WHERE id = $1`, [id])).rows[0].n);
  assert.ok((await novelty(shownOne)) < 1.0, "shown, not used: it fades");

  // Sitting with one is touching it.
  await t.db.exec(`UPDATE observations SET novelty_score = 1.0`);
  await handleMindSit(t.env, { observation_id: satWith, sit_note: SAT });
  assert.ok((await novelty(satWith)) === 1.0, "sat with: spared");
  assert.ok((await novelty(shownOne)) < 1.0);
});

test("a memory's rank does not rise for being shown: its score is the same after six searches", async () => {
  const a = await seed({ weight: "medium", daysOld: 5, accessCount: 0, archived: false, cosine: 0.80, content: "the one that keeps being shown" });
  const score = (out: string) => {
    const n = Number(/\((\d+\.\d)%\)\nthe one that keeps being shown/.exec(out)?.[1]);
    assert.ok(Number.isFinite(n), out);
    return n;
  };
  const start = score(await handleMindSearch(t.env, { query: "Percy" }));
  for (let i = 0; i < 6; i++) await handleMindSearch(t.env, { query: "Percy" });
  await settle();
  assert.equal(score(await handleMindSearch(t.env, { query: "Percy" })), start);
  assert.equal((await accessOf(a)).count, 0);
});

test("mind_sit is a touch: the sit is counted, and so are access_count and last_accessed_at, by id, by text and by meaning", async () => {
  const { old, fresh } = await corinsCase();
  assert.equal((await accessOf(fresh)).last, null);
  await handleMindSit(t.env, { observation_id: fresh, sit_note: SAT });
  assert.equal((await accessOf(fresh)).count, 1);
  assert.notEqual((await accessOf(fresh)).last, null);
  // By text; the other memory is untouched.
  await handleMindSit(t.env, { text_match: "cat who owns the porch", sit_note: SAT });
  assert.equal((await accessOf(old)).count, 21);
  assert.equal((await accessOf(fresh)).count, 1);
  // By meaning (the query embeds onto axis 0; the closest observation is the old one).
  await handleMindSit(t.env, { query: "Percy", sit_note: SAT });
  assert.equal((await accessOf(old)).count, 22);
  // The sit itself is as ever: counted, with its note.
  const sits = (await t.db.query<{ sit_count: number; last_sat_at: unknown }>(`SELECT sit_count, last_sat_at FROM observations WHERE id = $1`, [old])).rows[0];
  assert.equal(Number(sits.sit_count), 2);
  assert.notEqual(sits.last_sat_at, null);
  // A sit on nothing writes nothing.
  assert.equal(await handleMindSit(t.env, { observation_id: 999999, sit_note: SAT }), "There is no such observation. Nothing was written.");
});

test("opening a memory by id (episode_recall observation) is a touch: access_count and last_accessed_at", async () => {
  const { fresh } = await corinsCase();
  await handleEpisodeRecall(t.env, { scope: "observation", observation_id: fresh });
  await settle();
  assert.equal((await accessOf(fresh)).count, 1);
  assert.notEqual((await accessOf(fresh)).last, null);
});

test("linking a memory (mind_link) is a touch by link: linked_at moves, access fields do not", async () => {
  const { old, fresh } = await corinsCase();
  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('links', 'true'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
  const linked = async (id: number) => (await t.db.query<{ linked_at: unknown }>(`SELECT linked_at FROM observations WHERE id = $1`, [id])).rows[0].linked_at;
  assert.equal(await linked(old), null);
  const reply = await handleMindLink(t.env, { from: { t: "observations", id: fresh }, to: { t: "observations", id: old }, kind: "continues" });
  assert.match(String(reply), /[Ll]inked/, String(reply));
  assert.notEqual(await linked(old), null, "the memory linked to is touched by link");
  assert.notEqual(await linked(fresh), null);
  assert.equal((await accessOf(old)).count, 20, "access_count is not moved by a link");
  assert.equal((await accessOf(old)).last, null);
});

// ============================================================================
// quiet beliefs, and the forgetting engine
// ============================================================================

test("isDemoted: archived, and not a quiet belief", () => {
  const quiet = new Set(["observations:7"]);
  assert.equal(isDemoted("2026-01-01", 5, quiet), true);
  assert.equal(isDemoted("2026-01-01", 7, quiet), false, "a quiet belief stays where it ranks");
  assert.equal(isDemoted(null, 5, quiet), false, "not archived");
  assert.equal(isDemoted("2026-01-01", null, quiet), true);
});

test("a quiet archived belief of an armed mind is not demoted, so its overturn line survives a small n_results; an archived row that is not quiet still is", async () => {
  const belief = await seed({ weight: "heavy", daysOld: 300, accessCount: 0, archived: true, cosine: 0.86, content: "Percy will never come inside (belief)" });
  await seed({ weight: "heavy", daysOld: 300, accessCount: 0, archived: true, cosine: 0.85, content: "Percy is a cat (plain archived)" });
  await seed({ weight: "medium", daysOld: 0.5, accessCount: 0, archived: false, cosine: 0.78, content: "Percy slept on Tova's feet (fresh)" });
  const by = await seed({ weight: "medium", daysOld: 2, accessCount: 0, archived: false, cosine: 0.1, content: "Percy came inside after all" });
  await t.db.query(
    `INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by, judgment, reason, shadow, created_at, resolved_at)
     VALUES ('observations', $1, 'observations', $2, 'history', 'overturned', 'confirmed', 'lived', 'self', NULL, NULL, false, NOW() - interval '2 days', NULL)`,
    [String(by), String(belief)]);
  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('ageing', 'true'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`);
  await t.db.query(`INSERT INTO ageing_armed (id, armed_at, links) VALUES (1, NOW() - interval '10 days', 31)`);
  await t.db.query(`UPDATE mind_settings SET updated_at = (SELECT armed_at FROM ageing_armed) - interval '1 minute' WHERE key = 'ageing'`);

  const out = await handleMindSearch(t.env, { query: "Percy", n_results: 2, type: "observation" });
  await restoreAccess();
  // The quiet belief keeps its place (first), the plain archived one falls behind the fresh one and out.
  const memories = memoriesOf(out);
  assert.match(memories, /\(belief\)/, out);
  assert.match(memories, /\(fresh\)/, out);
  assert.doesNotMatch(memories, /\(plain archived\)/, out);
  assert.ok(out.includes(`observation #${belief}`), `the overturn line follows: ${out}`);
  assert.ok(out.includes(`**[observation] Percy** [in the deep]`), "an exempt row keeps the plain tag, not ranked down");
});

test("episode_recall {query} (thread back) lists without opening: no access is written, while opening by id still counts", async () => {
  const { old, fresh } = await corinsCase();
  const before = await accessState();
  const out = await handleEpisodeRecall(t.env, { query: "Percy" });
  await settle();
  assert.match(out, /TRACED BACK/);
  assert.match(out, /fresh/);
  assert.equal(await accessState(), before, "listed, not touched");
  await handleEpisodeRecall(t.env, { scope: "observation", observation_id: old });
  await settle();
  assert.equal((await accessOf(old)).count, 21);
  assert.equal((await accessOf(fresh)).count, 0);
});

test("the house forgetting rule counts a link as a touch: a memory linked recently is no archive candidate, one only shown in search is", async () => {
  const ago = (d: number) => `NOW() - INTERVAL '${d} days'`;
  const candidates = async () => (await dbOf(t.env).many(
    `SELECT o.id FROM observations o WHERE o.id IN (${archiveCandidatesSql(HOUSE_FORGETTING, ago)}) ORDER BY o.id`)).map((r) => Number(r.id));
  const linkedOne = await seed({ weight: "light", daysOld: 400, accessCount: 0, archived: false, cosine: 0.2, content: "old and light, linked a week ago" });
  const shownOne = await seed({ weight: "light", daysOld: 400, accessCount: 0, archived: false, cosine: 0.9, content: "old and light, only shown in search" });
  await t.db.query(`UPDATE observations SET linked_at = NOW() - interval '7 days' WHERE id = $1`, [linkedOne]);
  assert.deepEqual(HOUSE_FORGETTING.touch, ["link"]);
  await handleMindSearch(t.env, { query: "Percy", n_results: 1 });
  await settle();
  assert.deepEqual(await candidates(), [shownOne]);
});
