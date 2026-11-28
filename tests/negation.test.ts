import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { computeCoreAffect, lookup, scoreWords } from "../src/daemon/affect";
import { computeMoodFromAffect, emotionMatchesMood } from "../src/daemon/mood";
import { tallyKey } from "../src/shared/feeling-words";
import { buildMoodCloud, feelingTerms } from "../src/daemon/mood-cloud";
import { runLexiconProposals } from "../src/daemon/lexicon-proposals";
import { checkStartle } from "../src/daemon/somatic";
import { tooPainfulToHand } from "../src/tools/ritual/orient-reads";
import { compareSelfRead, scoreSelfRead, selfReadTokens } from "../src/memory/self-read";
import { scoreFeeling } from "../src/memory/affect";
import { handleWeatherLog } from "../src/tools/weather/log";
import { hasNegatedWord, isNegatedAt } from "../src/shared/negation";
import { wordsOf } from "../src/shared/feeling-words";
import { startTestDb, type TestDb } from "./helpers/test-db";

// Bug 26 (25 Oct 2026): a negated feeling word does not vote. It is dropped,
// never flipped ("not afraid" is not "calm"). One rule, shared/negation.ts,
// read through the lexicon lookup, so every route from a phrase to a vote
// obeys it. Bug 28's token match (emotionMatchesMood) uses it too.

let t: TestDb;

before(async () => {
  t = await startTestDb();
});
after(async () => {
  await t.stop();
});
beforeEach(async () => {
  await t.db.exec(`
    DELETE FROM startles; DELETE FROM citations; DELETE FROM affect; DELETE FROM relational_state;
    DELETE FROM mind_lexicon; DELETE FROM daemon_proposals; DELETE FROM self_reads;
    DELETE FROM observations; DELETE FROM entities;
  `);
});

test("the rule: a negator up to three words back, in the same clause", () => {
  const neg = (s: string, i: number) => isNegatedAt(wordsOf(s), i);
  assert.equal(neg("not afraid", 1), true);
  assert.equal(neg("never safe", 1), true);
  assert.equal(neg("didn't feel safe", 2), true);
  assert.equal(neg("didn’t feel safe", 2), true, "the curly apostrophe is the plain one");
  assert.equal(neg("isn't afraid", 1), true);
  assert.equal(neg("without fear", 1), true);
  assert.equal(neg("hardly calm", 1), true);
  assert.equal(neg("barely settled", 1), true);
  assert.equal(neg("not at all afraid", 3), true);
  assert.equal(neg("not even a little afraid", 4), true, "four words back is in reach");
  assert.equal(neg("not in the least afraid", 4), true);
  assert.equal(neg("not the slightest bit afraid", 4), true);
  assert.equal(neg("not really quite at all afraid", 5), false, "five back is not");
  assert.equal(neg("neither calm nor safe", 1), true, "'neither' negates what follows it");
  assert.equal(neg("neither calm nor safe", 3), true, "and so does 'nor'");
  assert.equal(neg("nobody safe", 1), true);
  assert.equal(neg("nowhere safe", 1), true);
  assert.equal(neg("lacking calm", 1), true);
  for (const w of ["dont", "didnt", "doesnt", "isnt", "wasnt", "arent", "werent", "cant", "couldnt", "wont", "wouldnt", "shouldnt", "hasnt", "havent", "hadnt", "aint"]) {
    assert.equal(neg(`${w} feel safe`, 2), true, w);
  }
  assert.equal(neg("not afraid and safe", 3), false, "a standalone 'and' ends the clause, as the self-read's cut does");
  assert.equal(neg("not afraid or safe", 3), true, "'or' does not");
  assert.equal(neg("not - afraid", 2), false, "a spaced dash ends the clause, even right after the negator");
  assert.equal(neg("afraid and not sure", 0), false, "a negator after a word does not reach back");
  assert.equal(neg("not afraid, just tired", 3), false, "a comma ends the clause");
  assert.equal(neg("not afraid; tired", 2), false, "so does a semicolon");
  assert.equal(neg("not only tender but fierce", 4), false, "and so does 'but'");
  assert.equal(neg("not only tender but fierce", 2), true, "what is before the 'but' is dropped, not kept");
  assert.equal(neg("no, afraid", 1), false, "'No,' is an answer, not a negation of what follows");
  assert.equal(neg("unafraid", 0), false);
  assert.equal(neg("fearless", 0), false);
  assert.equal(hasNegatedWord("unafraid"), false);
  assert.equal(hasNegatedWord("fearless"), false);
  assert.equal(hasNegatedWord("not"), false, "a lone negator has nothing to negate");
  assert.equal(hasNegatedWord("not sure"), true);
});

