// What a mind could not do from the graph tools (Rusty, filling his graph):
// keep another name for an entity (graph_shape alias_add, alias_remove),
// date a relation (mind_write happened_at, happened_until, happened_precision)
// and read an entity's id from the survey. Aliases are the same rows a merge
// keeps (0050), so a hand-added one is read and written by exactly as a
// merged-away name is. A relation with no date is written and read as before.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { handleMindWrite } from "../src/tools/mind/write";
import { handleGraphShape } from "../src/tools/graph/shape";
import { graphLookVerb } from "../src/tools/graph/look";
import { handleApiRelations } from "../src/http/handlers/relations";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";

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
    TRUNCATE observations, journals, entities, people, nodes, relations, relational_state, affect, events, event_participants,
             removals, landings, embeddings
    RESTART IDENTITY CASCADE;
  `);
});

async function one<T>(sql: string, params: unknown[] = []): Promise<T> {
  return (await t.db.query<T>(sql, params)).rows[0];
}
async function all<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await t.db.query<T>(sql, params)).rows;
}
async function entity(name: string, type = "concept"): Promise<number> {
  return (await one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, $2) RETURNING id`, [name, type])).id;
}
async function count(from: string): Promise<number> {
  return Number((await one<{ n: number | string }>(`SELECT COUNT(*) AS n FROM ${from}`)).n);
}
const shape = (p: Record<string, unknown>) => handleGraphShape(t.env, p);
const look = (name: string) => graphLookVerb(t.env, { name });
const relation = (p: Record<string, unknown>) =>
  handleMindWrite(t.env, { type: "relation", from_entity: "UKMON", to_entity: "Meteor camera", relation_type: "runs", ...p });

// --- alias ---

test("alias_add keeps another name, and a mind_write to it lands on the entity", async () => {
  const id = await entity("UK Meteor Network");
  assert.equal(await shape({ action: "alias_add", entity_name: "UK Meteor Network", alias: "UKMON" }),
    "'UKMON' is now another name for 'UK Meteor Network'.");
  const row = await one<{ entity_id: number; made_by: string }>(`SELECT entity_id, made_by FROM entity_aliases WHERE name = 'UKMON'`);
  assert.deepEqual(row, { entity_id: id, made_by: "self:alias" });

  const wrote = await handleMindWrite(t.env, { type: "observation", entity_name: "UKMON", observations: ["a camera in Kent saw a fireball"] });
  assert.match(wrote, /\(you wrote 'UKMON', another name for 'UK Meteor Network'\)/);
  assert.doesNotMatch(wrote, /merged/);
  assert.equal(await count(`observations WHERE entity_id = ${id}`), 1);
  assert.equal(await count(`entities`), 1, "no entity was made for the alias");
});

