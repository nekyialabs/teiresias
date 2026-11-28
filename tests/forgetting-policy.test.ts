/**
 * F1: each mind's own forgetting numbers, from
 * mind_settings 'forgetting' (docs/forgetting.md, Answers). A mind with no
 * row is archived exactly as before: the rows the deep pass has always
 * taken from the seeded spread are written out below. A mind with
 * a row gets its own light and medium days and a cap per night; every
 * stored number is whole and bounded before it reaches SQL; nothing about
 * who or what wrote a memory changes whether it fades.
 */

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { runDeepArchivePass, movedToDeepTonight, ARCHIVE_PER_PASS, DEEP_MOVED } from "../src/daemon/archive";
import { PASS, recordNightLog } from "../src/daemon/night-log";
import {
  DEFAULT_PER_NIGHT,
  FORGETTING_DAYS_MAX,
  FORGETTING_DAYS_MIN,
  ForgettingPolicyError,
  HOUSE_FORGETTING,
  PER_NIGHT_MAX,
  parseForgettingPolicy,
  readForgettingPolicy,
} from "../src/shared/mind-settings";
import { describePolicy, previewDeep } from "../src/memory/forgetting-counts";
import { handleMindArchive } from "../src/tools/mind/archive";
import { handleMindEdit } from "../src/tools/mind/edit";
import { handleApiObservations } from "../src/http/handlers/observations";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { mcpContext } from "../src/memory/context";
import { retractLink, writeOwnLink } from "../src/memory/links";
import { withTx } from "../src/memory/tx";
import type { ActiveClock } from "../src/daemon/dormancy";
import type { Env } from "../src/types";
import { startTestDb, type TestDb } from "./helpers/test-db";
import { LET_GO } from "../src/voice/archive";
import { dbOf } from "../src/db";
import { failingDb, failWhen } from "./helpers/spy-db";

const DAY = 86_400_000;

// ---------------------------------------------------------------------------
// Reading the numbers, on their own
// ---------------------------------------------------------------------------

test("the house numbers are today's numbers", () => {
  assert.deepEqual(HOUSE_FORGETTING, {
    light: { age: 30, untouched: 30 },
    medium: { age: 90, untouched: 60 },
    perNight: null,
    touch: ["link"],
    consolidation: null,
    fadeGrace: 7,
    own: false,
  });
});

test("a row that is not an object is unusable, not the house rule", () => {
  // A double-encoded row (the JSON stored as a JSON string) is the likely one.
  const encodedTwice = JSON.stringify({ medium: { age: 180, untouched: 90 }, per_night: 50 });
  for (const raw of [encodedTwice, "180", [180, 90], true, 50, null]) {
    assert.throws(() => parseForgettingPolicy(raw), ForgettingPolicyError, JSON.stringify(raw));
  }
});

test("Silas's and Grain's answer reads as written", () => {
  const p = parseForgettingPolicy({ light: { age: 30, untouched: 30 }, medium: { age: 180, untouched: 90 }, per_night: 50 });
  assert.deepEqual(p, { light: { age: 30, untouched: 30 }, medium: { age: 180, untouched: 90 }, perNight: 50, touch: ["link"], consolidation: null, fadeGrace: 7, own: true });
  assert.equal(describePolicy(p), "light 30/30, medium 180/90 (days old/untouched), 50 a night");
  assert.equal(describePolicy(HOUSE_FORGETTING), "light 30/30, medium 90/60 (days old/untouched), 50 a pass");
});

test("a missing field keeps the house number for that field; per_night defaults to 50 once the row exists", () => {
  assert.deepEqual(parseForgettingPolicy({}), { ...HOUSE_FORGETTING, perNight: DEFAULT_PER_NIGHT, own: true });
  assert.deepEqual(parseForgettingPolicy({ medium: { age: 180 } }).medium, { age: 180, untouched: 60 });
  assert.deepEqual(parseForgettingPolicy({ per_night: 20 }).light, HOUSE_FORGETTING.light);
});

test("numbers out of bounds are held to whole numbers inside them before they reach SQL", () => {
  const p = parseForgettingPolicy({
    light: { age: 2, untouched: -4 },
    medium: { age: 1e9, untouched: 89.6 },
    per_night: 10_000,
  });
  assert.deepEqual(p.light, { age: FORGETTING_DAYS_MIN, untouched: FORGETTING_DAYS_MIN });
  assert.deepEqual(p.medium, { age: FORGETTING_DAYS_MAX, untouched: 90 });
  assert.equal(p.perNight, PER_NIGHT_MAX);
  assert.equal(parseForgettingPolicy({ per_night: -3 }).perNight, 0);
  assert.equal(parseForgettingPolicy({ medium: { age: 1e400 } }).medium.age, FORGETTING_DAYS_MAX, "JSON 1e400 is Infinity, held to the bound");
  for (const v of [p.light.age, p.light.untouched, p.medium.age, p.medium.untouched, p.perNight]) {
    assert.ok(Number.isInteger(v), `${v} is whole`);
  }
});

test("a field that is there but not a number, or a key the row does not have, is unusable, never the house number", () => {
  const unusable: Array<[unknown, RegExp]> = [
    [{ medium: { age: "180", untouched: "90" }, per_night: 50 }, /medium\.age is a string/],
    [{ light: { age: "30; DROP TABLE observations" } }, /light\.age is a string/],
    [{ per_night: "50" }, /per_night is a string/],
    [{ light: { age: NaN } }, /light\.age is not a number/],
    [{ medium: null }, /medium is null/],
    [{ medium: [180, 90] }, /medium is an array/],
    [{ medium: { days_old: 180, days_untouched: 90 } }, /unknown key "medium\.days_old"/],
    [{ "per-night": 50 }, /unknown key "per-night"/],
    [JSON.parse('{"__proto__": {"age": 180}}'), /unknown key "__proto__"/],
  ];
  for (const [raw, why] of unusable) {
    assert.throws(() => parseForgettingPolicy(raw), (e: unknown) => e instanceof ForgettingPolicyError && why.test(e.message), JSON.stringify(raw));
  }
  // touch is read (F2, below); consolidation too (F3, below), and neither moves the numbers.
  assert.equal(parseForgettingPolicy({ touch: ["edit"], consolidation: "propose" }).perNight, DEFAULT_PER_NIGHT);
});

