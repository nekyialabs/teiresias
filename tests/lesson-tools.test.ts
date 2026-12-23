// Sleep wave P1: lesson_keep and lesson_outcome, and the surface for all five new tools.
// Listed (and answered) only with their own switch (lessons for the lesson
// pair, thread_areas for active_amend / active_merge / active_area), none in TOOLS, names reserved to
// organ_grow whatever the switches. Corin's reply words (accepted 20 Oct 2026) are checked verbatim.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { tagForTests } from "./helpers/tag";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { TOOLS, mcpToolHandlers } from "../src/mcp/registry";
import { knownToolNames, listTools, resetToolSurfaceForTests, resolveTool } from "../src/mcp/surface";
import { ACTIVE_AMEND_TOOL } from "../src/tools/active/amend";
import { ACTIVE_AREA_TOOL } from "../src/tools/active/area";
import { ACTIVE_MERGE_TOOL } from "../src/tools/active/merge";
import { LESSON_KEEP_TOOL } from "../src/tools/lesson/keep";
import { LESSON_OUTCOME_TOOL } from "../src/tools/lesson/outcome";
import { LESSON_TEXT_MAX } from "../src/shared/constants";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import type { Env } from "../src/types";

let t: TestDb;
let restore: () => void;
const vec = () => tagForTests(Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));

before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
});
after(async () => {
  resetToolSurfaceForTests();
  await t.stop();
});
beforeEach(async () => {
  restore = setEmbedderForTests(async () => vec());
  await t.db.exec(`
    TRUNCATE lessons, lesson_outcomes, embeddings, predictions, observations, entities RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key IN ('lessons', 'thread_areas', 'tool_aliases');
  `);
  resetToolSurfaceForTests();
});
afterEach(() => restore());

