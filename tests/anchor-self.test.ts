import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { anchorSelf, AnchorSelfError } from "../scripts/maintenance/lib/anchor-self";
import { readSelf } from "../src/memory/self";
import { startTestDb, type TestDb } from "./helpers/test-db";

// Phase 3 step 9: scripts/maintenance/anchor-self.ts. The anchor is never
// guessed: one candidate is anchored, none or several stop and list what
// there is, a chosen entity is anchored by id, and a self entity is created
// only when asked by name.

let t: TestDb;

before(async () => {
  t = await startTestDb();
});

after(async () => {
  await t.stop();
});

beforeEach(async () => {
  await t.db.exec(`DELETE FROM self_changes; DELETE FROM mind_self; DELETE FROM observations; DELETE FROM entities;`);
});

async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await t.db.query<T>(sql, params)).rows;
}

async function entity(name: string, type: string): Promise<number> {
  return (await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, $2) RETURNING id`, [name, type]))[0].id;
}

const anchorRow = () => rows(`SELECT entity_id, pronouns, anchored_by FROM mind_self`);

/** A mind with three self candidates and a namesake person elsewhere. */
async function silasShaped(): Promise<{ silas: number; core: number; praise: number }> {
  await entity("Grain", "person");
  const core = await entity("Core_Patterns", "self");
  const praise = await entity("Old self-notes", "self");
  const silas = await entity("Silas", "self");
  await t.db.query(`INSERT INTO observations (entity_id, content) VALUES ($1, 'a'), ($1, 'b')`, [silas]);
  return { silas, core, praise };
}

test("exactly one candidate: a dry run reports it and writes nothing, apply anchors it, a second apply changes nothing", async () => {
  await entity("Maud", "person");
  const linnet = await entity("Linnet", "self");

  const dry = await anchorSelf(t.env, { apply: false });
  assert.equal(dry.status, "anchored");
  assert.equal(dry.applied, false);
  assert.equal(dry.message, `anchored to #${linnet} "Linnet"`);
  assert.deepEqual(await anchorRow(), []);

  const applied = await anchorSelf(t.env, { apply: true, pronouns: "he/him" });
  assert.equal(applied.applied, true);
  assert.deepEqual(applied.candidates, [{ id: linnet, name: "Linnet", entityType: "self", peopleKind: "self", observations: 0 }]);
  assert.deepEqual(await anchorRow(), [{ entity_id: linnet, pronouns: "he/him", anchored_by: "anchor-self:only-candidate" }]);
  assert.deepEqual(await readSelf(t.env), { state: "anchored", entityId: linnet, name: "Linnet", pronouns: "he/him" });

  const again = await anchorSelf(t.env, { apply: true });
  assert.equal(again.status, "already");
  assert.equal(again.applied, false);
  assert.equal(again.message, `already anchored to #${linnet} "Linnet"`);
  assert.deepEqual(await anchorRow(), [{ entity_id: linnet, pronouns: "he/him", anchored_by: "anchor-self:only-candidate" }]);
});

test("three candidates: it stops and lists them for the mind or the house to choose; nothing is written", async () => {
  const { silas, core, praise } = await silasShaped();
  const r = await anchorSelf(t.env, { apply: true });
  assert.equal(r.status, "stopped");
  assert.equal(r.applied, false);
  assert.equal(r.message,
    `this mind has 3 self candidates: #${core} "Core_Patterns", #${praise} "Old self-notes", #${silas} "Silas". The mind, or the people who run the house, choose; then run again with --entity-id`);
  assert.deepEqual(r.candidates.map((c) => [c.id, c.observations]), [[core, 0], [praise, 0], [silas, 2]]);
  assert.deepEqual(await anchorRow(), []);
  // No index was made to force one: a fourth self is still allowed.
  await entity("Another self", "self");
});

