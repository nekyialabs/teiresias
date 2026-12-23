import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { loadMindLexicon } from "../src/daemon/affect";
import { computeMoodFromAffect } from "../src/daemon/mood";
import { computeSomaticMarkers, readSomaticMarkers } from "../src/daemon/somatic";
import { startTestDb, type TestDb } from "./helpers/test-db";

// Mood is read from the affect stream, on the time each feeling was recorded;
// the somatic markers of the entities are read from it too.

let t: TestDb;

before(async () => {
  t = await startTestDb();
});

after(async () => {
  await t.stop();
});

beforeEach(async () => {
  await t.db.exec(`
    DELETE FROM mood_log; DELETE FROM startles; DELETE FROM citations; DELETE FROM affect;
    DELETE FROM relational_state; DELETE FROM observations; DELETE FROM journals; DELETE FROM images;
    DELETE FROM inner_entries; DELETE FROM entities; DELETE FROM mind_lexicon;
  `);
});

const HOUR = 3600 * 1000;

async function one<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T> {
  return (await t.db.query<T>(sql, params)).rows[0];
}

/**
 * A mind with every kind of row mood reads, and some it does not: votes old
 * and new (the 6h double weight), outside the window, more than ten journals
 * (ten vote), a retracted feeling, a backdated observation, and organs that
 * never vote (image, joy, a feeling toward no one).
 */
async function seedMind(now: Date): Promise<void> {
  const ago = (h: number) => new Date(now.getTime() - h * HOUR).toISOString();
  const tova = (await one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person') RETURNING id`)).id;
  const rust = (await one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Rust', 'concept') RETURNING id`)).id;
  const obs = [
    [tova, "warm, tender", ago(1), null, "heavy"],
    [tova, "anxious", ago(10), null, "medium"],
    [rust, "frustrated, tired", ago(20), null, "light"],
    [rust, "frustrated", ago(30), null, "medium"],
    [tova, "calm", ago(60), null, "light"],
    // Told today about a day long ago: recorded now, felt then. Mood votes on when it was recorded.
    [tova, "joyful, joyful", ago(2), "2024-05-01", "medium"],
  ];
  for (const [entity, emotion, at, sourceDate, weight] of obs) {
    await t.db.query(
      `INSERT INTO observations (entity_id, content, emotion, added_at, source_date, weight) VALUES ($1, 'x', $2, $3, $4, $5)`,
      [entity, emotion, at, sourceDate, weight]);
  }
  for (let i = 0; i < 12; i++) {
    await t.db.query(`INSERT INTO journals (content, emotion, created_at) VALUES ('entry', $1, $2)`,
      [i % 3 ? "steady" : "grief", ago(1 + i * 3)]);
  }
  await t.db.query(`INSERT INTO relational_state (person, feeling, intensity, timestamp) VALUES ('Tova', 'fond', 'strong', $1)`, [ago(0.5)]);
  await t.db.query(`INSERT INTO relational_state (person, feeling, intensity, timestamp) VALUES ('Tova', 'grateful', 'present', $1)`, [ago(8)]);
  const brittle = await one<{ id: number }>(
    `INSERT INTO relational_state (person, feeling, intensity, timestamp) VALUES ('Tova', 'brittle', 'strong', $1) RETURNING id`, [ago(3)]);
  await t.db.query(`UPDATE relational_state SET retracted_at = NOW(), retraction_note = 'it passed' WHERE id = $1`, [brittle.id]);
  await t.db.query(`INSERT INTO images (path, description, emotion, created_at) VALUES ('a.jpg', 'stairs', 'awed', $1)`, [ago(1)]);
  await t.db.query(`INSERT INTO inner_entries (kind, body, known_as, written_by, created_at) VALUES ('small_joy', 'sun', 'lived', 'self', $1)`, [ago(1)]);
  await t.db.query(`INSERT INTO affect (words, organ, known_as, written_by, recorded_at) VALUES ('light', 'episode', 'lived', 'self', $1)`, [ago(1)]);
}

test("mood from the affect stream: the window, the ten journals, the retraction and the organs that never vote shape it", async () => {
  const now = new Date();
  await seedMind(now);
  const cutoffStr = new Date(now.getTime() - 48 * HOUR).toISOString();
  const mood = await computeMoodFromAffect(t.env, cutoffStr, now);

  assert.equal(mood.emotionCounts.calm, undefined, "outside the 48h window");
  assert.equal(mood.emotionCounts.brittle, undefined, "retracted");
  assert.equal(mood.emotionCounts.awed, undefined, "images do not vote");
  assert.equal(mood.emotionCounts.light, undefined, "a feeling toward no one does not vote");
  assert.equal(mood.emotionCounts.joyful, 4, "recorded two hours ago: two tokens, double weight, whatever day it was felt");
  assert.equal(mood.emotionCounts.warm, 2, "recorded an hour ago: double weight");
  assert.equal(mood.emotionCounts.anxious, 1, "ten hours ago: one vote");
  const journalVotes = (mood.emotionCounts.steady ?? 0) + (mood.emotionCounts.grief ?? 0);
  assert.ok(journalVotes < 12 * 2 && journalVotes >= 10, `ten journals vote, not twelve (${journalVotes})`);
  assert.equal(mood.confidence, "high");
});

test("somatic markers come from the affect stream, and an archived observation leaves its entity's marker", async () => {
  const now = new Date();
  await seedMind(now);
  const mind = await loadMindLexicon(t.env);
  const markers = await readSomaticMarkers(t.env, mind);
  assert.ok(markers && markers.size > 0, "the seed gives at least one marker");
  // computeSomaticMarkers writes the reading and counts it.
  assert.equal(await computeSomaticMarkers(t.env, mind), markers.size);
  const rust = await one<{ id: number }>(`SELECT id FROM entities WHERE name = 'Rust'`);
  assert.ok(markers.has(rust.id), "Rust carries frustration");
  await t.db.exec(`UPDATE observations SET archived_at = NOW() WHERE emotion LIKE 'frustrated%'`);
  const after = await readSomaticMarkers(t.env, mind);
  assert.ok(after && !after.has(rust.id), "the heavy era archived, the marker lightens with it");
});
