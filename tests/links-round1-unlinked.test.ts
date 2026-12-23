/**
 * Links round 1, items 1 to 5: what is on no thing and what is woven to no other memory (graph_look walk orphans, unwoven; one number
 * "unlinked" until it was split in two, 25 Nov 2026), the offers waiting for an answer (walk proposed and ritual_tend's About offers),
 * the Sky screen, mind_health's Linked line and orient's beneath line. Both definitions are held here once, over rows that are and
 * are not; a mind with the links switch off sees none of it.
 */

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { resolveTool, resetToolSurfaceForTests, listTools } from "../src/mcp/surface";
import { putAbout } from "../src/memory/memory-entities";
import { withTx } from "../src/memory/tx";
import { linkCounts, linkCountsPerKind, linkRows, linkViewOf, ORPHAN_KINDS, UNWOVEN_KINDS } from "../src/memory/unlinked";
import { UNLINKED_KINDS } from "../src/shared/constants";
import { skyView } from "../src/http/screens/sky";
import { screenCtx } from "../src/http/screens/common";
import { handleMindOrient, previewOrient } from "../src/tools/ritual/orient";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { dbOf } from "../src/db";
import { GRAPH_UNKNOWN_VIEW } from "../src/voice/graph";
import { ORIENT_BENEATH_FROM, ORIENT_BENEATH_FROM_LINKS } from "../src/voice/orient";
import type { Env } from "../src/types";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
let restoreEmbedder: () => void;

before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
  restoreEmbedder = setEmbedderForTests(async () => Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));
});

after(async () => {
  restoreEmbedder();
  resetToolSurfaceForTests();
  await t.stop();
});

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

const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> => (await t.db.query<T>(sql, params)).rows;
const id = async (sql: string, params: unknown[] = []): Promise<number> => Number((await q<{ id: number | string }>(sql, params))[0].id);

async function entity(name: string, type = "person"): Promise<number> {
  return id(`INSERT INTO entities (name, entity_type) VALUES ($1, $2) RETURNING id`, [name, type]);
}
async function about(table: string, memId: number | string, entityId: number, over: { status?: string; role?: string; weight?: number } = {}): Promise<void> {
  const status = over.status ?? "confirmed";
  await t.db.query(
    `INSERT INTO memory_entities (mem_table, mem_id, entity_id, role, weight, status, written_by, resolved_at) VALUES ($1, $2, $3, $4, $5, $6, 'self', ${status === "proposed" ? "NULL" : "NOW()"})`,
    [table, String(memId), entityId, over.role ?? "about", over.weight ?? 1, status]);
}
/** A link between two memories: the mind's confirmed one, or the daemon's offer (proposed), or its shadow. */
async function mlink(from: [string, number], to: [string, number], kind: "confirmed" | "proposed" | "shadow" = "confirmed"): Promise<void> {
  const daemon = kind !== "confirmed";
  await t.db.query(
    `INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, status, known_as, written_by, judgment, shadow)
     VALUES ($1, $2, $3, $4, 'history', $5, $6, $7, $8, $9)`,
    [from[0], String(from[1]), to[0], String(to[1]), daemon ? "proposed" : "confirmed", daemon ? "derived" : "lived", daemon ? "daemon:nightlinks" : "self", daemon ? "they read alike" : null, kind === "shadow"]);
}

beforeEach(async () => {
  console.log = () => {};
  await t.db.exec(`
    TRUNCATE memory_entities, memory_links, observations, observation_versions, entities, journals, events, event_participants, identity, compass,
             compass_provenance, self_changes, mind_self, threads, thread_entities, tensions, inner_entries, relational_state,
             affect, daemon_proposals, co_surfacing, relations, embeddings, removals, lessons, predictions, entity_aliases, landings
    RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key IN ('links', 'lessons', 'forgetting');
  `);
  await switchOn("links");
});

/**
 * One mind with every kind in both states. Ids run from 1 in each table.
 *   things        Sorrel, Tova (a relation), Shed (a memory is about it), Lone and Quiet (alone; Quiet has only a declined row),
 *                 Gone (alone but in the archive: not counted)
 *   journals      1 bare, 2 about Shed, 3 declined about Quiet, 4 confirmed link to observation 1, 5 a proposed link only,
 *                 6 a shadow link only, 7 a proposed about row (waiting)
 *   observations  1 linked (from journal 4), 2 bare, 3 archived, 4 superseded, 5 a proposed link only
 *   lessons       1 bare, 2 evidence, 3 about, 4 retired, 5 declined about only
 *   events        1 bare, 2 a participant, 3 a place, 4 about, 5 archived
 *   wants         1 bare, 2 about, 3 archived       predictions  1 bare, 2 about
 */
