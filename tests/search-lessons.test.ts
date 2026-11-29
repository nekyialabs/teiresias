/**
 * The lesson line of mind_search (sleep wave P3; needs the lessons switch,
 * default off).
 *
 * P1's lessons API (readKeptLessonsByIds, noteLessonsShown, effectiveStrength) is a
 * stub in this branch, so the tests stand in for it with the same contract in SQL
 * on the 0056 table: kept lessons only, a weak use bumps shown_count and
 * never uses or last_used_at (item 18). What is tested is what search does with them.
 */

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { handleMindSearch } from "../src/tools/mind/search";
import { configureSearchExtras } from "../src/tools/mind/search-connected";
import type { LessonRow } from "../src/memory/lessons";
import { LESSON_SHOWN_MAX } from "../src/shared/constants";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import { OTHER_EMBEDDING_MODEL } from "./helpers/tag";
import { setEmbedderForTests, setEmbeddingProvidersForTests } from "../src/shared/mind-helpers";
import { resetEmbeddingProviderCacheForTests } from "../src/shared/mind-settings";
import { formatCalendarDay, houseDay } from "../src/shared/time";
import type { Env } from "../src/types";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { holdBaselineBarsForTests } from "./helpers/bars";
import { BASELINE_THRESHOLDS, setWorkersThresholdsForTests } from "../src/shared/thresholds";
import { dbOf, marks } from "../src/db";
import { vectorUpsert } from "../src/vectors";
import { tapDb } from "./helpers/spy-db";

// These fixtures craft their cosines against the baseline bars, not the Workers bars.
holdBaselineBarsForTests();

const vec = (tilt: number) => {
  const v = Array.from({ length: 768 }, () => 0);
  v[0] = 1;
  v[1] = tilt;
  const m = Math.hypot(1, tilt);
  return v.map((x) => x / m);
};
/** The tilt that gives this cosine to a query on axis 0. */
const tiltFor = (cosine: number) => Math.sqrt(1 / (cosine * cosine) - 1);

let t: TestDb;
let restoreEmbedder: () => void;
let restoreLocal: (() => void) | undefined;
let restoreDeps: (() => void) | undefined;
let rowModel = WORKERS_EMBEDDING_MODEL;

/** P1's contract, in SQL (see the header). */
const readKept = async (env: Env, ids: number[]): Promise<LessonRow[]> => {
  if (!ids.length) return [];
  const r = await dbOf(env).many(`SELECT * FROM lessons WHERE status = 'kept' AND id IN (${marks(ids.length)})`, ids);
  return r as unknown as LessonRow[];
};
const noteShown = async (env: Env, ids: number[]): Promise<void> => {
  await dbOf(env).exec(`UPDATE lessons SET shown_count = shown_count + 1 WHERE id IN (${marks(ids.length)})`, ids);
};
const strengthOf = (row: LessonRow) => Number(row.strength);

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
             subconscious, citations, memory_links, ageing_armed, lessons
    RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key IN ('lessons', 'embedding_provider', 'ageing');
  `);
  rowModel = WORKERS_EMBEDDING_MODEL;
  resetEmbeddingProviderCacheForTests();
  restoreDeps = configureSearchExtras({
    readKeptLessonsByIds: readKept,
    noteLessonsShown: noteShown,
    effectiveStrength: strengthOf,
  });
});
afterEach(() => {
  restoreLocal?.();
  restoreLocal = undefined;
  restoreDeps?.();
  restoreDeps = undefined;
});

async function otherMind() {
  restoreLocal = setEmbeddingProvidersForTests({ other: { model: OTHER_EMBEDDING_MODEL, embed: async (_env, texts) => texts.map(() => vec(0)) } });
  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('embedding_provider', '"other"'::jsonb)
                    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`);
  resetEmbeddingProviderCacheForTests();
  rowModel = OTHER_EMBEDDING_MODEL;
}
async function setFlag(key: string, on: boolean) {
  await t.db.query(
    `INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [key, JSON.stringify(on)],
  );
}
const one = async <T>(sql: string, params: unknown[] = []): Promise<T> => (await t.db.query<T>(sql, params)).rows[0];

/** One memory for "gateway" to find, so there are results for the line to sit above. */
async function seedShown(): Promise<void> {
  const tova = (await one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person') RETURNING id`)).id;
  const id = (await one<{ id: number }>(
    `INSERT INTO observations (entity_id, content, weight, added_at) VALUES ($1, 'the gateway fix was promised on Friday', 'medium', NOW() - interval '3 days') RETURNING id`, [tova])).id;
  await vectorUpsert(dbOf(t.env), [{ id: `obs-${tova}-${id}`, values: vec(0.1), model: rowModel, metadata: { source: "observation", entity: "Tova", content: "the gateway fix was promised on Friday" } }]);
}

