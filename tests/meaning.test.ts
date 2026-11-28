/**
 * The Meaning projection (src/daemon/meaning.ts) and its endpoint
 * (src/http/handlers/meaning.ts, /api/admin/pride/mind/<slug>/meaning), against a real Postgres (PGlite with
 * pgvector). Memories are invented, in three themes, with vectors made from a theme direction and a little
 * of their own. No network, and a test below holds that: the pass makes no outside call.
 *
 * The arithmetic itself is in tests/meaning-math.test.ts; the pass's place in the tick is in
 * tests/tick-order.test.ts.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";

import { appHandlers, fetchWith } from "../src/index";
import { CLIENT_ADDRESS_HEADER, House } from "../src/house/house";
import { SESSION_COOKIE } from "../src/house/session";
import {
  carryThemeIds, computeLayout, MEANING_CAP, MEANING_MIN_GAP_HOURS, readMeaning, readVector, runMeaningProjection, type PriorPoint,
} from "../src/daemon/meaning";
import { handleAdminPrideMind } from "../src/http/handlers/pride";
import { handleApiMeaning } from "../src/http/handlers/meaning";
import { dbOf } from "../src/db";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import { vectorRestamp, vectorUpsert } from "../src/vectors";
import type { Env } from "../src/types";
import { startTestDb, type TestDb } from "./helpers/test-db";
import { tapConnections, tapDb } from "./helpers/spy-db";

let t: TestDb;
before(async () => { t = await startTestDb(); });
after(async () => { await t.stop(); });

const NOW = new Date("2026-10-26T23:00:00Z");
const hoursLater = (h: number): Date => new Date(NOW.getTime() + h * 3_600_000);

beforeEach(async () => {
  for (const table of ["meaning_points", "meaning_clusters", "meaning_run", "embeddings", "memory_links", "observations", "entities", "mind_settings"]) {
    await t.db.exec(`DELETE FROM ${table}`);
  }
  // mind_settings had three seeded rows; the tests below read only the ones they write.
  await t.db.exec(`INSERT INTO mind_settings (key, value) VALUES ('event_gather', 'false'), ('mood_cloud', 'false'), ('derived_must_cite', '{"dream":false,"reflection":false,"consolidation":false}')`);
});

async function setting(key: string, value: unknown): Promise<void> {
  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key, JSON.stringify(value)]);
}

// ---------------------------------------------------------------------------
// An invented mind in three themes
// ---------------------------------------------------------------------------

function hashUnit(text: string): number[] {
  const out: number[] = [];
  let block = Buffer.alloc(0);
  for (let i = 0; out.length < 768; i++) {
    if (block.length === 0) block = createHash("sha256").update(`${i}:${text}`).digest();
    out.push(block[0] / 255 - 0.5);
    block = block.subarray(1);
  }
  const norm = Math.hypot(...out);
  return out.map((v) => v / norm);
}

/** A theme's direction plus a little of the memory's own. */
function vectorFor(theme: string, text: string): number[] {
  const base = hashUnit(`theme:${theme}`);
  const own = hashUnit(text);
  const v = base.map((x, i) => x + 0.45 * own[i]);
  const norm = Math.hypot(...v);
  return v.map((x) => x / norm);
}

const THEMES: Record<string, { entity: string; words: string[] }> = {
  garden: { entity: "The allotment", words: ["courgettes", "pond", "bricks", "shed", "frost", "seedlings"] },
  sea: { entity: "The harbour", words: ["gulls", "lighthouse", "storm", "ferry", "tide", "fog"] },
  nights: { entity: "Night walks", words: ["owls", "moon", "lamplight", "trains", "midnight", "quiet"] },
};

interface Seeded { id: number; theme: string; text: string }

