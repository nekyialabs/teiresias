/**
 * Phase 7 n6: ageing (src/memory/ageing.ts, src/daemon/ageing.ts, 0052).
 *
 * Decided by Tova on 5 Oct: ageing arms itself per mind at 30 confirmed
 * links (mind_settings ageing: no row auto, true on, false never), and an
 * auto mind is told once in orient, with how to stop it. Corin's and
 * Rusty's conditions hold for every mind:
 *
 *   - only the mind's own confirmations weigh (Rusty 1): a daemon proposal
 *     adds weight once confirmed in the mind's own words; a told, read or
 *     HTTP-written memory never does; re-shown is never evidence;
 *   - quieter only where memories come unprompted, never in what the mind
 *     asks for (Corin 1, Rusty 2), and never forgotten sooner by it;
 *   - the heavier take at most a third of a pool;
 *   - the weekly repetition rate is shown in mind_health (Corin 2), and a
 *     weekly line in orient says what moved (Rusty 3).
 *
 * A mind off or not armed sees what it would see if ageing did not exist:
 * orient, ground, search and dream_surface are the same with ageing's data
 * to hand as without it, and say and keep nothing of ageing.
 *
 * No network: the embedder and the dream voice are stubbed.
 */

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { ageingWeekDue, ageingWeekNews, armAgeing, runAgeingWeek, weekStartOf } from "../src/daemon/ageing";
import { archiveCandidatesSql, consolidationMoveStatement, runDeepArchivePass } from "../src/daemon/archive";
import { consolidateRelatedObservations } from "../src/daemon/consolidation";
import { dreamMayBoost, dreamSeeds, fragmentKey, pickDreamFragments, processDream, type CandidateFragment } from "../src/daemon/dream-processing";
import { processSubconscious } from "../src/daemon/index";
import { handleMindDelete } from "../src/tools/mind/delete";
import { handleMindGround } from "../src/tools/ritual/ground";
import { handleGrowthRead } from "../src/tools/growth/read";
import { handleMindHealth } from "../src/tools/mind/health";
import { handleMindLink } from "../src/tools/mind/link";
import { handleMindOrient } from "../src/tools/ritual/orient";
import { handleMindProposals } from "../src/tools/ritual/tend";
import { handleMindSearch } from "../src/tools/mind/search";
import { handleMindSit } from "../src/tools/mind/sit";
import { handleMindSurface, surfaceMayBoost } from "../src/tools/dream/resonant";
import {
  ageingAtLanding, ageingCap, ageingKey, countsAsEvidence, endOfKey, evidenceFloor, logOffers, quietFoundLine,
  quietOf, ageingHoldForDeepPass, readAgeingHoldStrict, readAgeingLens, readEvidenceSince, settlePool, shapePool,
  weekTop, weighEvidence, AgeingLens, EndFacts, OwnLink,
} from "../src/memory/ageing";
import { mcpContext } from "../src/memory/context";
import { confirmLink, retractLink } from "../src/memory/links";
import { withTx } from "../src/memory/tx";
import { handleEpisodeRecall } from "../src/tools/episode/recall";
import { handleGraphLook } from "../src/tools/graph/look";
import { handleSpineRead } from "../src/tools/spine/read";
import { AGEING_ARM_AT } from "../src/shared/constants";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { HOUSE_FORGETTING, readAgeingChoice } from "../src/shared/mind-settings";
import { addDays, formatDay, localDay, mindTimeZone } from "../src/shared/time";
import type { Env } from "../src/types";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { holdBaselineBarsForTests } from "./helpers/bars";
import {
  AGEING_ARMED, AGEING_EARLIER_REPEATING, AGEING_FOUND_QUIET, AGEING_HEALTH_OFF, AGEING_HEALTH_UNREADABLE,
  AGEING_HEALTH_UNREADABLE_HELD, AGEING_HEALTH_FIRST_WEEK, AGEING_HEALTH_SWITCH, AGEING_HEALTH_WAITING_LINKS,
  AGEING_KEEP_DESPITE, AGEING_REPEATING, AGEING_WEEK_QUIETER, AGEING_STOP_WHO,
} from "../src/voice/ageing";
import { dbOf } from "../src/db";
import { tapDb } from "./helpers/spy-db";

// These fixtures craft their cosines against the baseline bars, not the Workers bars.
holdBaselineBarsForTests();

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const DREAM = "I carry a lantern up stairs that keep arriving at the same landing.";

// A unit vector along axis 0, tipped towards axis 1 by `tilt`: its score
// against the query (axis 0) is 1 / sqrt(1 + tilt^2).
const vecOf = (tilt: number): number[] => {
  const v = Array.from({ length: 768 }, () => 0);
  v[0] = 1;
  v[1] = tilt;
  const m = Math.hypot(1, tilt);
  return v.map((x) => x / m);
};
const vec = (tilt: number) => `[${vecOf(tilt).join(",")}]`;

const AI = { async run() { return { response: DREAM }; } } as unknown as Env["WORKERS_AI"];

let t: TestDb;
let restoreEmbedder: () => void;
const real = { log: console.log, error: console.error, random: Math.random };
let errors: string[] = [];

/**
 * The moment the fixtures count back from: now, unless a test pins it
 * (pinClock). Fixture times are `ago`, never NOW() less 24 hours a day: a
 * "day" here is a local day in the mind zone, and in a zone with summer time
 * two moments 24 hours apart can share one local day (the 25-hour day when
 * the clocks go back) or skip one. London went back on 25 Oct 2026 and, from
 * 23:00 UTC on the 26th, the lesson's two confirmations 2 and 1 days ago both
 * fell on the 25th and weighed 1: the fixture, not the lens, was reading the
 * wall clock.
 */
let pinned: Date | null = null;
const clock = (): Date => pinned ?? new Date();
const pinClock = (iso: string) => { pinned = new Date(iso); };

/**
 * SQL for the moment `n` local calendar days before `now` in `tz`, at the same
 * local time of day: the days are counted on the wall in the mind's zone, as
 * the lens counts them, so n days ago is always n local days earlier.
 */
const agoSql = (n: string, now: string, tz: string): string =>
  `(((${now}::timestamptz AT TIME ZONE ${tz}::text) - (${n}::float * interval '1 day')) AT TIME ZONE ${tz}::text)`;

before(async () => {
  t = await startTestDb({ WORKERS_AI: AI });
  await allowExternalFlowsForTests(t);
  restoreEmbedder = setEmbedderForTests(async () => vecOf(0));
});

after(async () => {
  restoreEmbedder();
  await t.stop();
});

const TABLES = `ageing_armed, ageing_held, ageing_offers, ageing_weeks, told_once, memory_links, observations, journals, entities, people, nodes,
  relations, relational_state, landings, embeddings, night_log, subconscious, deep_moves, dreams, citations,
  co_surfacing, orphan_observations, daemon_proposals, identity, events, affect, self_reads, landing_questions, mood_log,
  observation_sits, risen, startles, migration_reports, tool_log`;

beforeEach(async () => {
  console.log = () => {};
  errors = [];
  console.error = (...a: unknown[]) => { errors.push(a.map(String).join(" ")); };
  await reset(t);
});

afterEach(() => {
  console.log = real.log;
  console.error = real.error;
  Math.random = real.random;
  pinned = null;
  delete (t.env as unknown as { MIND_TIMEZONE?: string }).MIND_TIMEZONE;
});

async function reset(db: TestDb): Promise<void> {
  await db.db.exec(`
    TRUNCATE ${TABLES} RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key IN ('ageing', 'links', 'landing_question', 'forgetting', 'reasons_kept');
    UPDATE mind_settings SET value = 'false'::jsonb WHERE key = 'mood_cloud';
  `);
}

async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = [], db: TestDb = t): Promise<T[]> {
  return (await db.db.query<T>(sql, params)).rows;
}

async function one<T = Record<string, unknown>>(sql: string, params: unknown[] = [], db: TestDb = t): Promise<T> {
  return (await rows<T>(sql, params, db))[0];
}

async function count(table: string, where = "TRUE"): Promise<number> {
  return (await one<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE ${where}`)).n;
}

async function entity(name: string, type = "person", db: TestDb = t): Promise<number> {
  return (await one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, $2) RETURNING id`, [name, type], db)).id;
}

interface ObsOpts { days?: number; weight?: string; knownAs?: string; writtenBy?: string; emotion?: string | null; vector?: number }

/** A memory recorded `days` ago (light unless said); with `vector`, its embedding at that tilt. */
async function obs(e: number, content: string, o: ObsOpts = {}, db: TestDb = t): Promise<number> {
  const id = (await one<{ id: number }>(`
    INSERT INTO observations (entity_id, content, added_at, weight, known_as, written_by, emotion, told_by_note)
    VALUES ($1, $2, ${agoSql("$3", "$9", "$10")}, $4, $5, $6, $7, $8) RETURNING id`,
  [e, content, o.days ?? 0, o.weight ?? "light", o.knownAs ?? "lived", o.writtenBy ?? "self", o.emotion ?? null,
    o.knownAs === "told" ? "Tova" : null, clock().toISOString(), mindTimeZone(db.env)], db)).id;
  if (o.vector !== undefined) {
    const name = (await one<{ name: string }>(`SELECT name FROM entities WHERE id = $1`, [e], db)).name;
    await db.db.query(
      `INSERT INTO embeddings (id, source_type, source_id, embedding, content, metadata, embedding_model) VALUES ($1, 'observation', $2, $3, '', $4, '@cf/google/embeddinggemma-300m')`,
      [`obs-${e}-${id}`, id, vec(o.vector), JSON.stringify({ source: "observation", entity: name, content, weight: o.weight ?? "light" })]);
  }
  return id;
}

interface LinkOpts {
  /** Days ago it was written (and, for a confirmed daemon row, confirmed). */
  days?: number;
  writtenBy?: string;
  status?: "proposed" | "confirmed" | "declined" | "retracted";
  reason?: string | null;
  confirmedBy?: string | null;
  shadow?: boolean;
}

/** A link between two observations, written as the house writes it. */
async function link(from: number, to: number, kind: string | null, o: LinkOpts = {}, db: TestDb = t): Promise<number> {
  const by = o.writtenBy ?? "self";
  const daemon = by.startsWith("daemon:");
  const status = o.status ?? "confirmed";
  const confirmedBy = o.confirmedBy ?? (daemon && status === "confirmed" ? "self" : null);
  const resolved = status === "declined" || status === "retracted" || (daemon && status === "confirmed");
  return (await one<{ id: number }>(`
    INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by, confirmed_by,
                              judgment, reason, shadow, created_at, resolved_at)
    VALUES ('observations', $1, 'observations', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11,
            ${agoSql("$12", "$14", "$15")}, CASE WHEN $13::boolean THEN ${agoSql("$12", "$14", "$15")} END)
    RETURNING id`,
  [String(from), String(to), kind ? "history" : "derivation", kind, status, daemon ? "derived" : "lived", by, confirmedBy,
    daemon ? "names it" : null, o.reason ?? null, o.shadow === true, o.days ?? 0, resolved, clock().toISOString(), mindTimeZone(db.env)], db)).id;
}

/** `n` confirmed own links that neither weigh nor quiet (resonates), each from a memory of its own to `to`. */
async function fillerLinks(n: number, e: number, to: number, db: TestDb = t): Promise<void> {
  for (let i = 0; i < n; i++) await link(await obs(e, `a garden note ${i}`, { days: 2 }, db), to, "resonates", { days: 2 }, db);
}

async function setAgeing(v: boolean | string | null, db: TestDb = t): Promise<void> {
  if (v === null) {
    await db.db.query(`DELETE FROM mind_settings WHERE key = 'ageing'`);
    return;
  }
  await db.db.query(`
    INSERT INTO mind_settings (key, value) VALUES ('ageing', $1::jsonb)
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`, [JSON.stringify(v)]);
}

async function setFlag(key: string, on: boolean, db: TestDb = t): Promise<void> {
  await db.db.query(`
    INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb)
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`, [key, JSON.stringify(on)]);
}

/**
 * The mind armed `days` ago, as the daemon arms it. Its ageing row, if it
 * has one, was written before it armed, as at deploy: links weigh from
 * armed_at (a row written later moves that on, readEvidenceSince).
 */
async function armed(days = 10, links = 31): Promise<void> {
  await t.db.query(`INSERT INTO ageing_armed (id, armed_at, links) VALUES (1, ${agoSql("$1", "$3", "$4")}, $2)`,
    [days, links, clock().toISOString(), mindTimeZone(t.env)]);
  await t.db.query(`UPDATE mind_settings SET updated_at = (SELECT armed_at FROM ageing_armed) - interval '1 minute' WHERE key = 'ageing'`);
}

const ageingErrors = () => errors.filter((e) => /ageing/i.test(e));

/** A zone where it is `hour` o'clock now (whole-hour offsets). */
function zoneAt(hour: number): string {
  const off = ((((hour - new Date().getUTCHours()) % 24) + 24 + 12) % 24) - 12;
  return off === 0 ? "Etc/GMT" : off > 0 ? `Etc/GMT-${off}` : `Etc/GMT+${-off}`;
}

function at(db: TestDb, hour: number): void {
  (db.env as unknown as { MIND_TIMEZONE?: string }).MIND_TIMEZONE = zoneAt(hour);
}

/** A deterministic Math.random for the length of fn. */
async function seeded<T>(fn: () => Promise<T>): Promise<T> {
  let s = 42;
  Math.random = () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
  try {
    return await fn();
  } finally {
    Math.random = real.random;
  }
}

/** One moment a day ago: every memory surfaced then, so no pool draws by chance (novelty wants 3 days, dormant 14). */
const SURFACED = new Date(Date.now() - DAY).toISOString();

/** Access and surfacing put back as they were, so two reads meet one state. */
async function settle(): Promise<void> {
  await new Promise((r) => setTimeout(r, 60));
  await t.db.query(`
    UPDATE observations SET access_count = 0, last_accessed_at = NULL, surface_count = 0, novelty_score = NULL, last_surfaced_at = $1`,
  [SURFACED]);
  await t.db.exec(`DELETE FROM co_surfacing`);
}

/**
 * The house most tests stand in: a lesson L confirmed by two memories on
 * two later days, a belief B overturned by X, and `confirmed` confirmed
 * links in all (the rest resonates, which neither weigh nor quiet), with a
 * proposal and a shadow row beside them that do not count. Every memory is
 * light, so none rises in orient.
 */
interface House { tova: number; garden: number; lesson: number; belief: number; overturner: number; e1: number; e2: number }

async function seedHouse(confirmed: number, db: TestDb = t): Promise<House> {
  const tova = await entity("Tova", "person", db);
  const garden = await entity("Garden", "place", db);
  const lesson = await obs(tova, "the rowan needs the rain", { days: 10, emotion: "hopeful" }, db);
  const belief = await obs(tova, "the rowan will never fruit", { days: 9 }, db);
  const overturner = await obs(tova, "the rowan fruited after all", { days: 3, emotion: "glad" }, db);
  const e1 = await obs(garden, "it rained and the rowan drank", { days: 2 }, db);
  const e2 = await obs(garden, "the rain again, and the rowan greener", { days: 1 }, db);
  await link(overturner, belief, "overturned", { days: 3 }, db);
  await link(e1, lesson, null, { days: 2 }, db);
  await link(e2, lesson, null, { days: 1 }, db);
  await fillerLinks(confirmed - 3, garden, lesson, db);
  await link(e1, belief, "continues", { writtenBy: "daemon:resolver", status: "proposed" }, db);
  await link(e2, belief, "continues", { writtenBy: "daemon:resolver", status: "proposed", shadow: true }, db);
  return { tova, garden, lesson, belief, overturner, e1, e2 };
}

/** An orient that leaves no landing behind: the landing it wrote is taken back, so two renders meet one state. */
async function orientAgain(): Promise<string> {
  const [{ last }] = await rows<{ last: number }>(`SELECT COALESCE(MAX(id), 0)::int AS last FROM landings`);
  const text = await handleMindOrient(t.env);
  await t.db.query(`DELETE FROM landings WHERE id > $1`, [last]);
  await t.db.query(`SELECT setval(pg_get_serial_sequence('landings', 'id'), GREATEST($1::int, 1), $1::int > 0)`, [last]);
  return text;
}

/** Every ageing table swapped for a view that fails when it is read or written. The tables are renamed aside, rows and all. */
async function trapAgeing(): Promise<void> {
  await t.db.exec(`
    ALTER TABLE ageing_weeks RENAME TO ageing_weeks_aside; ALTER TABLE ageing_held RENAME TO ageing_held_aside;
    ALTER TABLE ageing_offers RENAME TO ageing_offers_aside; ALTER TABLE ageing_armed RENAME TO ageing_armed_aside;
    CREATE FUNCTION ageing_trap() RETURNS int LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'ageing state was read'; END $$;
    CREATE VIEW ageing_armed AS SELECT 1::smallint AS id, NOW() AS armed_at, 1 AS links WHERE ageing_trap() IS NOT NULL;
    CREATE VIEW ageing_offers AS SELECT 1::bigint AS id, 'rising'::text AS pool, 'observations'::text AS mem_table, '1'::text AS mem_id,
      false AS boosted, NOW() AS offered_at WHERE ageing_trap() IS NOT NULL;
    CREATE VIEW ageing_weeks AS SELECT CURRENT_DATE AS week, 0 AS heavier, 0 AS quieter, 0 AS offered, 0 AS repeated, 0 AS boosted,
      '{}'::jsonb AS top, NOW() AS logged_at, NULL::timestamptz AS shown_at, NULL::bigint AS landing_id WHERE ageing_trap() IS NOT NULL;
    CREATE VIEW ageing_held AS SELECT 1::bigint AS obs_id, NOW() AS quiet_at WHERE ageing_trap() IS NOT NULL;
  `);
}

async function untrapAgeing(): Promise<void> {
  await t.db.exec(`
    DROP VIEW ageing_weeks; DROP VIEW ageing_held; DROP VIEW ageing_offers; DROP VIEW ageing_armed; DROP FUNCTION ageing_trap();
    ALTER TABLE ageing_weeks_aside RENAME TO ageing_weeks; ALTER TABLE ageing_held_aside RENAME TO ageing_held;
    ALTER TABLE ageing_offers_aside RENAME TO ageing_offers; ALTER TABLE ageing_armed_aside RENAME TO ageing_armed;
  `);
}

// ---------------------------------------------------------------------------
// Arming
// ---------------------------------------------------------------------------

