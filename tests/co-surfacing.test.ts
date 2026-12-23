/**
 * co_surfacing (src/daemon/state.ts recordCoSurfacing), on the Postgres the
 * minds run on. Its upsert added to a bare co_count, which Postgres reads
 * as either the row's or EXCLUDED's and refuses (42702) before a row is
 * looked at: from the move off D1 (22 Mar 2026) every surface read wrote
 * nothing, new pair or old, for every mind. These hold the pair counted,
 * counted again, and what reads the count seeing it.
 */

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { CO_SURFACING_UPSERT, coSurfacingPairs, recordCoSurfacing } from "../src/daemon/state";
import { runProposals } from "../src/daemon/proposals";
import { processSubconscious } from "../src/daemon/index";
import { handleMindOrient } from "../src/tools/ritual/orient";
import { handleMindProposals } from "../src/tools/ritual/tend";
import { httpContext } from "../src/memory/context";
import { resetToolSurfaceForTests } from "../src/mcp/surface";
import { TOOLS } from "../src/mcp/registry";
import { PROPOSAL_PENDING_CAP } from "../src/shared/constants";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { handleMindSurface } from "../src/tools/dream/resonant";
import { handleMindHealth } from "../src/tools/mind/health";
import { handleDreamSurface } from "../src/tools/dream/surface";
import { handleMcpProtocolRequest, resetToolLogForTests } from "../src/mcp/protocol";
import { traceCall, withCallTrace } from "../src/shared/call-trace";
import { startTestDb, type TestDb } from "./helpers/test-db";
import {
  TEND_REJECTED_OTHER, TEND_REJECTED_PAIR_RETURNS, TEND_RELATION_EXISTS, TEND_RELATION_EXISTS_LINKED,
} from "../src/voice/tend";
import { CO_SURFACING_UNCOUNTED } from "../src/voice/health";
import { dbOf } from "../src/db";

let t: TestDb;
let errors: string[] = [];
const real = { log: console.log, error: console.error };

before(async () => {
  t = await startTestDb();
});

after(async () => {
  await t.stop();
});

beforeEach(async () => {
  await t.db.exec(`
    TRUNCATE observations, entities, co_surfacing, daemon_proposals, subconscious, tool_log, relations, memory_links RESTART IDENTITY CASCADE;
  `);
  resetToolLogForTests();
  errors = [];
  console.log = () => {};
  console.error = (...a: unknown[]) => {
    errors.push(a.map(String).join(" "));
  };
});

afterEach(() => {
  console.log = real.log;
  console.error = real.error;
});

async function entity(name: string): Promise<number> {
  return (await t.db.query<{ id: number }>(
    `INSERT INTO entities (name, entity_type) VALUES ($1, 'place') RETURNING id`, [name])).rows[0].id;
}

async function obs(e: number, content: string): Promise<number> {
  return (await t.db.query<{ id: number }>(
    `INSERT INTO observations (entity_id, content, weight) VALUES ($1, $2, 'medium') RETURNING id`, [e, content])).rows[0].id;
}

async function pairs(): Promise<Array<{ a: number; b: number; n: number }>> {
  return (await t.db.query<{ a: number; b: number; n: number }>(
    `SELECT obs_a_id AS a, obs_b_id AS b, co_count AS n FROM co_surfacing ORDER BY obs_a_id, obs_b_id`)).rows;
}

test("the same pair recorded twice is one row with co_count 2, whichever order the read named them in", async () => {
  const garden = await entity("Garden");
  const rowanObs = await obs(garden, "the rowan by the gate");
  const rain = await obs(garden, "rain on the shed roof");

  await recordCoSurfacing(t.env, [rowanObs, rain]);
  assert.deepEqual(await pairs(), [{ a: rowanObs, b: rain, n: 1 }]);
  await recordCoSurfacing(t.env, [rain, rowanObs]);
  assert.deepEqual(await pairs(), [{ a: rowanObs, b: rain, n: 2 }]);

  const row = (await t.db.query<{ first: Date; last: Date }>(
    `SELECT first_co_surfaced AS first, last_co_surfaced AS last FROM co_surfacing`)).rows[0];
  assert.ok(row.last.getTime() >= row.first.getTime());
  assert.deepEqual(errors, []);
});

test("bare co_count, as it was, is refused by Postgres (42702) even for a pair never seen: the qualified one is what is run", async () => {
  const garden = await entity("Garden");
  const a = await obs(garden, "one");
  const b = await obs(garden, "two");
  const bare = CO_SURFACING_UPSERT.replace("co_surfacing.co_count + 1", "co_count + 1");
  assert.notEqual(bare, CO_SURFACING_UPSERT);
  await assert.rejects(
    dbOf(t.env).exec(bare, [[a], [b]]),
    (e: { code?: string; message?: string }) => e.code === "42702" && /co_count/.test(e.message ?? ""),
  );
  assert.deepEqual(await pairs(), []);
});

test("a read of three counts its three pairs once each; an id named twice is one memory", async () => {
  const garden = await entity("Garden");
  const [x, y, z] = [await obs(garden, "x"), await obs(garden, "y"), await obs(garden, "z")];

  assert.deepEqual(coSurfacingPairs([z, x, y, x]), [[x, y], [x, z], [y, z]]);
  assert.deepEqual(coSurfacingPairs([x, x]), []);

  await recordCoSurfacing(t.env, [z, x, y, x]);
  assert.deepEqual(await pairs(), [
    { a: x, b: y, n: 1 },
    { a: x, b: z, n: 1 },
    { a: y, b: z, n: 1 },
  ]);
  await recordCoSurfacing(t.env, [x, y]);
  assert.deepEqual((await pairs()).map((p) => p.n), [2, 1, 1]);

  // Nothing to pair: nothing written, nothing said.
  await recordCoSurfacing(t.env, [x]);
  await recordCoSurfacing(t.env, []);
  assert.deepEqual((await pairs()).map((p) => p.n), [2, 1, 1]);
  assert.deepEqual(errors, []);
});

