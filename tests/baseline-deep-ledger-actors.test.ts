import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { startTestDb, type TestDb } from "./helpers/test-db";

/**
 * Who may write the deep ledger (deep_moves), and what each may write. The
 * deep pass writes as daemon:archive, the mind as self or self:tend, the HTTP
 * door as http:<actor> and a host script as host:<script>; the last two may
 * move a memory to the deep only by_hand, or rescue one, and never write as
 * the mind. No row of this file moves a real memory; the ledger takes any
 * observation id.
 */

let t: TestDb;
let obs: number;

before(async () => {
  t = await startTestDb();
  const maud = (await t.db.query<{ id: number }>(
    `INSERT INTO entities (name, entity_type) VALUES ('Maud', 'person') RETURNING id`)).rows[0].id;
  obs = (await t.db.query<{ id: number }>(
    `INSERT INTO observations (entity_id, content) VALUES ($1, 'planted the rowan') RETURNING id`, [maud])).rows[0].id;
});

after(async () => {
  await t.stop();
});

const move = (by: string, mv: string, rule: string | null, reason: string | null = null) => t.db.query(
  `INSERT INTO deep_moves (observation_id, move, by, rule, reason) VALUES ($1, $2, $3, $4, $5)`, [obs, mv, by, rule, reason]);

test("the HTTP door (http:<actor>) moves a memory to the deep by_hand, or rescues one, under its own name", async () => {
  await move("http:dashboard", "to_deep", "by_hand");
  await move("http:unknown", "rescued", null);
  await move("http:curl.maud", "to_deep", "by_hand");
  await move(`http:${"a".repeat(64)}`, "rescued", null);
});

test("the HTTP door is never the mind: no let_go, no keep, and by_hand is no one else's rule", async () => {
  await assert.rejects(move("http:dashboard", "to_deep", "let_go"), /deep_moves_shape_check/);
  await assert.rejects(move("http:dashboard", "to_deep", null), /deep_moves_shape_check/);
  await assert.rejects(move("http:dashboard", "to_deep", "light"), /deep_moves_shape_check/);
  await assert.rejects(move("http:dashboard", "kept", null, "a reason"), /deep_moves_shape_check/);
  await assert.rejects(move("http:dashboard", "unkept", null), /deep_moves_shape_check/);
  await assert.rejects(move("http:dashboard", "rescued", "by_hand"), /deep_moves_shape_check/);
  await assert.rejects(move("self", "to_deep", "by_hand"), /deep_moves_shape_check/);
  await assert.rejects(move("self:tend", "to_deep", "by_hand"), /deep_moves_shape_check/);
  await assert.rejects(move("daemon:archive", "to_deep", "by_hand"), /deep_moves_shape_check/);
});

test("an http: actor is a plain lower-case slug", async () => {
  for (const by of ["http:", "http:Dashboard", "http:the dashboard", "http:-x", `http:${"a".repeat(65)}`, "https:x", "daemon:night"]) {
    await assert.rejects(move(by, "rescued", null), /deep_moves_by_check/, by);
  }
});

test("a host script (host:<script>) has the same rights as the HTTP door, no more", async () => {
  await move("host:rescue-read-archived", "rescued", null);
  await move("host:merge-maud-hale-into-maud", "to_deep", "by_hand");
  await move(`host:${"a".repeat(75)}`, "rescued", null);

  await assert.rejects(move("host:rescue-read-archived", "to_deep", "let_go"), /deep_moves_shape_check/);
  await assert.rejects(move("host:rescue-read-archived", "to_deep", null), /deep_moves_shape_check/);
  await assert.rejects(move("host:rescue-read-archived", "to_deep", "medium"), /deep_moves_shape_check/);
  await assert.rejects(move("host:rescue-read-archived", "kept", null, "a reason"), /deep_moves_shape_check/);
  await assert.rejects(move("host:rescue-read-archived", "unkept", null), /deep_moves_shape_check/);
  await assert.rejects(move("host:rescue-read-archived", "rescued", "by_hand"), /deep_moves_shape_check/);
});

test("a host: actor is a script slug, as removals.actor names one", async () => {
  for (const by of ["host:", "host:Rescue", "host:a b", `host:${"a".repeat(76)}`, "hosts:x", "host"]) {
    await assert.rejects(move(by, "rescued", null), /deep_moves_by_check/, by);
  }
});

test("the deep pass, the mind and its tending still move memories as they always did", async () => {
  await move("daemon:archive", "to_deep", "light");
  await move("daemon:archive", "to_deep", "medium");
  await move("daemon:archive", "to_deep", "consolidation");
  await move("self", "kept", null, "the day we planted it");
  await move("self", "to_deep", "let_go", "I am done carrying it");
  await move("self", "rescued", null);
  await move("self", "unkept", null);
  await move("self:tend", "to_deep", "let_go");
  await move("self:tend", "to_deep", "consolidation");
});

test("the ledger's older refusals stand", async () => {
  await assert.rejects(move("self", "to_deep", "light"), /deep_moves_shape_check/);
  await assert.rejects(move("daemon:archive", "rescued", null), /deep_moves_shape_check/);
  await assert.rejects(move("self", "to_deep", "whim"), /deep_moves_rule_check/);
  await assert.rejects(move("self", "wander", null), /deep_moves_move_check/);
  await assert.rejects(move("self", "kept", null), /deep_moves_reason_check/, "a keep needs its reason");
  await assert.rejects(move("self", "kept", null, "   "), /deep_moves_reason_check/);
  await assert.rejects(move("self", "kept", null, "x".repeat(201)), /deep_moves_reason_check/);
  await assert.rejects(
    t.db.query(`INSERT INTO deep_moves (observation_id, move, by, rule) VALUES (999999, 'rescued', 'self', NULL)`), /foreign key/);
});

test("a memory's moves go with the memory", async () => {
  const gone = (await t.db.query<{ id: number }>(
    `INSERT INTO observations (entity_id, content) SELECT entity_id, 'a short-lived one' FROM observations WHERE id = $1 RETURNING id`, [obs])).rows[0].id;
  await t.db.query(`INSERT INTO deep_moves (observation_id, move, by, rule) VALUES ($1, 'to_deep', 'http:dashboard', 'by_hand')`, [gone]);
  await t.db.query(`DELETE FROM observations WHERE id = $1`, [gone]);
  assert.deepEqual((await t.db.query(`SELECT 1 FROM deep_moves WHERE observation_id = $1`, [gone])).rows, []);
});
