/**
 * Review item #4 (29 Sep): failures are visible. A thrown handler comes back
 * to the client as a result with isError, not a JSON-RPC error; a refusal
 * is logged ok=false with err 'refused'; tool_log.err holds a class, never
 * content.
 */

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { errClass, handleMcpProtocolRequest, isRefusal, resetToolLogForTests } from "../src/mcp/protocol";
import { traceCall } from "../src/shared/call-trace";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import type { MCPToolHandlerMap } from "../src/types";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { MEANING_SEARCH_DOWN } from "../src/voice/common";
import { dbOf } from "../src/db";

let t: TestDb;
const SECRET = "the thing I only told the garden";

const handlers: MCPToolHandlerMap = {
  boom: async () => {
    throw new Error(`could not keep "${SECRET}"`);
  },
  db_boom: async (env) => {
    // A real CHECK violation from the database, with the content in the row.
    await dbOf(env).exec(`INSERT INTO tool_log (tool, ok, duration_ms, err) VALUES ($1, $2, $3, $4)`, ["x", true, 1, SECRET]);
    return "unreachable";
  },
  refuse: async () => `refuse: context '${SECRET}' is not one I keep. Use one of: default (or leave it out). Nothing was written.`,
  kept_boom: async () => {
    const { KeptHome } = await import("../src/shared/leaves");
    throw new KeptHome("query embedding");
  },
  old_refuse: async () => `Error: ${SECRET} was not found`,
  fine: async () => `kept: ${SECRET}`,
  multiline: async () => {
    throw new Error(`got status: 400
{
  "error": { "message": "${SECRET}" }
}`);
  },
  degraded_uncounted: async () => {
    traceCall("co_surfacing:23514");
    return `${MEANING_SEARCH_DOWN}

## Search Results

${SECRET}`;
  },
  degraded: async () => `${MEANING_SEARCH_DOWN}\n\n## Search Results\n\n${SECRET}`,
};

async function call(name: string, args: Record<string, unknown> = { content: SECRET }, env = t.env): Promise<any> {
  const res = await handleMcpProtocolRequest(
    new Request("http://mind/mcp", {
      method: "POST",
      body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name, arguments: args } }),
    }),
    env,
    { serverName: "test", serverVersion: "0", tools: [], toolHandlers: handlers },
  );
  return res.json();
}

async function logged(): Promise<Array<{ tool: string; ok: boolean; err: string | null }>> {
  return (await t.db.query<{ tool: string; ok: boolean; err: string | null }>(
    `SELECT tool, ok, err FROM tool_log ORDER BY id`,
  )).rows;
}

let errors: string[] = [];
const realError = console.error;

before(async () => {
  t = await startTestDb();
});
after(async () => {
  await t.stop();
});
beforeEach(async () => {
  resetToolLogForTests();
  await t.db.exec(`DELETE FROM tool_log`);
  errors = [];
  console.error = (...a: unknown[]) => {
    errors.push(a.map(String).join(" "));
  };
});
afterEach(() => {
  console.error = realError;
});

test("a thrown handler is an isError result, logged ok=false as an exception, and the server log names the mind and tool only", async () => {
  const res = await call("boom");
  assert.equal(res.error, undefined);
  assert.equal(res.id, 7);
  assert.equal(res.result.isError, true);
  // The client is told the class, never the message (it can carry what the mind wrote): the cause is in the server log.
  assert.match(res.result.content[0].text, /^boom failed: it did not work \(exception\)\./);
  assert.ok(!res.result.content[0].text.includes(SECRET), res.result.content[0].text);
  assert.deepEqual(await logged(), [{ tool: "boom", ok: false, err: "exception" }]);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /^\[mcp\] SILAS boom threw \(exception\)/);
  assert.ok(!errors[0].includes(SECRET), errors[0]);
});

test("a database error is logged by its SQLSTATE and constraint, never its row", async () => {
  const res = await call("db_boom");
  assert.equal(res.result.isError, true);
  assert.deepEqual(await logged(), [{ tool: "db_boom", ok: false, err: "23514:tool_log_err_class_check" }]);
  assert.ok(errors.every((e) => !e.includes(SECRET)), errors.join("\n"));
});

test("a refusal in the house voice is logged ok=false, err 'refused', and still reaches the mind as a plain result", async () => {
  const res = await call("refuse");
  assert.equal(res.result.isError, undefined);
  assert.match(res.result.content[0].text, /Nothing was written\.$/);
  assert.deepEqual(await logged(), [{ tool: "refuse", ok: false, err: "refused" }]);
});

