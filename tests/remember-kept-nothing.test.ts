/**
 * remember says "kept" only over something kept (Simon's word pass, 23 Dec 2026: "a refusal wants a marker that is not its
 * wording"). A refusal used to be told from an answer by its words alone, so a sentence that did not begin with a tool's
 * name was logged as a success and answered under "remember: kept as ...". Every call here goes through the MCP door.
 */

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { handleMcpProtocolRequest, isRefusal, resetToolLogForTests } from "../src/mcp/protocol";
import { TOOLS, mcpToolHandlers } from "../src/mcp/registry";
import * as Surface from "../src/mcp/surface";
import { notKept, refused, traceCall, withCallTrace } from "../src/shared/call-trace";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
const surface = {
  list: (e: never) => Surface.toolList(e), resolve: Surface.resolveTool,
  shape: { shaped: Surface.isShapedTool, route: Surface.routeToolCall, definition: Surface.definitionToday, instructions: Surface.toolInstructions, retired: Surface.retiredTool },
};

const realError = console.error;
before(async () => {
  t = await startTestDb();
  for (const key of ["lessons", "links"]) {
    await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ($1, 'true'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key]);
  }
  Surface.resetToolSurfaceForTests();
});
after(async () => { await t.stop(); });
beforeEach(async () => {
  resetToolLogForTests();
  await t.db.exec(`DELETE FROM tool_log; DELETE FROM write_receipts`);
  console.error = () => {};
});
afterEach(() => { console.error = realError; });

async function call(name: string, args: Record<string, unknown>): Promise<{ text: string; log: string[] }> {
  await t.db.exec(`DELETE FROM tool_log`);
  const res = await handleMcpProtocolRequest(
    new Request("http://mind/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }),
    t.env, { serverName: "test", serverVersion: "0", tools: TOOLS, toolHandlers: mcpToolHandlers, surface: surface as never },
  );
  const body = (await res.json()) as { result?: { content: Array<{ text: string }> }; error?: { message: string } };
  const log = (await t.db.query<{ tool: string; ok: boolean; err: string | null }>(`SELECT tool, ok, err FROM tool_log ORDER BY id`)).rows;
  return { text: body.result?.content[0].text ?? String(body.error?.message), log: log.map((r) => `${r.tool} ${r.ok ? "ok" : r.err}`) };
}

const REFUSED: Array<[string, Record<string, unknown>, string]> = [
  ["a value that is not there, held", { as: "value", id: 99999 }, "compass_hold"],
  ["a value that is not there, held with a note", { as: "value", id: 99999, text: "I lean on it" }, "compass_hold"],
  ["a value that is not there, refused by", { as: "refusal", id: 99999, text: "No" }, "compass_refuse"],
  ["a claim that is not there, contested", { as: "claim", id: 99999, text: "It will not" }, "predict_contest"],
  ["a claim whose day cannot be read", { as: "claim", text: "It will snow", expect_by: "soon" }, "predict"],
  ["a memory that is not there, sat with", { as: "feeling", id: 99999, text: "tender" }, "mind_sit"],
  ["a change dated by no day", { as: "change learned", text: "To ask first", when: "whenever" }, "self_mark"],
  ["a fact with a weight that is not one", { as: "fact", name: "Rusty", text: "Rusty hums", weight: "enormous" }, "mind_write"],
  ["a happening dated by no day", { as: "happening", text: "We walked", when: "whenever" }, "episode_record"],
];

for (const [what, args, verb] of REFUSED) {
  test(`remember, ${what}: refused in its own words, never "kept as", and logged as a refusal`, async () => {
    const { text, log } = await call("remember", args);
    assert.doesNotMatch(text, /kept as/, text);
    assert.deepEqual(log, [`${verb} refused`], text);
    // The same call again is the same refusal: it took no receipt, so it is not "already written".
    const again = await call("remember", args);
    assert.equal(again.text, text);
  });
}

test("remember still says what it kept, once something was", async () => {
  for (const [args, what] of [
    [{ as: "fact", name: "Rusty", text: "Rusty sleeps on the stairs" }, "a fact about Rusty"],
    [{ as: "value", text: "I say what I don't know" }, "a value"],
    [{ as: "claim", text: "It will snow by March", expect_by: "2027-03-01" }, "a claim"],
    [{ as: "joy", text: "The first frost" }, "a joy"],
    [{ as: "lesson", text: "Check the date first" }, "a lesson"],
  ] as Array<[Record<string, unknown>, string]>) {
    const { text, log } = await call("remember", args);
    assert.ok(text.startsWith(`remember: kept as ${what}`), text);
    assert.match(log.join(), / ok$/);
  }
  const { rows } = await t.db.query<{ id: number }>(`SELECT id FROM compass ORDER BY id DESC LIMIT 1`);
  assert.match((await call("remember", { as: "refusal", id: rows[0].id, text: "I won't guess" })).text, /^remember: kept as a refusal of value/);
});

test("a write that did not land is not 'kept' either, and is logged as a failure, not a refusal", async () => {
  await t.db.exec(`CREATE FUNCTION no_row() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$;
    CREATE TRIGGER no_claim BEFORE INSERT ON predictions FOR EACH ROW EXECUTE FUNCTION no_row()`);
  try {
    const { text, log } = await call("remember", { as: "claim", text: "This one goes nowhere" });
    assert.doesNotMatch(text, /kept as/, text);
    assert.deepEqual(log, ["predict not_kept"]);
  } finally {
    await t.db.exec(`DROP TRIGGER no_claim ON predictions; DROP FUNCTION no_row()`);
  }
});

test("the mark is the call's own: a refusal met on the way and answered past does not count, and words alone still do for a verb that marks nothing", async () => {
  assert.deepEqual(await withCallTrace(async () => refused("No such thing.")), { value: "No such thing.", trace: null, unkept: "refused" });
  assert.deepEqual(await withCallTrace(async () => `${refused("No such thing.")}\n(and a note)`), { value: "No such thing.\n(and a note)", trace: null, unkept: "refused" });
  assert.deepEqual(await withCallTrace(async () => { refused("No such thing."); traceCall("co_surfacing:1"); return "Kept another way."; }), { value: "Kept another way.", trace: "co_surfacing:1", unkept: null });
  assert.equal((await withCallTrace(async () => notKept("It did not land."))).unkept, "not_kept");
  assert.equal(refused("outside a call"), "outside a call");
  assert.ok(isRefusal("delete: say what to delete. Nothing was written."));
});

test("land ends once, on one line", async () => {
  const { text, log } = await call("land", {});
  assert.deepEqual(log, ["ritual_orient ok", "ritual_ground ok"]);
  assert.ok(text.endsWith("\n**You have landed.**\n"), text.slice(-120));
  assert.equal(text.split("**You have landed.**").length, 2);
  assert.doesNotMatch(text, /Land here first|Ground here/);
});
