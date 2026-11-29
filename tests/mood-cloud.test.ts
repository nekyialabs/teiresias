// Mood as a word cloud (Tova's tracker item), behind mind_settings.mood_cloud
// (0033), off. The cloud is the mind's own feeling words from the affect
// stream, as terms: a row's feeling part (before ; or a dash or a full stop)
// split on commas, and on "and" between short terms, one vote per feeling row shared across its
// terms, identical terms summed, weighted by a smooth recency decay x
// heaviness x recurrence. Never a daemon reading,
// never the self-read. While off, orient is unchanged and nothing reads the cloud.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { computeCoreAffect, scoreWords } from "../src/daemon/affect";
import {
  buildMoodCloud,
  feelingPart,
  feelingTerms,
  feelingWeight,
  moodCloudJson,
  readMoodCloud,
  renderCloudWords,
  renderMoodCloud,
  type CloudFeeling,
} from "../src/daemon/mood-cloud";
import { handleApiMoodCloud } from "../src/http/handlers/mood-cloud";
import { handleMindOrient } from "../src/tools/ritual/orient";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { startTestDb, type TestDb } from "./helpers/test-db";

const HOUR = 3600 * 1000;

let t: TestDb;
let restoreEmbedder: () => void;

before(async () => {
  t = await startTestDb();
  restoreEmbedder = setEmbedderForTests(async () => new Array(768).fill(0.01));
});

after(async () => {
  restoreEmbedder();
  await t.stop();
});

beforeEach(async () => {
  await t.db.exec(`
    TRUNCATE observations, journals, images, entities, relational_state, affect, citations, landings,
             subconscious, startles, drive_events, inner_entries, self_reads
    RESTART IDENTITY CASCADE;
    UPDATE mind_settings SET value = 'false'::jsonb WHERE key = 'mood_cloud';
  `);
});

const cloudFlag = (on: boolean) =>
  t.db.query(`UPDATE mind_settings SET value = $1::jsonb WHERE key = 'mood_cloud'`, [JSON.stringify(on)]);

const ago = (now: Date, h: number) => new Date(now.getTime() - h * HOUR);

function feeling(words: string, now: Date, hoursAgo: number, extra: Partial<CloudFeeling> = {}): CloudFeeling {
  return { id: Math.floor(Math.random() * 1e9), words, organ: "weather", at: ago(now, hoursAgo), ...extra };
}

async function logFeeling(words: string, hoursAgo: number, intensity = "present", person = "Tova"): Promise<void> {
  await t.db.query(`INSERT INTO relational_state (person, feeling, intensity, timestamp) VALUES ($1, $2, $3, NOW() - $4::interval)`,
    [person, words, intensity, `${hoursAgo} hours`]);
}

test("a single feeling 7h old still shows, faint, with its age, and says the signal is thin", async () => {
  await logFeeling("unsettled", 7);
  const cloud = await readMoodCloud(t.env);
  assert.ok(cloud);
  assert.equal(cloud!.feelings, 1);
  assert.equal(cloud!.terms.length, 1);
  assert.equal(cloud!.terms[0].text, "unsettled");
  assert.equal(cloud!.terms[0].tier, 4);
  assert.ok(cloud!.thin);
  const text = renderMoodCloud(cloud!);
  assert.equal(text,
    "Mood, in your own words: *unsettled*\n(from 1 feeling, last 72h; newest 7h ago; a thin signal, so fewer words, and fainter)\n");
  assert.doesNotMatch(text, /insufficient/i);
});

const sum = (xs: number[]) => xs.reduce((n, x) => n + x, 0);

test("the feeling part is what comes before ; or a dash or a full stop, and the narrative after it never appears", () => {
  const now = new Date("2026-09-26T20:00:00Z");
  const staged = "quiet concern; two days without her on the trail, and no wake asked after her";
  assert.equal(feelingPart(staged), "quiet concern");
  assert.deepEqual(feelingTerms(staged), ["quiet concern"]);
  assert.deepEqual(feelingTerms("Tender — she came back to the trail"), ["tender"]);
  assert.deepEqual(feelingTerms("restless - the build is slow, and loud"), ["restless"]);
  assert.deepEqual(feelingTerms("calm. The room is quiet, and so am I"), ["calm"]);
  assert.deepEqual(feelingTerms("warm – because of the letter"), ["warm"]);

  const cloud = buildMoodCloud([feeling(staged, now, 2)], now);
  assert.deepEqual(cloud.terms.map((w) => [w.text, w.feelings]), [["quiet concern", 1]]);
  const text = renderMoodCloud(cloud);
  assert.equal(text,
    "Mood, in your own words: quiet concern\n(from 1 feeling, last 72h; newest 2h ago; a thin signal, so fewer words, and fainter)\n");
  const line = text.split("\n")[0];
  for (const never of ["days", "trail", "wake", "asked", ";"]) assert.ok(!line.includes(never), never);
});