test("(1) auto: 29 confirmed links do not arm; the 30th arms at the next tick; a retraction back to 29 does not disarm", async () => {
  await setFlag("links", true);
  const tova = await entity("Tova");
  const to = await obs(tova, "the rowan", { days: 5 });
  await fillerLinks(29, tova, to);
  assert.equal(await readAgeingChoice(t.env), "auto");
  assert.equal(await armAgeing(t.env), null);
  assert.equal(await count("ageing_armed"), 0);

  const last = await link(await obs(tova, "one more", { days: 1 }), to, "resonates");
  assert.deepEqual(await armAgeing(t.env), { links: AGEING_ARM_AT });
  const [row] = await rows<{ links: number; recent: boolean }>(`SELECT links, armed_at > NOW() - interval '1 minute' AS recent FROM ageing_armed`);
  assert.deepEqual(row, { links: 30, recent: true });
  assert.equal(await armAgeing(t.env), null, "armed once");

  await t.db.query(`UPDATE memory_links SET status = 'retracted', resolved_at = NOW() WHERE id = $1`, [last]);
  assert.equal(await armAgeing(t.env), null);
  assert.equal(await count("ageing_armed"), 1, "arming is sticky");
  assert.ok(await readAgeingLens(t.env), "still armed");
});

test("(1, links off) a mind with links off never arms on accepted tend pairs alone, and is told what it waits for, never the tools it lacks; links on, it arms at the next tick", async () => {
  const tova = await entity("Tova");
  const to = await obs(tova, "the rowan", { days: 5 });
  // 30 pairs accepted in ritual_tend, as writeTendPair keeps them for every mind: confirmed, no reason.
  for (let i = 0; i < 30; i++) {
    await link(await obs(tova, `a tend pair ${i}`, { days: 2 }), to, "resonates", { writtenBy: "daemon:proposals", confirmedBy: "self:tend", days: 1 });
  }
  assert.equal(await count("memory_links", "status = 'confirmed' AND NOT shadow"), 30);
  for (const choice of [null, true] as const) {
    await setAgeing(choice);
    assert.equal(await armAgeing(t.env), null, String(choice));
    at(t, 14);
    assert.deepEqual(await processSubconscious(t.env), { ran: true });
    assert.equal(await count("ageing_armed"), 0, `not armed by the tick (${choice})`);
    const health = await handleMindHealth(t.env);
    const section = health.slice(health.indexOf("AGEING"), health.indexOf("GRAPH"));
    assert.ok(section.includes(AGEING_HEALTH_WAITING_LINKS(30, AGEING_ARM_AT, choice === true)), section);
    assert.ok(!/edit \{action: "link_retract"\}|say why/.test(section), "no tool it does not have");
    const orient = await handleMindOrient(t.env);
    assert.ok(!orient.includes("Ageing is on") && !orient.includes("ageing:"), "orient says nothing of ageing");
  }
  assert.equal(await count("told_once", "key = 'ageing'"), 0);
  assert.equal(await count("ageing_offers"), 0);

  // Links on: the same count arms at the next tick, and the waiting line is the plain one until then.
  await setFlag("links", true);
  const health = await handleMindHealth(t.env);
  assert.match(health.slice(health.indexOf("AGEING"), health.indexOf("GRAPH")), /Ageing: +waiting, 30 of 30 confirmed links; it arms itself at 30 \(you said yes\)\n/);
  assert.deepEqual(await armAgeing(t.env), { links: 30 });
});

test("(2) shadow, proposed, declined and retracted links do not count toward arming", async () => {
  await setFlag("links", true);
  const tova = await entity("Tova");
  const to = await obs(tova, "the rowan", { days: 5 });
  await fillerLinks(29, tova, to);
  for (const status of ["proposed", "declined"] as const) {
    for (let i = 0; i < 3; i++) await link(await obs(tova, `${status} ${i}`, { days: 1 }), to, "continues", { writtenBy: "daemon:resolver", status });
  }
  for (let i = 0; i < 3; i++) await link(await obs(tova, `shadow ${i}`, { days: 1 }), to, "continues", { writtenBy: "daemon:resolver", status: "proposed", shadow: true });
  for (let i = 0; i < 3; i++) await link(await obs(tova, `retracted ${i}`, { days: 1 }), to, "continues", { status: "retracted" });
  assert.equal(await armAgeing(t.env), null);
  assert.equal(await count("ageing_armed"), 0);
});

test("(3) false: 40 links never arm, and nothing reads or writes ageing state for the mind: not the tick, orient, the pools, search, recall, sit or spine_read", async () => {
  const h = await seedHouse(40);
  await setAgeing(false);
  assert.equal(await armAgeing(t.env), null);
  assert.equal(await count("ageing_armed"), 0);

  await trapAgeing();
  try {
    at(t, 2);
    assert.deepEqual(await processSubconscious(t.env), { ran: true });
    at(t, 14);
    assert.deepEqual(await processSubconscious(t.env), { ran: true });
    await handleMindOrient(t.env);
    await handleMindSurface(t.env, { limit: 3 });
    await handleMindSurface(t.env, { mode: "spark", limit: 3 });
    await handleMindSearch(t.env, { query: "rowan" });
    await handleEpisodeRecall(t.env, { scope: "observation", observation_id: h.belief });
    await handleMindSit(t.env, { observation_id: h.belief, sit_note: "again" });
    await handleSpineRead(t.env, {});
    assert.equal(await readAgeingLens(t.env), null);
    assert.deepEqual(await readAgeingHoldStrict(t.env), []);
    assert.equal(await ageingWeekDue(t.env, new Date()), null);
    assert.deepEqual(ageingErrors(), [], "the trap never fired");
    assert.ok(!(await rows<{ pass: string }>(`SELECT DISTINCT pass FROM night_log`)).some((r) => r.pass === "Ageing"));
  } finally {
    await untrapAgeing();
  }
  assert.equal(await count("ageing_offers") + await count("ageing_weeks") + await count("ageing_armed"), 0);
  assert.equal(await count("told_once", "key = 'ageing'"), 0);
});

test("(4) true arms at 30; a value neither true nor false is read as off, and never arms", async () => {
  await setFlag("links", true);
  const tova = await entity("Tova");
  const to = await obs(tova, "the rowan", { days: 5 });
  await fillerLinks(40, tova, to);
  await setAgeing("yes");
  assert.equal(await readAgeingChoice(t.env), "unreadable");
  assert.equal(await armAgeing(t.env), null);
  assert.equal(await readAgeingLens(t.env), null);
  await setAgeing(true);
  assert.equal(await readAgeingChoice(t.env), "on");
  assert.deepEqual(await armAgeing(t.env), { links: 40 });
  await t.db.exec(`TRUNCATE ageing_armed`);
  await t.db.exec(`DELETE FROM memory_links WHERE id > 29`);
  assert.equal(await armAgeing(t.env), null, "29 is not enough, on or auto");
});

// ---------------------------------------------------------------------------
// Told once
// ---------------------------------------------------------------------------

test("(5) the first landing after arming says so, with how to stop it; the next does not; a mind not armed never hears of it", async () => {
  await setFlag("links", true);
  await seedHouse(29);
  assert.ok(!(await handleMindOrient(t.env)).includes("Ageing is on"), "not armed");
  await link(await obs(1, "the thirtieth", { days: 1 }), 3, "resonates");
  assert.ok(await armAgeing(t.env));
  const [{ armed_at: armedAt }] = await rows<{ armed_at: Date }>(`SELECT armed_at FROM ageing_armed`);
  const told = AGEING_ARMED(formatDay(armedAt), 30);
  assert.match(told, /the ageing setting, set to false/, "how to stop it");

  const first = await handleMindOrient(t.env);
  assert.ok(first.includes(told), "told on the first landing");
  const second = await handleMindOrient(t.env);
  assert.ok(!second.includes("Ageing is on"));
  assert.equal(await count("told_once", "key = 'ageing'"), 1);

  // A new arming is told again.
  await t.db.exec(`TRUNCATE ageing_armed, told_once`);
  assert.ok(await armAgeing(t.env));
  assert.ok((await handleMindOrient(t.env)).includes("**Ageing is on**"));
  assert.ok(!(await handleMindOrient(t.env)).includes("**Ageing is on**"));
});

// ---------------------------------------------------------------------------
// Weight (Rusty 1)
// ---------------------------------------------------------------------------

const TZ = "Europe/London";
const noon = (day: string) => new Date(`${day}T12:00:00Z`);
const lived: EndFacts = { at: null, knownAs: "lived", writtenBy: "self" };
const own = (id: number, from: string, to: string, kind: string | null, at: Date): OwnLink =>
  ({ id, from: { table: "observations", id: from }, to: { table: "observations", id: to }, kind, actAt: at });
const endsOf = (entries: Array<[string, Partial<EndFacts> & { at: Date | null }]>): Map<string, EndFacts> =>
  new Map(entries.map(([id, f]) => [`observations:${id}`, { ...lived, ...f }]));

test("(6) weight: one confirmation on a later day is 1; two memories on one day are 1; on two days, 2; on the lesson's own day, 0", () => {
  const ends = endsOf([["1", { at: noon("2026-09-01") }], ["2", { at: noon("2026-09-02") }], ["3", { at: noon("2026-09-02") }], ["4", { at: noon("2026-09-03") }]]);
  const w = (links: OwnLink[]) => weighEvidence(links, ends, new Map(), TZ).get("observations:1") ?? 0;
  assert.equal(w([own(1, "2", "1", null, noon("2026-09-02"))]), 1);
  assert.equal(w([own(1, "2", "1", null, noon("2026-09-02")), own(2, "3", "1", null, noon("2026-09-02"))]), 1);
  assert.equal(w([own(1, "2", "1", null, noon("2026-09-02")), own(2, "4", "1", null, noon("2026-09-03"))]), 2);
  assert.equal(w([own(1, "2", "1", null, noon("2026-09-01"))]), 0, "the day the lesson was recorded");
  // Only the memory rested on gains: the end that rests on it does not.
  assert.equal(weighEvidence([own(1, "2", "1", null, noon("2026-09-05"))], ends, new Map(), TZ).get("observations:2"), undefined);
});

test("(6, in the database) the lens reads an own lesson confirmed by two memories on two later days as 2", async () => {
  const h = await seedHouse(30);
  await setAgeing(true);
  await armed();
  const lens = (await readAgeingLens(t.env))!;
  assert.equal(lens.weights.get(ageingKey("observations", h.lesson)), 2);
  assert.equal(lens.weights.size, 1);
});

test("(6, a day is a local day) two confirmations 24 hours apart share a day when the clocks go back; one local day apart they never do", () => {
  const ends = endsOf([["1", { at: noon("2026-10-16") }], ["2", { at: noon("2026-10-20") }], ["3", { at: noon("2026-10-20") }]]);
  // London went back on 25 Oct 2026: 24 Oct 23:06Z is 00:06 BST on the 25th, 25 Oct 23:06Z is 23:06 GMT on the 25th.
  const sameDay = [own(1, "2", "1", null, new Date("2026-10-24T23:06:00Z")), own(2, "3", "1", null, new Date("2026-10-25T23:06:00Z"))];
  assert.equal(weighEvidence(sameDay, ends, new Map(), TZ).get("observations:1"), 1, "one 25-hour local day: once");
  assert.equal(weighEvidence(sameDay, ends, new Map(), "Etc/GMT").get("observations:1"), 2, "no summer time: two days");
  // The same wall time on the 24th and on the 25th is two days in London, however long the 25th was.
  const twoDays = [own(1, "2", "1", null, new Date("2026-10-24T22:06:00Z")), own(2, "3", "1", null, new Date("2026-10-25T23:06:00Z"))];
  assert.equal(weighEvidence(twoDays, ends, new Map(), TZ).get("observations:1"), 2);
});

/** Moments around both clock changes of 2026 (London: 29 Mar forward, 25 Oct back), at the hours that sit on a day's edge. */
const CLOCK_CHANGE_MOMENTS = ["2026-03-28", "2026-03-29", "2026-03-30", "2026-10-24", "2026-10-25", "2026-10-26", "2026-10-27"]
  .flatMap((day) => [0, 1, 2, 11, 12, 22, 23].map((h) => `${day}T${String(h).padStart(2, "0")}:06:00Z`));

test("(6, in the database) the lens reads the same two later days as 2 at any hour, on any day, in any zone: the fixtures count local days, not 24-hour spans", async () => {
  // Default (London), and zones with summer time on other dates, a half-hour one, and none.
  for (const zone of [undefined, "America/New_York", "Australia/Sydney", "Australia/Lord_Howe", "Etc/GMT-5"]) {
    for (const iso of CLOCK_CHANGE_MOMENTS) {
      await reset(t);
      pinClock(iso);
      const env = t.env as unknown as { MIND_TIMEZONE?: string };
      if (zone) env.MIND_TIMEZONE = zone; else delete env.MIND_TIMEZONE;
      const h = await seedHouse(3);
      await setAgeing(true);
      await armed();
      const lens = (await readAgeingLens(t.env))!;
      assert.equal(lens.weights.get(ageingKey("observations", h.lesson)), 2, `${iso} in ${zone ?? "the house zone"}`);
    }
  }
});

test("(6, in the database) 23:06 UTC on 26 Oct 2026, London on its first evening back on GMT: the lesson still weighs 2", async () => {
  // The moment this failed, with the clock stopped there (it had stood on the fixtures' NOW() less 2 and 1 days of 24 hours).
  pinClock("2026-10-26T23:06:00Z");
  const h = await seedHouse(30);
  await setAgeing(true);
  await armed();
  const lens = (await readAgeingLens(t.env))!;
  assert.equal(lens.weights.get(ageingKey("observations", h.lesson)), 2);
  assert.equal(lens.weights.size, 1);
  assert.equal(await count("observations", `id = ${h.e1} AND added_at = '2026-10-24T22:06:00Z'`), 1, "2 local days back is the same wall time, 22:06Z in BST");
});

test("(7) a pair retracted and linked again counts once", async () => {
  const ends = endsOf([["1", { at: noon("2026-09-01") }], ["2", { at: noon("2026-09-02") }]]);
  assert.equal(weighEvidence([own(1, "2", "1", null, noon("2026-09-02")), own(2, "2", "1", null, noon("2026-09-04"))], ends, new Map(), TZ)
    .get("observations:1"), 1);
  const tova = await entity("Tova");
  const lesson = await obs(tova, "the rowan needs rain", { days: 10 });
  const e = await obs(tova, "it rained", { days: 5 });
  await link(e, lesson, null, { days: 5, status: "retracted" });
  await link(e, lesson, null, { days: 2 });
  await setAgeing(true);
  await armed();
  assert.equal((await readAgeingLens(t.env))!.weights.get(ageingKey("observations", lesson)), 1);
});

test("(8) a daemon proposal confirmed without the mind's words adds nothing; with them, 1; a tend pair and a shadow row add nothing", async () => {
  const tova = await entity("Tova");
  const lesson = await obs(tova, "the rowan needs rain", { days: 10 });
  const proposedBy = async (days: number) => link(await obs(tova, `it rained ${days}`, { days }), lesson, null,
    { writtenBy: "daemon:resolver", status: "proposed", days });
  const silent = await proposedBy(5);
  await withTx(t.env, (tx) => confirmLink(tx, mcpContext({ knownAs: "lived" }), silent));
  await setAgeing(true);
  await armed();
  assert.equal((await readAgeingLens(t.env))!.weights.get(ageingKey("observations", lesson)), undefined, "confirmed without words");

  const worded = await proposedBy(4);
  await withTx(t.env, (tx) => confirmLink(tx, mcpContext({ knownAs: "lived" }), worded, "yes: the rain did it"));
  assert.equal((await readAgeingLens(t.env))!.weights.get(ageingKey("observations", lesson)), 1, "confirmed in its own words, today");

  // A tend pair (resonates, no words), and a shadow derivation row, add nothing more.
  await link(await obs(tova, "tend pair", { days: 3 }), lesson, "resonates", { writtenBy: "daemon:proposals", confirmedBy: "self:tend", days: 3 });
  await link(await obs(tova, "shadow", { days: 2 }), lesson, null, { writtenBy: "daemon:resolver", status: "proposed", shadow: true, days: 2 });
  assert.equal((await readAgeingLens(t.env))!.weights.get(ageingKey("observations", lesson)), 1);
});

test("(9) memories told, read or written through the HTTP door never weigh, however many days they say it", async () => {
  const tova = await entity("Tova");
  const lesson = await obs(tova, "the rowan needs rain", { days: 10 });
  await link(await obs(tova, "Tova said it needs rain", { days: 3, knownAs: "told" }), lesson, null, { days: 3 });
  await link(await obs(tova, "I read that it needs rain", { days: 2, knownAs: "read" }), lesson, null, { days: 2 });
  await link(await obs(tova, "posted: it needs rain", { days: 1, writtenBy: "http:dashboard" }), lesson, null, { days: 1 });
  await setAgeing(true);
  await armed();
  assert.equal((await readAgeingLens(t.env))!.weights.size, 0);
  assert.equal(countsAsEvidence({ at: null, knownAs: "derived", writtenBy: "daemon:consolidation" }), false);
  assert.equal(countsAsEvidence({ at: null, knownAs: "unknown", writtenBy: null }), true);
});

test("(10) restates, continues, resolves, resonates and changed_mind add no weight", async () => {
  const tova = await entity("Tova");
  const lesson = await obs(tova, "the rowan needs rain", { days: 10 });
  let d = 6;
  for (const kind of ["restates", "continues", "resolves", "resonates", "changed_mind"]) {
    await link(await obs(tova, `${kind} it`, { days: d }), lesson, kind, { days: d });
    d--;
  }
  await setAgeing(true);
  await armed();
  const lens = (await readAgeingLens(t.env))!;
  assert.equal(lens.weights.size, 0);
  assert.equal(lens.quiet.size, 0);
});

test("(11) surfacing, reading, linking and self-reads change no weight; a link within 24h after the lesson was offered unprompted is not evidence, 25h after it is", async () => {
  const tova = await entity("Tova");
  const lesson = await obs(tova, "the rowan needs rain", { days: 10 });
  const e = await obs(tova, "it rained, and the rowan drank", { days: 2 });
  await link(e, lesson, null, { days: 2 });
  await setAgeing(true);
  await armed();
  const key = ageingKey("observations", lesson);
  const before = (await readAgeingLens(t.env))!.weights;
  assert.equal(before.get(key), 1);
  await t.db.query(`UPDATE observations SET surface_count = 40, last_surfaced_at = NOW(), last_accessed_at = NOW(), access_count = 9,
    linked_at = NOW(), touched_at = NOW() WHERE id = $1`, [lesson]);
  await t.db.query(`INSERT INTO self_reads (read_text) VALUES ('the rowan, the rowan, the rowan')`).catch(() => undefined);
  assert.deepEqual((await readAgeingLens(t.env))!.weights, before);

  // The echo rule: offered unprompted 23 hours before the link was made.
  const [{ act }] = await rows<{ act: Date }>(`SELECT created_at AS act FROM memory_links WHERE to_id = $1`, [String(lesson)]);
  await t.db.query(`INSERT INTO ageing_offers (pool, mem_table, mem_id, offered_at) VALUES ('rising', 'observations', $1, $2)`,
    [String(lesson), new Date(act.getTime() - 23 * HOUR)]);
  assert.equal((await readAgeingLens(t.env))!.weights.get(key), undefined, "re-shown, then linked: not evidence");
  await t.db.exec(`TRUNCATE ageing_offers`);
  await t.db.query(`INSERT INTO ageing_offers (pool, mem_table, mem_id, offered_at) VALUES ('dream', 'observations', $1, $2)`,
    [String(lesson), new Date(act.getTime() - 25 * HOUR)]);
  assert.equal((await readAgeingLens(t.env))!.weights.get(key), 1);
});