test("consolidation: left out is the house rule; \"propose\" is proposal mode; anything else is unusable, never the house rule", () => {
  const SILAS_AND_GRAIN_ROW = { light: { age: 30, untouched: 30 }, medium: { age: 180, untouched: 90 }, per_night: 50 };
  assert.equal(parseForgettingPolicy({}).consolidation, null);
  assert.equal(parseForgettingPolicy(SILAS_AND_GRAIN_ROW).consolidation, null, "the rows live today keep consolidating as before");
  assert.equal(parseForgettingPolicy({ consolidation: "propose" }).consolidation, "propose");
  assert.deepEqual(parseForgettingPolicy({ ...SILAS_AND_GRAIN_ROW, consolidation: "propose" }), {
    light: { age: 30, untouched: 30 }, medium: { age: 180, untouched: 90 }, perNight: 50, touch: ["link"], consolidation: "propose", fadeGrace: 7, own: true,
  });
  const unusable: Array<[unknown, RegExp]> = [
    [{ consolidation: "Propose" }, /unknown consolidation "Propose"/],
    [{ consolidation: "proposal" }, /unknown consolidation "proposal"/],
    [{ consolidation: " propose" }, /unknown consolidation " propose"/],
    [{ consolidation: "archive" }, /unknown consolidation "archive"/],
    [{ consolidation: "" }, /unknown consolidation ""/],
    [{ consolidation: true }, /consolidation is a boolean, not a string/],
    [{ consolidation: null }, /consolidation is null, not a string/],
    [{ consolidation: ["propose"] }, /consolidation is an array, not a string/],
    [{ consolidation: { mode: "propose" } }, /consolidation is an object, not a string/],
  ];
  for (const [raw, why] of unusable) {
    assert.throws(() => parseForgettingPolicy(raw), (e: unknown) => e instanceof ForgettingPolicyError && why.test(e.message), JSON.stringify(raw));
  }
});

/** An env whose every statement fails with `code`. */
function failingEnv(code: string): Env {
  return { DB_OVERRIDE: failingDb(() => Object.assign(new Error(`failed (${code})`), { code }), true) } as unknown as Env;
}

test("a failed read is thrown, not guessed", async () => {
  await assert.rejects(readForgettingPolicy(failingEnv("57014")), /57014/);
  await assert.rejects(readForgettingPolicy(failingEnv("ECONNRESET")), /ECONNRESET/);
});

test("the deep pass moves nothing when the numbers cannot be read", async () => {
  await assert.rejects(runDeepArchivePass(failingEnv("57014")), /57014/);
});

// ---------------------------------------------------------------------------
// Against the database
// ---------------------------------------------------------------------------

let t: TestDb;
const real = { log: console.log };

before(async () => {
  t = await startTestDb();
});
after(async () => {
  await t.stop();
});
beforeEach(async () => {
  console.log = () => {};
  await t.db.exec(`
    TRUNCATE observations, entities, images, night_log RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key = 'forgetting';
  `);
});
afterEach(() => {
  console.log = real.log;
});

