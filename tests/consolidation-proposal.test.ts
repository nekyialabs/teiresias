/**
 * F3 (forgetting E): consolidation as a proposal.
 *
 * Corin and Rusty (docs/forgetting.md, answer 4): the originals stay where
 * they are, with the gist beside them, and the gist arrives in ritual_tend
 * to accept, rewrite or reject before it is anything. A mind whose
 * forgetting row says consolidation "propose" is offered gists: one
 * daemon_proposals row each, and nothing else written, archived or
 * embedded; the same gathering is never offered twice. Accept keeps the
 * daemon's reading as the daemon's, cited; accept with content keeps the
 * mind's own words, written in tend; reject is permanent.
 *
 * Every other mind (every mind today) is consolidated as it always was,
 * with two fixes the minds asked for: each original archived is in the deep
 * ledger, in the same statement, by daemon:archive, rule consolidation; and
 * a cite guard refusal inside a cluster's write reaches runPass, after the
 * other clusters have had their turn. What such a mind reads is what it read
 * (orient, ground, tend and mind_health print the same with the ledger rows
 * as without them).
 *
 * From the review of F3 and F2b: what is not offered again is the same
 * gathering only (sameGathering), never a neighbour, never for good; a
 * closed entity is gathered in neither mode; the house way leaves a cluster
 * with a waiting gist for the mind; a kept gist can be deleted, and a
 * waiting one survives a merge; what consolidation archives on a day tick
 * is told by day.
 *
 * The model is stubbed throughout: nothing here reaches the network.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { consolidationMoveStatement, DEEP_PASS_BY } from "../src/daemon/archive";
import {
  CLUSTER_MAX, consolidateRelatedObservations, GIST_PENDING_CAP, offerableParts, sameGathering,
} from "../src/daemon/consolidation";
import { runProposals } from "../src/daemon/proposals";
import { runPass, type PassRecord } from "../src/daemon/index";
import { landedOf, withLanded } from "../src/daemon/cite-guard";
import {
  deepLine, nightDeltaLine, nightHealthLine, PASS, readDeepLastNight, readLastNight, recordNightLog,
} from "../src/daemon/night-log";
import { handleApiProposals } from "../src/http/handlers/proposals";
import { handleApiBulkObservations } from "../src/http/handlers/bulk-observations";
import { handleApiEntities } from "../src/http/handlers/entities";
import { handleApiObservations } from "../src/http/handlers/observations";
import { handleMindArchive } from "../src/tools/mind/archive";
import { handleMindDelete } from "../src/tools/mind/delete";
import { handleMindGround } from "../src/tools/ritual/ground";
import { handleMindHealth } from "../src/tools/mind/health";
import { handleMindOrient } from "../src/tools/ritual/orient";
import { readSinceLanding, type PreviousLanding } from "../src/tools/ritual/orient-reads";
import { handleMindProposals, MIND_ONLY_KINDS } from "../src/tools/ritual/tend";
import { httpContext, mcpContext } from "../src/memory/context";
import { acceptConsolidation, ConsolidationRefused, readGistsWaiting } from "../src/memory/consolidations";
import { readDeletedBy } from "../src/memory/removals";
import { PENDING_SHOWN_COUNT_SQL } from "../src/shared/held-proposals";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { DAEMON_PASSES, runOnePass, type PassDeps } from "../scripts/maintenance/lib/run-pass";
import { ForgettingPolicyError, NEW_MIND_FORGETTING, parseForgettingPolicy } from "../src/shared/mind-settings";
import { mergeEntities } from "../src/shared/surgery";
import { isNightAt } from "../src/shared/time";
import type { Env } from "../src/types";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { holdBaselineBarsForTests } from "./helpers/bars";
import { POLICY_GISTS_PROPOSED } from "../src/voice/archive";
import {
  GIST_REASON, GIST_KEPT, GIST_KEPT_OWN, TEND_GIST_ACTION, TEND_GIST_BLANKED, TEND_GIST_MEMBER, TEND_GIST_RESTING,
  TEND_GIST_GONE, TEND_GIST_OFFER, TEND_GISTS_HEADING, TEND_GISTS_INTRO, TEND_REJECTED_PAIR_RETURNS,
  TEND_REJECTED_OTHER, GIST_ENTITY_GONE, GIST_MEMBER_GONE, GIST_UNREADABLE, GISTS_WAITING, TEND_DECLARE_ACTION,
} from "../src/voice/tend";
import { FRAGMENT_REMOVED } from "../src/voice/dreams";
import {
  DEEP_DAY_LINE, DEEP_LINE, LANDED_BEFORE_REFUSAL, NIGHT_CITE_REFUSED, NIGHT_CONSOLIDATED,
} from "../src/voice/night";
import { HEALTH_DEEP_LABEL } from "../src/voice/health";
import { dbOf } from "../src/db";

// These fixtures craft their cosines against the baseline bars, not the Workers bars.
holdBaselineBarsForTests();

let t: TestDb;
let restoreEmbedder: () => void;
let embeds = 0;
const real = { log: console.log, error: console.error };
let errors: string[] = [];

async function fakeEmbed(_env: unknown, text: string): Promise<number[]> {
  embeds++;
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

before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
  restoreEmbedder = setEmbedderForTests(fakeEmbed);
});

after(async () => {
  restoreEmbedder();
  await t.stop();
});

/** Everything a run can touch, back to empty, ids from 1. */
async function reset(): Promise<void> {
  await t.db.exec(`
    TRUNCATE entities, observations, citations, consolidation_groups, co_surfacing, daemon_proposals, embeddings,
             night_log, landings, subconscious, orphan_observations, journals, threads, identity, tool_log,
             removals
    RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key IN ('forgetting', 'external_consolidation', 'external_embedding');
    ALTER TABLE observations DISABLE TRIGGER derived_must_cite;
    UPDATE mind_settings SET value = '{"consolidation": false, "reflection": false, "dream": false}'::jsonb
      WHERE key = 'derived_must_cite';
  `);
  await allowExternalFlowsForTests(t);
}

beforeEach(async () => {
  errors = [];
  embeds = 0;
  console.log = () => {};
  console.error = (...a: unknown[]) => void errors.push(a.map(String).join(" "));
  await reset();
});

/** Swap the embedder for one test; afterEach puts the fake back. */
function setEmbedder(fn: Parameters<typeof setEmbedderForTests>[0]): void {
  restoreEmbedder();
  restoreEmbedder = setEmbedderForTests(fn);
}

afterEach(async () => {
  restoreEmbedder();
  restoreEmbedder = setEmbedderForTests(fakeEmbed);
  console.log = real.log;
  console.error = real.error;
  await t.db.exec(`DROP TRIGGER IF EXISTS test_uncited ON citations; DROP FUNCTION IF EXISTS test_uncited();`);
});

async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await t.db.query<T>(sql, params)).rows;
}

const CORIN_AND_RUSTY = { light: { age: 30, untouched: 30 }, medium: { age: 180, untouched: 90 }, per_night: 50 };
const PROPOSE = { ...CORIN_AND_RUSTY, consolidation: "propose" };

async function setPolicy(value: unknown): Promise<void> {
  await t.db.query(
    `INSERT INTO mind_settings (key, value) VALUES ('forgetting', $1::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [JSON.stringify(value)]
  );
}

async function entity(name: string): Promise<number> {
  return (await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, 'person') RETURNING id`, [name]))[0].id;
}

/**
 * `n` memories on an entity, light but for those named, which are medium; their ids. (Heavy until audit 5: the house way
 * no longer gathers a heavy memory, so the weight a gist takes from its heaviest is shown with medium, and heavy has tests of its own.)
 */
async function memories(entityId: number, name: string, n: number, heavy: number[] = []): Promise<number[]> {
  const ids: number[] = [];
  for (let i = 0; i < n; i++) {
    ids.push((await rows<{ id: number }>(
      `INSERT INTO observations (entity_id, content, weight) VALUES ($1, $2, $3) RETURNING id`,
      [entityId, `${name} memory ${i}: the rowan by the gate, the week the rain would not stop`, heavy.includes(i) ? "medium" : "light"],
    ))[0].id);
  }
  return ids;
}

/** A chain of co-surfacing pairs (each twice or more), so `ids` is one cluster. */
async function cluster(ids: number[]): Promise<number[]> {
  for (let i = 1; i < ids.length; i++) {
    const [a, b] = ids[i - 1] < ids[i] ? [ids[i - 1], ids[i]] : [ids[i], ids[i - 1]];
    await t.db.query(`INSERT INTO co_surfacing (obs_a_id, obs_b_id, co_count) VALUES ($1, $2, $3)`, [a, b, 2 + i]);
  }
  return ids;
}

/** One entity of `n` memories whose first three are one cluster (the second medium). */
async function seedOne(name = "Tova", n = 10): Promise<{ entityId: number; ids: number[]; members: number[] }> {
  const entityId = await entity(name);
  const ids = await memories(entityId, name, n, [1]);
  return { entityId, ids, members: await cluster(ids.slice(0, 3)) };
}

/**
 * The shared seed for the whole-house runs: Tova (12) with two clusters, one of
 * them next to a kept memory, and Linnet (10) with one.
 */
async function seedHouse(): Promise<void> {
  const tova = await entity("Tova");
  const m = await memories(tova, "Tova", 12, [1]);
  await cluster(m.slice(0, 3));
  await cluster(m.slice(3, 7));
  await t.db.query(`UPDATE observations SET kept_at = NOW(), kept_reason = 'mine' WHERE id = $1`, [m[7]]);
  await cluster([m[6], m[7]]);
  const linnet = await entity("Linnet");
  const r = await memories(linnet, "Linnet", 10);
  await cluster(r.slice(2, 5));
}

/** The model every stub answers as, and so what a gist offered records (detail.model). */
const STUB_MODEL = "stub-model";

/**
 * A model stub that reads the entity off the prompt, and counts its calls.
 * `generate` answers as the pass asks (text and model); `plain` is the same
 * words as a bare string, for a stub that names its own model.
 */
function stubModel(prefix = "The daemon's reading of") {
  const calls: string[] = [];
  const plain = async (_env: Env, prompt: string) => {
    calls.push(prompt);
    const about = /related memories about "(.+?)"/.exec(prompt)?.[1] ?? "?";
    const n = /Summarize these (\d+) observations/.exec(prompt)?.[1] ?? "?";
    return `${prefix} ${about}: ${n} memories, the same few things coming back.`;
  };
  const generate = async (env: Env, prompt: string) => ({ text: await plain(env, prompt), model: STUB_MODEL });
  return { generate, plain, calls };
}

async function state() {
  return {
    observations: await rows(`
      SELECT id, entity_id, content, weight, source, known_as, written_by, certainty, salience, context,
             archived_at IS NOT NULL AS archived, kept_at IS NOT NULL AS kept
      FROM observations ORDER BY id`),
    citations: await rows(`SELECT derived_table, derived_id, source_table, source_id, role, pass FROM citations ORDER BY 1, 2, 3, 4, 5`),
    groups: await rows(`SELECT summary, entity_id, source_observation_ids, consolidated_observation_id FROM consolidation_groups ORDER BY id`),
    vectors: await rows(`SELECT id, content FROM embeddings ORDER BY id`),
    proposals: await rows(`SELECT proposal_type, status FROM daemon_proposals ORDER BY id`),
  };
}

interface Move { observation_id: number; move: string; by: string; rule: string | null; reason: string | null }
const moves = () => rows<Move>(`SELECT observation_id, move, by, rule, reason FROM deep_moves ORDER BY observation_id`);

interface Offered { id: number; proposal_type: string; status: string; from_entity_id: number | null; reason: string; detail: Record<string, unknown> }
const offered = () => rows<Offered>(`
  SELECT id, proposal_type, status, from_entity_id, reason, detail FROM daemon_proposals WHERE proposal_type = 'consolidation' ORDER BY id`);

const tend = (params: Record<string, unknown> = {}) => handleMindProposals(t.env, params);

// ---------------------------------------------------------------------------
// Outside proposal mode: as before, ledgered, refusals said
// ---------------------------------------------------------------------------

test("with no consolidation in the row (or no row), consolidation gathers the house's clusters, and the same whatever else the row says", async () => {
  const model = stubModel();
  await seedHouse();
  assert.equal(await consolidateRelatedObservations(t.env, 3, model.generate), 3);
  const before = await state();

  // Tova's ids 1-12 (the second medium, id 8 kept), Linnet's 13-22; clusters 1-3, 4-7 (the kept 8 is left out of the one it bridges) and 15-17.
  const clusters = [
    { gist: 23, entity: 1, name: "Tova", members: [1, 2, 3], weight: "medium" },
    { gist: 24, entity: 1, name: "Tova", members: [4, 5, 6, 7], weight: "light" },
    { gist: 25, entity: 2, name: "Linnet", members: [15, 16, 17], weight: "light" },
  ];
  assert.deepEqual(before.observations.filter((o) => o.archived).map((o) => o.id), clusters.flatMap((c) => c.members));
  assert.equal(before.observations.length, 25);
  assert.equal(before.observations.find((o) => o.id === 8)!.kept, true);
  assert.deepEqual(before.observations.filter((o) => Number(o.id) > 22), clusters.map((c) => ({
    id: c.gist, entity_id: c.entity, content: `The daemon's reading of ${c.name}: ${c.members.length} memories, the same few things coming back.`,
    weight: c.weight, source: "consolidated", known_as: "derived", written_by: "daemon:consolidation", certainty: "believed",
    salience: "active", context: "default", archived: false, kept: false,
  })));
  assert.deepEqual(before.groups, clusters.map((c) => ({
    summary: `The daemon's reading of ${c.name}: ${c.members.length} memories, the same few things coming back.`,
    entity_id: c.entity, source_observation_ids: c.members, consolidated_observation_id: c.gist,
  })));
  assert.deepEqual(before.citations, clusters.flatMap((c) => c.members.map((m) => ({
    derived_table: "observations", derived_id: c.gist, source_table: "observations", source_id: String(m), role: "summarizes", pass: "daemon:consolidation",
  }))));
  assert.deepEqual(before.vectors.map((v) => v.id), ["obs-1-23", "obs-1-24", "obs-2-25"]);
  assert.deepEqual(before.proposals, []);

  for (const row of [null, CORIN_AND_RUSTY, { ...CORIN_AND_RUSTY, touch: ["edit"] }]) {
    await reset();
    if (row) await setPolicy(row);
    await seedHouse();
    assert.equal(await consolidateRelatedObservations(t.env, 3, model.generate), 3, JSON.stringify(row));
    assert.deepEqual(await state(), before, JSON.stringify(row));
  }
});

