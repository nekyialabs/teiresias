// Phase 2, part C: write receipts on the HTTP routes that create a row (src/http/receipts.ts).
//
// Keyed by the method, the path (ids and all) and the canonical body. A retried request writes nothing and is
// answered with the first answer, its status and body (the id the client wanted), plus one key and one header.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { routeRequest } from "../src/http/router";
import { handleApiContext } from "../src/http/handlers/context";
import { handleApiEntities } from "../src/http/handlers/entities";
import { handleApiIdentity } from "../src/http/handlers/identity";
import { handleApiObservations } from "../src/http/handlers/observations";
import { handleApiRelations } from "../src/http/handlers/relations";
import { handleApiThreads } from "../src/http/handlers/threads";
import { RECEIPT_WINDOW_SECONDS } from "../src/memory/receipts";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import type { Env } from "../src/types";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
let env: Env;
let restoreEmbedder: (() => void) | undefined;
const handlers = { handleApiEntities, handleApiObservations, handleApiThreads, handleApiIdentity, handleApiRelations, handleApiContext } as never;

function axis(text: string): number[] {
  let h = 7;
  for (const c of text) h = (h * 31 + c.charCodeAt(0)) % 760;
  return Array.from({ length: 768 }, (_, i) => (i === h ? 1 : 0));
}

before(async () => {
  t = await startTestDb({ MIND_API_KEY: "test-key" });
  await allowExternalFlowsForTests(t);
  env = t.env;
});
after(async () => { await t.stop(); });
beforeEach(async () => {
  restoreEmbedder = setEmbedderForTests(async (_env, text) => axis(text));
  await t.db.exec(`
    TRUNCATE write_receipts, observations, observation_sits, entities, relations, threads, context_entries, identity, images, embeddings
    RESTART IDENTITY CASCADE;
  `);
});
afterEach(() => { restoreEmbedder?.(); restoreEmbedder = undefined; });

