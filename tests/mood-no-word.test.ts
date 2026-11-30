/**
 * Issue #16: under three feelings the daemon's reading names no mood. The snapshot holds none (never the words
 * "insufficient data"), and nothing shows it, or searches by it, as a mood: mind_health, the landing, mind_surface,
 * mind_patterns, the self-read and the dream. A snapshot written before the fix holds the words until the next tick,
 * and is read the same way. The landing still says the front and the days left out beside a reading that names none.
 */
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { processSubconscious } from "../src/daemon/index";
import { moodWord, tallyFeelings } from "../src/daemon/mood";
import { dreamMoodOf, dreamSeeds } from "../src/daemon/dream-processing";
import { handleMindHealth } from "../src/tools/mind/health";
import { handleMindOrient } from "../src/tools/ritual/orient";
import { handleMindSurface } from "../src/tools/dream/resonant";
import { handleMindPatterns } from "../src/tools/dream/patterns";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import { vectorUpsert } from "../src/vectors";
import { dbOf } from "../src/db";
import { HEALTH_MOOD_TOO_FEW } from "../src/voice/health";
import { ORIENT_FRONT_HEAVY, ORIENT_FRONT_LEFT_OUT, ORIENT_MOOD_LABEL, ORIENT_MOOD_TOO_FEW } from "../src/voice/orient";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
let restoreEmbedder: () => void;

before(async () => {
  restoreEmbedder = setEmbedderForTests(async () => Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));
  t = await startTestDb();
  // Meaning search on, so mind_surface would search by the mood if it took one (the embedder is a stand-in).
  await allowExternalFlowsForTests(t, "external_embedding");
});
after(async () => {
  restoreEmbedder();
  await t.stop();
});
beforeEach(async () => {
  await t.db.exec(`TRUNCATE night_log, subconscious, landings, self_reads, mood_log, relational_state, affect, embeddings, observations, entities RESTART IDENTITY CASCADE`);
});

