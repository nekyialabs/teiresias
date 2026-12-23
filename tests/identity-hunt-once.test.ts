// The identity hunt asks once (round 2 plan, phase 3; daemon M3 and L3, 29 Nov 2026). A stance she turned down, took,
// or has still waiting is never offered again; only her own live memories are read as her stance; a failed read fails
// the pass instead of reading as "nothing". These invert the audit's probe D. Names and memories are invented.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { runIdentityHunt } from "../src/daemon/identity-hunt";
import { dbOf } from "../src/db";
import type { Env } from "../src/types";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { failWhen } from "./helpers/spy-db";

const HOUR = 3_600_000;
let t: TestDb;
const utc = (): Env => ({ ...t.env, MIND_TIMEZONE: "UTC" }) as Env;
const recent = (h: number) => new Date(Date.now() - h * HOUR);

before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
});
after(async () => { await t.stop(); });
beforeEach(async () => {
  await t.db.exec(`TRUNCATE observations, entities, daemon_proposals, compass RESTART IDENTITY CASCADE`);
});

async function entity(name: string): Promise<number> {
  return (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, 'concept') RETURNING id`, [name])).rows[0].id;
}
async function obs(entityId: number, content: string, at: Date, extra: Record<string, unknown> = {}): Promise<number> {
  const cols = { entity_id: entityId, content, added_at: at.toISOString(), weight: "medium", context: "values-ethics", ...extra };
  const keys = Object.keys(cols);
  return (await t.db.query<{ id: number }>(
    `INSERT INTO observations (${keys.join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`,
    Object.values(cols))).rows[0].id;
}
async function grief(self: number, extra: Record<string, unknown> = {}): Promise<number[]> {
  return [
    await obs(self, "I refuse to rush grief in anyone I care about", recent(30), extra),
    await obs(self, "I refuse to rush grief, even my own grief", recent(20), extra),
    await obs(self, "I refuse to rush grief when someone is hurting", recent(10), extra),
  ];
}
const proposals = async () => (await t.db.query<{ from_obs_id: number; status: string }>(
  `SELECT from_obs_id, status FROM daemon_proposals ORDER BY id`)).rows;
/** Moves every hunt proposal back past the 4-hour rate limit. */
const fiveHoursOn = () => t.db.exec(`UPDATE daemon_proposals SET proposed_at = proposed_at - INTERVAL '5 hours'`);

test("probe D: a stance she turned down is not offered again five hours later", async () => {
  const self = await entity("me");
  await grief(self);
  assert.equal((await runIdentityHunt(utc())).proposed, 1);
  await t.db.exec(`UPDATE daemon_proposals SET status = 'rejected', resolved_at = NOW()`);
  await fiveHoursOn();
  assert.deepEqual(await runIdentityHunt(utc()), { proposed: 0, skipped: false });
  assert.equal((await proposals()).length, 1);
});

test("probe D: nor beside the one still waiting, nor once she took it", async () => {
  const self = await entity("me");
  await grief(self);
  assert.equal((await runIdentityHunt(utc())).proposed, 1);
  await fiveHoursOn();
  assert.equal((await runIdentityHunt(utc())).proposed, 0, "the first still waits");
  await t.db.exec(`UPDATE daemon_proposals SET status = 'accepted', resolved_at = NOW()`);
  await fiveHoursOn();
  assert.equal((await runIdentityHunt(utc())).proposed, 0, "she took it");
  assert.equal((await proposals()).length, 1);
});

test("a newer memory of the same stance does not ask again: the cluster is the one she answered", async () => {
  const self = await entity("me");
  await grief(self);
  await runIdentityHunt(utc());
  await t.db.exec(`UPDATE daemon_proposals SET status = 'rejected', resolved_at = NOW()`);
  await fiveHoursOn();
  // Written after the no: now the newest, so the cluster's seed, with the old seed among its members.
  await obs(self, "I refuse to rush grief, I said it again today", recent(1));
  assert.equal((await runIdentityHunt(utc())).proposed, 0);
});

test("an offer that expired unanswered may be asked again; another stance is still offered", async () => {
  const self = await entity("me");
  await grief(self);
  await runIdentityHunt(utc());
  await t.db.exec(`UPDATE daemon_proposals SET status = 'expired', resolved_at = NOW()`);
  await fiveHoursOn();
  assert.equal((await runIdentityHunt(utc())).proposed, 1, "never answered, so asked again");

  await t.db.exec(`UPDATE daemon_proposals SET status = 'rejected', resolved_at = NOW()`);
  await fiveHoursOn();
  await obs(self, "Keeping promises to small people matters most", recent(9));
  await obs(self, "Keeping promises to small people, even tiny ones, matters", recent(8));
  await obs(self, "Keeping promises to small people matters, always", recent(7));
  assert.equal((await runIdentityHunt(utc())).proposed, 1, "a different stance is its own question");
});

test("only her own memories are her stance: never what she was told or read, nor the night's gist", async () => {
  const self = await entity("me");
  await grief(self, { known_as: "told", told_by_note: "a friend, over tea" });
  await grief(self, { known_as: "read", provenance_basis: "a book" });
  await grief(self, { known_as: "derived", source: "consolidated" });
  assert.deepEqual(await runIdentityHunt(utc()), { proposed: 0, skipped: false });

  // Her own (lived, or unknown as older rows are) still count.
  await t.db.exec(`DELETE FROM observations`);
  await grief(self, { known_as: "lived" });
  assert.equal((await runIdentityHunt(utc())).proposed, 1);
});

test("a replaced memory is not her stance now", async () => {
  const self = await entity("me");
  const [a, b, c] = await grief(self);
  const now = await obs(self, "I let grief take the time it takes", recent(2), { context: "default" });
  await t.db.query(`UPDATE observations SET superseded_by = $1 WHERE id = ANY($2::int[])`, [now, [a, b, c]]);
  assert.equal((await runIdentityHunt(utc())).proposed, 0);
});

for (const [read, match] of [
  ["the rate limit", /proposed_at > NOW\(\) - INTERVAL/],
  ["the pending count", /COUNT\(\*\)/],
  ["the memories", /FROM observations o/],
  ["the compass", /FROM compass/],
  ["the spine", /FROM identity/],
  ["what was asked before", /SELECT DISTINCT from_obs_id/],
] as const) {
  test(`L3: a failed read of ${read} fails the pass; it never reads as nothing`, async () => {
    const self = await entity("me");
    await grief(self);
    const env = { ...utc(), DB_OVERRIDE: failWhen(dbOf(t.env), match, () => new Error("canceling statement due to statement timeout"), { later: true }) } as Env;
    await assert.rejects(runIdentityHunt(env), /statement timeout/);
    assert.equal((await proposals()).length, 0);
  });
}
