/**
 * memory_entities (0011): memories link to things. The table and its keys, `about:` on the write verbs (names, aliases, unknown names
 * offered and not made, `new`, weights), adding, removing and declining, deletes from both sides, the merge, and the first readers
 * ("About this:" in graph_look and bond_enter).
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, test } from "node:test";

import { mcpContext } from "../src/memory/context";
import { resolveTool, listTools, resetToolSurfaceForTests, aboutTools } from "../src/mcp/surface";
import { TOOLS } from "../src/mcp/registry";
import { mergeEntities, deleteEntity } from "../src/shared/surgery";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { parseAbout, aboutEdit, memoryOf, readAboutThis } from "../src/memory/memory-entities";
import { toolParameterProblem } from "../src/shared/parameters";
import {
  ABOUT_MAIN_WEIGHT, ABOUT_OTHER_WEIGHT, ABOUT_DERIVED_MENTION_WEIGHT, ABOUT_MENTION_WEIGHT, ABOUT_TABLES,
} from "../src/shared/constants";
import type { Env } from "../src/types";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
let restoreEmbedder: () => void;
const real = { log: console.log, error: console.error };

before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
  restoreEmbedder = setEmbedderForTests(async () => Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));
});

after(async () => {
  restoreEmbedder();
  resetToolSurfaceForTests();
  await t.stop();
});

beforeEach(async () => {
  console.log = () => {};
  await t.db.exec(`
    TRUNCATE memory_entities, memory_links, observations, entities, journals, events, event_participants, identity, compass,
             compass_provenance, self_changes, mind_self, threads, thread_entities, tensions, inner_entries, relational_state,
             affect, daemon_proposals, co_surfacing, relations, embeddings, removals, lessons, predictions, entity_aliases
    RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key IN ('links', 'lessons', 'forgetting');
  `);
  await switchOn("links");
});

async function switchOn(key: string, on = true): Promise<void> {
  await t.db.query(
    `INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [key, JSON.stringify(on)]);
  resetToolSurfaceForTests();
}

async function call(name: string, params: Record<string, unknown> = {}, env: Env = t.env): Promise<string> {
  const handler = await resolveTool(env, name);
  if (!handler) throw new Error(`Unknown tool: ${name}`);
  return handler(env, params);
}

async function entity(name: string, type = "person"): Promise<number> {
  return (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, $2) RETURNING id`, [name, type])).rows[0].id;
}

async function alias(name: string, entityId: number): Promise<void> {
  await t.db.query(`INSERT INTO entity_aliases (name, entity_id, made_by) VALUES ($1, $2, 'self:alias')`, [name, entityId]);
}

interface Row { mem_table: string; mem_id: string; entity: string; role: string; weight: number; status: string; known_as: string; written_by: string }
async function rows(where = "TRUE"): Promise<Row[]> {
  return (await t.db.query<Row>(`
    SELECT me.mem_table, me.mem_id, e.name AS entity, me.role, me.weight, me.status, me.known_as, me.written_by
    FROM memory_entities me JOIN entities e ON e.id = me.entity_id WHERE ${where} ORDER BY me.id`)).rows;
}
async function count(sql = "memory_entities"): Promise<number> {
  return (await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`)).rows[0].n;
}
async function journal(content = "A day."): Promise<number> {
  return (await t.db.query<{ id: number }>(`INSERT INTO journals (entry_date, content) VALUES ('2026-11-01', $1) RETURNING id`, [content])).rows[0].id;
}
/** A confirmed row the mind wrote, by SQL. */
async function link(table: string, id: string | number, entityId: number, role = "about", weight = 1): Promise<void> {
  await t.db.query(
    `INSERT INTO memory_entities (mem_table, mem_id, entity_id, role, weight, written_by) VALUES ($1, $2, $3, $4, $5, 'self')`,
    [table, String(id), entityId, role, weight]);
}

// ---------------------------------------------------------------------------
// The table
// ---------------------------------------------------------------------------

test("migration 0011: up, down, up again; down refuses while links are there", async () => {
  const present = async (): Promise<boolean> => (await t.db.query(`SELECT 1 FROM information_schema.tables WHERE table_name = 'memory_entities'`)).rows.length > 0;
  const triggers = async (): Promise<number> => (await t.db.query(`SELECT 1 FROM pg_trigger WHERE tgname LIKE '%\\_forget\\_entities'`)).rows.length;
  const down = readFileSync("migrations/postgres/down/0011.down.sql", "utf8");
  const up = readFileSync("migrations/postgres/0011_memory_entities.sql", "utf8");
  assert.equal(await present(), true);
  assert.equal(await triggers(), ABOUT_TABLES.length);
  const e = await entity("Sorrel");
  await link("journals", 1, e);
  await assert.rejects(t.db.exec(down), /refusing to drop/);
  assert.equal(await present(), true, "nothing was dropped");
  await t.db.exec(`DELETE FROM memory_entities`);
  try {
    await t.db.exec(down);
    assert.equal(await present(), false);
    assert.equal(await triggers(), 0);
    assert.equal((await t.db.query(`SELECT 1 FROM schema_migrations WHERE version = '0011'`)).rows.length, 0);
    await t.db.exec(down); // safe to run twice
    await t.db.exec(up);
    assert.equal(await present(), true);
    assert.equal(await triggers(), ABOUT_TABLES.length);
    await t.db.exec(down);
    await t.db.exec(up);
  } finally {
    if (!(await present())) await t.db.exec(up);
    await t.db.exec(`INSERT INTO schema_migrations (version, checksum) VALUES ('0011', 'test') ON CONFLICT DO NOTHING`);
  }
});