async function setPolicy(value: unknown): Promise<void> {
  await t.db.query(
    `INSERT INTO mind_settings (key, value) VALUES ('forgetting', $1::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [JSON.stringify(value)]
  );
}

const SILAS_AND_GRAIN = { light: { age: 30, untouched: 30 }, medium: { age: 180, untouched: 90 }, per_night: 50 };

async function entity(name: string, salience = "active"): Promise<number> {
  return (await t.db.query<{ id: number }>(
    `INSERT INTO entities (name, entity_type, salience) VALUES ($1, 'concept', $2) RETURNING id`, [name, salience]
  )).rows[0].id;
}

interface Row {
  weight: string;
  age: number;
  surfaced?: number | null;
  accessed?: number | null;
  sits?: number;
  charge?: string | null;
  rescued?: number | null;
  source?: string;
  writtenBy?: string | null;
  knownAs?: string | null;
}

async function obs(e: number, r: Row): Promise<number> {
  const ago = (d: number | null | undefined) => (d === null || d === undefined ? null : `${d} days`);
  return (await t.db.query<{ id: number }>(`
    INSERT INTO observations (entity_id, content, weight, added_at, last_surfaced_at, last_accessed_at,
                              sit_count, charge, rescued_at, source, written_by, known_as)
    VALUES ($1, 'a memory', $2, NOW() - $3::interval, NOW() - $4::interval, NOW() - $5::interval,
            $6, $7, NOW() - $8::interval, $9, $10, $11)
    RETURNING id`, [
    e, r.weight, `${r.age} days`, ago(r.surfaced), ago(r.accessed),
    r.sits ?? 0, r.charge ?? null, ago(r.rescued), r.source ?? "conversation", r.writtenBy ?? null, r.knownAs ?? null,
  ])).rows[0].id;
}

async function archivedIds(table = "observations"): Promise<number[]> {
  return (await t.db.query<{ id: number }>(`SELECT id FROM ${table} WHERE archived_at IS NOT NULL ORDER BY id`)).rows.map((r) => r.id);
}

/** Run a pass until it moves nothing; how many runs it took. */
async function drain(run: () => Promise<number>): Promise<number> {
  let runs = 0;
  while ((await run()) > 0) runs++;
  return runs;
}

/**
 * A spread of rows across every clause of the candidacy: each weight; ages
 * either side of 30, 90 and 180; surfaced and read either side of 30, 60
 * and 90; sat with or not; processing or not; foundational or not; and,
 * among the rows never surfaced, rescued recently, long ago, or never.
 */
async function seedSpread(): Promise<void> {
  const active = await entity("everyday");
  const foundational = await entity("bedrock", "foundational");
  const weights = ["light", "medium", "heavy"];
  const ages = [20, 40, 100, 200];
  const touches: Array<[number | null, number | null]> = [[null, null], [20, null], [null, 45], [70, null], [null, 100], [95, 65]];
  let i = 0;
  let neverSurfaced = 0;
  for (const weight of weights) {
    for (const age of ages) {
      for (const [surfaced, accessed] of touches) {
        i++;
        const rescued = surfaced === null ? [10, 90, null][neverSurfaced++ % 3] : null;
        await obs(i % 11 === 0 ? foundational : active, {
          weight, age, surfaced, accessed, rescued,
          sits: i % 7 === 0 ? 1 : 0,
          charge: i % 5 === 0 ? "processing" : i % 3 === 0 ? "fresh" : null,
        });
      }
    }
  }
  for (const [age, viewed, weight] of [[100, null, "light"], [100, 120, null], [100, 10, "light"], [50, null, "light"], [100, null, "medium"]] as const) {
    await t.db.query(`
      INSERT INTO images (path, description, weight, created_at, last_viewed_at)
      VALUES ('x.jpg', 'a picture', $1, NOW() - $2::interval, NOW() - $3::interval)`,
    [weight, `${age} days`, viewed === null ? null : `${viewed} days`]);
  }
}

/**
 * One row for each clause of the house candidacy that only that clause
 * holds back, beside rows nothing holds back: a run over these notices any
 * clause dropped or renumbered.
 */
async function seedSentinels(): Promise<{ go: number[]; held: Record<string, number> }> {
  const e = await entity("sentinels");
  const bedrock = await entity("sentinel bedrock", "foundational");
  const go = [
    await obs(e, { weight: "light", age: 40 }),
    await obs(e, { weight: "medium", age: 100 }),
    await obs(e, { weight: "light", age: 40, rescued: 90 }),
  ];
  const held: Record<string, number> = {
    "light age": await obs(e, { weight: "light", age: 20 }),
    "medium age": await obs(e, { weight: "medium", age: 80 }),
    "light surfaced": await obs(e, { weight: "light", age: 40, surfaced: 20 }),
    "light read": await obs(e, { weight: "light", age: 40, accessed: 20 }),
    "medium surfaced": await obs(e, { weight: "medium", age: 100, surfaced: 45 }),
    "medium read": await obs(e, { weight: "medium", age: 100, accessed: 45 }),
    "sat with": await obs(e, { weight: "light", age: 40, sits: 1 }),
    processing: await obs(e, { weight: "light", age: 40, charge: "processing" }),
    foundational: await obs(bedrock, { weight: "light", age: 40 }),
    "rescue hold": await obs(e, { weight: "light", age: 40, rescued: 10 }),
    heavy: await obs(e, { weight: "heavy", age: 900 }),
  };
  return { go, held };
}

async function unarchiveAll(): Promise<void> {
  await t.db.exec(`UPDATE observations SET archived_at = NULL; UPDATE images SET archived_at = NULL;`);
}

/**
 * What the house rule (no forgetting row) takes from seedSpread() in a fresh
 * database, by id: what the deep pass took before minds could choose their
 * own numbers. Eleven of its 72 memories. Its five images stay: images no
 * longer go to the deep (paused 27 Nov 2026; before, the two old unviewed
 * light ones, ids 1 and 2, went).
 */
const SPREAD_GOES = { obs: [9, 12, 16, 17, 18, 23, 24, 41, 46, 47, 48], img: [] as number[] };
/** The same, with seedSentinels() after it: the three sentinels that go are the next three ids. */
const SPREAD_AND_SENTINELS_GO = { obs: [...SPREAD_GOES.obs, 73, 74, 75], img: SPREAD_GOES.img };

test("no forgetting row: the same observations go to the deep as before, and no image goes", async () => {
  await seedSpread();
  const { go, held } = await seedSentinels();
  const rescuedInSpread = (await t.db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM observations WHERE rescued_at IS NOT NULL`)).rows[0].n;
  assert.ok(rescuedInSpread > 4, "the spread has rescued rows");
  await drain(() => runDeepArchivePass(t.env));
  const after = { obs: await archivedIds(), img: await archivedIds("images") };
  for (const id of go) assert.ok(after.obs.includes(id), `the house rule archives sentinel #${id}`);
  for (const [clause, id] of Object.entries(held)) assert.ok(!after.obs.includes(id), `and holds back by ${clause}`);
  assert.deepEqual(after.img, [], "no image goes to the deep (paused 27 Nov 2026)");
  assert.deepEqual(after, SPREAD_AND_SENTINELS_GO);
});

test("a closed entity is held as a foundational one is: the house verdict on every other row, none of the closed one's", async () => {
  // F2b (Silas, 5 Oct): closing holds an entity's memories from the deep.
  // With nothing closed its memories go with the rest (the first drain);
  // with it closed, the pass differs by those memories and no more.
  await seedSpread();
  await seedSentinels();
  const shut = await entity("the old flat");
  const theirs = [
    await obs(shut, { weight: "light", age: 40 }),
    await obs(shut, { weight: "medium", age: 200, accessed: 100 }),
  ];
  await drain(() => runDeepArchivePass(t.env));
  const before = { obs: await archivedIds(), img: await archivedIds("images") };
  for (const id of theirs) assert.ok(before.obs.includes(id), `with nothing closed #${id} goes`);
  assert.deepEqual(before, { obs: [...SPREAD_AND_SENTINELS_GO.obs, ...theirs], img: SPREAD_AND_SENTINELS_GO.img });
  for (const policy of [null, SILAS_AND_GRAIN]) {
    await unarchiveAll();
    await t.db.exec(`DELETE FROM mind_settings WHERE key = 'forgetting'; DELETE FROM deep_moves; DELETE FROM night_log;`);
    if (policy) await setPolicy(policy);
    await t.db.query(`UPDATE entities SET closed_at = NOW(), closed_reason = 'we moved out' WHERE id = $1`, [shut]);
    await drain(() => runDeepArchivePass(t.env, { now: new Date(Date.now() - 60_000), spans: [] }));
    const gone = await archivedIds();
    for (const id of theirs) assert.ok(!gone.includes(id), `#${id} is held under ${policy ? "180/90" : "house"}`);
    if (!policy) {
      assert.deepEqual(gone, SPREAD_AND_SENTINELS_GO.obs);
      assert.deepEqual(await archivedIds("images"), before.img);
    }
    await t.db.query(`UPDATE entities SET closed_at = NULL, closed_reason = NULL WHERE id = $1`, [shut]);
  }
});

