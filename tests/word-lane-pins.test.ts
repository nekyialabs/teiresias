import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { startTestDb, type TestDb } from "./helpers/test-db";
import { dbOf } from "../src/db";
import { buildLexicalSql, prepareWords, vectorLexical, vectorUpsert } from "../src/vectors";
import {
  anyQueryText, DF_CAP, MAX_COMMON_ONLY, MAX_QUERY_TOKENS, MAX_WORD_UNITS, readWordQuery, weighUnits, wordWeight,
} from "../src/shared/word-query";

// Pins for the limits and edges of the word lane's "any" mode: scripts with combining marks, quoted function words,
// the caps, the order, rows with no vector yet, and input that looks like search syntax.

let t: TestDb;
const flat = Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0));

const ROWS: Record<string, string> = {
  // Scripts whose words carry combining marks or joiners.
  "s-deva": "नमस्ते दुनिया यह एक परीक्षण है",
  "s-thai": "สวัสดีครับ ยินดีต้อนรับ",
  "s-arab": "مَرْحَبًا بِالْعَالَمِ",
  "s-pers": "من می‌خواهم کتاب بخوانم",
  // Two rows with the same words, one in the question's order and one not. The one in order has the later id, so
  // the id tie-break cannot be what puts it first.
  "p-a": "thornwick beside the pelmet repaired quenby",
  "p-z": "quenby repaired the pelmet beside thornwick",
  // Identical rows: only the id can order them.
  "t-b": "identical lanternwort entry",
  "t-a": "identical lanternwort entry",
  "g-1": "the glass door of the shed",
  "g-2": "a door of oak",
};

before(async () => {
  t = await startTestDb();
  const db = dbOf(t.env);
  await vectorUpsert(db, Object.entries(ROWS).map(([id, content]) => ({ id, values: flat, model: "test", metadata: { source: "observation", content } })));
  // A word held by more rows than DF_CAP (alphaword, betaword) and one held by a single row (zebraword).
  for (let from = 1; from <= DF_CAP + 100; from += 500) {
    await db.exec(
      `INSERT INTO embeddings (id, source_type, source_id, embedding, content, metadata, embedding_model)
       SELECT 'c-' || g, 'observation', 100000 + g, array_fill(0.1::real, ARRAY[768])::vector, 'alphaword betaword filler' || g,
              '{"source":"observation"}'::jsonb, 'test'
       FROM generate_series($1::int, $2::int) g`,
      [from, Math.min(DF_CAP + 100, from + 499)]
    );
  }
  await vectorUpsert(db, [{ id: "c-zebra", values: flat, model: "test", metadata: { source: "observation", content: "alphaword zebraword" } }]);
});
after(async () => { await t.stop(); });

const lane = async (q: string, mode: "strict" | "any" = "any", topK = 10): Promise<string[]> =>
  (await vectorLexical(dbOf(t.env), q, { topK, mode })).matches.map((m) => m.id);

// ---- 1. combining marks, joiners: checked against the real 'simple' index ----

test("a word with combining marks is one word: Devanagari, Thai, Arabic with diacritics, Persian with ZWNJ", async () => {
  assert.deepEqual(readWordQuery("नमस्ते").units.map((u) => u.text), ["नमस्ते"]);
  assert.deepEqual(readWordQuery("مَرْحَبًا").units.map((u) => u.text), ["مَرْحَبًا"]);
  assert.deepEqual(readWordQuery("می‌خواهم").units.map((u) => u.text), ["می‌خواهم"]);
  for (const [word, id] of [["नमस्ते", "s-deva"], ["สวัสดีครับ", "s-thai"], ["مَرْحَبًا", "s-arab"], ["می‌خواهم", "s-pers"]] as const) {
    // The strict query is the index's own reading of the word. Any mode must find what it finds.
    const strict = await lane(word, "strict");
    assert.ok(strict.includes(id), `${word}: strict ${strict}`);
    assert.deepEqual(await lane(word, "any"), strict, word);
    // And inside a sentence of function words around it.
    assert.ok((await lane(`what is ${word} about`, "any")).includes(id), word);
  }
});

test("a run of joiners is not a word", () => {
  assert.deepEqual(readWordQuery("‍‌ ‍").units, []);
});

// ---- 3. quoted function words ----

test("quoted function words are dropped, a quoted phrase with a content word stays a phrase", async () => {
  assert.deepEqual(readWordQuery('the "the" "of the"').units, []);
  assert.deepEqual(readWordQuery('"the" door').units.map((u) => u.text), ["door"]);
  assert.deepEqual(readWordQuery('"the glass door"').units.map((u) => u.text), ['"the glass door"']);
  assert.deepEqual(readWordQuery('"the oak"').units.map((u) => u.text), ['"the oak"']);
  assert.deepEqual(await lane('the "the" "of the"'), []);
  assert.deepEqual(await lane('"the glass door"'), ["g-1"]);
  // Only a phrase with a content word anchors: "of the shed" anchors, so the everyday words around it are dropped.
  const q = readWordQuery('"of the shed" alphaword');
  const units = weighUnits(q, new Map([["alphaword", DF_CAP + 5], ["of", 9], ["the", 9], ["shed", 3]]));
  assert.deepEqual(units.filter((u) => u.matches).map((u) => u.text), ['"of the shed"']);
});

