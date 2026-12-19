/**
 * Links round 6: the readers. mind_search (a link term in the ranking, Connected over every kind and the things a result is about, a
 * query that names a thing pulling the memories about it), graph_look and bond_enter (what is about a thing or a person, strongest
 * first, and the person rule), episode_recall of one happening (what it is about, its parts). With `links` off every reader is as it
 * was: none of the new lines, none of the new order.
 */

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { handleMindSearch } from "../src/tools/mind/search";
import { linkTerms, resetSearchScannersForTests } from "../src/tools/mind/search-links";
import { resetEntityNamesForTests } from "../src/tools/mind/search-entity";
import { handleEpisodeRecall } from "../src/tools/episode/recall";
import { resolveTool, resetToolSurfaceForTests } from "../src/mcp/surface";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { resetMemosForTests } from "../src/shared/memo";
import { CONNECTED_ABOUT_MAX, CONNECTED_MAX, RECALL_PARTS_MAX, SEARCH_ABOUT_NAMED, SEARCH_LINK_RANK } from "../src/shared/constants";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import { CONNECTED_HEADING } from "../src/voice/memory";
import type { Env } from "../src/types";
import { dbOf } from "../src/db";
import { vectorUpsert } from "../src/vectors";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";

// The query sits on axis 0; a memory tipped by `tilt` towards axis 1 is that much further off, and ranks below the one tipped less.
const vec = (tilt: number) => {
  const v = Array.from({ length: 768 }, () => 0);
  v[0] = 1;
  v[1] = tilt;
  const m = Math.hypot(1, tilt);
  return v.map((x) => x / m);
};

let t: TestDb;
let restoreEmbedder: () => void;
const real = { log: console.log, error: console.error };

before(async () => {
  t = await startTestDb({ MIND_API_KEY: "test-key" });
  await allowExternalFlowsForTests(t);
  restoreEmbedder = setEmbedderForTests(async () => vec(0));
});
after(async () => {
  restoreEmbedder();
  resetToolSurfaceForTests();
  await t.stop();
});
beforeEach(async () => {
  console.log = () => {};
  console.error = () => {};
  await t.db.exec(`
    TRUNCATE memory_links, memory_entities, observations, entities, people, nodes, entity_aliases, mind_self, journals, events, event_participants,
             identity, compass, threads, thread_entities, tensions, inner_entries, relational_state, lessons, predictions, images,
             embeddings, dreams, subconscious, citations, removals, relations
    RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key IN ('links', 'lessons', 'name_allow', 'embedding_provider', 'ageing');
  `);
  resetEntityNamesForTests();
  resetSearchScannersForTests();
  resetMemosForTests();
  resetToolSurfaceForTests();
  notes = 0;
  await linksOn(true);
});
afterEach(() => {
  console.log = real.log;
  console.error = real.error;
});

const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> => (await t.db.query<T>(sql, params)).rows;

async function linksOn(on: boolean): Promise<void> {
  await q(`INSERT INTO mind_settings (key, value) VALUES ('links', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`, [JSON.stringify(on)]);
  resetToolSurfaceForTests();
}

async function call(name: string, params: Record<string, unknown> = {}, env: Env = t.env): Promise<string> {
  const handler = await resolveTool(env, name);
  if (!handler) throw new Error(`Unknown tool: ${name}`);
  return handler(env, params);
}
const search = (params: Record<string, unknown>): Promise<string> => handleMindSearch(t.env, { n_results: 8, ...params });

// ---------------------------------------------------------------------------
// The world: invented things, memories of every kind, links and about rows
// ---------------------------------------------------------------------------

