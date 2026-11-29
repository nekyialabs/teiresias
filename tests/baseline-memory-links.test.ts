/**
 * memory_links, history_edges and observations.linked_at as the schema holds
 * them: one live link per pair and kind, shadow rows apart, the checks that
 * keep the daemon from being the mind, and the view that reads the confirmed
 * history back. These are database constraints tried with raw rows; the
 * verbs that write links are tested in memory-links.test.ts.
 */

import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
let tova: number;

before(async () => {
  t = await startTestDb();
  tova = (await t.db.query<{ id: number }>(
    `INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person') RETURNING id`)).rows[0].id;
});

after(async () => {
  await t.stop();
});

/** Two fresh observations, so a test's links never meet another test's. */
async function pair(): Promise<[number, number]> {
  const rows = (await t.db.query<{ id: number }>(
    `INSERT INTO observations (entity_id, content) VALUES ($1, 'planted the rowan'), ($1, 'the rowan flowered') RETURNING id`, [tova])).rows;
  return [rows[0].id, rows[1].id];
}

type Row = Record<string, string | number | boolean | null>;

const link = (r: Row) => {
  const cols = Object.keys(r);
  return t.db.query<{ id: number }>(
    `INSERT INTO memory_links (${cols.join(", ")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`,
    Object.values(r));
};

/** The mind's own history link, newer to older. */
const mineOf = (older: number, newer: number): Row => ({
  from_table: "observations", from_id: String(newer), to_table: "observations", to_id: String(older),
  family: "history", kind: "continues", status: "confirmed", known_as: "lived", written_by: "self",
});

/** The daemon proposing the same pair, derived, with a judgment. */
const daemonOf = (older: number, newer: number): Row => ({
  ...mineOf(older, newer), status: "proposed", known_as: "derived", written_by: "daemon:resolver", judgment: "names it",
});

test("a link starts unshadowed, at full strength, unprompted and unresolved; a memory starts unlinked", async () => {
  const [a, b] = await pair();
  const id = (await link(mineOf(a, b))).rows[0].id;
  const row = (await t.db.query(
    `SELECT shadow, strength, prompted, resolved_at, last_followed_at FROM memory_links WHERE id = $1`, [id])).rows[0];
  assert.deepEqual(row, { shadow: false, strength: 1, prompted: false, resolved_at: null, last_followed_at: null });
  const linked = (await t.db.query(`SELECT linked_at FROM observations WHERE id = $1`, [a])).rows[0];
  assert.deepEqual(linked, { linked_at: null });
  await t.db.query(`UPDATE observations SET linked_at = NOW() WHERE id = $1`, [a]);
});

test("one live link per pair and kind; another kind, or none, is another link; family is not in the key", async () => {
  const [a, b] = await pair();
  const mine = mineOf(a, b);
  const first = (await link(mine)).rows[0].id;
  await assert.rejects(link(mine), /memory_links_live_key/);
  await link({ ...mine, kind: "resolves" });
  await link({ ...mine, kind: null, family: "derivation" });
  await assert.rejects(link({ ...mine, kind: null }), /memory_links_live_key/, "family is not in the key");

  // Retracted, the pair can be linked again; the reason for taking it back is kept.
  await assert.rejects(t.db.query(`UPDATE memory_links SET resolution_note = 'not so' WHERE id = $1`, [first]), /memory_links_resolved_check/);
  await t.db.query(`UPDATE memory_links SET status = 'retracted', resolved_at = NOW(), resolution_note = 'not so' WHERE id = $1`, [first]);
  await link(mine);
  const kept = (await t.db.query(`SELECT status, resolution_note FROM memory_links WHERE id = $1`, [first])).rows[0];
  assert.deepEqual(kept, { status: "retracted", resolution_note: "not so" });
});

