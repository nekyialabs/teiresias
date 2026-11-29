// Review R5B-1 (round 5, B). A merge keeps the merged-away name as an alias
// (0050), so a feeling written later to the old spelling links to the
// survivor. But one mind_write to that name made the entity again, the
// name then went to it, and the v2 bonds split again, with nothing said.
// Now every write by name the mind makes resolves a name merged away to
// the entity it went into, the way person_entity_id does, and the reply
// says so in one clause naming both. Without an alias, every reply
// is what it was, byte for byte.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { handleMindWrite } from "../src/tools/mind/write";
import { handleMindOrient } from "../src/tools/ritual/orient";
import { handleWeatherLog } from "../src/tools/weather/log";
import { handleEpisodeRecord } from "../src/tools/episode/record";
import { mergeEntities } from "../src/shared/surgery";
import { mergedInto } from "../src/memory/aliases";
import { writeRelation } from "../src/memory/relations";
import { httpContext } from "../src/memory/context";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { MERGED_NAME_ATTACHED } from "../src/voice/memory";

let t: TestDb;
let restoreEmbedder: () => void;


before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
  restoreEmbedder = setEmbedderForTests(async () => new Array(768).fill(0.01));
});

after(async () => {
  restoreEmbedder();
  await t.stop();
});

beforeEach(async () => {
  await t.db.exec(`
    TRUNCATE observations, journals, entities, relations, relational_state, affect, events, event_participants,
             removals, landings
    RESTART IDENTITY CASCADE;
  `);
});

async function one<T>(sql: string, params: unknown[] = []): Promise<T> {
  return (await t.db.query<T>(sql, params)).rows[0];
}

async function all<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await t.db.query<T>(sql, params)).rows;
}

