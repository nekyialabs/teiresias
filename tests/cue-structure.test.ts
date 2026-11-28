// The structure lane of the cue (src/shared/cue-structure.ts), dry run only. The ranking is pure and tested on numbers worked by hand;
// the reading is tested on a small invented mind in a real (PGlite) database with the real migrations, and the same fake embedder as
// tests/cue.test.ts: a text with "[c=0.60]" in it is at cosine 0.60 from every question.
import assert from "node:assert/strict";
import test, { after, before, beforeEach } from "node:test";

import { dbOf } from "../src/db";
import { cueFor, forgetCueCounts } from "../src/shared/cue";
import { cueTalliesSettled } from "../src/shared/cue-days";
import {
  CUE_GATE_HOUSE, STRUCTURE_HOP_DATED_BOOST, STRUCTURE_HOP_STRENGTH_DEFAULT, STRUCTURE_ROLE_WEIGHT, STRUCTURE_TOP, STRUCTURE_WIDE_ANCHOR_ROWS,
} from "../src/shared/cue-defaults";
import {
  hopFactor, rankStructure, recencyFactor, structureScore, type PoolRow, type StructureBlock, type StructureWhy,
} from "../src/shared/cue-structure";
import { forgetAllSeen } from "../src/shared/cue-seen";
import { workersProvider } from "../src/shared/embedding-providers";
import { getEmbeddings, setEmbeddingProvidersForTests } from "../src/shared/mind-helpers";
import { observationVectorItem, observationVectorText } from "../src/shared/observation-vector";
import { modelOfVector } from "../src/shared/embedding-models";
import { journalVectorItem } from "../src/memory/journals";
import { vectorUpsert } from "../src/vectors";
import type { Env } from "../src/types";
import { startTestDb, type TestDb } from "./helpers/test-db";

const DAY = 86_400_000;
const AS_OF = "2026-11-10T12:00:00.000Z";
const asOfDate = new Date(AS_OF);
const near = (a: number, b: number, message?: string): void => assert.ok(Math.abs(a - b) < 1e-4, `${message ?? ""} ${a} is not ${b}`);

// ---------------------------------------------------------------------------
// The pure parts
// ---------------------------------------------------------------------------

const why = (anchor: number, role: StructureWhy["role"], extra: Partial<StructureWhy> = {}): StructureWhy => ({ anchor_id: anchor, anchor: `thing ${anchor}`, role, ...extra });
const row = (id: string, whys: StructureWhy[], over: Partial<PoolRow> = {}): PoolRow => ({
  id, kind: "journal", createdAt: asOfDate, salience: 1, line: `· journal ${id}`, day: null, words: `words ${id}`, whys, ...over,
});
const thing = (id: number, type = "concept") => ({ id, name: `thing ${id}`, type });
const rank = (rows: PoolRow[], cosines: Record<string, number | null>, over: { anchors?: Array<{ id: number; name: string; type: string }>; hasQuery?: boolean } = {}): StructureBlock =>
  rankStructure({
    anchors: over.anchors ?? [thing(1)], skipped: [], rows, cosines: new Map(Object.entries(cosines)), hasQuery: over.hasQuery ?? true, asOf: asOfDate,
  });

test("the first guesses are written down: roles 1, 1, 0.5, 0.4; a hop's strength 0.5, x1.25 when dated; 30 rows wide; three lines", () => {
  assert.deepEqual({ ...STRUCTURE_ROLE_WEIGHT }, { about: 1, on: 1, mentions: 0.5, hop: 0.4 });
  assert.equal(STRUCTURE_HOP_STRENGTH_DEFAULT, 0.5);
  assert.equal(STRUCTURE_HOP_DATED_BOOST, 1.25);
  assert.equal(STRUCTURE_WIDE_ANCHOR_ROWS, 30);
  assert.equal(STRUCTURE_TOP, 3);
  assert.equal(CUE_GATE_HOUSE.cosineStrong, 0.55);
});

test("hop factor: the relation's strength (0.5 when it has none), x1.25 within 30 days of as_of, 1 for a way that is not a hop", () => {
  assert.equal(hopFactor(why(1, "about"), asOfDate), 1);
  assert.equal(hopFactor(why(1, "hop", { strength: null }), asOfDate), 0.5);
  assert.equal(hopFactor(why(1, "hop"), asOfDate), 0.5);
  assert.equal(hopFactor(why(1, "hop", { strength: 0.8 }), asOfDate), 0.8);
  near(hopFactor(why(1, "hop", { strength: null, dated: "2026-10-12" }), asOfDate), 0.625, "29 days before");
  near(hopFactor(why(1, "hop", { strength: null, dated: "2026-10-11T12:00:00Z" }), asOfDate), 0.625, "exactly 30 days before");
  assert.equal(hopFactor(why(1, "hop", { strength: null, dated: "2026-10-09" }), asOfDate), 0.5, "32 days before");
  near(hopFactor(why(1, "hop", { strength: 0.8, dated: "2026-11-01" }), asOfDate), 1.0, "0.8 x 1.25");
  assert.equal(hopFactor(why(1, "hop", { strength: null, dated: "not a date" }), asOfDate), 0.5);
});

