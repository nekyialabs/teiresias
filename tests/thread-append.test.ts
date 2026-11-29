// active_append (search plan 2026-10-11, step 6, thread hygiene): a dated line
// added to an open thread, which touches it and re-embeds it.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { tagForTests } from "./helpers/tag";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { handleActiveCarry } from "../src/tools/active/carry";
import { handleActiveOpen } from "../src/tools/active/open";
import { handleActiveResolve } from "../src/tools/active/resolve";
import { listTools, resetToolSurfaceForTests, resolveTool } from "../src/mcp/surface";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import type { Env } from "../src/types";
import { THREAD_APPEND_LINE_MAX, THREAD_CONTENT_MAX } from "../src/shared/constants";
import {
  THREAD_APPEND_FULL, THREAD_APPEND_LINE_TOO_LONG, THREAD_APPEND_MISSING, THREAD_APPEND_NEEDS, THREAD_APPEND_RESOLVED,
} from "../src/voice/threads";

// Unit vector on axis 0, tipped towards axis 1 by `tilt`. Two such vectors
// with tilts a and b have cosine (1 + ab) / sqrt((1 + a^2)(1 + b^2)); with
// one at 0, that is 1 / sqrt(1 + b^2).
const vec = (tilt = 0) => {
  const v = Array.from({ length: 768 }, () => 0);
  v[0] = 1;
  v[1] = tilt;
  const m = Math.hypot(1, tilt);
  return v.map((x) => x / m);
};

let t: TestDb;
let restore: () => void;
let embedCalls: string[] = [];
// The tilt each text embeds to; anything else is far off (axis 2), near nothing.
let tilts = new Map<string, number>();
let down = false;
const farOff = () => tagForTests(Array.from({ length: 768 }, (_, i) => (i === 5 ? 1 : 0)));
const fakeEmbed = async (_env: Env, text: string) => {
  embedCalls.push(text);
  if (down) throw new Error("embedder down");
  return tilts.has(text) ? tagForTests(vec(tilts.get(text)!)) : farOff();
};

before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
});
after(async () => {
  resetToolSurfaceForTests();
  await t.stop();
});
beforeEach(async () => {
  embedCalls = [];
  tilts = new Map();
  down = false;
  restore = setEmbedderForTests(fakeEmbed);
  await t.db.exec(`
    TRUNCATE threads, journals, identity, subconscious RESTART IDENTITY CASCADE;
    DELETE FROM embeddings;
    DELETE FROM mind_settings WHERE key IN ('ground_holding', 'tool_aliases');
  `);
  resetToolSurfaceForTests();
});
afterEach(() => restore());

async function call(name: string, params: Record<string, unknown> = {}): Promise<string> {
  const handler = await resolveTool(t.env, name);
  if (!handler) throw new Error(`Unknown tool: ${name}`);
  return handler(t.env, params);
}

const idOf = (reply: string) => /Thread created: (\S+)/.exec(reply)![1];
const threads = async () => (await t.db.query<{ id: string; content: string; status: string; updated_at: Date }>(
  `SELECT id, content, status, updated_at FROM threads ORDER BY created_at, id`)).rows;
const vectors = async () => (await t.db.query<{ id: string; content: string }>(`SELECT id, content FROM embeddings WHERE source_type = 'thread' ORDER BY id`)).rows;

// ---------------------------------------------------------------------------
// active_append
// ---------------------------------------------------------------------------

test("active_append is listed after active_carry, answered, and reserved", async () => {
  const { knownToolNames } = await import("../src/mcp/surface");
  const names = (await listTools(t.env)).map((x) => x.name);
  assert.equal(names[names.indexOf("active_carry") + 1], "active_append");
  const def = (await listTools(t.env)).find((x) => x.name === "active_append")!;
  assert.deepEqual((def.inputSchema as any).required, ["thread_id", "text"]);
  assert.ok(await resolveTool(t.env, "active_append"));
  assert.ok((await knownToolNames(t.env)).has("active_append"));
});