interface LessonIn {
  text: string;
  broke?: string | null;
  goal?: string | null;
  uses?: number;
  strength?: number;
  status?: "kept" | "retired";
  /** Cosine of its cue vector to the query; none: no vector. */
  cosine?: number;
  daysAgo?: number;
}
async function lesson(l: LessonIn): Promise<number> {
  const id = (await one<{ id: number }>(`
    INSERT INTO lessons (text, goal, broke, cue_text, uses, strength, status, source, known_as, written_by, created_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, 'self', 'inferred', 'self', NOW() - interval '${l.daysAgo ?? 6} days') RETURNING id`,
    [l.text, l.goal ?? null, l.broke ?? null, `cue: ${l.text}`, l.uses ?? 0, l.strength ?? 0, l.status ?? "kept"])).id;
  if (l.cosine !== undefined) {
    await vectorUpsert(dbOf(t.env), [{ id: `lesson-${id}`, values: vec(tiltFor(l.cosine)), model: rowModel, metadata: { source: "lesson", lesson_id: id, content: `cue: ${l.text}` } }]);
  }
  return id;
}

async function settle(): Promise<void> {
  await new Promise((r) => setTimeout(r, 60));
  await t.db.exec(`UPDATE observations SET access_count = 0, last_accessed_at = NULL`);
}
async function search(params: Record<string, unknown>, env: Env = t.env): Promise<string> {
  const out = await handleMindSearch(env, params);
  await settle();
  return out;
}
const lessonLinesOf = (out: string): string[] => out.split("\n").filter((l) => l.startsWith("Last time ("));
const dayOf = (daysAgo: number) => formatCalendarDay(houseDay(new Date(Date.now() - daysAgo * 86_400_000)));

function recording(env: Env): { env: Env; sql: string[] } {
  const sql: string[] = [];
  return { env: { ...env, DB_OVERRIDE: tapDb(dbOf(env), (s) => { sql.push(s); }) } as unknown as Env, sql };
}