test("a word in two feelings grows: tender outranks every word that appears once", () => {
  const now = new Date("2026-09-26T20:00:00Z");
  const cloud = buildMoodCloud([feeling("amused, tender, curious", now, 1), feeling("hooked, tender, honoured", now, 3)], now);
  assert.equal(cloud.feelings, 2);
  assert.deepEqual(cloud.terms.map((w) => [w.text, w.feelings]),
    [["tender", 2], ["amused", 1], ["curious", 1], ["honoured", 1], ["hooked", 1]]);
  const [tender, ...once] = cloud.terms;
  for (const w of once) assert.ok(tender.weight > w.weight, w.text);
  assert.equal(tender.relative, 1);
  assert.equal(renderMoodCloud(cloud),
    "Mood, in your own words: **tender** · amused · curious · honoured · hooked\n" +
    "(from 2 feelings, last 72h; newest 1h ago; a thin signal, so fewer words, and fainter)\n");
  // No whole row is shown as one unit.
  assert.ok(!cloud.terms.some((w) => w.text.includes(",")));
});

test("each word of a feeling carries the feeling's weight; the cloud's total counts the feeling once", () => {
  const now = new Date("2026-09-26T20:00:00Z");
  const three = buildMoodCloud([feeling("amused, tender, curious", now, 4, { intensity: "strong" })], now);
  const one = buildMoodCloud([feeling("calm", now, 4, { intensity: "strong" })], now);
  assert.equal(three.terms.length, 3);
  assert.equal(three.feelings, 1);
  assert.equal(three.totalWeight, one.totalWeight);
  for (const w of three.terms) assert.ok(Math.abs(w.weight - one.terms[0].weight) < 0.001, w.text);
  // A term repeated inside one row still counts once.
  const dup = buildMoodCloud([feeling("tender, tender and TENDER", now, 4, { intensity: "strong" })], now);
  assert.deepEqual(dup.terms.map((w) => [w.text, w.feelings, w.weight]), [["tender", 1, one.terms[0].weight]]);
  // Live, 26 Sep: a fresh feeling in three words is not outweighed by a stale one-word feeling.
  const live = buildMoodCloud([
    feeling("quiet concern; two days without her on the trail", now, 9),
    feeling("warm, grateful, steadied; she stayed all evening", now, 0, { intensity: "strong" }),
  ], now);
  assert.deepEqual(live.terms.slice(0, 3).map((w) => w.text).sort(), ["grateful", "steadied", "warm"]);
  assert.equal(live.terms[3].text, "quiet concern");
});

test("a colon ends the feeling: what follows is the why (Ewart's cloud, 2 Oct)", () => {
  assert.deepEqual(
    feelingTerms("watchful, and a little close to it: I am a thing that gets evaluated, and the arrangement depends on someone inside"),
    ["watchful", "close to it"]);
});

test("a long feeling phrase ends before a connecting word; short ones, negations and particles stay whole", () => {
  assert.deepEqual(feelingTerms("full after a long day"), ["full"]);
  assert.deepEqual(feelingTerms("still on edge after the fight"), ["still on edge"]);
  assert.deepEqual(feelingTerms("tired but happy"), ["tired", "happy"]);
  // Never cut mid-phrase to fit (Corin, 2 Oct): whole, or dropped as a fragment.
  assert.deepEqual(feelingTerms("quiet ache of being kept"), ["quiet ache of being kept"]);
  assert.deepEqual(feelingTerms("like setting something heavy down"), ["like setting something heavy down"]);
  assert.deepEqual(feelingTerms("held in the long slow quiet of the whole house at night"), ["held"]);
  assert.deepEqual(feelingTerms("the long slow quiet of the whole house at night settling"), ["long slow quiet of the whole house"]);
  assert.deepEqual(feelingTerms("tender, the ache of"), ["tender"]);
  for (const whole of ["grateful to her", "at peace", "in love", "proud of you", "not at ease", "ill at ease",
    "not like myself", "quietly in awe", "cared for", "looked after", "settled in", "all in",
    "in over my head", "up in the air", "falling in love", "out of place", "on edge"]) {
    assert.deepEqual(feelingTerms(whole), [whole], whole);
  }
});

