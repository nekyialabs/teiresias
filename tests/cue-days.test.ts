// The cue's daily tally (src/shared/cue-days.ts, migration 0007; docs/cue.md "What is stored").
// A real (PGlite) database with the real migrations and the cue test's fake embedder: each reason adds to its own column,
// the day is the mind's own (Europe/London, across the October clock change), the switch off writes nothing, a failing or
// slow tally cannot change the cue's answer or hold it up, nothing but one row of counts is kept, old rows are trimmed,
// and the tally shows in mind_health and in the admin mind detail.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after, before, beforeEach } from "node:test";

import { dbOf, type Db } from "../src/db";
import { processSubconscious } from "../src/daemon/index";
import { cueFor, forgetCueCounts } from "../src/shared/cue";
import { cueTalliesSettled, pruneCueDays, readCueDays, tallyCue, CUE_DAYS_KEEP } from "../src/shared/cue-days";
import { forgetAllSeen } from "../src/shared/cue-seen";
import { workersProvider } from "../src/shared/embedding-providers";
import { setEmbeddingProvidersForTests } from "../src/shared/mind-helpers";
import { observationVectorItem, observationVectorText } from "../src/shared/observation-vector";
import { getEmbeddings } from "../src/shared/mind-helpers";
import { localDay, isNightAt } from "../src/shared/time";
import { handleMindHealth } from "../src/tools/mind/health";
import { CUE_HEALTH_LINE } from "../src/voice/health";
import { vectorUpsert } from "../src/vectors";
import type { Env } from "../src/types";
import { startTestDb, type TestDb } from "./helpers/test-db";

const DIM = 768;
let t: TestDb;
let env: Env;
let entityId = 0;
let restore: () => void = () => undefined;
let queryDelay = 0;

const axis = (k: number): number[] => { const v = new Array<number>(DIM).fill(0); v[k % DIM] = 1; return v; };
const hash = (text: string): number => { let h = 5381; for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0; return h; };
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

before(async () => {
  t = await startTestDb();
  env = { ...t.env, MIND_API_KEY: "cue-days-key", MIND_TIMEZONE: "Europe/London" } as unknown as Env;
  restore = setEmbeddingProvidersForTests({
    workers: {
      model: workersProvider.model,
      async embed(_env, texts, task) {
        if (task === "query" && queryDelay) await new Promise((r) => setTimeout(r, queryDelay));
        return texts.map((x) => fakeVector(x, task));
      },
    },
  });
  entityId = (await dbOf(env).one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Mara', 'person') RETURNING id`))!.id;
});

after(async () => {
  restore();
  await t.stop();
});

beforeEach(async () => {
  setEmbeddingProvidersForTests({})();
  queryDelay = 0;
  forgetAllSeen();
  forgetCueCounts();
  await cueTalliesSettled();
  await t.db.exec(`DELETE FROM cue_days; DELETE FROM embeddings; DELETE FROM observations; DELETE FROM mind_settings WHERE key IN ('cue', 'external_embedding')`);
  await setSwitch("cue", true);
  await setSwitch("external_embedding", true);
});

async function setSwitch(key: string, on: boolean): Promise<void> {
  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key, JSON.stringify(on)]);
}

async function remember(content: string): Promise<number> {
  const row = await dbOf(env).one<{ id: number; added_at: string }>(
    `INSERT INTO observations (entity_id, content, weight, added_at, source) VALUES ($1, $2, 'medium', now() - interval '3 days', 'conversation') RETURNING id, added_at`,
    [entityId, content],
  );
  const [vector] = await getEmbeddings(env, [observationVectorText({ entityName: "Mara", content })]);
  await vectorUpsert(dbOf(env), [observationVectorItem({
    entityId, observationId: row!.id, entityName: "Mara", content, context: "default", weight: "medium", certainty: "believed",
    source: "conversation", addedAt: new Date(row!.added_at).toISOString(),
  }, vector)]);
  return row!.id;
}

const ASK = "what did Mara say about it back then in the spring";

