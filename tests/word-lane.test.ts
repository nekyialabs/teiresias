import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { startTestDb, type TestDb } from "./helpers/test-db";
import { dbOf } from "../src/db";
import { buildLexicalSql, prepareWords, vectorLexical, vectorUpsert } from "../src/vectors";
import { anyQueryText, readWordQuery, weighUnits, WORD_LANE_STOPWORDS } from "../src/shared/word-query";

// The word lane in "any" mode (a question) and in "strict" mode (the default, an exact lookup).

let t: TestDb;
const flat = Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0));

const MEMORIES: Record<string, string> = {
  "obs-1-1": "Tova said the greenhouse needs new glass before winter",
  "obs-1-2": "The greenhouse tomatoes ripened early this year",
  "obs-1-3": "Tova booked the train to Leeds for Friday",
  "obs-1-4": "Corin said nothing about the kiln",
  "obs-1-5": "what did Tova say about the greenhouse door hinge",
  "obs-1-6": "The quillamoor fern was moved to the porch",
};

before(async () => {
  t = await startTestDb();
  await vectorUpsert(dbOf(t.env), Object.entries(MEMORIES).map(([id, content]) => ({
    id, values: flat, model: "test", metadata: { source: "observation", content },
  })));
});
after(async () => { await t.stop(); });

const ids = async (question: string, options: { mode?: "strict" | "any"; topK?: number } = {}): Promise<string[]> =>
  (await vectorLexical(dbOf(t.env), question, { topK: options.topK ?? 10, mode: options.mode ?? "any" })).matches.map((m) => m.id);

test("a sentence question finds a memory that shares only some of its content words", async () => {
  const found = await ids("what did Tova say about the greenhouse");
  assert.ok(found.includes("obs-1-1"), found.join());
  assert.ok(found.includes("obs-1-2"));
  assert.ok(found.includes("obs-1-3"), "Tova alone is a word match");
  // The same question in strict mode finds only a memory that holds every word, which is none but one.
  assert.deepEqual(await ids("what did Tova say about the greenhouse", { mode: "strict" }), ["obs-1-5"]);
});

test("more of the words, and rarer words, rank higher", async () => {
  const found = await ids("what did Tova say about the greenhouse");
  assert.ok(found.indexOf("obs-1-1") < found.indexOf("obs-1-2"), "greenhouse + tova + said beats greenhouse alone");
  assert.ok(found.indexOf("obs-1-1") < found.indexOf("obs-1-3"));
  // A word held by one memory outweighs a word held by three.
  const rare = await ids("the quillamoor and the greenhouse");
  assert.equal(rare[0], "obs-1-6");
});

test("a question of function words only finds nothing", async () => {
  assert.deepEqual(await ids("what did the of about"), []);
  assert.deepEqual(await ids("Is it? Was that the one?"), []);
});

test("an exact phrase, with or without quotes, ranks first", async () => {
  assert.equal((await ids("the greenhouse door hinge"))[0], "obs-1-5");
  assert.equal((await ids("greenhouse tomatoes ripened early"))[0], "obs-1-2");
  assert.equal((await ids('"needs new glass"'))[0], "obs-1-1");
});

test("a quoted phrase keeps phrase semantics: the words must be side by side", async () => {
  assert.deepEqual(await ids('"glass needs"'), []);
  assert.deepEqual(await ids('"needs new glass"'), ["obs-1-1"]);
  // Words next to a phrase are OR'd with it, never taken into it.
  const mixed = await ids('"needs new glass" kiln');
  assert.deepEqual([...mixed].sort(), ["obs-1-1", "obs-1-4"]);
});

test("an empty, whitespace or punctuation-only question does not throw", async () => {
  for (const q of ["", "   ", "?!?", '""', '"', "- - -", "(&|)", "'"]) {
    assert.deepEqual(await ids(q), [], JSON.stringify(q));
    assert.deepEqual(await ids(q, { mode: "strict" }), [], JSON.stringify(q));
  }
});

test("strict mode is the default and its SQL and results are as they were", async () => {
  const withDefault = buildLexicalSql("rowan hedge", { topK: 5 });
  const withStrict = buildLexicalSql("rowan hedge", { topK: 5, mode: "strict" });
  assert.deepEqual(withDefault, withStrict);
  assert.deepEqual(withDefault.params, ["rowan hedge", 5]);
  assert.match(withDefault.sql, /websearch_to_tsquery\('simple', \$1\)/);
  assert.match(withDefault.sql, /ts_rank_cd\(e\.content_tsv, q\) as score/);
  assert.doesNotMatch(withDefault.sql, /unnest/);
  // Every word required, as before.
  assert.deepEqual(await vectorLexical(dbOf(t.env), "greenhouse tomatoes", { topK: 10 }).then((r) => r.matches.map((m) => m.id)), ["obs-1-2"]);
  assert.deepEqual(await vectorLexical(dbOf(t.env), "greenhouse kiln", { topK: 10 }).then((r) => r.matches.map((m) => m.id)), []);
});

