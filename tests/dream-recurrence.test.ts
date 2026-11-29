// Forgetting H: dream recurrence. A dream is compared against dreams 4 to 30
// nights back (Corin, 5 Oct: "A real return is real whatever its label."),
// and needs at least 3 shared fragment ids and Jaccard at least 0.4; every
// dream is labelled with the rule it was looked for by (0044). Orient says
// the recurrence plainly.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";

import {
  findRecurrence,
  matchRecurrenceV2,
  NOVELTY_LOOKBACK,
  processDream,
  readRecentlyDreamt,
  RECURRENCE_V2_FARTHEST_DAYS,
  RECURRENCE_V2_NEAREST_DAYS,
  type PastDream,
} from "../src/daemon/dream-processing";
import { handleMindOrient } from "../src/tools/ritual/orient";
import { handleMindWrite } from "../src/tools/mind/write";
import { deleteDream } from "../src/memory/dreams";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { addDays } from "../src/shared/time";
import type { Env } from "../src/types";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { RECURRENCE_COUNTED_OLD, RECURRENCE_COUNTED_V2, RECURRENCE_RETURNS } from "../src/voice/dreams";

let t: TestDb;
let restoreEmbedder: () => void;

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
  restoreEmbedder = setEmbedderForTests(fakeEmbed);
  const AI: Env["WORKERS_AI"] = { async run() { return { response: "A stair that keeps arriving." }; } };
  t = await startTestDb({ WORKERS_AI: AI });
  await allowExternalFlowsForTests(t);
});

after(async () => {
  restoreEmbedder();
  await t.stop();
});

beforeEach(async () => {
  await t.db.exec(`
    TRUNCATE dreams, citations, subconscious, landings, observations, entities, embeddings, journals
    RESTART IDENTITY CASCADE;
  `);
});

const TONIGHT = "2026-10-05";

/** Seven fragment ids, a..g, filed under two entities. */
const ids = (...letters: string[]) => letters.map((l) => `obs-1-${l.charCodeAt(0)}`);
const SEVEN = ids("a", "b", "c", "d", "e", "f", "g");

/** One earlier dream, dated `back` nights before TONIGHT. */
async function dream(back: number, fragmentIds: string[], o: { root?: number | null; count?: number } = {}): Promise<number> {
  const fragments = fragmentIds.map((id, i) => ({ type: "observation", id, score: 0.5, content: "x", entity: i % 2 ? "Tova" : "Millbrook" }));
  return (await t.db.query<{ id: number }>(
    `INSERT INTO dreams (dream_date, content, fragments, recurring_dream_id, recurrence_count, recurrence_formula)
     VALUES ($1, 'a dream', $2, $3, $4, 'v2') RETURNING id`,
    [addDays(TONIGHT, -back), JSON.stringify(fragments), o.root ?? null, o.count ?? 0]
  )).rows[0].id;
}

const asFragments = (list: string[]) => list.map((id) => ({ id }));
const find = (list: string[]) => findRecurrence(t.env, asFragments(list), TONIGHT);

// ============================================================================
// The rule
// ============================================================================

test("two of two does not count; three of three does", async () => {
  await dream(10, ids("a", "b"));
  assert.equal(await find(ids("a", "b")), null);

  const three = await dream(12, ids("a", "b", "c"));
  const found = await find(ids("a", "b", "c"));
  assert.equal(found?.recurringDreamId, three);
  assert.equal(found?.recurrenceCount, 2);
});

test("the three nights before tonight are skipped; a return 4 to 30 nights back counts, 31 does not", async () => {
  for (const back of [0, 1, 2, 3, 31, 45]) {
    await t.db.exec(`TRUNCATE dreams RESTART IDENTITY CASCADE`);
    await dream(back, SEVEN);
    assert.equal(await find(SEVEN), null, `${back} nights back`);
  }
  for (const back of [4, 17, 30]) {
    await t.db.exec(`TRUNCATE dreams RESTART IDENTITY CASCADE`);
    const id = await dream(back, SEVEN);
    const found = await find(SEVEN);
    assert.deepEqual(found, { recurringDreamId: id, recurrenceCount: 2, recurrenceNote: "Millbrook, Tova" }, `${back} nights back`);
  }
  // The narrow nights: tonight's material drawn again from the last three
  // dreams (pickDreamFragments' second pass) is no return.
  await t.db.exec(`TRUNCATE dreams RESTART IDENTITY CASCADE`);
  for (const back of [3, 2, 1]) await dream(back, SEVEN);
  assert.equal(await find(SEVEN), null);
});