type Row = { day: string; cued: number; silent_short: number; silent_nothing: number; silent_timeout: number; silent_error: number };
async function rows(): Promise<Row[]> {
  return (await t.db.query<Row>(`SELECT to_char(day, 'YYYY-MM-DD') AS day, cued, silent_short, silent_nothing, silent_timeout, silent_error FROM cue_days ORDER BY day`)).rows;
}
const today = (): string => localDay(new Date(), "Europe/London");
const counts = (r: Row): number[] => [r.cued, r.silent_short, r.silent_nothing, r.silent_timeout, r.silent_error];

// ---------------------------------------------------------------------------

test("each reason adds one to its own column, and asked is their sum", async () => {
  // cued
  await remember("Mara kept the green tin of buttons [c=0.90]");
  assert.equal((await cueFor(env, { message: ASK, session: "a" })).reason, "cued");
  await cueTalliesSettled();
  assert.deepEqual((await rows()).map(counts), [[1, 0, 0, 0, 0]]);

  // too-short
  assert.equal((await cueFor(env, { message: "ok then", session: "a" })).reason, "too-short");
  await cueTalliesSettled();
  assert.deepEqual((await rows()).map(counts), [[1, 1, 0, 0, 0]]);

  // nothing-passed: the same memory was already shown in this session
  assert.equal((await cueFor(env, { message: ASK, session: "a" })).reason, "nothing-passed");
  await cueTalliesSettled();
  assert.deepEqual((await rows()).map(counts), [[1, 1, 1, 0, 0]]);

  // timeout: the embedder is slower than the budget, after the switch was read as on
  queryDelay = 600;
  const slow = await cueFor(env, { message: `${ASK} again`, session: "b" }, { budgetMs: 200 });
  queryDelay = 0;
  assert.equal(slow.reason, "timeout");
  await cueTalliesSettled();
  assert.deepEqual((await rows()).map(counts), [[1, 1, 1, 1, 0]]);

  // error: the table the cue reads its rows from is gone for a moment
  await remember("Mara sold the blue bicycle in June [c=0.80]");
  await t.db.exec(`ALTER TABLE observations RENAME TO observations_away`);
  let broken: Awaited<ReturnType<typeof cueFor>>;
  try {
    broken = await cueFor(env, { message: `${ASK} once more`, session: "c" });
  } finally {
    await t.db.exec(`ALTER TABLE observations_away RENAME TO observations`);
  }
  assert.equal(broken.reason, "error");
  await cueTalliesSettled();
  const all = await rows();
  assert.deepEqual(all.map(counts), [[1, 1, 1, 1, 1]]);

  const days = await readCueDays(env, 30);
  assert.equal(days.length, 1);
  assert.deepEqual(days[0], { day: today(), asked: 5, cued: 1, silent: { tooShort: 1, nothingPassed: 1, timeout: 1, error: 1 } });
});

test("the same day counts up in one row; a switch that is off writes nothing and the off answer is not counted", async () => {
  for (let i = 0; i < 3; i++) await cueFor(env, { message: "ok", session: "x" });
  await cueTalliesSettled();
  assert.deepEqual((await rows()).map(counts), [[0, 3, 0, 0, 0]], "one row, three");

  await t.db.exec(`DELETE FROM cue_days`);
  await setSwitch("cue", false);
  assert.equal((await cueFor(env, { message: ASK, session: "x" })).reason, "off");
  assert.equal((await cueFor(env, { message: "ok", session: "x" })).reason, "off");
  await t.db.exec(`DELETE FROM mind_settings WHERE key = 'cue'`);
  assert.equal((await cueFor(env, { message: ASK, session: "x" })).reason, "off");
  await cueTalliesSettled();
  assert.deepEqual(await rows(), [], "nothing written while it is off");
  assert.equal((await readCueDays(env, 30)).length, 0);

  // tallyCue itself ignores "off".
  tallyCue(env, "off");
  await cueTalliesSettled();
  assert.deepEqual(await rows(), []);
});

