import assert from "node:assert/strict";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { handleMindSearch } from "../src/tools/mind/search";
import { handleApiSearch } from "../src/http/handlers/search";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { fuseRankings, pickShown } from "../src/shared/hybrid-search";
import { ACCESS_GROWTH_RATE, RECENCY_DECAY_RATE, SEARCH_SCORING } from "../src/shared/constants";
import { WORKERS_THRESHOLDS } from "../src/shared/thresholds";

// These searches run on Workers vectors, so the demotions and boosts are Workers' (item 10).
const { archivedDemotion: ARCHIVED_DEMOTION, recordFirstDemotion: RECORD_FIRST_DEMOTION, searchMoodBoost: SEARCH_MOOD_BOOST } = WORKERS_THRESHOLDS;
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { WORD_MATCH_LABEL } from "../src/voice/memory";
import { dbOf } from "../src/db";
import { vectorLexical, vectorSearch, vectorUpsert } from "../src/vectors";
import { failWhen } from "./helpers/spy-db";

// Unit vector along axis 0, tipped towards axis 1 by `tilt`: the smaller the
// tilt, the closer to the query (which sits on axis 0). Cosine to the query
// is 1/sqrt(1 + tilt²).
const vec = (tilt: number) => {
  const v = Array.from({ length: 768 }, () => 0);
  v[0] = 1;
  v[1] = tilt;
  const m = Math.hypot(1, tilt);
  return v.map((x) => x / m);
};
const cosine = (tilt: number) => 1 / Math.hypot(1, tilt);

let t: TestDb;
let restore: () => void;

before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
});
after(async () => {
  await t.stop();
});
beforeEach(async () => {
  // Every query embeds onto axis 0; no test reaches the embedding API.
  restore = setEmbedderForTests(async () => vec(0));
  await t.db.exec(
    `DELETE FROM embeddings; DELETE FROM observations; DELETE FROM entities;
     DELETE FROM journals; DELETE FROM dreams; DELETE FROM subconscious;`,
  );
});
afterEach(() => restore());

async function entityId(): Promise<number> {
  const found = (await t.db.query<{ id: number }>(`SELECT id FROM entities WHERE name = 'Maud'`)).rows[0];
  if (found) return found.id;
  return (
    await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Maud', 'person') RETURNING id`)
  ).rows[0].id;
}

/** An observation row plus its vector, stored the way production stores it (VECTORS.upsert). */
async function addObservation(
  content: string,
  tilt: number,
  opts: { weight?: string; daysAgo?: number; accessCount?: number; archived?: boolean } = {},
) {
  const eid = await entityId();
  const { rows } = await t.db.query<{ id: number }>(
    `INSERT INTO observations (entity_id, content, weight, added_at, access_count, archived_at)
     VALUES ($1, $2, $3, NOW() - make_interval(days => $4), $5, $6) RETURNING id`,
    [eid, content, opts.weight ?? "medium", opts.daysAgo ?? 0, opts.accessCount ?? 0, opts.archived ? new Date() : null],
  );
  const id = `obs-${eid}-${rows[0].id}`;
  await vectorUpsert(dbOf(t.env), [{ id, values: vec(tilt), model: WORKERS_EMBEDDING_MODEL, metadata: { source: "observation", entity: "Maud", content } }]);
  return id;
}

async function addJournal(content: string, tilt: number, daysAgo = 0) {
  const { rows } = await t.db.query<{ id: number }>(
    `INSERT INTO journals (entry_date, content, created_at) VALUES ('2026-09-21', $1, NOW() - make_interval(days => $2)) RETURNING id`,
    [content, daysAgo],
  );
  const id = `journal-${rows[0].id}`;
  await vectorUpsert(dbOf(t.env), [{ id, values: vec(tilt), model: WORKERS_EMBEDDING_MODEL, metadata: { source: "journal", title: "2026-09-21", content } }]);
  return id;
}