test("lookup: a negated word casts no vote, and is not flipped", () => {
  assert.equal(lookup("afraid") !== null, true);
  assert.equal(lookup("not afraid"), null);
  assert.equal(lookup("never safe"), null);
  assert.equal(lookup("didn't feel safe"), null);
  assert.equal(lookup("wasn’t afraid"), null);
  assert.equal(lookup("without fear"), null);
  assert.equal(lookup("Not Afraid"), null);
  // Unaffected: words that are not negations, and a negator that comes after.
  assert.deepEqual(lookup("unafraid"), null, "unafraid is not in the lexicon, and the rule does not touch it");
  assert.deepEqual(lookup("fearless"), null);
  assert.deepEqual(lookup("afraid and not sure"), lookup("afraid"));
  assert.deepEqual(lookup("not afraid, just tired"), lookup("tired"));
  assert.deepEqual(lookup("not afraid and safe"), lookup("safe"));
  assert.equal(lookup("didnt feel safe"), null);
  assert.equal(lookup("isnt afraid"), null);
  assert.equal(lookup("not even a little afraid"), null);
  assert.equal(lookup("neither calm nor safe"), null);
  assert.deepEqual(lookup("quiet pride"), lookup("quiet pride"));
  // A phrase the mind taught as itself is read as itself.
  assert.deepEqual(lookup("not alone", { "not alone": [0.6, 0.3] }), [0.6, 0.3]);
  // The mind's own word is negated like the shared ones.
  assert.equal(lookup("not fraught", { fraught: [-0.6, 0.8] }), null);
  assert.deepEqual(lookup("fraught", { fraught: [-0.6, 0.8] }), [-0.6, 0.8]);
  // Folded accents go through the same rule.
  assert.equal(lookup("not naïve", { naive: [0.1, 0.1] }), null);
});

test("scoreWords and core affect: the vote is dropped, the others stand", () => {
  assert.equal(scoreWords("not afraid"), null);
  assert.equal(scoreWords("never safe"), null);
  const tired = scoreWords("tired");
  assert.deepEqual(scoreWords("not afraid, just tired"), tired);
  assert.deepEqual(scoreWords("afraid and not sure"), scoreWords("afraid"));
  assert.deepEqual(scoreWords("didn't feel safe, tired"), tired);

  assert.equal(computeCoreAffect({ "not afraid": 5 }, 1), null, "no vote at all is no reading, not a calm one");
  const mixed = computeCoreAffect({ "not afraid": 5, tired: 2 }, 1)!;
  const tiredOnly = computeCoreAffect({ tired: 2 }, 1)!;
  assert.equal(mixed.valence, tiredOnly.valence);
  assert.equal(mixed.arousal, tiredOnly.arousal);
  assert.equal(mixed.matched, 2);
  assert.equal(mixed.signals, 7, "the unread phrase still counts as a signal it could not read");
});

test("the mood tally: 'not afraid' does not pull the mood toward afraid", async () => {
  const e = await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Maud', 'person') RETURNING id`);
  for (const emotion of ["not afraid", "never safe", "not afraid, just tired"]) {
    await t.db.query(`INSERT INTO observations (entity_id, content, emotion) VALUES ($1, 'x', $2)`, [e.rows[0].id, emotion]);
  }
  const mood = await computeMoodFromAffect(t.env, new Date(Date.now() - 48 * 3600e3).toISOString(), new Date(Date.now() + 1000));
  const core = computeCoreAffect(mood.emotionCounts, 1)!;
  assert.equal(core.matched, 2, "only 'just tired' reads (once, counted twice for being recent)");
  assert.equal(core.valence, scoreWords("tired")!.valence);
});

