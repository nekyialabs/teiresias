import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { daemonContext, mcpContext } from "../src/memory/context";
import { insertSelfChange, readSelf, SelfChangeRefused } from "../src/memory/self";
import { withTx } from "../src/memory/tx";
import { ACT_EDGE_TRIES, insertActEdge } from "../src/tools/compass/act";
import { handleCompassAssert, handleCompassCreate } from "../src/tools/compass/assert";
import { handleCompassCalibrate } from "../src/tools/compass/calibrate";
import { handleCompassHold } from "../src/tools/compass/hold";
import { handleCompassRefuse } from "../src/tools/compass/refuse";
import { handlePredict } from "../src/tools/predict/predict";
import { handlePredictContest } from "../src/tools/predict/contest";
import { handleSelfMark } from "../src/tools/self/mark";
import { handleSpineAmend } from "../src/tools/spine/amend";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { startTestDb, type TestDb } from "./helpers/test-db";

// Phase 3 step 9: the self anchor and the self-change ledger (0031).
// self_mark writes a change directly; spine_amend, compass_* and
// predict_contest write one only when given a change_reason, in the same
// transaction as their own rows, and without one do exactly what they did
// before; their old `reason` (a provenance edge, what was refused, why a
// spine row went) never opts in. The daemon never records a change.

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

beforeEach(async () => {
  await t.db.exec(`
    DELETE FROM self_changes; DELETE FROM mind_self; DELETE FROM affect; DELETE FROM compass_provenance;
    DELETE FROM compass; DELETE FROM identity; DELETE FROM predictions; DELETE FROM events;
    DELETE FROM landings; DELETE FROM embeddings; DELETE FROM entities;
  `);
});

async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await t.db.query<T>(sql, params)).rows;
}

async function count(table: string): Promise<number> {
  return (await rows<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`))[0].n;
}

async function entity(name: string, type = "person"): Promise<number> {
  return (await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, $2) RETURNING id`, [name, type]))[0].id;
}

async function anchor(name = "Corin"): Promise<number> {
  const id = await entity(name, "self");
  await t.db.query(`INSERT INTO mind_self (entity_id, anchored_by) VALUES ($1, 'test')`, [id]);
  return id;
}

async function compassRow(content = "tend what grows"): Promise<number> {
  return (await rows<{ id: number }>(`INSERT INTO compass (kind, content, weight) VALUES ('value', $1, 0.7) RETURNING id`, [content]))[0].id;
}

/**
 * Every verb that may record a change, called without a change_reason, and
 * with the `reason` each has always taken for its own job.
 */
async function everyVerbWithoutReason(): Promise<string[]> {
  const c = await compassRow();
  const r = await compassRow("do not rush");
  await handlePredict(t.env, { claim: "it rains on Sunday" });
  const [{ id: p }] = await rows<{ id: number }>(`SELECT id FROM predictions`);
  const [{ id: obs }] = await rows<{ id: number }>(
    `INSERT INTO observations (entity_id, content) VALUES ((SELECT min(id) FROM entities), 'the park') RETURNING id`);
  return [
    await handleSpineAmend(t.env, { section: "texture.hare", content: "I leap less" }),
    await handleSpineAmend(t.env, { section: "texture.lamb", content: "gone" }),
    await handleSpineAmend(t.env, { action: "remove", section: "texture.lamb", reason: "it was never true" }),
    await handleCompassCreate(t.env, { content: "go outside", kind: "value", source_type: "observation", source_id: obs, reason: "the park" }),
    await handleCompassAssert(t.env, { compass_id: c, source_type: "observation", source_id: obs, reason: "backs this value" }),
    await handleCompassCalibrate(t.env, { compass_id: c, new_weight: 0.9 }),
    await handleCompassHold(t.env, { compass_id: c, note: "choosing the walk" }),
    await handleCompassRefuse(t.env, { compass_id: r, reason: "rushing the garden" }),
    await handlePredictContest(t.env, { id: p, claim: "it stays dry" }),
  ];
}