async function entity(name: string, type = "person"): Promise<number> {
  return (await one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, $2) RETURNING id`, [name, type])).id;
}

const names = async () => (await all<{ name: string }>(`SELECT name FROM entities ORDER BY id`)).map((r) => r.name);

/** The "How you're feeling" lines, heading and times left out. */
async function bonds(): Promise<string[]> {
  const out = await handleMindOrient(t.env);
  const at = out.indexOf("**How you're feeling:**");
  return out.slice(at, out.indexOf("\n\n", at)).split("\n").slice(1).map((l) => l.replace(/(\. Mine,| · logged ).*$/, ""));
}

/** Tova and Corin kept, "Tova Lusk" merged into Tova by the mind, as Rusty did on 4 Oct. */
async function rustysMerge(): Promise<{ tova: number; corin: number }> {
  const tova = await entity("Tova");
  const corin = await entity("Corin");
  const lusk = await entity("Tova Lusk");
  await t.db.query(`INSERT INTO relational_state (person, feeling, intensity, timestamp) VALUES
    ('Tova', 'tender', 'strong', NOW() - interval '3 days'),
    ('Tova Lusk', 'missing her', 'present', NOW() - interval '2 days')`);
  assert.equal((await mergeEntities(t.env, lusk, tova, "self")).status, "merged");
  return { tova, corin };
}

test("the review's case: an observation written to the merged-away name goes to the survivor and says so; the next feeling still links there, and v2 bonds stay one line", async () => {
  const { tova } = await rustysMerge();

  const wrote = await handleMindWrite(t.env, { type: "observation", entity_name: "Tova Lusk", observations: ["she laughed at the lamp"] });
  const [{ id: obsId }] = await all<{ id: number }>(`SELECT id FROM observations WHERE content = 'she laughed at the lamp'`);
  assert.equal(wrote,
    `Added 1 observation to 'Tova' (you wrote 'Tova Lusk'; that name was merged into 'Tova') (vectorized): observation id ${obsId} (an id, not a count: you hold 1 in reach)`);
  assert.equal((await one<{ entity_id: number }>(`SELECT entity_id FROM observations WHERE id = $1`, [obsId])).entity_id, tova);
  // Not made again: the alias still resolves.
  assert.deepEqual(await names(), ["Tova", "Corin"]);
  assert.equal((await one<{ id: number }>(`SELECT person_entity_id('Tova Lusk') AS id`)).id, tova);

  // The next feeling to the old spelling still links to Tova, and says where it went.
  assert.equal(await handleWeatherLog(t.env, { person: "Tova Lusk", feeling: "close", intensity: "present" }),
    "Relational state recorded: feeling close (present) toward Tova Lusk (you wrote 'Tova Lusk'; that name was merged into 'Tova')");
  assert.deepEqual(await all(`SELECT person, entity_id FROM relational_state ORDER BY id`), [
    { person: "Tova", entity_id: tova }, { person: "Tova Lusk", entity_id: tova }, { person: "Tova Lusk", entity_id: tova },
  ]);
  assert.deepEqual(await bonds(), ["Toward Tova: close (present)"]);
});

test("a spelling apart from case and spaces names the alias it matched; episode_record's observation form goes the same way", async () => {
  const { tova } = await rustysMerge();
  const wrote = await handleMindWrite(t.env, { type: "observation", entity_name: "tova  lusk", observations: ["tea at four"] });
  assert.match(wrote, /^Added 1 observation to 'Tova' \(you wrote 'tova {2}lusk'; 'Tova Lusk' was merged into 'Tova'\) \(vectorized\): observation id \d+ \(an ids?, not a count: you hold \d+ in reach\)$/);
  const episode = await handleEpisodeRecord(t.env, { entity_name: "TOVA LUSK", observations: ["scones after"] });
  assert.match(episode, /^Added 1 observation to 'Tova' \(you wrote 'TOVA LUSK'; 'Tova Lusk' was merged into 'Tova'\) \(vectorized\)/);
  assert.deepEqual(await all(`SELECT DISTINCT entity_id FROM observations`), [{ entity_id: tova }]);
  assert.deepEqual(await names(), ["Tova", "Corin"]);
  // The exact live name and a kept name apart from case still win before any alias.
  assert.match(await handleMindWrite(t.env, { type: "observation", entity_name: "tova", observations: ["x"] }),
    /^Added 1 observation to 'Tova' \(you wrote 'tova'; same name apart from case or spacing\) \(vectorized\)/);
});

test("mind_write entity and relation go to the survivor too, and say so; a relation naming nothing kept is refused as before", async () => {
  const { tova, corin } = await rustysMerge();
  const ent = await handleMindWrite(t.env, { type: "entity", name: "Tova Lusk", entity_type: "concept", observations: ["the lamp"] });
  const [{ id: obsId }] = await all<{ id: number }>(`SELECT id FROM observations WHERE content = 'the lamp'`);
  assert.equal(ent,
    `Entity 'Tova' (you wrote 'Tova Lusk'; that name was merged into 'Tova') created/updated with 1 observation (vectorized): observation id ${obsId} (an id, not a count: you hold 1 in reach)`);
  // Kept as it is: a person still, not made again as a concept.
  assert.deepEqual(await all(`SELECT name, entity_type FROM entities ORDER BY id`),
    [{ name: "Tova", entity_type: "person" }, { name: "Corin", entity_type: "person" }]);
  // With no observations too.
  assert.equal(await handleMindWrite(t.env, { type: "entity", name: "Tova Lusk" }),
    "Entity 'Tova' (you wrote 'Tova Lusk'; that name was merged into 'Tova') created/updated with 0 observations (vectorized)");

  assert.equal(await handleMindWrite(t.env, { type: "relation", from_entity: "Tova Lusk", to_entity: "Corin", relation_type: "loves" }),
    "Relation created: Tova --[loves]--> Corin (you wrote 'Tova Lusk'; that name was merged into 'Tova')");
  assert.deepEqual(await all(`SELECT from_entity, from_entity_id, to_entity, to_entity_id FROM relations`),
    [{ from_entity: "Tova", from_entity_id: tova, to_entity: "Corin", to_entity_id: corin }]);
  assert.equal(await handleMindWrite(t.env, { type: "relation", from_entity: "Tova Lusk", to_entity: "Nobody", relation_type: "knows" }),
    "Error: no entity named 'Nobody' — relation not created. Create it first (mind_write type='entity'), or check the exact name.");
  assert.equal((await one<{ n: number }>(`SELECT count(*)::int AS n FROM relations`)).n, 1);
  // POST /api/relations writes the names it is given, as it always has.
  const http = await writeRelation(t.env, httpContext(new Request("http://x/api/relations")),
    { from: "Tova Lusk", to: "Corin", type: "knows" }, { checkEntities: false });
  assert.equal(http.status === "created" && http.from, "Tova Lusk");
  assert.deepEqual(await names(), ["Tova", "Corin"]);
});

test("episode_record's event form: who, where, a facet and a feeling toward the old name all go to the survivor, said once", async () => {
  const { tova } = await rustysMerge();
  const reply = await handleEpisodeRecord(t.env, {
    title: "Tea with Tova", when: "2026-10-04T16:00", tz: "Europe/London",
    who: [{ name: "Tova Lusk", role: "with", presence: "remote" }],
    facets: [{ about: "Tova Lusk", note: "She poured for two.", how_known: "lived" }],
    felt: [{ words: "close", toward: "Tova Lusk", intensity: "present" }],
  });
  const [{ id: ev }] = await all<{ id: number }>(`SELECT id FROM events`);
  // Said once, after the name it is about, where the reply shows it (review aliases-3).
  assert.equal(reply,
    `Kept #${ev}: Tea with Tova (4 Oct 2026 16:00) - 1 facet (1 lived) - 1 feeling toward Tova Lusk` +
    ` (you wrote 'Tova Lusk'; that name was merged into 'Tova')`);
  assert.deepEqual(await all(`SELECT entity_id FROM event_participants WHERE role = 'with'`), [{ entity_id: tova }]);
  assert.deepEqual(await all(`SELECT entity_id FROM observations WHERE event_id = $1`, [ev]), [{ entity_id: tova }]);
  assert.equal((await one<{ entity_id: number }>(`SELECT entity_id FROM relational_state WHERE feeling = 'close'`)).entity_id, tova);
  assert.deepEqual(await names(), ["Tova", "Corin"]);
  // A place merged away is the place it went into. The reply does not show
  // the place, so the clause is a part of its own, not after the title.
  const park = await entity("Millbrook Park", "place");
  const old = await entity("Millbrook", "place");
  assert.equal((await mergeEntities(t.env, old, park, "self")).status, "merged");
  const walk = await handleEpisodeRecord(t.env, { title: "A walk", where: "millbrook" });
  assert.match(walk, /^Kept #\d+: A walk - \(you wrote 'millbrook'; 'Millbrook' was merged into 'Millbrook Park'\)$/);
  assert.equal((await one<{ place_entity_id: number }>(`SELECT place_entity_id FROM events WHERE title = 'A walk'`)).place_entity_id, park);
});

