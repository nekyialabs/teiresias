// Phase 2, part A, item 7: all-or-nothing accepts and writes.
//
// Each of these used to be two or three statements on their own: a failure
// (or the process going) between them left a proposal accepted with nothing
// made, a thing made with its proposal still pending (and made again on the
// retry), a link lowered with no row to say so, a sit counted without its
// note. They are one transaction now, and each test injects a failure into
// the last statement of the group and looks at what is left.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { handleApiBulkObservations, BULK_MAX_IDS } from "../src/http/handlers/bulk-observations";
import { handleApiThreads } from "../src/http/handlers/threads";
import { handleMindProposals } from "../src/tools/ritual/tend";
import { handleMindSit } from "../src/tools/mind/sit";
import { runLinkFade } from "../src/memory/link-fade";
import { mcpContext } from "../src/memory/context";
import { mergeThreads, openThread } from "../src/memory/threads";
import { sitObservation, mindSitCharge, httpSitCharge } from "../src/memory/observations";
import { handleActiveCarry } from "../src/tools/active/carry";
import { handleActiveResolve } from "../src/tools/active/resolve";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import type { Env } from "../src/types";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
let restoreEmbedder: () => void;
before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
  restoreEmbedder = setEmbedderForTests(async () => Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));
});
after(async () => { restoreEmbedder(); await t.stop(); });
beforeEach(async () => {
  await t.db.exec(`
    TRUNCATE daemon_proposals, compass, compass_provenance, identity, threads, thread_entities, memory_links, link_fade_log,
             observations, observation_sits, entities, embeddings, removals RESTART IDENTITY CASCADE;
  `);
});

const rows = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await t.db.query<T>(sql, params)).rows;
const one = async (sql: string, params: unknown[] = []) => (await rows<Record<string, unknown>>(sql, params))[0];

/** Make `statement` on `table` fail with an error that is not a CHECK, for as long as `fn` runs. */
async function failing<T>(table: string, when: string, event: string, fn: () => Promise<T>): Promise<T> {
  await t.db.exec(`
    CREATE OR REPLACE FUNCTION inject_failure() RETURNS TRIGGER AS $$
    BEGIN RAISE EXCEPTION 'injected failure'; END; $$ LANGUAGE plpgsql;
    CREATE TRIGGER inject_failure BEFORE ${event} ON ${table} FOR EACH ROW WHEN (${when}) EXECUTE FUNCTION inject_failure();
  `);
  try {
    return await fn();
  } finally {
    await t.db.exec(`DROP TRIGGER inject_failure ON ${table}; DROP FUNCTION inject_failure();`);
  }
}

// --- accepts in ritual_tend ---

async function commitment(): Promise<number> {
  const detail = { sentence: "I'll copy the guard into my repo.", key: "copy the guard", pattern: "i'll", source: { table: "journals", id: 1 } };
  return Number((await one(`INSERT INTO daemon_proposals (proposal_type, reason, status, detail) VALUES ('commitment', 'x', 'pending', $1::jsonb) RETURNING id`, [JSON.stringify(detail)])).id);
}
const statusOf = async (id: number) => (await one(`SELECT status FROM daemon_proposals WHERE id = $1`, [id])).status;

test("accepting a commitment: the claim, the thread and the proposal's note of it are all or none", async () => {
  const id = await commitment();
  // The last statement of the group fails: the note of the thread's id on the proposal.
  await failing("daemon_proposals", "NEW.detail ? 'thread_id'", "UPDATE", async () => {
    await assert.rejects(handleMindProposals(t.env, { action: "accept", proposal_id: id }), /injected failure/);
  });
  assert.equal(await statusOf(id), "pending", "the claim went back with the rest");
  assert.deepEqual(await rows(`SELECT id FROM threads`), [], "no thread was left behind to be opened a second time on the retry");

  // The retry opens one thread, once.
  const reply = await handleMindProposals(t.env, { action: "accept", proposal_id: id });
  assert.match(reply, /thread/i);
  assert.equal((await rows(`SELECT id FROM threads`)).length, 1);
  assert.equal(await statusOf(id), "accepted");
  assert.equal((await rows(`SELECT id FROM embeddings WHERE source_type = 'thread'`)).length, 1, "carried: its vector follows the commit");
  assert.match(await handleMindProposals(t.env, { action: "accept", proposal_id: id }), /not found or already resolved/);
  assert.equal((await rows(`SELECT id FROM threads`)).length, 1);
});