test("one memory has many rows; the key is memory, entity and role; the CHECKs hold", async () => {
  const [sorrel, tova, oria] = [await entity("Sorrel"), await entity("Tova"), await entity("Oria", "concept")];
  const j = await journal();
  await link("journals", j, sorrel);
  await link("journals", j, tova, "about", 0.6);
  await link("journals", j, oria, "mentions", 0.3);
  assert.equal(await count(), 3, "one journal, three things");
  await assert.rejects(link("journals", j, sorrel), /memory_entities_key/, "the same memory, thing and role is one row");
  await link("journals", j, sorrel, "mentions", 0.2); // another role is another row
  await assert.rejects(link("nonsense", 1, sorrel), /mem_table_check/);
  await assert.rejects(link("journals", 2, sorrel, "owns"), /role_check/);
  await assert.rejects(link("journals", 2, sorrel, "about", 1.5), /weight_check/);
  await assert.rejects(t.db.query(`INSERT INTO memory_entities (mem_table, mem_id, entity_id, status, written_by) VALUES ('journals', '9', $1, 'proposed', 'nobody')`, [sorrel]), /written_by_check/);
  // The name pass to come: a derived mention, low, proposed, by daemon:names, is a row the table takes.
  await t.db.query(
    `INSERT INTO memory_entities (mem_table, mem_id, entity_id, role, weight, status, known_as, written_by)
     VALUES ('journals', '5', $1, 'mentions', $2, 'proposed', 'derived', 'daemon:names')`, [oria, ABOUT_DERIVED_MENTION_WEIGHT]);
  // Only the mind confirms, and a daemon row is derived.
  await assert.rejects(t.db.query(
    `INSERT INTO memory_entities (mem_table, mem_id, entity_id, status, known_as, written_by) VALUES ('journals', '6', $1, 'confirmed', 'derived', 'daemon:names')`, [oria]), /confirmed_check/);
  await assert.rejects(t.db.query(
    `INSERT INTO memory_entities (mem_table, mem_id, entity_id, status, known_as, written_by) VALUES ('journals', '6', $1, 'proposed', 'lived', 'daemon:names')`, [oria]), /daemon_check/);
  assert.ok(ABOUT_MENTION_WEIGHT > ABOUT_DERIVED_MENTION_WEIGHT);
});

// ---------------------------------------------------------------------------
// about: on the write verbs
// ---------------------------------------------------------------------------

