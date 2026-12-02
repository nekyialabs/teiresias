// POST /api/cue with "lanes" (src/http/handlers/cue.ts): the structure lane is a dry run's option. Off or left out, the answer is what it
// was; "structure" adds a block; the lesson lane is named but not built; a live cue ignores the field; nothing is written either way.
import assert from "node:assert/strict";
import test, { after, before, beforeEach } from "node:test";

import { dbOf } from "../src/db";
import { appHandlers, fetchWith } from "../src/index";
import { forgetCueCounts } from "../src/shared/cue";
import { cueTalliesSettled } from "../src/shared/cue-days";
import { forgetAllSeen, seenSessionCount } from "../src/shared/cue-seen";
import { workersProvider } from "../src/shared/embedding-providers";
import { getEmbeddings, setEmbeddingProvidersForTests } from "../src/shared/mind-helpers";
import { observationVectorItem, observationVectorText } from "../src/shared/observation-vector";
import { vectorUpsert } from "../src/vectors";
import { CUE_LANES_BAD, CUE_LANES_NOT_BUILT } from "../src/voice/cue";
import type { Env } from "../src/types";
import { startTestDb, type TestDb } from "./helpers/test-db";

const KEY = "cue-structure-route-key";
const DIM = 768;
const ASK = "recall Fennwick lanterns during autumn mornings";

let t: TestDb;
let env: Env;
let fennwick = 0;
let restore: () => void = () => undefined;
let queryAsked = 0;

const axis = (k: number): number[] => { const v = new Array<number>(DIM).fill(0); v[k % DIM] = 1; return v; };
function fakeVector(text: string, task: string): number[] {
  if (task === "query") return axis(0);
  const m = /\[c=([0-9.]+)\]/.exec(text);
  const k = 1 + (text.length % (DIM - 1));
  if (!m) return axis(k);
  const c = Number(m[1]);
  const v = axis(k).map((x) => x * Math.sqrt(1 - c * c));
  v[0] = c;
  return v;
}

before(async () => {
  t = await startTestDb();
  env = { ...t.env, MIND_API_KEY: KEY } as unknown as Env;
});
after(async () => { restore(); await t.stop(); });

beforeEach(async () => {
  restore();
  restore = setEmbeddingProvidersForTests({
    workers: { model: workersProvider.model, async embed(_e, texts, task) { queryAsked += task === "query" ? texts.length : 0; return texts.map((x) => fakeVector(x, task)); } },
  });
  queryAsked = 0;
  forgetAllSeen();
  forgetCueCounts();
  await cueTalliesSettled();
  await t.db.exec(`DELETE FROM cue_days; DELETE FROM relations; DELETE FROM memory_entities; DELETE FROM entity_aliases; DELETE FROM embeddings; DELETE FROM observations; DELETE FROM journals; DELETE FROM entities;
    DELETE FROM mind_settings WHERE key IN ('cue', 'external_embedding', 'links')`);
  for (const key of ["cue", "external_embedding", "links"]) {
    await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ($1, 'true'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key]);
  }
  fennwick = (await dbOf(env).one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Fennwick', 'place') RETURNING id`))!.id;
});

/**
 * The moment a report is asked "as of": now, read once by a test and used for each of its calls. A memory is seeded at the real
 * now() - 3 days, so a fixed date here leaves it out of the pool once the calendar passes that date (#24).
 */
const asOfNow = (): string => new Date().toISOString();

async function remember(content: string): Promise<{ id: number; vectorId: string }> {
  const row = await dbOf(env).one<{ id: number; added_at: string }>(
    `INSERT INTO observations (entity_id, content, weight, added_at) VALUES ($1, $2, 'medium', now() - interval '3 days') RETURNING id, added_at`, [fennwick, content]);
  const [vector] = await getEmbeddings(env, [observationVectorText({ entityName: "Fennwick", content })]);
  await vectorUpsert(dbOf(env), [observationVectorItem({
    entityId: fennwick, observationId: row!.id, entityName: "Fennwick", content, context: "default", weight: "medium", certainty: "believed",
    source: "conversation", addedAt: new Date(row!.added_at).toISOString(),
  }, vector)]);
  return { id: row!.id, vectorId: `obs-${fennwick}-${row!.id}` };
}

function post(body: unknown, headers: Record<string, string> = { Authorization: `Bearer ${KEY}` }): Promise<Response> {
  return fetchWith(new Request("http://localhost/api/cue", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) }), env, appHandlers);
}

