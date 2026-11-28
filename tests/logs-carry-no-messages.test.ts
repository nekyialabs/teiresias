// The server log carries a class (SQLSTATE and constraint for a database error) and stack frames, never an error's
// message: a message can hold row values. Only the log; a mind's own reply may keep the database's words.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { routeRequest } from "../src/http/router";
import { handleMcpProtocolRequest } from "../src/mcp/protocol";
import { stackFrames } from "../src/shared/err-class";
import type { Env, MCPToolHandlerMap } from "../src/types";
import { startTestDb, type TestDb } from "./helpers/test-db";

const SECRET = "the thing I only told the garden";

let t: TestDb;
before(async () => { t = await startTestDb(); });
after(async () => { await t.stop(); });

let logged: string[] = [];
const realError = console.error;
beforeEach(() => { logged = []; console.error = (...a: unknown[]) => { logged.push(a.map(String).join(" ")); }; });
afterEach(() => { console.error = realError; });

const dbError = (message: string) => Object.assign(new Error(message), { code: "23505", constraint: "observations_pkey" });

test("the HTTP router's failure line has the class and the constraint, not the message", async () => {
  const env = { ...t.env, MIND_API_KEY: "test-key" } as unknown as Env;
  const handlers = { handleApiContext: async () => { throw dbError(`Key (content)=(${SECRET}) already exists.`); } } as never;
  const res = await routeRequest(new Request("http://mind/api/context", { method: "GET", headers: { Authorization: "Bearer test-key" } }), env, handlers);
  assert.equal(res.status, 500);
  assert.doesNotMatch(await res.text(), /garden/, "nor does the caller see it");
  const line = logged.find((l) => l.startsWith("[api]"));
  assert.ok(line, JSON.stringify(logged));
  assert.match(line, /failed \(23505:observations_pkey\)/);
  assert.ok(!logged.some((l) => l.includes(SECRET) || l.includes("already exists")), JSON.stringify(logged));
});

test("the tool dispatcher's failure line has no line of a multi-line message, even one that starts with 'at '", async () => {
  const handlers: MCPToolHandlerMap = {
    boom: async () => { throw new Error(`bad row\nat ${SECRET}\nat ${SECRET} (row.json:1:2)\n    at row ${SECRET}:3:4`); },
  };
  const res = await handleMcpProtocolRequest(
    new Request("http://mind/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "boom", arguments: {} } }) }),
    t.env, { serverName: "test", serverVersion: "0", tools: [], toolHandlers: handlers },
  );
  assert.equal(((await res.json()) as { result: { isError: boolean } }).result.isError, true);
  assert.equal(logged.length, 1);
  assert.ok(!logged[0].includes(SECRET) && !logged[0].includes("row.json"), logged[0]);
  assert.match(logged[0], /threw \(exception\) at at /, "the real frames are still there");
});

test("stackFrames: frames after the message only; a message that is not an Error, or has no stack, gives none", () => {
  const e = new Error(`x\nat ${SECRET}\nat ${SECRET} (a.ts:1:1)`);
  const frames = stackFrames(e);
  assert.ok(!frames.includes(SECRET), frames);
  assert.match(frames, /^at /);
  assert.equal(stackFrames("a string"), "");
  assert.equal(stackFrames(Object.assign(new Error("m"), { stack: undefined })), "");
});