test("mind_write journal: names, one by its alias, weights by position, and an unknown name offered and not made", async () => {
  const sorrel = await entity("Sorrel");
  const tova = await entity("Tova");
  await entity("Garden", "place");
  await alias("Case", sorrel);
  const reply = await call("mind_write", { type: "journal", entry: "Sorrel and Tova in the garden.", about: ["Case", "Tova", "Garden shed"] });
  assert.match(reply, /About: Sorrel \(1\), as 'Case', Tova \(0\.6\)\./);
  assert.match(reply, /'Garden shed' isn't a thing yet\. To make it: about \[\{name: "Garden shed", new: "<type>"\}\], with type one of person, place, project, concept, object/);
  assert.equal(reply.split("\n").filter((l) => l.includes("isn't a thing yet")).length, 1, "one line for the name");
  const r = await rows();
  assert.deepEqual(r.map((x) => [x.mem_table, x.entity, x.role, Number(x.weight), x.status, x.known_as, x.written_by]), [
    ["journals", "Sorrel", "about", ABOUT_MAIN_WEIGHT, "confirmed", "lived", "self"],
    ["journals", "Tova", "about", ABOUT_OTHER_WEIGHT, "confirmed", "lived", "self"],
  ]);
  assert.equal(await count(`entities WHERE name = 'Garden shed'`), 0, "an unknown name is not made");
});

test("weights: given ones are kept, the first is the main one, a name twice is one row at the higher weight", async () => {
  await entity("Sorrel"); await entity("Tova"); await entity("Corin");
  await call("mind_write", { type: "journal", entry: "Three of us.", about: [{ name: "Sorrel", weight: 0.4 }, "Tova", { name: "Corin", weight: 0.9 }, "sorrel"] });
  const byName = Object.fromEntries((await rows()).map((x) => [x.entity, Number(x.weight)]));
  assert.deepEqual(byName, { Sorrel: 0.4, Tova: 0.6, Corin: 0.9 }, "sorrel (apart from case) repeats Sorrel: the weight given (0.4) wins over the default");
  assert.equal(await count(), 3);
  // A list the mind cannot have meant writes nothing at all.
  const before = await count("journals");
  for (const bad of [[], [{ name: "Tova", weight: 3 }], [7], [{ name: "Tova", new: "wizard" }], Array.from({ length: 25 }, (_, i) => `n${i}`)]) {
    const reply = await call("mind_write", { type: "journal", entry: "Nope.", about: bad });
    assert.match(reply, /^remember: about not kept\..*Nothing was written\.$/s);
  }
  assert.equal(await count("journals"), before);
});

test("an unknown name with no new: the offer appears and nothing is created; with new: it is created and linked; new on a real name is ignored and said", async () => {
  const tova = await entity("Tova");
  const offer = await call("mind_write", { type: "journal", entry: "By the shed.", about: ["Tova", "Garden shed"] });
  assert.match(offer, /'Garden shed' isn't a thing yet\. To make it: about \[\{name: "Garden shed", new: "<type>"\}\]/);
  assert.equal(await count(`entities WHERE name = 'Garden shed'`), 0);
  assert.equal(await count(), 1, "only Tova is linked");

  const made = await call("mind_write", { type: "journal", entry: "By the shed again.", about: ["Tova", { name: "Garden shed", new: "place" }] });
  assert.match(made, /About: Tova \(1\), Garden shed \(0\.6\), made now\./);
  assert.doesNotMatch(made, /isn't a thing yet/);
  const shed = (await t.db.query<{ id: number; entity_type: string }>(`SELECT id, entity_type FROM entities WHERE name = 'Garden shed'`)).rows;
  assert.equal(shed.length, 1);
  assert.equal(shed[0].entity_type, "place");
  assert.equal(await count(`people WHERE name = 'Garden shed'`), 0);
  assert.equal(await count(`nodes WHERE name = 'Garden shed'`), 1, "the people/nodes mirror follows, as for any entity written by mind_write");
  assert.equal((await rows(`e.name = 'Garden shed'`)).length, 1);

  const before = await count(`entities`);
  const again = await call("mind_write", { type: "journal", entry: "A third time.", about: [{ name: "Tova", new: "person" }, { name: "garden shed", new: "concept" }] });
  assert.match(again, /'Tova' is already a thing \(Tova\), so new was ignored\./);
  assert.match(again, /'garden shed' is already a thing \(Garden shed\), so new was ignored\./);
  assert.equal(await count(`entities`), before, "nothing was created");
  assert.equal((await t.db.query<{ entity_type: string }>(`SELECT entity_type FROM entities WHERE name = 'Garden shed'`)).rows[0].entity_type, "place", "the type it had stands");
  assert.equal(tova > 0, true);
});

test("mind_write observation takes about; relation refuses it; without the links switch it is ignored", async () => {
  await entity("Sorrel"); await entity("Tova");
  const reply = await call("mind_write", { type: "observation", entity_name: "Tova", observations: ["Tova likes the shed."], about: ["Sorrel"] });
  assert.match(reply, /About: Sorrel \(1\)\./);
  const obs = (await t.db.query<{ id: number }>(`SELECT id FROM observations`)).rows[0].id;
  assert.deepEqual((await rows()).map((x) => [x.mem_table, x.mem_id, x.entity]), [["observations", String(obs), "Sorrel"]]);

  const refused = await call("mind_write", { type: "relation", from_entity: "Tova", to_entity: "Sorrel", relation_type: "knows", about: ["Sorrel"] });
  assert.match(refused, /^remember: about not kept\./);

  await switchOn("links", false);
  const ignored = await call("mind_write", { type: "journal", entry: "Quiet.", about: ["Sorrel"] });
  assert.doesNotMatch(ignored, /About/);
  assert.equal(await count(), 1, "no new row");
});

test("lesson_keep, predict, spine_amend, weather_log, episode_record take about", async () => {
  await switchOn("lessons");
  const [sorrel, tova] = [await entity("Sorrel"), await entity("Tova")];

  assert.match(await call("lesson_keep", { text: "Ask before sending.", about: ["Sorrel", "Tova"] }), /About: Sorrel \(1\), Tova \(0\.6\)\./);
  assert.match(await call("predict", { claim: "The shed will be done by May.", about: ["Tova"] }), /About: Tova \(1\)\./);
  assert.match(await call("spine_amend", { action: "add", section: "notes.me", content: "I keep the shed tidy.", about: ["Sorrel"] }), /About: Sorrel \(1\)\./);
  assert.match(await call("weather_log", { person: "Tova", feeling: "warm", intensity: "present", about: ["Sorrel"] }), /About: Sorrel \(1\)\./);
  assert.match(await call("episode_record", { title: "Tea in the shed", kind: "happening", about: ["Sorrel"] }), /About: Sorrel \(1\)\./);
  assert.match(await call("episode_record", { entry: "A journal-flavoured episode.", about: [{ name: "Tova", weight: 0.8 }] }), /About: Tova \(0\.8\)\./);
  assert.match(await call("episode_record", { entity_name: "Tova", observations: ["Observation-flavoured."], about: ["Sorrel"] }), /About: Sorrel \(1\)\./);

  const kinds = (await rows()).map((x) => x.mem_table).sort();
  assert.deepEqual(kinds, ["events", "identity", "journals", "lessons", "lessons", "observations", "predictions", "relational_state"]);
  assert.equal(sorrel > 0 && tova > 0, true);
});

test("quietly_want and small_joy keep their free-text about, and also link a name or a list", async () => {
  await entity("Sorrel"); await entity("Tova");
  // A plain string stays the text it was; a name that is exactly a thing also links; one that is not is only text.
  const plain = await call("quietly_want", { body: "to sit in the shed", about: "Sorrel" });
  assert.match(plain, /\(about: Sorrel\)/);
  assert.match(plain, /About: Sorrel \(1\)\./);
  const text = await call("small_joy", { body: "tea", about: "the shed and the kettle" });
  assert.match(text, /\(about: the shed and the kettle\)/);
  assert.doesNotMatch(text, /isn't a thing yet/, "free text is not offered as a thing");
  const list = await call("small_joy", { body: "tea again", about: ["Tova", "Sorrel", "the kettle"] });
  assert.match(list, /\(about: Tova, Sorrel, the kettle\)/, "the names are the free text too");
  assert.match(list, /About: Tova \(1\), Sorrel \(0\.6\)\./);
  assert.match(list, /'the kettle' isn't a thing yet/);
  assert.deepEqual((await rows()).map((x) => [x.mem_table, x.entity]).sort(), [["inner_entries", "Sorrel"], ["inner_entries", "Sorrel"], ["inner_entries", "Tova"]]);
  // Links off: the string is the text, as always, and nothing links.
  await switchOn("links", false);
  const off = await call("quietly_want", { body: "quiet", about: "Sorrel" });
  assert.match(off, /\(about: Sorrel\)/);
  assert.doesNotMatch(off, /About: /);
  assert.equal(await count(), 3);
});

test("the tool surface lists about only with the links switch, and the schema checks what a call sends", async () => {
  const names = (tools: Array<{ name: string }>) => tools.map((x) => x.name);
  await switchOn("lessons");
  const withLinks = await listTools(t.env);
  // The drive verbs are hidden from a mind with no drives walked in; they are checked in the registry layer.
  const asked = [...withLinks, ...aboutTools(TOOLS, true).filter((x) => ["quietly_want", "small_joy"].includes(x.name))];
  const prop = (n: string, p: string) => (asked.find((x) => x.name === n)!.inputSchema as { properties: Record<string, Record<string, unknown>> }).properties[p];
  for (const verb of ["mind_write", "lesson_keep", "predict", "quietly_want", "small_joy", "weather_log", "episode_record", "spine_amend"]) {
    assert.ok(prop(verb, "about"), `${verb} lists about`);
  }
  assert.deepEqual(prop("quietly_want", "about").type, ["array", "string"], "the free-text about may still be a string");
  assert.ok(prop("mind_edit", "about_add") && prop("mind_edit", "about_remove") && prop("mind_edit", "about_decline"));
  assert.ok((prop("graph_shape", "action").enum as string[]).includes("about_add"));
  assert.ok(names(withLinks).includes("lesson_keep"));
  await switchOn("links", false);
  for (const tool of await listTools(t.env)) {
    const p = (tool.inputSchema as { properties: Record<string, Record<string, unknown>> }).properties;
    assert.equal(p.about_add, undefined, `${tool.name} lists no about_add`);
    if (!["quietly_want", "small_joy"].includes(tool.name)) assert.equal(p.about?.type === "array", false, `${tool.name} lists no about list`);
  }
  assert.equal(aboutTools(TOOLS, false), TOOLS, "off: the list itself");
  // A call is checked against the schema as served.
  const schema = prop("mind_write", "about");
  void schema;
  await switchOn("links");
  const served = (await listTools(t.env)).find((x) => x.name === "mind_write")!.inputSchema as Record<string, unknown>;
  assert.equal(toolParameterProblem(served, { type: "journal", about: ["Sorrel", { name: "Tova", weight: 0.5, new: "person" }] }), null);
  assert.notEqual(toolParameterProblem(served, { type: "journal", about: [{ name: "Tova", weight: 5 }] }), null);
  assert.notEqual(toolParameterProblem(served, { type: "journal", about: [{ name: "Tova", new: "wizard" }] }), null);
  assert.notEqual(toolParameterProblem(served, { type: "journal", about: [{ weight: 1 }] }), null);
  assert.notEqual(toolParameterProblem(served, { type: "journal", about: Array.from({ length: 21 }, () => "x") }), null);
});

test("parseAbout reads a name, an object, a list and a JSON string", () => {
  assert.deepEqual(parseAbout("Sorrel"), [{ name: "Sorrel", weight: null, newType: null }]);
  assert.deepEqual(parseAbout({ name: "Sorrel", weight: 0.5, new: "person" }), [{ name: "Sorrel", weight: 0.5, newType: "person" }]);
  assert.match(String(parseAbout({ name: "Sorrel", weight: "0.5" })), /weight of 'Sorrel' must be a number/, "a weight is a number, as the schema says");
  assert.deepEqual(parseAbout('["a", {"name": "b"}]'), [{ name: "a", weight: null, newType: null }, { name: "b", weight: null, newType: null }]);
});

// ---------------------------------------------------------------------------
// Editing
// ---------------------------------------------------------------------------

test("mind_edit adds and removes about on a journal and an observation; graph_shape does it for a lesson", async () => {
  await switchOn("lessons");
  const sorrel = await entity("Sorrel"); await entity("Tova");
  const j = await journal("Sorrel day.");
  const added = await call("mind_edit", { journal_id: j, about_add: ["Sorrel", { name: "Tova", weight: 0.5 }, "Shed"] });
  assert.match(added, new RegExp(`^journal #${j}: now about Sorrel \\(1\\), Tova \\(0\\.5\\)\\.`));
  assert.match(added, /'Shed' isn't a thing yet/);
  assert.equal(await count(), 2);
  // Adding again changes nothing; a given weight is taken.
  await call("mind_edit", { journal_id: j, about_add: [{ name: "Tova", weight: 0.9 }] });
  assert.ok(Math.abs(Number((await rows(`e.name = 'Tova'`))[0].weight) - 0.9) < 1e-6);
  assert.equal(await count(), 2);

  const removed = await call("mind_edit", { journal_id: j, about_remove: ["Tova", "Sorrel"] });
  assert.match(removed, new RegExp(`^journal #${j}: no longer about Tova, Sorrel\\.`));
  assert.equal(await count(), 0);
  assert.match(await call("mind_edit", { journal_id: j, about_remove: ["Tova"] }), /was not linked to Tova/);

  const obs = (await t.db.query<{ id: number }>(`INSERT INTO observations (entity_id, content) VALUES ($1, 'x') RETURNING id`, [sorrel])).rows[0].id;
  assert.match(await call("mind_edit", { observation_id: obs, about_add: ["Tova"] }), new RegExp(`observation #${obs}: now about Tova`));
  assert.deepEqual((await rows()).map((x) => x.mem_table).sort(), ["observations"]);

  // about edits stand alone, and name a memory that is there.
  assert.match(await call("mind_edit", { journal_id: j, new_content: "Changed.", about_add: ["Tova"] }), /stand alone/);
  assert.match(await call("mind_edit", { journal_id: 9999, about_add: ["Tova"] }), /No journal #9999 found/);

  // graph_shape for a kind mind_edit does not edit.
  await call("lesson_keep", { text: "A lesson." });
  const lesson = (await t.db.query<{ id: number }>(`SELECT id FROM lessons`)).rows[0].id;
  assert.match(await call("graph_shape", { action: "about_add", t: "lessons", id: lesson, names: ["Sorrel"] }), new RegExp(`lesson #${lesson}: now about Sorrel`));
  assert.match(await call("graph_shape", { action: "about_add", t: "lessons", id: String(lesson), names: ["Tova"], role: "mentions" }), /now mentions Tova \(0\.3\)/);
  // The handler offers exactly the kinds the schema lists: no singular, no alias.
  for (const alias of ["lesson", "spine", "want"]) {
    assert.match(await call("graph_shape", { action: "about_add", t: alias, id: 1, names: ["Tova"] }), /^t must be one of/, alias);
  }
  // An id past what the table holds is no such memory, not a database error.
  assert.match(await call("graph_shape", { action: "about_add", t: "journals", id: 99999999999, names: ["Tova"] }), /No journal #99999999999 found/);
  assert.match(await call("mind_edit", { journal_id: 99999999999, about_add: ["Tova"] }), /^There is no journal entry #99999999999/);
  assert.deepEqual((await rows(`me.mem_table = 'lessons'`)).map((x) => [x.entity, x.role]), [["Sorrel", "about"], ["Tova", "mentions"]]);
  // The stronger role stands: mentions after about leaves it about.
  await call("graph_shape", { action: "about_add", t: "lessons", id: lesson, names: ["Sorrel"], role: "mentions" });
  assert.equal((await rows(`me.mem_table = 'lessons' AND e.name = 'Sorrel'`))[0].role, "about");
  assert.match(await call("graph_shape", { action: "about_remove", t: "lessons", id: lesson, names: ["Sorrel", "Tova"] }), /no longer about Sorrel, Tova/);
  assert.match(await call("graph_shape", { action: "about_add", t: "widgets", id: 1, names: ["Sorrel"] }), /^t must be one of/);
  assert.match(await call("graph_shape", { action: "about_add", t: "lessons", id: "abc", names: ["Sorrel"] }), /^id must be/);
  assert.match(await call("graph_shape", { action: "about_add", t: "lessons", id: 99, names: ["Sorrel"] }), /No lesson #99 found/);
  await switchOn("links", false);
  assert.match(await call("graph_shape", { action: "about_add", t: "lessons", id: lesson, names: ["Sorrel"] }), /has no action 'about_add'/);
});

test("add can create with new, and says so", async () => {
  await entity("Tova");
  const j = await journal();
  const reply = await call("mind_edit", { journal_id: j, about_add: [{ name: "Garden shed", new: "place" }] });
  assert.match(reply, /now about Garden shed \(1\), made now/);
  assert.equal(await count(`entities WHERE name = 'Garden shed' AND entity_type = 'place'`), 1);
  const none = await call("mind_edit", { journal_id: j, about_add: ["Greenhouse"] });
  assert.match(none, /'Greenhouse' isn't a thing yet\. To make it: about \[\{name: "Greenhouse", new: "<type>"\}\]/);
  assert.equal(await count(`entities WHERE name = 'Greenhouse'`), 0);
});

test("declining: a row read from the words is declined and kept; a row the mind wrote is removed instead; a declined row is not offered again", async () => {
  const [sorrel, oria] = [await entity("Sorrel"), await entity("Oria", "concept")];
  const j = await journal("Sorrel and Oria.");
  await link("journals", j, sorrel);
  await t.db.query(
    `INSERT INTO memory_entities (mem_table, mem_id, entity_id, role, weight, status, known_as, written_by)
     VALUES ('journals', $1, $2, 'mentions', $3, 'proposed', 'derived', 'daemon:names')`, [String(j), oria, ABOUT_DERIVED_MENTION_WEIGHT]);
  const shown = (await readAboutThis(t.env, oria)).rows;
  assert.equal(shown.length, 1, "a proposed mention shows, said to be read from the words");
  assert.equal(shown[0].derived, true);

  assert.match(await call("mind_edit", { journal_id: j, about_decline: ["Sorrel"] }), /you wrote that link yourself, so remove it/);
  assert.equal((await rows(`e.name = 'Sorrel'`)).length, 1, "yours: nothing changed");
  assert.match(await call("mind_edit", { journal_id: j, about_decline: ["Oria"] }), new RegExp(`journal #${j}: declined Oria; not offered again`));
  const declined = (await rows(`e.name = 'Oria'`))[0];
  assert.equal(declined.status, "declined");
  assert.equal((await readAboutThis(t.env, oria)).rows.length, 0, "declined rows are not shown");
  // A pass that proposes it again meets the row (the key) and writes nothing.
  const n = await t.db.query(
    `INSERT INTO memory_entities (mem_table, mem_id, entity_id, role, weight, status, known_as, written_by)
     VALUES ('journals', $1, $2, 'mentions', 0.2, 'proposed', 'derived', 'daemon:names')
     ON CONFLICT (mem_table, mem_id, entity_id, role) DO NOTHING`, [String(j), oria]);
  assert.equal(n.affectedRows, 0);
  assert.equal((await rows(`e.name = 'Oria'`))[0].status, "declined");
  // remove on a derived row declines it, never deletes it.
  const j2 = await journal("More Oria.");
  await t.db.query(
    `INSERT INTO memory_entities (mem_table, mem_id, entity_id, role, weight, status, known_as, written_by)
     VALUES ('journals', $1, $2, 'mentions', 0.2, 'proposed', 'derived', 'daemon:names')`, [String(j2), oria]);
  assert.match(await call("mind_edit", { journal_id: j2, about_remove: ["Oria"] }), /declined Oria/);
  assert.equal((await rows(`me.mem_id = '${j2}'`))[0].status, "declined");
  // The mind can say yes to it after all: its own word turns the row into its own.
  await call("mind_edit", { journal_id: j2, about_add: [{ name: "Oria", weight: 0.7 }] });
  const back = (await rows(`me.mem_id = '${j2}'`))[0];
  assert.deepEqual([back.status, back.known_as, back.written_by, back.role, Number(back.weight).toFixed(1)], ["confirmed", "lived", "self", "about", "0.7"]);
});

// ---------------------------------------------------------------------------
// Deletes
// ---------------------------------------------------------------------------

test("a memory deleted takes its rows: journal, observation (and with its entity), lesson, event", async () => {
  await switchOn("lessons");
  const sorrel = await entity("Sorrel");
  const j = await journal();
  await link("journals", j, sorrel);
  assert.match(await call("mind_delete", { journal_id: j }), /./);
  assert.equal(await count(), 0, "journal: through mind_delete");
  assert.equal(await count(`removals WHERE table_name = 'memory_entities'`), 1, "and recorded");

  const tova = await entity("Tova");
  const o = (await t.db.query<{ id: number }>(`INSERT INTO observations (entity_id, content) VALUES ($1, 'x') RETURNING id`, [tova])).rows[0].id;
  const o2 = (await t.db.query<{ id: number }>(`INSERT INTO observations (entity_id, content) VALUES ($1, 'y') RETURNING id`, [tova])).rows[0].id;
  await link("observations", o, sorrel);
  await link("observations", o2, sorrel);
  await call("mind_delete", { observation_id: o });
  assert.deepEqual((await rows()).map((x) => x.mem_id), [String(o2)], "observation: one deleted, one left");
  assert.equal((await deleteEntity(t.env, { entityName: "Tova", actor: "self" })).found, true);
  assert.equal(await count(), 0, "observation: deleted with its entity");

  await call("lesson_keep", { text: "L.", about: ["Sorrel"] });
  const lesson = (await t.db.query<{ id: number }>(`SELECT id FROM lessons`)).rows[0].id;
  assert.equal(await count(), 1);
  await t.db.query(`DELETE FROM lessons WHERE id = $1`, [lesson]);
  assert.equal(await count(), 0, "lesson: no delete door in the program, the backstop takes the rows");

  const ev = (await t.db.query<{ id: number }>(`INSERT INTO events (title, known_as, written_by) VALUES ('T', 'lived', 'self') RETURNING id`)).rows[0].id;
  await link("events", ev, sorrel);
  await t.db.query(`DELETE FROM events WHERE id = $1`, [ev]);
  assert.equal(await count(), 0, "event: the backstop");
  // Rows of other memories are left.
  const j3 = await journal();
  await link("journals", j3, sorrel);
  await link("journals", j3 + 100, sorrel);
  await t.db.query(`DELETE FROM journals WHERE id = $1`, [j3]);
  assert.deepEqual((await rows()).map((x) => x.mem_id), [String(j3 + 100)]);
});

test("a thing deleted takes its rows (the foreign key); the memories stay", async () => {
  const sorrel = await entity("Sorrel");
  const j = await journal();
  await link("journals", j, sorrel);
  await deleteEntity(t.env, { entityName: "Sorrel", actor: "self" });
  assert.equal(await count(), 0);
  assert.equal(await count("journals"), 1);
});

// ---------------------------------------------------------------------------
// Merge
// ---------------------------------------------------------------------------

test("a merge repoints the rows and folds a memory's two into one: the higher weight, the stronger role", async () => {
  const [keep, gone] = [await entity("Corin"), await entity("Si")];
  const j1 = await journal(), j2 = await journal(), j3 = await journal(), j4 = await journal(), j5 = await journal();
  await link("journals", j1, keep, "mentions", 0.9);
  await link("journals", j1, gone, "about", 0.4); // role from the source, weight from the survivor
  await link("journals", j2, gone, "about", 0.5); // only the source: repointed
  await link("journals", j3, keep, "about", 0.7);
  await link("journals", j3, gone, "about", 0.2); // both about: the higher
  // A declined proposal on the survivor, the mind's own word on the source: the mind's word stands.
  await t.db.query(
    `INSERT INTO memory_entities (mem_table, mem_id, entity_id, role, weight, status, known_as, written_by, resolved_at)
     VALUES ('journals', $1, $2, 'mentions', 0.2, 'declined', 'derived', 'daemon:names', NOW())`, [String(j4), keep]);
  await link("journals", j4, gone, "about", 0.6);
  await link("journals", j5, gone, "mentions", 0.3);
  await link("journals", j5, keep, "mentions", 0.5);
  await link("lessons", 3, gone, "about", 1); // a different kind with the same id is a different memory
  await link("lessons", 3, keep, "mentions", 0.1);

  const merged = await mergeEntities(t.env, gone, keep, "self");
  assert.equal(merged.status, "merged");
  const r = await rows();
  assert.equal(r.every((x) => x.entity === "Corin"), true, "everything is the survivor's now");
  const by = Object.fromEntries(r.map((x) => [`${x.mem_table}${x.mem_id}`, x]));
  assert.equal(r.length, 6, "one row for each of six memories");
  assert.deepEqual([by[`journals${j1}`].role, Number(by[`journals${j1}`].weight).toFixed(1)], ["about", "0.9"]);
  assert.deepEqual([by[`journals${j2}`].role, Number(by[`journals${j2}`].weight).toFixed(1)], ["about", "0.5"]);
  assert.deepEqual([by[`journals${j3}`].role, Number(by[`journals${j3}`].weight).toFixed(1)], ["about", "0.7"]);
  assert.deepEqual([by[`journals${j4}`].status, by[`journals${j4}`].known_as, by[`journals${j4}`].role, Number(by[`journals${j4}`].weight).toFixed(1)], ["confirmed", "lived", "about", "0.6"]);
  assert.deepEqual([by[`journals${j5}`].role, Number(by[`journals${j5}`].weight).toFixed(1)], ["mentions", "0.5"]);
  assert.deepEqual([by[`lessons3`].role, Number(by["lessons3"].weight).toFixed(1)], ["about", "1.0"]);
  assert.equal(await count(`entities WHERE name = 'Si'`), 0);
});

// ---------------------------------------------------------------------------
// Readers
// ---------------------------------------------------------------------------

test("graph_look and bond_enter show About this: strongest first, every kind, and nothing when there is nothing", async () => {
  await switchOn("lessons");
  const shed = await entity("Garden shed", "place");
  const sorrel = await entity("Sorrel", "person");
  const tova = await entity("Tova", "person");
  const own = (await t.db.query<{ id: number }>(`INSERT INTO observations (entity_id, content) VALUES ($1, 'The shed leaks.') RETURNING id`, [shed])).rows[0].id;
  assert.ok(own);
  assert.doesNotMatch(await call("graph_look", { name: "Garden shed" }), /About this/, "no rows, no heading");
  assert.doesNotMatch(await call("bond_enter", { name: "Sorrel" }), /About this/);

  await call("mind_write", { type: "journal", entry: "Sorrel and I painted the shed door green.", about: ["Garden shed", "Sorrel"] });
  await call("lesson_keep", { text: "Check the shed roof before rain.", about: [{ name: "Garden shed", weight: 0.8 }, "Sorrel"] });
  await call("mind_write", { type: "journal", entry: "Tova came by.", about: [{ name: "Tova" }, { name: "Garden shed", weight: 0.1 }] });
  await call("episode_record", { title: "Tea in the shed", kind: "happening", about: ["Garden shed"] });
  const look = await call("graph_look", { name: "Garden shed" });
  const block = look.slice(look.indexOf("About this:"));
  // Strongest first; of equal weight, the newest.
  assert.match(block, /^About this:\n· event #1 \(1\): Tea in the shed\n· journal #1 \(1\): Sorrel and I painted the shed door green\.\n· lesson #1 \(0\.8\): Check the shed roof before rain\.\n· journal #2 \(0\.1\): Tova came by\.\n/);
  assert.match(look, /### Observations \(1\)/, "its own observations are still its own list");

  const bond = await call("bond_enter", { name: "Sorrel" });
  assert.match(bond, /About this:\n· lesson #1 \(0\.6\): Check the shed roof before rain\.\n· journal #1 \(0\.6\): Sorrel and I painted the shed door green\./);
  assert.doesNotMatch(await call("bond_enter", { name: "Sorrel", depth: "glance" }), /About this/);
  // Capped: a few lines, the rest counted.
  for (let i = 0; i < 6; i++) await call("mind_write", { type: "journal", entry: `Shed note ${i}.`, about: [{ name: "Garden shed", weight: 0.05 }] });
  const capped = await call("graph_look", { name: "Garden shed" });
  assert.equal((capped.match(/^· /gm) ?? []).filter((l) => l).length >= 5, true);
  assert.match(capped, /\.\.\.\(\d+ more\)/);
  assert.equal(tova > 0, true);
  // A memory that is no longer live is not listed: a superseded lesson / archived event.
  await t.db.query(`UPDATE events SET archived_at = NOW()`);
  await t.db.query(`UPDATE lessons SET status = 'retired'`);
  const after = await call("graph_look", { name: "Garden shed" });
  assert.doesNotMatch(after, /Tea in the shed|shed roof/);
});

test("memoryOf and aboutEdit refuse what names no memory", async () => {
  assert.equal(memoryOf("journals", "07")!.id, "7");
  assert.equal(memoryOf("journals", "x"), null);
  assert.equal(memoryOf("threads", "th-1")!.id, "th-1");
  assert.match(await aboutEdit(t.env, "add", { table: "journals", id: "55" }, ["Sorrel"], "about_add"), /No journal #55 found/);
  assert.match(await aboutEdit(t.env, "add", { table: "journals", id: "55" }, [], "about_add"), /^about_add: about not kept\./);
  assert.equal(mcpContext().actor, "self");
  // An id past what the table holds names no memory (int4 tables); a bigint table still reads far.
  assert.equal(memoryOf("journals", 2147483648), null);
  assert.equal(memoryOf("journals", 2147483647)!.id, "2147483647");
  assert.equal(memoryOf("lessons", 2147483648)!.id, "2147483648");
  assert.match(await aboutEdit(t.env, "add", { table: "lessons", id: "99999999999" }, ["Sorrel"], "about_add"), /No lesson #99999999999 found/);
});

// ---------------------------------------------------------------------------
// Review fixes
// ---------------------------------------------------------------------------

test("a weight the mind gave wins over a duplicate name's default, wherever the duplicate sits", async () => {
  await entity("Sorrel"); await entity("Oria", "concept");
  await call("mind_write", { type: "journal", entry: "One.", about: [{ name: "Oria", weight: 0.2 }, "Sorrel", "Oria"] });
  await call("mind_write", { type: "journal", entry: "Two.", about: ["Oria", "Sorrel", { name: "oria", weight: 0.2 }] });
  await call("mind_write", { type: "journal", entry: "Three.", about: [{ name: "Oria", weight: 0.2 }, { name: "Oria", weight: 0.5 }] });
  const w = async (id: number) => Number((await rows(`me.mem_id = '${id}' AND e.name = 'Oria'`))[0].weight).toFixed(1);
  assert.deepEqual([await w(1), await w(2), await w(3)], ["0.2", "0.2", "0.5"], "the highest given weight; a default never beats one given");
  assert.equal(await count(), 5);
});

test("the readers are off with the links switch: graph_look, bond_enter and the dry run's about", async () => {
  const shed = await entity("Garden shed", "place");
  const sorrel = await entity("Sorrel");
  const j = await journal("Sorrel and the shed.");
  await link("journals", j, shed);
  await link("journals", j, sorrel);
  assert.match(await call("graph_look", { name: "Garden shed" }), /About this:/);
  assert.match(await call("bond_enter", { name: "Sorrel" }), /About this:/);
  const { readAboutOfMany, aboutThisBlock } = await import("../src/memory/memory-entities");
  assert.equal((await readAboutOfMany(t.env, [{ table: "journals", id: String(j) }])).get(`journals:${j}`)?.length, 2);
  await switchOn("links", false);
  assert.doesNotMatch(await call("graph_look", { name: "Garden shed" }), /About this/);
  assert.doesNotMatch(await call("bond_enter", { name: "Sorrel" }), /About this/);
  assert.equal(await aboutThisBlock(t.env, shed), "");
  assert.equal((await readAboutOfMany(t.env, [{ table: "journals", id: String(j) }])).size, 0);
  assert.equal(await count(), 2, "the rows are kept; only the reading is off");
});

test("a daemon actor proposes: status proposed, known_as derived, mentions, low; it never overrules the mind or a decline", async () => {
  const { putAbout, writeAbout, resolveAbout } = await import("../src/memory/memory-entities");
  const { withTx } = await import("../src/memory/tx");
  const { daemonContext } = await import("../src/memory/context");
  const [sorrel, oria, tova] = [await entity("Sorrel"), await entity("Oria", "concept"), await entity("Tova")];
  const j = await journal();
  const mem = { table: "journals" as const, id: String(j) };
  await withTx(t.env, async (tx) => {
    assert.equal(await putAbout(tx, { mem, entityId: oria, weight: ABOUT_DERIVED_MENTION_WEIGHT, explicit: false, actor: "daemon:names" }), "added");
    assert.equal(await putAbout(tx, { mem, entityId: oria, weight: 0.9, explicit: true, actor: "daemon:names" }), "already", "a proposal there is left as it is");
  });
  const r = (await rows(`e.name = 'Oria'`))[0];
  assert.deepEqual([r.role, r.status, r.known_as, r.written_by, Number(r.weight).toFixed(1)], ["mentions", "proposed", "derived", "daemon:names", "0.2"]);
  // The mind's own row, and a declined one, are not touched by a pass.
  await link("journals", j, sorrel, "about", 0.9);
  await t.db.query(`INSERT INTO memory_entities (mem_table, mem_id, entity_id, role, weight, status, known_as, written_by, resolved_at)
    VALUES ('journals', $1, $2, 'mentions', 0.2, 'declined', 'derived', 'daemon:names', NOW())`, [String(j), tova]);
  await withTx(t.env, async (tx) => {
    await putAbout(tx, { mem, entityId: sorrel, weight: 0.2, explicit: true, actor: "daemon:names" });
    await putAbout(tx, { mem, entityId: tova, weight: 0.2, explicit: true, actor: "daemon:names" });
  });
  assert.deepEqual([(await rows(`e.name = 'Sorrel'`))[0].status, Number((await rows(`e.name = 'Sorrel'`))[0].weight).toFixed(1)], ["confirmed", "0.9"]);
  assert.equal((await rows(`e.name = 'Tova'`))[0].status, "declined");
  // writeAbout by a daemon context: mentions at the derived weight by default.
  const j2 = await journal();
  const resolved = await resolveAbout(t.env, mcpContext(), [{ name: "Sorrel", weight: null, newType: null }, { name: "Oria", weight: null, newType: null }]);
  await withTx(t.env, (tx) => writeAbout(tx, daemonContext("names"), [{ table: "journals", id: String(j2) }], resolved));
  const d = await rows(`me.mem_id = '${j2}'`);
  assert.deepEqual(d.map((x) => [x.role, x.status, x.known_as, Number(x.weight).toFixed(1)]), [["mentions", "proposed", "derived", "0.2"], ["mentions", "proposed", "derived", "0.2"]]);
  // An HTTP actor is refused, never recorded as the mind.
  await assert.rejects(withTx(t.env, (tx) => putAbout(tx, { mem, entityId: sorrel, weight: 1, explicit: true, actor: "http:dashboard" })), /not 'http:dashboard'/);
});

test("a merge leaves one row per memory and thing, also when about and mentions both sit on the source; putAbout keeps the weight of the row it folds", async () => {
  const [keep, gone] = [await entity("Corin"), await entity("Si")];
  const j = await journal();
  await link("journals", j, gone, "about", 0.4);
  await link("journals", j, gone, "mentions", 0.9);
  const j2 = await journal();
  await link("journals", j2, keep, "about", 0.3);
  await link("journals", j2, keep, "mentions", 0.8);
  await mergeEntities(t.env, gone, keep, "self");
  const r = await rows(`me.mem_id = '${j}'`);
  assert.deepEqual(r.map((x) => [x.entity, x.role, Number(x.weight).toFixed(1)]), [["Corin", "about", "0.9"]]);
  // Two rows the survivor already had for a memory are folded too: after a merge there is at most one row per memory and thing.
  assert.deepEqual((await rows(`me.mem_id = '${j2}'`)).map((x) => [x.entity, x.role, Number(x.weight).toFixed(1)]), [["Corin", "about", "0.8"]]);
  // putAbout: two rows for a thing fold into one; the second's weight is not lost.
  const j3 = await journal();
  await link("journals", j3, keep, "about", 0.3);
  await link("journals", j3, keep, "mentions", 0.8);
  await entity("Sorrel");
  await call("mind_edit", { journal_id: j3, about_add: ["Sorrel", "Corin"] }); // Corin second: the default 0.6 is under the 0.8 the second row had
  await t.db.query(`DELETE FROM memory_entities WHERE entity_id = (SELECT id FROM entities WHERE name = 'Sorrel')`);
  const folded = await rows(`me.mem_id = '${j3}'`);
  assert.deepEqual(folded.map((x) => [x.role, Number(x.weight).toFixed(1)]), [["about", "0.8"]]);
});

test("a resend that kept some words earlier gets its about on those too", async () => {
  const { handleMcpProtocolRequest } = await import("../src/mcp/protocol");
  const { mcpToolHandlers } = await import("../src/mcp/registry");
  const proto = async (args: Record<string, unknown>): Promise<string> => {
    const res = await handleMcpProtocolRequest(
      new Request("http://mind/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "mind_write", arguments: args } }) }),
      t.env,
      { serverName: "test", serverVersion: "0", tools: TOOLS, toolHandlers: mcpToolHandlers, surface: { list: listTools, resolve: resolveTool } },
    );
    const body = await res.json() as { result?: { content: Array<{ text: string }> } };
    return body.result?.content[0].text ?? "";
  };
  restoreEmbedder();
  const axis = (text: string): number[] => { let h = 7; for (const c of text) h = (h * 31 + c.charCodeAt(0)) % 760; return Array.from({ length: 768 }, (_, i) => (i === h ? 1 : 0)); };
  const restore = setEmbedderForTests(async (_env, text) => axis(text));
  try {
    await entity("Sorrel"); await entity("Tova");
    await t.db.exec(`TRUNCATE write_receipts`);
    await t.db.exec(`
      CREATE OR REPLACE FUNCTION inject_failure() RETURNS TRIGGER AS $$ BEGIN RAISE EXCEPTION 'injected failure'; END; $$ LANGUAGE plpgsql;
      CREATE TRIGGER inject_failure BEFORE INSERT ON observations FOR EACH ROW WHEN (NEW.content = 'FAIL') EXECUTE FUNCTION inject_failure();`);
    try {
      await proto({ type: "observation", entity_name: "Tova", observations: ["one", "FAIL", "c"], about: ["Sorrel"] });
    } finally { await t.db.exec(`DROP TRIGGER inject_failure ON observations; DROP FUNCTION inject_failure();`); }
    assert.equal(await count(`observations`), 1, "only 'one' was kept by the call that stopped");
    const reply = await proto({ type: "observation", entity_name: "Tova", observations: ["one", "two"], about: ["Sorrel"] });
    assert.match(reply, /"one" was already kept as id 1/);
    assert.match(reply, /About: Sorrel \(1\)\./);
    const linked = (await rows()).map((x) => x.mem_id).sort();
    const two = (await t.db.query<{ id: number }>(`SELECT id FROM observations WHERE content = 'two'`)).rows[0].id;
    assert.deepEqual(linked, ["1", String(two)], "the about reaches the observation kept earlier and the one written now");
  } finally {
    restore();
    restoreEmbedder = setEmbedderForTests(async () => Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));
  }
});

test("replies are accurate: a thing made in this call is not 'new ignored'; a thing named twice in a removal is not 'not linked'", async () => {
  await entity("Tova");
  const j = await journal();
  const made = await call("mind_edit", { journal_id: j, about_add: [{ name: "Garden shed", new: "place" }, { name: "garden shed", new: "place" }, "Garden shed"] });
  assert.match(made, /Garden shed \(1\), made now/);
  assert.doesNotMatch(made, /new was ignored/, "it was made by this very call");
  assert.equal(await count(`entities WHERE name = 'Garden shed'`), 1);
  const later = await call("mind_edit", { journal_id: j, about_add: [{ name: "Garden shed", new: "place" }] });
  assert.match(later, /new was ignored/, "a thing that was there before the call still says so");
  const tova = (await t.db.query<{ id: number }>(`SELECT id FROM entities WHERE name = 'Tova'`)).rows[0].id;
  await alias("Tove", tova);
  await link("journals", j, tova);
  const removed = await call("mind_edit", { journal_id: j, about_remove: ["Tova", "Tove", "Tova"] });
  assert.match(removed, /no longer about Tova/);
  assert.doesNotMatch(removed, /was not linked/);
  const declined = await call("mind_edit", { journal_id: j, about_decline: ["Garden shed", "garden shed"] });
  assert.match(declined, /you wrote that link yourself/);
  assert.equal((declined.match(/Garden shed/g) ?? []).length, 1, "said once");
});