test("self-read and mood agree on 'and': 'not afraid and safe' keeps safe in both", () => {
  assert.deepEqual(selfReadTokens("not afraid and safe"), ["safe"]);
  assert.deepEqual(scoreSelfRead("not afraid and safe"), computeCoreAffect({ safe: 1 }, 1));
  assert.deepEqual(scoreWords("not afraid and safe"), scoreWords("safe"));
});

test("contractions survive the mood tally; the forms without the apostrophe read as negated", async () => {
  const curly = String.fromCharCode(0x2019);
  assert.equal(tallyKey("didn't feel safe"), "didn't feel safe");
  assert.equal(tallyKey(`isn${curly}t afraid`), "isn't afraid");
  assert.equal(tallyKey("Tender \u{1F319}"), "tender");

  const phrases = ["didn't feel safe", "didnt feel safe", `isn${curly}t afraid`, `can${curly}t feel calm`];
  const now = new Date();
  const cutoff = new Date(now.getTime() - 48 * 3600e3).toISOString();
  const read = (m: { emotionCounts: Record<string, number> }) => computeCoreAffect(m.emotionCounts, 1);

  const e = await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Maud', 'person') RETURNING id`);
  for (const emotion of phrases) {
    await t.db.query(`INSERT INTO observations (entity_id, content, emotion) VALUES ($1, 'x', $2)`, [e.rows[0].id, emotion]);
  }
  const stream = await computeMoodFromAffect(t.env, cutoff, new Date(Date.now() + 1000));
  assert.equal(Object.values(stream.emotionCounts).reduce((a, b) => a + b, 0) >= 4, true, "the stream tallied the phrases");
  assert.equal(read(stream), null);
});

test("startle: a negated alarm word does not startle; an unnegated one still does", async () => {
  const e = await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Maud', 'person') RETURNING id`);
  const obs = async (emotion: string) =>
    (await t.db.query<{ id: number }>(
      `INSERT INTO observations (entity_id, content, emotion, weight) VALUES ($1, 'a crash', $2, 'heavy') RETURNING id`, [e.rows[0].id, emotion],
    )).rows[0].id;
  const startles = async () => (await t.db.query(`SELECT 1 FROM startles`)).rows.length;

  for (const calm of ["not afraid", "never panic", "wasn't scared", "without fear", "not afraid, just tired"]) {
    await checkStartle(t.env, await obs(calm), "a crash", calm, "heavy");
  }
  assert.equal(await startles(), 0);
  await checkStartle(t.env, await obs("afraid"), "a crash", "afraid", "heavy");
  assert.equal(await startles(), 1);
  const real = "afraid and not sure";
  await checkStartle(t.env, await obs(real), "a crash", real, "heavy");
  assert.equal(await startles(), 2, "a negator after the word does not undo it");
});

test("self-read keeps its behaviour, now on the shared negator list", () => {
  assert.deepEqual(selfReadTokens("I'm quiet, not anxious and proud. Never settled"), ["quiet", "proud"]);
  assert.deepEqual(selfReadTokens("I’m not afraid, but tired"), ["tired"]);
  assert.equal(scoreSelfRead("not anxious"), null);
  assert.match(compareSelfRead("not anxious, warm and settled", null), /1 negated phrase set aside/);
  assert.match(compareSelfRead("didn't feel safe", null), /1 negated phrase set aside/);
  // Its own phrase-level test is the same as it was: anything with a negator in it goes.
  assert.deepEqual(selfReadTokens("nothing wrong, less tired, calm"), ["calm"]);
});

test("Rising's gate: a negated painful word is not a painful charge", () => {
  assert.equal(tooPainfulToHand(undefined, "afraid", {}), true);
  assert.equal(tooPainfulToHand(undefined, "not afraid", {}), false, "read as nothing: handed over as before");
  assert.equal(tooPainfulToHand(undefined, "not afraid, grieving", {}), true);
  assert.equal(tooPainfulToHand(undefined, "never sad", {}), false);
});