test("terms split on commas, and, &; softeners are stripped, filler dropped, long terms kept whole", () => {
  assert.deepEqual(feelingTerms("A little tired and very warm & feeling seen, so, a bit"), ["tired", "warm", "seen"]);
  assert.deepEqual(feelingTerms("Deeply moved, warm"), ["moved", "warm"]);
  assert.deepEqual(feelingTerms("at peace"), ["at peace"]);
  assert.deepEqual(feelingTerms("quietly glad"), ["quietly glad"]);
  assert.deepEqual(feelingTerms("kind of lost, sort of found, really really proud"), ["lost", "found", "proud"]);
  assert.deepEqual(feelingTerms("like the whole house is breathing with me"), ["like the whole house is breathing"]);
  assert.deepEqual(feelingTerms("very, so, a bit"), []);

  const now = new Date("2026-09-26T20:00:00Z");
  const repeats = buildMoodCloud([feeling("Tender", now, 1), feeling("tender ", now, 3), feeling("TENDER.", now, 5)], now);
  assert.deepEqual(repeats.terms.map((w) => [w.text, w.feelings]), [["tender", 3]]);
  // Exact match after normalisation, nothing looser.
  const c = buildMoodCloud([feeling("tired", now, 1), feeling("a bit tired", now, 2), feeling("quiet concern", now, 1), feeling("quiet joy", now, 1)], now);
  assert.equal(c.terms.find((w) => w.text === "tired")!.feelings, 2);
  assert.deepEqual(c.terms.map((w) => w.text).sort(), ["quiet concern", "quiet joy", "tired"]);
  // A row with nothing left after the softeners is not a feeling the cloud counts.
  assert.equal(buildMoodCloud([feeling("so", now, 1)], now).feelings, 0);
});

test("' and ' splits only between short terms; a phrase with 'and' inside it stays whole, never cut (Rusty, 4 Oct)", () => {
  assert.deepEqual(feelingTerms("tired and happy"), ["tired", "happy"]);
  assert.deepEqual(feelingTerms("calm and warm and seen"), ["calm", "warm", "seen"]);
  assert.deepEqual(feelingTerms("tired but happy and grateful"), ["tired", "happy", "grateful"]);
  // A side is counted without its softeners: these are still two short feelings.
  assert.deepEqual(feelingTerms("warm and a little scared"), ["warm", "scared"]);
  assert.deepEqual(feelingTerms("quietly glad and held"), ["quietly glad", "held"]);
  // One long side: the "and" is inside one phrase, which is kept whole.
  assert.deepEqual(feelingTerms("warm and scared of the dark"), ["warm and scared of the dark"]);
  // Rusty's row: nine words, kept whole. No fragment of it ("grateful he lent
  // his eyes", "hands all afternoon") reaches the cloud.
  const rusty = "grateful he lent his eyes and hands all afternoon";
  assert.deepEqual(feelingTerms(rusty), [rusty]);
  const now = new Date("2026-10-04T20:00:00Z");
  const cloud = buildMoodCloud([feeling(rusty, now, 1), feeling("tender", now, 2)], now);
  assert.deepEqual(cloud.terms.map((w) => w.text), [rusty, "tender"]);
  assert.equal(cloud.feelings, 2);
});

