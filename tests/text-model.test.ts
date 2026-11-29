import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";

import { generateSessionReflection } from "../src/daemon/reflection";
import { TEXT_MODELS, TEXT_TIMEOUT_MS, workersAiText } from "../src/daemon/text-model";
import { daemonPassOf } from "../src/memory/context";
import { GENERATION_TIMEOUT_MS } from "../src/shared/with-timeout";
import { MODEL_MAX_TOKENS } from "../src/daemon/dream-compose";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { REFLECTION_MIN_OBS } from "../src/shared/constants";
import type { Env } from "../src/types";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { holdBaselineBarsForTests } from "./helpers/bars";
import { EXTERNAL_FLOWS } from "../src/voice/common";

// These fixtures craft their cosines against the baseline bars, not the Workers bars.
holdBaselineBarsForTests();

// Phase 6 b2 (Rusty): reflection and consolidation ask Cloudflare Workers AI,
// not Google Gemini. No network: env.WORKERS_AI is a stub per test, and so is the embedder.

const real = { error: console.error };
let errors: string[] = [];

let t: TestDb;
let restoreEmbedder: () => void;
let embed: (env: unknown, text: string) => Promise<number[]>;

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
  restoreEmbedder = setEmbedderForTests((env, text) => embed(env, text));
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
});

after(async () => {
  console.error = real.error;
  restoreEmbedder();
  await t.stop();
});

beforeEach(async () => {
  errors = [];
  console.error = (...a: unknown[]) => void errors.push(a.map(String).join(" "));
  embed = fakeEmbed;
  await t.db.exec(`
    DELETE FROM citations; DELETE FROM journals; DELETE FROM observations; DELETE FROM entities; DELETE FROM embeddings;
    ALTER TABLE journals DISABLE TRIGGER derived_must_cite;
    UPDATE mind_settings SET value = '{"consolidation": false, "reflection": false, "dream": false}'::jsonb
      WHERE key = 'derived_must_cite';
  `);
});

async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await t.db.query<T>(sql, params)).rows;
}

/** What a call that never comes back looks like. */
const HANGS = Symbol("hangs");

/** An env whose Workers AI answers per model from `answers` (a value, an Error to throw, or HANGS). */
function withAi(answers: Record<string, unknown>, asked: string[] = []): Env {
  const AI = {
    async run(model: string): Promise<unknown> {
      asked.push(model);
      const a = answers[model];
      if (a === HANGS) return new Promise(() => {});
      if (a instanceof Error) throw a;
      return a;
    },
  };
  return { ...t.env, WORKERS_AI: AI } as unknown as Env;
}

