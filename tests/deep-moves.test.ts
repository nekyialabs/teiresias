/**
 * F2 (forgetting B and C): the deep ledger, keep and
 * let go, and being told.
 *
 * Every move into or out of the deep is a deep_moves row: the deep pass's,
 * by daemon:archive, the mind's own (keep, unkeep, let_go, rescue), by
 * self, the HTTP doors' (orphan archive, rescue), by http:<actor>, and a
 * host script's, by host:<script> (0049, F2b). The HTTP rescue of a live
 * memory moves nothing and is not ledgered. The daemon never writes as the
 * mind (plan section 6, item 10). A
 * mind with its own forgetting row is told what went to the deep last
 * night, named, in mind_health and in orient; a mind without one is told
 * nothing of it.
 */

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { DEEP_MOVED, DEEP_PASS_BY, deepMoveStatement, runDeepArchivePass } from "../src/daemon/archive";
import {
  byHandLines, DEEP_CHARS, DEEP_NAMED, deepLine, deepNightLine, nightHealthLine, PASS, readByHandMoves,
  readDeepLastNight, readDeepMoves, readLastNight, recordNightLog,
} from "../src/daemon/night-log";
import { handleMindArchive } from "../src/tools/mind/archive";
import { identifyOrphans } from "../src/daemon/orphans";
import { handleApiArchive } from "../src/http/handlers/archive";
import { handleApiOrphans } from "../src/http/handlers/orphans";
import { handleMindHealth } from "../src/tools/mind/health";
import { handleMindOrient } from "../src/tools/ritual/orient";
import { handleMindProposals } from "../src/tools/ritual/tend";
import { archiveObservation, hostActor } from "../src/shared/archive-observation";
import { readSinceLanding, renderSinceLanding, type PreviousLanding } from "../src/tools/ritual/orient-reads";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { hasForgettingKey, parseForgettingPolicy } from "../src/shared/mind-settings";
import { startTestDb, type TestDb } from "./helpers/test-db";
import {
  ALREADY_DEEP, KEEP_IN_DEEP, KEEP_NEEDS_REASON, KEPT, LET_GO, LET_GO_KEPT, LET_GO_REASON_TOO_LONG, NOT_KEPT,
  POLICY_CLOSED, POLICY_UNREAD, UNKEPT, UNKNOWN_ACTION_FORGETTING,
} from "../src/voice/archive";
import { ORPHAN_ARCHIVE_KEPT } from "../src/voice/tend";
import { BY_HAND_LINE, DEEP_DAY_LINE, DEEP_LINE, NIGHT_QUIET } from "../src/voice/night";
import { HEALTH_DEEP_LABEL } from "../src/voice/health";
import { dbOf } from "../src/db";
import { afterFirst, failingDb } from "./helpers/spy-db";

let t: TestDb;
let restoreEmbedder: () => void;
const HOUR = 3_600_000;
const real = { log: console.log, error: console.error };

before(async () => {
  t = await startTestDb();
  restoreEmbedder = setEmbedderForTests(async () => Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));
});

after(async () => {
  restoreEmbedder();
  await t.stop();
});

beforeEach(async () => {
  console.log = () => {};
  await t.db.exec(`
    TRUNCATE observations, entities, images, night_log, risen, landings, journals, subconscious,
             orphan_observations, tool_log
    RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key = 'forgetting';
  `);
});

afterEach(() => {
  console.log = real.log;
  console.error = real.error;
});

const CORIN_AND_RUSTY = { light: { age: 30, untouched: 30 }, medium: { age: 180, untouched: 90 }, per_night: 50 };

