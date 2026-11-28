/**
 * Entity named (11 Oct 2026): a query that names an entity ("who is
 * Grain to me") lifts the observations filed under it in mind_search, and
 * brings the entity's own nearest observations into the candidates when the
 * vector search missed them.
 */

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { compositeScore } from "../src/tools/mind/search";
import { closestTop, ClosestCandidate } from "../src/tools/mind/search-closest";
import {
  RELATIONAL_PATTERNS, isRelationalAbout, namesIn, resetEntityNamesForTests,
} from "../src/tools/mind/search-entity";
import { handleMindSearch } from "../src/tools/mind/search";
import { ENTITY_NAMED_PULL } from "../src/shared/constants";
import { BASELINE_THRESHOLDS } from "../src/shared/thresholds";

const ENTITY_NAMED_BOOST = BASELINE_THRESHOLDS.entityNamedBoost;
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import { OTHER_EMBEDDING_MODEL } from "./helpers/tag";
import { setEmbedderForTests, setEmbeddingProvidersForTests } from "../src/shared/mind-helpers";
import { resetEmbeddingProviderCacheForTests } from "../src/shared/mind-settings";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { SEARCH_CLOSEST_HEADER, ENTITY_NAMED_TAG } from "../src/voice/memory";
import { dbOf } from "../src/db";
import { vectorUpsert } from "../src/vectors";

// Unit vector along axis 0, tipped towards axis 1 by `tilt`; the query sits on axis 0.
const vec = (tilt: number) => {
  const v = Array.from({ length: 768 }, () => 0);
  v[0] = 1;
  v[1] = tilt;
  const m = Math.hypot(1, tilt);
  return v.map((x) => x / m);
};

let t: TestDb;
let restoreEmbedder: () => void;
let restoreLocal: (() => void) | undefined;
let rowModel = WORKERS_EMBEDDING_MODEL;

before(async () => {
  t = await startTestDb({ MIND_API_KEY: "test-key" });
  await allowExternalFlowsForTests(t);
  restoreEmbedder = setEmbedderForTests(async () => vec(0));
});
after(async () => {
  restoreEmbedder();
  await t.stop();
});
beforeEach(async () => {
  await t.db.exec(`
    TRUNCATE observations, journals, entities, entity_aliases, mind_self, events, event_participants, identity, threads, embeddings, dreams,
             subconscious, citations, memory_links
    RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key IN ('embedding_provider', 'ageing');
  `);
  resetEntityNamesForTests();
  resetEmbeddingProviderCacheForTests();
  rowModel = WORKERS_EMBEDDING_MODEL;
});
afterEach(() => {
  restoreLocal?.();
  restoreLocal = undefined;
});

async function localMind() {
  restoreLocal = setEmbeddingProvidersForTests({ local: { model: OTHER_EMBEDDING_MODEL, embed: async (_env, texts) => texts.map(() => vec(0)) } });
  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('embedding_provider', '"local"'::jsonb)
                    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`);
  resetEmbeddingProviderCacheForTests();
  rowModel = OTHER_EMBEDDING_MODEL;
}

async function one<T>(sql: string, params: unknown[] = []): Promise<T> {
  return (await t.db.query<T>(sql, params)).rows[0];
}

async function entity(name: string): Promise<number> {
  return (await one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, 'person') RETURNING id`, [name])).id;
}

async function observation(
  entityId: number, entityName: string, content: string, tilt: number,
  o: { archived?: boolean; supersededBy?: number; expired?: boolean; model?: string } = {},
): Promise<number> {
  const id = (await one<{ id: number }>(
    `INSERT INTO observations (entity_id, content, weight, added_at, superseded_by, valid_until)
     VALUES ($1, $2, 'medium', NOW(), $3, ${o.expired ? "NOW() - interval '1 day'" : "NULL"}) RETURNING id`,
    [entityId, content, o.supersededBy ?? null])).id;
  if (o.archived) await t.db.query(`UPDATE observations SET archived_at = NOW() WHERE id = $1`, [id]);
  await vectorUpsert(dbOf(t.env), [{ id: `obs-${entityId}-${id}`, values: vec(tilt), model: o.model ?? rowModel, metadata: { source: "observation", entity: entityName, content } }]);
  return id;
}

