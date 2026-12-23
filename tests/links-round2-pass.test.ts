/**
 * Links round 2, items 1 and 5: the night's name pass (src/daemon/name-pass.ts). What it reads and what it writes, the switches, the
 * bounds, the cursor, the rescan when the names change, and that it never overrules the mind nor writes a declined link again.
 */

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { processSubconscious } from "../src/daemon/index";
import { runNamePass } from "../src/daemon/name-pass";
import { mergeAboutRows } from "../src/memory/memory-entities";
import { withTx } from "../src/memory/tx";
import { resolveTool, resetToolSurfaceForTests } from "../src/mcp/surface";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import type { Env } from "../src/types";
import { startTestDb, type TestDb } from "./helpers/test-db";
import { NAMES_WORLD_LINKS, seedNamesWorld, type NamesWorld } from "./helpers/names-world";

let t: TestDb;
let restoreEmbedder: () => void;

before(async () => {
  restoreEmbedder = setEmbedderForTests(async () => Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));
  t = await startTestDb();
});
after(async () => { restoreEmbedder(); resetToolSurfaceForTests(); await t.stop(); });

const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> => (await t.db.query<T>(sql, params)).rows;
const num = async (sql: string, params: unknown[] = []): Promise<number> => Number((await q<{ id: number | string }>(sql, params))[0].id);