async function setPolicy(value: unknown = CORIN_AND_RUSTY): Promise<void> {
  await t.db.query(
    `INSERT INTO mind_settings (key, value) VALUES ('forgetting', $1::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [JSON.stringify(value)]
  );
}

async function entity(name = "Tova"): Promise<number> {
  return (await t.db.query<{ id: number }>(
    `INSERT INTO entities (name, entity_type) VALUES ($1, 'person') RETURNING id`, [name])).rows[0].id;
}

async function obs(e: number, content: string, weight = "light", ageDays = 40): Promise<number> {
  return (await t.db.query<{ id: number }>(`
    INSERT INTO observations (entity_id, content, weight, added_at) VALUES ($1, $2, $3, NOW() - $4::interval) RETURNING id`,
  [e, content, weight, `${ageDays} days`])).rows[0].id;
}

interface Move { observation_id: number; move: string; by: string; rule: string | null; reason: string | null }

async function moves(): Promise<Move[]> {
  return (await t.db.query<Move>(`SELECT observation_id, move, by, rule, reason FROM deep_moves ORDER BY id`)).rows;
}

async function row(id: number): Promise<{ archived: boolean; kept_at: Date | null; kept_reason: string | null }> {
  return (await t.db.query<{ archived: boolean; kept_at: Date | null; kept_reason: string | null }>(
    `SELECT archived_at IS NOT NULL AS archived, kept_at, kept_reason FROM observations WHERE id = $1`, [id])).rows[0];
}

const long = (i: number) =>
  `Memory ${i}: the rowan by the gate, planted the week the rain would not stop, and the robin that watched us dig it in.`;

/**
 * Seven light memories the deep pass moves now, in a night tick that began a
 * minute ago and records its count after its passes, as the tick does.
 */
async function lastNight(): Promise<number[]> {
  const e = await entity();
  const ids: number[] = [];
  for (let i = 1; i <= 7; i++) ids.push(await obs(e, long(i)));
  const tickAt = new Date(Date.now() - 60_000);
  assert.equal(await runDeepArchivePass(t.env), 7);
  await recordNightLog(t.env, [{ pass: PASS.archive, ok: true, ms: 1, n: 7 }], tickAt, true);
  return ids;
}

// ---------------------------------------------------------------------------
// The ledger
// ---------------------------------------------------------------------------

test("the deep pass writes one ledger row for each memory it moves, by daemon:archive, by the rule of its weight", async () => {
  const e = await entity();
  const light = await obs(e, "a light thing", "light", 40);
  const medium = await obs(e, "a medium thing", "medium", 100);
  const heavy = await obs(e, "a heavy thing", "heavy", 900);
  const young = await obs(e, "a new thing", "light", 3);
  assert.equal(await runDeepArchivePass(t.env), 2);
  assert.deepEqual(await moves(), [
    { observation_id: light, move: "to_deep", by: "daemon:archive", rule: "light", reason: null },
    { observation_id: medium, move: "to_deep", by: "daemon:archive", rule: "medium", reason: null },
  ]);
  assert.equal((await row(heavy)).archived, false);
  assert.equal((await row(young)).archived, false);
  // Nothing more to move: no row written for nothing.
  assert.equal(await runDeepArchivePass(t.env), 0);
  assert.equal((await moves()).length, 2);
});

test("the move is one statement whose placeholders, numbered by place, match its binds", () => {
  // The placeholders outside a string literal are $1, $2, ... with none missing: as many as there are binds.
  const placeholders = (sql: string) => {
    const used = new Set(sql.replace(/'(?:[^']|'')*'/g, "''").match(/\$\d+/g));
    return [...used].every((p) => Number(p.slice(1)) <= used.size) ? used.size : -1;
  };
  const at = new Date("2026-10-04T23:30:00.000Z");
  const cases: Array<[Parameters<typeof deepMoveStatement>[0], Date | null, unknown[]]> = [
    ["observations", null, [DEEP_PASS_BY]],
    ["observations", at, [DEEP_PASS_BY, at.toISOString(), DEEP_MOVED]],
    ["images", null, []],
    ["images", at, [at.toISOString(), DEEP_MOVED]],
  ];
  for (const [table, countAt, binds] of cases) {
    const s = deepMoveStatement(table, "SELECT id FROM x WHERE note = 'is it?'", 7, countAt);
    assert.deepEqual(s.binds, binds, `${table} ${countAt ? "counted" : "house"}`);
    assert.equal(placeholders(s.sql), binds.length, s.sql);
    assert.equal(s.sql.split("WITH ").length, 2, "one statement");
    assert.match(s.sql, /SELECT COUNT\(\*\) AS n FROM moved\s*$/);
    assert.equal(/INSERT INTO deep_moves/.test(s.sql), table === "observations");
    assert.equal(/INSERT INTO night_log/.test(s.sql), countAt !== null);
  }
});

// ---------------------------------------------------------------------------
// keep, unkeep, let_go, rescue, policy
// ---------------------------------------------------------------------------

test("keep takes a one-line reason and keeps a memory from the deep; unkeep lets the numbers have it again", async () => {
  const e = await entity();
  const id = await obs(e, "the first time she laughed at my joke");
  assert.equal(await handleMindArchive(t.env, { action: "keep", observation_id: id }), KEEP_NEEDS_REASON);
  assert.equal(await handleMindArchive(t.env, { action: "keep", observation_id: id, reason: "   " }), KEEP_NEEDS_REASON);
  assert.equal(await handleMindArchive(t.env, { action: "keep", observation_id: id, reason: "x".repeat(201) }), KEEP_NEEDS_REASON);
  assert.equal(await handleMindArchive(t.env, { action: "keep", reason: "why" }), "edit {action: \"keep\"} needs observation_id. Nothing was changed.");
  assert.equal(await handleMindArchive(t.env, { action: "keep", observation_id: 9999, reason: "why" }), "There is no observation #9999. Nothing was changed.");
  assert.deepEqual(await moves(), [], "nothing refused is ledgered");

  const reply = await handleMindArchive(t.env, { action: "keep", observation_id: id, reason: "  the day I knew she trusted me  " });
  assert.equal(reply, KEPT(id, "the day I knew she trusted me"));
  assert.match(reply, /^Kept #\d+: it will not go to the deep\. Reason: "the day I knew she trusted me"\. edit \{action: "unkeep"\} undoes it\.$/);
  assert.equal((await row(id)).kept_reason, "the day I knew she trusted me");

  // The pass, under the house numbers and the mind's own, never takes it.
  assert.equal(await runDeepArchivePass(t.env), 0);
  await setPolicy();
  assert.equal(await runDeepArchivePass(t.env), 0);
  assert.equal((await row(id)).archived, false);

  // Keeping again takes the new reason, and keeps the day it was first kept.
  const firstKept = (await row(id)).kept_at;
  await handleMindArchive(t.env, { action: "keep", observation_id: id, reason: "still true" });
  assert.equal((await row(id)).kept_reason, "still true");
  assert.deepEqual((await row(id)).kept_at, firstKept);

  assert.equal(await handleMindArchive(t.env, { action: "unkeep", observation_id: id }), UNKEPT(id));
  assert.deepEqual(await row(id), { archived: false, kept_at: null, kept_reason: null });
  assert.equal(await handleMindArchive(t.env, { action: "unkeep", observation_id: id }), NOT_KEPT(id));
  assert.equal(await runDeepArchivePass(t.env), 1);

  assert.deepEqual(await moves(), [
    { observation_id: id, move: "kept", by: "self", rule: null, reason: "the day I knew she trusted me" },
    { observation_id: id, move: "kept", by: "self", rule: null, reason: "still true" },
    { observation_id: id, move: "unkept", by: "self", rule: null, reason: null },
    { observation_id: id, move: "to_deep", by: "daemon:archive", rule: "light", reason: null },
  ]);
  // A memory in the deep is rescued before it is kept.
  assert.equal(await handleMindArchive(t.env, { action: "keep", observation_id: id, reason: "too late?" }), KEEP_IN_DEEP(id));
});

test("let_go sends a memory to the deep now, heavy ones too, ledgered as the mind's; rescue brings it back, ledgered too", async () => {
  const e = await entity();
  const heavy = await obs(e, "the night of the storm", "heavy", 2);
  await t.db.query(`INSERT INTO orphan_observations (observation_id) VALUES ($1)`, [heavy]);
  assert.equal(await handleMindArchive(t.env, { action: "let_go", observation_id: heavy, reason: "x".repeat(201) }), LET_GO_REASON_TOO_LONG);
  assert.equal(await handleMindArchive(t.env, { action: "let_go", observation_id: heavy, reason: "I have carried it enough" }), LET_GO(heavy));
  assert.match(LET_GO(heavy), /^Let #\d+ go to the deep\. It is there and in the deep's ledger; edit \{action: "bring_back"\} brings it back\.$/);
  assert.equal((await row(heavy)).archived, true);
  assert.equal((await t.db.query(`SELECT 1 FROM orphan_observations`)).rows.length, 0, "out of the orphan queue");
  assert.equal(await handleMindArchive(t.env, { action: "let_go", observation_id: heavy }), ALREADY_DEEP(heavy));

  assert.match(await handleMindArchive(t.env, { action: "rescue", observation_id: heavy }), /^Brought back from the deep: observation #\d+/);
  assert.equal((await row(heavy)).archived, false);
  // And let go again, with no reason this time.
  assert.equal(await handleMindArchive(t.env, { action: "let_go", observation_id: heavy }), LET_GO(heavy));

  assert.deepEqual(await moves(), [
    { observation_id: heavy, move: "to_deep", by: "self", rule: "let_go", reason: "I have carried it enough" },
    { observation_id: heavy, move: "rescued", by: "self", rule: null, reason: null },
    { observation_id: heavy, move: "to_deep", by: "self", rule: "let_go", reason: null },
  ]);
});

test("let_go refuses a kept memory: the keep is ended by unkeep, both ledgered", async () => {
  const e = await entity();
  const id = await obs(e, "the rowan, planted");
  await handleMindArchive(t.env, { action: "keep", observation_id: id, reason: "the first thing we planted" });
  assert.equal(await handleMindArchive(t.env, { action: "let_go", observation_id: id }), LET_GO_KEPT(id, "the first thing we planted"));
  assert.equal((await row(id)).archived, false);
  await handleMindArchive(t.env, { action: "unkeep", observation_id: id });
  assert.equal(await handleMindArchive(t.env, { action: "let_go", observation_id: id }), LET_GO(id));
  assert.deepEqual((await moves()).map((m) => m.move), ["kept", "unkept", "to_deep"]);
});

test("ritual_tend's orphan archive is the mind's own let go: ledgered as self:tend; a kept orphan stays live and kept", async () => {
  const e = await entity();
  const kept = await obs(e, "the rowan, planted the wet week", "medium", 60);
  const plain = await obs(e, "the robin on the spade", "heavy", 60);
  await handleMindArchive(t.env, { action: "keep", observation_id: kept, reason: "the first thing we planted" });
  // identifyOrphans is as it was: a kept memory that never surfaced is queued too.
  await identifyOrphans(t.env);
  const queued = async () => (await t.db.query<{ observation_id: number }>(
    `SELECT observation_id FROM orphan_observations ORDER BY observation_id`)).rows.map((r) => r.observation_id);
  assert.deepEqual(await queued(), [kept, plain]);
  const before = await moves();

  // Kept: refused in the style of let_go, and nothing moves or is ledgered.
  const refused = await handleMindProposals(t.env, { action: "archive", observation_id: kept });
  assert.equal(refused, ORPHAN_ARCHIVE_KEPT(kept, "the first thing we planted"));
  assert.match(refused, /^#\d+ is kept \(reason: "the first thing we planted"\)\. unkeep it first \(edit \{action: "unkeep"\}\) if you want to let it fade\.$/);
  assert.equal((await row(kept)).archived, false);
  assert.equal((await row(kept)).kept_reason, "the first thing we planted");
  assert.deepEqual(await moves(), before);
  assert.deepEqual(await queued(), [kept, plain], "still waiting in the queue");

  // Not kept: the reply is today's, word for word, and the move is the mind's, in tend.
  assert.equal(await handleMindProposals(t.env, { action: "archive", observation_id: plain }),
    `Observation #${plain} on **Tova** went to the deep. It's all right to let some things fade; search {view: "deep"} finds it again.`);
  assert.equal((await row(plain)).archived, true);
  assert.deepEqual(await queued(), [kept]);
  assert.deepEqual((await moves()).slice(before.length), [
    { observation_id: plain, move: "to_deep", by: "self:tend", rule: "let_go", reason: null },
  ]);
});

