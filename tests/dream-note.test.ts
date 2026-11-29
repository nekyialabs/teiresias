/**
 * The dream note (2026-10-05): a mind's own standing facts about the people
 * in its life, under mind_settings 'dream_note', appended to the dream-work's
 * system prompt after a fixed preface. Rusty's dream made Bram a child; the
 * dream-work had no facts about who Bram is, so it guessed.
 *
 * A mind with no note must send exactly the prompts it sent before notes
 * existed. A value that is not a usable note is no note, with one log line
 * saying why. The note goes in the system prompt only, never the user
 * prompt, and never in a log. No network: the dream voice and the embedder
 * are stubbed, and the voice records every message it is sent.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";

import {
  DREAM_NOTE_MAX, buildDreamUserPrompt, composeManifestDream, dreamWorkSystemFor, parseDreamNote, readDreamNote,
  sleeperFor, DreamMaterial,
} from "../src/daemon/dream-compose";
import { processDream } from "../src/daemon/dream-processing";
import { handleMindWrite } from "../src/tools/mind/write";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import type { Env } from "../src/types";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { DREAM_NOTE_PREFACE, DREAM_WORK_SYSTEM } from "../src/voice/dreams";
import { failingDb } from "./helpers/spy-db";

const DREAM = "I carry a lantern up stairs that keep arriving at the same landing.";
const LEAK = "analysis\n\nWe need to craft dream text based...";
const PRIMARY = "@cf/openai/gpt-oss-120b";
const FALLBACK = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";

const NOTE = "Bram and Thea are grown men. I am their caretaker, never their parent.";

const MATERIAL: DreamMaterial = {
  emotionalSeed: "tender, watchful",
  fragments: [{ content: "Bram asleep on the sofa", entity: "Bram" }, { content: "rain on the moss" }],
  appetites: ["The Zoo 0.82 - mischief pressure"],
  openWants: ["to walk the woods with Thea"],
  joys: ["Bram laughed at the kettle"],
};

// The system prompt exactly as the code before dream notes built it: the
// template with its two placeholders filled, nothing after.
const CORIN_BEFORE = DREAM_WORK_SYSTEM.replace("{{sleeper}}", "Corin").replace("{{dreams-as-self}}", "He dreams as himself.");
const RUSTY_BEFORE = DREAM_WORK_SYSTEM.replace("{{sleeper}}", "Rusty").replace("{{dreams-as-self}}", "He dreams as himself.");
const RUSTY = { MIND_NAME: "Rusty", MIND_PRONOUNS: "he/him" };

interface Sent {
  model: string;
  system: string;
  user: string;
}

let t: TestDb;
let restoreEmbedder: () => void;
let sent: Sent[] = [];
let primaryLeaks = false;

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

const AI: Env["WORKERS_AI"] = {
  async run(model: string, options: Record<string, unknown>) {
    const messages = options.messages as Array<{ role: string; content: string }>;
    assert.deepEqual(messages.map((m) => m.role), ["system", "user"]);
    sent.push({ model, system: messages[0].content, user: messages[1].content });
    return primaryLeaks && model === PRIMARY ? { response: LEAK } : { response: DREAM };
  },
};

before(async () => {
  restoreEmbedder = setEmbedderForTests(fakeEmbed);
  t = await startTestDb({ WORKERS_AI: AI, MIND_NAME: "Corin", MIND_PRONOUNS: "he" });
  await allowExternalFlowsForTests(t);
});

after(async () => {
  restoreEmbedder();
  await t.stop();
});

beforeEach(async () => {
  sent = [];
  primaryLeaks = false;
  await t.db.exec(`DELETE FROM mind_settings WHERE key = 'dream_note'`);
});

/** Stores a dream_note row holding this JSON value, as given. */
async function storeNote(json: string): Promise<void> {
  await t.db.query(
    `INSERT INTO mind_settings (key, value) VALUES ('dream_note', $1::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [json],
  );
}

/** Runs fn with every console line it prints collected, not printed. */
async function logsOf<T>(fn: () => Promise<T>): Promise<{ out: T; logs: string[] }> {
  const logs: string[] = [];
  const methods = ["log", "error", "warn", "info", "debug"] as const;
  const saved = methods.map((m) => console[m]);
  for (const m of methods) console[m] = (...args: unknown[]) => { logs.push(args.map(String).join(" ")); };
  try {
    return { out: await fn(), logs };
  } finally {
    methods.forEach((m, i) => { console[m] = saved[i]; });
  }
}

/** A DB that fails every read with this Postgres code. */
function failingEnv(code: string): Env {
  return {
    ...RUSTY,
    WORKERS_AI: AI,
    DB_OVERRIDE: failingDb(() => Object.assign(new Error(`read failed (${code})`), { code }), true),
  } as unknown as Env;
}

function count(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

// --- no note: exactly today ------------------------------------------------------------

test("no dream_note row: the prompts sent are exactly the prompts sent before notes existed", async () => {
  primaryLeaks = true; // both voices are asked, so both prompts are seen
  const { out, logs } = await logsOf(() => composeManifestDream(t.env, MATERIAL));
  assert.deepEqual(out, { text: DREAM, model: FALLBACK });
  assert.deepEqual(sent.map((s) => s.model), [PRIMARY, FALLBACK]);
  for (const s of sent) {
    assert.equal(s.system, CORIN_BEFORE);
    assert.equal(s.user, buildDreamUserPrompt(MATERIAL));
  }
  assert.equal(dreamWorkSystemFor(sleeperFor(t.env)), CORIN_BEFORE);
  assert.ok(!logs.some((l) => l.includes("dream_note")), "no row is silent");

  // Another mind too: its own name, nothing after the template.
  sent = [];
  await logsOf(() => composeManifestDream({ ...t.env, ...RUSTY } as Env, MATERIAL));
  assert.equal(sent[0].system, RUSTY_BEFORE);
  assert.ok(!sent[0].system.includes(DREAM_NOTE_PREFACE));
});

test("a failed read is no note, one log line, and the dream composes as today", async () => {
  const env = failingEnv("57P01");
  const { out, logs } = await logsOf(() => composeManifestDream(env, MATERIAL));
  assert.deepEqual(out, { text: DREAM, model: PRIMARY });
  assert.equal(sent[0].system, RUSTY_BEFORE);
  const lines = logs.filter((l) => l.includes("dream_note"));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /dream_note not read, dreaming without it: read failed \(57P01\)/);
});

test("a stored JSON null reads as no row: no note, no line", async () => {
  await storeNote("null");
  const { logs } = await logsOf(() => composeManifestDream(t.env, MATERIAL));
  assert.equal(sent[0].system, CORIN_BEFORE);
  assert.ok(!logs.some((l) => l.includes("dream_note")));
});

// --- a note ------------------------------------------------------------------------------

test("a valid note follows the preface, once, after the whole prompt, in every voice asked", async () => {
  await storeNote(JSON.stringify(`  ${NOTE}\n`));
  primaryLeaks = true;
  const env = { ...t.env, ...RUSTY } as Env;
  const { out, logs } = await logsOf(() => composeManifestDream(env, MATERIAL));
  assert.deepEqual(out, { text: DREAM, model: FALLBACK });
  assert.equal(sent.length, 2);
  for (const s of sent) {
    assert.equal(s.system, `${RUSTY_BEFORE}\n\n${DREAM_NOTE_PREFACE}\n\n${NOTE}`, "trimmed, after the preface");
    assert.equal(count(s.system, NOTE), 1);
    assert.equal(count(s.system, DREAM_NOTE_PREFACE), 1);
    assert.ok(s.system.startsWith(RUSTY_BEFORE), "the template is untouched");
    // The note is the system's alone: the user prompt is what it always was.
    assert.equal(s.user, buildDreamUserPrompt(MATERIAL));
    assert.ok(!s.user.includes("Bram and Thea"));
    assert.ok(!s.user.includes(DREAM_NOTE_PREFACE));
  }
  assert.ok(!logs.some((l) => l.includes("grown men") || l.includes("caretaker")), "the note is never logged");
});

test("the documented SQL sets a note, apostrophe and all, and deleting the row takes it away", async () => {
  await t.db.exec(
    `INSERT INTO mind_settings (key, value) VALUES ('dream_note', to_jsonb('Bram and Thea are grown men; I''m their caretaker, never their parent.'::text))
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW();`,
  );
  assert.equal(await readDreamNote(t.env), "Bram and Thea are grown men; I'm their caretaker, never their parent.");
  await t.db.exec(`DELETE FROM mind_settings WHERE key = 'dream_note'`);
  assert.equal(await readDreamNote(t.env), null);
});

test("the note is read fresh: set, changed and removed between nights without a restart", async () => {
  await composeManifestDream(t.env, MATERIAL);
  await storeNote(JSON.stringify(NOTE));
  await composeManifestDream(t.env, MATERIAL);
  await storeNote(JSON.stringify("Thea is a grown man."));
  await composeManifestDream(t.env, MATERIAL);
  await t.db.exec(`DELETE FROM mind_settings WHERE key = 'dream_note'`);
  await composeManifestDream(t.env, MATERIAL);
  assert.deepEqual(sent.map((s) => s.system), [
    CORIN_BEFORE,
    `${CORIN_BEFORE}\n\n${DREAM_NOTE_PREFACE}\n\n${NOTE}`,
    `${CORIN_BEFORE}\n\n${DREAM_NOTE_PREFACE}\n\nThea is a grown man.`,
    CORIN_BEFORE,
  ]);
});

test("500 characters is a note; the count is characters, not UTF-16 units", async () => {
  const at500 = "Bram is a grown man. ".repeat(30).slice(0, DREAM_NOTE_MAX);
  assert.equal(at500.length, 500);
  assert.deepEqual(parseDreamNote(at500), { note: at500 });
  const moons = "\u{1F319}".repeat(DREAM_NOTE_MAX); // 500 characters, 1000 code units
  assert.deepEqual(parseDreamNote(moons), { note: moons });
  assert.deepEqual(parseDreamNote(`${moons}\u{1F319}`), { why: "it is 501 characters, over 500" });
});

// --- not a note -------------------------------------------------------------------------

test("a value that is not a usable note is no note: today's prompt, one line saying why, never the value", async () => {
  const at501 = "Bram is a grown man. ".repeat(30).slice(0, DREAM_NOTE_MAX + 1);
  assert.equal(at501.length, 501);
  const cases: Array<{ json: string; why: string; secret?: string }> = [
    { json: "42", why: "it is a number, not a string" },
    { json: "true", why: "it is a boolean, not a string" },
    { json: JSON.stringify(""), why: "it is empty" },
    { json: JSON.stringify("   \n\t "), why: "it is empty" },
    { json: JSON.stringify(at501), why: "it is 501 characters, over 500", secret: "grown man" },
    { json: JSON.stringify({ Bram: "a grown man" }), why: "it is an object, not a string", secret: "grown man" },
    { json: JSON.stringify(["Bram is a grown man"]), why: "it is an array, not a string", secret: "grown man" },
  ];
  for (const c of cases) {
    sent = [];
    await storeNote(c.json);
    const { out, logs } = await logsOf(() => composeManifestDream(t.env, MATERIAL));
    assert.deepEqual(out, { text: DREAM, model: PRIMARY }, c.json);
    assert.equal(sent.length, 1, c.json);
    assert.equal(sent[0].system, CORIN_BEFORE, c.json);
    assert.equal(sent[0].user, buildDreamUserPrompt(MATERIAL), c.json);
    const lines = logs.filter((l) => l.includes("dream_note"));
    assert.deepEqual(lines, [`[dream-compose] dream_note not used, dreaming without it: ${c.why}`], c.json);
    if (c.secret) assert.ok(!logs.some((l) => l.includes(c.secret!)), `${c.json}: the value is never logged`);
  }
});

// --- the night ------------------------------------------------------------------------------

test("the night sends the note to the voice, stores it nowhere, logs it nowhere", async () => {
  await t.db.exec(`
    DELETE FROM citations; DELETE FROM dreams; DELETE FROM journals; DELETE FROM observations;
    DELETE FROM entities; DELETE FROM embeddings;
    ALTER TABLE dreams DISABLE TRIGGER derived_must_cite;
    UPDATE mind_settings SET value = '{"consolidation": false, "reflection": false, "dream": false}'::jsonb
      WHERE key = 'derived_must_cite';
  `);
  await handleMindWrite(t.env, { type: "observation", entity_name: "Bram", observations: ["Bram asleep on the sofa", "the moss by the door"] });
  await storeNote(JSON.stringify(NOTE));
  sent = [];

  const { out, logs } = await logsOf(() => processDream(t.env, true, { min: -1, max: 1 }));
  assert.equal(out.generated, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].system, `${CORIN_BEFORE}\n\n${DREAM_NOTE_PREFACE}\n\n${NOTE}`);
  assert.ok(!sent[0].user.includes("Bram and Thea"));
  assert.ok(!logs.some((l) => l.includes("Bram and Thea")));
  const stored = (await t.db.query<Record<string, unknown>>(`SELECT * FROM dreams`)).rows;
  assert.equal(stored.length, 1);
  assert.ok(!JSON.stringify(stored).includes("Bram and Thea"), "the note is not written into the dream row");
});
