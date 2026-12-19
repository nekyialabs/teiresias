// Thread areas (sleep wave, 0058): active_area, the fields active_carry takes, priority decay
// shown at read, and the HTTP update. Everything is behind mind_settings.thread_areas, off for every mind.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { tagForTests } from "./helpers/tag";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { effectiveThreadPriority, handleActiveArea } from "../src/tools/active/area";
import { handleActiveCarry, threadAreasTools } from "../src/tools/active/carry";
import { handleActiveOpen } from "../src/tools/active/open";
import { handleApiThreads } from "../src/http/handlers/threads";
import { listTools, resetToolSurfaceForTests } from "../src/mcp/surface";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { THREAD_PRIORITY_DECAY_DAYS } from "../src/shared/constants";
import type { Env } from "../src/types";

let t: TestDb;
let restore: () => void;
const farOff = () => tagForTests(Array.from({ length: 768 }, (_, i) => (i === 5 ? 1 : 0)));
const fakeEmbed = async (_env: Env, _text: string) => farOff();

before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
});
after(async () => {
  resetToolSurfaceForTests();
  await t.stop();
});
beforeEach(async () => {
  restore = setEmbedderForTests(fakeEmbed);
  await t.db.exec(`
    TRUNCATE threads, thread_areas, entities, journals, identity, subconscious RESTART IDENTITY CASCADE;
    DELETE FROM embeddings;
    DELETE FROM mind_settings WHERE key IN ('thread_areas', 'ground_holding', 'tool_aliases');
  `);
  resetToolSurfaceForTests();
});
afterEach(() => restore());