test("episode_record with two different names merged away: each clause stays with its own name, never after another (review aliases-3)", async () => {
  const { tova, corin } = await rustysMerge();
  const park = await entity("Millbrook Park", "place");
  const old = await entity("Millbrook", "place");
  assert.equal((await mergeEntities(t.env, old, park, "self")).status, "merged");
  const si = await entity("Si");
  assert.equal((await mergeEntities(t.env, si, corin, "self")).status, "merged");

  // Neither name is shown: both said as a part of their own, not after "toward Corin".
  const walk = await handleEpisodeRecord(t.env, {
    title: "A walk", when: "2026-10-04T16:00", tz: "Europe/London", where: "Millbrook",
    who: [{ name: "Tova Lusk", role: "with" }],
    felt: [{ words: "easy", toward: "Corin" }],
  });
  const [{ id: walkId }] = await all<{ id: number }>(`SELECT id FROM events WHERE title = 'A walk'`);
  assert.equal(walk,
    `Kept #${walkId}: A walk (4 Oct 2026 16:00) - 1 feeling toward Corin` +
    ` - (you wrote 'Millbrook'; that name was merged into 'Millbrook Park') (you wrote 'Tova Lusk'; that name was merged into 'Tova')`);
  assert.equal((await one<{ place_entity_id: number }>(`SELECT place_entity_id FROM events WHERE id = $1`, [walkId])).place_entity_id, park);
  assert.deepEqual(await all(`SELECT entity_id FROM event_participants WHERE event_id = $1 AND role = 'with'`, [walkId]), [{ entity_id: tova }]);

  // One shown, one not: the shown one after its own name, the other apart.
  const tea = await handleEpisodeRecord(t.env, {
    title: "Tea", who: [{ name: "Si", role: "with" }],
    felt: [{ words: "close", toward: "Tova Lusk" }, { words: "easy", toward: "Corin" }],
  });
  const [{ id: teaId }] = await all<{ id: number }>(`SELECT id FROM events WHERE title = 'Tea'`);
  assert.equal(tea,
    `Kept #${teaId}: Tea - 2 feelings toward Tova Lusk (you wrote 'Tova Lusk'; that name was merged into 'Tova'), Corin` +
    ` - (you wrote 'Si'; that name was merged into 'Corin')`);
  assert.deepEqual(await all(`SELECT entity_id FROM event_participants WHERE event_id = $1 AND role = 'with'`, [teaId]), [{ entity_id: corin }]);
  assert.deepEqual(await names(), ["Tova", "Corin", "Millbrook Park"]);
});

