// Thread dedupe (search plan 2026-10-11, step 6, thread hygiene): active_carry
// looks for an open thread at or above THREAD_DEDUPE_THRESHOLD before opening
// one, unless forced; an outage opens as ever.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { tagForTests } from "./helpers/tag";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { handleActiveCarry } from "../src/tools/active/carry";
import { handleActiveResolve } from "../src/tools/active/resolve";
import { handleApiThreads } from "../src/http/handlers/threads";
import { mcpContext } from "../src/memory/context";
import { openThread } from "../src/memory/threads";
import { ThreadLooksLike } from "../src/memory/thread-dedupe";
import { BASELINE_THRESHOLDS } from "../src/shared/thresholds";

const THREAD_DEDUPE_THRESHOLD = BASELINE_THRESHOLDS.threadDedupe;
import { listTools, resetToolSurfaceForTests } from "../src/mcp/surface";
import { setEmbedderForTests, setEmbeddingProvidersForTests } from "../src/shared/mind-helpers";
import { embedBreakerOpen, resetEmbedBreakerForTests, workersProvider } from "../src/shared/embedding-providers";
import { EMBEDDING_DIMENSIONS } from "../src/shared/embedding-models";
import type { Env } from "../src/types";
import { holdBaselineBarsForTests } from "./helpers/bars";
import {
  THREAD_DEDUPE_KEPT_HOME, THREAD_DEDUPE_UNCHECKED, THREAD_DEDUPE_LOOKS_LIKE, THREAD_FORCE_DESCRIPTION,
} from "../src/voice/threads";

// These fixtures craft their cosines against the baseline bars, not the Workers bars.
holdBaselineBarsForTests();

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
const cosineAtTilt = (tilt: number) => 1 / Math.sqrt(1 + tilt * tilt);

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
  resetEmbedBreakerForTests();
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

const idOf = (reply: string) => /Thread created: (\S+)/.exec(reply)![1];
const threads = async () => (await t.db.query<{ id: string; content: string; status: string; updated_at: Date }>(
  `SELECT id, content, status, updated_at FROM threads ORDER BY created_at, id`)).rows;

// ---------------------------------------------------------------------------
// thread dedupe
// ---------------------------------------------------------------------------

const BASE = "finish the garden map with Corin";
const NEAR = "get the garden map finished with Corin";
const SOMEWHAT = "think about the deck's card backs";

test("a thread at or above the threshold is not opened; the reply names the one it looks like", async () => {
  assert.equal(THREAD_DEDUPE_THRESHOLD, 0.85);
  tilts.set(BASE, 0).set(NEAR, 0.5);
  assert.ok(cosineAtTilt(0.5) >= THREAD_DEDUPE_THRESHOLD);
  const first = await handleActiveCarry(t.env, { content: BASE });
  assert.match(first, /^Thread created: /, "nothing to look like yet");
  const id = idOf(first);

  const reply = await handleActiveCarry(t.env, { content: NEAR });
  assert.equal(reply, THREAD_DEDUPE_LOOKS_LIKE(id, BASE, Math.round(cosineAtTilt(0.5) * 100)));
  assert.equal(reply, `This looks like thread ${id} (${BASE}, 89%). Add to it with carry {action: "add"}, or open anyway with force: true.`);
  assert.equal((await threads()).length, 1);
  assert.equal(await handleActiveCarry(t.env, { content: NEAR }), reply, "the same again");
});

test("below the threshold opens; the context is part of what is compared", async () => {
  tilts.set(BASE, 0).set(SOMEWHAT, 0.7).set(`${NEAR}\nfor the shop`, 0.5);
  assert.ok(cosineAtTilt(0.7) < THREAD_DEDUPE_THRESHOLD);
  await handleActiveCarry(t.env, { content: BASE });
  assert.match(await handleActiveCarry(t.env, { content: SOMEWHAT }), /^Thread created: /);
  assert.equal((await threads()).length, 2);
  // NEAR with a context embeds as 'content\ncontext', as a thread's vector does.
  assert.match(await handleActiveCarry(t.env, { content: NEAR, context: "for the shop" }), /^This looks like thread /);
  assert.equal((await threads()).length, 2);
});

test("force opens it anyway, and is listed on active_carry", async () => {
  tilts.set(BASE, 0).set(NEAR, 0.5);
  await handleActiveCarry(t.env, { content: BASE });
  const tool = (await listTools(t.env)).find((x) => x.name === "active_carry")!;
  assert.deepEqual((tool.inputSchema as any).properties.force, { type: "boolean", description: THREAD_FORCE_DESCRIPTION });
  assert.deepEqual(((await listTools(t.env)).find((x) => x.name === "active_carry")!.inputSchema as any).properties.force.type, "boolean");

  assert.match(await handleActiveCarry(t.env, { content: NEAR }), /^This looks like/);
  assert.match(await handleActiveCarry(t.env, { content: NEAR, force: true }), /^Thread created: /);
  assert.equal((await threads()).length, 2);
});