test("the day is the mind's own: Europe/London, across the October clock change", async () => {
  const at = (iso: string): number => Date.parse(iso);
  // 2026-10-25 is the day the clocks go back: BST (UTC+1) until 01:00 UTC, then GMT.
  const cases: Array<[string, string]> = [
    ["2026-10-24T22:59:00Z", "2026-10-24"], // 23:59 BST, still the 24th
    ["2026-10-24T23:00:00Z", "2026-10-25"], // 00:00 BST, the 25th begins
    ["2026-10-25T00:30:00Z", "2026-10-25"], // 01:30 BST, the first time round
    ["2026-10-25T01:30:00Z", "2026-10-25"], // 01:30 GMT, the second time round: the same day, not a new one
    ["2026-10-25T23:59:00Z", "2026-10-25"], // 23:59 GMT: the 25th is 25 hours long
    ["2026-10-26T00:00:00Z", "2026-10-26"], // 00:00 GMT, the 26th
  ];
  for (const [when] of cases) tallyCue(env, "too-short", at(when));
  await cueTalliesSettled();
  const got = Object.fromEntries((await rows()).map((r) => [r.day, r.silent_short]));
  const expected: Record<string, number> = {};
  for (const [, day] of cases) expected[day] = (expected[day] ?? 0) + 1;
  assert.deepEqual(got, expected);
  assert.deepEqual(expected, { "2026-10-24": 1, "2026-10-25": 4, "2026-10-26": 1 });

  // And through the cue itself, with the cue's own clock.
  await t.db.exec(`DELETE FROM cue_days`);
  await cueFor(env, { message: "ok", session: "x" }, { now: at("2026-10-24T23:30:00Z") });
  await cueTalliesSettled();
  assert.deepEqual((await rows()).map((r) => r.day), ["2026-10-25"]);

  // A mind in another zone has its own day for the same moment.
  const tokyo = { ...env, MIND_TIMEZONE: "Asia/Tokyo" } as Env;
  await t.db.exec(`DELETE FROM cue_days`);
  tallyCue(tokyo, "cued", at("2026-10-24T22:00:00Z"));
  await cueTalliesSettled();
  assert.deepEqual((await rows()).map((r) => r.day), ["2026-10-25"]);
});