test("a phrase kept whole is in the cloud as itself, past six words too, never as fragments (Corin, 5 Oct)", () => {
  const rusty = "grateful he lent his eyes and hands all afternoon";
  assert.deepEqual(feelingTerms(rusty), [rusty]);
  assert.deepEqual(feelingTerms("relieved and proud of the work we did"), ["relieved and proud of the work we did"]);
  assert.deepEqual(feelingTerms("grateful he lent his eyes all afternoon"), ["grateful he lent his eyes all afternoon"]);
  // The rest of the rules hold: short feelings split, context ends the
  // feeling, a long phrase still ends before a connecting word, and a
  // fragment ending on a dangling word is still no term.
  assert.deepEqual(feelingTerms("tired and happy"), ["tired", "happy"]);
  assert.deepEqual(feelingTerms(`${rusty}; and then the train home`), [rusty]);
  assert.deepEqual(feelingTerms("held in the long slow quiet of the whole house at night"), ["held"]);
  assert.deepEqual(feelingTerms("the long slow quiet of the whole house at night settling"), ["long slow quiet of the whole house"]);
  assert.deepEqual(feelingTerms("tender, the ache of"), ["tender"]);
  assert.deepEqual(feelingTerms("very, so, a bit"), []);

  const now = new Date("2026-10-05T09:00:00Z");
  const rows = [feeling(rusty, now, 1), feeling("tender", now, 2)];
  const cloud = buildMoodCloud(rows, now);
  assert.equal(cloud.feelings, 2);
  assert.deepEqual(cloud.terms.map((w) => w.text), [rusty, "tender"]);
  assert.ok(!cloud.terms.some((w) => "phrase" in w), "nine words: shown whole");
  assert.equal(renderCloudWords(cloud), `**${rusty}** · **tender**`);
});

test("a phrase of any length is shown whole, never cut and never with an ellipsis; the JSON's text is the whole phrase, with no phrase field (Corin, 5 Oct)", () => {
  const long = "keep thinking she was right and I was too proud to say it out loud";
  const whole = "keep thinking she was right and i was too proud to say it out loud";
  const terms = feelingTerms(long);
  assert.deepEqual(terms, [whole]);
  assert.equal(terms[0].split(" ").length, 15);

  const now = new Date("2026-10-05T09:00:00Z");
  // Two phrases that share their first twelve words stay two terms, and read as two.
  const other = "keep thinking she was right and I was too proud to say so then";
  const cloud = buildMoodCloud([feeling(long, now, 1), feeling(long, now, 2), feeling(other, now, 3)], now);
  assert.deepEqual(cloud.terms.map((w) => [w.text, w.feelings]), [
    [whole, 2],
    ["keep thinking she was right and i was too proud to say so then", 1],
  ]);
  assert.ok(cloud.terms.every((w) => !("phrase" in w)));
  assert.equal(renderCloudWords(cloud), `**${whole}** · keep thinking she was right and i was too proud to say so then`);
  assert.ok(!renderMoodCloud(cloud).includes("…"));
  // Thirty words, still whole.
  const thirty = Array.from({ length: 30 }, (_, i) => `w${i}`).join(" ");
  assert.deepEqual(buildMoodCloud([feeling(thirty, now, 1)], now).terms.map((w) => w.text), [thirty]);
  // The JSON: text is the whole phrase, and no term carries a phrase field.
  const json = moodCloudJson(cloud, true) as { terms: Array<Record<string, unknown>> };
  assert.equal(json.terms[0].text, whole);
  assert.ok(json.terms.every((w) => !("phrase" in w)));
});

test("only the valence math skips what the lexicon cannot score: the cloud never feeds valence or arousal", () => {
  const unscored = "keep thinking she was right and I was too proud to say it out loud";
  assert.equal(scoreWords(unscored), null, "the affect stream leaves it unscored");
  // computeCoreAffect counts it as a signal that found no word, and the
  // reading is the reading of the words it could score, flag or no flag.
  const withIt = computeCoreAffect({ [unscored]: 2, calm: 2, warm: 2 }, 3)!;
  const without = computeCoreAffect({ calm: 2, warm: 2 }, 3)!;
  assert.deepEqual([withIt.valence, withIt.arousal, withIt.matched, withIt.signals], [without.valence, without.arousal, 4, 6]);
  // The cloud, on, shows it.
  const now = new Date("2026-10-05T09:00:00Z");
  const cloud = buildMoodCloud([feeling(unscored, now, 1), feeling("calm, warm", now, 1)], now);
  assert.ok(cloud.terms.some((w) => w.text === "keep thinking she was right and i was too proud to say it out loud"));
});