test("a resolved thread is not one to add to; an outage opens the thread and says so", async () => {
  tilts.set(BASE, 0).set(NEAR, 0.5);
  const id = idOf(await handleActiveCarry(t.env, { content: BASE }));
  await handleActiveResolve(t.env, { thread_id: id, resolution_note: "done" });
  assert.match(await handleActiveCarry(t.env, { content: NEAR }), /^Thread created: /, "resolved threads are not compared");

  // A stale vector of a thread that is no longer open does not block either (the row decides).
  await t.db.query(`UPDATE threads SET status = 'resolved'`);
  assert.match(await handleActiveCarry(t.env, { content: NEAR }), /^Thread created: /);

  // Outage: the thread opens, and the reply says it was not checked.
  await t.db.exec(`DELETE FROM threads; DELETE FROM embeddings`);
  tilts.set("a thing from before", 0);
  await handleActiveCarry(t.env, { content: "a thing from before" });
  down = true;
  const reply = await handleActiveCarry(t.env, { content: "a thing from before, again" });
  assert.match(reply, /^Thread created: \S+\na thing from before, again\n/);
  assert.ok(reply.endsWith(THREAD_DEDUPE_UNCHECKED));
  assert.equal((await threads()).length, 2);
});

test("dedupe reaches every door: openThread throws ThreadLooksLike unless forced, and the HTTP door answers 409 and takes force", async () => {
  tilts.set(BASE, 0).set(NEAR, 0.5);
  const post = (body: Record<string, unknown>) => handleApiThreads(
    new Request("https://mind.test/api/threads", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    t.env, ["api", "threads"]);

  // The near thread is not opened by either door; force opens it.
  const id = await openThread(t.env, mcpContext(), { content: BASE });
  await assert.rejects(openThread(t.env, mcpContext(), { content: NEAR }), (e) => e instanceof ThreadLooksLike && e.like.id === id);
  const res = await post({ content: NEAR });
  assert.equal(res.status, 409);
  assert.equal(((await res.json()) as any).similar.id, id);
  assert.equal((await threads()).length, 1);
  // A tend accept that already chose the thread passes force.
  await openThread(t.env, mcpContext(), { content: NEAR, force: true });
  assert.equal((await post({ content: NEAR, force: true })).status, 201);
  assert.equal((await threads()).length, 3);
});


test("a mind that keeps its embeddings home is told its thread was not compared; the thread opens", async () => {
  await t.db.query(`UPDATE mind_settings SET value = 'false'::jsonb WHERE key = 'external_embedding'`);
  try {
    const reply = await handleActiveCarry(t.env, { content: BASE });
    assert.match(reply, /^Thread created: \S+\n/);
    assert.ok(reply.endsWith(THREAD_DEDUPE_KEPT_HOME), reply);
    assert.ok(!reply.includes(THREAD_DEDUPE_UNCHECKED));
    assert.equal((await threads()).length, 1);
    assert.deepEqual(embedCalls, [], "nothing was sent to be embedded");
    // forced, nothing about comparing is said.
    assert.ok(!(await handleActiveCarry(t.env, { content: NEAR, force: true })).includes(THREAD_DEDUPE_KEPT_HOME));
  } finally {
    await t.db.query(`UPDATE mind_settings SET value = 'true'::jsonb WHERE key = 'external_embedding'`);
  }
});

test("after Workers AI fails to answer the shared breaker is open: the thread opens at once with the couldn't-check note, with no second wait, and tries again when it closes", async () => {
  restore();
  restore = setEmbeddingProvidersForTests({ workers: workersProvider });
  let aiCalls = 0;
  let mode: "down" | "up" = "down";
  const ai = {
    run: async (_model: string, input: Record<string, unknown>) => {
      aiCalls++;
      if (mode === "down") throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
      const texts = input.text as string[];
      return { shape: [texts.length, EMBEDDING_DIMENSIONS], data: texts.map(() => vec(0)) };
    },
  };
  const env = { ...t.env, WORKERS_AI: ai } as unknown as Env;
  const first = await handleActiveCarry(env, { content: BASE });
  assert.ok(first.endsWith(THREAD_DEDUPE_UNCHECKED), first);
  assert.equal(aiCalls, 1, "the dedupe's own embed failed; the thread's vector embed did not wait on the embedder again");
  assert.ok(embedBreakerOpen());
  const second = await handleActiveCarry(env, { content: NEAR });
  assert.ok(second.endsWith(THREAD_DEDUPE_UNCHECKED), second);
  assert.equal(aiCalls, 1, "nothing was sent while the breaker was open");
  // The embedder is back and the window has passed: compared again.
  mode = "up";
  resetEmbedBreakerForTests();
  const third = await handleActiveCarry(env, { content: "something unrelated entirely" });
  assert.doesNotMatch(third, /Couldn't check/);
  assert.ok(aiCalls >= 2);
});
