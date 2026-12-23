/**
 * Record first (local-embedder comparison, 11 Oct): dreams and daemon-derived
 * rows score RECORD_FIRST_DEMOTION lower in mind_search's composite, so a lived
 * observation of nearly the same closeness outranks them, and none of them is
 * in Closest's top 3 unless nothing else qualifies. Never removed from their
 * sections.
 */
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { compositeScore, handleMindSearch, isDerivedRow } from "../src/tools/mind/search";
import { closestBlock, closestTop, ClosestCandidate } from "../src/tools/mind/search-closest";
import { BASELINE_THRESHOLDS } from "../src/shared/thresholds";

const { archivedDemotion: ARCHIVED_DEMOTION, recordFirstDemotion: RECORD_FIRST_DEMOTION } = BASELINE_THRESHOLDS;
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { SEARCH_CLOSEST_HEADER } from "../src/voice/memory";
import { dbOf } from "../src/db";
import { vectorUpsert } from "../src/vectors";

// Unit vector along axis 0, tipped towards axis 1 by `tilt`; the query sits on axis 0.
const vec = (tilt: number) => {
  const v = Array.from({ length: 768 }, () => 0);
  v[0] = 1;
  v[1] = tilt;
  const m = Math.hypot(1, tilt);
  return v.map((x) => x / m);
};

const HEADER = `**${SEARCH_CLOSEST_HEADER}:**`;

let t: TestDb;
let restoreEmbedder: () => void;

before(async () => {
  t = await startTestDb({ MIND_API_KEY: "test-key" });
  await allowExternalFlowsForTests(t);
  restoreEmbedder = setEmbedderForTests(async () => vec(0));
});
after(async () => {
  restoreEmbedder();
  await t.stop();
});
beforeEach(async () => {
  await t.db.exec(`
    TRUNCATE observations, journals, entities, events, event_participants, identity, threads, embeddings, dreams,
             subconscious, citations, memory_links, ageing_armed
    RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key = 'ageing';
  `);
});

async function one<T>(sql: string, params: unknown[] = []): Promise<T> {
  return (await t.db.query<T>(sql, params)).rows[0];
}

const vector = (id: string, tilt: number, metadata: Record<string, unknown>) =>
  vectorUpsert(dbOf(t.env), [{ id, values: vec(tilt), model: WORKERS_EMBEDDING_MODEL, metadata }]);