async function thing(name: string, type = "place"): Promise<number> {
  return (await q<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, $2) RETURNING id`, [name, type]))[0].id;
}

let notes = 0;
/** An observation filed under "Notes", tipped by `tilt` from the query (no vector when tilt is undefined: a link can name it, a search cannot find it). */
async function obs(content: string, tilt?: number, o: { filedOn?: number; filedName?: string; daysAgo?: number; eventId?: number } = {}): Promise<number> {
  if (!notes && o.filedOn === undefined) notes = await thing("Notes", "concept");
  const entity = o.filedOn ?? notes;
  const id = (await q<{ id: number }>(
    `INSERT INTO observations (entity_id, content, weight, added_at, event_id) VALUES ($1, $2, 'medium', NOW() - ($3 || ' days')::interval, $4) RETURNING id`,
    [entity, content, String(o.daysAgo ?? 3), o.eventId ?? null]))[0].id;
  if (tilt !== undefined) {
    await vectorUpsert(dbOf(t.env), [{ id: `obs-${entity}-${id}`, values: vec(tilt), model: WORKERS_EMBEDDING_MODEL, metadata: { source: "observation", entity: o.filedName ?? "Notes", content } }]);
  }
  return id;
}

async function journal(content: string, tilt?: number): Promise<number> {
  const id = (await q<{ id: number }>(`INSERT INTO journals (entry_date, content, created_at) VALUES ('2026-11-01', $1, NOW() - interval '3 days') RETURNING id`, [content]))[0].id;
  if (tilt !== undefined) await vectorUpsert(dbOf(t.env), [{ id: `journal-${id}`, values: vec(tilt), model: WORKERS_EMBEDDING_MODEL, metadata: { source: "journal", title: "2026-11-01", content } }]);
  return id;
}

const make = {
  async events(title = "the picnic"): Promise<number> {
    return (await q<{ id: number }>(`INSERT INTO events (title, known_as, written_by) VALUES ($1, 'lived', 'self') RETURNING id`, [title]))[0].id;
  },
  async lessons(text = "check the kettle", status = "kept"): Promise<number> {
    return (await q<{ id: number }>(`
      INSERT INTO lessons (text, cue_text, evidence, source, known_as, written_by, confirmed_by, status)
      VALUES ($1, $1, '[]'::jsonb, 'self', 'inferred', 'self', 'self', $2) RETURNING id`, [text, status]))[0].id;
  },
  async predictions(claim = "it will rain"): Promise<number> {
    return (await q<{ id: number }>(`INSERT INTO predictions (claim, known_as, written_by) VALUES ($1, 'lived', 'self') RETURNING id`, [claim]))[0].id;
  },
  async inner_entries(body = "to see the sea", archived = false): Promise<number> {
    return (await q<{ id: number }>(`INSERT INTO inner_entries (kind, body, known_as, written_by, archived_at) VALUES ('quiet_want', $1, 'lived', 'self', ${archived ? "NOW()" : "NULL"}) RETURNING id`, [body]))[0].id;
  },
  async threads(id = "thread-1", content = "the garden plan"): Promise<string> {
    await q(`INSERT INTO threads (id, thread_type, content) VALUES ($1, 'project', $2)`, [id, content]);
    return id;
  },
  async tensions(id = "tension-1"): Promise<string> {
    await q(`INSERT INTO tensions (id, pole_a, pole_b) VALUES ($1, 'rest', 'work')`, [id]);
    return id;
  },
  async images(): Promise<number> {
    return (await q<{ id: number }>(`INSERT INTO images (path, description, known_as, written_by) VALUES ('a.jpg', 'the stairs', 'lived', 'self') RETURNING id`))[0].id;
  },
  async identity(): Promise<number> {
    return (await q<{ id: number }>(`INSERT INTO identity (section, content) VALUES ('texture.garden', 'I tend things') RETURNING id`))[0].id;
  },
  async compass(): Promise<number> {
    return (await q<{ id: number }>(`INSERT INTO compass (kind, content) VALUES ('value', 'tend what grows') RETURNING id`))[0].id;
  },
};

type End = [string, number | string];
/** A standing link the mind wrote: from a memory to another, of a kind, at a strength. */
async function link(from: End, to: End, o: { kind?: string | null; strength?: number; status?: string; daemon?: boolean; madeDaysAgo?: number } = {}): Promise<number> {
  const daemon = o.daemon === true;
  const status = o.status ?? "confirmed";
  const kind = o.kind === undefined ? null : o.kind;
  return (await q<{ id: number }>(`
    INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by, judgment, resolved_at, strength, created_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW() - ($13 || ' days')::interval) RETURNING id`,
    [from[0], String(from[1]), to[0], String(to[1]), kind === "part_of" || kind === "taught" || kind === null ? "derivation" : "history", kind, status,
      daemon ? "derived" : "lived", daemon ? "daemon:nightlinks" : "self", daemon ? "baseline score 0.7" : null,
      status === "declined" || status === "retracted" ? new Date().toISOString() : null, o.strength ?? 1, String(o.madeDaysAgo ?? 1)]))[0].id;
}

/** An about row, by SQL. A proposal is a daemon's, an unanswered offer. */
async function about(mem: End, entityId: number, o: { role?: string; weight?: number; status?: "confirmed" | "proposed" | "declined" } = {}): Promise<void> {
  const status = o.status ?? "confirmed";
  const daemon = status === "proposed";
  await q(`INSERT INTO memory_entities (mem_table, mem_id, entity_id, role, weight, status, known_as, written_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [mem[0], String(mem[1]), entityId, o.role ?? "about", o.weight ?? 1, status, daemon ? "derived" : "lived", daemon ? "daemon:nightlinks" : "self"]);
}

