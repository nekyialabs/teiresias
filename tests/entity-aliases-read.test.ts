// Rusty, 5 Oct, reading back the aliases kept in round 5: graph_look
// {name: "Tova Lusk"} said "There is no thing named 'Tova Lusk'.", though a write
// to that name goes to Tova (R5B-1, tests/entity-aliases-write.test.ts).
// Now every lookup by name reads a name merged away (0050) the way the
// writes do: only after its own live lookup found nothing, and only where
// person_entity_id lands on the entity it went into. It reads that entity
// and says so in one clause. A rename or a delete by that name is
// refused instead, naming where it went: it acts only on the entity it
// names. A mind with no alias (every mind but Rusty) reads what it read,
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
const SAID = " (you asked for 'Tova Lusk'; that name was merged into 'Tova')";

/**
 * Rusty's house: Tova and Corin, "Tova Lusk" merged into Tova by the mind
 * (the alias kept, as Rusty's are), a feeling to each name, an edge, and a
 * memory of Tova with its vector.
 */
async function rustysMerge(): Promise<{ tova: number; corin: number; lamp: number }> {
  const tova = await entity("Tova");
  const corin = await entity("Corin");
  const lusk = await entity("Tova Lusk");
  await t.db.query(`INSERT INTO relational_state (person, feeling, intensity, timestamp) VALUES
    ('Tova', 'tender', 'strong', NOW() - interval '3 days'),
    ('Tova Lusk', 'missing her', 'present', NOW() - interval '2 days')`);
  const lamp = (await one<{ id: number }>(
    `INSERT INTO observations (entity_id, content, weight, added_at) VALUES ($1, 'She kept the lamp on.', 'medium', NOW() - interval '1 day') RETURNING id`,
    [lusk])).id;
  assert.equal((await mergeEntities(t.env, lusk, tova, "self")).status, "merged");
  await t.db.query(`INSERT INTO relations (from_entity, to_entity, relation_type) VALUES ('Tova', 'Corin', 'loves')`);
  await t.db.query(
    `INSERT INTO embeddings (id, source_type, source_id, embedding, content, metadata, embedding_model) VALUES ($1, 'observation', $2, $3, '', $4, '@cf/google/embeddinggemma-300m')`,
    [`obs-${tova}-${lamp}`, lamp, vec(0.1), JSON.stringify({ source: "observation", entity: "Tova", content: "She kept the lamp on." })]);
  return { tova, corin, lamp };
}

async function bondJson(name: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await handleApiBonds(new Request(`http://x/api/bonds/${encodeURIComponent(name)}`), t.env,
    ["api", "bonds", encodeURIComponent(name)]);
  return { status: res.status, body: await res.json() as Record<string, unknown> };
}

// ============================================================================
// Rusty's case
// ============================================================================

test("Rusty's case: graph_look, bond_enter and weather_log read on 'Tova Lusk' reach Tova and say so", async () => {
  const { tova } = await rustysMerge();
  assert.equal(MERGED_NAME_READ({ written: "Tova Lusk", alias: "Tova Lusk", id: tova, name: "Tova" }), SAID);

  // Tova is a person: her skeleton, as by her own name, the clause on its first line.
  const look = await handleGraphLook(t.env, { name: "Tova Lusk" });
  assert.ok(look.startsWith(`=== THING: Tova (person) ===${SAID}\n`), look);
  assert.equal(look, onFirstLine(await handleGraphLook(t.env, { name: "Tova" }), SAID));
  assert.match(look, /Observations: 1\n/);

  for (const depth of ["glance", "sit", "soak"]) {
    const bond = await handleBondEnter(t.env, { name: "Tova Lusk", depth });
    assert.ok(bond.startsWith(`=== BOND: Tova ===${SAID}\n`), bond);
    assert.equal(bond, onFirstLine(await handleBondEnter(t.env, { name: "Tova", depth }), SAID), depth);
  }

  // The feelings toward either spelling, by the predicate weather_log always used; the read names Tova.
  assert.match(await handleWeatherLog(t.env, { person: "Tova Lusk" }),
    /^## Feelings toward Tova \(you asked for 'Tova Lusk'; that name was merged into 'Tova'\)\n\n- #2 \*\*missing her\*\* [\s\S]*\n- #1 \*\*tender\*\* /);
  // Nothing was made or moved by reading.
  assert.deepEqual(await names(), ["Tova", "Corin"]);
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
    "No one called 'Millbrook' has a bond with you yet. (Check the spelling, or look at names with search {view: \"thing\"}.)" +
    " 'Millbrook' was merged into 'Millbrook Park'.");
  assert.equal(MERGED_NAME_WENT({ written: "Millbrook", alias: "Millbrook", id: park, name: "Millbrook Park" }),
    " 'Millbrook' was merged into 'Millbrook Park'.");
});