test("the daemon proposes, for itself (shadow) or for the mind, derived, with a judgment or a quote; shadow rows are apart from live ones", async () => {
  const [a, b] = await pair();
  const mine = mineOf(a, b);
  const daemon = daemonOf(a, b);
  await link({ ...daemon, shadow: true });
  await assert.rejects(link({ ...daemon, shadow: true }), /memory_links_shadow_key/);
  // A shadow row is not in the way of the live link of the same pair and kind.
  await link(mine);
  await assert.rejects(link(daemon), /memory_links_live_key/, "a live proposal meets the mind's link of the same kind");
  await link({ ...daemon, kind: "resolves" });
  await assert.rejects(link({ ...daemon, kind: "resolves" }), /memory_links_live_key/);
  await assert.rejects(link({ ...daemon, kind: "restates", judgment: null }), /memory_links_daemon_check/);
  await link({ ...daemon, kind: "restates", judgment: null, quote: "the rowan", quote_start: 4, quote_end: 13 });
  await link({ ...daemon, kind: "overturned", status: "confirmed", confirmed_by: "self", resolved_at: "2026-10-05" });
  await link({ ...daemon, kind: "resonates", written_by: "daemon:proposals", status: "confirmed", confirmed_by: "self:tend" });
});

test("the checks refuse the rows the design forbids", async () => {
  const [a, b] = await pair();
  const mine = mineOf(a, b);
  const daemon = daemonOf(a, b);
  const refused: Array<[Row, RegExp]> = [
    [{ ...mine, kind: "same", from_id: "9" }, /memory_links_kind_check/],
    [{ ...mine, from_table: "entities", from_id: "9" }, /memory_links_from_table_check/],
    // Since 0019 a thread is an end both ways; a feeling (relational_state) is still only an end a link comes from.
    [{ ...mine, to_table: "relational_state", from_id: "9" }, /memory_links_to_table_check/],
    [{ ...mine, to_table: "entities", from_id: "9" }, /memory_links_to_table_check/],
    [{ ...mine, from_id: String(a) }, /memory_links_not_itself_check/],
    [{ ...mine, family: "cause", from_id: "9" }, /memory_links_family_check/],
    [{ ...mine, status: "maybe", from_id: "9" }, /memory_links_status_check/],
    [{ ...mine, known_as: "told", from_id: "9" }, /memory_links_known_as_check/],
    [{ ...mine, written_by: "http:dashboard", status: "proposed", from_id: "9" }, /memory_links_written_by_check/],
    [{ ...mine, written_by: "selfish", status: "proposed", from_id: "9" }, /memory_links_written_by_check/],
    // The mind is never derived, and writes no judgment: its words go in reason.
    [{ ...mine, known_as: "derived", from_id: "9" }, /memory_links_daemon_check/],
    [{ ...mine, judgment: "because", from_id: "9" }, /memory_links_daemon_check/],
    [{ ...daemon, known_as: "inferred", from_id: "9" }, /memory_links_daemon_check/],
    // Only the mind confirms.
    [{ ...daemon, status: "confirmed", from_id: "9" }, /memory_links_confirmed_check/],
    [{ ...daemon, status: "confirmed", confirmed_by: "daemon:resolver", from_id: "9" }, /memory_links_confirmed_check/],
    [{ ...daemon, shadow: true, status: "confirmed", confirmed_by: "self", from_id: "9" }, /memory_links_shadow_check/],
    [{ ...mine, shadow: true, from_id: "9" }, /memory_links_shadow_check/],
    [{ ...mine, status: "retracted", from_id: "9" }, /memory_links_resolved_check/],
    [{ ...daemon, resolved_at: "2026-10-05", from_id: "9" }, /memory_links_resolved_check/],
    [{ ...daemon, quote: "x", quote_start: 3, quote_end: 3, from_id: "9" }, /memory_links_quote_check/],
    [{ ...daemon, quote_start: 0, quote_end: 3, from_id: "9" }, /memory_links_quote_check/],
    [{ ...mine, reason: "  ", from_id: "9" }, /memory_links_text_check/],
    [{ ...mine, status: "declined", resolved_at: "2026-10-05", resolution_note: " ", from_id: "9" }, /memory_links_text_check/],
  ];
  for (const [row, why] of refused) await assert.rejects(link(row), why, JSON.stringify(row));
  assert.equal((await t.db.query(`SELECT 1 FROM memory_links WHERE from_id = '9'`)).rows.length, 0, "nothing refused was written");
});