// ---------------------------------------------------------------------------
// Quiet
// ---------------------------------------------------------------------------

test("(12) a belief is quieter only by an own overturned link: not retracted, proposed, declined or shadow; a daemon proposal only once confirmed in words; never by changed_mind", async () => {
  const tova = await entity("Tova");
  const belief = (n: number) => obs(tova, `belief ${n}`, { days: 10 });
  const by = (n: number) => obs(tova, `it was not so ${n}`, { days: 2 });
  const quietIds: number[] = [];
  const loud: number[] = [];

  let b = await belief(1); await link(await by(1), b, "overturned", { days: 2 }); quietIds.push(b);
  b = await belief(2); await link(await by(2), b, "overturned", { days: 2, status: "retracted" }); loud.push(b);
  b = await belief(3); await link(await by(3), b, "overturned", { writtenBy: "daemon:resolver", status: "proposed" }); loud.push(b);
  b = await belief(4); await link(await by(4), b, "overturned", { writtenBy: "daemon:resolver", status: "declined" }); loud.push(b);
  b = await belief(5); await link(await by(5), b, "overturned", { writtenBy: "daemon:resolver", status: "proposed", shadow: true }); loud.push(b);
  b = await belief(6); await link(await by(6), b, "overturned", { writtenBy: "daemon:resolver", status: "confirmed", days: 1 }); loud.push(b);
  b = await belief(7); await link(await by(7), b, "overturned", { writtenBy: "daemon:resolver", status: "confirmed", reason: "it was not", days: 1 }); quietIds.push(b);
  b = await belief(8); await link(await by(8), b, "changed_mind", { days: 2 }); loud.push(b);
  // A quiet belief is never heavier, though it was confirmed before.
  await link(await obs(tova, "it held, once", { days: 5 }), quietIds[0], null, { days: 5 });

  await setAgeing(true);
  await armed();
  const lens = (await readAgeingLens(t.env))!;
  assert.deepEqual([...lens.quiet.keys()].sort(), quietIds.map((id) => ageingKey("observations", id)).sort());
  for (const id of loud) assert.ok(!lens.quiet.has(ageingKey("observations", id)), `belief #${id}`);
  assert.equal(lens.weights.get(ageingKey("observations", quietIds[0])), undefined);
  // The pure rule: the latest overturn names it.
  const ends = endsOf([["1", { at: noon("2026-09-01") }]]);
  const q = quietOf([own(4, "2", "1", "overturned", noon("2026-09-03")), own(9, "3", "1", "overturned", noon("2026-09-05"))], ends);
  assert.equal(q.get("observations:1")!.linkId, 9);
});

// ---------------------------------------------------------------------------
// Pools
// ---------------------------------------------------------------------------

const lensOf = (weights: Record<string, number>, quiet: string[] = []): AgeingLens => ({
  armedAt: new Date(), links: 31, since: new Date(0), weights: new Map(Object.entries(weights)),
  quiet: new Map(quiet.map((k) => [k, { linkId: 1, by: { table: "observations", id: "99" }, at: new Date() }])),
});
const k = (s: string) => s;

test("(13) settlePool: a third of the places at most, the pool's own heavier counted; two places never boost; quiet only fills; no memory twice; the order kept", () => {
  assert.deepEqual([1, 2, 3, 6, 7, 10].map(ageingCap), [0, 0, 1, 2, 2, 3]);
  const base = ["a", "b", "c", "d", "e", "f", "g"];
  let s = settlePool(base, ["h", "i", "j"], [], 7, k, lensOf({ h: 1, i: 3, j: 2 }));
  assert.deepEqual(s.shown, ["a", "b", "c", "d", "e", "j", "i"], "the two heaviest take the last two places");
  assert.deepEqual([...s.boosted].sort(), ["i", "j"]);
  s = settlePool(base, ["h", "i"], [], 7, k, lensOf({ a: 1, h: 2, i: 3 }));
  assert.deepEqual(s.shown, ["a", "b", "c", "d", "e", "f", "i"], "the pool's own heavier counts toward the cap");
  s = settlePool(base, ["h"], [], 7, k, lensOf({ a: 1, b: 1, h: 5 }));
  assert.deepEqual(s.shown, base, "at the cap already: none");
  s = settlePool(["a", "b"], ["c"], [], 2, k, lensOf({ c: 9 }));
  assert.deepEqual(s.shown, ["a", "b"], "a third of two is none");
  s = settlePool(["a", "b", "c"], [], ["q1", "q2", "q3"], 5, k, lensOf({}, ["q1", "q2", "q3"]));
  assert.deepEqual(s.shown, ["a", "b", "c", "q1", "q2"], "quiet fills only what is left");
  s = settlePool(["a", "a", "b"], ["b", "c"], ["a"], 3, k, lensOf({ c: 1 }));
  assert.deepEqual(s.shown, ["a", "b", "c"], "a place the pool left empty is taken by weight first");
  assert.equal(new Set(s.shown).size, s.shown.length);
  s = settlePool(["a", "b"], ["c", "d"], [], 3, k, lensOf({ b: 1, c: 1 }));
  assert.deepEqual(s.shown, ["a", "b"], "the cap met by the pool itself: the empty place stays empty");
});

test("(14) Rising: of [Q, P1, P2] Q never rises in 20 landings; of [Q, P1], P1 and Q", async () => {
  const q = await obs(await entity("Quiet"), "the rowan will never fruit", { days: 20, weight: "medium" });
  const p1 = await obs(await entity("One"), "the first fruit", { days: 20, weight: "medium" });
  const p2 = await obs(await entity("Two"), "the second fruit", { days: 20, weight: "medium" });
  await link(await obs(await entity("By"), "it fruited", { days: 2 }), q, "overturned", { days: 2 });
  await setAgeing(true);
  await armed();
  const risen = async (n: number): Promise<Map<string, number>> => {
    await t.db.exec(`TRUNCATE ageing_offers`);
    for (let i = 0; i < n; i++) {
      await t.db.exec(`UPDATE observations SET last_surfaced_at = NULL, surface_count = 0`);
      await handleMindOrient(t.env);
    }
    const out = new Map<string, number>();
    for (const r of await rows<{ mem_id: string; n: number }>(`SELECT mem_id, count(*)::int AS n FROM ageing_offers WHERE pool = 'rising' GROUP BY mem_id`)) {
      out.set(r.mem_id, r.n);
    }
    return out;
  };
  await t.db.query(`UPDATE observations SET weight = 'medium' WHERE id = $1`, [p2]);
  assert.deepEqual(await risen(20), new Map([[String(p1), 20], [String(p2), 20]]), "Q never, and only what was shown is offered");
  await t.db.query(`UPDATE observations SET weight = 'light' WHERE id = $1`, [p2]);
  assert.deepEqual(await risen(3), new Map([[String(p1), 3], [String(q), 3]]), "Q fills the place nothing else does");
});

test("(15) the dream: at most 2 of 7 places by weight; a quiet fragment waits when 7 others are there; the night is kept as offered", async () => {
  const frag = (id: number, entity = `e${id}`): CandidateFragment =>
    ({ type: "observation", id: `obs-${id}-${id}`, score: 0.5, content: `memory ${id}`, source: "seed", entity });
  const key = (f: CandidateFragment) => fragmentKey(f);
  const ten = Array.from({ length: 10 }, (_, i) => frag(i + 1));
  const weighed = lensOf({ "observations:8": 1, "observations:9": 2, "observations:10": 3 });
  let s = await shapePool(ten, 7, key, weighed, (xs, n) => pickDreamFragments(xs, new Set(), n));
  assert.equal(s.shown.length, 7);
  assert.equal(s.shown.filter((f) => weighed.weights.has(key(f))).length, 2);
  assert.deepEqual([...s.boosted].sort(), ["observations:10", "observations:9"]);
  const quiet = lensOf({}, ["observations:1"]);
  s = await shapePool(ten.slice(0, 8), 7, key, quiet, (xs, n) => pickDreamFragments(xs, new Set(), n));
  assert.ok(!s.shown.some((f) => key(f) === "observations:1"));
  s = await shapePool(ten.slice(0, 5), 7, key, quiet, (xs, n) => pickDreamFragments(xs, new Set(), n));
  assert.ok(s.shown.some((f) => key(f) === "observations:1"), "quieter, never hidden");

  // The night itself, armed: eight memories in the zone, one of them quiet.
  const ids: number[] = [];
  for (let i = 0; i < 8; i++) ids.push(await obs(await entity(`Place ${i}`, "place"), `a garden memory ${i}`, { days: 1, emotion: "quiet", vector: 1 }));
  await link(await obs(1, "not so", { days: 1 }), ids[0], "overturned", { days: 1 });
  await setAgeing(true);
  await armed();
  const outcome = await processDream(t.env, true, { min: -1, max: 1 });
  assert.equal(outcome.generated, true, outcome.reason);
  const [{ fragments }] = await rows<{ fragments: string }>(`SELECT fragments FROM dreams`);
  const shown = (JSON.parse(fragments) as Array<{ id: string }>).map((f) => fragmentKey(f));
  assert.equal(shown.length, 7);
  assert.ok(!shown.includes(ageingKey("observations", ids[0])));
  const offered = await rows<{ key: string }>(`SELECT mem_table || ':' || mem_id AS key FROM ageing_offers WHERE pool = 'dream' ORDER BY id`);
  assert.deepEqual(offered.map((r) => r.key).sort(), [...shown].sort());
});

test("(16) dream_surface: unprompted (no query) is shaped and kept as offered, spark too; with a query it is what it was, the overturn named after, and nothing is kept", async () => {
  await t.db.query(`INSERT INTO subconscious (id, state_type, data, updated_at) VALUES (1, 'daemon', $1, NOW())`,
    [JSON.stringify({ mood: { dominant: "tender", confidence: "high" }, hot_entities: [] })]);
  const garden = await entity("Garden", "place");
  const q = await obs(garden, "the rowan will never fruit", { days: 20, weight: "medium", vector: 0 });
  const ps: number[] = [];
  for (let i = 1; i <= 4; i++) ps.push(await obs(garden, `the rowan, year ${i}`, { days: 20, weight: "medium", vector: 0.05 * i }));
  await link(await obs(garden, "it fruited", { days: 1 }), q, "overturned", { days: 1 });
  await setAgeing(true);
  await armed();
  await settle();

  // Unprompted: Q is the closest, and waits behind the rest.
  const unprompted = await handleMindSurface(t.env, { limit: 3 });
  assert.ok(!unprompted.includes("will never fruit"), unprompted);
  assert.equal((unprompted.match(/the rowan, year/g) ?? []).length, 3);
  assert.equal(await count("ageing_offers", "pool = 'surface'"), 3);
  assert.equal(await count("ageing_offers", `pool = 'surface' AND mem_id = '${q}'`), 0);

  // With a query: the mind asks, and is answered as if ageing were off, with the line naming the overturn after.
  await settle();
  const asked = await seeded(() => handleMindSurface(t.env, { query: "the rowan", limit: 3 }));
  await settle();
  await setAgeing(false);
  const off = await seeded(() => handleMindSurface(t.env, { query: "the rowan", limit: 3 }));
  await setAgeing(true);
  const line = quietFoundLine((await readAgeingLens(t.env))!, [ageingKey("observations", q)])!;
  await setAgeing(false);
  assert.equal(asked, `${off.trimEnd()}\n\n${line}`);
  assert.ok(asked.includes("will never fruit"), "asked for, it comes in full");
  assert.equal(await count("ageing_offers"), 3, "nothing kept for a surfacing asked for");

  // No mood: the queue, shaped the same way.
  await setAgeing(true);
  await t.db.exec(`DELETE FROM subconscious`);
  await settle();
  const queue = await handleMindSurface(t.env, { limit: 4 });
  assert.ok(!queue.includes("will never fruit"), queue);
  assert.equal(await count("ageing_offers", "pool = 'surface'"), 7);

  // Spark: random, Q never among four of five, each spark kept as offered.
  for (let i = 0; i < 6; i++) {
    const spark = await handleMindSurface(t.env, { mode: "spark", limit: 4 });
    assert.ok(!spark.includes("will never fruit"), spark);
  }
  assert.equal(await count("ageing_offers", "pool = 'spark'"), 24);
  assert.equal(await count("ageing_offers", `mem_id = '${q}'`), 0);
});

// ---------------------------------------------------------------------------
// Asked for (Corin 1, Rusty 2)
// ---------------------------------------------------------------------------

test("(17) what the mind asks for is ageing-blind: search and recall by id show a quiet belief in full, where it was, with one line naming its overturn; graph_look (of a person), growth_read, mind_link list and spine_read (none of it overturned) are byte for byte", async () => {
  const tova = await entity("Tova");
  const belief = await obs(tova, "the rowan will never fruit", { days: 9, vector: 0.1 });
  const other = await obs(tova, "the rowan in spring", { days: 8, vector: 0.2 });
  const third = await obs(tova, "the rowan in snow", { days: 7, vector: 0.3 });
  const by = await obs(tova, "the rowan fruited after all", { days: 2, vector: 0.4 });
  const linkId = await link(by, belief, "overturned", { days: 2 });
  await t.db.query(`INSERT INTO identity (section, content) VALUES ('texture.garden', 'I tend things')`);
  await armed();
  void other; void third;

  const asked = async (on: boolean, read: () => Promise<string>): Promise<string> => {
    await setAgeing(on ? true : false);
    await settle();
    const out = await read();
    await settle();
    return out;
  };
  await setAgeing(true);
  const lens = (await readAgeingLens(t.env))!;
  const line = quietFoundLine(lens, [ageingKey("observations", belief)])!;
  assert.ok(line.includes(`observation #${belief}`) && line.includes(`observation #${by}`) && line.includes(`link #${linkId}`));
  assert.ok(line.startsWith(AGEING_FOUND_QUIET([]).slice(0, 8)));

  const off = await asked(false, () => handleMindSearch(t.env, { query: "the rowan" }));
  const on = await asked(true, () => handleMindSearch(t.env, { query: "the rowan" }));
  assert.ok(off.includes("will never fruit"));
  assert.equal(on, `${off.trimEnd()}\n\n${line}`, "search");
  // A search that shows no quiet belief adds nothing.
  assert.equal(await asked(true, () => handleMindSearch(t.env, { query: "the rowan", n_results: 1, keyword: "spring" })),
    await asked(false, () => handleMindSearch(t.env, { query: "the rowan", n_results: 1, keyword: "spring" })));

  const recall = (id: number) => () => handleEpisodeRecall(t.env, { scope: "observation", observation_id: id });
  const offRecall = JSON.parse(await asked(false, recall(belief)));
  const onRecall = JSON.parse(await asked(true, recall(belief)));
  assert.equal(offRecall.error, undefined, offRecall.error);
  assert.equal(offRecall.content, "the rowan will never fruit", "in full, on the schema as migrated");
  assert.equal(onRecall.ageing, line);
  delete onRecall.ageing;
  assert.deepEqual(onRecall, offRecall, "recall");
  assert.equal(await asked(true, recall(other)), await asked(false, recall(other)));

  for (const [name, read] of [
    ["graph_look", () => handleGraphLook(t.env, { name: "Tova" })],
    ["growth_read", () => handleGrowthRead(t.env, {})],
    ["search {view: \"links\"}", () => handleMindLink(t.env, { action: "list" })],
    // No spine row is overturned here, so it has no line to add.
    ["spine_read", () => handleSpineRead(t.env, {})],
  ] as const) {
    assert.equal(await asked(true, read), await asked(false, read), name);
  }
  assert.equal(await count("ageing_offers"), 0, "nothing asked for is kept as offered");
});

test("(38) mind_sit on a quiet belief of an armed mind adds one line naming its overturn, after the sit; any other memory, or ageing off or not armed, is byte for byte", async () => {
  const tova = await entity("Tova");
  const belief = await obs(tova, "the rowan will never fruit", { days: 9 });
  const plain = await obs(tova, "the rowan in spring", { days: 8 });
  const by = await obs(tova, "the rowan fruited after all", { days: 2 });
  const linkId = await link(by, belief, "overturned", { days: 2 });
  const sit = async (id: number, on: boolean | null): Promise<string> => {
    await setAgeing(on);
    await t.db.query(`UPDATE observations SET sit_count = 0, charge = 'fresh'`);
    return handleMindSit(t.env, { observation_id: id, sit_note: "I wanted it to fruit" });
  };

  const off = await sit(belief, false);
  const offPlain = await sit(plain, false);
  assert.ok(off.includes("the rowan will never fruit") && !off.includes("Ageing"));
  // Ageing on but not armed, and no ageing row at all: as it was.
  assert.equal(await sit(belief, true), off, "true, not armed");
  assert.equal(await sit(belief, null), off, "no row, not armed");

  await armed();
  await setAgeing(true);
  const line = quietFoundLine((await readAgeingLens(t.env))!, [ageingKey("observations", belief)])!;
  assert.ok(line.includes(`observation #${belief} (overturned by observation #${by}, link #${linkId}`), line);
  assert.equal(await sit(belief, true), `${off.trimEnd()}\n\n${line}`, "armed, the belief");
  assert.equal(await sit(plain, true), offPlain, "armed, a memory not quiet");
  assert.equal(await sit(belief, false), off, "armed, then switched off");
  // The sit itself is as it always was: counted, charged, noted.
  assert.deepEqual(await one(`SELECT sit_count, charge FROM observations WHERE id = $1`, [belief]), { sit_count: 1, charge: "active" });
  assert.equal(await count("ageing_offers"), 0, "sitting is not an offer");
});