test("recency: 0.5 ^ (age in days / 180), from the row's creation", () => {
  assert.equal(recencyFactor(asOfDate, asOfDate), 1);
  near(recencyFactor(new Date(asOfDate.getTime() - 180 * DAY), asOfDate), 0.5);
  near(recencyFactor(new Date(asOfDate.getTime() - 360 * DAY), asOfDate), 0.25);
  assert.equal(recencyFactor(new Date(asOfDate.getTime() + DAY), asOfDate), 1, "a row from after as_of cannot be in the pool; it would count as new");
});

test("structure score = role weight x hop factor x recency x salience", () => {
  const created = new Date(asOfDate.getTime() - 180 * DAY);
  near(structureScore(why(1, "about"), { createdAt: created, salience: 1 }, asOfDate), 0.5);
  near(structureScore(why(1, "mentions"), { createdAt: created, salience: 1 }, asOfDate), 0.25);
  near(structureScore(why(1, "on"), { createdAt: created, salience: 2 / 3 }, asOfDate), 0.5 * 2 / 3);
  near(structureScore(why(1, "hop", { strength: null }), { createdAt: asOfDate, salience: 1 }, asOfDate), 0.2);
  near(structureScore(why(1, "hop", { strength: null, dated: "2026-11-01" }), { createdAt: asOfDate, salience: 1 }, asOfDate), 0.25);
});

test("final score = s x cosine; a negative cosine counts 0; a row with no vector counts 0.5 and says cosine null", () => {
  const block = rank([
    row("a", [why(1, "about")]), row("b", [why(1, "about")]), row("c", [why(1, "about")]),
  ], { a: 0.8, b: -0.3, c: null });
  const by = Object.fromEntries(block.candidates.map((c) => [c.id, c]));
  near(by.a.score, 0.8);
  near(by.c.score, 0.5);
  assert.equal(by.c.cosine, null);
  assert.equal(by.b.score, 0);
  assert.equal(by.b.cosine, -0.3, "the cosine is shown as it is, only its use is cut at 0");
  assert.deepEqual(block.candidates.map((c) => c.id), ["a", "c", "b"]);
  assert.equal(block.cosine, "query");
});

test("no query vector at all: every row uses 0.5, the answer says cosine none, and the strong bar rescues nothing", () => {
  const block = rank([
    row("narrow", [why(1, "about")]),
    row("wide-strong", [why(2, "about")]),
  ], { narrow: 0.9, "wide-strong": 0.9 }, { anchors: [thing(1), thing(2, "person")], hasQuery: false });
  assert.equal(block.cosine, "none");
  assert.deepEqual(block.candidates.map((c) => c.id), ["narrow"], "the row of the person anchor is dropped: its cosine could not rescue it");
  assert.equal(block.candidates[0].cosine, null);
  near(block.candidates[0].score, 0.5, "s (1) x 0.5");
  assert.equal(block.dropped_wide, 1);
});

test("a person is a wide anchor: its row alone is dropped, kept by a second anchor, kept by the strong bar (0.55, inclusive)", () => {
  const anchors = [thing(1, "person"), thing(2, "person"), thing(3)];
  const block = rank([
    row("alone", [why(1, "about")]),
    row("alone-strong", [why(1, "about")]),
    row("alone-just-under", [why(1, "about")]),
    row("two-wide", [why(1, "about"), why(2, "mentions")]),
    row("wide-and-narrow", [why(1, "about"), why(3, "about")]),
  ], { alone: 0.3, "alone-strong": 0.55, "alone-just-under": 0.5499, "two-wide": 0.3, "wide-and-narrow": 0.3 }, { anchors });
  assert.deepEqual(block.candidates.map((c) => c.id).sort(), ["alone-strong", "two-wide", "wide-and-narrow"]);
  assert.equal(block.dropped_wide, 2, "alone and alone-just-under");
  assert.deepEqual(block.anchors.map((a) => [a.id, a.wide, a.rows]), [[1, true, 5], [2, true, 1], [3, false, 1]]);
});

test("an AI mind (peer_ai) is a wide anchor too", () => {
  const block = rank([row("alone", [why(1, "about")]), row("strong", [why(1, "about")])], { alone: 0.3, strong: 0.6 }, { anchors: [thing(1, "peer_ai")] });
  assert.deepEqual(block.candidates.map((c) => c.id), ["strong"]);
  assert.equal(block.anchors[0].wide, true);
  assert.equal(block.dropped_wide, 1);
  assert.equal(rank([row("a", [why(1, "about")])], { a: 0.3 }, { anchors: [thing(1, "place")] }).anchors[0].wide, false);
});