test("every original it archives is in the deep ledger, by daemon:archive, rule consolidation; the gist and the kept memory are not", async () => {
  const { members, ids } = await seedOne();
  await t.db.query(`UPDATE observations SET kept_at = NOW(), kept_reason = 'mine' WHERE id = $1`, [ids[5]]);
  assert.equal(await consolidateRelatedObservations(t.env, 3, stubModel().generate), 1);
  assert.deepEqual(await moves(), members.map((id) => ({ observation_id: id, move: "to_deep", by: "daemon:archive", rule: "consolidation", reason: null })));
  const archived = await rows<{ id: number }>(`SELECT id FROM observations WHERE archived_at IS NOT NULL ORDER BY id`);
  assert.deepEqual(archived.map((r) => r.id), members);
  // Never as the mind: the database itself refuses a consolidation move by self.
  await assert.rejects(t.db.query(`INSERT INTO deep_moves (observation_id, move, by, rule) VALUES ($1, 'to_deep', 'self', 'consolidation')`, [ids[4]]),
    /deep_moves_shape_check/);
});

test("the move and its ledger rows are one statement: its placeholders match its binds, it binds the pass's name, and a ledger that cannot be written archives nothing", async () => {
  const { sql, binds } = consolidationMoveStatement([4, 5, 6]);
  assert.equal(new Set(sql.match(/\$\d+/g)).size, binds.length);
  assert.deepEqual(binds, [[4, 5, 6], DEEP_PASS_BY]);
  assert.equal(DEEP_PASS_BY, "daemon:archive");
  assert.match(sql, /WITH moved AS \(\s*UPDATE observations SET archived_at/);
  assert.match(sql, /INSERT INTO deep_moves \(observation_id, move, by, rule\)\s*SELECT id, 'to_deep', \$2, 'consolidation' FROM moved/);

  // The daemon writes the ledger from archive.ts only, and never as the mind.
  const source = readFileSync(join(__dirname, "..", "src", "daemon", "consolidation.ts"), "utf8");
  assert.doesNotMatch(source, /INSERT INTO deep_moves/);
  assert.doesNotMatch(source, /["'`]self(:tend)?["'`]/);

  // A ledger row the database refuses takes the whole cluster back with it.
  const { members } = await seedOne();
  await t.db.exec(`ALTER TABLE deep_moves ADD CONSTRAINT test_no_consolidation CHECK (rule IS DISTINCT FROM 'consolidation') NOT VALID`);
  try {
    assert.equal(await consolidateRelatedObservations(t.env, 3, stubModel().generate), 0);
  } finally {
    await t.db.exec(`ALTER TABLE deep_moves DROP CONSTRAINT test_no_consolidation`);
  }
  assert.equal((await rows(`SELECT 1 FROM observations WHERE archived_at IS NOT NULL OR source = 'consolidated'`)).length, 0);
  assert.equal((await rows(`SELECT 1 FROM consolidation_groups`)).length, 0);
  assert.deepEqual(await moves(), []);
  assert.match(errors.join("\n"), new RegExp(`Consolidation write failed for "Tova" cluster \\[${members.join(",")}\\]: .*test_no_consolidation`));
});

/** A citations trigger that drops every citation of a gist whose words begin UNCITED: the guard then refuses it. */
async function uncitedGists(): Promise<void> {
  await t.db.exec(`
    CREATE FUNCTION test_uncited() RETURNS TRIGGER AS $$
    BEGIN
      IF EXISTS (SELECT 1 FROM observations WHERE id = NEW.derived_id AND content LIKE 'UNCITED%') THEN RETURN NULL; END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql;
    CREATE TRIGGER test_uncited BEFORE INSERT ON citations FOR EACH ROW EXECUTE FUNCTION test_uncited();
    ALTER TABLE observations ENABLE TRIGGER derived_must_cite;
    UPDATE mind_settings SET value = jsonb_set(value, '{consolidation}', 'true') WHERE key = 'derived_must_cite';
  `);
}

test("a cite guard refusal inside a cluster's write reaches runPass: the other clusters still land, the pass is recorded refused, and the night says so", async () => {
  // Tova has more memories, so she is read first; her gist is refused.
  const tova = await seedOne("Tova", 12);
  const linnet = await seedOne("Linnet", 10);
  await uncitedGists();
  const generate = async (_env: Env, prompt: string) => ({
    text: prompt.includes('"Tova"') ? "UNCITED: Tova, read as one." : "Linnet, read as one: the same few things coming back.",
    model: STUB_MODEL,
  });

  const record: PassRecord[] = [];
  const at = new Date(Date.now() - 60_000);
  const n = await runPass(t.env, PASS.consolidation, () => consolidateRelatedObservations(t.env, 3, generate), record, (v) => ({ n: v }));
  assert.equal(n, undefined);
  // Round 5 (Corin, 5 Oct: "Count what landed even if the run throws
  // after"): the failed record counts Linnet's group, which landed.
  assert.deepEqual(record.map(({ ms: _ms, ...r }) => r), [
    { pass: "Consolidation", ok: false, refused: { guard: "cite", table: "observations", written_by: "daemon:consolidation" }, n: 1 },
  ]);

  // Tova's cluster rolled back whole; Linnet's, read after the refusal, landed and is ledgered.
  const archived = (await rows<{ id: number }>(`SELECT id FROM observations WHERE archived_at IS NOT NULL ORDER BY id`)).map((r) => r.id);
  assert.deepEqual(archived, linnet.members);
  assert.deepEqual((await moves()).map((m) => m.observation_id), linnet.members);
  const gists = await rows<{ entity_id: number; content: string }>(`SELECT entity_id, content FROM observations WHERE source = 'consolidated'`);
  assert.deepEqual(gists, [{ entity_id: linnet.entityId, content: "Linnet, read as one: the same few things coming back." }]);
  assert.ok(tova.members.every((id) => !archived.includes(id)));

  // The night log gives the refusal its own row, and the pass's own row
  // counts what landed; mind_health's line and the night line say both.
  await recordNightLog(t.env, record, at, true);
  assert.deepEqual((await rows<{ pass: string; ok: boolean; n: number | null }>(`SELECT pass, ok, n FROM night_log ORDER BY id`)),
    [{ pass: "Consolidation", ok: false, n: 1 }, { pass: "Cite guard: Consolidation (observations)", ok: true, n: 1 }]);
  const night = await readLastNight(t.env);
  assert.equal(night!.passes.get(PASS.consolidation)?.n, 1);
  assert.equal(night!.passes.get(PASS.consolidation)?.landed, 1);
  assert.match(nightHealthLine(night)!,
    /: consolidated 1 group; failed: Consolidation; cite guard refused Consolidation x1 \(observations\), 1 landed before the refusal$/);
  assert.equal(nightDeltaLine(night),
    `The night: ${NIGHT_CONSOLIDATED(1)}, ${NIGHT_CITE_REFUSED("Consolidation", 1, "observations")}, ${LANDED_BEFORE_REFUSAL(1)}.`);
  assert.equal(LANDED_BEFORE_REFUSAL(2), "2 landed before the refusal");
});

test("two refusals in one run: the first is the one thrown, once, after every cluster has had its turn", async () => {
  await seedOne("Tova", 12);
  await seedOne("Linnet", 10);
  await uncitedGists();
  const calls: string[] = [];
  const generate = async (_env: Env, prompt: string) => {
    calls.push(prompt);
    return { text: "UNCITED: read as one, and refused.", model: STUB_MODEL };
  };
  const thrown = await consolidateRelatedObservations(t.env, 3, generate).then(() => null, (e: unknown) => e as Error);
  assert.ok(thrown instanceof Error);
  assert.equal(calls.length, 2, "both clusters were read");
  const failed = errors.filter((e) => e.startsWith("Consolidation write failed"));
  assert.equal(failed.length, 2);
  assert.ok(failed[0].includes('"Tova"') && failed[0].includes(thrown.message), `${failed[0]} / ${thrown.message}`);
  assert.ok(!failed[1].includes(thrown.message));
  assert.equal((await rows(`SELECT 1 FROM observations WHERE archived_at IS NOT NULL OR source = 'consolidated'`)).length, 0);
  // Nothing landed, so the refusal carries no count, and its record is as it was.
  assert.equal(landedOf(thrown), null);
  const record: PassRecord[] = [];
  await runPass(t.env, PASS.consolidation, () => Promise.reject(thrown), record, (v: number) => ({ n: v }));
  assert.ok(!("n" in record[0]), JSON.stringify(record[0]));
  assert.equal(landedOf(withLanded(new Error("x"), 0)), null);
  assert.equal(landedOf(withLanded(new Error("x"), 3)), 3);
});

test("the ledger rows it writes change nothing a mind without its own row reads: orient, ground, tend, mind_health; a mind with one is told the originals went", async () => {
  await t.db.query(`INSERT INTO landings (landed_at) VALUES (NOW() - interval '8 hours')`);
  await t.db.query(`INSERT INTO daemon_proposals (proposal_type, from_entity_id, to_entity_id, reason, confidence) VALUES ('proximity', NULL, NULL, 'x', 0.4)`);
  const { members } = await seedOne();
  const tickAt = new Date(Date.now() - 60_000);
  const record: PassRecord[] = [];
  await runPass(t.env, PASS.consolidation, () => consolidateRelatedObservations(t.env, 3, stubModel().generate), record, (v) => ({ n: v }));
  await recordNightLog(t.env, record, tickAt, true);
  const ledger = await moves();
  assert.deepEqual(ledger.map((m) => m.observation_id), members);

  // mind_health, orient, ground and tend with the ledger rows and without them:
  // byte for byte (orient but for its first line, this landing's own stamp and number).
  const texts = async () => {
    await t.db.query(`DELETE FROM landings WHERE id > 1`);
    const orient = await handleMindOrient(t.env);
    return { orient: orient.slice(orient.indexOf("\n")), ground: await handleMindGround(t.env), tend: await tend(), health: await handleMindHealth(t.env) };
  };
  const withRows = await texts();
  assert.ok(!withRows.health.includes(HEALTH_DEEP_LABEL));
  assert.ok(withRows.orient.includes("**Since you last landed"), withRows.orient);
  assert.ok(withRows.orient.includes("**Land here first.**"));
  assert.ok(withRows.tend.includes("may be related"), withRows.tend);
  assert.ok(withRows.orient.includes("**The deep:** 3 memories resting\n"), withRows.orient);
  await t.db.exec(`DELETE FROM deep_moves`);
  assert.deepEqual(await texts(), withRows);
  await t.db.query(`INSERT INTO deep_moves (observation_id, move, by, rule) SELECT unnest($1::int[]), 'to_deep', 'daemon:archive', 'consolidation'`,
    [members]);

  // Since you last landed carries no deep field without the row.
  const previous: PreviousLanding = { id: 1, landedAt: new Date(Date.now() - 8 * 3_600_000), model: null };
  assert.ok(!("deep" in (await readSinceLanding(t.env, previous, new Date()))));

  // Corin (a row, consolidation not proposed), at night: told what went, by
  // name. One in the morning in the mind's zone whatever the clock says
  // (zoneAtHour): what consolidation sends by day is told by day, so on the
  // house's clock this failed from 05:00 to 22:00.
  await reset();
  const night = { ...t.env, MIND_TIMEZONE: zoneAtHour(1) } as Env;
  await setPolicy(CORIN_AND_RUSTY);
  const again = await seedOne();
  await recordNightLog(night, [{ pass: PASS.archive, ok: true, ms: 1, n: 0 }], new Date(Date.now() - 60_000), true);
  await consolidateRelatedObservations(night, 3, stubModel().generate);
  const deep = (await readDeepLastNight(night))!;
  assert.equal(deep.total, 3);
  assert.deepEqual(deep.named.map((m) => m.id).sort((a, b) => a - b), again.members);
  assert.ok((await handleMindHealth(night)).includes(HEALTH_DEEP_LABEL));
});

// ---------------------------------------------------------------------------
// Proposal mode: offered, nothing else
// ---------------------------------------------------------------------------

test("proposal mode offers one gist per cluster and writes nothing else: no memory, archive, ledger row, vector, group or citation", async () => {
  await setPolicy(PROPOSE);
  const { entityId, members } = await seedOne();
  const before = await state();
  const model = stubModel();

  assert.equal(await consolidateRelatedObservations(t.env, 3, model.generate), 0, "a gist offered is not a group consolidated");
  assert.equal(model.calls.length, 1);
  assert.equal(embeds, 0, "nothing embedded");
  const [p] = await offered();
  assert.deepEqual(p, {
    id: p.id, proposal_type: "consolidation", status: "pending", from_entity_id: entityId,
    reason: GIST_REASON(3, "Tova"),
    detail: { entity_id: entityId, members, gist: "The daemon's reading of Tova: 3 memories, the same few things coming back.", model: "stub-model" },
  });
  assert.equal(GIST_REASON(3, "Tova"), "3 memories about Tova keep coming up together; the daemon read them as one.");
  const after = await state();
  assert.deepEqual({ ...after, proposals: [] }, { ...before, proposals: [] });
  assert.deepEqual(await moves(), []);

  // Corin's own row with "propose" added reads the same, and its policy line says so.
  assert.ok((await handleMindArchive(t.env, { action: "policy" })).endsWith(`\n${POLICY_GISTS_PROPOSED}`));
  await setPolicy(CORIN_AND_RUSTY);
  assert.ok(!(await handleMindArchive(t.env, { action: "policy" })).includes(POLICY_GISTS_PROPOSED));
});

test("a gist offered records the model that answered, not a guess at one", async () => {
  await setPolicy(PROPOSE);
  const { entityId } = await seedOne();
  const fallback = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
  const generate = async (env: Env, prompt: string) => ({ text: await stubModel().plain(env, prompt), model: fallback });
  await consolidateRelatedObservations(t.env, 3, generate);
  const [p] = await offered();
  assert.equal(p.from_entity_id, entityId);
  assert.equal(p.detail.model, fallback);
});

// An embedding outage (Gemini, asked before the write) is the same: every cluster tried failed, so the pass failed, and says which.
test("the house way: an embedding that never works fails the pass, writes nothing, and the error names the embedding", async () => {
  await seedOne("Tova", 12);
  await seedOne("Linnet", 10);
  setEmbedder(async () => { throw new Error("Gemini embedContent timed out after 10000ms"); });
  await assert.rejects(() => consolidateRelatedObservations(t.env, 3, stubModel().generate),
    /^Error: Consolidation skipped, nothing written: embedding: Gemini embedContent timed out after 10000ms$/);
  const record: PassRecord[] = [];
  await runPass(t.env, PASS.consolidation, () => consolidateRelatedObservations(t.env, 3, stubModel().generate), record, (v) => ({ n: v }));
  assert.deepEqual(record.map(({ ms: _ms, ...r }) => r), [{ pass: "Consolidation", ok: false }]);
  assert.equal((await rows(`SELECT 1 FROM observations WHERE source = 'consolidated' OR archived_at IS NOT NULL`)).length, 0);
  assert.equal((await rows(`SELECT 1 FROM consolidation_groups`)).length, 0);
});

test("the house way: one cluster failing at the voice and the other at the embedding fails the pass, naming both", async () => {
  await seedOne("Tova", 12);
  await seedOne("Linnet", 10);
  setEmbedder(async () => { throw new Error("gemini down"); });
  const generate = async (env: Env, prompt: string) => {
    if (prompt.includes('"Tova"')) throw new Error("workers down");
    return stubModel().generate(env, prompt);
  };
  await assert.rejects(() => consolidateRelatedObservations(t.env, 3, generate),
    /^Error: Consolidation skipped, nothing written: voice: workers down; embedding: gemini down$/);
});

test("the house way: an embedding that fails for one cluster and works for the other is a pass that did what it could", async () => {
  await seedOne("Tova", 12);
  await seedOne("Linnet", 10);
  setEmbedder(async (e, text) => {
    if (text.startsWith("Tova")) throw new Error("gemini hiccup");
    return fakeEmbed(e, text);
  });
  assert.equal(await consolidateRelatedObservations(t.env, 3, stubModel().generate), 1);
});

// A voice that is down is a failed pass, not an ok pass with zero groups (as reflection's already is).
for (const [mode, policy] of [["the house way", CORIN_AND_RUSTY], ["proposal mode", PROPOSE]] as const) {
  test(`${mode}: a voice that never answers fails the pass, writes nothing, and runPass records it failed`, async () => {
    await setPolicy(policy);
    await seedOne("Tova", 12);
    await seedOne("Linnet", 10);
    const calls: string[] = [];
    const generate = async (_env: Env, prompt: string): Promise<{ text: string; model: string }> => {
      calls.push(prompt);
      throw new Error("Workers AI text: no voice answered (down)");
    };
    await assert.rejects(() => consolidateRelatedObservations(t.env, 3, generate),
      /^Error: Consolidation skipped, nothing written: voice: Workers AI text: no voice answered \(down\)$/);
    assert.equal(calls.length, 2, "every cluster was tried, then the pass failed");

    const record: PassRecord[] = [];
    const n = await runPass(t.env, PASS.consolidation, () => consolidateRelatedObservations(t.env, 3, generate), record, (v) => ({ n: v }));
    assert.equal(n, undefined);
    assert.deepEqual(record.map(({ ms: _ms, ...r }) => r), [{ pass: "Consolidation", ok: false }]);
    assert.ok(errors.some((e) => e.includes("Consolidation failed: Consolidation skipped, nothing written")), errors.join("\n"));
    assert.equal((await rows(`SELECT 1 FROM observations WHERE source = 'consolidated' OR archived_at IS NOT NULL`)).length, 0);
    assert.equal((await rows(`SELECT 1 FROM consolidation_groups`)).length, 0);
    assert.equal((await offered()).length, 0);
  });

  test(`${mode}: some answers and some failures is a pass that did what it could, not a failed one`, async () => {
    await setPolicy(policy);
    await seedOne("Tova", 12);
    await seedOne("Linnet", 10);
    const generate = async (env: Env, prompt: string) => {
      if (prompt.includes('"Tova"')) throw new Error("Workers AI text: no voice answered (down)");
      return stubModel().generate(env, prompt);
    };
    const record: PassRecord[] = [];
    await runPass(t.env, PASS.consolidation, () => consolidateRelatedObservations(t.env, 3, generate), record, (v) => ({ n: v }));
    assert.equal(record[0].ok, true);
    assert.equal(record[0].n, mode === "proposal mode" ? 0 : 1);
  });
}

test("the same gathering is never offered twice: not while waiting, not grown by one, not after a rejection, not once kept; a fresh cluster is, and nothing skipped is read", async () => {
  await setPolicy(PROPOSE);
  const { entityId, ids, members } = await seedOne("Tova", 14);
  const model = stubModel();
  await consolidateRelatedObservations(t.env, 3, model.generate);
  assert.equal((await offered()).length, 1);

  // Waiting: the next night reads nothing.
  await consolidateRelatedObservations(t.env, 3, model.generate);
  assert.equal((await offered()).length, 1);
  assert.equal(model.calls.length, 1);

  // Grown by one memory: still the same gathering, still not offered.
  await cluster([ids[2], ids[3]]);
  await consolidateRelatedObservations(t.env, 3, model.generate);
  assert.equal(model.calls.length, 1);

  // Rejected: permanent.
  const [first] = await offered();
  assert.equal(await tend({ action: "reject", proposal_id: first.id }), `Proposal #${first.id} rejected.`);
  await consolidateRelatedObservations(t.env, 3, model.generate);
  assert.deepEqual((await offered()).map((p) => p.status), ["rejected"]);
  assert.equal(model.calls.length, 1);

  // A cluster of other memories on the same entity is fresh.
  const fresh = await cluster(ids.slice(6, 9));
  await consolidateRelatedObservations(t.env, 3, model.generate);
  const [, second] = await offered();
  assert.deepEqual(second.detail.members, fresh);
  assert.equal(model.calls.length, 2);

  // Kept (accepted): its gist co-surfaces with its own memories, and is never
  // gathered with them; nor does it join two memories into a cluster of three.
  const reply = await tend({ action: "accept", proposal_id: second.id });
  const gistId = Number(/#(\d+)/.exec(reply)![1]);
  await cluster([fresh[2], gistId]);
  await cluster([ids[9], ids[10], gistId]);
  await consolidateRelatedObservations(t.env, 3, model.generate);
  assert.equal((await offered()).length, 2);
  assert.equal(model.calls.length, 2);

  // A gist the daemon wrote before (no proposal) is a group too: the same gathering is not offered.
  const old = (await rows<{ id: number }>(`
    INSERT INTO observations (entity_id, content, weight, source, known_as, written_by) VALUES ($1, 'an old gist', 'light', 'consolidated', 'derived', 'daemon:consolidation')
    RETURNING id`, [entityId]))[0].id;
  await t.db.query(`INSERT INTO consolidation_groups (summary, entity_id, source_observation_ids, consolidated_observation_id) VALUES ('an old gist', $1, $2, $3)`,
    [entityId, ids.slice(11, 14), old]);
  await cluster([ids[11], ids[12], ids[13], old]);
  await consolidateRelatedObservations(t.env, 3, model.generate);
  assert.equal((await offered()).length, 2);
  assert.equal(model.calls.length, 2);
  assert.deepEqual(members, first.detail.members);
});

test("the same gathering, by rule: only what a cluster gained makes it new, and only more than a quarter of it; what left never does", () => {
  const upTo = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
  // sameGathering(cluster, earlier)
  assert.equal(sameGathering([1, 2, 3], [3, 2, 1]), true);
  assert.equal(sameGathering([1, 2, 3, 4], [1, 2, 3]), true, "grown by one");
  assert.equal(sameGathering([1, 2, 3], [1, 2, 3, 4]), true, "shrunk by one");
  assert.equal(sameGathering([1, 2, 3, 4, 5], [1, 2, 3]), false, "grown by two");
  assert.equal(sameGathering([1, 2, 4], [1, 2, 3]), false, "one swapped");
  assert.equal(sameGathering([1, 2, 3, 6, 7, 8], [1, 2, 3]), false, "bridged to three more");
  assert.equal(sameGathering(upTo(10), upTo(8)), true, "8 grown to 10");
  assert.equal(sameGathering(upTo(11), upTo(8)), false, "8 grown to 11");
  // Residual finding 2: a cluster with nothing outside the earlier gathering is it.
  assert.equal(sameGathering(upTo(8), upTo(11)), true, "8 of 11 left, nothing new");
  assert.equal(sameGathering([1, 2, 3], upTo(12)), true, "3 of 12 left, nothing new");
  assert.equal(sameGathering([1, 2, 3, 4, 9], upTo(8)), true, "half gone, one new: a fifth gained");
  assert.equal(sameGathering([1, 2, 3, 4, 9, 10], upTo(8)), false, "half gone, two new: a third gained");
  assert.equal(sameGathering([], [1, 2, 3]), false);
  assert.equal(sameGathering([], []), false);
});

test("part of a rejected or kept gathering, the rest gone since, is not offered again; only a material gain makes it new", async () => {
  await setPolicy(PROPOSE);
  const tova = await entity("Tova");
  const m = await memories(tova, "Tova", 16);
  const eight = await cluster(m.slice(0, 8));
  const model = stubModel();
  await consolidateRelatedObservations(t.env, 3, model.generate);
  const [first] = await offered();
  assert.deepEqual(first.detail.members, eight);
  await tend({ action: "reject", proposal_id: first.id });

  // Three of the eight go to the deep: five are left, all of them offered before.
  // (By the old rule, 5 of 8 in both, they were offered again.)
  await t.db.query(`UPDATE observations SET archived_at = NOW() WHERE id = ANY($1)`, [m.slice(5, 8)]);
  await consolidateRelatedObservations(t.env, 3, model.generate);
  assert.equal((await offered()).length, 1);
  assert.equal(model.calls.length, 1);

  // One new memory beside the five: a sixth gained, not material.
  await cluster([m[4], m[8]]);
  await consolidateRelatedObservations(t.env, 3, model.generate);
  assert.equal(model.calls.length, 1);

  // A second: two of seven gained, more than a quarter. A new gathering.
  await cluster([m[8], m[9]]);
  await consolidateRelatedObservations(t.env, 3, model.generate);
  const [, second] = await offered();
  assert.deepEqual(second.detail.members, [...m.slice(0, 5), m[8], m[9]]);
  assert.equal(model.calls.length, 2);

  // Kept: six accepted, two of them gone since. The four left are not offered again.
  const linnet = await entity("Linnet");
  const r = await memories(linnet, "Linnet", 12);
  const six = await cluster(r.slice(0, 6));
  await consolidateRelatedObservations(t.env, 3, model.generate);
  const third = (await offered()).find((p) => p.from_entity_id === linnet)!;
  assert.deepEqual(third.detail.members, six);
  assert.match(await tend({ action: "accept", proposal_id: third.id }), /#\d+/);
  assert.equal(model.calls.length, 3);
  await t.db.query(`UPDATE observations SET archived_at = NOW() WHERE id = ANY($1)`, [r.slice(4, 6)]);
  await consolidateRelatedObservations(t.env, 3, model.generate);
  assert.equal((await offered()).length, 3);
  assert.equal(model.calls.length, 3);
});

test("a memory never offered is never held back by one that was, and nothing for good: bridged to a waiting or rejected gist, or grown past a quarter, a cluster is offered", async () => {
  await setPolicy(PROPOSE);
  const { ids, members } = await seedOne("Tova", 14);
  const model = stubModel();
  await consolidateRelatedObservations(t.env, 3, model.generate);
  const [first] = await offered();
  assert.deepEqual(first.detail.members, members);

  // Three memories never offered, bridged to the waiting gist by one pair:
  // offered, with it, as a new gathering, while the first still waits.
  const three = await cluster(ids.slice(6, 9));
  await t.db.query(`INSERT INTO co_surfacing (obs_a_id, obs_b_id, co_count) VALUES ($1, $2, 2)`, [members[2], three[0]]);
  await consolidateRelatedObservations(t.env, 3, model.generate);
  const [, second] = await offered();
  const bridged = [...members, ...three];
  assert.deepEqual(second.detail.members, bridged);
  assert.deepEqual((await offered()).map((p) => p.status), ["pending", "pending"]);
  assert.equal(model.calls.length, 2);

  // Both rejected. Grown by one memory, the bridged cluster is the same gathering: nothing read.
  for (const p of await offered()) await tend({ action: "reject", proposal_id: p.id });
  await cluster([three[2], ids[9]]);
  await consolidateRelatedObservations(t.env, 3, model.generate);
  assert.equal(model.calls.length, 2);

  // Grown past a quarter: it comes back. Since audit 5 a gist holds at most CLUSTER_MAX (8): the grown cluster's first 8
  // are still the rejected gathering grown by a quarter or less, so what comes back is the new part beyond them, on its own.
  await cluster([ids[9], ids[10], ids[11], ids[12], ids[13]]);
  await consolidateRelatedObservations(t.env, 3, model.generate);
  const all = await offered();
  assert.equal(all.length, 3);
  assert.deepEqual(all[2].detail.members, [ids[11], ids[12], ids[13]]);
  assert.equal(all[2].status, "pending");
  assert.equal(model.calls.length, 3);
});

test("memories never offered, bridged by one pair to a large gathering offered before, are offered on their own: beside one waiting, rejected or kept", async () => {
  for (const fate of ["waiting", "rejected", "kept"] as const) {
    await reset();
    await setPolicy(PROPOSE);
    const tova = await entity("Tova");
    const m = await memories(tova, "Tova", 18);
    // Eight: a gist holds at most CLUSTER_MAX (8) since audit 5.
    const eight = await cluster(m.slice(0, 8));
    const model = stubModel();
    await consolidateRelatedObservations(t.env, 3, model.generate);
    const [first] = await offered();
    assert.deepEqual(first.detail.members, eight, fate);
    if (fate === "rejected") await tend({ action: "reject", proposal_id: first.id });
    if (fate === "kept") assert.match(await tend({ action: "accept", proposal_id: first.id }), /#\d+/, fate);

    // Three never offered, a chain of their own, bridged to the twelve by one
    // pair. The whole (11) is over the cap, and its first eight are the same
    // gathering; before residual finding 1 the three were never offered for it.
    const three = await cluster(m.slice(8, 11));
    await t.db.query(`INSERT INTO co_surfacing (obs_a_id, obs_b_id, co_count) VALUES ($1, $2, 2)`, [m[7], m[8]]);
    await consolidateRelatedObservations(t.env, 3, model.generate);
    const all = await offered();
    assert.equal(all.length, 2, fate);
    assert.deepEqual(all[1].detail.members, three, fate);
    assert.equal(all[1].status, "pending", fate);
    assert.equal(model.calls.length, 2, fate);
    assert.match(model.calls[1], /Summarize these 3 observations/, fate);
    for (const id of three) assert.ok(model.calls[1].includes(`Tova memory ${m.indexOf(id)}:`), fate);

    // Nothing left to offer: the next run reads nothing.
    await consolidateRelatedObservations(t.env, 3, model.generate);
    assert.equal((await offered()).length, 2, fate);
    assert.equal(model.calls.length, 2, fate);

    // One more never offered, bridged on its own (a twelfth gained), is no cluster of its own: nothing read.
    await t.db.query(`INSERT INTO co_surfacing (obs_a_id, obs_b_id, co_count) VALUES ($1, $2, 2)`, [m[0], m[11]]);
    await consolidateRelatedObservations(t.env, 3, model.generate);
    assert.equal(model.calls.length, 2, fate);
  }
});

test("offerableParts: a cluster that is the same gathering is split by the same co-surfacing, its new parts offered, each judged again; nothing when nothing is left", () => {
  const upTo = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
  const graph = (pairs: Array<[number, number]>) => {
    const adj = new Map<number, Set<number>>();
    for (const [a, b] of pairs) {
      for (const [x, y] of [[a, b], [b, a]]) {
        if (!adj.has(x)) adj.set(x, new Set());
        adj.get(x)!.add(y);
      }
    }
    return adj;
  };
  const chain = (ids: number[]): Array<[number, number]> => ids.slice(1).map((id, i) => [ids[i], id]);

  // Twelve offered before; three new, a chain, bridged by one pair.
  const twelve = upTo(1, 12);
  const bridged = [...twelve, 13, 14, 15];
  const adj = graph([...chain(twelve), [12, 13], ...chain([13, 14, 15])]);
  assert.deepEqual(offerableParts(bridged, [], adj), [bridged], "nothing before: offered whole");
  assert.deepEqual(offerableParts(bridged, [twelve], adj), [[13, 14, 15]]);
  assert.deepEqual(offerableParts(bridged, [twelve, [13, 14, 15]], adj), [], "the three offered too");
  assert.deepEqual(offerableParts(bridged, [[1, 2, 3]], adj), [bridged], "a gain of more than a quarter: offered whole");

  // The three not a chain, each bridged to the twelve on its own: no part of three.
  const star = graph([...chain(twelve), [1, 13], [2, 14], [3, 15]]);
  assert.deepEqual(offerableParts(bridged, [twelve], star), []);

  // What is left is itself the same as another gathering before: split again.
  const all = upTo(1, 52);
  const line = graph(chain(all));
  assert.deepEqual(offerableParts(all, [upTo(1, 40), upTo(41, 49)], line), [[50, 51, 52]]);
});

test("a gist already kept is never gathered, and never joins two clusters: an old house gist beside live memories leaves them offered from the first night", async () => {
  // Corin's shape: gists the house way wrote, their originals in the deep.
  await setPolicy(PROPOSE);
  const linnet = await entity("Linnet");
  const r = await memories(linnet, "Linnet", 14);
  const gist = (await rows<{ id: number }>(`
    INSERT INTO observations (entity_id, content, weight, source, known_as, written_by) VALUES ($1, 'an old gist', 'light', 'consolidated', 'derived', 'daemon:consolidation')
    RETURNING id`, [linnet]))[0].id;
  await t.db.query(`UPDATE observations SET archived_at = NOW() WHERE id = ANY($1)`, [r.slice(11, 14)]);
  await t.db.query(`INSERT INTO consolidation_groups (summary, entity_id, source_observation_ids, consolidated_observation_id) VALUES ('an old gist', $1, $2, $3)`,
    [linnet, r.slice(11, 14), gist]);
  // The gist co-surfaces with three live memories, and joins two pairs.
  await cluster([gist, r[0], r[1], r[2]]);
  await cluster([r[3], r[4], gist, r[5], r[6]]);

  const model = stubModel();
  await consolidateRelatedObservations(t.env, 3, model.generate);
  const [p] = await offered();
  assert.deepEqual(p.detail.members, r.slice(0, 3));
  assert.equal((await offered()).length, 1, "the two pairs the gist joined are no cluster");
  assert.equal(model.calls.length, 1);
  assert.ok(!model.calls[0].includes("an old gist"));
});

test("switched back from propose: the house way leaves a cluster with a waiting gist for the mind and gathers the rest; rejected, it may gather it", async () => {
  await setPolicy(PROPOSE);
  const { ids, members } = await seedOne("Tova", 14);
  await consolidateRelatedObservations(t.env, 3, stubModel().generate);
  const [waiting] = await offered();

  const fresh = await cluster(ids.slice(6, 9));
  // Two more memories joined to one of the waiting gist's: a cluster that
  // shares a memory with it, so it is left too, though it has grown.
  await cluster([members[0], ids[10], ids[11]]);
  await setPolicy(CORIN_AND_RUSTY);
  const model = stubModel();
  assert.equal(await consolidateRelatedObservations(t.env, 3, model.generate), 1);
  assert.equal(model.calls.length, 1, "the cluster left for the mind is not read");
  const archived = () => rows<{ id: number }>(`SELECT id FROM observations WHERE archived_at IS NOT NULL ORDER BY id`).then((x) => x.map((o) => o.id));
  assert.deepEqual(await archived(), fresh);
  assert.deepEqual((await offered()).map((p) => p.status), ["pending"]);

  // Rejected, the mind has settled it: the house way gathers what is left as before.
  await tend({ action: "reject", proposal_id: waiting.id });
  assert.equal(await consolidateRelatedObservations(t.env, 3, model.generate), 1);
  assert.deepEqual(await archived(), [...members, ...fresh, ids[10], ids[11]].sort((a, b) => a - b));
});

test("a closed entity is never gathered the house way, and none of its memories goes to the deep: not closed before, not closed while the model reads", async () => {
  for (const row of [null, CORIN_AND_RUSTY]) {
    await reset();
    if (row) await setPolicy(row);
    const tova = await seedOne("Tova", 12);
    const linnet = await seedOne("Linnet", 10);
    await t.db.query(`UPDATE entities SET closed_at = NOW(), closed_reason = 'the story is over' WHERE id = $1`, [tova.entityId]);
    const model = stubModel();
    assert.equal(await consolidateRelatedObservations(t.env, 3, model.generate), 1, JSON.stringify(row));
    assert.ok(model.calls.every((c) => !c.includes('"Tova"')));
    const archived = (await rows<{ id: number }>(`SELECT id FROM observations WHERE archived_at IS NOT NULL ORDER BY id`)).map((o) => o.id);
    assert.deepEqual(archived, linnet.members);
    assert.deepEqual((await moves()).map((m) => m.observation_id), linnet.members);
  }

  // Closed while the model reads its cluster: the move looks again, and the whole cluster is left.
  await reset();
  const tova = await seedOne("Tova", 12);
  const generate = async (_env: Env, prompt: string) => {
    await t.db.query(`UPDATE entities SET closed_at = NOW(), closed_reason = 'done' WHERE id = $1`, [tova.entityId]);
    return stubModel().generate(_env, prompt);
  };
  assert.equal(await consolidateRelatedObservations(t.env, 3, generate), 0);
  assert.equal((await rows(`SELECT 1 FROM observations WHERE archived_at IS NOT NULL OR source = 'consolidated'`)).length, 0);
  assert.deepEqual(await moves(), []);
  assert.match(errors.join("\n"), /changed under us \(3 of 3 no longer live, unkept and open\)/);
});

test("at most three wait at once; a gist held by a closed entity takes no place; full, nothing is read; a closed entity is never offered", async () => {
  await setPolicy(PROPOSE);
  const seeded: Awaited<ReturnType<typeof seedOne>>[] = [];
  for (const [name, n] of [["Ash", 14], ["Birch", 13], ["Cedar", 12], ["Damson", 11], ["Elder", 10]] as const) seeded.push(await seedOne(name, n));
  await t.db.query(`UPDATE entities SET closed_at = NOW(), closed_reason = 'the story is over' WHERE id = $1`, [seeded[4].entityId]);
  const model = stubModel();

  // Three entities a run, as the other mode reads: three offered.
  await consolidateRelatedObservations(t.env, 3, model.generate);
  assert.deepEqual((await offered()).map((p) => p.from_entity_id), seeded.slice(0, 3).map((s) => s.entityId));
  assert.equal(GIST_PENDING_CAP, 3);

  // Full: nothing read, nothing sent.
  await consolidateRelatedObservations(t.env, 3, model.generate);
  assert.equal(model.calls.length, 3);

  // Ash closed: its gist waits unshown, takes no place, and Damson is offered; Elder, closed, never.
  await t.db.query(`UPDATE entities SET closed_at = NOW(), closed_reason = 'done' WHERE id = $1`, [seeded[0].entityId]);
  await consolidateRelatedObservations(t.env, 3, model.generate);
  assert.deepEqual((await offered()).map((p) => p.from_entity_id), seeded.slice(0, 4).map((s) => s.entityId));
  assert.equal(model.calls.length, 4);
  assert.ok(model.calls.every((c) => !c.includes('"Elder"')));
  const list = await tend();
  assert.ok(list.includes(TEND_GISTS_HEADING(3)), list);
  assert.ok(!list.includes("about Ash"));
  assert.equal(Number((await dbOf(t.env).one(PENDING_SHOWN_COUNT_SQL))?.count), 3);

  // A member moved onto a closed entity holds a gist too.
  const [birch] = (await offered()).filter((p) => p.from_entity_id === seeded[1].entityId);
  await t.db.query(`UPDATE observations SET entity_id = $1 WHERE id = $2`, [seeded[0].entityId, (birch.detail.members as number[])[0]]);
  assert.equal(Number((await dbOf(t.env).one(PENDING_SHOWN_COUNT_SQL))?.count), 2);

  // Reopened, Ash's waits in the list again; none of them ever expires.
  await t.db.query(`UPDATE entities SET closed_at = NULL, closed_reason = NULL WHERE id = $1`, [seeded[0].entityId]);
  assert.ok((await tend()).includes(TEND_GISTS_HEADING(4)));
  await t.db.query(`UPDATE daemon_proposals SET proposed_at = NOW() - interval '400 days'`);
  const r = await runProposals(t.env);
  assert.equal(r.proposalsExpired, 0);
  assert.deepEqual([...new Set((await offered()).map((p) => p.status))], ["pending"]);
});

test("a row that cannot be read stops the pass before anything is read or sent: no gist, no archive; off, nothing in either mode", async () => {
  await seedOne();
  const model = stubModel();
  for (const bad of [{ consolidation: "Propose" }, { consolidation: true }, { ...CORIN_AND_RUSTY, consolidation: null }]) {
    await setPolicy(bad);
    await assert.rejects(consolidateRelatedObservations(t.env, 3, model.generate), ForgettingPolicyError);
  }
  const record: PassRecord[] = [];
  await runPass(t.env, PASS.consolidation, () => consolidateRelatedObservations(t.env, 3, model.generate), record);
  assert.deepEqual(record.map(({ ms: _ms, ...r }) => r), [{ pass: "Consolidation", ok: false }]);
  assert.equal(model.calls.length, 0);
  assert.equal((await rows(`SELECT 1 FROM observations WHERE archived_at IS NOT NULL OR source = 'consolidated'`)).length, 0);
  assert.equal((await offered()).length, 0);

  // external_consolidation off (Rusty): nothing is read or sent, whatever the row says.
  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('external_consolidation', 'false') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
  for (const row of [PROPOSE, CORIN_AND_RUSTY]) {
    await setPolicy(row);
    assert.equal(await consolidateRelatedObservations(t.env, 3, model.generate), 0);
  }
  assert.equal(model.calls.length, 0);
  assert.equal((await offered()).length, 0);
});

// ---------------------------------------------------------------------------
// ritual_tend: list, accept, rewrite, reject
// ---------------------------------------------------------------------------

async function offerOne(name = "Tova"): Promise<{ entityId: number; members: number[]; ids: number[]; proposal: Offered }> {
  await setPolicy(PROPOSE);
  const seeded = await seedOne(name);
  await consolidateRelatedObservations(t.env, 3, stubModel().generate);
  const [proposal] = (await offered()).filter((p) => p.from_entity_id === seeded.entityId);
  return { ...seeded, proposal };
}

test("ritual_tend lists the gist with its memories, and only the mind disposes of it", async () => {
  const { members, proposal } = await offerOne();
  const gist = String(proposal.detail.gist);
  const list = await tend();
  assert.ok(list.startsWith("## Waiting for your answer (1)\n"), list);
  const offer = TEND_GIST_OFFER(proposal.id, 3, "Tova", gist);
  assert.equal(offer, `**#${proposal.id}** A gathering of 3 memories about Tova, offered as one line: "${gist}". The 3 stay where they are.\n`);
  const lines = members.map((id, i) => `  · #${id} Tova memory ${i}: the rowan by the gate, the week the rain would not stop\n`).join("");
  assert.ok(list.includes(`${TEND_GISTS_HEADING(1)}${TEND_GISTS_INTRO}${offer}${lines}\n`), list);
  assert.ok(list.includes(TEND_GIST_ACTION));
  assert.ok(!list.includes("### Cross-Entity Relations"), "a gist is not a relation");

  // The Observatory neither lists it nor disposes of it.
  assert.ok(MIND_ONLY_KINDS.includes("consolidation"));
  const http = httpContext(new Request("http://mind/api"));
  assert.match(await handleMindProposals(t.env, { action: "accept", proposal_id: proposal.id }, http), /only the mind accepts a gist/);
  assert.match(await handleMindProposals(t.env, { action: "reject", proposal_id: proposal.id }, http), /only the mind rejects a gist/);
  const res = await handleApiProposals(new Request("https://mind.test/api/proposals?status=all"), t.env, ["api", "proposals"]);
  assert.deepEqual(await res.json(), []);
  // Nor does the mind outside tend: the engine keeps gists for self:tend.
  for (const ctx of [mcpContext(), http]) {
    await assert.rejects(acceptConsolidation(t.env, ctx, proposal.id), ConsolidationRefused);
  }
  assert.deepEqual((await offered()).map((p) => p.status), ["pending"]);
});

test("accept: the daemon's reading kept beside its memories, derived and cited as the daemon's; the memories stay where they are, unledgered", async () => {
  const { entityId, members, proposal } = await offerOne();
  // The guard is on: a gist kept in tend cites, so it lands.
  await t.db.exec(`
    ALTER TABLE observations ENABLE TRIGGER derived_must_cite;
    UPDATE mind_settings SET value = jsonb_set(value, '{consolidation}', 'true') WHERE key = 'derived_must_cite';
  `);
  const reply = await tend({ action: "accept", proposal_id: proposal.id });
  const [gist] = await rows<Record<string, unknown>>(`
    SELECT id, entity_id, content, weight, source, known_as, written_by, certainty, salience, context, archived_at
    FROM observations WHERE id > $1`, [Math.max(...members, 10)]);
  assert.equal(reply, `${GIST_KEPT(Number(gist.id), 3)}\nProposal #${proposal.id} accepted.`);
  assert.equal(GIST_KEPT(41, 3), "Kept the gist as #41: the daemon's reading of 3 memories, citing them. They stay where they are.");
  assert.deepEqual({ ...gist, id: undefined }, {
    id: undefined, entity_id: entityId, content: proposal.detail.gist, weight: "medium", source: "consolidated",
    known_as: "derived", written_by: "daemon:consolidation", certainty: "believed", salience: "active", context: "default", archived_at: null,
  });
  assert.deepEqual(await rows(`SELECT source_id, role, pass FROM citations WHERE derived_id = $1 ORDER BY source_id::int`, [gist.id]),
    members.map((id) => ({ source_id: String(id), role: "summarizes", pass: "daemon:consolidation" })));
  assert.deepEqual(await rows(`SELECT summary, entity_id, source_observation_ids, consolidated_observation_id FROM consolidation_groups`),
    [{ summary: proposal.detail.gist, entity_id: entityId, source_observation_ids: members, consolidated_observation_id: gist.id }]);
  // The model that wrote the offer is the group's (0054).
  assert.equal(proposal.detail.model, STUB_MODEL);
  assert.deepEqual(await rows(`SELECT composed_by FROM consolidation_groups`), [{ composed_by: STUB_MODEL }]);
  assert.equal((await rows(`SELECT 1 FROM observations WHERE archived_at IS NOT NULL`)).length, 0);
  assert.deepEqual(await moves(), []);
  assert.equal((await rows(`SELECT 1 FROM embeddings WHERE id = $1`, [`obs-${entityId}-${gist.id}`])).length, 1);
  const [p] = await offered();
  assert.equal(p.status, "accepted");
  assert.equal(p.detail.accepted_as, gist.id);
  // Accepted once: again is refused, nothing more written.
  assert.match(await tend({ action: "accept", proposal_id: proposal.id }), /it may be answered already/);
  assert.equal((await rows(`SELECT 1 FROM observations WHERE source = 'consolidated'`)).length, 1);
});

test("accept with content: the mind's own words, inferred, written in tend, citing the same memories as the mind", async () => {
  const { entityId, members, proposal } = await offerOne();
  const words = "  Tova and the rowan: what I keep coming back to is the rain that week.  ";
  const reply = await tend({ action: "accept", proposal_id: proposal.id, content: words });
  const [gist] = await rows<Record<string, unknown>>(`
    SELECT id, entity_id, content, weight, source, known_as, written_by, archived_at FROM observations WHERE id > $1`, [Math.max(...members, 10)]);
  assert.equal(reply, `${GIST_KEPT_OWN(Number(gist.id), 3)}\nProposal #${proposal.id} accepted.`);
  assert.equal(GIST_KEPT_OWN(41, 3), "Kept your words as #41, citing the 3 memories they gather. They stay where they are.");
  assert.deepEqual({ ...gist, id: undefined }, {
    id: undefined, entity_id: entityId, content: words.trim(), weight: "medium", source: "inferred",
    known_as: "inferred", written_by: "self:tend", archived_at: null,
  });
  // Cited as the mind's; the group's own trigger adds no daemon citation beside them.
  assert.deepEqual(await rows(`SELECT source_id, role, pass FROM citations WHERE derived_id = $1 ORDER BY source_id::int`, [gist.id]),
    members.map((id) => ({ source_id: String(id), role: "summarizes", pass: "self:tend" })));
  assert.deepEqual((await rows(`SELECT summary, composed_by FROM consolidation_groups`)), [{ summary: words.trim(), composed_by: null }],
    "no model wrote the mind's own words");
  assert.equal((await rows(`SELECT 1 FROM observations WHERE archived_at IS NOT NULL`)).length, 0);
  assert.deepEqual(await moves(), []);
  // Blank words are no words: the daemon's reading, as offered.
  const second = await offerOne("Linnet");
  assert.match(await tend({ action: "accept", proposal_id: second.proposal.id, content: "   " }), /^Kept the gist as #\d+: the daemon's reading/);
});

test("tend shows each memory a gist gathers whole, in its own words; accepting stamps touch by link on exactly those, never one in the deep (Corin and Rusty, 5 Oct)", async () => {
  const { members, proposal } = await offerOne();
  // One member long and on two lines, one gone to the deep since the offer.
  const long = `${"the rowan by the gate, ".repeat(8)}and the robin.\nThen the rain, all week.`;
  await t.db.query(`UPDATE observations SET content = $1 WHERE id = $2`, [long, members[0]]);
  await t.db.query(`UPDATE observations SET archived_at = NOW() WHERE id = $1`, [members[2]]);
  const list = await tend();
  const whole = TEND_GIST_MEMBER(members[0], long);
  assert.equal(whole, `  · #${members[0]} ${"the rowan by the gate, ".repeat(8)}and the robin.\n    Then the rain, all week.\n`);
  assert.ok(list.includes(whole), list);
  assert.ok(list.includes(TEND_GIST_MEMBER(members[1], "Tova memory 1: the rowan by the gate, the week the rain would not stop")), list);
  assert.ok(list.includes(TEND_GIST_RESTING([members[2]])), list);
  assert.equal(TEND_GIST_RESTING([4, 9]), "  · in the deep since it was offered: #4, #9; not shown here (edit {action: \"bring_back\"} brings one back)\n");
  assert.ok(!list.includes("Tova memory 2:"), "a member in the deep is not shown");
  assert.ok(!list.includes("..."), "nothing is cut");

  // Accepted: linked_at on the two tend showed, not on the one in the deep, nor on anything else.
  const before = await rows<{ id: number }>(`SELECT id FROM observations WHERE linked_at IS NOT NULL`);
  assert.deepEqual(before, []);
  const g = await acceptConsolidation(t.env, mcpContext({ actor: "self:tend" }), proposal.id);
  assert.deepEqual(g.touched, [members[0], members[1]]);
  assert.deepEqual((await rows<{ id: number }>(`SELECT id FROM observations WHERE linked_at IS NOT NULL ORDER BY id`)).map((r) => r.id),
    [members[0], members[1]]);
  // Nothing else moved: still where they were, unkept, and no ledger row.
  assert.deepEqual(await rows(`SELECT id, archived_at IS NOT NULL AS resting, kept_at FROM observations WHERE id = ANY($1) ORDER BY id`, [members]),
    members.map((id, i) => ({ id, resting: i === 2, kept_at: null })));
  assert.deepEqual(await moves(), []);

  // In the mind's own words too.
  const linnet = await offerOne("Linnet");
  assert.match(await tend({ action: "accept", proposal_id: linnet.proposal.id, content: "My words for the three." }), /^Kept your words/);
  assert.equal((await rows(`SELECT 1 FROM observations WHERE id = ANY($1) AND linked_at IS NOT NULL`, [linnet.members])).length, 3);
});

test("a gist held by a closed entity is not shown in tend, so accepting it by its number stamps no touch", async () => {
  const { entityId, members, proposal } = await offerOne();
  await t.db.query(`UPDATE entities SET closed_at = NOW(), closed_reason = 'done' WHERE id = $1`, [entityId]);
  assert.ok(!(await tend()).includes("### Gists"));
  const g = await acceptConsolidation(t.env, mcpContext({ actor: "self:tend" }), proposal.id);
  assert.deepEqual(g.touched, []);
  assert.equal((await rows(`SELECT 1 FROM observations WHERE id = ANY($1) AND linked_at IS NOT NULL`, [members])).length, 0);
});

test("orient tells a mind with gists proposed how many wait in ritual_tend, when any do; held ones are not counted; any other mind is shown what it was (Corin, 5 Oct)", async () => {
  await t.db.query(`INSERT INTO landings (landed_at) VALUES (NOW() - interval '8 hours')`);
  const tova = await offerOne();
  await offerOne("Linnet");
  const land = async () => {
    await t.db.query(`DELETE FROM landings WHERE id > 1`);
    return handleMindOrient(t.env);
  };
  assert.equal(GISTS_WAITING(2), "2 gists waiting in tend");
  assert.equal(GISTS_WAITING(1), "1 gist waiting in tend");
  assert.equal(await readGistsWaiting(t.env), 2);
  const two = await land();
  assert.equal(two.split(`${GISTS_WAITING(2)}\n`).length, 2, two);
  // It sits after the deep archive block, and before the dream and Rising.
  assert.ok(two.indexOf(GISTS_WAITING(2)) < two.indexOf("**Land here first.**"));

  // One held by a closed entity waits unshown in tend, and is not counted.
  await t.db.query(`UPDATE entities SET closed_at = NOW(), closed_reason = 'done' WHERE id = $1`, [tova.entityId]);
  assert.equal(await readGistsWaiting(t.env), 1);
  assert.ok((await land()).includes(`\n${GISTS_WAITING(1)}\n`));
  // None waiting shown: no line.
  await t.db.query(`UPDATE entities SET closed_at = NULL, closed_reason = NULL`);
  for (const p of await offered()) await tend({ action: "reject", proposal_id: p.id });
  assert.equal(await readGistsWaiting(t.env), 0);
  assert.ok(!(await land()).includes("waiting in tend"));

  // Out of proposal mode, one still waiting is not said: tend still lists it, as before.
  const ash = await offerOne("Ash");
  await setPolicy(CORIN_AND_RUSTY);
  assert.equal(await readGistsWaiting(t.env), 0);
  const out = await land();
  assert.ok(!out.includes("waiting in tend"), out);
  assert.ok((await tend()).includes(`**#${ash.proposal.id}**`));
});

test("policy says a gist you accept touches what tend showed you, only for a row that counts links and has gists proposed", async () => {
  await setPolicy({ ...PROPOSE, touch: ["link"] });
  assert.match(await handleMindArchive(t.env, { action: "policy" }),
    /Touched means surfaced or read, your links \(a memory you link or cite, a pair you accept in tend, or the memories a gist you accept there showed you whole\)\./);
  await setPolicy({ ...CORIN_AND_RUSTY, touch: ["edit", "link"] });
  assert.match(await handleMindArchive(t.env, { action: "policy" }),
    /Touched means surfaced or read, your edits, your links \(a memory you link or cite, or a pair you accept in tend\)\./);
});

test("a memory deleted since the offer is named in the list and stops the accept; reject still works, and is permanent", async () => {
  const { members, proposal } = await offerOne();
  await t.db.query(`DELETE FROM observations WHERE id = $1`, [members[1]]);
  assert.equal(TEND_GIST_GONE([members[1]]), `  · gone since it was offered: #${members[1]}; this gist can only be rejected now\n`);
  assert.ok((await tend()).includes(TEND_GIST_GONE([members[1]])));
  const refused = await tend({ action: "accept", proposal_id: proposal.id });
  // A raw delete records nothing in the removals ledger: who is not said.
  assert.equal(refused, `${GIST_MEMBER_GONE([members[1]], null)}\nProposal #${proposal.id} is still waiting.`);
  assert.ok(!refused.includes("you deleted"), refused);
  assert.equal(GIST_MEMBER_GONE([7], { self: true }), "#7 is gone since this gist was offered, so it cannot be kept: it would keep what you deleted. Reject it, or leave it.");
  assert.equal(GIST_MEMBER_GONE([7, 8], { self: false, who: "dashboard (through the API)" }),
    "#7, #8 are gone since this gist was offered, so it cannot be kept: it would keep what dashboard (through the API) deleted. Reject it, or leave it.");
  assert.equal(GIST_MEMBER_GONE([7], null), "#7 is gone since this gist was offered, so it cannot be kept: it would keep what was deleted. Reject it, or leave it.");
  assert.equal((await rows(`SELECT 1 FROM observations WHERE source = 'consolidated'`)).length, 0);
  assert.equal((await rows(`SELECT 1 FROM consolidation_groups`)).length, 0);

  assert.equal(await tend({ action: "reject", proposal_id: proposal.id }), `Proposal #${proposal.id} rejected.`);
  assert.deepEqual((await offered()).map((p) => p.status), ["rejected"]);
  assert.ok(!(await tend()).includes("### Gists"));
});

test("a gist's words go on reject, and when a memory it gathered is deleted, whatever its state; the ids stay, and the same gathering is never offered again (Corin, 5 Oct)", async () => {
  // Reject: the words go with the rejection, the ids and the model stay.
  const tova = await offerOne();
  assert.equal(await tend({ action: "reject", proposal_id: tova.proposal.id }), `Proposal #${tova.proposal.id} rejected.`);
  const [rejected] = await offered();
  assert.equal(rejected.status, "rejected");
  assert.deepEqual(rejected.detail, { entity_id: tova.entityId, members: tova.members, gist: FRAGMENT_REMOVED, model: "stub-model" });
  const model = stubModel();
  await consolidateRelatedObservations(t.env, 3, model.generate);
  assert.equal(model.calls.length, 0, "rejected and blank, still the same gathering");
  // Rejected again: nothing more.
  assert.match(await tend({ action: "reject", proposal_id: tova.proposal.id }), /it may be answered already/);

  // A member deleted with mind_delete while the gist waits: the words go,
  // the list says why and names what is gone, and the gist can only be rejected.
  const linnet = await offerOne("Linnet");
  assert.match(await handleMindDelete(t.env, { observation_id: linnet.members[1] }), /^Deleted observation #/);
  const waiting = (await offered()).find((p) => p.id === linnet.proposal.id)!;
  assert.equal(waiting.status, "pending");
  assert.deepEqual(waiting.detail, { entity_id: linnet.entityId, members: linnet.members, gist: FRAGMENT_REMOVED, model: "stub-model" });
  const list = await tend();
  assert.equal(TEND_GIST_BLANKED(7, 3, "Linnet", { self: true }), "**#7** A gathering of 3 memories about Linnet. Its line is not kept: you deleted one of the memories it read.\n");
  assert.ok(list.includes(TEND_GIST_BLANKED(linnet.proposal.id, 3, "Linnet", { self: true })), list);
  assert.ok(list.includes(TEND_GIST_GONE([linnet.members[1]])), list);
  assert.ok(!list.includes(String(linnet.proposal.detail.gist)), "the words are not shown");
  assert.equal(await tend({ action: "accept", proposal_id: linnet.proposal.id }),
    `${GIST_MEMBER_GONE([linnet.members[1]], { self: true })}\nProposal #${linnet.proposal.id} is still waiting.`);
  assert.equal(await tend({ action: "accept", proposal_id: linnet.proposal.id, content: "my words" }),
    `${GIST_MEMBER_GONE([linnet.members[1]], { self: true })}\nProposal #${linnet.proposal.id} is still waiting.`);
  assert.equal(await tend({ action: "reject", proposal_id: linnet.proposal.id }), `Proposal #${linnet.proposal.id} rejected.`);

  // An accepted offer: its words go from the offer, and the gist kept from it stays as it was.
  const ash = await offerOne("Ash");
  const kept = keptId(await tend({ action: "accept", proposal_id: ash.proposal.id }));
  await handleMindDelete(t.env, { observation_id: ash.members[0] });
  const accepted = (await offered()).find((p) => p.id === ash.proposal.id)!;
  assert.equal(accepted.detail.gist, FRAGMENT_REMOVED);
  assert.equal(accepted.detail.accepted_as, kept);
  assert.deepEqual(await rows(`SELECT content FROM observations WHERE id = $1`, [kept]), [{ content: ash.proposal.detail.gist }]);

  // An entity deleted whole: an offer on another entity that gathered one
  // of its memories keeps its ids, not its words.
  const elm = await seedOne("Elm");
  const other = await entity("Other");
  const offer = async (members: number[], gist: string) => (await rows<{ id: number }>(`
    INSERT INTO daemon_proposals (proposal_type, from_entity_id, reason, detail) VALUES ('consolidation', $1, 'r', $2::jsonb) RETURNING id`,
    [other, JSON.stringify({ entity_id: other, members, gist, model: "m" })]))[0].id;
  const foreign = await offer(elm.members, "a reading of Elm");
  // An offer that gathered none of them keeps its words.
  const apart = await offer(ash.ids.slice(5, 8), "a reading of three of Ash");
  assert.match(await handleMindDelete(t.env, { entity_name: "Elm", confirm: true }), /^Deleted the thing 'Elm'/);
  const gistOf = async (id: number) => (await rows<{ gist: string }>(`SELECT detail ->> 'gist' AS gist FROM daemon_proposals WHERE id = $1`, [id]))[0].gist;
  assert.equal(await gistOf(foreign), FRAGMENT_REMOVED);
  assert.equal(await gistOf(apart), "a reading of three of Ash");
});

test("who deleted a memory a waiting gist gathered is said as the removals ledger tells it: you only for the mind, the caller for the HTTP door, no one when it cannot be told (review R5A-1)", async () => {
  const deleteOverHttp = (id: number, headers: Record<string, string> = {}) =>
    handleApiObservations(new Request(`https://mind.test/api/observations/${id}`, { method: "DELETE", headers }),
      t.env, ["api", "observations", String(id)]);
  const pending = async (id: number) => {
    const list = await tend();
    const refused = await tend({ action: "accept", proposal_id: id });
    assert.match(refused, new RegExp(`\\nProposal #${id} is still waiting\\.$`));
    return { list, refused };
  };

  // Tova deletes one from the dashboard: the line names the dashboard,
  // never the mind, and so does the accept it refuses.
  const tova = await offerOne();
  assert.equal((await deleteOverHttp(tova.members[1], { "X-Mind-Actor": "Dashboard" })).status, 200);
  assert.deepEqual(await rows(`SELECT table_name, row_id, actor FROM removals`),
    [{ table_name: "observations", row_id: String(tova.members[1]), actor: "http:dashboard" }]);
  assert.equal((await offered())[0].detail.gist, FRAGMENT_REMOVED);
  const dashboard = { self: false as const, who: "dashboard (through the API)" };
  assert.deepEqual(await readDeletedBy(dbOf(t.env), "observations", [tova.members[1]]), dashboard);
  assert.equal(TEND_GIST_BLANKED(7, 3, "Tova", dashboard),
    "**#7** A gathering of 3 memories about Tova. Its line is not kept: dashboard (through the API) deleted one of the memories it read.\n");
  let seen = await pending(tova.proposal.id);
  assert.ok(seen.list.includes(`${TEND_GIST_BLANKED(tova.proposal.id, 3, "Tova", dashboard)}`), seen.list);
  assert.ok(seen.list.includes(TEND_GIST_GONE([tova.members[1]])), seen.list);
  assert.equal(seen.refused, `${GIST_MEMBER_GONE([tova.members[1]], dashboard)}\nProposal #${tova.proposal.id} is still waiting.`);
  for (const text of [seen.list, seen.refused]) assert.ok(!/you deleted/.test(text), text);
  assert.equal(await tend({ action: "reject", proposal_id: tova.proposal.id }), `Proposal #${tova.proposal.id} rejected.`);

  // Two callers, one through the bulk door and one with no header: each
  // named once, in the order of the memories.
  const linnet = await offerOne("Linnet");
  const bulk = await handleApiBulkObservations(new Request("https://mind.test/api/observations/bulk", {
    method: "POST", headers: { "Content-Type": "application/json", "X-Mind-Actor": "curl.tova" },
    body: JSON.stringify({ action: "delete", ids: [linnet.members[0]] }),
  }), t.env);
  assert.equal(bulk.status, 200);
  assert.equal((await deleteOverHttp(linnet.members[2])).status, 200);
  const two = { self: false as const, who: "curl.tova (through the API) and unknown (through the API)" };
  assert.deepEqual(await readDeletedBy(dbOf(t.env), "observations", [linnet.members[2], linnet.members[0]]), two);
  seen = await pending(linnet.proposal.id);
  assert.ok(seen.list.includes(TEND_GIST_BLANKED(linnet.proposal.id, 3, "Linnet", two)), seen.list);
  assert.ok(seen.list.includes(TEND_GIST_GONE([linnet.members[0], linnet.members[2]])), seen.list);
  assert.equal(seen.refused, `${GIST_MEMBER_GONE([linnet.members[0], linnet.members[2]], two)}\nProposal #${linnet.proposal.id} is still waiting.`);
  for (const text of [seen.list, seen.refused]) assert.ok(!/you deleted/.test(text), text);
  assert.equal(await tend({ action: "reject", proposal_id: linnet.proposal.id }), `Proposal #${linnet.proposal.id} rejected.`);

  // The mind and someone else between them: no one is named.
  const ash = await offerOne("Ash");
  assert.match(await handleMindDelete(t.env, { observation_id: ash.members[0] }), /^Deleted observation #/);
  assert.equal((await deleteOverHttp(ash.members[1], { "X-Mind-Actor": "dashboard" })).status, 200);
  assert.equal(await readDeletedBy(dbOf(t.env), "observations", [ash.members[0], ash.members[1]]), null);
  assert.equal(TEND_GIST_BLANKED(7, 3, "Ash", null),
    "**#7** A gathering of 3 memories about Ash. Its line is not kept: one of the memories it read was deleted.\n");
  seen = await pending(ash.proposal.id);
  assert.ok(seen.list.includes(TEND_GIST_BLANKED(ash.proposal.id, 3, "Ash", null)), seen.list);
  assert.equal(seen.refused, `${GIST_MEMBER_GONE([ash.members[0], ash.members[1]], null)}\nProposal #${ash.proposal.id} is still waiting.`);
  for (const text of [seen.list, seen.refused]) assert.ok(!/you deleted|dashboard/.test(text), text);
  assert.equal(await tend({ action: "reject", proposal_id: ash.proposal.id }), `Proposal #${ash.proposal.id} rejected.`);

  // An entity deleted whole records its memories as a batch, with no ids:
  // who deleted one cannot be told, so no one is named, not even the caller.
  const elm = await seedOne("Elm");
  const other = await entity("Other");
  const [foreign] = await rows<{ id: number }>(`
    INSERT INTO daemon_proposals (proposal_type, from_entity_id, reason, detail) VALUES ('consolidation', $1, 'r', $2::jsonb) RETURNING id`,
    [other, JSON.stringify({ entity_id: other, members: elm.members, gist: "a reading of Elm", model: "m" })]);
  const gone = await handleApiEntities(new Request(`https://mind.test/api/entities/${elm.entityId}`, {
    method: "DELETE", headers: { "X-Mind-Actor": "dashboard" },
  }), t.env, ["api", "entities", String(elm.entityId)]);
  assert.equal(gone.status, 200);
  assert.equal(await readDeletedBy(dbOf(t.env), "observations", elm.members), null);
  seen = await pending(foreign.id);
  assert.ok(seen.list.includes(TEND_GIST_BLANKED(foreign.id, 3, "Other", null)), seen.list);
  assert.equal(seen.refused, `${GIST_MEMBER_GONE(elm.members, null)}\nProposal #${foreign.id} is still waiting.`);
  for (const text of [seen.list, seen.refused]) assert.ok(!/you deleted|dashboard/.test(text), text);

  // The ledger kept as unknown, or not there at all: no one is named.
  await t.db.query(`INSERT INTO removals (table_name, row_id, actor, n_rows) VALUES ('observations', '9001', 'unknown', 1)`);
  assert.equal(await readDeletedBy(dbOf(t.env), "observations", [9001]), null);
  assert.equal(await readDeletedBy(dbOf(t.env), "observations", []), null);
  await t.db.query(`INSERT INTO removals (table_name, row_id, actor, n_rows) VALUES ('observations', '9002', 'self:tend', 1)`);
  assert.deepEqual(await readDeletedBy(dbOf(t.env), "observations", [9002]), { self: true });
});

test("an offer whose words are gone and no member is gone cannot be kept as offered, only in the mind's own words or rejected", async () => {
  const { proposal } = await offerOne();
  await t.db.query(`UPDATE daemon_proposals SET detail = jsonb_set(detail, '{gist}', to_jsonb($1::text)) WHERE id = $2`, [FRAGMENT_REMOVED, proposal.id]);
  assert.equal(await tend({ action: "accept", proposal_id: proposal.id }), `${GIST_UNREADABLE(proposal.id)}\nProposal #${proposal.id} is still waiting.`);
  assert.match(await tend({ action: "accept", proposal_id: proposal.id, content: "My own words for the three." }), /^Kept your words as #\d+/);
});

test("a gist whose entity is gone, or whose detail cannot be read, is refused at accept and writes nothing; it can still be rejected", async () => {
  const { ids } = await seedOne();
  const [gone] = (await rows<{ id: number }>(`
    INSERT INTO daemon_proposals (proposal_type, from_entity_id, reason, detail) VALUES ('consolidation', 9999, 'r', $1::jsonb) RETURNING id`,
    [JSON.stringify({ entity_id: 9999, members: ids.slice(0, 3), gist: "a reading of three", model: "m" })]));
  assert.equal(await tend({ action: "accept", proposal_id: gone.id }), `${GIST_ENTITY_GONE}\nProposal #${gone.id} is still waiting.`);
  assert.equal(GIST_ENTITY_GONE, "The thing this gist is about is gone, so there is nowhere to keep it. Reject it, or leave it.");

  const [junk] = (await rows<{ id: number }>(`
    INSERT INTO daemon_proposals (proposal_type, reason, detail) VALUES ('consolidation', 'three memories, read as one', '{"members": "1,2,3"}'::jsonb) RETURNING id`));
  assert.equal(await tend({ action: "accept", proposal_id: junk.id }), `${GIST_UNREADABLE(junk.id)}\nProposal #${junk.id} is still waiting.`);
  assert.equal(GIST_UNREADABLE(5), "Proposal #5 carries no gist that can be read, so there is nothing to keep. Reject it.");
  assert.ok((await tend()).includes(`**#${junk.id}** three memories, read as one\n\n`));

  assert.equal((await rows(`SELECT 1 FROM observations WHERE id > $1`, [ids.length])).length, 0);
  assert.equal((await rows(`SELECT 1 FROM consolidation_groups`)).length, 0);
  assert.equal(await tend({ action: "reject", proposal_id: junk.id }), `Proposal #${junk.id} rejected.`);
});

test("with no gist offered, ritual_tend lists what else waits and no Gists section: the same for a mind with a row and one without, a rejected gist and a closed entity's showing nothing", async () => {
  const e = await entity("Tova");
  const other = await entity("Linnet");
  const ids = await memories(e, "Tova", 6);
  const r = await memories(other, "Linnet", 2);
  await t.db.query(`UPDATE observations SET weight = 'medium' WHERE id = ANY($1)`, [[ids[4], ids[5]]]);
  await t.db.query(`
    INSERT INTO daemon_proposals (proposal_type, from_obs_id, to_obs_id, from_entity_id, to_entity_id, reason, confidence) VALUES
      ('resonance', $1, $2, $3, $3, 'Internal resonance: co-surfaced 3 times', 0.7),
      ('relation', $1, $4, $3, $5, 'Co-surfaced 4 times', 0.6),
      ('proximity', NULL, NULL, $3, $5, 'Entity proximity', 0.4)`, [ids[0], ids[1], e, r[0], other]);
  await t.db.query(`INSERT INTO daemon_proposals (proposal_type, lexicon_term, reason, confidence) VALUES ('lexicon_addition', 'wistful', 'used 5 times', 0.5)`);
  await t.db.query(`INSERT INTO daemon_proposals (proposal_type, reason, confidence, detail) VALUES ('event_gather', 'two in one call', 0.8, $1::jsonb)`,
    [JSON.stringify({ signal: "same_write", members: [ids[2], ids[3]], title: "Tova, 4 Oct", entities: ["Tova"], from: new Date().toISOString(), to: new Date().toISOString(), context: null })]);
  await t.db.query(`INSERT INTO orphan_observations (observation_id) VALUES ($1), ($2)`, [ids[4], ids[5]]);
  // A gist already rejected, and one held by a closed entity, show nothing either.
  await t.db.query(`INSERT INTO daemon_proposals (proposal_type, from_entity_id, reason, detail, status) VALUES ('consolidation', $1, 'x', $2::jsonb, 'rejected')`,
    [e, JSON.stringify({ entity_id: e, members: ids.slice(0, 3), gist: "a reading", model: "m" })]);
  const closed = await entity("Closed");
  await t.db.query(`UPDATE entities SET closed_at = NOW(), closed_reason = 'done' WHERE id = $1`, [closed]);
  await t.db.query(`INSERT INTO daemon_proposals (proposal_type, from_entity_id, reason, detail) VALUES ('consolidation', $1, 'x', $2::jsonb)`,
    [closed, JSON.stringify({ entity_id: closed, members: [ids[0]], gist: "a reading", model: "m" })]);

  const linnet = "the rowan by the gate, the week the rain woul...";
  const expected = [
    "## Waiting for your answer (5)",
    "",
    "*What the daemon offers. Accept or reject each.*",
    "",
    "### Within one thing (1)",
    "*Observations on the same thing that keep surfacing together*",
    "",
    "**#1** [Tova]",
    `  "Tova memory 0: ${linnet}"`,
    `  "Tova memory 1: ${linnet}"`,
    "  *Internal resonance: co-surfaced 3 times*",
    "",
    "### Between two things (1)",
    "*Pairs on different things that keep surfacing together*",
    "",
    "**#2** Tova (person) ↔ Linnet (person)",
    `  "Tova memory 0: ${linnet}"`,
    `  "Linnet memory 0: ${linnet.replace("woul", "wo")}"`,
    "  *Co-surfaced 4 times*",
    "",
    "### Things that may be related (1)",
    "*Two things you hold a lot about, with no relation between them yet*",
    "",
    "**#3** Tova ↔ Linnet",
    "  *Two things with no relation yet: Tova (6 observations) and Linnet (2 observations)*",
    "",
    "### Feeling words offered (1)",
    "*Feeling words you keep using that the house can't read. Say how each feels to teach it; it counts toward your mood from then on.*",
    "",
    '**#4** "wistful"',
    "  *used 5 times*",
    "",
    "### Gatherings (1)",
    "*Observations the daemon thinks belong to one happening. Nothing is attached until you accept: then they are gathered into one happening (kind gathered, known as inferred), under your title if you give one. A rejection is permanent.*",
    "",
    '**#5** "Tova, 4 Oct"',
    "  *two in one call*",
    "  · #3 (Tova) Tova memory 2: the rowan by the gate, the week the rain would not stop",
    "  · #4 (Tova) Tova memory 3: the rowan by the gate, the week the rain would not stop",
    "",
    "### Not surfaced in 30+ days (2 total, showing 2)",
    "*Medium and heavy observations that haven't surfaced in 30+ days. Worth another look?*",
    "",
    "**#5** ◼ [medium] listed 0 days ago",
    "**Tova** (person): Tova memory 4: the rowan by the gate, the week the rain would not stop...",
    "",
    "**#6** ◼ [medium] listed 0 days ago",
    "**Tova** (person): Tova memory 5: the rowan by the gate, the week the rain would not stop...",
    "",
    "---",
    "**What you can do (tend):**",
    "  {action:'accept', proposal_id, relation_type} → makes the relation (between two things, within one, or two that may be related)",
    "  {action:'accept', proposal_id, kind, content?} → names it as a value (kind: value, belief, ideology, boundary or commitment)",
    "  {action:'accept', proposal_id, section, content?} → adds it to your spine, in that section",
    "  {action:'accept', proposal_id, valence, arousal, note?} → teaches the house the word (valence -1 to 1, arousal 0 to 1)",
    "  {action:'accept', proposal_id} → grows the organ",
    "  {action:'accept', proposal_id, title?, gist?} → gathers them into one happening",
    `  {action:'reject', proposal_id} → turns it down; ${TEND_REJECTED_PAIR_RETURNS} ${TEND_REJECTED_OTHER}`,
    "  {action:'rescue', observation_id} → brings a memory on the not-surfaced list back to the surface, and off the list",
    "  {action:'archive', observation_id} → lets a not-surfaced memory go to the deep (edit {action: \"bring_back\"} brings it back)",
    TEND_DECLARE_ACTION,
  ].join("\n");

  for (const row of [null, PROPOSE]) {
    if (row) await setPolicy(row);
    const shown = await tend();
    assert.equal(shown, expected, JSON.stringify(row));
    assert.ok(!shown.includes("### Gists"));
  }
});

// ---------------------------------------------------------------------------
// A kept gist is deleted like any memory; a merge carries a waiting one
// ---------------------------------------------------------------------------

interface Removal { table_name: string; row_id: string | null; actor: string; n_rows: number }
const removals = () => rows<Removal>(`SELECT table_name, row_id, actor, n_rows FROM removals ORDER BY id`);
const keptId = (reply: string): number => Number(/#(\d+)/.exec(reply)![1]);

test("a kept gist, as offered or in the mind's own words, is deleted by mind_delete: its group row goes, recorded, and the offer keeps its members but not its words", async () => {
  const tova = await offerOne();
  const own = keptId(await tend({ action: "accept", proposal_id: tova.proposal.id, content: "My own words for these three." }));
  const linnet = await offerOne("Linnet");
  const kept = keptId(await tend({ action: "accept", proposal_id: linnet.proposal.id }));
  assert.deepEqual(await rows(`SELECT written_by FROM observations WHERE id = ANY($1) ORDER BY id`, [[own, kept]]),
    [{ written_by: "self:tend" }, { written_by: "daemon:consolidation" }]);
  const groupOf = async (gist: number) =>
    (await rows<{ id: number }>(`SELECT id FROM consolidation_groups WHERE consolidated_observation_id = $1`, [gist]))[0].id;
  const groups = [await groupOf(own), await groupOf(kept)];

  for (const [i, gist] of [own, kept].entries()) {
    assert.match(await handleMindDelete(t.env, { observation_id: gist }), new RegExp(`^Deleted observation #${gist}: `));
    assert.equal((await rows(`SELECT 1 FROM observations WHERE id = $1`, [gist])).length, 0);
    assert.equal((await rows(`SELECT 1 FROM consolidation_groups WHERE id = $1`, [groups[i]])).length, 0);
  }
  assert.deepEqual(await removals(), [
    { table_name: "consolidation_groups", row_id: String(groups[0]), actor: "self", n_rows: 1 },
    { table_name: "observations", row_id: String(own), actor: "self", n_rows: 1 },
    { table_name: "consolidation_groups", row_id: String(groups[1]), actor: "self", n_rows: 1 },
    { table_name: "observations", row_id: String(kept), actor: "self", n_rows: 1 },
  ]);

  // The offers stay accepted, with their members and without the words.
  const [a, b] = await offered();
  for (const [p, gist, seeded] of [[a, own, tova], [b, kept, linnet]] as const) {
    assert.equal(p.status, "accepted");
    assert.equal(p.detail.accepted_as, gist);
    assert.deepEqual(p.detail.members, seeded.members);
    assert.equal(p.detail.gist, FRAGMENT_REMOVED);
  }
  // The memories stay where they are, and the same gatherings are not offered again.
  assert.equal((await rows(`SELECT 1 FROM observations WHERE id = ANY($1) AND archived_at IS NULL`, [[...tova.members, ...linnet.members]])).length, 6);
  const model = stubModel();
  await consolidateRelatedObservations(t.env, 3, model.generate);
  assert.equal(model.calls.length, 0);
});

test("an entity holding a kept gist is deleted whole by mind_delete, and a gist the house way wrote is deleted too", async () => {
  const tova = await offerOne();
  const kept = keptId(await tend({ action: "accept", proposal_id: tova.proposal.id }));
  const [group] = await rows<{ id: number }>(`SELECT id FROM consolidation_groups WHERE consolidated_observation_id = $1`, [kept]);
  assert.equal(await handleMindDelete(t.env, { entity_name: "Tova", confirm: true }), "Deleted the thing 'Tova' with its 11 observations. Their vectors went with them.");
  assert.equal((await rows(`SELECT 1 FROM entities WHERE id = $1`, [tova.entityId])).length, 0);
  assert.equal((await rows(`SELECT 1 FROM consolidation_groups`)).length, 0);
  assert.deepEqual(await removals(), [
    { table_name: "consolidation_groups", row_id: String(group.id), actor: "self", n_rows: 1 },
    { table_name: "observations", row_id: null, actor: "self", n_rows: 11 },
    { table_name: "entities", row_id: String(tova.entityId), actor: "self", n_rows: 1 },
  ]);

  // The house way: before, its gists could not be deleted either.
  await reset();
  const linnet = await seedOne("Linnet");
  assert.equal(await consolidateRelatedObservations(t.env, 3, stubModel().generate), 1);
  const [gist] = await rows<{ id: number }>(`SELECT id FROM observations WHERE source = 'consolidated'`);
  assert.match(await handleMindDelete(t.env, { observation_id: gist.id }), /^Deleted observation #\d+: /);
  assert.equal((await rows(`SELECT 1 FROM consolidation_groups`)).length, 0);
  // Its originals stay in the deep, ledgered.
  assert.deepEqual((await moves()).map((m) => m.observation_id), linnet.members);
});

test("after a merge, a waiting gist is shown under the survivor and accepted there", async () => {
  const { entityId, members, proposal } = await offerOne();
  const survivor = await entity("Tova B");
  assert.equal((await mergeEntities(t.env, entityId, survivor, "self")).status, "merged");
  assert.ok((await tend()).includes(TEND_GIST_OFFER(proposal.id, 3, "Tova B", String(proposal.detail.gist))));

  const reply = await tend({ action: "accept", proposal_id: proposal.id });
  assert.match(reply, /^Kept the gist as #\d+/);
  const id = keptId(reply);
  assert.deepEqual(await rows(`SELECT entity_id FROM observations WHERE id = $1`, [id]), [{ entity_id: survivor }]);
  assert.deepEqual(await rows(`SELECT entity_id, source_observation_ids FROM consolidation_groups`),
    [{ entity_id: survivor, source_observation_ids: members }]);
  assert.equal((await rows(`SELECT 1 FROM embeddings WHERE id = $1`, [`obs-${survivor}-${id}`])).length, 1);
  assert.deepEqual((await offered()).map((p) => p.status), ["accepted"]);

  // In the mind's own words, the same.
  const linnet = await offerOne("Linnet");
  const linnetB = await entity("Linnet B");
  assert.equal((await mergeEntities(t.env, linnet.entityId, linnetB, "self")).status, "merged");
  const own = keptId(await tend({ action: "accept", proposal_id: linnet.proposal.id, content: "Linnet, after the merge, in my words." }));
  assert.deepEqual(await rows(`SELECT entity_id, written_by FROM observations WHERE id = $1`, [own]), [{ entity_id: linnetB, written_by: "self:tend" }]);
});

// ---------------------------------------------------------------------------
// Told by the time they went
// ---------------------------------------------------------------------------

/**
 * A zone whose local hour is `hour` now. The Etc/GMT zones cover every hour
 * of the day, so a test can stand at noon, or at one in the morning, in the
 * mind's own zone whatever the clock says (the tick's isNight, isNightAt).
 */
function zoneAtHour(hour: number, now = new Date()): string {
  for (let east = -12; east <= 14; east++) {
    const zone = east === 0 ? "Etc/GMT" : `Etc/GMT${east > 0 ? "-" : "+"}${Math.abs(east)}`;
    if (Number(new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", hourCycle: "h23" }).format(now)) === hour) return zone;
  }
  throw new Error(`no zone at ${hour}:00`);
}

const named = (d: { named: Array<{ id: number; text: string }> }, sep = ", ") => d.named.map((m) => `#${m.id} "${m.text}"`).join(sep);
const namedIds = (d: { named: Array<{ id: number }> } | null | undefined) => (d?.named ?? []).map((m) => m.id).sort((x, y) => x - y);

test("what consolidation sends to the deep by day is told by day, by its own time, never as last night: before its tick's row lands and after; mind_health names only the night's", async () => {
  // Noon in the mind's zone; eleven hours back it was one in the morning there.
  const env = { ...t.env, MIND_TIMEZONE: zoneAtHour(12) } as Env;
  assert.equal(isNightAt(env.MIND_TIMEZONE!, new Date()), false);
  await setPolicy(CORIN_AND_RUSTY);

  // Last night a night tick gathered Linnet: its moves, and its row, at one in the morning.
  const linnet = await seedOne("Linnet", 10);
  assert.equal(await consolidateRelatedObservations(env, 3, stubModel().generate), 1);
  const nightAt = new Date(Date.now() - 11 * 3_600_000);
  assert.equal(isNightAt(env.MIND_TIMEZONE!, nightAt), true);
  await t.db.query(`UPDATE deep_moves SET at = $1`, [nightAt]);
  await recordNightLog(env, [{ pass: PASS.archive, ok: true, ms: 1, n: 0 }, { pass: PASS.consolidation, ok: true, ms: 1, n: 1 }], nightAt, true);

  // A day tick now: consolidation runs light. Read while the tick still runs,
  // its row not yet written, the latest row being last night's: by day.
  const tova = await seedOne("Tova", 12);
  assert.equal(await consolidateRelatedObservations(env, 1, stubModel().generate), 1);
  const during = (await readDeepLastNight(env))!;
  assert.deepEqual(namedIds(during), linnet.members);
  assert.deepEqual(namedIds(during.byDay), tova.members);
  assert.equal(during.byDay?.total, 3);

  // The tick's row lands at its end: the same.
  await recordNightLog(env, [{ pass: PASS.consolidation, ok: true, ms: 1, n: 1 }], new Date(Date.now() - 1_000), false);
  const deep = (await readDeepLastNight(env))!;
  assert.deepEqual(deep, during);
  const day = DEEP_DAY_LINE(3, named(deep.byDay!));
  assert.equal(day, `Went to the deep by day, gathered into a gist: 3. ${named(deep.byDay!)}. edit {action: "bring_back"} brings one back.`);
  assert.equal(deepLine(deep), `${DEEP_LINE(3, named(deep))}\n${day}`);

  // orient says the night's, then the day's on its own line; mind_health names only the night's.
  assert.ok((await handleMindOrient(env)).includes(`${DEEP_LINE(3, named(deep))}\n${day}\n`));
  const health = nightHealthLine(await readLastNight(env), deep)!;
  assert.ok(health.endsWith(`\n  ${HEALTH_DEEP_LABEL}${named(deep, "; ")}`), health);
  assert.ok((await handleMindHealth(env)).includes(health));

  // orient, since a landing before last night: the same two.
  const previous: PreviousLanding = { id: 1, landedAt: new Date(Date.now() - 12 * 3_600_000), model: null };
  const since = await readSinceLanding(env, previous, new Date());
  assert.deepEqual(namedIds(since.deep), linnet.members);
  assert.deepEqual(namedIds(since.deep?.byDay), tova.members);

  // The same moves, read for a mind whose night it is now (and whose
  // afternoon it was eleven hours back): placed by that mind's own night.
  const other = (await readDeepLastNight({ ...env, MIND_TIMEZONE: zoneAtHour(1) } as Env))!;
  assert.deepEqual(namedIds(other), tova.members);
  assert.deepEqual(namedIds(other.byDay), linnet.members);
});

test("a run by hand writes no night log row: what it sends by day is told by day, even forced to the night's cap; at night, the night's", async () => {
  const model = stubModel();
  const deps: PassDeps = {
    ...DAEMON_PASSES,
    lock: async (_env, work) => {
      await work();
      return { ran: true };
    },
    basis: (async () => ({ modulation: { consolidationMaxEntities: 3 } })) as unknown as PassDeps["basis"],
    consolidation: (env, cap) => consolidateRelatedObservations(env, cap, model.generate),
  };
  const ticks = async () => Number((await rows<{ n: number }>(`SELECT COUNT(*)::int AS n FROM night_log`))[0].n);

  // By day, forced: last night's tick ten hours back, nothing moved, and no tick since.
  const dayEnv = { ...t.env, MIND_TIMEZONE: zoneAtHour(12) } as Env;
  await setPolicy(CORIN_AND_RUSTY);
  await recordNightLog(dayEnv, [{ pass: PASS.archive, ok: true, ms: 1, n: 0 }, { pass: PASS.consolidation, ok: true, ms: 1, n: 0 }],
    new Date(Date.now() - 10 * 3_600_000), true);
  const tova = await seedOne("Tova", 12);
  const out = await runOnePass(dayEnv, { mind: "CORIN", pass: "consolidation", force: true, regenerate: false }, deps);
  assert.deepEqual(out, ["[run-pass CORIN consolidation] consolidated 1 observation group (night-full, up to 3 entities)"]);
  assert.equal(await ticks(), 2, "no row for a run by hand");
  const deep = (await readDeepLastNight(dayEnv))!;
  assert.equal(deep.total, 0);
  assert.deepEqual(namedIds(deep.byDay), tova.members);
  const day = DEEP_DAY_LINE(3, named(deep.byDay!));
  assert.equal(deepLine(deep), day);
  const orient = await handleMindOrient(dayEnv);
  assert.ok(orient.includes(`\n${day}\n`), orient);
  assert.ok(!orient.includes("Went to the deep last night"));
  assert.ok(!(await handleMindHealth(dayEnv)).includes(HEALTH_DEEP_LABEL));

  // At night, not forced: the night's.
  await reset();
  const nightEnv = { ...t.env, MIND_TIMEZONE: zoneAtHour(1) } as Env;
  await setPolicy(CORIN_AND_RUSTY);
  await recordNightLog(nightEnv, [{ pass: PASS.archive, ok: true, ms: 1, n: 0 }], new Date(Date.now() - 3_600_000), true);
  const linnet = await seedOne("Linnet", 12);
  assert.deepEqual(await runOnePass(nightEnv, { mind: "CORIN", pass: "consolidation", force: false, regenerate: false }, deps),
    ["[run-pass CORIN consolidation] consolidated 1 observation group (night-full, up to 3 entities)"]);
  assert.equal(await ticks(), 1);
  const tonight = (await readDeepLastNight(nightEnv))!;
  assert.deepEqual(namedIds(tonight), linnet.members);
  assert.equal(tonight.byDay, undefined);
});

// ---------------------------------------------------------------------------
// Audit 5, finding 1 (27 Nov 2026): heavy memories and the size of a gist
// ---------------------------------------------------------------------------

test("audit 5: the house way never gathers a heavy memory, and one made heavy while the model reads rolls the cluster back", async () => {
  // Five in a chain, the middle one heavy: the heavy one is out of the graph, so the chain splits into two of two, no cluster at all.
  // Eleven memories, so the ten that are not heavy still pass the bar (round 2, fix 20: the bar counts only what this way gathers).
  let tova = await entity("Tova");
  let m = await memories(tova, "Tova", 11);
  await cluster(m.slice(0, 5));
  await t.db.query(`UPDATE observations SET weight = 'heavy' WHERE id = $1`, [m[2]]);
  let model = stubModel();
  assert.equal(await consolidateRelatedObservations(t.env, 3, model.generate), 0);
  assert.equal(model.calls.length, 0);
  assert.deepEqual(await moves(), []);

  // Beside a cluster of its own: the three others are gathered, the heavy one stays where it is, live and uncited.
  await reset();
  tova = await entity("Tova");
  m = await memories(tova, "Tova", 11);
  await cluster(m.slice(0, 4));
  await t.db.query(`UPDATE observations SET weight = 'heavy' WHERE id = $1`, [m[3]]);
  model = stubModel();
  assert.equal(await consolidateRelatedObservations(t.env, 3, model.generate), 1);
  assert.deepEqual((await moves()).map((x) => x.observation_id), m.slice(0, 3));
  assert.equal((await rows(`SELECT 1 FROM observations WHERE id = $1 AND archived_at IS NULL`, [m[3]])).length, 1);
  assert.equal((await rows(`SELECT 1 FROM citations WHERE source_id = $1`, [String(m[3])])).length, 0);

  // Made heavy while the model reads: the move looks again, and nothing of the cluster is written.
  await reset();
  tova = await entity("Tova");
  m = await memories(tova, "Tova", 10);
  await cluster(m.slice(0, 3));
  const generate = async (env: Env, prompt: string) => {
    await t.db.query(`UPDATE observations SET weight = 'heavy' WHERE id = $1`, [m[1]]);
    return stubModel().generate(env, prompt);
  };
  assert.equal(await consolidateRelatedObservations(t.env, 3, generate), 0);
  assert.equal((await rows(`SELECT 1 FROM observations WHERE archived_at IS NOT NULL OR source = 'consolidated'`)).length, 0);
  assert.deepEqual(await moves(), []);
});

test("audit 5: proposal mode may still offer a heavy memory in a gist: nothing is archived that way", async () => {
  await setPolicy(PROPOSE);
  const tova = await entity("Tova");
  const m = await memories(tova, "Tova", 10);
  await cluster(m.slice(0, 3));
  await t.db.query(`UPDATE observations SET weight = 'heavy' WHERE id = $1`, [m[1]]);
  await consolidateRelatedObservations(t.env, 3, stubModel().generate);
  const [gist] = await offered();
  assert.deepEqual(gist.detail.members, m.slice(0, 3));
  assert.deepEqual(await moves(), []);
});

test("audit 5: a gist holds at most CLUSTER_MAX memories, the first its walk reaches; the house way leaves the rest live", async () => {
  assert.equal(CLUSTER_MAX, 8);
  const tova = await entity("Tova");
  const m = await memories(tova, "Tova", 14);
  await cluster(m.slice(0, 12));
  const model = stubModel();
  assert.equal(await consolidateRelatedObservations(t.env, 3, model.generate), 1);
  assert.match(model.calls[0], /Summarize these 8 observations/);
  const moved = (await moves()).map((x) => x.observation_id);
  assert.equal(moved.length, 8);
  // Connected: a run of the chain, never memories with a gap between them.
  const at = moved.map((id) => m.indexOf(id)).sort((a, b) => a - b);
  assert.deepEqual(at, Array.from({ length: 8 }, (_, i) => at[0] + i));
  assert.equal((await rows(`SELECT 1 FROM observations WHERE id = ANY($1) AND archived_at IS NULL`, [m.slice(0, 12)])).length, 4);
});

test("audit 5: offerableParts with a cap: a new part over it is cut to its first `cap`, the cut part is judged again, and the rest is offered on its own", () => {
  const chain = (ids: number[]) => {
    const adj = new Map<number, Set<number>>();
    for (let i = 1; i < ids.length; i++) {
      for (const [x, y] of [[ids[i - 1], ids[i]], [ids[i], ids[i - 1]]]) {
        if (!adj.has(x)) adj.set(x, new Set());
        adj.get(x)!.add(y);
      }
    }
    return adj;
  };
  const ids = Array.from({ length: 12 }, (_, i) => i + 1);
  const adj = chain(ids);
  assert.deepEqual(offerableParts(ids, [], adj, 8), [ids.slice(0, 8), ids.slice(8)]);
  // The first eight offered before: only the four beyond them are new.
  assert.deepEqual(offerableParts(ids, [ids.slice(0, 8)], adj, 8), [ids.slice(8)]);
  // Both offered before: nothing.
  assert.deepEqual(offerableParts(ids, [ids.slice(0, 8), ids.slice(8)], adj, 8), []);
  // No cap: as it always was.
  assert.deepEqual(offerableParts(ids, [], adj), [ids]);
});

test("audit 5 (Decision A): a mind made from the dashboard starts asked first: its forgetting row reads as propose, the house's numbers otherwise", () => {
  const policy = parseForgettingPolicy(JSON.parse(JSON.stringify(NEW_MIND_FORGETTING)));
  assert.equal(policy.consolidation, "propose");
  const pg = readFileSync(join(__dirname, "../src/minds/pg-admin.ts"), "utf8");
  assert.match(pg, /INSERT INTO mind_settings \(key, value\) VALUES \('forgetting', \$1::jsonb\) ON CONFLICT \(key\) DO NOTHING/);
});
