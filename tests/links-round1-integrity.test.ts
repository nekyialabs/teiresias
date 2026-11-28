/**
 * Links round 1: items 6, 8 and 9. about on the verbs that make a thread and a tension, mind_link list showing what a memory is about,
 * the telling journal of an episode getting its event's about rows, and the integrity fixes (always on): an entity delete records the
 * about rows it takes, and an observation delete takes its id out of lessons' evidence and predictions' evidence pointers.
 */

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { resolveTool, resetToolSurfaceForTests, listTools } from "../src/mcp/surface";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { deleteEntity, deleteObservationIn, deleteObservation } from "../src/shared/surgery";
import { readRemovedSince } from "../src/memory/removals";
import { withTx } from "../src/memory/tx";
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

beforeEach(async () => {
  console.log = () => {};
  console.error = () => {};
  await t.db.exec(`
    TRUNCATE memory_entities, memory_links, observations, observation_versions, entities, journals, events, event_participants, relations,
             embeddings, removals, lessons, predictions, entity_aliases, threads, thread_entities, tensions, landings, citations
    RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key IN ('links', 'lessons', 'forgetting');
  `);
  await switchOn("links");
});

async function call(name: string, params: Record<string, unknown> = {}, env: Env = t.env): Promise<string> {
  const handler = await resolveTool(env, name);
  if (!handler) throw new Error(`Unknown tool: ${name}`);
  return handler(env, params);
}
const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> => (await t.db.query<T>(sql, params)).rows;
const n = async (sql: string, params: unknown[] = []): Promise<number> => Number((await q<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`, params))[0].n);
async function entity(name: string, type = "concept"): Promise<number> {
  return Number((await q<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, $2) RETURNING id`, [name, type]))[0].id);
}
async function observation(entityId: number, content: string): Promise<number> {
  return Number((await q<{ id: number }>(`INSERT INTO observations (entity_id, content) VALUES ($1, $2) RETURNING id`, [entityId, content]))[0].id);
}
const about = (table: string, id: string | number, entityId: number, extra = ""): Promise<unknown> =>
  q(`INSERT INTO memory_entities (mem_table, mem_id, entity_id, written_by${extra ? ", status, known_as" : ""}) VALUES ($1, $2, $3, $4${extra ? ", 'proposed', 'derived'" : ""})`, [table, String(id), entityId, extra || "self"]);

// ---------------------------------------------------------------------------
// Item 9: integrity (always on)
// ---------------------------------------------------------------------------

test("deleting an entity records the about rows it takes, one ledger row for each, and they are not counted as memories removed", async () => {
  for (const links of [true, false]) {
    await t.db.exec(`TRUNCATE memory_entities, removals, entities, journals, observations RESTART IDENTITY CASCADE`);
    await switchOn("links", links);
    const shed = await entity("Shed"); const maud = await entity("Maud");
    await q(`INSERT INTO journals (entry_date, content) VALUES ('2026-11-01', 'a'), ('2026-11-02', 'b')`);
    await about("journals", 1, shed); await about("journals", 2, shed); await about("journals", 1, maud);
    const r = await deleteEntity(t.env, { entityName: "Shed", actor: "self" });
    assert.equal(r.found, true);
    const ledger = await q<{ table_name: string; row_id: string | null; actor: string; n_rows: number }>(`SELECT table_name, row_id, actor, n_rows FROM removals WHERE table_name = 'memory_entities' ORDER BY id`);
    assert.deepEqual(ledger.map((l) => [l.table_name, l.actor, l.n_rows]), [["memory_entities", "self", 1], ["memory_entities", "self", 1]], `links ${links}: one ledger row for each of the two`);
    assert.ok(ledger.every((l) => /^\d+$/.test(String(l.row_id))), "each carries its row's id");
    assert.equal(await n(`memory_entities`), 1, "Maud's row stays");
    // The about rows went with the thing: the delta counts the entity (1), not them.
    assert.deepEqual(await readRemovedSince(t.env, new Date(Date.now() - 60_000)), [{ actor: "self", count: 1 }]);
    // One row: its id.
    const one = await deleteEntity(t.env, { entityName: "Maud", actor: "http:test" });
    assert.equal(one.found, true);
    const second = await q<{ row_id: string | null; actor: string; n_rows: number }>(`SELECT row_id, actor, n_rows FROM removals WHERE table_name = 'memory_entities' ORDER BY id DESC LIMIT 1`);
    assert.equal(second[0].n_rows, 1);
    assert.match(String(second[0].row_id), /^\d+$/);
    assert.equal(second[0].actor, "http:test");
    assert.equal(await n(`memory_entities`), 0);
  }
});