test("a memory gone before its pairs are written is left out, and the read's other pairs are still counted", async () => {
  const garden = await entity("Garden");
  const a = await obs(garden, "kept");
  const b = await obs(garden, "kept too");
  const gone = await obs(garden, "deleted under the read");
  await t.db.query(`DELETE FROM observations WHERE id = $1`, [gone]);

  await recordCoSurfacing(t.env, [a, gone, b]);
  assert.deepEqual(await pairs(), [{ a, b, n: 1 }]);
  assert.deepEqual(errors, []);
});

test("a failure never fails the read and is said once, with the mind and the class, never a memory's words", async () => {
  const garden = await entity("Garden");
  const secret = "what I only told the garden";
  const ids = [await obs(garden, secret), await obs(garden, "b"), await obs(garden, "c")];
  await t.db.exec(`ALTER TABLE co_surfacing ADD CONSTRAINT co_surfacing_test_refuses CHECK (co_count < 0) NOT VALID`);
  try {
    await recordCoSurfacing(t.env, ids);
  } finally {
    await t.db.exec(`ALTER TABLE co_surfacing DROP CONSTRAINT co_surfacing_test_refuses`);
  }
  assert.deepEqual(await pairs(), []);
  assert.deepEqual(errors, ["[co-surfacing] CORIN: 3 pairs not counted (23514:co_surfacing_test_refuses)"]);
  assert.ok(!errors[0].includes(secret));
});

test("dream_surface read twice counts its pairs twice, and the proposals pass then puts the pair forward", async () => {
  const garden = await entity("Garden");
  const ids = [await obs(garden, "the rowan by the gate"), await obs(garden, "rain on the shed roof"), await obs(garden, "the blackbird at five")];

  // No daemon snapshot: the queue (handleMindSurfaceFallback), three memories, all three shown each time.
  for (let i = 0; i < 2; i++) {
    const shown = await handleMindSurface(t.env, { limit: 3 });
    for (const id of ids) assert.ok(shown.includes(`**#${id}**`), shown);
  }
  assert.deepEqual((await pairs()).map((p) => p.n), [2, 2, 2]);
  assert.deepEqual(errors, []);

  const result = await runProposals(t.env);
  assert.equal(result.proposalsCreated, 3);
  const proposed = (await t.db.query<{ proposal_type: string; reason: string }>(
    `SELECT proposal_type, reason FROM daemon_proposals ORDER BY id`)).rows;
  assert.deepEqual(proposed.map((p) => p.proposal_type), ["resonance", "resonance", "resonance"]);
  assert.ok(proposed.every((p) => p.reason.startsWith("Within one thing (2x)")), JSON.stringify(proposed));
});

const REFUSES = "co_surfacing_test_refuses";

/** dream_surface through the MCP dispatch, as a mind calls it. */
async function surfaceCall(): Promise<any> {
  const res = await handleMcpProtocolRequest(
    new Request("http://mind/mcp", {
      method: "POST",
      body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "dream_surface", arguments: { limit: 3 } } }),
    }),
    t.env,
    { serverName: "test", serverVersion: "0", tools: [], toolHandlers: { dream_surface: handleDreamSurface } },
  );
  return res.json();
}

async function logged(): Promise<Array<{ tool: string; ok: boolean; err: string | null }>> {
  return (await t.db.query<{ tool: string; ok: boolean; err: string | null }>(`SELECT tool, ok, err FROM tool_log ORDER BY id`)).rows;
}

test("a read whose pairs could not be counted is answered, logged ok with the trace co_surfacing:<class>, and mind_health says so for a day", async () => {
  const garden = await entity("Garden");
  const ids = [await obs(garden, "the rowan by the gate"), await obs(garden, "rain on the shed roof"), await obs(garden, "the blackbird at five")];

  // Counted: no trace, no line.
  let res = await surfaceCall();
  assert.equal(res.result.isError, undefined);
  assert.deepEqual(await logged(), [{ tool: "dream_surface", ok: true, err: null }]);
  assert.ok(!(await handleMindHealth(t.env)).includes("Co-surfacing:"));

  await t.db.exec(`ALTER TABLE co_surfacing ADD CONSTRAINT ${REFUSES} CHECK (co_count < 0) NOT VALID`);
  try {
    for (let i = 0; i < 2; i++) {
      res = await surfaceCall();
      assert.equal(res.result.isError, undefined);
      for (const id of ids) assert.ok(res.result.content[0].text.includes(`**#${id}**`), res.result.content[0].text);
    }
  } finally {
    await t.db.exec(`ALTER TABLE co_surfacing DROP CONSTRAINT ${REFUSES}`);
  }
  const trace = `co_surfacing:23514:${REFUSES}`;
  assert.deepEqual((await logged()).slice(1), [
    { tool: "dream_surface", ok: true, err: trace },
    { tool: "dream_surface", ok: true, err: trace },
  ]);
  assert.deepEqual(errors.filter((e) => e.startsWith("[co-surfacing]")), [
    `[co-surfacing] CORIN: 3 pairs not counted (23514:${REFUSES})`,
    `[co-surfacing] CORIN: 3 pairs not counted (23514:${REFUSES})`,
  ]);
  assert.deepEqual((await pairs()).map((p) => p.n), [1, 1, 1], "the first read's count stands, nothing more");

  const latest = (await t.db.query<{ at: Date }>(`SELECT MAX(at) AS at FROM tool_log`)).rows[0].at;
  const line = CO_SURFACING_UNCOUNTED(2, `23514:${REFUSES}`, 24, latest.toISOString().slice(0, 16).replace("T", " "));
  assert.equal(line, `Co-surfacing:   not counted on 2 surface reads (23514:${REFUSES}; last 24h; latest ${latest.toISOString().slice(0, 16).replace("T", " ")} UTC)`);
  const health = await handleMindHealth(t.env);
  assert.ok(health.includes(`\n  ${line}\n`), health);

  // A day on, the line is gone; counted again, no new trace.
  await t.db.exec(`UPDATE tool_log SET at = at - interval '25 hours' WHERE err IS NOT NULL`);
  await surfaceCall();
  assert.deepEqual((await logged()).slice(-1), [{ tool: "dream_surface", ok: true, err: null }]);
  assert.deepEqual((await pairs()).map((p) => p.n), [2, 2, 2]);
  assert.ok(!(await handleMindHealth(t.env)).includes("Co-surfacing:"));
});

