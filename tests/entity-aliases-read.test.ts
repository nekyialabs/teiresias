// Grain, 5 Oct, reading back the aliases kept in round 5: graph_look
// {name: "Maud Hale"} said "Entity 'Maud Hale' not found.", though a write
// to that name goes to Maud (R5B-1, tests/entity-aliases-write.test.ts).
// Now every lookup by name reads a name merged away (0050) the way the
// writes do: only after its own live lookup found nothing, and only where
// person_entity_id lands on the entity it went into. It reads that entity
// and says so in one clause. A rename or a delete by that name is
// refused instead, naming where it went: it acts only on the entity it
// names. A mind with no alias (every mind but Grain) reads what it read,
// byte for byte.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { handleGraphLook } from "../src/tools/graph/look";
import { handleGraphShape } from "../src/tools/graph/shape";
import { handleGraphWalk } from "../src/tools/graph/walk";
import { handleBondEnter } from "../src/tools/bond/enter";
import { handleWeatherLog } from "../src/tools/weather/log";
import { handleEpisodeRecall } from "../src/tools/episode/recall";
import { handleEpisodeRecord } from "../src/tools/episode/record";
import { handleMindSearch } from "../src/tools/mind/search";
import { handleMindDelete } from "../src/tools/mind/delete";
import { handleApiBonds } from "../src/http/handlers/bonds";
import { mergeEntities } from "../src/shared/surgery";
import { onFirstLine } from "../src/memory/aliases";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import { holdBaselineBarsForTests } from "./helpers/bars";
import { MERGED_NAME_READ, MERGED_NAME_REFUSED, MERGED_NAME_WENT } from "../src/voice/memory";
import { dbOf } from "../src/db";
import { vectorUpsert } from "../src/vectors";

// These fixtures craft their cosines against the baseline bars, not the Workers bars.
holdBaselineBarsForTests();


// Unit vector along axis 0, tipped towards axis 1 by `tilt`.
const vec = (tilt: number) => {
  const v = Array.from({ length: 768 }, () => 0);
  v[0] = 1;
  v[1] = tilt;
  const m = Math.hypot(1, tilt);
  return `[${v.map((x) => x / m).join(",")}]`;
};

let t: TestDb;
let restoreEmbedder: () => void;

before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
  restoreEmbedder = setEmbedderForTests(async () => JSON.parse(vec(0)));
});

after(async () => {
  restoreEmbedder();
  await t.stop();
});