test("pool: every kept row in order with its place, then the wide-dropped rows flagged; ids only, no words; absent unless asked", () => {
  const anchors = [thing(1, "person"), thing(3)];
  const rows = [
    row("dropped-low", [why(1, "mentions")]),
    row("dropped-high", [why(1, "about")]),
    row("k1", [why(3, "about")]),
    row("k2", [why(3, "mentions")]),
    row("k3", [why(3, "hop", { relation: "part_of", via: "thing 9" })]),
    row("k4", [why(1, "about"), why(3, "hop")]),
  ];
  const cosines = new Map<string, number | null>(Object.entries({ "dropped-low": 0.3, "dropped-high": 0.2, k1: 0.8, k2: 0.7, k3: 0.6, k4: 0.1 }));
  const asked = rankStructure({ anchors, skipped: [], rows, cosines, hasQuery: true, asOf: asOfDate, withPool: true });
  assert.ok(asked.pool, "the pool is listed when asked");
  const pool = asked.pool!;
  assert.equal(pool.length, rows.length, "every row the lane reached, kept or dropped");
  assert.deepEqual(pool.filter((p) => !p.dropped_wide).map((p) => [p.id, p.place]), [["k1", 1], ["k2", 2], ["k3", 3], ["k4", 4]]);
  assert.deepEqual(asked.candidates.map((c) => c.id), ["k1", "k2", "k3"], "the candidates are the pool's first three places");
  assert.deepEqual(pool.filter((p) => p.dropped_wide).map((p) => [p.id, p.place, p.score]), [["dropped-high", null, null], ["dropped-low", null, null]], "dropped rows last, higher s first, no place, no score");
  assert.equal(asked.dropped_wide, 2);
  assert.deepEqual(pool.find((p) => p.id === "k4")!.why.map((w) => w.role), ["about", "hop"], "every way it got there, strongest first");
  for (const p of pool) assert.deepEqual(Object.keys(p).sort(), ["cosine", "dropped_wide", "id", "kind", "place", "s", "score", "why"], "ids and numbers, never words");
  assert.equal(rankStructure({ anchors, skipped: [], rows, cosines, hasQuery: true, asOf: asOfDate }).pool, undefined, "absent unless asked");
  assert.deepEqual(rankStructure({ anchors: [], skipped: [], rows: [], cosines: new Map(), hasQuery: true, asOf: asOfDate, withPool: true }).pool, [], "no anchor: an empty pool");
});

test("an anchor that reaches more than 30 rows is wide, 30 is not", () => {
  const many = (n: number): PoolRow[] => Array.from({ length: n }, (_, i) => row(`r${i}`, [why(1, "on")]));
  const thirty = rank(many(30), Object.fromEntries(many(30).map((r) => [r.id, 0.3])));
  assert.equal(thirty.anchors[0].wide, false);
  assert.equal(thirty.dropped_wide, 0);
  assert.equal(thirty.candidates.length, 3);
  const thirtyOne = rank(many(31), Object.fromEntries(many(31).map((r) => [r.id, 0.3])));
  assert.equal(thirtyOne.anchors[0].wide, true);
  assert.equal(thirtyOne.anchors[0].rows, 31);
  assert.equal(thirtyOne.dropped_wide, 31);
  assert.equal(thirtyOne.silent, "nothing-passed");
  assert.deepEqual(thirtyOne.candidates, []);
  // The one that is strongly like the message still stands.
  const rescued = rank(many(31), { ...Object.fromEntries(many(31).map((r) => [r.id, 0.3])), r7: 0.7 });
  assert.deepEqual(rescued.candidates.map((c) => c.id), ["r7"]);
  assert.equal(rescued.dropped_wide, 30);
});

test("silence: no anchors, anchors with nothing left, and else null", () => {
  assert.equal(rankStructure({ anchors: [], skipped: [], rows: [], cosines: new Map(), hasQuery: true, asOf: asOfDate }).silent, "no-anchor");
  assert.equal(rank([], {}).silent, "nothing-passed");
  assert.equal(rank([row("a", [why(1, "about")])], { a: 0.4 }).silent, null);
});

test("a row reached several ways keeps its highest s and lists every why, the strongest first", () => {
  const r = row("a", [why(1, "mentions"), why(1, "about"), why(2, "hop", { relation: "beside", via: "x", strength: null })]);
  const block = rank([r], { a: 0.5 }, { anchors: [thing(1), thing(2)] });
  assert.equal(block.candidates.length, 1);
  near(block.candidates[0].s, 1);
  assert.deepEqual(block.candidates[0].why.map((w) => w.role), ["about", "mentions", "hop"]);
});