/** One memory with a vector, so mind_surface has something to find by a mood, or to show from its queue. */
async function memory(content: string) {
  const entity = await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, 'concept') RETURNING id`, [content]);
  const obs = await t.db.query<{ id: number }>(`INSERT INTO observations (entity_id, content, weight) VALUES ($1, $2, 'light') RETURNING id`, [entity.rows[0].id, content]);
  await vectorUpsert(dbOf(t.env), [{ id: `obs-${entity.rows[0].id}-${obs.rows[0].id}`, values: Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)),
    model: WORKERS_EMBEDDING_MODEL, metadata: { source: "observation", content, entity: content } }]);
}

const snapshot = async () => JSON.parse((await t.db.query<{ data: string }>(`SELECT data FROM subconscious WHERE id = 1`)).rows[0].data);
const TOO_FEW_LINE = ORIENT_MOOD_TOO_FEW(ORIENT_MOOD_LABEL, "").trim();

test("the tally names no mood under three signals, and names one at three", () => {
  const rows = (n: number) => Array.from({ length: n }, () => ({ organ: "memory", words: "tender", at: "2026-11-30T10:00:00Z" }));
  const two = tallyFeelings(rows(2), null);
  assert.equal(two.dominantEmotion, null, "never the words \"insufficient data\"");
  assert.equal(two.confidence, "insufficient");
  assert.equal(two.totalEmotionSignals, 2, "how many it was read from is still kept");
  const three = tallyFeelings(rows(3), null);
  assert.equal(three.dominantEmotion, "tender");
  assert.equal(three.confidence, "low");
});

test("moodWord: the word a reading names, or none for no reading, too few feelings, or the words an older snapshot holds", () => {
  assert.equal(moodWord({ dominant: "tender", confidence: "low" }), "tender");
  assert.equal(moodWord({ dominant: null, confidence: "insufficient" }), null);
  assert.equal(moodWord({ dominant: "insufficient data", confidence: "insufficient" }), null);
  assert.equal(moodWord({ dominant: "insufficient data", confidence: "low" }), null);
  assert.equal(moodWord({ dominant: "", confidence: "high" }), null);
  assert.equal(moodWord(undefined), null);
  assert.equal(moodWord(null), null);
});

test("the dream's mood: none named seeds from the memories' own words, as the old words did; no snapshot mood is quiet", () => {
  assert.equal(dreamMoodOf(null), "quiet");
  assert.equal(dreamMoodOf({}), "quiet");
  assert.equal(dreamMoodOf({ mood_unavailable: true }), "");
  assert.equal(dreamMoodOf({ mood: { dominant: null, confidence: "insufficient" } }), "");
  assert.equal(dreamMoodOf({ mood: { dominant: "insufficient data", confidence: "insufficient" } }), "");
  assert.equal(dreamMoodOf({ mood: { dominant: "wistful", confidence: "high" } }), "wistful");
  const bare = { emotional: [{ content: "the rain", emotion: null }], unresolved: [], journal: "", residue: [] };
  assert.deepEqual(dreamSeeds({ ...bare, dominantMood: dreamMoodOf({ mood: { dominant: null, confidence: "insufficient" } }) }),
    { emotionSeed: "the rain", seeds: ["the rain"] });
  assert.deepEqual(dreamSeeds({ ...bare, dominantMood: dreamMoodOf({ mood: { dominant: "wistful", confidence: "high" } }) }),
    { emotionSeed: "wistful", seeds: ["wistful"] });
});

test("a tick on one feeling: the snapshot names no mood, and health, the landing, the surface and the patterns never call it one", async () => {
  // One feeling, felt now: it counts twice (the last 6 hours), so 2 signals, under the 3 a mood needs.
  await t.db.query(`INSERT INTO relational_state (person, feeling, intensity, timestamp) VALUES ('Tova', 'tender', 'strong', NOW())`);
  assert.deepEqual(await processSubconscious(t.env), { ran: true });

  const state = await snapshot();
  assert.equal(state.mood.dominant, null, "the snapshot holds no mood word");
  assert.equal(state.mood.confidence, "insufficient");
  assert.equal(state.mood_unavailable, undefined, "the mood was read: it named none, which is not a failed read");
  const logged = (await t.db.query<{ dominant: string | null; signals: number }>(`SELECT dominant, signals FROM mood_log`)).rows;
  assert.deepEqual(logged.map((r) => [r.dominant, Number(r.signals)]), [[null, 2]], "mood_log as phase 4 left it");

  const health = await handleMindHealth(t.env);
  assert.ok(health.includes(`Current Mood:   ${HEALTH_MOOD_TOO_FEW}\n`), health);
  assert.doesNotMatch(health, /insufficient/i);

  const orient = await handleMindOrient(t.env, { self_read: "I feel calm and warm" });
  assert.ok(orient.includes(TOO_FEW_LINE.replace(/:.*$/, "")), orient);
  assert.match(orient, /Mood, the daemon's reading \(as of [^)]*\): none named, too few feelings in the last two days to name one\n/);
  assert.doesNotMatch(orient, /insufficient data/i);
  const stored = (await t.db.query<{ snapshot_dominant: string | null }>(`SELECT snapshot_dominant FROM self_reads`)).rows;
  assert.deepEqual(stored.map((r) => r.snapshot_dominant), [null], "the self-read keeps no mood word beside it");

  await memory("the lamp by the stairs");
  const surface = await handleMindSurface(t.env, {});
  assert.doesNotMatch(surface, /insufficient data/i, "the surface does not search for the words as a mood");
  assert.doesNotMatch(surface, /\*Mood: /, "with no mood and no query it is the queue");
  assert.ok(surface.includes("the lamp by the stairs"), surface);

  const patterns = await handleMindPatterns(t.env, {});
  assert.doesNotMatch(patterns, /insufficient data/i);
  assert.doesNotMatch(patterns, /\nMOOD\n/);
});

test("a snapshot from before the fix still holding the words is read as none named, and the front and the left-out days still show", async () => {
  await t.db.query(`INSERT INTO subconscious (id, state_type, data, updated_at) VALUES (1, 'daemon', $1, NOW())`, [JSON.stringify({
    processed_at: new Date().toISOString(),
    as_of: new Date().toISOString(),
    mood: { dominant: "insufficient data", confidence: "insufficient", valence: null, arousal: null, texture: null, coverage: null },
    living_surface: {
      weather_front: { kind: "heavy", days: 3, avg_valence: -0.5 },
      weather_front_left_out: ["2026-11-28"],
    },
  })]);

  const health = await handleMindHealth(t.env);
  assert.ok(health.includes(`Current Mood:   ${HEALTH_MOOD_TOO_FEW}\n`), health);
  assert.doesNotMatch(health, /insufficient/i);

  const orient = await handleMindOrient(t.env);
  assert.match(orient, /Mood, the daemon's reading[^\n]*: none named, too few feelings in the last two days to name one\n/);
  assert.ok(orient.includes(ORIENT_FRONT_HEAVY(3, -0.5)), "the front is still said beside a reading that names no mood");
  assert.ok(orient.includes(ORIENT_FRONT_LEFT_OUT(1)), "and so are the days it left out");
  assert.doesNotMatch(orient, /insufficient data/i);

  await memory("the lamp by the stairs");
  const surface = await handleMindSurface(t.env, {});
  assert.doesNotMatch(surface, /insufficient data|\*Mood: /i, surface);
  assert.doesNotMatch(await handleMindPatterns(t.env, {}), /insufficient data/i);
});

test("a named mood is shown as before", async () => {
  await t.db.query(`INSERT INTO subconscious (id, state_type, data, updated_at) VALUES (1, 'daemon', $1, NOW())`, [JSON.stringify({
    processed_at: new Date().toISOString(),
    as_of: new Date().toISOString(),
    mood: { dominant: "tender", confidence: "medium", valence: 0.4, arousal: 0.3, texture: "calm-warm", coverage: 0.8 },
  })]);
  assert.ok((await handleMindHealth(t.env)).includes("Current Mood:   tender (medium)\n"));
  const orient = await handleMindOrient(t.env);
  assert.match(orient, /Mood, the daemon's reading[^\n]*: tender — calm-warm \(valence \+0\.4, arousal 0\.3\)\n/);
  assert.ok(!orient.includes(TOO_FEW_LINE.split(": ").at(-1)!));
  await memory("the lamp by the stairs");
  assert.match(await handleMindSurface(t.env, {}), /\*Mood: tender/, "a named mood still tints the surface");
});