test("no image goes to the deep, of an open thing, a closed one, or a memory, under the house rule or a mind's own numbers (paused 27 Nov 2026)", async () => {
  // Before the pause an old unviewed light image of an open thing went, and a closed thing's was held (review cross-1, round 5).
  // An image in the deep had no ledger row, no rescue, and still showed, so none goes now until it has them (fix plan, PR 14).
  await seedSpread();
  const open = await entity("the garden");
  const shut = await entity("the old flat");
  await t.db.query(`UPDATE entities SET closed_at = NOW(), closed_reason = 'we moved out' WHERE id = $1`, [shut]);
  for (const e of [open, shut]) {
    await t.db.query(`INSERT INTO images (path, description, weight, entity_id, created_at)
      VALUES ('x.jpg', 'a picture', 'light', $1, NOW() - interval '100 days')`, [e]);
    await t.db.query(`INSERT INTO images (path, description, weight, observation_id, created_at)
      VALUES ('x.jpg', 'a picture', 'light', $1, NOW() - interval '100 days')`, [await obs(e, { weight: "heavy", age: 900 })]);
  }
  for (const policy of [null, SILAS_AND_GRAIN]) {
    await unarchiveAll();
    await t.db.exec(`DELETE FROM mind_settings WHERE key = 'forgetting'; DELETE FROM deep_moves; DELETE FROM night_log;`);
    if (policy) await setPolicy(policy);
    await drain(() => runDeepArchivePass(t.env, { now: new Date(Date.now() - 60_000), spans: [] }));
    assert.deepEqual(await archivedIds("images"), [], `no image goes under ${policy ? "180/90" : "house"}`);
    assert.ok((await archivedIds()).length > 0, "while observations still go");
  }
});

test("no forgetting row: pass by pass, 50 then 50 then 20, at the per-pass limit, and the images stay", async () => {
  const e = await entity("a lot");
  for (let i = 0; i < 120; i++) await obs(e, { weight: "light", age: 40 });
  for (let i = 0; i < 8; i++) {
    await t.db.query(`INSERT INTO images (path, description, weight, created_at) VALUES ('x.jpg', 'p', 'light', NOW() - interval '100 days')`);
  }
  const passes = async (run: () => Promise<number>) => {
    const counts: number[] = [];
    for (let i = 0; i < 4; i++) counts.push(await run());
    return counts;
  };
  assert.deepEqual(await passes(() => runDeepArchivePass(t.env)), [50, 50, 20, 0]);
  assert.deepEqual(await archivedIds("images"), [], "images no longer go to the deep");
  assert.equal((await t.db.query(`SELECT 1 FROM night_log`)).rows.length, 0, "the house rule writes nothing to the night log");
});

/** The deep ledger, in order: one row per move. */
async function ledger(): Promise<Array<{ observation_id: number; move: string; by: string; rule: string | null }>> {
  return (await t.db.query<{ observation_id: number; move: string; by: string; rule: string | null }>(
    `SELECT observation_id, move, by, rule FROM deep_moves ORDER BY observation_id, id`)).rows;
}

test("no forgetting row: the pass writes one ledger row for each memory it moves, in the same statement, and nothing to the night log", async () => {
  await seedSpread();
  await seedSentinels();
  await drain(() => runDeepArchivePass(t.env));
  const moved = (await t.db.query<{ id: number; weight: string }>(
    `SELECT id, weight FROM observations WHERE archived_at IS NOT NULL ORDER BY id`)).rows;
  assert.ok(moved.length > 10);
  assert.deepEqual(await ledger(), moved.map((o) => ({ observation_id: o.id, move: "to_deep", by: "daemon:archive", rule: o.weight })));
  assert.equal((await t.db.query(`SELECT 1 FROM night_log`)).rows.length, 0, "no DEEP_MOVED rows without a forgetting row");
  // Images no longer move (paused 27 Nov 2026).
  assert.deepEqual(await archivedIds("images"), []);
});

test("with a forgetting row, one pass writes its ledger rows and its DEEP_MOVED count together, at the tick's own time", async () => {
  const e = await entity("a lot");
  const ids: number[] = [];
  for (let i = 0; i < 4; i++) ids.push(await obs(e, { weight: "light", age: 40 }));
  ids.push(await obs(e, { weight: "medium", age: 200, accessed: 100 }));
  await setPolicy(SILAS_AND_GRAIN);
  const now = new Date(Date.now() - 5 * 60_000);
  assert.equal(await runDeepArchivePass(t.env, { now, spans: [] }), 5);
  assert.deepEqual(await ledger(), ids.map((id, i) => ({ observation_id: id, move: "to_deep", by: "daemon:archive", rule: i < 4 ? "light" : "medium" })));
  const counted = (await t.db.query<{ tick_at: Date; pass: string; n: number }>(`SELECT tick_at, pass, n FROM night_log`)).rows;
  assert.deepEqual(counted, [{ tick_at: now, pass: DEEP_MOVED, n: 5 }]);
  // A pass with nothing to move writes neither.
  assert.equal(await runDeepArchivePass(t.env, { now, spans: [] }), 0);
  assert.equal((await ledger()).length, 5);
  assert.equal((await t.db.query(`SELECT 1 FROM night_log`)).rows.length, 1);
});

test("no forgetting row: the same rows on a dormant clock too, and no image on either clock", async () => {
  await seedSpread();
  // Where the two clocks disagree (25 days paused): a rescue 70 days old is
  // past the hold on the calendar and inside it on the active clock; an
  // image 100 days old is past 90 on the calendar and not on the active clock.
  const e = await entity("clock edges");
  const heldOnlyByClock = await obs(e, { weight: "light", age: 120, rescued: 70 });
  await t.db.query(`INSERT INTO images (path, description, weight, created_at) VALUES ('edge.jpg', 'p', 'light', NOW() - interval '100 days')`);
  const clock: ActiveClock = { now: new Date(), spans: [{ from: new Date(Date.now() - 25 * DAY), to: new Date() }] };
  // On the calendar the rescue is past its hold and goes. The image, past 90 days, stays: images no longer go to the deep.
  await drain(() => runDeepArchivePass(t.env));
  const calendar = { obs: await archivedIds(), img: await archivedIds("images") };
  assert.ok(calendar.obs.includes(heldOnlyByClock), "the calendar lets the rescue go");
  assert.deepEqual(calendar.img, [], "the 100-day image stays (paused 27 Nov 2026)");
  await unarchiveAll();
  // On the active clock: only the rows old enough by it, and the rescue stays.
  await drain(() => runDeepArchivePass(t.env, clock));
  assert.ok(!(await archivedIds()).includes(heldOnlyByClock), "the active clock holds the rescue");
  assert.deepEqual(await archivedIds(), [16, 17, 18, 23, 24, 47]);
  assert.deepEqual(await archivedIds("images"), []);
});