async function seed(): Promise<{ sorrel: number; tova: number; shed: number; lone: number; quiet: number }> {
  const sorrel = await entity("Sorrel");
  const tova = await entity("Tova");
  const shed = await entity("Shed", "place");
  const lone = await entity("Lone", "concept");
  const quiet = await entity("Quiet", "concept");
  const gone = await entity("Gone", "concept");
  await t.db.query(`UPDATE entities SET salience = 'archive' WHERE id = $1`, [gone]);
  assert.match(await call("mind_write", { type: "relation", from_entity: "Sorrel", to_entity: "Tova", relation_type: "knows" }), /Relation made/);

  for (let i = 1; i <= 7; i++) await q(`INSERT INTO journals (entry_date, content) VALUES ('2026-11-0${i}', $1)`, [`Journal number ${i}, written on a day.`]);
  await about("journals", 2, shed);
  await about("journals", 3, quiet, { status: "declined" });
  await about("journals", 7, tova, { status: "proposed", role: "mentions", weight: 0.2 });

  for (let i = 1; i <= 5; i++) await q(`INSERT INTO observations (entity_id, content) VALUES ($1, $2)`, [sorrel, `Observation ${i}, a fact.`]);
  await t.db.query(`UPDATE observations SET archived_at = NOW() WHERE id = 3`);
  await t.db.query(`UPDATE observations SET superseded_by = 1, valid_until = NOW() WHERE id = 4`);
  await mlink(["journals", 4], ["observations", 1]);
  await mlink(["journals", 5], ["observations", 2], "proposed");
  await mlink(["journals", 6], ["observations", 5], "shadow");
  await mlink(["observations", 5], ["observations", 2], "proposed");

  await q(`INSERT INTO lessons (text, cue_text, evidence, source, known_as, written_by) VALUES ('l1', 'l1', '[]', 'self', 'inferred', 'self')`);
  await q(`INSERT INTO lessons (text, cue_text, evidence, source, known_as, written_by) VALUES ('l2', 'l2', '[{"t":"observations","id":1}]', 'self', 'inferred', 'self')`);
  await q(`INSERT INTO lessons (text, cue_text, evidence, source, known_as, written_by) VALUES ('l3', 'l3', '[]', 'self', 'inferred', 'self')`);
  await q(`INSERT INTO lessons (text, cue_text, evidence, source, known_as, written_by, status) VALUES ('l4', 'l4', '[]', 'self', 'inferred', 'self', 'retired')`);
  await q(`INSERT INTO lessons (text, cue_text, evidence, source, known_as, written_by) VALUES ('l5', 'l5', '[]', 'self', 'inferred', 'self')`);
  await about("lessons", 3, sorrel);
  await about("lessons", 5, sorrel, { status: "declined" });

  for (let i = 1; i <= 5; i++) await q(`INSERT INTO events (title, known_as, written_by) VALUES ($1, 'lived', 'self')`, [`Event ${i}`]);
  await t.db.query(`INSERT INTO event_participants (event_id, entity_id, role) VALUES (2, $1, 'with')`, [sorrel]);
  await t.db.query(`UPDATE events SET place_entity_id = $1 WHERE id = 3`, [shed]);
  await about("events", 4, tova);
  await t.db.query(`UPDATE events SET archived_at = NOW() WHERE id = 5`);

  for (let i = 1; i <= 3; i++) await q(`INSERT INTO inner_entries (kind, body) VALUES ('quiet_want', $1)`, [`Want ${i}`]);
  await about("inner_entries", 2, sorrel);
  await t.db.query(`UPDATE inner_entries SET archived_at = NOW() WHERE id = 3`);

  await q(`INSERT INTO predictions (claim) VALUES ('Prediction 1')`);
  await q(`INSERT INTO predictions (claim) VALUES ('Prediction 2')`);
  await about("predictions", 2, tova);
  return { sorrel, tova, shed, lone, quiet };
}

/** [count, total] by kind, for the view's own count. */
const asObject = (counts: Awaited<ReturnType<typeof linkCounts>>, view: "orphans" | "unwoven" = "orphans"): Record<string, [number, number]> =>
  Object.fromEntries(counts.map((c) => [c.kind, [view === "orphans" ? c.orphans : c.unwoven, c.total]]));

// ---------------------------------------------------------------------------
// Item 1: the definitions
// ---------------------------------------------------------------------------

test("on no thing, by kind: every definition over rows that are and are not", async () => {
  await seed();
  const counts = asObject(await linkCounts(dbOf(t.env)));
  for (const k of ORPHAN_KINDS) assert.ok(counts[k], k);
  assert.deepEqual(Object.fromEntries(ORPHAN_KINDS.map((k) => [k, counts[k]])), {
    journals: [5, 7],       // 1 bare, 3 declined only, 4 and 5 and 6 (a link or a proposed link or a shadow is no thing); 7 has an offer waiting, 2 is about Shed
    lessons: [3, 4],        // 1 bare, 2 (evidence is no thing), 5 declined only; the retired one is not live; 3 has an about
    events: [1, 4],         // 1 bare; the archived one is not live
    things: [2, 5],         // Lone and Quiet (a declined row is not a link); Gone is in the archive
    wants: [1, 2],          // 1 bare; 3 archived
    predictions: [1, 2],
  });
  assert.deepEqual(counts.observations, [0, 3], "an observation is never on no thing: every one sits on a thing (3 are live)");
});

test("woven to no other memory, by kind: the confirmed link test over every kind memory_links holds", async () => {
  await seed();
  const counts = asObject(await linkCounts(dbOf(t.env)), "unwoven");
  assert.deepEqual(Object.fromEntries(UNWOVEN_KINDS.map((k) => [k, counts[k]])), {
    journals: [6, 7],       // all but 4 (a confirmed link to observation 1): 5 has a proposed link only, 6 a shadow only, 2 and 7 have a thing but no link
    lessons: [3, 4],        // 1, 3 and 5; 2 stands on evidence, which is woven; the retired one is not live
    events: [4, 4],         // none has a link
    observations: [2, 3],   // 2 and 5 (a proposed link is not a link); 1 is linked, 3 is archived, 4 superseded
    wants: [2, 2],          // 3 is archived
    predictions: [2, 2],
  });
  assert.deepEqual(counts.things, [0, 5], "things are not memories: memory_links does not hold them, so none is counted");
  assert.deepEqual([...UNWOVEN_KINDS], ["journals", "lessons", "events", "observations", "wants", "predictions"]);
  assert.deepEqual([...ORPHAN_KINDS], ["journals", "lessons", "events", "things", "wants", "predictions"]);
});