test("a memory deleted with its about rows (0011's dropAboutOf) does not count them as memories removed either", async () => {
  const shed = await entity("Shed");
  const j = Number((await q<{ id: number }>(`INSERT INTO journals (entry_date, content) VALUES ('2026-11-01', 'a') RETURNING id`))[0].id);
  await about("journals", j, shed);
  await about("journals", j, await entity("Maud"));
  assert.match(await call("mind_delete", { journal_id: j }), /Deleted journal/);
  assert.equal(await n(`removals WHERE table_name = 'memory_entities'`), 1, "recorded, as one batch");
  assert.deepEqual(await readRemovedSince(t.env, new Date(Date.now() - 60_000)), [{ actor: "self", count: 1 }], "the journal, and not its two links");
});

test("an entity with no about rows leaves no ledger row for them; its observations' own rows are recorded as before", async () => {
  const shed = await entity("Shed"); const maud = await entity("Maud");
  const o = await observation(shed, "A fact.");
  await about("observations", o, maud);
  await deleteEntity(t.env, { entityName: "Shed", actor: "self" });
  const rows = await q<{ n_rows: number }>(`SELECT n_rows FROM removals WHERE table_name = 'memory_entities'`);
  assert.deepEqual(rows.map((r) => r.n_rows), [1], "the observation's row, recorded by dropLinksOf; the entity itself had none");
});

test("deleting an observation takes its id out of lessons' evidence and clears a prediction that points at it, and records both", async () => {
  const e = await entity("Shed");
  const [a, b] = [await observation(e, "One."), await observation(e, "Two.")];
  await q(`INSERT INTO lessons (text, cue_text, evidence, source, known_as, written_by) VALUES ('L', 'L', $1::jsonb, 'self', 'inferred', 'self')`,
    [JSON.stringify([{ t: "observations", id: a }, { t: "observations", id: b }, { t: "journals", id: a }])]);
  await q(`INSERT INTO lessons (text, cue_text, evidence, source, known_as, written_by) VALUES ('M', 'M', $1::jsonb, 'self', 'inferred', 'self')`, [JSON.stringify([{ t: "observations", id: b }])]);
  await q(`INSERT INTO predictions (claim, evidence_table, evidence_id) VALUES ('P', 'observations', $1)`, [a]);
  await q(`INSERT INTO predictions (claim, evidence_table, evidence_id) VALUES ('Q', 'journals', $1)`, [a]);
  const lessonBefore = (await q<{ updated_at: Date }>(`SELECT updated_at FROM lessons WHERE id = 1`))[0].updated_at;

  assert.match(await call("mind_delete", { observation_id: a }), /Deleted observation/);
  const l = await q<{ id: number; evidence: unknown[]; updated_at: Date }>(`SELECT id, evidence, updated_at FROM lessons ORDER BY id`);
  assert.deepEqual(l[0].evidence, [{ t: "observations", id: b }, { t: "journals", id: a }], "the observation leaves; a journal with the same number stays");
  assert.deepEqual(l[1].evidence, [{ t: "observations", id: b }]);
  assert.ok(l[0].updated_at >= lessonBefore);
  const p = await q<{ id: number; evidence_table: string | null; evidence_id: number | null }>(`SELECT id, evidence_table, evidence_id FROM predictions ORDER BY id`);
  assert.deepEqual(p.map((x) => [x.evidence_table, x.evidence_id]), [[null, null], ["journals", a]]);
  const ledger = await q<{ table_name: string; row_id: string; actor: string; n_rows: number }>(`SELECT table_name, row_id, actor, n_rows FROM removals WHERE table_name IN ('lessons_evidence', 'predictions_evidence') ORDER BY id`);
  assert.deepEqual(ledger, [
    { table_name: "lessons_evidence", row_id: "1", actor: "self", n_rows: 1 },
    { table_name: "predictions_evidence", row_id: "1", actor: "self", n_rows: 1 },
  ]);
  // The delta of "Since you last landed" counts what was removed, not what went with it.
  const delta = await readRemovedSince(t.env, new Date(Date.now() - 60_000));
  assert.deepEqual(delta, [{ actor: "self", count: 1 }]);
  // The second one is cited by both lessons: the observation, and one ledger row for each lesson.
  const before = await n(`removals`);
  await call("mind_delete", { observation_id: b });
  assert.equal(await n(`removals`) - before, 3, "the observation itself, and the evidence it was in (one ledger row for each lesson: L and M)");
  // One nobody cites writes only its own.
  const c = await observation(e, "Three.");
  const mid = await n(`removals`);
  await call("mind_delete", { observation_id: c });
  assert.equal(await n(`removals`) - mid, 1);
});

