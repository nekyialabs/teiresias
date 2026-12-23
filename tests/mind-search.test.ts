import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { handleMindSearch } from "../src/tools/mind/search";
import { getQueryEmbedding, searchVectors, setEmbedderForTests } from "../src/shared/mind-helpers";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { holdBaselineBarsForTests } from "./helpers/bars";

// These fixtures craft their cosines against the baseline bars, not the Workers bars.
holdBaselineBarsForTests();

// Unit vector along axis 0, tipped towards axis 1 by `tilt`: the smaller the
// tilt, the closer to the query (which sits on axis 0).
const vec = (tilt: number) => {
  const v = Array.from({ length: 768 }, () => 0);
  v[0] = 1;
  v[1] = tilt;
  const m = Math.hypot(1, tilt);
  return v.map((x) => x / m);
};
const sql = (v: number[]) => `[${v.join(",")}]`;

let t: TestDb;
let embedCalls: string[] = [];
let restore: () => void;

before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
});
after(async () => {
  await t.stop();
});
beforeEach(async () => {
  embedCalls = [];
  // Every query embeds onto axis 0; no test reaches the embedding API.
  restore = setEmbedderForTests(async (_env, text) => {
    embedCalls.push(text);
    return vec(0);
  });
  await t.db.exec(
    `DELETE FROM embeddings; DELETE FROM observations; DELETE FROM entities; DELETE FROM subconscious;`,
  );
});
afterEach(() => restore());

async function setMood(dominant: string, confidence = "high") {
  await t.db.query(`INSERT INTO subconscious (state_type, data) VALUES ('daemon', $1)`, [
    JSON.stringify({ mood: { dominant, confidence } }),
  ]);
}

async function addObservation(content: string, tilt: number, emotion: string | null = null) {
  let entity = (await t.db.query<{ id: number }>(`SELECT id FROM entities WHERE name = 'Tova'`)).rows[0];
  if (!entity) {
    entity = (
      await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person') RETURNING id`)
    ).rows[0];
  }
  const { rows } = await t.db.query<{ id: number }>(
    `INSERT INTO observations (entity_id, content, emotion) VALUES ($1, $2, $3) RETURNING id`,
    [entity.id, content, emotion],
  );
  await addVector(`obs-${entity.id}-${rows[0].id}`, "observation", rows[0].id, tilt, {
    source: "observation",
    entity: "Tova",
    content,
  });
  return rows[0].id;
}

async function addVector(id: string, sourceType: string, sourceId: number, tilt: number, metadata: object) {
  await t.db.query(
    `INSERT INTO embeddings (id, source_type, source_id, embedding, content, metadata, embedding_model) VALUES ($1, $2, $3, $4, $5, $6, '@cf/google/embeddinggemma-300m')`,
    [id, sourceType, sourceId, sql(vec(tilt)), "", JSON.stringify(metadata)],
  );
}

test("mood no longer rewrites the query before it is embedded", async () => {
  await setMood("joy");
  await addObservation("the orange hedge-apple", 0.1);
  await handleMindSearch(t.env, { query: "the orange hedge-apple" });
  assert.deepEqual(embedCalls, ["the orange hedge-apple"]);
});

/** The sections of a search: Closest above them ranks by cosine alone and names rows twice. */
const sectionsOf = (out: string): string => out.slice(out.indexOf("**Memories:**"));

test("mood re-ranks by emotion, and says so only when it changed the list", async () => {
  await setMood("joy");
  await addObservation("the nearer, neutral memory", 0.1);
  await addObservation("the joyful memory, slightly further", 0.3, "joy");

  const out = await handleMindSearch(t.env, { query: "memory" });
  assert.match(out, /Search tinted by current mood: joy/);
  assert.ok(sectionsOf(out).indexOf("the joyful memory") < sectionsOf(out).indexOf("the nearer, neutral memory"));

  // A mood nothing matches changes nothing, and claims nothing.
  await t.db.exec(`DELETE FROM subconscious`);
  await setMood("longing");
  const plain = await handleMindSearch(t.env, { query: "memory" });
  assert.doesNotMatch(plain, /tinted/);
  assert.ok(sectionsOf(plain).indexOf("the nearer, neutral memory") < sectionsOf(plain).indexOf("the joyful memory"));
});