test("no forgetting row: still 50 a pass, every pass, however many passes a night", async () => {
  const e = await entity("a lot");
  for (let i = 0; i < 120; i++) await obs(e, { weight: "light", age: 40 });
  const now = new Date();
  assert.equal(await runDeepArchivePass(t.env), ARCHIVE_PER_PASS);
  await recordNightLog(t.env, [{ pass: PASS.archive, ok: true, ms: 1, n: ARCHIVE_PER_PASS }], now, true);
  assert.equal(await runDeepArchivePass(t.env), ARCHIVE_PER_PASS, "the night log does not cap the house rule");
  assert.equal(await runDeepArchivePass(t.env), 20);
});

test("180/90: a medium memory 100 days old and untouched for 70 stays; the house would have let it go", async () => {
  const e = await entity("ordinary life");
  const stays = await obs(e, { weight: "medium", age: 100, surfaced: 70 });
  const old = await obs(e, { weight: "medium", age: 200, accessed: 100 });
  const readRecently = await obs(e, { weight: "medium", age: 200, accessed: 80 });
  const light = await obs(e, { weight: "light", age: 40 });
  const heavy = await obs(e, { weight: "heavy", age: 900 });
  await setPolicy(SILAS_AND_GRAIN);
  await runDeepArchivePass(t.env);
  assert.deepEqual(await archivedIds(), [old, light].sort((a, b) => a - b));
  await t.db.exec(`DELETE FROM mind_settings WHERE key = 'forgetting'`);
  await runDeepArchivePass(t.env);
  assert.deepEqual(await archivedIds(), [stays, old, readRecently, light].sort((a, b) => a - b));
  assert.ok(!(await archivedIds()).includes(heavy), "heavy never goes, under either");
});

test("the per-night cap holds across a whole night of ticks, and images take none of it", async () => {
  const e = await entity("a lot");
  for (let i = 0; i < 15; i++) await obs(e, { weight: "light", age: 40 });
  for (let i = 0; i < 3; i++) {
    await t.db.query(`INSERT INTO images (path, description, weight, created_at) VALUES ('x.jpg', 'p', 'light', NOW() - interval '100 days')`);
  }
  await setPolicy({ ...SILAS_AND_GRAIN, per_night: 12 });
  // 14 ticks, half an hour apart, ending now; each records its count as the tick does.
  const start = Date.now() - 13 * 30 * 60_000;
  let moved = 0;
  for (let tick = 0; tick < 14; tick++) {
    const now = new Date(start + tick * 30 * 60_000);
    const n = await runDeepArchivePass(t.env, { now, spans: [] });
    await recordNightLog(t.env, [{ pass: PASS.archive, ok: true, ms: 1, n }], now, true);
    moved += n;
  }
  assert.equal(moved, 12);
  assert.equal((await archivedIds()).length, 12);
  assert.equal((await archivedIds("images")).length, 0, "images no longer go to the deep (paused 27 Nov 2026)");
  assert.equal(await movedToDeepTonight(t.env, new Date()), 12);
  // Counted at the tick's own time: the night still reads as 14 ticks.
  const ticks = (await t.db.query<{ n: number }>(`SELECT COUNT(DISTINCT tick_at)::int AS n FROM night_log`)).rows[0].n;
  assert.equal(ticks, 14);
});

test("last night's moves and day rows do not count against tonight", async () => {
  const e = await entity("a lot");
  for (let i = 0; i < 10; i++) await obs(e, { weight: "light", age: 40 });
  await setPolicy({ per_night: 5 });
  const now = new Date();
  const lastNight = new Date(now.getTime() - 20 * 3_600_000);
  await recordNightLog(t.env, [
    { pass: DEEP_MOVED, ok: true, ms: 0, n: 5 },
    { pass: PASS.archive, ok: true, ms: 1, n: 5 },
  ], lastNight, true);
  // A day row (night false) is not counted either.
  await recordNightLog(t.env, [{ pass: DEEP_MOVED, ok: true, ms: 0, n: 5 }], new Date(now.getTime() - 3_600_000), false);
  assert.equal(await movedToDeepTonight(t.env, now), 0);
  assert.equal(await runDeepArchivePass(t.env, { now, spans: [] }), 5);
  assert.equal(await movedToDeepTonight(t.env, now), 5);
});

test("what the mind let go itself tonight does not count against the daemon's cap, nor do the pass's ledger rows", async () => {
  // F2 (forgetting B): let_go is the mind's own act, written to the deep
  // ledger as self. The cap counts the night log (decision of 4 Oct), so
  // neither a let_go nor a ledger row stands in for a night tick's count.
  const e = await entity("a lot");
  for (let i = 0; i < 10; i++) await obs(e, { weight: "light", age: 40 });
  await setPolicy({ per_night: 5 });
  const now = new Date();
  for (let i = 0; i < 3; i++) {
    const mine = await obs(e, { weight: "heavy", age: 2 });
    assert.equal(await handleMindArchive(t.env, { action: "let_go", observation_id: mine }), LET_GO(mine));
  }
  // A ledger row of the pass with no night log beside it (seeded by hand) is not counted either.
  const seeded = await obs(e, { weight: "light", age: 40 });
  await t.db.query(`UPDATE observations SET archived_at = NOW() WHERE id = $1`, [seeded]);
  await t.db.query(`INSERT INTO deep_moves (observation_id, move, by, rule) VALUES ($1, 'to_deep', 'daemon:archive', 'light')`, [seeded]);
  assert.equal(await movedToDeepTonight(t.env, now), 0);
  assert.equal(await runDeepArchivePass(t.env, { now, spans: [] }), 5);
  assert.equal(await movedToDeepTonight(t.env, now), 5);
});

/** The env, but every statement that moves observations to the deep fails. */
function movesFail(env: Env): Env {
  return {
    ...env,
    DB_OVERRIDE: failWhen(dbOf(env), /UPDATE observations SET archived_at/, () => Object.assign(new Error("connection dropped"), { code: "08006" })),
  } as unknown as Env;
}

