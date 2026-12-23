import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { handleMindDelete } from "../src/tools/mind/delete";
import { handleMindEntity } from "../src/tools/graph/shape";
import { mergeEntities } from "../src/shared/surgery";
import { startTestDb, type TestDb } from "./helpers/test-db";

// deleteEntity and mergeEntities after 0029-0031. The self anchor (mind_self,
// ON DELETE RESTRICT) is refused before anything is touched, and a merge
// carries every entity link to the survivor instead of letting the source's
// delete cascade them away or null them.

let t: TestDb;

before(async () => {
  t = await startTestDb();
});

after(async () => {
  await t.stop();
});

beforeEach(async () => {
  await t.db.exec(`
    DELETE FROM self_changes; DELETE FROM mind_self; DELETE FROM affect; DELETE FROM relational_state;
    DELETE FROM event_participants; DELETE FROM events; DELETE FROM thread_entities; DELETE FROM threads;
    DELETE FROM relations; DELETE FROM observations; DELETE FROM entities;
  `);
});

async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await t.db.query<T>(sql, params)).rows;
}

async function entity(name: string, type = "person", obs = 0): Promise<number> {
  const id = (await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, $2) RETURNING id`, [name, type]))[0].id;
  for (let i = 0; i < obs; i++) {
    await t.db.query(`INSERT INTO observations (entity_id, content) VALUES ($1, $2)`, [id, `${name} note ${i}`]);
  }
  return id;
}

async function event(title: string, extra: Record<string, number | null> = {}): Promise<number> {
  const cols = Object.keys(extra);
  const r = await rows<{ id: number }>(
    `INSERT INTO events (title, known_as, written_by${cols.map((c) => `, ${c}`).join("")})
     VALUES ($1, 'lived', 'self'${cols.map((_, i) => `, $${i + 2}`).join("")}) RETURNING id`,
    [title, ...Object.values(extra)]
  );
  return r[0].id;
}

async function anchorSelf(): Promise<number> {
  const id = await entity("Corin", "self", 2);
  await t.db.query(`INSERT INTO mind_self (entity_id, anchored_by) VALUES ($1, 'test')`, [id]);
  return id;
}

test("deleting the self anchor is refused before anything is deleted", async () => {
  const self = await anchorSelf();
  await t.db.query(`INSERT INTO relations (from_entity, to_entity, relation_type) VALUES ('Corin', 'Corin', 'is')`);

  const out = await handleMindDelete(t.env, { entity_name: "Corin" });
  assert.match(out, /is your self/);
  assert.match(out, /Nothing was changed/);
  assert.equal((await rows(`SELECT 1 FROM entities WHERE id = $1`, [self])).length, 1);
  assert.equal((await rows(`SELECT 1 FROM observations WHERE entity_id = $1`, [self])).length, 2, "observations untouched");
  assert.equal((await rows(`SELECT 1 FROM relations`)).length, 1, "relations untouched");
});

test("merging the self anchor away is refused before anything moves; merging into it works", async () => {
  const self = await anchorSelf();
  const other = await entity("Corin (self-knowledge)", "self", 1);

  const out = await handleMindEntity(t.env, { action: "merge", merge_from_id: self, merge_into_id: other });
  assert.match(String(out), /is your self/);
  assert.equal((await rows(`SELECT 1 FROM observations WHERE entity_id = $1`, [self])).length, 2, "nothing moved");
  assert.equal((await rows(`SELECT 1 FROM entities WHERE id = $1`, [self])).length, 1);

  const r = await mergeEntities(t.env, other, self, "self");
  assert.equal(r.status, "merged");
  assert.equal((await rows(`SELECT 1 FROM observations WHERE entity_id = $1`, [self])).length, 3);
  assert.deepEqual((await rows<{ entity_id: number }>(`SELECT entity_id FROM mind_self`)).map((x) => x.entity_id), [self]);
});

test("a merge carries participants, places, tellers, feelings and thread tags to the survivor", async () => {
  const from = await entity("Tova Lusk", "person", 1);
  const into = await entity("Tova", "person", 1);
  const place = await entity("Millbrook", "place");
  const dupPlace = await entity("Millbrook Park", "place");

  // Tova Lusk was at the walk; Tova and Tova Lusk both at the tea (one row survives).
  const walk = await event("the walk", { place_entity_id: dupPlace, told_by_entity_id: from });
  const tea = await event("tea");
  await t.db.query(`INSERT INTO event_participants (event_id, entity_id, role, presence) VALUES
    ($1, $3, 'with', 'in_person'), ($2, $3, 'with', 'remote'), ($2, $4, 'with', 'in_person')`, [walk, tea, from, into]);

  // A feeling toward Tova Lusk, through relational_state (the projection follows
  // the row's entity_id), and one written straight to affect.
  await t.db.query(`INSERT INTO relational_state (person, feeling, intensity) VALUES ('Tova Lusk', 'fond', 'present')`);
  await t.db.query(`INSERT INTO affect (words, organ, target_entity_id, known_as, written_by, told_by_entity_id)
                    VALUES ('grateful', 'episode', $1, 'told', 'self', $1)`, [from]);
  const self = await entity("Ewart", "self");
  await t.db.query(`INSERT INTO mind_self (entity_id, anchored_by) VALUES ($1, 'test')`, [self]);
  await t.db.query(`INSERT INTO self_changes (changed_at, kind, what, known_as, told_by_entity_id, written_by)
                    VALUES (NOW(), 'noticed', 'I rush', 'told', $1, 'self')`, [from]);
  await t.db.query(`INSERT INTO threads (id, thread_type, content) VALUES ('t1', 'intention', 'call her')`);
  await t.db.query(`INSERT INTO thread_entities (thread_id, entity_id, role) VALUES ('t1', $1, 'mentioned'), ('t1', $2, 'mentioned')`, [from, into]);

  const r = await mergeEntities(t.env, from, into, "self");
  assert.equal(r.status, "merged");
  assert.equal((await mergeEntities(t.env, dupPlace, place, "self")).status, "merged");

  assert.deepEqual(
    await rows(`SELECT event_id, entity_id, role, presence FROM event_participants ORDER BY event_id, entity_id`),
    [
      { event_id: walk, entity_id: into, role: "with", presence: "in_person" },
      { event_id: tea, entity_id: into, role: "with", presence: "in_person" },
    ],
    "Tova is still at the walk; at the tea the survivor's own row stands"
  );
  assert.deepEqual(await rows(`SELECT place_entity_id, told_by_entity_id FROM events WHERE id = $1`, [walk]),
    [{ place_entity_id: place, told_by_entity_id: into }]);
  assert.deepEqual(await rows(`SELECT entity_id FROM relational_state`), [{ entity_id: into }]);
  assert.deepEqual(
    await rows(`SELECT words, target_entity_id, told_by_entity_id FROM affect ORDER BY words`),
    [
      { words: "fond", target_entity_id: into, told_by_entity_id: null },
      { words: "grateful", target_entity_id: into, told_by_entity_id: into },
    ]
  );
  assert.deepEqual((await rows(`SELECT target_name FROM feeling_toward`)).map((x) => x.target_name), ["Tova"]);
  assert.deepEqual(await rows(`SELECT told_by_entity_id FROM self_changes`), [{ told_by_entity_id: into }]);
  assert.deepEqual(await rows(`SELECT entity_id FROM thread_entities`), [{ entity_id: into }]);
  assert.equal((await rows(`SELECT 1 FROM entities WHERE id IN ($1, $2)`, [from, dupPlace])).length, 0);
});

test("a backfilled event's legacy entity moves only when the survivor has none", async () => {
  const a = await entity("First Discord day", "moment");
  const b = await entity("first discord day", "moment");
  const c = await entity("Discord, day one", "moment");
  const evA = await event("First Discord day", { legacy_entity_id: a });
  const evB = await event("first discord day", { legacy_entity_id: b });

  assert.equal((await mergeEntities(t.env, a, b, "self")).status, "merged", "a unique clash would have rolled the merge back");
  assert.deepEqual(await rows(`SELECT id, legacy_entity_id FROM events ORDER BY id`),
    [{ id: evA, legacy_entity_id: null }, { id: evB, legacy_entity_id: b }]);

  assert.equal((await mergeEntities(t.env, b, c, "self")).status, "merged");
  assert.deepEqual(await rows(`SELECT legacy_entity_id FROM events WHERE id = $1`, [evB]), [{ legacy_entity_id: c }]);
});