test("the top three, best first; a tie goes to the higher s, then the newer row", () => {
  const older = new Date(asOfDate.getTime() - 5 * DAY);
  // Final scores: 0.5 for every one of a, b, c, d; e is lower. a: s 1 x 0.5; b: s 0.5 x 1.0; c and d: s 1 x 0.5 (c older).
  const block = rank([
    row("e", [why(1, "about")]),
    row("b", [why(1, "mentions")]),
    row("c", [why(1, "about")], { createdAt: new Date(asOfDate.getTime() - 1e3), salience: 1 }),
    row("d", [why(1, "about")]),
    row("a", [why(1, "about")], { createdAt: older }),
  ], { a: 0.5 / recencyFactor(older, asOfDate), b: 1, c: 0.5 / recencyFactor(new Date(asOfDate.getTime() - 1e3), asOfDate), d: 0.5, e: 0.2 });
  assert.equal(block.candidates.length, 3, "only three");
  assert.deepEqual(block.candidates.map((c) => c.rank), [1, 2, 3]);
  // a, c, d are s x cosine = about 0.5 each (s differs by recency only); b has the lower s at the same score.
  near(block.candidates[0].score, 0.5);
  assert.ok(block.candidates.every((c, i, all) => i === 0 || all[i - 1].score >= c.score - 1e-9), "never a lower score above a higher");
  assert.ok(!block.candidates.some((c) => c.id === "e"), "the lowest is not shown");
});

// ---------------------------------------------------------------------------
// The reading, on a small invented mind
// ---------------------------------------------------------------------------

const DIM = 768;
const axis = (k: number): number[] => { const v = new Array<number>(DIM).fill(0); v[k % DIM] = 1; return v; };
function hash(text: string): number {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return h;
}
function fakeVector(text: string, task: string): number[] {
  if (task === "query") return axis(0);
  const m = /\[c=([0-9.]+)\]/.exec(text);
  const k = 1 + (hash(text) % (DIM - 1));
  if (!m) return axis(k);
  const c = Number(m[1]);
  const v = axis(k).map((x) => x * Math.sqrt(1 - c * c));
  v[0] = c;
  return v;
}

let t: TestDb;
let env: Env;
let restore: () => void = () => undefined;
let queryAsked = 0;
const ids: Record<string, number> = {};

before(async () => {
  t = await startTestDb();
  env = { ...t.env, MIND_API_KEY: "structure-lane-key" } as unknown as Env;
});
after(async () => { restore(); await t.stop(); });

async function setting(key: string, value: unknown): Promise<void> {
  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key, JSON.stringify(value)]);
}

async function entity(name: string, type: string, aliases: string[] = []): Promise<number> {
  const id = (await dbOf(env).one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, $2) RETURNING id`, [name, type]))!.id;
  for (const a of aliases) await t.db.query(`INSERT INTO entity_aliases (name, entity_id, made_by) VALUES ($1, $2, 'self:alias')`, [a, id]);
  ids[name] = id;
  return id;
}

beforeEach(async () => {
  restore();
  restore = setEmbeddingProvidersForTests({
    workers: { model: workersProvider.model, async embed(_e, texts, task) { queryAsked += task === "query" ? texts.length : 0; return texts.map((x) => fakeVector(x, task)); } },
  });
  queryAsked = 0;
  forgetAllSeen();
  forgetCueCounts();
  await cueTalliesSettled();
  await t.db.exec(`DELETE FROM relations; DELETE FROM memory_entities; DELETE FROM entity_aliases; DELETE FROM events; DELETE FROM predictions; DELETE FROM lessons;
    DELETE FROM embeddings; DELETE FROM observations; DELETE FROM journals; DELETE FROM entities; DELETE FROM mind_settings WHERE key IN ('cue', 'external_embedding', 'links')`);
  await setting("external_embedding", true);
  await setting("links", true);
  await entity("Fennwick", "place");
  await entity("Brindle", "concept", ["Tessel"]);
  await entity("Cobalt", "concept");
  await entity("Larder", "concept");
  await entity("Mara", "person");
  await entity("Jonas", "person");
  await entity("Pim Hale", "person", ["Pim"]);
  await entity("Pim Rook", "person", ["pim"]);
});

const ago = (days: number): string => new Date(asOfDate.getTime() - days * DAY).toISOString();

/** An observation filed on `on`, made `days` before as_of, with its vector. */
async function obs(on: string, content: string, days = 0, over: { weight?: string; archived?: boolean; vector?: boolean } = {}): Promise<{ id: number; vectorId: string }> {
  const row = await dbOf(env).one<{ id: number }>(
    `INSERT INTO observations (entity_id, content, weight, added_at, archived_at) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [ids[on], content, over.weight ?? "medium", ago(days), over.archived ? new Date() : null]);
  if (over.vector !== false) {
    const [vector] = await getEmbeddings(env, [observationVectorText({ entityName: on, content })]);
    await vectorUpsert(dbOf(env), [observationVectorItem({
      entityId: ids[on], observationId: row!.id, entityName: on, content, context: "default", weight: over.weight ?? "medium", certainty: "believed", source: "conversation", addedAt: ago(days),
    }, vector)]);
  }
  return { id: row!.id, vectorId: `obs-${ids[on]}-${row!.id}` };
}

