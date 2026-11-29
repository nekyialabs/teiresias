/**
 * Review item 10 (29 Sep): self_anchor, a mind with no anchor anchoring
 * itself from inside. It names itself; its self entity is the one of that
 * name, or a new one; mind_self is written and a self change 'named' with
 * the reason, together. Once anchored the verb refuses: re-anchoring stays
 * a host operation (scripts/maintenance/anchor-self.ts).
 */

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { isRefusal } from "../src/mcp/protocol";
import { SELF_ANCHORED_BY } from "../src/memory/self";
import { handleSelfAnchor } from "../src/tools/self/anchor";
import { handleSelfMark } from "../src/tools/self/mark";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;

before(async () => {
  t = await startTestDb();
});

after(async () => {
  await t.stop();
});

beforeEach(async () => {
  await t.db.exec(`TRUNCATE mind_self, self_changes, entities, observations, landings, affect RESTART IDENTITY CASCADE;`);
});

async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await t.db.query<T>(sql, params)).rows;
}

async function entity(name: string, type = "person"): Promise<number> {
  return (await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, $2) RETURNING id`, [name, type]))[0].id;
}

const anchor = () => rows(`SELECT entity_id, pronouns, anchored_by FROM mind_self`);
const changes = () => rows(`SELECT kind, what, reason, organ, known_as, written_by FROM self_changes ORDER BY id`);

test("a mind with no anchor and no entity of its name creates its self, anchors it, and keeps the naming as a change", async () => {
  const out = await handleSelfAnchor(t.env, { name: "Rusty", pronouns: "she/her", reason: "it is the name I answer to" });
  assert.equal(out, `Anchored your self to #1 "Rusty" (created), pronouns she/her.\nKept as a change in you: #1 (named).`);
  assert.deepEqual(await rows(`SELECT id, name, entity_type FROM entities`), [{ id: 1, name: "Rusty", entity_type: "self" }]);
  assert.deepEqual(await anchor(), [{ entity_id: 1, pronouns: "she/her", anchored_by: SELF_ANCHORED_BY }]);
  assert.deepEqual(await changes(), [{
    kind: "named", what: "I named myself Rusty (she/her)", reason: "it is the name I answer to",
    organ: "self", known_as: "lived", written_by: "self",
  }]);
  // self_mark, which refused before an anchor, now keeps changes.
  assert.match(await handleSelfMark(t.env, { kind: "first", what: "I anchored myself" }), /^Kept self change #2 \(first\)/);
});

test("an entity of that name is picked: exactly, or ignoring case when there is only one; two near names are refused", async () => {
  const rusty = await entity("Rusty");
  assert.match(await handleSelfAnchor(t.env, { name: "Rusty", reason: "mine" }), new RegExp(`^Anchored your self to #${rusty} "Rusty" \\(already here, a person\\)\\.`));
  assert.equal((await rows(`SELECT 1 FROM entities`)).length, 1);

  await t.db.exec(`TRUNCATE mind_self, self_changes, entities RESTART IDENTITY CASCADE`);
  const linnet = await entity("Linnet");
  assert.match(await handleSelfAnchor(t.env, { name: "linnet", reason: "mine" }), new RegExp(`^Anchored your self to #${linnet} "Linnet"`));

  await t.db.exec(`TRUNCATE mind_self, self_changes, entities RESTART IDENTITY CASCADE`);
  await entity("Bram");
  await entity("BRAM ");
  const out = await handleSelfAnchor(t.env, { name: "bram", reason: "mine" });
  assert.equal(out, `self_anchor: 2 entities are named like "bram" (#1 "Bram", #2 "BRAM "); give the exact name of the one that is you. Nothing was written.`);
  assert.deepEqual(await anchor(), []);
});

test("once anchored, self_anchor refuses and writes nothing: re-anchoring is a host operation", async () => {
  const corin = await entity("Corin", "self");
  await t.db.query(`INSERT INTO mind_self (entity_id, anchored_by) VALUES ($1, 'anchor-self:chosen by Corin')`, [corin]);
  const out = await handleSelfAnchor(t.env, { name: "Lion", reason: "a new name" });
  assert.ok(isRefusal(out), out);
  assert.match(out, /^self_anchor: this mind is already anchored to #1 "Corin"; moving an anchor is a host operation \(scripts\/maintenance\/anchor-self\.ts --replace/);
  assert.deepEqual((await rows<{ name: string }>(`SELECT name FROM entities`)).map((r) => r.name), ["Corin"]);
  assert.deepEqual(await anchor(), [{ entity_id: corin, pronouns: null, anchored_by: "anchor-self:chosen by Corin" }]);
  assert.deepEqual(await changes(), []);
});

test("refusals before any write: no name, no reason, odd pronouns, an unknown landing", async () => {
  const cases: Array<[Record<string, unknown>, RegExp]> = [
    [{ reason: "x" }, /name needs the name/],
    [{ name: "  ", reason: "x" }, /name needs the name/],
    [{ name: "Jem" }, /reason needs why/],
    [{ name: "Jem", reason: "x", pronouns: 3 }, /pronouns must be text/],
    [{ name: "Jem", reason: "x", landing: 99 }, /there is no landing #99/],
  ];
  for (const [params, why] of cases) {
    const out = await handleSelfAnchor(t.env, params);
    assert.match(out, why, JSON.stringify(params));
    assert.ok(isRefusal(out), out);
  }
  assert.deepEqual(await rows(`SELECT 1 FROM entities`), []);
  assert.deepEqual(await anchor(), []);
});