/**
 * Five observations ABOUT the topic, filed under Notes, near the query (cosines 98.9% .. 95.8%),
 * and three filed UNDER Grain, further off (92.8% .. 91.2%): rank 6, 7, 8 by cosine.
 */
async function seedGrain(topicTilts = [0.15, 0.2, 0.22, 0.25, 0.3]) {
  const notes = await entity("Notes");
  const grain = await entity("Grain");
  for (const [i, tilt] of topicTilts.entries()) await observation(notes, "Notes", `topic-${i + 1} what relations are`, tilt);
  for (const [i, tilt] of [0.4, 0.42, 0.45].entries()) await observation(grain, "Grain", `MARKER-G${i + 1} sat with me`, tilt);
  return { notes, grain };
}

/** Where each marker first appears in the Memories section, in the order shown: the markers shown, nearest the top first. */
function shownOrder(text: string): string[] {
  const at = text.indexOf("**Memories:**");
  const section = at < 0 ? "" : text.slice(at);
  return [...section.matchAll(/(MARKER-G\d|topic-\d|MARKER-S\d|MARKER-F\d|MARKER-M\d)/g)].map((m) => m[1]).filter((m, i, all) => all.indexOf(m) === i);
}

/** Access tracking is fire-and-forget; let it land and undo it, so two calls meet one state. */
async function settle(): Promise<void> {
  await new Promise((r) => setTimeout(r, 80));
  await t.db.exec(`UPDATE observations SET access_count = 0, last_accessed_at = NULL`);
}

async function search(params: Record<string, unknown>): Promise<string> {
  await settle();
  const out = await handleMindSearch(t.env, params);
  await settle();
  return out;
}

const ASK = "who is Grain to me";

// ---- the name, found ----

test("namesIn: whole word, any case, a phrase, a possessive; not inside a word, not short, not a stopword", () => {
  assert.ok(namesIn("who is Grain to me", "Grain"));
  assert.ok(namesIn("WHO IS GRAIN", "grain"));
  assert.ok(namesIn("what is Silas's part in it", "Silas"));
  assert.ok(namesIn("what is Silas’s part in it", "Silas"));
  assert.ok(namesIn("tell me about Maud Hale", "Maud Hale"));
  assert.ok(namesIn("tell me about maud   hale", "Maud Hale"));
  assert.ok(namesIn("is it Silas?", "Silas"));
  assert.ok(namesIn("C.J. and me", "C.J."));
  assert.ok(!namesIn("who is Silasetta", "Silas"));
  assert.ok(!namesIn("who is NotSilas", "Silas"));
  assert.ok(!namesIn("Silas_2 is a file", "Silas"));
  assert.ok(!namesIn("who is Maud Halebrook", "Maud Hale"));
  assert.ok(!namesIn("who is Al to me", "Al"));
  assert.ok(!namesIn("what am I to me", "Me"));
  assert.ok(!namesIn("what is the time", "the"));
  assert.ok(!namesIn("what is the time", "Today"));
  assert.ok(namesIn("what is the Time", "Time") === false);
  // Normalised, and a combining mark is part of the word.
  assert.ok(namesIn("who is José to me", "José"));
  assert.ok(!namesIn("who is José to me", "Jose"));
  // A script that writes no spaces has no boundary to test.
  assert.ok(namesIn("田中さんは誰", "田中"));
  assert.ok(isRelationalAbout("who is 田中", "田中"));
});