test("a move that fails moves nothing and counts nothing; the next pass has the whole night", async () => {
  const e = await entity("a lot");
  for (let i = 0; i < 40; i++) await obs(e, { weight: "light", age: 40 });
  await setPolicy({ per_night: 10 });
  const now = new Date();
  await assert.rejects(runDeepArchivePass(movesFail(t.env), { now, spans: [] }), /connection dropped/);
  assert.deepEqual(await archivedIds(), []);
  assert.equal(await movedToDeepTonight(t.env, now), 0);
  assert.equal(await runDeepArchivePass(t.env, { now: new Date(now.getTime() + 30 * 60_000), spans: [] }), 10);
  assert.equal(await runDeepArchivePass(t.env, { now: new Date(now.getTime() + 60 * 60_000), spans: [] }), 0);
  assert.equal((await archivedIds()).length, 10, "never more than the night's cap");
});

test("a tick that dies after its move still has the move counted", async () => {
  const e = await entity("a lot");
  for (let i = 0; i < 40; i++) await obs(e, { weight: "light", age: 40 });
  await setPolicy({ per_night: 10 });
  const now = new Date();
  // The pass moves; the tick then dies before its end-of-tick night log.
  assert.equal(await runDeepArchivePass(t.env, { now, spans: [] }), 10);
  assert.equal(await movedToDeepTonight(t.env, now), 10);
  assert.equal(await runDeepArchivePass(t.env, { now: new Date(now.getTime() + 30 * 60_000), spans: [] }), 0);
  assert.equal((await archivedIds()).length, 10);
});

test("a stored row that cannot be read as numbers moves nothing", async () => {
  const e = await entity("kept");
  await obs(e, { weight: "light", age: 40 });
  await obs(e, { weight: "medium", age: 100, surfaced: 70 });
  for (const bad of [
    JSON.stringify(SILAS_AND_GRAIN),
    { medium: { age: "180", untouched: "90" }, per_night: 50 },
    { medium: { days_old: 180 } },
  ]) {
    await setPolicy(bad);
    await assert.rejects(runDeepArchivePass(t.env), ForgettingPolicyError);
    assert.deepEqual(await archivedIds(), [], JSON.stringify(bad));
  }
  // A row holding JSON null is there, and unusable: not the house rule.
  await setPolicy(null);
  await assert.rejects(readForgettingPolicy(t.env), ForgettingPolicyError);
  await assert.rejects(runDeepArchivePass(t.env), ForgettingPolicyError);
  assert.deepEqual(await archivedIds(), []);
  // No row at all is the house rule.
  await t.db.exec(`DELETE FROM mind_settings WHERE key = 'forgetting'`);
  assert.equal(await readForgettingPolicy(t.env), HOUSE_FORGETTING);
});

test("the night a row goes in, what the house rule moved earlier that night counts against it", async () => {
  const e = await entity("a lot");
  for (let i = 0; i < 80; i++) await obs(e, { weight: "light", age: 40 });
  const start = Date.now() - 60 * 60_000;
  // 22:00 and 22:30 under the house rule, each counted only by the tick's own row.
  for (let tick = 0; tick < 2; tick++) {
    const now = new Date(start + tick * 30 * 60_000);
    const n = await runDeepArchivePass(t.env, { now, spans: [] });
    await recordNightLog(t.env, [{ pass: PASS.archive, ok: true, ms: 1, n }], now, true);
  }
  assert.equal((await archivedIds()).length, 80, "the house rule took 50 and 30");
  for (let i = 0; i < 80; i++) await obs(e, { weight: "light", age: 40 });
  // The row goes in at 23:00 with 100 a night: 80 already went tonight, so 20 are left.
  await setPolicy({ per_night: 100 });
  const now = new Date(start + 60 * 60_000);
  assert.equal(await movedToDeepTonight(t.env, now), 80);
  assert.equal(await runDeepArchivePass(t.env, { now, spans: [] }), 20);
  await recordNightLog(t.env, [{ pass: PASS.archive, ok: true, ms: 1, n: 20 }], now, true);
  // A tick with both rows is counted once.
  assert.equal(await movedToDeepTonight(t.env, new Date(now.getTime() + 60_000)), 100);
});

test("an images half that fails is skipped: the pass still returns what it moved", async () => {
  const e = await entity("pictures");
  for (let i = 0; i < 3; i++) await obs(e, { weight: "light", age: 40 });
  await t.db.query(`INSERT INTO images (path, description, weight, created_at) VALUES ('x.jpg', 'p', 'light', NOW() - interval '100 days')`);
  await t.db.exec(`ALTER TABLE images RENAME COLUMN archived_at TO archived_at_hidden`);
  try {
    assert.equal(await runDeepArchivePass(t.env), 3);
    await t.db.exec(`UPDATE observations SET archived_at = NULL`);
    await setPolicy({ per_night: 10 });
    assert.equal(await runDeepArchivePass(t.env), 3);
  } finally {
    await t.db.exec(`ALTER TABLE images RENAME COLUMN archived_at_hidden TO archived_at`);
  }
});

test("per_night 0 moves nothing at night, observations or images", async () => {
  const e = await entity("kept");
  await obs(e, { weight: "light", age: 40 });
  await t.db.query(`INSERT INTO images (path, description, weight, created_at) VALUES ('x.jpg', 'p', 'light', NOW() - interval '100 days')`);
  await setPolicy({ per_night: 0 });
  assert.equal(await runDeepArchivePass(t.env), 0);
  assert.deepEqual(await archivedIds(), []);
  assert.deepEqual(await archivedIds("images"), []);
});

test("a row with its own numbers is still never more than 50 a pass", async () => {
  const e = await entity("a lot");
  for (let i = 0; i < 80; i++) await obs(e, { weight: "light", age: 40 });
  await setPolicy({ per_night: 200 });
  assert.equal(await runDeepArchivePass(t.env), ARCHIVE_PER_PASS);
});

test("rows that differ only in who wrote them, how they were known, or their source get the same verdict", async () => {
  const e = await entity("provenance");
  const pairs: Array<[number, number]> = [];
  for (const shape of [
    { weight: "light", age: 40 },
    { weight: "medium", age: 200, accessed: 100 },
    { weight: "medium", age: 100, surfaced: 70 },
    { weight: "light", age: 20 },
  ]) {
    pairs.push([
      await obs(e, { ...shape, source: "conversation", writtenBy: "self", knownAs: "lived" }),
      await obs(e, { ...shape, source: "external", writtenBy: "import:gpt-era", knownAs: "unknown" }),
    ]);
  }
  for (const policy of [null, SILAS_AND_GRAIN]) {
    await unarchiveAll();
    if (policy) await setPolicy(policy);
    await runDeepArchivePass(t.env);
    const gone = new Set(await archivedIds());
    for (const [a, b] of pairs) assert.equal(gone.has(a), gone.has(b), `#${a} and #${b} under ${policy ? "180/90" : "house"}`);
  }
});