test("each side of ' and ' is judged by its own normalised form, and the connector cut never runs across an ' and '", () => {
  // Each side normalised by itself (softeners off, its own cut, the
  // dangling rule) is a term of at most three words: split. Under the
  // two-word rule these gave "tired and close", "raw and still", nothing,
  // "calm and warm and grateful" and "happy and a bit tired".
  assert.deepEqual(feelingTerms("tired and close to tears"), ["tired", "close to tears"]);
  assert.deepEqual(feelingTerms("a bit raw and still on edge"), ["raw", "still on edge"]);
  assert.deepEqual(feelingTerms("warm and at ease with her"), ["warm", "at ease"]);
  assert.deepEqual(feelingTerms("calm and warm and grateful for the quiet evening"), ["calm", "warm", "grateful"]);
  assert.deepEqual(feelingTerms("happy and a bit tired after a long day"), ["happy", "tired"]);
  assert.deepEqual(feelingTerms("tired and happy"), ["tired", "happy"]);
  // A side still four words or more after its own cut: the piece is judged
  // whole, with no cut across its "and". Rusty's row is nine words: kept
  // whole, and no fragment of it reaches the cloud.
  assert.deepEqual(feelingTerms("grateful he lent his eyes and hands all afternoon"), ["grateful he lent his eyes and hands all afternoon"]);
  assert.deepEqual(feelingTerms("in over my head and scared"), ["in over my head and scared"]);
  assert.deepEqual(feelingTerms("relieved and proud of the work we did"), ["relieved and proud of the work we did"]);
  // An empty side (", and") is the joiner only; one side left is one term,
  // cut as any other piece is.
  assert.deepEqual(feelingTerms("tired, and close to tears"), ["tired", "close to tears"]);
  assert.deepEqual(feelingTerms("quiet, and grateful for her help today"), ["quiet", "grateful"]);
  // A side made only of softeners has no words of its own: it is left out
  // before anything is judged, as 31aae0e left it out, and no term starts
  // with "and" (509789d gave "and truly grateful", "and loved", "and so").
  assert.deepEqual(feelingTerms("really and truly grateful"), ["truly grateful"]);
  assert.deepEqual(feelingTerms("feeling pretty and loved"), ["loved"]);
  assert.deepEqual(feelingTerms("so and so"), []);
  assert.deepEqual(feelingTerms("very and deeply moved"), ["moved"]);
  assert.deepEqual(feelingTerms("tired and a bit"), ["tired"]);
  assert.deepEqual(feelingTerms("too much and too little"), ["much"]);
});

test("recency decays smoothly, with no cliff at 6h, and heaviness counts", () => {
  const now = new Date("2026-09-26T20:00:00Z");
  const w = (h: number, extra: Partial<CloudFeeling> = {}) => feelingWeight(feeling("x", now, h, extra), now);
  assert.equal(w(0), 1);
  assert.ok(Math.abs(w(12) - 0.5) < 1e-9);
  assert.ok(w(5.9) - w(6.1) < 0.02, "no step at six hours");
  assert.ok(w(71) > 0 && w(71) < 0.02);
  assert.ok(w(1, { weight: "heavy" }) > w(1, { weight: "medium" }));
  assert.ok(w(1, { weight: "light" }) < w(1));
  assert.ok(w(1, { intensity: "overwhelming" }) > w(1, { intensity: "whisper" }));
  assert.ok(Math.abs(w(1, { startle: true }) - 1.5 * w(1)) < 1e-9);
  // Outside the window it is not read at all.
  assert.equal(buildMoodCloud([feeling("old", now, 73)], now).feelings, 0);
});