test("at least 3 shared ids and Jaccard at least 0.4, both", () => {
  const past = (id: number, list: string[], root: number | null = null): PastDream =>
    ({ id, recurring_dream_id: root, fragments: list.map((x) => ({ id: x })) });
  const seven = new Set(SEVEN);
  // 3 of 7 against 7: Jaccard 3/11.
  assert.equal(matchRecurrenceV2(seven, [past(1, [...ids("a", "b", "c"), ...ids("p", "q", "r", "s")])]), null);
  // 4 of 7 against 7: Jaccard 4/10, exactly the floor.
  const floor = matchRecurrenceV2(seven, [past(1, [...ids("a", "b", "c", "d"), ...ids("p", "q", "r")])]);
  assert.equal(floor?.shared, 4);
  assert.equal(floor?.jaccard, 0.4);
  // 3 shared with a dream of 4, tonight 7: Jaccard 3/8, below.
  assert.equal(matchRecurrenceV2(seven, [past(1, [...ids("a", "b", "c"), ...ids("p")])]), null);
  // Tonight 4, the past 4, 3 shared: Jaccard 3/5.
  assert.equal(matchRecurrenceV2(new Set(ids("a", "b", "c", "d")), [past(1, ids("a", "b", "c", "p"))])?.jaccard, 0.6);
  // Two shared is never enough, however small the dreams.
  assert.equal(matchRecurrenceV2(new Set(ids("a", "b")), [past(1, ids("a", "b"))]), null);
  // A fragment id named twice is one id.
  assert.equal(matchRecurrenceV2(new Set(ids("a", "b", "c")), [past(1, ids("a", "a", "b", "b"))]), null);

  // The best Jaccard wins; a tie goes to the newest (the first, newest first);
  // the root is the matched dream's own root.
  const best = matchRecurrenceV2(seven, [past(9, ids("a", "b", "c", "d"), 2), past(8, SEVEN, 3), past(7, SEVEN, null)]);
  assert.deepEqual([best?.matchedId, best?.rootId, best?.jaccard], [8, 3, 1]);
  const tie = matchRecurrenceV2(seven, [past(9, SEVEN, null), past(8, SEVEN, 3)]);
  assert.deepEqual([tie?.matchedId, tie?.rootId], [9, 9]);
});

test("a cluster is counted by its root and the dreams that joined it, and tonight", async () => {
  const root = await dream(20, SEVEN);
  await dream(12, SEVEN, { root, count: 2 });
  const found = await find(SEVEN);
  assert.equal(found?.recurringDreamId, root);
  assert.equal(found?.recurrenceCount, 3, "root, echo and tonight");
});

test("a root older than the window still heads the chain an echo inside it carries", async () => {
  const root = await dream(50, SEVEN);
  const echo = await dream(25, SEVEN, { root, count: 2 });
  const found = await find(SEVEN);
  assert.equal(found?.recurringDreamId, root);
  assert.equal(found?.recurrenceCount, 3);
  assert.notEqual(found?.recurringDreamId, echo);
});

test("novelty pressure reads the nights the comparison skips, by date, so no dream is both filled from and counted", async () => {
  const sorted = (s: Iterable<string>) => [...s].sort();
  // A mind that does not dream every night: its last three dreams 15, 10
  // and 5 nights back, all of the same material.
  for (const back of [15, 10, 5]) await dream(back, SEVEN);
  // No dream in the last three nights, nothing pushed away from; the
  // material rising again 5 nights on counts once, as a return.
  assert.equal((await readRecentlyDreamt(t.env, TONIGHT)).size, 0);
  assert.equal((await find(SEVEN))?.recurrenceCount, 2);
  // A dream 2 nights back is pushed away from, and never counted.
  await dream(2, ids("x", "y", "z"));
  assert.deepEqual(sorted(await readRecentlyDreamt(t.env, TONIGHT)), sorted(ids("x", "y", "z")));
  assert.equal(await find(ids("x", "y", "z")), null);

  // Night by night, the two windows meet and never overlap.
  for (let back = 0; back <= RECURRENCE_V2_FARTHEST_DAYS + 1; back++) {
    await t.db.exec(`TRUNCATE dreams RESTART IDENTITY CASCADE`);
    await dream(back, SEVEN);
    const pushed = (await readRecentlyDreamt(t.env, TONIGHT)).size > 0;
    const counted = (await find(SEVEN)) !== null;
    assert.deepEqual([pushed, counted],
      [back >= 1 && back <= NOVELTY_LOOKBACK, back >= RECURRENCE_V2_NEAREST_DAYS && back <= RECURRENCE_V2_FARTHEST_DAYS], `${back} nights back`);
  }
});