test("isRelationalAbout: the questions about an entity, and not the other uses of its name", () => {
  for (const q of [
    "who is Silas", "Who's Silas?", "who was Silas", "what is Silas to me", "what's Silas to me", "Silas to me", "what am I to Silas",
    "my relationship with Silas", "relationship with Silas", "me and Silas", "Silas and me", "Silas and I", "what do I owe Silas",
    "how do I feel about Silas", "what does Silas mean to me", "what do I mean to Silas", "who is Silas's", "WHO IS SILAS TO ME",
  ]) assert.ok(isRelationalAbout(q, "Silas"), q);
  for (const q of [
    "Silas wrote the embedder", "Silas's embedder", "ask Silas about the deploy", "the deploy Silas did", "who is Silasetta", "what to tell Silas later",
  ]) assert.ok(!isRelationalAbout(q, "Silas"), q);
  assert.ok(isRelationalAbout("what does family mean to me", "Family"));
  assert.ok(!isRelationalAbout("family dinner plans", "Family"));
  assert.ok(isRelationalAbout("who is Maud Hale to me", "Maud Hale"));
  assert.ok(RELATIONAL_PATTERNS.every((x) => x.includes("{X}")));
});

test(`a common-word name is lifted by a question about it, not by its use in a sentence`, async () => {
  const family = await entity("Family");
  const notes = await entity("Notes");
  for (const [i, tilt] of [0.15, 0.2, 0.22, 0.25, 0.3].entries()) await observation(notes, "Notes", `topic-${i + 1} what things are`, tilt);
  await observation(family, "Family", "MARKER-G1 the people I keep", 0.5);
  for (const query of ["family dinner plans", "plan the family trip"]) {
    assert.deepEqual(shownOrder(await search({ query, n_results: 5 })), ["topic-1", "topic-2", "topic-3", "topic-4", "topic-5"], query);
  }
  assert.equal(shownOrder(await search({ query: "what does family mean to me", n_results: 5 }))[0], "MARKER-G1");
});

test(`"who is Silas to me" lifts Silas's memories; "Silas wrote the embedder" does not`, async () => {
  const silas = await entity("Silas");
  const notes = await entity("Notes");
  for (const [i, tilt] of [0.15, 0.2, 0.22, 0.25, 0.3].entries()) await observation(notes, "Notes", `topic-${i + 1} who people are`, tilt);
  await observation(silas, "Silas", "MARKER-S1 is kin", 0.5);
  assert.deepEqual(shownOrder(await search({ query: "Silas wrote the embedder", n_results: 5 })), ["topic-1", "topic-2", "topic-3", "topic-4", "topic-5"]);
  assert.equal(shownOrder(await search({ query: "who is Silas to me", n_results: 5 }))[0], "MARKER-S1");
});

// ---- the composite ----

test("compositeScore: the named boost is added only to a candidate that is named", () => {
  const facts = { addedAt: null, weight: "medium", accessCount: 0 };
  const now = Date.now();
  const plain = compositeScore(0.9, facts, now);
  assert.equal(compositeScore(0.9, { ...facts, named: false }, now), plain);
  assert.ok(Math.abs(compositeScore(0.9, { ...facts, named: true }, now) - (plain + ENTITY_NAMED_BOOST)) < 1e-12);
  assert.equal(ENTITY_NAMED_BOOST, 0.08);
});

// ---- the question names an entity ----

test(`the entity's observations the search ranked 6th to 8th rise to the top three`, async () => {
  await seedGrain();
  const order = shownOrder(await search({ query: ASK, n_results: 10 }));
  assert.deepEqual(order.slice(0, 3), ["MARKER-G1", "MARKER-G2", "MARKER-G3"]);
  assert.equal(order.length, 8, "nothing lost");
});

test(`observations the vector search missed are brought in and rise to the top three`, async () => {
  await seedGrain();
  // n_results 5: the search itself returns the five topic observations and none of Grain's.
  const order = shownOrder(await search({ query: ASK, n_results: 5 }));
  assert.deepEqual(order.slice(0, 3), ["MARKER-G1", "MARKER-G2", "MARKER-G3"]);
  assert.equal(order.length, 5);
});

test(`no entity named, nothing is lifted or pulled: the vector order stands`, async () => {
  await seedGrain();
  for (const query of ["what are relations", "who is Silasetta to me", "who is Grainly to me", "who am I to me", "Grain wrote the embedder", "grain stories to read"]) {
    const out = await search({ query, n_results: 5 });
    assert.deepEqual(shownOrder(out), ["topic-1", "topic-2", "topic-3", "topic-4", "topic-5"], query);
    assert.ok(!out.includes(ENTITY_NAMED_TAG), query);
  }
});