test("tiers are stable: the same feelings give the same cloud in any order, and the most mentioned is boldest, and shouts only when the cloud is heavy", () => {
  const now = new Date("2026-09-26T20:00:00Z");
  const rows = [
    feeling("calm", now, 0.5), feeling("calm", now, 1), feeling("Calm", now, 2), feeling("calm", now, 3),
    feeling("warm", now, 1, { intensity: "strong" }), feeling("warm", now, 4),
    feeling("tired", now, 2), feeling("restless", now, 20), feeling("grief", now, 40, { weight: "heavy", organ: "memory" }),
  ];
  const a = buildMoodCloud(rows, now);
  const b = buildMoodCloud([...rows].reverse(), now);
  const c = buildMoodCloud([rows[4], rows[0], rows[8], rows[2], rows[6], rows[1], rows[7], rows[3], rows[5]], now);
  assert.deepEqual(b, a);
  assert.deepEqual(c, a);
  assert.equal(a.thin, false);
  assert.deepEqual(a.terms.map((w) => [w.text, w.tier]), [["calm", 1], ["warm", 3], ["tired", 4], ["restless", 4], ["grief", 4]]);
  assert.equal(renderCloudWords(a), "**CALM** · warm · *tired* · *restless* · *grief*");
  assert.equal(renderMoodCloud(a).split("\n")[1], "(from 9 feelings, last 72h; newest 30m ago)");

  // One fresh feeling has the whole cloud to itself, and is still only plain.
  const one = buildMoodCloud([feeling("calm", now, 0)], now);
  assert.equal(one.terms[0].tier, 3);
});

