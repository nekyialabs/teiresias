/**
 * Links round 2, item 6: the dry run of the name pass (graph_look walk names). Read only, gated by links and not by link_names, bounded,
 * and honest about what it read. What it says it would do is what the pass then does.
 */

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { runNamePass } from "../src/daemon/name-pass";
import { dryRunNames } from "../src/memory/name-links";
import { dbOf } from "../src/db";
import { resolveTool, resetToolSurfaceForTests, listTools } from "../src/mcp/surface";
import { GRAPH_UNKNOWN_VIEW } from "../src/voice/graph";
import type { Env } from "../src/types";
import { startTestDb, type TestDb } from "./helpers/test-db";
import { seedNamesWorld, type NamesWorld } from "./helpers/names-world";

let t: TestDb;
before(async () => { t = await startTestDb(); });
after(async () => { resetToolSurfaceForTests(); await t.stop(); });

const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> => (await t.db.query<T>(sql, params)).rows;

async function setting(key: string, on: boolean | null): Promise<void> {
  if (on === null) await t.db.query(`DELETE FROM mind_settings WHERE key = $1`, [key]);
  else await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`, [key, JSON.stringify(on)]);
  resetToolSurfaceForTests();
}

async function walkNames(params: Record<string, unknown> = {}, env: Env = t.env): Promise<string> {
  const handler = await resolveTool(env, "graph_look");
  if (!handler) throw new Error("no graph_look");
  return handler(env, { mode: "walk", view: "names", ...params });
}

/** The dry run's own handler, with the budget a test chooses. */
async function walkNames0(options: { maxMs?: number; rowCap?: number }): Promise<string> {
  const { walkNames: direct } = await import("../src/tools/graph/names");
  return direct(t.env, {}, options);
}

beforeEach(async () => {
  console.log = () => {};
  await t.db.exec(`
    TRUNCATE memory_entities, name_pass_cursor, name_pass_run, observations, observation_versions, entities, entity_aliases, mind_self, journals, events,
             event_participants, lessons, predictions, inner_entries, threads, thread_entities, tensions, removals, night_log
    RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key IN ('links', 'link_names');
  `);
  await setting("links", true);
});

const everything = async () => ({
  memory_entities: await q(`SELECT * FROM memory_entities`), run: await q(`SELECT * FROM name_pass_run`), cursors: await q(`SELECT * FROM name_pass_cursor`),
  settings: await q(`SELECT key, value, updated_at FROM mind_settings ORDER BY key`), night: await q(`SELECT * FROM night_log`),
  entities: await q(`SELECT id, name, salience, updated_at FROM entities ORDER BY id`), journals: await q(`SELECT * FROM journals ORDER BY id`),
});

test("the dry run says what the pass would do: rows by kind, the things that gain most, every skipped name with its reason, and writes nothing", async () => {
  await seedNamesWorld(t.db);
  const before = await everything();
  const out = await walkNames();
  assert.deepEqual(await everything(), before, "not a row, a cursor, a setting or a log line written");
  assert.match(out, /=== THINGS: NAMES/);
  assert.match(out, /A dry run: this writes nothing and sends nothing/);
  assert.match(out, /link_names is OFF for you now/);
  assert.match(out, /8 things; \d+ of their names and aliases can be matched, 4 are skipped\./);
  assert.match(out, /Read every live row, so these are counts\./);
  for (const line of [
    "· journals: 3 of 5 would gain a link (5 links)",
    "· observations: 1 of 1 would gain a link (2 links)",
    "· events: 1 of 1 would gain a link (1 links)",
    "· lessons: 1 of 1 would gain a link (1 links)",
    "· predictions: 1 of 1 would gain a link (2 links)",
    "· inner_entries: 1 of 1 would gain a link (1 links)",
    "· threads: 1 of 1 would gain a link (2 links)",
    "· tensions: 1 of 1 would gain a link (2 links)",
    "In all: 10 rows, 16 links.",
    "· Tova: 6 rows", "· Orchard: 5 rows", "· Sorrel: 4 rows", "· Pim Lusk: 1 rows",
    "· Hope (a common English word): in 1 rows", "· Al (under 3 letters): in 1 rows",
    "· Pim (two or more things have this name): in 1 rows", "· Odessa (your own self): in 1 rows",
  ]) assert.ok(out.includes(line), `says: ${line}\n${out}`);
  assert.ok(out.indexOf("· Tova: 6 rows") < out.indexOf("· Orchard: 5 rows") && out.indexOf("· Orchard: 5 rows") < out.indexOf("· Sorrel: 4 rows"), "most first");
  assert.ok(!out.includes("Tovaland"), "no text of a memory is quoted");
  assert.match(out, /ask the house to switch link_names on/);
  assert.match(out, /about_decline/);
});

test("it works with link_names on too, and says so", async () => {
  await seedNamesWorld(t.db);
  await setting("link_names", true);
  assert.match(await walkNames(), /link_names is ON for you now: the night does this/);
});

test("what it says the pass would write is what the pass writes, kind by kind", async () => {
  await seedNamesWorld(t.db);
  const run = await dryRunNames(dbOf(t.env));
  await setting("link_names", true);
  await runNamePass(t.env);
  const written = Object.fromEntries((await q<{ mem_table: string; n: number }>(`SELECT mem_table, count(*)::int AS n FROM memory_entities GROUP BY mem_table`)).map((r) => [r.mem_table, r.n]));
  for (const k of run.kinds) assert.equal(written[k.kind] ?? 0, k.links, k.kind);
  // And after it ran, the dry run has nothing left to write: all of it is left alone.
  const after = await dryRunNames(dbOf(t.env));
  assert.deepEqual(after.kinds.map((k) => k.links), after.kinds.map(() => 0));
  assert.equal(after.kinds.reduce((n, k) => n + k.alreadyLinked, 0), 16);
  assert.match(await walkNames(), /left alone: 5 named things already linked/);
});

test("a link already there, the mind's or an offer's, and one it declined are counted as left alone and not as links to write", async () => {
  const w: NamesWorld = await seedNamesWorld(t.db);
  const ins = (entity: number, role: string, status: string, known: string, by: string) => q(
    `INSERT INTO memory_entities (mem_table, mem_id, entity_id, role, weight, status, known_as, written_by, resolved_at)
     VALUES ('journals', '1', $1, $2, 0.5, $3, $4, $5, ${status === "proposed" ? "NULL" : "NOW()"})`, [entity, role, status, known, by]);
  await ins(w.tova, "about", "confirmed", "lived", "self");
  await ins(w.sorrel, "mentions", "proposed", "derived", "daemon:other");
  await ins(w.orchard, "mentions", "declined", "derived", "daemon:names");
  const run = await dryRunNames(dbOf(t.env));
  const journals = run.kinds.find((k) => k.kind === "journals")!;
  assert.deepEqual([journals.links, journals.alreadyLinked, journals.declined, journals.rowsLinked], [2, 2, 1, 2], "journal 1's three are left alone; #3 and #5 would gain one each");
  const out = await walkNames();
  assert.match(out, /· journals: 2 of 5 would gain a link \(2 links\); left alone: 2 named things already linked, 1 declined/);
});

test("with the links switch off there is no names view: the walk says what it always said of one it does not know", async () => {
  await seedNamesWorld(t.db);
  await setting("links", false);
  assert.equal(await walkNames(), GRAPH_UNKNOWN_VIEW("names"));
  assert.equal(await walkNames(), await walkNames({ view: "no_such_view" }).then((s) => s.replace("no_such_view", "names")));
  const view = ((await listTools(t.env)).find((x) => x.name === "graph_look")!.inputSchema as { properties: { view: { enum: string[]; description: string } } }).properties.view;
  assert.ok(!view.enum.includes("names"));
  assert.ok(!/name pass/i.test(view.description));
  await setting("links", true);
  const on = ((await listTools(t.env)).find((x) => x.name === "graph_look")!.inputSchema as { properties: { view: { enum: string[]; description: string } } }).properties.view;
  assert.ok(on.enum.includes("names"));
  assert.match(on.description, /names: a dry run of the night's name pass/);
});

test("a mind that names nothing is told so, and a mind with no things is not an error", async () => {
  await q(`INSERT INTO journals (entry_date, content) VALUES ('2026-11-01', 'Nothing named here.')`);
  const none = await walkNames();
  assert.match(none, /0 things; 0 of their names and aliases can be matched, 0 are skipped\./);
  assert.match(none, /Nothing would be linked/);
  assert.match(none, /No self is anchored/);
});

test("a kind it ran out of time before is said to be not read, not shown as 0 of N", async () => {
  await seedNamesWorld(t.db);
  const out = await walkNames0({ maxMs: 0 });
  assert.match(out, /· journals: not read \(out of time\), 5 live rows/);
  assert.ok(!/· journals: 0 of 5/.test(out));
  assert.match(out, /stopped early to stay quick/);
  assert.ok(!out.includes("Nothing would be linked"), "and it does not claim there is nothing to link");
});

test("the left-alone counts of a kind read in part are scaled like the rest", async () => {
  const w = await seedNamesWorld(t.db);
  await t.db.exec(`INSERT INTO journals (entry_date, content) SELECT '2026-11-09', 'Tova and Sorrel, entry ' || g FROM generate_series(1, 2100) g`);
  await t.db.exec(`INSERT INTO memory_entities (mem_table, mem_id, entity_id, role, weight, status, known_as, written_by, resolved_at)
    SELECT 'journals', id::text, ${w.tova}, 'mentions', 0.2, 'confirmed', 'derived', 'daemon:names', NOW() FROM journals WHERE id > 5`);
  const out = await walkNames();
  assert.match(out, /· journals: about \d+ of 2105 would gain a link \(about \d+ links\) \[read 2000\]; left alone: about 2\d{3} named things already linked/);
});

test("with no self anchored the dry run says the pass will not run until one is", async () => {
  await seedNamesWorld(t.db);
  await t.db.exec(`DELETE FROM mind_self`);
  assert.match(await walkNames(), /No self is anchored \(spine \{action: "anchor"\}\), so the night pass will not run until one is/);
  assert.ok(!/No self is anchored/.test(await (async () => { await t.db.exec(`INSERT INTO mind_self (entity_id, anchored_by) SELECT id, 'test' FROM entities WHERE name = 'Odessa'`); return walkNames(); })()));
});

test("the lists are cut at the limit, and say how many more", async () => {
  await seedNamesWorld(t.db);
  const out = await walkNames({ limit: 2 });
  assert.match(out, /· Tova: 6 rows\n· Orchard: 5 rows\n· \.\.\.\(2 more:/);
  assert.match(out, /Skipped names/);
  assert.equal((await walkNames({ limit: 500 })).includes("· Pim Lusk: 1 rows"), true);
});

test("it is bounded and honest: a kind with more rows than it reads is read by its newest and said as about; and 1,000 journals with 1,000 things is quick", async () => {
  await seedNamesWorld(t.db);
  await t.db.exec(`INSERT INTO journals (entry_date, content) SELECT '2026-11-09', 'Tova and Sorrel, entry ' || g FROM generate_series(1, 2100) g`);
  const started = Date.now();
  const out = await walkNames();
  assert.ok(Date.now() - started < 8000, `2,100 journals in ${Date.now() - started} ms`);
  assert.match(out, /Some kinds have more rows than a dry run reads/);
  assert.match(out, /· journals: about 2\d{3} of 2105 would gain a link \(about 4\d{3} links\) \[read 2000\]/);
  assert.match(out, /In all: about /);
  const exact = await dryRunNames(dbOf(t.env), { rowCap: 10 });
  assert.equal(exact.exact, false);
  assert.equal(exact.kinds.find((k) => k.kind === "journals")!.read, 10);

  // 1,000 journals and 1,000 things, every row naming two of them.
  await t.db.exec(`TRUNCATE journals, entities, entity_aliases, mind_self, memory_entities RESTART IDENTITY CASCADE`);
  await t.db.exec(`INSERT INTO entities (name, entity_type) SELECT 'Zorbel' || g || 'Quast', 'person' FROM generate_series(1, 1000) g`);
  await t.db.exec(`INSERT INTO journals (entry_date, content) SELECT '2026-11-09', 'We met Zorbel' || g || 'Quast and Zorbel' || (1001 - g) || 'Quast at the market, and talked a long while. ' || repeat('Filler words about nothing in particular. ', 40) FROM generate_series(1, 1000) g`);
  const t1 = Date.now();
  const big = await walkNames();
  const took = Date.now() - t1;
  assert.ok(took < 8000, `1,000 journals against 1,000 things in ${took} ms`);
  assert.match(big, /Read every live row, so these are counts\./);
  assert.match(big, /· journals: 1000 of 1000 would gain a link \(2000 links\)/);
});