test("the any query is capped, ordered and joined to the same index column", () => {
  const { sql, params } = buildLexicalSql("what did Tova say about the greenhouse", { topK: 7, mode: "any" });
  assert.match(sql, /e\.content_tsv @@ q/);
  assert.match(sql, /LIMIT \$2/);
  assert.equal(params[1], 7);
  assert.deepEqual(String(params[0]).split(" or ").sort(), ["greenhouse", "say", "tova"]);
});

test("the filters and the cosine still apply in any mode", async () => {
  const hits = await vectorLexical(dbOf(t.env), "greenhouse glass", { topK: 10, mode: "any", embedding: flat, filter: { sourceTypes: ["observation"] } });
  assert.equal(hits.matches[0]!.id, "obs-1-1");
  assert.ok(hits.matches[0]!.similarity !== undefined);
  assert.deepEqual((await vectorLexical(dbOf(t.env), "greenhouse glass", { topK: 10, mode: "any", filter: { sourceTypes: ["journal"] } })).matches, []);
});

test("prepareWords weighs a rarer word higher", async () => {
  const units = await prepareWords(dbOf(t.env), "greenhouse quillamoor");
  const weight = (text: string) => units.find((u) => u.text === text)!.weight;
  assert.ok(weight("quillamoor") > weight("greenhouse"));
});

test("reading a question: function words go, quotes stay, duplicates fold", () => {
  const q = readWordQuery('What did Tova say about "the glass door" and the Greenhouse, Tova?');
  assert.deepEqual(q.units.map((u) => u.text), ['"the glass door"', "tova", "say", "greenhouse"]);
  assert.equal(q.whole, null, "a quoted question is not also tried as one phrase");
  assert.equal(readWordQuery("tell Tova the news").whole, '"tell tova the news"');
  assert.deepEqual(readWordQuery("").units, []);
  assert.ok(WORD_LANE_STOPWORDS.has("what") && !WORD_LANE_STOPWORDS.has("greenhouse"));
  // Another script is not filtered.
  assert.deepEqual(readWordQuery("温室 のこと").units.map((u) => u.text), ["温室", "のこと"]);
});

test("a word everywhere is left out when anything rarer is asked, and kept when it is all there is", () => {
  const q = readWordQuery("tova greenhouse");
  const freq = new Map([["tova", 5000], ["greenhouse", 3]]);
  assert.equal(anyQueryText(weighUnits(q, freq)), "greenhouse");
  assert.equal(anyQueryText(weighUnits(readWordQuery("tova"), freq)), "tova");
});

test("memories that tie on score come newest first by their own id, numerically, not by the id as text", async () => {
  const same = "the tiebreakword lanterns hung along the pier";
  await vectorUpsert(dbOf(t.env), ["obs-1-9", "obs-1-10", "obs-1-11", "obs-1-100"].map((id) => ({
    id, values: flat, model: "test", metadata: { source: "observation", content: same },
  })));
  // As text, obs-1-10 < obs-1-100 < obs-1-11 < obs-1-9; as numbers, 100 > 11 > 10 > 9.
  assert.deepEqual(await ids("tiebreakword lanterns", { mode: "any" }), ["obs-1-100", "obs-1-11", "obs-1-10", "obs-1-9"]);
  assert.deepEqual(await ids("tiebreakword lanterns", { mode: "strict" }), ["obs-1-100", "obs-1-11", "obs-1-10", "obs-1-9"]);
});

test("the same tie holds across the merge with a memory that has no vector yet", async () => {
  const same = "the tiebreakword lanterns hung along the pier";
  const db = dbOf(t.env);
  await t.db.exec(`INSERT INTO entities (id, name, entity_type) VALUES (900, 'Pier', 'concept') ON CONFLICT DO NOTHING`);
  await t.db.query(`INSERT INTO observations (id, entity_id, content, weight) VALUES (7, 900, $1, 'light'), (200, 900, $1, 'light')`, [same]);
  const merged = (await vectorLexical(db, "tiebreakword lanterns", { topK: 10, mode: "any", filter: { sourceTypes: ["observation"] } })).matches.map((m) => m.id);
  // One waiting memory is newest (200) and one oldest (7); the embedded ones fall between them by their numbers.
  assert.deepEqual(merged, ["obs-900-200", "obs-1-100", "obs-1-11", "obs-1-10", "obs-1-9", "obs-900-7"]);
  await t.db.exec(`DELETE FROM observations WHERE id IN (7, 200)`);
});