async function snapshot(): Promise<string> {
  const tables = (await t.db.query<{ table_name: string }>(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`)).rows.map((r) => r.table_name);
  const out: string[] = [];
  for (const name of tables) {
    const rows = (await t.db.query<{ r: string }>(`SELECT t::text AS r FROM "${name}" t ORDER BY 1`)).rows.map((r) => r.r);
    out.push(`${name}\n${rows.join("\n")}`);
  }
  return out.join("\n--\n");
}

test("lanes: the lesson lane is named but not built, and anything else is not a lane: a 400 with a sentence", async () => {
  await remember("Fennwick lantern [c=0.80]");
  for (const lanes of ["lesson", "both"]) {
    const response = await post({ message: ASK, dry: true, lanes });
    assert.equal(response.status, 400, lanes);
    assert.deepEqual(await response.json(), { error: CUE_LANES_NOT_BUILT });
  }
  for (const lanes of ["hub", "Structure", "", 5, true, ["structure"], {}]) {
    const response = await post({ message: ASK, dry: true, lanes });
    assert.equal(response.status, 400, JSON.stringify(lanes));
    assert.deepEqual(await response.json(), { error: CUE_LANES_BAD });
  }
  assert.match(CUE_LANES_NOT_BUILT, /structure lane is built/);
  assert.equal(queryAsked, 0, "a refused call embedded nothing");
});

test("lanes: off, null, or left out, the answer is the same bytes, with no structure block", async () => {
  await remember("Fennwick lantern [c=0.80]");
  const asOf = asOfNow();
  const asText = async (extra: Record<string, unknown>): Promise<string> => {
    const response = await post({ message: ASK, dry: true, as_of: asOf, ...extra });
    assert.equal(response.status, 200);
    return response.text();
  };
  const plain = await asText({});
  assert.equal(await asText({ lanes: "off" }), plain);
  assert.equal(await asText({ lanes: null }), plain);
  assert.ok(!plain.includes("structure"));
  const body = JSON.parse(plain) as { candidates: Array<{ id: string; line: string }>; would_show: string[] };
  assert.ok(body.candidates.length >= 1);
});

test("lanes: structure adds the block and leaves the rest of the report as it was", async () => {
  const kept = await remember("Fennwick lantern, a good memory [c=0.80]");
  const extra = { as_of: asOfNow() };
  const plain = await (await post({ message: ASK, dry: true, ...extra })).json() as Record<string, unknown>;
  const response = await post({ message: ASK, dry: true, lanes: "structure", ...extra });
  assert.equal(response.status, 200);
  const withLane = await response.json() as Record<string, unknown> & { structure: { anchors: Array<{ name: string }>; candidates: Array<{ id: string; rank: number; line: string }>; silent: string | null; graph_as_of: string } };
  const { structure, ...rest } = withLane;
  assert.deepEqual(rest, plain, "everything but the block is the dry report it was");
  assert.deepEqual(structure.anchors.map((a) => a.name), ["Fennwick"]);
  assert.equal(structure.graph_as_of, "now");
  assert.equal(structure.silent, null);
  assert.equal(structure.candidates[0].id, kept.vectorId);
  assert.equal(structure.candidates[0].rank, 1);
});

test("pool: true with the structure lane lists the pool by id; without the lane, or not a boolean, a 400; left out, no pool", async () => {
  const kept = await remember("Fennwick lantern, a pooled memory [c=0.80]");
  const extra = { as_of: asOfNow() };
  const withPool = await (await post({ message: ASK, dry: true, lanes: "structure", pool: true, ...extra })).json() as { structure: { pool: Array<{ id: string; place: number | null; dropped_wide: boolean; why: Array<{ role: string }> }>; candidates: Array<{ id: string }> } };
  assert.ok(Array.isArray(withPool.structure.pool));
  assert.ok(withPool.structure.pool.some((p) => p.id === kept.vectorId && p.place !== null && !p.dropped_wide), "the remembered row is in the pool, kept, with a place");
  assert.ok(!JSON.stringify(withPool.structure.pool).includes("lantern"), "the pool carries no words");
  const without = await (await post({ message: ASK, dry: true, lanes: "structure", ...extra })).json() as { structure: Record<string, unknown> };
  assert.equal("pool" in without.structure, false, "left out, there is no pool");
  const { pool: _pool, ...restWith } = withPool.structure as Record<string, unknown>;
  assert.deepEqual(restWith, without.structure, "asking for the pool changes nothing else in the block");
  const noLane = await post({ message: ASK, dry: true, pool: true });
  assert.equal(noLane.status, 400);
  assert.match(((await noLane.json()) as { error: string }).error, /needs "lanes": "structure"/);
  for (const pool of ["yes", 1, null]) {
    assert.equal((await post({ message: ASK, dry: true, lanes: "structure", pool })).status, 400, JSON.stringify(pool));
  }
  assert.equal((await post({ message: ASK, dry: true, lanes: "structure", pool: false })).status, 200);
});

test("a line looks the same from either lane: the hub candidate's `line` and the structure's are the cue's printed line", async () => {
  const kept = await remember("Fennwick lantern, a good memory [c=0.80]");
  const response = await (await post({ message: ASK, dry: true, lanes: "structure", as_of: asOfNow() })).json() as {
    candidates: Array<{ id: string; line: string }>; structure: { candidates: Array<{ id: string; line: string }> };
  };
  const hub = response.candidates.find((c) => c.id === kept.vectorId)!;
  const lane = response.structure.candidates.find((c) => c.id === kept.vectorId)!;
  assert.equal(hub.line, lane.line);
  const parts = (c: unknown) => c as { day: string | null; words: string };
  assert.deepEqual([parts(hub).day, parts(hub).words], [parts(lane).day, parts(lane).words]);
  assert.equal(parts(hub).words, "Fennwick lantern, a good memory [c=0.80]");
  assert.equal(hub.line, `· observation ${kept.id}, ${parts(hub).day}: ${parts(hub).words}`);
  assert.match(hub.line, new RegExp(`^· observation ${kept.id}, \\d{4}-\\d{2}-\\d{2}: Fennwick lantern, a good memory \\[c=0\\.80\\]$`));
  // And it is the line a live cue prints for the same memory.
  const live = await (await post({ message: ASK })).json() as { text: string };
  assert.ok(live.text.includes(`${hub.line}\n`), "the live cue prints this very line");
});

test("lanes: the structure lane needs no switch (the cue switch off), as the dry run needs none", async () => {
  await remember("Fennwick lantern [c=0.80]");
  await t.db.exec(`DELETE FROM mind_settings WHERE key = 'cue'`);
  const body = await (await post({ message: ASK, dry: true, lanes: "structure" })).json() as { structure: { silent: string | null; candidates: unknown[] } };
  assert.equal(body.structure.silent, null);
  assert.equal(body.structure.candidates.length, 1);
});

test("lanes: it needs the mind's own token, as the dry run does", async () => {
  assert.equal((await post({ message: ASK, dry: true, lanes: "structure" }, { Authorization: "Bearer another-minds-key" })).status, 401);
  assert.equal((await post({ message: ASK, dry: true, lanes: "structure" }, {})).status, 401);
  assert.equal(queryAsked, 0);
});

test("lanes: a dry run with the structure lane writes nothing, marks nothing seen and counts nothing", async () => {
  const kept = await remember("Fennwick lantern [c=0.80]");
  await t.db.query(`INSERT INTO memory_entities (mem_table, mem_id, entity_id, role, status, written_by) VALUES ('observations', $1, $2, 'about', 'confirmed', 'self')`, [String(kept.id), fennwick]);
  const before = await snapshot();
  const body = await (await post({ message: ASK, dry: true, lanes: "structure", session: "s-lane" })).json() as { structure: { candidates: unknown[] } };
  assert.equal(body.structure.candidates.length, 1, "the lane did run");
  await cueTalliesSettled();
  assert.equal(await snapshot(), before, "no table changed by a single byte, cue_days included");
  assert.equal(seenSessionCount(), 0, "no session was remembered");
  assert.ok(!(await snapshot()).includes("autumn"), "the message is nowhere in the database");
});

test("lanes: a live cue ignores it completely, even a bad value, and has no structure block", async () => {
  await remember("Fennwick lantern [c=0.80]");
  const asText = async (extra: Record<string, unknown>): Promise<string> => {
    forgetAllSeen();
    const response = await post({ message: ASK, ...extra });
    assert.equal(response.status, 200);
    return response.text();
  };
  const plain = await asText({});
  for (const lanes of ["structure", "off", "lesson", "both", "nonsense", 7]) assert.equal(await asText({ lanes }), plain, JSON.stringify(lanes));
  assert.ok(!plain.includes("structure"));
  assert.ok(JSON.parse(plain).lines.length === 1);
});
