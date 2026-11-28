import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { computeMoodFromAffect } from "../src/daemon/mood";
import { handleMindOrient } from "../src/tools/ritual/orient";
import { handleWeatherLog } from "../src/tools/weather/log";
import { startTestDb, type TestDb } from "./helpers/test-db";

// Phase 3 step 7: the affect stream (0030). One projection trigger per
// origin table, each tested on insert, update and delete; the origin row is
// always kept; weather_log's retract keeps and marks, clear deletes.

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
    DELETE FROM observations; DELETE FROM journals; DELETE FROM images; DELETE FROM inner_entries;
    DELETE FROM self_reads; DELETE FROM drive_events; DELETE FROM events; DELETE FROM mind_lexicon;
    DELETE FROM entities; DELETE FROM subconscious;
  `);
});

async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await t.db.query<T>(sql, params)).rows;
}

async function one<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T> {
  return (await rows<T>(sql, params))[0];
}

async function entity(name: string, type = "person"): Promise<number> {
  return (await one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, $2) RETURNING id`, [name, type])).id;
}

/** The projection of one origin row, or undefined. */
async function projection(table: string, id: number): Promise<Record<string, unknown> | undefined> {
  return one(`SELECT * FROM affect WHERE legacy_table = $1 AND legacy_id = $2`, [table, id]);
}

test("observations: an emotion is projected verbatim, follows its edits, and goes with a delete", async () => {
  const maud = await entity("Maud");
  const [{ id: ev }] = await rows<{ id: number }>(`INSERT INTO events (title, known_as, written_by) VALUES ('tea', 'lived', 'self') RETURNING id`);
  const { id, added_at } = await one<{ id: number; added_at: Date }>(`
    INSERT INTO observations (entity_id, content, emotion, known_as, written_by, told_by_note, event_id, source_date)
    VALUES ($1, 'she laughed', ' warm,  tender ', 'told', 'http:dashboard', 'a letter', $2, '2025-11-14')
    RETURNING id, added_at`, [maud, ev]);

  const p = (await projection("observations", id))!;
  assert.deepEqual(
    { words: p.words, organ: p.organ, known_as: p.known_as, written_by: p.written_by, told_by_note: p.told_by_note,
      event_id: Number(p.event_id), target: p.target_entity_id, mood: p.counts_for_mood, scored_by: p.scored_by,
      felt_at: p.felt_at, felt_precision: p.felt_precision, recorded_at: p.recorded_at },
    { words: " warm,  tender ", organ: "memory", known_as: "told", written_by: "http:dashboard", told_by_note: "a letter",
      event_id: ev, target: null, mood: true, scored_by: "none",
      felt_at: new Date("2025-11-14T00:00:00Z"), felt_precision: "day", recorded_at: added_at });

  // An edit to the words follows, and a score for the old words goes.
  await t.db.query(`UPDATE affect SET valence = 0.7, arousal = 0.3, scored_by = 'shared_lexicon' WHERE id = $1`, [p.id]);
  await t.db.query(`UPDATE observations SET emotion = 'calm' WHERE id = $1`, [id]);
  const edited = (await projection("observations", id))!;
  assert.deepEqual([edited.id, edited.words, edited.valence, edited.scored_by], [p.id, "calm", null, "none"]);
  // Charge, novelty and the like move nothing here.
  await t.db.query(`UPDATE observations SET charge = 'active', novelty_score = 0.2 WHERE id = $1`, [id]);
  assert.equal((await projection("observations", id))!.words, "calm");

  // Surgical delete stays delete: the projection goes with its origin.
  await t.db.query(`DELETE FROM observations WHERE id = $1`, [id]);
  assert.equal(await projection("observations", id), undefined);
});

