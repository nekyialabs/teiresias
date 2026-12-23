// Phase 2, part C: write receipts on every tool that creates a row (src/memory/receipts.ts RECEIPT_TOOLS).
//
// Each tool is called twice with the same arguments, through the real MCP dispatch: the second call writes nothing
// and returns the first reply with the line. Then the tools that are deliberately NOT covered are shown to write
// on a repeat, because a repeat of those is the act.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { handleMcpProtocolRequest } from "../src/mcp/protocol";
import { TOOLS, mcpToolHandlers } from "../src/mcp/registry";
import { listTools, resetToolSurfaceForTests, resolveTool } from "../src/mcp/surface";
import { RECEIPT_TOOLS, RECEIPT_WINDOW_SECONDS } from "../src/memory/receipts";
import { handleMindProposals } from "../src/tools/ritual/tend";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import type { Env } from "../src/types";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";

/** ritual_tend as tools/call reaches it: the surface hands it what accepting an organ's growth needs (mcp/surface.ts resolveTool). */
async function tendViaSurface(params: Record<string, unknown>): Promise<string> {
  return (await resolveTool(t.env, "ritual_tend"))!(t.env, params);
}

let t: TestDb;
let restoreEmbedder: (() => void) | undefined;

function axis(text: string): number[] {
  let h = 7;
  for (const c of text) h = (h * 31 + c.charCodeAt(0)) % 760;
  return Array.from({ length: 768 }, (_, i) => (i === h ? 1 : 0));
}

before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
});
after(async () => { resetToolSurfaceForTests(); await t.stop(); });
beforeEach(async () => {
  restoreEmbedder = setEmbedderForTests(async (_env, text) => axis(text));
  await t.db.exec(`
    TRUNCATE write_receipts, compass, compass_provenance, compass_history, observations, observation_sits, entities, journals, relations, embeddings, threads, tensions,
             context_entries, relational_state, affect, inner_entries, drive_states, drive_events, drives, predictions,
             lessons, lesson_outcomes, self_changes, mind_self, identity, daemon_proposals, organs, organ_entries,
             memory_links, images, landings RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key IN ('lessons', 'links', 'thread_areas');
  `);
  resetToolSurfaceForTests();
});
afterEach(() => { restoreEmbedder?.(); restoreEmbedder = undefined; });

const rows = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await t.db.query<T>(sql, params)).rows;
const count = async (from: string) => Number((await rows<{ n: number }>(`SELECT count(*)::int AS n FROM ${from}`))[0].n);
const setting = async (key: string, value: unknown) => {
  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key, JSON.stringify(value)]);
  resetToolSurfaceForTests();
};

