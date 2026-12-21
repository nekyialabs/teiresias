// active_amend and active_merge (sleep wave, 0058). Behind thread_areas: the handlers are
// listed by the surface only with it on, and these tests call them directly with it on.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { tagForTests } from "./helpers/tag";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { handleActiveAmend } from "../src/tools/active/amend";
import { handleActiveArea } from "../src/tools/active/area";
import { handleActiveCarry } from "../src/tools/active/carry";
import { handleActiveMerge } from "../src/tools/active/merge";
import { handleActiveOpen } from "../src/tools/active/open";
import { appendToThread } from "../src/memory/threads";
import { mcpContext } from "../src/memory/context";
import { readThreadVersions } from "../src/memory/thread-history";
import { resetToolSurfaceForTests } from "../src/mcp/surface";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import type { Env } from "../src/types";
import { THREAD_CONTENT_MAX } from "../src/shared/constants";

let t: TestDb;
let restore: () => void;
let embedded: string[] = [];
const farOff = () => tagForTests(Array.from({ length: 768 }, (_, i) => (i === 5 ? 1 : 0)));
const fakeEmbed = async (_env: Env, text: string) => {
  embedded.push(text);
  return farOff();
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
  embedded = [];
  restore = setEmbedderForTests(fakeEmbed);
  await t.db.exec(`
    DROP TRIGGER IF EXISTS boom ON threads;
    TRUNCATE threads, thread_areas, entities, journals, identity, subconscious RESTART IDENTITY CASCADE;
    DELETE FROM embeddings;
    DELETE FROM mind_settings WHERE key IN ('thread_areas', 'ground_holding', 'tool_aliases');
  `);
  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('thread_areas', 'true'::jsonb) ON CONFLICT (key) DO UPDATE SET value = 'true'::jsonb`);
  resetToolSurfaceForTests();
});
afterEach(() => restore());

const idOf = (reply: string) => /Thread created: (\S+)/.exec(reply)![1];
const row = async (id: string) => (await t.db.query<Record<string, any>>(`SELECT * FROM threads WHERE id = $1`, [id])).rows[0];
const carry = async (content: string, extra: Record<string, unknown> = {}) => idOf(await handleActiveCarry(t.env, { content, force: true, ...extra }));
const vectors = async () => (await t.db.query<{ id: string; content: string }>(`SELECT id, content FROM embeddings WHERE source_type = 'thread' ORDER BY id`)).rows;
const amend = (params: Record<string, unknown>) => handleActiveAmend(t.env, params);
const merge = (params: Record<string, unknown>) => handleActiveMerge(t.env, params);
const tags = async (id: string) => (await t.db.query<{ name: string; role: string }>(
  `SELECT e.name, te.role FROM thread_entities te JOIN entities e ON e.id = te.entity_id WHERE te.thread_id = $1 ORDER BY te.role, e.name`, [id])).rows;

// ---------------------------------------------------------------------------
// active_amend
// ---------------------------------------------------------------------------

test("active_amend keeps the earlier version first, changes what is named, moves updated_at and priority_set_at, and re-embeds", async () => {
  await handleActiveArea(t.env, { action: "create", name: "research" });
  const id = await carry("read the paper", { priority: "medium", title: "Paper" });
  await t.db.query(`UPDATE threads SET updated_at = NOW() - interval '10 days', priority_set_at = NOW() - interval '10 days' WHERE id = $1`, [id]);
  const before = await row(id);
  embedded = [];

  assert.equal(await amend({ thread_id: id, content: "read the paper and write back", priority: "high", area: "research", title: "Paper reply", note: "it grew" }), `Thread ${id} amended.`);
  const after = await row(id);
  assert.deepEqual([after.content, after.priority, after.area_id, after.title], ["read the paper and write back", "high", 1, "Paper reply"]);
  assert.ok(new Date(after.updated_at).getTime() > new Date(before.updated_at).getTime() + 9 * 86_400_000, "updated_at moved");
  assert.ok(new Date(after.priority_set_at).getTime() > new Date(before.priority_set_at).getTime() + 9 * 86_400_000, "priority_set_at moved");

  const versions = await readThreadVersions(t.env, id);
  assert.equal(versions.length, 1);
  assert.deepEqual(
    [versions[0].version_num, versions[0].title, versions[0].content, versions[0].priority, versions[0].area_id, versions[0].edited_by, versions[0].note],
    [1, "Paper", "read the paper", "medium", null, "self", "it grew"]
  );
  assert.deepEqual(embedded, ["read the paper and write back"], "the vector is made again from the new words");
  assert.deepEqual((await vectors()).map((v) => v.content), ["read the paper and write back"]);

  // A second amend is version 2, holding the state after the first.
  await amend({ thread_id: id, priority: "low" });
  const two = await readThreadVersions(t.env, id);
  assert.deepEqual(two.map((v) => v.version_num), [1, 2]);
  assert.deepEqual([two[1].content, two[1].priority, two[1].area_id, two[1].title], ["read the paper and write back", "high", 1, "Paper reply"]);
});

test("active_amend: waiting_on finds its entity, an empty string clears, people replaces the tags and leaves what was mentioned", async () => {
  await t.db.exec(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person'), ('Sorrel', 'person'), ('Rusty', 'person')`);
  const id = await carry("talk to Sorrel about the plan", { people: ["Rusty"] });
  assert.deepEqual((await tags(id)).filter((x) => x.role === "tagged"), [{ name: "Rusty", role: "tagged" }]);
  assert.equal(await amend({ thread_id: id, waiting_on: "sorrel", waiting_until: "2026-10-30", resurface_at: "2026-10-28", people: ["Tova", "Sorrel"] }), `Thread ${id} amended.`);
  let r = await row(id);
  assert.deepEqual([r.waiting_on, r.waiting_on_entity_id], ["sorrel", 2]);
  assert.deepEqual((await tags(id)).filter((x) => x.role === "tagged").map((x) => x.name), ["Sorrel", "Tova"]);
  assert.equal(await amend({ thread_id: id, waiting_on: "someone not in entities" }), `Thread ${id} amended.`);
  r = await row(id);
  assert.deepEqual([r.waiting_on, r.waiting_on_entity_id], ["someone not in entities", null]);
  assert.equal(await amend({ thread_id: id, waiting_on: "", waiting_until: "", resurface_at: "", people: [], title: "" }), `Thread ${id} amended.`);
  r = await row(id);
  assert.deepEqual([r.waiting_on, r.waiting_until, r.resurface_at, r.title], [null, null, null, null]);
  assert.deepEqual(await tags(id), [{ name: "Sorrel", role: "mentioned" }], "the tags are gone; what the words mention stays");
});