test("observations: derived and daemon rows never project, and keep their own row", async () => {
  const maud = await entity("Maud");
  const gist = await one<{ id: number }>(
    `INSERT INTO observations (entity_id, content, emotion, source) VALUES ($1, 'a gist', 'warm', 'consolidated') RETURNING id`, [maud]);
  const plain = await one<{ id: number }>(`INSERT INTO observations (entity_id, content) VALUES ($1, 'no feeling') RETURNING id`, [maud]);
  assert.equal(await projection("observations", gist.id), undefined);
  assert.equal(await projection("observations", plain.id), undefined);
  assert.equal((await rows(`SELECT id FROM observations`)).length, 2, "both origin rows kept");

  // A feeling added later is projected then; relabelled derived, it leaves.
  await t.db.query(`UPDATE observations SET emotion = 'fond' WHERE id = $1`, [plain.id]);
  assert.equal((await projection("observations", plain.id))!.words, "fond");
  await t.db.query(`UPDATE observations SET known_as = 'derived', written_by = 'daemon:consolidation' WHERE id = $1`, [plain.id]);
  assert.equal(await projection("observations", plain.id), undefined);
});

test("journals: an entry's emotion is projected; a daemon reflection is not", async () => {
  const entry = await one<{ id: number }>(`INSERT INTO journals (content, emotion, known_as, written_by) VALUES ('evening', 'settled', 'lived', 'self') RETURNING id`);
  const reflection = await one<{ id: number }>(
    `INSERT INTO journals (content, emotion, journal_type) VALUES ('a reading', 'steady', 'reflection') RETURNING id`);
  const p = (await projection("journals", entry.id))!;
  assert.deepEqual([p.words, p.organ, p.known_as, p.written_by], ["settled", "journal", "lived", "self"]);
  assert.equal(await projection("journals", reflection.id), undefined);

  await t.db.query(`UPDATE journals SET emotion = NULL WHERE id = $1`, [entry.id]);
  assert.equal(await projection("journals", entry.id), undefined, "no words, no feeling");
  await t.db.query(`UPDATE journals SET emotion = 'settled again' WHERE id = $1`, [entry.id]);
  assert.equal((await projection("journals", entry.id))!.words, "settled again");
  await t.db.query(`DELETE FROM journals WHERE id = $1`, [entry.id]);
  assert.equal(await projection("journals", entry.id), undefined);
});

test("images: an image's emotion is projected with its event, and goes with the image", async () => {
  const [{ id: ev }] = await rows<{ id: number }>(`INSERT INTO events (title, known_as, written_by) VALUES ('Millbrook', 'lived', 'self') RETURNING id`);
  const img = await one<{ id: number }>(`INSERT INTO images (path, description, emotion) VALUES ('a.jpg', 'stairs', 'awe') RETURNING id`);
  const p = (await projection("images", img.id))!;
  assert.deepEqual([p.words, p.organ, p.known_as, p.written_by, p.event_id], ["awe", "image", "unknown", "legacy", null]);
  await t.db.query(`UPDATE images SET event_id = $1 WHERE id = $2`, [ev, img.id]);
  assert.equal(Number((await projection("images", img.id))!.event_id), ev);
  await t.db.query(`DELETE FROM images WHERE id = $1`, [img.id]);
  assert.equal(await projection("images", img.id), undefined);
});

test("relational_state: toward its entity, unknown unless the layer logged it as lived; follows edits and deletes", async () => {
  const maud = await entity("Maud");
  const now = await one<{ id: number; timestamp: Date }>(
    `INSERT INTO relational_state (person, feeling, intensity) VALUES ('Maud', 'tender', 'strong') RETURNING id, timestamp`);
  const old = await one<{ id: number }>(
    `INSERT INTO relational_state (person, feeling, intensity, timestamp) VALUES ('Maud', 'wary', 'whisper', '2026-01-05T10:00:00Z') RETURNING id`);

  const p = (await projection("relational_state", now.id))!;
  assert.deepEqual(
    { words: p.words, intensity: p.intensity, target: p.target_entity_id, organ: p.organ, known_as: p.known_as,
      written_by: p.written_by, felt_at: p.felt_at, recorded_at: p.recorded_at, mood: p.counts_for_mood },
    { words: "tender", intensity: "strong", target: maud, organ: "weather", known_as: "unknown",
      written_by: "legacy", felt_at: null, recorded_at: now.timestamp, mood: true },
    "a row written past the layer has no writer on record, whatever its date");
  assert.equal(p.provenance_basis, null);
  const q = (await projection("relational_state", old.id))!;
  assert.deepEqual([q.known_as, q.written_by], ["unknown", "legacy"]);

  // What the write layer added is kept when the origin changes.
  await t.db.query(`UPDATE affect SET felt_at = NOW(), written_by = 'self' WHERE id = $1`, [p.id]);
  await t.db.query(`UPDATE relational_state SET intensity = 'present' WHERE id = $1`, [now.id]);
  const edited = (await projection("relational_state", now.id))!;
  assert.equal(edited.intensity, "present");
  assert.ok(edited.felt_at, "felt_at survives an edit to the origin");

  // The entity goes: the feeling stays, toward no entity now.
  await t.db.query(`DELETE FROM entities WHERE id = $1`, [maud]);
  assert.equal((await projection("relational_state", now.id))!.target_entity_id, null);

  await t.db.query(`DELETE FROM relational_state WHERE id = $1`, [now.id]);
  assert.equal(await projection("relational_state", now.id), undefined);
});