async function journal(content: string, days = 0): Promise<{ id: number; vectorId: string }> {
  const row = await dbOf(env).one<{ id: number }>(`INSERT INTO journals (entry_date, content, created_at) VALUES ('2026-11-02', $1, $2) RETURNING id`, [content, ago(days)]);
  const [vector] = await getEmbeddings(env, [content]);
  await vectorUpsert(dbOf(env), [journalVectorItem({ id: row!.id, entry: content, entryDate: "2026-11-02", addedAt: ago(days) }, vector)]);
  return { id: row!.id, vectorId: `journal-${row!.id}` };
}

async function link(table: string, id: number | string, thing: string, role = "about", status = "confirmed"): Promise<void> {
  await t.db.query(`INSERT INTO memory_entities (mem_table, mem_id, entity_id, role, status, written_by) VALUES ($1, $2, $3, $4, $5, 'self')`, [table, String(id), ids[thing], role, status]);
}

async function relate(from: string, to: string, type: string, happened: string | null = null): Promise<void> {
  await t.db.query(`INSERT INTO relations (from_entity, to_entity, relation_type, from_entity_id, to_entity_id, happened_at) VALUES ($1, $2, $3, $4, $5, $6)`, [from, to, type, ids[from], ids[to], happened]);
}

const MESSAGE = "what do we remember about Fennwick and Tessel lately";
/** A message that names one thing and has content words enough for the cue. */
const FENN = "recall Fennwick lanterns during autumn mornings";

async function lane(message = MESSAGE, options: { asOf?: string | null; budget?: number } = {}): Promise<StructureBlock> {
  const asOf = options.asOf === null ? undefined : options.asOf ?? AS_OF;
  const answer = await cueFor(env, { message }, { dry: asOf ? { asOf } : {}, lanes: "structure", ...(options.budget !== undefined ? { structureBudgetMs: options.budget } : {}) });
  assert.ok(answer.dry?.structure, "the report has a structure block");
  return answer.dry!.structure!;
}

test("anchors by name and by alias; an ambiguous name is skipped and said so; the block's shape", async () => {
  const j = await journal("The lamp at Fennwick was lit [c=0.70]");
  await link("journals", j.id, "Fennwick");
  const block = await lane("Fennwick and Tessel and Pim came by, lately and often");
  assert.deepEqual(block.anchors.map((a) => [a.name, a.type, a.wide]).sort(), [["Brindle", "concept", false], ["Fennwick", "place", false]], "Tessel is Brindle's alias");
  assert.deepEqual(block.skipped_names.map((s) => [s.name, s.reason]), [["Pim", "shared"]], "Pim belongs to two things");
  assert.equal(block.graph_as_of, "now");
  assert.equal(block.cosine, "query");
  assert.equal(block.silent, null);
  assert.deepEqual(Object.keys(block).sort(), ["anchors", "candidates", "cosine", "dropped_wide", "graph_as_of", "silent", "skipped_names"]);
  assert.deepEqual(Object.keys(block.candidates[0]).sort(), ["cosine", "day", "id", "kind", "line", "rank", "s", "score", "why", "words"]);
  assert.equal(block.candidates[0].id, j.vectorId);
});