test("alias_add by entity_id, and the alias shows on look (entity and person)", async () => {
  const id = await entity("UK Meteor Network");
  await shape({ action: "alias_add", entity_id: id, alias: "UKMON" });
  await shape({ action: "alias_add", entity_id: id, alias: "the Network" });
  assert.match(await look("UK Meteor Network"), /\*\*Also known as:\*\* UKMON, the Network\n/);
  // Looked up by the alias, it is the same entity, with the same line.
  const viaAlias = await look("UKMON");
  assert.match(viaAlias, /^## UK Meteor Network/);
  assert.match(viaAlias, /Also known as/);

  const person = await entity("Tova Lusk", "person");
  await shape({ action: "alias_add", entity_id: person, alias: "M" });
  assert.match(await look("Tova Lusk"), /Also known as:\*\* M\n/);

  await entity("Plain");
  assert.doesNotMatch(await look("Plain"), /Also known as/);
});

test("alias_add refuses an entity's own name, or one that reads as it, and says whose", async () => {
  await entity("UK Meteor Network");
  await entity("UKMON");
  const refused = await shape({ action: "alias_add", entity_name: "UK Meteor Network", alias: "UKMON" });
  assert.equal(refused, "'UKMON' is already the name of a thing. Nothing changed.");
  assert.match(await shape({ action: "alias_add", entity_name: "UK Meteor Network", alias: "ukmon" }), /'ukmon' is the name of 'UKMON' \(apart from case and spaces\)/);
  assert.match(await shape({ action: "alias_add", entity_name: "UK Meteor Network", alias: "UK Meteor Network" }), /already the name of a thing/);
  assert.equal(await count(`entity_aliases`), 0);
});

test("alias_add refuses another entity's alias, naming it; the same alias again is a no-op", async () => {
  const a = await entity("UK Meteor Network");
  await entity("Other Network");
  assert.match(await shape({ action: "alias_add", entity_id: a, alias: "UKMON" }), /is now another name/);
  assert.equal(await shape({ action: "alias_add", entity_name: "Other Network", alias: "UKMON" }),
    "'UKMON' is already another name for 'UK Meteor Network'. Nothing changed.");
  assert.equal(await shape({ action: "alias_add", entity_id: a, alias: "UKMON" }),
    "'UKMON' is already another name for 'UK Meteor Network'. Nothing changed.");
  const rows = await all<{ entity_id: number }>(`SELECT entity_id FROM entity_aliases WHERE name = 'UKMON'`);
  assert.deepEqual(rows, [{ entity_id: a }]);
});

test("alias_add needs an entity and an alias, and an entity that exists", async () => {
  await entity("UK Meteor Network");
  assert.match(await shape({ action: "alias_add", alias: "UKMON" }), /needs the thing/);
  assert.match(await shape({ action: "alias_add", entity_name: "UK Meteor Network" }), /needs the thing/);
  assert.match(await shape({ action: "alias_add", entity_name: "Nowhere", alias: "N" }), /There is no such thing/);
});

test("alias_remove drops one alias, recorded in the removals ledger", async () => {
  const id = await entity("UK Meteor Network");
  await shape({ action: "alias_add", entity_id: id, alias: "UKMON" });
  await shape({ action: "alias_add", entity_id: id, alias: "UKM" });
  // An entity named must be the alias's own.
  await entity("Other");
  assert.equal(await shape({ action: "alias_remove", entity_name: "Other", alias: "UKMON" }), "'UKMON' is not another name for 'Other'. Nothing changed.");
  assert.equal(await shape({ action: "alias_remove", entity_name: "UK Meteor Network", alias: "UKMON" }),
    "'UKMON' is no longer another name for 'UK Meteor Network'.");
  assert.deepEqual((await all<{ name: string }>(`SELECT name FROM entity_aliases`)).map((r) => r.name), ["UKM"]);
  const ledger = await one<{ table_name: string; actor: string; n_rows: number | string }>(`SELECT table_name, actor, n_rows FROM removals WHERE table_name = 'entity_aliases'`);
  assert.equal(ledger.actor, "self");
  assert.equal(Number(ledger.n_rows), 1);
  assert.doesNotMatch(await look("UK Meteor Network"), /UKMON/);
  // Without an entity named, whichever has it.
  assert.equal(await shape({ action: "alias_remove", alias: "UKM" }), "'UKM' is no longer another name for 'UK Meteor Network'.");
  assert.equal(await shape({ action: "alias_remove", alias: "UKM" }), "'UKM' is not a name you keep. Nothing changed.");
  assert.match(await shape({ action: "alias_remove" }), /needs the alias/);
});

test("a merged-away name and a hand alias are the same rows: remove drops either", async () => {
  const a = await entity("UK Meteor Network");
  const b = await entity("UKMON");
  await shape({ action: "merge", merge_from_id: b, merge_into_id: a });
  assert.match(await look("UK Meteor Network"), /Also known as:\*\* UKMON/);
  assert.match(await shape({ action: "alias_remove", alias: "UKMON" }), /no longer another name/);
});

// --- dated relations ---

test("a dated relation is written, read back, and shown on look and walk", async () => {
  await entity("UKMON");
  await entity("Meteor camera");
  const wrote = await relation({ happened_at: "2024-03", happened_until: "2025-09-14" });
  assert.match(wrote, /^Relation made: UKMON --\[runs\]--> Meteor camera \[Mar 2024 to 14 Sep 2025\]/);
  const row = await one<{ happened_at: Date; happened_until: Date; happened_precision: string }>(
    `SELECT happened_at, happened_until, happened_precision FROM relations`);
  assert.equal(row.happened_at.toISOString(), "2024-03-01T00:00:00.000Z");
  assert.equal(row.happened_until.toISOString(), "2025-09-14T00:00:00.000Z");
  assert.equal(row.happened_precision, "month");

  assert.match(await look("UKMON"), /--\[runs\]--> Meteor camera \[Mar 2024 to 14 Sep 2025\]/);
  assert.match(await graphLookVerb(t.env, { mode: "walk", view: "connections", name: "Meteor camera" }), /← UKMON \[Mar 2024 to 14 Sep 2025\]/);
});

test("happened_precision can be named; a date on its own gets its own precision", async () => {
  await entity("UKMON");
  await entity("Meteor camera");
  await relation({ happened_at: "1990", happened_precision: "era" });
  await relation({ relation_type: "saw", happened_at: "2026-03-14T09:00" });
  const rows = await all<{ relation_type: string; happened_precision: string }>(`SELECT relation_type, happened_precision FROM relations ORDER BY id`);
  assert.deepEqual(rows.map((r) => r.happened_precision), ["era", "minute"]);
  assert.match(await look("UKMON"), /--\[runs\]--> Meteor camera \[1990\]/);
});

test("a bad precision, an end before the start, an unreadable or future date are refused, and nothing is written", async () => {
  await entity("UKMON");
  await entity("Meteor camera");
  assert.match(await relation({ happened_at: "2024", happened_precision: "decade" }), /happened_precision 'decade' must be one of/);
  assert.equal(await relation({ happened_at: "2025-06", happened_until: "2025-05" }), "happened_until is before happened_at");
  assert.match(await relation({ happened_at: "last spring" }), /could not read happened_at 'last spring'/);
  assert.match(await relation({ happened_at: "2024-13-45" }), /is not a real date or time|could not read/);
  assert.match(await relation({ happened_at: "2999-01" }), /is in the future/);
  assert.match(await relation({ happened_until: "2025" }), /go with happened_at/);
  assert.match(await relation({ happened_at: "2024", happened_until: "soon" }), /could not read happened_until 'soon'/);
  assert.equal(await count(`relations`), 0);
});

test("no date behaves exactly as before", async () => {
  await entity("UKMON");
  await entity("Meteor camera");
  assert.equal(await relation({}), "Relation made: UKMON --[runs]--> Meteor camera");
  const row = await one<{ happened_at: unknown; happened_until: unknown; happened_precision: unknown }>(
    `SELECT happened_at, happened_until, happened_precision FROM relations`);
  assert.deepEqual(row, { happened_at: null, happened_until: null, happened_precision: null });
  assert.match(await look("UKMON"), /--\[runs\]--> Meteor camera r#1\n/);
});

test("POST /api/relations passes a date through, and refuses a bad one (a ParameterError, the router's 400)", async () => {
  await entity("UKMON");
  await entity("Meteor camera");
  const post = (body: Record<string, unknown>) => handleApiRelations(
    new Request("http://x/api/relations", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    t.env, ["api", "relations"]);
  const ok = await post({ from_entity: "UKMON", to_entity: "Meteor camera", relation_type: "runs", happened_at: "2024-03-14", happened_precision: "day" });
  assert.equal(ok.status, 201);
  const row = await one<{ happened_at: Date; happened_precision: string }>(`SELECT happened_at, happened_precision FROM relations`);
  assert.equal(row.happened_at.toISOString(), "2024-03-14T00:00:00.000Z");
  assert.equal(row.happened_precision, "day");
  const listed = await handleApiRelations(new Request("http://x/api/relations"), t.env, ["api", "relations"]);
  assert.equal((await listed.json() as any[])[0].happened_precision, "day");

  // The router turns a ParameterError into the 400.
  await assert.rejects(
    post({ from_entity: "UKMON", to_entity: "Meteor camera", relation_type: "runs", happened_at: "2025", happened_until: "2024" }),
    (e: Error) => e.name === "ParameterError" && /before happened_at/.test(e.message));
  assert.equal(await count(`relations`), 1);
});

// --- survey ---

test("the survey lists each entity's id, with and without a context filter", async () => {
  const a = await entity("UK Meteor Network");
  const b = await entity("Meteor camera", "object");
  await handleMindWrite(t.env, { type: "observation", entity_name: "Meteor camera", observations: ["faces north"], context: "default" });
  const all_ = await graphLookVerb(t.env, { mode: "survey" });
  assert.match(all_, new RegExp(`- \\*\\*UK Meteor Network\\*\\* #${a} \\[concept\\]`));
  assert.match(all_, new RegExp(`- \\*\\*Meteor camera\\*\\* #${b} \\[object\\]`));
  const inContext = await graphLookVerb(t.env, { mode: "survey", context: "default" });
  assert.match(inContext, new RegExp(`- \\*\\*Meteor camera\\*\\* #${b} \\[object\\]`));
  // The id merge takes is the id shown.
  assert.match(await shape({ action: "merge", merge_from_id: b, merge_into_id: a }), new RegExp(`Merged 'Meteor camera' \\(#${b}\\) into 'UK Meteor Network' \\(#${a}\\)`));
});

// --- hand aliases say "another name for", merged names still say "merged into" ---

test("a hand alias is worded as another name; a merged name keeps the merge wording", async () => {
  const a = await entity("UK Meteor Network");
  const b = await entity("Old Net");
  await shape({ action: "alias_add", entity_id: a, alias: "UKMON" });
  await shape({ action: "merge", merge_from_id: b, merge_into_id: a });
  assert.deepEqual((await all<{ name: string; made_by: string }>(`SELECT name, made_by FROM entity_aliases ORDER BY name`)),
    [{ name: "Old Net", made_by: "self" }, { name: "UKMON", made_by: "self:alias" }]);

  assert.match(await look("UKMON"), /^## UK Meteor Network \(you asked for 'UKMON', another name for 'UK Meteor Network'\)\n/);
  assert.match(await look("Old Net"), /^## UK Meteor Network \(you asked for 'Old Net'; that name was merged into 'UK Meteor Network'\)\n/);
  // Spelled apart from case: the alias is named.
  assert.match(await look("ukmon"), /\(you asked for 'ukmon', 'UKMON' is another name for 'UK Meteor Network'\)/);
  // A rename by either is refused, in the words of each.
  assert.match(await shape({ action: "edit", entity_name: "UKMON", new_name: "X" }), /'UKMON' is another name for 'UK Meteor Network'\. Nothing changed\./);
  assert.match(await shape({ action: "edit", entity_name: "Old Net", new_name: "X" }), /'Old Net' was merged into 'UK Meteor Network'\. Nothing changed\./);
});

// --- relation_date ---

async function undated(): Promise<number> {
  await entity("UKMON");
  await entity("Meteor camera");
  await relation({});
  return (await one<{ id: number }>(`SELECT id FROM relations`)).id;
}

test("the relation's id is shown on edge lines in look and walk", async () => {
  const id = await undated();
  assert.match(await look("UKMON"), new RegExp(`--\\[runs\\]--> Meteor camera r#${id}\\n`));
  assert.match(await graphLookVerb(t.env, { mode: "walk", view: "connections", name: "Meteor camera" }), new RegExp(`← UKMON r#${id}\\n`));
});

test("relation_date dates an existing relation, and look shows the date and the id", async () => {
  const id = await undated();
  assert.equal(await shape({ action: "relation_date", relation_id: id, happened_at: "2019-05", happened_until: "2025-09-14" }),
    `Relation #${id} (UKMON --[runs]--> Meteor camera) is now dated May 2019 to 14 Sep 2025.`);
  const row = await one<{ happened_at: Date; happened_precision: string }>(`SELECT happened_at, happened_precision FROM relations`);
  assert.equal(row.happened_at.toISOString(), "2019-05-01T00:00:00.000Z");
  assert.equal(row.happened_precision, "month");
  assert.match(await look("UKMON"), new RegExp(`Meteor camera \\[May 2019 to 14 Sep 2025\\] r#${id}\\n`));
  // The entity named must be one of the relation's.
  assert.equal(await shape({ action: "relation_date", relation_id: id, entity_name: "Meteor camera", happened_until: "2026-01" }),
    `Relation #${id} (UKMON --[runs]--> Meteor camera) is now dated May 2019 to 1 Jan 2026.`);
  // Only the end changed: the start and its precision stayed.
  const kept = await one<{ happened_at: Date; happened_precision: string }>(`SELECT happened_at, happened_precision FROM relations`);
  assert.equal(kept.happened_at.toISOString(), "2019-05-01T00:00:00.000Z");
  assert.equal(kept.happened_precision, "month");
});

test("relation_date: an explicit null clears one field, or the whole date", async () => {
  const id = await undated();
  await shape({ action: "relation_date", relation_id: id, happened_at: "2019-05-02", happened_until: "2020" });
  assert.match(await shape({ action: "relation_date", relation_id: id, happened_until: null }), /is now dated 2 May 2019\./);
  const one_ = await one<{ happened_until: unknown; happened_precision: string }>(`SELECT happened_until, happened_precision FROM relations`);
  assert.deepEqual(one_, { happened_until: null, happened_precision: "day" });
  assert.equal(await shape({ action: "relation_date", relation_id: id, happened_at: null }), `Relation #${id} (UKMON --[runs]--> Meteor camera) has no date now.`);
  assert.deepEqual(await one(`SELECT happened_at, happened_until, happened_precision FROM relations`),
    { happened_at: null, happened_until: null, happened_precision: null });
  assert.match(await look("UKMON"), /--\[runs\]--> Meteor camera r#\d+\n/);
});

test("relation_date refuses a bad date, a missing id, another entity's relation, and nothing to change", async () => {
  const id = await undated();
  await entity("Elsewhere");
  assert.match(await shape({ action: "relation_date", relation_id: id, happened_at: "soon" }), /could not read happened_at/);
  assert.equal(await shape({ action: "relation_date", relation_id: id, happened_at: "2025", happened_until: "2024" }), "happened_until is before happened_at");
  assert.match(await shape({ action: "relation_date", relation_id: id, happened_at: "2025", happened_precision: "decade" }), /must be one of/);
  assert.match(await shape({ action: "relation_date", relation_id: id, happened_until: "2025" }), /go with happened_at/);
  assert.equal(await shape({ action: "relation_date", relation_id: 9999, happened_at: "2025" }), "There is no relation #9999. Nothing changed.");
  assert.match(await shape({ action: "relation_date", happened_at: "2025" }), /needs relation_id/);
  assert.equal(await shape({ action: "relation_date", relation_id: id, entity_name: "Elsewhere", happened_at: "2025" }),
    `Relation #${id} is not one of 'Elsewhere' relations. Nothing changed.`);
  assert.equal(await shape({ action: "relation_date", relation_id: id }), "Nothing to change was given. Nothing changed.");
  assert.deepEqual(await one(`SELECT happened_at FROM relations`), { happened_at: null });
});