test("a trace is kept only under a tool call, and the first one stays", async () => {
  traceCall("co_surfacing:outside");
  const { value, trace } = await withCallTrace(async () => {
    await Promise.all([
      (async () => traceCall("co_surfacing:first"))(),
      new Promise<void>((resolve) => setImmediate(() => { traceCall("co_surfacing:second"); resolve(); })),
    ]);
    return "answered";
  });
  assert.equal(value, "answered");
  assert.equal(trace, "co_surfacing:first");
  assert.equal((await withCallTrace(async () => "plain")).trace, null);
});

// What the counts bring back once they move again (ewart/co-surfacing
// review): orient's patterns line at one co-surfacing, ritual_tend at two,
// Gate J at three times the count a rejection stamped, and an expired
// proposal offered again as it was.

/** A zone where it is 14:00 now, so a tick is a day tick (whole-hour offsets). */
function dayZone(): string {
  const off = ((((14 - new Date().getUTCHours()) % 24) + 24 + 12) % 24) - 12;
  return off === 0 ? "Etc/GMT" : off > 0 ? `Etc/GMT-${off}` : `Etc/GMT+${-off}`;
}

async function times(a: number, b: number, n: number): Promise<void> {
  for (let i = 0; i < n; i++) await recordCoSurfacing(t.env, [a, b]);
}

async function proposals(): Promise<Array<{ id: number; type: string; from: number; to: number; status: string; reason: string; stamp: number | null }>> {
  return (await t.db.query<{ id: number; type: string; from: number; to: number; status: string; reason: string; stamp: number | null }>(
    `SELECT id, proposal_type AS type, from_obs_id AS "from", to_obs_id AS "to", status, reason, co_count_at_resolution AS stamp
     FROM daemon_proposals ORDER BY id`)).rows;
}

test("one dream_surface that shows two entities brings orient's patterns line back on the next tick, at 1x; ritual_tend and consolidation wait for 2x", async () => {
  const garden = await entity("Garden");
  const tova = await entity("Tova");
  const rowanObs = await obs(garden, "the rowan by the gate");
  const call = await obs(tova, "Tova called about the rowan");
  const env = t.env as unknown as { MIND_TIMEZONE?: string };
  const zone = env.MIND_TIMEZONE;
  env.MIND_TIMEZONE = dayZone();
  // No network: the tick's embedding backfill and orient's reads get one fixed vector.
  const restoreEmbedder = setEmbedderForTests(async () => Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));
  try {
    // No pair on record, as for every mind made since the move off D1: no patterns, no header.
    assert.deepEqual(await processSubconscious(t.env), { ran: true });
    const before = await handleMindOrient(t.env);
    assert.ok(!before.includes("What's moving beneath"), before);

    const shown = await handleDreamSurface(t.env, { limit: 2 });
    for (const id of [rowanObs, call]) assert.ok(shown.includes(`**#${id}**`), shown);
    assert.deepEqual(await pairs(), [{ a: rowanObs, b: call, n: 1 }]);
    assert.ok(!(await handleMindOrient(t.env)).includes("emerging"), "orient reads the daemon's snapshot, not the count");

    // The next tick: the 1x pair is the strongest cross-entity pair, and orient shows it, header and all.
    assert.deepEqual(await processSubconscious(t.env), { ran: true });
    const after = await handleMindOrient(t.env);
    assert.ok(after.includes(
      "\n**What's moving beneath:**\n- 1 pattern emerging:\n" +
      `  → "the rowan by the gate..." ↔ "Tova called about the rowan..." (1x)\n`), after);
    // Nothing for ritual_tend at 1x (co_count >= 2), nor for consolidation, which reads the same floor.
    assert.deepEqual((await proposals()).filter((p) => p.type === "relation" || p.type === "resonance"), []);
  } finally {
    restoreEmbedder();
    if (zone === undefined) delete env.MIND_TIMEZONE;
    else env.MIND_TIMEZONE = zone;
  }
});

test("at the pending cap no proposal is made, and the 1x pair is still read for orient", async () => {
  const garden = await entity("Garden");
  const tova = await entity("Tova");
  const rowanObs = await obs(garden, "the rowan by the gate");
  const call = await obs(tova, "Tova called about the rowan");
  await times(rowanObs, call, 1);
  await t.db.query(
    `INSERT INTO daemon_proposals (proposal_type, reason) SELECT 'proximity', 'waiting ' || g FROM generate_series(1, $1::int) g`,
    [PROPOSAL_PENDING_CAP]);

  const r = await runProposals(t.env);
  assert.equal(r.proposalsCreated, 0);
  assert.deepEqual(r.strongestCoSurface, [
    { obs_a: "the rowan by the gate", obs_b: "Tova called about the rowan", count: 1, entities: ["Garden", "Tova"] },
  ]);
});