async function setting(key: string, on: boolean | null): Promise<void> {
  if (on === null) await t.db.query(`DELETE FROM mind_settings WHERE key = $1`, [key]);
  else await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`, [key, JSON.stringify(on)]);
  resetToolSurfaceForTests();
}

async function call(name: string, params: Record<string, unknown> = {}, env: Env = t.env): Promise<string> {
  const handler = await resolveTool(env, name);
  if (!handler) throw new Error(`Unknown tool: ${name}`);
  return handler(env, params);
}

/** A zone where it is `hour` o'clock now. */
function zoneAt(hour: number): string {
  const off = ((((hour - new Date().getUTCHours()) % 24) + 24 + 12) % 24) - 12;
  return off === 0 ? "Etc/GMT" : off > 0 ? `Etc/GMT-${off}` : `Etc/GMT+${-off}`;
}

beforeEach(async () => {
  console.log = () => {};
  await t.db.exec(`
    TRUNCATE memory_entities, name_pass_cursor, name_pass_run, observations, observation_versions, entities, entity_aliases, mind_self, journals, events,
             event_participants, lessons, predictions, inner_entries, threads, thread_entities, tensions, removals, night_log, embeddings
    RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key IN ('links', 'link_names');
  `);
  (t.env as unknown as { MIND_TIMEZONE?: string }).MIND_TIMEZONE = zoneAt(2);
  await setting("links", true);
  await setting("link_names", true);
});

const seed = (): Promise<NamesWorld> => seedNamesWorld(t.db);
/** A self thing, anchored: a mind with none does not run the pass. */
const anchoredSelf = async (): Promise<void> => {
  await q(`INSERT INTO entities (name, entity_type) VALUES ('Odessa', 'self')`);
  await q(`INSERT INTO mind_self (entity_id, anchored_by) SELECT id, 'test' FROM entities WHERE name = 'Odessa'`);
};
const EVERYTHING = NAMES_WORLD_LINKS;

const linked = async (): Promise<string[]> =>
  (await q<{ mem_table: string; mem_id: string; name: string }>(
    `SELECT me.mem_table, me.mem_id, e.name FROM memory_entities me JOIN entities e ON e.id = me.entity_id ORDER BY me.mem_table, me.mem_id, e.name`))
    .map((r) => `${r.mem_table}#${r.mem_id}:${r.name}`);

test("with links and link_names on, the pass links what the memories name, and only that", async () => {
  await seed();
  const r = await runNamePass(t.env);
  assert.equal(r.off, false);
  assert.equal(r.stoppedBy, "done");
  assert.deepEqual(await linked(), EVERYTHING, "every live row's names, by name or alias; nothing from a row that is archived, superseded, retired or withdrawn");
  assert.equal(r.written, EVERYTHING.length);
  // 5 journals, 1 live observation, 1 event, 1 lesson, 1 prediction, 1 want, 1 thread, 1 tension: the live rows read.
  assert.equal(r.rows, 12);
  assert.equal(r.alreadyThere, 0);
});

test("the rows it writes are the standing rows: confirmed, derived, mentions, no confirmer, the low weight", async () => {
  await seed();
  await runNamePass(t.env);
  const rows = await q<{ role: string; weight: number; status: string; known_as: string; written_by: string; confirmed_by: string | null; resolved: boolean }>(
    `SELECT role, weight, status, known_as, written_by, confirmed_by, resolved_at IS NOT NULL AS resolved FROM memory_entities`);
  assert.equal(rows.length, EVERYTHING.length);
  for (const r of rows) assert.deepEqual([r.role, Number(r.weight), r.status, r.known_as, r.written_by, r.confirmed_by, r.resolved], ["mentions", 0.2, "confirmed", "derived", "daemon:names", null, true]);
});

test("skips: a common word, a short name, a name two things hold and the mind's own self are never linked", async () => {
  const w = await seed();
  await runNamePass(t.env);
  const named = new Set((await q<{ entity_id: number }>(`SELECT DISTINCT entity_id FROM memory_entities`)).map((r) => Number(r.entity_id)));
  for (const [what, id] of [["Hope", w.hope], ["Al", w.al], ["Odessa", w.odessa], ["Pim Rook", w.pimB]] as const) assert.ok(!named.has(id), `${what} is skipped`);
  // Pim alone is the alias of both Pim Lusk and Pim Rook, so journal 2 names nothing; "Pim Lusk" in journal 5 is Pim Lusk's.
  assert.deepEqual((await linked()).filter((l) => l.startsWith("journals#2")), []);
  assert.ok((await linked()).includes("journals#5:Pim Lusk"));
});

test("an observation is not linked to the thing it is filed on, and is to the others it names", async () => {
  await seed();
  await runNamePass(t.env);
  const mine = (await linked()).filter((l) => l.startsWith("observations#1"));
  assert.deepEqual(mine, ["observations#1:Orchard", "observations#1:Tova"], "Sorrel is named in it, and is what it is filed on");
});

test("a journal is linked to Sorrel through an alias, and the possessive and the longer name are read as written", async () => {
  await seed();
  await q(`INSERT INTO journals (entry_date, content) VALUES ('2026-11-09', 'Rilla''s hat, and Tova Rook’s? No: Pim Rook’s.')`);
  await runNamePass(t.env);
  const six = (await linked()).filter((l) => l.startsWith("journals#6"));
  assert.deepEqual(six, ["journals#6:Pim Rook", "journals#6:Sorrel", "journals#6:Tova"]);
});

test("a row the mind wrote, an offer, a declined link and a standing one are left alone, with every column", async () => {
  const w = await seed();
  const ins = (mem: string, entity: number, role: string, weight: number, status: string, known: string, by: string) => q(
    `INSERT INTO memory_entities (mem_table, mem_id, entity_id, role, weight, status, known_as, written_by, resolved_at)
     VALUES ('journals', $1, $2, $3, $4, $5, $6, $7, ${status === "proposed" ? "NULL" : "NOW()"})`, [mem, entity, role, weight, status, known, by]);
  await ins("1", w.tova, "about", 1, "confirmed", "lived", "self");
  await ins("1", w.sorrel, "mentions", 0.5, "proposed", "derived", "daemon:other");
  await ins("1", w.orchard, "mentions", 0.2, "declined", "derived", "daemon:names");
  const before = await q(`SELECT * FROM memory_entities ORDER BY id`);
  const r = await runNamePass(t.env);
  assert.equal(r.alreadyThere, 3, "the three pairs journal 1 names that were there are counted as left alone");
  assert.deepEqual((await q(`SELECT * FROM memory_entities WHERE id <= 3 ORDER BY id`)), before, "not one column of the mind's row, the offer or the declined link changed");
  assert.equal((await q(`SELECT 1 FROM memory_entities WHERE mem_table = 'journals' AND mem_id = '1'`)).length, 3, "and none was added beside them");
  assert.equal((await linked()).length, EVERYTHING.length, "the rest was written as before");
});

test("a link the mind declines stays declined through every later pass, and a rescan", async () => {
  const w = await seed();
  await runNamePass(t.env);
  assert.match(await call("graph_shape", { action: "about_decline", t: "journals", id: 3, names: ["Tova"] }), /declined Tova/);
  const count = (await q(`SELECT 1 FROM memory_entities`)).length;
  // A new name starts the pass over from the first row; the declined link is read again and not written.
  await q(`INSERT INTO entity_aliases (name, entity_id, made_by) VALUES ('Mazza', $1, 'self:alias')`, [w.tova]);
  const again = await runNamePass(t.env, new Date(Date.now() + 86_400_000));
  assert.equal(again.namesChanged, true);
  assert.ok(again.rows >= 12, "it read everything again");
  assert.deepEqual((await q(`SELECT status, written_by, confirmed_by FROM memory_entities WHERE mem_table = 'journals' AND mem_id = '3'`)), [{ status: "declined", written_by: "daemon:names", confirmed_by: null }]);
  assert.equal((await q(`SELECT 1 FROM memory_entities`)).length, count, "and nothing was added");
});

test("with link_names off, or with links off, nothing is read, written or logged", async () => {
  await seed();
  const snapshot = async () => ({
    rows: await q(`SELECT * FROM memory_entities`), run: await q(`SELECT * FROM name_pass_run`), cursors: await q(`SELECT * FROM name_pass_cursor`),
    unlinked: await call("graph_look", { mode: "walk", view: "unlinked", limit: 50 }), mindLink: await call("mind_link", { action: "list", from: { t: "journals", id: 1 } }),
  });
  await setting("link_names", false);
  const before = await snapshot();
  const off = await runNamePass(t.env);
  assert.deepEqual([off.off, off.rows, off.written], [true, 0, 0]);
  assert.deepEqual(await snapshot(), before, "link_names off: every table and every reply is what it was");
  await setting("link_names", true);
  await setting("links", false);
  assert.equal((await runNamePass(t.env)).off, true, "link_names without links is off");
  await setting("links", null);
  assert.equal((await runNamePass(t.env)).off, true, "no row is off");
  assert.equal((await q(`SELECT 1 FROM memory_entities`)).length, 0);
  assert.equal((await q(`SELECT 1 FROM name_pass_run`)).length, 0, "not even its progress row");
});

test("by night in a tick: a mind with both switches on gets the pass, its line is counts only, and with link_names off the tick writes nothing", async () => {
  await seed();
  const lines: string[] = [];
  const log = console.log;
  const tick = async (): Promise<string[]> => {
    await t.db.exec(`DELETE FROM night_log`);
    console.log = (l: unknown) => { lines.push(String(l)); };
    try { assert.deepEqual(await processSubconscious(t.env), { ran: true }); } finally { console.log = log; }
    return (await q<{ pass: string }>(`SELECT pass FROM night_log ORDER BY id`)).map((r) => r.pass);
  };
  await setting("link_names", false);
  assert.ok(!(await tick()).includes("Name pass"));
  assert.equal((await q(`SELECT 1 FROM memory_entities`)).length, 0);
  assert.equal((await q(`SELECT 1 FROM name_pass_run`)).length, 0);
  await setting("link_names", true);
  const passes = await tick();
  assert.ok(passes.includes("Name pass"));
  const row = (await q<{ n: number | null; ok: boolean }>(`SELECT n, ok FROM night_log WHERE pass = 'Name pass'`))[0];
  assert.deepEqual([row.ok, row.n], [true, EVERYTHING.length]);
  const said = lines.find((l) => l.includes("Name pass:"));
  assert.ok(said, "a line was said");
  assert.match(said!, /Name pass: 16 links in 12 rows \(12 new, 0 rescan; 12 rows tonight, \d+ ms, done\)/);
  for (const name of ["Tova", "Sorrel", "Orchard", "Pim", "walked"]) assert.ok(!said!.includes(name), `no ${name} in the line`);
  // By day it does not run.
  (t.env as unknown as { MIND_TIMEZONE?: string }).MIND_TIMEZONE = zoneAt(14);
  assert.ok(!(await tick()).includes("Name pass"), "by day, never");
});

test("bounded and resumable: a nightly cap and a tick budget stop it, and the next run goes on from the cursor", async () => {
  await seed();
  await t.db.exec(`DELETE FROM journals; ALTER SEQUENCE journals_id_seq RESTART`);
  for (let i = 1; i <= 7; i++) await q(`INSERT INTO journals (entry_date, content) VALUES ('2026-11-01', $1)`, [`Tova, entry ${i}.`]);
  const night1 = new Date();
  const r1 = await runNamePass(t.env, night1, { perNight: 3, batch: 2 });
  assert.deepEqual([r1.rows, r1.written, r1.stoppedBy, r1.tonight], [3, 3, "nightly-cap", 3]);
  assert.deepEqual((await q(`SELECT after_key FROM name_pass_cursor WHERE mem_table = 'journals'`)), [{ after_key: "3" }], "oldest first: the cursor is the last id read");
  // The same night, the cap is spent: nothing more, whatever the tick.
  const r2 = await runNamePass(t.env, night1, { perNight: 3, batch: 2 });
  assert.deepEqual([r2.rows, r2.stoppedBy, r2.tonight], [0, "nightly-cap", 3]);
  // The next night it goes on where it was, and gets the rest of the journals first (oldest first), then the other kinds.
  const night2 = new Date(night1.getTime() + 86_400_000);
  const r3 = await runNamePass(t.env, night2, { perNight: 6, batch: 4 });
  assert.deepEqual([r3.rows, r3.stoppedBy, r3.namesChanged], [6, "nightly-cap", false]);
  assert.equal((await q(`SELECT 1 FROM memory_entities WHERE mem_table = 'journals'`)).length, 7, "journals 4 to 7, then others");
  // A tick budget of nothing reads nothing and says why.
  const night3 = new Date(night1.getTime() + 2 * 86_400_000);
  const r4 = await runNamePass(t.env, night3, { tickMs: 0 });
  assert.deepEqual([r4.rows, r4.stoppedBy], [0, "tick-time"]);
  const r5 = await runNamePass(t.env, night3);
  assert.equal(r5.stoppedBy, "done");
  // Everything is read: a new row is all the next night reads.
  await q(`INSERT INTO journals (entry_date, content) VALUES ('2026-11-09', 'Sorrel and Tova again.')`);
  const night4 = new Date(night1.getTime() + 3 * 86_400_000);
  const r6 = await runNamePass(t.env, night4);
  assert.deepEqual([r6.rows, r6.written, r6.namesChanged], [1, 2, false]);
});

test("ids are read in number order, past nine and past ninety-nine: every row is read once across batches and nights", async () => {
  await anchoredSelf();
  await q(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person')`);
  await t.db.exec(`INSERT INTO journals (entry_date, content) SELECT '2026-11-01', 'Tova, entry ' || g FROM generate_series(1, 120) g`);
  let day = 0;
  let total = 0;
  for (; day < 30; day++) {
    const r = await runNamePass(t.env, new Date(Date.now() + 86_400_000 * day), { perNight: 7, batch: 3 });
    total += r.rows;
    if (r.rows === 0) break;
  }
  assert.equal(total, 120, "each of the 120 rows was read exactly once");
  assert.equal((await q(`SELECT 1 FROM memory_entities WHERE mem_table = 'journals'`)).length, 120);
  assert.deepEqual(await q(`SELECT after_key FROM name_pass_cursor WHERE mem_table = 'journals'`), [{ after_key: "120" }]);
});

test("when the names change the pass starts again from the first row: a new thing, an alias, a rename, a merge and a thing archived", async () => {
  const w = await seed();
  let day = 0;
  const night = (): Date => new Date(Date.now() + 86_400_000 * ++day);
  const first = await runNamePass(t.env, night());
  assert.equal(first.namesChanged, false, "the first ever run has nothing to start over from");
  assert.equal((await runNamePass(t.env, night())).rows, 0, "nothing changed, nothing new: nothing read");
  const hashOf = async (): Promise<string> => String((await q<{ names_hash: string }>(`SELECT names_hash FROM name_pass_run`))[0].names_hash);

  // A new thing, named in an old journal.
  await q(`UPDATE journals SET content = content || ' Then Tobias came.' WHERE id = 4`);
  assert.equal((await runNamePass(t.env, night())).rows, 0, "an edited row is not read again by itself");
  const before = await hashOf();
  await q(`INSERT INTO entities (name, entity_type) VALUES ('Tobias', 'person')`);
  const r1 = await runNamePass(t.env, night());
  assert.deepEqual([r1.namesChanged, r1.rows, r1.lapRows, r1.forwardRows], [true, 12, 12, 0], "a lap: all twelve rows are read again, none is new");
  assert.ok((await linked()).includes("journals#4:Tobias"), "the old journal now links the new thing");
  assert.notEqual(await hashOf(), before);
  // A new alias.
  await q(`UPDATE journals SET content = content || ' Rosie too.' WHERE id = 4`);
  await q(`INSERT INTO entity_aliases (name, entity_id, made_by) VALUES ('Rosie', $1, 'self:alias')`, [w.tova]);
  assert.equal((await runNamePass(t.env, night())).namesChanged, true);
  assert.ok((await linked()).includes("journals#4:Tova"));
  // A rename.
  await q(`UPDATE entities SET name = 'Tobias Ash' WHERE name = 'Tobias'`);
  assert.equal((await runNamePass(t.env, night())).namesChanged, true);
  // A merge: the merged-away thing's name is an alias of the survivor, and its rows are repointed.
  await q(`INSERT INTO entities (name, entity_type) VALUES ('Tam', 'person')`);
  const tam = await num(`SELECT id FROM entities WHERE name = 'Tam'`);
  await runNamePass(t.env, night());
  await withTx(t.env, async (tx) => { await mergeAboutRows(tx, tam, w.tova); await tx.exec(`DELETE FROM entities WHERE id = $1`, [tam]); });
  await q(`INSERT INTO entity_aliases (name, entity_id, made_by) VALUES ('Tam', $1, 'self')`, [w.tova]);
  assert.equal((await runNamePass(t.env, night())).namesChanged, true);
  // A thing archived is not live: its name is no longer read, which is a change of the set too.
  await q(`UPDATE entities SET salience = 'archive' WHERE id = $1`, [w.sorrel]);
  assert.equal((await runNamePass(t.env, night())).namesChanged, true);
  assert.equal((await runNamePass(t.env, night())).namesChanged, false, "and then nothing changed again");
  assert.equal(Number((await q<{ rounds: number }>(`SELECT rounds FROM name_pass_run`))[0].rounds), 7);
});

test("a mind with nothing to match by reads nothing, and the first name it gets starts the pass", async () => {
  await anchoredSelf();
  await q(`INSERT INTO journals (entry_date, content) VALUES ('2026-11-01', 'Tova was here.')`);
  const none = await runNamePass(t.env);
  assert.deepEqual([none.off, none.rows, none.written], [false, 0, 0]);
  await q(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person')`);
  const some = await runNamePass(t.env, new Date(Date.now() + 86_400_000));
  assert.deepEqual([some.rows, some.written], [1, 1]);
});

test("a mind with no self anchor does not run the pass: its own name would be linked everywhere", async () => {
  await seed();
  await q(`DELETE FROM mind_self`);
  const r = await runNamePass(t.env);
  assert.deepEqual([r.off, r.reason, r.rows, r.written], [true, "no-self", 0, 0]);
  assert.equal((await q(`SELECT 1 FROM memory_entities`)).length, 0);
  assert.equal((await q(`SELECT 1 FROM name_pass_run`)).length, 0, "nothing is kept either");
  // By night in a tick: the pass is recorded with no count, and the line says why (a count-free reason; no name, no text).
  const lines: string[] = [];
  const log = console.log;
  console.log = (l: unknown) => { lines.push(String(l)); };
  try { await processSubconscious(t.env); } finally { console.log = log; }
  assert.ok(lines.some((l) => l.includes("Name pass: not run, no self is anchored")));
  assert.deepEqual(await q(`SELECT ok, n FROM night_log WHERE pass = 'Name pass'`), [{ ok: true, n: null }]);
  assert.equal((await q(`SELECT 1 FROM memory_entities`)).length, 0);
  // Anchor one, and it runs.
  await q(`INSERT INTO mind_self (entity_id, anchored_by) SELECT id, 'test' FROM entities WHERE name = 'Odessa'`);
  assert.equal((await runNamePass(t.env)).written, EVERYTHING.length);
});

test("a name change every day does not starve the new rows: they are read first each night, the rescan lap takes what is left and finishes", async () => {
  await anchoredSelf();
  const tova = await num(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person') RETURNING id`);
  await t.db.exec(`INSERT INTO journals (entry_date, content) SELECT '2026-11-01', 'Tova, old entry ' || g FROM generate_series(1, 12) g`);
  const cap = { perNight: 5, batch: 2 };
  let day = 0;
  const night = (): Date => new Date(Date.now() + 86_400_000 * day++);
  // The first nights: the forward walk reads all twelve (5, 5, 2).
  const reads = [(await runNamePass(t.env, night(), cap)).rows, (await runNamePass(t.env, night(), cap)).rows, (await runNamePass(t.env, night(), cap)).rows];
  assert.deepEqual(reads, [5, 5, 2]);

  // Every night a name changes (a new alias for Tova) and two new rows arrive. The new rows are always read, and always linked, that night.
  let lastLapAfter: string | null = null;
  let sawPending = false;
  for (let i = 1; i <= 4; i++) {
    await q(`INSERT INTO entity_aliases (name, entity_id, made_by) VALUES ($1, $2, 'self:alias')`, [`Tovaanna${i}`, tova]);
    await t.db.exec(`INSERT INTO journals (entry_date, content) VALUES ('2026-11-09', 'Tova, new entry ${i}a'), ('2026-11-09', 'Tova, new entry ${i}b')`);
    const r = await runNamePass(t.env, night(), cap);
    assert.equal(r.forwardRows, 2, `night ${i}: both new rows were read first`);
    assert.ok(r.lapRows <= 3, "the lap has what is left of the cap");
    assert.ok(r.rows <= 5);
    const linkedNew = await q(`SELECT 1 FROM memory_entities WHERE mem_table = 'journals' AND mem_id IN (SELECT id::text FROM journals WHERE content LIKE $1)`, [`%new entry ${i}%`]);
    assert.equal(linkedNew.length, 2, `night ${i}: the new rows are linked that night`);
    assert.equal(r.lapActive, true, "a lap is in progress");
    const lap = (await q<{ lap_after: string | null }>(`SELECT lap_after FROM name_pass_cursor WHERE mem_table = 'journals'`))[0].lap_after;
    if (lastLapAfter !== null && lap !== null) assert.ok(Number(lap) >= Number(lastLapAfter), "another change did not restart the lap: it only goes on");
    lastLapAfter = lap ?? lastLapAfter;
    const state = (await q<{ lap_pending: boolean }>(`SELECT lap_pending FROM name_pass_run`))[0];
    if (i > 1 && state.lap_pending) sawPending = true;
  }
  assert.equal(sawPending, true, "a change during a lap marked one more lap as needed");

  // One more change, and an old row that names it: the lap in progress is not restarted, and reads the old row with the names as they are.
  await q(`UPDATE journals SET content = content || ' Zenobia was there.' WHERE id = 2`);
  await q(`INSERT INTO entities (name, entity_type) VALUES ('Zenobia', 'person')`);
  // The names stop changing: the lap (and the one that was marked) finish, with the new thing found in the old row.
  let guard = 0;
  let r = await runNamePass(t.env, night(), cap);
  while ((r.lapActive || r.rows > 0) && guard++ < 40) r = await runNamePass(t.env, night(), cap);
  assert.equal(r.lapActive, false, "the laps finished");
  assert.ok((await linked()).includes("journals#2:Zenobia"), "an old row now links the name that came after it");
  const done = (await q<{ lap_active: boolean; lap_pending: boolean }>(`SELECT lap_active, lap_pending FROM name_pass_run`))[0];
  assert.deepEqual([done.lap_active, done.lap_pending], [false, false]);
  // The forward cursor was never reset: it is at the end.
  assert.deepEqual(await q(`SELECT after_key, lap_after, lap_until FROM name_pass_cursor WHERE mem_table = 'journals'`), [{ after_key: "20", lap_after: null, lap_until: null }]);
});

test("the dry run says a rescan lap is in progress", async () => {
  await seed();
  await runNamePass(t.env, new Date(), { perNight: 3, batch: 3 });
  await q(`INSERT INTO entities (name, entity_type) VALUES ('Tobias', 'person')`);
  const r = await runNamePass(t.env, new Date(Date.now() + 86_400_000), { perNight: 1, batch: 1 });
  assert.equal(r.lapActive, true);
  const out = await (await resolveTool(t.env, "graph_look"))!(t.env, { mode: "walk", view: "names" });
  assert.match(out, /A rescan lap is in progress/);
});

test("threads and tensions are read in their own exact order: a row made later with a smaller id is not skipped", async () => {
  await seed();
  await t.db.exec(`DELETE FROM threads; DELETE FROM tensions`);
  const thread = (id: string, at: string, text: string) => q(`INSERT INTO threads (id, thread_type, content, created_at) VALUES ($1, 'intention', $2, $3)`, [id, text, at]);
  await thread("zz-100-aaa", "2026-11-01 10:00:00.000001+00", "Write to Tova");
  const first = await runNamePass(t.env, new Date(), { batch: 1 });
  assert.ok(first.rows >= 1);
  assert.ok((await linked()).includes("threads#zz-100-aaa:Tova"));
  // Made a moment later, with an id that sorts before the cursor's: an id-ordered cursor would never reach it.
  await thread("aa-200-bbb", "2026-11-01 10:00:00.000002+00", "Call Sorrel");
  // And one in the very same instant as the cursor's row, with a bigger id.
  await thread("zz-300-ccc", "2026-11-01 10:00:00.000001+00", "Ask Tova and Sorrel");
  await q(`INSERT INTO entity_aliases (name, entity_id, made_by) VALUES ('Mazza', (SELECT id FROM entities WHERE name = 'Tova'), 'self:alias')`);
  await runNamePass(t.env, new Date(Date.now() + 86_400_000), { batch: 1 });
  const got = (await linked()).filter((l) => l.startsWith("threads#"));
  assert.deepEqual(got, ["threads#aa-200-bbb:Sorrel", "threads#zz-100-aaa:Tova", "threads#zz-300-ccc:Sorrel", "threads#zz-300-ccc:Tova"]);
  // The cursor is the exact place: created_at and id.
  const key = (await q<{ after_key: string }>(`SELECT after_key FROM name_pass_cursor WHERE mem_table = 'threads'`))[0].after_key;
  assert.match(key, /^2026-11-01 10:00:00\.000002\+00\|aa-200-bbb$/);
});

test("people are mentions only: whatever the type of the person, the pass never writes an about row, and the mind's own about row stays", async () => {
  await anchoredSelf();
  await q(`DELETE FROM people`);
  const people:Array<[string, string]> = [["Tamsin", "person"], ["Orrin", "peer_ai"], ["Bryn", "concept"]];
  const ids = new Map<string, number>();
  for (const [name, type] of people) ids.set(name, await num(`INSERT INTO entities (name, entity_type) VALUES ($1, $2) RETURNING id`, [name, type]));
  // Bryn is a person by its row in `people`, as people were always read, whatever its type says.
  await q(`INSERT INTO people (id, name, kind) VALUES ($1, 'Bryn', 'person')`, [ids.get("Bryn")]);
  await q(`INSERT INTO journals (entry_date, content) VALUES ('2026-11-01', 'Tamsin, Orrin and Bryn came for tea.'), ('2026-11-02', 'Tamsin again.')`);
  // The mind's own about row on journal 2: the pass leaves it be and writes no mention beside it.
  await q(`INSERT INTO memory_entities (mem_table, mem_id, entity_id, role, weight, status, known_as, written_by, resolved_at)
           VALUES ('journals', '2', $1, 'about', 1, 'confirmed', 'lived', 'self', NOW())`, [ids.get("Tamsin")]);
  const r = await runNamePass(t.env);
  assert.equal(r.written, 3, "Tamsin, Orrin and Bryn in journal 1; Tamsin in journal 2 was the mind's already");
  const rows = await q<{ mem_id: string; name: string; role: string; written_by: string }>(
    `SELECT me.mem_id, e.name, me.role, me.written_by FROM memory_entities me JOIN entities e ON e.id = me.entity_id ORDER BY me.mem_id, e.name`);
  assert.equal(rows.length, 4);
  for (const row of rows.filter((x) => x.written_by === "daemon:names")) assert.equal(row.role, "mentions", `${row.name} is a mention`);
  assert.deepEqual(rows.filter((x) => x.role === "about").map((x) => `${x.mem_id}:${x.name}:${x.written_by}`), ["2:Tamsin:self"]);
});