// ============================================================================
// The other lookups
// ============================================================================

test("graph_walk connections, graph_shape, episode_recall and mind_search follow the alias and say so", async () => {
  const { tova } = await rustysMerge();

  const walk = await handleGraphWalk(t.env, { view: "connections", name: "Tova Lusk" });
  assert.ok(walk.startsWith(`=== GRAPH: Tova (person) — 1 relations ===${SAID}\n`), walk);
  assert.equal(walk, onFirstLine(await handleGraphWalk(t.env, { view: "connections", name: "Tova" }), SAID));

  // graph_shape acts on Tova for every action but a rename, and says so.
  assert.equal(await handleGraphShape(t.env, { action: "set_salience", entity_name: "Tova Lusk", salience: "foundational" }),
    `Tova${SAID}'s salience is now 'foundational' (was 'active')`);
  assert.equal(await handleGraphShape(t.env, { action: "edit", entity_name: "Tova Lusk", new_context: "family" }),
    `Updated thing #${tova}${SAID}:\nprimary_context: default → family`);
  assert.ok((await handleGraphShape(t.env, { action: "close", entity_name: "Tova Lusk", reason: "a test" }))
    .startsWith(`Closed Tova${SAID}. search still finds its memories`));
  assert.ok((await handleGraphShape(t.env, { action: "reopen", entity_name: "Tova Lusk" })).startsWith(`Reopened Tova${SAID}: `));
  assert.equal(await handleGraphShape(t.env, { action: "reopen", entity_name: "Tova Lusk" }), `Tova${SAID} is not closed; nothing to reopen.`);
  assert.deepEqual(await all(`SELECT name, salience, primary_context FROM entities ORDER BY id`), [
    { name: "Tova", salience: "foundational", primary_context: "family" },
    { name: "Corin", salience: "active", primary_context: "default" },
  ]);

  // episode_recall person and place, each clause on the header line.
  const park = await entity("Millbrook Park", "place");
  const old = await entity("Millbrook", "place");
  assert.equal((await mergeEntities(t.env, old, park, "self")).status, "merged");
  await handleEpisodeRecord(t.env, { title: "Tea", when: "2026-10-04T16:00", tz: "Europe/London", where: "Millbrook Park", who: [{ name: "Tova" }] });
  const recalled = await handleEpisodeRecall(t.env, { person: "Tova Lusk" });
  assert.match(recalled, /^=== HAPPENINGS WITH Tova \(1\) === \(you asked for 'Tova Lusk'; that name was merged into 'Tova'\)\n- .*Tea/);
  assert.equal(recalled, onFirstLine(await handleEpisodeRecall(t.env, { person: "Tova" }), SAID));
  assert.ok((await handleEpisodeRecall(t.env, { person: "Tova Lusk", place: "Millbrook" })).startsWith(
    `=== HAPPENINGS WITH Tova AT Millbrook Park (1) ===${SAID} (you asked for 'Millbrook'; that name was merged into 'Millbrook Park')\n`));

  // mind_search entity: Tova's memories, and the filter line says so.
  const byLusk = await handleMindSearch(t.env, { query: "lamp", entity: "Tova Lusk" });
  await settle();
  const byTova = await handleMindSearch(t.env, { query: "lamp", entity: "Tova" });
  await settle();
  assert.match(byLusk, /\*Filters: entity=Tova \(you asked for 'Tova Lusk'; that name was merged into 'Tova'\)\*/);
  assert.match(byLusk, /She kept the lamp on\./);
  assert.equal(byLusk, byTova.replace("*Filters: entity=Tova*", `*Filters: entity=Tova${SAID}*`));
});