test("active_append adds a dated line to an open thread, touches it, and re-embeds it", async () => {
  const id = idOf(await handleActiveCarry(t.env, { content: "write the quilt essay", context: "for Tova" }));
  await t.db.query(`UPDATE threads SET updated_at = NOW() - interval '20 days' WHERE id = $1`, [id]);
  embedCalls = [];

  const reply = await call("active_append", { thread_id: id, text: "  drafted the\nfirst section  " });
  assert.match(reply, new RegExp(`^Added to thread ${id}: \\[\\d{4}-\\d{2}-\\d{2}\\] drafted the first section$`));

  const [row] = await threads();
  assert.match(row.content, /^write the quilt essay\n\[\d{4}-\d{2}-\d{2}\] drafted the first section$/);
  assert.ok(Date.now() - row.updated_at.getTime() < 60_000, "touched: updated_at is now");
  // Re-embedded: content, then context, as a thread's vector is; the vector holds the new content.
  assert.deepEqual(embedCalls, [`${row.content}\nfor Tova`]);
  assert.deepEqual((await vectors()).map((v) => v.content), [row.content]);
  // And active_open shows it, as a fresh thread now.
  const open = await handleActiveOpen(t.env, {});
  assert.match(open, /drafted the first section/);
  assert.match(open, /1 fresh, 0 stale/);

  // A second line goes under the first.
  await call("active_append", { thread_id: id, text: "second section done" });
  assert.match((await threads())[0].content, /first section\n\[[\d-]+\] second section done$/);
});

test("active_append refuses a missing or resolved thread, an empty or over-long line, and a thread that is full; nothing is written", async () => {
  const id = idOf(await handleActiveCarry(t.env, { content: "water the plants" }));

  assert.equal(await call("active_append", { thread_id: "thread-nope", text: "x" }), THREAD_APPEND_MISSING("thread-nope"));
  assert.equal(await call("active_append", { thread_id: id }), THREAD_APPEND_NEEDS);
  assert.equal(await call("active_append", { thread_id: id, text: "   \n " }), THREAD_APPEND_NEEDS);
  assert.equal(await call("active_append", { text: "x" }), THREAD_APPEND_NEEDS);
  const long = "y".repeat(THREAD_APPEND_LINE_MAX + 1);
  assert.equal(await call("active_append", { thread_id: id, text: long }), THREAD_APPEND_LINE_TOO_LONG(THREAD_APPEND_LINE_MAX + 1));
  assert.equal((await threads())[0].content, "water the plants");

  // Full: a thread near the cap takes no line that would pass it.
  await t.db.query(`UPDATE threads SET content = $2 WHERE id = $1`, [id, "z".repeat(THREAD_CONTENT_MAX - 5)]);
  assert.equal(await call("active_append", { thread_id: id, text: "too much" }), THREAD_APPEND_FULL(id));
  assert.equal((await threads())[0].content.length, THREAD_CONTENT_MAX - 5);
  await t.db.query(`UPDATE threads SET content = 'water the plants' WHERE id = $1`, [id]);

  // Resolved: refused, and its vector stays withdrawn.
  await handleActiveResolve(t.env, { thread_id: id, resolution_note: "done" });
  assert.equal(await call("active_append", { thread_id: id, text: "one more" }), THREAD_APPEND_RESOLVED(id));
  assert.equal((await threads())[0].content, "water the plants");
  assert.deepEqual(await vectors(), []);
});

test("two appends at once both land, and an embed outage does not fail the append", async () => {
  const id = idOf(await handleActiveCarry(t.env, { content: "tidy the shed" }));
  await Promise.all([
    call("active_append", { thread_id: id, text: "first" }),
    call("active_append", { thread_id: id, text: "second" }),
  ]);
  const lines = (await threads())[0].content.split("\n");
  assert.equal(lines.length, 3);
  assert.ok(lines.some((l) => l.endsWith("first")) && lines.some((l) => l.endsWith("second")));

  down = true;
  assert.match(await call("active_append", { thread_id: id, text: "while it was down" }), /^Added to thread/);
  assert.match((await threads())[0].content, /while it was down$/);
});

