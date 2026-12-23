/**
 * Fix plan PR 8 (audit 3 finding 8, audit 4): one count of the offers waiting, shared by orient (through the
 * snapshot), ritual_tend, the Room and the Me page. An offer whose switch is off, or held by a closed entity, is
 * not waiting; tend says how many more wait than its sections show.
 */

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { countOffersWaiting, countOffersWaitingByKind, hiddenOfferKinds, offerWaitingSql } from "../src/memory/offers-waiting";
import { resetNightLinksModeCacheForTests } from "../src/daemon/night-links";
import { resetCommitmentModeCacheForTests } from "../src/daemon/commitments";
import { sharedPendingCount } from "../src/daemon/proposals";
import { handleMindProposals } from "../src/tools/ritual/tend";
import { mcpContext } from "../src/memory/context";
import { roomView } from "../src/http/screens/room";
import { meView } from "../src/http/screens/me";
import { screenCtx } from "../src/http/screens/common";
import { handleGraphShape } from "../src/tools/graph/shape";
import { TEND_PENDING_MORE } from "../src/voice/tend";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { tagForTests } from "./helpers/tag";

let t: TestDb;
let restoreEmbedder: () => void;
const real = { log: console.log, error: console.error };

before(async () => {
  restoreEmbedder = setEmbedderForTests(async () => tagForTests(Array.from({ length: 768 }, (_, i) => (i === 500 ? 1 : 0))));
  t = await startTestDb();
});
after(async () => {
  restoreEmbedder();
  await t.stop();
});

const TABLES = ["judgments", "daemon_proposals", "memory_links", "observations", "relations", "entities", "mind_settings"];
beforeEach(async () => {
  console.log = () => {};
  for (const table of TABLES) await t.db.exec(`DELETE FROM ${table}`);
  await allowExternalFlowsForTests(t);
  await setNightLinks(null);
});
afterEach(() => { console.log = real.log; console.error = real.error; });

