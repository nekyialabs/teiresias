// Lesson triggers, the house's side (src/memory/lesson-triggers.ts, docs/cue.md "Lesson triggers", migration 0020): a trigger belongs to one kept
// lesson and says which tool call should bring it back. Here: the migration up and down, what is checked before a trigger is kept, lesson_keep
// keeping, replacing and removing them, a retired lesson's triggers stopping, the route the hook reads and reports to (switches off and on), and the
// fired log (no tool input, a hashed session, bounded). The hook itself is tests/lesson-triggers-hook.test.ts. A PGlite database with the real
// migrations, and for the migration also a real Postgres when TEIRESIAS_PG_BIN names a bundle. The names and ids here are invented.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { dbOf } from "../src/db";
import { appHandlers, fetchWith } from "../src/index";
import { listTools, resetToolSurfaceForTests, resolveTool } from "../src/mcp/surface";
import {
  TriggerInputError, looksSlow, parseTrigger, pruneLessonTriggerFired, readActiveTriggers, triggerSessionKey,
} from "../src/memory/lesson-triggers";
import { LESSON_KEEP_TOOL } from "../src/tools/lesson/keep";
import { LESSON_TRIGGERS_MAX } from "../src/shared/lesson-trigger-limits";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import type { Env } from "../src/types";
import { tagForTests } from "./helpers/tag";
import { pgSkip } from "./helpers/real-pg";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";

const KEY = "lesson-triggers-key";
const SECRET = "lesson-triggers-connector-secret";
const UNIQUE_INPUT = "ZEBRA-MARKER-9913 the words of a call that must never be kept";

let t: TestDb;
let env: Env;
let restore: () => void = () => undefined;
const vec = () => tagForTests(Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));