async function addDream(content: string, tilt: number, daysAgo = 0) {
  const { rows } = await t.db.query<{ id: number }>(
    `INSERT INTO dreams (dream_date, content, created_at) VALUES ('2026-09-20', $1, NOW() - make_interval(days => $2)) RETURNING id`,
    [content, daysAgo],
  );
  const id = `dream-${rows[0].id}`;
  await vectorUpsert(dbOf(t.env), [{
    id, values: vec(tilt), model: WORKERS_EMBEDDING_MODEL, metadata: { source: "dream", content, dream_date: "2026-09-20", recurring: "no" },
  }]);
  return id;
}

/** The composite as mind_search computes it, written out independently. */
function composite(similarity: number, weight: number, daysAgo: number, accessCount: number) {
  return SEARCH_SCORING.alpha * similarity +
    SEARCH_SCORING.beta * Math.exp(-RECENCY_DECAY_RATE * daysAgo) +
    SEARCH_SCORING.gamma * weight +
    SEARCH_SCORING.delta * (1 - Math.exp(-ACCESS_GROWTH_RATE * accessCount));
}

test("an exact name is found even when its vector is outside the vector top-K", async () => {
  for (let i = 0; i < 20; i++) await addObservation(`a nearby ordinary memory ${i}`, 0.01 * i);
  // Nowhere near the query in vector space: 20 memories sit closer.
  await addObservation("we walked the prom at Aberystwyth in the rain", 5);

  const vectorOnly = await vectorSearch(dbOf(t.env), vec(0), { topK: 5 });
  assert.ok(vectorOnly.matches.every((m) => !String(m.metadata.content).includes("Aberystwyth")));

  const out = await handleMindSearch(t.env, { query: "Aberystwyth", n_results: 5 });
  assert.match(out, /we walked the prom at Aberystwyth/, out);
  // Case doesn't matter; the name matches as a whole word.
  const lower = await handleMindSearch(t.env, { query: "aberystwyth", n_results: 5 });
  assert.match(lower, /Aberystwyth in the rain/);
});

test("a query with no lexical hits ranks exactly as pure vector order into the composite", async () => {
  // Cosine order and composite order disagree, so a relevance that isn't
  // the raw cosine (e.g. rank-based RRF numbers) would reorder these.
  const rows = [
    { content: "close but old and light", tilt: 0.05, weight: "light", w: 0.3, daysAgo: 200, access: 0 },
    { content: "further, heavy and fresh", tilt: 0.6, weight: "heavy", w: 1.0, daysAgo: 0, access: 0 },
    { content: "middling, often read", tilt: 0.3, weight: "medium", w: 0.6, daysAgo: 30, access: 25 },
    { content: "far and forgotten", tilt: 1.2, weight: "medium", w: 0.6, daysAgo: 90, access: 0 },
    { content: "near, medium, a week old", tilt: 0.15, weight: "medium", w: 0.6, daysAgo: 7, access: 2 },
  ];
  for (const r of rows) await addObservation(r.content, r.tilt, { weight: r.weight, daysAgo: r.daysAgo, accessCount: r.access });

  const none = await vectorLexical(dbOf(t.env), "zzqx", { topK: 10 });
  assert.equal(none.matches.length, 0);

  const full = await handleMindSearch(t.env, { query: "zzqx", n_results: 10 });
  // The sections, below Closest (which ranks by cosine alone and names rows twice).
  const out = full.slice(full.indexOf("**Memories:**"));
  const expected = rows
    .map((r) => ({ ...r, score: composite(cosine(r.tilt), r.w, r.daysAgo, r.access) }))
    .sort((a, b) => b.score - a.score);
  const positions = expected.map((r) => out.indexOf(r.content));
  assert.ok(positions.every((p) => p >= 0), out);
  assert.deepEqual([...positions].sort((a, b) => a - b), positions, out);
  // The printed score is the composite over the raw cosine, as before fusion.
  for (const r of expected) {
    assert.ok(out.includes(`(${(r.score * 100).toFixed(1)}%)\n${r.content}`), `${r.content}\n${out}`);
  }

  // And the fusion step itself is the identity when the lexical list is empty.
  const vector = await vectorSearch(dbOf(t.env), vec(0), { topK: 10 });
  assert.deepEqual(fuseRankings(vector.matches, []), vector.matches);
});