const setting = async (key: string, value: unknown) => {
  await t.db.query(
    `INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [key, JSON.stringify(value)]
  );
  resetToolSurfaceForTests();
};
const idOf = (reply: string) => /Thread created: (\S+)/.exec(reply)![1];
const row = async (id: string) => (await t.db.query<Record<string, any>>(`SELECT * FROM threads WHERE id = $1`, [id])).rows[0];
const versions = async (id: string) => (await t.db.query<Record<string, any>>(`SELECT * FROM thread_versions WHERE thread_id = $1 ORDER BY version_num`, [id])).rows;
const area = (params: Record<string, unknown>) => handleActiveArea(t.env, params);

test("thread_areas off: active_carry ignores the new parameters and the tool list is the list it was", async () => {
  const reply = await handleActiveCarry(t.env, { content: "write the essay", title: "Essay", area: "research", waiting_on: "Tova", resurface_at: "2026-11-01", people: ["Tova"] });
  assert.match(reply, /^Thread created: \S+\nwrite the essay$/);
  const r = await row(idOf(reply));
  assert.equal(r.title, null);
  assert.equal(r.area_id, null);
  assert.equal(r.waiting_on, null);
  assert.equal(r.resurface_at, null);
  assert.equal(r.priority_set_at, null);
  assert.equal((await t.db.query(`SELECT 1 FROM thread_entities WHERE role = 'tagged'`)).rows.length, 0);
  const tools = [{ name: "active_carry", description: "d", inputSchema: { type: "object", properties: { content: { type: "string" } } } }];
  assert.equal(threadAreasTools(tools, false), tools);
  assert.ok(!JSON.stringify((await listTools(t.env)).find((x) => x.name === "active_carry")).includes("resurface_at"));
});

test("thread_areas off: a high thread untouched for a long time is listed as high, with no note, whatever the new columns hold", async () => {
  const id = idOf(await handleActiveCarry(t.env, { content: "an old promise", priority: "high" }));
  await t.db.query(`UPDATE threads SET created_at = NOW() - interval '40 days', updated_at = NOW() - interval '40 days' WHERE id = $1`, [id]);
  const out = await handleActiveOpen(t.env, {});
  assert.match(out, new RegExp(`- \\*\\*${id}\\*\\* \\[high\\] an old promise`));
  assert.ok(!out.includes("shown as medium"));
});

test("threadAreasTools on: active_carry gains title, area, waiting_on, waiting_until, resurface_at and people, with amend's words; the rest is untouched", () => {
  const tools = [
    { name: "active_open", description: "o", inputSchema: { type: "object", properties: {} } },
    { name: "active_carry", description: "c", inputSchema: { type: "object", properties: { content: { type: "string" } }, required: ["content"] } },
  ];
  const on = threadAreasTools(tools, true);
  assert.notEqual(on, tools);
  assert.equal(on[0], tools[0]);
  const props = (on[1].inputSchema as any).properties;
  assert.deepEqual(Object.keys(props), ["content", "title", "area", "waiting_on", "waiting_until", "resurface_at", "people"]);
  assert.equal(props.title.description, "A short name, up to 80 characters");
  assert.deepEqual((on[1].inputSchema as any).required, ["content"]);
  assert.equal(threadAreasTools(tools, true), on, "built once per registry");
  assert.deepEqual(Object.keys((tools[1].inputSchema as any).properties), ["content"], "the original is not changed");
});

test("active_area: create, nest at creation, list with counts and Unfiled, duplicates refused per parent", async () => {
  assert.equal(await area({ action: "list" }), "You have no areas yet. carry {action: \"area_create\"} makes one.");
  assert.equal(await area({ action: "create", name: "research" }), 'Area "research" created.');
  assert.equal(await area({ action: "create", name: "Reading", parent: "research" }), 'Area "Reading" created.');
  assert.equal(await area({ action: "create", name: "RESEARCH" }), 'There is already an area "RESEARCH" there. Nothing was changed.');
  assert.equal(await area({ action: "create", name: "research", parent: "research" }), 'Area "research" created.', "same name under another parent is fine");
  assert.equal(await area({ action: "create" }), "carry {action: \"area_create\"} needs `name`. Nothing was changed.");
  assert.match(await area({ action: "create", name: "x".repeat(61) }), /at most 60 characters; that one is 61/);
  assert.equal(await area({ action: "create", name: "lost", parent: "nowhere" }), 'There is no area "nowhere". Nothing was changed. (carry {action: "area_list"} lists your areas.)');
  // Open threads counted per area; the default action lists.
  const id = idOf(await handleActiveCarry(t.env, { content: "a thread" }));
  assert.equal(await area({ action: "file", name: "Reading", thread_id: id }), `Thread ${id} filed under "Reading".`);
  assert.equal(await area({}), [
    "Your areas for threads:",
    "- [1] research (0 open)",
    "  - [2] Reading (1 open)",
    "  - [3] research (0 open)",
    "Unfiled (0 open)",
  ].join("\n"));
});

test("active_area: rename, nest and un-nest, a cycle refused, ambiguity asks for the id", async () => {
  await area({ action: "create", name: "house" });
  await area({ action: "create", name: "infra" });
  await area({ action: "create", name: "backups" });
  assert.equal(await area({ action: "rename", name: "infra", new_name: "the plumbing" }), 'Area "infra" renamed to "the plumbing".');
  assert.equal(await area({ action: "rename", name: "backups", new_name: "HOUSE" }), 'There is already an area "HOUSE" there. Nothing was changed.');
  assert.equal(await area({ action: "rename", name: "backups" }), "carry {action: \"area_rename\"} needs `name` and `new_name`. Nothing was changed.");
  assert.equal(await area({ action: "nest", name: "the plumbing", parent: "house" }), 'Area "the plumbing" is now under "house".');
  assert.equal(await area({ action: "nest", name: "backups", parent: "the plumbing" }), 'Area "backups" is now under "the plumbing".');
  assert.equal(await area({ action: "nest", name: "house", parent: "backups" }), '"backups" is inside "house", so "house" cannot go under it. Nothing was changed.');
  assert.equal(await area({ action: "nest", name: "house", parent: "house" }), '"house" is inside "house", so "house" cannot go under it. Nothing was changed.');
  const listed = await area({ action: "list" });
  assert.match(listed, /- \[1\] house \(0 open\)\n {2}- \[2\] the plumbing \(0 open\)\n {4}- \[3\] backups \(0 open\)/);
  assert.equal(await area({ action: "nest", name: "backups" }), 'Area "backups" is now top level.');
  // The same name under two parents is ambiguous by name, and fine by id.
  await area({ action: "create", name: "notes", parent: "house" });
  await area({ action: "create", name: "notes", parent: "backups" });
  assert.match(await area({ action: "rename", name: "notes", new_name: "n" }), /^More than one area is called "notes" \(ids \d+, \d+\)\. Say the id\. Nothing was changed\.$/);
  const ids = (await t.db.query<{ id: number }>(`SELECT id FROM thread_areas WHERE name = 'notes' ORDER BY id`)).rows;
  assert.equal(await area({ action: "rename", name: String(ids[0].id), new_name: "n" }), 'Area "notes" renamed to "n".');
  assert.match(await area({ action: "frobnicate" }), /^carry does not know "frobnicate"; for areas it takes area_list, area_create, area_rename, area_nest or area_file\./);
});

test("active_area file: files an open thread under an area as a versioned change that does not touch it; refusals change nothing", async () => {
  await area({ action: "create", name: "my making" });
  const id = idOf(await handleActiveCarry(t.env, { content: "finish the zine", priority: "high" }));
  await t.db.query(`UPDATE threads SET updated_at = NOW() - interval '30 days' WHERE id = $1`, [id]);
  const before = await row(id);
  assert.equal(await area({ action: "file", name: "my making", thread_id: id }), `Thread ${id} filed under "my making".`);
  const after = await row(id);
  assert.equal(after.area_id, 1);
  assert.equal(new Date(after.updated_at).getTime(), new Date(before.updated_at).getTime(), "filing does not touch");
  assert.equal(after.priority_set_at, before.priority_set_at);
  const v = await versions(id);
  assert.equal(v.length, 1);
  assert.deepEqual([v[0].version_num, v[0].content, v[0].priority, v[0].area_id, v[0].edited_by], [1, "finish the zine", "high", null, "self"]);

  assert.equal(await area({ action: "file", name: "my making", thread_id: "thread-nope" }), "There is no thread thread-nope. Nothing was changed.");
  assert.equal(await area({ action: "file", name: "nowhere", thread_id: id }), 'There is no area "nowhere". Nothing was changed. (carry {action: "area_list"} lists your areas.)');
  assert.equal(await area({ action: "file", name: "my making" }), "carry {action: \"area_file\"} needs `name` and `thread_id`. Nothing was changed.");
  await t.db.query(`UPDATE threads SET status = 'resolved' WHERE id = $1`, [id]);
  assert.match(await area({ action: "file", name: "my making", thread_id: id }), /is resolved, so nothing was changed/);
  assert.equal((await versions(id)).length, 1);
});

test("active_carry with thread_areas on: title, area, waiting_on (and its entity), dates and people are written; the reply is the reply it was", async () => {
  await setting("thread_areas", true);
  await t.db.exec(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person'), ('Sorrel', 'person')`);
  await area({ action: "create", name: "Tova care" });
  const reply = await handleActiveCarry(t.env, {
    content: "ask about the appointment", title: "Appointment", area: "tova care", waiting_on: "Tova", waiting_until: "2026-10-25",
    resurface_at: "2026-10-24", people: ["tova", "Sorrel"],
  });
  assert.match(reply, /^Thread created: \S+\nask about the appointment$/);
  const id = idOf(reply);
  const r = await row(id);
  assert.equal(r.title, "Appointment");
  assert.equal(r.area_id, 1);
  assert.equal(r.waiting_on, "Tova");
  assert.equal(r.waiting_on_entity_id, 1);
  assert.equal(new Date(r.waiting_until).getDate(), 25);
  assert.equal(new Date(r.resurface_at).getDate(), 24);
  assert.ok(r.priority_set_at, "a thread opened with thread_areas on has its priority set now");
  const tagged = (await t.db.query<{ name: string }>(
    `SELECT e.name FROM thread_entities te JOIN entities e ON e.id = te.entity_id WHERE te.thread_id = $1 AND te.role = 'tagged' ORDER BY e.name`, [id])).rows;
  assert.deepEqual(tagged.map((x) => x.name), ["Sorrel", "Tova"]);
  // The carry without any of them is the carry it was.
  const plain = await row(idOf(await handleActiveCarry(t.env, { content: "a plain one", force: true })));
  assert.equal(plain.title, null);
  assert.equal(plain.area_id, null);
});

