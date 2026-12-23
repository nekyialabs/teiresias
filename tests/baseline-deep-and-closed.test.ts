/**
 * The schema's own refusals around the deep and what is closed: a keep on an
 * observation, a closed entity, the deep ledger (deep_moves) and its shape
 * rules, and touched_at. These are database constraints, tried with raw
 * rows; the verbs that write them are tested in deep-moves.test.ts and
 * closed-entities.test.ts.
 */

import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
let tova: number;
let obs: number;

before(async () => {
  t = await startTestDb();
  tova = (await t.db.query<{ id: number }>(
    `INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person') RETURNING id`)).rows[0].id;
  obs = (await t.db.query<{ id: number }>(
    `INSERT INTO observations (entity_id, content) VALUES ($1, 'planted the rowan') RETURNING id`, [tova])).rows[0].id;
});

after(async () => {
  await t.stop();
});

const newObservation = async (content: string): Promise<number> =>
  (await t.db.query<{ id: number }>(
    `INSERT INTO observations (entity_id, content) VALUES ($1, $2) RETURNING id`, [tova, content])).rows[0].id;

test("a fresh memory and a fresh entity are neither kept, touched nor closed", async () => {
  const fresh = await newObservation("a fresh thing");
  const row = (await t.db.query(
    `SELECT kept_at, kept_reason, touched_at FROM observations WHERE id = $1`, [fresh])).rows[0];
  assert.deepEqual(row, { kept_at: null, kept_reason: null, touched_at: null });
  const e = (await t.db.query(`SELECT closed_at, closed_reason FROM entities WHERE id = $1`, [tova])).rows[0];
  assert.deepEqual(e, { closed_at: null, closed_reason: null });
});

test("a keep needs its reason, a reason of one to 200 characters, and only a kept row has one", async () => {
  const id = await newObservation("the day we planted it");
  await assert.rejects(t.db.query(`UPDATE observations SET kept_at = NOW() WHERE id = $1`, [id]), /observations_kept_check/);
  await assert.rejects(t.db.query(`UPDATE observations SET kept_reason = 'why' WHERE id = $1`, [id]), /observations_kept_check/);
  await assert.rejects(t.db.query(`UPDATE observations SET kept_at = NOW(), kept_reason = $2 WHERE id = $1`, [id, "x".repeat(201)]),
    /observations_kept_check/);
  await assert.rejects(t.db.query(`UPDATE observations SET kept_at = NOW(), kept_reason = '   ' WHERE id = $1`, [id]),
    /observations_kept_check/);
  await t.db.query(`UPDATE observations SET kept_at = NOW(), kept_reason = 'the day we planted it' WHERE id = $1`, [id]);
  // The longest reason goes in, and unkeeping clears both together.
  await t.db.query(`UPDATE observations SET kept_reason = $2 WHERE id = $1`, [id, "x".repeat(200)]);
  await assert.rejects(t.db.query(`UPDATE observations SET kept_at = NULL WHERE id = $1`, [id]), /observations_kept_check/);
  await t.db.query(`UPDATE observations SET kept_at = NULL, kept_reason = NULL WHERE id = $1`, [id]);
  const row = (await t.db.query(`SELECT kept_at, kept_reason FROM observations WHERE id = $1`, [id])).rows[0];
  assert.deepEqual(row, { kept_at: null, kept_reason: null });
});

test("an edit's touch can be stamped on a memory, kept or not", async () => {
  await t.db.query(`UPDATE observations SET touched_at = NOW() WHERE id = $1`, [obs]);
  const row = (await t.db.query<{ touched: boolean }>(`SELECT touched_at IS NOT NULL AS touched FROM observations WHERE id = $1`, [obs])).rows[0];
  assert.equal(row.touched, true);
});

test("a closed entity needs its reason, of one to 200 characters, and only a closed one has one", async () => {
  const e = (await t.db.query<{ id: number }>(
    `INSERT INTO entities (name, entity_type) VALUES ('The old flat', 'place') RETURNING id`)).rows[0].id;
  await assert.rejects(t.db.query(`UPDATE entities SET closed_at = NOW() WHERE id = $1`, [e]), /entities_closed_check/);
  await assert.rejects(t.db.query(`UPDATE entities SET closed_reason = 'gone' WHERE id = $1`, [e]), /entities_closed_check/);
  await assert.rejects(t.db.query(`UPDATE entities SET closed_at = NOW(), closed_reason = '  ' WHERE id = $1`, [e]), /entities_closed_check/);
  await assert.rejects(t.db.query(`UPDATE entities SET closed_at = NOW(), closed_reason = $2 WHERE id = $1`, [e, "x".repeat(201)]),
    /entities_closed_check/);
  await t.db.query(`UPDATE entities SET closed_at = NOW(), closed_reason = 'a test' WHERE id = $1`, [e]);
  await t.db.query(`UPDATE entities SET closed_at = NULL, closed_reason = NULL WHERE id = $1`, [e]);
});