test("bug 28: the tint reads the stored emotion token by token, not as one string", async () => {
  await setMood("tender");
  await addObservation("the nearer, neutral memory", 0.1);
  await addObservation("the mixed memory, slightly further", 0.3, "Tender, tired");
  const out = await handleMindSearch(t.env, { query: "memory" });
  assert.match(out, /Search tinted by current mood: tender/);
  assert.ok(sectionsOf(out).indexOf("the mixed memory") < sectionsOf(out).indexOf("the nearer, neutral memory"));

  // A feeling that says it was not tender does not take the tint.
  await t.db.exec(`DELETE FROM observations; DELETE FROM embeddings`);
  await addObservation("the nearer, neutral memory", 0.1);
  await addObservation("the negated memory, slightly further", 0.3, "not tender, tired");
  const negated = await handleMindSearch(t.env, { query: "memory" });
  assert.doesNotMatch(negated, /tinted/);
  assert.ok(sectionsOf(negated).indexOf("the nearer, neutral memory") < sectionsOf(negated).indexOf("the negated memory"));
});

test("a low-confidence mood neither steers nor claims to", async () => {
  await setMood("joy", "low");
  await addObservation("the nearer, neutral memory", 0.1);
  await addObservation("the joyful memory, slightly further", 0.3, "joy");
  const out = await handleMindSearch(t.env, { query: "memory" });
  assert.doesNotMatch(out, /tinted/);
  assert.ok(sectionsOf(out).indexOf("the nearer, neutral memory") < sectionsOf(out).indexOf("the joyful memory"));
});

test("query embeddings are cached: same text, one embed call, same vector", async () => {
  const a = await getQueryEmbedding(t.env, "hedge-apple");
  const b = await getQueryEmbedding(t.env, "hedge-apple");
  assert.deepEqual(embedCalls, ["hedge-apple"]);
  assert.deepEqual(b, a);
  await searchVectors(t.env, "hedge-apple", 5);
  assert.equal(embedCalls.length, 1);
  await getQueryEmbedding(t.env, "something else");
  assert.deepEqual(embedCalls, ["hedge-apple", "something else"]);
});

test("a dream and a journal each show once: the journal among the memories, the dream in the daemon's reading", async () => {
  await addObservation("a waking memory", 0.2);
  await addVector("dream-5", "dream", 5, 0.1, {
    source: "dream",
    content: "the river ran uphill",
    dream_date: "2026-09-20",
    recurring: "no",
  });
  await addVector("journal-9", "journal", 9, 0.15, {
    source: "journal",
    title: "2026-09-21",
    content: "wrote about the river",
  });

  const full = await handleMindSearch(t.env, { query: "river" });
  // Closest names the journal too (the dream, the daemon's reading, stays out of it beside lived rows); the sections show each once.
  const out = sectionsOf(full);
  assert.equal(out.split("the river ran uphill").length - 1, 1, out);
  assert.equal(out.split("wrote about the river").length - 1, 1, out);
  assert.equal(full.split("the river ran uphill").length - 1, 1, full);
  assert.match(out, /\*\*\[journal\] 2026-09-21\*\* \(\d+\.\d%\)\nwrote about the river/);
  // The dream is the daemon's reading, listed apart from the memories.
  assert.match(out, /\*\*\[dream\] 2026-09-20\*\* \(\d+\.\d%\): [^\n]*\nthe river ran uphill/);
  const memoriesAt = out.indexOf("**Memories:**");
  const derivedAt = out.indexOf("**The daemon's reading");
  assert.ok(memoriesAt >= 0 && derivedAt > memoriesAt, out);
  const memories = out.slice(memoriesAt, derivedAt);
  assert.ok(memories.includes("a waking memory"));
  assert.ok(memories.includes("wrote about the river"));
  assert.ok(!memories.includes("the river ran uphill"));
  assert.ok(out.slice(derivedAt).includes("the river ran uphill"));
});

test("a type filter finds that type even when others are nearer", async () => {
  for (let i = 0; i < 30; i++) await addObservation(`near observation ${i}`, 0.01 * i);
  await addVector("journal-1", "journal", 1, 0.9, { source: "journal", title: "far journal", content: "far" });
  const out = await handleMindSearch(t.env, { query: "anything", type: "journal", n_results: 2 });
  assert.match(out, /far journal/);
  assert.doesNotMatch(out, /near observation/);
});