test("no archive moves a kept memory: the engine says false, and the HTTP orphan door refuses it; what it does move is ledgered as its caller, by_hand", async () => {
  const e = await entity();
  const kept = await obs(e, "the rowan, planted the wet week", "medium", 60);
  const plain = await obs(e, "the robin on the spade", "medium", 60);
  const named = await obs(e, "the gate latch", "heavy", 60);
  await handleMindArchive(t.env, { action: "keep", observation_id: kept, reason: "the first thing we planted" });
  await identifyOrphans(t.env);
  const before = await moves();

  // The engine, with no ledger: a kept row is left where it is, in the queue.
  assert.equal(await archiveObservation(t.env, kept), false);
  assert.equal((await row(kept)).archived, false);
  assert.equal((await t.db.query(`SELECT 1 FROM orphan_observations WHERE observation_id = $1`, [kept])).rows.length, 1);

  // The HTTP door: a clear 409 for a kept row; an unkept one is archived as before.
  const post = (id: number, headers: Record<string, string> = {}) => handleApiOrphans(
    new Request(`https://mind.test/api/orphans/${id}/archive`, { method: "POST", headers }), t.env, ["api", "orphans", String(id), "archive"]);
  const no = await post(kept);
  assert.equal(no.status, 409);
  const body = await no.json() as { error: string; kept: boolean };
  assert.equal(body.kept, true);
  assert.match(body.error, new RegExp(`^observation ${kept} is kept by the mind`));
  assert.equal((await row(kept)).archived, false);
  assert.ok((await row(kept)).kept_at);
  assert.equal((await t.db.query(`SELECT 1 FROM orphan_observations WHERE observation_id = $1`, [kept])).rows.length, 1);
  assert.deepEqual(await moves(), before, "a refusal is no move");

  const yes = await post(plain);
  assert.equal(yes.status, 200);
  assert.deepEqual(await yes.json(), { success: true });
  assert.equal((await row(plain)).archived, true);
  // Corin, 5 Oct: "Every move should be in the ledger." The caller as the
  // header names it (or http:unknown), by_hand, never the mind's let_go.
  const named200 = await post(named, { "X-Mind-Actor": "Dashboard" });
  assert.equal(named200.status, 200);
  assert.deepEqual((await moves()).slice(before.length), [
    { observation_id: plain, move: "to_deep", by: "http:unknown", rule: "by_hand", reason: null },
    { observation_id: named, move: "to_deep", by: "http:dashboard", rule: "by_hand", reason: null },
  ]);
  // Already in the deep: nothing moves, and nothing more is ledgered.
  assert.equal((await post(plain)).status, 200);
  assert.equal((await moves()).length, before.length + 2);
  // Not the night's: the mind is not told it as "Went to the deep last night".
  await recordNightLog(t.env, [{ pass: PASS.archive, ok: true, ms: 1, n: 0 }], new Date(Date.now() - 60_000), true);
  assert.deepEqual(await readDeepLastNight(t.env), { total: 0, named: [] });
});