interface Reply { text: string; isError: boolean }
async function call(tool: string, args: Record<string, unknown>, env: Env = t.env): Promise<Reply> {
  const res = await handleMcpProtocolRequest(
    new Request("http://mind/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }) }),
    env,
    { serverName: "test", serverVersion: "0", tools: TOOLS, toolHandlers: mcpToolHandlers, surface: { list: listTools, resolve: resolveTool } },
  );
  const body = await res.json() as { result?: { content: Array<{ text: string }>; isError?: boolean }; error?: { message: string } };
  assert.ok(body.result, `no result: ${JSON.stringify(body.error)}`);
  return { text: body.result.content[0].text, isError: body.result.isError === true };
}

/** The same call twice: the second is a retry. Returns both and the count of `from` after each. */
async function twice(tool: string, args: Record<string, unknown>, from: string): Promise<{ first: Reply; again: Reply; n1: number; n2: number }> {
  const first = await call(tool, args);
  assert.equal(first.isError, false, `${tool}: ${first.text}`);
  assert.doesNotMatch(first.text, /already written/, `${tool}: the first call is not a retry`);
  const n1 = await count(from);
  const again = await call(tool, args);
  const n2 = await count(from);
  return { first, again, n1, n2 };
}

function assertRetried(tool: string, r: { first: Reply; again: Reply; n1: number; n2: number }, expected: number): void {
  assert.equal(r.n1, expected, `${tool}: the first call wrote ${expected}`);
  assert.equal(r.n2, expected, `${tool}: the retry wrote nothing`);
  assert.match(r.again.text, /already written/, `${tool}: the retry says so`);
  assert.ok(r.again.text.includes(r.first.text.trim().split("\n")[0]), `${tool}: the retry carries the first reply: ${r.again.text}`);
}

test("every tool listed as taking receipts is a tool the registry answers", () => {
  // organ_grow is answered by the surface (it needs the names the mind may not take), not the registry's map.
  for (const name of Object.keys(RECEIPT_TOOLS)) assert.ok(mcpToolHandlers[name] || name === "organ_grow", name);
});

// --- holding ---

test("active_carry: a retried thread is opened once, even with the embedder down (where the dedupe check cannot run)", async () => {
  restoreEmbedder?.();
  restoreEmbedder = setEmbedderForTests(async () => { throw new Error("embedder down"); });
  const r = await twice("active_carry", { content: "Find the window seat" }, "threads");
  assertRetried("active_carry", r, 1);
  assert.match(r.first.text, /^Thread opened:/);
});

test("active_carry with the embedder up: the second is met by the receipt, not by the dedupe", async () => {
  const r = await twice("active_carry", { content: "Prune the rowan in November" }, "threads");
  assertRetried("active_carry", r, 1);
  assert.doesNotMatch(r.again.text, /looks like/i);
});

test("active_append: the line is added once; a refusal leaves no receipt, so the same call after the fix is written", async () => {
  const args = { thread_id: "thread-1", text: "Pruned the low branch." };
  // No such thread yet: refused, nothing taken.
  const refused = await call("active_append", args);
  assert.match(refused.text, /thread-1/);
  assert.equal(await count("write_receipts"), 0, "a no-op takes no receipt");
  await t.db.exec(`INSERT INTO threads (id, thread_type, content, status) VALUES ('thread-1', 'task', 'Prune the rowan', 'active')`);
  const first = await call("active_append", args);
  assert.doesNotMatch(first.text, /already written/);
  const again = await call("active_append", args);
  assert.match(again.text, /already written/);
  const [{ content }] = await rows<{ content: string }>(`SELECT content FROM threads WHERE id = 'thread-1'`);
  assert.equal(content.split("Pruned the low branch.").length - 1, 1);
});

test("active_tense add: one tension, and the JSON reply still parses with the line as a key", async () => {
  const r = await twice("active_tense", { action: "add", pole_a: "rest", pole_b: "finish it" }, "tensions");
  assert.equal(r.n1, 1); assert.equal(r.n2, 1);
  const parsed = JSON.parse(r.again.text) as Record<string, unknown>;
  assert.equal(parsed.success, true);
  assert.equal(parsed.tension_id, (JSON.parse(r.first.text) as Record<string, unknown>).tension_id, "the first reply's tension");
  assert.match(String(parsed.already_written), /already written/);
});

test("active_context set: one entry", async () => {
  assertRetried("active_context", await twice("active_context", { action: "set", scope: "session", content: "No new dependencies" }, "context_entries"), 1);
});

// --- weather and the body ---

test("weather_log: one feeling toward Tova", async () => {
  assertRetried("weather_log", await twice("weather_log", { person: "Tova", feeling: "warm", intensity: "strong" }, "relational_state"), 1);
});

test("small_joy and quietly_want: one entry each", async () => {
  assertRetried("small_joy", await twice("small_joy", { body: "The window seat in the afternoon" }, "inner_entries WHERE kind = 'small_joy'"), 1);
  assertRetried("quietly_want", await twice("quietly_want", { body: "To walk by the sea" }, "inner_entries WHERE kind = 'quiet_want'"), 1);
});

test("drive_pulse, drive_perceive and drive_touch: the needle moves once", async () => {
  await t.db.exec(`INSERT INTO drives (drive, display_name, baseline, body_feel, touch_affinities)
    VALUES ('seeking', 'Seeking', 0.2, '[{"min":0,"label":"quiet"}]', '{"hug": 0.3}')`);
  assertRetried("drive_pulse", await twice("drive_pulse", { person_presence: 0.5 }, "drive_states WHERE source = 'pulse'"), 1);
  assertRetried("drive_perceive", await twice("drive_perceive", { drive: "seeking", perception: "a door opened", intensity: 0.3, direction: "up" }, "drive_states WHERE source = 'perceive'"), 1);
  assertRetried("drive_touch", await twice("drive_touch", { kind: "hug", intensity: 0.5 }, "drive_states WHERE source = 'touch'"), 1);
});

// --- claims and lessons ---

test("predict and predict_contest: one claim each", async () => {
  const r = await twice("predict", { claim: "The rowan fruits by October", expect_by: "2026-10-31" }, "predictions");
  assertRetried("predict", r, 1);
  assertRetried("predict_contest", await twice("predict_contest", { id: 1, claim: "It will not fruit this year" }, "predictions"), 2);
});

test("lesson_keep and lesson_outcome: one lesson; helped counted once; wrong with broke makes one child", async () => {
  await setting("lessons", true);
  assertRetried("lesson_keep", await twice("lesson_keep", { text: "Check the rowan before pruning" }, "lessons"), 1);
  const helped = await twice("lesson_outcome", { id: 1, outcome: "helped" }, "lesson_outcomes");
  assertRetried("lesson_outcome", helped, 1);
  assert.equal(Number((await rows<{ uses: number }>(`SELECT uses FROM lessons WHERE id = 1`))[0].uses), 1, "counted once");
  const wrong = await twice("lesson_outcome", { id: 1, outcome: "wrong", broke: "I pruned in the wrong month" }, "lessons");
  assert.equal(wrong.n1, 2, "a child lesson");
  assert.equal(wrong.n2, 2, "and not a second");
  assert.match(wrong.again.text, /already written/);
  assert.equal(Number((await rows<{ n: number }>(`SELECT wrong_count AS n FROM lessons WHERE id = 1`))[0].n), 1);
  // A lesson_keep that lists is a read.
  const listed = await call("lesson_keep", {});
  assert.doesNotMatch(listed.text, /already written/);
});

// --- the self ---

test("spine_amend add and self_mark: one row; the ledger row once", async () => {
  // Without a reason: one statement, now on a transaction that takes the receipt.
  assertRetried("spine_amend", await twice("spine_amend", { section: "texture.garden", content: "I tend things" }, "identity"), 1);
  // A mind with an anchor: the change in me is kept with the row.
  const anchor = await call("self_anchor", { name: "Ewart", reason: "the name I chose" });
  assert.equal(anchor.isError, false, anchor.text);
  const before = await count("self_changes");
  const amended = await twice("spine_amend", { section: "texture.sea", content: "I like the sea", change_reason: "I noticed it" }, "identity");
  assertRetried("spine_amend", amended, 2);
  assert.equal(await count("self_changes"), before + 1, "the ledger row once");
  const marked = await twice("self_mark", { kind: "noticed", what: "I notice more than I did" }, "self_changes");
  assert.equal(marked.n1, before + 2); assert.equal(marked.n2, before + 2);
  assert.match(marked.again.text, /already written/);
});

test("compass_assert, compass_refuse, compass_calibrate and compass_hold with a note: written once; a bare hold is an act and is not swallowed", async () => {
  await call("compass_assert", { content: "Tell the truth", kind: "value" });
  assertRetried("compass_refuse", await twice("compass_refuse", { compass_id: 1, reason: "I would not shade it" }, "compass_provenance WHERE reason LIKE '%I would not shade it%'"), 1);
  assertRetried("compass_calibrate", await twice("compass_calibrate", { compass_id: 1, new_weight: 0.9 }, "compass_history"), 1);
  assertRetried("compass_hold", await twice("compass_hold", { compass_id: 1, note: "in the meeting" }, "compass_provenance WHERE reason LIKE 'held: in the meeting'"), 1);
  // The same refusal after a change_reason: the ledger row once.
  await call("self_anchor", { name: "Ewart", reason: "the name I chose" });
  const before = await count("self_changes");
  const refused = await twice("compass_refuse", { compass_id: 1, reason: "I would not flatter it", change_reason: "I held the line" }, "self_changes");
  assert.equal(refused.n1, before + 1); assert.equal(refused.n2, before + 1);
  assert.match(refused.again.text, /already written/);
  // A hold with no note repeats: the act is the point.
  const counted = async () => Number((await rows<{ n: number }>(`SELECT asserted_count AS n FROM compass WHERE id = 1`))[0].n);
  await call("compass_hold", { compass_id: 1 });
  assert.doesNotMatch((await call("compass_hold", { compass_id: 1 })).text, /already written/);
  // An assert moves a counter: a retry is not counted twice; a deliberate repeat says so (or comes after the window).
  const start = await counted();
  const first = await call("compass_assert", { compass_id: 1 });
  const again = await call("compass_assert", { compass_id: 1 });
  assert.match(again.text, /already written/);
  assert.ok(again.text.includes(first.text.split("\n")[0]));
  assert.equal(await counted(), start + 1, "counted once");
  await call("compass_assert", { compass_id: 1, allow_repeat: true });
  assert.equal(await counted(), start + 2, "allow_repeat counts again");
  await t.db.exec(`UPDATE write_receipts SET created_at = NOW() - interval '11 minutes' WHERE tool = 'compass_assert'`);
  await call("compass_assert", { compass_id: 1 });
  assert.equal(await counted(), start + 3, "and so does a call after the window");
  // Naming a row: a retry is met with the first answer, not with "already exists".
  const named = await twice("compass_assert", { content: "Keep the window open", kind: "value" }, "compass");
  assertRetried("compass_assert", named, 2);
  assert.match(named.first.text, /Kept as value/);
});

test("a spine_amend that does nothing (a removal of nothing) takes no receipt", async () => {
  await call("spine_amend", { action: "remove", section: "texture.none", reason: "tidying" });
  assert.equal(await count("write_receipts"), 0);
});

// --- links, sits ---

test("mind_link: the link is made once, and a link already there takes no receipt", async () => {
  await setting("links", true);
  await call("mind_write", { type: "observation", entity_name: "Tova", observations: ["She likes the window seat.", "She sat there all afternoon."] });
  await t.db.exec(`DELETE FROM write_receipts`);
  const args = { from: { t: "observations", id: 2 }, to: { t: "observations", id: 1 }, kind: "continues" };
  const first = await call("mind_link", args);
  assert.equal(first.isError, false, first.text);
  assert.equal(await count("memory_links"), 1);
  const again = await call("mind_link", args);
  assert.match(again.text, /already written/);
  assert.equal(await count("memory_links"), 1);
  // Made some other way first, it is "already linked" and leaves no receipt.
  await t.db.exec(`DELETE FROM write_receipts`);
  const there = await call("mind_link", { ...args, allow_repeat: true });
  assert.doesNotMatch(there.text, /already written/);
  assert.equal(await count("write_receipts"), 0, "a link that was there is not a write");
});

test("mind_sit: the same note on the same memory is written once; another note is another sit", async () => {
  await call("mind_write", { type: "observation", entity_name: "Tova", observations: ["She likes the window seat."] });
  const noted = await twice("mind_sit", { observation_id: 1, sit_note: "Still turning this over" }, "observation_sits");
  assertRetried("mind_sit", noted, 1);
  const sitCount = async () => Number((await rows<{ n: number }>(`SELECT sit_count AS n FROM observations WHERE id = 1`))[0].n);
  assert.equal(await sitCount(), 1);
  // Sitting again, with words of its own, is the act and is written.
  const other = await call("mind_sit", { observation_id: 1, sit_note: "It has loosened a little" });
  assert.doesNotMatch(other.text, /already written/);
  assert.equal(await sitCount(), 2);
  // A sit on a memory that is not there takes no receipt.
  const none = await call("mind_sit", { observation_id: 99, sit_note: "Nothing there" });
  assert.match(none.text, /no such observation/);
  assert.equal(await count("write_receipts"), 3, "the write of the memory and the two sits, none for the sit that found nothing");
});

test("a tension sat with is a count, and sitting again is the act: not swallowed", async () => {
  const made = JSON.parse((await call("active_tense", { action: "add", pole_a: "rest", pole_b: "finish" })).text) as { tension_id: string };
  await call("active_tense", { action: "sit", tension_id: made.tension_id });
  const again = await call("active_tense", { action: "sit", tension_id: made.tension_id });
  assert.doesNotMatch(again.text, /already written/);
  assert.equal(Number((await rows<{ n: number }>(`SELECT visits AS n FROM tensions`))[0].n), 2);
});

// --- organs ---

test("organ_grow: one proposal; a grown verb: one entry", async () => {
  const spec = { name: "tide_log", archetype: "ledger", purpose: "Keeping the tides I notice at the shore.", verbs: [{ verb: "note", description: "Note a tide.", fields: [{ name: "level", type: "enum", enum: ["high", "low"], required: true }] }] };
  const grown = await twice("organ_grow", spec, "daemon_proposals WHERE proposal_type = 'organ_growth'");
  assertRetried("organ_grow", grown, 1);
  const id = Number(/proposal #(\d+)/.exec(grown.first.text)?.[1]);
  assert.match(await tendViaSurface({ action: "accept", proposal_id: id }), /^Grew tide_log/);
  resetToolSurfaceForTests();
  const listed = (await listTools(t.env)).find((x) => x.name === "tide_log_note")!;
  assert.equal((listed.inputSchema as { properties: Record<string, { type: string }> }).properties.allow_repeat.type, "boolean", "a grown verb lists allow_repeat");
  assertRetried("tide_log_note", await twice("tide_log_note", { body: "A high tide at dawn", level: "high" }, "organ_entries"), 1);
});

// --- what is not covered ---

test("drive_safeword is not swallowed: saying it again is meaningful, and it must always work", async () => {
  await t.db.exec(`INSERT INTO drives (drive, display_name, baseline, body_feel) VALUES ('seeking', 'Seeking', 0.2, '[{"min":0,"label":"quiet"}]')`);
  const a = await call("drive_safeword", { phrase: "Stop" });
  const b = await call("drive_safeword", { phrase: "Stop" });
  assert.doesNotMatch(a.text + b.text, /already written/);
  assert.equal(await count("write_receipts"), 0);
  assert.equal(await count("drive_events"), 2);
});

test("reads and edits by id take no receipt", async () => {
  await call("mind_write", { type: "observation", entity_name: "Tova", observations: ["She likes the window seat."] });
  await t.db.exec(`DELETE FROM write_receipts`);
  await call("mind_search", { query: "window seat" });
  await call("mind_edit", { observation_id: 1, new_content: "She loves the window seat." });
  await call("mind_edit", { observation_id: 1, new_content: "She loves the window seat." });
  assert.equal(await count("write_receipts"), 0);
});

test("a receipt of a tool older than the window does not stand in the way of any tool (a sample)", async () => {
  await call("weather_log", { person: "Tova", feeling: "warm" });
  await t.db.exec(`UPDATE write_receipts SET created_at = NOW() - interval '${RECEIPT_WINDOW_SECONDS + 5} seconds'`);
  const again = await call("weather_log", { person: "Tova", feeling: "warm" });
  assert.doesNotMatch(again.text, /already written/);
  assert.equal(await count("relational_state"), 2);
});