/** Where a marker is, looking from the Memories section on (the Closest block above it lists the nearest by cosine alone). */
const at = (text: string, marker: string): number => text.indexOf(marker, Math.max(0, text.indexOf("**Memories:**")));
const section = (text: string, heading: string): string => {
  const from = text.indexOf(heading);
  if (from < 0) return "";
  const rest = text.slice(from + heading.length);
  const next = rest.search(/\n\*\*[A-Z]/);
  return next < 0 ? rest : rest.slice(0, next);
};
const CONNECTED = `**${CONNECTED_HEADING}:**`;
const KEPT_ABOUT = (name: string) => `**Kept as about ${name} (strongest first, not searched for):**`;

// ---------------------------------------------------------------------------
// mind_search: the link term
// ---------------------------------------------------------------------------

test("search, links on: a result linked to a strong result rises a little, past one only a hair nearer; cosine stays the main ranker", async () => {
  // Y is a hair nearer than X; Z is the strongest. X is linked to Z. FAR is much further off, and linked to Z as well.
  const z = await obs("MARK-Z strong result", 0.05);
  const y = await obs("MARK-Y a hair nearer", 0.28);
  const x = await obs("MARK-X a hair further", 0.3);
  const far = await obs("MARK-FAR much further off", 0.9);
  await link(["observations", x], ["observations", z], { kind: "continues" });
  await link(["observations", far], ["observations", z], { kind: "continues" });
  const on = await search({ query: "what happened at the kiln" });
  assert.ok(at(on, "MARK-X") < at(on, "MARK-Y"), "the linked one passes the one a hair nearer");
  assert.ok(at(on, "MARK-Y") < at(on, "MARK-FAR"), "a link is not enough to pass a much less near memory");
  assert.ok(at(on, "MARK-Z") < at(on, "MARK-X"));
  assert.ok(y > 0);

  await linksOn(false);
  const off = await search({ query: "what happened at the kiln" });
  assert.ok(at(off, "MARK-Y") < at(off, "MARK-X"), "with links off the order is the cosine's alone");
});

test("search, links on: the rise is bounded, and only a link to a strong result counts; an overturned link never lifts", async () => {
  // Pure part: the cap, the strong pool, the kinds.
  const cand = (id: number, base: number) => ({ end: { table: "observations" as const, id: String(id) }, base });
  const many = Array.from({ length: SEARCH_LINK_RANK.strongPool + 3 }, (_, i) => cand(i + 1, 1 - i * 0.01));
  const edges = many.slice(1, SEARCH_LINK_RANK.strongPool).map((c) => ({
    from: many[0].end, to: c.end, kind: "continues", strength: 1,
  }));
  const terms = linkTerms(many, edges, []);
  assert.equal(terms.get("observations:1"), SEARCH_LINK_RANK.cap, "many strong links are capped");
  assert.ok((terms.get("observations:2") ?? 0) <= SEARCH_LINK_RANK.perLink + 1e-9);
  // A link to a result outside the strong pool lifts nothing.
  const weak = many[many.length - 1];
  assert.equal(linkTerms(many, [{ from: many[1].end, to: weak.end, kind: null, strength: 1 }], []).has("observations:2"), false);
  // A faded link lifts less than a fresh one.
  const faded = linkTerms(many, [{ from: many[1].end, to: many[0].end, kind: null, strength: 0.3 }], []);
  assert.ok(Math.abs((faded.get("observations:2") ?? 0) - SEARCH_LINK_RANK.perLink * 0.3) < 1e-9);
  // Two rows about one thing count once.
  const abouts = linkTerms(many, [], [
    { memory: { table: "observations", id: "3" }, entityId: 9, weight: 1 }, { memory: { table: "observations", id: "3" }, entityId: 9, weight: 0.5 },
  ]);
  assert.ok(Math.abs((abouts.get("observations:3") ?? 0) - SEARCH_LINK_RANK.perAbout) < 1e-9);

  // Through a search: an overturned link to the strong one does not lift the memory a hair further off.
  const z = await obs("MARK-Z strong result", 0.05);
  const y = await obs("MARK-Y a hair nearer", 0.28);
  const x = await obs("MARK-X a hair further", 0.3);
  await link(["observations", x], ["observations", z], { kind: "overturned" });
  const out = await search({ query: "what happened at the kiln" });
  assert.ok(at(out, "MARK-Y") < at(out, "MARK-X"), "overturned says it replaced the other: no lift");
  assert.ok(y > 0);
});