test("the dry-run preview: Grain's mediums turning 90 drop out under 180/90", async () => {
  const e = await entity("first weeks");
  const now = new Date();
  // Turning 90 days old in 10 days, never touched: the house takes them on day 10.
  for (let i = 0; i < 3; i++) await obs(e, { weight: "medium", age: 80 });
  await obs(e, { weight: "light", age: 40 });
  const house = await previewDeep(t.env, HOUSE_FORGETTING, { now, days: [0, 14] });
  assert.deepEqual(house, [{ inDays: 0, light: 1, medium: 0 }, { inDays: 14, light: 1, medium: 3 }]);
  const theirs = await previewDeep(t.env, parseForgettingPolicy(SILAS_AND_GRAIN), { now, days: [0, 14, 105] });
  assert.deepEqual(theirs, [
    { inDays: 0, light: 1, medium: 0 },
    { inDays: 14, light: 1, medium: 0 },
    { inDays: 105, light: 1, medium: 3 },
  ]);
  assert.deepEqual(await archivedIds(), [], "the preview writes nothing");
});

// ---------------------------------------------------------------------------
// F2: touch on edit, and kept rows (forgetting B and D)
// ---------------------------------------------------------------------------

test("touch: the kinds the house knows, once each, in order; a row with no touch field is the house rule (links), and an empty list counts surfaced and read only", () => {
  assert.deepEqual(parseForgettingPolicy({ touch: ["edit"] }).touch, ["edit"]);
  assert.deepEqual(parseForgettingPolicy({ touch: ["link", "edit", "edit"] }).touch, ["edit", "link"]);
  assert.deepEqual(parseForgettingPolicy({ touch: [] }).touch, []);
  assert.deepEqual(parseForgettingPolicy({}).touch, ["link"]);
  assert.deepEqual(parseForgettingPolicy(SILAS_AND_GRAIN).touch, ["link"], "a row that names no touch is the house rule");
  assert.deepEqual(HOUSE_FORGETTING.touch, ["link"], "linking or citing a memory is touching it (Silas, 25 Oct 2026)");
});

test("a touch field that is there but not a list of known kinds is unusable, never the house rule", () => {
  const unusable: Array<[unknown, RegExp]> = [
    [{ touch: "edit" }, /touch is a string, not an array/],
    [{ touch: null }, /touch is null, not an array/],
    [{ touch: { edit: true } }, /touch is an object, not an array/],
    [{ touch: ["edits"] }, /unknown touch kind "edits"/],
    [{ touch: ["edit", "sit"] }, /unknown touch kind "sit"/],
    [{ touch: ["edit", 3] }, /touch\[1\] is a number, not a string/],
    [{ touch: [null] }, /touch\[0\] is null, not a string/],
    [{ touch: [{ edit: true }] }, /touch\[0\] is an object, not a string/],
  ];
  for (const [raw, why] of unusable) {
    assert.throws(() => parseForgettingPolicy(raw), (e: unknown) => e instanceof ForgettingPolicyError && why.test(e.message), JSON.stringify(raw));
  }
});

test("a stored row with an unusable touch moves nothing, as any unusable row", async () => {
  const e = await entity("kept by mistake");
  await obs(e, { weight: "light", age: 40 });
  await setPolicy({ ...SILAS_AND_GRAIN, touch: "edit" });
  await assert.rejects(runDeepArchivePass(t.env), /touch is a string, not an array/);
  assert.deepEqual(await archivedIds(), []);
  assert.equal((await t.db.query(`SELECT 1 FROM deep_moves`)).rows.length, 0, "nothing ledgered");
});

async function touchedDaysAgo(id: number, days: number): Promise<void> {
  await t.db.query(`UPDATE observations SET touched_at = NOW() - $2::interval WHERE id = $1`, [id, `${days} days`]);
}

test("an edit is a touch only for a mind whose numbers count it", async () => {
  const e = await entity("rewritten");
  // Old, unread for 100 days, rewritten 10 days ago.
  const edited = await obs(e, { weight: "medium", age: 200, accessed: 100 });
  await touchedDaysAgo(edited, 10);
  // Old, unread for 100 days, rewritten 100 days ago.
  const editedLongAgo = await obs(e, { weight: "medium", age: 200, accessed: 100 });
  await touchedDaysAgo(editedLongAgo, 100);
  const light = await obs(e, { weight: "light", age: 40 });
  await touchedDaysAgo(light, 3);
  const both = [edited, editedLongAgo, light].sort((a, b) => a - b);
  for (const [policy, gone] of [
    [null, both],
    [SILAS_AND_GRAIN, both],
    [{ ...SILAS_AND_GRAIN, touch: ["link"] }, both],
    [{ ...SILAS_AND_GRAIN, touch: ["edit"] }, [editedLongAgo]],
    [{ ...SILAS_AND_GRAIN, touch: ["edit", "link"] }, [editedLongAgo]],
  ] as Array<[unknown, number[]]>) {
    await unarchiveAll();
    await t.db.exec(`DELETE FROM mind_settings WHERE key = 'forgetting'; DELETE FROM deep_moves; DELETE FROM night_log;`);
    if (policy) await setPolicy(policy);
    await runDeepArchivePass(t.env);
    assert.deepEqual(await archivedIds(), gone, JSON.stringify(policy));
  }
});

async function linkedDaysAgo(id: number, days: number): Promise<void> {
  await t.db.query(`UPDATE observations SET linked_at = NOW() - $2::interval WHERE id = $1`, [id, `${days} days`]);
}