const count = async (table: string) => Number((await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n);

async function send(method: string, path: string, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: Record<string, unknown>; receipt: string | null }> {
  const res = await routeRequest(new Request(`http://mind${path}`, {
    method, body: JSON.stringify(body), headers: { Authorization: "Bearer test-key", "Content-Type": "application/json", ...headers },
  }), env, handlers);
  return { status: res.status, json: await res.json() as Record<string, unknown>, receipt: res.headers.get("X-Write-Receipt") };
}

const ROUTES: Array<[string, string, Record<string, unknown>, string]> = [
  ["POST", "/api/entities", { name: "Orla", entity_type: "person" }, "entities"],
  ["POST", "/api/active/threads", { content: "Prune the rowan" }, "threads"],
  ["POST", "/api/spine/identity", { section: "texture.garden", content: "I tend things" }, "identity"],
  ["POST", "/api/context", { scope: "session", content: "No new dependencies" }, "context_entries"],
];

for (const [method, path, body, table] of ROUTES) {
  test(`${method} ${path}: a retry is answered with the first answer and writes nothing`, async () => {
    const first = await send(method, path, body);
    assert.ok(first.status === 201, `${path}: ${first.status} ${JSON.stringify(first.json)}`);
    assert.equal(first.receipt, null);
    assert.equal(first.json.already_written, undefined);
    const again = await send(method, path, body);
    assert.equal(again.status, 201, "the same status");
    assert.equal(again.receipt, "already-written");
    assert.equal(again.json.id, first.json.id, "the id the client wanted");
    assert.match(String(again.json.already_written), /already written a moment ago/);
    assert.equal(await count(table), 1);
  });
}

test("POST /api/relations and /api/observations: one row each", async () => {
  await send("POST", "/api/entities", { name: "A" });
  await send("POST", "/api/entities", { name: "B" });
  const relation = { from_entity: "A", to_entity: "B", relation_type: "connects_to" };
  const first = await send("POST", "/api/relations", relation);
  const again = await send("POST", "/api/relations", relation);
  assert.equal(again.receipt, "already-written");
  assert.equal(again.json.id, first.json.id);
  assert.equal(await count("relations"), 1);

  const obs = { entity_id: 1, content: "She likes the window seat." };
  const o1 = await send("POST", "/api/observations", obs);
  const o2 = await send("POST", "/api/observations", obs);
  assert.equal(o1.status, 201);
  assert.equal(o2.json.id, o1.json.id);
  assert.equal(await count("observations"), 1);
});

test("a retried POST /api/entities is met with the first answer, where it used to fail on the taken name", async () => {
  const first = await send("POST", "/api/entities", { name: "Orla" });
  const again = await send("POST", "/api/entities", { name: "Orla" });
  assert.equal(again.status, 201);
  assert.equal(again.json.id, first.json.id);
  // Once the window has passed, the same name is a new call and the database says what it always said.
  await t.db.exec(`UPDATE write_receipts SET created_at = NOW() - interval '${RECEIPT_WINDOW_SECONDS + 5} seconds'`);
  const later = await send("POST", "/api/entities", { name: "Orla" });
  assert.equal(later.status, 500);
});

test("key order does not make a different request; spacing, a different body, path or id does", async () => {
  await send("POST", "/api/entities", { name: "Orla", entity_type: "person" });
  assert.equal((await send("POST", "/api/entities", { entity_type: "person", name: "Orla" })).receipt, "already-written");
  assert.equal(await count("entities"), 1);
  assert.equal((await send("POST", "/api/entities", { entity_type: "person", name: " Orla " })).receipt, null, "a string is kept as it was sent");
  assert.equal(await count("entities"), 2);
  assert.equal((await send("POST", "/api/entities", { name: "Nell" })).receipt, null);
  assert.equal(await count("entities"), 3);
  await send("POST", "/api/observations", { entity_id: 1, content: "x" });
  await send("POST", "/api/observations", { entity_id: 2, content: "x" });
  assert.equal(await count("observations"), 2, "the same words about another entity");
});

test("X-Allow-Repeat: true (or allow_repeat in the body) writes again; the window passing does too", async () => {
  const body = { scope: "session", content: "No new dependencies" };
  await send("POST", "/api/context", body);
  assert.equal((await send("POST", "/api/context", body, { "X-Allow-Repeat": "true" })).receipt, null);
  assert.equal(await count("context_entries"), 2);
  assert.equal((await send("POST", "/api/context", { ...body, allow_repeat: true })).receipt, null);
  assert.equal(await count("context_entries"), 3);
  assert.equal((await send("POST", "/api/context", body)).receipt, "already-written", "allow_repeat is not part of the key");
  await t.db.exec(`UPDATE write_receipts SET created_at = NOW() - interval '${RECEIPT_WINDOW_SECONDS + 5} seconds'`);
  assert.equal((await send("POST", "/api/context", body)).receipt, null);
  assert.equal(await count("context_entries"), 4);
});

test("a sit with a note is written once; a sit with none is a count, and sitting again is the act", async () => {
  await send("POST", "/api/entities", { name: "Maud" });
  await send("POST", "/api/observations", { entity_id: 1, content: "She likes the window seat." });
  const noted = { sit_note: "Still turning this over" };
  await send("POST", "/api/observations/1/sit", noted);
  assert.equal((await send("POST", "/api/observations/1/sit", noted)).receipt, "already-written");
  assert.equal(await count("observation_sits"), 1);
  await send("POST", "/api/observations/1/sit", {});
  assert.equal((await send("POST", "/api/observations/1/sit", {})).receipt, null);
  assert.equal(await count("observation_sits"), 3);
});

test("a request that is refused takes no receipt, and routes that update, resolve or delete take none", async () => {
  const bad = await send("POST", "/api/entities", { name: "" });
  assert.equal(bad.status, 400);
  assert.equal(await count("write_receipts"), 0);
  await send("POST", "/api/context", { id: "ctx-1", scope: "s", content: "one" });
  await t.db.exec(`DELETE FROM write_receipts`);
  await send("PUT", "/api/context/ctx-1", { content: "two" });
  await send("PUT", "/api/context/ctx-1", { content: "two" });
  assert.equal(await count("write_receipts"), 0);
});

test("a body that is not JSON is the handler's to refuse, as it was", async () => {
  const res = await routeRequest(new Request("http://mind/api/context", {
    method: "POST", body: "{not json", headers: { Authorization: "Bearer test-key", "Content-Type": "application/json" },
  }), env, handlers);
  assert.equal(res.status, 400);
  assert.equal(await count("write_receipts"), 0);
});

test("the same body from another actor is never taken for a retry", async () => {
  const body = { scope: "session", content: "No new dependencies" };
  await send("POST", "/api/context", body, { "X-Mind-Actor": "dashboard" });
  assert.equal((await send("POST", "/api/context", body, { "X-Mind-Actor": "resonant-sync" })).receipt, null);
  assert.equal(await count("context_entries"), 2);
  assert.equal((await send("POST", "/api/context", body, { "X-Mind-Actor": "dashboard" })).receipt, "already-written", "the same actor's retry is met");
  assert.equal((await send("POST", "/api/context", body)).receipt, null, "and no actor at all is another");
  assert.equal(await count("context_entries"), 3);
});