async function recentObservations(): Promise<void> {
  const entityId = (await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Linnet', 'person') RETURNING id`))[0].id;
  for (let i = 0; i < REFLECTION_MIN_OBS; i++) {
    await t.db.query(`INSERT INTO observations (entity_id, content) VALUES ($1, $2)`, [entityId, `recent ${i}`]);
  }
}

const [PRIMARY, FALLBACK] = TEXT_MODELS;

// --- the voice -------------------------------------------------------------------------

test("text voice: the primary's harmony transcript is cleaned to its answer", async () => {
  const env = withAi({ [PRIMARY]: { response: "analysis\nWe need one insight.assistantfinalLinnet keeps circling the same door." } });
  assert.deepEqual(await workersAiText(env, "p"), { text: "Linnet keeps circling the same door.", model: PRIMARY });
});

test("text voice: the primary fails, the fallback's chat-shaped answer is used", async () => {
  const asked: string[] = [];
  const env = withAi({
    [PRIMARY]: new Error("Workers AI @cf/openai/gpt-oss-120b: 3040 capacity"),
    [FALLBACK]: { choices: [{ message: { content: "Linnet keeps circling the same door." } }] },
  }, asked);
  assert.deepEqual(await workersAiText(env, "p"), { text: "Linnet keeps circling the same door.", model: FALLBACK });
  assert.deepEqual(asked, [PRIMARY, FALLBACK]);
});

test("text voice: neither voice usable throws, naming both, with no third party asked", async () => {
  const asked: string[] = [];
  const env = withAi({ [PRIMARY]: { response: "analysisWe need to think." }, [FALLBACK]: new Error("down") }, asked);
  await assert.rejects(() => workersAiText(env, "p"), (e: Error) =>
    e.message.includes(`${PRIMARY}: no usable text`) && e.message.includes(`${FALLBACK}: down`));
  assert.deepEqual(asked, [PRIMARY, FALLBACK]);
});

// --- what the voice will not hand on ---------------------------------------------------------

const GOOD = "Linnet keeps circling the same door.";

test("text voice: a runaway primary is a failed call, and the fallback is asked", async () => {
  const asked: string[] = [];
  const env = withAi({ [PRIMARY]: { response: "!".repeat(2048) }, [FALLBACK]: { response: GOOD } }, asked);
  assert.deepEqual(await workersAiText(env, "p"), { text: GOOD, model: FALLBACK });
  assert.deepEqual(asked, [PRIMARY, FALLBACK]);
  // The log says why and how long, and quotes nothing.
  const said = errors.filter((e) => e.includes(PRIMARY));
  assert.equal(said.length, 1);
  assert.match(said[0], /returned degenerate text \(.*; 2048 chars\) — trying next voice/);
  assert.ok(!said[0].includes("!!!"));
});

test("text voice: a single repeated letter, an empty answer and a fragment are failed calls too", async () => {
  for (const bad of ["a".repeat(2048), "", "ok", "   \n  "]) {
    const asked: string[] = [];
    const env = withAi({ [PRIMARY]: { response: bad }, [FALLBACK]: { response: GOOD } }, asked);
    assert.deepEqual(await workersAiText(env, "p"), { text: GOOD, model: FALLBACK }, JSON.stringify(bad.slice(0, 5)));
    assert.deepEqual(asked, [PRIMARY, FALLBACK]);
  }
});

test("text voice: both voices junk throws, naming why and how long, and none of the text", async () => {
  const env = withAi({ [PRIMARY]: { response: "!".repeat(2048) }, [FALLBACK]: { response: "?".repeat(300) } });
  await assert.rejects(() => workersAiText(env, "p"), (e: Error) =>
    e.message.includes(`${PRIMARY}: degenerate text (`) && e.message.includes("2048 chars") &&
    e.message.includes(`${FALLBACK}: degenerate text (`) && e.message.includes("300 chars") && !e.message.includes("!!!"));
});

test("text voice: a primary that never answers is given up on, and the fallback is asked", async () => {
  const asked: string[] = [];
  const env = withAi({ [PRIMARY]: HANGS, [FALLBACK]: { response: GOOD } }, asked);
  // A short deadline, injected: nothing here waits for the real one.
  assert.deepEqual(await workersAiText(env, "p", { timeoutMs: 10 }), { text: GOOD, model: FALLBACK });
  assert.deepEqual(asked, [PRIMARY, FALLBACK]);
});

test("text voice: no voice answering in time throws, saying so for each", async () => {
  const env = withAi({ [PRIMARY]: HANGS, [FALLBACK]: HANGS });
  await assert.rejects(() => workersAiText(env, "p", { timeoutMs: 10 }), (e: Error) =>
    e.message.includes(`${PRIMARY}: Workers AI ${PRIMARY} timed out after 10ms`) && e.message.includes(`${FALLBACK}: Workers AI ${FALLBACK} timed out after 10ms`));
});

test("text voice: the deadline is the one the Gemini call had (20 s), not the stand-in's 120 s", () => {
  assert.equal(TEXT_TIMEOUT_MS, 20_000);
  assert.equal(TEXT_TIMEOUT_MS, GENERATION_TIMEOUT_MS);
});

test("text voice: both voices are given the dream's token budget, because gpt-oss's reasoning counts against it", async () => {
  assert.equal(MODEL_MAX_TOKENS, 2048);
  const sent: Array<{ model: string; max_tokens: unknown }> = [];
  const env = { ...t.env, WORKERS_AI: { async run(model: string, options: Record<string, unknown>) {
    sent.push({ model, max_tokens: options.max_tokens });
    return model === PRIMARY ? { response: "!".repeat(40) } : { response: GOOD };
  } } } as unknown as Env;
  assert.equal((await workersAiText(env, "p")).model, FALLBACK);
  assert.deepEqual(sent, [{ model: PRIMARY, max_tokens: 2048 }, { model: FALLBACK, max_tokens: 2048 }]);
});

// --- reflection --------------------------------------------------------------------------

test("reflection: a runaway primary falls to the fallback, and only the fallback's reading is stored", async () => {
  await recentObservations();
  const env = withAi({ [PRIMARY]: { response: "!".repeat(2048) }, [FALLBACK]: { response: "Linnet has been on the edge of every thought today." } });
  assert.ok(await generateSessionReflection(env));
  assert.deepEqual(await rows(`SELECT content, written_by FROM journals`),
    [{ content: "Linnet has been on the edge of every thought today.", written_by: `daemon:reflection:${FALLBACK}` }]);
});

test("reflection: both voices junk, nothing is written or embedded, and the pass fails out loud", async () => {
  await recentObservations();
  let embedded = 0;
  embed = async (e, text) => { embedded++; return fakeEmbed(e, text); };
  const env = withAi({ [PRIMARY]: { response: "!".repeat(2048) }, [FALLBACK]: { response: "!".repeat(2048) } });
  await assert.rejects(() => generateSessionReflection(env), /^Error: Reflection skipped, nothing written: Workers AI text: no voice answered .*degenerate text/);
  assert.equal((await rows(`SELECT 1 FROM journals`)).length, 0);
  assert.equal(embedded, 0);
});

test("reflection: by default asks Workers AI and writes the cleaned reading", async () => {
  await recentObservations();
  const env = withAi({ [PRIMARY]: { response: "assistantfinalLinnet has been on the edge of every thought today." } });
  const id = await generateSessionReflection(env);
  assert.ok(id);
  const [journal] = await rows<{ content: string; written_by: string }>(`SELECT content, written_by FROM journals`);
  // The voice that answered is in written_by, as a dream's is: daemon:<pass>:<model>.
  assert.deepEqual(journal, { content: "Linnet has been on the edge of every thought today.", written_by: `daemon:reflection:${PRIMARY}` });
});

test("reflection: the fallback's reading is recorded as the fallback's", async () => {
  await recentObservations();
  const env = withAi({ [PRIMARY]: new Error("down"), [FALLBACK]: { response: "Linnet has been on the edge of every thought today." } });
  assert.ok(await generateSessionReflection(env));
  const [journal] = await rows<{ written_by: string }>(`SELECT written_by FROM journals`);
  assert.equal(journal.written_by, `daemon:reflection:${FALLBACK}`);
  // The model never becomes part of the pass a reader sees.
  assert.equal(daemonPassOf(journal.written_by), "reflection");
  assert.equal(daemonPassOf("daemon:consolidation"), "consolidation");
  assert.equal(daemonPassOf(`daemon:dream:${PRIMARY}`), "dream");
  assert.equal(daemonPassOf("self:tend"), null);
  assert.equal(daemonPassOf(null), null);
});

test("reflection: no voice answers, nothing written, and the pass fails out loud", async () => {
  await recentObservations();
  const env = withAi({ [PRIMARY]: new Error("down"), [FALLBACK]: new Error("down") });
  await assert.rejects(() => generateSessionReflection(env), /^Error: Reflection skipped, nothing written: Workers AI text: no voice answered/);
  assert.equal((await rows(`SELECT 1 FROM journals`)).length, 0);
});

test("reflection: a cite-guard refusal is let through to runPass, not swallowed", async () => {
  await recentObservations();
  // The refusal's own words, raised from inside the write's try (the vector step), as the trigger would.
  embed = async () => { throw new Error("derived_must_cite: journals.7 (written_by daemon:reflection) is derived and cites nothing"); };
  await assert.rejects(
    () => generateSessionReflection(t.env, async () => ({ text: "Linnet has been on the edge of every thought today.", model: PRIMARY })),
    /derived_must_cite: journals\.7/,
  );
});

test("reflection: any other error after the write is still logged, and the journal stands", async () => {
  await recentObservations();
  embed = async () => { throw new Error("vector service hiccup"); };
  const id = await generateSessionReflection(t.env, async () => ({ text: "Linnet has been on the edge of every thought today.", model: PRIMARY }));
  assert.ok(id);
  assert.equal((await rows(`SELECT 1 FROM journals`)).length, 1);
});

// --- what leaves the box -------------------------------------------------------------------

test("leaves: reflection and consolidation say Cloudflare Workers AI asks, and that Cloudflare Workers AI embeds what they write", () => {
  for (const key of ["external_reflection", "external_consolidation"]) {
    const flow = EXTERNAL_FLOWS.find((f) => f.key === key)!;
    assert.match(flow.goes, /-> Cloudflare Workers AI \(gpt-oss-120b, then llama-3\.3-70b\)\. The (reading|gist) it writes is then embedded by Cloudflare Workers AI, under Embeddings$/);
    // The asking and the embedding are both Cloudflare's, and each is named once.
    assert.equal(flow.goes.match(/Cloudflare Workers AI/g)?.length, 2);
  }
});

