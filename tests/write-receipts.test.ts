// Phase 2, part C: write receipts (migration 0061, src/memory/receipts.ts).
//
// A client that times out sends the same call again. A call that writes leaves a receipt; the same call inside
// ten minutes writes nothing and gets the first reply back with one line saying so. These go through the real
// MCP dispatch (the protocol, the surface, the registry), on a real Postgres (PGlite).
//
// PGlite serves every connection from ONE backend session, so two transactions cannot truly overlap here. The
// races are therefore made deterministic instead: a call is held at a seam (before its transaction, or after its
// commit) while the other runs whole.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { runRetention } from "../src/daemon/retention";
import { handleMcpProtocolRequest } from "../src/mcp/protocol";
import { TOOLS, mcpToolHandlers } from "../src/mcp/registry";
import { listTools, resolveTool } from "../src/mcp/surface";
import {
  RECEIPT_TOOLS, RECEIPT_WINDOW_SECONDS, ReceiptHit, canonicalArguments, receiptKey, receiptedWrite,
  setReceiptWaitForTests, withReceipt,
} from "../src/memory/receipts";
import { errClass } from "../src/shared/err-class";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import type { Env } from "../src/types";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { RECEIPT_FAILED_KEPT, RECEIPT_RUNNING } from "../src/voice/receipts";
import { dbOf } from "../src/db";
import { failWhen, tapConnections } from "./helpers/spy-db";

let t: TestDb;
let restoreEmbedder: (() => void) | undefined;
let restoreWait: () => void;

/** A vector that is its own axis for each text, so two different texts never look alike (no auto-supersede). */
function axis(text: string): number[] {
  let h = 7;
  for (const c of text) h = (h * 31 + c.charCodeAt(0)) % 760;
  return Array.from({ length: 768 }, (_, i) => (i === h ? 1 : 0));
}
const embedderUp = () => setEmbedderForTests(async (_env, text) => axis(text));
const embedderDown = () => setEmbedderForTests(async () => { throw new Error("embedder down"); });

before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
  restoreWait = setReceiptWaitForTests(400, 20);
});
after(async () => { restoreWait(); await t.stop(); });
beforeEach(async () => {
  restoreEmbedder = embedderUp();
  await t.db.exec(`
    TRUNCATE write_receipts, predictions, drive_states, drive_events, drives, inner_entries, relational_state, affect, observations, entities, journals, relations, events, event_participants, embeddings,
             memory_links, landings RESTART IDENTITY CASCADE;
  `);
});
afterEach(() => { restoreEmbedder?.(); restoreEmbedder = undefined; });

interface Reply { text: string; isError: boolean }

async function call(tool: string, args: Record<string, unknown>, env: Env = t.env): Promise<Reply> {
  const res = await handleMcpProtocolRequest(
    new Request("http://mind/mcp", {
      method: "POST",
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }),
    }),
    env,
    { serverName: "test", serverVersion: "0", tools: TOOLS, toolHandlers: mcpToolHandlers, surface: { list: listTools, resolve: resolveTool } },
  );
  const body = await res.json() as { result?: { content: Array<{ text: string }>; isError?: boolean }; error?: { message: string } };
  assert.ok(body.result, `no result: ${JSON.stringify(body.error)}`);
  return { text: body.result.content[0].text, isError: body.result.isError === true };
}

const rows = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await t.db.query<T>(sql, params)).rows;
const count = async (table: string) => Number((await rows<{ n: string }>(`SELECT COUNT(*)::int AS n FROM ${table}`))[0].n);
const receipts = () => rows<{ tool: string; state: string; result: Record<string, unknown> | null }>(`SELECT tool, state, result FROM write_receipts ORDER BY id`);
const age = (minutes: number) => t.db.exec(`UPDATE write_receipts SET created_at = NOW() - interval '${minutes} minutes', updated_at = NOW() - interval '${minutes} minutes'`);

/** Make an INSERT into `table` fail for a row `when` describes, for as long as `fn` runs. */
async function failing<T>(table: string, when: string, fn: () => Promise<T>): Promise<T> {
  await t.db.exec(`
    CREATE OR REPLACE FUNCTION inject_failure() RETURNS TRIGGER AS $$
    BEGIN RAISE EXCEPTION 'injected failure'; END; $$ LANGUAGE plpgsql;
    CREATE TRIGGER inject_failure BEFORE INSERT ON ${table} FOR EACH ROW WHEN (${when}) EXECUTE FUNCTION inject_failure();
  `);
  try { return await fn(); } finally { await t.db.exec(`DROP TRIGGER inject_failure ON ${table}; DROP FUNCTION inject_failure();`); }
}

/**
 * An env whose first call waits before BEGIN: the call reads for a receipt first, and this holds it right
 * after that read, which found none.
 */