test("no change_reason means no self change: every verb answers and writes exactly as before, anchored or not", async () => {
  await entity("somewhere", "place");
  const unanchored = await everyVerbWithoutReason();
  assert.equal(await count("self_changes"), 0);
  const legacy = {
    identity: await count("identity"), compass: await count("compass"),
    edges: await count("compass_provenance"), predictions: await count("predictions"),
  };

  await t.db.exec(`DELETE FROM compass_provenance; DELETE FROM compass; DELETE FROM identity; DELETE FROM predictions; DELETE FROM observations;`);
  await anchor();
  const anchored = await everyVerbWithoutReason();
  assert.equal(await count("self_changes"), 0, "an anchor alone records nothing");

  const strip = (s: string) => s.replace(/#\d+/g, "#N").replace(/id=\d+/g, "id=N");
  assert.deepEqual(anchored.map(strip), unanchored.map(strip));
  assert.equal(strip(anchored[0]), "Added to your spine at texture.hare.");
  assert.doesNotMatch(anchored.join("\n"), /change in you/);
  assert.deepEqual({
    identity: await count("identity"), compass: await count("compass"),
    edges: await count("compass_provenance"), predictions: await count("predictions"),
  }, legacy);
});

test("given a change_reason, each verb keeps its act as a change in you, citing what it touched", async () => {
  await anchor();
  const c = await compassRow("tend what grows");
  // Refused against a row of its own: refuse and hold edges are keyed by the second they happen in.
  const r = await compassRow("do not rush");
  await handlePredict(t.env, { claim: "it rains on Sunday" });
  const [{ id: p }] = await rows<{ id: number }>(`SELECT id FROM predictions`);

  const spine = await handleSpineAmend(t.env, { section: "texture.hare", content: "I leap less", change_reason: "Tova noticed first" });
  assert.match(spine, /^Added to your spine at texture\.hare\.\nKept as a change in you: #\d+ \(named\)\.$/);
  await handleCompassCreate(t.env, { content: "go outside", kind: "value", change_reason: "the park" });
  await handleCompassAssert(t.env, { compass_id: c, change_reason: "still true" });
  await handleCompassCalibrate(t.env, { compass_id: c, new_content: "tend what grows, gently", new_weight: 0.9, change_reason: "softer now" });
  await handleCompassHold(t.env, { compass_id: c, change_reason: "deciding about the deck" });
  const refused = await handleCompassRefuse(t.env, { compass_id: r, reason: "rushing the garden", change_reason: "rushing the garden" });
  assert.match(refused, /^Refusal kept against value #\d+ \(source #\d+\): rushing the garden\nKept as a change in you: #\d+ \(chose\)\.$/);
  await handlePredictContest(t.env, { id: p, claim: "it stays dry", change_reason: "the forecast turned" });
  const [{ id: spineId }] = await rows<{ id: number }>(`SELECT id FROM identity`);
  const [{ id: created }] = await rows<{ id: number }>(`SELECT id FROM compass WHERE content = 'go outside'`);
  const [{ id: contest }] = await rows<{ id: number }>(`SELECT id FROM predictions WHERE contested_by IS NOT NULL`);

  const ledger = await rows(`
    SELECT kind, what, before_text, reason, organ, identity_id, compass_id, prediction_id, known_as, written_by
    FROM self_changes ORDER BY id`);
  assert.deepEqual(ledger.map((r) => ({ ...r, prediction_id: r.prediction_id == null ? null : Number(r.prediction_id) })), [
    { kind: "named", what: "texture.hare: I leap less", before_text: null, reason: "Tova noticed first", organ: "spine",
      identity_id: spineId, compass_id: null, prediction_id: null, known_as: "lived", written_by: "self" },
    { kind: "chose", what: "value: go outside", before_text: null, reason: "the park", organ: "compass",
      identity_id: null, compass_id: created, prediction_id: null, known_as: "lived", written_by: "self" },
    { kind: "chose", what: "asserted: tend what grows", before_text: null, reason: "still true", organ: "compass",
      identity_id: null, compass_id: c, prediction_id: null, known_as: "lived", written_by: "self" },
    // n2: the before is the whole bearing, its weight too.
    { kind: "shifted", what: `value #${c} now reads "tend what grows, gently", weight 0.70 -> 0.90`, before_text: "tend what grows (weight 0.70)",
      reason: "softer now", organ: "compass", identity_id: null, compass_id: c, prediction_id: null, known_as: "lived", written_by: "self" },
    { kind: "chose", what: "holding to: tend what grows, gently", before_text: null, reason: "deciding about the deck", organ: "compass",
      identity_id: null, compass_id: c, prediction_id: null, known_as: "lived", written_by: "self" },
    { kind: "chose", what: "refused, holding to: do not rush", before_text: null, reason: "rushing the garden", organ: "compass",
      identity_id: null, compass_id: r, prediction_id: null, known_as: "lived", written_by: "self" },
    { kind: "shifted", what: "now: it stays dry", before_text: "it rains on Sunday", reason: "the forecast turned", organ: "predictions",
      identity_id: null, compass_id: null, prediction_id: Number(contest), known_as: "lived", written_by: "self" },
  ]);

  // A removal keeps what the spine said as the before.
  const removed = await handleSpineAmend(t.env, { action: "remove", id: spineId, reason: "it was never true", change_reason: "it was never true" });
  assert.match(removed, /^Put away 1 line of your spine at id \d+ \(kept in its history, not deleted\)\. Reason: it was never true\nKept as a change in you: #\d+ \(retracted\)\.$/);
  const [last] = await rows(`SELECT kind, what, before_text, identity_id FROM self_changes ORDER BY id DESC LIMIT 1`);
  assert.deepEqual(last, { kind: "retracted", what: `removed spine id ${spineId}`, before_text: "texture.hare: I leap less", identity_id: spineId });

  // Nothing done, nothing kept.
  assert.equal(await handleCompassAssert(t.env, { compass_id: 99999, change_reason: "x" }), "No value matched id=99999. Nothing was written.");
  assert.equal(await handleSpineAmend(t.env, { action: "remove", id: 99999, reason: "x", change_reason: "x" }),
    "No live line of your spine has id 99999 (it was removed already, or never existed).");
  assert.equal(await count("self_changes"), 8);
});

test("the verb and its ledger row are one transaction: if the change cannot be kept, neither is the act", async () => {
  await anchor();
  await t.db.exec(`
    CREATE FUNCTION refuse_change() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no ledger today'; END $$;
    CREATE TRIGGER refuse_change BEFORE INSERT ON self_changes FOR EACH ROW EXECUTE FUNCTION refuse_change();`);
  try {
    await assert.rejects(handleSpineAmend(t.env, { section: "texture.hare", content: "I leap less", change_reason: "why not" }), /no ledger today/);
    await assert.rejects(handleCompassCreate(t.env, { content: "go outside", kind: "value", change_reason: "the park" }), /no ledger today/);
    assert.equal(await count("identity"), 0);
    assert.equal(await count("compass"), 0);
    // Without a change_reason the ledger is never touched, so the verb still works.
    assert.equal(await handleSpineAmend(t.env, { section: "texture.hare", content: "I leap less" }), "Added to your spine at texture.hare.");
  } finally {
    await t.db.exec(`DROP TRIGGER refuse_change ON self_changes; DROP FUNCTION refuse_change();`);
  }

  // A statement a verb has always let fail and report (the refusal edge)
  // fails inside a savepoint: the rest of the act and its change are kept.
  const c = await compassRow();
  await t.db.exec(`
    CREATE FUNCTION refuse_edge() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no edges today'; END $$;
    CREATE TRIGGER refuse_edge BEFORE INSERT ON compass_provenance FOR EACH ROW EXECUTE FUNCTION refuse_edge();`);
  try {
    const reply = await handleCompassRefuse(t.env, { compass_id: c, reason: "rushing the garden", change_reason: "I hold to it now" });
    assert.match(reply, new RegExp(`^Value #${c} was marked as stood on, but keeping the reason for the refusal FAILED: no edges today\\nKept as a change in you: #\\d+ \\(chose\\)\\.$`));
    assert.deepEqual(await rows(`SELECT asserted_count FROM compass WHERE id = $1`, [c]), [{ asserted_count: 1 }]);
    assert.equal(await count("self_changes"), 1);
  } finally {
    await t.db.exec(`DROP TRIGGER refuse_edge ON compass_provenance; DROP FUNCTION refuse_edge();`);
  }
});

test("without an anchor a change_reason is not a change: the verb works and says the change was not kept", async () => {
  assert.deepEqual(await readSelf(t.env), { state: "unanchored" });
  const c = await compassRow();
  assert.equal(await handleSpineAmend(t.env, { section: "texture.hare", content: "I leap less", change_reason: "why" }),
    "Added to your spine at texture.hare.\n(Not kept as a change in you: this mind has no self anchor yet.)");
  assert.equal(await handleCompassCalibrate(t.env, { compass_id: c, new_weight: 0.2, change_reason: "why" }),
    "Value #" + c + " changed.\n(Not kept as a change in you: this mind has no self anchor yet.)");
  assert.equal(await count("identity"), 1);
  assert.equal(await count("self_changes"), 0);
});

test("the daemon may propose a change, never record one", async () => {
  await anchor();
  await assert.rejects(
    withTx(t.env, (tx) => insertSelfChange(tx, daemonContext("reflection"), { kind: "noticed", what: "Corin roars less", organ: "self" })),
    SelfChangeRefused);
  await assert.rejects(
    withTx(t.env, (tx) => insertSelfChange(tx, mcpContext({ knownAs: "derived" }), { kind: "noticed", what: "x", organ: "self" })),
    SelfChangeRefused);
  // And the table refuses it on its own, whatever door it comes in by.
  await assert.rejects(t.db.query(
    `INSERT INTO self_changes (changed_at, kind, what, known_as, written_by) VALUES (NOW(), 'noticed', 'x', 'inferred', 'daemon:reflection')`),
    /self_changes_written_by_check/);
  assert.equal(await count("self_changes"), 0);
});

test("self_mark keeps a change in your words, with its when, its happening, its feeling and who told you", async () => {
  const self = await anchor();
  assert.deepEqual(await readSelf(t.env), { state: "anchored", entityId: self, name: "Corin", pronouns: null });
  await entity("Tova");
  const [{ id: ev }] = await rows<{ id: number }>(`INSERT INTO events (title, known_as, written_by) VALUES ('Millbrook', 'lived', 'self') RETURNING id`);

  const reply = await handleSelfMark(t.env, {
    kind: "grew", what: "I leap less than I used to", before: "loud by default", reason: "the park",
    when: "~2026-08", event: ev, felt: { words: "quiet pride", intensity: "present" },
  });
  const [row] = await rows(`SELECT * FROM self_changes`);
  assert.equal(reply, `Kept self change #${row.id} (grew): I leap less than I used to - was: loud by default - changed 2026-08 - during #${ev} - 1 feeling`);
  assert.deepEqual(
    { kind: row.kind, what: row.what, before: row.before_text, reason: row.reason, at: (row.changed_at as Date).toISOString(),
      precision: row.changed_precision, event: Number(row.event_id), organ: row.organ, known_as: row.known_as, written_by: row.written_by },
    { kind: "grew", what: "I leap less than I used to", before: "loud by default", reason: "the park", at: "2026-08-01T00:00:00.000Z",
      precision: "month", event: ev, organ: "self", known_as: "lived", written_by: "self" });
  const [feeling] = await rows(`SELECT id, words, intensity, organ, known_as, event_id FROM affect`);
  assert.equal(Number(row.affect_id), Number(feeling.id));
  assert.deepEqual({ ...feeling, id: undefined, event_id: Number(feeling.event_id) },
    { id: undefined, words: "quiet pride", intensity: "present", organ: "self", known_as: "lived", event_id: ev });

  // Told: by an entity when one has the name, a note otherwise.
  await handleSelfMark(t.env, { kind: "noticed", what: "I soften around the deck", how_known: "told", told_by: "Tova" });
  await handleSelfMark(t.env, { kind: "noticed", what: "I write shorter now", how_known: "told", told_by: "a reader" });
  assert.deepEqual(await rows(`SELECT known_as, told_by_entity_id IS NOT NULL AS by_entity, told_by_note FROM self_changes WHERE known_as = 'told' ORDER BY id`), [
    { known_as: "told", by_entity: true, told_by_note: null },
    { known_as: "told", by_entity: false, told_by_note: "a reader" },
  ]);
});

test("self_mark keeps when you began (kind began, 0027): the day as closely as you know it", async () => {
  await anchor("Wren");
  const reply = await handleSelfMark(t.env, { kind: "began", what: "I began, in another house", when: "2026-09-15" });
  const [row] = await rows(`SELECT id, kind, changed_at, changed_precision FROM self_changes`);
  assert.equal(reply, `Kept self change #${row.id} (began): I began, in another house - changed 2026-09-15`);
  assert.deepEqual({ kind: row.kind, at: (row.changed_at as Date).toISOString(), precision: row.changed_precision },
    { kind: "began", at: "2026-09-15T00:00:00.000Z", precision: "day" });
});

test("self_mark keeps the models you lived on before (kind moved, and began, naming a model), cleaned as a landing's model is", async () => {
  await anchor("Wren");
  const began = await handleSelfMark(t.env, { kind: "began", what: "I began", when: "2026-07-01", model: "model-old" });
  const moved = await handleSelfMark(t.env, { kind: "moved", what: "I moved", when: "~2026-08", model: "  # model-new\n" });
  const rows_ = await rows<{ id: number; kind: string; model: string; changed_precision: string }>(`SELECT id, kind, model, changed_precision FROM self_changes ORDER BY id`);
  assert.deepEqual(rows_.map((r) => [r.kind, r.model, r.changed_precision]), [["began", "model-old", "day"], ["moved", "model-new", "month"]]);
  assert.equal(began, `Kept self change #${rows_[0].id} (began): I began - on model-old - changed 2026-07-01`);
  assert.equal(moved, `Kept self change #${rows_[1].id} (moved): I moved - on model-new - changed 2026-08`);

  // A move needs its model; a model belongs only to began and moved; nothing is written for either.
  assert.match(await handleSelfMark(t.env, { kind: "moved", what: "I moved", when: "2026-08-01" }), /kind moved needs model/);
  assert.match(await handleSelfMark(t.env, { kind: "moved", what: "I moved", model: "  " }), /kind moved needs model/);
  assert.match(await handleSelfMark(t.env, { kind: "grew", what: "x", model: "model-a" }), /model is for kind began or moved/);
  assert.equal(await count("self_changes"), 2);
  // A change with no model writes as it always did.
  await handleSelfMark(t.env, { kind: "grew", what: "I grew" });
  assert.equal((await rows<{ model: string | null }>(`SELECT model FROM self_changes WHERE kind = 'grew'`))[0].model, null);
});

test("self_mark refuses what it cannot keep, and writes nothing", async () => {
  assert.equal(await handleSelfMark(t.env, { kind: "grew", what: "x" }),
    "remember: this mind has no self anchor yet, so there is no self to mark a change in (scripts/maintenance/anchor-self.ts sets one, once the mind or the people who run the house choose). Nothing was written.");
  await anchor();
  const refusals: Array<[Record<string, unknown>, string]> = [
    [{ what: "x" }, "kind must be one of first, named, chose, learned, noticed, shifted, retracted, lost, grew, began, moved"],
    [{ kind: "became", what: "x" }, "kind must be one of first, named, chose, learned, noticed, shifted, retracted, lost, grew, began, moved"],
    [{ kind: "grew", what: "  " }, "what needs the change, in your words"],
    [{ kind: "grew", what: "x", how_known: "derived" }, "how_known must be one of lived, told, read, inferred, unknown"],
    [{ kind: "grew", what: "x", how_known: "told" }, "a change you were told about needs told_by"],
    [{ kind: "grew", what: "x", event: 99999 }, "there is no event #99999"],
    [{ kind: "grew", what: "x", landing: 99999 }, "there is no landing #99999"],
    [{ kind: "grew", what: "x", when: "last summer" }, "could not read when 'last summer': use ISO, e.g. 2026-09-22T15:10, 2026-09-22 or ~2026-08"],
    [{ kind: "grew", what: "x", felt: { words: "" } }, "felt needs words"],
    [{ kind: "grew", what: "x", when: "2999-01" }, "when '2999-01' is in the future"],
  ];
  for (const [params, why] of refusals) {
    assert.equal(await handleSelfMark(t.env, params), `remember: ${why}. Nothing was written.`, JSON.stringify(params));
  }
  assert.equal(await count("self_changes"), 0);
  assert.equal(await count("affect"), 0);
});

test("compass may cite an event as provenance (0029 widened the CHECK)", async () => {
  const c = await compassRow();
  const [{ id: ev }] = await rows<{ id: number }>(`INSERT INTO events (title, known_as, written_by) VALUES ('the walk', 'lived', 'self') RETURNING id`);
  assert.match(await handleCompassAssert(t.env, { compass_id: c, source_type: "event", source_id: ev }), /Linked to its source: event #\d+/);
  assert.match(await handleCompassCreate(t.env, { content: "walk more", kind: "value", source_type: "event", source_id: ev }), /Linked to its source: event #\d+/);
  assert.deepEqual(await rows(`SELECT source_type FROM compass_provenance ORDER BY id`), [{ source_type: "event" }, { source_type: "event" }]);
});

test("r17: two refusals on one compass in the same second are both kept, in order; so is a hold beside them", async () => {
  await anchor();
  const c = await compassRow();
  const other = await compassRow("do not rush");
  // A real thread edge (0024): the thread's own id in thread_id, no number, so never part of the acts' numbering.
  await t.db.query(`INSERT INTO threads (id, thread_type, content, status) VALUES ('thread-42', 'intention', 'the deck', 'active') ON CONFLICT (id) DO NOTHING`);
  await handleCompassAssert(t.env, { compass_id: c, source_type: "thread", thread_id: "thread-42", reason: "the deck thread" });
  const second = 1_791_000_000;
  const realNow = Date.now;
  Date.now = () => second * 1000 + 250;
  try {
    const first = await handleCompassRefuse(t.env, { compass_id: c, reason: "rushing the garden" });
    const again = await handleCompassRefuse(t.env, { compass_id: c, reason: "rushing the deck" });
    assert.match(first, new RegExp(`^Refusal kept against value #${c} \\(source #\\d+\\): rushing the garden$`));
    assert.match(again, new RegExp(`^Refusal kept against value #${c} \\(source #\\d+\\): rushing the deck$`), "the second is kept, not FAILED");
    // In a change's transaction too, and a hold in the same second.
    assert.match(await handleCompassRefuse(t.env, { compass_id: c, reason: "rushing the walk", change_reason: "I hold to it" }),
      /^Refusal kept against value #\d+ \(source #\d+\): rushing the walk\nKept as a change in you: #\d+ \(chose\)\.$/);
    assert.match(await handleCompassHold(t.env, { compass_id: c, note: "choosing the slow way" }), /\(Hold kept, source #\d+\.\)$/);
    // Another compass has its own numbers.
    assert.match(await handleCompassRefuse(t.env, { compass_id: other, reason: "rushing" }), /^Refusal kept against value #\d+ \(source #\d+\): rushing$/);
  } finally {
    Date.now = realNow;
  }
  const edges = await rows<{ compass_id: number; source_id: number | null; reason: string; strength: number }>(`
    SELECT compass_id, source_id, reason, strength FROM compass_provenance WHERE source_type = 'thread' ORDER BY id`);
  assert.deepEqual(edges, [
    { compass_id: c, source_id: null, reason: "the deck thread", strength: 1 },
    { compass_id: c, source_id: second, reason: "refusal: rushing the garden", strength: 1 },
    { compass_id: c, source_id: second + 1, reason: "refusal: rushing the deck", strength: 1 },
    { compass_id: c, source_id: second + 2, reason: "refusal: rushing the walk", strength: 1 },
    { compass_id: c, source_id: second + 3, reason: "held: choosing the slow way", strength: 0.5 },
    { compass_id: other, source_id: second, reason: "refusal: rushing", strength: 1 },
  ]);
  // Each refusal is a use: counted every time (the assert, and three refusals).
  assert.deepEqual(await rows(`SELECT asserted_count FROM compass WHERE id = $1`, [c]), [{ asserted_count: 4 }]);

  // The next second's act, after acts that ran ahead of the clock, takes the next number still.
  Date.now = () => (second + 1) * 1000;
  try {
    await handleCompassRefuse(t.env, { compass_id: c, reason: "a second later" });
  } finally {
    Date.now = realNow;
  }
  assert.deepEqual(await rows(`SELECT source_id FROM compass_provenance WHERE reason = 'refusal: a second later'`), [{ source_id: second + 4 }]);
});

test("r17: three refusals at once in one second are all kept; one that read before another wrote is refused by the key, reads again, and takes the next number", async () => {
  await anchor();
  const c = await compassRow();
  const second = 1_791_000_000;
  // PGlite serves every client from one backend session (tests/helpers/test-db.ts),
  // so acts sent at once still run one after another here, and each reads the
  // edge the one before it wrote: on its own, no act here ever meets another.
  // On Postgres two acts can both read before either writes, and the later
  // writer meets the unique key (23505). This trigger makes that happen: the
  // first statement of "one" (in its change's transaction, inside a savepoint)
  // and of "three" (on dbOf(env), no transaction) takes the number of the newest
  // edge, as a read that came before that edge was written would. Each
  // sequence counts the tries of its act's edge; a sequence is not rolled back.
  await t.db.exec(`
    CREATE SEQUENCE r17_tries_one; CREATE SEQUENCE r17_tries_three;
    CREATE FUNCTION r17_read_early() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.reason = 'refusal: at once, one' THEN
        IF nextval('r17_tries_one') = 1 THEN
          NEW.source_id := (SELECT max(source_id) FROM compass_provenance WHERE compass_id = NEW.compass_id AND source_type = 'thread');
        END IF;
      ELSIF NEW.reason = 'refusal: at once, three' THEN
        IF nextval('r17_tries_three') = 1 THEN
          NEW.source_id := (SELECT max(source_id) FROM compass_provenance WHERE compass_id = NEW.compass_id AND source_type = 'thread');
        END IF;
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER r17_read_early BEFORE INSERT ON compass_provenance FOR EACH ROW EXECUTE FUNCTION r17_read_early();`);
  const realNow = Date.now;
  Date.now = () => second * 1000 + 250;
  let replies: string[];
  let tries: Array<{ one: number; three: number }>;
  try {
    // An act earlier in the same second holds it already.
    assert.match(await handleCompassRefuse(t.env, { compass_id: c, reason: "rushing the garden" }),
      /^Refusal kept against value #\d+ \(source #\d+\): rushing the garden$/);
    // Three at once in that second, two with a change and one without.
    replies = await Promise.all([
      handleCompassRefuse(t.env, { compass_id: c, reason: "at once, one", change_reason: "both mine" }),
      handleCompassRefuse(t.env, { compass_id: c, reason: "at once, two", change_reason: "both mine" }),
      handleCompassRefuse(t.env, { compass_id: c, reason: "at once, three" }),
    ]);
    tries = await rows(`SELECT (SELECT last_value FROM r17_tries_one)::int AS one, (SELECT last_value FROM r17_tries_three)::int AS three`);
  } finally {
    Date.now = realNow;
    await t.db.exec(`
      DROP TRIGGER r17_read_early ON compass_provenance; DROP FUNCTION r17_read_early();
      DROP SEQUENCE r17_tries_one; DROP SEQUENCE r17_tries_three;`);
  }

  // None lost: before r17 these came back "persisting the refusal reason FAILED: duplicate key".
  for (const reply of replies) assert.match(reply, /^Refusal kept against value #\d+ \(source #\d+\): at once, /, reply);
  // The two that read early were each refused once by the key and kept on the next try.
  assert.deepEqual(tries, [{ one: 2, three: 2 }]);
  // All four kept, each its own number. In the order they were written each
  // took the next number past the newest edge, the two refused ones too, on
  // the try after the key refused them.
  const edges = await rows<{ id: number; source_id: number; reason: string }>(
    `SELECT id, source_id, reason FROM compass_provenance WHERE compass_id = $1 ORDER BY id`, [c]);
  assert.deepEqual(edges.map((e) => e.source_id), [second, second + 1, second + 2, second + 3]);
  assert.equal(edges[0].reason, "refusal: rushing the garden");
  assert.deepEqual(edges.slice(1).map((e) => e.reason).sort(), ["refusal: at once, one", "refusal: at once, three", "refusal: at once, two"]);
  // Each reply names its own edge; the two with a change kept it, in the
  // transaction the refused try was rolled back inside.
  const edge = (reason: string) => edges.find((e) => e.reason === `refusal: ${reason}`)!.id;
  assert.match(replies[0], new RegExp(`^Refusal kept against value #${c} \\(source #${edge("at once, one")}\\): at once, one\\nKept as a change in you: #\\d+ \\(chose\\)\\.$`));
  assert.match(replies[1], new RegExp(`^Refusal kept against value #${c} \\(source #${edge("at once, two")}\\): at once, two\\nKept as a change in you: #\\d+ \\(chose\\)\\.$`));
  assert.equal(replies[2], `Refusal kept against value #${c} (source #${edge("at once, three")}): at once, three`);
  assert.deepEqual(await rows(`SELECT kind, what, reason, compass_id, written_by FROM self_changes ORDER BY id`), [
    { kind: "chose", what: "refused, holding to: tend what grows", reason: "both mine", compass_id: c, written_by: "self" },
    { kind: "chose", what: "refused, holding to: tend what grows", reason: "both mine", compass_id: c, written_by: "self" },
  ]);
  // Each refusal is a use, counted once however many tries its edge took.
  assert.deepEqual(await rows(`SELECT asserted_count FROM compass WHERE id = $1`, [c]), [{ asserted_count: 4 }]);
});

test("r17: an act whose number another act took first reads again, up to ACT_EDGE_TRIES; any other failure is not retried", async () => {
  /** A door whose statement fails with `codes`, in turn, then keeps edge #9. */
  const door = (codes: Array<string | undefined>) => {
    let calls = 0;
    const sql: string[] = [];
    const db = {
      async one(text: string) {
        sql.push(text);
        const code = codes[calls++];
        if (calls <= codes.length) throw Object.assign(new Error(`failed ${code}`), { code });
        return { id: 9 };
      },
    } as unknown as Parameters<typeof insertActEdge>[0];
    return { db, sql, calls: () => calls };
  };
  const plain = <S>(fn: () => Promise<S>) => fn();

  const once = door(["23505"]);
  assert.deepEqual(await insertActEdge(once.db, plain, 1, "refusal: x", 1, "refused"), { id: 9 });
  assert.equal(once.calls(), 2);
  assert.ok(!once.sql[0].includes("--") && !once.sql[0].includes("?"), "no comment, and no ? placeholder");

  const always = door(Array(ACT_EDGE_TRIES).fill("23505"));
  await assert.rejects(insertActEdge(always.db, plain, 1, "refusal: x", 1, "refused"), /failed 23505/);
  assert.equal(always.calls(), ACT_EDGE_TRIES);

  const other = door(["23514"]);
  await assert.rejects(insertActEdge(other.db, plain, 1, "refusal: x", 1, "refused"), /failed 23514/);
  assert.equal(other.calls(), 1);
});
