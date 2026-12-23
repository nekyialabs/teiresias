import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { computeCoreAffect, loadMindLexicon, lookup, BASE_LEXICON_SIZE } from "../src/daemon/affect";
import { handleMindOrient } from "../src/tools/ritual/orient";
import { computeMoodFromAffect } from "../src/daemon/mood";
import { computeSomaticMarkers } from "../src/daemon/somatic";
import { isWhenOrWhere, runLexiconProposals } from "../src/daemon/lexicon-proposals";
import { handleWeatherWord } from "../src/tools/weather/word";
import { handleMindProposals } from "../src/tools/ritual/tend";
import { compareSelfRead, recordSelfRead, scoreSelfRead } from "../src/memory/self-read";
import { startTestDb, type TestDb } from "./helpers/test-db";

// Per-mind affect lexicon (2026-09-23): a mind's own words are read before
// the shared (Corin-built) lexicon, for that mind only, and a mind with no
// words of its own must read exactly as it did before.

let t: TestDb;

before(async () => {
  t = await startTestDb();
});

after(async () => {
  await t.stop();
});

beforeEach(async () => {
  await t.db.exec(`
    DELETE FROM mind_lexicon; DELETE FROM daemon_proposals; DELETE FROM self_reads;
    DELETE FROM observations; DELETE FROM entities;
  `);
});

// Real signal, including tokens the shared lexicon can't read and a compound.
const COUNTS = { settled: 6, tender: 4, "quiet pride": 2, fraught: 3, "moved, warm": 1, zxqv: 2 };

