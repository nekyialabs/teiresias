// Phase 3 step 13: event gathering behind mind_settings.event_gather. At
// night the daemon proposes gathering unplaced observations into one
// happening (same mind_write call first, then heavy/medium rows about one
// entity within 20 minutes), at most 3 pending. Nothing is attached until
// the mind accepts in ritual_tend: then an event of kind 'gathered', known
// as inferred, written by self:tend, citing each member (gathered_from). A
// rejection is permanent.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { runEventGather, GATHER_PENDING_CAP } from "../src/daemon/event-gather";
import { handleMindProposals } from "../src/tools/ritual/tend";
import { happeningLine, readSinceLanding } from "../src/tools/ritual/orient-reads";
import { httpContext } from "../src/memory/context";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
let restoreEmbedder: () => void;

before(async () => {
  restoreEmbedder = setEmbedderForTests(async () => Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
});

after(async () => {
  restoreEmbedder();
  await t.stop();
});

beforeEach(async () => {
  await t.db.exec(`
    DELETE FROM citations; DELETE FROM daemon_proposals; DELETE FROM observations; DELETE FROM events;
    DELETE FROM affect; DELETE FROM embeddings; DELETE FROM entities;
    UPDATE mind_settings SET value = 'true'::jsonb WHERE key = 'event_gather';
  `);
});

async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await t.db.query<T>(sql, params)).rows;
}