test("inner_entries: a small joy and a quiet want, each by its own door", async () => {
  const joy = await one<{ id: number }>(
    `INSERT INTO inner_entries (kind, body, known_as, written_by) VALUES ('small_joy', 'the sun on the stairs', 'lived', 'self') RETURNING id`);
  const want = await one<{ id: number }>(`INSERT INTO inner_entries (kind, body) VALUES ('quiet_want', 'to see the sea') RETURNING id`);
  assert.deepEqual([(await projection("inner_entries", joy.id))!.organ, (await projection("inner_entries", joy.id))!.known_as], ["joy", "lived"]);
  assert.deepEqual([(await projection("inner_entries", want.id))!.organ, (await projection("inner_entries", want.id))!.known_as], ["want", "unknown"]);
  // want_met and the retention archive touch neither the words nor the door.
  await t.db.query(`UPDATE inner_entries SET satisfied_at = NOW(), archived_at = NOW() WHERE id = $1`, [want.id]);
  assert.equal((await projection("inner_entries", want.id))!.words, "to see the sea");
  await t.db.query(`UPDATE inner_entries SET body = 'to see the sea at night' WHERE id = $1`, [want.id]);
  assert.equal((await projection("inner_entries", want.id))!.words, "to see the sea at night");
  await t.db.query(`DELETE FROM inner_entries WHERE id = $1`, [joy.id]);
  assert.equal(await projection("inner_entries", joy.id), undefined);
});

test("self_reads: a witness, lived, never a mood vote; the lexicon's reading of it is not copied as the mind's", async () => {
  const read = await one<{ id: number }>(
    `INSERT INTO self_reads (content, read_valence, read_arousal) VALUES ('tired, a bit raw', -0.3, 0.4) RETURNING id`);
  const p = (await projection("self_reads", read.id))!;
  assert.deepEqual([p.words, p.organ, p.known_as, p.written_by, p.counts_for_mood, p.scored_by, p.valence],
    ["tired, a bit raw", "self_read", "lived", "self", false, "none", null]);
  await t.db.query(`UPDATE self_reads SET content = 'tired' WHERE id = $1`, [read.id]);
  assert.equal((await projection("self_reads", read.id))!.words, "tired");
  await t.db.query(`DELETE FROM self_reads WHERE id = $1`, [read.id]);
  assert.equal(await projection("self_reads", read.id), undefined);
});