// ---- 2. the input is bounded ----

test("at most MAX_QUERY_TOKENS distinct words are read from a question", async () => {
  const words = Array.from({ length: 200 }, (_, i) => `term${i}`);
  assert.equal(readWordQuery(words.join(" ")).units.length, MAX_QUERY_TOKENS);
  assert.deepEqual(readWordQuery(words.join(" ")).units.map((u) => u.text), words.slice(0, MAX_QUERY_TOKENS));
  // A pasted page is counted and queried without trouble.
  const page = Array.from({ length: 5000 }, (_, i) => `word${i % 700}`).join(" ");
  assert.ok((await prepareWords(dbOf(t.env), page)).filter((u) => u.matches).length <= MAX_WORD_UNITS);
  assert.ok(Array.isArray(await lane(page)));
});

// ---- 4. words nobody holds ----

test("a word nobody holds weighs a rare word's weight, and is the first to fall out when the cap bites", () => {
  const words = Array.from({ length: 13 }, (_, i) => `rare${String(i).padStart(2, "0")}`);
  const freq = new Map<string, number>(words.map((w) => [w, 1]));
  freq.set("rare05", 0);
  const q = readWordQuery(words.join(" "));
  const kept = weighUnits(q, freq).filter((u) => u.matches);
  assert.equal(kept.length, MAX_WORD_UNITS);
  assert.ok(!kept.some((u) => u.text === "rare05"), "the typo is the one dropped");
  // With room for it, it is kept and weighs no more than a word held by one row.
  const room = weighUnits(readWordQuery("rare00 rare05"), freq).filter((u) => u.matches);
  assert.equal(room.find((u) => u.text === "rare05")!.weight, wordWeight(1));
  assert.ok(room.find((u) => u.text === "rare05")!.weight <= room.find((u) => u.text === "rare00")!.weight);
});

test("a typo among real words does not cost a real word its place, against the real counts", async () => {
  const units = await prepareWords(dbOf(t.env), "zebraword quenby thornwick qwxzzvv");
  const typo = units.find((u) => u.text === "qwxzzvv")!;
  assert.ok(typo.weight <= units.find((u) => u.text === "zebraword")!.weight);
});

// ---- 5. only everyday words ----

test("a question of only everyday words keeps a few and requires all of them", () => {
  const words = ["aaa", "bbb", "ccc", "ddd", "eee", "fff"];
  const q = readWordQuery(words.join(" "));
  const everyday = new Map(words.map((w) => [w, DF_CAP + 10] as const));
  const kept = weighUnits(q, everyday).filter((u) => u.matches);
  assert.equal(kept.length, MAX_COMMON_ONLY);
  assert.ok(kept.every((u) => u.required));
  assert.equal(anyQueryText(weighUnits(q, everyday)), "aaa bbb ccc");
  // A word nobody holds is an alternative, not a requirement.
  everyday.set("typo", 0);
  assert.equal(anyQueryText(weighUnits(readWordQuery("aaa bbb typo"), everyday)), "aaa bbb or typo");
});

test("a question of only everyday words, against the real counts, narrows instead of widening", async () => {
  assert.equal((await prepareWords(dbOf(t.env), "alphaword betaword")).filter((u) => u.matches).every((u) => u.required), true);
  const found = await lane("alphaword betaword", "any", 5000);
  assert.equal(found.length, DF_CAP + 100, "both words, so only rows that hold both");
  assert.deepEqual(await lane("alphaword zebraword", "any", 5000), ["c-zebra"], "zebraword anchors; the everyday word is dropped");
});

// ---- 6. each limit and the order, pinned ----

test("MAX_WORD_UNITS: twelve matching units, plus the whole question as a phrase that only scores", () => {
  const words = Array.from({ length: 14 }, (_, i) => `unit${String(i).padStart(2, "0")}`);
  const freq = new Map(words.map((w, i) => [w, i + 1] as const));
  const out = weighUnits(readWordQuery(words.join(" ")), freq);
  assert.equal(out.filter((u) => u.matches).length, MAX_WORD_UNITS);
  assert.equal(out.length, MAX_WORD_UNITS + 1);
  assert.equal(out[out.length - 1]!.matches, false);
  // The heaviest are kept: the rarest words, unit00 and unit01 are in, the two commonest (unit12, unit13) are out.
  const kept = new Set(out.map((u) => u.text));
  assert.ok(kept.has("unit00") && kept.has("unit01") && !kept.has("unit12") && !kept.has("unit13"));
  // The scoring-only unit is not in the match text.
  assert.equal(anyQueryText(out).includes("<->"), false);
  assert.equal(anyQueryText(out).split(" or ").length, MAX_WORD_UNITS);
});