test("active_amend refuses without changing anything: missing, resolved, nothing named, bad values", async () => {
  const id = await carry("a thread");
  const snapshot = async () => JSON.stringify([await row(id), await readThreadVersions(t.env, id)]);
  const start = await snapshot();
  assert.equal(await amend({ thread_id: "thread-nope", title: "x" }), "There is no thread thread-nope. Nothing was changed.");
  assert.equal(await amend({ thread_id: id }), "carry {action: \"amend\"} needs `thread_id` and at least one thing to change. Nothing was changed.");
  assert.equal(await amend({ title: "x" }), "carry {action: \"amend\"} needs `thread_id` and at least one thing to change. Nothing was changed.");
  assert.equal(await amend({ thread_id: id, title: "t".repeat(81) }), "A title is at most 80 characters; that one is 81. Nothing was changed.");
  assert.equal(await amend({ thread_id: id, priority: "huge" }), '"huge" is not a priority; use low, medium, high, urgent, critical. Nothing was changed.');
  assert.equal(await amend({ thread_id: id, waiting_until: "tomorrow" }), '"tomorrow" is not a day; use YYYY-MM-DD. Nothing was changed.');
  assert.equal(await amend({ thread_id: id, area: "nowhere" }), 'There is no area "nowhere". Nothing was changed. (carry {action: "area_list"} lists your areas.)');
  assert.equal(await amend({ thread_id: id, people: ["Nobody"] }), 'No one called "Nobody" is in your entities. Nothing was changed.');
  assert.equal(await amend({ thread_id: id, content: "   " }), "A thread needs words; that one is empty. Nothing was changed.");
  assert.match(await amend({ thread_id: id, content: "x".repeat(THREAD_CONTENT_MAX + 1) }), /a thread holds at most 8000\. Nothing was changed\.$/);
  assert.equal(await snapshot(), start);
  await t.db.query(`UPDATE threads SET status = 'resolved' WHERE id = $1`, [id]);
  const resolved = JSON.stringify([await row(id), await readThreadVersions(t.env, id)]);
  assert.equal(await amend({ thread_id: id, title: "x" }), `Thread ${id} is resolved, so nothing was changed. If this is something new, open it with carry {action: "open"}.`);
  assert.equal(JSON.stringify([await row(id), await readThreadVersions(t.env, id)]), resolved);
});

test("active_amend renews a priority: a re-saved priority, an append and an amend each lift a decayed thread", async () => {
  const id = await carry("old and high", { priority: "high" });
  const stale = () => t.db.query(`UPDATE threads SET created_at = NOW() - interval '40 days', updated_at = NOW() - interval '30 days', priority_set_at = NOW() - interval '30 days' WHERE id = $1`, [id]);
  await stale();
  assert.match(await handleActiveOpen(t.env, { verbose: true }), /\[medium\] intention \(high, untouched 30 days: shown as medium\)/);
  await amend({ thread_id: id, priority: "high" });
  assert.match(await handleActiveOpen(t.env, { verbose: true }), /\[high\] intention\n/);
  await stale();
  await appendToThread(t.env, mcpContext(), id, "a line");
  assert.match(await handleActiveOpen(t.env, { verbose: true }), /\[high\] intention\n/);
});

// ---------------------------------------------------------------------------
// active_merge
// ---------------------------------------------------------------------------