const setting = async (key: string, value: unknown) => {
  await t.db.query(
    `INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [key, JSON.stringify(value)]);
  resetToolSurfaceForTests();
};
const rows = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await t.db.query<T>(sql, params)).rows;
async function call(name: string, params: Record<string, unknown> = {}, env: Env = t.env): Promise<string> {
  const handler = await resolveTool(env, name);
  if (!handler) throw new Error(`Unknown tool: ${name}`);
  return handler(env, params);
}
const names = async () => (await listTools(t.env)).map((x) => x.name);
const LESSON_NAMES = ["lesson_keep", "lesson_outcome"];
const THREAD_NAMES = ["active_amend", "active_merge", "active_area"];

// ---------------------------------------------------------------------------
// The surface
// ---------------------------------------------------------------------------

test("none of the five is in the registry, and a mind with every switch off sees none of them, listed or answered", async () => {
  for (const n of [...LESSON_NAMES, ...THREAD_NAMES]) assert.ok(!TOOLS.some((x) => x.name === n), `${n} is not in TOOLS`);
  assert.ok(mcpToolHandlers.lesson_keep && mcpToolHandlers.active_area, "the handlers are in the map, behind resolveTool");
  const listed = await names();
  for (const n of [...LESSON_NAMES, ...THREAD_NAMES]) {
    assert.ok(!listed.includes(n), n);
    assert.equal(await resolveTool(t.env, n), undefined, n);
  }
});

test("lesson_keep and lesson_outcome need lessons: off, they list and answer nothing", async () => {
  const gone = async () => {
    for (const n of LESSON_NAMES) {
      assert.ok(!(await names()).includes(n), n);
      assert.equal(await resolveTool(t.env, n), undefined, n);
    }
  };
  await gone();
  await setting("lessons", true);
  assert.ok(await resolveTool(t.env, "lesson_keep"));
  assert.ok(await resolveTool(t.env, "lesson_outcome"));
  const listed = await listTools(t.env);
  const at = listed.map((x) => x.name);
  assert.deepEqual(at.slice(at.indexOf("predict_resolve") + 1, at.indexOf("predict_resolve") + 3), LESSON_NAMES, "after edit {action: \"claim_resolved\"}");
  assert.deepEqual(listed.find((x) => x.name === "lesson_keep"), LESSON_KEEP_TOOL);
  assert.deepEqual(listed.find((x) => x.name === "lesson_outcome"), LESSON_OUTCOME_TOOL);
  // The thread tools stay off: their switch is not on.
  for (const n of THREAD_NAMES) assert.ok(!at.includes(n), n);
  await setting("lessons", false);
  await gone();
});

test("active_amend, active_merge and active_area need thread_areas, and sit after active_append", async () => {
  for (const n of THREAD_NAMES) assert.equal(await resolveTool(t.env, n), undefined, `${n}: the switch off`);
  await setting("thread_areas", true);
  for (const n of THREAD_NAMES) assert.equal(await resolveTool(t.env, n), mcpToolHandlers[n], n);
  const at = await names();
  assert.deepEqual(at.slice(at.indexOf("active_carry") + 1, at.indexOf("active_carry") + 5), ["active_append", ...THREAD_NAMES]);
  const listed = await listTools(t.env);
  assert.deepEqual(listed.find((x) => x.name === "active_amend"), ACTIVE_AMEND_TOOL);
  assert.deepEqual(listed.find((x) => x.name === "active_merge"), ACTIVE_MERGE_TOOL);
  assert.deepEqual(listed.find((x) => x.name === "active_area"), ACTIVE_AREA_TOOL);
  for (const n of LESSON_NAMES) assert.ok(!at.includes(n), `${n}: lessons is not on`);

  await setting("thread_areas", false);
  for (const n of THREAD_NAMES) assert.equal(await resolveTool(t.env, n), undefined, `${n}: switched off again`);
});

test("with both switches on the list is the base list plus exactly the five, each where it belongs", async () => {
  const base = await names();
  await setting("lessons", true);
  await setting("thread_areas", true);
  const all = await names();
  assert.deepEqual(all.filter((n) => !base.includes(n)).sort(), [...LESSON_NAMES, ...THREAD_NAMES].sort());
  assert.deepEqual(all.filter((n) => base.includes(n)), base, "every other name keeps its place");
  assert.equal(new Set(all).size, all.length, "no name twice");
});

test("a grown organ may never take one of the five names, whatever the switches", async () => {
  for (const n of [...LESSON_NAMES, ...THREAD_NAMES]) assert.ok((await knownToolNames(t.env)).has(n), n);
});

test("the tool definitions carry Corin's words", () => {
  assert.equal(LESSON_KEEP_TOOL.description,
    "Keep a lesson: what you learned, when it will matter (goal, task_kind), what broke (failure_mode, broke), and what it rests on (evidence). With no text it lists the lessons you keep. A kept lesson comes up in search when a search sounds like its cue.");
  assert.equal(LESSON_OUTCOME_TOOL.description,
    "Say how a lesson went: helped, wrong (with broke, to keep what broke as a new lesson beside it), or retire.");
});

// ---------------------------------------------------------------------------
// lesson_keep
// ---------------------------------------------------------------------------

async function on() {
  await setting("lessons", true);
}

test("lesson_keep with text keeps a lesson as the mind and says so; its vector is written; the cue fields are kept", async () => {
  await on();
  const reply = await call("lesson_keep", { text: " Ask before deleting ", goal: "tidy a folder", task_kind: "cleanup", failure_mode: "lost work", broke: "I assumed it was mine" });
  assert.equal(reply, "Lesson #1 kept.");
  const [row] = await rows<Record<string, any>>(`SELECT * FROM lessons`);
  assert.deepEqual([row.text, row.goal, row.task_kind, row.failure_mode, row.broke], ["Ask before deleting", "tidy a folder", "cleanup", "lost work", "I assumed it was mine"]);
  assert.deepEqual([row.source, row.known_as, row.written_by, row.confirmed_by, row.status], ["self", "inferred", "self", "self", "kept"]);
  assert.deepEqual((await rows(`SELECT id, source_type FROM embeddings`)), [{ id: "lesson-1", source_type: "lesson" }]);
});

test("lesson_keep checks the evidence exists, as predict_resolve does, and keeps it", async () => {
  await on();
  const e = (await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person') RETURNING id`))[0].id;
  const o = (await rows<{ id: number }>(`INSERT INTO observations (entity_id, content) VALUES ($1, 'x') RETURNING id`, [e]))[0].id;
  assert.equal(await call("lesson_keep", { text: "a", evidence: [{ t: "observations", id: o }] }), "Lesson #1 kept.");
  assert.deepEqual((await rows<{ evidence: unknown }>(`SELECT evidence FROM lessons`))[0].evidence, [{ t: "observations", id: o }]);
  // As a JSON string too, as predict_resolve takes it.
  assert.equal(await call("lesson_keep", { text: "b", evidence: JSON.stringify([{ t: "observations", id: o }]) }), "Lesson #2 kept.");

  const missing = await call("lesson_keep", { text: "c", evidence: [{ t: "observations", id: o }, { t: "journals", id: 77 }] });
  assert.match(missing, /^Not kept: there is no journals #77 to rest it on\. Nothing changed\.$/);
  assert.match(await call("lesson_keep", { text: "c", evidence: [{ t: "dreams", id: 1 }] }), /^Not kept: evidence is a list of \{t: observations \| journals \| events \| predictions, id\}, and t must be one of/);
  assert.match(await call("lesson_keep", { text: "c", evidence: "nonsense" }), /it is not a list of \{t, id\}/);
  assert.match(await call("lesson_keep", { text: "c", evidence: [{ t: "events", id: -1 }] }), /id must be a memory's id/);
  assert.equal((await rows(`SELECT 1 FROM lessons`)).length, 2, "the refusals wrote nothing");
});

