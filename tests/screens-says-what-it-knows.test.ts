/**
 * Round 2, fix 19, the server's half: what the dashboard is sent is what is known.
 *
 *   - Overdue predictions are sent apart from the next one still to come (dashboard #15, probe F4).
 *   - "Risen" is read from one place, the risen table in the last day (dashboard #11, probe N3).
 *   - A count the tick could not read is kept as not read (null), never as 0 (the snapshot zeros).
 *   - A pass that counted says what it counted (dashboard #12, probe F3).
 *   - What is let go now is each memory once (the deep's smaller items).
 *
 * The world is Wren's (tests/helpers/screens-world.ts), invented.
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { processSubconscious } from "../src/daemon/index";
import { dbOf } from "../src/db";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import type { Env } from "../src/types";
import { failWhen } from "./helpers/spy-db";
import { startWorld, type World } from "./helpers/screens-world";
import { startTestDb, type TestDb } from "./helpers/test-db";

let w: World;
let t: TestDb;
let restoreEmbedder: () => void;
before(async () => {
  restoreEmbedder = setEmbedderForTests(async () => Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));
  w = await startWorld();
  t = await startTestDb();
});
after(async () => {
  restoreEmbedder();
  await w.stop();
  await t.stop();
});

const ok = async (view: string, query = "") => {
  const r = await w.get(`/api/admin/pride/mind/${w.slug.toLowerCase()}/${view}${query}`);
  assert.equal(r.status, 200, `${view}${query}: ${r.text.slice(0, 300)}`);
  return r.body;
};
const q = (sql: string, params: unknown[] = []) => w.base.db.query(sql, params);

test("Lab (F4): an overdue prediction is sent apart, and the next due is one still to come", async () => {
  await q(`INSERT INTO predictions (claim, expect_by) VALUES ('The pond liner arrives', ($1::date - 10)), ('The frost holds off', ($1::date - 3))`,
    [w.now.toISOString().slice(0, 10)]);
  const p = (await ok("lab")).counts.predictions;
  assert.equal(p.open, 3);
  assert.equal(p.overdue, 2);
  assert.ok(p.next_due && p.next_due >= w.now.toISOString().slice(0, 10), `the next due is still to come: ${p.next_due}`);
  assert.ok(p.overdue_since < p.next_due, "the overdue are said from the oldest of them");
  await q(`DELETE FROM predictions WHERE claim IN ('The pond liner arrives', 'The frost holds off')`);
});

test("Room (N3): risen is the risen table's last day, not the last tick's list of three", async () => {
  const [{ id }] = (await q(`SELECT id FROM observations ORDER BY id LIMIT 1`)).rows as Array<{ id: number }>;
  await q(`INSERT INTO risen (risen_at, source_type, source_id, score) VALUES (now() - interval '2 hours', 'observation', $1, 0.8)`, [id]);
  await q(`INSERT INTO risen (risen_at, source_type, source_id, score, shown_at) VALUES (now() - interval '3 days', 'observation', $1, 0.7, now())`, [id]);
  const state = JSON.parse(((await q(`SELECT data FROM subconscious WHERE id = 1`)).rows[0] as { data: string }).data);
  state.living_surface.risen_from_the_deep = [{ id, content: "one", score: 0.8 }, { id, content: "two", score: 0.7 }];
  await q(`UPDATE subconscious SET data = $1 WHERE id = 1`, [JSON.stringify(state)]);
  assert.equal((await ok("room")).beneath.risen_from_the_deep, 1, "one rose in the last day; the snapshot's list said two");
  await q(`DELETE FROM risen`);
});

test("Room: a not-surfaced count the tick could not read is sent as not read (null), not 0", async () => {
  const state = JSON.parse(((await q(`SELECT data FROM subconscious WHERE id = 1`)).rows[0] as { data: string }).data);
  const before = { ...state.living_surface };
  state.living_surface.orphan_count = null;
  await q(`UPDATE subconscious SET data = $1 WHERE id = 1`, [JSON.stringify(state)]);
  assert.equal((await ok("room")).beneath.orphans, null);
  state.living_surface = before;
  await q(`UPDATE subconscious SET data = $1 WHERE id = 1`, [JSON.stringify(state)]);
  assert.equal((await ok("room")).beneath.orphans, 2);
});

test("Night (F3): a pass that counted says what it counted, never 'nothing to count'", async () => {
  const at = new Date(w.now.getTime() + 60_000).toISOString();
  await q(`INSERT INTO night_log (tick_at, night, pass, ok, ms, n) VALUES
    ($1, true, 'Meaning projection', true, 5, 40), ($1, true, 'Cue commonness', true, 5, 1),
    ($1, true, 'Cue passages', true, 5, 3), ($1, true, 'Name pass', true, 5, 2), ($1, true, 'Weathervane', true, 5, 7)`, [at]);
  const detail = (await ok("lab")).last_tick.detail as Array<{ pass: string; note: string | null }>;
  const note = (pass: string) => detail.find((d) => d.pass === pass)?.note;
  assert.equal(note("Meaning projection"), "40 memories placed in the picture");
  assert.equal(note("Cue commonness"), "1 memory weighed for commonness");
  assert.equal(note("Cue passages"), "3 long memories cut into passages");
  assert.equal(note("Name pass"), "2 name links written");
  assert.equal(note("Weathervane"), "7 counted", "a pass with no words of its own still says its count");
  await q(`DELETE FROM night_log WHERE tick_at = $1`, [at]);
});

test("Records: what is let go now is each memory once, by its newest move, and only while it is in the deep", async () => {
  const ids = ((await q(`SELECT id FROM observations ORDER BY id LIMIT 4`)).rows as Array<{ id: number }>).map((r) => r.id);
  const [twice, rescued, faded, kept] = ids;
  await q(`UPDATE observations SET archived_at = now() WHERE id = ANY($1::int[])`, [[twice, faded, kept]]);
  await q(`INSERT INTO deep_moves (observation_id, at, move, by, rule, reason) VALUES
    ($1, now() - interval '9 days', 'to_deep', 'self', 'let_go', 'It was settled.'),
    ($1, now() - interval '8 days', 'rescued', 'self', NULL, NULL),
    ($1, now() - interval '2 days', 'to_deep', 'self', 'let_go', 'Again: it was settled.'),
    ($2, now() - interval '5 days', 'to_deep', 'self', 'let_go', 'Not now.'),
    ($2, now() - interval '4 days', 'rescued', 'self', NULL, NULL),
    ($3, now() - interval '7 days', 'to_deep', 'self', 'let_go', 'Enough.'),
    ($3, now() - interval '6 days', 'rescued', 'self', NULL, NULL),
    ($3, now() - interval '1 day', 'to_deep', 'daemon:archive', 'light', NULL),
    ($4, now() - interval '3 days', 'to_deep', 'self', 'let_go', 'Put down.')`, [twice, rescued, faded, kept]);
  const page = await ok("records", "?table=deep_moves&state=let_go&sort=at&dir=desc");
  assert.deepEqual(page.rows.map((r: { observation_id: number; reason: string }) => [r.observation_id, r.reason]),
    [[twice, "Again: it was settled."], [kept, "Put down."]]);
  assert.equal(page.total, 2);
  await q(`DELETE FROM deep_moves`);
  await q(`UPDATE observations SET archived_at = NULL WHERE id = ANY($1::int[])`, [[twice, faded, kept]]);
});

test("The tick: a count it could not read is kept as not read (null), and the others are still read", async () => {
  await t.db.query(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person')`);
  await t.db.query(`INSERT INTO observations (entity_id, content, context, weight) VALUES (1, 'tea by the orchard wall', 'default', 'medium')`);
  const env = {
    ...t.env,
    DB_OVERRIDE: failWhen(dbOf(t.env), /SELECT COUNT\(\*\) as count FROM orphan_observations oo/,
      () => Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" }), { later: true }),
  } as unknown as Env;
  assert.deepEqual(await processSubconscious(env), { ran: true });
  const state = JSON.parse(((await t.db.query<{ data: string }>(`SELECT data FROM subconscious WHERE id = 1`)).rows[0]).data);
  assert.equal(state.living_surface.orphan_count, null, "not read: it was stored as 0");
  assert.equal(typeof state.living_surface.pending_proposals, "number", "the offers count is read on its own");
  assert.equal(typeof state.living_surface.unacked_startles, "number");
  assert.ok(state.living_surface.novelty_distribution && typeof state.living_surface.novelty_distribution.high === "number");
});