test("drive_events: an appraisal is projected as a cited row kept out of mood; drive_states untouched", async () => {
  const states = async () => (await rows(`SELECT count(*)::int AS n FROM drive_states`))[0].n;
  const before = await states();
  const ev = await one<{ id: number }>(`INSERT INTO drive_events (perception, drive_deltas) VALUES ('touch: hug', '{"care": 0.2}') RETURNING id`);
  const p = (await projection("drive_events", ev.id))!;
  assert.deepEqual([p.words, p.organ, p.known_as, p.written_by, p.counts_for_mood], ["touch: hug", "drives", "inferred", "self", false]);
  assert.deepEqual(await rows(`SELECT derived_table, derived_id, source_table, source_id, role FROM citations`), [
    { derived_table: "affect", derived_id: p.id, source_table: "drive_events", source_id: String(ev.id), role: "inferred_from" },
  ]);
  assert.equal(await states(), before);

  await t.db.query(`UPDATE drive_events SET perception = 'touch: long hug' WHERE id = $1`, [ev.id]);
  assert.equal((await projection("drive_events", ev.id))!.words, "touch: long hug");
  // The retention pass prunes drive_events at 90 days; the projection and its citation go too.
  await t.db.query(`DELETE FROM drive_events WHERE id = $1`, [ev.id]);
  assert.equal(await projection("drive_events", ev.id), undefined);
  assert.equal((await rows(`SELECT 1 FROM citations`)).length, 0);
});

test("startles point at the feeling that startled", async () => {
  const maud = await entity("Maud");
  const obs = await one<{ id: number }>(`INSERT INTO observations (entity_id, content, emotion) VALUES ($1, 'a crash', 'panic') RETURNING id`, [maud]);
  await t.db.query(`INSERT INTO startles (observation_id, content, valence, arousal) VALUES ($1, 'a crash', -0.75, 0.9)`, [obs.id]);
  const [s] = await rows(`SELECT affect_id FROM startles`);
  assert.equal(s.affect_id, (await projection("observations", obs.id))!.id);
});

test("weather_log: the layer enriches the projection in the same transaction, scored by the mind's own words", async () => {
  await entity("Maud");
  await t.db.query(`INSERT INTO mind_lexicon (term, valence, arousal) VALUES ('gloaming', 0.2, 0.2)`);
  assert.equal(await handleWeatherLog(t.env, { person: "Maud", feeling: "gloaming, tender", intensity: "strong" }),
    "Relational state recorded: feeling gloaming, tender (strong) toward Maud");
  const [r] = await rows<{ id: number; timestamp: Date }>(`SELECT id, timestamp FROM relational_state`);
  const p = (await projection("relational_state", r.id))!;
  assert.deepEqual(
    { written_by: p.written_by, known_as: p.known_as, felt_at: p.felt_at, felt_precision: p.felt_precision,
      scored_by: p.scored_by, valence: Math.round(Number(p.valence) * 100) / 100, arousal: Math.round(Number(p.arousal) * 100) / 100 },
    { written_by: "self", known_as: "lived", felt_at: r.timestamp, felt_precision: "minute",
      scored_by: "mind_lexicon", valence: 0.48, arousal: 0.28 });
});