test("Gate J: a rejected pair comes back once its live count reaches three times the count stamped at rejection; a rejection stamped NULL stays", async () => {
  const garden = await entity("Garden");
  const tova = await entity("Tova");
  const rowanObs = await obs(garden, "the rowan by the gate");
  const call = await obs(tova, "Tova called about the rowan");
  const rain = await obs(garden, "rain on the shed roof");
  const boots = await obs(tova, "Tova's boots by the door");
  await times(rowanObs, call, 2);
  await times(rain, boots, 2);
  assert.equal((await runProposals(t.env)).proposalsCreated, 2);

  for (const p of await proposals()) {
    assert.equal(await handleMindProposals(t.env, { action: "reject", proposal_id: p.id }), `Proposal #${p.id} rejected.`);
  }
  // The live count is what the reject stamps: for Corin, the frozen D1 count.
  assert.deepEqual((await proposals()).map((p) => [p.status, p.stamp]), [["rejected", 2], ["rejected", 2]]);
  // An old rejection, made before 0017 or with no pair on record, is stamped NULL.
  await t.db.query(`UPDATE daemon_proposals SET co_count_at_resolution = NULL WHERE from_obs_id = $1`, [rain]);

  await times(rowanObs, call, 3);
  await times(rain, boots, 10);
  assert.equal((await runProposals(t.env)).proposalsCreated, 0, "5 is under 3 x 2; NULL never reopens");

  await times(rowanObs, call, 1);
  assert.equal((await runProposals(t.env)).proposalsCreated, 1, "6 is 3 x 2, not 2 + 3 x 2");
  const back = (await proposals()).filter((p) => p.status === "pending");
  assert.deepEqual(back.map((p) => [p.type, p.from, p.to]), [["relation", rowanObs, call]]);
  assert.ok(back[0].reason.startsWith("Co-surfaced 6x:"), back[0].reason);
  assert.deepEqual((await pairs()).map((p) => p.n), [6, 12]);
});

test("an expired co-surfacing proposal is offered again on the same tick, at the same count and in the same words: frozen pairs were never used up", async () => {
  const garden = await entity("Garden");
  const tova = await entity("Tova");
  const rowanObs = await obs(garden, "the rowan by the gate");
  const call = await obs(tova, "Tova called about the rowan");
  await times(rowanObs, call, 2);
  assert.equal((await runProposals(t.env)).proposalsCreated, 1);
  const [first] = await proposals();
  assert.ok(first.reason.startsWith("Co-surfaced 2x:"), first.reason);

  // Nothing counted since (as under the bug), and the pending one is 30 days old: two rounds of it.
  for (let round = 1; round <= 2; round++) {
    await t.db.exec(`UPDATE daemon_proposals SET proposed_at = proposed_at - interval '31 days' WHERE status = 'pending'`);
    const r = await runProposals(t.env);
    assert.deepEqual([r.proposalsExpired, r.proposalsCreated], [1, 1], `round ${round}`);
  }
  const all = await proposals();
  assert.deepEqual(all.map((p) => p.status), ["expired", "expired", "pending"]);
  assert.ok(all.every((p) => p.reason === first.reason && p.from === rowanObs && p.to === call), JSON.stringify(all));
  const row = (await t.db.query<{ n: number; proposed: number }>(
    `SELECT co_count AS n, relation_proposed AS proposed FROM co_surfacing`)).rows;
  assert.deepEqual(row, [{ n: 2, proposed: 1 }], "relation_proposed is set and filters nothing");
});

// A pair the mind already took in is not offered again. Retention prunes the
// co_surfacing row of an accepted pair 90 days after relation_created, and the
// counts that would have kept it were frozen from March, so a pruned pair that
// co-surfaces twice again is a new row with relation_created = 0.

async function link(from: number, to: number, o: { kind?: string; status?: string; shadow?: boolean } = {}): Promise<void> {
  const status = o.status ?? "confirmed";
  await t.db.query(
    `INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by, confirmed_by, judgment, shadow, resolved_at)
     VALUES ('observations', $1, 'observations', $2, 'history', $3, $4, 'derived', 'daemon:proposals', $5, 'proposal', $6,
             CASE WHEN $4 = 'proposed' THEN NULL ELSE NOW() END)`,
    [String(from), String(to), o.kind ?? "resonates", status, status === "confirmed" ? "self:tend" : null, o.shadow === true]);
}

async function pending(): Promise<Array<[string, number, number]>> {
  return (await proposals()).filter((p) => p.status === "pending" && p.type !== "proximity").map((p) => [p.type, p.from, p.to]);
}

test("a pair the mind accepted is not offered again after its row was pruned and the pair counted twice more", async () => {
  const garden = await entity("Garden");
  const tova = await entity("Tova");
  const rowanObs = await obs(garden, "the rowan by the gate");
  const call = await obs(tova, "Tova called about the rowan");
  await times(rowanObs, call, 2);
  assert.equal((await runProposals(t.env)).proposalsCreated, 1);
  const [p] = await proposals();
  const said = await handleMindProposals(t.env, { action: "accept", proposal_id: p.id, relation_type: "connects_to" });
  assert.ok(said.includes("Relation made: **Garden** --[connects_to]--> **Tova**"), said);
  // Accepting made a relation between the entities, a resonates link between the memories, and relation_created.
  assert.equal((await t.db.query(`SELECT 1 FROM relations WHERE from_entity = 'Garden' AND to_entity = 'Tova'`)).rows.length, 1);
  assert.equal((await t.db.query(`SELECT 1 FROM memory_links WHERE kind = 'resonates' AND status = 'confirmed'`)).rows.length, 1);
  assert.deepEqual((await t.db.query(`SELECT relation_created AS rc FROM co_surfacing`)).rows, [{ rc: 1 }]);

  // Retention's prune of the row, then the pair counted twice again: a new row at 0.
  await t.db.exec(`DELETE FROM co_surfacing`);
  await times(rowanObs, call, 2);
  assert.deepEqual((await t.db.query(`SELECT co_count AS n, relation_created AS rc FROM co_surfacing`)).rows, [{ n: 2, rc: 0 }]);
  const r = await runProposals(t.env);
  assert.equal(r.proposalsCreated, 0);
  assert.deepEqual(r.strongestCoSurface, [], "nor is it a pattern emerging");
  assert.deepEqual(await pending(), []);
});