test(`a name inside another word does not match ("Silasetta" is not Silas)`, async () => {
  const silas = await entity("Silas");
  const notes = await entity("Notes");
  for (const [i, tilt] of [0.15, 0.2, 0.22, 0.25, 0.3].entries()) await observation(notes, "Notes", `topic-${i + 1} who people are`, tilt);
  await observation(silas, "Silas", "MARKER-S1 is kin", 0.6);
  assert.doesNotMatch(await search({ query: "who is Silasetta to me", n_results: 5 }), /MARKER-S1/);
  // The name itself, and its possessive, do.
  for (const query of ["who is Silas to me", "what is Silas's to me", "who is silas"]) {
    assert.deepEqual(shownOrder(await search({ query, n_results: 5 })).slice(0, 1), ["MARKER-S1"], query);
  }
});

test(`an alias names the entity (a name merged away, 0050)`, async () => {
  const { grain } = await seedGrain();
  await t.db.query(`INSERT INTO entity_aliases (name, entity_id, made_by) VALUES ('Casper', $1, 'self')`, [grain]);
  const query = "who is Casper to me";
  assert.deepEqual(shownOrder(await search({ query, n_results: 5 })).slice(0, 3), ["MARKER-G1", "MARKER-G2", "MARKER-G3"]);
  // Two names of one entity are one entity, still pulled.
  assert.deepEqual(shownOrder(await search({ query: "Casper, who is Grain to me", n_results: 5 })).slice(0, 3), ["MARKER-G1", "MARKER-G2", "MARKER-G3"]);
});

test(`a possessive names the entity`, async () => {
  await seedGrain();
  assert.deepEqual(shownOrder(await search({ query: "what is Grain's to me", n_results: 5 })).slice(0, 3), ["MARKER-G1", "MARKER-G2", "MARKER-G3"]);
});

test(`what is pulled in is what the search would show: archived yes, superseded and expired only with include_expired`, async () => {
  const { grain } = await seedGrain([0.01, 0.02, 0.03, 0.04, 0.05]);
  const newer = await observation(grain, "Grain", "MARKER-G4 the newer thing", 0.5);
  await observation(grain, "Grain", "MARKER-G5 archived", 0.1, { archived: true });
  await observation(grain, "Grain", "MARKER-G6 superseded", 0.1, { supersededBy: newer });
  await observation(grain, "Grain", "MARKER-G7 expired", 0.1, { expired: true });
  // The vector search (top 5) holds only the topic rows. Pulled: the four live ones, and the archived one, ranked down as any
  // archived candidate is (below the topic rows, so past this cut).
  const out = await search({ query: ASK, n_results: 5 });
  const order = shownOrder(out);
  assert.deepEqual(order.slice().sort(), ["MARKER-G1", "MARKER-G2", "MARKER-G3", "MARKER-G4", "topic-1"].sort());
  for (const hidden of ["MARKER-G6", "MARKER-G7"]) assert.ok(!order.includes(hidden), `${hidden} shown: ${order}`);
  // With room, it is shown, tagged as any ranked-down archived row is.
  const roomy = await search({ query: ASK, n_results: 10 });
  const archivedHead = roomy.slice(roomy.lastIndexOf("**[", roomy.indexOf("MARKER-G5")), roomy.indexOf("MARKER-G5"));
  assert.ok(archivedHead.includes("[archived, ranked down]"), archivedHead);
  // include_expired: the search keeps superseded and expired rows, and so does the pull.
  const withExpired = shownOrder(await search({ query: ASK, n_results: 5, include_expired: true }));
  assert.ok(withExpired.includes("MARKER-G6") && withExpired.includes("MARKER-G7"), `${withExpired}`);
});