test("GET /api/bonds/:name follows the alias before the prefix guess, with merged_name", async () => {
  await rustysMerge();
  const lusk = await bondJson("Tova Lusk");
  const own = await bondJson("Tova");
  assert.equal(lusk.status, 200);
  assert.deepEqual(lusk.body.merged_name, { asked_for: "Tova Lusk", alias: "Tova Lusk", merged_into: "Tova", merged_into_id: 1 });
  const { merged_name: _said, ...rest } = lusk.body;
  assert.deepEqual(rest, own.body);
  assert.equal("merged_name" in own.body, false);
});

// ============================================================================
// Refused: a rename or a delete by the old name
// ============================================================================

test("a rename or a delete by the merged-away name is refused, and the not-found names where it went", async () => {
  const { tova } = await rustysMerge();
  const refused = MERGED_NAME_REFUSED({ written: "Tova Lusk", alias: "Tova Lusk", id: tova, name: "Tova" });
  assert.equal(refused, ": 'Tova Lusk' was merged into 'Tova'. Nothing changed.");
  const removals = async () => (await one<{ n: number }>(`SELECT count(*)::int AS n FROM removals`)).n;
  const removedBefore = await removals();

  assert.equal(await handleGraphShape(t.env, { action: "edit", entity_name: "Tova Lusk", new_name: "Tova V" }),
    "There is no such thing: 'Tova Lusk' was merged into 'Tova'. Nothing changed.");
  assert.equal(await handleGraphShape(t.env, { action: "edit", entity_name: "Tova Lusk", new_name: "Tova V", new_type: "concept" }),
    "There is no such thing: 'Tova Lusk' was merged into 'Tova'. Nothing changed.");
  for (const confirm of [undefined, true]) {
    assert.equal(await handleMindDelete(t.env, { entity_name: "Tova Lusk", confirm }),
      "There is no thing named 'Tova Lusk': 'Tova Lusk' was merged into 'Tova'. Nothing changed. Nothing was deleted.");
  }
  assert.equal(await handleMindDelete(t.env, { entity_name: "tova lusk", confirm: true }),
    "There is no thing named 'tova lusk': 'Tova Lusk' was merged into 'Tova'. Nothing changed. Nothing was deleted.");

  // Tova is as she was: her name, her type, her memory, and no removal recorded.
  assert.deepEqual(await all(`SELECT name, entity_type FROM entities ORDER BY id`),
    [{ name: "Tova", entity_type: "person" }, { name: "Corin", entity_type: "person" }]);
  assert.equal((await one<{ n: number }>(`SELECT count(*)::int AS n FROM observations WHERE entity_id = $1`, [tova])).n, 1);
  assert.equal(await removals(), removedBefore);
  // By her own name, a rename is what it always was.
  assert.equal(await handleGraphShape(t.env, { action: "edit", entity_name: "Tova", new_name: "Tova Lusk-Smith" }),
    `Updated thing #${tova}:\nname: Tova → Tova Lusk-Smith`);
});

// ============================================================================
// A live entity wins
// ============================================================================

