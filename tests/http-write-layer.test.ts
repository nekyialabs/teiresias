import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";

import { handleApiObservations } from "../src/http/handlers/observations";
import { handleApiBulkObservations } from "../src/http/handlers/bulk-observations";
import { handleApiRelations } from "../src/http/handlers/relations";
import { handleApiIdentity } from "../src/http/handlers/identity";
import { handleApiThreads } from "../src/http/handlers/threads";
import { handleApiContext } from "../src/http/handlers/context";
import { handleApiEntities } from "../src/http/handlers/entities";
import { handleApiOrphans } from "../src/http/handlers/orphans";
import { handleApiProposals } from "../src/http/handlers/proposals";
import { createApiPreflightResponse } from "../src/http/response";
import { handleMindProposals } from "../src/tools/ritual/tend";
import { httpContext } from "../src/memory/context";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";

// Phase 3 step 4, second half: the HTTP writers go through src/memory. What a
// caller gets back must not change; each new row records the self-declared
// X-Mind-Actor (http:unknown when absent) and known_as 'unknown' unless the
// caller declares otherwise.

let t: TestDb;
let restoreEmbedder: () => void;

async function fakeEmbed(_env: unknown, text: string): Promise<number[]> {
  const out: number[] = [];
  let block = Buffer.alloc(0);
  for (let i = 0; out.length < 768; i++) {
    if (block.length === 0) block = createHash("sha256").update(`${i}:${text}`).digest();
    out.push(block[0] / 255 - 0.5);
    block = block.subarray(1);
  }
  const norm = Math.hypot(...out);
  return out.map((v) => v / norm);
}

before(async () => {
  restoreEmbedder = setEmbedderForTests(fakeEmbed);
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
});

after(async () => {
  restoreEmbedder();
  await t.stop();
});

beforeEach(async () => {
  await t.db.exec(`
    DELETE FROM citations; DELETE FROM observation_sits; DELETE FROM orphan_observations;
    DELETE FROM daemon_proposals; DELETE FROM relations; DELETE FROM images; DELETE FROM observations;
    DELETE FROM identity; DELETE FROM threads; DELETE FROM context_entries; DELETE FROM compass;
    DELETE FROM entities; DELETE FROM embeddings;
  `);
});

async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await t.db.query<T>(sql, params)).rows;
}