test("observations are never on no thing: not with no about row, no link, no confirmed anything", async () => {
  await seed();
  const stray = await entity("Stray", "concept");
  await q(`INSERT INTO observations (entity_id, content) VALUES ($1, 'Bare, on a thing no memory is about.')`, [stray]);
  const counts = await linkCounts(dbOf(t.env));
  assert.equal(counts.find((c) => c.kind === "observations")!.orphans, 0);
  assert.equal(counts.find((c) => c.kind === "observations")!.unwoven, 3, "it is unwoven, which is the slow count");
  assert.deepEqual((await linkRows(dbOf(t.env), { view: "orphans", kind: "observations", limit: 50 })).rows, []);
  assert.ok((await linkRows(dbOf(t.env), { view: "orphans", limit: 50 })).rows.every((r) => r.kind !== "observations"));
  const out = await call("graph_look", { mode: "walk", view: "orphans", kind: "observations" });
  assert.match(out, /observations are never filed under no thing: every observation sits on a thing/);
  assert.doesNotMatch(out, /· observations:/, "the count lines do not list observations");
  assert.doesNotMatch(await call("graph_look", { mode: "walk", view: "orphans" }), /observation #/);
});

test("a declined about row is not a thing, and an archived or superseded row is not counted", async () => {
  await seed();
  const db = dbOf(t.env);
  const orphan = async (kind: "journals" | "lessons" | "things") => (await linkRows(db, { view: "orphans", kind, limit: 50 })).rows;
  assert.deepEqual((await orphan("journals")).map((r) => Number(r.id)), [6, 5, 4, 3, 1], "journal 3 has only a declined row; 7 an offer that waits is not here; 2 is about Shed");
  assert.deepEqual((await orphan("lessons")).map((r) => Number(r.id)), [5, 2, 1], "the retired lesson is not listed; the one with a declined row is");
  assert.deepEqual((await orphan("things")).map((r) => r.words).sort(), ["Lone (concept)", "Quiet (concept)"]);
  const unwoven = async (kind: "journals" | "observations") => (await linkRows(db, { view: "unwoven", kind, limit: 50 })).rows.map((r) => Number(r.id));
  assert.deepEqual(await unwoven("journals"), [7, 6, 5, 3, 2, 1], "a proposed link and a shadow link are not links; 4 is linked");
  assert.deepEqual(await unwoven("observations"), [5, 2], "the archived (3) and the superseded (4) are not listed");
});

test("an about row takes a row off on no thing; the first confirmed link takes it off woven to no other memory; neither does the other's work", async () => {
  const { lone } = await seed();
  assert.equal(asObject(await linkCounts(dbOf(t.env))).things[0], 2);
  await about("journals", 1, lone);
  const counts = await linkCounts(dbOf(t.env));
  assert.deepEqual(asObject(counts).things, [1, 5]);
  assert.deepEqual(asObject(counts).journals, [4, 7]);
  assert.deepEqual(asObject(counts, "unwoven").journals, [6, 7], "an about row is not a link to a memory");
  await mlink(["journals", 3], ["observations", 2]);
  const after = await linkCounts(dbOf(t.env));
  assert.deepEqual(asObject(after).journals, [4, 7], "a link to a memory is not a thing: journal 3 is still on no thing");
  assert.deepEqual(asObject(after, "unwoven").journals, [5, 7]);
});

test("walk orphans: counts first, then a page with the exact call to put each on a thing", async () => {
  await seed();
  const out = await call("graph_look", { mode: "walk", view: "orphans" });
  const lines = out.split("\n");
  assert.equal(lines[0], "=== THINGS: FILED UNDER NO THING (13 in all) ===");
  const counted = lines.filter((l) => l.startsWith("· "));
  assert.deepEqual(counted, [
    "· journals: 5 of 7", "· lessons: 3 of 4", "· events: 1 of 4", "· things: 2 of 5", "· wants: 1 of 2", "· predictions: 1 of 2",
  ]);
  assert.ok(out.indexOf("· predictions: 1 of 2") < out.indexOf("all kinds, newest first, 1 to 10 of 13:"), "counts come before the page");
  assert.match(out, /journal #6 · 2026-\d\d-\d\d · Journal number 6, written on a day\.\n  edit \{action: "about_add", t: "journals", id: 6, names: \["<thing>"\]\}/);
  assert.match(await call("graph_look", { mode: "walk", view: "orphans", kind: "things" }), /thing #\d+ · .* · Lone \(concept\)\n  edit \{action: "relate", from_entity: "Lone", to_entity: "<other thing>", relation_type: "<how>"\}/);
  assert.match(out, /want #1 · .*\n  edit \{action: "about_add", t: "inner_entries", id: 1, names: \["<thing>"\]\}/);
  assert.match(out, /prediction #1 · .*\n  edit \{action: "about_add", t: "predictions", id: 1, names: \["<thing>"\]\}/);
  assert.match(out, /3 more: search \{view: "thing", survey: "orphans", offset: 10\}/);
  assert.doesNotMatch(out, /Journal number 7|Observation/, "a row with an offer waiting, and every observation, are not shown");
});

test("walk unlinked is the older name for walk orphans: the same words, the same rows, and the pointer names the new view", async () => {
  await seed();
  assert.equal(linkViewOf("unlinked"), "orphans");
  assert.equal(linkViewOf("Orphans"), "orphans");
  assert.equal(linkViewOf("unwoven"), "unwoven");
  assert.equal(linkViewOf("proposed"), null);
  for (const params of [{}, { kind: "journals", limit: 2 }, { order: "oldest", offset: 3 }]) {
    assert.equal(await call("graph_look", { mode: "walk", view: "unlinked", ...params }), await call("graph_look", { mode: "walk", view: "orphans", ...params }));
  }
  assert.match(await call("graph_look", { mode: "walk", view: "unlinked" }), /^=== THINGS: FILED UNDER NO THING \(13 in all\) ===/);
  assert.match(await call("graph_look", { mode: "walk", view: "unlinked", kind: "journals", limit: 2 }), /survey: "orphans", kind: "journals", offset: 2\}/);
});

test("walk unwoven: counts first, then a page with the call to link each, and the thing beside each observation", async () => {
  await seed();
  const out = await call("graph_look", { mode: "walk", view: "unwoven", limit: 50 });
  const lines = out.split("\n");
  assert.equal(lines[0], "=== THINGS: WOVEN TO NO OTHER MEMORY (19 in all) ===");
  assert.deepEqual(lines.filter((l) => l.startsWith("· ")), [
    "· journals: 6 of 7", "· lessons: 3 of 4", "· events: 4 of 4", "· observations: 2 of 3", "· wants: 2 of 2", "· predictions: 2 of 2",
  ]);
  assert.match(out, /slow work, not an alarm/);
  assert.match(out, /observation #5 on Sorrel \(person\) · .* · Observation 5, a fact\.\n  edit \{action: "link", from: \{t: "observations", id: 5\}, to: \{t: "<kind of memory>", id: <its id>\}\}/);
  assert.match(out, /want #1 · .*\n  edit \{action: "link", from: \{t: "inner_entries", id: 1\}/);
  assert.match(out, /journal #6 · .*\n  edit \{action: "link", from: \{t: "journals", id: 6\}/);
  assert.match(await call("graph_look", { mode: "walk", view: "unwoven" }), /9 more: search \{view: "thing", survey: "unwoven", offset: 10\}/);
  assert.doesNotMatch(out, /Observation 1,|Observation 3,|Observation 4,/, "a linked, archived or superseded observation is not shown");
  const kinds = await call("graph_look", { mode: "walk", view: "unwoven", kind: "things" });
  assert.match(kinds, /things are not memories, so none is woven/);
  assert.doesNotMatch(kinds, /· things:/);
});

test("the thing an observation sits on is shown beside its words, in the same statement as the row", async () => {
  await seed();
  const shed = Number((await q<{ id: number }>(`SELECT id FROM entities WHERE name = 'Shed'`))[0].id);
  await q(`INSERT INTO observations (entity_id, content) VALUES ($1, 'Seen from the shed door.')`, [shed]);
  const page = await linkRows(dbOf(t.env), { view: "unwoven", kind: "observations", limit: 50 });
  assert.deepEqual(page.rows.map((r) => [r.id, r.thing]), [["6", { name: "Shed", type: "place" }], ["5", { name: "Sorrel", type: "person" }], ["2", { name: "Sorrel", type: "person" }]]);
  assert.equal((await linkRows(dbOf(t.env), { view: "unwoven", kind: "journals", limit: 5 })).rows[0].thing, null, "only an observation names a thing");
  const out = await call("graph_look", { mode: "walk", view: "unwoven", kind: "observations" });
  assert.match(out, /observation #6 on Shed \(place\) · .* · Seen from the shed door\./);
  assert.match(out, /observation #2 on Sorrel \(person\) · .* · Observation 2, a fact\./);
  // One statement for the page of observations: the name came with the row, not from a query for each.
  let statements = 0;
  const db = dbOf(t.env);
  const counting = new Proxy(db, {
    get(target, prop, receiver) {
      const v = Reflect.get(target, prop, receiver);
      return typeof v === "function" ? (...args: unknown[]) => { statements++; return (v as (...a: unknown[]) => unknown).apply(target, args); } : v;
    },
  });
  await linkRows(counting, { view: "unwoven", kind: "observations", limit: 50 });
  assert.equal(statements, 1);
});

test("walk orphans and unwoven pages: limit, offset, order, one kind, the end, and a limit past the most", async () => {
  await seed();
  const one = await call("graph_look", { mode: "walk", view: "orphans", kind: "journals", limit: 2 });
  assert.match(one, /journals, newest first, 1 to 2 of 5:/);
  assert.match(one, /journal #6 [\s\S]*journal #5 /);
  assert.doesNotMatch(one, /journal #3 /);
  assert.match(one, /3 more: search \{view: "thing", survey: "orphans", kind: "journals", offset: 2\}/);
  const next = await call("graph_look", { mode: "walk", view: "orphans", kind: "journals", limit: 2, offset: 3 });
  assert.match(next, /journals, newest first, 4 to 5 of 5:/);
  assert.match(next, /journal #3 [\s\S]*journal #1 /);
  assert.doesNotMatch(next, /more: search \{view: "thing"/);
  const oldest = await call("graph_look", { mode: "walk", view: "orphans", kind: "journals", order: "oldest", limit: 3 });
  assert.ok(oldest.indexOf("journal #1 ") < oldest.indexOf("journal #3 ") && oldest.indexOf("journal #3 ") < oldest.indexOf("journal #4 "));
  assert.match(oldest, /journals, oldest first, 1 to 3 of 5:/);
  // Every kind in one page walks in date order across the kinds, and the pages tile the list with no repeat or gap, in each view.
  for (const [view, n] of [["orphans", 13], ["unwoven", 19]] as const) {
    const seen: string[] = [];
    for (let offset = 0; offset < n; offset += 5) {
      const page = await linkRows(dbOf(t.env), { view, limit: 5, offset });
      seen.push(...page.rows.map((r) => `${r.kind}:${r.id}`));
    }
    assert.equal(seen.length, n, view);
    assert.equal(new Set(seen).size, n, view);
  }
  assert.match(await call("graph_look", { mode: "walk", view: "orphans", offset: 100 }), /Nothing past 13/);
  assert.match(await call("graph_look", { mode: "walk", view: "unwoven", offset: 100 }), /Nothing past 19/);
  assert.match(await call("graph_look", { mode: "walk", view: "orphans", limit: 5000 }), /1 to 13 of 13:/, "the page is clamped to 50, which holds all 13");
  assert.match(await call("graph_look", { mode: "walk", view: "orphans", kind: "entities", limit: 1 }), /things, newest first, 1 to 1 of 2:/, "an older name for a kind works");
});

test("walk orphans, unwoven: a kind, an order that is nothing, and nothing left to link", async () => {
  await seed();
  for (const view of ["orphans", "unwoven"]) {
    assert.match(await call("graph_look", { mode: "walk", view, kind: "dreams" }), /kind must be one of journals, lessons, events, observations, things, wants, predictions/);
    assert.match(await call("graph_look", { mode: "walk", view, order: "sideways" }), /order must be newest or oldest/);
  }
  await about("predictions", 1, 1);
  const none = await call("graph_look", { mode: "walk", view: "orphans", kind: "predictions" });
  assert.match(none, /· predictions: 0 of 2/);
  assert.match(none, /No predictions are filed under no thing\./);
  await mlink(["predictions", 1], ["observations", 1]);
  await mlink(["predictions", 2], ["observations", 1]);
  const woven = await call("graph_look", { mode: "walk", view: "unwoven", kind: "predictions" });
  assert.match(woven, /· predictions: 0 of 2/);
  assert.match(woven, /No predictions are woven to no other memory\./);
});

test("with the links switch off there is no orphans, unwoven, unlinked or proposed view: the walk says what it always said of one it does not know", async () => {
  await seed();
  await switchOn("links", false);
  for (const view of ["orphans", "unwoven", "unlinked", "proposed"]) {
    assert.equal(await call("graph_look", { mode: "walk", view }), GRAPH_UNKNOWN_VIEW(view));
    assert.equal(await call("graph_look", { mode: "walk", view }), await call("graph_look", { mode: "walk", view: "no_such_view" }).then((s) => s.replace("no_such_view", view)));
  }
  const view = ((await listTools(t.env)).find((x) => x.name === "graph_look")!.inputSchema as any).properties.view;
  assert.deepEqual(view.enum, ["sparse", "disconnected", "hubs", "empty", "connections"]);
  await switchOn("links");
  const on = ((await listTools(t.env)).find((x) => x.name === "graph_look")!.inputSchema as any).properties;
  // Links round 2 adds the dry run of the name pass, "names", after the two of round 1.
  assert.deepEqual(on.view.enum, ["sparse", "disconnected", "hubs", "empty", "connections", "orphans", "unwoven", "unlinked", "proposed", "names"]);
  assert.ok(on.kind && on.order && on.offset);
});

// ---------------------------------------------------------------------------
// Item 2: offers become visible and answerable
// ---------------------------------------------------------------------------

/** A proposed row as a night pass writes it: putAbout with a daemon actor. */
async function offer(table: string, memId: number, entityId: number, weight = 0.2): Promise<void> {
  const r = await withTx(t.env, (tx) => putAbout(tx, { mem: { table: table as "journals", id: String(memId) }, entityId, weight, explicit: false, actor: "daemon:test" }));
  assert.equal(r, "added");
}
const rowOf = async (rowId: number) => (await q<Record<string, unknown>>(`SELECT * FROM memory_entities WHERE id = $1`, [rowId]))[0];

test("walk proposed lists what a pass offered: the memory, the thing, the role, the weight and who wrote it", async () => {
  const { lone, shed } = await seed();
  await offer("journals", 1, lone);
  await offer("lessons", 1, shed, 0.35);
  const out = await call("graph_look", { mode: "walk", view: "proposed" });
  assert.match(out, /^=== THINGS: ABOUT OFFERS \(3 proposed\) ===/);
  // The seeded proposed row (journal 7, Tova) is the oldest.
  assert.match(out, /about #\d+: lesson #1 → Shed \(mentions 0\.35\) · by daemon:test\n  l1/);
  assert.match(out, /about #\d+: journal #1 → Lone \(mentions 0\.2\) · by daemon:test\n  Journal number 1, written on a day\./);
  assert.match(out, /about #\d+: journal #7 → Tova \(mentions 0\.2\) · by self/);
  assert.ok(out.indexOf("lesson #1") < out.indexOf("journal #1 →") && out.indexOf("journal #1 →") < out.indexOf("journal #7"), "newest first");
  const paged = await call("graph_look", { mode: "walk", view: "proposed", limit: 1 });
  assert.match(paged, /2 more: search \{view: "thing", survey: "proposed", offset: 1\}/);
  assert.match(await call("graph_look", { mode: "walk", view: "proposed", limit: 1, offset: 2 }), /journal #7/);
  assert.match(await call("graph_look", { mode: "walk", view: "proposed", offset: 50 }), /Nothing past 3/);
  await t.db.query(`DELETE FROM memory_entities WHERE status = 'proposed'`);
  assert.match(await call("graph_look", { mode: "walk", view: "proposed" }), /No about offers are waiting\./);
});

test("ritual_tend lists a few offers under About offers, capped, with the answers; nothing of it with the switch off", async () => {
  const { lone, tova } = await seed();
  await t.db.query(`DELETE FROM memory_entities WHERE status = 'proposed'`);
  const before = await call("ritual_tend", { action: "list" });
  assert.doesNotMatch(before, /About offers/);
  assert.doesNotMatch(before, /about_accept/, "the answers are shown only while an offer waits");
  await offer("journals", 1, lone);
  for (let i = 2; i <= 6; i++) await offer("journals", i, tova);
  for (let i = 1; i <= 7; i++) await q(`INSERT INTO journals (entry_date, content) VALUES ('2026-11-09', $1)`, [`Extra ${i}`]);
  for (let i = 8; i <= 13; i++) await offer("journals", i, lone);
  const out = await call("ritual_tend", { action: "list" });
  assert.match(out, /### About offers \(10 of 12\)/);
  assert.equal((out.match(/\*\*about #\d+\*\*/g) ?? []).length, 10);
  assert.match(out, /\(2 more: search \{view: "thing", survey: "proposed"\}\)/);
  assert.match(out, /\{action:'about_accept', about_id\} → the offered link becomes yours; \{action:'about_decline', about_id\} → declined, and not offered again/);
  assert.match(out, /## Waiting for your answer \(10\)/, "the offers are counted among what is pending");

  await switchOn("links", false);
  const off = await call("ritual_tend", { action: "list" });
  assert.doesNotMatch(off, /About offers|about_accept|about_decline/);
  assert.match(off, /Waiting for your answer \(0\)/);
  assert.equal(await call("ritual_tend", { action: "about_accept", about_id: 1 }), (await call("ritual_tend", { action: "no_such_action" })).replace("no_such_action", "about_accept"), "unknown, as it always was");
  const actions = ((await listTools(t.env)).find((x) => x.name === "ritual_tend")!.inputSchema as any).properties;
  assert.deepEqual(actions.action.enum, ["list", "accept", "reject", "rescue", "archive", "declare"]);
  assert.equal(actions.about_id, undefined);
});

test("tend about_accept makes the offer the mind's: confirmed, confirmed by the tend actor, resolved; it stays read from the words", async () => {
  const { lone } = await seed();
  await offer("journals", 1, lone);
  const rowId = Number((await q<{ id: number }>(`SELECT id FROM memory_entities WHERE mem_table = 'journals' AND mem_id = '1'`))[0].id);
  const reply = await call("ritual_tend", { action: "about_accept", about_id: rowId });
  assert.equal(reply, `About offer #${rowId} accepted: journal #1 mentions Lone.`);
  const row = await rowOf(rowId);
  assert.equal(row.status, "confirmed");
  assert.equal(row.confirmed_by, "self:tend");
  assert.ok(row.resolved_at, "resolved_at is set");
  assert.equal(row.written_by, "daemon:test", "who offered it is not rewritten");
  assert.equal(row.known_as, "derived");
  assert.equal(Number(row.weight), 0.2);
  assert.equal(row.role, "mentions");
  // It is a link now: journal 1 is off the on-no-thing list, the thing is not alone, and the offer is gone from both lists.
  assert.deepEqual(asObject(await linkCounts(dbOf(t.env))).journals, [4, 7]);
  assert.match(await call("graph_look", { mode: "walk", view: "proposed" }), /journal #7/);
  assert.doesNotMatch(await call("graph_look", { mode: "walk", view: "proposed" }), /journal #1 →/);
  assert.match(await call("ritual_tend", { action: "about_accept", about_id: rowId }), /No about offer #\d+ is waiting for an answer/, "answered once");
});

test("tend about_decline declines through the same path as mind_edit about_decline: kept, declined, never offered again", async () => {
  const { lone } = await seed();
  await offer("journals", 1, lone);
  const rowId = Number((await q<{ id: number }>(`SELECT id FROM memory_entities WHERE mem_table = 'journals' AND mem_id = '1'`))[0].id);
  const reply = await call("ritual_tend", { action: "about_decline", about_id: rowId });
  assert.equal(reply, `About offer #${rowId} declined: journal #1 is not linked to Lone, and it will not be offered again.`);
  const row = await rowOf(rowId);
  assert.equal(row.status, "declined");
  assert.ok(row.resolved_at);
  assert.equal(row.confirmed_by, null);
  assert.deepEqual(asObject(await linkCounts(dbOf(t.env))).journals, [5, 7], "a declined offer is not a link");
  // The pass offering it again leaves it declined (putAbout's rule for a daemon).
  const again = await withTx(t.env, (tx) => putAbout(tx, { mem: { table: "journals", id: "1" }, entityId: lone, weight: 0.2, explicit: false, actor: "daemon:test" }));
  assert.equal(again, "already");
  assert.equal((await rowOf(rowId)).status, "declined");
  assert.match(await call("ritual_tend", { action: "about_decline", about_id: rowId }), /No about offer #\d+ is waiting/);
});

test("an offer whose thing (or memory) was deleted is gone with it: accept and decline say so plainly and change nothing", async () => {
  const { lone, quiet } = await seed();
  await offer("journals", 1, lone);
  await offer("journals", 2, quiet);
  const [a, b] = (await q<{ id: number }>(`SELECT id FROM memory_entities WHERE status = 'proposed' AND entity_id IN ($1, $2) ORDER BY id`, [lone, quiet])).map((r) => Number(r.id));
  const { deleteEntity } = await import("../src/shared/surgery");
  await deleteEntity(t.env, { entityName: "Lone", actor: "self" });
  await t.db.query(`DELETE FROM journals WHERE id = 2`);
  const gone = /^No about offer #\d+ is waiting for an answer \(it may be answered already, or the memory or the thing it named may have been deleted: an offer goes with either\)\. Nothing changed\.$/;
  assert.match(await call("ritual_tend", { action: "about_accept", about_id: a }), gone, "the thing is deleted");
  assert.match(await call("ritual_tend", { action: "about_decline", about_id: a }), gone);
  assert.match(await call("ritual_tend", { action: "about_accept", about_id: b }), gone, "the memory is deleted");
  assert.match(await call("ritual_tend", { action: "about_decline", about_id: b }), gone);
  assert.equal((await q(`SELECT id FROM memory_entities WHERE id = ANY($1::bigint[])`, [[a, b]])).length, 0);
  assert.doesNotMatch(await call("graph_look", { mode: "walk", view: "proposed" }), new RegExp(`about #(${a}|${b}):`));
});

test("live means one thing: an observation past its valid_until and a withdrawn prediction are not counted, a held one and a future valid_until are", async () => {
  await seed();
  await t.db.query(`UPDATE observations SET valid_until = NOW() - interval '1 day' WHERE id = 2`);
  await t.db.query(`UPDATE observations SET valid_until = NOW() + interval '1 day' WHERE id = 5`);
  await q(`INSERT INTO predictions (claim, status) VALUES ('Withdrawn', 'withdrawn')`);
  await q(`INSERT INTO predictions (claim, status, resolved_at) VALUES ('Held', 'held', NOW())`);
  const all = await linkCounts(dbOf(t.env));
  const counts = asObject(all, "unwoven");
  assert.deepEqual(counts.observations, [1, 2], "2 is past valid_until; 5 (valid until tomorrow) is live and woven to no other memory; 1 is linked");
  assert.deepEqual(counts.predictions, [3, 3], "the withdrawn one is not live; the held one is, and woven to nothing");
  assert.deepEqual(asObject(all).predictions, [2, 3], "and on no thing: 1 and the held one; 2 is about Tova");
  const rows = (await linkRows(dbOf(t.env), { view: "unwoven", kind: "observations", limit: 50 })).rows.map((r) => Number(r.id));
  assert.deepEqual(rows, [5]);
  const sky = await skyView(screenCtx(t.env, new URL("http://x/sky"), "CORIN")) as any;
  assert.deepEqual(sky.check.unlinked.items.map((m: any) => m.id), [5], "the Sky's observation list agrees");
  // Long words are cut in SQL: a row's words arrive as the first 100 characters and a mark that more follows.
  await q(`INSERT INTO journals (entry_date, content) VALUES ('2026-11-09', $1)`, ["x".repeat(500)]);
  const j = (await linkRows(dbOf(t.env), { view: "orphans", kind: "journals", limit: 1 })).rows[0];
  assert.equal(j.words.length, 100);
  assert.ok(j.words.endsWith("…"));
});

test("mind_link list shows no about lines when the links switch is off, even called directly", async () => {
  const { handleMindLink } = await import("../src/tools/mind/link");
  await seed();
  await about("observations", 3, 1);
  const from = { t: "observations", id: 3 };
  assert.match(await handleMindLink(t.env, { action: "list", from }), /observation #3 is about:/);
  await switchOn("links", false);
  assert.equal(await handleMindLink(t.env, { action: "list", from }), "observation #3 has no links.");
});

test("tend about answers: the id is needed, a row that is not an offer is not answered, only the mind answers", async () => {
  const { lone } = await seed();
  assert.match(await call("ritual_tend", { action: "about_accept" }), /needs about_id/);
  assert.match(await call("ritual_tend", { action: "about_decline", about_id: "x" }), /needs about_id/);
  const confirmed = Number((await q<{ id: number }>(`SELECT id FROM memory_entities WHERE mem_table = 'journals' AND mem_id = '2'`))[0].id);
  assert.match(await call("ritual_tend", { action: "about_accept", about_id: confirmed }), /No about offer #\d+ is waiting/);
  assert.equal((await rowOf(confirmed)).status, "confirmed", "a row the mind wrote is untouched");
  assert.match(await call("ritual_tend", { action: "about_decline", about_id: confirmed }), /No about offer/);
  assert.equal((await rowOf(confirmed)).status, "confirmed");
  assert.match(await call("ritual_tend", { action: "about_accept", about_id: 99999 }), /No about offer #99999/);
  // An HTTP caller's accept is refused (the mind alone answers), and nothing changes.
  await offer("journals", 1, lone);
  const rowId = Number((await q<{ id: number }>(`SELECT id FROM memory_entities WHERE mem_table = 'journals' AND mem_id = '1'`))[0].id);
  const { handleMindProposals } = await import("../src/tools/ritual/tend");
  const { httpContext } = await import("../src/memory/context");
  const http = await handleMindProposals(t.env, { action: "about_accept", about_id: rowId }, httpContext(new Request("http://x/", { headers: {} })));
  assert.match(http, /only the mind answers an about offer/);
  assert.equal((await rowOf(rowId)).status, "proposed");
});

// ---------------------------------------------------------------------------
// Item 3: the Sky screen
// ---------------------------------------------------------------------------

test("sky: the unlinked list is widened to the kinds with the two counts per kind, and a thing memories are about is not alone", async () => {
  const { shed, lone, quiet } = await seed();
  const sky = await skyView(screenCtx(t.env, new URL("http://x/sky"), "CORIN")) as any;
  // unlinked_kinds / unlinked_more (the keys the dashboard reads) are the rows woven to no other memory: things are not in them.
  assert.deepEqual(sky.check.unlinked_kinds, [
    { kind: "journals", unlinked: 6, total: 7 }, { kind: "lessons", unlinked: 3, total: 4 }, { kind: "events", unlinked: 4, total: 4 },
    { kind: "observations", unlinked: 2, total: 3 }, { kind: "wants", unlinked: 2, total: 2 }, { kind: "predictions", unlinked: 2, total: 2 },
  ]);
  // The observations list is what it always was (these are the stars); the other kinds' rows follow in unlinked_more.
  assert.deepEqual(sky.check.unlinked.items.map((m: any) => m.id), [5, 2]);
  assert.equal(sky.check.unlinked_more.total, 17);
  assert.equal(sky.check.unlinked_more.shown, 17);
  assert.ok(sky.check.unlinked_more.items.every((r: any) => r.kind !== "observations"));
  assert.ok(sky.check.unlinked_more.items.some((r: any) => r.kind === "journals" && r.id === 1 && /journal #1: Journal number 1/.test(r.label)));
  // The other half: what is on no thing, with no observations in it, and no things (they are the alone list, by the same definition).
  assert.deepEqual(sky.check.on_no_thing_kinds, [
    { kind: "journals", on_no_thing: 5, total: 7 }, { kind: "lessons", on_no_thing: 3, total: 4 }, { kind: "events", on_no_thing: 1, total: 4 },
    { kind: "wants", on_no_thing: 1, total: 2 }, { kind: "predictions", on_no_thing: 1, total: 2 },
  ]);
  assert.equal(sky.check.on_no_thing_more.total, 11);
  assert.equal(sky.check.on_no_thing_more.shown, 11);
  assert.ok(sky.check.on_no_thing_more.items.every((r: any) => r.kind !== "observations" && r.kind !== "things"));
  assert.ok(sky.check.on_no_thing_more.items.some((r: any) => r.kind === "journals" && r.id === 4), "journal 4 has a link to a memory and is still on no thing");
  assert.ok(!sky.check.on_no_thing_more.items.some((r: any) => r.kind === "journals" && r.id === 2), "journal 2 is about Shed");
  // Alone (Decision D): Shed has a memory about it (journal 2) and Sorrel live memories, so neither is alone; Lone and Quiet (a
  // declined row) are; Gone is archived, and the list is of live things. The same two the walk counts as things on no thing.
  const alone = sky.check.alone.items.map((e: any) => e.name).sort();
  assert.deepEqual(alone, ["Lone", "Quiet"]);
  assert.equal(sky.check.alone.total, 2);
  assert.ok(shed > 0 && lone > 0 && quiet > 0);
  await switchOn("links", false);
  const off = await skyView(screenCtx(t.env, new URL("http://x/sky"), "CORIN")) as any;
  assert.equal(off.check.unlinked_kinds, undefined, "a mind with links off is sent what it was");
  assert.equal(off.check.unlinked_more, undefined);
  assert.equal(off.check.on_no_thing_kinds, undefined);
  assert.equal(off.check.on_no_thing_more, undefined);
  assert.ok(off.check.alone.items.map((e: any) => e.name).includes("Shed"), "alone counts relations only, as it did");
  assert.deepEqual(off.check.unlinked.items.map((m: any) => m.id), [5, 2]);
});

// ---------------------------------------------------------------------------
// Items 4 and 5: mind_health and orient
// ---------------------------------------------------------------------------

test("mind_health: one Linked line, on no thing and woven to no other memory by kind, from the same counts; none with the switch off", async () => {
  await seed();
  const out = await call("mind_health", {});
  assert.match(out, /\n  Linked:        filed under no thing: journals 5 of 7 · lessons 3 of 4 · events 1 of 4 · things 2 of 5 · wants 1 of 2 · predictions 1 of 2; woven to no other memory: journals 6 of 7 · lessons 3 of 4 · events 4 of 4 · observations 2 of 3 · wants 2 of 2 · predictions 2 of 2\n/);
  await switchOn("links", false);
  assert.doesNotMatch(await call("mind_health", {}), /Linked:/);
});

test("with the links switch off, the rows of links round 1 change nothing a mind reads: tend, the walk, health, orient and the sky", async () => {
  const { lone } = await seed();
  await offer("journals", 1, lone);
  await switchOn("links", false);
  const clock = (s: string): string => s.replace(/\b\d{1,2}:\d{2}\b/g, "HH:MM");
  const read = async () => ({
    tend: await call("ritual_tend", { action: "list" }),
    walks: [await call("graph_look", { mode: "walk", view: "disconnected" }), await call("graph_look", { mode: "walk", view: "unlinked" }),
      await call("graph_look", { mode: "walk", view: "orphans" }), await call("graph_look", { mode: "walk", view: "unwoven" })],
    health: clock(await call("mind_health", {})),
    orient: clock((await previewOrient(t.env)).text),
    sky: JSON.stringify(await skyView(screenCtx(t.env, new URL("http://x/sky"), "CORIN"))),
    look: await call("graph_look", { name: "Lone" }),
  });
  const withRows = await read();
  await t.db.exec(`TRUNCATE memory_entities`);
  const without = await read();
  assert.deepEqual(withRows, without, "a mind with links off reads the same whether or not the table has rows");
  assert.doesNotMatch(withRows.health, /Linked:/);
});

test("orient: the one to fix (on no thing), then a quieter line (woven to no other memory), each with where to look; none with the switch off", async () => {
  await seed();
  const out = await handleMindOrient(t.env);
  assert.match(out, /\*\*What's moving beneath:\*\*\n- 13 filed under no thing \(journals 5, lessons 3, events 1, things 2, wants 1, predictions 1\): the ones to fix → search \{view: "thing", survey: "orphans"\}\n- 19 woven to no other memory yet \(journals 6, lessons 3, events 4, observations 2, wants 2, predictions 2\): slow work, no alarm → search \{view: "thing", survey: "unwoven"\}/);
  assert.doesNotMatch(out, /view: "unlinked"/, "the pointer names the new views");
  const beneath = (await previewOrient(t.env)).sections.find((s) => s.key === "beneath")!;
  assert.equal((beneath as unknown as { from: string }).from, ORIENT_BENEATH_FROM_LINKS);
  await switchOn("links", false);
  // The daemon's snapshot has something beneath, so the section exists for a mind with links off: and says nothing of unlinked.
  await t.db.query(`INSERT INTO subconscious (state_type, data, updated_at) VALUES ('daemon', $1, NOW())`, [JSON.stringify({ living_surface: { pending_proposals: 2 } })]);
  const off = await handleMindOrient(t.env);
  assert.doesNotMatch(off, /filed under no thing|woven to no other memory/);
  assert.match(off, /\*\*What's moving beneath:\*\*\n- 2 connections await tending → tend/);
  const offBeneath = (await previewOrient(t.env)).sections.find((s) => s.key === "beneath")!;
  assert.equal((offBeneath as unknown as { from: string }).from, ORIENT_BENEATH_FROM);
  assert.doesNotMatch(ORIENT_BENEATH_FROM, /no link/, "the words that no query counted are not claimed");
  // With links on and a snapshot too: the line follows the daemon's.
  await switchOn("links");
  assert.match(await handleMindOrient(t.env), /- 2 connections await tending → tend\n- 13 filed under no thing[\s\S]*\n- 19 woven to no other memory yet/);
  // Nothing unlinked, nothing said.
  await t.db.exec(`TRUNCATE journals, lessons, events, observations, inner_entries, predictions, entities, memory_entities, memory_links, relations, event_participants RESTART IDENTITY CASCADE`);
  assert.doesNotMatch(await handleMindOrient(t.env), /filed under no thing|woven to no other memory/);
});

test("the one-statement counts are the one-query-per-kind counts, in UNLINKED_KINDS order, in one round trip", async () => {
  await seed(); // every kind has live rows, unlinked rows, linked rows and rows that are not live
  const db = dbOf(t.env);
  let statements = 0;
  const counting = new Proxy(db, {
    get(target, prop, receiver) {
      const v = Reflect.get(target, prop, receiver);
      return typeof v === "function" ? (...args: unknown[]) => { statements++; return (v as (...a: unknown[]) => unknown).apply(target, args); } : v;
    },
  });
  const one = await linkCounts(counting);
  assert.equal(statements, 1, "one statement for every kind");
  const separately = await linkCountsPerKind(db);
  assert.deepEqual(one, separately);
  assert.deepEqual(one.map((c) => c.kind), [...UNLINKED_KINDS], "same order");
  assert.ok(one.every((c) => c.total > 0), "every kind has rows in the fixture");
  assert.deepEqual(one.map((c) => c.orphans), [5, 3, 1, 0, 2, 1, 1]);
  assert.deepEqual(one.map((c) => c.unwoven), [6, 3, 4, 2, 0, 2, 2]);
  // After a change the next call sees it: nothing is cached.
  await q(`INSERT INTO predictions (claim) VALUES ('One more')`);
  assert.deepEqual(asObject(await linkCounts(db)).predictions, [2, 3]);
  assert.deepEqual(await linkCounts(db), await linkCountsPerKind(db));
});

test("orient: a mind whose only gap is the slow one (every observation unwoven, nothing on no thing) is told the quieter line alone", async () => {
  const sorrel = await entity("Sorrel");
  await q(`INSERT INTO observations (entity_id, content) VALUES ($1, 'A fact.')`, [sorrel]);
  await q(`INSERT INTO observations (entity_id, content) VALUES ($1, 'Another fact.')`, [sorrel]);
  await t.db.query(`INSERT INTO entities (name, entity_type) VALUES ('Lonely', 'concept')`);
  await t.db.query(`INSERT INTO relations (from_entity, to_entity, relation_type, from_entity_id, to_entity_id) SELECT 'Sorrel', 'Lonely', 'knows', (SELECT id FROM entities WHERE name = 'Sorrel'), (SELECT id FROM entities WHERE name = 'Lonely')`);
  const out = await handleMindOrient(t.env);
  assert.match(out, /\*\*What's moving beneath:\*\*\n(- 2 connections await tending → tend\n)?- 2 woven to no other memory yet \(observations 2\): slow work, no alarm → search \{view: "thing", survey: "unwoven"\}/);
  assert.doesNotMatch(out, /filed under no thing/);
});
