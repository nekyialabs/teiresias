// Landing honesty (audit 4, PR 6): a landing marks seen only what it showed, labels each block it drew, and the
// accepts in tend write once and say where they came from.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { handleMindOrient } from "../src/tools/ritual/orient";
import { handleMindGround } from "../src/tools/ritual/ground";
import { handleMindProposals } from "../src/tools/ritual/tend";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
const real = { error: console.error };

before(async () => {
  t = await startTestDb();
});

after(async () => {
  console.error = real.error;
  await t.stop();
});

beforeEach(async () => {
  console.error = () => {};
  await t.db.exec(`
    TRUNCATE landings, landing_log, startles, house_notices, daemon_proposals, mind_lexicon, citations, identity,
             journals, threads RESTART IDENTITY CASCADE;
  `);
});

const count = async (sql: string, params: unknown[] = []): Promise<number> =>
  Number((await t.db.query<{ n: number }>(sql, params)).rows[0].n);

async function seedObservation(content: string): Promise<number> {
  const e = (await t.db.query<{ id: number }>(
    `INSERT INTO entities (name, entity_type) VALUES ('honesty-' || md5(random()::text), 'concept') RETURNING id`)).rows[0].id;
  return (await t.db.query<{ id: number }>(`INSERT INTO observations (entity_id, content) VALUES ($1, $2) RETURNING id`, [e, content])).rows[0].id;
}

test("a landing marks seen only the startles it showed; the rest wait for the next landing", async () => {
  for (let i = 1; i <= 5; i++) {
    await t.db.query(`INSERT INTO startles (content, valence, arousal, created_at) VALUES ($1, -0.8, 0.9, NOW() - ($2 || ' minutes')::interval)`,
      [`startle number ${i}`, String(10 - i)]);
  }
  const first = await handleMindOrient(t.env, {});
  const shownFirst = first.match(/startle number \d/g) ?? [];
  assert.equal(shownFirst.length, 3, "three shown");
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM startles WHERE acknowledged_at IS NOT NULL`), 3, "only the three shown are seen");

  const second = await handleMindOrient(t.env, {});
  const shownSecond = second.match(/startle number \d/g) ?? [];
  assert.equal(shownSecond.length, 2, "the two left over are shown next");
  assert.deepEqual([...new Set([...shownFirst, ...shownSecond])].sort(), [1, 2, 3, 4, 5].map((i) => `startle number ${i}`));
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM startles WHERE acknowledged_at IS NULL`), 0);
});

test("house notices are their own section in the landing log, not counted as the next block", async () => {
  await t.db.query(`INSERT INTO house_notices (kind, subject, was_on, is_on) VALUES ('switch', 'dreams', false, true)`);
  await handleMindOrient(t.env, {});
  const { sections } = (await t.db.query<{ sections: Array<{ key: string; shown: number | null }> }>(
    `SELECT sections FROM landing_log WHERE tool = 'ritual_orient' ORDER BY id DESC LIMIT 1`)).rows[0];
  const keys = sections.map((s) => s.key);
  assert.ok(keys.includes("house_notices"), `sections: ${keys.join(", ")}`);
  assert.equal(sections.find((s) => s.key === "house_notices")?.shown, 1);
  assert.ok(!keys.includes("growth"), "a mind that grew nothing has no growth section");
});

test("a lexicon accept that races a reject writes nothing, and two accepts write once", async () => {
  const id = (await t.db.query<{ id: number }>(
    `INSERT INTO daemon_proposals (proposal_type, lexicon_term, reason, status) VALUES ('lexicon_addition', 'brackish', 'recurs', 'pending') RETURNING id`)).rows[0].id;
  const replies = await Promise.all([
    handleMindProposals(t.env, { action: "accept", proposal_id: id, valence: -0.2, arousal: 0.3 }),
    handleMindProposals(t.env, { action: "accept", proposal_id: id, valence: 0.9, arousal: 0.9 }),
  ]);
  assert.equal(replies.filter((r) => /not found or already resolved/.test(r)).length, 1, replies.join(" | "));
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM mind_lexicon WHERE term = 'brackish'`), 1);

  // Already resolved (rejected) by the time the accept comes: the claim fails and the word the mind gave stays as it was.
  const id2 = (await t.db.query<{ id: number }>(
    `INSERT INTO daemon_proposals (proposal_type, lexicon_term, reason, status) VALUES ('lexicon_addition', 'brackish', 'recurs', 'rejected') RETURNING id`)).rows[0].id;
  const before = (await t.db.query(`SELECT valence, arousal FROM mind_lexicon WHERE term = 'brackish'`)).rows[0];
  assert.match(await handleMindProposals(t.env, { action: "accept", proposal_id: id2, valence: 0.5, arousal: 0.5 }), /not found or already resolved/);
  assert.deepEqual((await t.db.query(`SELECT valence, arousal FROM mind_lexicon WHERE term = 'brackish'`)).rows[0], before);
});

test("a spine row accepted in tend cites the memory it was seeded from and the proposal", async () => {
  const obs = await seedObservation("I keep the lamp lit for whoever comes late.");
  const id = (await t.db.query<{ id: number }>(
    `INSERT INTO daemon_proposals (proposal_type, from_obs_id, reason, confidence, status) VALUES ('identity_addition', $1, 'recurs', 0.65, 'pending') RETURNING id`,
    [obs])).rows[0].id;
  const reply = await handleMindProposals(t.env, { action: "accept", proposal_id: id, section: "texture.lamp" });
  assert.match(reply, /Spine row added/);
  const row = (await t.db.query<{ id: number }>(`SELECT id FROM identity WHERE section = 'texture.lamp'`)).rows[0];
  const cites = (await t.db.query<{ source_table: string; source_id: string; role: string }>(
    `SELECT source_table, source_id, role FROM citations WHERE derived_table = 'identity' AND derived_id = $1 ORDER BY role`, [row.id])).rows;
  assert.deepEqual(cites, [
    { source_table: "observations", source_id: String(obs), role: "inferred_from" },
    { source_table: "daemon_proposals", source_id: String(id), role: "proposed_by" },
  ]);
});

test("ground ends a journal or a completion in ... only when it was cut", async () => {
  await t.db.query(`INSERT INTO journals (entry_date, content) VALUES ('2026-11-27', 'A short day.')`);
  await t.db.query(`INSERT INTO journals (entry_date, content) VALUES ('2026-11-26', $1)`, ["long ".repeat(60)]);
  const out = await handleMindGround(t.env);
  assert.match(out, /2026-11-27: A short day\.(?!\.\.\.)/);
  assert.match(out, /2026-11-26: (long ){30}\.\.\./);
});
