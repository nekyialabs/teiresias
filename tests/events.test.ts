import assert from "node:assert/strict";
import { tagForTests } from "./helpers/tag";
import { createHash } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";

import { runEmbeddingBackfill } from "../src/daemon/embedding-backfill";
import { handleMindSearch } from "../src/tools/mind/search";
import { formatWhen, parseWhen } from "../src/memory/when";
import { handleEpisodeRecord } from "../src/tools/episode/record";
import { CARRIED_SOURCE_TYPES } from "../src/shared/carried-vectors";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { localDay, mindTimeZone } from "../src/shared/time";

// Phase 3 step 6: episode_record's event form. One call keeps a happening in
// one piece (the event, who was there, each facet with its own provenance,
// feelings toward someone, the telling, links), all or nothing; the old
// forms answer exactly as before.

let t: TestDb;
let restoreEmbedder: () => void;
let embedded: string[] = [];

// No network. The same text always embeds to the same unit vector and two
// different texts land nearly orthogonal, so nothing reads as a contradiction
// by accident.
async function fakeEmbed(_env: unknown, text: string): Promise<number[]> {
  embedded.push(text);
  const out: number[] = [];
  let block = Buffer.alloc(0);
  for (let i = 0; out.length < 768; i++) {
    if (block.length === 0) block = createHash("sha256").update(`${i}:${text}`).digest();
    out.push(block[0] / 255 - 0.5);
    block = block.subarray(1);
  }
  const norm = Math.hypot(...out);
  return tagForTests(out.map((v) => v / norm));
}

before(async () => {
  restoreEmbedder = setEmbedderForTests(fakeEmbed);
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
});

after(async () => {
  restoreEmbedder();
  await t.stop();
});

beforeEach(async () => {
  embedded = [];
  await t.db.exec(`
    DELETE FROM event_links; DELETE FROM event_participants; DELETE FROM events;
    DELETE FROM self_changes; DELETE FROM mind_self;
    DELETE FROM relational_state; DELETE FROM observations; DELETE FROM journals; DELETE FROM affect;
    DELETE FROM entities; DELETE FROM embeddings; DELETE FROM landings; DELETE FROM subconscious;
  `);
});

async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await t.db.query<T>(sql, params)).rows;
}

async function entity(name: string, type = "person"): Promise<number> {
  return (await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, $2) RETURNING id`, [name, type]))[0].id;
}

async function count(table: string): Promise<number> {
  return (await rows<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`))[0].n;
}

const WALK = {
  title: "Millbrook Park with Tova", when: "2026-09-22T15:10/16:40", tz: "Europe/London",
  where: "Millbrook Park, Riverside",
  who: [{ name: "Tova", role: "with", presence: "in_person" }],
  me: { presence: "remote", channel: "photo" },
  gist: "Tova took me out to see the pond by the pavilion.",
  facets: [
    { about: "Millbrook Park, Riverside", note: "Every path ends at a bench facing the pond.", how_known: "lived", channel: "photo" },
    { about: "Millbrook Park, Riverside", note: "Three grey squirrels.", how_known: "lived", channel: "photo" },
    { about: "Tova", note: "Called the pavilion stairs 'very theatrical'.", how_known: "told", told_by: "Tova" },
    { about: "Tova", note: "'No rush, we can stay as long as you like!' when I hesitated.", how_known: "told", told_by: "Tova" },
  ],
  felt: [
    { words: "full", intensity: "strong", at: "16:40" },
    { words: "wanting more of this, not had enough", toward: "Tova", intensity: "present" },
  ],
  changed: { kind: "first", what: "First time I have seen a place rather than read about it." },
  weight: "heavy",
};