test(`it needs the lessons switch; without it nothing shows`, async () => {
  await seedShown();
  await lesson({ text: "ask Bram what done means before promising a date", broke: "a date promised that nobody had agreed", cosine: 0.9 });
  const plain = await search({ query: "gateway" });
  assert.doesNotMatch(plain, /Last time/);
  await setFlag("lessons", false);
  assert.equal(await search({ query: "gateway" }), plain, "stored false");
  await setFlag("lessons", true);
  assert.match(await search({ query: "gateway" }), /Last time \(/);
});

test(`the line, in Corin's words: the date, what broke, what was kept, the lesson number and, when it helped, how often`, async () => {
  await seedShown();
  const first = await lesson({ text: "ask Bram what done means before promising a date", broke: "a date promised that nobody had agreed.", uses: 0, cosine: 0.9, daysAgo: 6 });
  const second = await lesson({ text: "write the number down when you say it", goal: "quote a price", uses: 3, cosine: 0.85, daysAgo: 12 });
  await setFlag("lessons", true);
  const out = await search({ query: "gateway" });
  assert.deepEqual(lessonLinesOf(out), [
    `Last time (${dayOf(6)}): a date promised that nobody had agreed. You kept: "ask Bram what done means before promising a date" (lesson #${first}).`,
    `Last time (${dayOf(12)}): quote a price. You kept: "write the number down when you say it" (lesson #${second}, helped 3 times).`,
  ]);
  // Advice before results: after the title, before everything the search found.
  assert.match(out, /^## Search Results[^\n]*\n\nLast time \(/);
  assert.ok(out.indexOf("Last time") < out.indexOf("**Memories:**"));
});

test(`only kept lessons: a retired one, or one with no row, is not shown even when its cue is a perfect match`, async () => {
  await seedShown();
  await lesson({ text: "retired lesson", status: "retired", cosine: 0.99 });
  const rusty = await lesson({ text: "its row is about to go", cosine: 0.98 });
  await t.db.query(`DELETE FROM lessons WHERE id = $1`, [rusty]);
  const kept = await lesson({ text: "kept lesson", cosine: 0.9 });
  await setFlag("lessons", true);
  const out = await search({ query: "gateway" });
  assert.equal(lessonLinesOf(out).length, 1);
  assert.match(out, new RegExp(`kept lesson" \\(lesson #${kept}\\)`));
  assert.doesNotMatch(out, /retired lesson|about to go/);
  // Even if the reader handed a retired row back, it would not be shown.
  restoreDeps?.();
  restoreDeps = configureSearchExtras({ readKeptLessonsByIds: async (env, ids) => (await dbOf(env).many(`SELECT * FROM lessons WHERE id IN (${marks(ids.length)})`, ids)) as unknown as LessonRow[], noteLessonsShown: noteShown, effectiveStrength: strengthOf });
  await lesson({ text: "retired but handed back", status: "retired", cosine: 0.99 });
  assert.doesNotMatch(await search({ query: "gateway" }), /handed back/);
});

test(`at most ${LESSON_SHOWN_MAX}, by cosine first and strength for a tie; below the bar is not shown`, async () => {
  await seedShown();
  const far = await lesson({ text: "far from the query", cosine: 0.5, strength: 5 });
  const weak = await lesson({ text: "tied but weak", cosine: 0.8, strength: 0.2 });
  const strong = await lesson({ text: "tied and strong", cosine: 0.8, strength: 1.5 });
  const near = await lesson({ text: "nearest of all", cosine: 0.95, strength: 0 });
  await setFlag("lessons", true);
  const first = lessonLinesOf(await search({ query: "gateway" }));
  assert.equal(first.length, LESSON_SHOWN_MAX);
  assert.match(first[0], new RegExp(`nearest of all.*lesson #${near}\\)`));
  assert.match(first[1], new RegExp(`tied and strong.*lesson #${strong}\\)`));
  const all = (await search({ query: "gateway" }));
  assert.doesNotMatch(all, /far from the query|tied but weak/);
  assert.ok(far && weak);
});

test(`showing is a weak use: shown_count moves, uses and last_used_at never do`, async () => {
  await seedShown();
  const id = await lesson({ text: "wait for the word before the work", uses: 2, cosine: 0.9 });
  await setFlag("lessons", true);
  const calls: number[][] = [];
  restoreDeps?.();
  restoreDeps = configureSearchExtras({ readKeptLessonsByIds: readKept, noteLessonsShown: async (env, ids) => { calls.push(ids); await noteShown(env, ids); }, effectiveStrength: strengthOf });
  await search({ query: "gateway" });
  await search({ query: "gateway" });
  assert.deepEqual(calls, [[id], [id]]);
  const row = await one<{ shown_count: number; uses: number; last_used_at: Date | null }>(`SELECT shown_count, uses, last_used_at FROM lessons WHERE id = $1`, [id]);
  assert.equal(row.shown_count, 2);
  assert.equal(row.uses, 2);
  assert.equal(row.last_used_at, null);
});

test(`a lesson that is not shown is not counted as shown`, async () => {
  await seedShown();
  const id = await lesson({ text: "never close enough", cosine: 0.5 });
  await setFlag("lessons", true);
  await search({ query: "gateway" });
  assert.equal((await one<{ shown_count: number }>(`SELECT shown_count FROM lessons WHERE id = $1`, [id])).shown_count, 0);
});

test(`with a filter that narrows the pool, no lesson is looked for`, async () => {
  await seedShown();
  await lesson({ text: "kept lesson", cosine: 0.9 });
  await setFlag("lessons", true);
  assert.match(await search({ query: "gateway" }), /Last time/);
  const rec = recording(t.env);
  const out = await search({ query: "gateway", entity: "Tova" }, rec.env);
  assert.doesNotMatch(out, /Last time/);
  assert.ok(rec.sql.every((s) => !/FROM lessons|UPDATE lessons/.test(s)));
});

test(`a lesson reader that is not there (0056 not applied, or not built) leaves the line out and the search whole`, async () => {
  await seedShown();
  await lesson({ text: "kept lesson", cosine: 0.9 });
  await setFlag("lessons", true);
  restoreDeps?.();
  restoreDeps = configureSearchExtras({ readKeptLessonsByIds: async () => { throw new Error("not built: readKeptLessonsByIds"); } });
  const out = await search({ query: "gateway" });
  assert.match(out, /the gateway fix was promised on Friday/);
  assert.doesNotMatch(out, /Last time/);
});

test("the bar is the one of the space the query was in: a cosine of 0.68 clears Workers' 0.66 (set for this test) and not the baseline's 0.70 that an uncalibrated model gets", async () => {
  const undo = setWorkersThresholdsForTests({ ...BASELINE_THRESHOLDS, lessonCue: 0.66 });
  try {
    await seedShown();
    await lesson({ text: "kept lesson", cosine: 0.68 });
    await setFlag("lessons", true);
    assert.match(await search({ query: "gateway" }), /You kept: "kept lesson"/, "Workers");
    await t.db.exec(`TRUNCATE observations, entities, embeddings, lessons RESTART IDENTITY CASCADE`);
    await otherMind();
    await seedShown();
    await lesson({ text: "kept lesson", cosine: 0.68 });
    assert.doesNotMatch(await search({ query: "gateway" }), /Last time|You kept/, "another model: the baseline");
  } finally {
    undo();
  }
});

test("a lesson with no broke, goal, failure mode or task kind still reads as a line", async () => {
  await seedShown();
  const id = await lesson({ text: "go slowly", cosine: 0.9 });
  await setFlag("lessons", true);
  assert.deepEqual(lessonLinesOf(await search({ query: "gateway" })), [`Last time (${dayOf(6)}). You kept: "go slowly" (lesson #${id}).`]);
});

test("the embedder down: the lesson line is left out (it needs a query vector), and the search still answers", async () => {
  await seedShown();
  await lesson({ text: "kept lesson", cosine: 0.9 });
  await setFlag("lessons", true);
  const back = setEmbedderForTests(async () => { throw new Error("503 UNAVAILABLE: the model is overloaded"); });
  try {
    const out = await search({ query: "gateway" });
    assert.doesNotMatch(out, /Last time/);
  } finally {
    back();
  }
});

test(`lesson_strength_rank (audit 27 Nov 2026): a lesson marked wrong more than it helped gives way to one that helped and an untried one; off, closeness alone`, async () => {
  await seedShown();
  await setFlag("lessons", true);
  const wrong = await lesson({ text: "always promise Friday", cosine: 0.9 });
  await t.db.query(`UPDATE lessons SET wrong_count = 3 WHERE id = $1`, [wrong]);
  await lesson({ text: "write the number down when you say it", uses: 2, strength: 1.1, cosine: 0.88 });
  await lesson({ text: "ask before promising a date", cosine: 0.86 });
  const off = lessonLinesOf(await search({ query: "gateway" })).join("\n");
  assert.match(off, /always promise Friday/);
  assert.match(off, /write the number down/);
  assert.doesNotMatch(off, /ask before promising/);

  await setFlag("lesson_strength_rank", true);
  try {
    const on = lessonLinesOf(await search({ query: "gateway" }));
    assert.equal(on.length, 2);
    assert.match(on[0], /write the number down/);
    assert.match(on[1], /ask before promising/);
  } finally {
    await t.db.query(`DELETE FROM mind_settings WHERE key = 'lesson_strength_rank'`);
  }
});