test("the lexical path respects the same filters as the vector path", async () => {
  await addObservation("llanfair live memory", 0.1);
  await addObservation("llanfair archived memory", 0.1, { archived: true });
  await addJournal("llanfair in the journal", 0.1);
  await addDream("llanfair in a dream", 0.1);
  await vectorUpsert(dbOf(t.env), [{ id: "img-3", values: vec(0.1), model: WORKERS_EMBEDDING_MODEL, metadata: { source: "image", description: "llanfair station sign" } }]);

  const ids = async (filter: object) =>
    (await vectorLexical(dbOf(t.env), "llanfair", { topK: 10, filter })).matches.map((m) => m.id).sort();

  assert.equal((await ids({})).length, 5);
  const journals = await ids({ sourceTypes: ["journal"] });
  assert.equal(journals.length, 1);
  assert.ok(journals[0].startsWith("journal-"));
  // Image content comes from metadata.description, as upsert stores it.
  assert.deepEqual(await ids({ sourceTypes: ["image"] }), ["img-3"]);
  const noDreams = await ids({ excludeSourceTypes: ["dream"] });
  assert.equal(noDreams.length, 4);
  assert.ok(noDreams.every((id) => !id.startsWith("dream-")));
  const archived = (await vectorLexical(dbOf(t.env), "llanfair", { topK: 10, filter: { archivedObservationsOnly: true } })).matches;
  assert.deepEqual(archived.map((m) => m.metadata.content), ["llanfair archived memory"]);

  // Through mind_search: a type filter reaches the lexical half too. 25
  // observations say the name more often (rank higher) than the journal; an
  // unfiltered lexical top-20 would be all observations, and the JS type
  // check afterwards would leave the journal unfound.
  for (let i = 0; i < 25; i++) await addObservation(`Llanfairpwll, Llanfairpwll station ${i}`, 3);
  for (let i = 0; i < 25; i++) await addJournal(`an unrelated nearer journal ${i}`, 0.01 * i);
  await addJournal("the cwtch at Llanfairpwll", 4);
  const out = await handleMindSearch(t.env, { query: "Llanfairpwll", type: "journal", n_results: 2 });
  assert.match(out, /the cwtch at Llanfairpwll/, out);
  assert.doesNotMatch(out, /\[observation\]/);
});

test("journals are ranked with observations on one composite scale, and a dream is listed after them under the daemon's reading, each once", async () => {
  // The journal is nearest by cosine but 400 days old: on the composite it
  // falls below a fresh, heavy observation. Raw similarity would put it first.
  // (Item 10: record first is 0.209 on Workers, so a dream only stays above the old journal if it is much nearer.)
  const obs = await addObservation("the fresh heavy memory", 0.5, { weight: "heavy" });
  await addJournal("an old journal about the river", 0.45, 400);
  await addDream("the river ran uphill", 0.1, 1);

  const out = await handleMindSearch(t.env, { query: "memories" });
  assert.equal(out.split("the river ran uphill").length - 1, 1, out);
  assert.doesNotMatch(out, /\*\*(Journals|Dreams|Observations):\*\*/);

  const obsScore = composite(cosine(0.5), 1.0, 0, 0);
  const journalScore = composite(cosine(0.45), 0.6, 400, 0);
  // A dream is the daemon's reading: record first lowers its composite by RECORD_FIRST_DEMOTION.
  const dreamScore = composite(cosine(0.1), 0.6, 1, 0) - RECORD_FIRST_DEMOTION;
  assert.ok(obsScore > dreamScore && dreamScore > journalScore);

  const memories = out.slice(out.indexOf("**Memories:**"));
  // The dream scores above the journal, but the daemon's reading never takes a memory's slot: it comes after the memories.
  const order = ["the fresh heavy memory", "an old journal about the river", "The daemon's reading", "the river ran uphill"]
    .map((s) => memories.indexOf(s));
  assert.ok(order.every((p) => p >= 0) && order[0] < order[1] && order[1] < order[2] && order[2] < order[3], out);
  // A journal is dated by when it was recorded (400 days back), and a dream sits under the daemon's reading, with what it cites.
  assert.match(memories, new RegExp(String.raw`\*\*\[journal\] 2026-09-21\*\* · by at least \d{1,2} \w{3} \d{4} \(${(journalScore * 100).toFixed(1)}%\)`), out);
  assert.ok(memories.includes(`**[dream] 2026-09-20** (${(dreamScore * 100).toFixed(1)}%): sources not recorded`), out);
  assert.ok(memories.includes(`(${(obsScore * 100).toFixed(1)}%)\nthe fresh heavy memory`), out);
  assert.ok(obs.startsWith("obs-"));
});

