/**
 * Links round 2, items 1, 3 and 4: the link_names switch, the standing row (putAbout standing), and the mind declining one.
 * A row the name pass writes stands at once (confirmed, no confirmer, read from the words), a row already there is never overruled,
 * a declined row is never written again, and the mind says no through the about_decline it already has.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";

import { mergeAboutRows, putAbout, readAboutRowsOf, NAME_PASS_ACTOR, type Memory } from "../src/memory/memory-entities";
import { withTx } from "../src/memory/tx";
import { readSwitches, setSwitch, switchDef } from "../src/minds/switches";
import { resolveTool, resetToolSurfaceForTests } from "../src/mcp/surface";
import { readNamePassOn } from "../src/shared/mind-settings";
import { ABOUT_DERIVED_MENTION_WEIGHT } from "../src/shared/constants";
import { migrate, pgliteExecutor, readMigrationFiles } from "../src/db/migrate";
import { startTestDb, type TestDb } from "./helpers/test-db";
import type { Env } from "../src/types";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";

let t: TestDb;

before(async () => { t = await startTestDb(); });
after(async () => { resetToolSurfaceForTests(); await t.stop(); });

const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> => (await t.db.query<T>(sql, params)).rows;
const num = async (sql: string, params: unknown[] = []): Promise<number> => Number((await q<{ id: number | string }>(sql, params))[0].id);

async function switchOn(key: string, on = true): Promise<void> {
  await t.db.query(
    `INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [key, JSON.stringify(on)]);
  resetToolSurfaceForTests();
}

async function call(name: string, params: Record<string, unknown> = {}, env: Env = t.env): Promise<string> {
  const handler = await resolveTool(env, name);
  if (!handler) throw new Error(`Unknown tool: ${name}`);
  return handler(env, params);
}

beforeEach(async () => {
  console.log = () => {};
  await t.db.exec(`
    TRUNCATE memory_entities, journals, entities, entity_aliases, mind_self, removals RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key IN ('links', 'link_names');
  `);
  await switchOn("links");
});

const JOURNAL: Memory = { table: "journals", id: "1" };
const standingRow = (mem: Memory, entityId: number, actor = NAME_PASS_ACTOR) =>
  withTx(t.env, (tx) => putAbout(tx, { mem, entityId, weight: 0.9, explicit: true, actor, standing: true }));

async function seed(): Promise<{ tova: number; sorrel: number }> {
  const tova = await num(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person') RETURNING id`);
  const sorrel = await num(`INSERT INTO entities (name, entity_type) VALUES ('Sorrel', 'person') RETURNING id`);
  await q(`INSERT INTO journals (entry_date, content) VALUES ('2026-11-01', 'Tova and Sorrel were here.')`);
  return { tova, sorrel };
}

test("link_names is a feature switch, off by default, described plainly, and the pass needs links too", async () => {
  const def = switchDef("link_names")!;
  assert.deepEqual([def.kind, def.editable, def.defaultOn], ["feature", true, false]);
  const state = (await readSwitches(t.env)).find((s) => s.key === "link_names")!;
  assert.equal(state.on, false);
  assert.equal(state.label, "Link by name");
  assert.match(state.description, /reads the mind's own memories/);
  assert.match(state.description, /names and aliases of its things/);
  assert.match(state.description, /low-weight mentions/);
  assert.match(state.description, /sends nothing anywhere and runs no model/);
  assert.equal(await readNamePassOn(t.env), false, "links on, link_names off");
  await switchOn("link_names");
  assert.equal(await readNamePassOn(t.env), true);
  await switchOn("links", false);
  assert.equal(await readNamePassOn(t.env), false, "link_names on without links is off");
  await t.db.exec(`DELETE FROM mind_settings WHERE key = 'links'`);
  assert.equal(await readNamePassOn(t.env), false, "no row is off");
  await t.db.exec(`DELETE FROM mind_settings WHERE key = 'link_names'`);
  // The house can turn it on, and the mind is told at its next landing.
  const changed = await setSwitch(t.env, def, true);
  assert.equal(changed.changed, true);
  assert.equal(changed.state.on, true);
  assert.equal((await q(`SELECT 1 FROM house_notices WHERE subject = 'link_names'`)).length, 1);
});

test("a standing row has exactly the columns the owner chose", async () => {
  const { tova } = await seed();
  assert.equal(await standingRow(JOURNAL, tova), "added");
  const rows = await q(`SELECT mem_table, mem_id, entity_id, role, weight, status, known_as, written_by, confirmed_by, resolved_at IS NOT NULL AS resolved FROM memory_entities`);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0], {
    mem_table: "journals", mem_id: "1", entity_id: tova, role: "mentions", weight: ABOUT_DERIVED_MENTION_WEIGHT,
    status: "confirmed", known_as: "derived", written_by: "daemon:names", confirmed_by: null, resolved: true,
  });
  assert.equal(ABOUT_DERIVED_MENTION_WEIGHT, 0.2, "and the weight is the low one, whatever the caller asked for (it asked 0.9)");
});

test("only the name pass may write a standing row; every other daemon writer still proposes", async () => {
  const { tova, sorrel } = await seed();
  await assert.rejects(standingRow(JOURNAL, tova, "daemon:other"), /only daemon:names writes a standing row/);
  await assert.rejects(standingRow(JOURNAL, tova, "self"), /only daemon:names writes a standing row/);
  assert.equal((await q(`SELECT 1 FROM memory_entities`)).length, 0);
  // The name pass without `standing` proposes, as every daemon does; so does another pass.
  await withTx(t.env, (tx) => putAbout(tx, { mem: JOURNAL, entityId: tova, weight: 0.2, explicit: false, actor: NAME_PASS_ACTOR }));
  await withTx(t.env, (tx) => putAbout(tx, { mem: JOURNAL, entityId: sorrel, weight: 0.2, explicit: false, actor: "daemon:other" }));
  const rows = await q(`SELECT entity_id, status, confirmed_by, resolved_at, written_by FROM memory_entities ORDER BY entity_id`);
  assert.deepEqual(rows.map((r) => [r.status, r.confirmed_by, r.resolved_at, r.written_by]), [["proposed", null, null, "daemon:names"], ["proposed", null, null, "daemon:other"]]);
});

test("the table holds that one confirmed shape and no other a daemon could write", async () => {
  const { tova } = await seed();
  const insert = (written: string, role: string, known: string) => t.db.query(
    `INSERT INTO memory_entities (mem_table, mem_id, entity_id, role, weight, status, known_as, written_by, resolved_at) VALUES ('journals', '1', $1, $2, 0.2, 'confirmed', $3, $4, NOW())`,
    [tova, role, known, written]);
  await assert.rejects(insert("daemon:other", "mentions", "derived"), /memory_entities_confirmed_check/);
  await assert.rejects(insert("daemon:names", "about", "derived"), /memory_entities_confirmed_check/);
  await insert("daemon:names", "mentions", "derived");
});

test("a row already there is left alone, whoever wrote it and whatever its status", async () => {
  const { tova, sorrel } = await seed();
  const sam = await num(`INSERT INTO entities (name, entity_type) VALUES ('Sam', 'person') RETURNING id`);
  const ora = await num(`INSERT INTO entities (name, entity_type) VALUES ('Ora', 'person') RETURNING id`);
  // The mind's own, an offer another pass made, one the mind declined, and one that already stands.
  await q(`INSERT INTO memory_entities (mem_table, mem_id, entity_id, role, weight, status, known_as, written_by, resolved_at) VALUES ('journals', '1', $1, 'about', 1, 'confirmed', 'lived', 'self', NOW())`, [tova]);
  await q(`INSERT INTO memory_entities (mem_table, mem_id, entity_id, role, weight, status, known_as, written_by) VALUES ('journals', '1', $1, 'mentions', 0.5, 'proposed', 'derived', 'daemon:other')`, [sorrel]);
  await q(`INSERT INTO memory_entities (mem_table, mem_id, entity_id, role, weight, status, known_as, written_by, resolved_at) VALUES ('journals', '1', $1, 'mentions', 0.2, 'declined', 'derived', 'daemon:names', NOW())`, [sam]);
  await standingRow(JOURNAL, ora);
  const before = await q(`SELECT * FROM memory_entities ORDER BY id`);
  for (const id of [tova, sorrel, sam, ora]) assert.equal(await standingRow(JOURNAL, id), "already");
  assert.deepEqual(await q(`SELECT * FROM memory_entities ORDER BY id`), before, "not one column of one row changed");
  assert.equal((await q(`SELECT 1 FROM memory_entities`)).length, 4);
});

test("a declined standing row is never written again, by a second pass or a tenth", async () => {
  const { tova } = await seed();
  await standingRow(JOURNAL, tova);
  assert.match(await call("graph_shape", { action: "about_decline", t: "journals", id: 1, names: ["Tova"] }), /declined Tova/);
  const declined = await q(`SELECT status, known_as, written_by, confirmed_by, role, weight, resolved_at FROM memory_entities`);
  assert.equal(declined.length, 1, "the row stays as the memory of the no");
  assert.deepEqual([declined[0].status, declined[0].known_as, declined[0].written_by, declined[0].confirmed_by], ["declined", "derived", "daemon:names", null]);
  for (let i = 0; i < 3; i++) assert.equal(await standingRow(JOURNAL, tova), "already");
  assert.equal((await q(`SELECT status FROM memory_entities`))[0].status, "declined");
  assert.equal((await q(`SELECT 1 FROM memory_entities`)).length, 1);
});

test("the mind declines a standing row with graph_shape or mind_edit about_decline, and only with the links switch", async () => {
  const { tova, sorrel } = await seed();
  await standingRow(JOURNAL, tova);
  await standingRow(JOURNAL, sorrel);
  // mind_edit names a journal by its id.
  assert.match(await call("mind_edit", { journal_id: 1, about_decline: ["Sorrel"] }), /journal #1: declined Sorrel/);
  const states = Object.fromEntries((await q<{ name: string; status: string }>(`SELECT e.name, me.status FROM memory_entities me JOIN entities e ON e.id = me.entity_id`)).map((r) => [r.name, r.status]));
  assert.deepEqual(states, { Sorrel: "declined", Tova: "confirmed" });
  // graph_shape is the path the replies point at.
  assert.match(await call("graph_shape", { action: "about_decline", t: "journals", id: 1, names: ["Tova"] }), /journal #1: declined Tova/);
  assert.deepEqual(
    (await q<{ name: string; status: string }>(`SELECT e.name, me.status FROM memory_entities me JOIN entities e ON e.id = me.entity_id ORDER BY e.name`)).map((r) => [r.name, r.status]),
    [["Sorrel", "declined"], ["Tova", "declined"]]);
  // Declining twice says there is nothing to decline; the row is not touched again.
  assert.match(await call("graph_shape", { action: "about_decline", t: "journals", id: 1, names: ["Tova"] }), /was not linked to Tova/);
});

test("mind_link list shows each row read from the words and says how to decline it; a memory with none shows nothing more", async () => {
  const { tova, sorrel } = await seed();
  await q(`INSERT INTO journals (entry_date, content) VALUES ('2026-11-02', 'Nothing named.')`);
  await standingRow(JOURNAL, tova);
  await withTx(t.env, (tx) => putAbout(tx, { mem: JOURNAL, entityId: sorrel, weight: 1, explicit: false, actor: "self" }));
  const listed = await call("mind_link", { action: "list", from: { t: "journals", id: 1 } });
  assert.match(listed, /Tova \(mentions 0\.2, confirmed, read from the words\)/);
  assert.match(listed, /Sorrel \(1, confirmed\)/);
  assert.match(listed, /graph_shape \{action: "about_decline", t: "journals", id: 1, names: \["<thing>"\]\}/);
  const own = await call("mind_link", { action: "list", from: { t: "journals", id: 2 } });
  assert.doesNotMatch(own, /about_decline/);
  // The rows the reader gives are the same ones.
  assert.deepEqual((await readAboutRowsOf(t.env, JOURNAL)).map((r) => [r.entity, r.status, r.derived]), [["Sorrel", "confirmed", false], ["Tova", "confirmed", true]]);
  // Without the links switch the tool is not there at all, as before.
  await switchOn("links", false);
  assert.ok(!(await resolveTool(t.env, "mind_link")));
});

test("a thing merged into another keeps a standing row a mention, even beside a row the mind wrote about the other", async () => {
  const { tova, sorrel } = await seed();
  await standingRow(JOURNAL, tova);
  await standingRow(JOURNAL, sorrel);
  await withTx(t.env, async (tx) => {
    await mergeAboutRows(tx, tova, sorrel);
    await tx.exec(`UPDATE memory_entities SET entity_id = $2 WHERE entity_id = $1`, [tova, sorrel]);
  });
  const rows = await q(`SELECT entity_id, role, status, written_by, confirmed_by FROM memory_entities`);
  assert.deepEqual(rows, [{ entity_id: sorrel, role: "mentions", status: "confirmed", written_by: "daemon:names", confirmed_by: null }]);
});

test("migration 0013 comes back out: refuses while standing rows exist, then restores the old CHECK and drops the pass's tables, and is safe twice", async () => {
  const down = readFileSync(join(__dirname, "..", "migrations", "postgres", "down", "0013.down.sql"), "utf8");
  const db = await PGlite.create({ extensions: { vector } });
  try {
    await migrate(pgliteExecutor(db), readMigrationFiles());
    await db.exec(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person'); INSERT INTO journals (entry_date, content) VALUES ('2026-11-01', 'Tova.')`);
    await db.exec(`INSERT INTO memory_entities (mem_table, mem_id, entity_id, role, weight, status, known_as, written_by, resolved_at) VALUES ('journals', '1', 1, 'mentions', 0.2, 'confirmed', 'derived', 'daemon:names', NOW())`);
    await assert.rejects(db.exec(down), /refusing to take back the CHECK/);
    assert.equal(Number((await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM name_pass_run`)).rows[0].n), 0, "still there: nothing was dropped");
    await db.exec(`DELETE FROM memory_entities`);
    await db.exec(down);
    await db.exec(down);
    await assert.rejects(db.query(`SELECT 1 FROM name_pass_cursor`), /name_pass_cursor/);
    await assert.rejects(db.exec(`INSERT INTO memory_entities (mem_table, mem_id, entity_id, role, weight, status, known_as, written_by, resolved_at) VALUES ('journals', '1', 1, 'mentions', 0.2, 'confirmed', 'derived', 'daemon:names', NOW())`), /memory_entities_confirmed_check/);
    assert.equal((await db.query(`SELECT 1 FROM schema_migrations WHERE version = '0013'`)).rows.length, 0);
  } finally {
    await db.close();
  }
});