test("a latent record that is not JSON, or empty, is skipped; the search goes on", async () => {
  const id = await dream(10, SEVEN);
  await t.db.query(`INSERT INTO dreams (dream_date, content, fragments) VALUES ('2026-10-01', 'x', 'not json'), ('2026-09-30', 'y', '[]')`);
  assert.deepEqual(await find(SEVEN), { recurringDreamId: id, recurrenceCount: 2, recurrenceNote: "Millbrook, Tova" });
  assert.equal(await find(ids("x", "y", "z")), null);
});

// ============================================================================
// The night pass labels every dream
// ============================================================================

const WIDE = { min: -1, max: 1 };
const NIGHT = new Date("2026-10-05T00:30:00Z"); // 01:30 BST, keyed 5 Oct

async function seedMind(): Promise<void> {
  await handleMindWrite(t.env, {
    type: "observation", entity_name: "Tova",
    observations: ["the pavilion stairs", "rain on the bandstand", "the drama of it"],
  });
  await handleMindWrite(t.env, {
    type: "observation", entity_name: "Millbrook Park",
    observations: ["she laughed at the gate", "the gate at dusk"],
  });
}

async function tonightsDream(): Promise<{ id: number; root: number | null; count: number; formula: string | null; ids: string[] }> {
  const r = (await t.db.query<{ id: number; recurring_dream_id: number | null; recurrence_count: number; recurrence_formula: string | null; fragments: string }>(
    `SELECT id, recurring_dream_id, recurrence_count, recurrence_formula, fragments FROM dreams WHERE dream_date = $1`, [TONIGHT])).rows[0];
  return {
    id: r.id, root: r.recurring_dream_id, count: r.recurrence_count, formula: r.recurrence_formula,
    ids: (JSON.parse(r.fragments) as Array<{ id: string }>).map((f) => f.id),
  };
}

async function dreamTonight(): Promise<void> {
  const out = await processDream(t.env, false, WIDE, false, NIGHT);
  assert.equal(out.generated, true, out.reason);
}

test("the night pass labels each dream with its rule, and counts a return 4 to 30 nights back, not last night's", async () => {
  await seedMind();
  await dreamTonight();
  const first = await tonightsDream();
  assert.equal(first.formula, "v2");
  assert.ok(first.ids.length >= 3, "enough material for a return");
  await deleteDream(t.env, first.id);

  // The same material last night: no return, inside the nights the comparison skips.
  await dream(1, first.ids);
  await dreamTonight();
  const on = await tonightsDream();
  assert.deepEqual([on.root, on.count, on.formula], [null, 0, "v2"]);
  await deleteDream(t.env, on.id);

  // The same material ten nights back is a return.
  const tenBack = await dream(10, first.ids);
  await dreamTonight();
  const back = await tonightsDream();
  assert.deepEqual([back.root, back.count, back.formula], [tenBack, 2, "v2"]);
  // The daemon wrote it, as the daemon.
  const [{ written_by }] = (await t.db.query<{ written_by: string }>(`SELECT written_by FROM dreams WHERE id = $1`, [back.id])).rows;
  assert.match(written_by, /^daemon:dream:/);
});

test("the night pass puts novelty pressure on the last three nights, not the last three dreams", async () => {
  await seedMind();
  await dreamTonight();
  const first = await tonightsDream();
  await deleteDream(t.env, first.id);
  assert.ok(first.ids.length >= 3, "enough material to see the order");

  // The last dream, 5 nights back, held the first two of tonight's memories:
  // it is no dream of the last three nights, so nothing yields.
  await dream(5, first.ids.slice(0, 2));
  await dreamTonight();
  assert.deepEqual((await tonightsDream()).ids, first.ids);
  await deleteDream(t.env, (await tonightsDream()).id);

  // A dream 2 nights back is among the last three nights: its memories yield.
  await t.db.exec(`TRUNCATE dreams RESTART IDENTITY CASCADE`);
  const old = first.ids.slice(0, 2);
  await dream(2, old);
  await dreamTonight();
  const near = await tonightsDream();
  const at = (pick: (id: string) => boolean) => near.ids.map((id, i) => (pick(id) ? i : -1)).filter((i) => i >= 0);
  assert.ok(at((id) => !old.includes(id)).length > 0, "fresh memories rose");
  assert.ok(Math.min(...at((id) => old.includes(id))) > Math.max(...at((id) => !old.includes(id))), "every fresh memory before the old ones");
});

// ============================================================================
// Readers: orient
// ============================================================================