test("a failing lexical half degrades to vector-only instead of failing the search", async () => {
  const { searchHybrid } = await import("../src/shared/mind-helpers");
  await addObservation("the hallway folds into the floor", 0.1);
  await addObservation("orange hedge-apple", 0.5);
  const broken = {
    ...t.env,
    DB_OVERRIDE: failWhen(dbOf(t.env), /websearch_to_tsquery/, () => new Error("statement timeout"), { later: true }),
  } as typeof t.env;
  const vectorOnly = await vectorSearch(dbOf(t.env), vec(0), { topK: 5, returnMetadata: "all" });
  const r = await searchHybrid(broken, "hallway", 5);
  assert.ok(vectorOnly.matches.length > 0);
  assert.deepEqual(r.matches.map((m) => m.id), vectorOnly.matches.map((m) => m.id));
});

// ---- fusion keeps each candidate's own cosine (11 Oct 2026) ----

const vm = (id: string, score: number) => ({ id, score, metadata: {} });
// Each word match gets a score a little lower than the one made before it, so a list built in order is a list of distinct
// scores (word matches that tie on score share a rank; a test that means a tie gives the same score, see lmTied).
let lmScore = 1;
const lm = (id: string, similarity?: number) => ({ id, score: (lmScore -= 1e-6), metadata: {}, ...(similarity === undefined ? {} : { similarity }) });
const lmTied = (id: string, similarity?: number) => ({ id, score: 0.5, metadata: {}, ...(similarity === undefined ? {} : { similarity }) });

test("fuseRankings: word matches that tie on score share a rank, so the nearer vector decides between them", () => {
  const vector = [vm("a", 0.95), vm("b", 0.8), vm("c", 0.7)];
  // The word lane lists the newest first; the three are equally good by words.
  const fused = fuseRankings(vector, [lmTied("c", 0.7), lmTied("b", 0.8), lmTied("a", 0.95)]);
  assert.deepEqual(fused.map((m) => m.id), ["a", "b", "c"]);
  // Distinct scores still count as ranks.
  assert.equal(fuseRankings(vector, [lm("c", 0.7), lm("b", 0.8)])[0]!.id, "c");
});

test("fuseRankings: a word match promoted by RRF shows its own cosine, not its neighbour's", () => {
  const vector = [vm("a", 0.9), vm("b", 0.8), vm("c", 0.7)];
  // c is rank 1 of the words and rank 3 of the vectors: RRF puts it first.
  // d is found by its words alone, with a cosine of its own.
  const fused = fuseRankings(vector, [lm("c", 0.7), lm("d", 0.5)]);
  // The order is RRF's, as before: c (both lists), a, then b and d tied on
  // RRF and split by the nearer cosine.
  assert.deepEqual(fused.map((m) => m.id), ["c", "a", "b", "d"]);
  // Each keeps its own number. (Before, c was shown 0.9, a 0.8, b 0.7, d 0.5.)
  assert.deepEqual(fused.map((m) => m.score), [0.7, 0.9, 0.8, 0.5]);
  assert.ok(fused.every((m) => m.wordMatch === undefined));
  assert.deepEqual(fused.map((m) => m.foundByWords === true), [true, false, false, true]);
});