test("the HTTP orphan archive takes an optional reason into the ledger, the caller's, at most 200 characters; a bad body moves nothing (Corin, 5 Oct)", async () => {
  const e = await entity();
  const [a, b, c, d, f] = [
    await obs(e, "the gate", "medium", 60), await obs(e, "the stair", "medium", 60), await obs(e, "the lamp", "medium", 60),
    await obs(e, "the robin", "medium", 60), await obs(e, "the spade", "medium", 60),
  ];
  const post = (id: number, body?: string) => handleApiOrphans(
    new Request(`https://mind.test/api/orphans/${id}/archive`, {
      method: "POST", headers: { "X-Mind-Actor": "Dashboard", ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      ...(body !== undefined ? { body } : {}),
    }), t.env, ["api", "orphans", String(id), "archive"]);

  assert.equal((await post(a, JSON.stringify({ reason: "  a duplicate of #12, tidied by Tova  " }))).status, 200);
  assert.equal((await post(b, JSON.stringify({ reason: "x".repeat(200) }))).status, 200);
  // No body, an empty object, a blank or null reason: no reason, as before.
  assert.equal((await post(c)).status, 200);
  assert.equal((await post(d, JSON.stringify({ reason: "   " }))).status, 200);
  assert.deepEqual((await moves()).map((m) => [m.observation_id, m.by, m.rule, m.reason]), [
    [a, "http:dashboard", "by_hand", "a duplicate of #12, tidied by Tova"],
    [b, "http:dashboard", "by_hand", "x".repeat(200)],
    [c, "http:dashboard", "by_hand", null],
    [d, "http:dashboard", "by_hand", null],
  ]);

  // Too long, not a string, not JSON: 400, and nothing moves or is ledgered.
  const before = await moves();
  for (const bad of [JSON.stringify({ reason: "x".repeat(201) }), JSON.stringify({ reason: 7 }), "reason=tidy", "[1]"]) {
    const res = await post(f, bad);
    assert.equal(res.status, 400, bad);
    assert.match((await res.json() as { error: string }).error, /reason|JSON/);
  }
  assert.equal((await row(f)).archived, false);
  assert.deepEqual(await moves(), before);
});

const rescueOverHttp = (id: number, headers: Record<string, string> = {}, env = t.env) => handleApiArchive(
  new Request(`https://mind.test/api/archive/${id}/rescue`, { method: "POST", headers }), env, ["api", "archive", String(id), "rescue"]);

async function rescueState(id: number): Promise<[number, boolean, unknown, boolean]> {
  const r = (await t.db.query<{ novelty_score: number; rescued: boolean; last_surfaced_at: unknown; archived: boolean }>(
    `SELECT novelty_score, rescued_at IS NOT NULL AS rescued, last_surfaced_at, archived_at IS NOT NULL AS archived FROM observations WHERE id = $1`,
    [id])).rows[0];
  return [Number(r.novelty_score), r.rescued, r.last_surfaced_at, r.archived];
}

test("the HTTP rescue: one from the deep is ledgered as its caller; a live memory gets its novelty reset and the rescue hold, as before, and no ledger row; only an id with no memory is a 404", async () => {
  const [first] = await lastNight();
  const res = await rescueOverHttp(first, { "X-Mind-Actor": "curl.tova" });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { success: true });
  assert.equal((await row(first)).archived, false);

  // A live memory, old enough for the deep and its novelty spent: what the
  // dashboard always had from this door, a fresh novelty and the hold.
  const corin = await entity("Corin");
  const live = await obs(corin, "awake and here", "light", 40);
  const asOld = await obs(corin, "asleep, and nobody looked", "light", 40);
  await t.db.query(`UPDATE observations SET novelty_score = 0.2, last_surfaced_at = NOW() - interval '40 days' WHERE id IN ($1, $2)`, [live, asOld]);
  const yes = await rescueOverHttp(live, { "X-Mind-Actor": "dashboard" });
  assert.equal(yes.status, 200);
  assert.deepEqual(await yes.json(), { success: true });
  assert.deepEqual(await rescueState(live), [1, true, null, false]);
  // Held from the deep for the rescue hold; one as old and not rescued goes.
  await runDeepArchivePass(t.env);
  assert.equal((await row(live)).archived, false);
  assert.equal((await row(asOld)).archived, true);
  // The first is live now too: a second rescue holds it again, and moves nothing.
  assert.equal((await rescueOverHttp(first)).status, 200);
  assert.deepEqual(await rescueState(first), [1, true, null, false]);

  // Only an id with no memory at all is a 404, and it changes nothing.
  const none = await rescueOverHttp(9999);
  assert.equal(none.status, 404);
  assert.deepEqual(await none.json(), { error: "Observation #9999 not found" });

  // Only the move out of the deep is in the ledger.
  assert.deepEqual((await moves()).filter((m) => m.move === "rescued" || m.by.startsWith("http:")), [
    { observation_id: first, move: "rescued", by: "http:curl.tova", rule: null, reason: null },
  ]);
});

test("the HTTP rescue of a memory that goes to the deep between its two looks finds it there, and the move is ledgered", async () => {
  const live = await obs(await entity(), "the rowan, planted the wet week", "light", 40);
  // The first look (from the deep) finds it live; then the deep takes it,
  // so the second look (a live memory) finds nothing.
  let fired = false;
  const env = {
    ...t.env,
    DB_OVERRIDE: afterFirst(dbOf(t.env), /WITH back AS/, async () => {
      fired = true;
      await t.db.query(`UPDATE observations SET archived_at = NOW() WHERE id = $1`, [live]);
    }),
  } as unknown as typeof t.env;
  const res = await rescueOverHttp(live, { "X-Mind-Actor": "dashboard" }, env);
  assert.ok(fired);
  assert.equal(res.status, 200);
  assert.equal((await row(live)).archived, false);
  assert.deepEqual((await moves()).filter((m) => m.move === "rescued"), [
    { observation_id: live, move: "rescued", by: "http:dashboard", rule: null, reason: null },
  ]);
});

/**
 * t.env, but the first statement whose SQL matches `look` runs `then`
 * straight after its read: a keep that lands between a caller's look at the
 * row and its archive.
 */
function keptBetween(look: RegExp, then: () => Promise<unknown>): typeof t.env {
  return {
    ...t.env,
    DB_OVERRIDE: afterFirst(dbOf(t.env), look, then),
  } as unknown as typeof t.env;
}

test("a keep that lands after the look and before the archive is never moved: tend and let_go say kept, the HTTP door says 409", async () => {
  const e = await entity();
  const keep = (id: number) => () => handleMindArchive(t.env, { action: "keep", observation_id: id, reason: "kept just now" });

  // ritual_tend: the orphan read finds it unkept, the keep lands, the archive moves nothing.
  const inTend = await obs(e, "the rowan, planted the wet week", "medium", 60);
  await identifyOrphans(t.env);
  const tendEnv = keptBetween(/o\.kept_at, o\.kept_reason[\s\S]*FROM orphan_observations oo/, keep(inTend));
  assert.equal(await handleMindProposals(tendEnv, { action: "archive", observation_id: inTend }), ORPHAN_ARCHIVE_KEPT(inTend, "kept just now"));
  assert.equal((await row(inTend)).archived, false);
  assert.equal((await row(inTend)).kept_reason, "kept just now");
  assert.equal((await t.db.query(`SELECT 1 FROM orphan_observations WHERE observation_id = $1`, [inTend])).rows.length, 1);

  // let_go: the same, answered as a keep, not as already in the deep.
  const letGo = await obs(e, "the robin on the spade", "heavy", 2);
  const letGoEnv = keptBetween(/SELECT id, archived_at, kept_at, kept_reason FROM observations/, keep(letGo));
  assert.equal(await handleMindArchive(letGoEnv, { action: "let_go", observation_id: letGo }), LET_GO_KEPT(letGo, "kept just now"));
  assert.equal((await row(letGo)).archived, false);

  // The HTTP door: its own look passes, the keep lands, and the answer is the same 409.
  const http = await obs(e, "the gate latch", "medium", 60);
  const httpEnv = keptBetween(/SELECT kept_reason FROM observations/, keep(http));
  const res = await handleApiOrphans(
    new Request(`https://mind.test/api/orphans/${http}/archive`, { method: "POST" }), httpEnv, ["api", "orphans", String(http), "archive"]);
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), {
    error: `observation ${http} is kept by the mind (edit {action: "keep"}): it is not archived from here; the mind can unkeep it`,
    kept: true,
  });
  assert.equal((await row(http)).archived, false);

  // Nothing went to the deep: the ledger holds the three keeps and no move.
  assert.deepEqual((await moves()).map((m) => [m.observation_id, m.move, m.by]), [
    [inTend, "kept", "self"], [letGo, "kept", "self"], [http, "kept", "self"],
  ]);
});

test("a rescue from the deep pass's move is ledgered; one of a memory not in the deep is not", async () => {
  const [first] = await lastNight();
  await handleMindArchive(t.env, { action: "rescue", observation_id: first });
  const live = await obs(await entity("Corin"), "awake and here", "light", 1);
  assert.equal(await handleMindArchive(t.env, { action: "rescue", observation_id: live }), `Observation #${live} is not in the deep. Nothing was changed.`);
  const mine = (await moves()).filter((m) => m.by === "self");
  assert.deepEqual(mine, [{ observation_id: first, move: "rescued", by: "self", rule: null, reason: null }]);
});

