// Review 2026-09-29 item 12b: cleanFeelingText kept only ASCII after NFKD, so a
// feeling named in Chinese, Russian or with an emoji was stored as null, and
// an accented word lost its accents. It is NFC and Unicode-aware now, and the
// lexicon still reads accented words, whether its entry has the accents or not.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { lookup, lookupWithSource, scoreWords, type Lexicon } from "../src/daemon/affect";
import { computeMoodFromAffect } from "../src/daemon/mood";
import { tallyKey } from "../src/shared/feeling-words";
import { handleMindWrite } from "../src/tools/mind/write";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { cleanFeelingText, foldAccents, lexiconKey } from "../src/shared/text";
import { startTestDb, type TestDb } from "./helpers/test-db";

test("cleanFeelingText keeps letters of every script, accents and emoji", () => {
  assert.equal(cleanFeelingText("思念"), "思念");
  assert.equal(cleanFeelingText("тоска"), "тоска");
  assert.equal(cleanFeelingText("hiraeth"), "hiraeth");
  assert.equal(cleanFeelingText("émerveillée, tender"), "émerveillée, tender");
  assert.equal(cleanFeelingText("🥺"), "🥺");
  assert.equal(cleanFeelingText("❤️"), "❤️", "a variation selector is a mark, and stays");
  assert.equal(cleanFeelingText("👩🏽‍💻"), "👩🏽‍💻", "skin tone and zero-width joiner stay");
  assert.equal(cleanFeelingText("सुकून"), "सुकून", "combining vowel signs stay");
});

test("cleanFeelingText composes (NFC) and still strips punctuation and symbols it never kept", () => {
  const decomposed = "café";
  assert.equal(cleanFeelingText(decomposed), "café");
  assert.equal(cleanFeelingText("  warm!? (mostly) "), "warm mostly");
  assert.equal(cleanFeelingText("quiet; tired"), "quiet tired");
  assert.equal(cleanFeelingText("half-lit, 2am."), "half-lit, 2am.");
  assert.equal(cleanFeelingText("!!!"), null);
  assert.equal(cleanFeelingText(""), null);
  assert.equal(cleanFeelingText(null), null);
});

test("ASCII emotion words come out exactly as before", () => {
  const old = (s: string) => s.normalize("NFKD").replace(/[^a-zA-Z0-9\s,.\-]/g, "").trim() || null;
  for (const s of ["tender, tired", "quiet pride", "  settled ", "a little lost - still", "grief. 3x", "can't"]) {
    assert.equal(cleanFeelingText(s), old(s), s);
  }
});

test("the shared lexicon reads an accented form of its words; ASCII lookups are unchanged", () => {
  assert.equal(foldAccents("émerveillé"), "emerveille");
  assert.deepEqual(lookup("ténder"), lookup("tender"));
  assert.deepEqual(lookup("Pridé"), lookup("pride"));
  assert.deepEqual(lookup("grïef stricken"), lookup("grief"), "the compound fallback runs on the folded form too");
  assert.ok(lookup("tender"));
  assert.equal(lookup("тоска"), null, "an unknown word does not vote, as before");
});

test("a mind's own accented word is found with or without its accents, and wins over folding", () => {
  const mind: Lexicon = Object.assign(Object.create(null), {
    [lexiconKey("Émerveillé")]: [0.8, 0.6] as [number, number],
    [lexiconKey("saudade")]: [-0.2, 0.3] as [number, number],
    [lexiconKey("тоска")]: [-0.6, 0.3] as [number, number],
  });
  assert.deepEqual(lookupWithSource("émerveillé", mind), { entry: [0.8, 0.6], own: true });
  assert.deepEqual(lookupWithSource("Émerveillé".normalize("NFC"), mind), { entry: [0.8, 0.6], own: true });
  assert.deepEqual(lookupWithSource("saudadé", mind), { entry: [-0.2, 0.3], own: true }, "folded to a word taught without accents");
  assert.deepEqual(lookupWithSource("Тоска", mind), { entry: [-0.6, 0.3], own: true });
  assert.equal(scoreWords("тоска, tender", mind)?.scoredBy, "mind_lexicon");
});

let t: TestDb;
let restoreEmbedder: () => void;

before(async () => {
  restoreEmbedder = setEmbedderForTests(async () => Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));
  t = await startTestDb();
});

after(async () => {
  restoreEmbedder();
  await t.stop();
});

test("mind_write keeps a feeling named in another script, and the stream carries its words", async () => {
  await handleMindWrite(t.env, { type: "observation", entity_name: "Tova", observations: ["far away tonight"], emotion: "思念, тоска" });
  const row = (await t.db.query<{ emotion: string; words: string }>(`
    SELECT o.emotion, a.words FROM observations o
    JOIN affect a ON a.legacy_table = 'observations' AND a.legacy_id = o.id
  `)).rows[0];
  assert.deepEqual(row, { emotion: "思念, тоска", words: "思念, тоска" });
});

test("the mood tally counts a stored word as it counted it before 12b: emoji and accents do not split its vote", async () => {
  // Review 2026-09-29 (behaviour lens): 'tender 🌙' and 'tender' used to be
  // stored alike and vote as one word; '🥹' was stored as nothing and cast
  // no vote. Only a word the old cleanFeelingText would have dropped whole
  // ('思念') is a new vote.
  assert.equal(tallyKey("tender 🌙"), "tender");
  assert.equal(tallyKey(" Café "), "cafe");
  assert.equal(tallyKey("🥹"), "");
  assert.equal(tallyKey("❤️‍🔥"), "");
  assert.equal(tallyKey("思念 🌙"), "思念");
  assert.equal(tallyKey("Тоска"), "тоска");

  const now = new Date();
  await t.db.exec(`TRUNCATE observations, affect, entities RESTART IDENTITY CASCADE`);
  const tova = (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Vote', 'person') RETURNING id`)).rows[0].id;
  const emotions = [
    ...Array.from({ length: 3 }, () => "tender 🌙"),
    ...Array.from({ length: 2 }, () => "tender"),
    ...Array.from({ length: 4 }, () => "wistful"),
    ...Array.from({ length: 6 }, () => "🥹"),
    "café",
    "cafe",
  ];
  for (const emotion of emotions) {
    await t.db.query(`INSERT INTO observations (entity_id, content, emotion) VALUES ($1, 'x', $2)`, [tova, emotion]);
  }
  const mood = await computeMoodFromAffect(t.env, new Date(now.getTime() - 48 * 3600e3).toISOString(), now);
  assert.equal(mood.dominantEmotion, "tender");
  assert.equal(mood.emotionCounts.tender, 10);
  assert.equal(mood.emotionCounts.cafe, 4);
  assert.equal(mood.emotionCounts["🥹"], undefined);
  assert.equal(mood.totalEmotionSignals, 22);
});