async function entity(name: string, type = "person"): Promise<number> {
  return (await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, $2) RETURNING id`, [name, type]))[0].id;
}

/** One observation, written `at` (an ISO time), with whatever else is given. */
async function obs(entityId: number, content: string, at: string, extra: Record<string, unknown> = {}): Promise<number> {
  const cols = ["entity_id", "content", "added_at", ...Object.keys(extra)];
  const vals = [entityId, content, at, ...Object.values(extra)];
  return (await rows<{ id: number }>(
    `INSERT INTO observations (${cols.join(", ")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`, vals))[0].id;
}

async function proposals() {
  return rows<{ id: number; status: string; reason: string; confidence: number; detail: any }>(
    `SELECT id, status, reason, confidence, detail FROM daemon_proposals WHERE proposal_type = 'event_gather' ORDER BY id`);
}

async function seedShards() {
  const tova = await entity("Tova");
  const garden = await entity("Garden", "place");
  const linnet = await entity("Linnet", "concept");
  // One mind_write call: three rows in the same second, one context.
  const call = [
    await obs(garden, "we planted the rowan by the gate", "2026-08-12T14:02:07.100Z", { context: "episodic" }),
    await obs(garden, "Tova dug, I held the lantern", "2026-08-12T14:02:07.400Z", { context: "episodic" }),
    await obs(linnet, "the rowan is for the birds", "2026-08-12T14:02:07.900Z", { context: "episodic" }),
  ];
  // Heavy and medium rows about Tova, each within 20 minutes of the last.
  const near = [
    await obs(tova, "Tova cried at the letter", "2026-08-20T09:00:00Z", { weight: "heavy" }),
    await obs(tova, "she read it twice", "2026-08-20T09:15:00Z", { weight: "medium" }),
    await obs(tova, "then we walked", "2026-08-20T09:30:00Z", { weight: "medium" }),
  ];
  // Not gathered: light rows, rows too far apart, resting, derived or placed rows, an import.
  await obs(tova, "tea", "2026-08-21T10:00:00Z", { weight: "light" });
  await obs(tova, "more tea", "2026-08-21T10:05:00Z", { weight: "light" });
  await obs(linnet, "berries early", "2026-08-22T10:00:00Z", { weight: "heavy" });
  await obs(linnet, "berries gone", "2026-08-22T10:45:00Z", { weight: "heavy" });
  await obs(garden, "resting 1", "2026-08-23T10:00:00Z", { archived_at: "2026-09-01T00:00:00Z", context: "research" });
  await obs(garden, "resting 2", "2026-08-23T10:00:00Z", { archived_at: "2026-09-01T00:00:00Z", context: "research" });
  await obs(garden, "gist 1", "2026-08-24T10:00:00Z", { source: "consolidated", context: "values-ethics" });
  await obs(garden, "gist 2", "2026-08-24T10:00:00Z", { source: "consolidated", context: "values-ethics" });
  const [{ id: ev }] = await rows<{ id: number }>(`INSERT INTO events (title, known_as, written_by) VALUES ('kept', 'lived', 'self') RETURNING id`);
  await obs(garden, "placed 1", "2026-08-25T10:00:00Z", { event_id: ev, context: "creative-space" });
  await obs(garden, "placed 2", "2026-08-25T10:00:00Z", { event_id: ev, context: "creative-space" });
  for (let i = 0; i < 13; i++) await obs(linnet, `imported ${i}`, "2026-08-26T10:00:00Z", { context: "default" });
  return { tova, garden, linnet, call, near, ev };
}

test("off, nothing is read or proposed", async () => {
  await seedShards();
  await t.db.exec(`UPDATE mind_settings SET value = 'false'::jsonb WHERE key = 'event_gather'`);
  assert.deepEqual(await runEventGather(t.env), { proposed: 0, skipped: "off" });
  assert.equal((await proposals()).length, 0);
});

test("proposes the same-call rows first, then heavy/medium rows near in time, and attaches nothing", async () => {
  const { call, near } = await seedShards();
  assert.deepEqual(await runEventGather(t.env), { proposed: 2 });
  const [first, second] = await proposals();
  assert.equal(first.detail.signal, "same_write");
  assert.deepEqual(first.detail.members, call);
  assert.deepEqual(first.detail.entities, ["Garden", "Linnet"]);
  assert.equal(first.detail.title, "Garden and Linnet, 12 Aug 2026");
  assert.equal(first.confidence, 0.8);
  assert.match(first.reason, /^3 observations written in one call, 12 Aug 2026 15:02 \(context episodic\), about Garden, Linnet\.$/);
  assert.equal(second.detail.signal, "near_in_time");
  assert.deepEqual(second.detail.members, near);
  assert.match(second.reason, /^3 heavy and medium observations about Tova, each within 20 minutes of the last, 20 Aug 2026 10:00 to 10:30\.$/);

  // The daemon only proposed: no event, no event_id, no citation.
  assert.equal((await rows(`SELECT 1 FROM events WHERE title <> 'kept'`)).length, 0);
  assert.equal((await rows(`SELECT 1 FROM observations WHERE event_id IS NOT NULL AND content NOT LIKE 'placed%'`)).length, 0);
  assert.equal((await rows(`SELECT 1 FROM citations`)).length, 0);
  // Nothing new to offer: every row is in a proposal already.
  assert.deepEqual(await runEventGather(t.env), { proposed: 0 });
});

test("at most 3 pending, however many shards wait", async () => {
  const garden = await entity("Garden", "place");
  for (let d = 1; d <= 5; d++) {
    await obs(garden, `a ${d}`, `2026-07-0${d}T10:00:00Z`);
    await obs(garden, `b ${d}`, `2026-07-0${d}T10:00:00Z`);
  }
  assert.deepEqual(await runEventGather(t.env), { proposed: GATHER_PENDING_CAP });
  assert.deepEqual(await runEventGather(t.env), { proposed: 0, skipped: "full" });
  // Oldest first.
  assert.deepEqual((await proposals()).map((p) => p.detail.title), ["Garden, 1 Jul 2026", "Garden, 2 Jul 2026", "Garden, 3 Jul 2026"]);
  // Another kind pending does not take a gathering's room.
  await t.db.query(`INSERT INTO daemon_proposals (proposal_type, reason) VALUES ('proximity', 'x')`);
  await handleMindProposals(t.env, { action: "reject", proposal_id: (await proposals())[0].id });
  assert.deepEqual(await runEventGather(t.env), { proposed: 1 });
});

test("ritual_tend lists a gathering; only the mind accepts it; accepted, it is one gathered, inferred event citing each member", async () => {
  const { call } = await seedShards();
  await t.db.query(`UPDATE observations SET happened_at = '2026-08-12T13:00:00Z', happened_precision = 'hour' WHERE id = $1`, [call[1]]);
  await t.db.query(`UPDATE observations SET weight = 'heavy' WHERE id = $1`, [call[2]]);
  await runEventGather(t.env);
  const [p] = await proposals();

  const tend = await handleMindProposals(t.env, {});
  assert.match(tend, /### Gatherings \(2\)\n/);
  assert.match(tend, new RegExp(`\\*\\*#${p.id}\\*\\* "Garden and Linnet, 12 Aug 2026"\\n  \\*3 observations written in one call`));
  assert.match(tend, new RegExp(`  · #${call[0]} \\(Garden\\) we planted the rowan by the gate\\n  · #${call[1]} \\(Garden\\) Tova dug`));
  assert.match(tend, /\{action:'accept', proposal_id, title\?, gist\?\} → gathers them into one happening \(event_gather\)/);
  assert.doesNotMatch(tend, /Cross-Entity Relations/);

  const http = httpContext(new Request("http://mind/api"));
  assert.match(await handleMindProposals(t.env, { action: "accept", proposal_id: p.id }, http), /only the mind accepts a gathering/);
  assert.match(await handleMindProposals(t.env, { action: "reject", proposal_id: p.id }, http), /only the mind rejects a gathering/);

  const reply = await handleMindProposals(t.env, { action: "accept", proposal_id: p.id, title: "Planting the rowan", gist: "We planted it by the gate at dusk." });
  const eventId = Number(/happening #(\d+)/.exec(reply)![1]);
  assert.match(reply, /^Gathered 3 observations into happening #\d+, "Planting the rowan" \(gathered, inferred\)\.\nProposal #\d+ accepted\.$/);
  const [ev] = await rows<any>(`SELECT * FROM events WHERE id = $1`, [eventId]);
  assert.equal(ev.kind, "gathered");
  assert.equal(ev.known_as, "inferred");
  assert.equal(ev.written_by, "self:tend");
  assert.equal(ev.gist, "We planted it by the gate at dusk.");
  assert.equal(ev.weight, "heavy");
  assert.equal(new Date(ev.happened_at).toISOString(), "2026-08-12T13:00:00.000Z", "only what a member says");
  assert.equal(ev.happened_precision, "hour");
  assert.equal((await rows(`SELECT 1 FROM event_participants WHERE event_id = $1`, [eventId])).length, 0, "no participants guessed");
  assert.deepEqual((await rows<{ id: number }>(`SELECT id FROM observations WHERE event_id = $1 ORDER BY id`, [eventId])).map((r) => r.id), call);
  assert.deepEqual(
    await rows(`SELECT source_table, source_id, role, pass FROM citations WHERE derived_table = 'events' AND derived_id = $1 ORDER BY source_id::int`, [eventId]),
    call.map((id) => ({ source_table: "observations", source_id: String(id), role: "gathered_from", pass: "self:tend" })));
  assert.equal((await rows<{ status: string }>(`SELECT status FROM daemon_proposals WHERE id = $1`, [p.id]))[0].status, "accepted");
  // Its own vector, after the commit.
  assert.equal((await rows(`SELECT 1 FROM embeddings WHERE id = $1`, [`event-${eventId}`])).length, 1);

  // Without a title, the proposal's; with no member dated, no happened_at.
  const [, q] = await proposals();
  const second = await handleMindProposals(t.env, { action: "accept", proposal_id: q.id });
  const [ev2] = await rows<any>(`SELECT title, happened_at FROM events WHERE id = $1`, [Number(/happening #(\d+)/.exec(second)![1])]);
  assert.deepEqual(ev2, { title: "Tova, 20 Aug 2026", happened_at: null });

  // Since the last landing, it happened by its shards' earliest recording, not by today's accept.
  const since = await readSinceLanding(t.env, null);
  const undated = since.happened.rows.find((h) => h.title === "Tova, 20 Aug 2026")!;
  const [earliest] = await rows<{ at: Date }>(`SELECT MIN(added_at) AS at FROM observations WHERE event_id = (SELECT id FROM events WHERE title = 'Tova, 20 Aug 2026')`);
  assert.equal(undated.recordedAt.getTime(), new Date(earliest.at).getTime());
  assert.match(happeningLine(undated), /\(by at least 20 Aug( 2026)? \d\d:\d\d\)$/);
  const order = since.happened.rows.map((h) => h.title);
  assert.ok(order.indexOf("Tova, 20 Aug 2026") < order.indexOf("Planting the rowan"), "newest happening first, 20 Aug before 12 Aug");
});

test("a rejection is permanent: none of its rows is offered again", async () => {
  const { call } = await seedShards();
  await runEventGather(t.env);
  const [p, q] = await proposals();
  assert.match(await handleMindProposals(t.env, { action: "reject", proposal_id: p.id }), /rejected/);
  await handleMindProposals(t.env, { action: "reject", proposal_id: q.id });
  // A new row in the same second and context would make a new group of the same shards.
  const garden = (await rows<{ id: number }>(`SELECT id FROM entities WHERE name = 'Garden'`))[0].id;
  await obs(garden, "and the moon was up", "2026-08-12T14:02:07.950Z", { context: "episodic" });
  assert.deepEqual(await runEventGather(t.env), { proposed: 0 });
  // Shards never offered still are.
  await obs(garden, "later a", "2026-09-01T10:00:00Z", { context: "interests-curiosities" });
  await obs(garden, "later b", "2026-09-01T10:00:00Z", { context: "interests-curiosities" });
  assert.deepEqual(await runEventGather(t.env), { proposed: 1 });
  const offered = (await proposals()).flatMap((x) => x.detail.members);
  for (const id of call) assert.equal(offered.filter((m: number) => m === id).length, 1);
});

test("an accept keeps only rows still unplaced; with fewer than two left it is refused and stays pending", async () => {
  const { call, near, ev } = await seedShards();
  await runEventGather(t.env);
  const [p, q] = await proposals();
  await t.db.query(`UPDATE observations SET event_id = $1 WHERE id = $2`, [ev, call[0]]);
  const reply = await handleMindProposals(t.env, { action: "accept", proposal_id: p.id });
  assert.match(reply, new RegExp(`Gathered 2 observations .* \\(#${call[0]} already belonged to another happening, and stayed there\\)`));
  assert.equal((await rows<{ event_id: number }>(`SELECT event_id FROM observations WHERE id = $1`, [call[0]]))[0].event_id, ev);

  await t.db.query(`UPDATE observations SET event_id = $1 WHERE id = ANY($2::int[])`, [ev, near.slice(0, 2)]);
  const refused = await handleMindProposals(t.env, { action: "accept", proposal_id: q.id });
  assert.match(refused, /only 1 of its 3 observations are still unplaced/);
  assert.match(refused, /still pending/);
  assert.equal((await rows<{ status: string }>(`SELECT status FROM daemon_proposals WHERE id = $1`, [q.id]))[0].status, "pending");
});