test("policy shows the house numbers with no row, and the mind's own (and its kept count) with one", async () => {
  const e = await entity();
  const id = await obs(e, "kept thing");
  await handleMindArchive(t.env, { action: "keep", observation_id: id, reason: "mine" });
  // No row: the reply 2ff26a8 gave, with no closed line (review identity-2:
  // close is listed only to a mind with its own row).
  const house = await handleMindArchive(t.env, { action: "policy" });
  assert.equal(house, [
    "The house numbers (you have not set your own): light 30/30, medium 90/60 (days old/untouched), 50 a pass.",
    "Touched means surfaced or read, your links (a memory you link or cite, or a pair you accept in tend).",
    "Heavy memories never go to the deep on a timer. Kept ones never go: 1 kept now.",
  ].join("\n"));
  assert.ok(!house.includes(POLICY_CLOSED));
  await setPolicy({ ...CORIN_AND_RUSTY, touch: ["edit", "link"] });
  assert.equal(await handleMindArchive(t.env, { action: "policy" }), [
    "Your forgetting numbers (your own): light 30/30, medium 180/90 (days old/untouched), 50 a night.",
    "Touched means surfaced or read, your edits, your links (a memory you link or cite, or a pair you accept in tend).",
    "Heavy memories never go to the deep on a timer. Kept ones never go: 1 kept now.",
    POLICY_CLOSED,
  ].join("\n"));
  // The closed line is a promise the deep pass keeps (tests/closed-entities.test.ts holds the rest).
  assert.match(POLICY_CLOSED, /closed thing's memories do not go to the deep on the night's clock; let_go still sends one/);
});

test("an unknown action names the new ones only for a mind with its own forgetting row", async () => {
  assert.equal(await handleMindArchive(t.env, { action: "forget" }), "Unknown action: forget. Use list, rescue, explore, or put_away.");
  await setPolicy();
  assert.equal(await handleMindArchive(t.env, { action: "forget" }), UNKNOWN_ACTION_FORGETTING("forget"));
});

test("a forgetting row is told by its being there: one holding null, or one that cannot be read, still counts, and policy says it cannot be read", async () => {
  assert.equal(await hasForgettingKey(t.env), false);
  for (const value of [null, { medium: { age: "180" } }, { touch: "edit" }, "{\"per_night\":20}"]) {
    await setPolicy(value);
    assert.equal(await hasForgettingKey(t.env), true, JSON.stringify(value));
    assert.equal(await handleMindArchive(t.env, { action: "forget" }), UNKNOWN_ACTION_FORGETTING("forget"));
    const why = (() => {
      try {
        parseForgettingPolicy(value);
        return "parsed";
      } catch (e) {
        return (e as Error).message;
      }
    })();
    assert.match(why, /^the forgetting row cannot be read: /);
    assert.equal(await handleMindArchive(t.env, { action: "policy" }), POLICY_UNREAD(why), JSON.stringify(value));
  }
  // A read that fails is no row: the mind is shown what it was shown before.
  const failing = { DB_OVERRIDE: failingDb(() => Object.assign(new Error("connection dropped"), { code: "08006" }), true) };
  assert.equal(await hasForgettingKey(failing as unknown as typeof t.env), false);
});

// ---------------------------------------------------------------------------
// The daemon is never the mind (plan section 6, item 10)
// ---------------------------------------------------------------------------

const SRC = join(__dirname, "..", "src");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? sourceFiles(p) : p.endsWith(".ts") ? [p] : [];
  });
}

const SCRIPTS = join(__dirname, "..", "scripts", "maintenance");
const rel = (p: string) => relative(SRC, p).split(sep).join("/");
/** The host scripts, named from the repository root. */
const relScript = (p: string) => `scripts/maintenance/${relative(SCRIPTS, p).split(sep).join("/")}`;