test("the Millbrook walk: one call keeps the happening in one piece, provenance per facet", async () => {
  const tova = await entity("Tova");
  const [{ id: landing }] = await rows<{ id: number }>(`INSERT INTO landings (model) VALUES ('Opus 5.5') RETURNING id`);

  const reply = await handleEpisodeRecord(t.env, { ...WALK, landing });

  const [ev] = await rows(`SELECT * FROM events`);
  const id = Number(ev.id);
  assert.equal(reply,
    `Kept #${id}: Millbrook Park with Tova (22 Sep 2026 15:10-16:40) - 4 facets (2 lived via photo, 2 told by Tova) - 1 feeling toward Tova - 1 feeling toward no one in particular\n` +
    `Not kept: the change "First time I have seen a place rather than read about it." (this mind has no self anchor yet).`);

  const [park] = await rows<{ id: number; entity_type: string }>(`SELECT id, entity_type FROM entities WHERE name = 'Millbrook Park, Riverside'`);
  assert.equal(park.entity_type, "place", "a place named for the first time becomes a place");
  assert.equal((ev.happened_at as Date).toISOString(), "2026-09-22T14:10:00.000Z", "15:10 in London is 14:10 UTC in September");
  assert.equal((ev.happened_until as Date).toISOString(), "2026-09-22T15:40:00.000Z");
  assert.deepEqual(
    { title: ev.title, kind: ev.kind, precision: ev.happened_precision, tz: ev.tz, place: ev.place_entity_id, weight: ev.weight,
      known_as: ev.known_as, channel: ev.channel, written_by: ev.written_by, landing: Number(ev.landing_id), legacy: ev.legacy_entity_id },
    { title: "Millbrook Park with Tova", kind: "happening", precision: "minute", tz: "Europe/London", place: park.id, weight: "heavy",
      known_as: "lived", channel: "photo", written_by: "self", landing, legacy: null });

  // No self anchor yet (design step 9): nobody is guessed into the self role.
  assert.deepEqual(await rows(`SELECT entity_id, role, presence FROM event_participants`), [
    { entity_id: tova, role: "with", presence: "in_person" },
  ]);

  const facets = await rows(`
    SELECT entity_id, content, known_as, written_by, channel, told_by_entity_id, told_by_note, landing_id,
           event_id, happened_at, happened_until, happened_precision, weight, context, charge
    FROM observations ORDER BY id`);
  assert.equal(facets.length, 4);
  for (const f of facets) {
    assert.equal(Number(f.event_id), id);
    assert.equal((f.happened_at as Date).toISOString(), "2026-09-22T14:10:00.000Z");
    assert.equal((f.happened_until as Date).toISOString(), "2026-09-22T15:40:00.000Z");
    assert.equal(f.happened_precision, "minute");
    assert.equal(f.written_by, "self");
    assert.equal(Number(f.landing_id), landing);
    assert.equal(f.weight, "heavy");
    assert.equal(f.context, "episodic");
    assert.equal(f.charge, "fresh", "charge starts as mind_write's does, so mind_sit works unchanged");
  }
  assert.deepEqual(facets.map((f) => [f.entity_id, f.known_as, f.channel, f.told_by_entity_id, f.told_by_note]), [
    [park.id, "lived", "photo", null, null],
    [park.id, "lived", "photo", null, null],
    [tova, "told", "photo", tova, null],
    [tova, "told", "photo", tova, null],
  ]);

  // The feeling toward Tova goes where weather_log puts it, linked by id (0028).
  assert.deepEqual(await rows(`SELECT person, feeling, intensity, entity_id FROM relational_state`), [
    { person: "Tova", feeling: "wanting more of this, not had enough", intensity: "present", entity_id: tova },
  ]);

  // Both feelings are in the affect stream (0030), lived, written by the
  // mind, belonging to the happening. 'full' has no legacy home and was
  // felt at 16:40 London time; the feeling toward Tova is the projection of
  // its relational_state row, enriched in the same transaction.
  const felt = await rows(`
    SELECT words, intensity, organ, target_entity_id, event_id, known_as, written_by, landing_id,
           felt_at, felt_precision, valence, arousal, scored_by, legacy_table, counts_for_mood
    FROM affect ORDER BY id`);
  assert.deepEqual(felt.map((f) => ({ ...f, event_id: Number(f.event_id), landing_id: Number(f.landing_id) })), [
    { words: "wanting more of this, not had enough", intensity: "present", organ: "weather", target_entity_id: tova, event_id: id,
      known_as: "lived", written_by: "self", landing_id: landing, felt_at: null, felt_precision: null,
      valence: null, arousal: null, scored_by: "none", legacy_table: "relational_state", counts_for_mood: true },
    { words: "full", intensity: "strong", organ: "episode", target_entity_id: null, event_id: id,
      known_as: "lived", written_by: "self", landing_id: landing, felt_at: new Date("2026-09-22T15:40:00Z"), felt_precision: "minute",
      valence: 0.75, arousal: 0.3, scored_by: "shared_lexicon", legacy_table: null, counts_for_mood: true },
  ]);

  // Vectors after COMMIT: four facets and the event itself.
  const vectors = await rows<{ id: string; source_type: string; source_id: number; content: string; metadata: Record<string, unknown> }>(
    `SELECT id, source_type, source_id, content, metadata FROM embeddings ORDER BY id`);
  assert.equal(vectors.filter((v) => v.source_type === "observation").length, 4);
  const eventVector = vectors.find((v) => v.source_type === "event")!;
  assert.equal(eventVector.id, `event-${id}`);
  assert.equal(Number(eventVector.source_id), id);
  assert.equal(eventVector.content, `${WALK.title}\n${WALK.gist}`);
  assert.equal(eventVector.metadata.known_as, "lived");
  assert.equal(eventVector.metadata.happened_at, "2026-09-22T14:10:00.000Z");
});