test("a tally that fails does not change the cue's answer, and says only its class in the log", async () => {
  await remember("Mara kept the green tin of buttons [c=0.90]");
  const before = await cueFor(env, { message: ASK, session: "one" });
  await cueTalliesSettled();
  assert.equal(before.reason, "cued");

  await t.db.exec(`ALTER TABLE cue_days RENAME TO cue_days_away`);
  const spoken: string[] = [];
  const was = { error: console.error };
  console.error = (...a: unknown[]) => { spoken.push(a.map(String).join(" ")); };
  let after: Awaited<ReturnType<typeof cueFor>>;
  try {
    after = await cueFor(env, { message: ASK, session: "two" });
    await cueTalliesSettled();
  } finally {
    console.error = was.error;
    await t.db.exec(`ALTER TABLE cue_days_away RENAME TO cue_days`);
  }
  assert.deepEqual(after, before, "the same lines, the same reason, the same text");
  const said = spoken.join("\n");
  assert.match(said, /\[cue\] tally not kept \(/, "the miss is logged");
  assert.ok(!/mara|buttons|spring|back then/i.test(said), "and the log has no word of the message or the memory");
});

test("a slow tally does not delay the answer", async () => {
  await remember("Mara kept the green tin of buttons [c=0.90]");
  const real = dbOf(env);
  let tallyStarted = 0;
  const slow: Db = {
    ...real,
    exec: async (sql, params) => {
      if (/cue_days/.test(sql)) {
        tallyStarted = Date.now();
        await new Promise((r) => setTimeout(r, 700));
      }
      return real.exec(sql, params);
    },
  };
  const slowEnv = { ...env, DB_OVERRIDE: slow } as Env;
  const started = Date.now();
  const answer = await cueFor(slowEnv, { message: ASK, session: "slow" });
  const took = Date.now() - started;
  assert.equal(answer.reason, "cued");
  assert.ok(tallyStarted > 0, "the tally was started");
  assert.ok(took < 600, `the answer came back in ${took} ms, before the 700 ms tally finished`);
  assert.deepEqual(await rows(), [], "the tally is still on its way");
  await cueTalliesSettled();
  assert.deepEqual((await rows()).map(counts), [[1, 0, 0, 0, 0]]);
});

test("nothing that traces the day is kept: one row of counts, and no other table changes", async () => {
  // The table has exactly these columns, so there is no place for an id, a score, a time or a word.
  const cols = (await t.db.query<{ column_name: string }>(`SELECT column_name FROM information_schema.columns WHERE table_name = 'cue_days' ORDER BY ordinal_position`)).rows.map((r) => r.column_name);
  assert.deepEqual(cols, ["day", "cued", "silent_short", "silent_nothing", "silent_timeout", "silent_error"]);
  const types = (await t.db.query<{ data_type: string }>(`SELECT data_type FROM information_schema.columns WHERE table_name = 'cue_days' ORDER BY ordinal_position`)).rows.map((r) => r.data_type);
  assert.deepEqual(types, ["date", "integer", "integer", "integer", "integer", "integer"]);

  await remember("Mara kept the green tin of buttons [c=0.90]");
  const everything = async (): Promise<string> => {
    const tables = (await t.db.query<{ table_name: string }>(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`)).rows.map((r) => r.table_name);
    const out: string[] = [];
    for (const name of tables) out.push(`${name}\n${(await t.db.query<{ r: string }>(`SELECT x::text AS r FROM "${name}" x ORDER BY 1`)).rows.map((r) => r.r).join("\n")}`);
    return out.join("\n--\n");
  };
  const message = "quixotic marmalade vexillology expedition with Mara";
  const before = await everything();
  const answer = await cueFor(env, { message, session: "private-session-id-77" });
  await cueTalliesSettled();
  assert.equal(answer.reason, "cued");
  const after = await everything();

  // Take the cue_days section out of both: the rest is the same byte for byte.
  const without = (s: string): string => s.split("\n--\n").filter((part) => !part.startsWith("cue_days\n")).join("\n--\n");
  assert.equal(without(after), without(before), "only cue_days changed");
  const section = after.split("\n--\n").find((part) => part.startsWith("cue_days\n"))!;
  assert.equal(section, `cue_days\n(${today()},1,0,0,0,0)`, "and it is one row of a date and integers");
  // The message and the session id are nowhere in the database; no memory id or vector id is in the tally.
  const lower = after.toLowerCase();
  for (const trace of ["marmalade", "vexillology", "private-session-id-77"]) assert.ok(!lower.includes(trace), trace);
  assert.ok(!/obs-|journal-/.test(section), "no vector id in the tally");
});

test("rows older than 400 days are trimmed, newer ones kept, by the function and by the night's tick", async () => {
  const now = Date.parse("2026-11-08T12:00:00Z");
  const day = (back: number): string => localDay(new Date(now - back * 86_400_000 - 3_600_000), "Europe/London");
  const todayLocal = localDay(new Date(now), "Europe/London");
  assert.equal(CUE_DAYS_KEEP, 400);
  const put = (d: string): Promise<unknown> => t.db.query(`INSERT INTO cue_days (day, cued) VALUES ($1::date, 1)`, [d]);
  const days = [0, 1, 399, 400, 401, 1000].map(day);
  for (const d of days) await put(d);
  assert.equal(await pruneCueDays(env, now), 3, "the 400th day back and older");
  assert.deepEqual((await rows()).map((r) => r.day), [day(399), day(1), day(0)].sort());
  assert.equal(await pruneCueDays(env, now), 0, "nothing more, and safe twice");
  assert.ok(todayLocal);

  // The night's tick does it, with the switch off too.
  await t.db.exec(`DELETE FROM cue_days`);
  await setSwitch("cue", false);
  const zone = ["Etc/GMT-14", "Etc/GMT-13", "Etc/GMT-12", "Etc/GMT-11", "Etc/GMT-10", "Etc/GMT-9", "Etc/GMT-8", "Etc/GMT-7", "Etc/GMT-6", "Etc/GMT-5", "Etc/GMT-4", "Etc/GMT-3", "Etc/GMT-2", "Etc/GMT-1", "Etc/GMT", "Etc/GMT+1", "Etc/GMT+2", "Etc/GMT+3", "Etc/GMT+4", "Etc/GMT+5", "Etc/GMT+6", "Etc/GMT+7", "Etc/GMT+8", "Etc/GMT+9", "Etc/GMT+10", "Etc/GMT+11", "Etc/GMT+12"]
    .find((z) => isNightAt(z, new Date()));
  assert.ok(zone, "somewhere on earth it is night");
  const nightEnv = { ...env, MIND_TIMEZONE: zone } as Env;
  const nowLocal = localDay(new Date(), zone!);
  await t.db.query(`INSERT INTO cue_days (day, cued) VALUES ($1::date - 401, 5), ($1::date - 399, 7)`, [nowLocal]);
  assert.deepEqual(await processSubconscious(nightEnv), { ran: true });
  const left = await t.db.query<{ cued: number }>(`SELECT cued FROM cue_days ORDER BY day`);
  assert.deepEqual(left.rows.map((r) => r.cued), [7], "the old row went at night; the newer one stayed");
});

test("mind_health: a line while the switch is on, none while it is off", async () => {
  const health = async (): Promise<string> => handleMindHealth(env);
  assert.ok((await health()).includes("Cue, last 7 days: not asked yet."));

  const put = (back: number, cued: number, short: number, nothing: number, timeout = 0, error = 0): Promise<unknown> =>
    t.db.query(`INSERT INTO cue_days (day, cued, silent_short, silent_nothing, silent_timeout, silent_error) VALUES ($1::date - $2::int, $3, $4, $5, $6, $7)`, [today(), back, cued, short, nothing, timeout, error]);
  await put(0, 5, 12, 6);
  await put(6, 6, 8, 5);
  await put(7, 90, 90, 90); // the eighth day back is not in the seven
  assert.ok((await health()).includes("Cue, last 7 days: asked 42, gave lines 11, silent 31 (too short 20, nothing fit 11)."), "the example of the brief, exactly");

  await put(3, 0, 0, 0, 2, 1);
  const line = CUE_HEALTH_LINE({ asked: 45, cued: 11, tooShort: 20, nothingPassed: 11, timeout: 2, error: 1 });
  assert.equal(line, "Cue, last 7 days: asked 45, gave lines 11, silent 34 (too short 20, nothing fit 11, timed out 2, failed 1).");
  assert.ok((await health()).includes(line));

  await setSwitch("cue", false);
  assert.ok(!(await health()).includes("Cue, last 7 days"), "off: no line");
});

test("migration 0007: up, down, then up again", async () => {
  const up = readFileSync("migrations/postgres/0007_cue_days.sql", "utf8");
  const down = readFileSync("migrations/postgres/down/0007.down.sql", "utf8");
  const had = (await t.db.query<{ version: string; applied_at: Date; checksum: string }>(`SELECT version, applied_at, checksum FROM schema_migrations WHERE version = '0007'`)).rows[0];
  assert.ok(had, "applied through the runner");
  const present = async (): Promise<boolean> => (await t.db.query<{ r: unknown }>(`SELECT to_regclass('cue_days') AS r`)).rows[0].r !== null;
  try {
    assert.ok(await present());
    await t.db.exec(down);
    assert.ok(!(await present()), "down takes the table back");
    assert.equal((await t.db.query(`SELECT 1 FROM schema_migrations WHERE version = '0007'`)).rows.length, 0);
    await t.db.exec(down); // safe to run twice
    await t.db.exec(up);
    assert.ok(await present(), "up again");
    await t.db.query(`INSERT INTO cue_days (day, cued) VALUES ('2026-11-08', 1)`);
    assert.deepEqual((await rows()).map(counts), [[1, 0, 0, 0, 0]]);
    await assert.rejects(t.db.query(`UPDATE cue_days SET cued = -1`), /check/i, "a count is never negative");
  } finally {
    await t.db.exec(`DELETE FROM cue_days`);
    await t.db.query(`INSERT INTO schema_migrations (version, applied_at, checksum) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [had.version, had.applied_at, had.checksum]);
  }
});
