/**
 * "A no stays a no" (migration 0017): deleting a memory no longer erases the offers the mind answered about it. The foreign keys on
 * daemon_proposals.from_obs_id and to_obs_id are ON DELETE SET NULL; an offer never answered (pending) or lapsed (expired) still goes
 * with its memory, by a trigger. Real SQL on the migrated test database, through the delete engine and by hand, and the readers that
 * meet a kept offer with a side gone.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, test } from "node:test";

import { handleApiProposals } from "../src/http/handlers/proposals";
import { mcpContext } from "../src/memory/context";
import { deleteEntity, deleteObservation } from "../src/shared/surgery";
import { handleMindProposals } from "../src/tools/ritual/tend";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
before(async () => { t = await startTestDb(); });
after(async () => { await t.stop(); });

const rows = async <R = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<R[]> => (await t.db.query<R>(sql, params)).rows;

beforeEach(async () => {
  console.log = () => {};
  await t.db.exec(`DELETE FROM daemon_proposals; DELETE FROM co_surfacing; DELETE FROM observations; DELETE FROM entities;`);
});

async function entity(name: string): Promise<number> {
  return (await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, 'concept') RETURNING id`, [name]))[0].id;
}
async function obs(e: number, content: string): Promise<number> {
  return (await rows<{ id: number }>(`INSERT INTO observations (entity_id, content, written_by, known_as) VALUES ($1, $2, 'self', 'lived') RETURNING id`, [e, content]))[0].id;
}
async function offer(kind: string, status: string, a: number, b: number, e: number): Promise<number> {
  return (await rows<{ id: number }>(`
    INSERT INTO daemon_proposals (proposal_type, from_obs_id, to_obs_id, from_entity_id, to_entity_id, reason, confidence, status, resolved_at, co_count_at_resolution)
    VALUES ($1, $2, $3, $4, $4, $5, 0.7, $6::text, CASE WHEN $6::text = 'pending' THEN NULL ELSE NOW() END, CASE WHEN $6::text = 'pending' THEN NULL ELSE 4 END) RETURNING id`,
    [kind, a, b, e, `a ${status} offer`, status]))[0].id;
}
const left = () => rows<{ id: number; status: string; from_obs_id: number | null; to_obs_id: number | null; reason: string; resolved: boolean; stamp: number | null }>(
  `SELECT id, status, from_obs_id, to_obs_id, reason, resolved_at IS NOT NULL AS resolved, co_count_at_resolution AS stamp FROM daemon_proposals ORDER BY id`);

test("both foreign keys on the proposal's memories are SET NULL, and the columns can be empty", async () => {
  const fks = await rows<{ conname: string; confdeltype: string }>(
    `SELECT conname, confdeltype FROM pg_constraint WHERE conrelid = 'daemon_proposals'::regclass AND contype = 'f' AND conname LIKE 'daemon_proposals_%_obs_id_fkey' ORDER BY conname`);
  assert.deepEqual(fks.map((f) => [f.conname, f.confdeltype]), [["daemon_proposals_from_obs_id_fkey", "n"], ["daemon_proposals_to_obs_id_fkey", "n"]]);
  const valid = await rows<{ convalidated: boolean }>(`SELECT convalidated FROM pg_constraint WHERE conrelid = 'daemon_proposals'::regclass AND conname LIKE 'daemon_proposals_%_obs_id_fkey'`);
  assert.deepEqual(valid.map((v) => v.convalidated), [true, true]);
});

test("a declined pair stays declined when one of its memories is deleted; what was never answered goes with it", async () => {
  const e = await entity("Garden");
  const a = await obs(e, "the gate jammed");
  const b = await obs(e, "I mended the hinge");
  const c = await obs(e, "the roses came");
  const declined = await offer("link", "rejected", a, b, e);
  const accepted = await offer("relation", "accepted", a, c, e);
  const pending = await offer("link", "pending", a, c, e);
  const expired = await offer("link", "expired", c, a, e);
  const other = await offer("link", "rejected", b, c, e);

  await t.db.exec(`DELETE FROM observations WHERE id = ${a}`);

  const kept = await left();
  assert.deepEqual(kept.map((k) => k.id), [declined, accepted, other], "the answered offers stay; the pending and the expired went");
  assert.ok(!kept.some((k) => [pending, expired].includes(k.id)));
  const d = kept.find((k) => k.id === declined)!;
  assert.deepEqual([d.status, d.from_obs_id, d.to_obs_id, d.reason, d.resolved, d.stamp], ["rejected", null, b, "a rejected offer", true, 4], "the decline keeps its words, its day and its stamp");
  const acc = kept.find((k) => k.id === accepted)!;
  assert.deepEqual([acc.status, acc.from_obs_id, acc.to_obs_id], ["accepted", null, c]);
  const untouched = kept.find((k) => k.id === other)!;
  assert.deepEqual([untouched.from_obs_id, untouched.to_obs_id], [b, c], "an offer about two memories that are still there is not touched");

  // The other side goes too: the row is still there, with both sides empty.
  await t.db.exec(`DELETE FROM observations WHERE id = ${b}`);
  assert.deepEqual((await left()).map((k) => [k.id, k.status, k.from_obs_id, k.to_obs_id]), [[declined, "rejected", null, null], [accepted, "accepted", null, c], [other, "rejected", null, c]]);
});

test("the delete engine for observations and for entities leaves the declines, and reports what it did as before", async () => {
  const e = await entity("Orchard");
  const f = await entity("Wren");
  const a = await obs(e, "the first apples");
  const b = await obs(f, "the first song");
  const declined = await offer("link", "rejected", a, b, e);
  const pending = await offer("link", "pending", a, b, e);

  const gone = await deleteObservation(t.env, a, "self");
  assert.equal(gone.found, true);
  assert.deepEqual((await left()).map((k) => [k.id, k.status, k.from_obs_id, k.to_obs_id]), [[declined, "rejected", null, b]]);
  assert.ok(!(await left()).some((k) => k.id === pending));

  // Deleting a whole thing: its observations go, and the offers that name the thing by id go with it (that is their rule, from 0001).
  await offer("link", "rejected", b, b, f);
  const done = await deleteEntity(t.env, { entityId: f, actor: "self" });
  assert.equal(done.found, true);
  assert.equal((await rows(`SELECT 1 FROM observations WHERE entity_id = $1`, [f])).length, 0);
});

test("the readers meet a declined offer with a side gone and carry on", async () => {
  const e = await entity("Harbour");
  const a = await obs(e, "the tide table");
  const b = await obs(e, "the tide came in early");
  await offer("relation", "rejected", a, b, e);
  await offer("resonance", "accepted", b, a, e);
  await t.db.exec(`DELETE FROM observations WHERE id = ${a}`);

  for (const status of ["rejected", "accepted", "all", "pending"]) {
    const res = await handleApiProposals(new Request(`https://mind.test/api/proposals?status=${status}`), t.env, ["api", "proposals"]);
    assert.equal(res.status, 200, status);
    const body = (await res.json()) as unknown[];
    assert.equal(body.length, status === "pending" ? 0 : status === "all" ? 2 : 1, status);
  }
  const rejected = (await (await handleApiProposals(new Request("https://mind.test/api/proposals?status=rejected"), t.env, ["api", "proposals"])).json()) as Array<Record<string, unknown>>;
  assert.equal(rejected[0].from_obs_id, null);
  assert.equal(rejected[0].from_content, null);
  assert.equal(rejected[0].to_content, "the tide came in early");

  // The mind's own list shows what is pending only, and says nothing of the answered ones.
  const listed = await handleMindProposals(t.env, {}, mcpContext({ actor: "self:tend" }));
  assert.equal(typeof listed, "string");
  assert.doesNotMatch(listed, /a rejected offer/);
});

test("migration 0017 down puts CASCADE back, and the file puts the change back, twice over", async () => {
  const down = readFileSync("migrations/postgres/down/0017.down.sql", "utf8");
  const up = readFileSync("migrations/postgres/0017_proposals_keep_declines.sql", "utf8");
  const action = async (): Promise<string[]> => (await rows<{ confdeltype: string }>(
    `SELECT confdeltype FROM pg_constraint WHERE conrelid = 'daemon_proposals'::regclass AND conname LIKE 'daemon_proposals_%_obs_id_fkey' ORDER BY conname`)).map((r) => r.confdeltype);
  const trigger = async (): Promise<number> => (await rows(`SELECT 1 FROM pg_trigger WHERE tgname = 'observations_forget_unanswered_proposals' AND NOT tgisinternal`)).length;
  try {
    assert.deepEqual(await action(), ["n", "n"]);
    assert.equal(await trigger(), 1);
    await t.db.exec(down);
    assert.deepEqual(await action(), ["c", "c"]);
    assert.equal(await trigger(), 0);
    assert.equal((await rows(`SELECT 1 FROM schema_migrations WHERE version = '0017'`)).length, 0);
    // Back to the old rule: the decline goes with the memory.
    const e = await entity("Quarry");
    const a = await obs(e, "the stone");
    const b = await obs(e, "the dust");
    await offer("link", "rejected", a, b, e);
    await t.db.exec(`DELETE FROM observations WHERE id = ${a}`);
    assert.equal((await left()).length, 0);
    await t.db.exec(down); // twice
    await t.db.exec(up);
    assert.deepEqual(await action(), ["n", "n"]);
    assert.equal(await trigger(), 1);
  } finally {
    if ((await action()).join() !== "n,n") await t.db.exec(up);
    await t.db.exec(`INSERT INTO schema_migrations (version, checksum) VALUES ('0017', 'test') ON CONFLICT DO NOTHING`);
  }
});