function heldBeforeTransaction(): { env: Env; reached: Promise<void>; release: () => void } {
  const reached = deferred(), release = deferred();
  let held = true;
  const wait = async () => { reached.resolve(); await release.promise; };
  const waits = (sql: string) => held && /SELECT state, result/.test(sql) && sql.includes("FROM write_receipts");
  const real = dbOf(t.env);
  // The first read of a receipt runs, and is then held.
  const hold = async <R>(sql: string, run: () => Promise<R>): Promise<R> => {
    if (!waits(sql)) return run();
    held = false;
    const r = await run();
    await wait();
    return r;
  };
  const env = { ...t.env, DB_OVERRIDE: {
    ...real,
    one: <R = Record<string, unknown>>(sql: string, params?: readonly unknown[]) => hold(sql, () => real.one<R>(sql, params)),
    many: <R = Record<string, unknown>>(sql: string, params?: readonly unknown[]) => hold(sql, () => real.many<R>(sql, params)),
    exec: (sql: string, params?: readonly unknown[]) => hold(sql, () => real.exec(sql, params)),
  } } as unknown as Env;
  return { env, reached: reached.promise, release: release.resolve };
}

function deferred<T = void>() { let resolve!: (v: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; }

const OBS = { type: "observation", entity_name: "Tova", observations: ["She likes the window seat."] };

// --- the key ---

test("the key is the tool, the actor and the canonical arguments: sorted keys, strings as sent, arrays in order, allow_repeat left out", async () => {
  assert.equal(
    canonicalArguments({ b: "x", a: ["p", "q"], c: null, d: undefined, allow_repeat: true }),
    canonicalArguments({ a: ["p", "q"], b: "x" }),
  );
  assert.notEqual(canonicalArguments({ b: " x " }), canonicalArguments({ b: "x" }), "a string is kept as it was sent");
  assert.notEqual(await receiptKey("mind_write", { a: 1 }, "self"), await receiptKey("mind_write", { a: 1 }, "http:dashboard"), "the actor counts");
  assert.notEqual(canonicalArguments({ a: ["p", "q"] }), canonicalArguments({ a: ["q", "p"] }), "array order counts");
  assert.equal(await receiptKey("mind_write", { a: 1 }), await receiptKey("mind_write", { a: 1 }));
  assert.notEqual(await receiptKey("mind_write", { a: 1 }), await receiptKey("episode_record", { a: 1 }), "the tool counts");
  assert.match(await receiptKey("mind_write", {}), /^[0-9a-f]{64}$/);
});

// --- a retry inside the window ---

test("a retried mind_write observation writes nothing and returns the first reply with the line", async () => {
  const first = await call("mind_write", OBS);
  assert.match(first.text, /^Added 1 observation to 'Tova'/);
  assert.doesNotMatch(first.text, /already written/);
  const again = await call("mind_write", OBS);
  assert.ok(again.text.startsWith(first.text), "the original reply comes back whole");
  assert.match(again.text, /\(This was already written a moment ago; nothing new was added\. To write it again on purpose, send allow_repeat: true\.\)$/);
  assert.equal(await count("observations"), 1);
  assert.deepEqual((await receipts()).map((r) => [r.tool, r.state]), [["mind_write", "done"]]);
});

test("the same with the embedder down, where the contradiction check cannot hide the duplicate", async () => {
  restoreEmbedder?.();
  restoreEmbedder = embedderDown();
  const first = await call("mind_write", OBS);
  assert.match(first.text, /kept without vectors/);
  const again = await call("mind_write", OBS);
  assert.match(again.text, /already written/);
  assert.equal(await count("observations"), 1);
});

test("key order does not make a different call; spacing does (a retry resends the same bytes)", async () => {
  await call("mind_write", { type: "observation", entity_name: "Tova", observations: ["a thing"] });
  const again = await call("mind_write", { observations: ["a thing"], entity_name: "Tova", type: "observation" });
  assert.match(again.text, /already written/);
  assert.equal(await count("observations"), 1);
  const spaced = await call("mind_write", { observations: ["a thing "], entity_name: "Tova", type: "observation" });
  assert.doesNotMatch(spaced.text, /already written/);
  assert.equal(await count("observations"), 2);
});

test("a different call is a different write", async () => {
  await call("mind_write", OBS);
  const other = await call("mind_write", { ...OBS, observations: ["She takes her tea black."] });
  assert.doesNotMatch(other.text, /already written/);
  assert.equal(await count("observations"), 2);
});

test("a retried journal, relation and entity-with-observations are each written once", async () => {
  await t.db.exec(`INSERT INTO entities (name, entity_type) VALUES ('A', 'concept'), ('B', 'concept')`);
  for (const args of [
    { type: "journal", entry: "Today I found the window seat." },
    { type: "relation", from_entity: "A", to_entity: "B", relation_type: "connects_to" },
    { type: "entity", name: "Orla", entity_type: "person", observations: ["Plays the fiddle."] },
  ]) {
    const first = await call("mind_write", args);
    const again = await call("mind_write", args);
    assert.ok(again.text.startsWith(first.text), `${args.type}: the first reply comes back`);
    assert.match(again.text, /already written/, String(args.type));
  }
  assert.equal(await count("journals"), 1);
  assert.equal(await count("relations"), 1);
  assert.equal(await count("observations"), 1);
});

test("a retried episode_record (an event with facets, feelings, a journal) writes one event", async () => {
  const args = {
    title: "Found the window seat", when: "2026-10-20T15:00:00Z", who: [{ name: "Tova" }], facets: [{ about: "Tova", note: "Sat there all afternoon." }],
    felt: [{ words: "warm" }], entry: "A good afternoon.",
  };
  const first = await call("episode_record", args);
  assert.doesNotMatch(first.text, /^episode_record/);
  const again = await call("episode_record", args);
  assert.ok(again.text.startsWith(first.text));
  assert.match(again.text, /already written/);
  assert.equal(await count("events"), 1);
  assert.equal(await count("journals"), 1);
  assert.equal(await count("observations"), 1);
  // the old forms
  const journal = { entry: "A plain journal line." };
  await call("episode_record", journal);
  assert.match((await call("episode_record", journal)).text, /already written/);
  assert.equal(await count("journals"), 2);
});

// --- the window, and the say-so ---

test("a matching receipt older than the window is a deliberate repeat and is written", async () => {
  await call("mind_write", OBS);
  await age(RECEIPT_WINDOW_SECONDS / 60 + 1);
  const later = await call("mind_write", OBS);
  assert.doesNotMatch(later.text, /already written/);
  assert.equal(await count("observations"), 2);
  // and the receipt is now the new call's: a retry of that one is met
  assert.match((await call("mind_write", OBS)).text, /already written/);
  assert.equal(await count("observations"), 2);
  assert.equal((await receipts()).length, 1, "one receipt for the key, replaced not added");
});

test("just inside the window is still a retry, with the age said in minutes", async () => {
  await call("mind_write", OBS);
  await age(9);
  const again = await call("mind_write", OBS);
  assert.match(again.text, /already written 9 minutes ago;/);
  assert.equal(await count("observations"), 1);
});

test("allow_repeat writes again inside the window, and a retry of that is met", async () => {
  await call("mind_write", OBS);
  const repeat = await call("mind_write", { ...OBS, allow_repeat: true });
  assert.doesNotMatch(repeat.text, /already written/);
  assert.equal(await count("observations"), 2);
  assert.match((await call("mind_write", OBS)).text, /already written/, "allow_repeat is not part of the key");
  assert.equal(await count("observations"), 2);
});

test("tools/list shows allow_repeat on the tools that take receipts, and on no other", async () => {
  const res = await handleMcpProtocolRequest(
    new Request("http://mind/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) }),
    t.env,
    { serverName: "test", serverVersion: "0", tools: TOOLS, toolHandlers: mcpToolHandlers, surface: { list: listTools, resolve: resolveTool } },
  );
  const tools = (await res.json() as { result: { tools: Array<{ name: string; description: string; inputSchema: { properties: Record<string, { type: string }> } }> } }).result.tools;
  for (const name of ["mind_write", "episode_record", "active_carry", "active_append", "predict", "weather_log"]) {
    const tool = tools.find((x) => x.name === name)!;
    assert.equal(tool.inputSchema.properties.allow_repeat.type, "boolean", name);
    assert.match((tool.inputSchema.properties.allow_repeat as { description?: string }).description ?? "", /within 10 minutes is taken for a retry/, name);
  }
  for (const name of ["mind_search", "mind_edit", "graph_shape", "weather_word"]) {
    assert.equal(tools.find((x) => x.name === name)!.inputSchema.properties.allow_repeat, undefined, `${name}: not a tool that takes receipts`);
  }
  // Every tool that takes receipts lists it (the registry's; the surface's own are checked where they are listed).
  for (const name of Object.keys(RECEIPT_TOOLS)) {
    const tool = tools.find((x) => x.name === name);
    if (tool) assert.equal(tool.inputSchema.properties.allow_repeat.type, "boolean", name);
  }
});

// --- a failure leaves no receipt that claims success ---

test("a write the database refuses leaves no receipt, so the corrected retry is written", async () => {
  await failing("observations", "NEW.content = 'FAIL'", async () => {
    const failed = await call("mind_write", { type: "observation", entity_name: "Tova", observations: ["FAIL"] });
    assert.ok(failed.isError);
  });
  assert.deepEqual(await receipts(), [], "the claim went back with the rolled-back transaction");
  assert.equal(await count("entities"), 0, "and no empty entity");
  const retry = await call("mind_write", { type: "observation", entity_name: "Tova", observations: ["FAIL"] });
  assert.doesNotMatch(retry.text, /already written/);
  assert.equal(await count("observations"), 1);
});

test("a refusal before any write takes no receipt", async () => {
  const refused = await call("mind_write", { type: "observation", entity_name: "Tova", observations: [""] });
  assert.match(refused.text, /Nothing was written\.$/);
  assert.deepEqual(await receipts(), []);
});

// --- several transactions: a call that fails part-way ---

test("mind_write that fails part-way: the receipt says which were kept; the retry returns that and re-adds none", async () => {
  const args = { type: "observation", entity_name: "Tova", observations: ["one", "two", "FAIL", "four"] };
  const failed = await failing("observations", "NEW.content = 'FAIL'", () => call("mind_write", args));
  assert.ok(failed.isError);
  assert.match(failed.text, /^mind_write failed: it stopped partway\. Observation ids 1, 2 were kept before it; nothing after them was written\. Add the rest again\.$/);
  assert.equal(await count("observations"), 2);
  const [receipt] = await receipts();
  assert.equal(receipt.state, "failed");
  assert.deepEqual(receipt.result, { kept_observations: [1, 2] });

  // The cause is gone and the same call is sent again: it is met with exactly what was kept, and writes nothing.
  const retry = await call("mind_write", args);
  assert.equal(retry.isError, false);
  assert.equal(retry.text, RECEIPT_FAILED_KEPT([1, 2]));
  assert.equal(retry.text, "This exact call stopped partway before. Observation ids 1, 2 were kept and nothing after them was written; nothing new was added now. Send only what's left, as a new call.", "the whole reply, not a note under one");
  assert.equal(await count("observations"), 2, "none re-added, none of the rest written");

  // The rest, sent as the new call it is, is written.
  const rest = await call("mind_write", { ...args, observations: ["FAIL", "four"] });
  assert.match(rest.text, /Added 2 observations/);
  assert.equal(await count("observations"), 4);
});

test("a write that stops part-way: the server log carries the SQLSTATE (and a constraint's name) beside the class, never the message or a value", async () => {
  await t.db.exec(`
    CREATE OR REPLACE FUNCTION inject_failure() RETURNS TRIGGER AS $$
    BEGIN RAISE EXCEPTION 'row value Hunter-2-Hunter refused'; END; $$ LANGUAGE plpgsql;
    CREATE TRIGGER inject_failure BEFORE INSERT ON observations FOR EACH ROW WHEN (NEW.content = 'FAIL') EXECUTE FUNCTION inject_failure();
  `);
  const logged: string[] = [];
  const original = console.error;
  console.error = (...a: unknown[]) => { logged.push(a.map(String).join(" ")); };
  let failed: Reply;
  try {
    failed = await call("mind_write", { type: "observation", entity_name: "Tova", observations: ["one", "FAIL"] });
  } finally {
    console.error = original;
    await t.db.exec(`DROP TRIGGER inject_failure ON observations; DROP FUNCTION inject_failure();`);
  }
  assert.ok(failed.isError);
  assert.doesNotMatch(failed.text, /Hunter/, "the database's words do not reach the mind");
  const line = logged.find((l) => l.includes("mind_write threw"));
  assert.ok(line, `no failure line in: ${JSON.stringify(logged)}`);
  assert.match(line, /threw \(P0001\)/, "the SQLSTATE beside the class");
  assert.ok(!logged.some((l) => l.includes("Hunter")), "and no message, no value, in any line");
  // A constraint's name rides with the code when there is one (shared/err-class.ts).
  assert.equal(errClass(Object.assign(new Error("Key (content)=(Hunter-2-Hunter) already exists."), { code: "23505", constraint: "observations_pkey" })), "23505:observations_pkey");
});

test("a receipt that cannot be settled logs its class, never the message", async () => {
  const SECRET = "the thing I only told the garden";
  const env = { ...t.env, DB_OVERRIDE: failWhen(dbOf(t.env), /UPDATE write_receipts SET state = 'done'/,
    () => Object.assign(new Error(`row ${SECRET} refused`), { code: "57014" }), { later: true }) } as unknown as Env;
  const logged: string[] = [];
  const original = console.error;
  console.error = (...a: unknown[]) => { logged.push(a.map(String).join(" ")); };
  try {
    const reply = await call("mind_write", { type: "observation", entity_name: "Tova", observations: ["kept"] }, env);
    assert.equal(reply.isError, false, "the write is done and the mind is owed its reply");
  } finally {
    console.error = original;
  }
  const line = logged.find((l) => l.startsWith("[receipts]"));
  assert.ok(line, JSON.stringify(logged));
  assert.match(line, /receipt not settled \(57014\)/);
  assert.ok(!logged.some((l) => l.includes(SECRET)), JSON.stringify(logged));
});

test("the same for the entity form with observations", async () => {
  const args = { type: "entity", name: "Orla", entity_type: "person", observations: ["one", "FAIL"] };
  const failed = await failing("observations", "NEW.content = 'FAIL'", () => call("mind_write", args));
  assert.ok(failed.isError);
  assert.equal((await call("mind_write", args)).text, RECEIPT_FAILED_KEPT([1]));
  assert.equal(await count("observations"), 1);
});

test("a call that died part-way (no one settled its receipt) reads the same once its lease is out, and 'still going' before", async () => {
  // The process went after the second observation: the receipt is 'running' with two kept.
  const args = { type: "observation", entity_name: "Tova", observations: ["one", "two", "three"] };
  await t.db.query(
    `INSERT INTO write_receipts (tool, key_hash, token, state, result) VALUES ('mind_write', $1, 'dead', 'running', '{"kept_observations":[7,8]}'::jsonb)`,
    [await receiptKey("mind_write", args)],
  );
  // Moving just now: a duplicate waits a little (400 ms here), then says it is still going.
  assert.equal((await call("mind_write", args)).text, RECEIPT_RUNNING);
  // Not moved for the lease: the call is taken to have died.
  await t.db.exec(`UPDATE write_receipts SET updated_at = NOW() - interval '3 minutes'`);
  assert.equal((await call("mind_write", args)).text, RECEIPT_FAILED_KEPT([7, 8]));
  assert.equal(await count("observations"), 0, "and writes nothing");
});

// --- a corrected resend after a partial call ---

test("a corrected resend after a partial mind_write adds only what was not kept, and says what was", async () => {
  const wrong = { type: "observation", entity_name: "Tova", observations: ["one", "two", "FAIL", "four"] };
  const failed = await failing("observations", "NEW.content = 'FAIL'", () => call("mind_write", wrong));
  assert.ok(failed.isError);
  assert.equal(await count("observations"), 2);
  // A new key, since the third text changed: it must not write "one" and "two" again.
  const fixed = await call("mind_write", { ...wrong, observations: ["one", "two", "fixed", "four"] });
  assert.equal(fixed.isError, false, fixed.text);
  assert.match(fixed.text, /^Added 2 observations to 'Tova'/);
  assert.match(fixed.text, /\(Not added again: "one" was already kept as id 1; "two" was already kept as id 2\.\)$/);
  assert.deepEqual((await rows<{ content: string }>(`SELECT content FROM observations ORDER BY id`)).map((r) => r.content), ["one", "two", "fixed", "four"]);
  // Everything already kept: nothing is written, and no receipt is taken for it.
  const before = await count("write_receipts");
  const all = await call("mind_write", { ...wrong, observations: ["one", "two"] });
  assert.match(all.text, /^Nothing new was added\. \(Not added again: "one" was already kept as id 1; "two" was already kept as id 2\.\)$/);
  assert.equal(await count("observations"), 4);
  assert.equal(await count("write_receipts"), before);
});

test("an identical resend after the window, a second entity, allow_repeat and a call that completed", async () => {
  const wrong = { type: "observation", entity_name: "Tova", observations: ["one", "two", "FAIL", "four"] };
  await failing("observations", "NEW.content = 'FAIL'", () => call("mind_write", wrong));
  await age(11); // past the ten minutes: the identical call is a new call
  const again = await call("mind_write", wrong);
  assert.match(again.text, /^Added 2 observations to 'Tova'/, "FAIL and four");
  assert.match(again.text, /"one" was already kept as id 1; "two" was already kept as id 2/);
  assert.equal(await count("observations"), 4);

  // Another entity's observations are its own: the same words about Orla are written.
  const orla = await call("mind_write", { type: "observation", entity_name: "Orla", observations: ["one", "two"] });
  assert.match(orla.text, /^Added 2 observations to 'Orla'/);
  assert.doesNotMatch(orla.text, /Not added again/);

  // allow_repeat writes it all again.
  await t.db.exec(`UPDATE write_receipts SET state = 'failed', result = '{"kept_observations":[1,2]}'::jsonb WHERE tool = 'mind_write'`);
  const repeat = await call("mind_write", { type: "observation", entity_name: "Tova", observations: ["one", "two"], allow_repeat: true });
  assert.match(repeat.text, /^Added 2 observations to 'Tova'/);
  assert.doesNotMatch(repeat.text, /Not added again/);
});

test("only a call that stopped part-way keeps its words out of a later one: a call that completed does not", async () => {
  await call("mind_write", { type: "observation", entity_name: "Tova", observations: ["x"] });
  const next = await call("mind_write", { type: "observation", entity_name: "Tova", observations: ["x", "y"] });
  assert.match(next.text, /^Added 2 observations to 'Tova'/);
  assert.equal(await count("observations"), 3);
});

test("the entity form, and episode_record's observation form, leave out what a call that stopped part-way kept", async () => {
  const entity = { type: "entity", name: "Orla", entity_type: "person", observations: ["one", "FAIL"] };
  await failing("observations", "NEW.content = 'FAIL'", () => call("mind_write", entity));
  const fixed = await call("mind_write", { ...entity, observations: ["one", "fixed"] });
  assert.match(fixed.text, /^Thing 'Orla' made or updated, with 1 observation /);
  assert.match(fixed.text, /"one" was already kept as id 1/);
  assert.equal(await count("observations"), 2);

  const episode = { entity_name: "Nell", observations: ["a", "FAIL", "c"] };
  await failing("observations", "NEW.content = 'FAIL'", () => call("episode_record", episode));
  const resent = await call("episode_record", { ...episode, observations: ["a", "b", "c"] });
  assert.match(resent.text, /^Added 2 observations to 'Nell'/);
  assert.match(resent.text, /"a" was already kept as id [0-9]+/);
});

// --- allow_repeat does not take over a call that is running ---

test("allow_repeat takes over a done or failed receipt, or a running one past its lease, never a running one", async () => {
  const key = await receiptKey("mind_write", OBS);
  await t.db.query(`INSERT INTO write_receipts (tool, key_hash, token, state, result) VALUES ('mind_write', $1, 'another call', 'running', '{"kept_observations":[]}'::jsonb)`, [key]);
  const refused = await call("mind_write", { ...OBS, allow_repeat: true });
  assert.equal(refused.text, RECEIPT_RUNNING);
  assert.equal(await count("observations"), 0);
  // Past the lease, the call is taken to have died, and a repeat said on purpose may go ahead.
  await t.db.exec(`UPDATE write_receipts SET updated_at = NOW() - interval '3 minutes'`);
  const taken = await call("mind_write", { ...OBS, allow_repeat: true });
  assert.match(taken.text, /^Added 1 observation to 'Tova'/);
  assert.equal(await count("observations"), 1);
  // Done: a repeat on purpose goes ahead (as it always did).
  assert.match((await call("mind_write", { ...OBS, allow_repeat: true })).text, /^Added 1 observation/);
  // Failed too.
  await t.db.exec(`UPDATE write_receipts SET state = 'failed'`);
  assert.match((await call("mind_write", { ...OBS, allow_repeat: true })).text, /^Added 1 observation/);
  assert.equal(await count("observations"), 3);
});

test("a call past the window does not take over a running receipt either, until its lease is out", async () => {
  const key = await receiptKey("mind_write", OBS);
  await t.db.query(`INSERT INTO write_receipts (tool, key_hash, token, state, created_at) VALUES ('mind_write', $1, 'another call', 'running', NOW() - interval '11 minutes')`, [key]);
  assert.equal((await call("mind_write", OBS)).text, RECEIPT_RUNNING, "moving just now: it is still going");
  assert.equal(await count("observations"), 0);
});

// --- a write that wrote nothing hands its receipt back ---

test("a write the database quietly skipped takes no receipt: drive_pulse, small_joy, quietly_want, predict", async () => {
  await t.db.exec(`INSERT INTO drives (drive, display_name, baseline, body_feel) VALUES ('seeking', 'Seeking', 0.2, '[{"min":0,"label":"quiet"}]')`);
  const skipping = async <T>(table: string, fn: () => Promise<T>): Promise<T> => {
    await t.db.exec(`
      CREATE OR REPLACE FUNCTION skip_row() RETURNS TRIGGER AS $$ BEGIN RETURN NULL; END; $$ LANGUAGE plpgsql;
      CREATE TRIGGER skip_row BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION skip_row();
    `);
    try { return await fn(); } finally { await t.db.exec(`DROP TRIGGER skip_row ON ${table}; DROP FUNCTION skip_row();`); }
  };
  const cases: Array<[string, string, Record<string, unknown>, RegExp, string]> = [
    ["drive_pulse", "drive_states", { person_presence: 0.5 }, /could NOT be kept/, "drive_states WHERE source = 'pulse'"],
    ["small_joy", "inner_entries", { body: "The window seat" }, /could NOT be kept/, "inner_entries"],
    ["quietly_want", "inner_entries", { body: "To walk by the sea" }, /could NOT be kept/, "inner_entries"],
    ["predict", "predictions", { claim: "The rowan fruits" }, /could NOT be kept/, "predictions"],
  ];
  for (const [tool, table, args, failure, written] of cases) {
    await t.db.exec(`DELETE FROM inner_entries; DELETE FROM write_receipts`);
    const refused = await skipping(table, () => call(tool, args));
    assert.match(refused.text, failure, tool);
    assert.equal(await count("write_receipts"), 0, `${tool}: nothing was written, so no receipt`);
    // The same call, once the cause is gone, is written and not swallowed.
    const done = await call(tool, args);
    assert.doesNotMatch(done.text, /already written|FAILED/, tool);
    assert.equal(await count(written), 1, tool);
  }
});

// --- the dispatcher, on its own ---

test("a handler that swallows the hit is never answered with its own value as if it had written; a store that throws does not fail a write that is done", async () => {
  const tool = "unit2";
  const key = await receiptKey(tool, {});
  const swallowing = async () => {
    // Another call's receipt is there when the claim is made, and gone before anyone reads it; the handler catches the hit.
    await t.db.query(`INSERT INTO write_receipts (tool, key_hash, token, state) VALUES ($1, $2, 'another call', 'done') ON CONFLICT DO NOTHING`, [tool, key]);
    try {
      await receiptedWrite(t.env, (db) => db.exec(`INSERT INTO journals (entry_date, content) VALUES ('2026-10-26', 'never written')`));
    } catch (e) {
      if (!(e instanceof ReceiptHit)) throw e;
      await t.db.exec(`DELETE FROM write_receipts`);
    }
    return "looks like it worked";
  };
  const codec = { store: (v: string) => ({ reply: v }), replay: (_s: unknown, note: string) => note };
  await assert.rejects(withReceipt(t.env, { tool, params: {}, repeat: false, actor: "self" }, swallowing, codec), /refused as a duplicate/);
  assert.equal(await count("journals"), 0);

  const wrote = async () => { await receiptedWrite(t.env, (db) => db.exec(`INSERT INTO journals (entry_date, content) VALUES ('2026-10-26', 'written')`)); return "done"; };
  const throwing = { store: (): never => { throw new Error("cannot keep this answer"); }, replay: (_s: unknown, note: string) => note };
  assert.equal(await withReceipt(t.env, { tool: "unit3", params: {}, repeat: false, actor: "self" }, wrote, throwing), "done");
  assert.equal(await count("journals"), 1);
});

// --- races, made deterministic ---

test("a duplicate that arrives while the first is finishing waits for it and returns its reply", async () => {
  // Hold the first call after its transaction has committed (its claim and its row are in), in the vector write.
  const committed = deferred(), release = deferred();
  // The vector write is held at its first statement, after the row's transaction has committed.
  const held: Env = { ...t.env, DB_OVERRIDE: tapConnections(dbOf(t.env), async (sql) => { if (/INSERT INTO embeddings/.test(sql)) { committed.resolve(); await release.promise; } }) };
  const first = call("mind_write", OBS, held);
  await committed.promise;
  assert.deepEqual((await receipts()).map((r) => r.state), ["running"]);
  const second = call("mind_write", OBS);
  setTimeout(() => release.resolve(), 80);
  const [a, b] = await Promise.all([first, second]);
  assert.match(a.text, /^Added 1 observation to 'Tova'/);
  assert.doesNotMatch(a.text, /already written/);
  assert.ok(b.text.startsWith(a.text), "the second got the first's reply");
  assert.match(b.text, /already written/);
  assert.equal(await count("observations"), 1);
  assert.deepEqual((await receipts()).map((r) => r.state), ["done"]);
});

test("a duplicate whose first call is still going after the wait is told so, and writes nothing", async () => {
  const committed = deferred(), release = deferred();
  // The vector write is held at its first statement, after the row's transaction has committed.
  const held: Env = { ...t.env, DB_OVERRIDE: tapConnections(dbOf(t.env), async (sql) => { if (/INSERT INTO embeddings/.test(sql)) { committed.resolve(); await release.promise; } }) };
  const first = call("mind_write", OBS, held);
  await committed.promise;
  const second = await call("mind_write", OBS);
  assert.equal(second.text, RECEIPT_RUNNING);
  release.resolve();
  await first;
  assert.equal(await count("observations"), 1);
});

test("a duplicate that passed the read before the first wrote loses the claim inside its transaction and writes nothing", async () => {
  // The first call is held before its transaction (in the embedder), after it has looked for a receipt and found none.
  const reached = deferred(), release = deferred();
  restoreEmbedder?.();
  let held = true;
  restoreEmbedder = setEmbedderForTests(async (_env, text) => {
    if (held) { held = false; reached.resolve(); await release.promise; }
    return axis(text);
  });
  const first = call("mind_write", OBS);
  await reached.promise;
  // The second runs whole while the first waits: it writes and settles its receipt.
  const second = await call("mind_write", OBS);
  assert.doesNotMatch(second.text, /already written/);
  release.resolve();
  const lost = await first;
  assert.ok(lost.text.startsWith(second.text), "the first, a duplicate now, gets the winner's reply");
  assert.match(lost.text, /already written/);
  assert.equal(await count("observations"), 1);
  assert.equal(await count("entities"), 1);
});

test("two journals racing for one receipt: the loser's transaction rolls back whole", async () => {
  const args = { type: "journal", entry: "A line, sent twice." };
  const hold = heldBeforeTransaction();
  const first = call("mind_write", args, hold.env);
  await hold.reached;
  const winner = await call("mind_write", args);
  assert.doesNotMatch(winner.text, /already written/);
  hold.release();
  const loser = await first;
  assert.ok(loser.text.startsWith(winner.text));
  assert.match(loser.text, /already written/);
  assert.equal(await count("journals"), 1);
});

test("two events racing for one receipt: nothing of the loser's is left (no event, place, person or facet twice)", async () => {
  const args = { title: "A walk", where: "The park", who: [{ name: "Tova" }], facets: [{ about: "Tova", note: "Walked fast." }] };
  const hold = heldBeforeTransaction();
  const first = call("episode_record", args, hold.env);
  await hold.reached;
  await call("episode_record", args);
  hold.release();
  assert.match((await first).text, /already written/);
  assert.equal(await count("events"), 1);
  assert.equal(await count("observations"), 1);
  assert.equal(await count("event_participants"), 1);
});

test("a claim that ran into a receipt which is gone by the time it is read writes, rather than say 'already written' of nothing", async () => {
  const tool = "unit";
  const key = await receiptKey(tool, {});
  let runs = 0;
  const run = async () => {
    runs++;
    // A receipt that is there when the claim is made (another call's), and gone before anyone reads it (pruned).
    if (runs === 1) await t.db.query(`INSERT INTO write_receipts (tool, key_hash, token, state) VALUES ($1, $2, 'another call', 'done')`, [tool, key]);
    try {
      await receiptedWrite(t.env, (db) => db.exec(`INSERT INTO journals (entry_date, content) VALUES ('2026-10-26', 'written once')`));
    } catch (e) {
      if (e instanceof ReceiptHit) await t.db.exec(`DELETE FROM write_receipts`);
      throw e;
    }
    return "written";
  };
  const codec = { store: (v: string) => ({ reply: v }), replay: (_s: unknown, note: string) => note };
  assert.equal(await withReceipt(t.env, { tool, params: {}, repeat: false, actor: "self" }, run, codec), "written");
  assert.equal(runs, 2);
  assert.equal(await count("journals"), 1, "written once: the hit rolled back, the second try wrote");
});

test("a verb that finds nothing to contest takes no receipt, so the call made right after the claim exists is written", async () => {
  const missing = await call("predict_contest", { id: 99, claim: "It will not fruit" });
  assert.match(missing.text, /no claim #99/);
  assert.equal(await count("write_receipts"), 0);
  await call("predict", { claim: "The rowan fruits", expect_by: "2026-10-31" });
  const done = await call("predict_contest", { id: 1, claim: "It will not fruit" });
  assert.doesNotMatch(done.text, /already written/);
});

// --- a tool that does not take receipts ---

test("a tool that takes no receipt is untouched by a repeat", async () => {
  await call("mind_write", OBS);
  const a = await call("mind_search", { query: "window seat" });
  const b = await call("mind_search", { query: "window seat" });
  assert.doesNotMatch(a.text + b.text, /already written/);
  assert.deepEqual((await receipts()).map((r) => r.tool), ["mind_write"]);
});

// --- retention ---

test("the retention pass prunes receipts older than a day, in batches, and leaves the rest and the ledger of removals alone", async () => {
  // 1,200 a day and more old (three batches of 500), and a few inside the day.
  await t.db.query(`
    INSERT INTO write_receipts (tool, key_hash, token, state, created_at)
    SELECT 'mind_write', lpad(to_hex(g), 64, '0'), 't', 'done',
           NOW() - CASE WHEN g <= 1200 THEN (24 * 60 + 5 + g || ' minutes')::interval ELSE ((g - 1200) * 100 || ' minutes')::interval END
    FROM generate_series(1, 1205) g
  `);
  const removalsBefore = await count("removals");
  const summary = await runRetention(t.env);
  assert.equal(summary.write_receipts_pruned, 1200);
  assert.equal(await count("write_receipts"), 5, "those inside the day stay");
  assert.equal(await count("removals"), removalsBefore, "a receipt is machinery, not a memory: no removals row");
  // Idle: nothing more.
  assert.equal((await runRetention(t.env)).write_receipts_pruned, 0);
});