test("history_edges reads the confirmed history links not in shadow, the event links, and the changes a happening made", async () => {
  // A db of its own: the view reads every row there is.
  const own = await startTestDb();
  try {
    const m = (await own.db.query<{ id: number }>(
      `INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person') RETURNING id`)).rows[0].id;
    const [a, b] = (await own.db.query<{ id: number }>(
      `INSERT INTO observations (entity_id, content) VALUES ($1, 'planted the rowan'), ($1, 'the rowan flowered') RETURNING id`, [m])).rows.map((r) => r.id);
    const put = (r: Row) => {
      const cols = Object.keys(r);
      return own.db.query(`INSERT INTO memory_links (${cols.join(", ")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")})`, Object.values(r));
    };
    const mine = mineOf(a, b);
    const daemon = daemonOf(a, b);
    await put(mine);                                                                                       // continues, confirmed
    await put({ ...mine, kind: "resolves" });                                                              // resolves, confirmed
    await put({ ...mine, kind: null, family: "derivation" });                                              // not history
    await put({ ...mine, kind: "restates", status: "declined", resolved_at: "2026-10-05" });               // declined
    await put({ ...daemon, kind: "restates", shadow: true });                                              // shadow, proposed
    await put({ ...daemon, kind: "overturned", status: "confirmed", confirmed_by: "self", resolved_at: "2026-10-05" });
    await put({ ...daemon, kind: "resonates", written_by: "daemon:proposals", status: "confirmed", confirmed_by: "self:tend" });
    await put({ ...daemon, kind: "changed_mind" });                                                        // still proposed

    const [e1, e2] = (await own.db.query<{ id: number }>(
      `INSERT INTO events (title, known_as, written_by) VALUES ('planting', 'lived', 'self'), ('flowering', 'lived', 'self') RETURNING id`)).rows.map((r) => r.id);
    await own.db.query(`INSERT INTO event_links (from_event_id, to_event_id, link) VALUES ($1, $2, 'led_to')`, [e2, e1]);
    await own.db.query(`
      INSERT INTO self_changes (changed_at, kind, what, event_id, known_as, written_by)
      VALUES (NOW(), 'grew', 'I tend things', $1, 'lived', 'self'), (NOW(), 'learned', 'taken back', $1, 'lived', 'self')`, [e2]);
    await own.db.query(`UPDATE self_changes SET retracted_at = NOW() WHERE what = 'taken back'`);

    const edges = (await own.db.query<{ via: string; kind: string | null }>(`SELECT via, kind FROM history_edges ORDER BY via, kind`)).rows;
    assert.deepEqual(edges, [
      { via: "event_links", kind: "led_to" },
      { via: "memory_links", kind: "continues" },
      { via: "memory_links", kind: "overturned" },
      { via: "memory_links", kind: "resolves" },
      { via: "memory_links", kind: "resonates" },
      { via: "self_changes", kind: "grew" },
    ]);
    const memoryEdge = (await own.db.query(
      `SELECT from_table, from_id, to_table, to_id FROM history_edges WHERE via = 'memory_links' AND kind = 'continues'`)).rows[0];
    assert.deepEqual(memoryEdge, { from_table: "observations", from_id: String(b), to_table: "observations", to_id: String(a) });
    const changeEdge = (await own.db.query(`SELECT from_table, to_table, to_id FROM history_edges WHERE via = 'self_changes'`)).rows[0];
    assert.deepEqual(changeEdge, { from_table: "self_changes", to_table: "events", to_id: String(e2) });
  } finally {
    await own.stop();
  }
});