test(`the pull adds what the search missed: rows it already returned do not use up its places`, async () => {
  const notes = await entity("Notes");
  const grain = await entity("Grain");
  for (const [i, tilt] of [0.15, 0.2, 0.22, 0.25, 0.3].entries()) await observation(notes, "Notes", `topic-${i + 1} what relations are`, tilt);
  // Two of Grain's are nearer than every topic row, so the search returns them; five more are far.
  for (const [i, tilt] of [0.01, 0.02, 0.4, 0.42, 0.45, 0.5, 0.55].entries()) await observation(grain, "Grain", `MARKER-G${i + 1} sat with me`, tilt);
  const order = shownOrder(await search({ query: ASK, n_results: 7 }));
  assert.deepEqual(order.filter((m) => m.startsWith("MARKER-G")).sort(), ["MARKER-G1", "MARKER-G2", "MARKER-G3", "MARKER-G4", "MARKER-G5", "MARKER-G6", "MARKER-G7"]);
  assert.equal(ENTITY_NAMED_PULL, 5);
});

test(`the search's own filters still apply to what is pulled in (entity, keyword, weight)`, async () => {
  await seedGrain();
  const withEntity = await search({ query: ASK, n_results: 5, entity: "Notes" });
  assert.ok(!shownOrder(withEntity).some((m) => m.startsWith("MARKER-G")), "entity filter");
  const withKeyword = await search({ query: ASK, n_results: 5, keyword: "relations" });
  assert.ok(!shownOrder(withKeyword).some((m) => m.startsWith("MARKER-G")), "keyword filter");
  const heavy = await search({ query: ASK, n_results: 5, weight: "heavy" });
  assert.ok(!shownOrder(heavy).some((m) => m.startsWith("MARKER-G")), "weight filter");
  const grainOnly = await search({ query: ASK, n_results: 5, entity: "Grain" });
  assert.deepEqual(shownOrder(grainOnly).slice(0, 3), ["MARKER-G1", "MARKER-G2", "MARKER-G3"]);
});

test(`the mind's own name boosts its observations, "me" and "I" never do, and its name alone pulls nothing in`, async () => {
  const { grain } = await seedGrain();
  const faber = await entity("Faber");
  await t.db.query(`INSERT INTO mind_self (entity_id, anchored_by) VALUES ($1, 'test')`, [faber]);
  await observation(faber, "Faber", "MARKER-F1 what I am", 0.6);
  // "me" / "I": nothing is lifted or pulled.
  assert.deepEqual(shownOrder(await search({ query: "who am I to me", n_results: 5 })), ["topic-1", "topic-2", "topic-3", "topic-4", "topic-5"]);
  // Its name alone: nothing is pulled in (n_results 5 holds the topic ones only).
  assert.deepEqual(shownOrder(await search({ query: "who is Faber", n_results: 5 })), ["topic-1", "topic-2", "topic-3", "topic-4", "topic-5"]);
  // Its name with another's: the other is the one pulled, and the mind's own is boosted where the search found it.
  const both = shownOrder(await search({ query: "who is Grain to Faber", n_results: 10 }));
  assert.deepEqual(both.slice(0, 3).sort(), ["MARKER-G1", "MARKER-G2", "MARKER-G3"]);
  assert.ok(both.includes("MARKER-F1"));
  assert.ok(grain > 0);
});

test(`two entities named besides the mind itself: boosted, none pulled in`, async () => {
  const { notes } = await seedGrain();
  await observation(await entity("Maud"), "Maud", "MARKER-M1 loves me", 0.5);
  const order = shownOrder(await search({ query: "who are Grain and Maud to me", n_results: 5 }));
  assert.deepEqual(order, ["topic-1", "topic-2", "topic-3", "topic-4", "topic-5"], "none missed is pulled");
  const wide = shownOrder(await search({ query: "who are Grain and Maud to me", n_results: 10 }));
  assert.deepEqual(wide.slice(0, 4).sort(), ["MARKER-G1", "MARKER-G2", "MARKER-G3", "MARKER-M1"].sort());
  assert.ok(notes > 0);
});

test(`a closed entity is not named`, async () => {
  const { grain } = await seedGrain();
  await t.db.query(`UPDATE entities SET closed_at = NOW(), closed_reason = 'done' WHERE id = $1`, [grain]);
  assert.deepEqual(shownOrder(await search({ query: ASK, n_results: 5 })), ["topic-1", "topic-2", "topic-3", "topic-4", "topic-5"]);
});