test("search, links on: a proposal, a declined or retracted link, a shadow row never lifts; only a standing link does", async () => {
  const z = await obs("MARK-Z strong result", 0.05);
  const y = await obs("MARK-Y a hair nearer", 0.28);
  const x = await obs("MARK-X a hair further", 0.3);
  const w = await obs("MARK-W a hair further still", 0.32);
  await link(["observations", x], ["observations", z], { kind: "continues", status: "proposed", daemon: true });
  await link(["observations", w], ["observations", z], { kind: "continues", status: "declined" });
  const out = await search({ query: "what happened at the kiln" });
  assert.ok(at(out, "MARK-Y") < at(out, "MARK-X") && at(out, "MARK-X") < at(out, "MARK-W"), "no row lifted: the cosine's order");
  assert.ok(y > 0);
});

test("search, links on: a result kept as about a thing the query names rises; a mention, an offer and a person do not", async () => {
  const quill = await thing("Quillhaven");
  const sorrel = await thing("Sorrel", "person");
  const y = await obs("MARK-Y a hair nearer", 0.28);
  const x = await obs("MARK-X a hair further", 0.3);
  const w = await obs("MARK-W further again", 0.32);
  await about(["observations", x], quill, { role: "about", weight: 1 });
  const lifted = await search({ query: "the kiln at Quillhaven" });
  assert.ok(at(lifted, "MARK-X") < at(lifted, "MARK-Y"), "about the named thing: lifted");

  // A mention, and an offer not yet answered, say nothing of what a memory is about.
  await q(`DELETE FROM memory_entities`);
  await about(["observations", x], quill, { role: "mentions", weight: 0.2 });
  await about(["observations", w], quill, { status: "proposed", weight: 1 });
  const unlifted = await search({ query: "the kiln at Quillhaven" });
  assert.ok(at(unlifted, "MARK-Y") < at(unlifted, "MARK-X") && at(unlifted, "MARK-X") < at(unlifted, "MARK-W"));

  // The person rule: a person named lifts nothing.
  await q(`DELETE FROM memory_entities`);
  await about(["observations", x], sorrel, { role: "about", weight: 1 });
  const person = await search({ query: "the kiln with Sorrel" });
  assert.ok(at(person, "MARK-Y") < at(person, "MARK-X"), "a person alone cannot rank a row");
  assert.ok(y > 0);
});

// ---------------------------------------------------------------------------
// mind_search: a query that names a thing
// ---------------------------------------------------------------------------