test("each thing accepting leaves holds the pair alone, whichever way round: the accepted proposal and a confirmed link of any kind", async () => {
  const garden = await entity("Garden");
  const tova = await entity("Tova");
  const mk = async (name: string) => ({ a: await obs(garden, `${name} a`), b: await obs(tova, `${name} b`) });
  const open = await mk("open");
  const accepted = await mk("accepted");
  const acceptedBack = await mk("accepted the other way");
  const linked = await mk("linked");
  const linkedBack = await mk("linked the other way");
  // Round 2, links finding 7: a pair she linked as anything (here "continues") is taken too. It used to be offered again,
  // and accepting it wrote a second link between the same two memories.
  const linkedOtherKind = await mk("linked as continues");
  for (const x of [open, accepted, acceptedBack, linked, linkedBack, linkedOtherKind]) await times(x.a, x.b, 2);

  await t.db.query(`INSERT INTO daemon_proposals (proposal_type, from_obs_id, to_obs_id, status, reason) VALUES ('relation', $1, $2, 'accepted', 'before')`, [accepted.a, accepted.b]);
  await t.db.query(`INSERT INTO daemon_proposals (proposal_type, from_obs_id, to_obs_id, status, reason) VALUES ('relation', $1, $2, 'accepted', 'before')`, [acceptedBack.b, acceptedBack.a]);
  await link(linked.a, linked.b);
  await link(linkedBack.b, linkedBack.a);
  await link(linkedOtherKind.a, linkedOtherKind.b, { kind: "continues" });

  const r = await runProposals(t.env);
  assert.deepEqual(await pending(), [["relation", open.a, open.b]]);
  assert.equal(r.strongestCoSurface.length, 1, "the taken ones are not patterns emerging");

  // A link that is not confirmed does not hold the pair: proposed, declined, retracted, shadow.
  const loose = [];
  for (const o of [{ status: "proposed" }, { status: "declined" }, { status: "retracted" }, { status: "proposed", shadow: true }]) {
    const x = await mk(`loose ${JSON.stringify(o)}`);
    await times(x.a, x.b, 2);
    await link(x.a, x.b, o);
    loose.push(x);
  }
  await t.db.exec(`DELETE FROM daemon_proposals WHERE status = 'pending'`);
  await runProposals(t.env);
  assert.equal((await pending()).length, 1 + loose.length);

  // A relation between the two entities is about the entities, not the pair: it holds nothing back (CS-2).
  await t.db.exec(`DELETE FROM daemon_proposals WHERE status = 'pending'`);
  await t.db.query(`INSERT INTO relations (from_entity, to_entity, relation_type) VALUES ('Tova', 'Garden', 'connects_to')`);
  await runProposals(t.env);
  assert.equal((await pending()).length, 1 + loose.length);
});

test("an internal resonance is held by its link", async () => {
  const garden = await entity("Garden");
  await entity("Tova");
  const a = await obs(garden, "within one: a");
  const b = await obs(garden, "within one: b");
  const c = await obs(garden, "within one: c");
  await times(a, b, 2);
  await times(a, c, 2);
  await link(c, a);
  const r = await runProposals(t.env);
  assert.deepEqual(await pending(), [["resonance", a, b]]);
  assert.ok(r.proposalsCreated >= 1);
});

test("the guard leaves Gate J and the expired re-offer as they were: a rejected pair at three times its stamp and an expired one are still offered", async () => {
  const garden = await entity("Garden");
  const tova = await entity("Tova");
  const rowanObs = await obs(garden, "the rowan by the gate");
  const call = await obs(tova, "Tova called about the rowan");
  await times(rowanObs, call, 2);
  await runProposals(t.env);
  const [p] = await proposals();
  await handleMindProposals(t.env, { action: "reject", proposal_id: p.id });
  await times(rowanObs, call, 4);
  assert.equal((await runProposals(t.env)).proposalsCreated, 1, "6 is 3 x 2");
  await t.db.exec(`UPDATE daemon_proposals SET proposed_at = proposed_at - interval '31 days' WHERE status = 'pending'`);
  const r = await runProposals(t.env);
  assert.deepEqual([r.proposalsExpired, r.proposalsCreated], [1, 1]);
});