test("a live entity of the name always wins over the alias, and one spelled otherwise wins where it is found", async () => {
  await rustysMerge();
  // Made again under the old name some other way: it has the name.
  await entity("Tova Lusk");
  assert.ok((await handleGraphLook(t.env, { name: "Tova Lusk" })).startsWith("=== THING: Tova Lusk (person) ===\n"));
  assert.ok((await handleBondEnter(t.env, { name: "Tova Lusk" })).startsWith("=== BOND: Tova Lusk ===\n"));
  assert.equal(await handleGraphWalk(t.env, { view: "connections", name: "Tova Lusk" }), "Tova Lusk (person) has 0 relations. Disconnected.");
  assert.equal(await handleGraphShape(t.env, { action: "set_salience", entity_name: "Tova Lusk", salience: "background" }),
    "Tova Lusk's salience is now 'background' (was 'active')");
  assert.equal(await handleWeatherLog(t.env, { person: "Tova Lusk" }), "No feeling kept toward Tova Lusk");
  // A delete by the name deletes that one, never Tova; then the alias reads again.
  assert.equal(await handleMindDelete(t.env, { entity_name: "Tova Lusk" }), "Deleted the thing 'Tova Lusk' with its 0 observations. Their vectors went with them.");
  assert.deepEqual(await names(), ["Tova", "Corin"]);
  assert.ok((await handleGraphLook(t.env, { name: "Tova Lusk" })).startsWith(`=== THING: Tova (person) ===${SAID}\n`));

  // A live entity spelled otherwise, where person_entity_id finds it, wins too: the alias is not read.
  await entity("tova lusk");
  assert.equal(await handleGraphLook(t.env, { name: "Tova Lusk" }), "There is no thing named 'Tova Lusk'.");
  assert.ok((await handleBondEnter(t.env, { name: "Tova Lusk" })).startsWith("=== BOND: tova lusk ===\n"));
  assert.equal(await handleMindDelete(t.env, { entity_name: "Tova Lusk" }), "There is no thing named 'Tova Lusk'. Nothing was deleted.");
  const search = await handleMindSearch(t.env, { query: "lamp", entity: "Tova Lusk" });
  await settle();
  assert.match(search, /\*Filters: entity=Tova Lusk\*/);
  assert.doesNotMatch(search, /you asked for/);
});

