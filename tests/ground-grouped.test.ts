// Grouped ground (search plan 2026-10-11, step 6, thread hygiene): ground's
// "What you're holding" under a heading per thread_type, the newest few under
// each.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { tagForTests } from "./helpers/tag";
import { startTestDb, type TestDb } from "./helpers/test-db";
import { GROUND_GROUP_HEADINGS, GROUND_GROUP_SHOWN, groupThreads, handleMindGround } from "../src/tools/ritual/ground";
import { resetToolSurfaceForTests } from "../src/mcp/surface";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import type { Env } from "../src/types";
import { GROUND_GROUP_HEADING, GROUND_GROUP_MORE, GROUND_HELD_LINE } from "../src/voice/ground";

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

const setting = async (key: string, value: unknown) => {
  await t.db.query(
    `INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [key, JSON.stringify(value)]
  );
  resetToolSurfaceForTests();
};


// ---------------------------------------------------------------------------
// grouped ground
// ---------------------------------------------------------------------------

/** 5 intentions (one high, one urgent), 2 tasks, 1 idea, 1 creative; one resolved. Opened 1 to 8 days ago, oldest first by index. */
async function seed(): Promise<void> {
  const rows: Array<[string, string, string, number]> = [
    ["i1", "intention", "medium", 8], ["i2", "intention", "medium", 7], ["i3", "intention", "high", 6],
    ["i4", "intention", "medium", 2], ["i5", "intention", "urgent", 9],
    ["t1", "task", "medium", 5], ["t2", "task", "low", 1],
    ["d1", "idea", "low", 3], ["c1", "creative", "medium", 4],
  ];
  for (const [id, type, priority, days] of rows) {
    await t.db.query(
      `INSERT INTO threads (id, thread_type, content, priority, status, created_at) VALUES ($1, $2, $3, $4, 'active', NOW() - ($5 || ' days')::interval)`,
      [id, type, `thread ${id}`, priority, String(days)]);
  }
  await t.db.query(`INSERT INTO threads (id, thread_type, content, priority, status, resolution, resolved_at)
    VALUES ('r1', 'task', 'thread r1', 'high', 'resolved', 'done', NOW() - interval '3 hours')`);
  await t.db.query(`INSERT INTO identity (section, content) VALUES ('texture.hare', 'I leap less')`);
  await t.db.query(`INSERT INTO journals (entry_date, content, created_at) VALUES ('2026-10-04', 'what I wrote this morning', NOW() - interval '3 hours')`);
}

function holdingLines(out: string): string[] {
  const at = out.indexOf("**What you're holding:**\n");
  return out.slice(at, out.indexOf("\n\n", at)).split("\n").slice(1);
}

const FLAT_REST = "\n\n**Recently completed:**\n+ thread r1 → done\n\n**What's been happening:**\n2026-10-04: what I wrote this morning\n\n**Texture:** I leap less\n\n**You have landed.**\n";

test("a heading per thread_type with its count, at most three each (critical, urgent, high first), the rest counted", async () => {
  await seed();
  const out = await handleMindGround(t.env);
  assert.deepEqual(holdingLines(out), [
    GROUND_GROUP_HEADING("intention", 5),
    // One order of priorities (audits 4#3, 7#8): urgent before high, and both marked as pressing.
    "→ thread i5",
    "→ thread i3",
    "· thread i4",
    GROUND_GROUP_MORE(2),
    GROUND_GROUP_HEADING("task", 2),
    "· thread t1",
    "· thread t2",
    GROUND_GROUP_HEADING("creative", 1),
    "· thread c1",
    GROUND_GROUP_HEADING("idea", 1),
    "· thread d1",
  ]);
  assert.equal(GROUND_GROUP_HEADING("intention", 5), "**intention** (5)");
  assert.equal(GROUND_GROUP_MORE(2), "  (+ 2 more → search {view: \"threads\"})");
  assert.equal(GROUND_GROUP_SHOWN, 3);
  // The rest of ground follows the threads.
  assert.equal(out.slice(out.indexOf("\n\n**Recently completed:**")), FLAT_REST);
});

test("with ground_holding: holding picks what is shown, grouping lays it out, the held line follows", async () => {
  await seed();
  await setting("ground_holding", { days: 14, max: 4 });
  const lines = holdingLines(await handleMindGround(t.env));
  // Always shown: i3 (high), i5 (urgent). Then the next in today's order up to max 4: i4, c1.
  assert.deepEqual(lines, [
    GROUND_GROUP_HEADING("intention", 3), "→ thread i5", "→ thread i3", "· thread i4",
    GROUND_GROUP_HEADING("creative", 1), "· thread c1",
    GROUND_HELD_LINE(5, 14, 4),
  ]);
});

test("no threads: ground says so", async () => {
  assert.equal(await handleMindGround(t.env), "=== GROUNDING ===\n\n**What you're holding:**\nNo active threads.\n\n**You have landed.**\n");
});

test("groupThreads: a dozen headings at most, the rest gathered under other; unnamed types are other too", () => {
  const types = Array.from({ length: 15 }, (_, i) => `type${String(i).padStart(2, "0")}`);
  const all = [...types.map((type) => ({ thread_type: type, priority: "medium", content: type })), { thread_type: null, priority: "medium", content: "none" }];
  const out = groupThreads(all, (th) => `· ${th.content}\n`);
  const headings = out.split("\n").filter((l) => l.startsWith("**"));
  assert.equal(headings.length, GROUND_GROUP_HEADINGS);
  assert.equal(headings.at(-1), GROUND_GROUP_HEADING("other", 5), "four of the types and the unnamed one");
  assert.ok(out.includes(GROUND_GROUP_MORE(2)), "other holds five, three shown");
});

test("every high, urgent and critical thread is shown under its heading; the cap fills with ordinary ones and +K counts only the hidden", async () => {
  const rows: Array<[string, string, number]> = [
    ["u1", "urgent", 1], ["h1", "high", 2], ["h2", "high", 3], ["h3", "high", 4], ["c1", "critical", 5],
    ["m1", "medium", 6], ["m2", "medium", 7],
  ];
  for (const [id, priority, days] of rows) {
    await t.db.query(
      `INSERT INTO threads (id, thread_type, content, priority, status, created_at) VALUES ($1, 'task', $2, $3, 'active', NOW() - ($4 || ' days')::interval)`,
      [id, `thread ${id}`, priority, String(days)]);
  }
  // Five of seven are high+: all five shown, none of the ordinary ones, and the line counts the two hidden.
  assert.deepEqual(holdingLines(await handleMindGround(t.env)), [
    GROUND_GROUP_HEADING("task", 7),
    "→ thread c1", "→ thread u1", "→ thread h1", "→ thread h2", "→ thread h3",
    GROUND_GROUP_MORE(2),
  ]);
  // One high+ and four ordinary: the high one, then two ordinary to make three, and two hidden.
  await t.db.exec(`DELETE FROM threads WHERE id IN ('u1', 'h2', 'h3', 'c1')`);
  await t.db.query(`INSERT INTO threads (id, thread_type, content, priority, status) VALUES ('m3', 'task', 'thread m3', 'medium', 'active'), ('m4', 'task', 'thread m4', 'medium', 'active')`);
  const lines = holdingLines(await handleMindGround(t.env));
  assert.equal(lines[0], GROUND_GROUP_HEADING("task", 5));
  assert.equal(lines[1], "→ thread h1");
  assert.equal(lines.length, 5);
  assert.equal(lines[4], GROUND_GROUP_MORE(2));
});
