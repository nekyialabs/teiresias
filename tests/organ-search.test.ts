/**
 * The grown-organ block of mind_search (11 Oct 2026): whole words, no
 * stopwords, at least two of the query's content words when it has three or
 * more (one when it has one or two), a plain plural counting as the word. It used to be a substring match on any word of three
 * letters or more, so "what", "now" and "know" brought up most entries.
 */

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { handleMindSearch } from "../src/tools/mind/search";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { ORGAN_SEARCH_STOPWORDS, organSearchWords, searchOrganEntries } from "../src/memory/organs";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
let restore: () => void;

before(async () => {
  t = await startTestDb();
});
after(async () => {
  await t.stop();
});
beforeEach(async () => {
  // No test reaches the embedding API; the store is empty, so the vector half finds nothing.
  restore = setEmbedderForTests(async () => Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));
  await t.db.exec(`DELETE FROM organ_entries; DELETE FROM organs WHERE origin = 'grown'; DELETE FROM embeddings;`);
  await t.db.exec(`
    INSERT INTO organs (name, origin, archetype, purpose, verbs, feeds)
    VALUES ('daily_want', 'grown', 'ledger', 'What I want today.',
            '[{"verb":"say","description":"say","fields":[]}]'::jsonb, '{"search": true, "orient": false}'::jsonb)`);
});

afterEach(() => restore());

async function entry(body: string, fields: Record<string, unknown> = {}, daysAgo = 0) {
  await t.db.query(
    `INSERT INTO organ_entries (organ, verb, body, fields, known_as, written_by, recorded_at)
     VALUES ('daily_want', 'say', $1, $2, 'lived', 'self', NOW() - make_interval(days => $3))`,
    [body, JSON.stringify(fields), daysAgo],
  );
}
const found = async (q: string) => (await searchOrganEntries(t.env, q)).map((e) => e.body);

test("who is Harry right now: entries that do not say Harry are not shown; one that does is", async () => {
  await entry("what I want right now is to know the bread is done");
  await entry("now I want the garden to be finished, who knows when");
  await entry("tell me what is on the list for today");
  assert.deepEqual(await found("who is Harry right now"), []);
  assert.doesNotMatch(await handleMindSearch(t.env, { query: "who is Harry right now" }), /grown organs/);

  await entry("Harry asked to borrow the ladder");
  assert.deepEqual(await found("who is Harry right now"), ["Harry asked to borrow the ladder"]);
  assert.match(await handleMindSearch(t.env, { query: "who is Harry right now" }), /### From your grown organs\n· \[daily_want #\d+, [^\]]*\] Harry asked to borrow the ladder/);
});

test("a stopword-only query finds nothing, however many entries say those words", async () => {
  await entry("what I want now is the thing that is right for me and you");
  await entry("who is it, how did that go, what was it about");
  assert.deepEqual(organSearchWords("what is the right thing to do now"), ["thing"]);
  assert.deepEqual(await found("what is it, who was that, how do you do"), []);
  assert.deepEqual(await found("what about the and for with"), []);
  assert.ok(ORGAN_SEARCH_STOPWORDS.has("what") && ORGAN_SEARCH_STOPWORDS.has("now") && ORGAN_SEARCH_STOPWORDS.has("right"));
});

test("whole words: 'now' is not in 'know', 'ladder' is not in 'bladder'", async () => {
  await entry("I know the bladder is the thing");
  assert.deepEqual(await found("now"), []);
  assert.deepEqual(await found("ladder"), []);
  assert.deepEqual(await found("know"), ["I know the bladder is the thing"]);
  // A word is a word at either end and beside punctuation, in any case.
  await entry("Ladder, rope; and (Rope) again");
  assert.deepEqual(await found("ladder"), ["Ladder, rope; and (Rope) again"]);
});

test("three or more content words need two to match; one or two need only one", async () => {
  await entry("bread and soup for Maud");
  await entry("soup only");
  await entry("bread, soup and honey");
  // Three content words (bread, soup, honey): two of them.
  assert.deepEqual((await found("bread soup honey")).sort(), ["bread and soup for Maud", "bread, soup and honey"].sort());
  // Two content words: either is enough.
  assert.equal((await found("soup honey")).length, 3);
  assert.deepEqual(await found("bread honey"), ["bread, soup and honey", "bread and soup for Maud"]);
  // One: that one.
  assert.deepEqual((await found("soup")).length, 3);
  // Most words first, then newest.
  assert.deepEqual((await found("bread soup honey"))[0], "bread, soup and honey");
});

test("an entry's own words are found as before: body, field values and outcome; a field's name is not one of them", async () => {
  await entry("spring tide over the slipway", { level: "high", place: "Aberdyfi", height: 5.2 });
  await t.db.query(`UPDATE organ_entries SET outcome = 'dried out by Friday', status = NULL`);
  assert.equal((await found("spring tide slipway")).length, 1);
  assert.equal((await found("Aberdyfi slipway")).length, 1);
  assert.equal((await found("slipway friday")).length, 1);
  // 'level' and 'place' are the organ's field names, in every entry.
  assert.deepEqual(await found("level place"), []);
});

test("a plain plural is the same word: tide, tides; box, boxes; no stemming beyond that", async () => {
  await entry("the tides were high over the slipway");
  await entry("two boxes of candles");
  await entry("a tiding of magpies and a boxing day");
  assert.deepEqual(await found("tide"), ["the tides were high over the slipway"]);
  assert.deepEqual(await found("tides"), ["the tides were high over the slipway"]);
  assert.deepEqual(await found("box"), ["two boxes of candles"]);
  assert.deepEqual(await found("boxes"), ["two boxes of candles"]);
  assert.deepEqual(await found("tidal"), []);
  assert.deepEqual(await found("magpie"), ["a tiding of magpies and a boxing day"]);
});

test("a field's name does not narrow the search: 250 newer entries with a field called 'ladder' do not crowd out the one that says it", async () => {
  await entry("the ladder is by the shed", {}, 5);
  await t.db.query(
    `INSERT INTO organ_entries (organ, verb, body, fields, known_as, written_by, recorded_at)
     SELECT 'daily_want', 'say', 'something else ' || g, '{"ladder": "no"}'::jsonb, 'lived', 'self', NOW() - make_interval(secs => g)
     FROM generate_series(1, 250) g`);
  assert.deepEqual(await found("ladder"), ["the ladder is by the shed"]);
});