test("a bulk delete and an entity delete scrub the same way, in their own transaction", async () => {
  const e = await entity("Shed"); const f = await entity("Other");
  const [a, b, c] = [await observation(e, "One."), await observation(e, "Two."), await observation(f, "Three.")];
  await q(`INSERT INTO lessons (text, cue_text, evidence, source, known_as, written_by) VALUES ('L', 'L', $1::jsonb, 'self', 'inferred', 'self')`,
    [JSON.stringify([{ t: "observations", id: a }, { t: "observations", id: b }, { t: "observations", id: c }])]);
  await q(`INSERT INTO predictions (claim, evidence_table, evidence_id) VALUES ('P', 'observations', $1)`, [b]);
  await withTx(t.env, async (tx) => { await deleteObservationIn(tx, a, "http:bulk"); await deleteObservationIn(tx, c, "http:bulk"); });
  assert.deepEqual((await q<{ evidence: unknown[] }>(`SELECT evidence FROM lessons`))[0].evidence, [{ t: "observations", id: b }]);
  assert.equal((await q<{ n_rows: number; actor: string }>(`SELECT n_rows, actor FROM removals WHERE table_name = 'lessons_evidence' ORDER BY id`)).map((r) => `${r.actor}:${r.n_rows}`).join(","), "http:bulk:1,http:bulk:1");
  await deleteEntity(t.env, { entityName: "Shed", actor: "self" });
  assert.deepEqual((await q<{ evidence: unknown[] }>(`SELECT evidence FROM lessons`))[0].evidence, [], "the mind's own lesson may end with none");
  assert.deepEqual((await q<{ evidence_table: string | null }>(`SELECT evidence_table FROM predictions`))[0].evidence_table, null);
  assert.equal((await q<{ id: string }>(`SELECT row_id AS id FROM removals WHERE table_name = 'predictions_evidence'`)).length, 1);
});

test("a derived lesson must keep a citation (its CHECK), so one whose only evidence goes is left as it is, and the delete goes through", async () => {
  const e = await entity("Shed");
  const a = await observation(e, "One.");
  await q(`INSERT INTO lessons (text, cue_text, evidence, source, known_as, written_by) VALUES ('D', 'D', $1::jsonb, 'tend', 'derived', 'daemon:lessons')`, [JSON.stringify([{ t: "observations", id: a }])]);
  const r = await deleteObservation(t.env, a, "self");
  assert.equal(r.found, true);
  assert.deepEqual((await q<{ evidence: unknown[] }>(`SELECT evidence FROM lessons`))[0].evidence, [{ t: "observations", id: a }]);
  assert.equal(await n(`removals WHERE table_name = 'lessons_evidence'`), 0);
  assert.equal(await n(`observations`), 0);
});

// ---------------------------------------------------------------------------
// Item 6: about on threads and tensions, and mind_link list
// ---------------------------------------------------------------------------

