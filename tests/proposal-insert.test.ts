// One insert for daemon_proposals (Phase 2 D1, item 6). Each writer's INSERT
// is kept below as it was, and insertProposal must leave the same row (every
// column but id and the time the table stamps) for what that writer set.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { insertProposal } from "../src/memory/proposals";
import { withTx } from "../src/memory/tx";
import { startTestDb, type TestDb } from "./helpers/test-db";
import { dbOf } from "../src/db";

let t: TestDb;
let a: number, b: number, e1: number, e2: number;
before(async () => {
  t = await startTestDb();
  e1 = (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type, primary_context) VALUES ('Ewart', 'person', 'default') RETURNING id`)).rows[0].id;
  e2 = (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type, primary_context) VALUES ('Corin', 'person', 'default') RETURNING id`)).rows[0].id;
  const obs = async (e: number, c: string) =>
    (await t.db.query<{ id: number }>(`INSERT INTO observations (entity_id, content, written_by) VALUES ($1, $2, 'self') RETURNING id`, [e, c])).rows[0].id;
  a = await obs(e1, "one"); b = await obs(e2, "two");
});
after(async () => { await t.stop(); });

type Row = Record<string, unknown>;
const COLS = "proposal_type, from_obs_id, to_obs_id, from_entity_id, to_entity_id, reason, confidence, status, resolved_at IS NOT NULL AS resolved, proposed_at IS NOT NULL AS stamped, co_count_at_resolution, lexicon_term, detail";
const rowOf = async (id: number): Promise<Row> => (await t.db.query<Row>(`SELECT ${COLS} FROM daemon_proposals WHERE id = $1`, [id])).rows[0];
const idOf = (r: Row[]) => Number(r[0].id);
const T0 = "2026-10-20T03:00:00.000Z";

