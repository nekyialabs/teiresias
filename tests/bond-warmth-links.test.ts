// Bond warmth counts what is logged about a person (src/daemon/bond-warmth.ts): a memory on them, a memory on something
// part of or about them (a relation either way, or an about link the mind kept), and a feeling toward them. One SQL pass.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { computeBondWarmth, BOND_WARMTH_SQL } from "../src/daemon/bond-warmth";
import { dbOf } from "../src/db";
import { tapDb } from "./helpers/spy-db";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
before(async () => { t = await startTestDb(); });
after(async () => t.stop());
beforeEach(async () => {
  await t.db.exec(`TRUNCATE observations, relations, relational_state, memory_entities, entities RESTART IDENTITY CASCADE`);
});

const ago = (hours: number) => new Date(Date.now() - hours * 3600 * 1000).toISOString();

async function entity(name: string, type = "concept"): Promise<number> {
  return (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, $2) RETURNING id`, [name, type])).rows[0].id;
}
async function memory(entityId: number, hoursAgo: number, archived = false): Promise<number> {
  return (await t.db.query<{ id: number }>(
    `INSERT INTO observations (entity_id, content, context, added_at, archived_at) VALUES ($1, 'words', 'default', $2, ${archived ? "NOW()" : "NULL"}) RETURNING id`,
    [entityId, ago(hoursAgo)])).rows[0].id;
}
const relate = (from: string, type: string, to: string) =>
  t.db.query(`INSERT INTO relations (from_entity, to_entity, relation_type) VALUES ($1, $2, $3)`, [from, to, type]);
async function warmth(name: string) {
  const all = await computeBondWarmth(t.env);
  const one = all.find((b) => b.name === name);
  assert.ok(one, `${name} has a bond`);
  return one;
}

test("a memory filed on the person warms the bond, as before", async () => {
  const maud = await entity("Maud", "person");
  await memory(maud, 30);
  const w = await warmth("Maud");
  assert.equal(w.state, "cooling", "30 hours is cooling");
  assert.equal(w.last_touch_source, "memory");
  assert.ok(w.last_observed_at);
});

test("a person with nothing logged is untouched, with no source", async () => {
  await entity("Maud", "person");
  const w = await warmth("Maud");
  assert.deepEqual([w.state, w.days_since, w.last_observed_at, w.last_touch_source], ["untouched", null, null, null]);
});

test("a memory on something that belongs to the person warms them, in either direction of the relation", async () => {
  const maud = await entity("Maud", "person");
  const silas = await entity("Silas", "person");
  const ours = await entity("Maud and Silas", "concept");
  const garden = await entity("Garden", "concept");
  await relate("Maud and Silas", "belongs_to", "Maud");     // thing -> person
  await relate("Silas", "has_part", "Garden");              // person -> thing
  await memory(ours, 2);
  await memory(garden, 3);
  const m = await warmth("Maud");
  assert.equal(m.state, "warm");
  assert.equal(m.last_touch_source, "related");
  const s = await warmth("Silas");
  assert.equal(s.state, "warm");
  assert.equal(s.last_touch_source, "related");
  void maud; void silas;
});

test("the labels are read apart from case and spaces, and a connection that is not about them does not warm", async () => {
  await entity("Maud", "person");
  const trip = await entity("Trip", "concept");
  const friend = await entity("Sorrel", "person");
  await relate("Trip", "Is Part Of", "Maud");
  await relate("Sorrel", "loves", "Maud");
  await memory(trip, 5);
  await memory(friend, 6);
  const m = await warmth("Maud");
  assert.equal(m.last_touch_source, "related");
  // Sorrel's own memory warms Sorrel, and 'loves' did not carry it to Maud: Maud's latest touch is the Trip memory (5 h), not Sorrel's (6 h, older anyway).
  assert.ok(m.days_since !== null && m.days_since < 0.25 && m.days_since > 0.15, `about 5 hours, got ${m.days_since}`);

  const lonely = await entity("Ada", "person");
  const noted = await entity("Notes on Ada", "concept");
  await relate("Notes on Ada", "knows", "Ada");
  await memory(noted, 1);
  assert.equal((await warmth("Ada")).state, "untouched", "'knows' says connected, not about");
  void lonely;
});

test("an archived memory on the person or on a related thing does not count", async () => {
  const maud = await entity("Maud", "person");
  const thing = await entity("Her garden", "concept");
  await relate("Her garden", "part_of", "Maud");
  await memory(maud, 1, true);
  await memory(thing, 1, true);
  assert.equal((await warmth("Maud")).state, "untouched");
  await memory(thing, 120);   // 5 days
  const w = await warmth("Maud");
  assert.equal(w.last_touch_source, "related");
  assert.equal(w.state, "cold");
});

test("a memory the mind kept as ABOUT the person counts, and a mention or a proposal does not", async () => {
  const maud = await entity("Maud", "person");
  const diary = await entity("Diary", "concept");
  const a = await memory(diary, 2);
  const b = await memory(diary, 3);
  const c = await memory(diary, 4);
  const link = (id: number, role: string, status: string) =>
    t.db.query(`INSERT INTO memory_entities (mem_table, mem_id, entity_id, role, status, known_as, written_by, confirmed_by)
                VALUES ('observations', $1, $2, $3, $4, 'lived', 'self', NULL)`, [String(id), maud, role, status]);
  await link(b, "mentions", "confirmed");
  await link(c, "about", "proposed");
  assert.equal((await warmth("Maud")).state, "untouched", "a mention and an offer are not an about link");
  await link(a, "about", "confirmed");
  const w = await warmth("Maud");
  assert.equal(w.state, "warm");
  assert.equal(w.last_touch_source, "related");
});

test("a feeling logged toward the person warms them; a retracted one does not", async () => {
  await entity("Maud", "person");
  await t.db.query(`INSERT INTO relational_state (person, feeling, intensity, retracted_at) VALUES ('Maud', 'fond', 'present', NOW())`);
  assert.equal((await warmth("Maud")).state, "untouched", "retracted, so not a touch");
  await t.db.query(`INSERT INTO relational_state (person, feeling, intensity) VALUES ('Maud', 'warm', 'strong')`);
  const w = await warmth("Maud");
  assert.equal(w.state, "warm");
  assert.equal(w.last_touch_source, "feeling");
});

test("the latest touch of any kind decides, and last_observed_at is that time", async () => {
  const maud = await entity("Maud", "person");
  const thing = await entity("Her garden", "concept");
  await relate("Her garden", "belongs_to", "Maud");
  await memory(maud, 400);             // old, on her
  await memory(thing, 120);            // newer, on her garden (5 days)
  let w = await warmth("Maud");
  assert.equal(w.last_touch_source, "related");
  assert.equal(w.state, "cold");
  await t.db.query(`INSERT INTO relational_state (person, feeling, intensity, "timestamp") VALUES ('Maud', 'fond', 'present', $1)`, [ago(10)]);
  w = await warmth("Maud");
  assert.equal(w.last_touch_source, "feeling", "a feeling 10 h ago is the latest");
  assert.equal(w.state, "warm", "under a day");
  await memory(maud, 1);
  w = await warmth("Maud");
  assert.equal(w.last_touch_source, "memory");
  assert.equal(w.state, "warm");
  assert.ok(Date.now() - new Date(w.last_observed_at!).getTime() < 2 * 3600 * 1000, "last_observed_at is the memory's time");
});

test("it is one statement per tick, whatever the number of people", async () => {
  for (let i = 0; i < 12; i++) await entity(`Person ${i}`, "person");
  const seen: string[] = [];
  const env = { ...t.env, DB_OVERRIDE: tapDb(dbOf(t.env), (sql) => { seen.push(sql); }) };
  const all = await computeBondWarmth(env);
  assert.equal(all.length, 12);
  assert.equal(seen.length, 1, "one pass");
  assert.equal(seen[0], BOND_WARMTH_SQL);
});