test("lesson_keep refuses a text over the maximum and says nothing was changed", async () => {
  await on();
  assert.match(await call("lesson_keep", { text: "x".repeat(LESSON_TEXT_MAX + 1) }), new RegExp(`at most ${LESSON_TEXT_MAX} characters\\. Nothing changed\\.$`));
  assert.equal((await rows(`SELECT 1 FROM lessons`)).length, 0);
});

test("lesson_keep with no text lists the kept lessons in strength order, ten at most; status retired lists those", async () => {
  await on();
  assert.equal(await call("lesson_keep", {}), "You keep no lessons yet.");
  assert.equal(await call("lesson_keep", { status: "retired" }), "You have retired no lessons.");
  await call("lesson_keep", { text: "weak one" });
  await call("lesson_keep", { text: "strong one", goal: "ship" });
  await call("lesson_keep", { text: "dropped one" });
  await call("lesson_outcome", { id: 2, outcome: "helped" });
  await call("lesson_outcome", { id: 2, outcome: "helped" });
  await call("lesson_outcome", { id: 3, outcome: "retire" });
  assert.equal(await call("lesson_keep", {}), [
    "Lessons you keep (2):",
    `#2 "strong one" (when: ship; helped 2 times)`,
    `#1 "weak one"`,
  ].join("\n"));
  assert.equal(await call("lesson_keep", { status: "retired" }), ["Lessons you retired (1):", `#3 "dropped one"`].join("\n"));
  for (let i = 0; i < 12; i++) await call("lesson_keep", { text: `more ${i}` });
  assert.equal((await call("lesson_keep", {})).split("\n").length, 11, "the heading and ten lessons");
});

// ---------------------------------------------------------------------------
// lesson_outcome
// ---------------------------------------------------------------------------

test("lesson_outcome replies in Corin's words: helped, marked wrong, retired, and a new lesson beside it", async () => {
  await on();
  await call("lesson_keep", { text: "check the clock", goal: "schedule a wake" });
  assert.equal(await call("lesson_outcome", { id: 1, outcome: "helped" }), "Lesson #1: helped (once).");
  assert.equal(await call("lesson_outcome", { id: 1, outcome: "helped", note: "again" }), "Lesson #1: helped (2 times).");
  assert.equal(await call("lesson_outcome", { id: 1, outcome: "wrong" }), "Lesson #1: marked wrong (once). It will come up less.");
  assert.equal(await call("lesson_outcome", { id: "1", outcome: "wrong", broke: "the clock was an hour out" }),
    "Lesson #1: marked wrong (2 times). It will come up less.\nNew lesson #2 kept beside it.");
  const [child] = await rows<Record<string, any>>(`SELECT * FROM lessons WHERE id = 2`);
  assert.equal(child.parent_lesson_id, 1);
  assert.equal(child.goal, "schedule a wake");
  assert.equal(await call("lesson_outcome", { id: 1, outcome: "retire", note: "the clock is fixed" }), "Lesson #1 retired. It is kept, and no longer comes up.");
  assert.deepEqual(await rows(`SELECT status, retired_note FROM lessons WHERE id = 1`), [{ status: "retired", retired_note: "the clock is fixed" }]);
  assert.deepEqual((await rows(`SELECT id FROM embeddings ORDER BY id`)), [{ id: "lesson-2" }], "the retired lesson's vector is gone, the child's stays");
});

test("lesson_outcome refuses what it cannot read, a lesson that is not there, and a lesson already retired, each changing nothing", async () => {
  await on();
  await call("lesson_keep", { text: "a" });
  assert.match(await call("lesson_outcome", { outcome: "helped" }), /^edit \{action: "lesson_outcome"\} needs `id`/);
  assert.match(await call("lesson_outcome", { id: 1.5, outcome: "helped" }), /^edit \{action: "lesson_outcome"\} needs `id`/);
  assert.equal(await call("lesson_outcome", { id: 1, outcome: "loved" }), "edit {action: \"lesson_outcome\"} `outcome` must be one of helped, wrong, retire (got 'loved'). Nothing changed.");
  assert.equal(await call("lesson_outcome", { id: 1 }), "edit {action: \"lesson_outcome\"} `outcome` must be one of helped, wrong, retire (got 'undefined'). Nothing changed.");
  assert.equal(await call("lesson_outcome", { id: 9, outcome: "helped" }), "There is no lesson #9. Nothing was changed.");
  await call("lesson_outcome", { id: 1, outcome: "retire" });
  assert.equal(await call("lesson_outcome", { id: 1, outcome: "helped" }), "Lesson #1 is retired. Nothing was changed.");
  assert.equal((await rows(`SELECT 1 FROM lesson_outcomes`)).length, 1, "only the retire");
});