test("search, links on: a named thing pulls the memories kept as about it, strongest first, capped, in a section of its own", async () => {
  const quill = await thing("Quillhaven");
  const lonely = await thing("Aldermere");
  await obs("MARK-OBS a kiln fact", 0.1);
  // About Quillhaven, of four kinds: the event (1), the lesson (0.8), the want (0.5), the prediction (0.4), and one beyond the cap (0.3).
  const ev = await make.events("Tea at Quillhaven");
  const lesson = await make.lessons("Check the Quillhaven roof before rain");
  const want = await make.inner_entries("to repaint the Quillhaven door");
  const pred = await make.predictions("Quillhaven will flood");
  const fifth = await make.lessons("an older Quillhaven lesson");
  await about(["events", ev], quill, { weight: 1 });
  await about(["lessons", lesson], quill, { weight: 0.8 });
  await about(["inner_entries", want], quill, { weight: 0.5 });
  await about(["predictions", pred], quill, { weight: 0.4 });
  await about(["lessons", fifth], quill, { weight: 0.3 });
  // And what it does not pull: a mention, an unanswered offer, a declined row, a retired lesson, an archived want, the thing's own observation.
  const mention = await make.lessons("MARK-MENTION only mentions it");
  const offer = await make.lessons("MARK-OFFER not answered");
  const declined = await make.lessons("MARK-DECLINED said no");
  const retired = await make.lessons("MARK-RETIRED a lesson that was retired", "retired");
  const archived = await make.inner_entries("MARK-ARCHIVED a want that is archived", true);
  await about(["lessons", mention], quill, { role: "mentions", weight: 0.9 });
  await about(["lessons", offer], quill, { status: "proposed", weight: 0.9 });
  await about(["lessons", declined], quill, { status: "declined", weight: 0.9 });
  await about(["lessons", retired], quill, { weight: 0.9 });
  await about(["inner_entries", archived], quill, { weight: 0.9 });
  await obs("MARK-OWN filed under the thing itself", undefined, { filedOn: quill, filedName: "Quillhaven" });
  // A thing the query does not name pulls nothing.
  const other = await make.lessons("MARK-OTHER about Aldermere");
  await about(["lessons", other], lonely, { weight: 1 });

  const out = await search({ query: "the kiln at Quillhaven" });
  const block = section(out, KEPT_ABOUT("Quillhaven"));
  assert.notEqual(block, "", "the section is there");
  const lines = block.split("\n").filter((l) => l.startsWith("· "));
  assert.equal(lines.length, SEARCH_ABOUT_NAMED.perThing, "capped");
  assert.match(lines[0], /^· event #\d+ \(1\): Tea at Quillhaven/);
  assert.match(lines[1], /^· lesson #\d+ \(0\.8\): Check the Quillhaven roof/);
  assert.match(lines[2], /^· want #\d+ \(0\.5\): to repaint the Quillhaven door/);
  for (const m of ["MARK-MENTION", "MARK-OFFER", "MARK-DECLINED", "MARK-RETIRED", "MARK-ARCHIVED", "MARK-OWN", "MARK-OTHER", "older Quillhaven"]) {
    assert.ok(!block.includes(m), `${m} is not pulled`);
  }
  assert.ok(at(out, KEPT_ABOUT("Quillhaven")) > at(out, "MARK-OBS"), "after the results");
});

test("search, links on: what the Memories already show is not shown again in the named thing's section; an alias names it too", async () => {
  const quill = await thing("Quillhaven");
  await q(`INSERT INTO entity_aliases (name, entity_id, made_by) VALUES ('the old quill', $1, 'self:alias')`, [quill]);
  const o = await obs("MARK-SHOWN a Quillhaven kiln fact", 0.1);
  const lesson = await make.lessons("Check the Quillhaven roof before rain");
  await about(["observations", o], quill, { weight: 1 });
  await about(["lessons", lesson], quill, { weight: 0.7 });
  const out = await search({ query: "the kiln at the old quill" });
  const block = section(out, KEPT_ABOUT("Quillhaven"));
  assert.match(block, /lesson #\d+ \(0\.7\)/);
  assert.ok(!block.includes("MARK-SHOWN"), "an observation the Memories hold is not listed twice");
  assert.ok(out.indexOf("MARK-SHOWN") >= 0);
});

test("search, links on: a person named pulls nothing (the person rule)", async () => {
  const sorrel = await thing("Sorrel", "person");
  const lesson = await make.lessons("Sorrel likes the green door");
  await about(["lessons", lesson], sorrel, { weight: 1 });
  await obs("MARK-OBS a kiln fact", 0.1);
  const out = await search({ query: "the kiln with Sorrel" });
  assert.ok(!out.includes("Kept as about"), "no section for a person");
  assert.ok(!out.includes("green door"));
});

test("search, links on: a filter that cuts the pool, or a type asked for, shows no named-thing section; links off, none ever", async () => {
  const quill = await thing("Quillhaven");
  await obs("MARK-OBS a kiln fact", 0.1);
  const lesson = await make.lessons("Check the Quillhaven roof before rain");
  await about(["lessons", lesson], quill, { weight: 1 });
  assert.match(await search({ query: "the kiln at Quillhaven" }), /Kept as about Quillhaven/);
  assert.ok(!(await search({ query: "the kiln at Quillhaven", entity: "Notes" })).includes("Kept as about"));
  assert.ok(!(await search({ query: "the kiln at Quillhaven", weight: "medium" })).includes("Kept as about"));
  await linksOn(false);
  const off = await search({ query: "the kiln at Quillhaven" });
  assert.ok(!off.includes("Kept as about") && !off.includes("roof"));
});

// ---------------------------------------------------------------------------
// mind_search: Connected
// ---------------------------------------------------------------------------

test("search, links on: Connected shows a memory of every kind a result is linked to, and says part_of in words", async () => {
  const o = await obs("MARK-HOME a kiln fact", 0.1);
  const targets: Array<[string, string | number, RegExp]> = [
    ["events", await make.events("the picnic"), /event #\d+ "the picnic"/],
    ["lessons", await make.lessons("check the kettle"), /lesson #\d+ "check the kettle"/],
    ["predictions", await make.predictions("it will rain"), /prediction #\d+ "it will rain"/],
    ["inner_entries", await make.inner_entries("to see the sea"), /want #\d+ "to see the sea"/],
    ["threads", await make.threads("thread-9", "the garden plan"), /thread #thread-9 "the garden plan"/],
    ["tensions", await make.tensions("tension-9"), /tension #tension-9 "rest \/ work"/],
    ["images", await make.images(), /image #\d+ "the stairs"/],
    ["identity", await make.identity(), /identity #\d+ "I tend things"/],
    ["compass", await make.compass(), /compass #\d+ "tend what grows"/],
  ];
  for (const [table, id, shown] of targets) {
    await q(`DELETE FROM memory_links`);
    await link(["observations", o], [table, id]);
    const out = await search({ query: "the kiln" });
    assert.ok(out.includes(CONNECTED), `Connected is there for ${table}`);
    assert.match(section(out, CONNECTED), shown, `${table} shown`);
  }
  // taught and part_of, from the shown memory.
  await q(`DELETE FROM memory_links`);
  const lesson = await make.lessons("check the oven");
  const ev = await make.events("the firing");
  await link(["observations", o], ["lessons", lesson], { kind: "taught" });
  await link(["observations", o], ["events", ev], { kind: "part_of" });
  const block = section(await search({ query: "the kiln" }), CONNECTED);
  assert.match(block, /lesson #\d+ "check the oven".*observation #\d+ taught it/);
  assert.match(block, /event #\d+ "the firing".*observation #\d+ is part of it/);
  // And with the shown memory as the larger end: the part is found, and said so.
  await q(`DELETE FROM memory_links`);
  const part = await obs("MARK-PART a bit of it");
  await link(["observations", part], ["observations", o], { kind: "part_of" });
  assert.match(section(await search({ query: "the kiln" }), CONNECTED), /observation #\d+ "MARK-PART a bit of it".*part of observation #\d+/);
});

test("search, links on: Connected is ranked by strength and capped; a lesson that was retired, a want archived, and a proposal are not shown", async () => {
  const o = await obs("MARK-HOME a kiln fact", 0.1);
  const kinds = [
    ["lessons", await make.lessons("LINK-A strongest"), 1], ["events", await make.events("LINK-B second"), 0.9],
    ["predictions", await make.predictions("LINK-C third"), 0.8], ["threads", await make.threads("thread-d", "LINK-D fourth"), 0.7],
  ] as const;
  for (const [table, id, strength] of kinds) await link(["observations", o], [table, id], { strength });
  const retired = await make.lessons("LINK-RETIRED was retired", "retired");
  const archived = await make.inner_entries("LINK-ARCHIVED is archived", true);
  const offered = await make.events("LINK-OFFERED not answered");
  await link(["observations", o], ["lessons", retired]);
  await link(["observations", o], ["inner_entries", archived]);
  await link(["observations", o], ["events", offered], { status: "proposed", daemon: true });
  const out = await search({ query: "the kiln" });
  const lines = section(out, CONNECTED).split("\n").filter((l) => l.startsWith("→ "));
  assert.equal(lines.length, CONNECTED_MAX);
  assert.match(lines[0], /LINK-A/);
  assert.match(lines[1], /LINK-B/);
  assert.match(lines[2], /LINK-C/);
  for (const m of ["LINK-D", "LINK-RETIRED", "LINK-ARCHIVED", "LINK-OFFERED"]) assert.ok(!out.includes(m), `${m} is not shown`);
});

test("search, links on: Connected also names the things a result is kept as about, strongest first, capped; a mention is not one", async () => {
  const o = await obs("MARK-HOME a kiln fact", 0.1);
  const a = await thing("Quillhaven");
  const b = await thing("Aldermere");
  const c = await thing("Brackenfell");
  const d = await thing("Corrigan Mill");
  await about(["observations", o], b, { weight: 0.6 });
  await about(["observations", o], a, { weight: 1 });
  await about(["observations", o], c, { weight: 0.3 });
  await about(["observations", o], d, { role: "mentions", weight: 0.9 });
  const block = section(await search({ query: "the kiln" }), CONNECTED);
  const lines = block.split("\n").filter((l) => l.startsWith("→ "));
  assert.equal(lines.length, CONNECTED_ABOUT_MAX);
  assert.match(lines[0], /^→ Quillhaven — observation #\d+ is about it \(1\)\./);
  assert.match(lines[1], /^→ Aldermere — observation #\d+ is about it \(0\.6\)\./);
  // Beside linked memories, the links come first.
  const lesson = await make.lessons("check the kettle");
  await link(["observations", o], ["lessons", lesson], { kind: "taught" });
  const both = section(await search({ query: "the kiln" }), CONNECTED).split("\n").filter((l) => l.startsWith("→ "));
  assert.match(both[0], /lesson #\d+ "check the kettle"/);
  assert.equal(both.length, 1 + CONNECTED_ABOUT_MAX);
});

test("search, links off: nothing new is read or shown: no link term, no named section, no about lines, part_of by its name", async () => {
  await linksOn(false);
  const quill = await thing("Quillhaven");
  const z = await obs("MARK-Z strong result", 0.05);
  const y = await obs("MARK-Y a hair nearer", 0.28);
  const x = await obs("MARK-X a hair further", 0.3);
  await link(["observations", x], ["observations", z], { kind: "continues" });
  const lesson = await make.lessons("Check the Quillhaven roof");
  await about(["lessons", lesson], quill, { weight: 1 });
  await about(["observations", x], quill, { weight: 1 });
  const ev = await make.events("the firing");
  await link(["observations", z], ["events", ev], { kind: "part_of" });
  const out = await search({ query: "the kiln at Quillhaven" });
  assert.ok(at(out, "MARK-Y") < at(out, "MARK-X"), "the cosine's order");
  assert.ok(!out.includes("Kept as about"));
  assert.ok(!/is about it/.test(out));
  assert.match(section(out, CONNECTED), /event #\d+ "the firing" — observation #\d+ part_of it, you linked these\./, "the link Connected always showed, its kind said as it was");
  assert.ok(y > 0);
});

// ---------------------------------------------------------------------------
// graph_look and bond_enter
// ---------------------------------------------------------------------------

test("graph_look: what is about a thing is ranked by weight across every kind, capped; a person's look stays a skeleton", async () => {
  const kiln = await thing("The Kiln", "object");
  const sorrel = await thing("Sorrel", "person");
  await q(`INSERT INTO observations (entity_id, content) VALUES ($1, 'The kiln is cold.')`, [kiln]);
  const lessonA = await make.lessons("Light the kiln slowly");
  const want = await make.inner_entries("to fire the kiln at dawn");
  const ev = await make.events("The first firing");
  const pred = await make.predictions("the kiln will crack");
  const j = await journal("Sorrel and I fired the kiln.");
  await about(["events", ev], kiln, { weight: 1 });
  await about(["lessons", lessonA], kiln, { weight: 0.8 });
  await about(["inner_entries", want], kiln, { weight: 0.5 });
  await about(["journals", j], kiln, { weight: 0.4 });
  await about(["predictions", pred], kiln, { weight: 0.3 });
  await about(["journals", j], sorrel, { weight: 0.6 });
  const look = await call("graph_look", { name: "The Kiln" });
  const lines = look.slice(look.indexOf("About this:")).split("\n").filter((l) => l.startsWith("· "));
  assert.match(lines[0], /^· event #\d+ \(1\)/);
  assert.match(lines[1], /^· lesson #\d+ \(0\.8\)/);
  assert.match(lines[2], /^· want #\d+ \(0\.5\)/);
  assert.match(lines[3], /^· journal #\d+ \(0\.4\)/);
  assert.match(lines[4], /^· prediction #\d+ \(0\.3\)/);
  // The person rule: a skeleton and a pointer; none of the memories about them.
  const person = await call("graph_look", { name: "Sorrel" });
  assert.match(person, /search \{view: "person", name: "Sorrel"\}/);
  assert.ok(!person.includes("About this") && !person.includes("fired the kiln"));
  // Off: nothing of it.
  await linksOn(false);
  assert.ok(!(await call("graph_look", { name: "The Kiln" })).includes("About this"));
});

test("bond_enter: the memories about the person feed the room, strongest first; the glance leaves them out; links off, none", async () => {
  const sorrel = await thing("Sorrel", "person");
  await q(`INSERT INTO observations (entity_id, content, added_at) VALUES ($1, 'Sorrel brought bread.', NOW() - interval '1 day')`, [sorrel]);
  const lesson = await make.lessons("Ask Sorrel before painting");
  const want = await make.inner_entries("to walk with Sorrel");
  const j = await journal("Sorrel and I painted the door.");
  await about(["journals", j], sorrel, { weight: 0.6 });
  await about(["lessons", lesson], sorrel, { weight: 0.9 });
  await about(["inner_entries", want], sorrel, { weight: 0.3 });
  const room = await call("bond_enter", { name: "Sorrel" });
  const block = room.slice(room.indexOf("About this:"));
  const lines = block.split("\n").filter((l) => l.startsWith("· ")).slice(0, 3);
  assert.ok(lines.length === 3, room);
  assert.match(lines[0], /^· lesson #\d+ \(0\.9\)/);
  assert.match(lines[1], /^· journal #\d+ \(0\.6\)/);
  assert.match(lines[2], /^· want #\d+ \(0\.3\)/);
  assert.match(room, /Sorrel brought bread/, "what the room showed before is still there");
  assert.ok(room.indexOf("About this:") < room.indexOf("Sorrel brought bread"), "the about rows come before the recent moments");
  assert.ok(!(await call("bond_enter", { name: "Sorrel", depth: "glance" })).includes("About this"));
  await linksOn(false);
  const off = await call("bond_enter", { name: "Sorrel" });
  assert.ok(!off.includes("About this") && off.includes("Sorrel brought bread"));
});

// ---------------------------------------------------------------------------
// episode_recall
// ---------------------------------------------------------------------------

test("episode_recall of a happening, links on: what it is about, strongest first, and its parts; a part listed as a memory is not shown twice", async () => {
  const quill = await thing("Quillhaven");
  const kiln = await thing("The Kiln", "object");
  const mill = await thing("Corrigan Mill");
  const ev = await make.events("The firing");
  const whole = await make.events("The week of fires");
  await about(["events", ev], kiln, { weight: 0.6 });
  await about(["events", ev], quill, { weight: 1 });
  await about(["events", ev], mill, { role: "mentions", weight: 0.2 });
  const kept = await obs("MARK-KEPT filed with the happening", undefined, { eventId: ev });
  const partObs = await obs("MARK-PART-OBS a part kept by link");
  const partWant = await make.inner_entries("MARK-PART-WANT a want that is part of it");
  const deadWant = await make.inner_entries("MARK-DEAD-WANT archived", true);
  const keptToo = await obs("MARK-KEPT-TOO filed and linked", undefined, { eventId: ev });
  await link(["observations", partObs], ["events", ev], { kind: "part_of", strength: 1 });
  await link(["inner_entries", partWant], ["events", ev], { kind: "part_of", strength: 0.8 });
  await link(["inner_entries", deadWant], ["events", ev], { kind: "part_of" });
  await link(["observations", keptToo], ["events", ev], { kind: "part_of" });
  await link(["events", ev], ["events", whole], { kind: "part_of" });
  // A proposal and a link of another kind are not parts.
  const offered = await obs("MARK-OFFERED not answered");
  await link(["observations", offered], ["events", ev], { kind: "part_of", status: "proposed", daemon: true });
  const other = await obs("MARK-OTHER only continues");
  await link(["observations", other], ["events", ev], { kind: "continues" });

  const out = await handleEpisodeRecall(t.env, { event_id: ev });
  assert.match(out, /^About: Quillhaven \(1\); The Kiln \(0\.6\); Corrigan Mill \(0\.2, mentioned\)$/m);
  const parts = section(out, "**Parts (2):**").split("\n").filter((l) => l.startsWith("· "));
  assert.equal(parts.length, 2);
  assert.match(parts[0], /^· observation #\d+: MARK-PART-OBS/);
  assert.match(parts[1], /^· want #\d+: MARK-PART-WANT/);
  assert.equal((out.match(/MARK-KEPT-TOO/g) ?? []).length, 1, "listed once, as a memory of the happening");
  assert.ok(out.includes("MARK-KEPT filed with the happening"));
  assert.match(out, /Part of: event #\d+ "The week of fires"/);
  for (const m of ["MARK-DEAD-WANT", "MARK-OFFERED", "MARK-OTHER"]) assert.ok(!out.includes(m), `${m} is not a part`);
  assert.ok(kept > 0);
});

test("episode_recall, links on: the parts are capped and counted; no row is written and no link stamped by reading", async () => {
  const ev = await make.events("The long build");
  for (let i = 0; i < RECALL_PARTS_MAX + 3; i++) {
    const o = await obs(`MARK-P${i} part number ${i}`);
    await link(["observations", o], ["events", ev], { kind: "part_of", strength: 1 - i * 0.01 });
  }
  const before = await q(`SELECT id, strength, last_followed_at FROM memory_links ORDER BY id`);
  const counts = async () => (await q<{ n: number }>(`SELECT (SELECT count(*) FROM memory_links) + (SELECT count(*) FROM memory_entities) + (SELECT count(*) FROM observations WHERE access_count > 0) AS n`))[0].n;
  const rowsBefore = Number(await counts());
  const out = await handleEpisodeRecall(t.env, { event_id: ev });
  assert.match(out, new RegExp(`\\*\\*Parts \\(${RECALL_PARTS_MAX + 3}\\):\\*\\*`));
  assert.equal(out.split("\n").filter((l) => /^· observation #\d+: MARK-P/.test(l)).length, RECALL_PARTS_MAX);
  assert.match(out, /^· \.\.\.\(3 more\)$/m);
  assert.ok(out.indexOf("MARK-P0 ") >= 0 && out.indexOf("MARK-P7 ") >= 0 && out.indexOf("MARK-P8 ") < 0, "the strongest links are the ones shown");
  assert.deepEqual(await q(`SELECT id, strength, last_followed_at FROM memory_links ORDER BY id`), before, "no link stamped as followed");
  assert.equal(Number(await counts()), rowsBefore, "nothing written");
});

test("episode_recall, links off: a happening is shown as it was, with no about line and no parts", async () => {
  await linksOn(false);
  const quill = await thing("Quillhaven");
  const ev = await make.events("The firing");
  await about(["events", ev], quill, { weight: 1 });
  const o = await obs("MARK-PART-OBS a part kept by link");
  await link(["observations", o], ["events", ev], { kind: "part_of" });
  const out = await handleEpisodeRecall(t.env, { event_id: ev });
  assert.match(out, /=== HAPPENING #\d+ ===/);
  assert.ok(!out.includes("About:") && !out.includes("Parts") && !out.includes("MARK-PART-OBS"));
});