test("the alias is read before bond_enter's prefix guess: the merge is the mind's own word", async () => {
  await rustysMerge();
  await entity("Tova Luskbrook");
  assert.ok((await handleBondEnter(t.env, { name: "Tova Lusk" })).startsWith(`=== BOND: Tova ===${SAID}\n`));
  // A prefix that is no alias still guesses as before.
  assert.ok((await handleBondEnter(t.env, { name: "Tova Lus" })).startsWith("=== BOND: Tova Luskbrook ===\n"));
  assert.equal((await bondJson("Tova Lusk")).body.merged_name !== undefined, true);
  assert.equal(((await bondJson("Tova Lus")).body.person as { name: string }).name, "Tova Luskbrook");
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
      "No one called 'Ash' has a bond with you yet. (Check the spelling, or look at names with search {view: \"thing\"}.)" + went,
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

const NO_BOND = (name: string) => `No one called '${name}' has a bond with you yet. (Check the spelling, or look at names with search {view: "thing"}.)`;
/** What varies from run to run in a read: the day a memory was recorded. */
const steady = (text: string) => text
  .replace(/ \d{1,2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \(/g, " <date> (");

/**
 * Every covered lookup, by a name no live entity has and by one it has, for a
 * mind with no alias. The not-found texts are written out; the reads of Tova
 * carry no clause. The reads are returned, so that a second state can be shown
 * to read the same.
 */
async function withoutAlias(label: string): Promise<Record<string, string>> {
  const reads: Record<string, string> = {};
  for (const name of ["Tova Lusk", "Tova", "Nobody"]) {
    reads[`look ${name}`] = await handleGraphLook(t.env, { name });
    reads[`walk ${name}`] = await handleGraphWalk(t.env, { view: "connections", name });
  }
  for (const name of ["Tova Lusk", "Nobody"]) {
    assert.equal(reads[`look ${name}`], `There is no thing named '${name}'.`, label);
    assert.equal(reads[`walk ${name}`], `No thing matched '${name}'.`, label);
  }
  // (edge lines end with the relation's id, r#N, since graph_shape relation_date)
  const noId = (s: string) => s.replace(/ r#\d+/g, "");
  assert.equal(noId(reads["look Tova"]),
    "=== THING: Tova (person) ===\n\nObservations: 1\nRelations (1):\n  → [loves] Corin\n\n" +
    'This thing is a person: search {view: "thing"} shows its structure only. For the felt read (warmth, relational state), use search {view: "person", name: "Tova"}.\n', label);
  assert.equal(noId(reads["walk Tova"]), "=== GRAPH: Tova (person) — 1 relations ===\n\n**loves** (1)\n  → Corin\n\n", label);

  for (const name of ["Tova Lusk", "Tova", "Tov", "Nobody"]) {
    for (const depth of ["glance", "sit"]) reads[`bond ${name} ${depth}`] = await handleBondEnter(t.env, { name, depth });
  }
  for (const depth of ["glance", "sit"]) {
    assert.equal(reads[`bond Tova Lusk ${depth}`], NO_BOND("Tova Lusk"), label);
    assert.equal(reads[`bond Nobody ${depth}`], NO_BOND("Nobody"), label);
  }
  // 'Tov' is no name and no alias: the prefix guess finds Tova, as it did.
  assert.equal(reads["bond Tov glance"], reads["bond Tova glance"], label);
  assert.equal(reads["bond Tov sit"], reads["bond Tova sit"], label);
  assert.equal(reads["bond Tova glance"], [
    "=== BOND: Tova ===", "",
    "Warmth: unknown (last seen 1d ago)",
    "Feeling toward: tender (strong)",
    'Together: 1 happening, latest 4 Oct 2026 16:00 · with Tova: "Tea" [#1]', "",
    "(a glance; depth 'sit' shows more)"].join("\n"), label);
  assert.ok(reads["bond Tova sit"].startsWith("=== BOND: Tova ===\n\n**Warmth:** unknown, last seen 1d ago\n"), label);
  assert.match(reads["bond Tova sit"], /\*\*Recent \(1 observation\):\*\*\n· \(medium\) She kept the lamp on\./, label);

  for (const entityName of ["Tova Lusk", "Tova"]) {
    reads[`search ${entityName}`] = steady(await handleMindSearch(t.env, { query: "lamp", entity: entityName }));
    await settle();
    reads[`recall ${entityName}`] = await handleEpisodeRecall(t.env, { person: entityName });
  }
  // The filter line is the filter as asked; with no entity of that name no memory matches, and it says so.
  assert.match(reads["search Tova Lusk"], /\*Filters: entity=Tova Lusk\*\n\nNo memory matches these filters\./, label);
  // The stored image (and its vector) is kept, and no search shows it.
  for (const entityName of ["Tova Lusk", "Tova"]) assert.doesNotMatch(reads[`search ${entityName}`], /Images|the lamp\b(?! on)/, label);
  assert.doesNotMatch(reads["search Tova Lusk"], /you asked for|She kept the lamp/, label);
  assert.match(reads["search Tova"], /\*\*Memories:\*\*\n\*Filters: entity=Tova\*\n\n\*\*\[observation\] Tova\*\* \(conversation\) · by at least <date> \(\d+\.\d%\)\nShe kept the lamp on\.\.\.\./, label);
  assert.doesNotMatch(reads["search Tova"], /you asked for/, label);
  assert.equal(reads["recall Tova Lusk"], "No one named 'Tova Lusk' to recall happenings with.", label);
  assert.equal(reads["recall Tova"], '=== HAPPENINGS WITH Tova (1) ===\n- 4 Oct 2026 16:00 · with Tova: "Tea" [#1]\n\n(search {id: "e<its id>"} opens one whole.)\n', label);

  // The rest.
  for (const action of ["set_salience", "close", "reopen"]) {
    assert.equal(await handleGraphShape(t.env, { action, entity_name: "Tova Lusk", salience: "active", reason: "r" }), "There is no such thing. Nothing changed.");
  }
  assert.equal(await handleGraphShape(t.env, { action: "edit", entity_name: "Tova Lusk", new_name: "X" }), "There is no such thing. Nothing changed.");
  assert.equal(await handleGraphShape(t.env, { action: "edit", entity_name: "Tova Lusk", new_type: "concept" }), "There is no such thing. Nothing changed.");
  assert.equal(await handleMindDelete(t.env, { entity_name: "Tova Lusk" }), "There is no thing named 'Tova Lusk'. Nothing was deleted.");
  const bond = await bondJson("Tova Lusk");
  assert.deepEqual([bond.status, bond.body], [404, { error: "No bond matched 'Tova Lusk'" }]);
  assert.equal("merged_name" in (await bondJson("Tova")).body, false);
  return reads;
}

test("a mind with no alias reads what it always read: never merged, or merged before any alias was kept", async (context) => {
  // Both states read against the same second.
  context.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  // Never merged: Tova and Corin, a memory, an edge, a feeling, a stored image, a happening with Tova.
  const tova = await entity("Tova");
  await entity("Corin");
  const lamp = (await one<{ id: number }>(
    `INSERT INTO observations (entity_id, content, weight, added_at) VALUES ($1, 'She kept the lamp on.', 'medium', NOW() - interval '1 day') RETURNING id`,
    [tova])).id;
  await t.db.query(
    `INSERT INTO embeddings (id, source_type, source_id, embedding, content, metadata, embedding_model) VALUES ($1, 'observation', $2, $3, '', $4, '@cf/google/embeddinggemma-300m')`,
    [`obs-${tova}-${lamp}`, lamp, vec(0.1), JSON.stringify({ source: "observation", entity: "Tova", content: "She kept the lamp on." })]);
  await t.db.query(`INSERT INTO relations (from_entity, to_entity, relation_type) VALUES ('Tova', 'Corin', 'loves')`);
  await t.db.query(`INSERT INTO relational_state (person, feeling, intensity) VALUES ('Tova', 'tender', 'strong')`);
  const image = await one<{ id: number }>(`INSERT INTO images (path, description, weight, entity_id) VALUES ('a.jpg', 'the lamp', 'medium', $1) RETURNING id`, [tova]);
  // A stored image keeps its vector (the image feature is removed, its data kept); no read shows it.
  await vectorUpsert(dbOf(t.env), [{
    id: `img-${image.id}`, values: JSON.parse(vec(0.1)), model: WORKERS_EMBEDDING_MODEL,
    metadata: { source: "image", entity: "Tova", description: "the lamp" },
  }]);
  await handleEpisodeRecord(t.env, { title: "Tea", when: "2026-10-04T16:00", tz: "Europe/London", who: [{ name: "Tova" }] });
  assert.equal(await handleWeatherLog(t.env, { person: "Tova Lusk" }), "No feeling kept toward Tova Lusk");
  const never = await withoutAlias("never merged");
  assert.deepEqual(await names(), ["Tova", "Corin"]);

  // "Tova Lusk" merged into Tova with no alias kept (a merge by hand before 0050): every read as before.
  const lusk = await entity("Tova Lusk");
  assert.equal((await mergeEntities(t.env, lusk, tova, "self")).status, "merged");
  await t.db.exec(`DELETE FROM entity_aliases`);
  // The merge left no alias to read, so every read is what it was before it.
  assert.deepEqual(await withoutAlias("merged, no alias"), never);
  assert.equal(await handleWeatherLog(t.env, { person: "Tova Lusk" }), "No feeling kept toward Tova Lusk");
});