test("retract keeps the feeling and marks it; readers stop counting it as current; clear still deletes", async () => {
  const maud = await entity("Maud");
  await t.db.query(`INSERT INTO relational_state (person, feeling, intensity, timestamp) VALUES ('Maud', 'wary', 'present', NOW() - interval '3 hours')`);
  await handleWeatherLog(t.env, { person: "Maud", feeling: "brittle", intensity: "strong" });
  const [older, latest] = await rows<{ id: number }>(`SELECT id FROM relational_state ORDER BY timestamp`);

  const reply = await handleWeatherLog(t.env, { person: "Maud", retract_id: latest.id, note: "it passed" });
  assert.equal(reply, `Retracted 1 feeling toward Maud (#${latest.id}): it passed. Kept in the history, marked retracted, no longer read as current.`);
  const [row] = await rows(`SELECT feeling, retracted_at IS NOT NULL AS retracted, retraction_note FROM relational_state WHERE id = $1`, [latest.id]);
  assert.deepEqual(row, { feeling: "brittle", retracted: true, retraction_note: "it passed" });
  const p = (await projection("relational_state", latest.id))!;
  assert.ok(p.retracted_at);
  assert.equal(p.retraction_note, "it passed");
  assert.equal(p.written_by, "self", "the layer's enrichment is kept through the retraction");

  // Current means not retracted: the view, orient and mood.
  const [toward] = await rows(`SELECT target_entity_id, words FROM feeling_toward`);
  assert.deepEqual(toward, { target_entity_id: maud, words: "wary" });
  const orient = await handleMindOrient(t.env);
  assert.match(orient, /Toward Maud: wary \(present\)/);
  assert.doesNotMatch(orient, /brittle/);
  const now = new Date();
  const mood = await computeMoodFromAffect(t.env, new Date(now.getTime() - 48 * 3600 * 1000).toISOString(), now);
  assert.deepEqual(mood.emotionCounts, { wary: 2 }, "only wary votes (twice: it is under six hours old)");
  // The history still has it, marked.
  assert.match(await handleWeatherLog(t.env, { person: "Maud" }), new RegExp(`#${latest.id} \\*\\*brittle\\*\\* \\(strong\\) — .* · retracted .*: it passed`));

  // Retracting again changes nothing; retract with no id takes what is still current.
  assert.equal(await handleWeatherLog(t.env, { person: "Maud", retract_id: latest.id }),
    `No current feeling #${latest.id} toward Maud to retract (already retracted, cleared, or not theirs). Nothing changed.`);
  assert.match(await handleWeatherLog(t.env, { person: "Maud", retract: true }), new RegExp(`^Retracted 1 feeling toward Maud \\(#${older.id}\\)\\.`));
  assert.equal(await handleWeatherLog(t.env, { person: "Maud", retract: true }), "No current feeling toward Maud to retract. Nothing changed.");
  assert.equal((await rows(`SELECT 1 FROM relational_state`)).length, 2, "retract never deletes");
  assert.equal((await rows(`SELECT 1 FROM affect WHERE retracted_at IS NOT NULL`)).length, 2);
  assert.equal((await rows(`SELECT 1 FROM feeling_toward`)).length, 0);

  // retract_id as a string is the same id; one that is no id is refused, not ignored.
  await handleWeatherLog(t.env, { person: "Maud", feeling: "uneasy", intensity: "present" });
  const [{ id: uneasy }] = await rows<{ id: number }>(`SELECT id FROM relational_state WHERE feeling = 'uneasy'`);
  assert.match(await handleWeatherLog(t.env, { person: "Maud", retract_id: String(uneasy) }), new RegExp(`^Retracted 1 feeling toward Maud \\(#${uneasy}\\)`));
  assert.equal(await handleWeatherLog(t.env, { person: "Maud", retract_id: "twelve", feeling: "x" }),
    `weather_log: retract_id must be an entry id, not "twelve". Nothing changed.`);

  // retract with a feeling: the old ones change into the new one, and both are said.
  await handleWeatherLog(t.env, { person: "Maud", feeling: "tense", intensity: "strong" });
  const changed = await handleWeatherLog(t.env, { person: "Maud", feeling: "settled", retract: true, note: "it changed" });
  assert.match(changed, /^Retracted 1 feeling toward Maud \(#\d+\): it changed\. .*\nRelational state recorded: feeling settled \(present\) toward Maud$/);
  assert.deepEqual(await rows(`SELECT feeling, retracted_at IS NULL AS current FROM relational_state WHERE feeling IN ('tense', 'settled') ORDER BY id`),
    [{ feeling: "tense", current: false }, { feeling: "settled", current: true }]);
  await t.db.query(`DELETE FROM relational_state WHERE feeling IN ('uneasy', 'tense', 'settled')`);

  // clear: the feeling was wrong. Deleted, and its projection with it.
  await handleWeatherLog(t.env, { person: "Maud", feeling: "sure", intensity: "present" });
  const [{ id: sure }] = await rows<{ id: number }>(`SELECT id FROM relational_state WHERE feeling = 'sure'`);
  assert.equal(await handleWeatherLog(t.env, { person: "Maud", clear_id: sure }), `Deleted relational state entry #${sure} for Maud`);
  assert.equal(await projection("relational_state", sure), undefined);
  assert.equal(await handleWeatherLog(t.env, { person: "Maud", clear: true }), "Cleared 2 relational state entries for Maud");
  assert.equal((await rows(`SELECT 1 FROM relational_state`)).length, 0);
  assert.equal((await rows(`SELECT 1 FROM affect`)).length, 0);
});