test("DF_CAP: an everyday word is dropped when something can anchor the question, kept at df just under the cap", () => {
  const q = readWordQuery("everyday anchor");
  assert.equal(anyQueryText(weighUnits(q, new Map([["everyday", DF_CAP], ["anchor", 5]]))), "anchor");
  assert.equal(anyQueryText(weighUnits(q, new Map([["everyday", DF_CAP - 1], ["anchor", 5]]))).split(" or ").sort().join(), "anchor,everyday");
});

test("MAX_COMMON_ONLY is the number of everyday words kept, not more", () => {
  const q = readWordQuery("aa bb cc dd");
  const kept = weighUnits(q, new Map([["aa", DF_CAP], ["bb", DF_CAP], ["cc", DF_CAP], ["dd", DF_CAP]])).filter((u) => u.matches);
  assert.equal(kept.length, MAX_COMMON_ONLY);
});

test("the order is by score, then newest source id, then by id: rows with nothing else to tell them apart come back in id order", async () => {
  assert.match(buildLexicalSql("lanternwort", { topK: 5, mode: "any" }).sql, /ORDER BY score DESC, e\.source_id DESC, e\.id\s+LIMIT \$2/);
  assert.deepEqual(await lane("lanternwort"), ["t-a", "t-b"]);
  assert.deepEqual(await lane("identical lanternwort entry"), ["t-a", "t-b"]);
});

test("an exact phrase ranks first against a row with the same words in another order", async () => {
  assert.deepEqual(await lane("quenby repaired the pelmet beside thornwick"), ["p-z", "p-a"]);
  assert.deepEqual(await lane("thornwick beside the pelmet repaired quenby"), ["p-a", "p-z"]);
});

// ---- the unembedded branch, in any mode ----

test("a row with no vector yet is found by a sentence, and ranked with the rest", async () => {
  await t.db.exec(`INSERT INTO entities(id,name,entity_type) VALUES(901,'Maud','person');
    INSERT INTO observations(id,entity_id,content) VALUES(901,901,'zinnia seedlings arrived on tuesday'),(902,901,'the zinnia bed was weeded');`);
  assert.equal((await t.db.query<{ n: number }>(`SELECT count(*)::int n FROM embeddings WHERE id LIKE 'obs-901-%'`)).rows[0]!.n, 0);
  const hits = await vectorLexical(dbOf(t.env), "what did Maud say about the zinnia seedlings", { topK: 10, mode: "any" });
  assert.deepEqual(hits.matches.map((m) => m.id), ["obs-901-901", "obs-901-902"], "more of the words first");
  assert.equal(hits.matches[0]!.similarity, undefined);
  // Strict wants every word; neither row holds them all.
  assert.deepEqual((await vectorLexical(dbOf(t.env), "what did Maud say about the zinnia seedlings", { topK: 10, mode: "strict" })).matches, []);
  // A filter that leaves the kind out leaves the row out.
  assert.deepEqual((await vectorLexical(dbOf(t.env), "zinnia seedlings", { topK: 10, mode: "any", filter: { sourceTypes: ["journal"] } })).matches, []);
});

// ---- operator-like input ----

test("input that looks like search syntax never throws and reads as words", async () => {
  const inputs = [
    "or", "OR OR OR", "-", "- -", "-glass", "glass -door", "glass <-> door", "glass <2> door", ":*", "door:*", "door:A", "&", "|", "!",
    "glass & door", "glass | door", "!glass", "\\", "\\\\ glass", "glass\\", "'", "''", "\"", "\"\"", "\"glass", "glass\"", "\"glass door",
    "(glass)", "((", "))", "glass (door", "a:b:c", "%", "_", "*", "glass*", "$1", "; DROP TABLE embeddings; --", "\u0000", "\n\t",
  ];
  for (const q of inputs) {
    for (const mode of ["any", "strict"] as const) {
      const found = await lane(q.replace(/\u0000/g, ""), mode);
      assert.ok(Array.isArray(found), JSON.stringify(q));
    }
  }
  assert.equal((await t.db.query<{ n: number }>(`SELECT count(*)::int n FROM embeddings WHERE id IN ('g-1','g-2')`)).rows[0]!.n, 2);
  // They read as the words in them: operators are not operators here.
  assert.deepEqual((await lane("glass & door")).sort(), ["g-1", "g-2"]);
  assert.deepEqual((await lane("glass | door")).sort(), ["g-1", "g-2"]);
  assert.deepEqual((await lane("!glass")).sort(), ["g-1"]);
  assert.deepEqual((await lane("glass <-> door")).sort(), ["g-1", "g-2"]);
  assert.deepEqual((await lane("-glass")).sort(), ["g-1"]);
  assert.deepEqual((await lane("door:*")).sort(), ["g-1", "g-2"]);
  assert.deepEqual(await lane("or"), []);
  assert.deepEqual(await lane("- | & ! \\ : < >"), []);
});