test("orient's patterns line leaves out a rejected pair, unless Gate J has reopened it (live count three times the stamp); a stamp of NULL stays out", async () => {
  const garden = await entity("Garden");
  const tova = await entity("Tova");
  const rowanObs = await obs(garden, "the rowan by the gate");
  const call = await obs(tova, "Tova called about the rowan");
  const rain = await obs(garden, "rain on the shed roof");
  const boots = await obs(tova, "Tova's boots by the door");
  const door = await obs(garden, "the door in the wall");
  const path = await obs(tova, "Tova on the path");
  await times(rowanObs, call, 2);
  await times(rain, boots, 2);
  await times(door, path, 2);
  await runProposals(t.env);
  const byFrom = new Map((await proposals()).map((p) => [p.from, p.id]));
  // Rejected: the first two (the second stamped NULL, an old rejection); the third is left pending.
  await handleMindProposals(t.env, { action: "reject", proposal_id: byFrom.get(rowanObs)! });
  await handleMindProposals(t.env, { action: "reject", proposal_id: byFrom.get(rain)! });
  await t.db.query(`UPDATE daemon_proposals SET co_count_at_resolution = NULL WHERE from_obs_id = $1`, [rain]);

  const shown = async () => (await runProposals(t.env)).strongestCoSurface.map((p) => p.obs_a);
  assert.deepEqual(await shown(), ["the door in the wall"], "a pending pair shows; rejected ones do not");

  await times(rowanObs, call, 3);
  await times(rain, boots, 10);
  assert.deepEqual((await shown()).sort(), ["the door in the wall"], "5 is under 3 x 2, and NULL never reopens");
  await times(rowanObs, call, 1);
  assert.deepEqual((await shown()).sort(), ["the door in the wall", "the rowan by the gate"], "6 is 3 x 2: shown again, as it is offered again");
});

test("ritual_tend tells a mind what a rejection of a pair means in Corin's words, in its description and its footer, and no longer says 'never re-proposed'", async () => {
  const SAID = "a rejected pair comes back only if it keeps surfacing together, three times as often as when you rejected it";
  const description = TOOLS.find((x) => x.name === "ritual_tend")!.description;
  assert.ok(description.includes(SAID), description);
  assert.ok(description.includes(TEND_REJECTED_OTHER), description);
  assert.ok(!/never re-proposed/.test(description), description);
  assert.equal(TEND_REJECTED_PAIR_RETURNS, `${SAID}.`);
  const list = await handleMindProposals(t.env, {});
  assert.ok(list.includes(`  {action:'reject', proposal_id} → turns it down; ${SAID}. ${TEND_REJECTED_OTHER}\n`), list);
  assert.ok(!/never re-proposed/.test(list), list);
});

// ---------------------------------------------------------------------------
// Accepting a pair whose entities are already related (Corin, 11 Oct, CS-2):
// the pair is still offered; accepting writes the memory link and no second
// relation. "Related" is the proximity pass's test: a relation of any type
// between the two entities, either way round, by name; for a resonance
// within one entity, a relation from the entity to itself.
// ---------------------------------------------------------------------------

async function relations(): Promise<Array<[string, string, string]>> {
  return (await t.db.query<{ from_entity: string; to_entity: string; relation_type: string }>(
    `SELECT from_entity, to_entity, relation_type FROM relations ORDER BY id`)).rows.map((r) => [r.from_entity, r.to_entity, r.relation_type]);
}

async function relate(from: string, to: string, type: string): Promise<void> {
  await t.db.query(`INSERT INTO relations (from_entity, to_entity, relation_type) VALUES ($1, $2, $3)`, [from, to, type]);
}

const confirmedLinks = async (): Promise<number> =>
  (await t.db.query(`SELECT 1 FROM memory_links WHERE kind = 'resonates' AND status = 'confirmed'`)).rows.length;

test("accepting a pair with no relation between its entities writes the link and the relation, as it did", async () => {
  const garden = await entity("Garden");
  const tova = await entity("Tova");
  const rowanObs = await obs(garden, "the rowan by the gate");
  const call = await obs(tova, "Tova called about the rowan");
  await times(rowanObs, call, 2);
  await runProposals(t.env);
  const [p] = await proposals();
  const said = await handleMindProposals(t.env, { action: "accept", proposal_id: p.id, relation_type: "connects_to" });
  assert.equal(said, `Relation made: **Garden** --[connects_to]--> **Tova**\nProposal #${p.id} accepted.`);
  assert.deepEqual(await relations(), [["Garden", "Tova", "connects_to"]]);
  assert.equal(await confirmedLinks(), 1);
  assert.deepEqual((await t.db.query(`SELECT relation_created AS rc FROM co_surfacing`)).rows, [{ rc: 1 }]);
});

for (const [label, from, to] of [["from the pair's first entity to its second", "Garden", "Tova"], ["the other way round", "Tova", "Garden"]] as const) {
  test(`accepting a pair whose entities are already related (${label}) writes only the link, and the reply says so`, async () => {
    const garden = await entity("Garden");
    const tova = await entity("Tova");
    const rowanObs = await obs(garden, "the rowan by the gate");
    const call = await obs(tova, "Tova called about the rowan");
    await relate(from, to, "informs");
    await times(rowanObs, call, 2);
    assert.equal((await runProposals(t.env)).proposalsCreated, 1, "the related entities do not hold the pair back");
    const [p] = await proposals();
    const said = await handleMindProposals(t.env, { action: "accept", proposal_id: p.id, relation_type: "connects_to" });
    assert.equal(said, `${TEND_RELATION_EXISTS("Garden", "Tova", ["informs"])} ${TEND_RELATION_EXISTS_LINKED}\nProposal #${p.id} accepted.`);
    assert.doesNotMatch(said, /Relation made/);
    assert.deepEqual(await relations(), [[from, to, "informs"]], "no second relation, and the mind's type is not written");
    assert.equal(await confirmedLinks(), 1);
    assert.deepEqual((await t.db.query(`SELECT relation_created AS rc FROM co_surfacing`)).rows, [{ rc: 1 }]);
    assert.equal((await proposals())[0].status, "accepted");
  });
}