test("about, mentions, on and a dated hop each reach a row, with the scores worked by hand", async () => {
  const about = await journal("A journal about the lamp [c=0.50]");
  const mention = await journal("A journal that only mentions the lamp [c=0.50]");
  const filed = await obs("Fennwick", "An observation filed on Fennwick [c=0.50]");
  const hop = await journal("A journal about the Cobalt kiln [c=0.50]");
  const hopOn = await obs("Cobalt", "An observation filed on Cobalt [c=0.50]", 0, { weight: "heavy" });
  await link("journals", about.id, "Fennwick", "about");
  await link("journals", mention.id, "Fennwick", "mentions");
  await link("journals", hop.id, "Cobalt", "about");
  await relate("Fennwick", "Cobalt", "beside", ago(10));
  const block = await lane(FENN);
  assert.equal(block.anchors[0].rows, 5, "the anchor reaches five rows: about, mentions, on, and two by a hop");
  assert.equal(block.candidates.length, 3, "the top three of them");
  // Final = s x 0.5 (the cosine of each, from [c=0.50]).
  assert.deepEqual(block.candidates.map((c) => c.id), [about.vectorId, filed.vectorId, mention.vectorId]);
  near(block.candidates[0].s, 1.0, "about: 1.0");
  near(block.candidates[0].score, 0.5);
  assert.deepEqual(block.candidates[0].why.map((w) => w.role), ["about"]);
  near(block.candidates[1].s, 2 / 3, "on: 1.0 x salience 2/3 (a medium observation)");
  assert.deepEqual(block.candidates[1].why.map((w) => w.role), ["on"]);
  near(block.candidates[2].s, 0.5, "mentions: 0.5");
  assert.deepEqual(block.candidates[2].why, [{ anchor_id: ids.Fennwick, anchor: "Fennwick", role: "mentions" }]);
  // The two hops, alone.
  await t.db.query(`DELETE FROM memory_entities WHERE mem_table = 'journals' AND mem_id <> $1`, [String(hop.id)]);
  await t.db.query(`DELETE FROM observations WHERE id = $1`, [filed.id]);
  const hops = await lane(FENN);
  const by = Object.fromEntries(hops.candidates.map((c) => [c.id, c]));
  assert.deepEqual(Object.keys(by).sort(), [hop.vectorId, hopOn.vectorId].sort());
  near(by[hop.vectorId].s, 0.25, "hop: 0.4 x strength 0.5 x 1.25 (dated 10 days before as_of)");
  assert.deepEqual(by[hop.vectorId].why, [{ anchor_id: ids.Fennwick, anchor: "Fennwick", role: "hop", relation: "beside", via: "Cobalt", strength: null, dated: ago(10).slice(0, 10) }]);
  near(by[hopOn.vectorId].s, 0.25, "an observation filed on the far thing is a hop too: 0.4 x 0.5 x 1.25 x salience 1 (heavy)");
  assert.deepEqual(by[hopOn.vectorId].why.map((w) => w.role), ["hop"]);
});

test("a hop through a relation with no date is 0.4 x 0.5, and one dated long ago the same; a relation is read in either direction", async () => {
  const a = await journal("A journal about Cobalt [c=0.50]");
  const b = await journal("A journal about Larder [c=0.50]");
  await link("journals", a.id, "Cobalt");
  await link("journals", b.id, "Larder");
  await relate("Cobalt", "Fennwick", "feeds");
  await relate("Fennwick", "Larder", "stocks", ago(400));
  const block = await lane(FENN);
  const by = Object.fromEntries(block.candidates.map((c) => [c.id, c]));
  near(by[a.vectorId].s, 0.2, "undated, the other way round");
  assert.equal(by[a.vectorId].why[0].dated, undefined);
  near(by[b.vectorId].s, 0.2, "dated 400 days before: not within 30 days, no boost");
  assert.equal(by[b.vectorId].why[0].dated, ago(400).slice(0, 10));
});

test("as_of leaves out a row made after it, whatever its kind; without as_of the message's own time is now", async () => {
  const early = await journal("An early journal [c=0.60]", 3);
  const late = await journal("A later journal [c=0.60]", -2);
  const lateObs = await obs("Fennwick", "A later observation [c=0.60]", -1);
  await link("journals", early.id, "Fennwick");
  await link("journals", late.id, "Fennwick");
  const then = await lane(FENN);
  assert.deepEqual(then.candidates.map((c) => c.id), [early.vectorId]);
  const now = await lane(FENN, { asOf: null });
  assert.deepEqual(now.candidates.map((c) => c.id).sort(), [early.vectorId, late.vectorId, lateObs.vectorId].sort());
});

test("links and relations are read as they are now: a relation made after as_of still leads a hop; the rows are cut at as_of", async () => {
  const j = await journal("A journal about Cobalt [c=0.60]", 2);
  await link("journals", j.id, "Cobalt");
  await t.db.query(`INSERT INTO relations (from_entity, to_entity, relation_type, from_entity_id, to_entity_id, created_at) VALUES ('Fennwick', 'Cobalt', 'beside', $1, $2, $3)`, [ids.Fennwick, ids.Cobalt, new Date(asOfDate.getTime() + 10 * DAY)]);
  const block = await lane(FENN);
  assert.equal(block.graph_as_of, "now");
  assert.deepEqual(block.candidates.map((c) => c.id), [j.vectorId]);
});