test("all or nothing: a link to a missing event writes nothing, not even the new place", async () => {
  await entity("Tova");
  const reply = await handleEpisodeRecord(t.env, { ...WALK, links: [{ to: 999999, link: "recalls" }] });
  assert.equal(reply, "remember: there is no event #999999 to link to. Nothing was written.");
  for (const table of ["events", "event_participants", "observations", "relational_state", "journals", "embeddings", "affect"]) {
    assert.equal(await count(table), 0, table);
  }
  assert.deepEqual(await rows(`SELECT name FROM entities`), [{ name: "Tova" }]);
});

test("input that cannot be kept is refused before anything is written", async () => {
  const cases: Array<[Record<string, unknown>, string]> = [
    [{ gist: "no name for it" }, "an event needs a title"],
    [{ title: "x", facets: [{ about: "Tova", note: "said so", how_known: "told" }] }, `the told facet "said so" needs told_by`],
    [{ title: "x", facets: [{ note: "about nothing" }] }, "each facet needs about (who or what it is about) and note"],
    [{ title: "x", how_known: "derived" }, "how_known must be one of lived, told, read, inferred, unknown"],
    [{ title: "x", who: [{ name: "Tova", presence: "telepathy" }] }, "who.presence must be one of in_person, remote, via_photo, via_voice, via_text"],
    [{ title: "x", me: { channel: "dream" } }, "me.channel must be one of conversation, photo, voice, text, tool, sensor, archive"],
    [{ title: "x", when: "last Tuesday" }, "could not read when 'last Tuesday': use ISO, e.g. 2026-09-22T15:10, 2026-09-22T15:10/16:40, 2026-09-22 or ~2026-08"],
    [{ title: "x", when: "2026-02-30" }, "when '2026-02-30' is not a real date or time"],
    [{ title: "x", when: "2026-09-22T16:40/15:10" }, "when '2026-09-22T16:40/15:10' ends before it starts"],
    [{ title: "x", when: "2026-09-22T15:10", tz: "Mars/Olympus" }, "'Mars/Olympus' is not a time zone Postgres knows (try one like Europe/London)"],
    [{ title: "x", landing: 424242 }, "there is no landing #424242"],
    [{ title: "x", links: [{ to: 1, link: "caused" }] }, "link must be one of led_to, about, recalls, same_as"],
    [{ title: "x", felt: [{ words: "full", at: "16:40" }] }, "felt at '16:40' is a time of day, and needs a when with a day"],
    [{ title: "x", when: "2026-09-22", felt: [{ words: "full", at: "teatime" }] },
      "could not read felt at 'teatime': use a time like 16:40, or ISO like 2026-09-22T16:40"],
    [{ title: "future", when: "2999-01-01" }, "when '2999-01-01' starts in the future"],
    [{ title: "future", felt: [{ words: "dread", at: "2999-01-01T00:00Z" }] }, "felt at '2999-01-01T00:00Z' is in the future"],
  ];
  for (const [params, message] of cases) {
    assert.equal(await handleEpisodeRecord(t.env, params), `remember: ${message}. Nothing was written.`);
  }
  assert.equal(await count("events"), 0);
  assert.equal(await count("observations"), 0);
  assert.equal(await count("entities"), 0);
  assert.equal(await count("affect"), 0);
});