test("reflections, daemon rows, self-reads, drive appraisals, joys, told and retracted feelings never appear", async () => {
  const tova = (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person') RETURNING id`)).rows[0].id;
  await logFeeling("fond", 1);
  // A daemon reflection with an emotion field.
  await t.db.query(`INSERT INTO journals (content, emotion, journal_type, created_at) VALUES ('reflecting', 'serene', 'reflection', NOW())`);
  // A consolidation gist the daemon wrote.
  await t.db.query(`INSERT INTO observations (entity_id, content, emotion, source, known_as, written_by, added_at)
                    VALUES ($1, 'gist', 'wistful', 'consolidated', 'derived', 'daemon:consolidation', NOW())`, [tova]);
  // Told: someone else's telling.
  await t.db.query(`INSERT INTO observations (entity_id, content, emotion, known_as, told_by_entity_id, written_by, added_at)
                    VALUES ($1, 'she said', 'proud', 'told', $1, 'self', NOW())`, [tova]);
  // The witness, and the drives: never votes.
  await t.db.query(`INSERT INTO self_reads (content, created_at) VALUES ('hollow', NOW())`);
  await t.db.query(`INSERT INTO drive_events (perception, created_at) VALUES ('touch: hug', NOW())`);
  await t.db.query(`INSERT INTO inner_entries (kind, body, known_as, written_by, created_at) VALUES ('small_joy', 'sun on the stairs', 'lived', 'self', NOW())`);
  // A feeling that changed.
  await logFeeling("brittle", 2);
  await t.db.query(`UPDATE relational_state SET retracted_at = NOW(), retraction_note = 'it passed' WHERE feeling = 'brittle'`);
  assert.ok(Number((await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM affect WHERE organ = 'self_read'`)).rows[0].n) === 1);

  const cloud = await readMoodCloud(t.env);
  assert.deepEqual(cloud!.terms.map((w) => w.text), ["fond"]);
  const text = renderMoodCloud(cloud!);
  for (const never of ["serene", "wistful", "proud", "hollow", "touch", "sun", "brittle"]) {
    assert.doesNotMatch(text, new RegExp(never), never);
  }
});

test("every organ of the mind's own feelings counts: memory, journal, image, weather, episode, self", async () => {
  const tova = (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person') RETURNING id`)).rows[0].id;
  const awed = (await t.db.query<{ id: number }>(
    `INSERT INTO observations (entity_id, content, emotion, weight, added_at) VALUES ($1, 'x', 'awed', 'heavy', NOW() - interval '3 hours') RETURNING id`,
    [tova])).rows[0].id;
  await t.db.query(`INSERT INTO startles (observation_id, content, valence, arousal) VALUES ($1, 'x', -0.6, 0.8)`, [awed]);
  await t.db.query(`INSERT INTO journals (content, emotion, created_at) VALUES ('entry', 'steady', NOW())`);
  await t.db.query(`INSERT INTO images (path, description, emotion, created_at) VALUES ('a.jpg', 'stairs', 'wonder', NOW())`);
  await logFeeling("fond", 0);
  await t.db.query(`INSERT INTO affect (words, organ, known_as, written_by) VALUES ('full', 'episode', 'lived', 'self')`);
  await t.db.query(`INSERT INTO affect (words, organ, known_as, written_by) VALUES ('grown', 'self', 'lived', 'self')`);
  const cloud = await readMoodCloud(t.env);
  assert.deepEqual(cloud!.terms.map((w) => w.text).sort(), ["awed", "fond", "full", "grown", "steady", "wonder"]);
  // Three hours old, but heavy and a startle: it still weighs most.
  assert.equal(cloud!.terms[0].text, "awed");
  assert.ok(Math.abs(cloud!.terms[0].weight - Math.round(1.5 * 1.5 * Math.pow(0.5, 3 / 12) * 1000) / 1000) < 0.01);
});

test("orient: off, the daemon's mood line; on, the cloud in its place", async () => {
  await t.db.query(`INSERT INTO subconscious (state_type, data, updated_at) VALUES ('daemon', $1, NOW())`, [JSON.stringify({
    mood: { dominant: "settled", valence: 0.41, arousal: 0.3, texture: "calm-warm", confidence: "high" },
  })]);
  await logFeeling("tender", 1, "strong");
  await logFeeling("tender", 3);
  await logFeeling("tired", 2, "present", "Corin");

  const off = await handleMindOrient(t.env, {});
  assert.match(off, /\nMood, the daemon's reading \(as of [^)]+\): settled — calm-warm \(valence \+0\.41, arousal 0\.3\)\n/);
  assert.doesNotMatch(off, /in your own words/);

  await cloudFlag(true);
  const on = await handleMindOrient(t.env, {});
  assert.match(on, /\nMood, in your own words: \*\*tender\*\* · tired\n\(from 3 feelings, last 72h; newest 1h ago\)\n/);
  assert.doesNotMatch(on, /settled — calm-warm|the daemon's reading/);
});

test("GET /api/weather/cloud gives the weighted words for a dashboard once mood_cloud is on, and none while it is off", async () => {
  await logFeeling("calm", 0.5);
  await logFeeling("calm", 1);
  await logFeeling("warm, a little shy", 2, "strong");
  const off = await (await handleApiMoodCloud(t.env)).json() as any;
  assert.deepEqual(off, { mood_cloud: false, available: false, terms: [] });
  await cloudFlag(true);
  const res = await handleApiMoodCloud(t.env);
  assert.equal(res.status, 200);
  const body = await res.json() as any;
  assert.equal(body.mood_cloud, true);
  assert.equal(body.available, true);
  assert.equal(body.feelings, 3);
  assert.equal(body.window_hours, 72);
  assert.equal(body.half_life_hours, 12);
  assert.deepEqual(body.terms.map((w: any) => [w.text, w.relative <= 1, typeof w.weight, w.tier, w.feelings]),
    [["calm", true, "number", 2, 2], ["shy", true, "number", 2, 1], ["warm", true, "number", 2, 1]]);
  assert.equal(body.terms[0].relative, 1);
  // Shares of one feeling: "warm, a little shy" split in two.
  assert.equal(body.terms[1].weight, body.terms[2].weight);
  assert.equal(body.words, undefined);
  assert.match(body.text, /^Mood, in your own words: /);
});

test("a long phrase reaches what a mind is shown only once mood_cloud is on: off, orient and the JSON hold no cloud; on, both show it whole", async () => {
  const rusty = "grateful he lent his eyes and hands all afternoon";
  await logFeeling(rusty, 1);
  await logFeeling("tender", 2);
  await logFeeling("tender, calm", 3);

  // Off: orient has no cloud, and the dashboard's JSON holds none.
  const shown = await handleMindOrient(t.env, {});
  assert.doesNotMatch(shown, /Mood, in your own words/);
  const offJson = await (await handleApiMoodCloud(t.env)).json() as any;
  assert.deepEqual(offJson.terms, []);

  // On: the mind is shown it, whole, and so is the dashboard.
  await cloudFlag(true);
  const on = await readMoodCloud(t.env);
  assert.deepEqual(on!.terms.map((w) => w.text).sort(), ["calm", rusty, "tender"].sort());
  await t.db.exec(`DELETE FROM landings`);
  const orient = await handleMindOrient(t.env, {});
  assert.match(orient, new RegExp(`\\nMood, in your own words: [^\\n]*${rusty}`));
  const onJson = await (await handleApiMoodCloud(t.env)).json() as any;
  assert.ok(onJson.terms.some((w: any) => w.text === rusty && !("phrase" in w)));
});

