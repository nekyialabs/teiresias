// ground per area (sleep wave, 0058): with thread_areas on, "What you're
// holding" is grouped under the mind's areas (nested ones indented under their parent), then Unfiled. With it off it is
// grouped by thread_type.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { tagForTests } from "./helpers/tag";
import { startTestDb, type TestDb } from "./helpers/test-db";
import { GROUND_AREA_SHOWN, handleMindGround, threadScore } from "../src/tools/ritual/ground";
import { resetToolSurfaceForTests } from "../src/mcp/surface";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import type { Env } from "../src/types";
import {
  GROUND_GROUP_HEADING, GROUND_GROUP_MORE, GROUND_HELD_LINE, GROUND_RESOLVED_WEEK, GROUND_RESURFACE_MARK,
  GROUND_UNFILED_HEADING,
} from "../src/voice/ground";

let t: TestDb;
let restore: () => void;
const farOff = () => tagForTests(Array.from({ length: 768 }, (_, i) => (i === 5 ? 1 : 0)));

before(async () => {
  t = await startTestDb();
});
after(async () => {
  resetToolSurfaceForTests();
  await t.stop();
});
beforeEach(async () => {
  restore = setEmbedderForTests(async (_env: Env) => farOff());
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

function holdingLines(out: string): string[] {
  const at = out.indexOf("**What you're holding:**\n");
  return out.slice(at, out.indexOf("\n\n", at)).split("\n").slice(1);
}

interface Seed {
  id: string;
  type?: string;
  priority?: string;
  area?: number | null;
  /** Days since opened, and since last touched (default: the same). */
  opened?: number;
  touched?: number;
  title?: string;
  waiting_on?: string;
  waiting_until?: string;
  resurface_at?: string;
}

async function thread(s: Seed): Promise<void> {
  await t.db.query(
    `INSERT INTO threads (id, thread_type, content, priority, status, title, area_id, waiting_on, waiting_until, resurface_at, created_at, updated_at, priority_set_at)
     VALUES ($1, $2, $3, $4, 'active', $5, $6, $7, $8, $9, NOW() - ($10 || ' days')::interval, NOW() - ($11 || ' days')::interval, NOW() - ($11 || ' days')::interval)`,
    [s.id, s.type ?? "intention", `thread ${s.id}`, s.priority ?? "medium", s.title ?? null, s.area ?? null, s.waiting_on ?? null, s.waiting_until ?? null, s.resurface_at ?? null,
      String(s.opened ?? 2), String(s.touched ?? s.opened ?? 2)]
  );
}
const resolved = (id: string, area: number | null, daysAgo: number, mergedInto: string | null = null) => t.db.query(
  `INSERT INTO threads (id, thread_type, content, priority, status, area_id, resolution, resolved_at, merged_into)
   VALUES ($1, 'task', $2, 'medium', 'resolved', $3, 'done', NOW() - ($4 || ' days')::interval, $5)`, [id, `thread ${id}`, area, String(daysAgo), mergedInto]);

async function areas(): Promise<void> {
  await t.db.exec(`
    INSERT INTO thread_areas (id, name, parent_id, position) VALUES (1, 'Us (Tova and me)', NULL, 0), (2, 'research', NULL, 1), (3, 'reading', 2, 0), (4, 'the house', NULL, 2);
  `);
}

async function seed(): Promise<void> {
  await areas();
  await thread({ id: "u1", area: 1, priority: "medium", opened: 3 });
  await thread({ id: "u2", area: 1, priority: "urgent", opened: 20 });
  await thread({ id: "u3", area: 1, priority: "low", opened: 5 });
  await thread({ id: "u4", area: 1, priority: "low", opened: 30 });
  await thread({ id: "r1", area: 2, priority: "high", opened: 4 });
  await thread({ id: "r2", area: 2, priority: "medium", opened: 9 });
  await thread({ id: "rd1", area: 3, priority: "medium", opened: 1, title: "A named one", waiting_on: "Tova", waiting_until: "2026-11-02" });
  await thread({ id: "rd2", area: 3, priority: "low", opened: 8, resurface_at: "2026-01-01" });
  await thread({ id: "rd3", area: 3, priority: "medium", opened: 6 });
  await thread({ id: "f1", priority: "medium", opened: 7 });
  await thread({ id: "f2", priority: "high", opened: 50, touched: 40 });
  await resolved("x1", 2, 2);
  await resolved("x2", 2, 3, "r1");
  await resolved("x3", 2, 10);
  await resolved("x4", null, 1);
  await t.db.query(`INSERT INTO identity (section, content) VALUES ('texture.hare', 'I leap less')`);
}

test("with thread_areas off: grouped by thread_type, whatever the areas hold", async () => {
  await seed();
  const before = holdingLines(await handleMindGround(t.env));
  assert.ok(before.includes(GROUND_GROUP_HEADING("intention", 11)), "headings by type");
  assert.ok(!before.some((l) => l.includes("Unfiled")));
  await setting("thread_areas", false);
  assert.deepEqual(holdingLines(await handleMindGround(t.env)), before);
});

const FLAT_REST = "\n\n**Recently completed:**\n+ thread x4 → done\n+ thread x1 → done\n\n**Texture:** I leap less\n\n**You have landed.**\n";

test("ground per area: a heading per area (nested indented), Unfiled last; count, top two by recency x priority, waiting on, due mark, resolved this week", async () => {
  await seed();
  await setting("thread_areas", true);
  const lines = holdingLines(await handleMindGround(t.env));
  assert.deepEqual(lines, [
    GROUND_GROUP_HEADING("Us (Tova and me)", 4),
    "· thread u1",
    "→ thread u2",
    GROUND_GROUP_MORE(2),
    GROUND_GROUP_HEADING("research", 5),
    "→ thread r1",
    "· thread r2",
    GROUND_RESOLVED_WEEK(1),
    `  ${GROUND_GROUP_HEADING("reading", 3)}`,
    `  ${GROUND_RESURFACE_MARK} · thread rd2`,
    "  · A named one",
    "    waiting on Tova, until 2 Nov",
    `  ${GROUND_GROUP_MORE(1)}`,
    GROUND_UNFILED_HEADING(2),
    "· thread f1",
    "· thread f2 (high, untouched 40 days: shown as medium)",
    GROUND_RESOLVED_WEEK(1),
  ]);
  assert.equal(GROUND_UNFILED_HEADING(2), "**Unfiled** (2)");
  assert.equal(GROUND_RESURFACE_MARK, "↺ due");
  assert.equal(GROUND_AREA_SHOWN, 2);
  assert.ok(!lines.some((l) => l.includes("the house")), "an area with nothing open in it or under it is not shown");
  assert.ok(!lines.some((l) => l.includes("thread x")), "resolved threads are counted, not listed, and a merged-away one is not counted");
  // The rest of ground follows, and the stored priority is not rewritten.
  const out = await handleMindGround(t.env);
  const tail = (text: string) => text.slice(text.indexOf("\n**Recently completed:**"));
  assert.equal(tail(out), FLAT_REST.slice(1));
  assert.equal((await t.db.query<{ priority: string }>(`SELECT priority FROM threads WHERE id = 'f2'`)).rows[0].priority, "high");
});

test("every high+ thread and every thread due to resurface is shown, even past the top two; a due one sorts first and carries the mark", async () => {
  await areas();
  for (const [id, pri, days] of [["h1", "high", 1], ["h2", "high", 2], ["h3", "high", 3], ["c1", "critical", 4], ["m1", "medium", 1], ["m2", "medium", 2]] as const) {
    await thread({ id, area: 2, priority: pri, opened: days });
  }
  await thread({ id: "dd", area: 2, priority: "low", opened: 30, resurface_at: "2026-10-01" });
  await thread({ id: "later", area: 2, priority: "low", opened: 1, resurface_at: "2999-01-01" });
  await setting("thread_areas", true);
  assert.deepEqual(holdingLines(await handleMindGround(t.env)), [
    GROUND_GROUP_HEADING("research", 8),
    `${GROUND_RESURFACE_MARK} · thread dd`,
    "→ thread c1", "→ thread h1", "→ thread h2", "→ thread h3",
    GROUND_GROUP_MORE(3),
  ]);
});

test("holding composes: it picks what is shown, the areas lay it out, the held line follows", async () => {
  await seed();
  await setting("thread_areas", true);
  await setting("ground_holding", { days: 14, max: 6 });
  const lines = holdingLines(await handleMindGround(t.env));
  assert.equal(lines.at(-1), GROUND_HELD_LINE(5, 14, 6));
  assert.ok(lines.includes(GROUND_UNFILED_HEADING(1)) || lines.some((l) => l.startsWith("**Unfiled**")));
});

test("no areas yet, or a thread filed under an area that is gone: everything is Unfiled", async () => {
  await thread({ id: "a", priority: "medium", opened: 1 });
  await thread({ id: "b", priority: "high", opened: 2 });
  await setting("thread_areas", true);
  assert.deepEqual(holdingLines(await handleMindGround(t.env)), [GROUND_UNFILED_HEADING(2), "→ thread b", "· thread a"]);
});

test("0058 not applied: ground groups by thread_type, and says nothing wrong", async () => {
  await thread({ id: "a", priority: "medium", opened: 1 });
  await setting("thread_areas", true);
  await t.db.exec(`ALTER TABLE threads RENAME COLUMN resurface_at TO resurface_at_away`);
  try {
    assert.deepEqual(holdingLines(await handleMindGround(t.env)), [GROUND_GROUP_HEADING("intention", 1), "· thread a"]);
  } finally {
    await t.db.exec(`ALTER TABLE threads RENAME COLUMN resurface_at_away TO resurface_at`);
  }
});

test("threadScore: a fresher thread outranks an older one of the same priority, and a decayed high ranks as medium", () => {
  const now = new Date("2026-10-20T12:00:00Z");
  const ago = (d: number) => new Date(now.getTime() - d * 86_400_000);
  assert.ok(threadScore({ priority: "medium", updated_at: ago(1) }, now) > threadScore({ priority: "medium", updated_at: ago(10) }, now));
  assert.ok(threadScore({ priority: "high", updated_at: ago(2) }, now) > threadScore({ priority: "medium", updated_at: ago(2) }, now));
  assert.equal(threadScore({ priority: "high", updated_at: ago(30) }, now), threadScore({ priority: "medium", updated_at: ago(30) }, now));
});