test("fuseRankings: a word match with no cosine at all is marked, at the floor, and not given a neighbour's", () => {
  const fused = fuseRankings([vm("a", 0.9), vm("b", 0.6)], [lm("z")]);
  const z = fused.find((m) => m.id === "z");
  assert.equal(z?.wordMatch, true);
  assert.equal(z?.score, 0.6);
  assert.equal(fused.find((m) => m.id === "a")?.score, 0.9);
  assert.equal(fused.find((m) => m.id === "a")?.wordMatch, undefined);
  // The embedder down: no vector list, so nothing to take a floor from.
  const down = fuseRankings([], [lm("x"), lm("y")]);
  assert.deepEqual(down.map((m) => [m.id, m.score, m.wordMatch]), [["x", 0, true], ["y", 0, true]]);
});

test("pickShown: with no word hits it is the plain top n of the key; a word hit keeps its seat", () => {
  type C = { id: string; k: number; foundByWords?: true };
  const c = (id: string, k: number, words = false): C => ({ id, k, ...(words ? { foundByWords: true as const } : {}) });
  const plain = [c("a", 5), c("b", 9), c("c", 7), c("d", 7), c("e", 1)];
  assert.deepEqual(pickShown(plain, 3, (x) => x.k).map((x) => x.id), ["b", "c", "d"]);
  // z is second in fused order and found by its words, but scores lowest.
  const named = [c("a", 5), c("z", 0.2, true), c("b", 9), c("c", 7), c("d", 6), c("e", 4)];
  assert.deepEqual(pickShown(named, 3, (x) => x.k).map((x) => x.id), ["b", "c", "z"]);
  // A word hit that is already in the top n changes nothing; one outside the fused top n gets no seat.
  const inside = [c("a", 5), c("b", 9, true), c("c", 7)];
  assert.deepEqual(pickShown(inside, 2, (x) => x.k).map((x) => x.id), ["b", "c"]);
  const outside = [c("a", 5), c("b", 9), c("c", 7), c("z", 0.2, true)];
  assert.deepEqual(pickShown(outside, 2, (x) => x.k).map((x) => x.id), ["b", "c"]);
});

test("a name found by its words is shown under its own composite, not its neighbour's", async () => {
  for (let i = 0; i < 8; i++) await addObservation(`a nearby ordinary memory ${i}`, 0.01 * (i + 1));
  await addObservation("we walked the prom at Aberystwyth in the rain", 3);

  const own = composite(cosine(3), 0.6, 0, 0);
  const shown = `(${(own * 100).toFixed(1)}%)\nwe walked the prom at Aberystwyth in the rain`;
  const out = await handleMindSearch(t.env, { query: "Aberystwyth", n_results: 5 });
  assert.ok(out.includes(shown), out);
  // It is the lowest line, honestly: its similarity is 0.3, the others' 0.99.
  assert.ok(out.indexOf("we walked the prom at Aberystwyth") > out.indexOf("a nearby ordinary memory 0"), out);
  assert.doesNotMatch(out, new RegExp(WORD_MATCH_LABEL));
});

test("pickShown: two weak word hits cannot displace strong semantic ones; at most ceil(n/3) are seated", () => {
  type C = { id: string; k: number; foundByWords?: true };
  const w = (id: string): C => ({ id, k: 0.1, foundByWords: true });
  const s = (id: string, k: number): C => ({ id, k });
  // Fused order puts the word hits first (lexical rank 1 weighs like vector rank 1).
  const pool = [w("w1"), w("w2"), s("s1", 0.9), s("s2", 0.8), s("s3", 0.7), s("s4", 0.6)];
  assert.deepEqual(pickShown(pool, 3, (x) => x.k).map((x) => x.id), ["s1", "s2", "w1"]);
  // Six shown: two seats.
  assert.deepEqual(pickShown([w("w1"), w("w2"), w("w3"), ...pool.slice(2)], 6, (x) => x.k).map((x) => x.id).sort(), ["s1", "s2", "s3", "s4", "w1", "w2"]);
});