test("the ledger takes the moves each actor may make, and refuses the daemon as the mind", async () => {
  const id = await newObservation("a thing the ledger knows");
  const move = (by: string, mv: string, rule: string | null, reason: string | null = null) => t.db.query(
    `INSERT INTO deep_moves (observation_id, move, by, rule, reason) VALUES ($1, $2, $3, $4, $5)`, [id, mv, by, rule, reason]);
  await move("daemon:archive", "to_deep", "light");
  await move("daemon:archive", "to_deep", "medium");
  await move("self", "to_deep", "let_go");
  await move("self", "to_deep", "let_go", "I am done carrying it");
  await move("self", "rescued", null);
  await move("self", "kept", null, "the day we planted it");
  await move("self", "unkept", null);
  await move("self:tend", "to_deep", "consolidation");
  await move("self:tend", "to_deep", "let_go");
  assert.equal((await t.db.query(`SELECT 1 FROM deep_moves WHERE observation_id = $1`, [id])).rows.length, 9);

  // self lets go only: a gist is accepted in tend (self:tend), never as self.
  await assert.rejects(move("self", "to_deep", "consolidation"), /deep_moves_shape_check/);
  // The daemon is never the mind: its rules are its own, and nothing it does
  // can be written as a move of the mind.
  await assert.rejects(move("self", "to_deep", "light"), /deep_moves_shape_check/);
  await assert.rejects(move("self", "to_deep", "medium"), /deep_moves_shape_check/);
  await assert.rejects(move("self", "to_deep", null), /deep_moves_shape_check/);
  await assert.rejects(move("daemon:archive", "to_deep", "let_go"), /deep_moves_shape_check/);
  await assert.rejects(move("daemon:archive", "to_deep", null), /deep_moves_shape_check/);
  await assert.rejects(move("daemon:archive", "rescued", null), /deep_moves_shape_check/);
  await assert.rejects(move("daemon:archive", "kept", null, "x"), /deep_moves_shape_check/);
  await assert.rejects(move("self", "rescued", "let_go"), /deep_moves_shape_check/);
  assert.equal((await t.db.query(`SELECT 1 FROM deep_moves WHERE observation_id = $1`, [id])).rows.length, 9, "nothing refused was written");
});

test("the ledger refuses an actor, a move, a rule or a reason it does not know", async () => {
  const id = await newObservation("another thing the ledger knows");
  const move = (by: string, mv: string, rule: string | null, reason: string | null = null) => t.db.query(
    `INSERT INTO deep_moves (observation_id, move, by, rule, reason) VALUES ($1, $2, $3, $4, $5)`, [id, mv, by, rule, reason]);
  await assert.rejects(move("daemon:night", "to_deep", "light"), /deep_moves_by_check/);
  await assert.rejects(move("self", "forgot", null), /deep_moves_move_check/);
  await assert.rejects(move("self", "to_deep", "whim"), /deep_moves_rule_check/);
  // A keep always has a reason, of one to 200 characters; any other move may carry one.
  await assert.rejects(move("self", "kept", null), /deep_moves_reason_check/);
  await assert.rejects(move("self", "kept", null, "   "), /deep_moves_reason_check/);
  await assert.rejects(move("self", "to_deep", "let_go", "x".repeat(201)), /deep_moves_reason_check/);
  await move("self", "to_deep", "let_go", "x".repeat(200));
  assert.equal((await t.db.query(`SELECT 1 FROM deep_moves WHERE observation_id = $1`, [id])).rows.length, 1);
});

test("a memory the mind deletes takes its moves with it", async () => {
  const gone = await newObservation("a passing thing");
  const stays = await newObservation("a thing that stays");
  for (const o of [gone, stays]) {
    await t.db.query(`INSERT INTO deep_moves (observation_id, move, by, rule) VALUES ($1, 'to_deep', 'daemon:archive', 'light')`, [o]);
  }
  await t.db.query(`DELETE FROM observations WHERE id = $1`, [gone]);
  assert.equal((await t.db.query(`SELECT 1 FROM deep_moves WHERE observation_id = $1`, [gone])).rows.length, 0);
  assert.equal((await t.db.query(`SELECT 1 FROM deep_moves WHERE observation_id = $1`, [stays])).rows.length, 1);
});