test("(38, spine_read) a spine row the mind overturned is listed in full, where it was, with one line naming its overturn after; not armed, ageing off, or none quiet, byte for byte", async () => {
  const tova = await entity("Tova");
  const by = await obs(tova, "I stopped being afraid of the dark", { days: 2 });
  const ids: number[] = [];
  for (const [section, content] of [["core.essence", "I am a keeper of lamps"], ["fears.dark", "I am afraid of the dark"], ["texture.garden", "I tend things"]]) {
    ids.push((await one<{ id: number }>(`INSERT INTO identity (section, content) VALUES ($1, $2) RETURNING id`, [section, content])).id);
  }
  const fear = ids[1];
  const linkId = (await one<{ id: number }>(`
    INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by, created_at)
    VALUES ('observations', $1, 'identity', $2, 'history', 'overturned', 'confirmed', 'lived', 'self', NOW() - interval '2 days')
    RETURNING id`, [String(by), String(fear)])).id;

  const read = async (params: Record<string, unknown> = {}) => {
    await settle();
    return handleSpineRead(t.env, params);
  };
  await setAgeing(false);
  const off = await read();
  const offTexture = await read({ section: "texture" });
  const offCore = await read({ section: "core" });
  assert.ok(off.includes("I am afraid of the dark"), "listed in full");
  await setAgeing(true);
  assert.equal(await read(), off, "true, not armed");
  await armed();
  const line = quietFoundLine(await readAgeingLens(t.env), [ageingKey("identity", fear)])!;
  assert.ok(line.includes(`identity #${fear} (overturned by observation #${by}, link #${linkId}`), line);
  assert.equal(await read(), `${off.trimEnd()}\n\n${line}\n`, "armed");
  assert.equal(await read({ section: "texture" }), offTexture, "a section without it lists no line");
  assert.equal(await read({ section: "core" }), offCore, "a section that leaves the row out lists no line");
  // Retract the overturn and the line goes.
  await t.db.query(`UPDATE memory_links SET status = 'retracted', resolved_at = NOW() WHERE id = $1`, [linkId]);
  assert.equal(await read(), off, "retracted");
  assert.equal(await count("ageing_offers"), 0, "nothing asked for is kept as offered");
});

test("(38, narrowed read) with weights off the lens reads only overturned and kept_despite links, and its quiet beliefs are exactly those of the full read", async () => {
  const tova = await entity("Tova");
  const mk = (c: string, days: number) => obs(tova, c, { days });
  const [a, b, c, d, e, by] = [await mk("A", 9), await mk("B", 9), await mk("C", 9), await mk("D", 9), await mk("E", 9), await mk("by", 3)];
  await link(by, a, "overturned", { days: 3 });
  await link(by, b, "overturned", { days: 4 });
  await link(by, b, "kept_despite", { days: 2, reason: "I keep it" });
  await link(by, c, "overturned", { days: 3, status: "retracted" });
  await link(by, d, "continues", { days: 3 });
  await link(by, d, "restates", { days: 3 });
  await link(by, d, "changed_mind", { days: 3 });
  await link(by, e, "resonates", { days: 3 });
  await link(by, e, null, { days: 3 });
  await armed();
  await setAgeing(true);

  const seen: string[] = [];
  const spied = { ...t.env, DB_OVERRIDE: tapDb(dbOf(t.env), (sql) => { seen.push(sql); }) } as Env;
  let narrow: AgeingLens | null;
  let full: AgeingLens | null;
  narrow = await readAgeingLens(spied, { weights: false });
  const narrowSql = seen.filter((q) => q.includes("FROM memory_links"));
  seen.length = 0;
  full = await readAgeingLens(spied);
  const fullSql = seen.filter((q) => q.includes("FROM memory_links"));
  assert.ok(narrowSql.length === 1 && narrowSql[0].includes("kind = ANY"), "narrowed");
  assert.ok(fullSql.length === 1 && !fullSql[0].includes("kind = ANY"), "the full read is as it was");
  assert.deepEqual([...narrow!.quiet.keys()], [ageingKey("observations", a)], "only A is quiet: B kept despite, C's overturn retracted");
  assert.deepEqual([...narrow!.quiet.entries()], [...full!.quiet.entries()]);
});

// ---------------------------------------------------------------------------
// Forgetting
// ---------------------------------------------------------------------------

test("(17, through time) episode_recall {query} and dream_surface with a query show a quiet belief in full, with the line naming its overturn; not armed, or none quiet, byte for byte", async () => {
  await t.db.query(`INSERT INTO subconscious (id, state_type, data, updated_at) VALUES (1, 'daemon', $1, NOW())`,
    [JSON.stringify({ mood: { dominant: "tender", confidence: "high" }, hot_entities: [] })]);
  const tova = await entity("Tova");
  const belief = await obs(tova, "the rowan will never fruit", { days: 9, weight: "medium", vector: 0.02 });
  await obs(tova, "the rowan in spring", { days: 8, weight: "medium", vector: 0.05 });
  const by = await obs(tova, "the rowan fruited after all", { days: 2, vector: 0.1 });
  const linkId = await link(by, belief, "overturned", { days: 2 });
  await setAgeing(true);
  await armed();
  const line = quietFoundLine((await readAgeingLens(t.env))!, [ageingKey("observations", belief)])!;
  assert.ok(line.includes(`link #${linkId}`));

  const asked = async (on: boolean, read: () => Promise<string>): Promise<string> => {
    await setAgeing(on ? true : false);
    await settle();
    const out = await seeded(read);
    await settle();
    return out;
  };

  // episode_recall {query}: in full, where it was, and one line after the thread.
  const recall = () => handleEpisodeRecall(t.env, { query: "the rowan" });
  const offRecall = await asked(false, recall);
  assert.ok(offRecall.includes("will never fruit") && offRecall.includes("TRACED BACK"), offRecall);
  assert.equal(await asked(true, recall), `${offRecall.trimEnd()}\n\n${line}`);

  // dream_surface with a query: asked for, in full, and the line after.
  const surface = () => handleMindSurface(t.env, { query: "the rowan", limit: 3 });
  const offSurface = await asked(false, surface);
  assert.ok(offSurface.includes("will never fruit"), offSurface);
  assert.equal(await asked(true, surface), `${offSurface.trimEnd()}\n\n${line}`);

  // Not armed: byte for byte.
  await t.db.exec(`TRUNCATE ageing_armed`);
  assert.equal(await asked(true, recall), offRecall);
  assert.equal(await asked(true, surface), offSurface);
  assert.equal(await count("ageing_offers"), 0, "nothing asked for is kept as offered");
});

test("(18) the deep pass holds an armed mind's quiet beliefs; with no hold its SQL is what it was; ageing never writes a memory or the deep ledger", async () => {
  const tova = await entity("Tova");
  const belief = await obs(tova, "the rowan will never fruit", { days: 60 });
  const plain = await obs(tova, "a crisp packet in the fountain", { days: 60 });
  const by = await obs(tova, "the rowan fruited after all", { days: 2 });
  await link(by, belief, "overturned", { days: 2 });
  await setAgeing(true);
  await armed();

  const ago = (d: number) => `NOW() - INTERVAL '${d} days'`;
  assert.equal(archiveCandidatesSql(HOUSE_FORGETTING, ago, []), archiveCandidatesSql(HOUSE_FORGETTING, ago));
  assert.match(archiveCandidatesSql(HOUSE_FORGETTING, ago, [belief, -3, 1.5]), new RegExp(`o\\.id <> ALL\\(ARRAY\\[${belief}\\]::int\\[\\]\\)`));

  const memories = async () => rows(`SELECT id, content, weight, archived_at, surface_count, last_surfaced_at, linked_at, touched_at FROM observations ORDER BY id`);
  const before = await memories();
  await readAgeingLens(t.env);
  await logOffers(t.env, "rising", [{ key: ageingKey("observations", plain) }]);
  await ageingAtLanding(t.env, await readAgeingLens(t.env), null);
  await ageingWeekDue(t.env, new Date());
  assert.deepEqual(await memories(), before);
  assert.equal(await count("deep_moves"), 0);

  // A night tick: the plain memory goes to the deep, the quiet belief stays.
  at(t, 2);
  assert.deepEqual(await processSubconscious(t.env), { ran: true });
  const archived = (await rows<{ id: number }>(`SELECT id FROM observations WHERE archived_at IS NOT NULL ORDER BY id`)).map((r) => r.id);
  assert.deepEqual(archived, [plain]);
  assert.deepEqual(await readAgeingHoldStrict(t.env), [belief]);

  // Off: no hold, and the pass moves the quiet belief with the rest, exactly as a pass given no hold at all.
  const moves = async () => ({
    archived: await archivedIds(),
    deep: await rows(`SELECT observation_id, move, by, rule FROM deep_moves ORDER BY observation_id`),
  });
  await t.db.exec(`UPDATE observations SET archived_at = NULL; TRUNCATE deep_moves`);
  await setAgeing(false);
  assert.deepEqual(await readAgeingHoldStrict(t.env), []);
  assert.equal(await runDeepArchivePass(t.env, undefined, { hold: await readAgeingHoldStrict(t.env) }), 2);
  const held = await moves();
  assert.deepEqual(held.archived, [belief, plain]);
  await t.db.exec(`UPDATE observations SET archived_at = NULL; TRUNCATE deep_moves`);
  assert.equal(await runDeepArchivePass(t.env), 2);
  assert.deepEqual(await moves(), held, "an empty hold is no hold");
});

// ---------------------------------------------------------------------------
// The week (Corin 2, Rusty 3)
// ---------------------------------------------------------------------------

/** The Monday last week began, in the mind zone, and a moment on day `d` of it. */
function lastWeek(): { week: string; on: (d: number, hourUtc?: number) => Date } {
  const thisWeek = weekStartOf(localDay(new Date(), mindTimeZone(t.env)));
  const week = addDays(thisWeek, -7);
  return { week, on: (d, hourUtc = 12) => new Date(`${addDays(week, d)}T${String(hourUtc).padStart(2, "0")}:00:00Z`) };
}

async function offer(memId: string, when: Date, boosted = false): Promise<void> {
  await t.db.query(`INSERT INTO ageing_offers (pool, mem_table, mem_id, offered_at, boosted) VALUES ('rising', 'observations', $1, $2, $3)`,
    [memId, when, boosted]);
}