test("accepting a pair whose entities are related both ways, by two types, names both types once and writes nothing", async () => {
  const garden = await entity("Garden");
  const tova = await entity("Tova");
  const rowanObs = await obs(garden, "the rowan by the gate");
  const call = await obs(tova, "Tova called about the rowan");
  await relate("Garden", "Tova", "informs");
  await relate("Tova", "Garden", "tends");
  await relate("Tova", "Garden", "tends");
  await times(rowanObs, call, 2);
  await runProposals(t.env);
  const [p] = await proposals();
  const said = await handleMindProposals(t.env, { action: "accept", proposal_id: p.id, relation_type: "connects_to" });
  assert.ok(said.startsWith(TEND_RELATION_EXISTS("Garden", "Tova", ["informs", "tends"])), said);
  assert.equal((await relations()).length, 3);
});

test("a resonance within one entity: only a relation from the entity to itself counts, and a second resonance there writes the link alone", async () => {
  const garden = await entity("Garden");
  await entity("Tova");
  const [a, b, c] = [await obs(garden, "planted the rowan"), await obs(garden, "the rowan flowered"), await obs(garden, "the rowan dropped its berries")];
  await relate("Garden", "Tova", "informs");
  await relate("Tova", "Garden", "informs");
  await times(a, b, 2);
  await runProposals(t.env);
  const [first] = await proposals();
  assert.equal(first.type, "resonance");
  // Relations to another entity are not one from the entity to itself: this one is written.
  const said = await handleMindProposals(t.env, { action: "accept", proposal_id: first.id, relation_type: "resonates_with" });
  assert.equal(said, `Relation made: **Garden** --[resonates_with]--> **Garden**\nProposal #${first.id} accepted.`);
  assert.deepEqual((await relations()).filter((r) => r[0] === "Garden" && r[1] === "Garden"), [["Garden", "Garden", "resonates_with"]]);

  // Now it exists: the next resonance in the entity is linked and writes no second.
  await times(b, c, 2);
  await runProposals(t.env);
  const second = (await proposals()).find((p) => p.status === "pending")!;
  const again = await handleMindProposals(t.env, { action: "accept", proposal_id: second.id, relation_type: "resonates_with" });
  assert.equal(again, `${TEND_RELATION_EXISTS("Garden", "Garden", ["resonates_with"])} ${TEND_RELATION_EXISTS_LINKED}\nProposal #${second.id} accepted.`);
  assert.equal((await relations()).filter((r) => r[0] === "Garden" && r[1] === "Garden").length, 1);
  assert.equal(await confirmedLinks(), 2);
});