test(`a local mind is pulled only from rows of its own model`, async () => {
  await localMind();
  const notes = await entity("Notes");
  const grain = await entity("Grain");
  for (const [i, tilt] of [0.15, 0.2, 0.22, 0.25, 0.3].entries()) await observation(notes, "Notes", `topic-${i + 1} what relations are`, tilt);
  await observation(grain, "Grain", "MARKER-G1 local", 0.4);
  await observation(grain, "Grain", "MARKER-G2 gemini row", 0.0, { model: WORKERS_EMBEDDING_MODEL });
  const order = shownOrder(await search({ query: ASK, n_results: 5 }));
  assert.equal(order[0], "MARKER-G1");
  assert.ok(!order.includes("MARKER-G2"));
});

test(`a failed name lookup never fails the search`, async () => {
  await seedGrain();
  resetEntityNamesForTests();
  await t.db.exec(`ALTER TABLE entities RENAME COLUMN closed_at TO closed_at_gone`);
  try {
    assert.deepEqual(shownOrder(await search({ query: ASK, n_results: 5 })), ["topic-1", "topic-2", "topic-3", "topic-4", "topic-5"], "an unreadable lookup is no boost");
  } finally {
    await t.db.exec(`ALTER TABLE entities RENAME COLUMN closed_at_gone TO closed_at`);
  }
});

// ---- Closest ----

test("closestTop: with a named set, the nearest live named observation takes the third seat unless one is there already", () => {
  const c = (id: string, cosine: number, tags?: string): ClosestCandidate =>
    ({ kind: "observation", ref: id, vectorId: id, cosine, preview: id, ...(tags ? { tags } : {}) });
  const pool = [c("a", 0.99), c("b", 0.98), c("c", 0.97), c("d", 0.96), c("n1", 0.93), c("n2", 0.92)];
  assert.deepEqual(closestTop(pool).map((x) => x.ref), ["a", "b", "c"]);
  assert.deepEqual(closestTop(pool, { named: new Set() }).map((x) => x.ref), ["a", "b", "c"]);
  const seated = closestTop(pool, { named: new Set(["n1", "n2"]) });
  assert.deepEqual(seated.map((x) => x.ref), ["a", "b", "n1"]);
  assert.equal(seated[2].tags, ENTITY_NAMED_TAG);
  // Already there: nothing moves, no tag.
  assert.deepEqual(closestTop(pool, { named: new Set(["b", "n1"]) }).map((x) => x.ref), ["a", "b", "c"]);
  // An archived one is given the seat and keeps its tag; a superseded one is not given it.
  const archived = closestTop([...pool.slice(0, 5), c("n3", 0.9, " [archived]")], { named: new Set(["n3"]) });
  assert.deepEqual(archived.map((x) => x.ref), ["a", "b", "n3"]);
  assert.equal(archived[2].tags, ` [archived]${ENTITY_NAMED_TAG}`);
  assert.deepEqual(closestTop([...pool.slice(0, 5), c("n5", 0.9, " [superseded]")], { named: new Set(["n5"]) }).map((x) => x.ref), ["a", "b", "c"]);
  // Not an observation: not given the seat.
  assert.deepEqual(closestTop([...pool.slice(0, 4), { ...c("n4", 0.9), kind: "journal" }], { named: new Set(["n4"]) }).map((x) => x.ref), ["a", "b", "c"]);
});

test(`the entity's best observation has the third Closest seat, once`, async () => {
  await seedGrain();
  const out = await search({ query: ASK, n_results: 10 });
  const block = out.slice(out.indexOf(`**${SEARCH_CLOSEST_HEADER}:**`), out.indexOf("**Memories:**"));
  const lines = block.split("\n").filter((l) => l.startsWith("- "));
  assert.equal(lines.length, 3);
  assert.match(lines[0], /topic-1/);
  assert.match(lines[1], /topic-2/);
  assert.match(lines[2], /MARKER-G1/);
  assert.ok(lines[2].includes(ENTITY_NAMED_TAG));
});