test("active_carry with thread_areas on: a bad area, date, title or person is refused before anything is opened", async () => {
  await setting("thread_areas", true);
  const open = async () => (await t.db.query(`SELECT 1 FROM threads`)).rows.length;
  assert.equal(await handleActiveCarry(t.env, { content: "x", area: "nowhere" }), 'There is no area "nowhere". Nothing was opened. (carry {action: "area_list"} lists your areas.)');
  assert.equal(await handleActiveCarry(t.env, { content: "x", resurface_at: "next week" }), '"next week" is not a day; use YYYY-MM-DD. Nothing was opened.');
  assert.equal(await handleActiveCarry(t.env, { content: "x", waiting_until: "2026-02-30" }), '"2026-02-30" is not a day; use YYYY-MM-DD. Nothing was opened.');
  assert.equal(await handleActiveCarry(t.env, { content: "x", title: "t".repeat(81) }), "A title is at most 80 characters; that one is 81. Nothing was opened.");
  assert.equal(await handleActiveCarry(t.env, { content: "x", people: ["Nobody"] }), 'No one called "Nobody" is in your entities. Nothing was opened.');
  assert.equal(await open(), 0);
});

test("effectiveThreadPriority: a high thread untouched past the decay window reads as medium; urgent and critical never; a touch or a re-saved priority renews", () => {
  const now = new Date("2026-10-20T12:00:00Z");
  const ago = (days: number) => new Date(now.getTime() - days * 86_400_000);
  assert.equal(THREAD_PRIORITY_DECAY_DAYS, 21);
  assert.deepEqual(effectiveThreadPriority({ priority: "high", updated_at: ago(25) }, now), { priority: "medium", decayedFromDays: 25 });
  assert.deepEqual(effectiveThreadPriority({ priority: "high", updated_at: ago(21) }, now), { priority: "high", decayedFromDays: null }, "exactly 21 days is not older than 21");
  assert.deepEqual(effectiveThreadPriority({ priority: "high", updated_at: ago(22) }, now), { priority: "medium", decayedFromDays: 22 });
  assert.deepEqual(effectiveThreadPriority({ priority: "high", updated_at: ago(60), priority_set_at: ago(3) }, now), { priority: "high", decayedFromDays: null }, "GREATEST of the two");
  assert.deepEqual(effectiveThreadPriority({ priority: "high", updated_at: ago(3), priority_set_at: ago(60) }, now), { priority: "high", decayedFromDays: null });
  assert.deepEqual(effectiveThreadPriority({ priority: "high", updated_at: ago(60).toISOString() }, now), { priority: "medium", decayedFromDays: 60 }, "text dates too");
  for (const p of ["urgent", "critical", "medium", "low"]) {
    assert.deepEqual(effectiveThreadPriority({ priority: p, updated_at: ago(300) }, now), { priority: p, decayedFromDays: null }, p);
  }
  assert.deepEqual(effectiveThreadPriority({ priority: "high" }, now), { priority: "high", decayedFromDays: null }, "no date, no decay");
  assert.deepEqual(effectiveThreadPriority({ priority: null, updated_at: ago(300) }, now), { priority: "medium", decayedFromDays: null });
});