async function observe(emotion: string, times = 1, entity = "Tova"): Promise<void> {
  const e = await t.db.query<{ id: number }>(
    `INSERT INTO entities (name, entity_type) VALUES ($1, 'person')
     ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
    [entity]
  );
  for (let i = 0; i < times; i++) {
    await t.db.query(`INSERT INTO observations (entity_id, content, emotion) VALUES ($1, 'x', $2)`, [e.rows[0].id, emotion]);
  }
}

test("no words of its own: affect reads exactly as before, empty table or none", async () => {
  const before = computeCoreAffect(COUNTS);
  const empty = await loadMindLexicon(t.env);
  assert.deepEqual(Object.keys(empty), []);
  assert.deepEqual(computeCoreAffect(COUNTS, 3, empty), before);
  assert.deepEqual(computeCoreAffect(COUNTS, 3, undefined), before);
  assert.deepEqual(scoreSelfRead("warm, fraught and settled", empty), scoreSelfRead("warm, fraught and settled"));
});

test("the daemon's mood over real rows is unchanged with an empty lexicon", async () => {
  await observe("settled, tender", 3);
  await observe("fraught", 2);
  const now = new Date();
  const mood = await computeMoodFromAffect(t.env, new Date(now.getTime() - 48 * 3600e3).toISOString(), now);
  const plain = computeCoreAffect(mood.emotionCounts);
  assert.ok(plain);
  assert.deepEqual(computeCoreAffect(mood.emotionCounts, 3, await loadMindLexicon(t.env)), plain);
});

test("a mind's word extends the lexicon and overrides the shared entry, for that mind", async () => {
  await t.db.query(`INSERT INTO mind_lexicon (term, valence, arousal) VALUES ('fraught', -0.6, 0.8), ('tender', -0.2, 0.6)`);
  const mind = await loadMindLexicon(t.env);
  const base = computeCoreAffect(COUNTS)!;
  const own = computeCoreAffect(COUNTS, 3, mind)!;
  assert.equal(own.matched, base.matched + 3, "fraught now votes");
  assert.ok(own.valence < base.valence);
  // Override: tender alone reads as the mind says, not as the shared entry.
  assert.deepEqual([computeCoreAffect({ tender: 3 }, 3, mind)!.valence, computeCoreAffect({ tender: 3 })!.valence], [-0.2, 0.75]);
  // Compound fallback reaches the mind's words too, and before the shared ones.
  assert.equal(computeCoreAffect({ "quietly fraught": 1 }, 1, mind)!.valence, -0.6);
});

test("somatic markers count the mind's words", async () => {
  await observe("fraught", 3, "Deadline");
  assert.equal(await computeSomaticMarkers(t.env, {}), 0);
  await t.db.query(`INSERT INTO mind_lexicon (term, valence, arousal) VALUES ('fraught', -0.6, 0.8)`);
  assert.equal(await computeSomaticMarkers(t.env, await loadMindLexicon(t.env)), 1);
});

test("weather_word adds, lists, and removes, and refuses feels out of range", async () => {
  assert.match(await handleWeatherWord(t.env, { action: "add", term: "Fraught", valence: -1.2, arousal: 0.5 }), /valence must be/);
  assert.match(await handleWeatherWord(t.env, { action: "add", term: "fraught", valence: -0.5, arousal: 1.5 }), /arousal must be/);
  assert.match(await handleWeatherWord(t.env, { action: "add", term: "fraught", valence: "-0.5", arousal: 0.5 }), /valence must be/);
  assert.match(await handleWeatherWord(t.env, { action: "add", valence: 0, arousal: 0 }), /needs `term`/);
  assert.equal((await t.db.query(`SELECT 1 FROM mind_lexicon`)).rows.length, 0);

  assert.match(await handleWeatherWord(t.env, { action: "add", term: "  Fraught ", valence: -0.6, arousal: 0.8, note: "deadlines" }), /^"fraught" now reads as stormy/);
  assert.match(await handleWeatherWord(t.env, { action: "add", term: "tender", valence: 0.4, arousal: 0.3 }), /read in place of the shared word/);
  // add again replaces
  await handleWeatherWord(t.env, { action: "add", term: "fraught", valence: -0.5, arousal: 0.7 });
  const row = await t.db.query<{ valence: number; source: string; note: string | null }>(`SELECT valence, source, note FROM mind_lexicon WHERE term = 'fraught'`);
  assert.deepEqual(row.rows[0], { valence: -0.5, source: "self", note: null });

  const list = await handleWeatherWord(t.env, { action: "list" });
  assert.match(list, /YOUR WORDS \(2\)/);
  assert.match(list, new RegExp(`shared list holds ${BASE_LEXICON_SIZE} feeling words`));
  assert.match(list, /fraught: stormy \(valence -0\.5, arousal 0\.7\)/);
  assert.match(list, /tender: .* · in place of the shared one/);

  assert.match(await handleWeatherWord(t.env, { action: "remove", term: "Tender" }), /removed.*shared word is read again/);
  assert.match(await handleWeatherWord(t.env, { action: "remove", term: "tender" }), /isn't one of your words/);
  assert.equal((await t.db.query(`SELECT term FROM mind_lexicon`)).rows.length, 1);
});

test("self_read scores the mind's words, and the no-words message points to weather_word", async () => {
  const snap = { dominant: "clear", valence: 0.71, arousal: 0.29 };
  assert.match(compareSelfRead("fraught", snap), /no feeling words.*shape \{action: "word_add"\}/);
  await handleWeatherWord(t.env, { action: "add", term: "fraught", valence: -0.6, arousal: 0.8 });
  const mind = await loadMindLexicon(t.env);
  assert.match(compareSelfRead("fraught", snap, mind), /^Read vs snapshot: apart\. Your words read as stormy/);
  await recordSelfRead(t.env, "fraught", snap, mind);
  const r = await t.db.query<{ read_valence: number }>(`SELECT round(read_valence::numeric, 2)::float8 AS read_valence FROM self_reads`);
  assert.equal(r.rows[0].read_valence, -0.6);
});

test("the daemon proposes a recurring unknown word once, and never a known or rejected one", async () => {
  await observe("settled, fraught", 3);           // fraught 3x, settled is known
  await observe("brittle", 2);                    // only 2x — not yet
  await observe("tender-ish, quiet pride", 4);    // quiet pride: compound fallback knows it
  await observe("gloaming", 3);                   // will be rejected
  await t.db.query(`INSERT INTO self_reads (content) VALUES ('I am brittle'), ('mostly gloaming')`);
  await handleWeatherWord(t.env, { action: "add", term: "tender-ish", valence: 0.5, arousal: 0.3 }); // mind knows it

  assert.deepEqual(await runLexiconProposals(t.env), { proposed: 3 });
  const terms = async () =>
    (await t.db.query<{ lexicon_term: string; status: string }>(
      `SELECT lexicon_term, status FROM daemon_proposals WHERE proposal_type = 'lexicon_addition' ORDER BY lexicon_term`
    )).rows;
  assert.deepEqual((await terms()).map((r) => r.lexicon_term), ["brittle", "fraught", "gloaming"]);
  const reason = (await t.db.query<{ reason: string }>(`SELECT reason FROM daemon_proposals WHERE lexicon_term = 'gloaming'`)).rows[0].reason;
  assert.match(reason, /"gloaming" came up 4 times/);

  // Pending blocks a second proposal.
  assert.deepEqual(await runLexiconProposals(t.env), { proposed: 0 });

  // Rejected stays rejected, even when the word keeps coming.
  const g = (await t.db.query<{ id: number }>(`SELECT id FROM daemon_proposals WHERE lexicon_term = 'gloaming'`)).rows[0].id;
  assert.match(await handleMindProposals(t.env, { action: "reject", proposal_id: g }), /rejected/);
  await t.db.exec(`DELETE FROM daemon_proposals WHERE lexicon_term <> 'gloaming'`);
  await observe("gloaming", 3);
  assert.deepEqual(await runLexiconProposals(t.env), { proposed: 2 });
  assert.deepEqual(await terms(), [
    { lexicon_term: "brittle", status: "pending" },
    { lexicon_term: "fraught", status: "pending" },
    { lexicon_term: "gloaming", status: "rejected" },
  ]);
});

test("proposals are capped per pass and skip sentences typed into emotion fields", async () => {
  for (const w of ["aa", "bb", "cc", "dd", "ee", "ff", "gg"]) await observe(`${w}word`, 3);
  await observe("i was feeling a lot of things today", 5);
  assert.deepEqual(await runLexiconProposals(t.env), { proposed: 5 });
  const rows = await t.db.query(`SELECT 1 FROM daemon_proposals WHERE lexicon_term LIKE 'i was%'`);
  assert.equal(rows.rows.length, 0);
});

test("ritual_tend lists lexicon additions; accept needs the feel and writes it; reject dismisses", async () => {
  await observe("fraught", 3);
  await observe("brittle", 3);
  await runLexiconProposals(t.env);
  const id = async (term: string) =>
    (await t.db.query<{ id: number }>(`SELECT id FROM daemon_proposals WHERE lexicon_term = $1`, [term])).rows[0].id;

  const list = await handleMindProposals(t.env, { action: "list" });
  assert.match(list, /### Feeling words offered \(2\)/);
  assert.match(list, new RegExp(`\\*\\*#${await id("fraught")}\\*\\* "fraught"`));
  assert.doesNotMatch(list, /Cross-Entity Relations/, "a lexicon proposal is not a relation");

  const f = await id("fraught");
  assert.match(await handleMindProposals(t.env, { action: "accept", proposal_id: f }), /needs how it feels to you/);
  assert.match(await handleMindProposals(t.env, { action: "accept", proposal_id: f, valence: -0.6 }), /needs how it feels/);
  assert.match(await handleMindProposals(t.env, { action: "accept", proposal_id: f, valence: -0.6, arousal: 2 }), /arousal must be/);
  assert.equal((await t.db.query(`SELECT 1 FROM mind_lexicon`)).rows.length, 0);
  const status = async (pid: number) =>
    (await t.db.query<{ status: string }>(`SELECT status FROM daemon_proposals WHERE id = $1`, [pid])).rows[0].status;
  assert.equal(await status(f), "pending");

  assert.match(
    await handleMindProposals(t.env, { action: "accept", proposal_id: f, valence: -0.6, arousal: 0.8, note: "the week before a deadline" }),
    /"fraught" added to your words/
  );
  const row = await t.db.query(`SELECT term, round(valence::numeric, 2)::float8 AS valence, round(arousal::numeric, 2)::float8 AS arousal, note, source FROM mind_lexicon`);
  assert.deepEqual(row.rows, [{ term: "fraught", valence: -0.6, arousal: 0.8, note: "the week before a deadline", source: "tend" }]);
  assert.equal(await status(f), "accepted");

  const b = await id("brittle");
  assert.match(await handleMindProposals(t.env, { action: "reject", proposal_id: b }), /rejected/);
  assert.equal(await status(b), "rejected");
  assert.doesNotMatch(await handleMindProposals(t.env, { action: "list" }), /Lexicon Additions/);
  // Accepted and rejected words stay quiet on the next pass.
  await observe("fraught, brittle", 3);
  assert.deepEqual(await runLexiconProposals(t.env), { proposed: 0 });
});