test("only confirmed links count; proposed and declined do not, nor an archived, superseded or the daemon's row; with links off, no links are read", async () => {
  const confirmed = await journal("Confirmed [c=0.60]");
  const proposed = await journal("Proposed [c=0.60]");
  const declined = await journal("Declined [c=0.60]");
  await link("journals", confirmed.id, "Fennwick");
  await link("journals", proposed.id, "Fennwick", "about", "proposed");
  await link("journals", declined.id, "Fennwick", "about", "declined");
  const archived = await obs("Larder", "Archived [c=0.60]", 0, { archived: true });
  const gone = await obs("Larder", "Superseded [c=0.60]");
  await t.db.query(`UPDATE observations SET superseded_by = $1 WHERE id = $2`, [archived.id, gone.id]);
  const daemon = await obs("Larder", "Daemon [c=0.60]");
  await t.db.query(`UPDATE observations SET written_by = 'daemon:reflect', known_as = 'derived' WHERE id = $1`, [daemon.id]);
  for (const o of [archived, gone, daemon]) await link("observations", o.id, "Fennwick");
  const block = await lane(FENN);
  assert.deepEqual(block.candidates.map((c) => c.id), [confirmed.vectorId]);
  await setting("links", false);
  const off = await lane(FENN);
  assert.deepEqual(off.candidates, [], "with the links switch off nothing linked is read");
  assert.equal(off.silent, "nothing-passed");
});

test("a row reached two ways keeps its highest s and lists both whys", async () => {
  const o = await obs("Fennwick", "An observation filed on Fennwick and said to be about it [c=0.60]");
  await link("observations", o.id, "Fennwick", "mentions");
  await link("observations", o.id, "Fennwick", "about");
  const block = await lane(FENN);
  assert.equal(block.candidates.length, 1);
  assert.deepEqual(block.candidates[0].why.map((w) => w.role).sort(), ["about", "mentions", "on"]);
  near(block.candidates[0].s, 2 / 3, "about 1.0 or on 1.0, times the observation's salience, 2/3 for a medium one: the highest way, not their sum");
});

test("a person's row alone is dropped; with a second anchor, or a strong cosine, it is kept", async () => {
  const alone = await journal("About Mara only [c=0.30]");
  const both = await journal("About Mara and Jonas [c=0.30]");
  const strong = await journal("About Mara, closely like the message [c=0.70]");
  await link("journals", alone.id, "Mara");
  await link("journals", both.id, "Mara");
  await link("journals", both.id, "Jonas");
  await link("journals", strong.id, "Mara");
  const block = await lane("what did Mara and Jonas say about the winter lately");
  assert.deepEqual(block.anchors.map((a) => [a.name, a.wide]).sort(), [["Jonas", true], ["Mara", true]]);
  assert.deepEqual(block.candidates.map((c) => c.id).sort(), [both.vectorId, strong.vectorId].sort());
  assert.equal(block.dropped_wide, 1);
  const narrowToo = await lane("what did Mara say about Fennwick lanterns lately");
  assert.deepEqual(narrowToo.candidates.map((c) => c.id), [strong.vectorId], "Fennwick has no rows; of Mara's, only the one strongly like the message stands");
});

test("an anchor that reaches more than 30 rows is wide: its rows are dropped unless strongly like the message", async () => {
  for (let i = 0; i < 30; i++) await obs("Fennwick", `Fennwick note number ${i} nothing alike [c=0.30]`);
  const thirty = await lane(FENN);
  assert.equal(thirty.anchors[0].wide, false);
  assert.equal(thirty.anchors[0].rows, 30);
  assert.equal(thirty.candidates.length, 3);
  await obs("Fennwick", "Fennwick note the thirty-first, which is nothing alike [c=0.31]");
  const thirtyOne = await lane(FENN);
  assert.equal(thirtyOne.anchors[0].wide, true);
  assert.equal(thirtyOne.anchors[0].rows, 31);
  assert.equal(thirtyOne.dropped_wide, 31);
  assert.equal(thirtyOne.silent, "nothing-passed");
  const close = await obs("Fennwick", "Fennwick note that is just what the message asks [c=0.80]");
  const rescued = await lane(FENN);
  assert.deepEqual(rescued.candidates.map((c) => c.id), [close.vectorId]);
  assert.equal(rescued.dropped_wide, 31);
});

test("a row with no vector counts 0.5 in the cosine's place, and says cosine null", async () => {
  const bare = await obs("Fennwick", "No vector was ever made for this one", 0, { vector: false });
  const block = await lane(FENN);
  assert.equal(block.cosine, "query");
  assert.equal(block.candidates[0].id, bare.vectorId);
  assert.equal(block.candidates[0].cosine, null);
  near(block.candidates[0].score, (2 / 3) * 0.5, "s (2/3 for a medium observation) x 0.5");
});

test("with no query vector (embedding off) every row uses 0.5, the block says cosine none, and no second embedder call is made", async () => {
  const close = await obs("Fennwick", "Fennwick, closely like the message [c=0.90]");
  await setting("external_embedding", false);
  queryAsked = 0;
  const block = await lane(FENN);
  assert.equal(block.cosine, "none");
  assert.equal(block.candidates[0].id, close.vectorId);
  assert.equal(block.candidates[0].cosine, null);
  near(block.candidates[0].score, (2 / 3) * 0.5);
  assert.equal(queryAsked, 0, "the message was not sent anywhere");
});