test("active_open with thread_areas on shows the decay (and not in the row), the fields beside the words, and renews on a re-saved priority", async () => {
  await setting("thread_areas", true);
  await t.db.exec(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person')`);
  await area({ action: "create", name: "research" });
  const id = idOf(await handleActiveCarry(t.env, {
    content: "read the paper", priority: "high", title: "The paper", area: "research", waiting_on: "Tova", waiting_until: "2026-10-30", resurface_at: "2026-01-01", people: ["Tova"],
  }));
  let out = await handleActiveOpen(t.env, {});
  assert.match(out, new RegExp(`\\*\\*${id}\\*\\* \\[high\\] intention — The paper\\n`));
  assert.match(out, /Area: research · waiting on Tova, until 30 Oct · ↺ due \(1 Jan\) · About: Tova/);
  assert.ok(!out.includes("shown as medium"));

  await t.db.query(`UPDATE threads SET created_at = NOW() - interval '40 days', updated_at = NOW() - interval '25 days', priority_set_at = NOW() - interval '25 days' WHERE id = $1`, [id]);
  out = await handleActiveOpen(t.env, { verbose: true });
  assert.match(out, new RegExp(`\\*\\*${id}\\*\\* \\[medium\\] intention \\(high, untouched 25 days: shown as medium\\) — The paper`));
  assert.equal((await row(id)).priority, "high", "the stored priority is never rewritten");
  // The stale tier (14 to 30 days) shows the effective priority too.
  out = await handleActiveOpen(t.env, {});
  assert.match(out, new RegExp(`- \\*\\*${id}\\*\\* \\[medium\\] read the paper`));

  // Saying the priority again (an HTTP update does, as does active_amend) renews it.
  const res = await handleApiThreads(new Request("https://mind.test/api/threads/x", { method: "PUT", body: JSON.stringify({ priority: "high" }) }), t.env, ["api", "threads", id]);
  assert.equal(res.status, 200);
  assert.match(await handleActiveOpen(t.env, {}), new RegExp(`- \\*\\*${id}\\*\\* \\[high\\] read the paper`));
});

test("HTTP update: thread_areas off ignores the new fields; on takes them, keeps the earlier version and renews a priority", async () => {
  const id = idOf(await handleActiveCarry(t.env, { content: "plan the album", priority: "low" }));
  const put = (body: Record<string, unknown>) => handleApiThreads(
    new Request(`https://mind.test/api/threads/${id}`, { method: "PUT", headers: { "x-mind-actor": "dashboard" }, body: JSON.stringify(body) }), t.env, ["api", "threads", id]);
  await put({ title: "Album", waiting_on: "Sorrel", priority: "high" });
  let r = await row(id);
  assert.deepEqual([r.title, r.waiting_on, r.priority, r.priority_set_at], [null, null, "high", null], "off: priority saved, the rest ignored, nothing renewed");
  assert.equal((await versions(id)).length, 0);

  await setting("thread_areas", true);
  await area({ action: "create", name: "my making" });
  await put({ title: "Album", waiting_on: "Sorrel", waiting_until: "2026-11-02", area_id: 1, priority: "medium" });
  r = await row(id);
  assert.deepEqual([r.title, r.waiting_on, r.area_id, r.priority], ["Album", "Sorrel", 1, "medium"]);
  assert.ok(r.priority_set_at);
  const v = await versions(id);
  assert.equal(v.length, 1);
  assert.deepEqual([v[0].priority, v[0].area_id, v[0].edited_by], ["high", null, "http:dashboard"]);
  await put({ waiting_on: "" });
  assert.equal((await row(id)).waiting_on, null, "an empty string clears");
  assert.equal((await versions(id)).length, 1, "waiting_on alone keeps no version");
});