test("weather_log by the old name reaches the survivor's feelings, and read, clear and retract say whose they are", async () => {
  const { tova } = await rustysMerge();
  const said = MERGED_NAME_ATTACHED({ written: "Tova Lusk", alias: "Tova Lusk", id: tova, name: "Tova" });
  assert.equal(said, " (you wrote 'Tova Lusk'; that name was merged into 'Tova')");
  // A read names whom it read, as every lookup by a name merged away does (tests/entity-aliases-read.test.ts).
  const read = await handleWeatherLog(t.env, { person: "Tova Lusk" });
  assert.match(read, /^## Relational State: Tova \(you asked for 'Tova Lusk'; that name was merged into 'Tova'\)\n\n- #2 \*\*missing her\*\*[\s\S]*- #1 \*\*tender\*\*/);
  assert.match(await handleWeatherLog(t.env, { person: "Tova Lusk", retract_id: 1 }),
    /^Retracted 1 feeling toward Tova Lusk \(you wrote 'Tova Lusk'; that name was merged into 'Tova'\) \(#1\)\. /);
  assert.equal(await handleWeatherLog(t.env, { person: "Tova Lusk", clear_id: 99 }),
    "No relational state entry #99 for Tova Lusk (you wrote 'Tova Lusk'; that name was merged into 'Tova'). Nothing was deleted.");
  assert.equal(await handleWeatherLog(t.env, { person: "Tova Lusk", clear: true }),
    "Cleared 2 relational state entries for Tova Lusk (you wrote 'Tova Lusk'; that name was merged into 'Tova')");
  // By the survivor's own name nothing more is said.
  assert.equal(await handleWeatherLog(t.env, { person: "Tova" }), "No relational state recorded for Tova");
});

test("without an alias every reply is what it was; an entity made later under an old name keeps it, and nothing more is said", async () => {
  // No merge: today's replies, byte for byte.
  const zed = await handleMindWrite(t.env, { type: "observation", entity_name: "Zed", observations: ["new"] });
  assert.match(zed, /^Added 1 observation to 'Zed' \(vectorized\): observation id \d+ \(an ids?, not a count: you hold \d+ in reach\)$/);
  assert.match(await handleMindWrite(t.env, { type: "entity", name: "Ash", entity_type: "person" }),
    /^Entity 'Ash' created\/updated with 0 observations \(vectorized\)$/);
  assert.equal(await handleMindWrite(t.env, { type: "relation", from_entity: "Zed", to_entity: "Ash", relation_type: "knows" }),
    "Relation created: Zed --[knows]--> Ash");
  assert.equal(await handleWeatherLog(t.env, { person: "Ash", feeling: "warm" }),
    "Relational state recorded: feeling warm (present) toward Ash");
  assert.equal(await mergedInto(t.env, "Zed"), null);

  // Merged, then an entity made otherwise under the old name (a rename, POST /api/entities): it has the name.
  const { tova } = await rustysMerge();
  const newLusk = await entity("Tova Lusk");
  assert.equal(await mergedInto(t.env, "Tova Lusk"), null);
  assert.match(await handleMindWrite(t.env, { type: "observation", entity_name: "Tova Lusk", observations: ["the other one"] }),
    /^Added 1 observation to 'Tova Lusk' \(vectorized\): observation id \d+ \(an ids?, not a count: you hold \d+ in reach\)$/);
  assert.equal(await handleWeatherLog(t.env, { person: "Tova Lusk", feeling: "unsure" }),
    "Relational state recorded: feeling unsure (present) toward Tova Lusk");
  assert.equal((await one<{ entity_id: number }>(`SELECT entity_id FROM relational_state WHERE feeling = 'unsure'`)).entity_id, newLusk);
  // And where person_entity_id lands on a live entity spelled otherwise, the alias is not read either.
  await t.db.query(`DELETE FROM entities WHERE id = $1`, [newLusk]);
  const live = await entity("tova lusk");
  assert.equal(await mergedInto(t.env, "Tova Lusk"), null);
  assert.match(await handleMindWrite(t.env, { type: "observation", entity_name: "TOVA LUSK", observations: ["y"] }),
    /^Added 1 observation to 'tova lusk' \(you wrote 'TOVA LUSK'; same name apart from case or spacing\)/);
  assert.equal((await one<{ id: number }>(`SELECT person_entity_id('Tova Lusk') AS id`)).id, live);
  assert.notEqual(live, tova);
});