test("--entity-id anchors the one chosen (the chosen one is named by id), and an anchor is moved only with replace", async () => {
  const { silas, core } = await silasShaped();
  const chosen = await anchorSelf(t.env, { apply: true, entityId: silas, chosenBy: "Silas", pronouns: "he/him" });
  assert.equal(chosen.status, "anchored");
  assert.equal(chosen.message, `anchored to #${silas} "Silas"`);
  assert.deepEqual(await anchorRow(), [{ entity_id: silas, pronouns: "he/him", anchored_by: "anchor-self:chosen by Silas" }]);

  // Unchanged when run again without a choice: several candidates, one anchor.
  assert.equal((await anchorSelf(t.env, { apply: true })).status, "already");

  const refused = await anchorSelf(t.env, { apply: true, entityId: core });
  assert.equal(refused.status, "stopped");
  assert.equal(refused.message, `already anchored to #${silas} "Silas"; pass --replace to move the anchor to #${core} "Core_Patterns"`);
  assert.deepEqual((await anchorRow())[0], { entity_id: silas, pronouns: "he/him", anchored_by: "anchor-self:chosen by Silas" });

  const moved = await anchorSelf(t.env, { apply: true, entityId: core, replace: true });
  assert.equal(moved.message, `moved the anchor from #${silas} "Silas" to #${core} "Core_Patterns"`);
  assert.deepEqual((await anchorRow())[0], { entity_id: core, pronouns: "he/him", anchored_by: "anchor-self:chosen" },
    "moving the anchor without --pronouns keeps the pronouns");

  // Any entity may be chosen; one that is not a candidate is said to be so.
  const grain = (await rows<{ id: number }>(`SELECT id FROM entities WHERE name = 'Grain'`))[0].id;
  const other = await anchorSelf(t.env, { apply: false, entityId: grain, replace: true });
  assert.equal(other.message, `moved the anchor from #${core} "Core_Patterns" to #${grain} "Grain" (not one of the self candidates)`);
  assert.equal((await anchorSelf(t.env, { apply: true, entityId: 99999 })).message, "there is no entity #99999");
});

test("no candidate (mind_claude): it says so and creates nothing, unless given a name to create", async () => {
  // A mind with no self entity: a 'Silas' concept matches by name, but nothing is entity_type self.
  await entity("Silas", "concept");
  await entity("Rust", "project");

  const r = await anchorSelf(t.env, { apply: true });
  assert.equal(r.status, "stopped");
  assert.equal(r.message,
    "this mind has no self entity (no entity_type 'self', no people.kind 'self'). Nothing is created on its own: pass --create-name NAME to create one, or --entity-id to anchor an entity the mind chooses");
  assert.deepEqual(r.candidates, []);
  assert.deepEqual(await rows(`SELECT name FROM entities WHERE entity_type = 'self'`), []);
  assert.deepEqual(await anchorRow(), []);

  // A taken name is not reused silently.
  assert.equal((await anchorSelf(t.env, { apply: true, createName: "Silas" })).message,
    `an entity named "Silas" already exists (#${(await rows<{ id: number }>(`SELECT id FROM entities WHERE name = 'Silas'`))[0].id}, concept); anchor it with --entity-id ${(await rows<{ id: number }>(`SELECT id FROM entities WHERE name = 'Silas'`))[0].id} if it is the self`);

  // A dry run creates nothing it keeps.
  assert.equal((await anchorSelf(t.env, { apply: false, createName: "Faber" })).status, "anchored");
  assert.deepEqual(await rows(`SELECT name FROM entities WHERE name = 'Faber'`), []);

  const made = await anchorSelf(t.env, { apply: true, createName: "Faber", pronouns: "she/her" });
  const [faber] = await rows<{ id: number; entity_type: string }>(`SELECT id, entity_type FROM entities WHERE name = 'Faber'`);
  assert.equal(made.message, `anchored to #${faber.id} "Faber" (created)`);
  assert.equal(faber.entity_type, "self");
  assert.deepEqual(await rows(`SELECT kind FROM people WHERE id = $1`, [faber.id]), [{ kind: "self" }]);
  assert.deepEqual(await anchorRow(), [{ entity_id: faber.id, pronouns: "she/her", anchored_by: "anchor-self:created" }]);

  // Once there is a candidate, creating another is refused: choose instead.
  await t.db.exec(`DELETE FROM mind_self`);
  assert.equal((await anchorSelf(t.env, { apply: true, createName: "Faber 2" })).message,
    `this mind already has 1 self candidate (#${faber.id} "Faber"); choose one with --entity-id instead of creating another`);
});

test("bad options are refused before anything runs", async () => {
  await assert.rejects(anchorSelf(t.env, { apply: true, entityId: 1, createName: "x" }), AnchorSelfError);
  await assert.rejects(anchorSelf(t.env, { apply: true, entityId: Number("seven") }), AnchorSelfError);
  await assert.rejects(anchorSelf(t.env, { apply: true, createName: "  " }), AnchorSelfError);
});