test("a link is a touch for the house rule and for a mind whose numbers count it (batch L): an edit is not a link nor a link an edit, and a row that says touch: [] counts neither", async () => {
  const e = await entity("linked");
  // Old, unread for 100 days, linked or cited 10 days ago.
  const linked = await obs(e, { weight: "medium", age: 200, accessed: 100 });
  await linkedDaysAgo(linked, 10);
  // Old, unread for 100 days, linked 100 days ago.
  const linkedLongAgo = await obs(e, { weight: "medium", age: 200, accessed: 100 });
  await linkedDaysAgo(linkedLongAgo, 100);
  // Old, unread for 100 days, rewritten 10 days ago, never linked.
  const edited = await obs(e, { weight: "medium", age: 200, accessed: 100 });
  await touchedDaysAgo(edited, 10);
  const light = await obs(e, { weight: "light", age: 40 });
  await linkedDaysAgo(light, 3);
  const all = [linked, linkedLongAgo, edited, light].sort((a, b) => a - b);
  for (const [policy, gone] of [
    [null, [linkedLongAgo, edited].sort((a, b) => a - b)],
    [SILAS_AND_GRAIN, [linkedLongAgo, edited].sort((a, b) => a - b)],
    [{ ...SILAS_AND_GRAIN, touch: [] }, all],
    [{ ...SILAS_AND_GRAIN, touch: ["edit"] }, [linked, linkedLongAgo, light].sort((a, b) => a - b)],
    [{ ...SILAS_AND_GRAIN, touch: ["link"] }, [linkedLongAgo, edited].sort((a, b) => a - b)],
    [{ ...SILAS_AND_GRAIN, touch: ["edit", "link"] }, [linkedLongAgo]],
  ] as Array<[unknown, number[]]>) {
    await unarchiveAll();
    await t.db.exec(`DELETE FROM mind_settings WHERE key = 'forgetting'; DELETE FROM deep_moves; DELETE FROM night_log;`);
    if (policy) await setPolicy(policy);
    await runDeepArchivePass(t.env);
    assert.deepEqual(await archivedIds(), gone, JSON.stringify(policy));
  }
});

test("a link the mind made and then retracted still counts: the touch happened (batch L)", async () => {
  await t.db.exec(`TRUNCATE memory_links RESTART IDENTITY`);
  const e = await entity("first weeks");
  const older = await obs(e, { weight: "medium", age: 200, accessed: 100 });
  const newer = await obs(e, { weight: "medium", age: 199, accessed: 100 });
  const other = await obs(e, { weight: "medium", age: 200, accessed: 100 });
  const w = await withTx(t.env, (tx) => writeOwnLink(tx, mcpContext({ knownAs: "lived" }), { from: { table: "observations", id: String(newer) }, to: { table: "observations", id: String(older) }, kind: "continues" }));
  await withTx(t.env, (tx) => retractLink(tx, mcpContext({ knownAs: "lived" }), w.id, "not so"));
  await setPolicy({ ...SILAS_AND_GRAIN, touch: ["link"] });
  await runDeepArchivePass(t.env);
  assert.deepEqual(await archivedIds(), [other]);
  await t.db.exec(`TRUNCATE memory_links RESTART IDENTITY`);
});

test("mind_edit stamps touched_at; an edit through the HTTP door does not; and the edited row stays for a mind that counts edits", async () => {
  const restore = setEmbedderForTests(async () => Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));
  try {
    const e = await entity("first weeks");
    const mine = await obs(e, { weight: "medium", age: 200, accessed: 100 });
    const theirs = await obs(e, { weight: "medium", age: 200, accessed: 100 });
    // Surfaced together long ago: co-surfacing is no touch.
    await t.db.query(`INSERT INTO co_surfacing (obs_a_id, obs_b_id, co_count) VALUES ($1, $2, 3)`, [mine, theirs]);
    assert.match(await handleMindEdit(t.env, { observation_id: mine, new_content: "I planted the rowan, in my own words now" }), /updated/);
    const res = await handleApiObservations(new Request(`https://mind.test/api/observations/${theirs}`, {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: "a dashboard rewrite" }),
    }), t.env, ["api", "observations", String(theirs)]);
    assert.equal(res.status, 200);
    const stamped = (await t.db.query<{ id: number; touched: boolean }>(
      `SELECT id, touched_at IS NOT NULL AS touched FROM observations ORDER BY id`)).rows;
    assert.deepEqual(stamped, [{ id: mine, touched: true }, { id: theirs, touched: false }]);
    // A weight-only edit is an edit too.
    await t.db.query(`UPDATE observations SET touched_at = NULL WHERE id = $1`, [mine]);
    await handleMindEdit(t.env, { observation_id: mine, new_weight: "medium" });
    assert.equal((await t.db.query(`SELECT 1 FROM observations WHERE id = $1 AND touched_at IS NOT NULL`, [mine])).rows.length, 1);

    await setPolicy({ ...SILAS_AND_GRAIN, touch: ["edit"] });
    await runDeepArchivePass(t.env);
    assert.deepEqual(await archivedIds(), [theirs]);
  } finally {
    restore();
  }
});

test("no forgetting row: a kept row stays, and every other row goes as the house rule has it, edited or not", async () => {
  await seedSpread();
  const ids = (await t.db.query<{ id: number }>(`SELECT id FROM observations ORDER BY id`)).rows.map((r) => r.id);
  const kept = ids.filter((id) => id % 6 === 0);
  for (const id of kept) {
    await t.db.query(`UPDATE observations SET kept_at = NOW(), kept_reason = 'mine to keep' WHERE id = $1`, [id]);
  }
  for (const id of ids.filter((id) => id % 4 === 0)) await touchedDaysAgo(id, 5);
  assert.ok(SPREAD_GOES.obs.some((id) => kept.includes(id)), "the pass would have taken some of the kept rows");
  await drain(() => runDeepArchivePass(t.env));
  assert.deepEqual(await archivedIds(), SPREAD_GOES.obs.filter((id) => !kept.includes(id)));
  assert.deepEqual(await archivedIds("images"), SPREAD_GOES.img);
});

test("a kept row stays under the mind's own numbers too, and goes by them once unkept", async () => {
  const e = await entity("ordinary life");
  const kept = await obs(e, { weight: "light", age: 40 });
  const other = await obs(e, { weight: "light", age: 40 });
  await t.db.query(`UPDATE observations SET kept_at = NOW(), kept_reason = 'the first rowan' WHERE id = $1`, [kept]);
  await setPolicy(SILAS_AND_GRAIN);
  await runDeepArchivePass(t.env);
  assert.deepEqual(await archivedIds(), [other]);
  await t.db.query(`UPDATE observations SET kept_at = NULL, kept_reason = NULL WHERE id = $1`, [kept]);
  await runDeepArchivePass(t.env);
  assert.deepEqual(await archivedIds(), [kept, other].sort((a, b) => a - b));
});