test("write-time scoring: the feeling a mind says it did not have is stored unscored", async () => {
  const [a, b, c] = await scoreFeeling(t.env, ["not afraid", "afraid", "not afraid, just tired"], {});
  assert.equal(a, null);
  assert.ok(b && b.valence < 0);
  assert.deepEqual(c, scoreWords("tired"));

  await t.db.query(`INSERT INTO entities (name, entity_type) VALUES ('Maud', 'person')`);
  await handleWeatherLog(t.env, { person: "Maud", feeling: "not afraid", intensity: "present" });
  const r = (await t.db.query<{ valence: number | null; scored_by: string }>(`SELECT valence, scored_by FROM affect`)).rows[0];
  assert.equal(r.valence, null);
  assert.equal(r.scored_by, "none");
});

test("lexicon proposals: a negated use is not a use of the word", async () => {
  const e = await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Maud', 'person') RETURNING id`);
  const observe = async (emotion: string, n: number) => {
    for (let i = 0; i < n; i++) await t.db.query(`INSERT INTO observations (entity_id, content, emotion) VALUES ($1, 'x', $2)`, [e.rows[0].id, emotion]);
  };
  await observe("fraught", 2);
  await observe("not fraught", 2);      // two uses plus two negated: still only two uses
  await observe("brittle", 3);
  await observe("not gloaming", 4);     // never a word to teach, "not gloaming" nor "gloaming"
  await t.db.query(`INSERT INTO self_reads (content) VALUES ('I am brittle'), ('not gloaming, not fraught')`);
  assert.deepEqual(await runLexiconProposals(t.env), { proposed: 1 });
  const terms = (await t.db.query<{ lexicon_term: string }>(`SELECT lexicon_term FROM daemon_proposals`)).rows.map((r) => r.lexicon_term);
  assert.deepEqual(terms, ["brittle"]);
});

test("mood cloud: a negated phrase is its own term, never the word", () => {
  assert.deepEqual(feelingTerms("not afraid, just tired"), ["not afraid", "tired"]);
  assert.deepEqual(feelingTerms("afraid and not sure"), ["afraid", "not sure"]);
  const now = new Date("2026-10-25T12:00:00Z");
  const at = new Date("2026-10-25T11:00:00Z");
  const cloud = buildMoodCloud([
    { id: 1, words: "not afraid", organ: "weather", at },
    { id: 2, words: "afraid", organ: "weather", at },
    { id: 3, words: "not afraid", organ: "weather", at },
  ], now);
  const byText = Object.fromEntries(cloud.terms.map((x) => [x.text, x.feelings]));
  assert.deepEqual(byText, { "not afraid": 2, afraid: 1 });
});

test("bug 28: any one feeling token of a stored emotion can match the mood", () => {
  assert.equal(emotionMatchesMood("Tender, tired", "tender"), true);
  assert.equal(emotionMatchesMood("tired, TENDER", "tender"), true);
  assert.equal(emotionMatchesMood("tender", "tender"), true, "the exact single word still matches");
  assert.equal(emotionMatchesMood("Tender \u{1F319}", "tender"), true, "read as the mood tally reads it");
  assert.equal(emotionMatchesMood("quiet certainty, tired", "quiet certainty"), true);
  assert.equal(emotionMatchesMood("tenderly", "tender"), false);
  assert.equal(emotionMatchesMood("not tender", "tender"), false);
  assert.equal(emotionMatchesMood("not tender, tired", "tender"), false);
  assert.equal(emotionMatchesMood("tender, not afraid", "tender"), true);
  assert.equal(emotionMatchesMood("not tender", "not tender"), true, "a mood that is itself 'not tender' still tints what says so");
  assert.equal(emotionMatchesMood("not afraid, tired", "not afraid"), true);
  assert.equal(emotionMatchesMood("tender", undefined), false);
  assert.equal(emotionMatchesMood(null, "tender"), false);
  assert.equal(emotionMatchesMood("", "tender"), false);
});