async function entityId(name: string): Promise<number> {
  const found = await t.db.query<{ id: number }>(`SELECT id FROM entities WHERE name = $1`, [name]);
  if (found.rows[0]) return found.rows[0].id;
  return (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, 'concept') RETURNING id`, [name])).rows[0].id;
}

/** One memory with its vector (unless `vector` is false, or in another model). */
async function memory(theme: string, j: number, opts: { vector?: boolean; model?: string; archived?: boolean; supersededBy?: number } = {}): Promise<Seeded> {
  const { entity, words } = THEMES[theme];
  const text = `${words[j % words.length]} and ${words[(j + 2) % words.length]} again, ${words[(j + 4) % words.length]} number ${j}`;
  const eid = await entityId(entity);
  const id = (await t.db.query<{ id: number }>(
    `INSERT INTO observations (entity_id, content, archived_at, superseded_by) VALUES ($1, $2, ${opts.archived ? "NOW()" : "NULL"}, $3) RETURNING id`,
    [eid, text, opts.supersededBy ?? null],
  )).rows[0].id;
  if (opts.vector !== false) {
    await vectorUpsert(dbOf(t.env), [{
      id: `obs-${eid}-${id}`, values: vectorFor(theme, text), model: opts.model ?? WORKERS_EMBEDDING_MODEL,
      metadata: { source: "observation", entity },
    }]);
  }
  return { id, theme, text };
}

async function world(perTheme = 20): Promise<Seeded[]> {
  const out: Seeded[] = [];
  for (let j = 0; j < perTheme; j++) for (const theme of Object.keys(THEMES)) out.push(await memory(theme, j));
  return out;
}

const quiet = async <T>(work: () => Promise<T>): Promise<T> => {
  const log = console.log;
  console.log = () => {};
  try { return await work(); } finally { console.log = log; }
};

interface StoredPoint { memory_id: number; x: number; y: number; cluster: number }
const storedPoints = async (): Promise<StoredPoint[]> => (await t.db.query<StoredPoint>(`SELECT memory_id, x, y, cluster FROM meaning_points ORDER BY memory_id`)).rows;
const storedThemes = async () => (await t.db.query<{ id: number; label: string; x: number; y: number; size: number }>(`SELECT id, label, x, y, size FROM meaning_clusters ORDER BY id`)).rows;

// ---------------------------------------------------------------------------
// The pass
// ---------------------------------------------------------------------------

test("sixty memories in three themes are placed in three themes, each memory with its own kind", async () => {
  const seeded = await world();
  const result = await runMeaningProjection(t.env, NOW);
  assert.equal(result.ran, true);
  assert.deepEqual([result.placed, result.total, result.unembedded, result.otherModel, result.overCap], [60, 60, 0, 0, 0]);
  assert.equal(result.themes, 3);
  assert.equal(result.model, WORKERS_EMBEDDING_MODEL);

  const points = await storedPoints();
  assert.equal(points.length, 60);
  // Every memory of one theme is in one cluster, and no two themes share one.
  const clusterOf = new Map(points.map((p) => [p.memory_id, p.cluster]));
  const byTheme = new Map<string, Set<number>>();
  for (const s of seeded) {
    if (!byTheme.has(s.theme)) byTheme.set(s.theme, new Set());
    byTheme.get(s.theme)!.add(clusterOf.get(s.id)!);
  }
  for (const [theme, clusters] of byTheme) assert.equal(clusters.size, 1, `${theme} sits in one cluster`);
  assert.equal(new Set([...byTheme.values()].map((s) => [...s][0])).size, 3, "three clusters");

  // Inside the unit disc.
  for (const p of points) assert.ok(Math.hypot(p.x, p.y) <= 1 + 1e-9);
  const themes = await storedThemes();
  assert.equal(themes.length, 3);
  assert.deepEqual(themes.map((c) => c.size), [20, 20, 20]);
  for (const c of themes) assert.ok(Math.hypot(c.x, c.y) <= 1 + 1e-9);

  // The run record: counts only.
  const run = (await t.db.query(`SELECT * FROM meaning_run`)).rows[0] as Record<string, unknown>;
  assert.deepEqual(
    [run.placed, run.total, run.unembedded, run.other_model, run.over_cap, run.clusters, run.model, run.dimensions],
    [60, 60, 0, 0, 0, 3, WORKERS_EMBEDDING_MODEL, 768],
  );
  assert.match(String(run.fingerprint), /^[0-9a-f]{64}$/);
  assert.ok(Number(run.duration_ms) >= 0);
});

test("a theme is named from its own words, and the names are made without an outside call", async () => {
  await world();
  const outside: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (...args: unknown[]) => { outside.push(String(args[0])); throw new Error("no network in this test"); }) as typeof fetch;
  const ai = { run: async () => { outside.push("AI"); throw new Error("no model in this test"); } };
  try {
    await runMeaningProjection({ ...t.env, WORKERS_AI: ai as unknown as Env["WORKERS_AI"] }, NOW);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.deepEqual(outside, [], "nothing was fetched and no model was asked");

  const labels = (await storedThemes()).map((c) => c.label);
  assert.equal(labels.length, 3);
  for (const [theme, { entity, words }] of Object.entries(THEMES)) {
    const own = labels.filter((l) => l.includes(entity) || words.some((w) => l.includes(w)));
    assert.equal(own.length, 1, `exactly one label comes from ${theme}: ${labels.join(" | ")}`);
  }
  for (const label of labels) assert.ok(label.length > 0 && label.length <= 48 && !/\b(and|again|number)\b/.test(label), label);
});

test("the same memories give the same picture, to the last digit", async () => {
  await world();
  await runMeaningProjection(t.env, NOW);
  const first = { points: await storedPoints(), themes: await storedThemes() };
  for (const table of ["meaning_points", "meaning_clusters", "meaning_run"]) await t.db.exec(`DELETE FROM ${table}`);
  await runMeaningProjection(t.env, NOW);
  assert.deepEqual({ points: await storedPoints(), themes: await storedThemes() }, first);
});

test("a night with nothing new does nothing, and one with something new or a gap of hours makes the picture again", async () => {
  await world();
  await runMeaningProjection(t.env, NOW);
  const before = (await t.db.query(`SELECT computed_at FROM meaning_run`)).rows[0] as { computed_at: Date };

  // Nothing changed: skipped, whatever the hour.
  for (const when of [hoursLater(1), hoursLater(30)]) {
    const again = await runMeaningProjection(t.env, when);
    assert.deepEqual([again.ran, again.skipped, again.placed], [false, "unchanged", 60]);
  }
  assert.deepEqual((await t.db.query(`SELECT computed_at FROM meaning_run`)).rows[0], before, "the stored run is untouched");

  // Something new, but only an hour on: too soon.
  await memory("sea", 40);
  const soon = await runMeaningProjection(t.env, hoursLater(1));
  assert.deepEqual([soon.ran, soon.skipped], [false, "recent"]);
  assert.equal((await storedPoints()).length, 60);
  // A later night, or a forced run, takes it in.
  const later = await runMeaningProjection(t.env, hoursLater(MEANING_MIN_GAP_HOURS + 1));
  assert.deepEqual([later.ran, later.placed, later.total], [true, 61, 61]);
  await memory("garden", 41);
  assert.equal((await runMeaningProjection(t.env, hoursLater(MEANING_MIN_GAP_HOURS + 2), { force: true })).placed, 62);
});

test("an archived memory, a superseded one, one with no vector and one in another model are not placed, and each is counted for what it is", async () => {
  const kept = await world(10);
  const archived = await memory("garden", 90, { archived: true });
  const superseded = await memory("sea", 91, { supersededBy: kept[0].id });
  const unembedded = await memory("nights", 92, { vector: false });
  const foreign = await memory("nights", 93, { model: "some-other-embedder" });

  const result = await runMeaningProjection(t.env, NOW);
  assert.deepEqual(
    [result.placed, result.total, result.unembedded, result.otherModel, result.overCap],
    [30, 32, 1, 1, 0],
    "archived and superseded are not live, so not in the total either",
  );
  const placed = new Set((await storedPoints()).map((p) => p.memory_id));
  for (const left of [archived, superseded, unembedded, foreign]) assert.ok(!placed.has(left.id), `memory ${left.id} is not placed`);
  for (const m of kept) assert.ok(placed.has(m.id));
  assert.equal(result.placed + result.unembedded + result.otherModel + result.overCap, result.total);
});

test("a memory archived since the last night leaves the picture, and one deleted leaves with it", async () => {
  const seeded = await world(10);
  await runMeaningProjection(t.env, NOW);
  assert.equal((await storedPoints()).length, 30);

  // Deleted outright: the row goes with the memory, before any night comes.
  await t.db.query(`DELETE FROM observations WHERE id = $1`, [seeded[0].id]);
  assert.equal((await storedPoints()).length, 29);
  assert.ok(!(await storedPoints()).some((p) => p.memory_id === seeded[0].id));

  // Archived: still stored until the next night, then gone.
  await t.db.query(`UPDATE observations SET archived_at = NOW() WHERE id = $1`, [seeded[1].id]);
  const night = await runMeaningProjection(t.env, hoursLater(8));
  assert.equal(night.ran, true);
  const after = await storedPoints();
  assert.equal(after.length, 28);
  assert.ok(!after.some((p) => p.memory_id === seeded[1].id));
});

test("above the cap, the newest memories are placed and the run says how many were left out", async () => {
  const seeded = await world(10);
  const result = await runMeaningProjection(t.env, NOW, { cap: 12 });
  assert.deepEqual([result.placed, result.total, result.overCap], [12, 30, 18]);
  const placed = (await storedPoints()).map((p) => p.memory_id);
  assert.deepEqual(placed, seeded.map((s) => s.id).sort((a, b) => a - b).slice(-12));
  const read = await readMeaning(t.env);
  assert.deepEqual([read.placed, read.total, read.overCap], [12, 30, 18]);
  assert.match(read.note ?? "", /newest 12 memories; 18 older/);
  assert.equal(MEANING_CAP, 20_000);
});

test("a mind with no vectors has an empty picture that says so", async () => {
  await memory("garden", 1, { vector: false });
  await memory("sea", 2, { vector: false });
  const result = await runMeaningProjection(t.env, NOW);
  assert.deepEqual([result.ran, result.placed, result.total, result.unembedded, result.themes], [true, 0, 2, 2, 0]);
  const read = await readMeaning(t.env);
  assert.deepEqual([read.placed, read.total, read.unembedded, read.points, read.clusters], [0, 2, 2, [], []]);
  assert.match(read.note ?? "", /nothing to place/);
  // And a second night is skipped, not redone.
  assert.equal((await runMeaningProjection(t.env, hoursLater(24))).skipped, "unchanged");
});

test("the picture does not flip or spin between nights", async () => {
  const seeded = await world(20);
  await runMeaningProjection(t.env, NOW);
  const first = new Map((await storedPoints()).map((p) => [p.memory_id, p]));
  const firstThemes = (await storedThemes()).map((c) => c.id);

  // Ten more memories, and the next night.
  for (let j = 30; j < 34; j++) for (const theme of Object.keys(THEMES)) await memory(theme, j);
  await runMeaningProjection(t.env, hoursLater(24));
  const second = await storedPoints();
  assert.equal(second.length, 72);
  let worst = 0;
  for (const p of second) {
    const was = first.get(p.memory_id);
    if (was) worst = Math.max(worst, Math.hypot(p.x - was.x, p.y - was.y));
  }
  assert.ok(worst < 0.2, `no memory moved more than ${worst}`);
  // The themes are the same themes, under the same numbers.
  assert.deepEqual((await storedThemes()).map((c) => c.id), firstThemes);
  for (const s of seeded) assert.equal(second.find((p) => p.memory_id === s.id)!.cluster, first.get(s.id)!.cluster);
});

test("a layout that comes out rotated and reflected is turned back to match the night before", async () => {
  const seeded = await world(10);
  const ids = seeded.map((s) => s.id).sort((a, b) => a - b);
  const vectors = (): Float32Array => {
    const byId = new Map(seeded.map((s) => [s.id, vectorFor(s.theme, s.text)]));
    return Float32Array.from(ids.flatMap((id) => byId.get(id)!));
  };
  const terms = ids.map(() => ["w:x"]);
  const natural = await computeLayout(ids, vectors(), 768, terms, new Map());

  // Last night's picture was this one, turned by 70 degrees and flipped.
  const c = Math.cos(1.22), s = Math.sin(1.22);
  const prior = new Map<number, PriorPoint>(natural.points.map((p) => [p.id, { x: c * p.x - s * -p.y, y: s * p.x + c * -p.y, cluster: p.cluster }]));
  const aligned = await computeLayout(ids, vectors(), 768, terms, prior);
  for (const p of aligned.points) {
    const was = prior.get(p.id)!;
    assert.ok(Math.hypot(p.x - was.x, p.y - was.y) < 1e-6, "back where it was");
  }
  // Without last night, it is what it naturally is, and different from the turned one.
  assert.ok(natural.points.some((p) => Math.hypot(p.x - prior.get(p.id)!.x, p.y - prior.get(p.id)!.y) > 0.1));
});

test("a theme keeps its number while it is mostly the same theme, and a new one takes a number never used", () => {
  const prior = new Map<number, PriorPoint>();
  for (let id = 1; id <= 30; id++) prior.set(id, { x: 0, y: 0, cluster: id <= 15 ? 4 : 7 });
  // New clusters 0 and 1 are the old 7 and 4 (swapped order); cluster 2 is memories 31-40, which are new.
  const ids = Array.from({ length: 40 }, (_, i) => i + 1);
  const assign = ids.map((id) => (id <= 15 ? 1 : id <= 30 ? 0 : 2));
  assert.deepEqual(carryThemeIds(ids, assign, 3, prior), [7, 4, 8]);
  // No earlier night: numbered from 0.
  assert.deepEqual(carryThemeIds(ids, assign, 3, new Map()), [0, 1, 2]);
  // Under a third in common is a different theme.
  const mixed = ids.map((id) => (id % 5 === 0 ? 0 : 1));
  const carried = carryThemeIds(ids, mixed, 2, prior);
  assert.equal(new Set(carried).size, 2);
});

// ---------------------------------------------------------------------------
// The endpoint
// ---------------------------------------------------------------------------

const get = (path: string) => new Request(`http://mind${path}`);

const ADMIN_KEY = "admin-key-for-the-meaning-tests";
const MIND_KEY = "mind-key-for-the-meaning-tests";

/** A runtime with one mind, TEST, whose database is the test one: a tenant, as a house with more than one mind has. */
function runtime(extra: Record<string, unknown> = {}): Env {
  return { ...t.env, TENANT_SLUGS: "TEST", POSTGRES_TEST: t.env.POSTGRES, IMAGES_TEST: {}, TEST_MIND_API_KEY: MIND_KEY, ...extra } as unknown as Env;
}

test("the endpoint gives the picture in its shape, and reads without writing", async () => {
  await world();
  await setting("meaning_projection", true);
  await runMeaningProjection(t.env, NOW);

  const res = await handleAdminPrideMind(get("/api/admin/pride/mind/test/meaning"), runtime(), "test", "meaning");
  assert.equal(res.status, 200);
  const body = await res.json() as Record<string, any>;

  assert.deepEqual(Object.keys(body).sort(), ["clusters", "computedAt", "model", "otherModel", "overCap", "placed", "points", "total", "unembedded"]);
  assert.equal(body.computedAt, NOW.toISOString());
  assert.equal(body.model, WORKERS_EMBEDDING_MODEL);
  assert.deepEqual([body.placed, body.total, body.unembedded], [60, 60, 0]);
  assert.equal(body.points.length, 60);
  assert.deepEqual(Object.keys(body.points[0]).sort(), ["cluster", "id", "x", "y"]);
  assert.equal(body.clusters.length, 3);
  assert.deepEqual(Object.keys(body.clusters[0]).sort(), ["id", "label", "size", "x", "y"]);
  assert.deepEqual(body.clusters.map((c: any) => c.size), [20, 20, 20]);
  const clusterIds = new Set(body.clusters.map((c: any) => c.id));
  for (const p of body.points) assert.ok(clusterIds.has(p.cluster) && Math.abs(p.x) <= 1 && Math.abs(p.y) <= 1);
  assert.ok(body.points.every((p: any, i: number) => i === 0 || body.points[i - 1].id < p.id), "in id order");

  // The handler itself only reads, on the pool and on any connection it borrows.
  const statements: string[] = [];
  const watched = {
    ...t.env,
    DB_OVERRIDE: tapConnections(tapDb(dbOf(t.env), (sql) => void statements.push(sql)), (sql) => void statements.push(sql)),
  } as Env;
  assert.equal((await handleApiMeaning(watched)).status, 200);
  // One snapshot for the three tables: a read-only repeatable-read transaction, opened first and closed last, and only selects inside.
  const opened = statements.indexOf("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  assert.ok(opened >= 0, "the snapshot is opened");
  assert.equal(statements[statements.length - 1], "COMMIT");
  const inside = statements.slice(opened + 1, -1);
  assert.ok(inside.length === 3 && inside.every((sql) => /^\s*SELECT\b/i.test(sql)), `only reads: ${statements.map((q) => q.slice(0, 30)).join(" | ")}`);

  // Not a GET.
  assert.equal((await handleAdminPrideMind(new Request("http://mind/x", { method: "POST" }), runtime(), "test", "meaning")).status, 405);
});

test("a mind never projected, and one with the switch off, get an empty picture and a plain note, and nothing is computed", async () => {
  await world(10);
  const view = async () => (await (await handleAdminPrideMind(get("/x"), runtime(), "test", "meaning")).json()) as Record<string, any>;

  const off = await view();
  assert.deepEqual([off.computedAt, off.placed, off.points, off.clusters], [null, 0, [], []]);
  assert.match(off.note, /off for this mind/);

  await setting("meaning_projection", true);
  const never = await view();
  assert.deepEqual([never.computedAt, never.placed, never.points, never.clusters], [null, 0, [], []]);
  assert.match(never.note, /has not been made for this mind yet/);
  assert.equal((await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM meaning_run`)).rows[0].n, 0, "the request computed nothing");

  // Switched off after a picture was made: the old picture is not shown.
  await runMeaningProjection(t.env, NOW);
  assert.equal((await view()).placed, 30);
  await setting("meaning_projection", false);
  const withdrawn = await view();
  assert.deepEqual([withdrawn.placed, withdrawn.points], [0, []]);
  assert.match(withdrawn.note, /off for this mind/);
});

// ---------------------------------------------------------------------------
// Who may ask: the admin key, a signed-in house, and not a mind
// ---------------------------------------------------------------------------

const PASSWORD = "correct horse battery staple";
const FAST = { N: 1024, r: 8, p: 1, keylen: 64 };

test("the route answers the admin key and a house session, and refuses no key, a wrong key, the mind's own key and a mind session", async () => {
  await world(10);
  await setting("meaning_projection", true);
  await runMeaningProjection(t.env, NOW);

  const dir = await mkdtemp(path.join(tmpdir(), "meaning-"));
  try {
    const house = new House({ dir, scrypt: FAST, now: () => Date.parse("2026-10-26T12:00:00Z") });
    house.setupCode.issue();
    const env = runtime({ ADMIN_KEY, HOUSE: house });
    const call = async (route: string, options: { bearer?: string; cookie?: string; method?: string; headers?: Record<string, string> } = {}) => {
      const headers: Record<string, string> = { ...(options.headers ?? {}), [CLIENT_ADDRESS_HEADER]: "10.0.0.1" };
      if (options.bearer) headers.Authorization = `Bearer ${options.bearer}`;
      if (options.cookie) headers.Cookie = `${SESSION_COOKIE}=${options.cookie}`;
      const response = await fetchWith(new Request(`http://localhost${route}`, { method: options.method ?? "GET", headers }), env, appHandlers);
      const text = await response.text();
      return { status: response.status, text, setCookie: response.headers.get("set-cookie") };
    };
    const route = "/api/admin/pride/mind/test/meaning";

    const admin = await call(route, { bearer: ADMIN_KEY });
    assert.equal(admin.status, 200);
    assert.equal(JSON.parse(admin.text).placed, 30);

    assert.equal((await call(route)).status, 401, "no key");
    assert.equal((await call(route, { bearer: "wrong" })).status, 401, "a wrong key");
    assert.equal((await call(route, { bearer: MIND_KEY })).status, 401, "the mind's own key is not the admin's");

    // A house session, once the house has a password, is accepted where the admin key is.
    const setup = await fetchWith(new Request("http://localhost/api/setup/password", {
      method: "POST", headers: { "Content-Type": "application/json", "X-Teiresias": "1", [CLIENT_ADDRESS_HEADER]: "10.0.0.1" }, body: JSON.stringify({ password: PASSWORD, code: house.setupCode.reveal()!.code }),
    }), env, appHandlers);
    const houseToken = setup.headers.get("set-cookie")?.match(new RegExp(`${SESSION_COOKIE}=([^;]*)`))?.[1];
    assert.ok(houseToken, "the house is set up and signed in");
    assert.equal((await call(route, { cookie: houseToken })).status, 200, "a house session");

    // A mind session (the mind's own key, traded for a read-only cookie for that mind) is not the admin's.
    const signed = await fetchWith(new Request("http://localhost/api/session/mind", {
      method: "POST", headers: { "Content-Type": "application/json", "X-Teiresias": "1", [CLIENT_ADDRESS_HEADER]: "10.0.0.2" }, body: JSON.stringify({ mind: "test", key: MIND_KEY }),
    }), env, appHandlers);
    assert.equal(signed.status, 200);
    const mindToken = signed.headers.get("set-cookie")?.match(new RegExp(`${SESSION_COOKIE}=([^;]*)`))?.[1];
    assert.ok(mindToken, "a mind session was made");
    assert.equal((await call(route, { cookie: mindToken })).status, 401, "a mind session");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// What a night is made from: an edit, a rename and a re-stamped vector are all changes
// ---------------------------------------------------------------------------

/** A mind of three themes that has had its first night, and the clock a later night runs at. */
async function afterFirstNight(): Promise<{ seeded: Seeded[]; later: () => Date }> {
  const seeded = await world(10);
  const first = await runMeaningProjection(t.env, NOW);
  assert.equal(first.ran, true);
  let night = 0;
  return { seeded, later: () => hoursLater(24 * ++night) };
}

test("a memory whose words were edited makes the next night recompute (the update time is never written, so only the digest sees it)", async () => {
  const { seeded, later } = await afterFirstNight();
  assert.equal((await runMeaningProjection(t.env, later())).skipped, "unchanged", "nothing edited: nothing to do");
  assert.equal((await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM observations WHERE updated_at IS NOT NULL`)).rows[0].n, 0, "the premise: no update time anywhere");
  await t.db.query(`UPDATE observations SET content = content || ' (and one more thing)' WHERE id = $1`, [seeded[3].id]);
  const night = await runMeaningProjection(t.env, later());
  assert.equal(night.ran, true);
  assert.equal(night.skipped, undefined);
});

test("an entity renamed makes the next night recompute, since the labels are made from entity names", async () => {
  const { later } = await afterFirstNight();
  await t.db.query(`UPDATE entities SET name = 'The vegetable plot' WHERE name = 'The allotment'`);
  const night = await runMeaningProjection(t.env, later());
  assert.equal(night.ran, true);
  assert.ok((await storedThemes()).some((c) => c.label.includes("vegetable plot")), "the new name is in a label");
});

test("a vector re-stamped in place makes the next night recompute", async () => {
  const { seeded, later } = await afterFirstNight();
  const row = (await t.db.query<{ id: string; content: string | null; embedding_model: string | null }>(
    `SELECT id, content, embedding_model FROM embeddings WHERE source_id = $1`, [seeded[0].id])).rows[0];
  assert.equal(await vectorRestamp(dbOf(t.env), [{
    id: row.id, values: vectorFor("sea", "somewhere else entirely"), model: WORKERS_EMBEDDING_MODEL, was: { content: row.content, model: row.embedding_model },
  }]), 1);
  const night = await runMeaningProjection(t.env, later());
  assert.equal(night.ran, true);
  // And now that it is made again, the next is quiet.
  assert.equal((await runMeaningProjection(t.env, later())).skipped, "unchanged");
});

test("the run says whether the plane's axes settled", async () => {
  await world(10);
  await runMeaningProjection(t.env, NOW);
  assert.equal((await t.db.query<{ converged: boolean }>(`SELECT converged FROM meaning_run`)).rows[0].converged, true);
});

// ---------------------------------------------------------------------------
// Awkward data, whole pipeline
// ---------------------------------------------------------------------------

async function memoryWithVector(text: string, values: number[]): Promise<number> {
  const eid = await entityId("The allotment");
  const id = (await t.db.query<{ id: number }>(`INSERT INTO observations (entity_id, content) VALUES ($1, $2) RETURNING id`, [eid, text])).rows[0].id;
  await vectorUpsert(dbOf(t.env), [{ id: `obs-${eid}-${id}`, values, model: WORKERS_EMBEDDING_MODEL, metadata: { source: "observation" } }]);
  return id;
}

function sane(points: StoredPoint[]): void {
  for (const p of points) {
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y), "finite");
    assert.ok(Math.hypot(p.x, p.y) <= 1 + 1e-9, "inside the disc");
  }
}

test("memories whose vectors are all the same come out as one point, one theme, and no NaN", async () => {
  const same = hashUnit("one vector for everything");
  for (let j = 0; j < 20; j++) await memoryWithVector(`the very same thing, said ${j} times`, same);
  const result = await runMeaningProjection(t.env, NOW);
  assert.deepEqual([result.ran, result.placed, result.converged], [true, 20, true]);
  const points = await storedPoints();
  sane(points);
  assert.ok(points.every((p) => p.x === 0 && p.y === 0), "nothing differs, so nothing is apart");
  const themes = await storedThemes();
  assert.equal(themes.reduce((n, c) => n + c.size, 0), 20);
  assert.ok(themes.every((c) => c.label.length > 0 && Number.isFinite(c.x) && Number.isFinite(c.y)));
});

test("memories whose vectors are one direction, and its opposite, come out on a line (rank one), with no NaN", async () => {
  const u = hashUnit("the one direction");
  for (let j = 0; j < 30; j++) await memoryWithVector(`on one side or the other, number ${j}`, u.map((x) => (j % 2 ? -x : x)));
  const result = await runMeaningProjection(t.env, NOW);
  assert.deepEqual([result.ran, result.placed, result.converged], [true, 30, true]);
  const points = await storedPoints();
  sane(points);
  assert.ok(points.every((p) => Math.abs(p.y) < 1e-9), "all along one axis");
  assert.equal(new Set(points.map((p) => p.x.toFixed(9))).size, 2, "two places, one each side");
  const themes = await storedThemes();
  assert.equal(themes.reduce((n, c) => n + c.size, 0), 30);
  assert.ok(themes.every((c) => c.label.length > 0));
});

test("more than one page of memories are all read, whatever is in the middle that is left out", async () => {
  // 1,150 memories (the pass reads a thousand at a time) with, among them, runs that have no vector, another model, are archived, or superseded.
  const eid = await entityId("The allotment");
  await t.db.query(`INSERT INTO observations (entity_id, content) SELECT $1, 'memory number ' || g || ' of the field and the frost' FROM generate_series(1, 1150) g`, [eid]);
  const ids = (await t.db.query<{ id: number }>(`SELECT id FROM observations ORDER BY id`)).rows.map((r) => r.id);
  const noVector = new Set(ids.slice(395, 420));
  const foreign = new Set(ids.slice(498, 512));
  const archived = new Set(ids.slice(598, 606));
  const superseded = new Set(ids.slice(1000, 1004));
  await t.db.query(`UPDATE observations SET archived_at = NOW() WHERE id = ANY($1::int[])`, [[...archived]]);
  await t.db.query(`UPDATE observations SET superseded_by = $2 WHERE id = ANY($1::int[])`, [[...superseded], ids[0]]);
  const items = ids.filter((id) => !noVector.has(id)).map((id) => ({
    id: `obs-${eid}-${id}`,
    values: vectorFor(["garden", "sea", "nights"][id % 3], `memory ${id}`),
    model: foreign.has(id) ? "some-other-embedder" : WORKERS_EMBEDDING_MODEL,
    metadata: { source: "observation" },
  }));
  for (let from = 0; from < items.length; from += 200) await vectorUpsert(dbOf(t.env), items.slice(from, from + 200));

  const result = await runMeaningProjection(t.env, NOW);
  const expected = ids.filter((id) => !noVector.has(id) && !foreign.has(id) && !archived.has(id) && !superseded.has(id));
  assert.deepEqual((await storedPoints()).map((p) => p.memory_id), expected);
  assert.deepEqual(
    [result.placed, result.total, result.unembedded, result.otherModel, result.overCap],
    [expected.length, 1150 - archived.size - superseded.size, noVector.size, foreign.size, 0],
  );
});

test("a vector that cannot be read is refused, not guessed at", () => {
  const out = new Float32Array(4);
  assert.equal(readVector("[1,2,3,4]", 4, out, 0), true);
  assert.deepEqual(Array.from(out), [1, 2, 3, 4]);
  assert.equal(readVector("[1,2,3]", 4, out, 0), false, "too short");
  assert.equal(readVector("[1,2,3,4,5]", 4, out, 0), false, "too long");
  assert.equal(readVector("[1,2,NaN,4]", 4, out, 0), false, "not a number");
  assert.equal(readVector("[1,2,Infinity,4]", 4, out, 0), false, "not finite");
});