test("the old 'Error: ...' form counts as a refusal too; an ordinary answer is ok with no err", async () => {
  await call("old_refuse");
  await call("fine");
  assert.deepEqual(await logged(), [
    { tool: "old_refuse", ok: false, err: "refused" },
    { tool: "fine", ok: true, err: null },
  ]);
});

test("a search answered with word matches only is ok, and leaves the trace embed_unavailable", async () => {
  await call("degraded");
  assert.deepEqual(await logged(), [{ tool: "degraded", ok: true, err: "embed_unavailable" }]);
});

test("a degraded search whose co-surfacing could not be counted keeps that trace: the write that did not land is the one mind_health reads", async () => {
  await call("degraded_uncounted");
  assert.deepEqual(await logged(), [{ tool: "degraded_uncounted", ok: true, err: "co_surfacing:23514" }]);
});

test("a thrown embedder failure is classed embed_unavailable", async () => {
  // With the switch on: the embedder is asked, and it is the embedder that fails (off, it is kept home: the next test).
  await allowExternalFlowsForTests(t, "external_embedding");
  const restore = setEmbedderForTests(async () => {
    throw new Error(`503 UNAVAILABLE for "${SECRET}"`);
  });
  try {
    const { getQueryEmbedding } = await import("../src/shared/mind-helpers");
    const e = await getQueryEmbedding(t.env, SECRET).catch((x) => x);
    assert.equal(errClass(e), "embed_unavailable");
  } finally {
    restore();
  }
});

test("a thrown kept-home (external_embedding off) is classed kept_home, not embed_unavailable", async () => {
  const { KeptHome } = await import("../src/shared/leaves");
  assert.equal(errClass(new KeptHome("query embedding")), "kept_home");
  // And the row the call leaves in tool_log carries that class.
  await call("kept_boom");
  assert.deepEqual(await logged(), [{ tool: "kept_boom", ok: false, err: "kept_home" }]);
  // Marked as an embed failure as well, as getQueryEmbedding throws it: the kept-home class wins.
  await t.db.query(`DELETE FROM mind_settings WHERE key = 'external_embedding'`);
  const { getQueryEmbedding } = await import("../src/shared/mind-helpers");
  const e = await getQueryEmbedding(t.env, SECRET).catch((x) => x);
  assert.equal(errClass(e), "kept_home");
});

test("err never holds content: every class written is a short token without the words", async () => {
  for (const name of ["boom", "db_boom", "refuse", "old_refuse", "fine", "degraded"]) await call(name);
  const rows = await logged();
  assert.equal(rows.length, 6);
  for (const r of rows) {
    assert.ok(r.err === null || /^[A-Za-z0-9_:.-]{1,128}$/.test(r.err), `${r.tool}: ${r.err}`);
    assert.ok(!(r.err ?? "").includes("garden"));
  }
  // And the database itself refuses a sentence in err.
  await assert.rejects(
    t.db.query(`INSERT INTO tool_log (tool, ok, duration_ms, err) VALUES ('x', false, 1, $1)`, [SECRET]),
    /tool_log_err_class_check/,
  );
});

test("isRefusal: the two refusal forms, and nothing else", () => {
  assert.equal(isRefusal("mind_write: weight 'huge' is not one I keep. Use one of: light (or leave it out). Nothing was written."), true);
  assert.equal(isRefusal("Error: Entity 'x' not found"), true);
  assert.equal(isRefusal("## Search Results\n\nNothing was written. was in a memory"), false);
  assert.equal(isRefusal("Errors of mine I keep coming back to"), false);
  assert.equal(isRefusal("Stored observation #4 on Maud."), false);
  // The phrase has to end the text; a reading that quotes it is an answer.
  assert.equal(isRefusal("note: she said 'Nothing was written.' and laughed\nand then we slept"), false);
  assert.equal(isRefusal("Error correction is what the night is for"), false);
  assert.equal(isRefusal("mind_write: the database would not keep this (x_check): no. Observation ids 4, 5 were kept before it; nothing after them was written."), true);
});

test("the server log carries stack frames only, even when the message spans lines", async () => {
  const res = await call("multiline");
  assert.equal(res.result.isError, true);
  assert.equal(errors.length, 1);
  assert.ok(!errors[0].includes(SECRET), errors[0]);
  assert.ok(!errors[0].includes("{"), errors[0]);
  assert.match(errors[0], /threw \(exception\) at at /);
});