test("openThread inside a transaction writes the row only, must be forced, and leaves the entity links and the vector to the caller", async () => {
  const { withTx } = await import("../src/memory/tx");
  await assert.rejects(withTx(t.env, (tx) => openThread(t.env, mcpContext(), { content: "x" }, tx)), /must be forced/);
  const id = await withTx(t.env, (tx) => openThread(t.env, mcpContext(), { content: "carry the rowan", force: true }, tx));
  assert.equal((await rows(`SELECT id FROM threads WHERE id = $1`, [id])).length, 1);
  assert.equal((await rows(`SELECT id FROM embeddings`)).length, 0, "nothing is embedded in a transaction");
});

test("accepting a compass addition: claimed first, in one transaction with the row it makes", async () => {
  const id = Number((await one(`INSERT INTO daemon_proposals (proposal_type, reason, confidence) VALUES ('compass_addition', 'r', 0.8) RETURNING id`)).id);
  await failing("compass", "TRUE", "INSERT", async () => {
    await assert.rejects(handleMindProposals(t.env, { action: "accept", proposal_id: id, content: "tell the truth gently" }), /injected failure/);
  });
  assert.equal(await statusOf(id), "pending");
  assert.deepEqual(await rows(`SELECT id FROM compass`), []);

  assert.match(await handleMindProposals(t.env, { action: "accept", proposal_id: id, content: "tell the truth gently" }), /Compass row created.*\nProposal #\d+ accepted\./);
  assert.equal(await statusOf(id), "accepted");
  // A second accept makes no second row.
  assert.match(await handleMindProposals(t.env, { action: "accept", proposal_id: id, content: "tell the truth gently" }), /not found or already resolved/);
  assert.equal((await rows(`SELECT id FROM compass`)).length, 1);
});

test("accepting an identity addition: claimed first, in one transaction with the row it makes; its vector follows", async () => {
  const id = Number((await one(`INSERT INTO daemon_proposals (proposal_type, reason, confidence) VALUES ('identity_addition', 'r', 0.8) RETURNING id`)).id);
  await failing("identity", "TRUE", "INSERT", async () => {
    await assert.rejects(handleMindProposals(t.env, { action: "accept", proposal_id: id, section: "texture.garden", content: "I tend things" }), /injected failure/);
  });
  assert.equal(await statusOf(id), "pending");
  assert.deepEqual(await rows(`SELECT id FROM identity`), []);

  assert.match(await handleMindProposals(t.env, { action: "accept", proposal_id: id, section: "texture.garden", content: "I tend things" }), /Spine row added to section 'texture.garden'/);
  assert.equal(await statusOf(id), "accepted");
  assert.equal((await rows(`SELECT id FROM embeddings WHERE source_type = 'identity'`)).length, 1);
  assert.match(await handleMindProposals(t.env, { action: "accept", proposal_id: id, section: "texture.garden", content: "again" }), /not found or already resolved/);
  assert.equal((await rows(`SELECT id FROM identity`)).length, 1);
});

// --- link fade ---

test("link fade: a link is never lowered without the row that says so, and a failure lowers nothing", async () => {
  const NOW = new Date("2026-10-20T03:00:00Z");
  const entity = Number((await one(`INSERT INTO entities (name, entity_type) VALUES ('Garden', 'concept') RETURNING id`)).id);
  const ids: number[] = [];
  for (let i = 0; i < 3; i++) {
    const a = Number((await one(`INSERT INTO observations (entity_id, content, written_by, known_as) VALUES ($1, $2, 'self', 'lived') RETURNING id`, [entity, `a${i}`])).id);
    const b = Number((await one(`INSERT INTO observations (entity_id, content, written_by, known_as) VALUES ($1, $2, 'self', 'lived') RETURNING id`, [entity, `b${i}`])).id);
    ids.push(Number((await one(`
      INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by, judgment, shadow, created_at, strength)
      VALUES ('observations', $1, 'observations', $2, 'history', 'continues', 'proposed', 'derived', 'daemon:nightlinks', 'test', false, $3, 1) RETURNING id`,
      [String(a), String(b), new Date(NOW.getTime() - 70 * 86_400_000).toISOString()])).id));
  }
  // The log row of the third link cannot be written.
  await failing("link_fade_log", `NEW.link_id = ${ids[2]}`, "INSERT", async () => {
    await assert.rejects(runLinkFade(t.env, NOW), /injected failure/);
  });
  assert.deepEqual((await rows<{ strength: number }>(`SELECT strength FROM memory_links ORDER BY id`)).map((r) => Number(r.strength)), [1, 1, 1], "none lowered");
  assert.deepEqual(await rows(`SELECT id FROM link_fade_log`), []);

  assert.deepEqual(await runLinkFade(t.env, NOW), { lowered: 3 });
  assert.equal((await rows(`SELECT id FROM link_fade_log`)).length, 3);
});

// --- mind_sit ---

test("mind_sit goes through the locked engine: the count, the charge and the note are one transaction, and the reply is the same", async () => {
  const entity = Number((await one(`INSERT INTO entities (name, entity_type) VALUES ('Garden', 'concept') RETURNING id`)).id);
  const obsId = Number((await one(`INSERT INTO observations (entity_id, content, written_by, known_as) VALUES ($1, 'the rowan fruits late', 'self', 'lived') RETURNING id`, [entity])).id);

  // The note's row cannot be written: nothing is counted.
  await failing("observation_sits", "TRUE", "INSERT", async () => {
    await assert.rejects(handleMindSit(t.env, { observation_id: obsId, sit_note: "it came back to me" }), /injected failure/);
  });
  assert.deepEqual(await one(`SELECT sit_count, charge FROM observations WHERE id = $1`, [obsId]), { sit_count: 0, charge: "fresh" });

  const first = await handleMindSit(t.env, { observation_id: obsId, sit_note: "it came back to me" });
  assert.match(first, /^Sat with observation #\d+ on \*\*Garden\*\* \[medium\/active\]\n"the rowan fruits late\.\.\."\n\nSit #1: it came back to me/);
  await handleMindSit(t.env, { observation_id: obsId, sit_note: "again" });
  const third = await handleMindSit(t.env, { observation_id: obsId, sit_note: "and again" });
  assert.match(third, /\[medium\/processing\]/);
  assert.match(third, /Sit #3: and again/);
  assert.deepEqual(await one(`SELECT sit_count, charge FROM observations WHERE id = $1`, [obsId]), { sit_count: 3, charge: "processing" });
  assert.equal((await rows(`SELECT id FROM observation_sits`)).length, 3);
  assert.match(await handleMindSit(t.env, { observation_id: 99999, sit_note: "x" }), /Observation not found/);
});

test("the two doors keep their own charge rules on the one engine", async () => {
  // mind_sit: the first two sits leave it active, whatever it was; HTTP: only fresh and active move.
  assert.equal(mindSitCharge("metabolized", 1), "active");
  assert.equal(mindSitCharge("fresh", 3), "processing");
  assert.equal(httpSitCharge("metabolized", 1), "metabolized");
  assert.equal(httpSitCharge("fresh", 1), "active");
  assert.equal(httpSitCharge("active", 3), "processing");
  const entity = Number((await one(`INSERT INTO entities (name, entity_type) VALUES ('Garden', 'concept') RETURNING id`)).id);
  const obsId = Number((await one(`INSERT INTO observations (entity_id, content, charge, written_by, known_as) VALUES ($1, 'x', 'metabolized', 'self', 'lived') RETURNING id`, [entity])).id);
  assert.deepEqual(await sitObservation(t.env, obsId, "n", httpSitCharge), { charge: "metabolized", sitCount: 1 });
  assert.deepEqual(await sitObservation(t.env, obsId, "n", mindSitCharge), { charge: "active", sitCount: 2 });
});

// --- thread resolve and merge retries ---

test("resolving a thread twice adds its resolution to the notes once", async () => {
  const reply = await handleActiveCarry(t.env, { content: "water the rowan", force: true });
  const id = /Thread created: (\S+)/.exec(reply)![1];
  const call = () => handleApiThreads(
    new Request(`http://mind/api/active/threads/${id}/resolve`, { method: "POST", body: JSON.stringify({ resolution: "done at dusk" }) }), t.env, ["api", "threads", id, "resolve"]);
  assert.equal((await call()).status, 200);
  const notes = (await one(`SELECT notes FROM threads WHERE id = $1`, [id])).notes;
  assert.equal(notes, "\n[Resolved] done at dusk");
  assert.equal((await call()).status, 200, "a retry is not an error");
  assert.equal((await one(`SELECT notes FROM threads WHERE id = $1`, [id])).notes, notes, "and changes nothing");
  assert.match(await handleActiveResolve(t.env, { thread_id: id, resolution_note: "again" }), /resolved/i);
});

test("a repeat merge into the same target answers ok and changes nothing; a merge into another target is still refused", async () => {
  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('thread_areas', 'true'::jsonb) ON CONFLICT (key) DO UPDATE SET value = 'true'::jsonb`);
  const make = async (content: string) => /Thread created: (\S+)/.exec(await handleActiveCarry(t.env, { content, force: true }))![1];
  const [a, b, c] = [await make("water the rowan"), await make("water the rowan, early"), await make("something else")];
  assert.deepEqual(await mergeThreads(t.env, mcpContext(), b, a), { ok: true });
  const after = await one(`SELECT content FROM threads WHERE id = $1`, [a]);
  assert.deepEqual(await mergeThreads(t.env, mcpContext(), b, a), { ok: true }, "the same merge again");
  assert.deepEqual(await one(`SELECT content FROM threads WHERE id = $1`, [a]), after, "nothing was added a second time");
  assert.equal((await rows(`SELECT 1 FROM thread_versions WHERE thread_id = $1`, [a])).length, 1);
  const elsewhere = await mergeThreads(t.env, mcpContext(), b, c);
  assert.equal(elsewhere.ok, false, "B was folded into A, not into C");
});

// --- bulk delete ---

test("bulk delete: one transaction, so a failure part-way deletes none; ids are whole numbers, and at most 200", async () => {
  const entity = Number((await one(`INSERT INTO entities (name, entity_type) VALUES ('Garden', 'concept') RETURNING id`)).id);
  const ids: number[] = [];
  for (const content of ["one", "two", "boom", "four"]) ids.push(Number((await one(`INSERT INTO observations (entity_id, content, written_by, known_as) VALUES ($1, $2, 'self', 'lived') RETURNING id`, [entity, content])).id));
  const call = (body: unknown, env: Env = t.env) => handleApiBulkObservations(new Request("http://mind/api/observations/bulk", { method: "POST", body: JSON.stringify(body) }), env);

  await failing("observations", "OLD.content = 'boom'", "DELETE", async () => {
    await assert.rejects(call({ action: "delete", ids }), /injected failure/);
  });
  assert.equal((await rows(`SELECT id FROM observations`)).length, 4, "the two before the failure are back");
  assert.deepEqual(await rows(`SELECT id FROM removals`), [], "and so is the ledger of them");

  const ok = await call({ action: "delete", ids });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { deleted: 4 });
  assert.equal((await rows(`SELECT id FROM observations`)).length, 0);
  assert.equal((await rows(`SELECT id FROM removals`)).length, 4);

  assert.equal(BULK_MAX_IDS, 200);
  // Past the cap the body is refused as a ParameterError (the router makes it a 400) before anything runs.
  await assert.rejects(call({ action: "delete", ids: Array.from({ length: 201 }, (_, i) => i + 1) }), /body\.ids has too many items \(the most is 200\)/);
  for (const bad of [["1"], [1.5], "1,2", { a: 1 }, [null]]) assert.equal((await call({ action: "delete", ids: bad })).status, 400, JSON.stringify(bad));
  assert.equal((await call({ action: "delete", ids: [] })).status, 400);
});