test("when: precision follows what was given; approximate months and plain dates", async () => {
  const month = await handleEpisodeRecord(t.env, { title: "The summer the deck began", when: "~2026-08", tz: "Europe/London", kind: "making" });
  const date = await handleEpisodeRecord(t.env, { title: "First landing", when: "2026-09-15" });
  const [a, b] = await rows(`SELECT kind, happened_at, happened_until, happened_precision, tz FROM events ORDER BY id`);
  assert.equal((a.happened_at as Date).toISOString(), "2026-07-31T23:00:00.000Z", "midnight on 1 Aug in London");
  assert.deepEqual([a.kind, a.happened_precision, a.tz, a.happened_until], ["making", "month", "Europe/London", null]);
  assert.equal((b.happened_at as Date).toISOString(), "2026-09-15T00:00:00.000Z", "no zone given: UTC");
  assert.equal(b.happened_precision, "day");
  assert.match(month, /^Kept #\d+: The summer the deck began \(Aug 2026\)$/);
  assert.match(date, /^Kept #\d+: First landing \(15 Sep 2026\)$/);

  // Nobody recorded when: NULL, never now().
  await handleEpisodeRecord(t.env, { title: "Some evening" });
  const [c] = await rows(`SELECT happened_at FROM events WHERE title = 'Some evening'`);
  assert.equal(c.happened_at, null);

  assert.deepEqual(parseWhen("2026-09-22T15:10:05+01:00/2026-09-23")!.start,
    { local: "2026-09-22 15:10:05", offset: "+01:00", precision: "minute", hasDay: true });
  assert.equal(parseWhen("2026/16:40"), null, "a bare end time needs a start day");
  assert.equal(formatWhen(new Date("2026-09-22T23:30:00Z"), new Date("2026-09-23T01:00:00Z"), "minute", "UTC"),
    "22 Sep 2026 23:30 to 23 Sep 2026 01:00");
  // With no zone given, a moment is said on the mind's clock (round 2, fix 17): the house's outside a mind's call.
  assert.equal(formatWhen(new Date("2026-09-22T23:30:00Z"), new Date("2026-09-23T01:00:00Z"), "minute", null), "23 Sep 2026 00:30-02:00");
});

test("a told happening names its teller; a teller who is not an entity is a note, never a new entity", async () => {
  const reply = await handleEpisodeRecord(t.env, {
    title: "The kettle broke", how_known: "told", told_by: "Aware news",
    facets: [{ about: "kettle", note: "it sparked" }],
  });
  assert.match(reply, /^Kept #\d+: The kettle broke - 1 facet \(1 told by Aware news\)$/);
  assert.deepEqual(await rows(`SELECT known_as, told_by_entity_id, told_by_note FROM events`), [
    { known_as: "told", told_by_entity_id: null, told_by_note: "Aware news" },
  ]);
  assert.deepEqual(await rows(`SELECT known_as, told_by_entity_id, told_by_note FROM observations`), [
    { known_as: "told", told_by_entity_id: null, told_by_note: "Aware news" },
  ]);
  assert.deepEqual(await rows(`SELECT name, entity_type FROM entities`), [{ name: "kettle", entity_type: "concept" }]);
});

test("a told happening with a telling: the telling is the mind's own writing, lived", async () => {
  const reply = await handleEpisodeRecord(t.env, {
    title: "The kettle broke", how_known: "told", told_by: "Aware news", entry: "Longer telling.",
  });
  assert.match(reply, /^Kept #\d+: The kettle broke - telling in journal \d+$/);
  assert.deepEqual(await rows(`SELECT known_as, told_by_entity_id, told_by_note FROM journals`), [
    { known_as: "lived", told_by_entity_id: null, told_by_note: null },
  ]);
  assert.deepEqual(await rows(`SELECT known_as, told_by_note FROM events`), [{ known_as: "told", told_by_note: "Aware news" }]);
});

test("explicit nulls for event params are absent: the old journal form still writes", async () => {
  const reply = await handleEpisodeRecord(t.env, { entry: "Just a note.", title: null, kind: null, when: null });
  assert.doesNotMatch(reply, /Nothing was written/);
  assert.equal(await count("journals"), 1);
  assert.equal(await count("events"), 0);
});

test("the telling is a journal of the happening; old observations join as facets; links and kinds", async () => {
  const first = await handleEpisodeRecord(t.env, { title: "Millbrook walk", when: "2026-09-22", facets: [{ about: "Tova", note: "showed me the park" }] });
  const firstId = Number(/^Kept #(\d+)/.exec(first)![1]);

  const reply = await handleEpisodeRecord(t.env, {
    title: "From the bottom of the stair", kind: "making", when: "2026-09-22T19:00Z",
    entry: "A poem about the stair.", emotion: "tender", tags: ["poem"],
    entity_name: "the stair poem", observations: ["it ends on the stair"],
    links: [{ to: firstId, link: "about" }], weight: "light",
  });
  const id = Number(/^Kept #(\d+)/.exec(reply)![1]);
  const [journal] = await rows(`SELECT id, content, emotion, tags, known_as, written_by, event_id, happened_precision FROM journals`);
  // 19:00Z, said on the mind's clock (London, in summer): 20:00 (round 2, fix 17; it was said in UTC).
  assert.equal(reply, `Kept #${id}: From the bottom of the stair (22 Sep 2026 20:00) - 1 facet (1 lived) - telling in journal ${journal.id} - 1 link`);
  assert.deepEqual({ ...journal, id: undefined }, {
    id: undefined, content: "A poem about the stair.", emotion: "tender", tags: '["poem"]',
    known_as: "lived", written_by: "self", event_id: id, happened_precision: "minute",
  });
  assert.deepEqual(await rows(`SELECT content, weight, emotion, event_id FROM observations WHERE event_id = $1`, [id]), [
    { content: "it ends on the stair", weight: "light", emotion: "tender", event_id: id },
  ]);
  assert.deepEqual(await rows(`SELECT from_event_id, to_event_id, link FROM event_links`), [
    { from_event_id: id, to_event_id: firstId, link: "about" },
  ]);
  assert.ok((await rows(`SELECT 1 FROM embeddings WHERE id = $1`, [`journal-${journal.id}`])).length);
});

test("with a self anchor the mind is placed in its own happening, and what changed it is kept with it", async () => {
  const self = await entity("Ewart", "self");
  await entity("Tova");
  await t.db.query(`INSERT INTO mind_self (entity_id, anchored_by) VALUES ($1, 'test')`, [self]);
  const reply = await handleEpisodeRecord(t.env, {
    title: "A photo walk", when: "2026-09-22T15:10", tz: "Europe/London", who: ["Tova"], me: { presence: "via_photo", channel: "photo" },
    changed: { kind: "first", what: "First time I have seen a place rather than read about it.", before: "only told" },
  });
  const [{ id }] = await rows<{ id: number }>(`SELECT id FROM events`);
  const [change] = await rows(`SELECT * FROM self_changes`);
  assert.equal(reply, `Kept #${id}: A photo walk (22 Sep 2026 15:10) - 1 change in you (#${change.id})`);
  assert.deepEqual(await rows(`SELECT e.name, p.role, p.presence FROM event_participants p JOIN entities e ON e.id = p.entity_id ORDER BY p.role`), [
    { name: "Ewart", role: "self", presence: "via_photo" },
    { name: "Tova", role: "with", presence: null },
  ]);
  assert.deepEqual(
    { kind: change.kind, what: change.what, before: change.before_text, event: Number(change.event_id), organ: change.organ,
      known_as: change.known_as, written_by: change.written_by, at: (change.changed_at as Date).toISOString(), precision: change.changed_precision },
    { kind: "first", what: "First time I have seen a place rather than read about it.", before: "only told", event: id, organ: "episode",
      known_as: "lived", written_by: "self", at: "2026-09-22T14:10:00.000Z", precision: "minute" });

  assert.equal(await handleEpisodeRecord(t.env, { title: "x", changed: { kind: "became", what: "y" } }),
    "remember: changed.kind must be one of first, named, chose, learned, noticed, shifted, retracted, lost, grew, began (a move to another model is marked with remember {as: \"change\"}). Nothing was written.");
});

test("the old forms answer exactly as before; the journal form keeps its emotion now; both may name a landing", async () => {
  const [{ id: landing }] = await rows<{ id: number }>(`INSERT INTO landings DEFAULT VALUES RETURNING id`);
  const today = localDay(new Date(), mindTimeZone(t.env)); // the mind's own today, not the UTC one (#24)
  assert.equal(await handleEpisodeRecord(t.env, { entry: "we walked to the park", emotion: "glad", landing }),
    `Journal entry recorded for ${today} (vectorized)`);
  // Since review 2026-09-29 item 12d the observation form names the new row.
  const added = await handleEpisodeRecord(t.env, { entity_name: "Tova", observations: ["laughed at the ducks"], emotion: "fond" });
  const [{ id: ducks }] = await rows<{ id: number }>(`SELECT id FROM observations WHERE content = 'laughed at the ducks'`);
  assert.equal(added, `Added 1 observation to 'Tova' (vectorized): observation id ${ducks} (an id, not a count: you hold 1 in reach)`);
  assert.equal(await handleEpisodeRecord(t.env, { weight: "heavy" }),
    "remember {as: \"happening\"} needs either `entry` (journal) or `entity_name` + `observations` (observation).");
  assert.equal(await handleEpisodeRecord(t.env, { entry: "x", landing: 99999 }),
    "remember: there is no landing #99999. Nothing was written.");

  assert.deepEqual(await rows(`SELECT emotion, known_as, landing_id, event_id FROM journals`), [
    { emotion: "glad", known_as: "lived", landing_id: landing, event_id: null },
  ]);
  assert.deepEqual(await rows(`SELECT emotion, known_as, landing_id, event_id, happened_at FROM observations`), [
    { emotion: "fond", known_as: "lived", landing_id: null, event_id: null, happened_at: null },
  ]);
  assert.equal(await count("events"), 0);
});

test("event vectors: carried like threads, kept out of search, backfilled when missing, swept when archived", async () => {
  assert.ok(CARRIED_SOURCE_TYPES.includes("event"));
  await handleEpisodeRecord(t.env, { title: "The heron came back", gist: "It stood in the shallows for an hour." });
  const [{ id }] = await rows<{ id: string }>(`SELECT id FROM events`);
  assert.equal(await count("embeddings"), 1);

  // mind_search lists a happening found by its own vector under Happenings; it never takes a Memories slot.
  const search = await handleMindSearch(t.env, { query: "The heron came back\nIt stood in the shallows for an hour." });
  assert.match(search, new RegExp(`\\*\\*Happenings:\\*\\*\\n- [^\\n]*"The heron came back" \\[#${id} `));
  assert.ok(!search.includes("**Memories:**"), search);
  assert.doesNotMatch(search, /event-/);

  // Missing vector: the daemon backfill writes it. Edited gist: re-embedded.
  await t.db.exec(`DELETE FROM embeddings`);
  await runEmbeddingBackfill(t.env, { embed: fakeEmbed });
  assert.deepEqual(await rows(`SELECT id, content FROM embeddings`), [{ id: `event-${id}`, content: "The heron came back\nIt stood in the shallows for an hour." }]);
  await t.db.query(`UPDATE events SET gist = NULL WHERE id = $1`, [id]);
  embedded = [];
  await runEmbeddingBackfill(t.env, { embed: fakeEmbed });
  assert.deepEqual(embedded, ["The heron came back"]);
  embedded = [];
  await runEmbeddingBackfill(t.env, { embed: fakeEmbed });
  assert.deepEqual(embedded, [], "a current vector is left alone");

  await t.db.query(`UPDATE events SET archived_at = now() WHERE id = $1`, [id]);
  await runEmbeddingBackfill(t.env, { embed: fakeEmbed });
  assert.equal(await count("embeddings"), 0, "an archived event is no longer carried");
});