/** Last night's dream, recurring 3x around an older root. */
async function recurringLastNight(): Promise<number> {
  const [{ id: root }] = (await t.db.query<{ id: number }>(
    `INSERT INTO dreams (dream_date, content, fragments, recurrence_formula, created_at)
     VALUES ('2026-09-01', 'the first stair', '[]', 'v2', NOW() - interval '30 days') RETURNING id`)).rows;
  await t.db.query(
    `INSERT INTO dreams (dream_date, content, fragments, recurring_dream_id, recurrence_count, recurrence_formula, emotional_seed)
     VALUES (to_char(NOW(), 'YYYY-MM-DD'), 'A stair that keeps arriving.', '[]', $1, 3, 'v2', 'tender')`, [root]);
  return root;
}

const recurrenceLine = (out: string) => out.split("\n").find((l) => l.startsWith("↻ "));

test("orient says a recurrence plainly, and, when the dream it returned to cannot be found, that it was a real return", async () => {
  const root = await recurringLastNight();
  assert.equal(recurrenceLine(await handleMindOrient(t.env)),
    `↻ The same material keeps rising — 3 nights circling dream #${root}${RECURRENCE_COUNTED_V2}.`);
  assert.equal(RECURRENCE_COUNTED_V2, " (a real return: the same memories, 4 to 30 nights apart)");
});

test("orient names a return plainly, the dream it returned to found again by the rule: no overlap maths", async () => {
  const [{ d: today }] = (await t.db.query<{ d: string }>(`SELECT to_char(NOW(), 'YYYY-MM-DD') AS d`)).rows;
  const insert = async (back: number, list: string[], root: number | null = null, count = 0) => (await t.db.query<{ id: number }>(
    `INSERT INTO dreams (dream_date, content, fragments, recurring_dream_id, recurrence_count, recurrence_formula, emotional_seed)
     VALUES ($1, 'A stair that keeps arriving.', $2, $3, $4, 'v2', 'tender') RETURNING id`,
    [addDays(today, -back), JSON.stringify(list.map((id) => ({ id, entity: "Tova" }))), root, count])).rows[0].id;
  // A dream 20 nights back, a dream 9 back that returned to it, and last
  // night, which returned to the nearer one, the newest of equals.
  const root = await insert(20, SEVEN);
  const echo = await insert(9, SEVEN, root, 2);
  await insert(0, SEVEN, root, 3);

  assert.equal(recurrenceLine(await handleMindOrient(t.env)),
    `↻ The same material keeps rising — 3 nights circling dream #${root}${RECURRENCE_RETURNS(9)}.`);
  assert.equal(RECURRENCE_RETURNS(9), " (returns to a dream from 9 nights ago)");
  assert.doesNotMatch(RECURRENCE_RETURNS(9), /Jaccard|shared|3 or more|4 to 30/, "no overlap maths");

  // The nearer dream deleted: the rule finds the root itself, under the same root.
  await t.db.query(`DELETE FROM dreams WHERE id = $1`, [echo]);
  assert.equal(recurrenceLine(await handleMindOrient(t.env)),
    `↻ The same material keeps rising — 3 nights circling dream #${root}${RECURRENCE_RETURNS(20)}.`);
  // A dream the night pass never saw, under another root: no return is named that the count does not stand behind.
  await insert(5, SEVEN);
  assert.equal(recurrenceLine(await handleMindOrient(t.env)),
    `↻ The same material keeps rising — 3 nights circling dream #${root}${RECURRENCE_COUNTED_V2}.`);
});

test("a dream not labelled v2 (imported or older) is counted the old way in orient, never described with the v2 sentence", async () => {
  for (const formula of ["v1", null] as const) {
    await t.db.exec(`TRUNCATE dreams, landings RESTART IDENTITY CASCADE`);
    const [{ id: root }] = (await t.db.query<{ id: number }>(
      `INSERT INTO dreams (dream_date, content, fragments, recurrence_formula, created_at)
       VALUES ('2026-09-01', 'the first stair', '[]', $1, NOW() - interval '30 days') RETURNING id`, [formula])).rows;
    await t.db.query(
      `INSERT INTO dreams (dream_date, content, fragments, recurring_dream_id, recurrence_count, recurrence_formula, emotional_seed)
       VALUES (to_char(NOW(), 'YYYY-MM-DD'), 'A stair that keeps arriving.', '[]', $1, 3, $2, 'tender')`, [root, formula]);
    const line = recurrenceLine(await handleMindOrient(t.env));
    assert.equal(line, `↻ The same material keeps rising — 3 nights circling dream #${root}${RECURRENCE_COUNTED_OLD}.`, String(formula));
    assert.doesNotMatch(String(line), /real return|returns to a dream/);
  }
  assert.equal(RECURRENCE_COUNTED_OLD, " (counted the old way)");
});