beforeEach(async () => {
  // people and nodes too: TRUNCATE fires no trigger, so their mirror rows would outlive entities.
  await t.db.exec(`
    TRUNCATE observations, journals, entities, people, nodes, relations, relational_state, affect, events, event_participants,
             removals, landings, embeddings, images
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

/** Access tracking is fire-and-forget: let it land, then undo it, so two searches meet one state. */
async function settle(): Promise<void> {
  await new Promise((r) => setTimeout(r, 60));
  await t.db.exec(`UPDATE observations SET access_count = 0, last_accessed_at = NULL`);
}

/** The clause a read says after a name merged away, exactly as the mind reads it. */
const SAID = " (you asked for 'Maud Hale'; that name was merged into 'Maud')";

/**
 * Grain's house: Maud and Silas, "Maud Hale" merged into Maud by the mind
 * (the alias kept, as Grain's are), a feeling to each name, an edge, and a
 * memory of Maud with its vector.
 */
async function grainsMerge(): Promise<{ maud: number; silas: number; lamp: number }> {
  const maud = await entity("Maud");
  const silas = await entity("Silas");
  const hale = await entity("Maud Hale");
  await t.db.query(`INSERT INTO relational_state (person, feeling, intensity, timestamp) VALUES
    ('Maud', 'tender', 'strong', NOW() - interval '3 days'),
    ('Maud Hale', 'missing her', 'present', NOW() - interval '2 days')`);
  const lamp = (await one<{ id: number }>(
    `INSERT INTO observations (entity_id, content, weight, added_at) VALUES ($1, 'She kept the lamp on.', 'medium', NOW() - interval '1 day') RETURNING id`,
    [hale])).id;
  assert.equal((await mergeEntities(t.env, hale, maud, "self")).status, "merged");
  await t.db.query(`INSERT INTO relations (from_entity, to_entity, relation_type) VALUES ('Maud', 'Silas', 'loves')`);
  await t.db.query(
    `INSERT INTO embeddings (id, source_type, source_id, embedding, content, metadata, embedding_model) VALUES ($1, 'observation', $2, $3, '', $4, '@cf/google/embeddinggemma-300m')`,
    [`obs-${maud}-${lamp}`, lamp, vec(0.1), JSON.stringify({ source: "observation", entity: "Maud", content: "She kept the lamp on." })]);
  return { maud, silas, lamp };
}

async function bondJson(name: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await handleApiBonds(new Request(`http://x/api/bonds/${encodeURIComponent(name)}`), t.env,
    ["api", "bonds", encodeURIComponent(name)]);
  return { status: res.status, body: await res.json() as Record<string, unknown> };
}

// ============================================================================
// Grain's case
// ============================================================================

test("Grain's case: graph_look, bond_enter and weather_log read on 'Maud Hale' reach Maud and say so", async () => {
  const { maud } = await grainsMerge();
  assert.equal(MERGED_NAME_READ({ written: "Maud Hale", alias: "Maud Hale", id: maud, name: "Maud" }), SAID);

  // Maud is a person: her skeleton, as by her own name, the clause on its first line.
  const look = await handleGraphLook(t.env, { name: "Maud Hale" });
  assert.ok(look.startsWith(`=== GRAPH SKELETON: Maud (person) ===${SAID}\n`), look);
  assert.equal(look, onFirstLine(await handleGraphLook(t.env, { name: "Maud" }), SAID));
  assert.match(look, /Observations: 1\n/);

  for (const depth of ["glance", "sit", "soak"]) {
    const bond = await handleBondEnter(t.env, { name: "Maud Hale", depth });
    assert.ok(bond.startsWith(`=== BOND: Maud ===${SAID}\n`), bond);
    assert.equal(bond, onFirstLine(await handleBondEnter(t.env, { name: "Maud", depth }), SAID), depth);
  }

  // The feelings toward either spelling, by the predicate weather_log always used; the read names Maud.
  assert.match(await handleWeatherLog(t.env, { person: "Maud Hale" }),
    /^## Relational State: Maud \(you asked for 'Maud Hale'; that name was merged into 'Maud'\)\n\n- #2 \*\*missing her\*\* [\s\S]*\n- #1 \*\*tender\*\* /);
  // Nothing was made or moved by reading.
  assert.deepEqual(await names(), ["Maud", "Silas"]);
});

test("a merged-away place or thing reads as the entity it went into, through graph_look's full read", async () => {
  const park = await entity("Millbrook Park", "place");
  const old = await entity("Millbrook", "place");
  await t.db.query(`INSERT INTO observations (entity_id, content, weight) VALUES ($1, 'Three squirrels.', 'medium')`, [old]);
  assert.equal((await mergeEntities(t.env, old, park, "self")).status, "merged");
  const said = " (you asked for 'Millbrook'; that name was merged into 'Millbrook Park')";
  const look = await handleGraphLook(t.env, { name: "Millbrook" });
  assert.ok(look.startsWith(`## Millbrook Park${said}\n**Type:** place`), look);
  assert.equal(look, onFirstLine(await handleGraphLook(t.env, { name: "Millbrook Park" }), said));
  assert.match(look, /- Three squirrels\./);
  // A spelling apart from case and spaces names the alias it matched.
  assert.ok((await handleGraphLook(t.env, { name: "millbrook" }))
    .startsWith("## Millbrook Park (you asked for 'millbrook'; 'Millbrook' was merged into 'Millbrook Park')\n"));
  // bond_enter reads people: a place it cannot reach, and the not-found says where the name went.
  assert.equal(await handleBondEnter(t.env, { name: "Millbrook" }),
    "No bond matched 'Millbrook'. (bond_enter reads from the people table; check spelling or use graph_look {mode: 'survey'} to inspect names.)" +
    " 'Millbrook' was merged into 'Millbrook Park'.");
  assert.equal(MERGED_NAME_WENT({ written: "Millbrook", alias: "Millbrook", id: park, name: "Millbrook Park" }),
    " 'Millbrook' was merged into 'Millbrook Park'.");
});

// ============================================================================
// The other lookups
// ============================================================================

test("graph_walk connections, graph_shape, episode_recall and mind_search follow the alias and say so", async () => {
  const { maud } = await grainsMerge();

  const walk = await handleGraphWalk(t.env, { view: "connections", name: "Maud Hale" });
  assert.ok(walk.startsWith(`=== GRAPH: Maud (person) — 1 relations ===${SAID}\n`), walk);
  assert.equal(walk, onFirstLine(await handleGraphWalk(t.env, { view: "connections", name: "Maud" }), SAID));

  // graph_shape acts on Maud for every action but a rename, and says so.
  assert.equal(await handleGraphShape(t.env, { action: "set_salience", entity_name: "Maud Hale", salience: "foundational" }),
    `Set Maud${SAID} salience to 'foundational' (was 'active')`);
  assert.equal(await handleGraphShape(t.env, { action: "edit", entity_name: "Maud Hale", new_context: "family" }),
    `Updated entity #${maud}${SAID}:\nprimary_context: default → family`);
  assert.ok((await handleGraphShape(t.env, { action: "close", entity_name: "Maud Hale", reason: "a test" }))
    .startsWith(`Closed Maud${SAID}. Its memories stay findable`));
  assert.ok((await handleGraphShape(t.env, { action: "reopen", entity_name: "Maud Hale" })).startsWith(`Reopened Maud${SAID}: `));
  assert.equal(await handleGraphShape(t.env, { action: "reopen", entity_name: "Maud Hale" }), `Maud${SAID} is not closed; nothing to reopen.`);
  assert.deepEqual(await all(`SELECT name, salience, primary_context FROM entities ORDER BY id`), [
    { name: "Maud", salience: "foundational", primary_context: "family" },
    { name: "Silas", salience: "active", primary_context: "default" },
  ]);

  // episode_recall person and place, each clause on the header line.
  const park = await entity("Millbrook Park", "place");
  const old = await entity("Millbrook", "place");
  assert.equal((await mergeEntities(t.env, old, park, "self")).status, "merged");
  await handleEpisodeRecord(t.env, { title: "Tea", when: "2026-10-04T16:00", tz: "Europe/London", where: "Millbrook Park", who: [{ name: "Maud" }] });
  const recalled = await handleEpisodeRecall(t.env, { person: "Maud Hale" });
  assert.match(recalled, /^=== HAPPENINGS WITH Maud \(1\) === \(you asked for 'Maud Hale'; that name was merged into 'Maud'\)\n- .*Tea/);
  assert.equal(recalled, onFirstLine(await handleEpisodeRecall(t.env, { person: "Maud" }), SAID));
  assert.ok((await handleEpisodeRecall(t.env, { person: "Maud Hale", place: "Millbrook" })).startsWith(
    `=== HAPPENINGS WITH Maud AT Millbrook Park (1) ===${SAID} (you asked for 'Millbrook'; that name was merged into 'Millbrook Park')\n`));

  // mind_search entity: Maud's memories, and the filter line says so.
  const byHale = await handleMindSearch(t.env, { query: "lamp", entity: "Maud Hale" });
  await settle();
  const byMaud = await handleMindSearch(t.env, { query: "lamp", entity: "Maud" });
  await settle();
  assert.match(byHale, /\*Filters: entity=Maud \(you asked for 'Maud Hale'; that name was merged into 'Maud'\)\*/);
  assert.match(byHale, /She kept the lamp on\./);
  assert.equal(byHale, byMaud.replace("*Filters: entity=Maud*", `*Filters: entity=Maud${SAID}*`));
});

test("GET /api/bonds/:name follows the alias before the prefix guess, with merged_name", async () => {
  await grainsMerge();
  const hale = await bondJson("Maud Hale");
  const own = await bondJson("Maud");
  assert.equal(hale.status, 200);
  assert.deepEqual(hale.body.merged_name, { asked_for: "Maud Hale", alias: "Maud Hale", merged_into: "Maud", merged_into_id: 1 });
  const { merged_name: _said, ...rest } = hale.body;
  assert.deepEqual(rest, own.body);
  assert.equal("merged_name" in own.body, false);
});

// ============================================================================
// Refused: a rename or a delete by the old name
// ============================================================================

test("a rename or a delete by the merged-away name is refused, and the not-found names where it went", async () => {
  const { maud } = await grainsMerge();
  const refused = MERGED_NAME_REFUSED({ written: "Maud Hale", alias: "Maud Hale", id: maud, name: "Maud" });
  assert.equal(refused, ": 'Maud Hale' was merged into 'Maud'. Nothing changed.");
  const removals = async () => (await one<{ n: number }>(`SELECT count(*)::int AS n FROM removals`)).n;
  const removedBefore = await removals();

  assert.equal(await handleGraphShape(t.env, { action: "edit", entity_name: "Maud Hale", new_name: "Maud V" }),
    "Entity not found: 'Maud Hale' was merged into 'Maud'. Nothing changed.");
  assert.equal(await handleGraphShape(t.env, { action: "edit", entity_name: "Maud Hale", new_name: "Maud V", new_type: "concept" }),
    "Entity not found: 'Maud Hale' was merged into 'Maud'. Nothing changed.");
  for (const confirm of [undefined, true]) {
    assert.equal(await handleMindDelete(t.env, { entity_name: "Maud Hale", confirm }),
      "Entity 'Maud Hale' not found: 'Maud Hale' was merged into 'Maud'. Nothing changed.");
  }
  assert.equal(await handleMindDelete(t.env, { entity_name: "maud hale", confirm: true }),
    "Entity 'maud hale' not found: 'Maud Hale' was merged into 'Maud'. Nothing changed.");

  // Maud is as she was: her name, her type, her memory, and no removal recorded.
  assert.deepEqual(await all(`SELECT name, entity_type FROM entities ORDER BY id`),
    [{ name: "Maud", entity_type: "person" }, { name: "Silas", entity_type: "person" }]);
  assert.equal((await one<{ n: number }>(`SELECT count(*)::int AS n FROM observations WHERE entity_id = $1`, [maud])).n, 1);
  assert.equal(await removals(), removedBefore);
  // By her own name, a rename is what it always was.
  assert.equal(await handleGraphShape(t.env, { action: "edit", entity_name: "Maud", new_name: "Maud Hale-Smith" }),
    `Updated entity #${maud}:\nname: Maud → Maud Hale-Smith`);
});

// ============================================================================
// A live entity wins
// ============================================================================

test("a live entity of the name always wins over the alias, and one spelled otherwise wins where it is found", async () => {
  await grainsMerge();
  // Made again under the old name some other way: it has the name.
  await entity("Maud Hale");
  assert.ok((await handleGraphLook(t.env, { name: "Maud Hale" })).startsWith("=== GRAPH SKELETON: Maud Hale (person) ===\n"));
  assert.ok((await handleBondEnter(t.env, { name: "Maud Hale" })).startsWith("=== BOND: Maud Hale ===\n"));
  assert.equal(await handleGraphWalk(t.env, { view: "connections", name: "Maud Hale" }), "Maud Hale (person) has 0 relations. Disconnected.");
  assert.equal(await handleGraphShape(t.env, { action: "set_salience", entity_name: "Maud Hale", salience: "background" }),
    "Set Maud Hale salience to 'background' (was 'active')");
  assert.equal(await handleWeatherLog(t.env, { person: "Maud Hale" }), "No relational state recorded for Maud Hale");
  // A delete by the name deletes that one, never Maud; then the alias reads again.
  assert.equal(await handleMindDelete(t.env, { entity_name: "Maud Hale" }), "Deleted entity 'Maud Hale' with 0 observations [embeddings cleaned]");
  assert.deepEqual(await names(), ["Maud", "Silas"]);
  assert.ok((await handleGraphLook(t.env, { name: "Maud Hale" })).startsWith(`=== GRAPH SKELETON: Maud (person) ===${SAID}\n`));

  // A live entity spelled otherwise, where person_entity_id finds it, wins too: the alias is not read.
  await entity("maud hale");
  assert.equal(await handleGraphLook(t.env, { name: "Maud Hale" }), "Entity 'Maud Hale' not found.");
  assert.ok((await handleBondEnter(t.env, { name: "Maud Hale" })).startsWith("=== BOND: maud hale ===\n"));
  assert.equal(await handleMindDelete(t.env, { entity_name: "Maud Hale" }), "Entity 'Maud Hale' not found");
  const search = await handleMindSearch(t.env, { query: "lamp", entity: "Maud Hale" });
  await settle();
  assert.match(search, /\*Filters: entity=Maud Hale\*/);
  assert.doesNotMatch(search, /you asked for/);
});

test("the alias is read before bond_enter's prefix guess: the merge is the mind's own word", async () => {
  await grainsMerge();
  await entity("Maud Halebrook");
  assert.ok((await handleBondEnter(t.env, { name: "Maud Hale" })).startsWith(`=== BOND: Maud ===${SAID}\n`));
  // A prefix that is no alias still guesses as before.
  assert.ok((await handleBondEnter(t.env, { name: "Maud Hal" })).startsWith("=== BOND: Maud Halebrook ===\n"));
  assert.equal((await bondJson("Maud Hale")).body.merged_name !== undefined, true);
  assert.equal(((await bondJson("Maud Hal")).body.person as { name: string }).name, "Maud Halebrook");
});

test("a name merged into a thing that is not a person never guesses a bond by prefix: the not-found says where it went", async () => {
  // 'Ash' merged into the concept 'Ash tree'; Ashley is a person whose name begins with the alias.
  const tree = await entity("Ash tree", "concept");
  const ash = await entity("Ash", "concept");
  await entity("Ashley");
  assert.equal((await mergeEntities(t.env, ash, tree, "self")).status, "merged");
  const went = MERGED_NAME_WENT({ written: "Ash", alias: "Ash", id: tree, name: "Ash tree" });
  assert.equal(went, " 'Ash' was merged into 'Ash tree'.");

  for (const depth of ["glance", "sit", "soak"]) {
    assert.equal(await handleBondEnter(t.env, { name: "Ash", depth }),
      "No bond matched 'Ash'. (bond_enter reads from the people table; check spelling or use graph_look {mode: 'survey'} to inspect names.)" + went,
      depth);
  }
  const bond = await bondJson("Ash");
  assert.deepEqual([bond.status, bond.body], [404, {
    error: "No bond matched 'Ash'",
    merged_name: { asked_for: "Ash", alias: "Ash", merged_into: "Ash tree", merged_into_id: tree },
  }]);

  // Ashley by her own name, and by a prefix that is no alias, as before.
  assert.ok((await handleBondEnter(t.env, { name: "Ashley" })).startsWith("=== BOND: Ashley ===\n"));
  assert.ok((await handleBondEnter(t.env, { name: "Ashl" })).startsWith("=== BOND: Ashley ===\n"));
  assert.equal(((await bondJson("Ashl")).body.person as { name: string }).name, "Ashley");
  assert.deepEqual(await names(), ["Ash tree", "Ashley"]);
});

// ============================================================================
// As it always read, without an alias
// ============================================================================

const NO_BOND = (name: string) => `No bond matched '${name}'. (bond_enter reads from the people table; check spelling or use graph_look {mode: 'survey'} to inspect names.)`;
/** What varies from run to run in a read: the day a memory was recorded. */
const steady = (text: string) => text
  .replace(/ \d{1,2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \(/g, " <date> (");

/**
 * Every covered lookup, by a name no live entity has and by one it has, for a
 * mind with no alias. The not-found texts are written out; the reads of Maud
 * carry no clause. The reads are returned, so that a second state can be shown
 * to read the same.
 */
async function withoutAlias(label: string): Promise<Record<string, string>> {
  const reads: Record<string, string> = {};
  for (const name of ["Maud Hale", "Maud", "Nobody"]) {
    reads[`look ${name}`] = await handleGraphLook(t.env, { name });
    reads[`walk ${name}`] = await handleGraphWalk(t.env, { view: "connections", name });
  }
  for (const name of ["Maud Hale", "Nobody"]) {
    assert.equal(reads[`look ${name}`], `Entity '${name}' not found.`, label);
    assert.equal(reads[`walk ${name}`], `No entity matched '${name}'.`, label);
  }
  // (edge lines end with the relation's id, r#N, since graph_shape relation_date)
  const noId = (s: string) => s.replace(/ r#\d+/g, "");
  assert.equal(noId(reads["look Maud"]),
    "=== GRAPH SKELETON: Maud (person) ===\n\nObservations: 1\nRelations (1):\n  → [loves] Silas\n\n" +
    'This is a person entity — graph_look shows structure only. For the felt read (warmth, relational state), use bond_enter({ name: "Maud" }).\n', label);
  assert.equal(noId(reads["walk Maud"]), "=== GRAPH: Maud (person) — 1 relations ===\n\n**loves** (1)\n  → Silas\n\n", label);

  for (const name of ["Maud Hale", "Maud", "Mau", "Nobody"]) {
    for (const depth of ["glance", "sit"]) reads[`bond ${name} ${depth}`] = await handleBondEnter(t.env, { name, depth });
  }
  for (const depth of ["glance", "sit"]) {
    assert.equal(reads[`bond Maud Hale ${depth}`], NO_BOND("Maud Hale"), label);
    assert.equal(reads[`bond Nobody ${depth}`], NO_BOND("Nobody"), label);
  }
  // 'Mau' is no name and no alias: the prefix guess finds Maud, as it did.
  assert.equal(reads["bond Mau glance"], reads["bond Maud glance"], label);
  assert.equal(reads["bond Mau sit"], reads["bond Maud sit"], label);
  assert.equal(reads["bond Maud glance"], [
    "=== BOND: Maud ===", "",
    "Warmth: unknown (last seen 1d ago)",
    "Feeling toward: tender (strong)",
    'Together: 1 happening, latest 4 Oct 2026 16:00 · with Maud: "Tea" [#1]', "",
    "(glance depth — call with depth='sit' for the room)"].join("\n"), label);
  assert.ok(reads["bond Maud sit"].startsWith("=== BOND: Maud ===\n\n**Warmth:** unknown — last seen 1d ago\n"), label);
  assert.match(reads["bond Maud sit"], /\*\*Recent \(1 observation\):\*\*\n· \(medium\) She kept the lamp on\./, label);

  for (const entityName of ["Maud Hale", "Maud"]) {
    reads[`search ${entityName}`] = steady(await handleMindSearch(t.env, { query: "lamp", entity: entityName }));
    await settle();
    reads[`recall ${entityName}`] = await handleEpisodeRecall(t.env, { person: entityName });
  }
  // The filter line is the filter as asked; with no entity of that name no memory matches, and it says so.
  assert.match(reads["search Maud Hale"], /\*Filters: entity=Maud Hale\*\n\nNo memory matches these filters\./, label);
  // The stored image (and its vector) is kept, and no search shows it.
  for (const entityName of ["Maud Hale", "Maud"]) assert.doesNotMatch(reads[`search ${entityName}`], /Images|the lamp\b(?! on)/, label);
  assert.doesNotMatch(reads["search Maud Hale"], /you asked for|She kept the lamp/, label);
  assert.match(reads["search Maud"], /\*\*Memories:\*\*\n\*Filters: entity=Maud\*\n\n\*\*\[observation\] Maud\*\* \(conversation\) · by at least <date> \(\d+\.\d%\)\nShe kept the lamp on\.\.\.\./, label);
  assert.doesNotMatch(reads["search Maud"], /you asked for/, label);
  assert.equal(reads["recall Maud Hale"], "No one named 'Maud Hale' to recall happenings with.", label);
  assert.equal(reads["recall Maud"], '=== HAPPENINGS WITH Maud (1) ===\n- 4 Oct 2026 16:00 · with Maud: "Tea" [#1]\n\n(episode_recall {event_id} opens one whole.)\n', label);

  // The rest.
  for (const action of ["set_salience", "close", "reopen"]) {
    assert.equal(await handleGraphShape(t.env, { action, entity_name: "Maud Hale", salience: "active", reason: "r" }), "Entity not found");
  }
  assert.equal(await handleGraphShape(t.env, { action: "edit", entity_name: "Maud Hale", new_name: "X" }), "Entity not found");
  assert.equal(await handleGraphShape(t.env, { action: "edit", entity_name: "Maud Hale", new_type: "concept" }), "Entity not found");
  assert.equal(await handleMindDelete(t.env, { entity_name: "Maud Hale" }), "Entity 'Maud Hale' not found");
  const bond = await bondJson("Maud Hale");
  assert.deepEqual([bond.status, bond.body], [404, { error: "No bond matched 'Maud Hale'" }]);
  assert.equal("merged_name" in (await bondJson("Maud")).body, false);
  return reads;
}

test("a mind with no alias reads what it always read: never merged, or merged before any alias was kept", async (context) => {
  // Both states read against the same second.
  context.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  // Never merged: Maud and Silas, a memory, an edge, a feeling, a stored image, a happening with Maud.
  const maud = await entity("Maud");
  await entity("Silas");
  const lamp = (await one<{ id: number }>(
    `INSERT INTO observations (entity_id, content, weight, added_at) VALUES ($1, 'She kept the lamp on.', 'medium', NOW() - interval '1 day') RETURNING id`,
    [maud])).id;
  await t.db.query(
    `INSERT INTO embeddings (id, source_type, source_id, embedding, content, metadata, embedding_model) VALUES ($1, 'observation', $2, $3, '', $4, '@cf/google/embeddinggemma-300m')`,
    [`obs-${maud}-${lamp}`, lamp, vec(0.1), JSON.stringify({ source: "observation", entity: "Maud", content: "She kept the lamp on." })]);
  await t.db.query(`INSERT INTO relations (from_entity, to_entity, relation_type) VALUES ('Maud', 'Silas', 'loves')`);
  await t.db.query(`INSERT INTO relational_state (person, feeling, intensity) VALUES ('Maud', 'tender', 'strong')`);
  const image = await one<{ id: number }>(`INSERT INTO images (path, description, weight, entity_id) VALUES ('a.jpg', 'the lamp', 'medium', $1) RETURNING id`, [maud]);
  // A stored image keeps its vector (the image feature is removed, its data kept); no read shows it.
  await vectorUpsert(dbOf(t.env), [{
    id: `img-${image.id}`, values: JSON.parse(vec(0.1)), model: WORKERS_EMBEDDING_MODEL,
    metadata: { source: "image", entity: "Maud", description: "the lamp" },
  }]);
  await handleEpisodeRecord(t.env, { title: "Tea", when: "2026-10-04T16:00", tz: "Europe/London", who: [{ name: "Maud" }] });
  assert.equal(await handleWeatherLog(t.env, { person: "Maud Hale" }), "No relational state recorded for Maud Hale");
  const never = await withoutAlias("never merged");
  assert.deepEqual(await names(), ["Maud", "Silas"]);

  // "Maud Hale" merged into Maud with no alias kept (a merge by hand before 0050): every read as before.
  const hale = await entity("Maud Hale");
  assert.equal((await mergeEntities(t.env, hale, maud, "self")).status, "merged");
  await t.db.exec(`DELETE FROM entity_aliases`);
  // The merge left no alias to read, so every read is what it was before it.
  assert.deepEqual(await withoutAlias("merged, no alias"), never);
  assert.equal(await handleWeatherLog(t.env, { person: "Maud Hale" }), "No relational state recorded for Maud Hale");
});