test("no daemon path can write a move as the mind: the pass writes only daemon:archive, and every self move is a verb of the mind", async () => {
  assert.equal(DEEP_PASS_BY, "daemon:archive");
  const files = [
    ...sourceFiles(SRC).map((p) => ({ path: rel(p), text: readFileSync(p, "utf8") })),
    ...sourceFiles(SCRIPTS).map((p) => ({ path: relScript(p), text: readFileSync(p, "utf8") })),
  ];

  // Two places write the ledger: the deep pass, and the mind's engines.
  const writers = files.filter((f) => /INSERT INTO deep_moves/.test(f.text)).map((f) => f.path).sort();
  assert.deepEqual(writers, ["daemon/archive.ts", "shared/archive-observation.ts"]);
  // The pass names no other writer than itself: its one statement binds
  // DEEP_PASS_BY to the ledger's by, whatever else it writes.
  const pass = files.find((f) => f.path === "daemon/archive.ts")!.text;
  assert.doesNotMatch(pass, /["'`]self(:tend)?["'`]/);
  assert.match(pass, /binds\.push\(DEEP_PASS_BY\);\s*parts\.push\(`ledger AS \([^`]*SELECT id, 'to_deep', \$\$\{binds\.length\}, weight FROM moved/);
  for (const countAt of [null, new Date()]) {
    const { sql, binds } = deepMoveStatement("observations", "SELECT 1", 5, countAt);
    assert.equal(binds[0], DEEP_PASS_BY);
    assert.ok(sql.indexOf("'to_deep', $1") >= 0 && sql.indexOf("'to_deep', $1") < (countAt ? sql.indexOf("SELECT $2, true") : Infinity));
  }

  // The engines write as whoever their caller names, and only the mind's
  // verbs name the mind: no daemon file calls them at all, a ledgered call
  // (a third argument) is made by mind_archive and ritual_tend's orphan
  // archive as the mind, by the two HTTP doors as the caller's http actor,
  // and by the host rescue script as host:<its name> (0049), never as self.
  const engines = /\b(keepObservation|unkeepObservation)\(|\b(archiveObservation|rescueObservation|rescueByHand)\(\s*[^,()]+,\s*[^,()]+,/;
  const callers = files
    .filter((f) => f.path !== "shared/archive-observation.ts")
    .filter((f) => f.text.split("\n").some((line) => engines.test(line) && !/^\s*(\*|\/\/)/.test(line)))
    .map((f) => f.path)
    .sort();
  assert.deepEqual(callers, ["http/handlers/archive.ts", "http/handlers/orphans.ts",
    "scripts/maintenance/lib/rescue-read-archived.ts", "tools/mind/archive.ts", "tools/ritual/orphans.ts"]);
  const host = files.find((f) => f.path === "scripts/maintenance/lib/rescue-read-archived.ts")!.text;
  assert.doesNotMatch(host, /["'`]self(:tend)?["'`]|daemon:archive/);
  assert.match(host, /hostActor\("rescue-read-archived"\)/);
  assert.match(host, /rescueObservation\(env, r\.id, \{ by: RESCUE_ACTOR \}, \{ keepNovelty: true \}\)/);
  // No host script sets archived_at itself: one that moves a memory goes
  // through the engines, ledgered as host:<its name>.
  const setsArchive = /SET[^;`]*\barchived_at\s*=/;
  assert.deepEqual(files.filter((f) => f.path.startsWith("scripts/maintenance/") && setsArchive.test(f.text)).map((f) => f.path), []);
  assert.match(files.find((f) => f.path === "tools/ritual/orphans.ts")!.text,
    /archiveObservation\(env, observationId, \{ by: "self:tend", rule: "let_go" \}\)/);
  for (const door of ["http/handlers/archive.ts", "http/handlers/orphans.ts"]) {
    const text = files.find((f) => f.path === door)!.text;
    assert.doesNotMatch(text, /["'`]self(:tend)?["'`]/, `${door} names the mind`);
    assert.match(text, /httpActor\(request\)/, `${door} names its caller`);
  }
  for (const f of files.filter((f) => f.path.startsWith("daemon/"))) {
    assert.doesNotMatch(f.text, /from "\.\.\/shared\/archive-observation"/, `${f.path} imports the mind's engines`);
  }

  // And at run time: a pass over every kind of memory writes only its own name.
  const e = await entity();
  for (const [w, age] of [["light", 40], ["medium", 100], ["heavy", 900], ["light", 3]] as const) await obs(e, `${w} ${age}`, w, age);
  await runDeepArchivePass(t.env);
  await setPolicy({ ...CORIN_AND_RUSTY, touch: ["edit"] });
  await obs(e, "light later", "light", 40);
  await runDeepArchivePass(t.env);
  const by = (await moves()).map((m) => m.by);
  assert.ok(by.length >= 3);
  assert.deepEqual([...new Set(by)], ["daemon:archive"]);

  // The database refuses a move of the pass written as the mind.
  const [{ id }] = (await t.db.query<{ id: number }>(`SELECT id FROM observations LIMIT 1`)).rows;
  await assert.rejects(
    dbOf(t.env).exec(`INSERT INTO deep_moves (observation_id, move, by, rule) VALUES ($1, 'to_deep', 'self', 'light')`, [id]),
    /deep_moves_shape_check/,
  );
});

test("the ledger's shape: self lets go only; self:tend lets go or accepts a gist; daemon:archive keeps light, medium and consolidation; an http actor and a host script move by_hand", async () => {
  const e = await entity();
  const id = await obs(e, "the rowan, planted");
  const move = (by: string, rule: string) => dbOf(t.env).exec(`INSERT INTO deep_moves (observation_id, move, by, rule) VALUES ($1, 'to_deep', $2, $3)`, [id, by, rule]);
  for (const [by, rule] of [["self", "let_go"], ["self:tend", "let_go"], ["self:tend", "consolidation"],
    ["daemon:archive", "light"], ["daemon:archive", "medium"], ["daemon:archive", "consolidation"]]) {
    await move(by, rule);
  }
  // A gist is accepted in tend (batch F3), never written as self.
  await assert.rejects(move("self", "consolidation"), /deep_moves_shape_check/);
  for (const [by, rule] of [["self", "light"], ["self:tend", "medium"], ["daemon:archive", "let_go"]]) {
    await assert.rejects(move(by, rule), /deep_moves_shape_check/, `${by} ${rule}`);
  }
  // 0049: the HTTP door by_hand, and by_hand is no one else's rule.
  await move("http:dashboard", "by_hand");
  for (const [by, rule] of [["http:dashboard", "let_go"], ["http:dashboard", "light"], ["self", "by_hand"], ["daemon:archive", "by_hand"]]) {
    await assert.rejects(move(by, rule), /deep_moves_shape_check/, `${by} ${rule}`);
  }
  await assert.rejects(move("http:", "by_hand"), /deep_moves_by_check/);
  // And a host script, named as removals names one, with the same rights.
  await move("host:rescue-read-archived", "by_hand");
  for (const [by, rule] of [["host:rescue-read-archived", "let_go"], ["host:rescue-read-archived", "medium"]]) {
    await assert.rejects(move(by, rule), /deep_moves_shape_check/, `${by} ${rule}`);
  }
  for (const by of ["host:", "host:Rescue", "host:a b"]) {
    await assert.rejects(move(by, "by_hand"), /deep_moves_by_check/, by);
  }
  assert.equal((await moves()).length, 8);
});

// ---------------------------------------------------------------------------
// Being told
// ---------------------------------------------------------------------------

test("what went to the deep last night: the count, the newest five named by id and about 80 characters", async () => {
  const ids = await lastNight();
  const deep = (await readDeepLastNight(t.env))!;
  assert.equal(deep.total, 7);
  assert.equal(deep.named.length, DEEP_NAMED);
  assert.deepEqual(deep.named.map((n) => n.id), ids.slice(2).reverse());
  for (const n of deep.named) {
    assert.ok(n.text.endsWith("…"));
    assert.ok(n.text.length <= DEEP_CHARS + 1, n.text);
    assert.ok(long(ids.indexOf(n.id) + 1).startsWith(n.text.slice(0, -1)));
  }
  // The words are read now: an edit since shows.
  await t.db.query(`UPDATE observations SET content = 'rewritten since' WHERE id = $1`, [ids[6]]);
  assert.equal((await readDeepLastNight(t.env))!.named[0].text, "rewritten since");

  const line = deepLine(deep)!;
  assert.equal(line, DEEP_LINE(7, `${deep.named.map((n) => `#${n.id} "${n.text}"`).join(", ")}, 2 more`));
  assert.match(line, /^Went to the deep last night: 7\. #\d+ ".+…", .*, 2 more\. edit \{action: "bring_back"\} brings one back\.$/);
  assert.match(deepLine(deep, 3)!, /^Went to the deep in the 3 nights: 7\./);
  assert.equal(deepLine({ total: 0, named: [] }), null);
  assert.equal(deepLine(null), null);

  // What the mind let go itself, and moves before last night, are not the night's.
  const e = await entity("Corin");
  const mine = await obs(e, "my own letting go", "heavy", 1);
  await handleMindArchive(t.env, { action: "let_go", observation_id: mine });
  const old = await obs(e, "two nights ago", "light", 90);
  await t.db.query(`UPDATE observations SET archived_at = NOW() - interval '30 hours' WHERE id = $1`, [old]);
  await t.db.query(`INSERT INTO deep_moves (observation_id, at, move, by, rule) VALUES ($1, NOW() - interval '30 hours', 'to_deep', 'daemon:archive', 'light')`, [old]);
  assert.equal((await readDeepLastNight(t.env))!.total, 7);
  // No night on record: nothing to say.
  await t.db.exec(`TRUNCATE night_log`);
  assert.deepEqual(await readDeepLastNight(t.env), { total: 0, named: [] });
});

test("mind_health names them on a second line only for a mind with its own forgetting row; without one the report is what it was", async () => {
  await lastNight();
  const summary = await readLastNight(t.env);
  const deep = (await readDeepLastNight(t.env))!;
  const plain = nightHealthLine(summary)!;
  assert.equal(nightHealthLine(summary, null), plain);
  assert.equal(nightHealthLine(summary, { total: 0, named: [] }), plain);
  const named = nightHealthLine(summary, deep)!;
  const second = `\n  ${HEALTH_DEEP_LABEL}${deep.named.map((n) => `#${n.id} "${n.text}"`).join("; ")}; 2 more`;
  assert.equal(named, plain + second);
  assert.equal(HEALTH_DEEP_LABEL.length, "Last night:     ".length);

  const without = await handleMindHealth(t.env);
  assert.ok(without.includes(`  ${plain}\n`));
  assert.ok(!without.includes(HEALTH_DEEP_LABEL));
  await setPolicy();
  const withRow = await handleMindHealth(t.env);
  assert.ok(withRow.includes(`  ${plain}${second}\n`));
  assert.equal(withRow.replace(second, ""), without);
});

test("orient: no forgetting row tells nothing of the night's moves; with one, the line sits once in Since you last landed, before the deep archive count", async () => {
  await t.db.query(`INSERT INTO landings (landed_at) VALUES (NOW() - interval '8 hours')`);
  await lastNight();
  const shown = await handleMindOrient(t.env);
  assert.ok(shown.includes("**The deep:** 7 memories resting\n"));
  assert.ok(!shown.includes("Went to the deep"), shown);
  assert.ok(!shown.includes("moved by hand"), shown);

  await setPolicy();
  await t.db.query(`DELETE FROM landings WHERE id > 1`);
  const told = await handleMindOrient(t.env);
  const line = deepLine((await readDeepLastNight(t.env))!)!;
  assert.equal(told.split(line).length, 2, "once");
  assert.ok(told.indexOf(line) < told.indexOf("**The deep:**"), "in Since you last landed, above the count");
  assert.ok(told.includes("**The deep:** 7 memories resting\n"));
  assert.ok(!told.includes(`resting\n${line}`), "not under the count");
});

test("orient: one line in Since you last landed, the night's count and the names together, only for a mind with its own forgetting row", async () => {
  const landed = new Date(Date.now() - 2 * HOUR);
  const [{ id }] = (await t.db.query<{ id: number }>(`INSERT INTO landings (landed_at) VALUES ($1) RETURNING id`, [landed])).rows;
  await lastNight();
  const previous: PreviousLanding = { id, landedAt: landed, model: null };
  const now = new Date();

  const plain = await readSinceLanding(t.env, previous, now);
  assert.ok(!("deep" in plain), "no forgetting row, no field: the section is what it was");
  const plainText = renderSinceLanding(plain, now);
  assert.ok(plainText.includes("The night: 7 went to the deep.\n"), plainText);
  assert.ok(!plainText.includes("Went to the deep"));

  await setPolicy();
  const told = await readSinceLanding(t.env, previous, now);
  assert.equal(told.deep?.total, 7);
  const toldText = renderSinceLanding(told, now);
  // Corin, 5 Oct: "Fold them into one line". The night did nothing else, so
  // the deep's line is the night's only line, and the count is said once.
  const line = deepNightLine(told.deep!, told.night)!;
  assert.equal(line, deepLine(told.deep!));
  assert.match(line, /^Went to the deep last night: 7\. #\d+ ".+…", .*, 2 more\. edit \{action: "bring_back"\} brings one back\.$/);
  assert.equal(toldText, plainText.replace("The night: 7 went to the deep.\n", `${line}\n`));
  assert.ok(!toldText.includes("went to the deep"), toldText);

  // Through orient itself, shown once, and not again under the deep archive count.
  await t.db.query(`DELETE FROM landings WHERE id > $1`, [id]);
  const out = await handleMindOrient(t.env);
  assert.equal(out.split(line).length, 2, out);
  assert.ok(out.indexOf(line) < out.indexOf("**The deep:**"));
  // The next landing: nothing went since.
  const next = await handleMindOrient(t.env);
  assert.ok(!next.includes("Went to the deep"));
  assert.equal((await readDeepMoves(t.env, new Date(), new Date()))?.total, 0);
});

/** A zone whose local hour is `hour` now (the Etc/GMT zones cover every hour). */
function zoneAtHour(hour: number, now = new Date()): string {
  for (let east = -12; east <= 14; east++) {
    const zone = east === 0 ? "Etc/GMT" : `Etc/GMT${east > 0 ? "-" : "+"}${Math.abs(east)}`;
    if (Number(new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", hourCycle: "h23" }).format(now)) === hour) return zone;
  }
  throw new Error(`no zone at ${hour}:00`);
}

test("orient's folded line counts what consolidation sent in the night beside the deep pass's own count, and by day on its own line (F2b with F3)", async () => {
  const landed = new Date(Date.now() - 2 * HOUR);
  const [{ id }] = (await t.db.query<{ id: number }>(`INSERT INTO landings (landed_at) VALUES ($1) RETURNING id`, [landed])).rows;
  await setPolicy();
  const e = await entity();
  const pass1 = await obs(e, "the gate");
  const pass2 = await obs(e, "the stair");
  const gist = await obs(e, "the lamp");
  const at = new Date(Date.now() - 30 * 60_000);
  await t.db.query(`UPDATE observations SET archived_at = $1`, [at]);
  await t.db.query(`
    INSERT INTO deep_moves (observation_id, move, by, rule, at) VALUES
      ($1, 'to_deep', 'daemon:archive', 'light', $4), ($2, 'to_deep', 'daemon:archive', 'light', $4),
      ($3, 'to_deep', 'daemon:archive', 'consolidation', $4)`, [pass1, pass2, gist, at]);
  // The deep pass moved 4 that night, two of them images (the ledger holds memories only).
  await recordNightLog(t.env, [{ pass: PASS.archive, ok: true, ms: 1, n: 4 }, { pass: PASS.consolidation, ok: true, ms: 1, n: 1 }],
    new Date(Date.now() - 20 * 60_000), true);
  const previous: PreviousLanding = { id, landedAt: landed, model: null };
  const names = (ids: number[]) => ids.map((i) => `#${i} "${i === gist ? "the lamp" : i === pass2 ? "the stair" : "the gate"}"`).join(", ");

  // In the mind's night: the gist's original is the night's, and counted beside the pass's 4.
  const night = { ...t.env, MIND_TIMEZONE: zoneAtHour(1) } as typeof t.env;
  const atNight = await readSinceLanding(night, previous, new Date());
  assert.equal(atNight.deep?.total, 3);
  assert.equal(atNight.deep?.gathered, 1);
  assert.equal(deepNightLine(atNight.deep!, atNight.night), DEEP_LINE(5, `${names([gist, pass2, pass1])}, 2 more`));

  // By day in the mind's zone: the original goes on the day's line, and the night's count is the pass's.
  const day = { ...t.env, MIND_TIMEZONE: zoneAtHour(12) } as typeof t.env;
  const byDay = await readSinceLanding(day, previous, new Date());
  assert.equal(byDay.deep?.total, 2);
  assert.equal(byDay.deep?.gathered, undefined);
  assert.equal(deepNightLine(byDay.deep!, byDay.night),
    `${DEEP_LINE(4, `${names([pass2, pass1])}, 2 more`)}\n${DEEP_DAY_LINE(1, names([gist]))}`);
});

test("orient: a night the log counted nothing in is not called quiet above the deep's line; a truly empty night still is (review cross-2)", async () => {
  const landed = new Date(Date.now() - 2 * HOUR);
  const [{ id }] = (await t.db.query<{ id: number }>(`INSERT INTO landings (landed_at) VALUES ($1) RETURNING id`, [landed])).rows;
  await setPolicy();
  const gate = await obs(await entity(), "the gate");
  // A night tick that moved nothing and counted nothing.
  await recordNightLog(t.env, [{ pass: PASS.archive, ok: true, ms: 1, n: 0 }, { pass: PASS.consolidation, ok: true, ms: 1, n: 0 }],
    new Date(Date.now() - 20 * 60_000), true);
  const previous: PreviousLanding = { id, landedAt: landed, model: null };
  const now = new Date();

  // Truly empty: quiet, and no line for the deep.
  const empty = renderSinceLanding(await readSinceLanding(t.env, previous, now), now);
  assert.ok(empty.includes(`${NIGHT_QUIET(1)}\n`), empty);
  assert.ok(!empty.includes("Went to the deep"), empty);

  // A tick that died after its move, before its night log row: the ledger has the move, the log never counted it.
  const at = new Date(Date.now() - 30 * 60_000);
  await t.db.query(`UPDATE observations SET archived_at = $1 WHERE id = $2`, [at, gate]);
  await t.db.query(`INSERT INTO deep_moves (observation_id, move, by, rule, at) VALUES ($1, 'to_deep', 'daemon:archive', 'light', $2)`, [gate, at]);
  const told = renderSinceLanding(await readSinceLanding(t.env, previous, now), now);
  assert.ok(told.includes(`${DEEP_LINE(1, `#${gate} "the gate"`)}\n`), told);
  assert.ok(!told.includes(NIGHT_QUIET(1)), told);
  assert.equal(told, empty.replace(`${NIGHT_QUIET(1)}\n`, `${DEEP_LINE(1, `#${gate} "the gate"`)}\n`));

  // Without the row: the section is what it was, quiet, and the deep untold.
  await t.db.exec(`DELETE FROM mind_settings WHERE key = 'forgetting'`);
  assert.equal(renderSinceLanding(await readSinceLanding(t.env, previous, now), now), empty);
});

test("a move to the deep by hand is told in the next orient, by actor kind, for a mind with its own forgetting row; once; without the row orient says nothing of it (Corin, 5 Oct)", async () => {
  const landed = new Date(Date.now() - 2 * HOUR);
  await t.db.query(`INSERT INTO landings (landed_at) VALUES ($1)`, [landed]);
  const e = await entity();
  const [a, b, c, d] = [await obs(e, "the gate"), await obs(e, "the stair"), await obs(e, "the lamp"), await obs(e, "the robin")];
  const post = (id: number) => handleApiOrphans(
    new Request(`https://mind.test/api/orphans/${id}/archive`, { method: "POST", headers: { "X-Mind-Actor": "Dashboard" } }),
    t.env, ["api", "orphans", String(id), "archive"]);
  assert.equal((await post(a)).status, 200);
  assert.equal((await post(b)).status, 200);
  assert.equal(await archiveObservation(t.env, c, { by: hostActor("tidy-test") }), true);
  // The mind's own let go is its own act, and never told as by hand.
  await handleMindArchive(t.env, { action: "let_go", observation_id: d });
  const since = landed;
  assert.deepEqual(await readByHandMoves(t.env, since, new Date()), [{ kind: "http", n: 2 }, { kind: "host", n: 1 }]);
  assert.equal(byHandLines(await readByHandMoves(t.env, since, new Date())),
    `${BY_HAND_LINE("http", 2)}\n${BY_HAND_LINE("host", 1)}`);
  assert.equal(BY_HAND_LINE("http", 2), "moved by hand (http): 2");

  // No forgetting row: orient says nothing of it.
  const plain = await handleMindOrient(t.env);
  assert.ok(plain.includes("**The deep:** 4 memories resting\n"), plain);
  assert.ok(!plain.includes("moved by hand"), plain);

  // With the row: once, in Since you last landed, above the deep archive count.
  await setPolicy();
  await t.db.query(`DELETE FROM landings WHERE landed_at > $1`, [landed]);
  const told = await handleMindOrient(t.env);
  assert.ok(told.includes("moved by hand (http): 2\nmoved by hand (host): 1\n"), told);
  assert.equal(told.split("moved by hand (http)").length, 2, "once, in Since you last landed");
  assert.ok(told.indexOf("moved by hand") < told.indexOf("**The deep:**"));
  assert.ok(told.includes("**The deep:** 4 memories resting\n"));
  assert.ok(!told.includes("resting\nmoved by hand"), "not under the count");

  // The next landing has nothing since.
  const next = await handleMindOrient(t.env);
  assert.ok(!next.includes("moved by hand"), next);
});

test("a cite guard refusal and the deep's names on the same night: each is said where it goes, and neither moves the other", async () => {
  const landed = new Date(Date.now() - 2 * HOUR);
  const [{ id }] = (await t.db.query<{ id: number }>(`INSERT INTO landings (landed_at) VALUES ($1) RETURNING id`, [landed])).rows;
  const e = await entity();
  for (let i = 1; i <= 3; i++) await obs(e, long(i));
  await setPolicy();
  // One night tick under the mind's own numbers: the pass moves 3 (and counts
  // them as DEEP_MOVED at the tick's time); the tick's dream is refused (Dream
  // processing is the one pass whose refusal reaches the record today).
  const tickAt = new Date(Date.now() - 60_000);
  assert.equal(await runDeepArchivePass(t.env, { now: tickAt, spans: [] }), 3);
  await recordNightLog(t.env, [
    { pass: PASS.archive, ok: true, ms: 1, n: 3 },
    { pass: PASS.dream, ok: false, ms: 2, refused: { guard: "cite", table: "dreams", written_by: "daemon:dream:template" } },
  ], tickAt, true);

  // mind_health: the refusal on the night's line, the names on the second.
  const summary = await readLastNight(t.env);
  const deep = (await readDeepLastNight(t.env))!;
  assert.equal(deep.total, 3);
  const plain = nightHealthLine(summary)!;
  assert.match(plain, /: archived 3; failed: Dream processing; cite guard refused Dream processing x1 \(dreams\)$/);
  const named = nightHealthLine(summary, deep)!;
  assert.equal(named, `${plain}\n  ${HEALTH_DEEP_LABEL}${deep.named.map((n) => `#${n.id} "${n.text}"`).join("; ")}`);
  assert.ok((await handleMindHealth(t.env)).includes(`  ${named}\n`));

  // orient: the refusal on the night line, the deep's count and names on
  // the one line after it (the night line no longer says the count).
  const now = new Date();
  const since = await readSinceLanding(t.env, { id, landedAt: landed, model: null }, now);
  const line = deepNightLine(since.deep!, since.night)!;
  assert.match(line, /^Went to the deep last night: 3\. /);
  assert.ok(renderSinceLanding(since, now).includes(
    "The night: the cite guard refused Dream processing once (a dreams row that cited nothing).\n" + `${line}\n`,
  ), renderSinceLanding(since, now));
});