test("with an embedder, the lane asks it nothing more than the hub cue does: one query vector for the call", async () => {
  await obs("Fennwick", "Fennwick note [c=0.60]");
  queryAsked = 0;
  await lane(FENN);
  assert.equal(queryAsked, 1);
});

test("no anchor in the message is silent no-anchor, naming nothing; anchors with no rows are nothing-passed", async () => {
  await journal("A journal [c=0.60]");
  const none = await lane("recall lanterns glowing during autumn mornings");
  assert.deepEqual([none.silent, none.anchors, none.candidates], ["no-anchor", [], []]);
  const empty = await lane("recall Cobalt lanterns during autumn mornings");
  assert.deepEqual([empty.silent, empty.anchors.length, empty.candidates], ["nothing-passed", 1, []]);
});

test("a message too short for the cue is quiet here too", async () => {
  const block = await lane("Fennwick");
  assert.equal(block.silent, "too-short");
  assert.deepEqual(block.candidates, []);
});

test("rows of other kinds are in the pool: an event with a vector, a prediction without, each with the id form of its kind and a printed line", async () => {
  const eventId = (await dbOf(env).one<{ id: number }>(`INSERT INTO events (title, known_as, written_by, recorded_at) VALUES ('Lamp lit at Fennwick [c=0.60]', 'lived', 'self', $1) RETURNING id`, [AS_OF]))!.id;
  const [vector] = await getEmbeddings(env, ["Lamp lit at Fennwick [c=0.60]"]);
  await vectorUpsert(dbOf(env), [{ id: `event-${eventId}`, values: vector, model: modelOfVector(vector), metadata: { source: "event" } }]);
  const predictionId = (await dbOf(env).one<{ id: number }>(`INSERT INTO predictions (claim, made_at) VALUES ('Fennwick will flood', $1) RETURNING id`, [AS_OF]))!.id;
  await link("events", eventId, "Fennwick");
  await link("predictions", predictionId, "Fennwick", "mentions");
  const block = await lane(FENN);
  const by = Object.fromEntries(block.candidates.map((c) => [c.id, c]));
  const event = by[`event-${eventId}`];
  assert.equal(event.kind, "event");
  assert.equal(event.line, `· event ${eventId}, 2026-11-10: Lamp lit at Fennwick [c=0.60]`);
  near(event.cosine!, 0.6);
  const prediction = by[`prediction-${predictionId}`];
  assert.equal(prediction.kind, "prediction");
  assert.equal(prediction.cosine, null, "no vector is kept for a prediction");
  near(prediction.score, 0.5 * 0.5, "mentions 0.5 x 0.5");
});

test("a line is printed as a cue prints it: kind, id, day, words cut cleanly", async () => {
  const long = `${"A long sentence about the lamp at Fennwick goes on and on. ".repeat(8)}[c=0.60]`;
  const j = await journal(long);
  await link("journals", j.id, "Fennwick");
  const block = await lane(FENN);
  assert.match(block.candidates[0].line, new RegExp(`^· journal ${j.id}, 2026-11-02: A long sentence`));
  assert.ok(block.candidates[0].line.length < 260);
  assert.ok(!block.candidates[0].line.endsWith("\n"));
  const c = block.candidates[0];
  assert.equal(c.day, "2026-11-02");
  assert.equal(c.line, `· journal ${j.id}, ${c.day}: ${c.words}`, "day and words are the parts of the line, with no kind or id");
  assert.ok(c.words.startsWith("A long sentence") && !c.words.includes("journal"));
});

test("the lane shares the dry run's time: out of time, its block says timeout and the rest of the report stands", async () => {
  const j = await journal("Fennwick lamp [c=0.80]");
  await link("journals", j.id, "Fennwick");
  const answer = await cueFor(env, { message: FENN }, { dry: { asOf: AS_OF }, lanes: "structure", structureBudgetMs: 0 });
  assert.equal(answer.dry?.structure?.silent, "timeout");
  assert.deepEqual(answer.dry?.structure?.candidates, []);
  assert.equal(answer.reason, "cued", "the hub's answer is as it was");
  assert.ok(answer.dry!.candidates.length >= 1, "and so are its candidates");
});

test("without `lanes` there is no structure block, and the hub's report has no other change", async () => {
  await obs("Fennwick", "Fennwick note [c=0.80]");
  const plain = await cueFor(env, { message: FENN }, { dry: { asOf: AS_OF } });
  assert.equal(plain.dry!.structure, undefined);
  assert.ok(!("structure" in plain.dry!));
});