async function entity(name: string): Promise<number> {
  return (await one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, 'person') RETURNING id`, [name])).id;
}

async function observation(
  entityId: number, content: string, tilt: number,
  o: { source?: string; knownAs?: string; writtenBy?: string } = {},
): Promise<number> {
  const id = (await one<{ id: number }>(
    `INSERT INTO observations (entity_id, content, weight, added_at) VALUES ($1, $2, 'medium', NOW()) RETURNING id`, [entityId, content])).id;
  if (o.knownAs) await t.db.query(`UPDATE observations SET known_as = $2, source = COALESCE($3, source), written_by = $4 WHERE id = $1`, [id, o.knownAs, o.source ?? null, o.writtenBy ?? null]);
  else if (o.source) await t.db.query(`UPDATE observations SET source = $2 WHERE id = $1`, [id, o.source]);
  await vector(`obs-${entityId}-${id}`, tilt, { source: "observation", entity: "Tova", content });
  return id;
}

async function reflection(content: string, tilt: number): Promise<number> {
  const id = (await one<{ id: number }>(
    `INSERT INTO journals (entry_date, content, created_at, journal_type) VALUES ('2026-10-10', $1, NOW(), 'reflection') RETURNING id`, [content])).id;
  await t.db.query(`UPDATE journals SET known_as = 'derived', written_by = 'daemon:reflection:test' WHERE id = $1`, [id]);
  await vector(`journal-${id}`, tilt, { source: "journal", title: "2026-10-10", content, journal_type: "reflection" });
  return id;
}

async function dream(content: string, tilt: number): Promise<number> {
  const id = (await one<{ id: number }>(`INSERT INTO dreams (dream_date, content, created_at) VALUES ('2026-10-10', $1, NOW()) RETURNING id`, [content])).id;
  await vector(`dream-${id}`, tilt, { source: "dream", content, dream_date: "2026-10-10", recurring: "no" });
  return id;
}

/** Access tracking is fire-and-forget; let it land and undo it, so two calls meet one state. */
async function settle(): Promise<void> {
  await new Promise((r) => setTimeout(r, 60));
  await t.db.exec(`UPDATE observations SET access_count = 0, last_accessed_at = NULL`);
}

async function search(params: Record<string, unknown>): Promise<string> {
  const out = await handleMindSearch(t.env, params);
  await settle();
  return out;
}

const at = (out: string, needle: string) => {
  const i = out.indexOf(needle);
  assert.ok(i >= 0, `"${needle}" is in the output:\n${out}`);
  return i;
};
const blockOf = (text: string): string => {
  const i = text.indexOf(HEADER);
  return i < 0 ? "" : text.slice(i, text.indexOf("\n\n", i) + 2);
};
const lines = (block: string) => block.split("\n").filter((l) => l.startsWith("- "));

/**
 * Two lived observations, and three derived rows each a little CLOSER to the
 * query (cosines: dream 98.1%, reflection 97.6%, gist 97.2%, lived 95.8% and
 * 94.3%): the shape of "who is Corin to me" finding dreams first. Their
 * composites differ by under 0.015, far inside RECORD_FIRST_DEMOTION.
 */
async function seedWorld() {
  const tova = await entity("Tova");
  const lived = await observation(tova, "Tova said the gateway was home", 0.3);
  const lived2 = await observation(tova, "I walked to the gateway with Tova", 0.35);
  const gist = await observation(tova, "a gist of the gateway talk", 0.22, { source: "consolidated", knownAs: "derived", writtenBy: "daemon:consolidation" });
  const refl = await reflection("a reading of the gateway pattern", 0.21);
  const dr = await dream("a gateway made of water", 0.2);
  return { tova, lived, lived2, gist, refl, dr };
}

const ALL = ["Tova said the gateway was home", "a gist of the gateway talk", "a reading of the gateway pattern", "a gateway made of water"];

// ============================================================================
// the arithmetic
// ============================================================================

test("RECORD_FIRST_DEMOTION starts at 0.10; compositeScore lowers a derived fact by it", () => {
  assert.equal(RECORD_FIRST_DEMOTION, 0.10);
  const now = Date.now();
  const facts = { addedAt: new Date(now - 3 * 86400000).toISOString(), weight: "medium", accessCount: 2 };
  const plain = compositeScore(0.9, facts, now);
  // Not derived: exactly the plain score.
  assert.equal(compositeScore(0.9, { ...facts, derived: false }, now), plain);
  // Derived: lowered by the constant; no other term moves.
  assert.equal(compositeScore(0.9, { ...facts, derived: true }, now), plain - RECORD_FIRST_DEMOTION);
  // Both demotions can apply to one row.
  assert.equal(
    compositeScore(0.9, { ...facts, derived: true, archived: true }, now),
    plain - ARCHIVED_DEMOTION - RECORD_FIRST_DEMOTION,
  );
});

test("isDerivedRow: dreams, consolidations, reflections, and anything the marks say a daemon wrote", () => {
  assert.equal(isDerivedRow({ kind: "dream" }), true);
  assert.equal(isDerivedRow({ kind: "observation", source: "consolidated" }), true);
  assert.equal(isDerivedRow({ kind: "journal", journalType: "reflection" }), true);
  assert.equal(isDerivedRow({ kind: "observation", mark: { knownAs: "derived", writtenBy: null } }), true);
  assert.equal(isDerivedRow({ kind: "journal", mark: { knownAs: "inferred", writtenBy: "daemon:somatic" } }), true);
  assert.equal(isDerivedRow({ kind: "observation", mark: { knownAs: "lived", writtenBy: "self" } }), false);
  assert.equal(isDerivedRow({ kind: "observation", source: "observation" }), false);
  assert.equal(isDerivedRow({ kind: "journal", journalType: "entry" }), false);
  assert.equal(isDerivedRow({ kind: "journal" }), false);
});

// ============================================================================
// Closest, the unit
// ============================================================================

const cand = (ref: string, cosine: number, derived = false): ClosestCandidate =>
  ({ kind: derived ? "derived" : "observation", ref, vectorId: `x-${ref}`, cosine, preview: "p", ...(derived ? { derived: true as const } : {}) });

test("closestTop: derived candidates are out of the top 3 when two others can make a block", () => {
  const pool = [cand("d1", 0.99, true), cand("d2", 0.98, true), cand("a", 0.9), cand("b", 0.8), cand("d3", 0.97, true)];
  assert.deepEqual(closestTop(pool).map((c) => c.ref), ["a", "b"]);
  // A third lived candidate fills the third place, still above any derived one.
  assert.deepEqual(closestTop([...pool, cand("c", 0.5)]).map((c) => c.ref), ["a", "b", "c"]);
});

test("closestTop: one lived candidate is not a block; no lived candidate and the derived ones show", () => {
  const one = [cand("d1", 0.99, true), cand("d2", 0.98, true), cand("a", 0.9)];
  assert.deepEqual(closestTop(one), []);
  assert.equal(closestBlock(one), "");
  const none = [cand("d1", 0.99, true), cand("d2", 0.98, true)];
  assert.deepEqual(closestTop(none).map((c) => c.ref), ["d1", "d2"]);
});

// ============================================================================
// mind_search
// ============================================================================

const DAEMON_SECTION = "**The daemon's reading";

test("the derived rows stay in their sections and the lived memory leads Closest", async () => {
  await seedWorld();
  const on = await search({ query: "gateway" });
  const onTop = lines(blockOf(on));
  assert.equal(onTop.length, 2, `the two lived memories, no derived row\n${blockOf(on)}`);
  assert.ok(onTop[0].includes("Tova said the gateway was home") && onTop[1].includes("I walked to the gateway with Tova"), onTop.join("\n"));
  assert.ok(onTop.every((l) => /^- \[memory\] /.test(l)));
  // Never removed from their sections.
  const sections = on.slice(on.indexOf(HEADER) + blockOf(on).length);
  for (const text of ALL) assert.ok(sections.includes(text), `"${text}" is still in its section:\n${on}`);
});

test("with nothing but derived rows to show, Closest shows them by cosine", async () => {
  const tova = await entity("Tova");
  await observation(tova, "a gist of the gateway talk", 0.22, { source: "consolidated", knownAs: "derived", writtenBy: "daemon:consolidation" });
  await reflection("a reading of the gateway pattern", 0.21);
  await dream("a gateway made of water", 0.2);
  const out = await search({ query: "gateway" });
  const closest = lines(blockOf(out));
  assert.equal(closest.length, 3);
  assert.match(closest[0], /^- \[daemon's reading\] dream 2026-10-10 \(98\.1%\): a gateway made of water$/);
  assert.match(closest[1], /^- \[daemon's reading\] 2026-10-10 \(journal_id 1\) \(97\.9%\): a reading of the gateway pattern$/);
  assert.match(closest[2], /^- \[daemon's reading\] obs #1 \(97\.7%\): a gist of the gateway talk$/);
});

test("a dream, a reflection and a gist of slightly higher cosine stay after the lived memories; the number beside each derived row is lowered by the demotion's worth", async () => {
  await seedWorld();
  const livedAt = (out: string) => at(out, "Tova said the gateway was home");
  const derivedAts = (out: string) => ["a gist of the gateway talk", "a reading of the gateway pattern", "a gateway made of water"].map((s) => at(out, s));
  const on = await search({ query: "gateway" });
  // The daemon's reading is its own group, after the memories.
  assert.ok(derivedAts(on).every((i) => at(on, DAEMON_SECTION) < i && livedAt(on) < i), `the derived rows follow the lived memory\n${on}`);
  for (const s of ALL) assert.ok(on.includes(s), `"${s}" is still shown`);
  // The number beside a derived row is the score it ranked with: the demotion takes it under the lived memory,
  // though the derived row is the closer in meaning.
  const pct = (out: string, s: string) => Number(new RegExp(`\\(([0-9.]+)%\\)[^\\n]*\\n${s}`).exec(out)?.[1]);
  for (const derived of ["a gateway made of water", "a reading of the gateway pattern", "a gist of the gateway talk"]) {
    assert.ok(pct(on, derived) < pct(on, "Tova said the gateway was home"), `${derived}: ${pct(on, derived)} vs ${pct(on, "Tova said the gateway was home")}`);
  }
  // Their order among themselves follows their cosines.
  assert.ok(at(on, "a gateway made of water") < at(on, "a reading of the gateway pattern") && at(on, "a reading of the gateway pattern") < at(on, "a gist of the gateway talk"), on);
});

test("a dream with no vector yet (found by its words) is shown in the daemon's reading after the lived memory", async () => {
  const tova = await entity("Tova");
  // Neither row has a vector: both reach the search as projections of their source rows, as word matches (which print no number).
  await t.db.query(`INSERT INTO observations (entity_id, content, weight, added_at) VALUES ($1, 'we crossed the lantern bridge', 'medium', NOW() - interval '2 days')`, [tova]);
  await t.db.query(`INSERT INTO dreams (dream_date, content, created_at) VALUES ('2026-10-10', 'a lantern bridge of water', NOW())`);
  assert.equal(Number((await one<{ n: number }>(`SELECT count(*)::int n FROM embeddings`)).n), 0);
  const out = await search({ query: "lantern bridge" });
  assert.ok(at(out, "we crossed the lantern bridge") < at(out, DAEMON_SECTION) && at(out, DAEMON_SECTION) < at(out, "a lantern bridge of water"), out);
});