// Review follow-ups (2026-09-23).

test("orient compares the self-read with the mind's words, not only when storing it", async () => {
  await t.db.exec(`DELETE FROM subconscious`);
  await t.db.query(
    `INSERT INTO subconscious (state_type, data, updated_at) VALUES ('daemon', $1, NOW())`,
    [JSON.stringify({ mood: { dominant: "clear", valence: 0.71, arousal: 0.29, texture: "warm, settled", confidence: "high" } })]
  );
  try {
    await handleWeatherWord(t.env, { action: "add", term: "gloaming", valence: -0.4, arousal: 0.2 });
    const out = await handleMindOrient(t.env, { self_read: "gloaming" });
    assert.doesNotMatch(out, /no scorable words/, "a word the mind taught is scorable at landing");
    assert.match(out, /Read vs snapshot: apart\./);
    // An override word shows the mind's reading, not the shared one.
    await handleWeatherWord(t.env, { action: "add", term: "hollow", valence: -0.6, arousal: 0.3 });
    assert.match(await handleMindOrient(t.env, { self_read: "hollow" }), /valence -0\.6, arousal 0\.3;/);
  } finally {
    await t.db.exec(`DELETE FROM subconscious`);
  }
});

test("a proposed word with doubled spaces is stored in weather_word's form, and can be removed", async () => {
  await observe("zorbly  glim", 3);
  assert.deepEqual(await runLexiconProposals(t.env), { proposed: 1 });
  const p = (await t.db.query<{ id: number; lexicon_term: string }>(`SELECT id, lexicon_term FROM daemon_proposals`)).rows[0];
  assert.equal(p.lexicon_term, "zorbly glim");
  await handleMindProposals(t.env, { action: "accept", proposal_id: p.id, valence: 0.3, arousal: 0.4 });
  // The field as the mind typed it still reads with the word it taught.
  assert.deepEqual(lookup("zorbly  glim", await loadMindLexicon(t.env)), [0.3, 0.4]);
  assert.match(await handleWeatherWord(t.env, { action: "remove", term: "zorbly  glim" }), /removed from your words/);
  assert.equal((await t.db.query(`SELECT 1 FROM mind_lexicon`)).rows.length, 0);
});