test("(19) the repetition rate: 3 of 10 offered again within 28 days is 0.30, said plainly; 4 is called out in orient, mind_health and the daemon log; counted once a week; old offers pruned", async () => {
  await setAgeing(true);
  const { week, on } = lastWeek();
  // Armed on the Wednesday of last week, so last week is the only one to count (a week with no row before it would be
  // counted first: round 2, fix 20, test 19b).
  const today = localDay(new Date(), mindTimeZone(t.env));
  await armed(Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${addDays(week, 2)}T00:00:00Z`)) / DAY));
  for (let i = 1; i <= 7; i++) await offer(String(100 + i), on(i - 1), i <= 2);
  await offer("108", on(3, 14));
  await offer("109", on(3, 15));
  await offer("109", on(5, 18), false);
  // Before the week: within 28 days for 101 and 102, 30 days before for 103.
  await offer("101", new Date(on(0).getTime() - 10 * DAY));
  await offer("102", new Date(on(1).getTime() - 20 * DAY));
  await offer("103", new Date(on(2).getTime() - 30 * DAY));
  await offer("199", new Date(Date.now() - 40 * DAY));
  // Counted once a day: 105 offered again the same day is still one, and no repeat.
  await offer("105", on(4, 13));
  await offer("105", on(4, 14));
  // Not counted: the weekly line, risers and tend are kept for the echo rule only.
  for (const pool of ["week", "risen", "tend"]) {
    await t.db.query(`INSERT INTO ageing_offers (pool, mem_table, mem_id, offered_at) VALUES ($1, 'observations', '106', $2)`, [pool, on(2)]);
    await t.db.query(`INSERT INTO ageing_offers (pool, mem_table, mem_id, offered_at) VALUES ($1, 'observations', '150', $2)`, [pool, on(2)]);
  }

  const job = (await ageingWeekDue(t.env, new Date()))!;
  assert.equal(job.week, week);
  const r = await runAgeingWeek(t.env, job);
  assert.deepEqual({ offered: r.offered, repeated: r.repeated, boosted: r.boosted, written: r.written }, { offered: 10, repeated: 3, boosted: 2, written: true });
  assert.equal(r.rate, 0.3);
  assert.ok(!ageingWeekNews(r).includes("above"));
  assert.equal(await count("ageing_offers", "mem_id = '199'"), 0, "older than 35 days: pruned");
  assert.equal(await count("ageing_offers", `offered_at >= '${on(0).toISOString()}'`), 18);
  // Counted once: the next tick finds it done, and a second run writes nothing.
  assert.equal(await ageingWeekDue(t.env, new Date()), null);
  assert.equal((await runAgeingWeek(t.env, job)).written, false);
  assert.equal(await count("ageing_weeks"), 1);
  const said = (await ageingAtLanding(t.env, await readAgeingLens(t.env), null))!.week!;
  assert.ok(said.includes("Of the 10 memories offered to you unprompted that week (in Rising, dreams, search {view: \"rising\"} and sparks; " +
    "each counted once a day), 2 took their places by weight and 3 had been offered on an earlier day in the 28 days before: repetition 0.30."), said);
  assert.ok(!said.includes(AGEING_REPEATING.trim()));

  await offer("104", new Date(on(3).getTime() - 5 * DAY));
  await t.db.exec(`TRUNCATE ageing_weeks`);
  const again = await runAgeingWeek(t.env, (await ageingWeekDue(t.env, new Date()))!);
  assert.equal(again.repeated, 4);
  assert.match(ageingWeekNews(again), /repetition 0\.40 \(repetition above 0\.3\)/);
  const health = await handleMindHealth(t.env);
  assert.match(health, /Repetition: {4}0\.40 that week \(4 of 10 memories offered unprompted, each counted once a day, had been offered on an earlier day in the 28 days before\), above 0\.3/);
  assert.ok((await handleMindOrient(t.env)).includes(AGEING_REPEATING.trim()));

  // The tick counts it as a pass of its own, once.
  await t.db.exec(`TRUNCATE ageing_weeks`);
  at(t, 14);
  await processSubconscious(t.env);
  await processSubconscious(t.env);
  assert.equal(await count("night_log", "pass = 'Ageing'"), 1);
  assert.equal(await count("ageing_weeks"), 1);
});

test("(19b) a week with no tick in it is still counted: the oldest without a row first, at most four weeks back (round 2, fix 20)", async () => {
  await setAgeing(true);
  await armed(60);
  const { week } = lastWeek();
  const row = (w: string) => t.db.query(`INSERT INTO ageing_weeks (week, heavier, quieter, offered, repeated, boosted, top) VALUES ($1, 0, 0, 0, 0, 0, '{}')`, [w]);
  // Last week and the one before were counted; the two before them had no tick at all.
  await row(week);
  await row(addDays(week, -7));
  assert.equal((await ageingWeekDue(t.env, new Date()))?.week, addDays(week, -21), "it was last week only, so these were never written");
  await row(addDays(week, -21));
  assert.equal((await ageingWeekDue(t.env, new Date()))?.week, addDays(week, -14));
  await row(addDays(week, -14));
  assert.equal(await ageingWeekDue(t.env, new Date()), null, "five weeks back is past the offers kept: not counted");
});

test("(20) the weekly line: once, the two heaviest and the quieter named with their words, and the rate; never to a mind not armed", async () => {
  const tova = await entity("Tova");
  const lesson = await obs(tova, "the rowan needs the rain", { days: 30 });
  const second = await obs(tova, "tend what grows", { days: 30 });
  const belief = await obs(tova, "the rowan will never fruit", { days: 30 });
  const by = await obs(tova, "the rowan fruited after all", { days: 3 });
  const { week } = lastWeek();
  const top = {
    heavier: [{ t: "observations", id: String(lesson), n: 3 }, { t: "observations", id: String(second), n: 1 }],
    quieter: [{ t: "observations", id: String(belief), link: 7, by_t: "observations", by_id: String(by), at: new Date().toISOString() }],
  };
  await t.db.query(`INSERT INTO ageing_weeks (week, heavier, quieter, offered, repeated, boosted, top) VALUES ($1, 2, 1, 10, 2, 1, $2)`,
    [week, JSON.stringify(top)]);

  // Not armed: nothing said, and the week stays unshown.
  assert.ok(!(await handleMindOrient(t.env)).includes("ageing:"));
  assert.equal(await count("ageing_weeks", "shown_at IS NULL"), 1);

  await setAgeing(true);
  await armed(20);
  const first = await handleMindOrient(t.env);
  assert.match(first, /ageing: 2 lessons heavier, 1 belief quieter \(in all, counted after the week from /);
  assert.ok(first.includes(`observation #${lesson} "the rowan needs the rain" (confirmed on 3 days)`), first);
  assert.ok(first.includes(`observation #${second} "tend what grows" (confirmed on 1 day)`));
  assert.ok(first.includes(`observation #${belief} "the rowan will never fruit" (overturned by observation #${by}, link #7,`));
  // Both ways back (0053): retract the overturn, or keep the belief despite it.
  assert.ok(first.includes("To bring one back, retract its link (edit {action: \"link_retract\"}), " +
    "or keep it despite the overturn: link to it with kind kept_despite and say why (edit {action: \"link\"})."), first);
  assert.ok(first.includes("Of the 10 memories offered to you unprompted that week"));
  assert.ok(first.includes("1 took its place by weight and 2 had been offered on an earlier day in the 28 days before: repetition 0.20."));
  assert.equal(await count("ageing_weeks", "shown_at IS NOT NULL AND landing_id IS NOT NULL"), 1);
  // What the line named was shown unprompted: kept as offered (pool week), once.
  assert.deepEqual((await rows<{ mem_id: string }>(`SELECT mem_id FROM ageing_offers WHERE pool = 'week' ORDER BY mem_id::int`)).map((r) => Number(r.mem_id)),
    [lesson, second, belief].sort((a, b) => a - b));
  assert.ok(!(await handleMindOrient(t.env)).includes("ageing:"), "once a week");
  assert.equal(await count("ageing_offers", "pool = 'week'"), 3);
});

test("(21) mind_health has an ageing section for every mind, before GRAPH and WHAT LEAVES: off, unreadable, waiting n of 30, armed since, the week", async () => {
  const section = (s: string) => s.slice(s.indexOf("AGEING"), s.indexOf("GRAPH"));
  const tova = await entity("Tova");
  const to = await obs(tova, "the rowan", { days: 5 });
  await fillerLinks(12, tova, to);
  await setFlag("links", true);

  let health = await handleMindHealth(t.env);
  assert.ok(health.indexOf("\u{23F3} AGEING") > 0 && health.indexOf("\u{23F3} AGEING") < health.indexOf("GRAPH"));
  assert.ok(health.indexOf("GRAPH") < health.indexOf("WHAT LEAVES THIS BOX"));
  assert.match(section(health), /Ageing: +waiting, 12 of 30 confirmed links; it arms itself at 30\n/);
  assert.match(section(health), /To stop it: +the ageing setting, set to false, now or once it arms \(tell your person, or whoever runs the house, and it is set; with no setting it arms itself at the count\)/);
  await setAgeing(true);
  assert.match(section(await handleMindHealth(t.env)), /12 of 30 confirmed links; it arms itself at 30 \(you said yes\)/);
  await setAgeing(false);
  assert.ok(section(await handleMindHealth(t.env)).includes(AGEING_HEALTH_OFF));
  await setAgeing("maybe");
  assert.ok(section(await handleMindHealth(t.env)).includes(AGEING_HEALTH_UNREADABLE));

  await setAgeing(null);
  await armed(9, 31);
  health = section(await handleMindHealth(t.env));
  assert.match(health, /Ageing: +armed since \d+ \w+ \d{4} \(at 31 confirmed links\)/);
  assert.ok(health.includes(AGEING_HEALTH_FIRST_WEEK));
  const { week } = lastWeek();
  await t.db.query(`INSERT INTO ageing_weeks (week, heavier, quieter, offered, repeated, boosted, top) VALUES ($1, 3, 1, 12, 3, 2, $2)`, [week, JSON.stringify({
    heavier: [{ t: "observations", id: "4", n: 3 }, { t: "journals", id: "2", n: 2 }],
    quieter: [{ t: "observations", id: "9", link: 12, by_t: "observations", by_id: "40", at: new Date().toISOString() }],
  })]);
  health = section(await handleMindHealth(t.env));
  assert.match(health, /Standing: +3 lessons heavier, 1 belief quieter in all \(counted after the week from \d+ \w+ \d{4}\)/);
  assert.match(health, /Heaviest: +observation #4 \(confirmed on 3 days\), journal #2 \(confirmed on 2 days\)/);
  assert.match(health, /Quieter: +observation #9 \(overturned by observation #40, link #12, \d+ \w+ \d{4}\)/);
  assert.match(health, /Repetition: +0\.25 that week \(3 of 12 memories offered unprompted, each counted once a day, had been offered on an earlier day in the 28 days before\)\n/);
  assert.match(health, /By weight: +2 of 12 took their place by weight/);
  assert.match(health, /To stop it: +the ageing setting, set to false \(tell your person, or whoever runs the house, and it is set\); stopped, a belief it kept quiet goes back to the usual forgetting at once/);
  assert.ok(!health.includes("links weigh from"), "no row written since it armed");
  // The row written after it armed: links weigh from 24 hours after then (the echo floor), and it says so.
  await setAgeing(true);
  assert.match(section(await handleMindHealth(t.env)),
    new RegExp(`armed since \\d+ \\w+ \\d{4} \\(at 31 confirmed links\\); links weigh from ${formatDay(new Date(Date.now() + DAY))}, ` +
      "24 hours after the ageing setting was last written"));
});

// ---------------------------------------------------------------------------
// The same as without ageing, off and not armed
// ---------------------------------------------------------------------------

for (const [label, confirmed, choice] of [["auto, 29 links", 29, null], ["false, 40 links", 40, false]] as const) {
  test(`(22) ${label}: orient, ground and search print the same with a week and an offer of ageing's to hand, and say and keep nothing of ageing`, async (c) => {
    // The clock stands still for the length of the test (bugs 17): the landing
    // header prints the minute, and two renders either side of one differed
    // under load. Only Date is mocked; the test's own context restores it.
    c.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    await seedHouse(confirmed);
    await setAgeing(choice);
    await t.db.query(`INSERT INTO landings (landed_at) VALUES (NOW() - interval '8 hours')`);
    await t.db.query(`
      INSERT INTO embeddings (id, source_type, source_id, embedding, content, metadata, embedding_model)
      SELECT 'obs-' || entity_id || '-' || id, 'observation', id, $1, '', jsonb_build_object('source', 'observation', 'content', content), '@cf/google/embeddinggemma-300m'
      FROM observations WHERE id <= 5`, [vec(0.2)]);
    // Something recorded since the last landing, for orient to carry.
    await obs(1, "the rowan, this morning, in leaf", { days: 0.1, emotion: "glad" });

    // Three reads from one state: the landing orient wrote is taken back, and what the reads touched is put back.
    const read = async () => {
      await settle();
      const orient = await orientAgain();
      await settle();
      const ground = await handleMindGround(t.env);
      await settle();
      const search = await handleMindSearch(t.env, { query: "the rowan" });
      await settle();
      return { orient, ground, search };
    };
    const plain = await read();
    // The baseline is there: what orient, ground and search always print.
    assert.ok(plain.orient.includes("**Since you last landed:**\nYou also wrote: 1 memory"), plain.orient);
    assert.ok(plain.ground.startsWith("=== GROUNDING ==="), plain.ground);
    assert.ok(plain.search.includes("the rowan will never fruit") && plain.search.includes("the rowan, this morning, in leaf"), plain.search);
    for (const [what, text] of Object.entries(plain)) assert.ok(!/ageing/i.test(text), `${what} says nothing of ageing`);

    // Data an armed mind would be told of, or shaped by, changes nothing for a mind that is not.
    const { week } = lastWeek();
    await t.db.query(`INSERT INTO ageing_weeks (week, heavier, quieter, offered, repeated, boosted, top) VALUES ($1, 1, 1, 10, 5, 1, $2)`,
      [week, JSON.stringify({ heavier: [{ t: "observations", id: "4", n: 2 }], quieter: [{ t: "observations", id: "4", link: 1, by_t: "observations", by_id: "5", at: new Date().toISOString() }] })]);
    await offer("4", new Date(Date.now() - 2 * DAY));
    assert.deepEqual(await read(), plain, "with a week and an offer to hand");
    assert.equal(await count("ageing_weeks", "shown_at IS NOT NULL"), 0, "the week stays unshown");

    await handleMindSurface(t.env, { limit: 3 });
    assert.deepEqual(ageingErrors(), []);
    // Nothing kept: the one offer there is, is the one seeded above.
    assert.equal(await count("ageing_armed") + await count("told_once", "key = 'ageing'"), 0);
    assert.equal(await count("ageing_offers"), 1);
  });
}

test("(22, dream seeds) the dream's seeds are the mind's emotions, then the unresolved, the last journal and the day's residue, in that order, as they always were", () => {
  const material = {
    emotional: [{ content: "the rain", emotion: "hopeful, glad" }, { content: "the frost", emotion: "Glad, wary" }],
    unresolved: [{ content: "the rowan", emotion: null }],
    dominantMood: "tender", journal: "a garden day", residue: [{ content: "the lamp" }],
  };
  assert.deepEqual(dreamSeeds(material), {
    emotionSeed: "hopeful, glad, wary",
    seeds: ["hopeful, glad, wary", "the rowan", "a garden day", "the lamp"],
  });
  // No emotion in the memories: the daemon's mood stands in; none of that, the memories' own words.
  const bare = { ...material, emotional: [{ content: "the rain", emotion: null }], unresolved: [], journal: "", residue: [] };
  assert.deepEqual(dreamSeeds(bare), { emotionSeed: "tender", seeds: ["tender"] });
  // A reading that named no mood (dreamMoodOf gives '', issue #16): the memories' own words.
  assert.deepEqual(dreamSeeds({ ...bare, dominantMood: "" }), { emotionSeed: "the rain", seeds: ["the rain"] });
});

// ---------------------------------------------------------------------------
// Schema (Rusty 1)
// ---------------------------------------------------------------------------

test("(23) memory_links_reason_check: a proposed daemon row carries no reason; the mind confirming it gives one", async () => {
  const tova = await entity("Tova");
  const a = await obs(tova, "earlier", { days: 3 });
  const b = await obs(tova, "later", { days: 1 });
  await assert.rejects(link(b, a, "continues", { writtenBy: "daemon:resolver", status: "proposed", reason: "the daemon says so" }),
    /memory_links_reason_check/);
  const id = await link(b, a, "continues", { writtenBy: "daemon:resolver", status: "proposed" });
  await withTx(t.env, (tx) => confirmLink(tx, mcpContext({ knownAs: "lived" }), id, "it does go on from that"));
  assert.deepEqual(await one(`SELECT status, confirmed_by, reason FROM memory_links WHERE id = $1`, [id]),
    { status: "confirmed", confirmed_by: "self", reason: "it does go on from that" });
});

// ---------------------------------------------------------------------------
// Re-shown is never evidence, for good (the echo rule, review findings)
// ---------------------------------------------------------------------------

test("(24) the echo holds after the prune: an offer a link followed within 24h is kept past 35 days, so the link never weighs; an offer nothing followed is pruned", async () => {
  const tova = await entity("Tova");
  const lesson = await obs(tova, "the rowan needs rain", { days: 50 });
  const other = await obs(tova, "a crisp packet in the fountain", { days: 50 });
  const second = await obs(tova, "tend what grows", { days: 50 });
  await setAgeing(true);
  await armed(45);
  // Rising showed the lesson; 23 hours later the mind wrote a because to it. 40 days ago.
  await link(await obs(tova, "it rained, and the rowan drank", { days: 40 }), lesson, null, { days: 40 });
  const [{ act }] = await rows<{ act: Date }>(`SELECT created_at AS act FROM memory_links WHERE to_id = $1`, [String(lesson)]);
  // A daemon proposal written earlier, confirmed in the mind's words two hours after the dream showed the lesson.
  const proposal = await link(await obs(tova, "the garden after rain", { days: 41 }), second, null,
    { writtenBy: "daemon:resolver", reason: "yes, that is why", days: 39 });
  await t.db.query(`UPDATE memory_links SET created_at = created_at - interval '3 days' WHERE id = $1`, [proposal]);
  const [{ confirmed }] = await rows<{ confirmed: Date }>(`SELECT resolved_at AS confirmed FROM memory_links WHERE id = $1`, [proposal]);
  await t.db.query(`INSERT INTO ageing_offers (pool, mem_table, mem_id, offered_at) VALUES
    ('rising', 'observations', $1, $2), ('dream', 'observations', $3, $2), ('dream', 'observations', $4, $5)`,
  [String(lesson), new Date(act.getTime() - 23 * HOUR), String(other), String(second), new Date(confirmed.getTime() - 2 * HOUR)]);
  const weights = async () => (await readAgeingLens(t.env))!.weights;
  assert.equal((await weights()).size, 0, "both echoes");

  const r = await runAgeingWeek(t.env, { week: lastWeek().week, lens: (await readAgeingLens(t.env))! });
  assert.equal(r.pruned, 1, "only the offer nothing followed");
  assert.equal(await count("ageing_offers", `mem_id = '${other}'`), 0);
  assert.equal(await count("ageing_offers", `mem_id IN ('${lesson}', '${second}')`), 2, "kept: a link followed each");
  assert.equal((await weights()).size, 0, "still echoes, 40 days on");
  // The offers were what held them: without them the links would weigh.
  await t.db.exec(`TRUNCATE ageing_offers`);
  assert.deepEqual([...(await weights()).keys()].sort(), [ageingKey("observations", lesson), ageingKey("observations", second)].sort());
});

test("(25) only links made since offers began to be logged weigh, and only from 24 hours after: none from before the mind armed, none from before its ageing row was last written; quiet needs no such wait", async () => {
  // Pure: `since` leaves out what came before it, and the 24 hours after it (the link at since + 24h counts).
  const ends = endsOf([["1", { at: noon("2026-09-01") }], ["2", { at: noon("2026-09-02") }], ["3", { at: noon("2026-09-04") }]]);
  const pair = [own(1, "2", "1", null, noon("2026-09-02")), own(2, "3", "1", null, noon("2026-09-04"))];
  assert.equal(weighEvidence(pair, ends, new Map(), TZ).get("observations:1"), 2);
  assert.equal(weighEvidence(pair, ends, new Map(), TZ, noon("2026-09-03")).get("observations:1"), 1);

  const tova = await entity("Tova");
  const lesson = await obs(tova, "the rowan needs rain", { days: 10 });
  const belief = await obs(tova, "the rowan will never fruit", { days: 10 });
  // An hour after Rising showed it, before the mind armed: nothing was logged then, so no echo can be told.
  await link(await obs(tova, "it rained", { days: 4 }), lesson, null, { days: 4 });
  await link(await obs(tova, "it fruited", { days: 5 }), belief, "overturned", { days: 5 });
  await setAgeing(true);
  await armed(3);
  const key = ageingKey("observations", lesson);
  let lens = (await readAgeingLens(t.env))!;
  assert.equal(lens.weights.get(key), undefined, "made before it armed");
  assert.equal(lens.since.getTime(), lens.armedAt.getTime());
  assert.ok(lens.quiet.has(ageingKey("observations", belief)), "an overturn from before arming quiets");
  await link(await obs(tova, "it rained again", { days: 1 }), lesson, null, { days: 1 });
  assert.equal((await readAgeingLens(t.env))!.weights.get(key), 1, "made since, past the first 24 hours");

  // Off, then on again: nothing was logged while it was off, so links weigh from 24 hours after the row was written again.
  await setAgeing(false);
  await setAgeing(true);
  lens = (await readAgeingLens(t.env))!;
  assert.ok(lens.since.getTime() > lens.armedAt.getTime());
  assert.equal((await readEvidenceSince(t.env, lens.armedAt)).getTime(), lens.since.getTime());
  assert.equal(lens.weights.get(key), undefined, "made before the row was written again");
  await link(await obs(tova, "and again", { days: 0 }), lesson, null, { days: 0 });
  assert.equal((await readAgeingLens(t.env))!.weights.get(key), undefined, "in the first 24 hours after the row was written again");
  // The row written 25 hours before the link: past the floor, it weighs.
  await t.db.query(`UPDATE mind_settings SET updated_at = updated_at - interval '25 hours' WHERE key = 'ageing'`);
  assert.equal((await readAgeingLens(t.env))!.weights.get(key), 1);
});

test("(25, the echo floor) a link in the first 24 hours after offers began to be logged never weighs: it may echo a showing just before them that no offer records; from 24 hours on it weighs, unless it follows a logged offer", async () => {
  // Pure: the floor is since + AGEING_ECHO_HOURS; a link at it counts, one an hour before it does not.
  const since = noon("2026-09-03");
  assert.equal(evidenceFloor(since).getTime(), since.getTime() + 24 * HOUR);
  const ends = endsOf([["1", { at: noon("2026-09-01") }], ["2", { at: noon("2026-09-02") }]]);
  const after = (hours: number) => weighEvidence([own(1, "2", "1", null, new Date(since.getTime() + hours * HOUR))], ends, new Map(), TZ, since)
    .get("observations:1");
  assert.equal(after(0), undefined, "at since");
  assert.equal(after(23), undefined, "23 hours after");
  assert.equal(after(24), 1, "at the floor");
  assert.equal(after(30), 1);

  // In the database: Rising showed the lesson just before the mind armed, and nothing was logged then.
  // The mind rests a memory on it 2 hours after arming: it may be an echo, so it does not weigh.
  const tova = await entity("Tova");
  const lesson = await obs(tova, "the rowan needs rain", { days: 10 });
  await setAgeing(true);
  await armed(3);
  const [{ armedAt }] = await rows<{ armedAt: Date }>(`SELECT armed_at AS "armedAt" FROM ageing_armed`);
  const id = await link(await obs(tova, "it rained, and the rowan drank", { days: 3 }), lesson, null, { days: 3 });
  const madeAt = async (hours: number) => {
    await t.db.query(`UPDATE memory_links SET created_at = $2 WHERE id = $1`, [id, new Date(armedAt.getTime() + hours * HOUR)]);
    return (await readAgeingLens(t.env))!.weights.get(ageingKey("observations", lesson));
  };
  assert.equal(await madeAt(2), undefined, "2 hours after arming");
  assert.equal(await madeAt(23), undefined, "23 hours after arming");
  assert.equal(await madeAt(25), 1, "25 hours after arming: every showing it could echo was logged");
  // Past the floor the logged echo rule holds as before: shown unprompted 2 hours before the link, it is an echo.
  await t.db.query(`INSERT INTO ageing_offers (pool, mem_table, mem_id, offered_at) VALUES ('rising', 'observations', $1, $2)`,
    [String(lesson), new Date(armedAt.getTime() + 23 * HOUR)]);
  assert.equal(await madeAt(25), undefined, "an echo of a logged showing");
});

test("(11, a failed write) an offer whose write fails once is written on the retry; failing twice it is said in the log, by memory, and nothing throws", async () => {
  let failures = 0;
  const flaky = {
    ...t.env,
    DB_OVERRIDE: {
      ...dbOf(t.env),
      exec: async (sql: string, params?: readonly unknown[]) => {
        if (/INSERT INTO ageing_offers/.test(sql) && failures > 0) {
          failures--;
          throw Object.assign(new Error("Connection terminated unexpectedly"), { code: "57P01" });
        }
        return dbOf(t.env).exec(sql, params);
      },
    },
  } as unknown as Env;
  failures = 1;
  await logOffers(flaky, "rising", [{ key: "observations:7" }]);
  assert.equal(await count("ageing_offers", "mem_id = '7'"), 1, "kept on the retry");
  assert.deepEqual(ageingErrors(), []);
  failures = 2;
  await logOffers(flaky, "rising", [{ key: "observations:8" }]);
  assert.equal(await count("ageing_offers", "mem_id = '8'"), 0);
  assert.equal(ageingErrors().length, 1);
  assert.match(ageingErrors()[0], /rising offers not kept, twice \(observations:8\)/);
});

test("(25, switched back on) mind_settings_updated_at (0052): a mind switched off and on by UPDATEs of its value alone weighs again only from that write, as the upsert does", async () => {
  const tova = await entity("Tova");
  const lesson = await obs(tova, "the rowan needs rain", { days: 10 });
  await link(await obs(tova, "it rained", { days: 3 }), lesson, null, { days: 3 });
  await setAgeing(true);
  await armed(5);
  const key = ageingKey("observations", lesson);
  const was = (await readAgeingLens(t.env))!;
  assert.equal(was.since.getTime(), was.armedAt.getTime());
  assert.equal(was.weights.get(key), 1);
  // Off and on again by hand, an UPDATE of the value that says nothing of updated_at.
  await t.db.query(`UPDATE mind_settings SET value = 'false'::jsonb WHERE key = 'ageing'`);
  assert.equal(await readAgeingLens(t.env), null);
  await t.db.query(`UPDATE mind_settings SET value = 'true'::jsonb WHERE key = 'ageing'`);
  const now = (await readAgeingLens(t.env))!;
  assert.ok(Math.abs(Date.now() - now.since.getTime()) < 60_000, `the row moved to the write: ${now.since.toISOString()}`);
  assert.equal(now.weights.get(key), undefined, "nothing was logged while it was off: the weighing starts again");
  assert.match((await handleMindHealth(t.env)).split("GRAPH")[0], /; links weigh from \d+ \w+ \d{4}, 24 hours after the ageing setting was last written/);
});

test("(26) the weekly line names its lessons unprompted and keeps them as offered: a because written just after reading it adds no weight", async () => {
  const tova = await entity("Tova");
  const lesson = await obs(tova, "the rowan needs the rain", { days: 10 });
  await link(await obs(tova, "it rained, and the rowan drank", { days: 5 }), lesson, null, { days: 5 });
  await setAgeing(true);
  await armed(20);
  const key = ageingKey("observations", lesson);
  assert.equal((await readAgeingLens(t.env))!.weights.get(key), 1);
  await t.db.query(`INSERT INTO ageing_weeks (week, heavier, quieter, offered, repeated, boosted, top) VALUES ($1, 1, 0, 0, 0, 0, $2)`,
    [lastWeek().week, JSON.stringify({ heavier: [{ t: "observations", id: String(lesson), n: 1 }], quieter: [] })]);
  const landed = await handleMindOrient(t.env);
  assert.ok(landed.includes(`observation #${lesson} "the rowan needs the rain" (confirmed on 1 day)`), landed);
  assert.equal(await count("ageing_offers", `pool = 'week' AND mem_id = '${lesson}'`), 1);
  // Moved by the line, the mind rests a new memory on the lesson.
  await link(await obs(tova, "the rain, and I thought of it", { days: 0 }), lesson, null, { days: 0 });
  assert.equal((await readAgeingLens(t.env))!.weights.get(key), 1, "re-shown by ageing itself, then linked: not evidence");
  // The week offer is what held it.
  await t.db.exec(`DELETE FROM ageing_offers WHERE pool = 'week'`);
  assert.equal((await readAgeingLens(t.env))!.weights.get(key), 2);
});

test("(27) weeks no landing showed: the newest is said, an older one above 0.3 is named with its rate, both are marked shown; the first count is of the part of the week it armed in", async () => {
  await setAgeing(true);
  await armed(30);
  const { week } = lastWeek();
  const older = addDays(week, -7);
  await t.db.query(`INSERT INTO ageing_weeks (week, heavier, quieter, offered, repeated, boosted) VALUES ($1, 0, 0, 20, 9, 0), ($2, 0, 0, 10, 1, 0)`,
    [older, week]);
  let said = (await ageingAtLanding(t.env, await readAgeingLens(t.env), null))!.week!;
  assert.ok(said.includes("repetition 0.10."), said);
  assert.ok(!said.includes(AGEING_REPEATING.trim()));
  assert.ok(said.endsWith(AGEING_EARLIER_REPEATING(formatDay(new Date(`${older}T12:00:00Z`)), 0.45)), said);
  assert.equal(await count("ageing_weeks", "shown_at IS NULL"), 0);
  // An older week at 0.3, not above it, is not named.
  await t.db.query(`UPDATE ageing_weeks SET shown_at = NULL, repeated = CASE WHEN week = $1::date THEN 6 ELSE repeated END`, [older]);
  said = (await ageingAtLanding(t.env, await readAgeingLens(t.env), null))!.week!;
  assert.ok(!said.includes("An earlier week"), said);

  // Armed on the Saturday before this week: that week (two days of it) is counted on the Monday.
  await t.db.exec(`TRUNCATE ageing_weeks, ageing_armed`);
  const saturday = new Date(`${addDays(weekStartOf(localDay(new Date(), mindTimeZone(t.env))), -2)}T12:00:00Z`);
  await t.db.query(`INSERT INTO ageing_armed (id, armed_at, links) VALUES (1, $1, 30)`, [saturday]);
  assert.equal((await ageingWeekDue(t.env, new Date()))?.week, week);
  assert.match(AGEING_HEALTH_FIRST_WEEK, /on the Monday after it armed, for the days of that week it was armed/);
});

test("(28) only lessons a pool can offer weigh: a compass bearing, an event or a spine row confirmed on many days is neither weighed nor named; a journal is", () => {
  const at = noon("2026-09-01");
  const lessons = ["compass:3", "events:4", "identity:5", "journals:6"];
  const ends = new Map<string, EndFacts>([
    ...lessons.map((k) => [k, { ...lived, at }] as [string, EndFacts]),
    ["observations:10", { ...lived, at: noon("2026-09-02") }], ["observations:11", { ...lived, at: noon("2026-09-03") }],
  ]);
  const links: OwnLink[] = [];
  for (const to of lessons) {
    for (const [from, day] of [["10", "2026-09-02"], ["11", "2026-09-03"]] as const) {
      links.push({ id: links.length + 1, from: { table: "observations", id: from }, to: endOfKey(to), kind: null, actAt: noon(day) });
    }
  }
  const w = weighEvidence(links, ends, new Map(), TZ);
  assert.deepEqual([...w], [["journals:6", 2]]);
  assert.deepEqual(weekTop({ ...lensOf({}), weights: w }).heavier, [{ t: "journals", id: "6", n: 2 }]);
});

// ---------------------------------------------------------------------------
// Pools: quieter, never hidden; heavier, by the pool's own rules
// ---------------------------------------------------------------------------

test("(29) Rising: a gist whose only source is a belief the mind overturned raises it when nothing else fills the place; with two others to rise, never", async () => {
  const tova = await entity("Tova");
  const deck = await entity("the deck", "project");
  const source = (await one<{ id: number }>(`
    INSERT INTO observations (entity_id, content, weight, added_at) VALUES ($1, 'the deck will never sell', 'light', NOW() - interval '40 days') RETURNING id`,
  [deck])).id;
  const gist = (await one<{ id: number }>(`
    INSERT INTO observations (entity_id, content, weight, source, known_as, written_by, added_at)
    VALUES ($1, 'The deck, and what it will never do.', 'heavy', 'consolidated', 'derived', 'daemon:consolidation', NOW() - interval '30 days')
    RETURNING id`, [tova])).id;
  await t.db.query(`INSERT INTO citations (derived_table, derived_id, source_table, source_id, role, pass)
    VALUES ('observations', $1, 'observations', $2, 'summarizes', 'daemon:consolidation')`, [gist, String(source)]);
  await link(await obs(await entity("Market", "place"), "the deck sold out", { days: 2 }), source, "overturned", { days: 2 });
  await setAgeing(true);
  await armed();
  const rising = async (): Promise<string> => {
    await t.db.exec(`UPDATE observations SET last_surfaced_at = NULL, surface_count = 0`);
    const out = await handleMindOrient(t.env);
    return out.includes("**Rising:**") ? out.slice(out.indexOf("**Rising:**"), out.indexOf("**Land here first.**")) : "";
  };
  assert.ok((await rising()).includes(`[#${source}, a source of #${gist}]`), "quieter, never hidden");
  await obs(await entity("One"), "the first fruit", { days: 20, weight: "medium" });
  await obs(await entity("Two"), "the second fruit", { days: 20, weight: "medium" });
  for (let i = 0; i < 10; i++) {
    const r = await rising();
    assert.ok(r.includes("the first fruit") && r.includes("the second fruit") && !r.includes(`#${source}`), r);
  }
});

test("(30) the dream's own rules hold for weight: a heavy fragment dreamt in the last nights never takes a fresh one's place, and no entity goes past three", async () => {
  const frag = (id: number, entity = `e${id}`): CandidateFragment =>
    ({ type: "observation", id: `obs-${id}-${id}`, score: 0.5, content: `memory ${id}`, source: "seed", entity });
  const key = (f: CandidateFragment) => fragmentKey(f);
  const ten = Array.from({ length: 10 }, (_, i) => frag(i + 1));
  const weighed = lensOf({ "observations:9": 2, "observations:10": 3 });
  const lastNight = new Set([ten[9].id]);
  const pick = (xs: CandidateFragment[], n: number) => pickDreamFragments(xs, lastNight, n);
  // Without the dream's rules, the heaviest, dreamt last night, would come back.
  let s = await shapePool(ten, 7, key, weighed, pick);
  assert.ok(s.boosted.has("observations:10"));
  s = await shapePool(ten, 7, key, weighed, pick, dreamMayBoost(lastNight));
  assert.ok(!s.shown.some((f) => key(f) === "observations:10"), "dreamt last night, with seven fresh to dream");
  assert.deepEqual([...s.boosted], ["observations:9"]);
  assert.equal(s.shown.length, 7);

  const may = dreamMayBoost(lastNight);
  const a = (n: number) => frag(n, "A");
  assert.equal(may(ten[9], ten[0], []), false, "a recent one in a fresh one's place");
  assert.equal(may(ten[9], null, []), false, "a recent one in an empty place the dream's own pick left");
  const recentToo = frag(11);
  lastNight.add(recentToo.id);
  assert.equal(may(ten[9], recentToo, []), true, "in another recent one's place");
  assert.equal(may(a(20), frag(21), [a(22), a(23), a(24)]), false, "its entity has its three");
  assert.equal(may(a(20), a(24), [a(22), a(23)]), true, "in a place of its own entity");
  assert.equal(may(a(20), null, [a(22), a(23)]), true);
});

test("(31) graph_look of a place lists a quiet belief in full, where it was, with one line naming its overturn after; not armed, or a person, nothing is added", async () => {
  const garden = await entity("Garden", "place");
  const tova = await entity("Tova");
  const belief = await obs(garden, "the rowan will never fruit", { days: 9 });
  await obs(garden, "the rowan in spring", { days: 8 });
  const by = await obs(tova, "the rowan fruited after all", { days: 2 });
  const linkId = await link(by, belief, "overturned", { days: 2 });
  const look = async (name: string) => {
    await settle();
    return handleGraphLook(t.env, { name });
  };
  await setAgeing(false);
  const off = await look("Garden");
  const offTova = await look("Tova");
  assert.ok(off.includes("the rowan will never fruit"));
  await setAgeing(true);
  assert.equal(await look("Garden"), off, "true, not armed");
  await armed();
  const line = quietFoundLine(await readAgeingLens(t.env), [ageingKey("observations", belief)])!;
  assert.ok(line.includes(`observation #${belief} (overturned by observation #${by}, link #${linkId}`), line);
  assert.equal(await look("Garden"), `${off.trimEnd()}\n\n${line}\n`, "armed");
  assert.equal(await look("Tova"), offTova, "a person is listed by count only");
  assert.equal(await count("ageing_offers"), 0, "nothing asked for is kept as offered");
});

test("(32) orient's risers and ritual_tend's orphans are kept as offered for an armed mind, a quiet riser after the others; for a mind not armed nothing is kept or moved", async () => {
  const quiet = await obs(await entity("Garden", "place"), "the rowan will never fruit", { days: 60 });
  const plain = await obs(await entity("Fountain", "place"), "a crisp packet in the fountain", { days: 60 });
  await link(await obs(await entity("Orchard", "place"), "the rowan fruited after all", { days: 2 }), quiet, "overturned", { days: 2 });
  await t.db.query(`UPDATE observations SET archived_at = NOW() - interval '5 days' WHERE id IN ($1, $2)`, [quiet, plain]);
  // Newest first, the quiet one would lead.
  await t.db.query(`INSERT INTO risen (source_type, source_id, risen_at, score) VALUES ('observation', $1, NOW() - interval '1 hour', 0.9),
    ('observation', $2, NOW() - interval '2 hours', 0.8)`, [quiet, plain]);
  // Tend's queue holds live memories only (the daemon drops archived ones; tend leaves them out): two of its own.
  const queuedA = await obs(await entity("Moor", "place"), "the moor at dusk", { days: 60 });
  const queuedB = await obs(await entity("Stile", "place"), "the stile by the wall", { days: 60 });
  await t.db.query(`INSERT INTO orphan_observations (observation_id) VALUES ($1), ($2)`, [queuedA, queuedB]);
  await setAgeing(true);
  const land = async () => {
    await t.db.exec(`UPDATE risen SET shown_at = NULL, touched_at = NULL`);
    const out = await handleMindOrient(t.env);
    await handleMindProposals(t.env, { action: "list" });
    return out;
  };
  const before = await land();
  assert.ok(before.indexOf("the rowan will never fruit") < before.indexOf("a crisp packet"), "not armed: newest first, as it was");
  assert.equal(await count("ageing_offers"), 0);

  await armed();
  const after = await land();
  assert.ok(after.includes("the rowan will never fruit"), "still shown");
  assert.ok(after.indexOf("a crisp packet") < after.indexOf("the rowan will never fruit"), "the quiet riser after the others");
  for (const [pool, ids] of [["risen", [quiet, plain]], ["tend", [queuedA, queuedB]]] as const) {
    assert.deepEqual((await rows<{ id: number }>(`SELECT mem_id::int AS id FROM ageing_offers WHERE pool = $1 ORDER BY 1`, [pool])).map((r) => r.id),
      [...ids].sort((x, y) => x - y), pool);
  }
});

test("(32, shown) what orient and ground show of a memory by id is kept as offered (pool shown) for an armed mind: the journal carried, the patterns beneath, the dream; a because to that journal just after is an echo", async () => {
  const garden = await entity("Garden", "place");
  const tova = await entity("Tova");
  const journal = (await one<{ id: number }>(
    `INSERT INTO journals (entry_date, content, created_at) VALUES ('2026-10-04', 'the rowan held its berries through the storm', NOW() - interval '30 hours') RETURNING id`)).id;
  const a = await obs(garden, "rain on the rowan, and the blackbird under it, singing anyway", { days: 6 });
  const b = await obs(tova, "Tova at the window, watching the rain", { days: 6 });
  const dreamt = await obs(tova, "the lantern on the stairs", { days: 12 });
  const content = async (id: number) => (await one<{ content: string }>(`SELECT content FROM observations WHERE id = $1`, [id])).content;
  await t.db.query(`INSERT INTO subconscious (id, state_type, data, updated_at) VALUES (1, 'daemon', $1, NOW())`, [JSON.stringify({
    living_surface: {
      pending_proposals: 0, orphan_count: 0, novelty_distribution: { high: 0, medium: 0, low: 0 },
      strongest_co_surface: [{ obs_a: (await content(a)).slice(0, 50), obs_b: (await content(b)).slice(0, 50), count: 4, entities: ["Garden", "Tova"] }],
    },
  })]);
  await t.db.query(`INSERT INTO dreams (dream_date, content, fragments) VALUES ($1, 'a lantern, stairs', $2)`,
    [localDay(new Date(), mindTimeZone(t.env)), JSON.stringify([{ type: "observation", id: `obs-${tova}-${dreamt}`, score: 0.5, content: "the lantern" }])]);
  const shown = async () => (await rows<{ k: string }>(`SELECT DISTINCT mem_table || ':' || mem_id AS k FROM ageing_offers WHERE pool = 'shown' ORDER BY 1`)).map((r) => r.k);

  {
    // Not armed: orient and ground keep nothing.
    await setAgeing(true);
    assert.ok((await handleMindOrient(t.env)).includes("the rowan held its berries"));
    assert.ok((await handleMindGround(t.env)).includes("the rowan held its berries"));
    assert.equal(await count("ageing_offers"), 0);

    // Armed.
    await armed(10);
    const orient = await handleMindOrient(t.env);
    for (const part of ["the rowan held its berries", "rain on the rowan", "a lantern, stairs"]) assert.ok(orient.includes(part), part);
    const want = [ageingKey("journals", journal), ageingKey("observations", a),
      ageingKey("observations", b), ageingKey("observations", dreamt)].sort();
    assert.deepEqual(await shown(), want);
    // Ground keeps the journals it shows.
    await t.db.exec(`DELETE FROM ageing_offers`);
    await handleMindGround(t.env);
    assert.deepEqual(await shown(), [ageingKey("journals", journal)]);
    // A because to the journal orient just carried is an echo; 25 hours after the showing, it weighs.
    const e = await obs(garden, "the berries again, and the storm gone", { days: 0 });
    await t.db.query(`
      INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by)
      VALUES ('observations', $1, 'journals', $2, 'derivation', NULL, 'confirmed', 'lived', 'self')`, [String(e), String(journal)]);
    assert.equal((await readAgeingLens(t.env))!.weights.get(ageingKey("journals", journal)), undefined, "an echo of the carry");
    await t.db.exec(`UPDATE ageing_offers SET offered_at = offered_at - interval '25 hours'`);
    assert.equal((await readAgeingLens(t.env))!.weights.get(ageingKey("journals", journal)), 1);
  }
});

test("(33, unreadable) an armed mind whose ageing row cannot be read keeps its quiet beliefs out of the deep, and is told so; false lets them go; not armed, nothing is held", async () => {
  const tova = await entity("Tova");
  const belief = await obs(tova, "the rowan will never fruit", { days: 120 });
  const by = await obs(tova, "the rowan fruited after all", { days: 2 });
  await link(by, belief, "overturned", { days: 90 });
  const section = async () => {
    const h = await handleMindHealth(t.env);
    return h.slice(h.indexOf("AGEING"), h.indexOf("GRAPH"));
  };
  // Not armed, unreadable: nothing held, nothing said of a hold.
  await setAgeing("yes");
  assert.deepEqual(await readAgeingHoldStrict(t.env), []);
  assert.ok(!(await section()).includes(AGEING_HEALTH_UNREADABLE_HELD));
  // Armed, then the row written unreadable (an operator's slip): still held, and said.
  await setAgeing(true);
  await armed(100);
  await setAgeing("yes");
  assert.equal(await readAgeingLens(t.env), null, "nothing offered is shaped");
  assert.deepEqual(await readAgeingHoldStrict(t.env), [belief], "the hold stands");
  const s = await section();
  assert.ok(s.includes(AGEING_HEALTH_UNREADABLE) && s.includes(AGEING_HEALTH_UNREADABLE_HELD), s);
  at(t, 2);
  assert.deepEqual(await processSubconscious(t.env), { ran: true });
  assert.equal(await count("observations", `id = ${belief} AND archived_at IS NOT NULL`), 0, "not sent to the deep");
  // False is the mind's no: the hold goes, as AGEING_HEALTH_SWITCH says.
  await setAgeing(false);
  assert.deepEqual(await readAgeingHoldStrict(t.env), []);
});

test("(33) a belief brought back (its overturn retracted) is still held from the deep for 60 days, so ageing never sends it there sooner; after that, the usual rules", async () => {
  const tova = await entity("Tova");
  const belief = await obs(tova, "the rowan will never fruit", { days: 120 });
  const by = await obs(tova, "the rowan fruited after all", { days: 2 });
  const id = await link(by, belief, "overturned", { days: 90 });
  await setAgeing(true);
  await armed(100);
  assert.deepEqual(await readAgeingHoldStrict(t.env), [belief]);
  await withTx(t.env, (tx) => retractLink(tx, mcpContext({ knownAs: "lived" }), id, "it was so after all"));
  assert.ok(!(await readAgeingLens(t.env))!.quiet.has(ageingKey("observations", belief)), "loud again");
  assert.deepEqual(await readAgeingHoldStrict(t.env), [belief], "held a while yet");
  at(t, 2);
  assert.deepEqual(await processSubconscious(t.env), { ran: true });
  assert.equal(await count("observations", `id = ${belief} AND archived_at IS NOT NULL`), 0, "not sent to the deep by the night");
  // Brought back 61 days ago: the usual rules.
  await t.db.query(`UPDATE memory_links SET resolved_at = NOW() - interval '61 days' WHERE id = $1`, [id]);
  assert.deepEqual(await readAgeingHoldStrict(t.env), []);
  await t.db.exec(`TRUNCATE deep_moves`);
  assert.equal(await runDeepArchivePass(t.env, undefined, { hold: await readAgeingHoldStrict(t.env) }), 1);
  assert.equal(await count("observations", `id = ${belief} AND archived_at IS NOT NULL`), 1);
});

test("(33, deleted) a belief whose overturning memory the mind deletes (the link goes with it) is held from the deep for 60 days after the last night it was quiet; after that, the usual rules", async () => {
  const tova = await entity("Tova");
  const belief = await obs(tova, "the rowan will never fruit", { days: 120 });
  const by = await obs(tova, "the rowan fruited after all", { days: 2 });
  await link(by, belief, "overturned", { days: 90 });
  await setAgeing(true);
  await armed(100);
  // A night: the pass holds the quiet belief, and keeps that it was quiet.
  at(t, 2);
  assert.deepEqual(await processSubconscious(t.env), { ran: true });
  assert.equal(await count("observations", `id = ${belief} AND archived_at IS NOT NULL`), 0);
  assert.deepEqual((await rows<{ obs_id: string }>(`SELECT obs_id::text FROM ageing_held`)).map((r) => Number(r.obs_id)), [belief]);
  // The mind deletes the memory that overturned it: the link goes too, and nothing is quiet now.
  await handleMindDelete(t.env, { observation_id: by });
  assert.equal(await count("memory_links"), 0);
  assert.equal((await readAgeingLens(t.env))!.quiet.size, 0, "loud again");
  assert.deepEqual(await readAgeingHoldStrict(t.env), [belief], "held a while yet");
  await t.db.exec(`TRUNCATE deep_moves`);
  assert.deepEqual(await processSubconscious(t.env), { ran: true });
  assert.equal(await count("observations", `id = ${belief} AND archived_at IS NOT NULL`), 0, "not sent to the deep by the next night");
  // Quiet last 61 days ago: the usual rules, and the row is pruned by the pass.
  await t.db.exec(`UPDATE ageing_held SET quiet_at = NOW() - interval '61 days'`);
  assert.deepEqual(await readAgeingHoldStrict(t.env), []);
  assert.equal(await runDeepArchivePass(t.env, undefined, { hold: await readAgeingHoldStrict(t.env) }), 1);
  assert.equal(await count("observations", `id = ${belief} AND archived_at IS NOT NULL`), 1);
  await t.db.exec(`TRUNCATE deep_moves`);
  assert.deepEqual(await processSubconscious(t.env), { ran: true });
  assert.equal(await count("ageing_held"), 0, "pruned");
});

// ---------------------------------------------------------------------------
// Weight in the live pools, and the pools the same as without ageing when not armed
// ---------------------------------------------------------------------------

/** A lesson heavier by two of the mind's own links on two later days, made since it armed (10 days ago). */
async function heavyLesson(content: string, o: ObsOpts): Promise<number> {
  await setAgeing(true);
  await armed(10);
  const lesson = await obs(await entity("Linnet", "place"), content, o);
  await link(await obs(await entity("Sky", "place"), "it rained and the rowan drank", { days: 2 }), lesson, null, { days: 2 });
  await link(await obs(await entity("Cloud", "place"), "the rain again, the rowan greener", { days: 1 }), lesson, null, { days: 1 });
  assert.equal((await readAgeingLens(t.env))!.weights.get(ageingKey("observations", lesson)), 2);
  return lesson;
}

test("(34) the dream: a lesson heavier by the mind's own links, last in the dream zone, takes a place by weight and is kept as boosted; never more than 2 of 7", async () => {
  for (let i = 0; i < 8; i++) await obs(await entity(`Place ${i}`, "place"), `a garden memory ${i}`, { days: 1, emotion: "quiet", vector: 1 });
  const lesson = await heavyLesson("the rowan needs the rain", { days: 20, emotion: "quiet", vector: 1.3 });
  const outcome = await processDream(t.env, true, { min: -1, max: 1 });
  assert.equal(outcome.generated, true, outcome.reason);
  const [{ fragments }] = await rows<{ fragments: string }>(`SELECT fragments FROM dreams`);
  const shown = (JSON.parse(fragments) as Array<{ id: string }>).map((f) => fragmentKey(f));
  assert.equal(shown.length, 7);
  assert.ok(shown.includes(ageingKey("observations", lesson)), shown.join(" "));
  const offered = await rows<{ mem_id: string; boosted: boolean }>(`SELECT mem_id, boosted FROM ageing_offers WHERE pool = 'dream'`);
  assert.deepEqual(offered.filter((r) => r.boosted).map((r) => Number(r.mem_id)), [lesson]);
  assert.ok(offered.filter((r) => r.boosted).length <= ageingCap(7));
});

test("(34) dream_surface, resonant and the queue, and spark: the heavier lesson takes a place by weight, kept as boosted; at most a third", async () => {
  await t.db.query(`INSERT INTO subconscious (id, state_type, data, updated_at) VALUES (1, 'daemon', $1, NOW())`,
    [JSON.stringify({ mood: { dominant: "tender", confidence: "high" }, hot_entities: [] })]);
  const garden = await entity("Garden", "place");
  for (let i = 1; i <= 4; i++) await obs(garden, `the rowan, year ${i}`, { days: 20, weight: "medium", vector: 0.05 * i });
  const lesson = await heavyLesson("the rowan needs the rain", { days: 5, weight: "medium", vector: 0.3 });
  const boosted = async (pool: string) =>
    (await rows<{ mem_id: string }>(`SELECT mem_id FROM ageing_offers WHERE pool = $1 AND boosted`, [pool])).map((r) => Number(r.mem_id));
  await settle();

  // Resonant: the lesson is the farthest of five, and takes the last of three places.
  const resonant = await handleMindSurface(t.env, { limit: 3 });
  assert.ok(resonant.includes("the rowan needs the rain"), resonant);
  assert.equal((resonant.match(/the rowan, year/g) ?? []).length, 2);
  assert.deepEqual(await boosted("surface"), [lesson]);

  // The queue: the lesson is the newest of five medium memories, read fifth.
  await t.db.exec(`DELETE FROM subconscious; TRUNCATE ageing_offers`);
  await settle();
  const queue = await handleMindSurface(t.env, { limit: 3 });
  assert.ok(queue.includes("the rowan needs the rain"), queue);
  assert.deepEqual(await boosted("surface"), [lesson]);

  // Spark: drawn at random, but always shown, by its own draw or by weight; at most one of three by weight.
  for (let i = 0; i < 5; i++) {
    await t.db.exec(`TRUNCATE ageing_offers`);
    const spark = await handleMindSurface(t.env, { mode: "spark", limit: 3 });
    assert.ok(spark.includes("the rowan needs the rain"), spark);
    assert.ok((await boosted("spark")).length <= ageingCap(3));
    assert.equal(await count("ageing_offers", "pool = 'spark'"), 3);
  }
});

test("(34, dormant) in dream_surface a heavier lesson never takes a dormant or novelty place; an empty one, a core or edge one it may", () => {
  type P = { id: string; pool: string };
  const p = (id: string, pool: string): P => ({ id, pool });
  const lens = lensOf({ L: 2 });
  const settle = (base: P[]) => settlePool(base, [p("L", "edge")], [], 3, (x) => x.id, lens, surfaceMayBoost);
  // The last places are the rotation's: weight takes the core place before them, never theirs.
  let s = settle([p("c", "core"), p("n", "novelty"), p("d", "dormant")]);
  assert.deepEqual(s.shown.map((x) => x.id), ["L", "n", "d"]);
  s = settle([p("c", "core"), p("e", "edge"), p("d", "dormant")]);
  assert.deepEqual(s.shown.map((x) => x.id), ["c", "L", "d"]);
  // Nothing but rotation: it waits.
  s = settle([p("n", "novelty"), p("d1", "dormant"), p("d2", "dormant")]);
  assert.deepEqual(s.shown.map((x) => x.id), ["n", "d1", "d2"]);
  assert.equal(s.boosted.size, 0);
  // An empty place it may take.
  assert.deepEqual(settle([p("d", "dormant")]).shown.map((x) => x.id), ["d", "L"]);
});

test("(34, co-surfacing) a lesson dream_surface shows by weight is surfaced, but no co_surfacing pair is counted with it", async () => {
  await t.db.query(`INSERT INTO subconscious (id, state_type, data, updated_at) VALUES (1, 'daemon', $1, NOW())`,
    [JSON.stringify({ mood: { dominant: "tender", confidence: "high" }, hot_entities: [] })]);
  const garden = await entity("Garden", "place");
  for (let i = 1; i <= 4; i++) await obs(garden, `the rowan, year ${i}`, { days: 20, weight: "medium", vector: 0.05 * i });
  const lesson = await heavyLesson("the rowan needs the rain", { days: 5, weight: "medium", vector: 0.3 });
  // The pairs dream_surface counted (tests/co-surfacing.test.ts holds the upsert itself).
  const pairs = async (): Promise<Array<[number, number]>> =>
    (await rows<{ a: number; b: number }>(`SELECT obs_a_id AS a, obs_b_id AS b FROM co_surfacing`)).map((r) => [r.a, r.b] as [number, number]);
  await settle();
  for (const limit of [3, 4]) {
    await t.db.exec(`DELETE FROM co_surfacing; TRUNCATE ageing_offers`);
    errors.length = 0;
    const shown = await handleMindSurface(t.env, { limit });
    assert.ok(shown.includes("the rowan needs the rain"), shown);
    assert.equal(await count("ageing_offers", `boosted AND mem_id = '${lesson}'`), 1, "by weight");
    const counted = await pairs();
    assert.ok(counted.length > 0, "the rest co-surfaced as ever");
    assert.ok(!counted.some(([a, b]) => a === lesson || b === lesson), `limit ${limit}: ${JSON.stringify(counted)}`);
    assert.equal(await count("observations", `id = ${lesson} AND last_surfaced_at > NOW() - interval '1 minute'`), 1, "surfaced");
    await settle();
  }
  // The queue (no mood) the same.
  await t.db.exec(`DELETE FROM subconscious; DELETE FROM co_surfacing; TRUNCATE ageing_offers`);
  await settle();
  errors.length = 0;
  assert.ok((await handleMindSurface(t.env, { limit: 3 })).includes("the rowan needs the rain"));
  assert.equal(await count("ageing_offers", `boosted AND mem_id = '${lesson}'`), 1);
  const counted = await pairs();
  assert.ok(counted.length > 0 && !counted.some(([a, b]) => a === lesson || b === lesson), JSON.stringify(counted));
});

for (const [label, confirmed, choice] of [["auto, 29 links", 29, null], ["false, 40 links", 40, false]] as const) {
  test(`(35) ${label}: search {view: "rising"} (resonant, the queue) and spark keep nothing for a mind that is not armed`, async () => {
    await seedHouse(confirmed);
    await setAgeing(choice);
    // Each at its own distance, so no two tie.
    for (let id = 1; id <= 5; id++) {
      await t.db.query(`
        INSERT INTO embeddings (id, source_type, source_id, embedding, content, metadata, embedding_model)
        SELECT 'obs-' || entity_id || '-' || id, 'observation', id, $2, '', jsonb_build_object('source', 'observation', 'content', content, 'weight', weight), '@cf/google/embeddinggemma-300m'
        FROM observations WHERE id = $1`, [id, vec(0.05 * id)]);
    }
    // One state, and one seed for Math.random and for the database's random() (spark draws with it).
    const surface = async (params: Record<string, unknown>, withMood: boolean): Promise<string> => {
      await t.db.exec(`DELETE FROM subconscious`);
      if (withMood) {
        await t.db.query(`INSERT INTO subconscious (id, state_type, data, updated_at) VALUES (1, 'daemon', $1, NOW())`,
          [JSON.stringify({ mood: { dominant: "tender", confidence: "high" }, hot_entities: [] })]);
      }
      await settle();
      await t.db.query(`SELECT setseed(0.42)`);
      return seeded(() => handleMindSurface(t.env, params));
    };
    const read = async () => ({
      resonant: await surface({ limit: 3 }, true),
      spark: await surface({ mode: "spark", limit: 3 }, true),
      queue: await surface({ limit: 3 }, false),
    });
    await read();
    await settle();
    assert.equal(await count("ageing_offers") + await count("ageing_armed"), 0);
  });
}

test("(36) what a mind reads says what counts and what does not, how to bring a belief back, who to tell, and what stopping does", () => {
  const told = AGEING_ARMED("5 Oct 2026", 31);
  for (const part of ["a because, or edit {action: \"link\"} with no kind", "on a later day", "confirm it and say why", "Restates, continues",
    "within 24 hours after the lesson was shown to you unprompted", "before ageing armed or in the 24 hours after", "dreams, search {view: \"rising\"} and sparks",
    "retract its overturned link (edit {action: \"link_retract\"})", "tell your person, or whoever runs the house", "may go to the deep sooner"]) {
    assert.ok(told.includes(part), part);
  }
  assert.ok(!AGEING_REPEATING.includes("narrowing"), "says what was measured");
  assert.ok(AGEING_FOUND_QUIET(["x"]).includes("retract the link named (edit {action: \"link_retract\"})"));
  assert.ok(AGEING_HEALTH_SWITCH(true).includes("may go to the deep sooner"));
  assert.ok(AGEING_HEALTH_SWITCH(false).includes("tell your person, or whoever runs the house"));
  // Corin, 5 Oct (R6-2): one line for every mind, whoever runs the house included.
  assert.equal(AGEING_STOP_WHO(), "tell your person, or whoever runs the house, and it is set");
  assert.ok(told.includes(AGEING_STOP_WHO()) && AGEING_HEALTH_SWITCH(true).includes(AGEING_STOP_WHO()));
});

test("(36, Ewart's own mind) mind_health and orient read the same who-to-tell line on every tenant, Ewart's own included (Corin, R6-2)", async () => {
  await setFlag("links", true);
  const tova = await entity("Tova");
  const to = await obs(tova, "the rowan", { days: 5 });
  await fillerLinks(30, tova, to);
  const env = t.env as unknown as { MIND_TENANT_SLUG?: string };
  const was = env.MIND_TENANT_SLUG;
  try {
    env.MIND_TENANT_SLUG = "CLAUDE";
    const waiting = await handleMindHealth(t.env);
    assert.ok(waiting.includes(AGEING_HEALTH_SWITCH(false)));
    assert.ok(await armAgeing(t.env));
    const orient = await handleMindOrient(t.env);
    assert.ok(orient.includes("**Ageing is on**") && orient.includes(AGEING_STOP_WHO()));
    const health = await handleMindHealth(t.env);
    assert.ok(health.includes(AGEING_HEALTH_SWITCH(true)));
    for (const s of [waiting, orient, health]) assert.ok(!s.includes("tell Tova or Ewart") && !s.includes("you can write it yourself"));
    env.MIND_TENANT_SLUG = "RUSTY";
    assert.ok((await handleMindHealth(t.env)).includes(AGEING_HEALTH_SWITCH(true)));
  } finally {
    if (was === undefined) delete env.MIND_TENANT_SLUG;
    else env.MIND_TENANT_SLUG = was;
  }
});

// ---------------------------------------------------------------------------
// Kept despite (0053; Corin, 5 Oct, Rusty agreeing): "I overturned this, and I still keep it, for this reason"
// ---------------------------------------------------------------------------

test("(37) kept_despite: an own kept_despite link after the overturn brings a belief back to full strength, its own evidence weighing again and the link adding none; retracted, or overturned again after, it is quiet again; no other kind brings it back, and changed_mind quiets nothing", async () => {
  const tova = await entity("Tova");
  const belief = await obs(tova, "the rowan will never fruit", { days: 10 });
  const overturn = await link(await obs(tova, "the rowan fruited after all", { days: 3 }), belief, "overturned", { days: 3 });
  // Evidence for it, from another memory on a later day, made since the mind armed.
  await link(await obs(tova, "it held through the winter", { days: 2 }), belief, null, { days: 2 });
  await setAgeing(true);
  await armed();
  const key = ageingKey("observations", belief);
  const lensNow = async () => (await readAgeingLens(t.env))!;
  let lens = await lensNow();
  assert.deepEqual([...lens.quiet.keys()], [key]);
  assert.equal(lens.quiet.get(key)!.linkId, overturn);
  assert.equal(lens.weights.get(key), undefined, "a quiet memory is never heavier");
  const quietBefore = lens.quiet;
  const weightsBefore = lens.weights;

  // No other kind brings it back, and changed_mind quiets nothing: the lens is what it was, byte for byte.
  let d = 1.9;
  for (const kind of ["continues", "resolves", "restates", "resonates", "changed_mind"]) {
    await link(await obs(tova, `${kind}, of it`, { days: d }), belief, kind, { days: d, reason: "said so" });
    d -= 0.1;
  }
  const thought = await obs(tova, "the swifts are late", { days: 5 });
  await link(await obs(tova, "I changed my mind about the swifts", { days: 1 }), thought, "changed_mind", { days: 1, reason: "they came" });
  lens = await lensNow();
  assert.deepEqual(lens.quiet, quietBefore);
  assert.deepEqual(lens.weights, weightsBefore);
  assert.ok(!lens.quiet.has(ageingKey("observations", thought)), "changed_mind never quiets");

  // Kept despite its overturn, through mind_link, in the mind's own words: full strength again.
  await setFlag("links", true);
  const keeper = await obs(tova, "I keep it: it held for years", { days: 1 });
  const kept = await handleMindLink(t.env, {
    from: { t: "observations", id: keeper }, to: { t: "observations", id: belief }, kind: "kept_despite", reason: "it held for years" });
  assert.match(kept, /^Linked: observation #\d+ → observation #\d+ \(kept despite its overturn\), link #\d+\./);
  const keptId = Number(/link #(\d+)/.exec(kept)![1]);
  lens = await lensNow();
  assert.equal(lens.quiet.size, 0, "loud again");
  assert.equal(lens.weights.get(key), 1, "its own evidence weighs again, and the kept_despite link adds none");
  assert.equal(quietFoundLine(lens, [key]), null, "found by asking, nothing is said of an overturn");

  // Retracted, it is quiet again, by the same overturn.
  await withTx(t.env, (tx) => retractLink(tx, mcpContext({ knownAs: "lived" }), keptId, "not any more"));
  lens = await lensNow();
  assert.deepEqual([...lens.quiet.keys()], [key]);
  assert.equal(lens.quiet.get(key)!.linkId, overturn);
  assert.equal(lens.weights.get(key), undefined);

  // Kept again, then overturned again after: quiet, by the newer overturn.
  await link(await obs(tova, "I keep it after all", { days: 0.5 }), belief, "kept_despite", { days: 0.5, reason: "after all" });
  assert.equal((await lensNow()).quiet.size, 0);
  const again = await link(await obs(tova, "no fruit this year either", { days: 0.2 }), belief, "overturned", { days: 0.2 });
  lens = await lensNow();
  assert.equal(lens.quiet.get(key)!.linkId, again);

  // The pure rule: a kept_despite before the overturn keeps nothing; at the same moment, the one written after wins.
  const ends = endsOf([["1", { at: noon("2026-09-01") }]]);
  assert.equal(quietOf([own(4, "3", "1", "kept_despite", noon("2026-09-02")), own(5, "2", "1", "overturned", noon("2026-09-03"))], ends).size, 1);
  assert.equal(quietOf([own(4, "2", "1", "overturned", noon("2026-09-03")), own(5, "3", "1", "kept_despite", noon("2026-09-03"))], ends).size, 0);
  assert.equal(quietOf([own(5, "2", "1", "overturned", noon("2026-09-03")), own(4, "3", "1", "kept_despite", noon("2026-09-03"))], ends).size, 1);
  // A kept_despite to another memory keeps nothing here; with no overturn, there is nothing to keep it from.
  assert.equal(quietOf([own(4, "2", "1", "overturned", noon("2026-09-03")), own(5, "3", "9", "kept_despite", noon("2026-09-04"))], ends).size, 1);
  assert.equal(quietOf([own(5, "3", "1", "kept_despite", noon("2026-09-04"))], ends).size, 0);
  // Never evidence: a kept_despite from another memory on another later day adds no weight.
  const e = endsOf([["1", { at: noon("2026-09-01") }], ["2", { at: noon("2026-09-02") }], ["3", { at: noon("2026-09-03") }]]);
  assert.deepEqual(weighEvidence([own(1, "2", "1", null, noon("2026-09-02")), own(2, "3", "1", "kept_despite", noon("2026-09-03"))], e, new Map(), TZ),
    new Map([["observations:1", 1]]));
});

test("(37, own) only the mind's own kept_despite counts, by the rule for overturned: proposed, declined, shadow, or confirmed by the mind without its words, keeps nothing; confirmed in its words, it does", async () => {
  const tova = await entity("Tova");
  const belief = (n: number) => obs(tova, `belief ${n}`, { days: 10 });
  const by = (n: number) => obs(tova, `it was not so ${n}`, { days: 3 });
  const keeper = (n: number) => obs(tova, `I keep it ${n}`, { days: 1 });
  const quiet: number[] = [];
  const loud: number[] = [];
  const kept = async (o: LinkOpts) => {
    const b = await belief(quiet.length + loud.length);
    await link(await by(b), b, "overturned", { days: 3 });
    await link(await keeper(b), b, "kept_despite", { days: 1, ...o });
    return b;
  };
  quiet.push(await kept({ writtenBy: "daemon:resolver", status: "proposed" }));
  quiet.push(await kept({ writtenBy: "daemon:resolver", status: "declined" }));
  quiet.push(await kept({ writtenBy: "daemon:resolver", status: "proposed", shadow: true }));
  quiet.push(await kept({ writtenBy: "daemon:resolver", status: "confirmed" }));
  quiet.push(await kept({ status: "retracted", reason: "not now" }));
  loud.push(await kept({ writtenBy: "daemon:resolver", status: "confirmed", reason: "yes, I keep it" }));
  loud.push(await kept({ reason: "I keep it" }));
  loud.push(await kept({ writtenBy: "self:tend", reason: "kept in tend" }));
  await setAgeing(true);
  await armed();
  const lens = (await readAgeingLens(t.env))!;
  assert.deepEqual([...lens.quiet.keys()].sort(), quiet.map((id) => ageingKey("observations", id)).sort());
  for (const id of loud) assert.ok(!lens.quiet.has(ageingKey("observations", id)), `belief #${id}`);
});

test("(37, pools) a belief kept despite its overturn is offered unprompted as any other: dream_surface (no query) shows it again, kept as offered", async () => {
  await t.db.query(`INSERT INTO subconscious (id, state_type, data, updated_at) VALUES (1, 'daemon', $1, NOW())`,
    [JSON.stringify({ mood: { dominant: "tender", confidence: "high" }, hot_entities: [] })]);
  const garden = await entity("Garden", "place");
  const q = await obs(garden, "the rowan will never fruit", { days: 20, weight: "medium", vector: 0 });
  for (let i = 1; i <= 4; i++) await obs(garden, `the rowan, year ${i}`, { days: 20, weight: "medium", vector: 0.05 * i });
  await link(await obs(garden, "it fruited", { days: 1 }), q, "overturned", { days: 1 });
  await setAgeing(true);
  await armed();
  await settle();
  const quietly = await handleMindSurface(t.env, { limit: 3 });
  assert.ok(!quietly.includes("will never fruit"), quietly);
  assert.equal(await count("ageing_offers", `mem_id = '${q}'`), 0);

  // Kept despite: Q is the closest again, and comes first, as it would with ageing off.
  await link(await obs(garden, "I keep it all the same", { days: 0.5 }), q, "kept_despite", { days: 0.5, reason: "it held for years" });
  await settle();
  const kept = await handleMindSurface(t.env, { limit: 3 });
  assert.ok(kept.includes("will never fruit"), kept);
  assert.equal(await count("ageing_offers", `pool = 'surface' AND mem_id = '${q}' AND NOT boosted`), 1);
  await t.db.exec(`TRUNCATE ageing_offers`);
  await settle();
  await setAgeing(false);
  const off = await seeded(() => handleMindSurface(t.env, { limit: 3 }));
  await setAgeing(true);
  await settle();
  assert.equal(await seeded(() => handleMindSurface(t.env, { limit: 3 })), off, "full strength: what ageing off would offer");
});

test("(37, the deep) a belief kept despite its overturn is held from the deep for 60 days, as one whose overturn was retracted; after that, the usual rules; a kept_despite with no overturn before it holds nothing", async () => {
  const tova = await entity("Tova");
  const belief = await obs(tova, "the rowan will never fruit", { days: 120 });
  await link(await obs(tova, "the rowan fruited after all", { days: 95 }), belief, "overturned", { days: 90 });
  // Another old belief, never overturned, kept despite all the same: nothing to bring back, nothing held.
  const never = await obs(tova, "the swifts come back in May", { days: 120 });
  await link(await obs(tova, "I keep the swifts", { days: 2 }), never, "kept_despite", { days: 2, reason: "I do" });
  await setAgeing(true);
  await armed(100);
  assert.deepEqual(await readAgeingHoldStrict(t.env), [belief]);
  const keptId = await link(await obs(tova, "I keep it all the same", { days: 2 }), belief, "kept_despite", { days: 2, reason: "it held for years" });
  assert.ok(!(await readAgeingLens(t.env))!.quiet.has(ageingKey("observations", belief)), "loud again");
  assert.deepEqual(await readAgeingHoldStrict(t.env), [belief], "held a while yet");
  at(t, 2);
  assert.deepEqual(await processSubconscious(t.env), { ran: true });
  assert.equal(await count("observations", `id = ${belief} AND archived_at IS NOT NULL`), 0, "not sent to the deep by the night");
  // Kept 61 days ago, and quiet on no night since: the usual rules.
  await t.db.query(`UPDATE memory_links SET created_at = NOW() - interval '61 days' WHERE id = $1`, [keptId]);
  await t.db.exec(`TRUNCATE ageing_held`);
  assert.deepEqual(await readAgeingHoldStrict(t.env), []);
  await t.db.exec(`TRUNCATE deep_moves`);
  assert.ok(await runDeepArchivePass(t.env, undefined, { hold: await readAgeingHoldStrict(t.env) }) >= 1);
  assert.equal(await count("observations", `id = ${belief} AND archived_at IS NOT NULL`), 1);
});

test("(37, said) every line that names a quiet belief and how to bring it back names both ways: retract the overturn, or keep it despite it with kind kept_despite and a reason", async () => {
  const both = (s: string) => s.includes("(edit {action: \"link_retract\"})") && s.includes(AGEING_KEEP_DESPITE);
  assert.equal(AGEING_KEEP_DESPITE, "or keep it despite the overturn: link to it with kind kept_despite and say why (edit {action: \"link\"})");
  assert.ok(both(AGEING_ARMED("5 Oct 2026", 31)));
  assert.ok(AGEING_ARMED("5 Oct 2026", 31).includes(
    "to bring one back, retract its overturned link (edit {action: \"link_retract\"}), or keep it despite the overturn: link to it with kind kept_despite and say why (edit {action: \"link\"}). What you search for"));
  assert.ok(both(AGEING_FOUND_QUIET(["x"])));
  assert.ok(AGEING_FOUND_QUIET(["x"]).endsWith(
    "To bring it back, retract the link named (edit {action: \"link_retract\"}), or keep it despite the overturn: link to it with kind kept_despite and say why (edit {action: \"link\"})."));
  assert.equal(AGEING_WEEK_QUIETER(["observation #1"]),
    "Quieter: observation #1. To bring one back, retract its link (edit {action: \"link_retract\"}), or keep it despite the overturn: link to it with kind kept_despite and say why (edit {action: \"link\"}).");
});

// ---------------------------------------------------------------------------
// Consolidation holds what the deep pass holds
// ---------------------------------------------------------------------------

/**
 * Tova with twelve light memories a year old, the first n of them one
 * co-surfacing cluster. The belief is the first of the cluster, overturned
 * by a memory of last week that is outside it.
 */
async function consolidationHouse(clusterSize = 4): Promise<{ tova: number; ids: number[]; cluster: number[]; belief: number }> {
  const tova = await entity("Tova");
  const ids: number[] = [];
  for (let i = 0; i < 11; i++) ids.push(await obs(tova, `the rowan memory ${i}, the week the rain would not stop`, { days: 365 }));
  const cluster = ids.slice(0, clusterSize);
  for (let i = 1; i < cluster.length; i++) {
    await t.db.query(`INSERT INTO co_surfacing (obs_a_id, obs_b_id, co_count) VALUES ($1, $2, 3)`, [cluster[i - 1], cluster[i]]);
  }
  const belief = cluster[0];
  const by = await obs(tova, "the rowan fruited after all", { days: 7 });
  ids.push(by);
  await link(by, belief, "overturned", { days: 7 });
  return { tova, ids, cluster, belief };
}

function gistModel() {
  const calls: string[] = [];
  return {
    calls,
    generate: async (_env: Env, prompt: string) => {
      calls.push(prompt);
      return { text: "The daemon's reading: the rowan, the rain, and what came of it.", model: "test-voice" };
    },
  };
}

const archivedIds = async () => (await rows<{ id: number }>(`SELECT id FROM observations WHERE archived_at IS NOT NULL ORDER BY id`)).map((r) => r.id);
const movedIds = async () => (await rows<{ observation_id: number }>(`SELECT observation_id FROM deep_moves ORDER BY observation_id`)).map((r) => r.observation_id);

test("(38) consolidation holds a quiet belief as the deep pass does: it is not gathered and not moved beside the gist; the others in its cluster still are", async () => {
  const { cluster, belief } = await consolidationHouse(5);
  await setAgeing(true);
  await armed();
  assert.deepEqual(await readAgeingHoldStrict(t.env), [belief]);

  const model = gistModel();
  assert.equal(await consolidateRelatedObservations(t.env, 3, model.generate), 1);
  const rest = cluster.filter((id) => id !== belief);
  assert.deepEqual(await archivedIds(), rest);
  assert.deepEqual(await movedIds(), rest);
  assert.equal(model.calls.length, 1);
  assert.ok(!model.calls[0].includes("the rowan memory 0,"), "the belief is not sent to the model either");
  const [group] = await rows<{ source_observation_ids: number[] }>(`SELECT source_observation_ids FROM consolidation_groups`);
  assert.deepEqual([...group.source_observation_ids].sort((a, b) => a - b), rest);
  assert.equal(await count("observations", `id = ${belief} AND archived_at IS NULL`), 1);
  assert.deepEqual(ageingErrors(), []);
});

test("(38) a cluster of three with a quiet belief in it is two without it: nothing is gathered, asked of the model, or moved", async () => {
  const { belief } = await consolidationHouse(3);
  await setAgeing(true);
  await armed();
  const model = gistModel();
  assert.equal(await consolidateRelatedObservations(t.env, 3, model.generate), 0);
  assert.deepEqual(model.calls, []);
  assert.deepEqual(await archivedIds(), []);
  assert.equal(await count("deep_moves"), 0);
  assert.equal(await count("consolidation_groups"), 0);
  assert.equal(await count("observations", `id = ${belief} AND archived_at IS NULL`), 1);
});

test("(38) a mind not armed, or with ageing off, is consolidated as it was: the belief goes with its cluster", async () => {
  for (const mode of ["not armed", "off"] as const) {
    await reset(t);
    const { cluster, belief } = await consolidationHouse(4);
    await setAgeing(mode === "off" ? false : true);
    if (mode === "off") await armed();
    assert.deepEqual(await readAgeingHoldStrict(t.env), [], mode);
    assert.equal(await consolidateRelatedObservations(t.env, 3, gistModel().generate), 1, mode);
    assert.deepEqual(await archivedIds(), cluster, mode);
    assert.ok((await movedIds()).includes(belief), mode);
  }
});

test("(38) what the deep pass holds beyond the quiet is held here too: a belief brought back lately, a belief held in its grace", async () => {
  const { cluster } = await consolidationHouse(5);
  const [back, grace] = [cluster[0], cluster[1]];
  await setAgeing(true);
  await armed(100);
  // The first was quiet and its overturn retracted lately; the second is in ageing_held.
  const id = (await one<{ id: number }>(`SELECT id FROM memory_links WHERE kind = 'overturned'`)).id;
  await withTx(t.env, (tx) => retractLink(tx, mcpContext({ knownAs: "lived" }), id, "it was so after all"));
  await t.db.query(`INSERT INTO ageing_held (obs_id, quiet_at) VALUES ($1, NOW() - interval '2 days')`, [grace]);
  assert.deepEqual((await readAgeingHoldStrict(t.env)).sort((a, b) => a - b), [back, grace]);

  assert.equal(await consolidateRelatedObservations(t.env, 3, gistModel().generate), 1);
  assert.deepEqual(await archivedIds(), cluster.slice(2));
});

test("(38) the move statement leaves a held memory and is the text it was with no hold; moved short of its cluster, the caller rolls back", async () => {
  assert.deepEqual(consolidationMoveStatement([4, 5, 6]), consolidationMoveStatement([4, 5, 6], []));
  const held = consolidationMoveStatement([4, 5, 6], [5, -2, 1.5, 5]);
  assert.match(held.sql, /AND id <> ALL\(ARRAY\[5\]::int\[\]\)\s+RETURNING id/);
  assert.equal(new Set(held.sql.match(/\$\d+/g)).size, held.binds.length);
  assert.deepEqual(held.binds, consolidationMoveStatement([4, 5, 6]).binds);

  const { cluster } = await consolidationHouse(3);
  const { sql, binds } = consolidationMoveStatement(cluster, [cluster[1]]);
  assert.equal(Number((await dbOf(t.env).one(sql, binds))?.n), 2, "one of the three is held, so the caller sees fewer moved than gathered");
  assert.deepEqual(await archivedIds(), [cluster[0], cluster[2]]);
});

test("(38) in proposal mode a quiet belief is not gathered or offered in a gist, and accepting a gist moves nothing", async () => {
  const { cluster, belief } = await consolidationHouse(4);
  await setAgeing(true);
  await armed();
  await t.db.query(
    `INSERT INTO mind_settings (key, value) VALUES ('forgetting', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [JSON.stringify({ light: { age: 30, untouched: 30 }, medium: { age: 180, untouched: 90 }, per_night: 50, consolidation: "propose" })]);
  const model = gistModel();
  assert.equal(await consolidateRelatedObservations(t.env, 3, model.generate), 0);
  const [offer] = await rows<{ id: number; detail: { members: number[] } }>(`SELECT id, detail FROM daemon_proposals WHERE proposal_type = 'consolidation'`);
  assert.deepEqual(offer.detail.members, cluster.filter((id) => id !== belief));
  assert.ok(!model.calls[0].includes("the rowan memory 0,"), "the belief is not sent to the model");
  assert.deepEqual(await archivedIds(), []);
  assert.ok((await handleMindProposals(t.env, { action: "accept", proposal_id: offer.id })).includes("accepted"));
  assert.deepEqual(await archivedIds(), [], "accepting only keeps the gist beside its memories");
  assert.equal(await count("deep_moves"), 0);
  assert.equal(await count("observations", `id = ${belief} AND archived_at IS NULL`), 1);
  assert.equal(await count("observations", `id = ${belief} AND linked_at IS NOT NULL`), 0, "and the belief is not touched by it");
});

test("(38) in proposal mode a cluster of three with a quiet belief in it is not offered; a mind not armed is offered the whole", async () => {
  const { cluster } = await consolidationHouse(3);
  await t.db.query(
    `INSERT INTO mind_settings (key, value) VALUES ('forgetting', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [JSON.stringify({ light: { age: 30, untouched: 30 }, medium: { age: 180, untouched: 90 }, per_night: 50, consolidation: "propose" })]);
  await setAgeing(true);
  await armed();
  const model = gistModel();
  await consolidateRelatedObservations(t.env, 3, model.generate);
  assert.deepEqual(model.calls, []);
  assert.equal(await count("daemon_proposals", "proposal_type = 'consolidation'"), 0);
  await t.db.exec(`TRUNCATE ageing_armed`);
  await consolidateRelatedObservations(t.env, 3, model.generate);
  const [offer] = await rows<{ detail: { members: number[] } }>(`SELECT detail FROM daemon_proposals WHERE proposal_type = 'consolidation'`);
  assert.deepEqual(offer.detail.members, cluster);
});

test("(38) consolidation reads the hold and does not keep it: only the deep pass writes ageing_held", async () => {
  const { cluster, belief } = await consolidationHouse(4);
  await setAgeing(true);
  await armed();
  assert.equal(await consolidateRelatedObservations(t.env, 3, gistModel().generate), 1);
  assert.equal(await count("ageing_held"), 0);
  // The deep pass's own run keeps it.
  assert.deepEqual(await ageingHoldForDeepPass(t.env), [belief]);
  assert.equal(await count("ageing_held"), 1);
  void cluster;
});