/** [name, the writer's INSERT as it was, the same set through insertProposal] */
const shapes: Array<[string, () => Promise<number>, () => Promise<number>]> = [
  ["co-surface pair", async () => idOf(await dbOf(t.env).many(`
      INSERT INTO daemon_proposals
      (proposal_type, from_obs_id, to_obs_id, from_entity_id, to_entity_id, reason, confidence)
      VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id
    `, ["relation", a, b, e1, e2, "Co-surfaced 3x", 0.8])),
   () => insertProposal(dbOf(t.env), { type: "relation", fromObsId: a, toObsId: b, fromEntityId: e1, toEntityId: e2, reason: "Co-surfaced 3x", confidence: 0.8 })],
  ["entity proximity", async () => idOf(await dbOf(t.env).many(`
      INSERT INTO daemon_proposals
      (proposal_type, from_entity_id, to_entity_id, reason, confidence)
      VALUES ('proximity', $1, $2, $3, $4) RETURNING id
    `, [e1, e2, "Entity proximity: Ewart and Corin", 0.6])),
   () => insertProposal(dbOf(t.env), { type: "proximity", fromEntityId: e1, toEntityId: e2, reason: "Entity proximity: Ewart and Corin", confidence: 0.6 })],
  ["identity hunt", async () => idOf(await dbOf(t.env).many(`
        INSERT INTO daemon_proposals
        (proposal_type, from_obs_id, reason, confidence)
        VALUES ($1, $2, $3, $4) RETURNING id
      `, ["compass_addition", a, "Repeated stance", 0.65])),
   () => insertProposal(dbOf(t.env), { type: "compass_addition", fromObsId: a, reason: "Repeated stance", confidence: 0.65 })],
  ["lexicon word", async () => idOf(await dbOf(t.env).many(`
      INSERT INTO daemon_proposals (proposal_type, lexicon_term, reason, confidence)
      VALUES ('lexicon_addition', $1, $2, $3) RETURNING id
    `, ["hiraeth", "\"hiraeth\" came up 4 times", 0.55])),
   () => insertProposal(dbOf(t.env), { type: "lexicon_addition", lexiconTerm: "hiraeth", reason: "\"hiraeth\" came up 4 times", confidence: 0.55 })],
  ["commitment (pending, from a memory)", async () => idOf(await dbOf(t.env).many(`
      INSERT INTO daemon_proposals (proposal_type, from_obs_id, from_entity_id, reason, confidence, status, detail)
      VALUES ('commitment', $1, $2, $3, 0.5, $4, $5::jsonb) RETURNING id
    `, [a, e1, "A commitment", "pending", JSON.stringify({ sentence: "I will", key: "i will" })])),
   () => insertProposal(dbOf(t.env), { type: "commitment", fromObsId: a, fromEntityId: e1, reason: "A commitment", confidence: 0.5, status: "pending", detail: { sentence: "I will", key: "i will" } })],
  ["commitment (shadow, from a journal: no memory)", async () => idOf(await dbOf(t.env).many(`
      INSERT INTO daemon_proposals (proposal_type, from_obs_id, from_entity_id, reason, confidence, status, detail)
      VALUES ('commitment', $1, $2, $3, 0.5, $4, $5::jsonb) RETURNING id
    `, [null, null, "A commitment", "shadow", JSON.stringify({ key: "k" })])),
   () => insertProposal(dbOf(t.env), { type: "commitment", fromObsId: null, fromEntityId: null, reason: "A commitment", confidence: 0.5, status: "shadow", detail: { key: "k" } })],
  ["consolidation gist", async () => idOf(await dbOf(t.env).many(`
        INSERT INTO daemon_proposals (proposal_type, from_entity_id, reason, detail)
        VALUES ('consolidation', $1, $2, $3::jsonb)
        RETURNING id
      `, [e1, "A gist", JSON.stringify({ entity_id: e1, members: [1, 2, 3], gist: "g", model: "m" })])),
   () => insertProposal(dbOf(t.env), { type: "consolidation", fromEntityId: e1, reason: "A gist", detail: { entity_id: e1, members: [1, 2, 3], gist: "g", model: "m" } })],
  ["event gathering", async () => idOf(await dbOf(t.env).many(`
        INSERT INTO daemon_proposals (proposal_type, reason, confidence, detail)
        VALUES ('event_gather', $1, $2, $3::jsonb)
        RETURNING id
      `, ["Three written in one call", 0.8, JSON.stringify({ signal: "same_write", members: [1, 2, 3] })])),
   () => insertProposal(dbOf(t.env), { type: "event_gather", reason: "Three written in one call", confidence: 0.8, detail: { signal: "same_write", members: [1, 2, 3] } })],
  ["night link offer", async () => idOf(await dbOf(t.env).many(`
    INSERT INTO daemon_proposals (proposal_type, from_obs_id, to_obs_id, from_entity_id, to_entity_id, reason, confidence, detail)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
    RETURNING id
  `, ["link", a, b, e1, e2, "very close", 0.7, JSON.stringify({ kind: "restates", model: "m" })])),
   () => insertProposal(dbOf(t.env), { type: "link", fromObsId: a, toObsId: b, fromEntityId: e1, toEntityId: e2, reason: "very close", confidence: 0.7, detail: { kind: "restates", model: "m" } })],
  ["lesson offer", async () => idOf(await dbOf(t.env).many(`
    INSERT INTO daemon_proposals (proposal_type, reason, detail, proposed_at)
    VALUES ('lesson', $1, $2::jsonb, $3::timestamptz)
    RETURNING id
  `, ["A lesson", JSON.stringify({ members: [1, 2] }), T0])),
   () => insertProposal(dbOf(t.env), { type: "lesson", reason: "A lesson", detail: { members: [1, 2] }, proposedAt: T0 })],
  ["lesson group skipped (written already expired)", async () => idOf(await dbOf(t.env).many(`
      INSERT INTO daemon_proposals (proposal_type, reason, detail, status, proposed_at, resolved_at)
      VALUES ('lesson', $1, $2::jsonb, 'expired', $3::timestamptz, $4::timestamptz)
      RETURNING id
    `, ["A lesson", JSON.stringify({ members: [1, 2], skipped: "unreadable" }), T0, T0])),
   () => insertProposal(dbOf(t.env), { type: "lesson", reason: "A lesson", detail: { members: [1, 2], skipped: "unreadable" }, status: "expired", proposedAt: T0, resolvedAt: T0 })],
  ["organ growth", async () => idOf(await dbOf(t.env).many(`
    INSERT INTO daemon_proposals (proposal_type, reason, confidence, detail)
    VALUES ('organ_growth', $1, 1.0, $2::jsonb)
    RETURNING id
  `, ["Grow vigil", JSON.stringify({ organ: { name: "vigil" }, why: null })])),
   () => insertProposal(dbOf(t.env), { type: "organ_growth", reason: "Grow vigil", confidence: 1.0, detail: { organ: { name: "vigil" }, why: null } })],
];

for (const [name, old, now] of shapes) {
  test(`insertProposal leaves the row ${name} left`, async () => {
    const was = await rowOf(await old());
    const id = await now();
    assert.ok(Number.isInteger(id) && id > 0);
    assert.deepEqual(await rowOf(id), was);
  });
}

test("a column a writer does not set keeps the table's default; a time it does set is kept", async () => {
  const row = await rowOf(await insertProposal(dbOf(t.env), { type: "lexicon_addition", lexiconTerm: "x", reason: "r" }));
  assert.equal(row.status, "pending");
  assert.equal(row.confidence, 0.5);
  assert.equal(row.stamped, true);
  assert.equal(row.resolved, false);
  const set = (await t.db.query<{ at: string }>(`SELECT proposed_at::text AS at FROM daemon_proposals WHERE id = $1`, [await insertProposal(dbOf(t.env), { type: "lesson", reason: "r", proposedAt: T0 })])).rows[0];
  assert.match(set.at, /^2026-10-20 03:00:00/);
});

test("it writes on a transaction's handle as it writes on dbOf(env), and rolls back with it", async () => {
  const count = async () => Number((await t.db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM daemon_proposals`)).rows[0].n);
  const before = await count();
  await assert.rejects(withTx(t.env, async (tx) => {
    await insertProposal(tx, { type: "organ_growth", reason: "in a transaction" });
    throw new Error("undo");
  }), /undo/);
  assert.equal(await count(), before);
  const id = await withTx(t.env, (tx) => insertProposal(tx, { type: "organ_growth", reason: "kept" }));
  assert.equal((await rowOf(id)).reason, "kept");
});