test("active_merge folds B into A as dated lines, copies B's tags, resolves B as merged, withdraws B's vector, keeps A's earlier version", async () => {
  await t.db.exec(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person'), ('Sorrel', 'person')`);
  const a = await carry("draft the Nekyia launch plan", { people: ["Tova"] });
  const b = await carry("launch plan: list the shop items\nthen price them", { people: ["Sorrel"] });
  await appendToThread(t.env, mcpContext(), b, "also check the Ko-fi page");
  assert.equal((await vectors()).length, 2);
  embedded = [];

  assert.equal(await merge({ from_id: b, into_id: a, note: "same plan" }), `Thread ${b} folded into thread ${a}, and resolved as merged.`);
  const A = await row(a);
  const B = await row(b);
  const lines = A.content.split("\n");
  assert.equal(lines[0], "draft the Nekyia launch plan");
  assert.match(lines[1], new RegExp(`^\\[\\d{4}-\\d{2}-\\d{2}\\] \\(from thread ${b}\\) launch plan: list the shop items$`));
  assert.match(lines[2], /^\[\d{4}-\d{2}-\d{2}\] then price them$/);
  assert.match(lines[3], /^\[\d{4}-\d{2}-\d{2}\] also check the Ko-fi page$/, "a line that already carried its own date keeps it");
  assert.match(lines[4], /^\[\d{4}-\d{2}-\d{2}\] \(merge note\) same plan$/);
  assert.deepEqual([B.status, B.resolution, B.merged_into], ["resolved", `Merged into ${a}`, a]);
  assert.ok(B.resolved_at);
  assert.ok(B.content.startsWith("launch plan: list the shop items\nthen price them\n["), "B's own words are kept as they were");
  assert.deepEqual((await tags(a)).filter((x) => x.role === "tagged").map((x) => x.name), ["Sorrel", "Tova"]);
  assert.deepEqual((await vectors()).map((v) => v.id), [`thread-${a}`], "B's vector is withdrawn, A's remains");
  assert.equal((await vectors())[0].content.includes("then price them"), true, "A's vector is made again from the folded words");
  const versions = await readThreadVersions(t.env, a);
  assert.equal(versions.length, 1);
  assert.equal(versions[0].content, "draft the Nekyia launch plan");
  assert.equal(versions[0].note, `merge of ${b}: same plan`);
});

test("active_merge refuses without changing anything: itself, missing, resolved either way, and a target too long to take it", async () => {
  const a = await carry("A");
  const b = await carry("B");
  const gone = await carry("done one");
  await t.db.query(`UPDATE threads SET status = 'resolved' WHERE id = $1`, [gone]);
  const state = async () => JSON.stringify((await t.db.query(`SELECT id, content, status, resolution, merged_into FROM threads ORDER BY id`)).rows);
  const start = await state();
  assert.equal(await merge({ from_id: a, into_id: a }), `Thread ${a} cannot be folded into itself. Nothing was changed.`);
  assert.equal(await merge({ from_id: "thread-nope", into_id: a }), "There is no thread thread-nope. Nothing was changed.");
  assert.equal(await merge({ from_id: a, into_id: "thread-nope" }), "There is no thread thread-nope. Nothing was changed.");
  assert.equal(await merge({ from_id: gone, into_id: a }), `Thread ${gone} is resolved, so it was not folded in. Nothing was changed.`);
  assert.equal(await merge({ from_id: a, into_id: gone }), `Thread ${gone} is resolved, so nothing was folded into it. Nothing was changed.`);
  assert.equal(await merge({ from_id: a }), "carry {action: \"merge\"} needs `from_id` and `into_id`. Nothing was changed.");
  assert.equal(await state(), start);
  // A target that cannot take B's words.
  await t.db.query(`UPDATE threads SET content = $1 WHERE id = $2`, ["x".repeat(THREAD_CONTENT_MAX - 5), a]);
  const full = await state();
  assert.equal(await merge({ from_id: b, into_id: a }), `Thread ${a} is too long to take thread ${b}'s words (8000 characters is the most a thread may grow to). Nothing was changed. Shorten one with carry {action: "amend"} first, or carry them as two.`);
  assert.equal(await state(), full);
  assert.equal((await row(b)).status, "active");
  assert.equal((await readThreadVersions(t.env, a)).length, 0);
});

test("active_merge is atomic: a failure after the words were added rolls the whole merge back", async () => {
  const a = await carry("A words");
  const b = await carry("B words");
  await t.db.exec(`
    CREATE OR REPLACE FUNCTION boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'merge interrupted'; END $$;
    CREATE TRIGGER boom BEFORE UPDATE ON threads FOR EACH ROW WHEN (NEW.merged_into IS NOT NULL) EXECUTE FUNCTION boom();
  `);
  try {
    await assert.rejects(() => merge({ from_id: b, into_id: a }), /merge interrupted/);
  } finally {
    await t.db.exec(`DROP TRIGGER IF EXISTS boom ON threads`);
  }
  assert.equal((await row(a)).content, "A words");
  assert.deepEqual([(await row(b)).status, (await row(b)).merged_into], ["active", null]);
  assert.equal((await readThreadVersions(t.env, a)).length, 0, "the earlier version was rolled back too");
  assert.equal((await vectors()).length, 2, "no vector was touched");
});