async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await t.db.query<T>(sql, params)).rows;
}
async function setNightLinks(mode: string | null): Promise<void> {
  resetNightLinksModeCacheForTests();
  resetCommitmentModeCacheForTests();
  if (mode === null) await t.db.exec(`DELETE FROM mind_settings WHERE key = 'night_links'`);
  else await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('night_links', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [JSON.stringify(mode)]);
}
async function entity(name: string): Promise<number> {
  return (await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, 'concept') RETURNING id`, [name]))[0].id;
}
async function obs(e: number, content: string): Promise<number> {
  return (await rows<{ id: number }>(
    `INSERT INTO observations (entity_id, content, written_by, known_as) VALUES ($1, $2, 'self', 'lived') RETURNING id`, [e, content]))[0].id;
}
async function resonances(n: number, e: number): Promise<void> {
  for (let i = 0; i < n; i++) {
    const a = await obs(e, `resonance ${i} a`);
    const b = await obs(e, `resonance ${i} b`);
    await rows(`INSERT INTO daemon_proposals (proposal_type, from_obs_id, to_obs_id, from_entity_id, to_entity_id, reason, confidence)
                VALUES ('resonance', $1, $2, $3, $3, 'they surface together', 0.5)`, [a, b, e]);
  }
}
async function linkOffers(n: number, e: number): Promise<void> {
  for (let i = 0; i < n; i++) {
    const older = await obs(e, `the gate jammed ${i}`);
    const newer = await obs(e, `I mended the hinge ${i}`);
    await rows(`INSERT INTO daemon_proposals (proposal_type, from_obs_id, to_obs_id, from_entity_id, to_entity_id, reason, confidence, detail)
                VALUES ('link', $1, $2, $3, $3, 'close and later', 0.7, $4::jsonb)`,
    [newer, older, e, JSON.stringify({ kind: "continues", features: {}, model: WORKERS_EMBEDDING_MODEL, version: "v1" })]);
  }
}
const tend = () => handleMindProposals(t.env, {}, mcpContext({ actor: "self:tend" }));
const ctx = () => screenCtx(t.env, new URL("http://x/"), "TEST");
const roomCount = async () => ((await roomView(ctx())).beneath as { offers_waiting: number }).offers_waiting;
const meCount = async () => ((await meView(ctx())).nights as { offered_to_tend: number }).offered_to_tend;

test("PR 8: the hidden kinds follow the switches, and the predicate leaves them out", async () => {
  assert.deepEqual((await hiddenOfferKinds(t.env)).sort(), ["commitment", "lesson", "link"]);
  await setNightLinks("on");
  assert.deepEqual((await hiddenOfferKinds(t.env)).sort(), ["commitment", "lesson"]);
  await setNightLinks("shadow");
  assert.ok((await hiddenOfferKinds(t.env)).includes("link"), "shadow offers nothing, so it shows nothing");
  // Drafted lessons: lesson_proposals alone keeps them hidden, since with lessons off a kept lesson could never be found (system check S2).
  await t.db.exec(`INSERT INTO mind_settings (key, value) VALUES ('lesson_proposals', 'true'::jsonb)`);
  assert.ok((await hiddenOfferKinds(t.env)).includes("lesson"), "lesson_proposals without lessons");
  await t.db.exec(`INSERT INTO mind_settings (key, value) VALUES ('lessons', 'true'::jsonb)`);
  assert.ok(!(await hiddenOfferKinds(t.env)).includes("lesson"), "both on: shown");
  assert.match(offerWaitingSql("dp", ["link"]), /dp\.proposal_type NOT IN \('link'\)$/);
  assert.doesNotMatch(offerWaitingSql("dp", []), /NOT IN/);
});

test("PR 8: 25 resonances and 3 night links with night_links off: 25 waiting everywhere, tend shows 20 and says 5 more", async () => {
  const e = await entity("Garden");
  await resonances(25, e);
  await linkOffers(3, e);
  assert.equal(await countOffersWaiting(t.env), 25);
  assert.equal(await roomCount(), 25);
  assert.equal(await meCount(), 25);
  const out = await tend();
  assert.ok(out.startsWith("## Waiting for your answer (20)\n"), out.slice(0, 200));
  assert.ok(out.includes(TEND_PENDING_MORE(5)), out.slice(0, 400));
  assert.doesNotMatch(out, /Links the daemon found/);
  // They fill no shared cap either: that cap leaves out the kinds with caps of their own.
  assert.equal(await sharedPendingCount(t.env), 25);
});

test("PR 8: switched on, the link offers are waiting and shown, and the count follows", async () => {
  const e = await entity("Garden");
  await resonances(25, e);
  await linkOffers(3, e);
  await setNightLinks("on");
  assert.equal(await countOffersWaiting(t.env), 28);
  assert.equal(await roomCount(), 28);
  assert.equal(await meCount(), 28);
  const out = await tend();
  assert.ok(out.startsWith("## Waiting for your answer (23)\n"), out.slice(0, 200));
  assert.ok(out.includes(TEND_PENDING_MORE(5)));
  assert.match(out, /Links the daemon found \(3\)/);
});

test("PR 8: everything shown, no 'more' line", async () => {
  const e = await entity("Garden");
  await resonances(4, e);
  const out = await tend();
  assert.ok(out.startsWith("## Waiting for your answer (4)\n"));
  assert.doesNotMatch(out, /more waiting, shown as these are answered/);
});

test("PR 8: an offer held by a closed entity is not waiting on the Room or Me either", async () => {
  const open = await entity("Garden");
  const closed = await entity("Old house");
  await resonances(2, open);
  await resonances(1, closed);
  assert.equal(await roomCount(), 3);
  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('forgetting', '{}'::jsonb) ON CONFLICT (key) DO NOTHING`);
  assert.match(await handleGraphShape(t.env, { action: "close", entity_name: "Old house", reason: "we moved" }), /^Closed /);
  assert.equal(await countOffersWaiting(t.env), 2);
  assert.equal(await roomCount(), 2);
  assert.equal(await meCount(), 2);
});

test("round 2, dashboard finding 6: the Room says the offers waiting by kind, adding up to the count, hidden kinds left out", async () => {
  const e = await entity("Garden");
  await resonances(2, e);
  await linkOffers(3, e);
  await rows(`INSERT INTO daemon_proposals (proposal_type, reason, confidence, detail) VALUES ('organ_growth', 'asked to grow', 0.5, '{}'::jsonb)`);
  const beneath = async () => (await roomView(ctx())).beneath as { offers_waiting: number; offers_by_kind: Record<string, number> };
  assert.deepEqual(await beneath(), { ...(await beneath()), offers_waiting: 3, offers_by_kind: { organ_growth: 1, resonance: 2 } });
  assert.deepEqual(await countOffersWaitingByKind(t.env), { organ_growth: 1, resonance: 2 });
  await setNightLinks("on");
  const on = await beneath();
  assert.deepEqual([on.offers_waiting, on.offers_by_kind], [6, { link: 3, organ_growth: 1, resonance: 2 }]);
  assert.equal(on.offers_waiting, await countOffersWaiting(t.env));
});