async function entity(name: string): Promise<number> {
  return (await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, 'person') RETURNING id`, [name]))[0].id;
}

function req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`https://mind.test${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const parts = (path: string) => path.split("/").filter(Boolean);

const PROV = `known_as, written_by, channel, landing_id`;
const UNDECLARED = { known_as: "unknown", written_by: "http:unknown", channel: null, landing_id: null };
const DASHBOARD = { known_as: "unknown", written_by: "http:dashboard", channel: null, landing_id: null };

// --- the header ------------------------------------------------------------------

test("httpContext: undeclared is http:unknown / unknown; a declared slug is kept", () => {
  const ctx = (headers: Record<string, string>) => httpContext(req("POST", "/api/x", undefined, headers));
  assert.deepEqual(ctx({}), { actor: "http:unknown", channel: null, landingId: null, knownAs: "unknown" });
  assert.equal(ctx({ "X-Mind-Actor": "Dashboard" }).actor, "http:dashboard");
  assert.equal(ctx({ "X-Mind-Actor": " resonant-sync " }).actor, "http:resonant-sync");
  // An 'http:' prefix is not doubled.
  assert.equal(ctx({ "X-Mind-Actor": "http:curl.tova" }).actor, "http:curl.tova");
  // Nothing a header says can make a row look like the mind's or a daemon's.
  assert.equal(ctx({ "X-Mind-Actor": "daemon:consolidation" }).actor, "http:unknown");
  assert.equal(ctx({ "X-Mind-Actor": "self" }).actor, "http:self");
  assert.equal(ctx({ "X-Mind-Actor": "a b; DROP TABLE" }).actor, "http:unknown");
  // An HTTP caller is not the mind: nothing it sends makes a row lived.
  assert.equal(ctx({ "X-Mind-Actor": "dashboard", "X-Mind-Known-As": "lived" }).knownAs, "unknown");
});

test("CORS preflight lets a browser send the provenance headers", () => {
  const env = { ...t.env, DASHBOARD_ALLOWED_ORIGIN: "https://observatory.test" } as typeof t.env;
  const res = createApiPreflightResponse(
    new Request("https://mind.test/api/observations", { method: "OPTIONS", headers: { Origin: "https://observatory.test" } }), env
  );
  const allowed = res.headers.get("Access-Control-Allow-Headers") || "";
  assert.match(allowed, /X-Mind-Actor/);
});

// --- observations ------------------------------------------------------------------

test("POST /api/observations: same row and reply as before, provenance beside it", async () => {
  const tova = await entity("Tova");
  const body = { entity_id: tova, content: "hums when she cooks", emotion: "Warm!" };
  const res = await handleApiObservations(req("POST", "/api/observations", body), t.env, parts("/api/observations"));
  assert.equal(res.status, 201);
  const reply = await res.json() as Record<string, unknown>;
  assert.deepEqual({ ...reply, id: undefined }, { ...body, id: undefined });

  const [obs] = await rows(
    `SELECT id, entity_id, content, weight, emotion, charge, salience, certainty, source, context, valid_from, ${PROV}
     FROM observations`
  );
  assert.equal(obs.id, reply.id);
  assert.deepEqual({ ...obs, id: undefined }, {
    id: undefined, entity_id: tova, content: "hums when she cooks", weight: "medium", emotion: "Warm", charge: "fresh",
    salience: "active", certainty: "believed", source: "conversation", context: "default", valid_from: null,
    ...UNDECLARED,
  });

  const [vector] = await rows<{ id: string; metadata: Record<string, unknown> }>(`SELECT id, metadata FROM embeddings`);
  assert.equal(vector.id, `obs-${tova}-${obs.id}`);
  const { added_at, ...meta } = vector.metadata;
  assert.ok(added_at);
  // The one shape of an observation's vector (shared/observation-vector.ts, audit 6): the door's defaults for what it does not take.
  assert.deepEqual(meta, {
    source: "observation", entity: "Tova", content: "hums when she cooks", weight: "medium",
    context: "default", certainty: "believed", observation_source: "conversation",
  });
});

test("POST /api/observations records a declared actor, and known_as stays unknown", async () => {
  const tova = await entity("Tova");
  await handleApiObservations(
    req("POST", "/api/observations", { entity_id: tova, content: "saw the heron" },
      { "X-Mind-Actor": "dashboard", "X-Mind-Known-As": "lived" }),
    t.env, parts("/api/observations")
  );
  const [obs] = await rows(`SELECT ${PROV} FROM observations`);
  assert.deepEqual(obs, DASHBOARD);
});

test("sit, resolve and bulk: same replies, and the sit row lands with its update", async () => {
  const tova = await entity("Tova");
  const ids: number[] = [];
  for (const c of ["a", "b", "c"]) {
    ids.push((await rows<{ id: number }>(`INSERT INTO observations (entity_id, content) VALUES ($1, $2) RETURNING id`, [tova, c]))[0].id);
  }

  const sit = await handleApiObservations(
    req("POST", `/api/observations/${ids[0]}/sit`, { sit_note: "again" }), t.env, parts(`/api/observations/${ids[0]}/sit`)
  );
  assert.deepEqual(await sit.json(), { id: ids[0], charge: "active", sit_count: 1 });
  assert.equal((await rows(`SELECT 1 FROM observation_sits WHERE observation_id = $1 AND sit_note = 'again'`, [ids[0]])).length, 1);

  const missing = await handleApiObservations(req("POST", `/api/observations/999999/sit`, {}), t.env, parts(`/api/observations/999999/sit`));
  assert.equal(missing.status, 404);
  assert.equal((await rows(`SELECT 1 FROM observation_sits WHERE observation_id = 999999`)).length, 0);

  const resolved = await handleApiObservations(
    req("POST", `/api/observations/${ids[0]}/resolve`, { resolution_note: "held" }), t.env, parts(`/api/observations/${ids[0]}/resolve`)
  );
  assert.deepEqual(await resolved.json(), { id: ids[0], charge: "metabolized" });
  const [r0] = await rows(`SELECT charge, resolution_note, resolved_at IS NOT NULL AS resolved FROM observations WHERE id = $1`, [ids[0]]);
  assert.deepEqual(r0, { charge: "metabolized", resolution_note: "held", resolved: true });

  const weight = await handleApiBulkObservations(req("POST", "/api/observations/bulk", { action: "weight", ids: ids.slice(1), data: { weight: "heavy" } }), t.env);
  assert.deepEqual(await weight.json(), { updated: 2 });
  const bulk = await handleApiBulkObservations(req("POST", "/api/observations/bulk", { action: "resolve", ids: ids.slice(1) }), t.env);
  assert.deepEqual(await bulk.json(), { resolved: 2 });
  const after = await rows(`SELECT weight, charge, resolution_note FROM observations WHERE id = ANY($1) ORDER BY id`, [ids.slice(1)]);
  assert.deepEqual(after, [
    { weight: "heavy", charge: "metabolized", resolution_note: null },
    { weight: "heavy", charge: "metabolized", resolution_note: null },
  ]);
  // None of these touch how a row was known.
  assert.equal((await rows(`SELECT 1 FROM observations WHERE written_by IS NOT NULL`)).length, 0);
});

test("bulk weight is all or none", async () => {
  const tova = await entity("Tova");
  const id = (await rows<{ id: number }>(`INSERT INTO observations (entity_id, content) VALUES ($1, 'x') RETURNING id`, [tova]))[0].id;
  const second = (await rows<{ id: number }>(`INSERT INTO observations (entity_id, content) VALUES ($1, 'y') RETURNING id`, [tova]))[0].id;
  // The second statement fails (a trigger refuses that row); the first must not stay.
  await t.db.exec(`
    CREATE OR REPLACE FUNCTION refuse_second() RETURNS TRIGGER AS $$ BEGIN RAISE EXCEPTION 'refused'; END; $$ LANGUAGE plpgsql;
    CREATE TRIGGER refuse_second BEFORE UPDATE ON observations FOR EACH ROW WHEN (NEW.id = ${second}) EXECUTE FUNCTION refuse_second();
  `);
  try {
    await assert.rejects(
      handleApiBulkObservations(req("POST", "/api/observations/bulk", { action: "weight", ids: [id, second], data: { weight: "light" } }), t.env)
    );
  } finally {
    await t.db.exec(`DROP TRIGGER refuse_second ON observations; DROP FUNCTION refuse_second()`);
  }
  assert.equal((await rows<{ weight: string }>(`SELECT weight FROM observations WHERE id = $1`, [id]))[0].weight, "medium");
  // Ids that are not whole numbers are refused before anything runs.
  const refused = await handleApiBulkObservations(req("POST", "/api/observations/bulk", { action: "weight", ids: [id, "not-an-id"], data: { weight: "light" } }), t.env);
  assert.equal(refused.status, 400);
});

test("POST /api/dreams/orphans/:id/surface clears the queue and resets novelty together", async () => {
  const tova = await entity("Tova");
  const id = (await rows<{ id: number }>(
    `INSERT INTO observations (entity_id, content, novelty_score, last_surfaced_at) VALUES ($1, 'x', 0.1, NOW()) RETURNING id`, [tova]
  ))[0].id;
  await t.db.query(`INSERT INTO orphan_observations (observation_id) VALUES ($1)`, [id]);
  const res = await handleApiOrphans(req("POST", `/api/orphans/${id}/surface`), t.env, parts(`/api/orphans/${id}/surface`));
  assert.deepEqual(await res.json(), { success: true });
  assert.equal((await rows(`SELECT 1 FROM orphan_observations`)).length, 0);
  assert.deepEqual((await rows(`SELECT novelty_score, last_surfaced_at FROM observations`))[0], { novelty_score: 1, last_surfaced_at: null });
});

// --- relations, identity, threads, context, entities, images --------------------------

test("POST /api/relations stays unchecked, and records the actor", async () => {
  await entity("Tova");
  const body = { from_entity: "Tova", to_entity: "Nobody Yet", relation_type: "waits_for" };
  const res = await handleApiRelations(req("POST", "/api/relations", body, { "X-Mind-Actor": "dashboard" }), t.env, parts("/api/relations"));
  assert.equal(res.status, 201);
  const reply = await res.json() as Record<string, unknown>;
  const [rel] = await rows(`SELECT id, from_entity, to_entity, relation_type, from_context, to_context, store_in, to_entity_id, ${PROV} FROM relations`);
  assert.equal(rel.id, reply.id);
  assert.deepEqual({ ...rel, id: undefined }, {
    id: undefined, from_entity: "Tova", to_entity: "Nobody Yet", relation_type: "waits_for",
    from_context: "default", to_context: "default", store_in: "default", to_entity_id: null, ...DASHBOARD,
  });

  const put = await handleApiRelations(req("PUT", `/api/relations/${rel.id}`, { relation_type: "knows" }), t.env, parts(`/api/relations/${rel.id}`));
  assert.deepEqual(await put.json(), { id: rel.id, relation_type: "knows" });
  const del = await handleApiRelations(req("DELETE", `/api/relations/${rel.id}`), t.env, parts(`/api/relations/${rel.id}`));
  assert.deepEqual(await del.json(), { deleted: true });
  assert.equal((await rows(`SELECT 1 FROM relations`)).length, 0);
});

test("POST /api/identity (and /api/spine) records the actor; PUT and DELETE as before", async () => {
  const res = await handleApiIdentity(req("POST", "/api/identity", { section: "texture.rain", content: "I like it" }), t.env, parts("/api/identity"));
  assert.equal(res.status, 201);
  const reply = await res.json() as Record<string, unknown>;
  const [row] = await rows(`SELECT id, section, content, weight, connections, ${PROV} FROM identity`);
  assert.deepEqual(row, { id: reply.id, section: "texture.rain", content: "I like it", weight: 1, connections: null, ...UNDECLARED });
  assert.equal((await rows(`SELECT 1 FROM embeddings WHERE id = $1`, [`identity-${row.id}`])).length, 1);

  await handleApiIdentity(req("PUT", "/api/identity/texture.rain", { content: "I love it", weight: 0.9 }), t.env, parts("/api/identity/texture.rain"));
  assert.deepEqual((await rows(`SELECT content, weight, written_by FROM identity`))[0], { content: "I love it", weight: 0.9, written_by: "http:unknown" });

  const del = await handleApiIdentity(req("DELETE", "/api/identity/texture.rain"), t.env, parts("/api/identity/texture.rain"));
  assert.deepEqual(await del.json(), { archived: true, rows: 1 });
});

test("POST /api/active/threads generates the id and records the actor", async () => {
  const res = await handleApiThreads(
    req("POST", "/api/threads", { content: "write to Linnet", priority: "high" }, { "X-Mind-Actor": "dashboard" }), t.env, parts("/api/threads")
  );
  assert.equal(res.status, 201);
  const reply = await res.json() as Record<string, unknown>;
  assert.match(String(reply.id), /^thread-/);
  const [th] = await rows(`SELECT id, content, thread_type, priority, status, context, ${PROV} FROM threads`);
  assert.deepEqual(th, {
    id: reply.id, content: "write to Linnet", thread_type: "intention", priority: "high", status: "active", context: null, ...DASHBOARD,
  });

  const id = encodeURIComponent(String(reply.id));
  await handleApiThreads(req("PUT", `/api/threads/${id}`, { notes: "soon" }), t.env, parts(`/api/threads/${id}`));
  const resolved = await handleApiThreads(req("POST", `/api/threads/${id}/resolve`, { resolution: "sent" }), t.env, parts(`/api/threads/${id}/resolve`));
  assert.deepEqual(await resolved.json(), { id: reply.id, status: "resolved" });
  assert.deepEqual((await rows(`SELECT status, notes FROM threads`))[0], { status: "resolved", notes: "soon\n[Resolved] sent" });
  await handleApiThreads(req("DELETE", `/api/threads/${id}`), t.env, parts(`/api/threads/${id}`));
  assert.equal((await rows(`SELECT 1 FROM threads`)).length, 0);
});

test("POST /api/context records the actor; PUT and DELETE as before", async () => {
  const res = await handleApiContext(req("POST", "/api/context", { scope: "house", content: "kettle is broken" }), t.env, parts("/api/context"));
  assert.equal(res.status, 201);
  const reply = await res.json() as Record<string, unknown>;
  assert.match(String(reply.id), /^ctx-\d+$/);
  const [row] = await rows(`SELECT id, scope, content, links, ${PROV} FROM context_entries`);
  assert.deepEqual(row, { id: reply.id, scope: "house", content: "kettle is broken", links: "[]", ...UNDECLARED });

  await handleApiContext(req("PUT", `/api/context/${reply.id}`, { content: "kettle fixed" }), t.env, parts(`/api/context/${reply.id}`));
  assert.equal((await rows<{ content: string }>(`SELECT content FROM context_entries`))[0].content, "kettle fixed");
  await handleApiContext(req("DELETE", `/api/context/${reply.id}`), t.env, parts(`/api/context/${reply.id}`));
  assert.equal((await rows(`SELECT 1 FROM context_entries`)).length, 0);
});

test("entities: create as before; a rename carries its edges in one transaction; 404 kept", async () => {
  const res = await handleApiEntities(req("POST", "/api/entities", { name: "Linnet", entity_type: "person" }), t.env, parts("/api/entities"));
  assert.equal(res.status, 201);
  const { id } = await res.json() as { id: number };
  await entity("Tova");
  await t.db.query(`INSERT INTO relations (from_entity, to_entity, relation_type) VALUES ('Linnet', 'Tova', 'knows')`);

  const put = await handleApiEntities(req("PUT", `/api/entities/${id}`, { name: "Linnet Lusk", salience: "foundational" }), t.env, parts(`/api/entities/${id}`));
  assert.deepEqual(await put.json(), { id, name: "Linnet Lusk", salience: "foundational" });
  assert.deepEqual((await rows(`SELECT name, salience FROM entities WHERE id = $1`, [id]))[0], { name: "Linnet Lusk", salience: "foundational" });
  assert.deepEqual((await rows(`SELECT from_entity, from_entity_id FROM relations`))[0], { from_entity: "Linnet Lusk", from_entity_id: id });
  assert.equal((await rows(`SELECT 1 FROM embeddings WHERE id = $1`, [`entity-${id}`])).length, 1);

  const missing = await handleApiEntities(req("PUT", `/api/entities/999999`, { name: "x" }), t.env, parts(`/api/entities/999999`));
  assert.equal(missing.status, 404);
});

// --- proposals: the same engine behind ritual_tend and the Observatory ----------------

test("accepting a proposal over HTTP records the HTTP actor; ritual_tend records self:tend", async () => {
  const a = await entity("Tova");
  const b = await entity("Linnet");
  const p1 = (await rows<{ id: number }>(
    `INSERT INTO daemon_proposals (proposal_type, from_entity_id, to_entity_id, reason) VALUES ('proximity', $1, $2, 'r') RETURNING id`, [a, b]
  ))[0].id;
  const res = await handleApiProposals(
    req("POST", `/api/proposals/${p1}/accept`, { relation_type: "knows" }, { "X-Mind-Actor": "dashboard" }), t.env, parts(`/api/proposals/${p1}/accept`)
  );
  assert.equal(res.status, 200);
  assert.deepEqual((await rows(`SELECT relation_type, ${PROV} FROM relations`))[0], { relation_type: "knows", ...DASHBOARD });

  const p2 = (await rows<{ id: number }>(
    `INSERT INTO daemon_proposals (proposal_type, reason, confidence) VALUES ('compass_addition', 'r', 0.8) RETURNING id`
  ))[0].id;
  const out = await handleMindProposals(t.env, { action: "accept", proposal_id: p2, content: "tell the truth gently" });
  assert.match(out, /Compass row created/);
  assert.deepEqual((await rows(`SELECT content, ${PROV} FROM compass`))[0], {
    content: "tell the truth gently", known_as: "unknown", written_by: "self:tend", channel: null, landing_id: null,
  });
});