before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
  env = { ...t.env, MIND_API_KEY: KEY, MCP_CONNECTOR_SECRET: SECRET } as unknown as Env;
});
after(async () => {
  resetToolSurfaceForTests();
  await t.stop();
});
beforeEach(async () => {
  restore = setEmbedderForTests(async () => vec());
  await t.db.exec(`
    TRUNCATE lessons, lesson_outcomes, lesson_triggers, lesson_trigger_fired, embeddings, predictions, observations, entities RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key IN ('lessons', 'lesson_triggers', 'tool_aliases', 'links');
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
const on = async () => { await setting("lessons", true); await setting("lesson_triggers", true); };
const rows = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await t.db.query<T>(sql, params)).rows;
async function call(name: string, params: Record<string, unknown> = {}): Promise<string> {
  const handler = await resolveTool(t.env, name);
  if (!handler) throw new Error(`Unknown tool: ${name}`);
  return handler(t.env, params);
}
const keep = (params: Record<string, unknown>) => call("lesson_keep", params);

function http(method: string, body?: unknown, headers: Record<string, string> = { Authorization: `Bearer ${KEY}` }): Promise<Response> {
  return fetchWith(new Request("http://localhost/api/lesson-triggers", {
    method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  }), env, appHandlers);
}

// The three triggers the minds named first, as the docs write them.
const TIME = {
  tool: "^(Edit|Write|MultiEdit)$|__(send_message|discord_send_message|remember|journal_write)$",
  input: "\\b(?:[01]?\\d|2[0-3]):[0-5]\\d\\b",
  unless_earlier: { tool: "^(Bash|PowerShell)$", input: "\\b(?:date|Get-Date)\\b" },
};
const MENTION = { tool: "discord_(?:send|edit)_[a-z_]+$", input: "<@!?(\\d+)>", unless_known: { group: 1, values: ["111111111111111111", "222222222222222222"] } };
const STASH = { tool: "^(Bash|PowerShell)$", input: "\\bgit\\s+stash\\b(?!\\s+(?:list|show)\\b)", action: "stop" };

// ---------------------------------------------------------------------------
// What is checked before a trigger is kept
// ---------------------------------------------------------------------------

test("the three examples parse, and the docs' own examples are the same three", () => {
  const time = parseTrigger(TIME);
  assert.deepEqual([time.action, time.unlessEarlier?.tool, time.unlessKnown], ["remind", "^(Bash|PowerShell)$", null]);
  const mention = parseTrigger(MENTION);
  assert.deepEqual(mention.unlessKnown, { group: 1, values: ["111111111111111111", "222222222222222222"] });
  assert.equal(parseTrigger(STASH).action, "stop");
  const docs = readFileSync("docs/cue.md", "utf8").replace(/\r\n?/g, "\n");
  const blocks = [...docs.matchAll(/```json\n(\{ "as": "lesson",\n  "text":[\s\S]*?)\n```/g)].map((m) => JSON.parse(m[1]!) as { as: string; text: string; trigger: unknown });
  assert.equal(blocks.length, 3, "the docs show the three examples as remember calls");
  assert.deepEqual(blocks.map((b) => b.as), ["lesson", "lesson", "lesson"]);
  for (const b of blocks) assert.doesNotThrow(() => parseTrigger(b.trigger), b.text);
  assert.deepEqual(blocks.map((b) => parseTrigger(b.trigger).action), ["remind", "remind", "stop"]);
  assert.deepEqual(blocks.map((b) => parseTrigger(b.trigger).tool), [TIME.tool, MENTION.tool, STASH.tool], "the docs and these tests agree");
});

test("a trigger that is not what it should be is refused with a sentence, and one that can be read as JSON text is read", () => {
  const refused = (raw: unknown, why: RegExp) => assert.throws(() => parseTrigger(raw), (e: unknown) => e instanceof TriggerInputError && why.test(e.message), JSON.stringify(raw));
  refused("not json", /object/);
  refused(["tool", "input"], /object/);
  refused(null, /object/);
  refused({ input: "x" }, /tool is a regular expression and must have some text/);
  refused({ tool: "Edit", input: "   " }, /input is a regular expression and must have some text/);
  refused({ tool: "(", input: "x" }, /tool is not a regular expression that compiles/);
  refused({ tool: "Edit", input: "[a-" }, /input is not a regular expression that compiles/);
  refused({ tool: "x".repeat(301), input: "x" }, /tool is at most 300 characters/);
  refused({ tool: "Edit", input: "y".repeat(301) }, /input is at most 300 characters/);
  refused({ tool: "x*", input: "y" }, /matches an empty text/);
  refused({ tool: "Edit", input: "^$" }, /matches an empty text/);
  refused({ tool: "Edit", input: "(?:a|)" }, /matches an empty text/);
  refused({ tool: "Edit", input: "(a+)+b" }, /repeats a group/);
  refused({ tool: "Edit", input: "(\\w+\\s*)*x" }, /repeats a group/);
  refused({ tool: "Edit", input: "x", action: "block" }, /remind.*stop/);
  refused({ tool: "Edit", input: "x", unless_earlyer: {} }, /no `unless_earlyer`/);
  refused({ tool: "Edit", input: "x", unless_earlier: { tool: "Bash" } }, /both needed/);
  refused({ tool: "Edit", input: "x", unless_earlier: { tool: "Bash", input: "d", extra: 1 } }, /both needed/);
  refused({ tool: "Edit", input: "x", unless_earlier: { tool: "(", input: "d" } }, /unless_earlier tool is not a regular expression/);
  refused({ tool: "Edit", input: "x", unless_known: { group: 1 } }, /unless_known is \{group, values\}/);
  refused({ tool: "Edit", input: "x", unless_known: { group: 1, values: [] } }, /group 1 is not in input, which has 0 capture groups/);
  refused({ tool: "Edit", input: "(x)", unless_known: { group: 2, values: [] } }, /group 2 is not in input, which has 1 capture group$/);
  refused({ tool: "Edit", input: "(x)", unless_known: { group: 0, values: [] } }, /unless_known is \{group, values\}/);
  refused({ tool: "Edit", input: "(x)", unless_known: { group: 1.5, values: [] } }, /unless_known is \{group, values\}/);
  refused({ tool: "Edit", input: "(x)", unless_known: { group: 1, values: Array.from({ length: 201 }, (_, i) => String(i + 1)) } }, /at most 200 values/);
  refused({ tool: "Edit", input: "(x)", unless_known: { group: 1, values: ["v".repeat(101)] } }, /at most 200 values/);
  refused({ tool: "Edit", input: "(x)", unless_known: { group: 1, values: [{}] } }, /at most 200 values/);
  // What is fine: the whole 200, a number as its own text, a repeat counted once, JSON text, the action left out.
  const many = parseTrigger({ tool: "Edit", input: "(x)", unless_known: { group: "1", values: [...Array.from({ length: 199 }, (_, i) => String(i + 1)), 7, "7"] } });
  assert.equal(many.unlessKnown?.values.length, 199, "200 given, the repeat counted once");
  assert.equal(many.unlessKnown?.group, 1);
  assert.equal(parseTrigger(JSON.stringify({ tool: "Edit", input: "x" })).action, "remind");
  assert.deepEqual(parseTrigger({ tool: "Edit", input: "x", action: "remind", unless_known: null, unless_earlier: null }).unlessEarlier, null);
  assert.equal(parseTrigger({ tool: "x".repeat(300), input: "y".repeat(300) }).tool.length, 300, "300 is the limit, not 299");
});

test("the slow shape: a repeated group whose last part repeats is caught, a delimiter after it is not", () => {
  for (const slow of ["(a+)+", "(a*)*", "(?:\\w+\\s*)+", "(.*x*)*$", "(a+?)+", "(a{2,})+", "([a-z]+)*"]) assert.equal(looksSlow(slow), true, slow);
  for (const fine of ["(\\d+,)*", "(a+b)+", "[+*]+", "\\(a+\\)+", "(?:list|show)\\b", "(?!\\s+(?:list|show)\\b)", "a+b*", "(ab)+", "(<@!?(\\d+)>)"]) assert.equal(looksSlow(fine), false, fine);
});

test("every pattern the table holds compiles: the table's checks hold the sizes and the pairs too", async () => {
  await on();
  await keep({ text: "A lesson to hold triggers.", trigger: TIME });
  const bad = async (sql: string, why: RegExp) => assert.rejects(t.db.query(sql), why, sql);
  const base = `INSERT INTO lesson_triggers (lesson_id, tool_pattern, input_pattern`;
  await t.db.query(`INSERT INTO lessons (text, cue_text, source, known_as, written_by) VALUES ('second', 'second', 'self', 'inferred', 'self')`);
  await bad(`${base}, action) VALUES (2, 'a', 'b', 'block')`, /check/i);
  await bad(`${base}) VALUES (2, '', 'b')`, /check/i);
  await bad(`${base}) VALUES (2, 'a', '${"b".repeat(301)}')`, /check/i);
  await bad(`${base}, unless_tool_pattern) VALUES (2, 'a', 'b', 'c')`, /check/i);
  await bad(`${base}, unless_group) VALUES (2, 'a', 'b', 1)`, /check/i);
  await bad(`${base}, unless_group, unless_known) VALUES (2, 'a', 'b', 0, '[]')`, /check/i);
  await bad(`${base}, unless_group, unless_known) VALUES (2, 'a', 'b', 10, '[]')`, /check/i);
  await bad(`${base}, unless_group, unless_known) VALUES (2, 'a', 'b', 1, '{"a":1}')`, /check/i);
  await bad(`${base}, unless_group, unless_known) VALUES (2, 'a', 'b', 1, '[${Array.from({ length: 201 }, () => '"x"').join(",")}]')`, /check/i);
  await bad(`${base}) VALUES (1, 'a', 'b')`, /unique|duplicate/i);
  await bad(`${base}) VALUES (999, 'a', 'b')`, /foreign key|violates/i);
  await bad(`INSERT INTO lesson_trigger_fired (lesson_id, trigger_id, action, session) VALUES (1, 1, 'remind', 'not a hash')`, /check/i);
  await bad(`INSERT INTO lesson_trigger_fired (lesson_id, trigger_id, action) VALUES (1, 1, 'block')`, /check/i);
});

// ---------------------------------------------------------------------------
// lesson_keep
// ---------------------------------------------------------------------------

test("lesson_keep lists trigger and id only with lesson_triggers and lessons both on; off, it is exactly what it was", async () => {
  const keepDef = async () => (await listTools(t.env)).find((x) => x.name === "lesson_keep");
  assert.equal(await keepDef(), undefined, "nothing on");
  await setting("lesson_triggers", true);
  assert.equal(await keepDef(), undefined, "the trigger switch alone lists no lesson tool");
  await setting("lessons", true);
  const full = (await keepDef())!;
  const props = (full.inputSchema as { properties: Record<string, { type: unknown; maxLength?: number }> }).properties;
  assert.ok(props.trigger && props.id, "both are listed");
  assert.deepEqual(props.trigger.type, ["object", "string"]);
  assert.ok(typeof props.trigger.maxLength === "number", "a ceiling for the JSON-text form");
  await setting("lesson_triggers", false);
  assert.deepEqual(await keepDef(), LESSON_KEEP_TOOL, "lessons on, triggers off: the definition is the one it always was");
  assert.deepEqual(Object.keys((LESSON_KEEP_TOOL.inputSchema as { properties: object }).properties).sort(),
    ["broke", "evidence", "failure_mode", "goal", "allow_repeat", "status", "task_kind", "text"].sort());
});

test("a trigger kept with a new lesson: one lesson, one trigger, a sentence, and the lesson listed with its mark", async () => {
  await on();
  const reply = await keep({ text: "Run date before writing a clock time.", goal: "Writing a time", failure_mode: "A guessed time", trigger: TIME });
  assert.equal(reply, "Lesson #1 kept. Its trigger is kept, and it will remind when a call fits.");
  const [row] = await rows<Record<string, unknown>>(`SELECT * FROM lesson_triggers`);
  assert.deepEqual([Number(row!.lesson_id), row!.tool_pattern, row!.input_pattern, row!.unless_tool_pattern, row!.unless_input_pattern, row!.unless_group, row!.unless_known, row!.action],
    [1, TIME.tool, TIME.input, TIME.unless_earlier.tool, TIME.unless_earlier.input, null, null, "remind"]);
  assert.equal((await rows(`SELECT 1 FROM lessons`)).length, 1);
  const stopReply = await keep({ text: "No git stash in shared worktrees.", trigger: JSON.stringify(STASH) });
  assert.equal(stopReply, "Lesson #2 kept. Its trigger is kept, and it will stop when a call fits.");
  const list = await keep({});
  assert.match(list, /#2 "No git stash in shared worktrees\." \(stops a call\)/);
  assert.match(list, /#1 "Run date before writing a clock time\." \(when: Writing a time; reminds on a call\)/);
});

test("a trigger that cannot be kept keeps nothing: no lesson, no trigger, and the sentence says why", async () => {
  await on();
  assert.equal(await keep({ text: "A lesson.", trigger: { tool: "(", input: "x" } }), "Not kept: tool is not a regular expression that compiles (Unterminated group). Nothing changed.");
  assert.match(await keep({ text: "A lesson.", trigger: { tool: "x*", input: "y" } }), /^Not kept: tool matches an empty text/);
  assert.match(await keep({ text: "A lesson.", trigger: "remove" }), /^Not kept: trigger is an object/);
  assert.equal(await keep({ text: "A lesson.", id: 1, trigger: STASH }), "Not kept: give text to keep a new lesson, or id to change the trigger of one you keep, not both. Nothing changed.");
  assert.equal((await rows(`SELECT 1 FROM lessons`)).length, 0);
  assert.equal((await rows(`SELECT 1 FROM lesson_triggers`)).length, 0);
});

test("with the switch off a trigger is not kept, the lesson is, and the reply says so", async () => {
  await setting("lessons", true);
  assert.equal(await keep({ text: "A lesson with a trigger it cannot have.", trigger: STASH }), "Lesson #1 kept. The trigger was not kept: lesson triggers are off for you.");
  assert.equal((await rows(`SELECT 1 FROM lesson_triggers`)).length, 0);
  assert.equal(await keep({ id: 1, trigger: STASH }), "The trigger was not kept: lesson triggers are off for you.");
  assert.equal((await rows(`SELECT 1 FROM lesson_triggers`)).length, 0);
  // A bad trigger is not even read with the switch off: the lesson is kept as it would have been.
  assert.match(await keep({ text: "Another.", trigger: { tool: "(", input: "x" } }), /^Lesson #2 kept\. The trigger was not kept/);
  // And the list is the list it was, with no mark.
  assert.doesNotMatch(await keep({}), /reminds|stops a call/);
});

test("a trigger added to a lesson already kept, replaced, and removed; the lesson stays", async () => {
  await on();
  await keep({ text: "Look an id up before writing it." });
  assert.equal(await keep({ id: 1, trigger: MENTION }), "Lesson #1: trigger kept, and it will remind when a call fits.");
  const [a] = await rows<{ id: string; unless_group: number; unless_known: string[]; created_at: Date }>(`SELECT * FROM lesson_triggers`);
  assert.deepEqual([a!.unless_group, a!.unless_known], [1, ["111111111111111111", "222222222222222222"]]);
  // Replaced, by `id` as text with a hash, and by a longer list.
  const longer = { ...MENTION, unless_known: { group: 1, values: ["111111111111111111", "222222222222222222", "333333333333333333"] } };
  assert.equal(await keep({ id: "#1", trigger: JSON.stringify(longer) }), "Lesson #1: trigger replaced, and it will remind when a call fits.");
  const after = await rows<{ id: string; unless_known: string[]; created_at: Date; updated_at: Date }>(`SELECT * FROM lesson_triggers`);
  assert.equal(after.length, 1, "one trigger for a lesson");
  assert.equal(after[0]!.id, a!.id, "replaced in place");
  assert.equal(after[0]!.unless_known.length, 3);
  assert.ok(after[0]!.updated_at >= after[0]!.created_at);
  // A bad replacement changes nothing.
  assert.match(await keep({ id: 1, trigger: { tool: "x", input: "(" } }), /^Trigger not kept: input is not a regular expression that compiles .*\. Nothing changed\.$/);
  assert.equal((await rows<{ unless_known: string[] }>(`SELECT unless_known FROM lesson_triggers`))[0]!.unless_known.length, 3);
  assert.equal(await keep({ id: 1, trigger: { tool: "Bash", input: "danger", action: "stop" } }), "Lesson #1: trigger replaced, and it will stop when a call fits.");
  assert.equal(await keep({ id: 1, trigger: "Remove" }), "Lesson #1: trigger removed. The lesson is kept.");
  assert.equal(await keep({ id: 1, trigger: "remove" }), "Lesson #1 has no trigger. Nothing was changed.");
  assert.equal((await rows(`SELECT 1 FROM lesson_triggers`)).length, 0);
  assert.equal((await rows(`SELECT 1 FROM lessons WHERE status = 'kept'`)).length, 1);
  // The words for the other mistakes.
  assert.equal(await keep({ trigger: STASH }), "Not kept: a trigger goes with a new lesson (give text) or with a lesson you keep (give id and no text). Nothing changed.");
  assert.equal(await keep({ id: "one", trigger: STASH }), "Not kept: id is the lesson's number (from remember {as: \"lesson\"}). Nothing changed.");
  assert.equal(await keep({ id: 99, trigger: STASH }), "There is no lesson #99. Nothing was changed.");
  assert.equal(await keep({ id: 99, trigger: "remove" }), "There is no lesson #99. Nothing was changed.");
});

test("a retired lesson's triggers stop, are kept as they were, and no trigger can be put on a retired lesson", async () => {
  await on();
  await keep({ text: "Reminder lesson.", trigger: TIME });
  await keep({ text: "Another lesson.", trigger: STASH });
  assert.deepEqual((await readActiveTriggers(t.env)).map((x) => x.lessonId), [1, 2]);
  assert.match(await call("lesson_outcome", { id: 1, outcome: "retire", note: "no longer true" }), /^Lesson #1 retired/);
  assert.deepEqual((await readActiveTriggers(t.env)).map((x) => x.lessonId), [2], "its trigger is no longer handed out");
  assert.equal((await rows(`SELECT 1 FROM lesson_triggers WHERE lesson_id = 1`)).length, 1, "and is still there, as it was");
  assert.equal(await keep({ id: 1, trigger: STASH }), "Lesson #1 is retired. Nothing was changed.");
  const res = await http("GET");
  assert.deepEqual(((await res.json()) as { triggers: Array<{ lesson_id: number }> }).triggers.map((x) => x.lesson_id), [2]);
  // A lesson that is deleted takes its trigger with it.
  await t.db.exec(`DELETE FROM lessons WHERE id = 2`);
  assert.equal((await rows(`SELECT 1 FROM lesson_triggers WHERE lesson_id = 2`)).length, 0);
});

test("a mind holds at most 100 triggers, and a replacement is not a new one", async () => {
  await on();
  await t.db.exec(`INSERT INTO lessons (text, cue_text, source, known_as, written_by) SELECT 'l' || g, 'l' || g, 'self', 'inferred', 'self' FROM generate_series(1, ${LESSON_TRIGGERS_MAX + 1}) g`);
  await t.db.exec(`INSERT INTO lesson_triggers (lesson_id, tool_pattern, input_pattern) SELECT id, 'Edit', 'x' FROM lessons WHERE id <= ${LESSON_TRIGGERS_MAX}`);
  assert.match(await keep({ id: LESSON_TRIGGERS_MAX + 1, trigger: STASH }), /^Not kept: you keep 100 triggers already, which is the most\./);
  assert.match(await keep({ text: "One too many.", trigger: STASH }), /^Not kept: you keep 100 triggers already/);
  assert.equal((await rows(`SELECT 1 FROM lessons WHERE text = 'One too many.'`)).length, 0, "the lesson was not kept either");
  assert.equal(await keep({ id: 1, trigger: STASH }), "Lesson #1: trigger replaced, and it will stop when a call fits.");
  assert.equal((await readActiveTriggers(t.env)).length, LESSON_TRIGGERS_MAX);
});

// ---------------------------------------------------------------------------
// The route
// ---------------------------------------------------------------------------

test("GET: an empty list with either switch off, the triggers of kept lessons with both on; the connector's secret and the key both work, nothing else", async () => {
  await on();
  await keep({ text: "Run date first.", goal: "Writing a time", trigger: TIME });
  await keep({ text: "Look the id up.", trigger: MENTION });
  await setting("lesson_triggers", false);
  assert.deepEqual(await (await http("GET")).json(), { triggers: [] }, "triggers off");
  await setting("lesson_triggers", true);
  await setting("lessons", false);
  assert.deepEqual(await (await http("GET")).json(), { triggers: [] }, "lessons off");
  await setting("lessons", true);
  const res = await http("GET");
  assert.equal(res.status, 200);
  const body = (await res.json()) as { triggers: Array<Record<string, unknown>> };
  assert.equal(body.triggers.length, 2);
  assert.deepEqual(body.triggers[0], {
    id: 1, lesson_id: 1, tool: TIME.tool, input: TIME.input, unless_earlier: TIME.unless_earlier, unless_known: null, action: "remind",
    cue_text: "Writing a time\nRun date first.",
  });
  assert.deepEqual([body.triggers[1]!.unless_known, body.triggers[1]!.unless_earlier, body.triggers[1]!.cue_text], [MENTION.unless_known, null, "Look the id up."]);
  assert.deepEqual(await (await http("GET", undefined, { Authorization: `Bearer ${SECRET}` })).json(), body, "the connector's secret reads what the key reads");
  assert.equal((await http("GET", undefined, {})).status, 401);
  assert.equal((await http("GET", undefined, { Authorization: "Bearer not-the-key" })).status, 401);
  assert.equal((await http("POST", { lesson_id: 1, trigger_id: 1, action: "remind" }, {})).status, 401);
  assert.equal((await http("PUT", {})).status, 405);
  // The route writes nothing when it is read.
  assert.equal((await rows(`SELECT 1 FROM lesson_trigger_fired`)).length, 0);
});

test("GET never hands out more than the lesson's words cut to 1,000 characters", async () => {
  await on();
  await keep({ text: "x".repeat(600), goal: "g".repeat(300), failure_mode: "f".repeat(300), broke: "b".repeat(300), trigger: STASH });
  const body = (await (await http("GET")).json()) as { triggers: Array<{ cue_text: string }> };
  assert.equal(body.triggers[0]!.cue_text.length, 1000);
});

test("POST: one row of the log, the session as a hash, the lesson counted as shown once, and no tool input anywhere", async () => {
  await on();
  await keep({ text: "Run date first.", trigger: TIME });
  const before = (await rows<{ uses: number; shown_count: number; last_used_at: Date | null; strength: number }>(`SELECT uses, shown_count, last_used_at, strength FROM lessons WHERE id = 1`))[0]!;
  const res = await http("POST", { lesson_id: 1, trigger_id: 1, action: "remind", session: "claude-session-abc", [UNIQUE_INPUT]: UNIQUE_INPUT });
  assert.deepEqual([res.status, await res.json()], [200, { logged: true, reason: "logged" }]);
  const [row] = await rows<{ lesson_id: string; trigger_id: string; action: string; session: string; fired_at: Date }>(`SELECT * FROM lesson_trigger_fired`);
  assert.deepEqual([Number(row!.lesson_id), Number(row!.trigger_id), row!.action, row!.session], [1, 1, "remind", triggerSessionKey("claude-session-abc")]);
  assert.match(row!.session, /^[0-9a-f]{32}$/);
  assert.ok(!JSON.stringify(row).includes("claude-session-abc"), "the session id is not in the row");
  assert.ok(Math.abs(Date.now() - row!.fired_at.getTime()) < 60_000);
  const after = (await rows<{ uses: number; shown_count: number; last_used_at: Date | null; strength: number }>(`SELECT uses, shown_count, last_used_at, strength FROM lessons WHERE id = 1`))[0]!;
  assert.deepEqual([after.uses, after.shown_count, after.last_used_at], [before.uses, before.shown_count + 1, before.last_used_at], "a display: shown_count moves, uses and last_used_at do not");
  assert.ok(after.strength > before.strength);
  // The table has no column that could hold a tool, an input or a pattern, and nothing of the unique words is anywhere in the database's log.
  const columns = (await rows<{ column_name: string }>(`SELECT column_name FROM information_schema.columns WHERE table_name = 'lesson_trigger_fired' ORDER BY ordinal_position`)).map((c) => c.column_name);
  assert.deepEqual(columns, ["id", "lesson_id", "trigger_id", "action", "fired_at", "session"]);
  const whole = (await rows<{ r: string }>(`SELECT t::text AS r FROM lesson_trigger_fired t`)).map((r) => r.r).join("\n");
  assert.ok(!whole.includes("ZEBRA"));
  // No session, and a stop.
  await http("POST", { lesson_id: 1, trigger_id: 1, action: "stop" });
  assert.equal((await rows<{ session: string | null }>(`SELECT session FROM lesson_trigger_fired ORDER BY id`))[1]!.session, null);
});

test("POST: the body is four small fields; a larger one, a wrong one, an unknown trigger and a switch off are each refused, and keep nothing", async () => {
  await on();
  await keep({ text: "Run date first.", trigger: TIME });
  const none = async () => assert.equal((await rows(`SELECT 1 FROM lesson_trigger_fired`)).length, 0);
  // A tool's input sent by mistake: refused whole, never stored.
  const big = await http("POST", { lesson_id: 1, trigger_id: 1, action: "remind", tool_input: { content: UNIQUE_INPUT.repeat(100) } });
  assert.equal(big.status, 413);
  assert.ok(!(await big.text()).includes("ZEBRA"));
  await none();
  for (const bad of [{}, { lesson_id: 1 }, { lesson_id: "1", trigger_id: 1, action: "remind" }, { lesson_id: 1, trigger_id: 0, action: "remind" }, { lesson_id: 1, trigger_id: 1, action: "block" },
    { lesson_id: 1.5, trigger_id: 1, action: "remind" }, { lesson_id: 1, trigger_id: 1, action: "stop", session: 5 }, [1], "text"]) {
    assert.equal((await http("POST", bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await http("POST", "{not json")).status, 400);
  await none();
  const unknown = await http("POST", { lesson_id: 1, trigger_id: 99, action: "remind" });
  assert.deepEqual([unknown.status, await unknown.json()], [404, { logged: false, reason: "unknown" }]);
  const mismatch = await http("POST", { lesson_id: 2, trigger_id: 1, action: "remind" });
  assert.equal(mismatch.status, 404);
  await none();
  // Retired: its trigger is no active trigger of the lesson.
  await call("lesson_outcome", { id: 1, outcome: "retire" });
  assert.equal((await http("POST", { lesson_id: 1, trigger_id: 1, action: "remind" })).status, 404);
  await none();
  // Switches off: nothing kept, and nothing counted as shown.
  await keep({ text: "Look the id up.", trigger: MENTION });
  await setting("lesson_triggers", false);
  const off = await http("POST", { lesson_id: 2, trigger_id: 2, action: "remind" });
  assert.deepEqual([off.status, await off.json()], [200, { logged: false, reason: "off" }]);
  await none();
  assert.equal((await rows<{ shown_count: number }>(`SELECT shown_count FROM lessons WHERE id = 2`))[0]!.shown_count, 0);
});

test("the fired log is bounded: 400 days at night, and no more than 50,000 rows", async () => {
  await on();
  await keep({ text: "Run date first.", trigger: TIME });
  const day = 86_400_000;
  const now = Date.now();
  await t.db.query(`INSERT INTO lesson_trigger_fired (lesson_id, trigger_id, action, fired_at) VALUES (1, 1, 'remind', $1), (1, 1, 'remind', $2), (1, 1, 'stop', $3)`,
    [new Date(now - 401 * day).toISOString(), new Date(now - 399 * day).toISOString(), new Date(now).toISOString()]);
  assert.equal(await pruneLessonTriggerFired(t.env, now), 1);
  assert.equal((await rows(`SELECT 1 FROM lesson_trigger_fired`)).length, 2);
  await t.db.exec(`INSERT INTO lesson_trigger_fired (lesson_id, trigger_id, action) SELECT 1, 1, 'remind' FROM generate_series(1, 50000)`);
  const full = (await rows<{ n: string }>(`SELECT count(*) AS n FROM lesson_trigger_fired`))[0]!.n;
  const res = await http("POST", { lesson_id: 1, trigger_id: 1, action: "remind" });
  assert.deepEqual([res.status, ((await res.json()) as { logged: boolean }).logged], [200, true]);
  assert.equal((await rows<{ n: string }>(`SELECT count(*) AS n FROM lesson_trigger_fired`))[0]!.n, full, "past the bound a firing is not written");
  assert.equal((await rows<{ shown_count: number }>(`SELECT shown_count FROM lessons WHERE id = 1`))[0]!.shown_count, 1, "but the lesson is still counted as shown");
});

test("with the switches off the trigger code writes nothing and reads no row of the lessons' tables it did not before", async () => {
  await setting("lessons", true);
  await keep({ text: "A lesson, no trigger." });
  const snapshot = async () => (await rows<{ tbl: string; r: string }>(`
    SELECT 'lessons' AS tbl, t::text AS r FROM lessons t UNION ALL SELECT 'lesson_triggers', t::text FROM lesson_triggers t UNION ALL SELECT 'fired', t::text FROM lesson_trigger_fired t ORDER BY 1, 2`)).map((x) => `${x.tbl}|${x.r}`).join("\n");
  const before = await snapshot();
  await http("GET");
  await http("POST", { lesson_id: 1, trigger_id: 1, action: "remind", session: "x" });
  await keep({});
  assert.equal(await snapshot(), before);
});

// ---------------------------------------------------------------------------
// The migration
// ---------------------------------------------------------------------------

test("migration 0020: up, down (refuses while a trigger or a firing is kept), then up again", async () => {
  const up = readFileSync("migrations/postgres/0020_lesson_triggers.sql", "utf8");
  const down = readFileSync("migrations/postgres/down/0020.down.sql", "utf8");
  const had = (await t.db.query<{ version: string; applied_at: Date; checksum: string }>(`SELECT version, applied_at, checksum FROM schema_migrations WHERE version = '0020'`)).rows[0];
  assert.ok(had, "applied through the runner");
  const present = async (name: string): Promise<boolean> => (await t.db.query<{ r: unknown }>(`SELECT to_regclass('${name}') AS r`)).rows[0].r !== null;
  try {
    assert.ok((await present("lesson_triggers")) && (await present("lesson_trigger_fired")));
    await on();
    await keep({ text: "A lesson.", trigger: STASH });
    await assert.rejects(t.db.exec(down), /refusing to drop/, "a trigger the mind wrote is not thrown away by a rollback");
    await t.db.exec(`DELETE FROM lesson_triggers`);
    await t.db.query(`INSERT INTO lesson_triggers (lesson_id, tool_pattern, input_pattern) VALUES (1, 'a', 'b')`);
    await t.db.query(`INSERT INTO lesson_trigger_fired (lesson_id, trigger_id, action) SELECT 1, id, 'stop' FROM lesson_triggers`);
    await t.db.exec(`DELETE FROM lesson_triggers`);
    assert.equal((await rows(`SELECT 1 FROM lesson_trigger_fired`)).length, 1, "the log row stays when its trigger goes");
    assert.equal((await rows<{ trigger_id: string | null }>(`SELECT trigger_id FROM lesson_trigger_fired`))[0]!.trigger_id, null, "with its trigger null");
    await assert.rejects(t.db.exec(down), /refusing to drop/, "nor is the log");
    assert.ok(await present("lesson_trigger_fired"));
    await t.db.exec(`DELETE FROM lesson_trigger_fired`);
    await t.db.exec(down);
    assert.ok(!(await present("lesson_triggers")) && !(await present("lesson_trigger_fired")), "down takes both tables back");
    assert.equal((await t.db.query(`SELECT 1 FROM schema_migrations WHERE version = '0020'`)).rows.length, 0);
    await t.db.exec(down); // safe to run twice
    await t.db.exec(up);
    assert.ok((await present("lesson_triggers")) && (await present("lesson_trigger_fired")), "up again");
  } finally {
    await t.db.query(`INSERT INTO schema_migrations (version, applied_at, checksum) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [had.version, had.applied_at, had.checksum]);
  }
});