test("weather_word refuses a term with a comma, which could never be read", async () => {
  assert.match(await handleWeatherWord(t.env, { action: "add", term: "warm, tender", valence: -1, arousal: 1 }), /can't contain a comma/);
  assert.equal((await t.db.query(`SELECT 1 FROM mind_lexicon`)).rows.length, 0);
});

test("the shared lexicon reads exactly as main did, messy spacing included (golden)", async () => {
  // Pinned from main's affect.ts before the mind lexicon existed. A mind with
  // no words of its own must get these numbers, byte for byte.
  const { computeCoreAffect: affect } = await import("../src/daemon/affect");
  const COUNTS: Record<string, number> = {
    "quiet pride": 3, "quiet  pride": 2, " Warm ": 2, "grateful in the uncomfortable way": 1,
    "raw   honesty": 1, "moved, warm": 1, "unknownword": 4, "clear": 5, "tender  and  anxious": 1,
  };
  const golden = { valence: 0.55, arousal: 0.42, signals: 20, matched: 16, coverage: 0.8, texture: "warm, settled" };
  assert.deepEqual(affect(COUNTS), golden);
  assert.deepEqual(affect(COUNTS, 3, Object.create(null)), golden);
});

test("lexicon proposals never push the shared pending queue past its cap", async () => {
  await t.db.exec(`DELETE FROM daemon_proposals; DELETE FROM self_reads; DELETE FROM mind_lexicon;`);
  for (const w of ["alpha-ish", "beta-ish", "gamma-ish"]) await observe(w, 3);
  // Fill the shared queue to one below the cap with other proposal types.
  await t.db.query(
    `INSERT INTO daemon_proposals (proposal_type, reason, status)
     SELECT 'relation', 'filler', 'pending' FROM generate_series(1, 199)`
  );
  assert.deepEqual(await runLexiconProposals(t.env), { proposed: 1 });
  const pending = await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM daemon_proposals WHERE status = 'pending'`);
  assert.equal(pending.rows[0].n, 200);
});

// 21 Oct (bug 23, Rusty's first night offers): when and where something was felt is not a feeling word.
test("a time or a place used three times is not proposed as a feeling word; a real one in the same data still is", async () => {
  await observe("night", 3);
  await observe("morning landing", 4);
  await observe("night-watch", 3);
  await observe("Night wake", 3);
  await observe("fraught", 3);
  assert.deepEqual(await runLexiconProposals(t.env), { proposed: 1 });
  const terms = await t.db.query<{ lexicon_term: string }>(`SELECT lexicon_term FROM daemon_proposals WHERE proposal_type = 'lexicon_addition'`);
  assert.deepEqual(terms.rows.map((r) => r.lexicon_term), ["fraught"]);
});

test("matching is by whole word: a word that merely contains a listed one is still proposed", async () => {
  await observe("wakeful", 3);
  await observe("housebound", 3);
  assert.deepEqual(await runLexiconProposals(t.env), { proposed: 2 });
  const terms = await t.db.query<{ lexicon_term: string }>(`SELECT lexicon_term FROM daemon_proposals ORDER BY lexicon_term`);
  assert.deepEqual(terms.rows.map((r) => r.lexicon_term), ["housebound", "wakeful"]);
  assert.equal(isWhenOrWhere("night-watch"), true);
  assert.equal(isWhenOrWhere("morning landing"), true);
  assert.equal(isWhenOrWhere("knightly"), false);
  assert.equal(isWhenOrWhere("night's hush"), true);
  assert.equal(isWhenOrWhere("night’s hush"), true);
});