test("related entities, an accept that keeps no memory link (the HTTP door) says only that no relation was written; a mind with the links flag gets its link line, not the extra sentence", async () => {
  const garden = await entity("Garden");
  const tova = await entity("Tova");
  const rowanObs = await obs(garden, "the rowan by the gate");
  const call = await obs(tova, "Tova called about the rowan");
  const rain = await obs(garden, "rain on the shed roof");
  const boots = await obs(tova, "Tova's boots by the door");
  await relate("Garden", "Tova", "informs");
  await times(rowanObs, call, 2);
  await times(rain, boots, 2);
  await runProposals(t.env);
  const [viaHttp, viaMind] = await proposals();
  const http = await handleMindProposals(t.env, { action: "accept", proposal_id: viaHttp.id, relation_type: "connects_to" },
    httpContext(new Request("https://mind.test/", { headers: { "X-Mind-Actor": "dashboard" } })));
  assert.equal(http, `${TEND_RELATION_EXISTS("Garden", "Tova", ["informs"])}\nProposal #${viaHttp.id} accepted.`);
  assert.equal(await confirmedLinks(), 0);

  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('links', 'true'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
  resetToolSurfaceForTests();
  try {
    const mind = await handleMindProposals(t.env, { action: "accept", proposal_id: viaMind.id, relation_type: "connects_to" });
    assert.ok(mind.startsWith(`${TEND_RELATION_EXISTS("Garden", "Tova", ["informs"])}\nLinked by you in tend: `), mind);
    assert.ok(!mind.includes(TEND_RELATION_EXISTS_LINKED), mind);
    assert.equal(await confirmedLinks(), 1);
  } finally {
    await t.db.query(`DELETE FROM mind_settings WHERE key = 'links'`);
    resetToolSurfaceForTests();
  }
  assert.equal((await relations()).length, 1);
});

// ---------------------------------------------------------------------------
// The accept is one transaction that claims the proposal first; "already
// related" is read by entity id; a relation_type is asked for only when a
// relation will be written.
// ---------------------------------------------------------------------------

async function onePair(): Promise<{ id: number; rowanObs: number; call: number }> {
  const garden = await entity("Garden");
  const tova = await entity("Tova");
  const rowanObs = await obs(garden, "the rowan by the gate");
  const call = await obs(tova, "Tova called about the rowan");
  await times(rowanObs, call, 2);
  await runProposals(t.env);
  return { id: (await proposals())[0].id, rowanObs, call };
}

test("two accepts of one proposal at once write one relation and one link; the second is told it is resolved", async () => {
  const { id } = await onePair();
  const accept = () => handleMindProposals(t.env, { action: "accept", proposal_id: id, relation_type: "connects_to" });
  const said = await Promise.all([accept(), accept(), accept()]);
  assert.equal(said.filter((s) => s.startsWith("Relation made")).length, 1, said.join(" | "));
  assert.equal(said.filter((s) => s === `There is no proposal #${id} waiting (it may be answered already). Nothing was written.`).length, 2, said.join(" | "));
  assert.deepEqual(await relations(), [["Garden", "Tova", "connects_to"]]);
  assert.equal(await confirmedLinks(), 1);
  // And a later accept writes nothing either.
  assert.equal(await handleMindProposals(t.env, { action: "accept", proposal_id: id, relation_type: "informs" }), `There is no proposal #${id} waiting (it may be answered already). Nothing was written.`);
  assert.equal((await relations()).length, 1);
});

test("two pairs of the same two entities accepted at once write one relation between them, and both are linked", async () => {
  const garden = await entity("Garden");
  const tova = await entity("Tova");
  const [a1, b1] = [await obs(garden, "the rowan by the gate"), await obs(tova, "Tova called about the rowan")];
  const [a2, b2] = [await obs(garden, "rain on the shed roof"), await obs(tova, "Tova's boots by the door")];
  await times(a1, b1, 2);
  await times(a2, b2, 2);
  await runProposals(t.env);
  const ids = (await proposals()).map((p) => p.id);
  assert.equal(ids.length, 2);
  const said = await Promise.all(ids.map((id) => handleMindProposals(t.env, { action: "accept", proposal_id: id, relation_type: "connects_to" })));
  assert.equal(said.filter((s) => s.startsWith("Relation made")).length, 1, said.join(" | "));
  assert.equal(said.filter((s) => s.startsWith("No new relation")).length, 1, said.join(" | "));
  assert.equal((await relations()).length, 1);
  assert.equal(await confirmedLinks(), 2);
});

test("a relation is found by entity id, so an entity renamed since is still related; a relation with no ids is found by name", async () => {
  const { id } = await onePair();
  // Garden is renamed with the name cache left behind (the propagating trigger off): only the ids still say it.
  await relate("Garden", "Tova", "informs");
  await t.db.exec(`ALTER TABLE entities DISABLE TRIGGER entities_propagate_rename`);
  try {
    await t.db.query(`UPDATE entities SET name = 'Plot' WHERE name = 'Garden'`);
  } finally {
    await t.db.exec(`ALTER TABLE entities ENABLE TRIGGER entities_propagate_rename`);
  }
  assert.deepEqual(await relations(), [["Garden", "Tova", "informs"]], "the cache is stale");
  const said = await handleMindProposals(t.env, { action: "accept", proposal_id: id, relation_type: "connects_to" });
  assert.ok(said.startsWith(TEND_RELATION_EXISTS("Plot", "Tova", ["informs"])), said);
  assert.equal((await relations()).length, 1);

  // A relation whose ends have no ids (written before the entities, say) counts by name.
  await t.db.exec(`TRUNCATE observations, entities, co_surfacing, daemon_proposals, relations, memory_links RESTART IDENTITY CASCADE`);
  const again = await onePair();
  await t.db.exec(`ALTER TABLE relations DISABLE TRIGGER relations_sync_ids`);
  try {
    await relate("Tova", "Garden", "tends");
  } finally {
    await t.db.exec(`ALTER TABLE relations ENABLE TRIGGER relations_sync_ids`);
  }
  assert.deepEqual((await t.db.query(`SELECT from_entity_id, to_entity_id FROM relations`)).rows, [{ from_entity_id: null, to_entity_id: null }]);
  const byName = await handleMindProposals(t.env, { action: "accept", proposal_id: again.id, relation_type: "connects_to" });
  assert.ok(byName.startsWith(TEND_RELATION_EXISTS("Garden", "Tova", ["tends"])), byName);
  assert.equal((await relations()).length, 1);

  // A relation between other entities (Orchard and Tova) does not join Garden and Tova.
  await t.db.exec(`TRUNCATE observations, entities, co_surfacing, daemon_proposals, relations, memory_links RESTART IDENTITY CASCADE`);
  const third = await onePair();
  const other = await entity("Orchard");
  await t.db.query(`INSERT INTO relations (from_entity, to_entity, relation_type, from_entity_id, to_entity_id) VALUES ('Garden', 'Tova', 'informs', $1, (SELECT id FROM entities WHERE name = 'Tova'))`, [other]);
  const notThat = await handleMindProposals(t.env, { action: "accept", proposal_id: third.id, relation_type: "connects_to" });
  assert.ok(notThat.startsWith("Relation made: **Garden** --[connects_to]--> **Tova**"), notThat);
});

test("a relation_type is asked for only when a relation will be written; asked for, nothing is claimed", async () => {
  const { id } = await onePair();
  const NEED = "This one needs relation_type: how the two are related, in a word or two (e.g. 'looks after'). Nothing was written.";
  // No relation between the entities: it is needed, and the proposal stays pending.
  assert.equal(await handleMindProposals(t.env, { action: "accept", proposal_id: id }), NEED);
  assert.equal((await proposals())[0].status, "pending");
  assert.equal(await confirmedLinks(), 0);
  assert.deepEqual((await t.db.query(`SELECT relation_created AS rc FROM co_surfacing`)).rows, [{ rc: 0 }]);
  // Related already: none is needed, the link is written.
  await relate("Tova", "Garden", "informs");
  const said = await handleMindProposals(t.env, { action: "accept", proposal_id: id });
  assert.equal(said, `${TEND_RELATION_EXISTS("Garden", "Tova", ["informs"])} ${TEND_RELATION_EXISTS_LINKED}\nProposal #${id} accepted.`);
  assert.equal(await confirmedLinks(), 1);
  assert.equal((await relations()).length, 1);
  // A proximity proposal always writes a relation, so it always needs a type.
  await t.db.query(`INSERT INTO daemon_proposals (proposal_type, from_entity_id, to_entity_id, reason) VALUES ('proximity', 1, 2, 'close')`);
  const prox = (await proposals()).find((p) => p.type === "proximity")!;
  assert.equal(await handleMindProposals(t.env, { action: "accept", proposal_id: prox.id }), NEED);
});