test("on a real Postgres: the migration, a trigger kept and read, the fired log, and the down that refuses", { skip: pgSkip() }, async () => {
  const { startRealPostgres } = await import("../scripts/recall/backend");
  const real = await startRealPostgres(process.env.TEIRESIAS_PG_BIN!);
  const realEnv = { ...real.env, MIND_API_KEY: "real-key", MIND_TIMEZONE: "Europe/London" } as unknown as Env;
  const q = dbOf(realEnv);
  try {
    assert.equal((await q.one<{ r: unknown }>(`SELECT to_regclass('lesson_triggers') AS r`))!.r !== null, true, "the migration ran");
    await q.exec(`INSERT INTO mind_settings (key, value) VALUES ('lessons', 'true'::jsonb), ('lesson_triggers', 'true'::jsonb)`);
    await q.exec(`INSERT INTO lessons (text, cue_text, source, known_as, written_by) VALUES ('Run date first.', 'Run date first.', 'self', 'inferred', 'self')`);
    await q.exec(`INSERT INTO lesson_triggers (lesson_id, tool_pattern, input_pattern, unless_group, unless_known, action) VALUES (1, 'Edit', '(x)', 1, '["a"]'::jsonb, 'stop')`);
    const active = await readActiveTriggers(realEnv);
    assert.deepEqual(active.map((a) => [a.id, a.lessonId, a.action, a.unlessKnown, a.cueText]), [[1, 1, "stop", { group: 1, values: ["a"] }, "Run date first."]]);
    await q.exec(`INSERT INTO lesson_trigger_fired (lesson_id, trigger_id, action, session) VALUES (1, 1, 'stop', $1)`, [triggerSessionKey("s")]);
    const down = readFileSync("migrations/postgres/down/0020.down.sql", "utf8");
    await assert.rejects(q.exec(down), /refusing to drop/);
    await q.exec(`DELETE FROM lesson_trigger_fired; DELETE FROM lesson_triggers`);
    await q.exec(down);
    assert.equal((await q.one<{ r: unknown }>(`SELECT to_regclass('lesson_triggers') AS r`))!.r, null);
    await q.exec(down);
  } finally {
    await real.stop();
  }
});