test("/api/search: score is the row's own composite, cosine its own similarity, rank its place (item 19)", async () => {
  for (let i = 0; i < 8; i++) await addObservation(`a nearby ordinary memory ${i}`, 0.01 * (i + 1));
  await addObservation("we walked the prom at Aberystwyth in the rain", 3);
  const res = await handleApiSearch(new Request("http://x/api/search?q=Aberystwyth"), t.env);
  const body = await res.json() as { results: Array<{ id: string; score: number; rank: number; cosine: number | null; word_match?: true; content: string }> };
  assert.deepEqual(body.results.map((r) => r.rank), body.results.map((_, i) => i + 1), "rank is the place in the list, from 1");
  const name = body.results.find((r) => String(r.content).includes("Aberystwyth"))!;
  assert.ok(Math.abs(name.cosine! - cosine(3)) < 1e-6, `${name.cosine}`);
  // Its own composite, medium weight, written today, never read: not the score of whichever memory held its place.
  assert.ok(Math.abs(name.score - composite(cosine(3), 0.6, 0, 0)) < 1e-6, `${name.score}`);
  const near = body.results.find((r) => String(r.content).includes("memory 0"))!;
  assert.ok(Math.abs(near.score - composite(cosine(0.01), 0.6, 0, 0)) < 1e-6);
  assert.ok(near.score > name.score, "the near memory outscores the name, as mind_search shows it");
  assert.equal(name.word_match, undefined);
  assert.ok(body.results.every((r) => typeof r.cosine === "number"));
});

test("/api/search: weight, age, access and the archived demotion are in each row's own score", async () => {
  await addObservation("heavy fresh gate", 0.2, { weight: "heavy" });
  await addObservation("light old gate", 0.2, { weight: "light", daysAgo: 200 });
  await addObservation("read often gate", 0.2, { accessCount: 25, daysAgo: 30 });
  await addObservation("archived gate", 0.2, { archived: true });
  const res = await handleApiSearch(new Request("http://x/api/search?q=gate"), t.env);
  const body = await res.json() as { results: Array<{ score: number; cosine: number; content: string }> };
  const by = (text: string) => body.results.find((r) => String(r.content).includes(text))!;
  const c = cosine(0.2);
  assert.ok(Math.abs(by("heavy fresh").score - composite(c, 1.0, 0, 0)) < 1e-6);
  assert.ok(Math.abs(by("light old").score - composite(c, 0.3, 200, 0)) < 1e-6);
  assert.ok(Math.abs(by("read often").score - composite(c, 0.6, 30, 25)) < 1e-6);
  assert.ok(Math.abs(by("archived").score - (composite(c, 0.6, 0, 0) - ARCHIVED_DEMOTION)) < 1e-6, "archived: demoted as mind_search demotes it");
  for (const r of body.results) assert.ok(Math.abs(r.cosine - c) < 1e-6, "cosine stays each row's own");
});

test("/api/search: the mood tint reads the stored feeling token by token, and is in the score", async () => {
  await t.db.query(`INSERT INTO subconscious (state_type, data) VALUES ('daemon', $1)`, [JSON.stringify({ mood: { dominant: "tender", confidence: "high" } })]);
  const id = await addObservation("mixed gate", 0.3);
  await t.db.query(`UPDATE observations SET emotion = 'Tender, tired' WHERE id = $1`, [Number(id.split("-")[2])]);
  await addObservation("plain gate", 0.3);
  const res = await handleApiSearch(new Request("http://x/api/search?q=gate"), t.env);
  const body = await res.json() as { results: Array<{ score: number; content: string }> };
  const mixed = body.results.find((r) => String(r.content).includes("mixed"))!;
  const plain = body.results.find((r) => String(r.content).includes("plain"))!;
  assert.ok(Math.abs(mixed.score - plain.score - SEARCH_MOOD_BOOST) < 1e-6);
  assert.equal(body.results[0].content, "mixed gate", "tinted memory first");
});