test("active_carry takes about: the thread is opened, then linked; an unknown name is offered; a bad list writes nothing; a dedupe links nothing", async () => {
  await entity("Shed", "place");
  const reply = await call("active_carry", { content: "Fix the shed roof before the rain", about: ["Shed"] });
  const tid = /^Thread created: (\S+)/.exec(reply)?.[1];
  assert.ok(tid, reply);
  assert.match(reply, /\nAbout: Shed \(1\)\./);
  assert.deepEqual(await q(`SELECT mem_table, mem_id, role, weight, status FROM memory_entities`), [{ mem_table: "threads", mem_id: tid, role: "about", weight: 1, status: "confirmed" }]);
  const offered = await call("active_carry", { content: "Paint the fence a different colour entirely", about: ["Shed", "Fence"], force: true });
  assert.match(offered, /Thread created: /);
  assert.match(offered, /About: Shed \(1\)\./);
  assert.match(offered, /'Fence' isn't a thing yet — create new: about \[\{name: "Fence", new: "<type>"\}\]/);
  assert.equal(await n(`entities WHERE name = 'Fence'`), 0);
  const threads = await n(`threads`);
  const refused = await call("active_carry", { content: "Never opened", about: [{ name: "Shed", weight: 5 }] });
  assert.match(refused, /^active_carry: about not kept\..*Nothing was written\.$/s);
  assert.equal(await n(`threads`), threads, "a list it cannot read opens no thread");
  const again = await call("active_carry", { content: "Fix the shed roof before the rain", about: ["Shed"] });
  if (!/^Thread created/.test(again)) assert.match(again, /About not kept: nothing was written for it to be about\./);
  assert.equal(await n(`memory_entities`), 2);
});

test("active_tense add takes about; any other action refuses it; the reply carries it as JSON", async () => {
  await entity("Shed", "place");
  const added = JSON.parse(await call("active_tense", { action: "add", pole_a: "mend the roof", pole_b: "pull it down", about: ["Shed"] }));
  assert.equal(added.success, true);
  assert.equal(added.about, "About: Shed (1).");
  assert.deepEqual(await q(`SELECT mem_table, mem_id FROM memory_entities`), [{ mem_table: "tensions", mem_id: added.tension_id }]);
  const sat = JSON.parse(await call("active_tense", { action: "sit", tension_id: added.tension_id, about: ["Shed"] }));
  assert.match(sat.error, /^active_tense: about goes with add/);
  assert.equal(await n(`memory_entities`), 1);
  const bad = JSON.parse(await call("active_tense", { action: "add", pole_a: "a", pole_b: "b", about: [] }));
  assert.match(bad.error, /^active_tense: about not kept\./);
  assert.equal(await n(`tensions`), 1, "nothing written for a list it could not read");
  const offer = JSON.parse(await call("active_tense", { action: "add", pole_a: "c", pole_b: "d", about: ["Barn"] }));
  assert.equal(offer.success, true);
  assert.match(offer.about, /'Barn' isn't a thing yet — create new/);
});

test("without the links switch about is ignored by both, and the schemas list it only with the switch; compass has none", async () => {
  await entity("Shed", "place");
  await switchOn("links", false);
  const off = await call("active_carry", { content: "Quiet thread with no about at all", about: ["Shed"] });
  assert.doesNotMatch(off, /About/);
  const tense = JSON.parse(await call("active_tense", { action: "add", pole_a: "x", pole_b: "y", about: ["Shed"] }));
  assert.equal(tense.about, undefined);
  assert.equal(await n(`memory_entities`), 0);
  let tools = await listTools(t.env);
  for (const name of ["active_carry", "active_tense"]) assert.equal((tools.find((x) => x.name === name)!.inputSchema as any).properties.about, undefined, name);
  await switchOn("links");
  tools = await listTools(t.env);
  for (const name of ["active_carry", "active_tense"]) assert.equal((tools.find((x) => x.name === name)!.inputSchema as any).properties.about.type, "array", name);
  for (const name of ["compass_assert", "compass_hold", "compass_refuse", "compass_calibrate", "compass_read"]) {
    assert.equal((tools.find((x) => x.name === name)!.inputSchema as any).properties.about, undefined, `${name}: compass lines link through because only`);
  }
});

test("mind_link list for a memory shows what it is about: thing, role, weight and status, the mind's own first", async () => {
  const [sorrel, maud, quiet] = [await entity("Sorrel", "person"), await entity("Maud", "person"), await entity("Quiet")];
  const a = await observation(sorrel, "One."); const b = await observation(sorrel, "Two."); const c = await observation(sorrel, "Three.");
  await q(`INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, status, known_as, written_by) VALUES ('observations', $1, 'observations', $2, 'history', 'confirmed', 'lived', 'self')`, [String(a), String(b)]);
  await about("observations", a, sorrel);
  await about("observations", a, maud, "daemon:names");
  await q(`UPDATE memory_entities SET role = 'mentions', weight = 0.2 WHERE entity_id = $1`, [maud]);
  await q(`INSERT INTO memory_entities (mem_table, mem_id, entity_id, written_by, status, resolved_at) VALUES ('observations', $1, $2, 'self', 'declined', NOW())`, [String(a), quiet]);
  const out = await call("mind_link", { action: "list", from: { t: "observations", id: a } });
  const lines = out.split("\n");
  const at = lines.findIndex((l) => l === `observation #${a} is about:`);
  assert.ok(at > 0, out);
  assert.deepEqual(lines.slice(at + 1), ["· Sorrel (1, confirmed)", "· Maud (mentions 0.2, proposed, read from the words)", "· Quiet (1, declined)"]);
  assert.match(lines[0], /link/i, "the links come first");
  // A memory with about rows and no links says both; one with neither says only that it has no links.
  assert.match(await call("mind_link", { action: "list", from: { t: "observations", id: c } }), /^observation #\d+ has no links\.$/);
  await about("observations", c, sorrel);
  assert.equal(await call("mind_link", { action: "list", from: { t: "observations", id: c } }), `observation #${c} has no links.\nobservation #${c} is about:\n· Sorrel (1, confirmed)`);
  // The list of live links, with no memory named, is what it was.
  assert.doesNotMatch(await call("mind_link", { action: "list" }), /is about:/);
});

// ---------------------------------------------------------------------------
// Item 8: the telling journal
// ---------------------------------------------------------------------------

test("episode_record: the telling journal gets the same about rows as its event, in the same transaction", async () => {
  await entity("Shed", "place"); await entity("Sorrel", "person");
  const reply = await call("episode_record", {
    title: "Tea at the shed", entry: "We had tea in the shed and talked about the roof for an hour.", about: ["Shed", { name: "Sorrel", weight: 0.4 }],
  });
  assert.match(reply, /About: Shed \(1\), Sorrel \(0\.4\)\./);
  const eventId = Number((await q<{ id: number }>(`SELECT id FROM events`))[0].id);
  const journalId = Number((await q<{ id: number }>(`SELECT id FROM journals WHERE event_id = $1`, [eventId]))[0].id);
  const rows = await q<{ mem_table: string; mem_id: string; name: string; weight: number; role: string; created_at: string }>(`
    SELECT me.mem_table, me.mem_id, e.name, me.weight, me.role, me.created_at::text AS created_at
    FROM memory_entities me JOIN entities e ON e.id = me.entity_id ORDER BY me.mem_table, e.name`);
  const key = (table: string) => rows.filter((r) => r.mem_table === table).map((r) => [r.name, Number(r.weight), r.role, r.mem_id]);
  assert.deepEqual(key("events"), [["Shed", 1, "about", String(eventId)], ["Sorrel", 0.4, "about", String(eventId)]]);
  assert.deepEqual(key("journals"), [["Shed", 1, "about", String(journalId)], ["Sorrel", 0.4, "about", String(journalId)]]);
  assert.equal(new Set(rows.map((r) => r.created_at)).size, 1, "one transaction wrote all four (one now())");
  // No telling, no journal rows: the event alone.
  await t.db.exec(`TRUNCATE memory_entities, events, journals RESTART IDENTITY CASCADE`);
  await call("episode_record", { title: "A short one", about: ["Shed"] });
  assert.deepEqual((await q<{ mem_table: string }>(`SELECT mem_table FROM memory_entities`)).map((r) => r.mem_table), ["events"]);
  // Without the links switch about is ignored for both.
  await switchOn("links", false);
  await t.db.exec(`TRUNCATE memory_entities, events, journals RESTART IDENTITY CASCADE`);
  await call("episode_record", { title: "Off", entry: "A telling with the switch off, long enough to be one.", about: ["Shed"] });
  assert.equal(await n(`memory_entities`), 0);
  assert.equal(await n(`journals`), 1);
});

test("episode_record: the about rows are inside the happening's transaction, so a failed about write records no event and no telling", async () => {
  await entity("Shed", "place");
  await t.db.exec(`
    CREATE FUNCTION fail_about() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'about refused for the test'; END $$;
    CREATE TRIGGER fail_about BEFORE INSERT ON memory_entities FOR EACH ROW EXECUTE FUNCTION fail_about();
  `);
  try {
    await assert.rejects(call("episode_record", { title: "Doomed", entry: "A telling that must not stay behind alone.", about: ["Shed"] }), /about refused for the test/);
    assert.equal(await n(`events`), 0);
    assert.equal(await n(`journals`), 0);
    assert.equal(await n(`memory_entities`), 0);
  } finally {
    await t.db.exec(`DROP TRIGGER fail_about ON memory_entities; DROP FUNCTION fail_about();`);
  }
  // With the cause gone the same call stands whole.
  await call("episode_record", { title: "Fine", entry: "A telling that stays.", about: ["Shed"] });
  assert.equal(await n(`events`), 1);
  assert.equal(await n(`journals`), 1);
});
